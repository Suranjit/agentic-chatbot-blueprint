import type { Tool } from '@chatbot/agent';
import {
  ScriptedModel,
  basicScript,
  providerFromEnv,
  type ModelProvider,
} from '@chatbot/providers';
import { SUPPORT_POLICY } from './policy.js';
import { ReferenceModel } from './reference-model.js';
import { worldOf } from './scenario.js';
import { SCENARIOS } from './scenarios.js';
import { SupportEnv } from './tools.js';
import { mergeWorlds, type Ticket, type World } from './world.js';

/** The demo back office: every scenario's ticket and cluster. */
export const demoWorld = (): World => mergeWorlds(SCENARIOS.map(worldOf));

export const demoTickets = (): Ticket[] => demoWorld().tickets;

export interface AgentProfile {
  system: string;
  /** Fresh tools for one turn (each turn gets its own simulated world). */
  tools: () => Tool[];
  maxSteps: number;
}

export const supportAgent = (world: () => World = demoWorld): AgentProfile => ({
  system: SUPPORT_POLICY,
  tools: () => new SupportEnv(world()).tools,
  maxSteps: 10,
});

export const GREETING =
  'Hello! I help investigate Tier 2/3 Kubernetes support tickets. Ask me to investigate a ticket, for example "Please investigate ticket SUP-1001."';

/**
 * The model for the support agent. `MODEL_PROVIDER=scripted` (the default) replays the
 * scenarios' reference solutions, so the demo and tests work with no model at all; any other
 * value is a real model chosen by providerFromEnv.
 */
export function supportModelFromEnv(env: NodeJS.ProcessEnv = process.env): ModelProvider {
  if ((env.MODEL_PROVIDER ?? 'scripted') !== 'scripted') return providerFromEnv(env);
  const chunkDelayMs = Number(env.SCRIPTED_CHUNK_DELAY_MS ?? 30);
  return new ReferenceModel(SCENARIOS, {
    chunkDelayMs,
    fallback: new ScriptedModel({
      rules: basicScript(GREETING),
      chunkDelayMs,
      fallbackReply:
        'I am the scripted demo model, so I can only replay the sample tickets (SUP-1001 to SUP-1024). Run with MODEL_PROVIDER=ollama for a real model.',
    }),
  });
}
