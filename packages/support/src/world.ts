/**
 * A simulated support back office: a ticket queue and point-in-time snapshots of customer
 * clusters (alerts, pods, logs, events, nodes, workloads, volumes). Tools read it; the only
 * write is an escalation. Evals build one world per scenario; the demo app merges them.
 */

export type Priority = 'P1' | 'P2' | 'P3' | 'P4';

export interface Ticket {
  id: string;
  customer: string;
  priority: Priority;
  subject: string;
  body: string;
  cluster: string;
  createdAt: string;
}

export interface Alert {
  name: string;
  severity: 'critical' | 'warning' | 'info' | 'none';
  namespace?: string;
  labels?: Record<string, string>;
  summary: string;
  startsAt: string;
}

export interface ContainerStatus {
  name: string;
  image: string;
  ready: boolean;
  restarts: number;
  state: 'running' | 'waiting' | 'terminated';
  reason?: string;
  message?: string;
  lastTermination?: { reason: string; exitCode: number; finishedAt: string };
  limits?: { cpu?: string; memory?: string };
  requests?: { cpu?: string; memory?: string };
}

export interface Pod {
  namespace: string;
  name: string;
  node: string;
  phase: 'Running' | 'Pending' | 'Succeeded' | 'Failed' | 'Unknown';
  owner?: string;
  containers: ContainerStatus[];
}

export interface KubeEvent {
  namespace: string;
  object: string;
  type: 'Normal' | 'Warning';
  reason: string;
  message: string;
  count: number;
  lastSeen: string;
}

export interface Node {
  name: string;
  roles: string;
  ready: 'True' | 'False' | 'Unknown';
  kubeletVersion: string;
  conditions?: Record<string, string>;
  notes?: string[];
}

export interface Workload {
  namespace: string;
  kind:
    | 'Deployment'
    | 'StatefulSet'
    | 'DaemonSet'
    | 'Job'
    | 'HorizontalPodAutoscaler'
    | 'ResourceQuota';
  name: string;
  status: Record<string, string | number>;
}

export interface Volume {
  namespace: string;
  claim: string;
  usedPercent: number;
  capacity: string;
  phase: 'Bound' | 'Pending' | 'Lost' | 'Failed';
  usedBy?: string;
  notes?: string;
}

export interface Cluster {
  name: string;
  region: string;
  version: string;
  alerts: Alert[];
  pods: Pod[];
  events: KubeEvent[];
  nodes: Node[];
  workloads: Workload[];
  volumes: Volume[];
  /** `namespace/pod/container` → log lines; append `#previous` for the last terminated run. */
  logs: Record<string, string[]>;
}

export interface Escalation {
  id: string;
  ticketId: string;
  team: Team;
  severity: Severity;
  summary: string;
}

export const TEAMS = ['platform-sre', 'storage', 'networking', 'observability'] as const;
export type Team = (typeof TEAMS)[number];
export const SEVERITIES = ['sev1', 'sev2', 'sev3'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface World {
  tickets: Ticket[];
  clusters: Cluster[];
}

export const emptyCluster = (name: string, over: Partial<Cluster> = {}): Cluster => ({
  name,
  region: 'eu-west-1',
  version: 'v1.31.4',
  alerts: [],
  pods: [],
  events: [],
  nodes: [
    { name: `${name}-node-a`, roles: 'worker', ready: 'True', kubeletVersion: 'v1.31.4' },
    { name: `${name}-node-b`, roles: 'worker', ready: 'True', kubeletVersion: 'v1.31.4' },
  ],
  workloads: [],
  volumes: [],
  logs: {},
  ...over,
});

/** Merge worlds (the demo app shows every scenario's ticket). */
export function mergeWorlds(worlds: World[]): World {
  return {
    tickets: worlds.flatMap((w) => w.tickets),
    clusters: worlds.flatMap((w) => w.clusters),
  };
}
