/**
 * Milestone 1 exit criteria, end to end: real API, real worker, real (emulated) DynamoDB, SQS
 * and Cognito, scripted model.
 */
import { logger } from '@chatbot/core';
import { ScriptedModel } from '@chatbot/providers';
import { handbookScript } from '@chatbot/providers/scripts/handbook';
import { processTurn } from '@chatbot/worker';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, readEvents, startHarness, type Harness } from './harness.js';

let h: Harness;
let alice: ReturnType<typeof api>;

beforeAll(async () => {
  h = await startHarness();
  alice = api(h.base, h.tokens.alice);
});
afterAll(() => h?.stop());

const key = () => randomUUID();
const eventsUrl = (s: string, t: string) => `${h.base}/v1/sessions/${s}/turns/${t}/events`;

async function newSession(call = alice) {
  const r = await call('POST', '/v1/sessions', { title: 'test' });
  expect(r.status).toBe(201);
  return String(r.body.sessionId);
}

async function ask(sessionId: string, text: string, k = key(), call = alice) {
  return call('POST', `/v1/sessions/${sessionId}/turns`, { text }, { 'idempotency-key': k });
}

describe('chat end to end', () => {
  it('answers a handbook question: tool call, streamed text, cited answer, one terminal event', async () => {
    const s = await newSession();
    const r = await ask(s, 'Can I carry over unused leave?');
    expect(r.status).toBe(202);
    const events = await readEvents(eventsUrl(s, r.body.turnId), h.tokens.alice);

    const types = events.map((e) => e.type);
    expect(types[0]).toBe('turn.started');
    expect(types).toContain('tool.call');
    expect(types).toContain('tool.result');
    expect(types.filter((t) => t === 'text').length).toBeGreaterThan(1); // progressive
    expect(types.filter((t) => t === 'turn.completed')).toHaveLength(1);
    expect(types.at(-1)).toBe('turn.completed');
    // Event ids are gapless and ordered.
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));

    const done = events.at(-1)!.data;
    const streamed = events
      .filter((e) => e.type === 'text')
      .map((e) => e.data.text)
      .join('');
    expect(done.text).toBe(streamed);
    expect(done.text).toContain('five days');
    expect(done.citations).toEqual([
      {
        id: 'handbook#leave-3',
        title: 'Carrying over unused leave',
        excerpt: expect.stringContaining('up to five days'),
      },
    ]);

    // The session view reflects the committed turn, and the slot is free again.
    const view = await alice('GET', `/v1/sessions/${s}`);
    expect(view.body.session.activeTurnId).toBeUndefined();
    expect(view.body.turns[0]).toMatchObject({ status: 'completed', answerText: done.text });
  });

  it('resumes a stream after a disconnect without gaps or duplicates', async () => {
    const s = await newSession();
    const r = await ask(s, 'Can I carry over unused leave?');
    const first = await readEvents(eventsUrl(s, r.body.turnId), h.tokens.alice, { stopAfter: 3 });
    const rest = await readEvents(eventsUrl(s, r.body.turnId), h.tokens.alice, {
      lastEventId: first.at(-1)!.id,
    });
    const all = [...first, ...rest];
    expect(all.map((e) => e.id)).toEqual(all.map((_, i) => i + 1));
    expect(all.at(-1)!.type).toBe('turn.completed');
  });

  it('returns the same turn for a retried submission and never runs it twice', async () => {
    const s = await newSession();
    const k = key();
    const a = await ask(s, 'hello', k);
    const b = await ask(s, 'hello', k);
    expect(a.status).toBe(202);
    expect(b.status).toBe(200);
    expect(b.body).toEqual({ turnId: a.body.turnId, duplicate: true });
    await readEvents(eventsUrl(s, a.body.turnId), h.tokens.alice);
    const view = await alice('GET', `/v1/sessions/${s}`);
    expect(view.body.turns).toHaveLength(1);
  });

  it('rejects reuse of an idempotency key for a different message', async () => {
    const s = await newSession();
    const k = key();
    const a = await ask(s, 'hello', k);
    await readEvents(eventsUrl(s, a.body.turnId), h.tokens.alice);
    expect((await ask(s, 'something else', k)).status).toBe(422);
  });

  it('allows one running turn per session', async () => {
    const s = await newSession();
    const a = await ask(s, 'Can I carry over unused leave?');
    const b = await ask(s, 'hello');
    expect(b.status).toBe(409);
    expect(b.body.activeTurnId).toBe(a.body.turnId);
    await readEvents(eventsUrl(s, a.body.turnId), h.tokens.alice);
    expect((await ask(s, 'hello')).status).toBe(202);
  });

  it('records a model outage as a failed turn and frees the session', async () => {
    const s = await newSession();
    const r = await ask(s, 'model outage');
    const events = await readEvents(eventsUrl(s, r.body.turnId), h.tokens.alice);
    expect(events.at(-1)).toMatchObject({
      type: 'turn.failed',
      data: { code: 'MODEL_UNAVAILABLE' },
    });
    expect((await ask(s, 'hello')).status).toBe(202);
  });

  it('keeps the partial answer when the stream drops mid-answer', async () => {
    const s = await newSession();
    const r = await ask(s, 'stream drop');
    const events = await readEvents(eventsUrl(s, r.body.turnId), h.tokens.alice);
    const end = events.at(-1)!;
    expect(end).toMatchObject({ type: 'turn.failed', data: { code: 'GENERATION_INTERRUPTED' } });
    expect(String(end.data.partialText).length).toBeGreaterThan(0);
  });
});

describe('isolation', () => {
  it("hides one tenant's sessions and streams from another tenant", async () => {
    const s = await newSession();
    const r = await ask(s, 'hello');
    const bob = api(h.base, h.tokens.bob);
    expect((await bob('GET', `/v1/sessions/${s}`)).status).toBe(404);
    expect((await ask(s, 'hello', key(), bob)).status).toBe(404);
    expect((await bob('GET', `/v1/sessions/${s}/turns/${r.body.turnId}/events`)).status).toBe(404);
    expect((await bob('GET', '/v1/sessions')).body.sessions).toEqual([]);
  });

  it('hides a session from another user in the same tenant', async () => {
    const s = await newSession();
    const carol = api(h.base, h.tokens.carol);
    expect((await carol('GET', `/v1/sessions/${s}`)).status).toBe(404);
  });

  it('rejects missing and tampered tokens', async () => {
    expect((await api(h.base, '')('GET', '/v1/sessions')).status).toBe(401);
    const t = h.tokens.alice;
    const tampered = `${t.slice(0, -4)}${t.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'}`;
    expect((await api(h.base, tampered)('GET', '/v1/sessions')).status).toBe(401);
  });
});

describe('worker failover', () => {
  it('lets a second worker take over a stalled turn and fences out the first', async () => {
    const s = await newSession();
    const tenant = h.users.alice.tenant;
    // Admit directly (no dispatch), so only this test's workers see the turn.
    const sub = (await alice('GET', `/v1/sessions/${s}`)).body.session.ownerSub as string;
    const admitted = await h.store.admitTurn(
      { tenant, subject: sub },
      s,
      key(),
      'Can I carry over unused leave?',
    );
    if (admitted.kind !== 'accepted') throw new Error(admitted.kind);
    const m = { tenant, sessionId: s, turnId: admitted.turn.turnId };

    // Worker 1 claims with a tiny lease, writes one event, then stalls.
    const w1 = await h.store.claimTurn(m, 'stalled-worker', 1);
    expect(w1?.fence).toBe(1);
    expect(await h.store.appendJournal(m, 1, 1, { type: 'turn.started', attempt: 1 })).toBe(true);
    await new Promise((r) => setTimeout(r, 20));

    // Worker 2 takes over once the lease has expired and finishes the turn.
    const log = logger('e2e');
    log.level = 'silent';
    const outcome = await processTurn(
      m,
      {
        store: h.store,
        model: new ScriptedModel({ rules: handbookScript }),
        log,
        workerId: 'takeover',
      },
      { finalAttempt: false },
    );
    expect(outcome).toBe('ack');

    // Worker 1 wakes up: every write it attempts is rejected.
    expect(await h.store.appendJournal(m, 1, 99, { type: 'text', text: 'stale' })).toBe(false);
    expect(
      await h.store.finalizeTurn(m, 1, 100, { status: 'completed', text: 'stale', citations: [] }),
    ).toBe(false);

    const events = await readEvents(eventsUrl(s, m.turnId), h.tokens.alice);
    expect(events.map((e) => e.type).slice(0, 2)).toEqual(['turn.started', 'turn.restarted']);
    expect(events.filter((e) => e.type === 'turn.completed')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('stale');
    const turn = await h.store.getTurn(tenant, s, m.turnId);
    expect(turn).toMatchObject({ status: 'completed', leaseFence: 2 });
  });

  it('republishes a turn whose dispatch was lost (outbox sweep)', async () => {
    const s = await newSession();
    const tenant = h.users.alice.tenant;
    const sub = (await alice('GET', `/v1/sessions/${s}`)).body.session.ownerSub as string;
    // Admitted but never sent to the queue, as if the API crashed right after the commit.
    const admitted = await h.store.admitTurn({ tenant, subject: sub }, s, key(), 'hello');
    if (admitted.kind !== 'accepted') throw new Error(admitted.kind);
    const events = await readEvents(eventsUrl(s, admitted.turn.turnId), h.tokens.alice);
    expect(events.at(-1)?.type).toBe('turn.completed');
  });
});
