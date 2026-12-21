import type { AgentEntry } from '@chatbot/agent';
import type { Tau2Client } from './client.js';
import { Tau2Error, sessionKey } from './client.js';

const SAFE_TOOL = /^[a-z_]{1,64}$/;

/**
 * The telecom agent in the API: scenarios are τ²-bench telecom tasks, and the person chatting
 * plays the customer. Routes under /v1/sessions/:sessionId/telecom/ let them use their
 * (simulated) phone and score the session.
 */
export function telecomEntry(client: Tau2Client, opts: { modelNote?: string } = {}): AgentEntry {
  return {
    id: 'telecom',
    name: 'Telecom customer support (τ²-bench)',
    description:
      'You are the customer with a phone problem; the agent follows a telecom support policy. Scored by τ²-bench.',
    requiresScenario: true,
    unavailable: async () => {
      try {
        await client.health();
        return opts.modelNote;
      } catch {
        return 'The τ²-bench service is not running. Run `make tau2-setup`, then restart `make up`.';
      }
    },
    scenarios: async () =>
      (await client.scenarios()).map((s) => {
        // τ²-bench customer personas: none, Easy (cooperative) or Hard (impatient, terse).
        const persona = /PERSONA:(Easy|Hard)/.exec(s.id)?.[1];
        return {
          id: s.id,
          title: s.title,
          subtitle: s.knownInfo ?? s.reasonForCall,
          ...(persona ? { badge: persona } : {}),
        };
      }),
    startSession: async (s) => {
      await client.start(sessionKey(s.tenant, s.sessionId), s.scenario!);
    },
    routes: (app, { session }) => {
      const prefix = '/v1/sessions/:sessionId/telecom';
      const telecomSession = async (req: Parameters<typeof session>[0]) => {
        const s = await session(req);
        return s?.agent === 'telecom' ? s : undefined;
      };
      const fail = (err: unknown) =>
        err instanceof Tau2Error && err.status < 500
          ? { code: err.status === 404 ? 409 : 400, error: err.message }
          : { code: 503, error: 'The τ²-bench service is not available' };

      app.get<{ Params: { sessionId: string } }>(`${prefix}/phone`, async (req, reply) => {
        const s = await telecomSession(req);
        if (!s) return reply.code(404).send({ error: 'session not found' });
        try {
          return await client.phone(sessionKey(s.tenant, s.sessionId));
        } catch (err) {
          const f = fail(err);
          return reply.code(f.code).send({
            error: f.code === 409 ? 'This session was reset: start a new chat.' : f.error,
          });
        }
      });

      app.post<{
        Params: { sessionId: string };
        Body: { name: string; arguments?: Record<string, unknown> };
      }>(
        `${prefix}/actions`,
        {
          schema: {
            body: {
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string', pattern: SAFE_TOOL.source },
                arguments: { type: 'object', maxProperties: 10 },
              },
              additionalProperties: false,
            },
          },
        },
        async (req, reply) => {
          const s = await telecomSession(req);
          if (!s) return reply.code(404).send({ error: 'session not found' });
          try {
            return await client.userTool(
              sessionKey(s.tenant, s.sessionId),
              req.body.name,
              req.body.arguments ?? {},
            );
          } catch (err) {
            const f = fail(err);
            return reply.code(f.code).send({ error: f.error });
          }
        },
      );

      app.post<{ Params: { sessionId: string } }>(`${prefix}/score`, async (req, reply) => {
        const s = await telecomSession(req);
        if (!s) return reply.code(404).send({ error: 'session not found' });
        if (s.activeTurnId) return reply.code(409).send({ error: 'wait for the agent to finish' });
        try {
          return await client.score(sessionKey(s.tenant, s.sessionId));
        } catch (err) {
          const f = fail(err);
          return reply.code(f.code).send({ error: f.error });
        }
      });
    },
  };
}
