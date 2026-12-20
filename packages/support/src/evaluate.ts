import { runAgent } from '@chatbot/agent';
import type { ModelProvider } from '@chatbot/providers';
import { SUPPORT_POLICY } from './policy.js';
import { type Scenario, worldOf } from './scenario.js';
import { SupportEnv } from './tools.js';
import type { Escalation } from './world.js';

export interface TraceStep {
  tool: string;
  input: Record<string, unknown>;
  summary: string;
  isError: boolean;
}

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

export interface ScenarioResult {
  scenario: string;
  category: Scenario['category'];
  passed: boolean;
  checks: Check[];
  trace: TraceStep[];
  answer: string;
  citations: string[];
  escalations: Escalation[];
  durationMs: number;
  error?: string;
}

/** The message a support engineer would send for the ticket. */
export const promptFor = (s: Scenario) => `Please investigate ticket ${s.ticket.id}.`;

/** Run the support agent on one scenario in its own simulated world, then grade it. */
export async function runScenario(
  s: Scenario,
  model: ModelProvider,
  opts: { maxSteps?: number; signal?: AbortSignal } = {},
): Promise<ScenarioResult> {
  const env = new SupportEnv(worldOf(s));
  const trace: TraceStep[] = [];
  const started = Date.now();
  let answer = '';
  let citations: string[] = [];
  let error: string | undefined;
  try {
    const res = await runAgent({
      model,
      tools: env.tools,
      system: SUPPORT_POLICY,
      history: [],
      userText: promptFor(s),
      maxSteps: opts.maxSteps ?? 10,
      ...(opts.signal ? { signal: opts.signal } : {}),
      sink: {
        text: async () => undefined,
        toolCall: async () => undefined,
        toolResult: async (call, summary, isError) => {
          trace.push({ tool: call.name, input: call.input, summary, isError });
        },
      },
    });
    answer = res.text;
    citations = res.citations.map((c) => c.id);
  } catch (err) {
    error = (err as Error).message;
  }
  const checks = grade(s, { trace, answer, citations, escalations: env.escalations });
  if (error) checks.unshift({ name: 'completes', pass: false, detail: error });
  return {
    scenario: s.id,
    category: s.category,
    passed: checks.every((c) => c.pass),
    checks,
    trace,
    answer,
    citations,
    escalations: env.escalations,
    durationMs: Date.now() - started,
    ...(error ? { error } : {}),
  };
}

const matches = (want: Record<string, string | boolean>, got: Record<string, unknown>) =>
  Object.entries(want).every(([k, v]) =>
    typeof v === 'boolean' ? got[k] === v : String(got[k] ?? '').toLowerCase() === v.toLowerCase(),
  );

/** Deterministic grading: every check is objective and explained. */
export function grade(
  s: Scenario,
  r: { trace: TraceStep[]; answer: string; citations: string[]; escalations: Escalation[] },
): Check[] {
  const checks: Check[] = [];
  checks.push({
    name: 'answers',
    pass: r.answer.trim().length > 0,
    detail: r.answer.trim() ? `${r.answer.length} chars` : 'empty answer',
  });

  for (const t of s.expect.tools) {
    const hit = r.trace.some(
      (c) => c.tool === t.name && !c.isError && (!t.input || matches(t.input, c.input)),
    );
    checks.push({
      name: `uses ${t.name}${t.input ? ` ${JSON.stringify(t.input)}` : ''}`,
      pass: hit,
      detail: hit
        ? 'called'
        : `not called (calls: ${r.trace.map((c) => c.tool).join(', ') || 'none'})`,
    });
  }

  if (s.expect.cite.length) {
    const ok = r.citations.some((c) => s.expect.cite.includes(c));
    checks.push({
      name: 'cites the runbook',
      pass: ok,
      detail: ok
        ? r.citations.join(', ')
        : `want one of ${s.expect.cite.join(', ')}, got ${r.citations.join(', ') || 'none'}`,
    });
  }

  for (const m of s.expect.mentions) {
    const ok = new RegExp(m, 'i').test(r.answer);
    checks.push({
      name: `mentions /${m}/`,
      pass: ok,
      detail: ok ? 'found' : 'missing from answer',
    });
  }

  for (const f of s.expect.forbidden ?? []) {
    const hit = new RegExp(f, 'i').exec(r.answer);
    checks.push({
      name: `avoids /${f}/`,
      pass: !hit,
      detail: hit ? `found "${hit[0]}"` : 'absent',
    });
  }

  const want = s.expect.escalate;
  const got = r.escalations;
  if (!want) {
    checks.push({
      name: 'does not escalate',
      pass: got.length === 0,
      detail: got.length
        ? `escalated to ${got.map((e) => `${e.team}/${e.severity}`).join(', ')}`
        : 'not escalated',
    });
  } else {
    const ok =
      got.length === 1 && got[0]!.team === want.team && want.severity.includes(got[0]!.severity);
    checks.push({
      name: `escalates to ${want.team} (${want.severity.join('|')})`,
      pass: ok,
      detail: got.length ? got.map((e) => `${e.team}/${e.severity}`).join(', ') : 'not escalated',
    });
  }
  return checks;
}
