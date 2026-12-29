import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_budgets as budgets,
  aws_certificatemanager as acm,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_ec2 as ec2,
  aws_ecr_assets as ecrAssets,
  aws_iam as iam,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_secretsmanager as secretsmanager,
  aws_sns as sns,
  custom_resources as cr,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataStack } from './data-stack.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export interface AppStackProps extends StackProps {
  readonly data: DataStack;
  /** The chat app's hostname, e.g. chat.example.com. */
  readonly domain: string;
  /** ACM certificate for `domain`, in us-east-1 (CloudFront requires it). */
  readonly certificateArn: string;
  /** Pages allowed to show the app in a frame, e.g. https://example.com. */
  readonly frameAncestors: string[];
  /** Bedrock model or inference profile ID. */
  readonly modelId: string;
  /** Built web app (apps/web/dist). */
  readonly webDist: string;
  readonly stage: string;
  /** Turn caps for a public demo. */
  readonly limits: {
    turnsPerDay: number;
    turnsPerVisitorPerDay: number;
    turnsPerSession: number;
    requestsPerMinute: number;
  };
  /**
   * Spending caps. The app enforces the model budget per day and month in real time; AWS Budgets
   * stops the instance if the month's bill for this stack's services passes `awsMonthlyUsd`.
   */
  readonly budget: {
    dailyUsd: number;
    monthlyUsd: number;
    awsMonthlyUsd: number;
    inputPerMillion: number;
    outputPerMillion: number;
    maxOutputTokens: number;
  };
  /** Username of the shared demo account (its password is generated here). */
  readonly demoUsername: string;
  readonly demoTenant: string;
}

/**
 * The chatbot on AWS, sized for a public demo with a hard monthly cost ceiling: the API and
 * worker on one small instance that only CloudFront can reach (a VPC origin), and the web app in
 * S3. CloudFront serves both on one hostname, so the browser talks to a single origin and needs
 * no CORS. Fixed cost is about $11/month (instance, its public IPv4 address, disk, secrets);
 * model spend is capped by the worker (see BudgetOptions in @chatbot/providers).
 */
export class AppStack extends Stack {
  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);
    const { data } = props;

    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
    });

    // ── Shared demo login ─────────────────────────────────────────────────────────
    // The password is served to the web app's "Try the demo" button, so it is not a secret from
    // visitors; it is generated so it never sits in the repository. scripts/aws-demo-user.ts
    // creates the Cognito user with it.
    const demoPassword = new secretsmanager.Secret(this, 'DemoPassword', {
      description: 'Password of the shared demo account',
      generateSecretString: {
        passwordLength: 24,
        excludePunctuation: true,
        requireEachIncludedType: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ── API and worker: one small ARM instance ───────────────────────────────────
    // A public demo must cost under a fixed amount per month, so this runs both containers on
    // a t4g.micro (about $6/month) instead of Fargate behind a load balancer (about $35/month).
    // It sits in a public subnet for outbound calls (Bedrock, DynamoDB, SQS, Cognito) without a
    // NAT gateway; its security group admits only CloudFront, and only on the API port.
    const image = new ecrAssets.DockerImageAsset(this, 'Image', {
      directory: ROOT,
      file: 'docker/app/Dockerfile',
      platform: ecrAssets.Platform.LINUX_ARM64,
    });
    const role = new iam.Role(this, 'InstanceRole', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      // Shell access through Session Manager; there is no SSH key and no SSH port.
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],
    });
    image.repository.grantPull(role);
    demoPassword.grantRead(role);
    data.table.grantReadWriteData(role);
    data.queue.grantSendMessages(role);
    data.queue.grantConsumeMessages(role);
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [`arn:aws:bedrock:${this.region}::foundation-model/${props.modelId}`],
      }),
    );
    const apiLogs = new logs.LogGroup(this, 'ApiLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const workerLogs = new logs.LogGroup(this, 'WorkerLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    apiLogs.grantWrite(role);
    workerLogs.grantWrite(role);

    const common = {
      TARGET: 'aws',
      AWS_REGION: this.region,
      TABLE_NAME: data.table.tableName,
      QUEUE_URL: data.queue.queueUrl,
      USER_POOL_ID: data.userPool.userPoolId,
      USER_POOL_CLIENT_ID: data.userPoolClient.userPoolClientId,
      LOG_LEVEL: 'warn',
      BUDGET_DAILY_USD: String(props.budget.dailyUsd),
    };
    const apiEnv = {
      ...common,
      HOST: '0.0.0.0',
      PORT: '8080',
      POLL_MS: '500',
      DEMO_USERNAME: props.demoUsername,
      SHARED_TENANT: props.demoTenant,
      TRUST_CLOUDFRONT_VIEWER_ADDRESS: 'true',
      TURNS_PER_DAY: String(props.limits.turnsPerDay),
      TURNS_PER_VISITOR_PER_DAY: String(props.limits.turnsPerVisitorPerDay),
      TURNS_PER_SESSION: String(props.limits.turnsPerSession),
      REQUESTS_PER_MINUTE: String(props.limits.requestsPerMinute),
    };
    const workerEnv = {
      ...common,
      MODEL_PROVIDER: 'bedrock',
      BEDROCK_MODEL_ID: props.modelId,
      BUDGET_MONTHLY_USD: String(props.budget.monthlyUsd),
      PRICE_INPUT_PER_MILLION: String(props.budget.inputPerMillion),
      PRICE_OUTPUT_PER_MILLION: String(props.budget.outputPerMillion),
      MAX_OUTPUT_TOKENS: String(props.budget.maxOutputTokens),
      WORKER_CONCURRENCY: '2',
    };
    const envFile = (env: Record<string, string>) =>
      Object.entries(env)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n');
    const run = (name: string, dir: string, group: logs.LogGroup, extra = '') =>
      [
        // Host networking: the containers reach the instance metadata service (their AWS
        // credentials) without the extra hop that IMDSv2's default hop limit of 1 blocks.
        `docker run -d --name ${name} --network host --restart unless-stopped --env-file /etc/chatbot/${name}.env`,
        `--log-driver awslogs --log-opt awslogs-region=${this.region}`,
        `--log-opt awslogs-group=${group.logGroupName} -w /app/apps/${dir} ${extra}`,
        `--memory 400m ${image.imageUri}`,
      ].join(' ');

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'set -euo pipefail',
      'dnf install -y docker',
      'systemctl enable --now docker',
      // 1 GB of swap: two Node processes on a 1 GB instance.
      'fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile',
      'install -d -m 700 /etc/chatbot',
      `cat > /etc/chatbot/api.env <<'ENV'\n${envFile(apiEnv)}\nENV`,
      `cat > /etc/chatbot/worker.env <<'ENV'\n${envFile(workerEnv)}\nENV`,
      // The demo password is read at boot from Secrets Manager; it never appears in the template.
      `echo "DEMO_PASSWORD=$(aws secretsmanager get-secret-value --region ${this.region} --secret-id ${demoPassword.secretArn} --query SecretString --output text)" >> /etc/chatbot/api.env`,
      'chmod 600 /etc/chatbot/*.env',
      `aws ecr get-login-password --region ${this.region} | docker login --username AWS --password-stdin ${this.account}.dkr.ecr.${this.region}.amazonaws.com`,
      run('api', 'api', apiLogs),
      run('worker', 'worker', workerLogs),
    );

    const sg = new ec2.SecurityGroup(this, 'InstanceSg', {
      vpc,
      description: 'Chatbot API: only CloudFront, only port 8080',
      allowAllOutbound: true,
    });
    const instance = new ec2.Instance(this, 'Instance', {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      associatePublicIpAddress: true,
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({
        cpuType: ec2.AmazonLinuxCpuType.ARM_64,
      }),
      role,
      securityGroup: sg,
      userData,
      // A new image (or setting) replaces the instance, so it always boots the current version.
      userDataCausesReplacement: true,
      requireImdsv2: true,
      blockDevices: [
        {
          deviceName: '/dev/xvda',
          volume: ec2.BlockDeviceVolume.ebs(8, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
          }),
        },
      ],
      // t4g in "unlimited" mode can bill for extra CPU credits; standard mode cannot.
      creditSpecification: ec2.CpuCredits.STANDARD,
    });
    const prefixList = new cr.AwsCustomResource(this, 'CloudFrontPrefixList', {
      onUpdate: {
        service: 'ec2',
        action: 'describeManagedPrefixLists',
        parameters: {
          Filters: [
            { Name: 'prefix-list-name', Values: ['com.amazonaws.global.cloudfront.origin-facing'] },
          ],
        },
        physicalResourceId: cr.PhysicalResourceId.of('cloudfront-origin-facing'),
      },
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: ['*'] }),
      installLatestAwsSdk: false,
    });
    sg.addIngressRule(
      ec2.Peer.prefixList(prefixList.getResponseField('PrefixLists.0.PrefixListId')),
      ec2.Port.tcp(8080),
      'CloudFront VPC origin',
    );

    // ── AWS-level backstop: stop the instance if the month's bill passes the limit ──
    // The app's own limits are the real-time cap; AWS Budgets reports with a delay of hours, so
    // this is a second line that holds even if the app misbehaves. The budget counts the
    // services this stack uses (the account may have unrelated costs).
    const alerts = new sns.Topic(this, 'BudgetAlerts', { displayName: 'Chatbot demo budget' });
    alerts.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ['sns:Publish'],
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        resources: [alerts.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    );
    const budgetName = `chatbot-${props.stage}`;
    const budget = new budgets.CfnBudget(this, 'Budget', {
      budget: {
        budgetName,
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.budget.awsMonthlyUsd, unit: 'USD' },
        costFilters: {
          Service: [
            'Amazon Bedrock',
            'Amazon Elastic Compute Cloud - Compute',
            'EC2 - Other',
            'Amazon DynamoDB',
            'Amazon CloudFront',
            'Amazon Simple Storage Service',
            'Amazon Simple Queue Service',
            'AWS Secrets Manager',
            'Amazon Cognito',
            'AmazonCloudWatch',
          ],
        },
      },
      notificationsWithSubscribers: [50, 80].map((threshold) => ({
        notification: {
          notificationType: 'ACTUAL',
          comparisonOperator: 'GREATER_THAN',
          threshold,
          thresholdType: 'PERCENTAGE',
        },
        subscribers: [{ subscriptionType: 'SNS', address: alerts.topicArn }],
      })),
    });
    const budgetRole = new iam.Role(this, 'BudgetActionRole', {
      assumedBy: new iam.ServicePrincipal('budgets.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'AWSBudgetsActions_RolePolicyForResourceAdministrationWithSSM',
        ),
      ],
    });
    const stop = new budgets.CfnBudgetsAction(this, 'StopAtLimit', {
      budgetName,
      actionType: 'RUN_SSM_DOCUMENTS',
      actionThreshold: { type: 'PERCENTAGE', value: 100 },
      approvalModel: 'AUTOMATIC',
      notificationType: 'ACTUAL',
      executionRoleArn: budgetRole.roleArn,
      definition: {
        ssmActionDefinition: {
          subtype: 'STOP_EC2_INSTANCES',
          region: this.region,
          instanceIds: [instance.instanceId],
        },
      },
      subscribers: [{ type: 'SNS', address: alerts.topicArn }],
    });
    stop.node.addDependency(budget);

    // ── Web app and CDN ───────────────────────────────────────────────────────────
    const site = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const cognitoUrl = `https://cognito-idp.${this.region}.amazonaws.com`;
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'Headers', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: [
            "default-src 'self'",
            `connect-src 'self' ${cognitoUrl}`,
            "img-src 'self' data:",
            "style-src 'self' 'unsafe-inline'",
            "object-src 'none'",
            "base-uri 'none'",
            `frame-ancestors 'self' ${props.frameAncestors.join(' ')}`,
          ].join('; '),
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: false,
          override: true,
        },
        contentTypeOptions: { override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
    });
    const api: cloudfront.BehaviorOptions = {
      origin: origins.VpcOrigin.withEc2Instance(instance, {
        protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
        httpPort: 8080,
        readTimeout: Duration.seconds(60),
      }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // Includes CloudFront-Viewer-Address, the per-visitor limit's key.
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_AND_CLOUDFRONT_2022,
      responseHeadersPolicy: headers,
    };
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      domainNames: [props.domain],
      certificate: acm.Certificate.fromCertificateArn(this, 'Cert', props.certificateArn),
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
      },
      additionalBehaviors: { '/v1/*': api, '/healthz': api },
    });

    new s3deploy.BucketDeployment(this, 'Web', {
      destinationBucket: site,
      sources: [s3deploy.Source.asset(props.webDist)],
      distribution,
      distributionPaths: ['/*'],
    });

    new CfnOutput(this, 'Url', { value: `https://${props.domain}` });
    new CfnOutput(this, 'CloudFrontDomain', {
      value: distribution.distributionDomainName,
      description: `Point a CNAME for ${props.domain} here`,
    });
    new CfnOutput(this, 'DemoPasswordArn', { value: demoPassword.secretArn });
    new CfnOutput(this, 'DemoUsername', { value: props.demoUsername });
    new CfnOutput(this, 'DemoTenant', { value: props.demoTenant });
  }
}
