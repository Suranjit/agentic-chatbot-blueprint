import { ChatStore, TurnQueue, loadResources, logger } from '@chatbot/core';
import { supportModelFromEnv } from '@chatbot/support';
import { hostname } from 'node:os';
import { runWorker } from './worker.js';

const log = logger('worker');
const res = await loadResources();
const model = supportModelFromEnv();
const controller = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    log.info('shutting down after in-flight turns');
    controller.abort();
  });
}

log.info({ model: model.id }, 'worker started');
await runWorker(
  {
    store: new ChatStore(res.tableName),
    queue: new TurnQueue(res.queueUrl),
    model,
    log,
    workerId: `${hostname()}-${process.pid}`,
    concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4),
  },
  controller.signal,
);
log.info('worker stopped');
