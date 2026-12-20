import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  client,
  getConfig,
  type Api,
  type Citation,
  type PublicConfig,
  type Session,
  type TicketSummary,
} from './api';
import { restore, signIn, signOut, type SignedIn } from './auth';
import { useChat, type ChatTurn } from './useChat';

export function App() {
  const [cfg, setCfg] = useState<PublicConfig>();
  const [user, setUser] = useState<SignedIn | undefined>(restore);
  const [cfgError, setCfgError] = useState<string>();

  useEffect(() => {
    getConfig().then(setCfg, (e: Error) => setCfgError(e.message));
  }, []);

  if (cfgError) return <p className="center">The API is not reachable: {cfgError}</p>;
  if (!cfg) return <p className="center">Loading…</p>;
  if (!user) return <SignIn cfg={cfg} onSignedIn={setUser} />;
  return (
    <Chat
      user={user}
      onSignOut={() => {
        signOut();
        setUser(undefined);
      }}
    />
  );
}

function SignIn({ cfg, onSignedIn }: { cfg: PublicConfig; onSignedIn: (u: SignedIn) => void }) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setPending(true);
    setError(undefined);
    try {
      onSignedIn(await signIn(cfg, String(f.get('username')), String(f.get('password'))));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <form className="signin" onSubmit={submit}>
      <h1>Support desk assistant</h1>
      <label>
        Username
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Chat({ user, onSignOut }: { user: SignedIn; onSignOut: () => void }) {
  const api = useMemo(() => client(user.idToken, onSignOut), [user.idToken, onSignOut]);
  const [sessions, setSessions] = useState<Session[]>([]);
  // The open chat lives in the URL, so a reload (or a dropped tab) comes back to it.
  const [sessionId, setSessionId] = useState<string | undefined>(
    () => /^#s=([\w-]+)$/.exec(location.hash)?.[1],
  );
  useEffect(() => {
    history.replaceState(null, '', sessionId ? `#s=${sessionId}` : location.pathname);
  }, [sessionId]);
  const refresh = useCallback(
    () => void api.listSessions().then(setSessions, () => undefined),
    [api],
  );
  useEffect(() => {
    refresh();
  }, [refresh]);
  const onCreated = useCallback(
    (id: string) => {
      setSessionId(id);
      refresh();
    },
    [refresh],
  );
  const { turns, send, busy, error } = useChat(api, sessionId, onCreated);

  return (
    <div className="layout">
      <aside>
        <button className="new" onClick={() => setSessionId(undefined)}>
          + New chat
        </button>
        <ul>
          {sessions.map((s) => (
            <li key={s.sessionId}>
              <button
                className={s.sessionId === sessionId ? 'active' : ''}
                onClick={() => setSessionId(s.sessionId)}
              >
                {s.title}
              </button>
            </li>
          ))}
        </ul>
        <footer>
          <span data-testid="whoami">
            {user.username} · {user.tenant}
          </span>
          <button onClick={onSignOut}>Sign out</button>
        </footer>
      </aside>
      <main>
        <Messages turns={turns} api={api} onPick={send} busy={busy} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Composer disabled={busy} onSend={send} />
      </main>
    </div>
  );
}

function Messages({
  turns,
  api,
  onPick,
  busy,
}: {
  turns: ChatTurn[];
  api: Api;
  onPick: (text: string) => Promise<void>;
  busy: boolean;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView.
    void end.current?.scrollIntoView({ block: 'end' });
  }, [turns]);
  if (turns.length === 0) return <Tickets api={api} onPick={onPick} busy={busy} />;
  return (
    <div className="messages">
      {turns.map((t, i) => (
        <div key={t.turnId ?? `draft-${i}`} className="turn">
          <div className="bubble user">{t.userText}</div>
          <div className="bubble assistant" data-testid="answer" data-status={t.status}>
            {t.tools.map((s) => (
              <div key={s.id} className="tool" data-testid="tool-step">
                🔎 {s.name.replace(/_/g, ' ')}
                {s.summary ? ` — ${s.summary}` : '…'}
              </div>
            ))}
            {t.text ? (
              <Answer text={t.text} citations={t.citations} turnKey={t.turnId ?? `draft-${i}`} />
            ) : (
              t.status !== 'failed' && <span className="typing">Thinking…</span>
            )}
            {t.status === 'failed' && <p className="error">{t.error}</p>}
            {t.citations.length > 0 && (
              <ol className="sources" data-testid="sources">
                {t.citations.map((c, n) => (
                  <li key={c.id}>
                    <details id={sourceId(t.turnId ?? `draft-${i}`, n)} data-testid="source">
                      <summary>{c.title}</summary>
                      {c.excerpt && <blockquote>{c.excerpt}</blockquote>}
                      {c.url && (
                        <a href={c.url} target="_blank" rel="noreferrer noopener">
                          Open the full runbook ↗
                        </a>
                      )}
                    </details>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

const sourceId = (turnKey: string, n: number) => `src-${turnKey}-${n}`;

/** Open a source under the answer and bring it into view. */
function openSource(id: string) {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLDetailsElement)) return;
  el.open = true;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1200);
  void el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** The sample tickets, offered when a chat is empty. */
function Tickets({
  api,
  onPick,
  busy,
}: {
  api: Api;
  onPick: (text: string) => Promise<void>;
  busy: boolean;
}) {
  const [tickets, setTickets] = useState<TicketSummary[]>([]);
  useEffect(() => {
    void api.listTickets().then(setTickets, () => undefined);
  }, [api]);
  return (
    <div className="empty">
      <h2>Tier 2/3 support desk</h2>
      <p>Pick a ticket to investigate, or ask about an alert.</p>
      <ul className="tickets" data-testid="tickets">
        {tickets.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onPick(`Please investigate ticket ${t.id}.`)}
            >
              <span className={`prio ${t.priority}`}>{t.priority}</span>
              <strong>{t.id}</strong> {t.subject}
              <small>{t.customer}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Render an answer: paragraphs, **bold**, `code`, and `[doc:id]` markers as numbered links to
 * the verified sources. Markers for documents that were not retrieved are dropped.
 */
function Answer({
  text,
  citations,
  turnKey,
}: {
  text: string;
  citations: Citation[];
  turnKey: string;
}) {
  const inline = (para: string, pk: number) => {
    const parts: ReactNode[] = [];
    let last = 0;
    for (const m of para.matchAll(/\s?\[doc:([^\]\s]+)\]|\*\*([^*]+)\*\*|`([^`]+)`/g)) {
      parts.push(para.slice(last, m.index));
      const key = `${pk}-${m.index}`;
      if (m[2] !== undefined) parts.push(<strong key={key}>{m[2]}</strong>);
      else if (m[3] !== undefined) parts.push(<code key={key}>{m[3]}</code>);
      else {
        const n = citations.findIndex((c) => c.id === m[1]);
        if (n >= 0) {
          parts.push(
            <sup key={key}>
              <button
                type="button"
                className="cite"
                title={citations[n]!.title}
                aria-label={`Source ${n + 1}: ${citations[n]!.title}`}
                onClick={() => openSource(sourceId(turnKey, n))}
              >
                [{n + 1}]
              </button>
            </sup>,
          );
        }
      }
      last = m.index + m[0].length;
    }
    parts.push(para.slice(last));
    return parts;
  };
  return (
    <div className="answer-text">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i}>{inline(p, i)}</p>
      ))}
    </div>
  );
}

function Composer({
  disabled,
  onSend,
}: {
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || disabled) return;
    setText('');
    void onSend(t);
  };
  return (
    <form className="composer" onSubmit={submit}>
      <input
        aria-label="Message"
        placeholder="Ask about a ticket, e.g. Please investigate ticket SUP-1001."
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={4000}
      />
      <button type="submit" disabled={disabled || !text.trim()}>
        Send
      </button>
    </form>
  );
}
