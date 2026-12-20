import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { DataStack, type Target } from '../lib/data-stack.js';

function synth(target: Target, stage = 'dev') {
  const app = new App();
  const stack = new DataStack(app, `Test-${target}-${stage}`, {
    target,
    stage,
    enablePasswordAuth: stage !== 'prod',
  });
  return Template.fromStack(stack);
}

describe('DataStack', () => {
  it.each(['emulator', 'aws'] as const)('has no asset-backed resources (%s)', (target) => {
    // Lambda-backed custom resources need asset publishing; keep the data stack deployable
    // to the emulator without them.
    const t = synth(target);
    expect(Object.keys(t.findResources('AWS::Lambda::Function'))).toHaveLength(0);
    expect(Object.keys(t.findResources('Custom::S3AutoDeleteObjects'))).toHaveLength(0);
  });

  it('blocks public access and enforces TLS on the bucket', () => {
    const t = synth('aws');
    t.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: Match.objectLike({}),
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      }),
    });
  });

  it('sends poison turns to a DLQ after 3 receives', () => {
    synth('aws').hasResourceProperties('AWS::SQS::Queue', {
      VisibilityTimeout: 60,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
  });

  it('enables point-in-time recovery only on AWS', () => {
    synth('aws').hasResourceProperties('AWS::DynamoDB::GlobalTable', {
      Replicas: Match.arrayWith([
        Match.objectLike({
          PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        }),
      ]),
    });
  });

  it('enables authenticator-app MFA on AWS', () => {
    synth('aws').hasResourceProperties('AWS::Cognito::UserPool', {
      MfaConfiguration: 'OPTIONAL',
      EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
    });
  });

  it('retains data and disables password auth in prod', () => {
    const t = synth('aws', 'prod');
    t.hasResource('AWS::DynamoDB::GlobalTable', { DeletionPolicy: 'Retain' });
    t.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      ExplicitAuthFlows: Match.not(Match.arrayWith(['ALLOW_USER_PASSWORD_AUTH'])),
    });
  });

  it('never puts a secret value in the template', () => {
    const json = JSON.stringify(synth('aws').toJSON());
    expect(json).not.toMatch(/"SecretString"\s*:/);
  });
});
