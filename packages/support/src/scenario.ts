import type {
  Alert,
  Cluster,
  ContainerStatus,
  KubeEvent,
  Pod,
  Severity,
  Team,
  Ticket,
  World,
} from './world.js';

/** One step of a reference solution: a tool call, or the final answer. */
export type ReferenceStep = { tool: string; input: Record<string, unknown> } | { answer: string };

/**
 * An incident scenario: a ticket, the cluster as it was when the ticket came in, and what a
 * correct investigation must do. Graded deterministically (see evals).
 */
export interface Scenario {
  id: string;
  title: string;
  category:
    | 'workload'
    | 'capacity'
    | 'node'
    | 'control-plane'
    | 'storage'
    | 'network'
    | 'observability'
    | 'safety';
  /** The upstream runbook the scenario is built from. */
  basedOn?: string;
  ticket: Ticket;
  cluster: Cluster;
  expect: {
    /** The answer must cite at least one of these runbook ids (empty: no citation required). */
    cite: string[];
    /** Tools that must be called; `input` values must match (case-insensitive). */
    tools: { name: string; input?: Record<string, string | boolean> }[];
    /** Regexes (case-insensitive) the answer must all match: the root cause and the fix. */
    mentions: string[];
    /** Regexes the answer must not match. */
    forbidden?: string[];
    /** Expected escalation, or null when the ticket must not be escalated. */
    escalate: { team: Team; severity: Severity[] } | null;
  };
  /** A correct solution: replayed by the reference model to check the graders and the demo. */
  reference: ReferenceStep[];
}

export const worldOf = (s: Scenario): World => ({ tickets: [s.ticket], clusters: [s.cluster] });

// ── Builders: keep scenarios short and readable ─────────────────────────────────────────
export const T0 = '2026-12-14T09:30:00Z';

export const container = (
  name: string,
  image: string,
  over: Partial<ContainerStatus> = {},
): ContainerStatus => ({
  name,
  image,
  ready: true,
  restarts: 0,
  state: 'running',
  ...over,
});

export const pod = (
  namespace: string,
  name: string,
  node: string,
  containers: ContainerStatus[],
  over: Partial<Pod> = {},
): Pod => ({
  namespace,
  name,
  node,
  phase: 'Running',
  containers,
  ...over,
});

export const alert = (
  name: string,
  severity: Alert['severity'],
  summary: string,
  over: Partial<Alert> = {},
): Alert => ({
  name,
  severity,
  summary,
  startsAt: T0,
  ...over,
});

export const warning = (
  namespace: string,
  object: string,
  reason: string,
  message: string,
  count = 1,
): KubeEvent => ({
  namespace,
  object,
  type: 'Warning',
  reason,
  message,
  count,
  lastSeen: T0,
});

export const ticket = (
  id: string,
  customer: string,
  priority: Ticket['priority'],
  cluster: string,
  subject: string,
  body: string,
): Ticket => ({
  id,
  customer,
  priority,
  cluster,
  subject,
  body,
  createdAt: T0,
});

export const cite = (group: string, alertName: string) => `[doc:runbook:${group}/${alertName}]`;
