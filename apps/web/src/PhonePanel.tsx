import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Api, Phone, Score, ToolSchema } from './api';

const label = (name: string) => name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const needsArgs = (t: ToolSchema) => (t.parameters.required ?? []).length > 0;
const isCheck = (t: ToolSchema) => /^(check_|can_|run_)/.test(t.name);

interface LogEntry {
  name: string;
  content: string;
  isError: boolean;
}

/**
 * The customer's side of a τ²-bench telecom chat: who you are, your (simulated) phone, the
 * actions you can take on it, and scoring once the conversation is done.
 */
export function PhonePanel({
  api,
  sessionId,
  busy,
}: {
  api: Api;
  sessionId: string;
  busy: boolean;
}) {
  const [phone, setPhone] = useState<Phone>();
  const [error, setError] = useState<string>();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [acting, setActing] = useState(false);
  const [score, setScore] = useState<Score>();

  const load = useCallback(
    () =>
      api.phone(sessionId).then(
        (p) => {
          setPhone(p);
          setError(undefined);
        },
        (e: Error) => setError(e.message),
      ),
    [api, sessionId],
  );
  useEffect(() => {
    setLog([]);
    setScore(undefined);
    void load();
  }, [load]);
  // The agent's tools can change the account (e.g. enable roaming): refresh after each answer.
  useEffect(() => {
    if (!busy) void load();
  }, [busy, load]);

  const act = async (name: string, args: Record<string, unknown> = {}) => {
    setActing(true);
    setScore(undefined);
    try {
      const r = await api.phoneAction(sessionId, name, args);
      setLog((l) => [{ name, content: r.content, isError: r.isError }, ...l].slice(0, 12));
      setPhone((p) => (p ? { ...p, status: r.status } : p));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActing(false);
    }
  };

  const finish = async () => {
    setActing(true);
    try {
      setScore(await api.score(sessionId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActing(false);
    }
  };

  if (!phone) {
    return (
      <div className="phone" role="complementary" aria-label="Your phone">
        {error ? <p className="error">{error}</p> : <p>Loading your phone…</p>}
      </div>
    );
  }
  const s = phone.scenario;
  const simple = phone.userTools.filter((t) => !needsArgs(t));
  const withArgs = phone.userTools.filter(needsArgs);

  return (
    <div className="phone" role="complementary" aria-label="Your phone" data-testid="phone">
      <section className="situation">
        <h3>Your situation</h3>
        <p>{s.reasonForCall}</p>
        {s.knownInfo && (
          <p>
            <strong>You know:</strong> {s.knownInfo}
          </p>
        )}
        {s.unknownInfo && (
          <p>
            <strong>You don’t know:</strong> {s.unknownInfo}
          </p>
        )}
        {s.instructions && (
          <details>
            <summary>How to play this customer</summary>
            <p>{s.instructions}</p>
          </details>
        )}
      </section>

      <section>
        <h3>Your phone</h3>
        <pre className="status" data-testid="phone-status">
          {phone.status}
        </pre>
        <p className="hint">
          Do what the agent asks here, then tell the agent what you see. The agent can’t see your
          phone.
        </p>
        <h4>Check</h4>
        <div className="actions">
          {simple.filter(isCheck).map((t) => (
            <button
              key={t.name}
              title={t.description}
              disabled={acting}
              onClick={() => void act(t.name)}
            >
              {label(t.name)}
            </button>
          ))}
        </div>
        <h4>Change</h4>
        <div className="actions">
          {simple
            .filter((t) => !isCheck(t))
            .map((t) => (
              <button
                key={t.name}
                title={t.description}
                disabled={acting}
                onClick={() => void act(t.name)}
              >
                {label(t.name)}
              </button>
            ))}
        </div>
        {withArgs.length > 0 && <ArgsAction tools={withArgs} disabled={acting} onRun={act} />}
      </section>

      {log.length > 0 && (
        <section>
          <h3>What happened</h3>
          <ol className="phone-log" data-testid="phone-log">
            {log.map((e, i) => (
              <li key={log.length - i} className={e.isError ? 'error' : ''}>
                <strong>{label(e.name)}</strong>
                <pre>{e.content}</pre>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="scoring">
        <h3>Finish</h3>
        <p className="hint">When the agent has fixed your problem (or given up), score the chat.</p>
        <button className="primary" disabled={acting || busy} onClick={() => void finish()}>
          Finish and score
        </button>
        {score && <ScoreCard score={score} />}
      </section>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function ArgsAction({
  tools,
  disabled,
  onRun,
}: {
  tools: ToolSchema[];
  disabled: boolean;
  onRun: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState(tools[0]!.name);
  const tool = tools.find((t) => t.name === name)!;
  const props = Object.entries(tool.parameters.properties ?? {});
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const args: Record<string, unknown> = {};
    for (const [k, p] of props) {
      const v = String(f.get(k) ?? '').trim();
      if (!v) continue;
      if (p.type === 'boolean') args[k] = v === 'true';
      else if (p.type === 'number' || p.type === 'integer') args[k] = Number(v);
      else if (p.type === 'object') {
        try {
          args[k] = JSON.parse(v);
        } catch {
          args[k] = v;
        }
      } else args[k] = v;
    }
    void onRun(name, args);
  };
  return (
    <form className="args-action" onSubmit={submit}>
      <h4>With details</h4>
      <select value={name} onChange={(e) => setName(e.target.value)} aria-label="Action">
        {tools.map((t) => (
          <option key={t.name} value={t.name}>
            {label(t.name)}
          </option>
        ))}
      </select>
      {props.map(([k, p]) =>
        p.enum ? (
          <select key={`${name}-${k}`} name={k} aria-label={k} title={p.description}>
            {p.enum.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        ) : p.type === 'boolean' ? (
          <select key={`${name}-${k}`} name={k} aria-label={k} title={p.description}>
            <option>true</option>
            <option>false</option>
          </select>
        ) : (
          <input
            key={`${name}-${k}`}
            name={k}
            aria-label={k}
            placeholder={k.replace(/_/g, ' ')}
            title={p.description}
          />
        ),
      )}
      <button type="submit" disabled={disabled}>
        Run
      </button>
    </form>
  );
}

function ScoreCard({ score }: { score: Score }) {
  const passed = score.reward >= 1;
  return (
    <div className={passed ? 'score pass' : 'score fail'} data-testid="score" role="status">
      <p className="verdict">
        {passed ? '✅ Solved' : '❌ Not solved'} · reward {score.reward}
      </p>
      <ul>
        {score.checks.map((c) => (
          <li key={c.check}>
            {c.met ? '✓' : '✗'} <code>{c.check}</code>
          </li>
        ))}
      </ul>
      {score.expectedActions.length > 0 && (
        <details>
          <summary>Expected fix</summary>
          <ul>
            {score.expectedActions.map((a, i) => (
              <li key={i}>
                {a.requestor === 'user' ? 'You' : 'Agent'}: <code>{a.name}</code>
                {Object.keys(a.arguments).length > 0 && <code>{JSON.stringify(a.arguments)}</code>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="hint">{score.note}</p>
    </div>
  );
}
