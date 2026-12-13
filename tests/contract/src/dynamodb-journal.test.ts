/**
 * Event journal and session listing (spec §3 "State ownership", §10 resume): read batches after
 * an opaque cursor in order, page with Limit/ExclusiveStartKey, and list a user's sessions
 * through gsi1 with begins_with.
 */
import {
  BatchWriteItemCommand,
  DynamoDBClient,
  QueryCommand,
  type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertTarget, eventually, outputs, runId } from './env.js';

const ddb = new DynamoDBClient({});
let table: string;

beforeAll(async () => {
  await assertTarget();
  table = (await outputs()).TableName;
});

const s = (v: string) => ({ S: v });
/** Zero-padded so string order equals numeric order (the cursor is a sequence number). */
const seq = (i: number) => `SEQ#${String(i).padStart(10, '0')}`;

async function putAll(items: Record<string, AttributeValue>[]) {
  for (let i = 0; i < items.length; i += 25) {
    await ddb.send(
      new BatchWriteItemCommand({
        RequestItems: { [table]: items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } })) },
      }),
    );
  }
}

describe('dynamodb: journal and listing queries', () => {
  const stream = `JOURNAL#${runId}`;

  beforeAll(async () => {
    await putAll(
      Array.from({ length: 30 }, (_, i) => ({
        pk: s(stream),
        sk: s(seq(i + 1)),
        text: s(`delta-${i + 1}`),
      })),
    );
  });

  it('returns every batch after the cursor exactly once, in order, across pages', async () => {
    const cursor = 7;
    const seen: string[] = [];
    let start: Record<string, AttributeValue> | undefined;
    let pages = 0;
    do {
      const res = await ddb.send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk AND sk > :cursor',
          ExpressionAttributeValues: { ':pk': s(stream), ':cursor': s(seq(cursor)) },
          Limit: 5,
          ConsistentRead: true,
          ...(start ? { ExclusiveStartKey: start } : {}),
        }),
      );
      seen.push(...(res.Items ?? []).map((i) => i.text?.S ?? ''));
      start = res.LastEvaluatedKey;
      pages++;
    } while (start && pages < 20);

    expect(seen).toEqual(Array.from({ length: 23 }, (_, i) => `delta-${i + 8}`));
  });

  it('reads newest first with ScanIndexForward=false', async () => {
    const res = await ddb.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': s(stream), ':p': s('SEQ#') },
        ScanIndexForward: false,
        Limit: 3,
      }),
    );
    expect(res.Items?.map((i) => i.text?.S)).toEqual(['delta-30', 'delta-29', 'delta-28']);
  });

  it("lists only one user's sessions through gsi1 with begins_with, newest first", async () => {
    const user = `USER#${runId}`;
    const other = `USER#${runId}-other`;
    await putAll([
      ...[1, 2, 3].map((i) => ({
        pk: s(`SESSION#${runId}-s${i}`),
        sk: s('META'),
        gsi1pk: s(user),
        gsi1sk: s(`SESSION#2026-12-1${i}`),
      })),
      {
        pk: s(`SESSION#${runId}-x`),
        sk: s('META'),
        gsi1pk: s(other),
        gsi1sk: s('SESSION#2026-12-19'),
      },
    ]);

    // GSIs are eventually consistent on AWS: poll with a deadline.
    const items = await eventually(async () => {
      const res = await ddb.send(
        new QueryCommand({
          TableName: table,
          IndexName: 'gsi1',
          KeyConditionExpression: 'gsi1pk = :u AND begins_with(gsi1sk, :p)',
          ExpressionAttributeValues: { ':u': s(user), ':p': s('SESSION#') },
          ScanIndexForward: false,
        }),
      );
      return res.Items?.length === 3 ? res.Items : undefined;
    });
    expect(items.map((i) => i.pk?.S)).toEqual([3, 2, 1].map((i) => `SESSION#${runId}-s${i}`));
  });
});
