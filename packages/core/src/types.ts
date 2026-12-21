export type TurnStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface Principal {
  tenant: string;
  /** Cognito `sub`. */
  subject: string;
}

export interface Session {
  sessionId: string;
  tenant: string;
  ownerSub: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  activeTurnId?: string;
  /** Which agent answers in this session (an id the worker knows). */
  agent?: string;
  /** The agent's scenario for this session, e.g. a test case to play through. */
  scenario?: string;
}

export interface Citation {
  /** Document id, e.g. `runbook:kubernetes/KubePodCrashLooping`. */
  id: string;
  title: string;
  /** The retrieved text the answer is based on. */
  excerpt?: string;
  /** Where the full document lives. */
  url?: string;
}

export interface Turn {
  turnId: string;
  sessionId: string;
  tenant: string;
  status: TurnStatus;
  userText: string;
  /** Copied from the session at admission, so the worker needs no extra read. */
  agent?: string;
  answerText?: string;
  citations?: Citation[];
  error?: { code: string; message: string };
  createdAt: string;
  completedAt?: string;
  leaseFence?: number;
  leaseOwner?: string;
  leaseUntil?: number;
}

/** What the worker journals and the API streams. `seq` is the SSE event id. */
export type JournalEventBody =
  | { type: 'turn.started'; attempt: number }
  | { type: 'turn.restarted'; attempt: number }
  | { type: 'text'; text: string }
  | { type: 'tool.call'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool.result'; id: string; name: string; summary: string; isError: boolean }
  | { type: 'turn.completed'; text: string; citations: Citation[] }
  | { type: 'turn.failed'; code: string; message: string; partialText: string };

export type JournalEvent = JournalEventBody & { seq: number; fence: number; at: string };

export const isTerminal = (e: { type: string }) =>
  e.type === 'turn.completed' || e.type === 'turn.failed';

/** The SQS message body. The turn item, not the message, is the source of truth. */
export interface TurnMessage {
  tenant: string;
  sessionId: string;
  turnId: string;
}
