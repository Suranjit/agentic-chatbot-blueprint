import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The knowledge base: the Prometheus Operator runbooks (Apache-2.0), vendored unmodified in
 * data/prometheus-operator-runbooks by scripts/sync-runbooks.sh.
 */
export interface Runbook {
  /** Citation id, e.g. `runbook:kubernetes/KubePodCrashLooping`. */
  id: string;
  alert: string;
  group: string;
  title: string;
  url: string;
  /** Section name (lower case, e.g. `meaning`, `diagnosis`) → text. */
  sections: Record<string, string>;
}

export const RUNBOOK_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../data/prometheus-operator-runbooks',
);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : [],
  );
}

export function parseRunbook(group: string, alert: string, md: string): Runbook {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md);
  const body = front ? md.slice(front[0].length) : md;
  const frontTitle = front ? /^title:\s*(.+)$/m.exec(front[1]!)?.[1]?.trim() : undefined;
  const sections: Record<string, string> = {};
  let current = 'summary';
  for (const line of body.split('\n')) {
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      current = h2[1]!.trim().toLowerCase();
      continue;
    }
    if (/^#\s/.test(line)) continue;
    sections[current] = `${sections[current] ?? ''}${line}\n`;
  }
  for (const k of Object.keys(sections)) {
    sections[k] = sections[k]!.trim();
    if (!sections[k]) delete sections[k];
  }
  return {
    id: `runbook:${group}/${alert}`,
    alert,
    group,
    title: frontTitle ?? alert,
    url: `https://runbooks.prometheus-operator.dev/runbooks/${group}/${alert.toLowerCase()}/`,
    sections,
  };
}

let cache: Runbook[] | undefined;

export function loadRunbooks(dir = RUNBOOK_DIR): Runbook[] {
  if (dir === RUNBOOK_DIR && cache) return cache;
  const out = walk(dir)
    .filter((f) => !/(SOURCE|README)\.md$/.test(f))
    .map((f) => {
      const [group, file] = relative(dir, f).split(sep);
      return parseRunbook(group!, file!.replace(/\.md$/, ''), readFileSync(f, 'utf8'));
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (dir === RUNBOOK_DIR) cache = out;
  return out;
}

const STOP = new Set(
  'a an and are as at be by for from has have how i in is it its my of on or our that the this to was we what when why with you your can do does not no'.split(
    ' ',
  ),
);

/** Lower-case word tokens; CamelCase alert names also yield their parts. */
export function tokenize(s: string): string[] {
  const words = s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.filter((w) => w.length > 1 && !STOP.has(w));
}

/**
 * Kubernetes status reasons and events that engineers search for, mapped to the alert whose
 * runbook covers them. The runbooks are written per alert and rarely name these reasons.
 */
export const SYMPTOM_ALERTS: Record<string, string[]> = {
  crashloopbackoff: ['KubePodCrashLooping'],
  oomkilled: ['KubePodCrashLooping'],
  imagepullbackoff: ['KubeContainerWaiting'],
  errimagepull: ['KubeContainerWaiting'],
  createcontainerconfigerror: ['KubeContainerWaiting'],
  containercreating: ['KubeContainerWaiting'],
  failedscheduling: ['KubeDeploymentReplicasMismatch', 'KubePodNotReady'],
  evicted: ['NodeFilesystemSpaceFillingUp'],
  diskpressure: ['NodeFilesystemSpaceFillingUp'],
  backofflimitexceeded: ['KubeJobFailed'],
  conntrack: ['NodeHighNumberConntrackEntriesUsed'],
};

export interface SearchHit {
  runbook: Runbook;
  score: number;
}

/**
 * BM25 over each runbook's title and text. A query that names an alert exactly ranks that
 * alert's runbook first: on-call engineers usually search by alert name.
 */
export class RunbookIndex {
  private readonly docs: { rb: Runbook; tf: Map<string, number>; len: number }[];
  private readonly df = new Map<string, number>();
  private readonly avgLen: number;

  constructor(readonly runbooks: Runbook[] = loadRunbooks()) {
    this.docs = runbooks.map((rb) => {
      const tokens = tokenize(`${rb.alert} ${rb.title} ${Object.values(rb.sections).join(' ')}`);
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      return { rb, tf, len: tokens.length };
    });
    this.avgLen = this.docs.reduce((n, d) => n + d.len, 0) / Math.max(1, this.docs.length);
  }

  get(id: string): Runbook | undefined {
    return this.runbooks.find((r) => r.id === id || r.alert.toLowerCase() === id.toLowerCase());
  }

  search(query: string, topK = 3): SearchHit[] {
    const q = [...new Set(tokenize(query))];
    const names = new Set(query.split(/[^A-Za-z0-9]+/).map((w) => w.toLowerCase()));
    const N = this.docs.length;
    const k1 = 1.2;
    const b = 0.75;
    return this.docs
      .map(({ rb, tf, len }) => {
        let score = 0;
        for (const t of q) {
          const f = tf.get(t);
          if (!f) continue;
          const df = this.df.get(t) ?? 0;
          const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
          score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / this.avgLen));
        }
        if (names.has(rb.alert.toLowerCase())) score += 100;
        for (const n of names) {
          const i = SYMPTOM_ALERTS[n]?.indexOf(rb.alert) ?? -1;
          if (i >= 0) score += 50 - i;
        }
        return { runbook: rb, score };
      })
      .filter((h) => h.score > 0)
      .sort((a, b2) => b2.score - a.score)
      .slice(0, Math.max(1, Math.min(topK, 5)));
  }
}

/** A runbook trimmed for the model's context: the sections that drive a diagnosis. */
export function runbookForModel(rb: Runbook, maxChars = 1800): Record<string, string> {
  const pick = ['meaning', 'impact', 'diagnosis', 'mitigation'];
  const out: Record<string, string> = { id: rb.id, alert: rb.alert, title: rb.title };
  let budget = maxChars;
  for (const k of [...pick, ...Object.keys(rb.sections).filter((s) => !pick.includes(s))]) {
    const v = rb.sections[k];
    if (!v || budget <= 0) continue;
    out[k] = v.length > budget ? `${v.slice(0, budget)}…` : v;
    budget -= v.length;
  }
  return out;
}

/** Short excerpt shown to the user when they open a citation. */
export function runbookExcerpt(rb: Runbook): string {
  const s = rb.sections;
  const text = [s.meaning, s.mitigation ? `Mitigation: ${s.mitigation}` : '']
    .filter(Boolean)
    .join('\n\n');
  return text.length > 700 ? `${text.slice(0, 700)}…` : text;
}
