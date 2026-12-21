/** Client for the local τ²-bench telecom bridge (bridge/tau2_bridge.py). */

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Tau2Scenario {
  id: string;
  title: string;
  persona: string | null;
  reasonForCall: string;
  knownInfo: string | null;
  unknownInfo: string | null;
  instructions: string | null;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

export interface Phone {
  scenario: Tau2Scenario;
  userTools: ToolSchema[];
  status: string;
}

export interface Score {
  reward: number;
  basis: string[];
  checks: { check: string; met: boolean }[];
  expectedActions: { requestor: string; name: string; arguments: Record<string, unknown> }[];
  note: string;
}

export interface AgentLogEntry {
  name: string;
  arguments: Record<string, unknown>;
  result: string;
}

export class Tau2Error extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The bridge's key for a chat session: tenant-scoped, so tenants never share an environment. */
export const sessionKey = (tenant: string, sessionId: string) => `${tenant}:${sessionId}`;

export class Tau2Client {
  constructor(
    readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const r = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      ...(body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new Tau2Error(r.status, data.error ?? `tau2 bridge HTTP ${r.status}`);
    return data;
  }

  health = () => this.call<{ ok: boolean }>('GET', '/healthz');
  agent = () => this.call<{ system: string; tools: ToolSchema[] }>('GET', '/agent');
  scenarios = () =>
    this.call<{ scenarios: Tau2Scenario[] }>('GET', '/scenarios').then((d) => d.scenarios);
  start = (key: string, scenario: string) =>
    this.call<{ scenario: Tau2Scenario }>('POST', `/sessions/${key}`, { scenario });
  phone = (key: string) => this.call<Phone>('GET', `/sessions/${key}`);
  agentTool = (key: string, name: string, args: Record<string, unknown>) =>
    this.call<ToolOutcome>('POST', `/sessions/${key}/agent-tool`, { name, arguments: args });
  userTool = (key: string, name: string, args: Record<string, unknown>) =>
    this.call<ToolOutcome & { status: string }>('POST', `/sessions/${key}/user-tool`, {
      name,
      arguments: args,
    });
  log = (key: string) =>
    this.call<{ log: AgentLogEntry[] }>('GET', `/sessions/${key}/log`).then((d) => d.log);
  score = (key: string) => this.call<Score>('POST', `/sessions/${key}/score`);
}
