import type { Session } from '@chatbot/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/*
 * The API side of an agent plug-in. The worker side is AgentProfile (run-agent.ts).
 */

/** A scenario the web app offers for an agent: a sample ticket, a test case to play, ... */
export interface ScenarioSummary {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  /** Sent as the first message when the scenario is picked (else the user writes it). */
  prompt?: string;
}

/** An agent as the API sees it: what to show, and optional hooks and routes. */
export interface AgentEntry {
  id: string;
  name: string;
  description: string;
  /** Shown when the agent can't be used right now (e.g. a service it needs is down). */
  unavailable?: () => Promise<string | undefined>;
  scenarios?: () => Promise<ScenarioSummary[]>;
  /** A scenario must be picked before chatting. */
  requiresScenario?: boolean;
  /** Called after a session is created for this agent, e.g. to set up its environment. */
  startSession?: (s: Session) => Promise<void>;
  /** Extra routes under /v1/sessions/:sessionId/<agent id>/..., behind auth and ownership. */
  routes?: (app: FastifyInstance, helpers: { session: SessionLookup }) => void;
}

export type SessionLookup = (
  req: FastifyRequest<{ Params: { sessionId: string } }>,
) => Promise<Session | undefined>;
