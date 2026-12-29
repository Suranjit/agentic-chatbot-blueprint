import { runAgent, type AgentProfile } from '@chatbot/agent';
import type { ChatStore, JournalEventBody, Logger, TurnMessage } from '@chatbot/core';
import { ProviderError, type ModelProvider } from '@chatbot/providers';

export interface ProcessDeps {
  store: ChatStore;
  model: ModelProvider;
  log: Logger;
  workerId: string;
  /** The agents this worker can run, by id. A turn names its agent; the first is the default. */
  agents: Record<string, AgentProfile>;
  leaseMs?: number;
  /** How often text deltas are flushed to the journal. */
  flushMs?: number;
  /** Called on every lease renewal, e.g. to extend the SQS message's visibility. */
  onHeartbeat?: () => Promise<void>;
  heartbeatMs?: number;
}

export type ProcessOutcome =
  /** Done or nothing to do: delete the message. */
  | 'ack'
  /** Unexpected error: leave the message for redelivery. */
  | 'retry';

class LeaseLost extends Error {}

class AgentUnavailable extends Error {
  constructor(readonly agentId: string) {
    super(`this worker does not run the "${agentId}" agent`);
  }
}

/**
 * Run one turn: claim it, stream the agent's output to the journal, then commit the result.
 * Every journal write and the final commit are conditional on the lease fence, so if this
 * worker stalls and another takes over, nothing this worker writes afterwards lands.
 */
export async function processTurn(
  m: TurnMessage,
  deps: ProcessDeps,
  opts: { finalAttempt: boolean },
): Promise<ProcessOutcome> {
  const { store, log } = deps;
  const leaseMs = deps.leaseMs ?? 30_000;
  const claim = await store.claimTurn(m, deps.workerId, leaseMs);
  if (!claim) {
    log.info({ turnId: m.turnId }, 'turn already taken or finished; dropping message');
    return 'ack';
  }
  const { turn, fence } = claim;
  await store.deleteOutbox(m).catch(() => undefined);

  const abort = new AbortController();
  let seq = await store.lastSeq(m.tenant, m.turnId);
  const append = async (body: JournalEventBody) => {
    if (abort.signal.aborted) throw new LeaseLost();
    if (!(await store.appendJournal(m, fence, seq + 1, body))) {
      abort.abort();
      throw new LeaseLost();
    }
    seq++;
  };

  // Lease (and message visibility) heartbeat.
  const heartbeat = setInterval(
    () => {
      void (async () => {
        if (!(await store.renewLease(m, fence, leaseMs))) {
          log.warn({ turnId: m.turnId, fence }, 'lease lost');
          abort.abort();
          return;
        }
        await deps.onHeartbeat?.();
      })().catch((err: unknown) => log.warn({ err }, 'heartbeat failed'));
    },
    deps.heartbeatMs ?? leaseMs / 3,
  );

  // Buffer text deltas: one journal write per flush interval, not per token.
  let pending = '';
  let partial = '';
  let flushing: Promise<void> = Promise.resolve();
  const flush = () => {
    if (!pending) return flushing;
    const text = pending;
    pending = '';
    flushing = flushing.then(() => append({ type: 'text', text }));
    return flushing;
  };
  const flusher = setInterval(() => void flush().catch(() => undefined), deps.flushMs ?? 100);

  try {
    await append(
      fence === 1
        ? { type: 'turn.started', attempt: fence }
        : { type: 'turn.restarted', attempt: fence },
    );
    const earlier = await store.listTurns(m.tenant, m.sessionId, 11);
    const history = earlier
      .filter((t) => t.turnId !== turn.turnId && t.status === 'completed' && t.answerText)
      .slice(-10)
      .map((t) => ({ user: t.userText, assistant: t.answerText! }));

    const agentId = turn.agent ?? Object.keys(deps.agents)[0]!;
    const agent = deps.agents[agentId];
    if (!agent) throw new AgentUnavailable(agentId);
    const ctx = { tenant: m.tenant, sessionId: m.sessionId, turnId: m.turnId };
    const extra = await agent.context?.(ctx);
    const result = await runAgent({
      model: deps.model,
      system: extra ? `${agent.system}\n\n${extra}` : agent.system,
      tools: agent.tools(ctx),
      maxSteps: agent.maxSteps,
      history,
      userText: turn.userText,
      signal: abort.signal,
      sink: {
        text: async (d) => {
          pending += d;
          partial += d;
        },
        toolCall: async (c) => {
          await flush();
          await append({ type: 'tool.call', id: c.id, name: c.name, input: c.input });
        },
        toolResult: async (c, summary, isError) => {
          await append({ type: 'tool.result', id: c.id, name: c.name, summary, isError });
        },
      },
    });
    clearInterval(flusher);
    await flush();
    const ok = await store.finalizeTurn(m, fence, seq + 1, {
      status: 'completed',
      text: result.text,
      citations: result.citations,
    });
    log.info({ turnId: m.turnId, fence, committed: ok }, 'turn completed');
    return 'ack';
  } catch (err) {
    clearInterval(flusher);
    if (err instanceof LeaseLost || abort.signal.aborted) {
      log.warn({ turnId: m.turnId, fence }, 'stopped: another worker owns the turn');
      return 'ack';
    }
    if (err instanceof ProviderError || err instanceof AgentUnavailable || opts.finalAttempt) {
      await flush().catch(() => undefined);
      const code =
        err instanceof ProviderError
          ? err.code
          : err instanceof AgentUnavailable
            ? 'AGENT_UNAVAILABLE'
            : 'INTERNAL';
      const message =
        err instanceof ProviderError
          ? err.code === 'BUDGET_EXHAUSTED'
            ? 'The demo has reached its spending limit. Please come back tomorrow.'
            : err.code === 'MODEL_UNAVAILABLE'
              ? 'The model is unavailable. Please try again.'
              : err.code === 'BAD_RESPONSE' && !partial
                ? 'The model returned no answer. Please try again.'
                : 'The answer was interrupted. Please try again.'
          : err instanceof AgentUnavailable
            ? 'This agent is not running. Start it and try again.'
            : 'Something went wrong.';
      const ok = await store.finalizeTurn(m, fence, seq + 1, {
        status: 'failed',
        code,
        message,
        partialText: partial,
      });
      log.warn({ turnId: m.turnId, fence, code, committed: ok, err }, 'turn failed');
      return 'ack';
    }
    log.error({ turnId: m.turnId, fence, err }, 'turn errored; will retry');
    return 'retry';
  } finally {
    clearInterval(heartbeat);
    clearInterval(flusher);
  }
}
