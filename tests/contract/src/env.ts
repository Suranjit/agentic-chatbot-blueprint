import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { randomUUID } from 'node:crypto';

export type Target = 'emulator' | 'aws';

export const EMULATOR_ACCOUNT = '000000000000';

export const target: Target = (() => {
  const t = process.env.TARGET ?? 'emulator';
  if (t !== 'emulator' && t !== 'aws') throw new Error(`TARGET must be emulator|aws, got ${t}`);
  return t;
})();

export const stage = process.env.STAGE ?? 'dev';
export const stackName = `ChatbotData-${stage}`;

/**
 * Refuse to run against the wrong place. On the emulator lane every call must reach the
 * emulator (account 000000000000); on the AWS lane none may.
 */
export async function assertTarget(): Promise<string> {
  const { Account } = await new STSClient({}).send(new GetCallerIdentityCommand({}));
  if (target === 'emulator' && Account !== EMULATOR_ACCOUNT) {
    throw new Error(
      `TARGET=emulator but STS returned account ${Account}: requests would reach real AWS. ` +
        'Source the emulator env file (scripts/emulator.sh env) first.',
    );
  }
  if (target === 'aws' && Account === EMULATOR_ACCOUNT) {
    throw new Error('TARGET=aws but STS returned the emulator account; unset AWS_ENDPOINT_URL.');
  }
  return Account ?? '';
}

export interface StackOutputs {
  TableName: string;
  QueueUrl: string;
  DlqUrl: string;
  BucketName: string;
  ToolSecretArn: string;
  UserPoolId: string;
  UserPoolClientId: string;
}

let cached: Promise<StackOutputs> | undefined;

/** Resource names come from the deployed stack, never from configuration files. */
export function outputs(): Promise<StackOutputs> {
  cached ??= (async () => {
    const res = await new CloudFormationClient({}).send(
      new DescribeStacksCommand({ StackName: stackName }),
    );
    const list = res.Stacks?.[0]?.Outputs ?? [];
    const map = Object.fromEntries(list.map((o) => [o.OutputKey, o.OutputValue]));
    const required: (keyof StackOutputs)[] = [
      'TableName',
      'QueueUrl',
      'DlqUrl',
      'BucketName',
      'ToolSecretArn',
      'UserPoolId',
      'UserPoolClientId',
    ];
    for (const k of required) {
      if (!map[k]) throw new Error(`stack ${stackName} has no output ${k}; deploy it first`);
    }
    return map as unknown as StackOutputs;
  })();
  return cached;
}

/** A per-run prefix keeps parallel runs and reruns from seeing each other's items. */
export const runId = `t-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll for eventually consistent reads (GSIs, DLQ moves) with a bounded deadline. */
export async function eventually<T>(
  fn: () => Promise<T | undefined>,
  { timeoutMs = 30_000, intervalMs = 500 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await sleep(intervalMs);
  }
}
