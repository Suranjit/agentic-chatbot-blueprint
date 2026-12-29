import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_s3 as s3,
  aws_secretsmanager as secretsmanager,
  aws_sqs as sqs,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

export type Target = 'emulator' | 'aws';

export interface DataStackProps extends StackProps {
  /** Where this stack is deployed. Only used for settings the emulator does not model. */
  readonly target: Target;
  /** `prod` retains data on stack deletion; any other stage is disposable. */
  readonly stage: string;
  /**
   * Enable USER_PASSWORD_AUTH on the app client. The contract and e2e suites sign in with it.
   * Turn it off for production stages that only use the hosted, PKCE-based login.
   */
  readonly enablePasswordAuth: boolean;
  /**
   * Fixed table throughput instead of on-demand: a hard ceiling on DynamoDB cost, for a public
   * demo. The defaults fit in DynamoDB's always-free 25 read and 25 write capacity units.
   */
  readonly fixedCapacity?: boolean;
}

/**
 * Durable state for the chatbot: the single DynamoDB table (turns, idempotency receipts,
 * session slots, outbox, event journal), the turn queue and its DLQ, the documents bucket,
 * the tool secret and the user pool.
 *
 * This stack deploys unchanged to AWS Emulator and to an AWS account. Keep it free of
 * asset-backed custom resources (e.g. `autoDeleteObjects`) so it deploys without Lambda.
 */
export class DataStack extends Stack {
  readonly table: dynamodb.TableV2;
  readonly queue: sqs.Queue;
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);

    const isProd = props.stage === 'prod';
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // ── Single table ──────────────────────────────────────────────────────────────
    // Keys are generic so one table serves every access pattern in docs/data-model.md.
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: props.fixedCapacity
        ? dynamodb.Billing.provisioned({
            readCapacity: dynamodb.Capacity.fixed(15),
            // Write capacity can only be autoscaled; the maximum is still a hard ceiling.
            writeCapacity: dynamodb.Capacity.autoscaled({ minCapacity: 5, maxCapacity: 15 }),
          })
        : dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'expiresAt',
      // Point-in-time recovery is a production durability control; the emulator keeps
      // state in memory only, so there is nothing to recover there.
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: props.target === 'aws' },
      deletionProtection: isProd,
      removalPolicy,
      globalSecondaryIndexes: [
        {
          indexName: 'gsi1',
          partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING },
          ...(props.fixedCapacity
            ? {
                readCapacity: dynamodb.Capacity.fixed(5),
                writeCapacity: dynamodb.Capacity.autoscaled({ minCapacity: 1, maxCapacity: 5 }),
              }
            : {}),
        },
      ],
    });

    // ── Turn dispatch queue ───────────────────────────────────────────────────────
    const dlq = new sqs.Queue(this, 'TurnsDlq', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy,
    });
    const queue = new sqs.Queue(this, 'TurnsQueue', {
      visibilityTimeout: Duration.seconds(60),
      receiveMessageWaitTime: Duration.seconds(20),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
      removalPolicy,
    });

    // ── Documents and large payloads ──────────────────────────────────────────────
    const bucket = new s3.Bucket(this, 'DocsBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy,
    });

    // ── Tool credential (value generated, never in source or outputs) ────────────
    const toolSecret = new secretsmanager.Secret(this, 'ToolApiKey', {
      description: 'API key used by the example REST tool adapter',
      generateSecretString: { passwordLength: 40, excludePunctuation: true },
      removalPolicy,
    });

    // ── Identity ──────────────────────────────────────────────────────────────────
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: false,
      signInAliases: { username: true, email: true },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: false,
      },
      // Workaround: AWS Emulator 1.0.1340 rejects a CloudFormation user pool with
      // authenticator-app-only MFA (it asks for SMS config, which real AWS does not).
      // Remove the emulator branch once the emulator is fixed. See docs/emulator-compatibility.md.
      ...(props.target === 'aws'
        ? { mfa: cognito.Mfa.OPTIONAL, mfaSecondFactor: { sms: false, otp: true } }
        : { mfa: cognito.Mfa.OFF }),
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      customAttributes: {
        tenant: new cognito.StringAttribute({ mutable: false, minLen: 1, maxLen: 64 }),
      },
      removalPolicy,
    });
    const client = userPool.addClient('WebClient', {
      generateSecret: false,
      authFlows: { userSrp: true, userPassword: props.enablePasswordAuth },
      accessTokenValidity: Duration.minutes(15),
      idTokenValidity: Duration.minutes(15),
      refreshTokenValidity: Duration.days(1),
      preventUserExistenceErrors: true,
    });

    this.table = table;
    this.queue = queue;
    this.userPool = userPool;
    this.userPoolClient = client;

    // ── Outputs consumed by services and the contract tests ──────────────────────
    const out = (name: string, value: string) => new CfnOutput(this, name, { value });
    out('TableName', table.tableName);
    out('QueueUrl', queue.queueUrl);
    out('DlqUrl', dlq.queueUrl);
    out('BucketName', bucket.bucketName);
    out('ToolSecretArn', toolSecret.secretArn);
    out('UserPoolId', userPool.userPoolId);
    out('UserPoolClientId', client.userPoolClientId);
  }
}
