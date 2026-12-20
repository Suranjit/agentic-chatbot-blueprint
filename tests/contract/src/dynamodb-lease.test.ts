/**
 * Fenced worker lease (spec §2.3, §11 "Lease and finalization"): a claim succeeds only when no
 * lease exists or the caller's fence is higher; a stale worker's write is rejected.
 */
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
  UpdateItemCommand,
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
const n = (v: number) => ({ N: String(v) });

function claim(turnKey: { pk: { S: string }; sk: { S: string } }, fence: number, worker: string) {
  return new UpdateItemCommand({
    TableName: table,
    Key: turnKey,
    UpdateExpression: 'SET leaseFence = :f, leaseOwner = :w, #st = :running',
    ConditionExpression: '(attribute_not_exists(leaseFence) OR leaseFence < :f) AND #st <> :done',
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: {
      ':f': n(fence),
      ':w': s(worker),
      ':running': s('running'),
      ':done': s('succeeded'),
    },
    ReturnValues: 'ALL_NEW',
  });
}

async function newTurn(id: string) {
  const key = { pk: s(`SESSION#${runId}-lease`), sk: s(`TURN#${id}`) };
  await ddb.send(new PutItemCommand({ TableName: table, Item: { ...key, status: s('accepted') } }));
  return key;
}

describe('dynamodb: fenced lease', () => {
  it('first claim succeeds and returns the new item (ALL_NEW)', async () => {
    const key = await newTurn('l1');
    const res = await ddb.send(claim(key, 1, 'w1'));
    expect(res.Attributes?.leaseFence?.N).toBe('1');
    expect(res.Attributes?.leaseOwner?.S).toBe('w1');
    expect(res.Attributes?.status?.S).toBe('running');
  });

  it('rejects a stale or equal fence and leaves the item unchanged', async () => {
    const key = await newTurn('l2');
    await ddb.send(claim(key, 5, 'w1'));

    for (const stale of [5, 4]) {
      await expect(ddb.send(claim(key, stale, 'w2'))).rejects.toBeInstanceOf(
        ConditionalCheckFailedException,
      );
    }
    const item = (
      await ddb.send(new GetItemCommand({ TableName: table, Key: key, ConsistentRead: true }))
    ).Item;
    expect(item?.leaseOwner?.S).toBe('w1');
    expect(item?.leaseFence?.N).toBe('5');
  });

  it('lets a higher fence take over', async () => {
    const key = await newTurn('l3');
    await ddb.send(claim(key, 1, 'w1'));
    const res = await ddb.send(claim(key, 2, 'w2'));
    expect(res.Attributes?.leaseOwner?.S).toBe('w2');
  });

  it('commits a terminal result only under the current fence, exactly once', async () => {
    const key = await newTurn('l4');
    await ddb.send(claim(key, 1, 'w1'));
    await ddb.send(claim(key, 2, 'w2'));

    const finalize = (fence: number) =>
      ddb.send(
        new UpdateItemCommand({
          TableName: table,
          Key: key,
          UpdateExpression: 'SET #st = :done',
          ConditionExpression: 'leaseFence = :f AND #st = :running',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':f': n(fence),
            ':done': s('succeeded'),
            ':running': s('running'),
          },
          ReturnValues: 'ALL_NEW',
        }),
      );

    await expect(finalize(1)).rejects.toBeInstanceOf(ConditionalCheckFailedException);
    expect((await finalize(2)).Attributes?.status?.S).toBe('succeeded');
    await expect(finalize(2)).rejects.toBeInstanceOf(ConditionalCheckFailedException);
    // A terminal turn cannot be claimed again, whatever the fence.
    await expect(ddb.send(claim(key, 99, 'w3'))).rejects.toBeInstanceOf(
      ConditionalCheckFailedException,
    );
  });

  it('increments the fence atomically and lets a claim take over only an expired lease', async () => {
    const key = await newTurn('increment');
    // The worker's claim: fence = fence + 1, allowed for a queued turn or an expired lease.
    const take = (owner: string, leaseUntil: number) =>
      ddb.send(
        new UpdateItemCommand({
          TableName: table,
          Key: key,
          UpdateExpression:
            'SET leaseFence = if_not_exists(leaseFence, :zero) + :one, leaseOwner = :w, leaseUntil = :until, #st = :running',
          ConditionExpression: '#st = :accepted OR (#st = :running AND leaseUntil < :now)',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':zero': n(0),
            ':one': n(1),
            ':w': s(owner),
            ':until': n(leaseUntil),
            ':now': n(Date.now()),
            ':accepted': s('accepted'),
            ':running': s('running'),
          },
          ReturnValues: 'ALL_NEW',
        }),
      );
    expect((await take('w1', Date.now() - 1)).Attributes?.leaseFence?.N).toBe('1');
    expect((await take('w2', Date.now() + 60_000)).Attributes?.leaseFence?.N).toBe('2');
    // w2's lease is live: nobody else can take the turn.
    await expect(take('w3', Date.now() + 60_000)).rejects.toBeInstanceOf(
      ConditionalCheckFailedException,
    );
  });

  it('a ConditionCheck on the fence blocks a stale worker from writing elsewhere', async () => {
    const key = await newTurn('journal-fence');
    await ddb.send(claim(key, 2, 'w2'));
    const write = (fence: number, seq: string) =>
      ddb.send(
        new TransactWriteItemsCommand({
          TransactItems: [
            {
              ConditionCheck: {
                TableName: table,
                Key: key,
                ConditionExpression: 'leaseFence = :f',
                ExpressionAttributeValues: { ':f': n(fence) },
              },
            },
            {
              Put: {
                TableName: table,
                Item: { pk: s(`JOURNAL#${runId}-fence`), sk: s(seq), fence: n(fence) },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
          ],
        }),
      );
    const stale = await write(1, 'SEQ#1').catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(TransactionCanceledException);
    expect((stale as TransactionCanceledException).CancellationReasons?.map((r) => r.Code)).toEqual(
      ['ConditionalCheckFailed', 'None'],
    );
    await write(2, 'SEQ#1');
    const { Item } = await ddb.send(
      new GetItemCommand({
        TableName: table,
        Key: { pk: s(`JOURNAL#${runId}-fence`), sk: s('SEQ#1') },
        ConsistentRead: true,
      }),
    );
    expect(Item?.fence?.N).toBe('2');
  });
});
