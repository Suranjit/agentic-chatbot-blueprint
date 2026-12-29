import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { createHash } from 'node:crypto';
import { newId } from './ids.js';

const periodKey = (period: 'day' | 'month', now: Date) =>
  now.toISOString().slice(0, period === 'day' ? 10 : 7);
import * as k from './keys.js';
import type {
  Citation,
  JournalEvent,
  JournalEventBody,
  Principal,
  Session,
  Turn,
  TurnMessage,
} from './types.js';

export type AdmitResult =
  | { kind: 'accepted'; turn: Turn }
  | { kind: 'duplicate'; turnId: string }
  | { kind: 'conflict' }
  | { kind: 'busy'; activeTurnId: string | undefined };

export interface OutboxItem extends TurnMessage {
  dueAt: string;
}

export interface Claim {
  turn: Turn;
  fence: number;
}

export type TerminalResult =
  | { status: 'completed'; text: string; citations: Citation[] }
  | { status: 'failed'; code: string; message: string; partialText: string };

const isCondFail = (err: unknown) =>
  (err as { name?: string }).name === 'ConditionalCheckFailedException';

function cancellationCodes(err: unknown): (string | undefined)[] | undefined {
  if ((err as { name?: string }).name !== 'TransactionCanceledException') return undefined;
  return ((err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? []).map(
    (r) => r.Code,
  );
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * DynamoDB cancels a transaction with `TransactionConflict` when another transaction touches one
 * of its items at the same moment (for example the API admitting a turn while the worker
 * finalizes the previous one). That is transient, and the SDK does not retry it.
 */
const isTransactionConflict = (err: unknown) =>
  cancellationCodes(err)?.includes('TransactionConflict') ?? false;

/** Every DynamoDB access pattern of the chat platform, in one place. */
export class ChatStore {
  readonly ddb: DynamoDBDocumentClient;

  constructor(
    readonly table: string,
    client: DynamoDBClient = new DynamoDBClient({}),
  ) {
    this.ddb = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  /** Send a transaction, retrying transaction conflicts with jittered backoff. */
  private async transact(cmd: TransactWriteCommand, attempts = 5) {
    for (let i = 1; ; i++) {
      try {
        return await this.ddb.send(cmd);
      } catch (err) {
        if (i >= attempts || !isTransactionConflict(err)) throw err;
        await new Promise((r) => setTimeout(r, 2 ** i * 10 + Math.random() * 20));
      }
    }
  }

  // ── Sessions ────────────────────────────────────────────────────────────────────
  async createSession(
    p: Principal,
    title: string,
    opts: { agent?: string; scenario?: string } = {},
  ): Promise<Session> {
    const now = new Date().toISOString();
    const s: Session = {
      sessionId: newId(),
      tenant: p.tenant,
      ownerSub: p.subject,
      title: title.slice(0, 120) || 'New chat',
      createdAt: now,
      updatedAt: now,
      ...(opts.agent ? { agent: opts.agent } : {}),
      ...(opts.scenario ? { scenario: opts.scenario } : {}),
    };
    await this.ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          pk: k.sessionPk(p.tenant, s.sessionId),
          sk: k.META,
          gsi1pk: k.userSessionsGsiPk(p.tenant, p.subject),
          gsi1sk: `SESSION#${now}#${s.sessionId}`,
          ...s,
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    );
    return s;
  }

  /** The session if it exists in the caller's tenant and belongs to the caller. */
  async getSession(p: Principal, sessionId: string): Promise<Session | undefined> {
    const { Item } = await this.ddb.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: k.sessionPk(p.tenant, sessionId), sk: k.META },
        ConsistentRead: true,
      }),
    );
    if (!Item || Item.ownerSub !== p.subject) return undefined;
    return toSession(Item);
  }

  /**
   * Take `amount` from an allowance that resets each period (UTC day `YYYY-MM-DD`, or month
   * `YYYY-MM`). Atomic: returns false, and takes nothing, if the total would pass `limit`. Used
   * for the public demo's caps (turns per day, per visitor, model spend).
   */
  async take(
    name: string,
    limit: number,
    amount = 1,
    period: 'day' | 'month' = 'day',
    now = new Date(),
  ) {
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: `LIMIT#${name}`, sk: periodKey(period, now) },
          UpdateExpression: 'ADD used :n SET expiresAt = if_not_exists(expiresAt, :exp)',
          ConditionExpression: 'attribute_not_exists(used) OR used <= :max',
          ExpressionAttributeValues: {
            ':n': amount,
            ':max': limit - amount,
            ':exp': Math.floor(now.getTime() / 1000) + 40 * 24 * 3600,
          },
        }),
      );
      return true;
    } catch (err) {
      if ((err as Error).name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }

  /** Give back part of an amount taken earlier (an estimate that turned out too high). */
  async giveBack(name: string, amount: number, period: 'day' | 'month' = 'day', now = new Date()) {
    if (amount <= 0) return;
    await this.ddb
      .send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: `LIMIT#${name}`, sk: periodKey(period, now) },
          UpdateExpression: 'ADD used :n',
          ConditionExpression: 'attribute_exists(used)',
          ExpressionAttributeValues: { ':n': -amount },
        }),
      )
      .catch(() => undefined);
  }

  /** How much of an allowance is used this period. */
  async used(name: string, period: 'day' | 'month' = 'day', now = new Date()): Promise<number> {
    const { Item } = await this.ddb.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: `LIMIT#${name}`, sk: periodKey(period, now) },
        ConsistentRead: true,
      }),
    );
    return Number(Item?.used ?? 0);
  }

  async listSessions(p: Principal, limit = 50): Promise<Session[]> {
    const { Items = [] } = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :u AND begins_with(gsi1sk, :p)',
        ExpressionAttributeValues: {
          ':u': k.userSessionsGsiPk(p.tenant, p.subject),
          ':p': 'SESSION#',
        },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return Items.map(toSession);
  }

  /** The latest turns of a session, oldest first. Check access with getSession first. */
  async listTurns(tenant: string, sessionId: string, limit = 50): Promise<Turn[]> {
    const { Items = [] } = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': k.sessionPk(tenant, sessionId), ':p': 'TURN#' },
        ScanIndexForward: false,
        Limit: limit,
        ConsistentRead: true,
      }),
    );
    return Items.map(toTurn).reverse();
  }

  async getTurn(tenant: string, sessionId: string, turnId: string): Promise<Turn | undefined> {
    const { Item } = await this.ddb.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: k.sessionPk(tenant, sessionId), sk: k.turnSk(turnId) },
        ConsistentRead: true,
      }),
    );
    return Item ? toTurn(Item) : undefined;
  }

  // ── Admission ───────────────────────────────────────────────────────────────────
  /**
   * One transaction writes the turn, the idempotency receipt, the session's active-turn slot and
   * an outbox item. The positional cancellation reasons tell a retry (receipt exists) from a
   * second concurrent turn (slot taken). Item order is part of the contract.
   */
  async admitTurn(
    p: Principal,
    sessionId: string,
    idempotencyKey: string,
    text: string,
    agent?: string,
  ): Promise<AdmitResult> {
    const now = new Date();
    const turn: Turn = {
      turnId: newId(now.getTime()),
      sessionId,
      tenant: p.tenant,
      status: 'queued',
      userText: text,
      createdAt: now.toISOString(),
      ...(agent ? { agent } : {}),
    };
    const requestHash = sha256(text);
    const pk = k.sessionPk(p.tenant, sessionId);
    try {
      await this.transact(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: { pk, sk: k.turnSk(turn.turnId), ...turn },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: {
                  pk: k.receiptPk(p.tenant, sessionId, idempotencyKey),
                  sk: k.RECEIPT,
                  turnId: turn.turnId,
                  requestHash,
                  // Receipts only need to outlive client retries.
                  expiresAt: Math.floor(now.getTime() / 1000) + 24 * 3600,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Update: {
                TableName: this.table,
                Key: { pk, sk: k.META },
                UpdateExpression: 'SET activeTurnId = :t, updatedAt = :now',
                ConditionExpression:
                  'attribute_exists(pk) AND ownerSub = :sub AND attribute_not_exists(activeTurnId)',
                ExpressionAttributeValues: {
                  ':t': turn.turnId,
                  ':now': turn.createdAt,
                  ':sub': p.subject,
                },
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: {
                  pk: k.outboxPk(p.tenant, sessionId, turn.turnId),
                  sk: k.OUTBOX,
                  gsi1pk: k.OUTBOX_INDEX_PK,
                  gsi1sk: turn.createdAt,
                  tenant: p.tenant,
                  sessionId,
                  turnId: turn.turnId,
                  dueAt: turn.createdAt,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
          ],
        }),
      );
      return { kind: 'accepted', turn };
    } catch (err) {
      const codes = cancellationCodes(err);
      if (!codes) throw err;
      if (codes[1] === 'ConditionalCheckFailed') {
        const { Item } = await this.ddb.send(
          new GetCommand({
            TableName: this.table,
            Key: { pk: k.receiptPk(p.tenant, sessionId, idempotencyKey), sk: k.RECEIPT },
            ConsistentRead: true,
          }),
        );
        if (!Item) throw err;
        return Item.requestHash === requestHash
          ? { kind: 'duplicate', turnId: String(Item.turnId) }
          : { kind: 'conflict' };
      }
      if (codes[2] === 'ConditionalCheckFailed') {
        const s = await this.getSession(p, sessionId);
        return { kind: 'busy', activeTurnId: s?.activeTurnId };
      }
      throw err;
    }
  }

  // ── Outbox ──────────────────────────────────────────────────────────────────────
  /** Outbox items due before `before`: dispatches no worker has picked up yet. */
  async dueOutbox(before: Date, limit = 25): Promise<OutboxItem[]> {
    const { Items = [] } = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :o AND gsi1sk < :before',
        ExpressionAttributeValues: { ':o': k.OUTBOX_INDEX_PK, ':before': before.toISOString() },
        Limit: limit,
      }),
    );
    return Items.map((i) => ({
      tenant: String(i.tenant),
      sessionId: String(i.sessionId),
      turnId: String(i.turnId),
      dueAt: String(i.dueAt),
    }));
  }

  /** Push an outbox item's due time forward after republishing it. */
  async deferOutbox(m: TurnMessage, until: Date): Promise<void> {
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: k.outboxPk(m.tenant, m.sessionId, m.turnId), sk: k.OUTBOX },
          UpdateExpression: 'SET dueAt = :d, gsi1sk = :d',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':d': until.toISOString() },
        }),
      );
    } catch (err) {
      if (!isCondFail(err)) throw err; // a worker already claimed it
    }
  }

  async deleteOutbox(m: TurnMessage): Promise<void> {
    await this.ddb.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { pk: k.outboxPk(m.tenant, m.sessionId, m.turnId), sk: k.OUTBOX },
      }),
    );
  }

  // ── Lease ───────────────────────────────────────────────────────────────────────
  /**
   * Claim a turn for one worker. The fence goes up by one on every claim; every later write by
   * this worker is conditional on it, so a worker that lost its lease can't write anything.
   */
  async claimTurn(m: TurnMessage, owner: string, leaseMs: number): Promise<Claim | undefined> {
    const now = Date.now();
    try {
      const { Attributes } = await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: k.sessionPk(m.tenant, m.sessionId), sk: k.turnSk(m.turnId) },
          UpdateExpression:
            'SET leaseFence = if_not_exists(leaseFence, :zero) + :one, leaseOwner = :w, leaseUntil = :until, #st = :running',
          ConditionExpression: '#st = :queued OR (#st = :running AND leaseUntil < :now)',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':zero': 0,
            ':one': 1,
            ':w': owner,
            ':until': now + leaseMs,
            ':now': now,
            ':queued': 'queued',
            ':running': 'running',
          },
          ReturnValues: 'ALL_NEW',
        }),
      );
      const turn = toTurn(Attributes!);
      return { turn, fence: turn.leaseFence! };
    } catch (err) {
      if (isCondFail(err)) return undefined;
      throw err;
    }
  }

  /** Extend the lease. False means another worker holds the turn now: stop work. */
  async renewLease(m: TurnMessage, fence: number, leaseMs: number): Promise<boolean> {
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: k.sessionPk(m.tenant, m.sessionId), sk: k.turnSk(m.turnId) },
          UpdateExpression: 'SET leaseUntil = :until',
          ConditionExpression: 'leaseFence = :f AND #st = :running',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':f': fence,
            ':until': Date.now() + leaseMs,
            ':running': 'running',
          },
        }),
      );
      return true;
    } catch (err) {
      if (isCondFail(err)) return false;
      throw err;
    }
  }

  // ── Journal ─────────────────────────────────────────────────────────────────────
  async lastSeq(tenant: string, turnId: string): Promise<number> {
    const { Items = [] } = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
        ExpressionAttributeValues: { ':pk': k.journalPk(tenant, turnId), ':p': 'SEQ#' },
        ScanIndexForward: false,
        Limit: 1,
        ConsistentRead: true,
      }),
    );
    return Items[0] ? Number(Items[0].seq) : 0;
  }

  /** Journal events after `afterSeq`, in order. */
  async readJournal(
    tenant: string,
    turnId: string,
    afterSeq: number,
    limit = 200,
  ): Promise<JournalEvent[]> {
    const { Items = [] } = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND sk > :after',
        ExpressionAttributeValues: {
          ':pk': k.journalPk(tenant, turnId),
          ':after': k.seqSk(afterSeq),
        },
        Limit: limit,
        ConsistentRead: true,
      }),
    );
    return Items.map((i) => ({
      ...(JSON.parse(String(i.body)) as JournalEventBody),
      seq: Number(i.seq),
      fence: Number(i.fence),
      at: String(i.at),
    }));
  }

  /**
   * Append one journal event, atomically with a check that `fence` still holds the turn.
   * Returns false when the lease is lost (stop work); throws on a sequence collision.
   */
  async appendJournal(m: TurnMessage, fence: number, seq: number, body: JournalEventBody) {
    try {
      await this.transact(
        new TransactWriteCommand({
          TransactItems: [
            {
              ConditionCheck: {
                TableName: this.table,
                Key: { pk: k.sessionPk(m.tenant, m.sessionId), sk: k.turnSk(m.turnId) },
                ConditionExpression: 'leaseFence = :f AND #st = :running',
                ExpressionAttributeNames: { '#st': 'status' },
                ExpressionAttributeValues: { ':f': fence, ':running': 'running' },
              },
            },
            { Put: this.journalPut(m, fence, seq, body) },
          ],
        }),
      );
      return true;
    } catch (err) {
      const codes = cancellationCodes(err);
      if (codes?.[0] === 'ConditionalCheckFailed') return false;
      throw err;
    }
  }

  /**
   * Commit the turn's outcome exactly once: the turn's terminal state, its terminal journal
   * event and the release of the session slot, all conditional on the fence.
   */
  async finalizeTurn(
    m: TurnMessage,
    fence: number,
    seq: number,
    result: TerminalResult,
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const body: JournalEventBody =
      result.status === 'completed'
        ? { type: 'turn.completed', text: result.text, citations: result.citations }
        : {
            type: 'turn.failed',
            code: result.code,
            message: result.message,
            partialText: result.partialText,
          };
    const set =
      result.status === 'completed'
        ? { answerText: result.text, citations: result.citations }
        : {
            answerText: result.partialText,
            error: { code: result.code, message: result.message },
          };
    const names = Object.keys(set);
    try {
      await this.transact(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.table,
                Key: { pk: k.sessionPk(m.tenant, m.sessionId), sk: k.turnSk(m.turnId) },
                UpdateExpression: `SET #st = :done, completedAt = :now, ${names
                  .map((n) => `#${n} = :${n}`)
                  .join(', ')} REMOVE leaseOwner, leaseUntil`,
                ConditionExpression: 'leaseFence = :f AND #st = :running',
                ExpressionAttributeNames: {
                  '#st': 'status',
                  ...Object.fromEntries(names.map((n) => [`#${n}`, n])),
                },
                ExpressionAttributeValues: {
                  ':done': result.status,
                  ':now': now,
                  ':f': fence,
                  ':running': 'running',
                  ...Object.fromEntries(Object.entries(set).map(([n, v]) => [`:${n}`, v])),
                },
              },
            },
            {
              Update: {
                TableName: this.table,
                Key: { pk: k.sessionPk(m.tenant, m.sessionId), sk: k.META },
                UpdateExpression: 'REMOVE activeTurnId SET updatedAt = :now',
                ConditionExpression: 'activeTurnId = :t',
                ExpressionAttributeValues: { ':t': m.turnId, ':now': now },
              },
            },
            { Put: this.journalPut(m, fence, seq, body) },
          ],
        }),
      );
      return true;
    } catch (err) {
      const codes = cancellationCodes(err);
      if (codes?.[0] === 'ConditionalCheckFailed') return false;
      throw err;
    }
  }

  private journalPut(m: TurnMessage, fence: number, seq: number, body: JournalEventBody) {
    return {
      TableName: this.table,
      Item: {
        pk: k.journalPk(m.tenant, m.turnId),
        sk: k.seqSk(seq),
        seq,
        fence,
        at: new Date().toISOString(),
        body: JSON.stringify(body),
      },
      ConditionExpression: 'attribute_not_exists(pk)',
    };
  }
}

function toSession(i: Record<string, unknown>): Session {
  const s: Session = {
    sessionId: String(i.sessionId),
    tenant: String(i.tenant),
    ownerSub: String(i.ownerSub),
    title: String(i.title),
    createdAt: String(i.createdAt),
    updatedAt: String(i.updatedAt),
  };
  if (typeof i.activeTurnId === 'string') s.activeTurnId = i.activeTurnId;
  if (typeof i.agent === 'string') s.agent = i.agent;
  if (typeof i.scenario === 'string') s.scenario = i.scenario;
  return s;
}

function toTurn(i: Record<string, unknown>): Turn {
  const t: Turn = {
    turnId: String(i.turnId),
    sessionId: String(i.sessionId),
    tenant: String(i.tenant),
    status: i.status as Turn['status'],
    userText: String(i.userText),
    createdAt: String(i.createdAt),
  };
  if (typeof i.agent === 'string') t.agent = i.agent;
  if (typeof i.answerText === 'string') t.answerText = i.answerText;
  if (Array.isArray(i.citations)) t.citations = i.citations as Citation[];
  if (i.error) t.error = i.error as Turn['error'] & object;
  if (typeof i.completedAt === 'string') t.completedAt = i.completedAt;
  if (typeof i.leaseFence === 'number') t.leaseFence = i.leaseFence;
  if (typeof i.leaseOwner === 'string') t.leaseOwner = i.leaseOwner;
  if (typeof i.leaseUntil === 'number') t.leaseUntil = i.leaseUntil;
  return t;
}
