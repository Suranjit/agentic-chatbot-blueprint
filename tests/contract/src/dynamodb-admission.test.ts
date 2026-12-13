/**
 * Turn admission (spec §2.2, §11 "Submit or retry"): one transaction writes the turn, the
 * idempotency receipt, the session's active-turn slot and an outbox item. The API tells a
 * duplicate submission from a busy session by the positional CancellationReasons.
 */
import {
  DynamoDBClient,
  GetItemCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
  type TransactWriteItem,
} from '@aws-sdk/client-dynamodb';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertTarget, outputs, runId } from './env.js';

const ddb = new DynamoDBClient({});
let table: string;

beforeAll(async () => {
  await assertTarget();
  table = (await outputs()).TableName;
});

const s = (v: string) => ({ S: v });

/** Item order is part of the contract: the API maps CancellationReasons by index. */
function admission(session: string, turn: string, idemKey: string): TransactWriteItem[] {
  const now = new Date().toISOString();
  return [
    {
      Put: {
        TableName: table,
        Item: { pk: s(`SESSION#${session}`), sk: s(`TURN#${turn}`), status: s('accepted') },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
    {
      Put: {
        TableName: table,
        Item: { pk: s(`IDEM#${session}#${idemKey}`), sk: s('RECEIPT'), turnId: s(turn) },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
    {
      Update: {
        TableName: table,
        Key: { pk: s(`SESSION#${session}`), sk: s('META') },
        UpdateExpression: 'SET activeTurnId = :t, updatedAt = :now',
        ConditionExpression: 'attribute_not_exists(activeTurnId)',
        ExpressionAttributeValues: { ':t': s(turn), ':now': s(now) },
      },
    },
    {
      Put: {
        TableName: table,
        Item: { pk: s(`OUTBOX#${session}#${turn}`), sk: s('OUTBOX'), dueAt: s(now) },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
  ];
}

const RECEIPT = 1;
const SLOT = 2;

async function cancellationCodes(items: TransactWriteItem[]): Promise<string[]> {
  try {
    await ddb.send(new TransactWriteItemsCommand({ TransactItems: items }));
  } catch (err) {
    expect(err).toBeInstanceOf(TransactionCanceledException);
    const reasons = (err as TransactionCanceledException).CancellationReasons ?? [];
    return reasons.map((r) => r.Code ?? 'None');
  }
  throw new Error('expected TransactionCanceledException');
}

async function get(pk: string, sk: string) {
  const r = await ddb.send(
    new GetItemCommand({
      TableName: table,
      Key: { pk: s(pk), sk: s(sk) },
      ConsistentRead: true,
    }),
  );
  return r.Item;
}

describe('dynamodb: turn admission transaction', () => {
  it('commits turn, receipt, slot and outbox together', async () => {
    const session = `${runId}-a`;
    await ddb.send(
      new TransactWriteItemsCommand({ TransactItems: admission(session, 't1', 'k1') }),
    );

    expect((await get(`SESSION#${session}`, 'TURN#t1'))?.status?.S).toBe('accepted');
    expect((await get(`IDEM#${session}#k1`, 'RECEIPT'))?.turnId?.S).toBe('t1');
    expect((await get(`SESSION#${session}`, 'META'))?.activeTurnId?.S).toBe('t1');
    expect(await get(`OUTBOX#${session}#t1`, 'OUTBOX')).toBeDefined();
  });

  it('reports a duplicate idempotency key at the receipt position and writes nothing', async () => {
    const session = `${runId}-b`;
    await ddb.send(
      new TransactWriteItemsCommand({ TransactItems: admission(session, 't1', 'k1') }),
    );

    const codes = await cancellationCodes(admission(session, 't2', 'k1'));
    expect(codes[RECEIPT]).toBe('ConditionalCheckFailed');
    expect(await get(`SESSION#${session}`, 'TURN#t2')).toBeUndefined();
    expect(await get(`OUTBOX#${session}#t2`, 'OUTBOX')).toBeUndefined();
  });

  it('reports a busy session at the slot position (condition on a non-key attribute)', async () => {
    const session = `${runId}-c`;
    await ddb.send(
      new TransactWriteItemsCommand({ TransactItems: admission(session, 't1', 'k1') }),
    );

    const codes = await cancellationCodes(admission(session, 't2', 'k2'));
    expect(codes[SLOT]).toBe('ConditionalCheckFailed');
    expect(codes[RECEIPT]).toBe('None');
    expect(await get(`IDEM#${session}#k2`, 'RECEIPT')).toBeUndefined();
    expect((await get(`SESSION#${session}`, 'META'))?.activeTurnId?.S).toBe('t1');
  });
});
