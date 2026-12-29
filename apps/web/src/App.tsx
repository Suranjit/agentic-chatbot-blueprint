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
  type AgentInfo,
  type Api,
  type Citation,
  type PublicConfig,
  type ScenarioSummary,
  type Session,
} from './api';
import { PhonePanel } from './PhonePanel';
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
  const go = async (username: string, password: string) => {
    setPending(true);
    setError(undefined);
    try {
      onSignedIn(await signIn(cfg, username, password));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void go(String(f.get('username')), String(f.get('password')));
  };
  const demo = cfg.demo;
  return (
    <form className="signin" onSubmit={submit}>
      <h1>Agentic chatbot</h1>
      {demo && (
        <>
          <button
            type="button"
            className="demo"
            disabled={pending}
            onClick={() => void go(demo.username, demo.password)}
          >
            Try the demo
          </button>
          <p className="or">or sign in</p>
        </>
      )}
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
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [draftAgent, setDraftAgent] = useState<string>();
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
    void api.listAgents().then(
      (a) => {
        setAgents(a);
        setDraftAgent((d) => d ?? a[0]?.id);
      },
      () => undefined,
    );
  }, [refresh, api]);
  const onCreated = useCallback(
    (id: string) => {
      setSessionId(id);
      refresh();
    },
    [refresh],
  );
  const { turns, session, send, start, busy, error } = useChat(
    api,
    sessionId,
    onCreated,
    draftAgent,
  );
  const agentName = (id?: string) => agents.find((a) => a.id === id)?.name;
  const draft = agents.find((a) => a.id === draftAgent);
  const telecom = sessionId && session?.agent === 'telecom' ? session : undefined;
  // A new chat for an agent that needs a scenario can't start from the composer.
  const needsScenario = !sessionId && draft?.requiresScenario;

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
                title={agentName(s.agent)}
              >
                <span className={`agent-dot ${s.agent ?? 'support'}`} aria-hidden />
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
      <main className={telecom ? 'with-phone' : ''}>
        <section className="chat">
          {sessionId && session && (
            <header className="chat-head">
              <span className={`agent-dot ${session.agent ?? 'support'}`} aria-hidden />
              {agentName(session.agent) ?? 'Chat'}
            </header>
          )}
          {turns.length === 0 && !sessionId ? (
            <NewChat
              api={api}
              agents={agents}
              agent={draftAgent}
              onAgent={setDraftAgent}
              busy={busy}
              onPrompt={send}
              onStart={start}
            />
          ) : turns.length === 0 && telecom ? (
            <div className="empty">
              <h2>You are the customer</h2>
              <p>
                Read your situation on the right, then tell the agent what is wrong, for example
                “Hi, my mobile data isn’t working.”
              </p>
            </div>
          ) : (
            <Messages turns={turns} />
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <Composer
            disabled={busy || !!needsScenario}
            onSend={send}
            placeholder={
              telecom
                ? 'Write to the agent as the customer…'
                : needsScenario
                  ? 'Pick a scenario above to start'
                  : 'Ask about a ticket, e.g. Please investigate ticket SUP-1001.'
            }
          />
        </section>
        {telecom && <PhonePanel api={api} sessionId={telecom.sessionId} busy={busy} />}
      </main>
    </div>
  );
}

function Messages({ turns }: { turns: ChatTurn[] }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView.
    void end.current?.scrollIntoView({ block: 'end' });
  }, [turns]);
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
              <>
                {t.status === 'completed' && (
                  // Older turns can have finished with no answer (the worker now fails these).
                  <p className="error">No answer. Please try again.</p>
                )}
                {t.status !== 'failed' && t.status !== 'completed' && (
                  <span className="typing">Thinking…</span>
                )}
              </>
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
                        <a
                          href={/^https?:\/\//.test(c.url) ? c.url : undefined}
                          target="_blank"
                          rel="noreferrer noopener"
                        >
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

/** A new chat: pick an agent, then one of its scenarios (or just type, if it allows). */
function NewChat({
  api,
  agents,
  agent,
  onAgent,
  busy,
  onPrompt,
  onStart,
}: {
  api: Api;
  agents: AgentInfo[];
  agent: string | undefined;
  onAgent: (id: string) => void;
  busy: boolean;
  onPrompt: (text: string) => Promise<void>;
  onStart: (agent: string, scenario: string, title: string) => Promise<void>;
}) {
  // Scenarios are kept with the agent they belong to, so a list never shows under another agent.
  const [loaded, setLoaded] = useState<{ agent: string; list: ScenarioSummary[] }>();
  const [failed, setFailed] = useState<string>();
  const current = agents.find((a) => a.id === agent);
  const scenarios = loaded && loaded.agent === agent ? loaded.list : [];
  useEffect(() => {
    setFailed(undefined);
    if (!agent) return;
    let stale = false;
    api.listScenarios(agent).then(
      (list) => !stale && setLoaded({ agent, list }),
      (e: Error) => !stale && setFailed(e.message),
    );
    return () => {
      stale = true;
    };
  }, [api, agent]);
  const pick = (s: ScenarioSummary) =>
    s.prompt ? void onPrompt(s.prompt) : void onStart(agent!, s.id, s.title);
  return (
    <div className="empty">
      <h2>Choose an agent</h2>
      <div className="agents" role="tablist">
        {agents.map((a) => (
          <button
            key={a.id}
            role="tab"
            aria-selected={a.id === agent}
            className={a.id === agent ? 'agent active' : 'agent'}
            onClick={() => onAgent(a.id)}
          >
            <span className={`agent-dot ${a.id}`} aria-hidden />
            <strong>{a.name}</strong>
            <small>{a.description}</small>
          </button>
        ))}
      </div>
      {current?.unavailable && (
        <p className="notice" role="status">
          {current.unavailable}
        </p>
      )}
      {failed && <p className="error">{failed}</p>}
      <p>
        {current?.requiresScenario
          ? 'Pick a scenario to play.'
          : 'Pick a ticket to investigate, or ask about an alert.'}
      </p>
      <ul className="tickets" data-testid="tickets">
        {scenarios.map((t) => (
          <li key={t.id}>
            <button type="button" disabled={busy} onClick={() => pick(t)}>
              {t.badge && <span className={`prio ${t.badge}`}>{t.badge}</span>}
              <span className="ticket-title">
                <strong>{t.title}</strong>
                {t.subtitle && <small>{t.subtitle}</small>}
              </span>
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
  placeholder,
}: {
  disabled: boolean;
  onSend: (text: string) => Promise<void>;
  placeholder: string;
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
        placeholder={placeholder}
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
