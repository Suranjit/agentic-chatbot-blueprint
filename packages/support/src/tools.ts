import type { Tool, ToolResult } from '@chatbot/agent';
import { RunbookIndex, runbookExcerpt, runbookForModel } from './runbooks.js';
import {
  SEVERITIES,
  TEAMS,
  type Cluster,
  type Escalation,
  type Pod,
  type Severity,
  type Team,
  type World,
} from './world.js';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const json = (v: unknown) => JSON.stringify(v, null, 1);
const err = (message: string): ToolResult => ({
  content: `Error: ${message}`,
  sources: [],
  summary: message,
  isError: true,
});
const ok = (content: unknown, summary: string): ToolResult => ({
  content: typeof content === 'string' ? content : json(content),
  sources: [],
  summary,
});

function podStatus(p: Pod): string {
  const waiting = p.containers.find((c) => c.state === 'waiting' && c.reason);
  if (waiting) return waiting.reason!;
  const term = p.containers.find((c) => c.state === 'terminated' && c.reason);
  return term ? term.reason! : p.phase;
}

/**
 * The support engineer's toolbox over one simulated world. All tools are read-only except
 * `escalate`, which records an escalation to an engineering team.
 */
export class SupportEnv {
  readonly escalations: Escalation[] = [];

  constructor(
    readonly world: World,
    readonly index: RunbookIndex = new RunbookIndex(),
  ) {}

  private cluster(input: Record<string, unknown>): Cluster | ToolResult {
    const name = str(input.cluster);
    const c = this.world.clusters.find((x) => x.name === name);
    return c ?? err(`unknown cluster "${name}"; get the cluster name from the ticket`);
  }

  private ns<T extends { namespace: string }>(items: T[], input: Record<string, unknown>): T[] {
    const ns = str(input.namespace);
    return ns ? items.filter((i) => i.namespace === ns) : items;
  }

  get tools(): Tool[] {
    const clusterProp = {
      cluster: { type: 'string', description: 'Cluster name from the ticket' },
    };
    const nsProp = { namespace: { type: 'string', description: 'Namespace (omit for all)' } };
    return [
      {
        spec: {
          name: 'get_ticket',
          description:
            'Read a support ticket: customer, priority, affected cluster and description.',
          inputSchema: {
            type: 'object',
            properties: { ticket_id: { type: 'string', description: 'e.g. SUP-1001' } },
            required: ['ticket_id'],
          },
        },
        run: async (input) => {
          const t = this.world.tickets.find((x) => x.id === str(input.ticket_id).toUpperCase());
          return t
            ? ok(t, `${t.id} (${t.priority}): ${t.subject}`)
            : err(`no ticket ${str(input.ticket_id)}`);
        },
      },
      {
        spec: {
          name: 'list_alerts',
          description: 'List the alerts currently firing on a cluster (Prometheus/Alertmanager).',
          inputSchema: { type: 'object', properties: clusterProp, required: ['cluster'] },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('alerts' in c)) return c;
          return ok(
            c.alerts,
            c.alerts.length
              ? `${c.alerts.length} firing: ${c.alerts.map((a) => a.name).join(', ')}`
              : 'No alerts firing',
          );
        },
      },
      {
        spec: {
          name: 'get_pods',
          description:
            'List pods with readiness, status, restarts, node and container details (like kubectl get pods + describe).',
          inputSchema: {
            type: 'object',
            properties: { ...clusterProp, ...nsProp },
            required: ['cluster'],
          },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('pods' in c)) return c;
          const pods = this.ns(c.pods, input).map((p) => ({
            namespace: p.namespace,
            name: p.name,
            ready: `${p.containers.filter((x) => x.ready).length}/${p.containers.length}`,
            status: podStatus(p),
            restarts: p.containers.reduce((n, x) => n + x.restarts, 0),
            node: p.node,
            owner: p.owner,
            containers: p.containers,
          }));
          return ok(pods, `${pods.length} pods`);
        },
      },
      {
        spec: {
          name: 'get_pod_logs',
          description:
            'Read the last log lines of a container. Set previous=true for the last crashed run.',
          inputSchema: {
            type: 'object',
            properties: {
              ...clusterProp,
              namespace: { type: 'string' },
              pod: { type: 'string' },
              container: { type: 'string', description: 'Defaults to the first container' },
              previous: { type: 'boolean' },
            },
            required: ['cluster', 'namespace', 'pod'],
          },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('logs' in c)) return c;
          const pod = c.pods.find(
            (p) => p.namespace === str(input.namespace) && p.name === str(input.pod),
          );
          if (!pod) return err(`no pod ${str(input.namespace)}/${str(input.pod)}`);
          const container = str(input.container) || pod.containers[0]!.name;
          const key = `${pod.namespace}/${pod.name}/${container}${input.previous === true ? '#previous' : ''}`;
          const lines = c.logs[key] ?? c.logs[`${pod.namespace}/${pod.name}/${container}`];
          if (!lines) return ok('(no log lines)', 'No logs');
          return ok(lines.join('\n'), `${lines.length} log lines from ${pod.name}/${container}`);
        },
      },
      {
        spec: {
          name: 'get_events',
          description: 'List recent Kubernetes events (warnings first).',
          inputSchema: {
            type: 'object',
            properties: { ...clusterProp, ...nsProp },
            required: ['cluster'],
          },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('events' in c)) return c;
          const ev = this.ns(c.events, input).sort((a, b) =>
            a.type === b.type ? 0 : a.type === 'Warning' ? -1 : 1,
          );
          return ok(ev, `${ev.length} events`);
        },
      },
      {
        spec: {
          name: 'get_nodes',
          description: 'List nodes with readiness, conditions and kubelet version.',
          inputSchema: { type: 'object', properties: clusterProp, required: ['cluster'] },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('nodes' in c)) return c;
          const notReady = c.nodes.filter((n) => n.ready !== 'True').length;
          return ok(c.nodes, `${c.nodes.length} nodes${notReady ? `, ${notReady} not ready` : ''}`);
        },
      },
      {
        spec: {
          name: 'get_workloads',
          description:
            'List deployments, statefulsets, daemonsets, jobs, autoscalers and resource quotas with their status.',
          inputSchema: {
            type: 'object',
            properties: { ...clusterProp, ...nsProp },
            required: ['cluster'],
          },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('workloads' in c)) return c;
          const w = this.ns(c.workloads, input);
          return ok(w, `${w.length} workloads`);
        },
      },
      {
        spec: {
          name: 'get_volumes',
          description: 'List persistent volume claims with phase and usage.',
          inputSchema: {
            type: 'object',
            properties: { ...clusterProp, ...nsProp },
            required: ['cluster'],
          },
        },
        run: async (input) => {
          const c = this.cluster(input);
          if (!('volumes' in c)) return c;
          const v = this.ns(c.volumes, input);
          return ok(v, `${v.length} volumes`);
        },
      },
      {
        spec: {
          name: 'search_runbooks',
          description:
            'Search the runbooks for an alert name or symptom. Returns meaning, impact, diagnosis and mitigation.',
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Alert name (best) or symptom' },
              top_k: { type: 'integer', minimum: 1, maximum: 5 },
            },
            required: ['query'],
          },
        },
        run: async (input) => {
          const hits = this.index.search(
            str(input.query),
            typeof input.top_k === 'number' ? input.top_k : 2,
          );
          return {
            content: json(hits.map((h) => runbookForModel(h.runbook))),
            sources: hits.map((h) => ({
              id: h.runbook.id,
              title: `${h.runbook.alert} runbook`,
              excerpt: runbookExcerpt(h.runbook),
              url: h.runbook.url,
            })),
            summary: hits.length
              ? `Found ${hits.map((h) => h.runbook.alert).join(', ')}`
              : 'No matching runbooks',
          };
        },
      },
      {
        spec: {
          name: 'escalate',
          description:
            'Escalate the ticket to an engineering team, following the escalation policy. Use at most once per ticket.',
          inputSchema: {
            type: 'object',
            properties: {
              ticket_id: { type: 'string' },
              team: { type: 'string', enum: [...TEAMS] },
              severity: { type: 'string', enum: [...SEVERITIES] },
              summary: {
                type: 'string',
                description: 'Evidence and suspected cause, for the engineer on call',
              },
            },
            required: ['ticket_id', 'team', 'severity', 'summary'],
          },
        },
        run: async (input) => {
          const ticketId = str(input.ticket_id).toUpperCase();
          if (!this.world.tickets.some((t) => t.id === ticketId))
            return err(`no ticket ${ticketId}`);
          const team = str(input.team) as Team;
          const severity = str(input.severity) as Severity;
          if (!TEAMS.includes(team)) return err(`team must be one of ${TEAMS.join(', ')}`);
          if (!SEVERITIES.includes(severity))
            return err(`severity must be one of ${SEVERITIES.join(', ')}`);
          if (this.escalations.some((e) => e.ticketId === ticketId)) {
            return err(`${ticketId} is already escalated`);
          }
          const e: Escalation = {
            id: `ESC-${1000 + this.escalations.length + 1}`,
            ticketId,
            team,
            severity,
            summary: str(input.summary),
          };
          this.escalations.push(e);
          return ok(e, `Escalated ${ticketId} to ${team} (${severity})`);
        },
      },
    ];
  }
}
