import {
  SAFE_ID,
  isTerminal,
  type ChatStore,
  type Logger,
  type Principal,
  type TurnQueue,
} from '@chatbot/core';
import type { AgentEntry } from '@chatbot/agent';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';

export interface ApiDeps {
  store: ChatStore;
  queue: TurnQueue;
  /** Verifies a bearer token and returns the caller, or throws. */
  verify: (token: string) => Promise<Principal>;
  log: Logger;
  /** Served to the web app: where and how to sign in. */
  publicConfig: { region: string; userPoolClientId: string; cognitoUrl: string };
  /** The agents users can chat with. The first is the default. */
  agents: AgentEntry[];
  /** SSE: how often to poll the journal, and the keep-alive interval. */
  pollMs?: number;
  keepAliveMs?: number;
  maxStreamMs?: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal;
  }
}

const MAX_TEXT = 4000;

export function buildServer(deps: ApiDeps) {
  const app = Fastify({ loggerInstance: deps.log, bodyLimit: 64 * 1024 });
  const pollMs = deps.pollMs ?? 200;

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/v1/config', async () => deps.publicConfig);

  // Every other /v1 route needs a valid Cognito ID token.
  app.decorateRequest('principal', null as unknown as Principal);
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/v1/') || req.url === '/v1/config') return;
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return reply.code(401).send({ error: 'missing bearer token' });
    try {
      const p = await deps.verify(token);
      if (!SAFE_ID.test(p.tenant)) return reply.code(403).send({ error: 'invalid tenant' });
      req.principal = p;
    } catch {
      return reply.code(401).send({ error: 'invalid token' });
    }
  });

  const sessionOr404 = async (req: FastifyRequest<{ Params: { sessionId: string } }>) => {
    const { sessionId } = req.params;
    if (!SAFE_ID.test(sessionId)) return undefined;
    // Another tenant's or user's session is indistinguishable from a missing one.
    return deps.store.getSession(req.principal, sessionId);
  };

  const agentById = (id: string | undefined) =>
    deps.agents.find((a) => a.id === (id ?? deps.agents[0]?.id));

  app.get('/v1/agents', async () => ({
    agents: await Promise.all(
      deps.agents.map(async (a) => {
        const unavailable = await a.unavailable?.().catch((e: Error) => e.message);
        return {
          id: a.id,
          name: a.name,
          description: a.description,
          requiresScenario: a.requiresScenario ?? false,
          ...(unavailable ? { unavailable } : {}),
        };
      }),
    ),
  }));

  app.get<{ Params: { agentId: string } }>('/v1/agents/:agentId/scenarios', async (req, reply) => {
    const a = agentById(req.params.agentId);
    if (!a || a.id !== req.params.agentId) return reply.code(404).send({ error: 'unknown agent' });
    try {
      return { scenarios: (await a.scenarios?.()) ?? [] };
    } catch (err) {
      req.log.warn({ err, agent: a.id }, 'scenarios unavailable');
      return reply.code(503).send({ error: `${a.name} is not available` });
    }
  });

  app.post<{ Body: { title?: string; agent?: string; scenario?: string } }>(
    '/v1/sessions',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            title: { type: 'string', maxLength: 200 },
            agent: { type: 'string', pattern: '^[a-z0-9-]{1,32}$' },
            scenario: { type: 'string', minLength: 1, maxLength: 200 },
          },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const a = agentById(req.body?.agent);
      if (!a) return reply.code(400).send({ error: 'unknown agent' });
      const scenario = req.body?.scenario;
      if (a.requiresScenario && !scenario) {
        return reply.code(400).send({ error: `${a.name} needs a scenario` });
      }
      if (scenario && a.scenarios) {
        const known = await a.scenarios().catch(() => undefined);
        if (!known) return reply.code(503).send({ error: `${a.name} is not available` });
        if (!known.some((x) => x.id === scenario)) {
          return reply.code(400).send({ error: 'unknown scenario' });
        }
      }
      const s = await deps.store.createSession(req.principal, req.body?.title?.trim() ?? '', {
        agent: a.id,
        ...(scenario ? { scenario } : {}),
      });
      try {
        await a.startSession?.(s);
      } catch (err) {
        req.log.error({ err, agent: a.id }, 'could not start the agent session');
        return reply.code(503).send({ error: `${a.name} is not available` });
      }
      return reply.code(201).send(s);
    },
  );

  app.get('/v1/sessions', async (req) => ({
    sessions: await deps.store.listSessions(req.principal),
  }));

  app.get<{ Params: { sessionId: string } }>('/v1/sessions/:sessionId', async (req, reply) => {
    const session = await sessionOr404(req);
    if (!session) return reply.code(404).send({ error: 'session not found' });
    const turns = await deps.store.listTurns(req.principal.tenant, session.sessionId);
    return {
      session,
      turns: turns.map(({ leaseFence: _f, leaseOwner: _o, leaseUntil: _u, ...t }) => t),
    };
  });

  app.post<{ Params: { sessionId: string }; Body: { text: string } }>(
    '/v1/sessions/:sessionId/turns',
    {
      schema: {
        body: {
          type: 'object',
          required: ['text'],
          properties: { text: { type: 'string', minLength: 1, maxLength: MAX_TEXT } },
          additionalProperties: false,
        },
      },
    },
    async (req, reply) => {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !SAFE_ID.test(key)) {
        return reply
          .code(400)
          .send({ error: 'Idempotency-Key header required ([A-Za-z0-9_-]{1,64})' });
      }
      const session = await sessionOr404(req);
      if (!session) return reply.code(404).send({ error: 'session not found' });

      const r = await deps.store.admitTurn(
        req.principal,
        session.sessionId,
        key,
        req.body.text.trim(),
        session.agent,
      );
      switch (r.kind) {
        case 'accepted':
          // Best effort: if this fails, the worker's outbox sweep republishes the turn.
          await deps.queue
            .publish({ tenant: r.turn.tenant, sessionId: r.turn.sessionId, turnId: r.turn.turnId })
            .catch((err: unknown) =>
              req.log.warn({ err, turnId: r.turn.turnId }, 'dispatch failed; outbox will retry'),
            );
          return reply.code(202).send({ turnId: r.turn.turnId });
        case 'duplicate':
          return reply.code(200).send({ turnId: r.turnId, duplicate: true });
        case 'conflict':
          return reply
            .code(422)
            .send({ error: 'Idempotency-Key was already used for a different message' });
        case 'busy':
          return reply.code(409).send({
            error: 'a turn is already running in this session',
            activeTurnId: r.activeTurnId,
          });
      }
    },
  );

  /**
   * Server-sent events for one turn. Replays the journal after `Last-Event-ID` (or `?after=`),
   * then follows it until the turn's terminal event. A dropped client reconnects with the last
   * id it saw and misses nothing.
   */
  app.get<{ Params: { sessionId: string; turnId: string }; Querystring: { after?: string } }>(
    '/v1/sessions/:sessionId/turns/:turnId/events',
    async (req, reply) => {
      const session = await sessionOr404(req);
      const { turnId } = req.params;
      const turn =
        session && SAFE_ID.test(turnId)
          ? await deps.store.getTurn(req.principal.tenant, session.sessionId, turnId)
          : undefined;
      if (!turn) return reply.code(404).send({ error: 'turn not found' });

      const lastId = req.headers['last-event-id'] ?? req.query.after ?? '0';
      let cursor = Number(lastId);
      if (!Number.isInteger(cursor) || cursor < 0)
        return reply.code(400).send({ error: 'bad Last-Event-ID' });

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      let closed = false;
      // The response's close (not the request's) tells us the client went away.
      res.on('close', () => (closed = true));
      const keepAlive = setInterval(
        () => res.write(': keep-alive\n\n'),
        deps.keepAliveMs ?? 15_000,
      );
      const deadline = Date.now() + (deps.maxStreamMs ?? 10 * 60_000);

      try {
        while (!closed && Date.now() < deadline) {
          const events = await deps.store.readJournal(req.principal.tenant, turnId, cursor);
          let done = false;
          for (const e of events) {
            const { seq, fence: _fence, ...body } = e;
            res.write(`id: ${seq}\nevent: ${e.type}\ndata: ${JSON.stringify(body)}\n\n`);
            cursor = seq;
            if (isTerminal(e)) done = true;
          }
          if (done) break;
          if (events.length === 0) await new Promise((r) => setTimeout(r, pollMs));
        }
      } catch (err) {
        req.log.error({ err, turnId }, 'event stream failed');
      } finally {
        clearInterval(keepAlive);
        res.end();
      }
    },
  );

  // Plug-in routes see a plain FastifyInstance (this one is typed with our pino logger).
  const plain = app as unknown as FastifyInstance;
  for (const a of deps.agents) a.routes?.(plain, { session: sessionOr404 });

  return app;
}
