export interface Citation {
  id: string;
  title: string;
  excerpt?: string;
  url?: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  description: string;
  requiresScenario: boolean;
  unavailable?: string;
}

export interface ScenarioSummary {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  prompt?: string;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    properties?: Record<string, { type?: string; description?: string; enum?: string[] }>;
    required?: string[];
  };
}

export interface Phone {
  scenario: {
    id: string;
    title: string;
    persona: string | null;
    reasonForCall: string;
    knownInfo: string | null;
    unknownInfo: string | null;
    instructions: string | null;
  };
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

export interface Session {
  sessionId: string;
  title: string;
  updatedAt: string;
  activeTurnId?: string;
  agent?: string;
  scenario?: string;
}

export interface Turn {
  turnId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  userText: string;
  answerText?: string;
  citations?: Citation[];
  error?: { code: string; message: string };
}

export interface PublicConfig {
  region: string;
  userPoolClientId: string;
  cognitoUrl: string;
  /** Set on the public demo: a shared login for the "Try the demo" button. */
  demo?: { username: string; password: string };
}

/**
 * Sessions this browser created. A shared demo account lists only these (the API ignores the
 * list for ordinary accounts), so visitors don't see each other's chats.
 */
const MINE = 'chatbot:sessions';
const mine = (): string[] => {
  try {
    return (JSON.parse(localStorage.getItem(MINE) ?? '[]') as string[]).slice(0, 50);
  } catch {
    return [];
  }
};
const remember = (id: string) =>
  localStorage.setItem(MINE, JSON.stringify([id, ...mine().filter((x) => x !== id)].slice(0, 50)));

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function getConfig(): Promise<PublicConfig> {
  const r = await fetch('/v1/config');
  if (!r.ok) throw new ApiError(r.status, 'config unavailable');
  return (await r.json()) as PublicConfig;
}

export function client(token: string, onUnauthorized: () => void) {
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const r = await fetch(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (r.status === 401) onUnauthorized();
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw new ApiError(r.status, data.error ?? r.statusText);
    return data;
  }
  return {
    token,
    listSessions: () =>
      call<{ sessions: Session[] }>(
        'GET',
        `/v1/sessions?ids=${encodeURIComponent(mine().join(','))}`,
      ).then((d) => d.sessions),
    listAgents: () => call<{ agents: AgentInfo[] }>('GET', '/v1/agents').then((d) => d.agents),
    listScenarios: (agent: string) =>
      call<{ scenarios: ScenarioSummary[] }>('GET', `/v1/agents/${agent}/scenarios`).then(
        (d) => d.scenarios,
      ),
    createSession: (title: string, agent?: string, scenario?: string) =>
      call<Session>('POST', '/v1/sessions', {
        title,
        ...(agent ? { agent } : {}),
        ...(scenario ? { scenario } : {}),
      }).then((s) => {
        remember(s.sessionId);
        return s;
      }),
    phone: (sessionId: string) => call<Phone>('GET', `/v1/sessions/${sessionId}/telecom/phone`),
    phoneAction: (sessionId: string, name: string, args: Record<string, unknown>) =>
      call<{ content: string; isError: boolean; status: string }>(
        'POST',
        `/v1/sessions/${sessionId}/telecom/actions`,
        { name, arguments: args },
      ),
    score: (sessionId: string) => call<Score>('POST', `/v1/sessions/${sessionId}/telecom/score`),
    getSession: (id: string) =>
      call<{ session: Session; turns: Turn[] }>('GET', `/v1/sessions/${id}`),
    submitTurn: (sessionId: string, text: string, idempotencyKey: string) =>
      call<{ turnId: string; duplicate?: boolean }>(
        'POST',
        `/v1/sessions/${sessionId}/turns`,
        { text },
        { 'idempotency-key': idempotencyKey },
      ),
  };
}

export type Api = ReturnType<typeof client>;
