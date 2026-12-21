import { createCognitoVerifier } from '@chatbot/auth';
import { ChatStore, TurnQueue, loadResources, logger } from '@chatbot/core';
// The example agent's sample tickets, offered in the web app. Remove for your own agent.
import { demoTickets } from '@chatbot/support';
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

const app = buildServer({
  store: new ChatStore(res.tableName),
  queue: new TurnQueue(res.queueUrl),
  verify: async (token) => {
    const id = await verifyToken(token);
    return { tenant: id.tenant, subject: id.subject };
  },
  log,
  tickets: demoTickets().map(({ id, customer, priority, subject }) => ({
    id,
    customer,
    priority,
    subject,
  })),
  publicConfig: {
    region: res.region,
    userPoolClientId: res.userPoolClientId,
    cognitoUrl:
      process.env.COGNITO_PUBLIC_URL ?? `https://cognito-idp.${res.region}.amazonaws.com/`,
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void app.close());
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 8080) });
