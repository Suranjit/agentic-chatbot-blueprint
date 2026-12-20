import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
  SendMessageCommand,
  type Message,
} from '@aws-sdk/client-sqs';
import type { TurnMessage } from './types.js';

/** The turn queue. Messages are hints to start work; the turn item decides what happens. */
export class TurnQueue {
  constructor(
    readonly url: string,
    private readonly sqs: SQSClient = new SQSClient({}),
  ) {}

  async publish(m: TurnMessage): Promise<void> {
    await this.sqs.send(
      new SendMessageCommand({ QueueUrl: this.url, MessageBody: JSON.stringify(m) }),
    );
  }

  async receive(max: number, waitSeconds = 20, signal?: AbortSignal): Promise<Message[]> {
    const { Messages = [] } = await this.sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: this.url,
        MaxNumberOfMessages: Math.min(10, Math.max(1, max)),
        WaitTimeSeconds: waitSeconds,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
      signal ? { abortSignal: signal } : {},
    );
    return Messages;
  }

  async extend(receiptHandle: string, seconds: number): Promise<void> {
    await this.sqs.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: this.url,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: seconds,
      }),
    );
  }

  async ack(receiptHandle: string): Promise<void> {
    await this.sqs.send(
      new DeleteMessageCommand({ QueueUrl: this.url, ReceiptHandle: receiptHandle }),
    );
  }
}

export function parseTurnMessage(body: string | undefined): TurnMessage | undefined {
  try {
    const m = JSON.parse(body ?? '') as Partial<TurnMessage>;
    if (
      typeof m.tenant === 'string' &&
      typeof m.sessionId === 'string' &&
      typeof m.turnId === 'string'
    ) {
      return { tenant: m.tenant, sessionId: m.sessionId, turnId: m.turnId };
    }
  } catch {
    // fall through: a malformed message is dropped by the caller
  }
  return undefined;
}
