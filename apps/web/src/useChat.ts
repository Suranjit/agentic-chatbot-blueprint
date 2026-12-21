import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type Api, type Citation, type Session, type Turn } from './api';
import { followTurn, type StreamEvent } from './sse';

export interface ToolStep {
  id: string;
  name: string;
  summary?: string;
}

export interface ChatTurn {
  turnId?: string;
  userText: string;
  text: string;
  status: 'sending' | 'queued' | 'running' | 'completed' | 'failed';
  tools: ToolStep[];
  citations: Citation[];
  error?: string;
}

const fromTurn = (t: Turn): ChatTurn => ({
  turnId: t.turnId,
  userText: t.userText,
  text: t.answerText ?? '',
  status: t.status,
  tools: [],
  citations: t.citations ?? [],
  ...(t.error ? { error: t.error.message } : {}),
});

/** Chat state for one session: history, sending with an idempotency key, and live streaming. */
export function useChat(
  api: Api,
  sessionId: string | undefined,
  onSessionCreated: (id: string) => void,
  /** The agent a new chat is created for. */
  draftAgent: string | undefined,
) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();
  const abort = useRef<AbortController | undefined>(undefined);
  const current = useRef<string | undefined>(sessionId);
  /** A session this hook just created: its draft turn is already on screen, don't reload it. */
  const created = useRef<string | undefined>(undefined);

  const update = (turnId: string, f: (t: ChatTurn) => ChatTurn) =>
    setTurns((ts) => ts.map((t) => (t.turnId === turnId ? f(t) : t)));

  const follow = useCallback(
    (sid: string, turnId: string) => {
      abort.current?.abort();
      const ctl = new AbortController();
      abort.current = ctl;
      const onEvent = (e: StreamEvent) => update(turnId, (t) => apply(t, e));
      followTurn(
        `/v1/sessions/${sid}/turns/${turnId}/events`,
        api.token,
        onEvent,
        ctl.signal,
      ).catch(() =>
        update(turnId, (t) => ({
          ...t,
          status: 'failed',
          error: 'Lost connection to the server.',
        })),
      );
    },
    [api],
  );

  // Load the session, and resume streaming a turn that is still running.
  useEffect(() => {
    if (sessionId && sessionId === created.current) {
      created.current = undefined;
      return;
    }
    current.current = sessionId;
    abort.current?.abort();
    setError(undefined);
    if (!sessionId) {
      setSession(undefined);
      return setTurns([]);
    }
    let stale = false;
    api
      .getSession(sessionId)
      .then(({ session: s, turns: ts }) => {
        if (stale) return;
        setSession(s);
        const mapped = ts.map(fromTurn);
        // A running turn replays its journal from the start to rebuild partial text.
        const live = mapped.find((t) => t.status === 'queued' || t.status === 'running');
        if (live?.turnId) {
          live.text = '';
          follow(sessionId, live.turnId);
        }
        setTurns(mapped);
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      stale = true;
    };
  }, [api, sessionId, follow]);

  const send = useCallback(
    async (text: string) => {
      setError(undefined);
      let sid = current.current;
      const draft: ChatTurn = {
        userText: text,
        text: '',
        status: 'sending',
        tools: [],
        citations: [],
      };
      setTurns((ts) => [...ts, draft]);
      try {
        if (!sid) {
          const s = await api.createSession(text.slice(0, 60), draftAgent);
          sid = s.sessionId;
          current.current = sid;
          created.current = sid;
          setSession(s);
          onSessionCreated(sid);
        }
        // One key per message: a retry after a network error can never create a second turn.
        const key = crypto.randomUUID();
        let res;
        for (let attempt = 1; ; attempt++) {
          try {
            res = await api.submitTurn(sid, text, key);
            break;
          } catch (e) {
            if (e instanceof ApiError || attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 500 * attempt));
          }
        }
        const turnId = res.turnId;
        setTurns((ts) => ts.map((t) => (t === draft ? { ...t, turnId, status: 'queued' } : t)));
        follow(sid, turnId);
      } catch (e) {
        setTurns((ts) => ts.filter((t) => t !== draft));
        setError((e as Error).message);
      }
    },
    [api, follow, onSessionCreated, draftAgent],
  );

  /** Start a session for a scenario without sending a message (the user writes first). */
  const start = useCallback(
    async (agent: string, scenario: string, title: string) => {
      setError(undefined);
      try {
        const s = await api.createSession(title, agent, scenario);
        current.current = s.sessionId;
        created.current = s.sessionId;
        setSession(s);
        setTurns([]);
        onSessionCreated(s.sessionId);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [api, onSessionCreated],
  );

  useEffect(() => () => abort.current?.abort(), []);

  const busy = turns.some((t) => ['sending', 'queued', 'running'].includes(t.status));
  return { turns, session, send, start, busy, error };
}

function apply(t: ChatTurn, e: StreamEvent): ChatTurn {
  const d = e.data;
  switch (e.type) {
    case 'turn.started':
      return { ...t, status: 'running' };
    case 'turn.restarted':
      // Another worker took over: drop the partial answer, it will be streamed again.
      return { ...t, status: 'running', text: '', tools: [] };
    case 'text':
      return { ...t, text: t.text + String(d.text) };
    case 'tool.call':
      return { ...t, tools: [...t.tools, { id: String(d.id), name: String(d.name) }] };
    case 'tool.result':
      return {
        ...t,
        tools: t.tools.map((s) => (s.id === d.id ? { ...s, summary: String(d.summary) } : s)),
      };
    case 'turn.completed':
      return {
        ...t,
        status: 'completed',
        text: String(d.text),
        citations: d.citations as Citation[],
      };
    case 'turn.failed':
      return {
        ...t,
        status: 'failed',
        text: String(d.partialText ?? t.text),
        error: String(d.message),
      };
    default:
      return t;
  }
}
