import { createCognitoVerifier } from '@chatbot/auth';
import { ChatStore, TurnQueue, loadResources, logger } from '@chatbot/core';
// The agents users can pick. Replace these entries with your own agent (docs/your-own-agent.md).
import { supportEntry } from '@chatbot/support';
import { Tau2Client, telecomEntry } from '@chatbot/telecom';
import type { AgentEntry } from '@chatbot/agent';
import { buildServer } from './server.js';

const log = logger('api');
const res = await loadResources();
const verifyToken = createCognitoVerifier({
  region: res.region,
  userPoolId: res.userPoolId,
  clientId: res.userPoolClientId,
  // Set only on the emulator lane; on AWS the keys come from the real Cognito issuer.
  endpointUrl: process.env.AWS_ENDPOINT_URL,
});

const agents: AgentEntry[] = [supportEntry()];
// The τ²-bench telecom agent, when its local service runs (scripts/dev.sh starts it).
if (process.env.TAU2_BRIDGE_URL) {
  const scripted = (process.env.MODEL_PROVIDER ?? 'scripted') === 'scripted';
  agents.push(
    telecomEntry(new Tau2Client(process.env.TAU2_BRIDGE_URL), {
      ...(scripted
        ? {
            modelNote:
              'Needs a real model: restart with MODEL_PROVIDER=ollama OLLAMA_MODEL=qwen3:30b make up.',
          }
        : {}),
    }),
  );
}

const num = (v: string | undefined) => (v ? Number(v) : undefined);
const limits = Object.fromEntries(
  Object.entries({
    turnsPerDay: num(process.env.TURNS_PER_DAY),
    turnsPerVisitorPerDay: num(process.env.TURNS_PER_VISITOR_PER_DAY),
    turnsPerSession: num(process.env.TURNS_PER_SESSION),
    budgetDailyUsd: num(process.env.BUDGET_DAILY_USD),
    requestsPerMinute: num(process.env.REQUESTS_PER_MINUTE),
  }).filter(([, v]) => v),
);

const app = buildServer({
  store: new ChatStore(res.tableName),
  queue: new TurnQueue(res.queueUrl),
  verify: async (token) => {
    const id = await verifyToken(token);
    return { tenant: id.tenant, subject: id.subject };
  },
  log,
  agents,
  // Public demo (the AWS app stack sets these): a shared login and spending caps.
  ...(process.env.DEMO_USERNAME && process.env.DEMO_PASSWORD
    ? { demo: { username: process.env.DEMO_USERNAME, password: process.env.DEMO_PASSWORD } }
    : {}),
  ...(process.env.SHARED_TENANT ? { sharedTenant: process.env.SHARED_TENANT } : {}),
  limits,
  viewerAddressHeader: process.env.TRUST_CLOUDFRONT_VIEWER_ADDRESS === 'true',
  ...(process.env.POLL_MS ? { pollMs: Number(process.env.POLL_MS) } : {}),
  publicConfig: {
    region: res.region,
    userPoolClientId: res.userPoolClientId,
    cognitoUrl:
      process.env.COGNITO_PUBLIC_URL ?? `https://cognito-idp.${res.region}.amazonaws.com/`,
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void app.close());
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 8080) });
