import { ChatStore, TurnQueue, loadResources, logger } from '@chatbot/core';
// The agents this worker runs. To run your own, add your AgentProfile here (docs/your-own-agent.md).
import type { AgentProfile } from '@chatbot/agent';
import { supportAgent, supportModelFromEnv } from '@chatbot/support';
import { Tau2Client, telecomAgent } from '@chatbot/telecom';
import { hostname } from 'node:os';
import { runWorker } from './worker.js';

const log = logger('worker');
const res = await loadResources();
const model = supportModelFromEnv();
const agents: Record<string, AgentProfile> = { support: supportAgent() };
if (process.env.TAU2_BRIDGE_URL) {
  // The τ²-bench telecom agent: its policy and tools come from the local bridge.
  agents.telecom = await telecomAgent(new Tau2Client(process.env.TAU2_BRIDGE_URL));
}
const controller = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    log.info('shutting down after in-flight turns');
    controller.abort();
  });
}

log.info({ model: model.id, agents: Object.keys(agents) }, 'worker started');
await runWorker(
  {
    store: new ChatStore(res.tableName),
    queue: new TurnQueue(res.queueUrl),
    model,
    agents,
    log,
    workerId: `${hostname()}-${process.pid}`,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4),
  },
  controller.signal,
);
log.info('worker stopped');
