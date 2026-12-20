import { describe, expect, it } from 'vitest';
import { SAFE_ID, keys, loadResources, newId, parseTurnMessage } from '../src/index.js';

describe('newId', () => {
  it('sorts by creation time and is safe inside keys', () => {
    const a = newId(1_000);
    const b = newId(2_000);
    expect(a < b).toBe(true);
    expect(SAFE_ID.test(a)).toBe(true);
  });
});

describe('keys', () => {
  it('starts every user-data key with the tenant', () => {
    expect(keys.sessionPk('acme', 's1')).toBe('T#acme#S#s1');
    expect(keys.receiptPk('acme', 's1', 'k')).toBe('T#acme#S#s1#K#k');
    expect(keys.journalPk('acme', 't1')).toBe('T#acme#TURN#t1');
    expect(keys.userSessionsGsiPk('acme', 'u1')).toBe('T#acme#U#u1');
  });
  it('pads journal sequence numbers so they sort as strings', () => {
    expect(keys.seqSk(9) < keys.seqSk(10)).toBe(true);
  });
});

describe('SAFE_ID', () => {
  it('rejects key separators and oversized ids', () => {
    expect(SAFE_ID.test('a#b')).toBe(false);
    expect(SAFE_ID.test('x'.repeat(65))).toBe(false);
  });
});

describe('parseTurnMessage', () => {
  it('accepts a well-formed message and drops anything else', () => {
    expect(parseTurnMessage('{"tenant":"t","sessionId":"s","turnId":"u","x":1}')).toEqual({
      tenant: 't',
      sessionId: 's',
      turnId: 'u',
    });
    expect(parseTurnMessage('{"tenant":"t"}')).toBeUndefined();
    expect(parseTurnMessage('not json')).toBeUndefined();
  });
});

describe('loadResources', () => {
  it('uses environment variables when all are set, without calling AWS', async () => {
    await expect(
      loadResources({
        AWS_REGION: 'us-east-1',
        TABLE_NAME: 't',
        QUEUE_URL: 'q',
        USER_POOL_ID: 'p',
        USER_POOL_CLIENT_ID: 'c',
      }),
    ).resolves.toEqual({
      tableName: 't',
      queueUrl: 'q',
      userPoolId: 'p',
      userPoolClientId: 'c',
      region: 'us-east-1',
    });
  });
  it('needs a region', async () => {
    await expect(loadResources({})).rejects.toThrow(/AWS_REGION/);
  });
});
