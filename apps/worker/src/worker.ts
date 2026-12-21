import type { ChatStore, Logger, TurnQueue } from '@chatbot/core';
import { parseTurnMessage } from '@chatbot/core';
import type { AgentProfile } from '@chatbot/agent';
import type { ModelProvider } from '@chatbot/providers';
import { processTurn } from './process-turn.js';

export interface WorkerOptions {
  store: ChatStore;
  queue: TurnQueue;
  model: ModelProvider;
  agents: Record<string, AgentProfile>;
  log: Logger;
  workerId: string;
  concurrency?: number;
  /** Long-poll wait; tests use a short one. */
  waitSeconds?: number;
  /** Republish outbox items older than this (a dispatch the API could not send). */
  outboxGraceMs?: number;
  sweepEveryMs?: number;
  leaseMs?: number;
}

/** Messages reaching their third receive are finalized as failed instead of retried. */
const MAX_RECEIVES = 3;
const VISIBILITY_SECONDS = 60;

/** Poll the turn queue and run turns until `signal` aborts; then finish in-flight turns. */
export async function runWorker(o: WorkerOptions, signal: AbortSignal): Promise<void> {
  const concurrency = o.concurrency ?? 4;
  const inFlight = new Set<Promise<void>>();

  const sweep = setInterval(() => {
    void sweepOutbox(o).catch((err: unknown) => o.log.warn({ err }, 'outbox sweep failed'));
  }, o.sweepEveryMs ?? 10_000);

  try {
    while (!signal.aborted) {
      if (inFlight.size >= concurrency) {
        await Promise.race(inFlight);
        continue;
      }
      let messages;
      try {
        messages = await o.queue.receive(concurrency - inFlight.size, o.waitSeconds ?? 20, signal);
      } catch (err) {
        if (signal.aborted) break;
        o.log.warn({ err }, 'receive failed; backing off');
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      for (const msg of messages) {
        const task = handle(
          o,
          msg.Body,
          msg.ReceiptHandle!,
          Number(msg.Attributes?.ApproximateReceiveCount ?? 1),
        )
          .catch((err: unknown) => o.log.error({ err }, 'message handling failed'))
          .finally(() => inFlight.delete(task));
        inFlight.add(task);
      }
    }
  } finally {
    clearInterval(sweep);
    await Promise.allSettled(inFlight);
  }
}

async function handle(
  o: WorkerOptions,
  body: string | undefined,
  receipt: string,
  receives: number,
) {
  const m = parseTurnMessage(body);
  if (!m) {
    o.log.warn('dropping malformed message');
    await o.queue.ack(receipt);
    return;
  }
  const outcome = await processTurn(
    m,
    {
      store: o.store,
      model: o.model,
      agents: o.agents,
      log: o.log,
      workerId: o.workerId,
      ...(o.leaseMs ? { leaseMs: o.leaseMs } : {}),
      onHeartbeat: () => o.queue.extend(receipt, VISIBILITY_SECONDS),
    },
    { finalAttempt: receives >= MAX_RECEIVES },
  );
  if (outcome === 'ack') await o.queue.ack(receipt);
}

/** Republish turns whose dispatch never reached a worker (e.g. the API crashed after commit). */
export async function sweepOutbox(
  o: Pick<WorkerOptions, 'store' | 'queue' | 'log' | 'outboxGraceMs'>,
) {
  const grace = o.outboxGraceMs ?? 15_000;
  const due = await o.store.dueOutbox(new Date(Date.now() - grace));
  for (const item of due) {
    await o.queue.publish(item);
    await o.store.deferOutbox(item, new Date(Date.now() + grace));
    o.log.info({ turnId: item.turnId }, 'republished turn from outbox');
  }
}
