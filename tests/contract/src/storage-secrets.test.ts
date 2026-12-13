/**
 * Documents bucket (spec §3 "Large content", §5) and tool credentials (spec §6).
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { createHash, randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertTarget, outputs, runId } from './env.js';

const s3 = new S3Client({});
let bucket: string;

beforeAll(async () => {
  await assertTarget();
  bucket = (await outputs()).BucketName;
});

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('s3: documents bucket', () => {
  it('round-trips a 1 MiB payload byte for byte under a checksum-addressed key', async () => {
    const data = randomBytes(1024 * 1024);
    const key = `tenants/${runId}/blobs/${sha256(data)}`;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data }));

    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const back = await res.Body!.transformToByteArray();
    expect(sha256(back)).toBe(sha256(data));
    expect(res.ServerSideEncryption).toBe('AES256');
  });

  it('keeps prior versions when a source document is overwritten', async () => {
    const key = `tenants/${runId}/docs/handbook.md`;
    const v1 = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'v1' }));
    const v2 = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'v2' }));
    expect(v1.VersionId).toBeTruthy();
    expect(v2.VersionId).not.toBe(v1.VersionId);

    const old = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: v1.VersionId }),
    );
    expect(await old.Body!.transformToString()).toBe('v1');
  });
});

describe('secretsmanager: tool credential', () => {
  it('returns the generated string secret by ARN', async () => {
    const { ToolSecretArn } = await outputs();
    const res = await new SecretsManagerClient({}).send(
      new GetSecretValueCommand({ SecretId: ToolSecretArn }),
    );
    expect(res.SecretString).toMatch(/^[A-Za-z0-9]{40}$/);
  });
});
