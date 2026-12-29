/**
 * Public demo settings: a shared account lists only the sessions a browser names, and the
 * spending caps refuse turns past their limit.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, startHarness, type Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    sharedBob: true,
    api: {
      limits: { turnsPerSession: 2, turnsPerVisitorPerDay: 3, requestsPerMinute: 200 },
      viewerAddressHeader: true,
    },
  });
});
afterAll(() => h?.stop());

/** Each test is its own visitor (CloudFront's header carries the address). */
const visitor = () =>
  `198.51.100.${Math.floor(Math.random() * 250)}:${1000 + Math.floor(Math.random() * 60000)}`;
const as = (token: string, ip = visitor()) => {
  const call = api(h.base, token);
  return (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    call(method, path, body, { 'cloudfront-viewer-address': ip, ...headers });
};

const newSession = async (call: ReturnType<typeof as>) =>
  String((await call('POST', '/v1/sessions', { title: 'demo' })).body.sessionId);

describe('shared demo account', () => {
  it('lists only the sessions the browser created', async () => {
    const bob = as(h.tokens.bob);
    const mine = await newSession(bob);
    const theirs = await newSession(bob);
    expect((await bob('GET', '/v1/sessions')).body.sessions).toEqual([]);
    const listed = (await bob('GET', `/v1/sessions?ids=${mine},not-valid!`)).body.sessions as {
      sessionId: string;
    }[];
    expect(listed.map((s) => s.sessionId)).toEqual([mine]);
    expect(listed.map((s) => s.sessionId)).not.toContain(theirs);
  });

  it('lists all sessions of an ordinary account', async () => {
    const alice = as(h.tokens.alice);
    const s = await newSession(alice);
    const listed = (await alice('GET', '/v1/sessions?ids=')).body.sessions as {
      sessionId: string;
    }[];
    expect(listed.map((x) => x.sessionId)).toContain(s);
  });
});

describe('spending caps', () => {
  it('refuses turns past the per-session limit', async () => {
    const alice = as(h.tokens.alice);
    const s = await newSession(alice);
    const ask = () =>
      alice(
        'POST',
        `/v1/sessions/${s}/turns`,
        { text: 'hello' },
        { 'idempotency-key': randomUUID() },
      );
    const wait = async () => {
      for (let i = 0; i < 100; i++) {
        const b = (await alice('GET', `/v1/sessions/${s}`)).body;
        const t = b.turns as { status: string }[];
        // Done when every turn is terminal and the session's running-turn slot is free.
        const idle =
          !b.session.activeTurnId &&
          t.every((x) => x.status === 'completed' || x.status === 'failed');
        if (idle) return;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    expect((await ask()).status).toBe(202);
    await wait();
    expect((await ask()).status).toBe(202);
    await wait();
    const third = await ask();
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/limit/);
  });

  it('counts a daily allowance and stops at the limit', async () => {
    const name = `test-${randomUUID()}`;
    expect(await h.store.take(name, 2)).toBe(true);
    expect(await h.store.take(name, 2)).toBe(true);
    expect(await h.store.take(name, 2)).toBe(false);
  });

  it('refuses a visitor past their daily turns, across sessions', async () => {
    const alice = as(h.tokens.alice);
    const send = async (s: string) => {
      const r = await alice(
        'POST',
        `/v1/sessions/${s}/turns`,
        { text: 'hello' },
        { 'idempotency-key': randomUUID() },
      );
      for (let i = 0; i < 100; i++) {
        const b = (await alice('GET', `/v1/sessions/${s}`)).body;
        const t = b.turns as { status: string }[];
        // Done when every turn is terminal and the session's running-turn slot is free.
        const idle =
          !b.session.activeTurnId &&
          t.every((x) => x.status === 'completed' || x.status === 'failed');
        if (idle) break;
        await new Promise((res) => setTimeout(res, 100));
      }
      return r;
    };
    const a = await newSession(alice);
    const b = await newSession(alice);
    expect((await send(a)).status).toBe(202);
    expect((await send(a)).status).toBe(202);
    expect((await send(b)).status).toBe(202);
    const fourth = await send(b);
    expect(fourth.status).toBe(429);
    expect(fourth.body.error).toMatch(/3 messages for today/);
    // Another visitor is not affected.
    const other = as(h.tokens.alice);
    expect((await send2(other, await newSession(other))).status).toBe(202);
  });

  it('refuses requests without the CloudFront address and past the rate limit', async () => {
    expect((await api(h.base, h.tokens.alice)('GET', '/v1/sessions')).status).toBe(403);
    const alice = as(h.tokens.alice);
    const codes = await Promise.all(Array.from({ length: 210 }, () => alice('GET', '/v1/agents')));
    expect(codes.filter((r) => r.status === 429).length).toBeGreaterThan(0);
  });

  it('records spending atomically and gives back unused amounts', async () => {
    const name = `spend-${randomUUID()}`;
    expect(await h.store.take(name, 100, 60)).toBe(true);
    expect(await h.store.take(name, 100, 60)).toBe(false);
    await h.store.giveBack(name, 30);
    expect(await h.store.used(name)).toBe(30);
    expect(await h.store.take(name, 100, 70)).toBe(true);
  });
});

const send2 = (call: ReturnType<typeof as>, s: string) =>
  call('POST', `/v1/sessions/${s}/turns`, { text: 'hello' }, { 'idempotency-key': randomUUID() });
