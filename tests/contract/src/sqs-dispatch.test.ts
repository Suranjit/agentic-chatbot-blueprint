/**
 * Turn dispatch (spec §2.2–2.3, §11 "Outbox and replay"): turn references are delivered at least
 * once, a worker renews its lease with ChangeMessageVisibility, an unacknowledged message comes
 * back after its visibility timeout, and a poison message lands in the DLQ after
 * maxReceiveCount (3) receives.
 *
 * Each test filters by its own unique body, so leftovers from earlier runs never interfere.
 */
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
  type Message,
} from '@aws-sdk/client-sqs';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertTarget, outputs, runId, sleep } from './env.js';

const sqs = new SQSClient({});
let queueUrl: string;
let dlqUrl: string;

beforeAll(async () => {
  await assertTarget();
  ({ QueueUrl: queueUrl, DlqUrl: dlqUrl } = await outputs());
});

const body = () => JSON.stringify({ kind: 'turn', run: runId, turnId: randomUUID() });

/** Receive until our message shows up or the deadline passes; delete strangers' never. */
async function receiveMine(
  url: string,
  mine: string,
  { visibility, deadlineMs, wait = 1 }: { visibility: number; deadlineMs: number; wait?: number },
): Promise<Message | undefined> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: url,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: wait,
        VisibilityTimeout: visibility,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
    );
    const m = res.Messages?.find((x) => x.Body === mine);
    if (m) return m;
  }
  return undefined;
}

const del = (url: string, m: Message) =>
  sqs.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: m.ReceiptHandle! }));

describe('sqs: turn dispatch', () => {
  it('long poll returns a message sent while it waits', async () => {
    const mine = body();
    const poll = receiveMine(queueUrl, mine, { visibility: 30, deadlineMs: 25_000, wait: 10 });
    await sleep(1_000);
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: mine }));
    const m = await poll;
    expect(m?.Body).toBe(mine);
    await del(queueUrl, m!);
  });

  it('redelivers an unacknowledged message after its visibility timeout', async () => {
    const mine = body();
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: mine }));
    const first = await receiveMine(queueUrl, mine, { visibility: 2, deadlineMs: 15_000 });
    expect(first?.Attributes?.ApproximateReceiveCount).toBe('1');

    const second = await receiveMine(queueUrl, mine, { visibility: 30, deadlineMs: 15_000 });
    expect(second?.Attributes?.ApproximateReceiveCount).toBe('2');
    await del(queueUrl, second!);
  });

  it('ChangeMessageVisibility keeps a leased message hidden from other workers', async () => {
    const mine = body();
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: mine }));
    const m = await receiveMine(queueUrl, mine, { visibility: 2, deadlineMs: 15_000 });
    expect(m).toBeDefined();

    await sqs.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: m!.ReceiptHandle!,
        VisibilityTimeout: 30,
      }),
    );
    // Past the original 2 s timeout, another worker must still not see it.
    const stolen = await receiveMine(queueUrl, mine, { visibility: 30, deadlineMs: 5_000 });
    expect(stolen).toBeUndefined();
    await del(queueUrl, m!);
  });

  it('moves a poison message to the DLQ after 3 receives', async () => {
    const mine = body();
    await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: mine }));

    for (const n of ['1', '2', '3']) {
      const m = await receiveMine(queueUrl, mine, { visibility: 1, deadlineMs: 20_000 });
      expect(m?.Attributes?.ApproximateReceiveCount).toBe(n);
    }
    // The 4th receive attempt exceeds maxReceiveCount: the message moves instead of returning.
    const again = await receiveMine(queueUrl, mine, { visibility: 30, deadlineMs: 8_000 });
    expect(again).toBeUndefined();

    const dead = await receiveMine(dlqUrl, mine, { visibility: 30, deadlineMs: 30_000 });
    expect(dead?.Body).toBe(mine);
    await del(dlqUrl, dead!);
  });
});
