export interface Citation {
  id: string;
  title: string;
  excerpt?: string;
  url?: string;
}

export interface TicketSummary {
  id: string;
  customer: string;
  priority: string;
  subject: string;
}

export interface Session {
  sessionId: string;
  title: string;
  updatedAt: string;
  activeTurnId?: string;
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
}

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
      call<{ sessions: Session[] }>('GET', '/v1/sessions').then((d) => d.sessions),
    listTickets: () =>
      call<{ tickets: TicketSummary[] }>('GET', '/v1/tickets').then((d) => d.tickets),
    createSession: (title: string) => call<Session>('POST', '/v1/sessions', { title }),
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
