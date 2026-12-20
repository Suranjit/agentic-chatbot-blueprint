import { App, Tags } from 'aws-cdk-lib';
import { DataStack, type Target } from '../lib/data-stack.js';

const app = new App();

/** Account and region come from the environment: the emulator env file, or your AWS profile. */
function environment(): { account?: string; region?: string } {
  const account = process.env.CDK_DEFAULT_ACCOUNT;
  const region = process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION;
  return { ...(account ? { account } : {}), ...(region ? { region } : {}) };
}

const target = (app.node.tryGetContext('target') ?? 'emulator') as string;
if (target !== 'emulator' && target !== 'aws') {
  throw new Error(`context "target" must be "emulator" or "aws", got "${target}"`);
}
const stage = (app.node.tryGetContext('stage') ?? 'dev') as string;
const enablePasswordAuth =
  String(app.node.tryGetContext('enablePasswordAuth') ?? 'true') === 'true';

const stack = new DataStack(app, `ChatbotData-${stage}`, {
  target: target as Target,
  stage,
  enablePasswordAuth,
  description: 'Agentic chatbot template: durable state (table, queue, bucket, secret, user pool)',
  env: environment(),
});

Tags.of(stack).add('project', 'agentic-chatbot-blueprint');
Tags.of(stack).add('stage', stage);
