import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';

export interface Resources {
  tableName: string;
  queueUrl: string;
  userPoolId: string;
  userPoolClientId: string;
  region: string;
}

const ENV_KEYS = {
  tableName: 'TABLE_NAME',
  queueUrl: 'QUEUE_URL',
  userPoolId: 'USER_POOL_ID',
  userPoolClientId: 'USER_POOL_CLIENT_ID',
} as const;

const OUTPUT_KEYS = {
  tableName: 'TableName',
  queueUrl: 'QueueUrl',
  userPoolId: 'UserPoolId',
  userPoolClientId: 'UserPoolClientId',
} as const;

/**
 * Resource names come from the environment when set (containers on AWS), otherwise from the
 * outputs of the deployed `ChatbotData-<STAGE>` stack. Never from code.
 */
export async function loadResources(env: NodeJS.ProcessEnv = process.env): Promise<Resources> {
  const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION;
  if (!region) throw new Error('AWS_REGION is not set');

  const fromEnv = Object.fromEntries(
    Object.entries(ENV_KEYS).map(([k, e]) => [k, env[e]]),
  ) as Record<keyof typeof ENV_KEYS, string | undefined>;
  if (Object.values(fromEnv).every(Boolean)) {
    return { ...(fromEnv as Record<keyof typeof ENV_KEYS, string>), region };
  }

  const stack = `ChatbotData-${env.STAGE ?? 'dev'}`;
  const res = await new CloudFormationClient({}).send(
    new DescribeStacksCommand({ StackName: stack }),
  );
  const outputs = Object.fromEntries(
    (res.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
  );
  const out = {} as Record<keyof typeof OUTPUT_KEYS, string>;
  for (const [k, o] of Object.entries(OUTPUT_KEYS) as [keyof typeof OUTPUT_KEYS, string][]) {
    const v = fromEnv[k] ?? outputs[o];
    if (!v) throw new Error(`stack ${stack} has no output ${o}; deploy it first`);
    out[k] = v;
  }
  return { ...out, region };
}
