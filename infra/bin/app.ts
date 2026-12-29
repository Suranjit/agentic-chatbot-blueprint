import { App, Tags } from 'aws-cdk-lib';
import { AppStack } from '../lib/app-stack.js';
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
  fixedCapacity: String(app.node.tryGetContext('fixedCapacity') ?? 'false') === 'true',
  description: 'Agentic chatbot template: durable state (table, queue, bucket, secret, user pool)',
  env: environment(),
});

Tags.of(stack).add('project', 'agentic-chatbot-blueprint');
Tags.of(stack).add('stage', stage);

/**
 * The app on AWS (API, worker, web, CDN): only with `-c domain=...`, so plain synths and the
 * emulator lane need no certificate or web build. `make deploy-app-aws` passes these.
 */
const domain = app.node.tryGetContext('domain') as string | undefined;
const ctxNumber = (key: string, fallback: number) => {
  const v = Number(app.node.tryGetContext(key) ?? fallback);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`context "${key}" must be a positive number`);
  return v;
};

if (domain) {
  if (target !== 'aws') throw new Error('the app stack deploys only with -c target=aws');
  const need = (key: string) => {
    const v = app.node.tryGetContext(key) as string | undefined;
    if (!v) throw new Error(`context "${key}" is required with "domain"`);
    return v;
  };
  const appStack = new AppStack(app, `ChatbotApp-${stage}`, {
    data: stack,
    domain,
    certificateArn: need('certificateArn'),
    frameAncestors: String(app.node.tryGetContext('frameAncestors') ?? '')
      .split(/[\s,]+/)
      .filter(Boolean),
    modelId: need('modelId'),
    webDist: need('webDist'),
    stage,
    limits: {
      turnsPerDay: ctxNumber('turnsPerDay', 100),
      turnsPerVisitorPerDay: ctxNumber('turnsPerVisitorPerDay', 5),
      turnsPerSession: ctxNumber('turnsPerSession', 5),
      requestsPerMinute: ctxNumber('requestsPerMinute', 120),
    },
    // Defaults: Qwen3 32B on-demand prices in us-east-1 (December 2026). The model budget plus
    // about $11/month of fixed cost stays under $20/month; AWS Budgets is the backstop.
    budget: {
      dailyUsd: ctxNumber('budgetDailyUsd', 0.2),
      monthlyUsd: ctxNumber('budgetMonthlyUsd', 6),
      awsMonthlyUsd: ctxNumber('awsBudgetUsd', 16),
      inputPerMillion: ctxNumber('priceInputPerMillion', 0.15),
      outputPerMillion: ctxNumber('priceOutputPerMillion', 0.6),
      maxOutputTokens: ctxNumber('maxOutputTokens', 1024),
    },
    demoUsername: String(app.node.tryGetContext('demoUsername') ?? 'demo'),
    demoTenant: String(app.node.tryGetContext('demoTenant') ?? 'demo'),
    description: 'Agentic chatbot template: API, worker, web app and CDN',
    env: environment(),
  });
  Tags.of(appStack).add('project', 'agentic-chatbot-blueprint');
  Tags.of(appStack).add('stage', stage);
}
