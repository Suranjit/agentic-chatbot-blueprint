import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppStack } from '../lib/app-stack.js';
import { DataStack } from '../lib/data-stack.js';

function synth() {
  const app = new App();
  const env = { account: '111111111111', region: 'us-east-1' };
  const data = new DataStack(app, 'Data', {
    target: 'aws',
    stage: 'test',
    enablePasswordAuth: true,
    env,
  });
  const webDist = mkdtempSync(join(tmpdir(), 'web-'));
  writeFileSync(join(webDist, 'index.html'), '<!doctype html>');
  const stack = new AppStack(app, 'App', {
    data,
    domain: 'chat.example.com',
    certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/abc',
    frameAncestors: ['https://example.com'],
    modelId: 'qwen.qwen3-32b-v1:0',
    webDist,
    stage: 'test',
    limits: {
      turnsPerDay: 100,
      turnsPerVisitorPerDay: 5,
      turnsPerSession: 5,
      requestsPerMinute: 120,
    },
    budget: {
      dailyUsd: 0.2,
      monthlyUsd: 6,
      awsMonthlyUsd: 16,
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
      maxOutputTokens: 1024,
    },
    demoUsername: 'demo',
    demoTenant: 'demo',
    env,
  });
  return Template.fromStack(stack);
}

describe('AppStack', () => {
  const t = synth();

  it('has no NAT gateway, load balancer or Fargate service (fixed cost)', () => {
    for (const type of [
      'AWS::EC2::NatGateway',
      'AWS::ElasticLoadBalancingV2::LoadBalancer',
      'AWS::ECS::Service',
    ]) {
      expect(Object.keys(t.findResources(type))).toHaveLength(0);
    }
    t.hasResourceProperties('AWS::EC2::Instance', {
      InstanceType: 't4g.micro',
      CreditSpecification: { CPUCredits: 'standard' },
    });
  });

  it('admits only CloudFront to the instance, on the API port', () => {
    const inline = Object.values(t.findResources('AWS::EC2::SecurityGroup')).flatMap(
      (r) => (r.Properties.SecurityGroupIngress ?? []) as Record<string, unknown>[],
    );
    const separate = Object.values(t.findResources('AWS::EC2::SecurityGroupIngress')).map(
      (r) => r.Properties as Record<string, unknown>,
    );
    const ingress = [...inline, ...separate];
    expect(ingress).toHaveLength(1);
    expect(ingress[0]).toMatchObject({ FromPort: 8080, ToPort: 8080 });
    expect(ingress[0]!.SourcePrefixListId).toBeDefined();
  });

  it('stops the instance when the AWS budget is reached', () => {
    t.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 16, Unit: 'USD' }, TimeUnit: 'MONTHLY' }),
    });
    t.hasResourceProperties('AWS::Budgets::BudgetsAction', {
      ActionType: 'RUN_SSM_DOCUMENTS',
      ApprovalModel: 'AUTOMATIC',
      Definition: { SsmActionDefinition: Match.objectLike({ Subtype: 'STOP_EC2_INSTANCES' }) },
    });
  });

  it('passes the caps to the containers and keeps the demo password out of the template', () => {
    const ud = JSON.stringify(t.findResources('AWS::EC2::Instance'));
    for (const v of [
      'TURNS_PER_DAY=100',
      'TURNS_PER_VISITOR_PER_DAY=5',
      'TURNS_PER_SESSION=5',
      'BUDGET_DAILY_USD=0.2',
      'BUDGET_MONTHLY_USD=6',
      'BEDROCK_MODEL_ID=qwen.qwen3-32b-v1:0',
    ]) {
      expect(ud).toContain(v);
    }
    expect(ud).not.toMatch(/DEMO_PASSWORD=[A-Za-z0-9]{20}/);
  });

  it('lets only the listed pages frame the app', () => {
    t.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({
            ContentSecurityPolicy: Match.stringLikeRegexp(
              "frame-ancestors 'self' https://example.com",
            ),
          }),
        }),
      }),
    });
  });

  it('sends /v1 to the API without caching', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: ['chat.example.com'],
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/v1/*',
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
          }),
        ]),
      }),
    });
  });
});
