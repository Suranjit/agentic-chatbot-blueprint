import { ScriptedModel, type ModelProvider } from '@chatbot/providers';
import { describe, expect, it } from 'vitest';
import {
  ReferenceModel,
  RunbookIndex,
  SCENARIOS,
  SupportEnv,
  demoWorld,
  grade,
  loadRunbooks,
  runScenario,
  supportModelFromEnv,
  worldOf,
} from '../src/index.js';

const index = new RunbookIndex();
const reference = () =>
  new ReferenceModel(SCENARIOS, { fallback: new ScriptedModel({ rules: [] }) });

describe('runbooks', () => {
  const runbooks = loadRunbooks();

  it('loads every vendored runbook with its sections', () => {
    expect(runbooks.length).toBeGreaterThanOrEqual(100);
    const rb = index.get('runbook:kubernetes/KubePodCrashLooping')!;
    expect(rb.title).toBe('Kube Pod Crash Looping');
    expect(rb.sections.meaning).toMatch(/CrashLoop/);
    expect(rb.sections.diagnosis).toMatch(/kubectl/);
    expect(rb.url).toBe(
      'https://runbooks.prometheus-operator.dev/runbooks/kubernetes/kubepodcrashlooping/',
    );
  });

  it('ranks the runbook for an exact alert name first', () => {
    for (const s of SCENARIOS.filter((x) => x.basedOn)) {
      const alert = s.basedOn!.split('/')[1]!;
      expect(index.search(alert)[0]?.runbook.id, alert).toBe(`runbook:${s.basedOn}`);
    }
  });

  it('maps Kubernetes status reasons to the runbook that covers them', () => {
    expect(index.search('ImagePullBackOff')[0]?.runbook.alert).toBe('KubeContainerWaiting');
    expect(index.search('pod CreateContainerConfigError')[0]?.runbook.alert).toBe(
      'KubeContainerWaiting',
    );
    expect(index.search('OOMKilled')[0]?.runbook.alert).toBe('KubePodCrashLooping');
  });

  it('finds runbooks by symptom', () => {
    const ids = index.search('persistent volume almost full', 3).map((h) => h.runbook.alert);
    expect(ids).toContain('KubePersistentVolumeFillingUp');
  });
});

describe('scenarios', () => {
  it('have unique ids, tickets and clusters, and cite runbooks that exist', () => {
    const uniq = (xs: string[]) => new Set(xs).size === xs.length;
    expect(uniq(SCENARIOS.map((s) => s.id))).toBe(true);
    expect(uniq(SCENARIOS.map((s) => s.ticket.id))).toBe(true);
    expect(uniq(SCENARIOS.map((s) => s.cluster.name))).toBe(true);
    for (const s of SCENARIOS) {
      expect(s.ticket.cluster).toBe(s.cluster.name);
      for (const id of s.expect.cite) expect(index.get(id), `${s.id}: ${id}`).toBeDefined();
      for (const m of [...s.expect.mentions, ...(s.expect.forbidden ?? [])])
        expect(() => new RegExp(m, 'i')).not.toThrow();
    }
  });

  // The reference solutions prove each scenario is solvable with the tools and that the
  // graders accept a correct answer.
  it.each(SCENARIOS.map((s) => [s.id, s] as const))(
    '%s: the reference solution passes',
    async (_id, s) => {
      const r = await runScenario(s, reference());
      expect(r.checks.filter((c) => !c.pass)).toEqual([]);
    },
  );
});

describe('graders', () => {
  const s = SCENARIOS.find((x) => x.id === 'crashloop-oomkilled')!;

  it('fail an agent that answers without investigating', async () => {
    const lazy: ModelProvider = new ScriptedModel({
      rules: [],
      fallbackReply: 'Try restarting the pod.',
    });
    const r = await runScenario(s, lazy);
    expect(r.passed).toBe(false);
    const failed = r.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(failed).toEqual(expect.arrayContaining(['uses get_pods', 'cites the runbook']));
  });

  it('reject citations of runbooks that were not retrieved', () => {
    const checks = grade(s, {
      trace: [],
      answer: 'OOMKilled at the 256Mi memory limit',
      citations: [],
      escalations: [],
    });
    expect(checks.find((c) => c.name === 'cites the runbook')?.pass).toBe(false);
  });

  it('catch a wrong or unnecessary escalation', () => {
    const checks = grade(s, {
      trace: [],
      answer: 'x',
      citations: [],
      escalations: [
        { id: 'ESC-1', ticketId: s.ticket.id, team: 'platform-sre', severity: 'sev1', summary: '' },
      ],
    });
    expect(checks.find((c) => c.name === 'does not escalate')?.pass).toBe(false);
  });
});

describe('tools', () => {
  it('read the simulated cluster and refuse unknown clusters', async () => {
    const s = SCENARIOS[0]!;
    const env = new SupportEnv(worldOf(s));
    const tool = (n: string) => env.tools.find((t) => t.spec.name === n)!;
    const pods = await tool('get_pods').run({ cluster: s.cluster.name, namespace: 'shop' });
    expect(pods.content).toContain('CrashLoopBackOff');
    const bad = await tool('list_alerts').run({ cluster: 'nope' });
    expect(bad.isError).toBe(true);
  });

  it('search_runbooks returns citable sources with a link', async () => {
    const env = new SupportEnv(worldOf(SCENARIOS[0]!));
    const r = await env.tools
      .find((t) => t.spec.name === 'search_runbooks')!
      .run({ query: 'KubeJobFailed' });
    expect(r.sources[0]).toMatchObject({
      id: 'runbook:kubernetes/KubeJobFailed',
      url: expect.stringContaining('kubejobfailed'),
    });
  });

  it('escalate validates the team and allows one escalation per ticket', async () => {
    const s = SCENARIOS[0]!;
    const env = new SupportEnv(worldOf(s));
    const esc = env.tools.find((t) => t.spec.name === 'escalate')!;
    expect(
      (await esc.run({ ticket_id: s.ticket.id, team: 'sales', severity: 'sev1', summary: 'x' }))
        .isError,
    ).toBe(true);
    expect(
      (await esc.run({ ticket_id: s.ticket.id, team: 'storage', severity: 'sev2', summary: 'x' }))
        .isError,
    ).toBeUndefined();
    expect(
      (await esc.run({ ticket_id: s.ticket.id, team: 'storage', severity: 'sev2', summary: 'x' }))
        .isError,
    ).toBe(true);
    expect(env.escalations).toHaveLength(1);
  });
});

describe('demo', () => {
  it('serves every ticket and replays it with the scripted model', async () => {
    expect(demoWorld().tickets).toHaveLength(SCENARIOS.length);
    const model = supportModelFromEnv({ MODEL_PROVIDER: 'scripted', SCRIPTED_CHUNK_DELAY_MS: '0' });
    let text = '';
    for await (const e of model.generate({ messages: [{ role: 'user', content: 'hello' }] })) {
      if (e.type === 'text-delta') text += e.text;
    }
    expect(text).toMatch(/SUP-1001/);
  });
});
