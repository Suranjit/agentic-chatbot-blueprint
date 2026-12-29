import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { buildServer, type ApiDeps } from '@chatbot/api';
import { createCognitoVerifier } from '@chatbot/auth';
import { ChatStore, TurnQueue, loadResources, logger, type Resources } from '@chatbot/core';
import type { ModelProvider } from '@chatbot/providers';
import { supportAgent, supportEntry, supportModelFromEnv } from '@chatbot/support';
import { runWorker } from '@chatbot/worker';
import type { AddressInfo } from 'node:net';
import { createUser, idToken, type TestUser } from './users.js';

export interface Harness {
  res: Resources;
  store: ChatStore;
  queue: TurnQueue;
  model: ModelProvider;
  base: string;
  users: { alice: TestUser; carol: TestUser; bob: TestUser };
  tokens: { alice: string; carol: string; bob: string };
  stop(): Promise<void>;
}

export interface HarnessOptions {
  /** Treat bob's tenant as a shared demo account (ApiDeps.sharedTenant). */
  sharedBob?: boolean;
  /** Extra API settings (limits, trusted viewer address). */
  api?: Partial<ApiDeps>;
}

/** The real API and worker, in-process, against the emulator lane's deployed stack. */
export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const run = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const { Account } = await new STSClient({}).send(new GetCallerIdentityCommand({}));
  if (process.env.TARGET !== 'aws' && Account !== '000000000000') {
    throw new Error(
      `expected the emulator account, got ${Account}; run through scripts/lane.sh emulator`,
    );
  }
  const res = await loadResources();
  const store = new ChatStore(res.tableName);
  const queue = new TurnQueue(res.queueUrl);
  const log = logger('e2e');
  log.level = process.env.LOG_LEVEL ?? 'error';
  const model = supportModelFromEnv({ MODEL_PROVIDER: 'scripted', SCRIPTED_CHUNK_DELAY_MS: '20' });

  const verify = createCognitoVerifier({
    region: res.region,
    userPoolId: res.userPoolId,
    clientId: res.userPoolClientId,
    endpointUrl: process.env.AWS_ENDPOINT_URL,
  });
  const app = buildServer({
    store,
    queue,
    log,
    agents: [supportEntry()],
    verify: async (t) => {
      const id = await verify(t);
      return { tenant: id.tenant, subject: id.subject };
    },
    publicConfig: {
      region: res.region,
      userPoolClientId: res.userPoolClientId,
      cognitoUrl: '/cognito/',
    },
    pollMs: 100,
    ...(opts.sharedBob ? { sharedTenant: `globex-${run}` } : {}),
    ...opts.api,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const ctl = new AbortController();
  const worker = runWorker(
    {
      store,
      queue,
      model,
      agents: { support: supportAgent() },
      log,
      workerId: 'e2e-worker',
      waitSeconds: 1,
      sweepEveryMs: 1_000,
      outboxGraceMs: 2_000,
    },
    ctl.signal,
  );

  const users = {
    alice: await createUser(res.userPoolId, `alice-${run}`, `acme-${run}`),
    carol: await createUser(res.userPoolId, `carol-${run}`, `acme-${run}`),
    bob: await createUser(res.userPoolId, `bob-${run}`, `globex-${run}`),
  };
  const tokens = {
    alice: await idToken(res.userPoolClientId, users.alice),
    carol: await idToken(res.userPoolClientId, users.carol),
    bob: await idToken(res.userPoolClientId, users.bob),
  };

  return {
    res,
    store,
    queue,
    model,
    base,
    users,
    tokens,
    async stop() {
      ctl.abort();
      await worker.catch(() => undefined);
      await app.close();
    },
  };
}

export interface SseEvent {
  id: number;
  type: string;
  data: Record<string, unknown>;
}

/** Read a turn's SSE stream until the terminal event, or until `stopAfter` events. */
export async function readEvents(
  url: string,
  token: string,
  opts: { lastEventId?: number; stopAfter?: number } = {},
): Promise<SseEvent[]> {
  const ctl = new AbortController();
  const r = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, 'last-event-id': String(opts.lastEventId ?? 0) },
    signal: ctl.signal,
  });
  if (!r.ok || !r.body) throw new Error(`events HTTP ${r.status}`);
  const out: SseEvent[] = [];
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return out;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const id = /^id: (\d+)$/m.exec(frame)?.[1];
        if (!id) continue;
        out.push({
          id: Number(id),
          type: /^event: (.+)$/m.exec(frame)![1]!,
          data: JSON.parse(/^data: (.+)$/m.exec(frame)![1]!) as Record<string, unknown>,
        });
        if (out.length === opts.stopAfter) return out;
      }
    }
  } finally {
    ctl.abort();
  }
}

export function api(base: string, token: string) {
  return async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> };
  };
}
