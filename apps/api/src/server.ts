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
import { createHash } from 'node:crypto';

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
  /**
   * Public demo settings. `demo` is served to the web app for a "Try the demo" button. Principals
   * in `sharedTenant` share one account, so each browser lists only the sessions it created.
   */
  demo?: { username: string; password: string };
  sharedTenant?: string;
  /**
   * Caps for a public deployment. Turns per UTC day across all users, per visitor (by IP address)
   * and per session; turns are refused once the day's model spend (counted by the worker) reaches
   * `budgetDailyUsd`; and requests per minute per IP address.
   */
  limits?: {
    turnsPerDay?: number;
    turnsPerVisitorPerDay?: number;
    turnsPerSession?: number;
    budgetDailyUsd?: number;
    requestsPerMinute?: number;
  };
  /**
   * Trust CloudFront's `CloudFront-Viewer-Address` header as the caller's IP address. Only when
   * the API is reachable through CloudFront alone (a VPC origin), so the header can't be forged.
   */
  viewerAddressHeader?: boolean;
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
  const limits = deps.limits ?? {};

  /** The caller's IP address, hashed: counters never store addresses. */
  const visitor = (req: FastifyRequest) => {
    const raw = deps.viewerAddressHeader ? req.headers['cloudfront-viewer-address'] : req.ip;
    if (typeof raw !== 'string' || !raw) return undefined;
    const ip = deps.viewerAddressHeader ? raw.replace(/:\d+$/, '') : raw; // drop CloudFront's port
    return createHash('sha256').update(`visitor:${ip}`).digest('hex').slice(0, 24);
  };

  // Requests per minute per IP address (one API process per deployment, so memory is enough).
  if (limits.requestsPerMinute) {
    const max = limits.requestsPerMinute;
    const hits = new Map<string, { n: number; until: number }>();
    app.addHook('onRequest', async (req, reply) => {
      if (req.url === '/healthz') return;
      const who = visitor(req);
      if (!who) return reply.code(403).send({ error: 'unknown caller' });
      const now = Date.now();
      if (hits.size > 50_000) hits.clear();
      const h = hits.get(who);
      if (!h || h.until < now) hits.set(who, { n: 1, until: now + 60_000 });
      else if (++h.n > max) return reply.code(429).send({ error: 'Too many requests. Slow down.' });
    });
  }

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/v1/config', async () => ({
    ...deps.publicConfig,
    ...(deps.demo ? { demo: deps.demo } : {}),
  }));

  // Every other /v1 route needs a valid Cognito ID token.
  app.decorateRequest('principal', null as unknown as Principal);
  app.addHook('onRequest', async (req, reply) => {
    // Decide by the route that matched, not the raw URL: the router decodes the path, so a
    // percent-encoded URL (/%761/sessions) can reach a /v1 route without starting with "/v1/".
    const route = req.routeOptions.url;
    if (route === undefined) return; // no route: 404
    if (!route.startsWith('/v1/') || route === '/v1/config') return;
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

  app.get<{ Querystring: { ids?: string } }>('/v1/sessions', async (req) => {
    if (req.principal.tenant !== deps.sharedTenant) {
      return { sessions: await deps.store.listSessions(req.principal) };
    }
    // A shared account: list only the sessions this browser says it created (ids are random).
    const ids = (req.query.ids ?? '')
      .split(',')
      .filter((id) => SAFE_ID.test(id))
      .slice(0, 50);
    const found = await Promise.all(ids.map((id) => deps.store.getSession(req.principal, id)));
    return {
      sessions: found
        .filter((s) => s !== undefined)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    };
  });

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

      const full = (error: string) => reply.code(429).send({ error });
      if (limits.turnsPerSession) {
        const turns = await deps.store.listTurns(req.principal.tenant, session.sessionId);
        if (turns.length >= limits.turnsPerSession) {
          return full(`This chat has reached its ${limits.turnsPerSession}-message limit.`);
        }
      }
      if (
        limits.budgetDailyUsd &&
        (await deps.store.used('spend')) >= limits.budgetDailyUsd * 1_000_000
      ) {
        return full(
          'The demo has reached its spending limit for today. Please come back tomorrow.',
        );
      }
      const who = limits.turnsPerVisitorPerDay ? visitor(req) : undefined;
      if (limits.turnsPerVisitorPerDay) {
        if (!who || !(await deps.store.take(`visitor#${who}`, limits.turnsPerVisitorPerDay))) {
          return full(
            `You've used your ${limits.turnsPerVisitorPerDay} messages for today. Please come back tomorrow.`,
          );
        }
      }
      if (limits.turnsPerDay && !(await deps.store.take('turns', limits.turnsPerDay))) {
        if (who) await deps.store.giveBack(`visitor#${who}`, 1);
        return full('The demo has reached its daily message limit. Please come back tomorrow.');
      }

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
