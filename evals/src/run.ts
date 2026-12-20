/**
 * Run the Tier 2/3 support scenarios against a model and write a report.
 *
 *   pnpm --filter @chatbot/evals eval [--only id,id] [--category storage] [--min 80] [--out dir]
 *
 * The model comes from MODEL_PROVIDER (scripted | ollama | bedrock), as for the worker.
 * `scripted` replays the reference solutions and must score 100%.
 */
import { SCENARIOS, runScenario, supportModelFromEnv, type ScenarioResult } from '@chatbot/support';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    only: { type: 'string' },
    category: { type: 'string' },
    min: { type: 'string' },
    out: { type: 'string' },
    concurrency: { type: 'string' },
  },
});

const provider = process.env.MODEL_PROVIDER ?? 'scripted';
const modelName =
  provider === 'ollama'
    ? `ollama/${process.env.OLLAMA_MODEL ?? 'qwen3:4b'}`
    : provider === 'bedrock'
      ? `bedrock/${process.env.BEDROCK_MODEL_ID ?? '?'}`
      : 'scripted (reference replay)';
const model = supportModelFromEnv({ SCRIPTED_CHUNK_DELAY_MS: '0', ...process.env });
const only = args.only?.split(',').map((s) => s.trim());
const scenarios = SCENARIOS.filter(
  (s) => (!only || only.includes(s.id)) && (!args.category || s.category === args.category),
);
if (scenarios.length === 0) throw new Error('no scenarios match the filters');
const min = Number(args.min ?? (provider === 'scripted' ? 100 : 0));
const concurrency = Number(args.concurrency ?? (provider === 'scripted' ? 8 : 1));

const out = (s: string) => process.stdout.write(s);
out(`Support evals: ${scenarios.length} scenarios, model ${modelName}\n`);

const results: ScenarioResult[] = [];
const queue = [...scenarios];
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const r = await runScenario(s, model);
      results.push(r);
      const failed = r.checks.filter((c) => !c.pass);
      out(`${r.passed ? 'PASS' : 'FAIL'}  ${r.scenario}  (${(r.durationMs / 1000).toFixed(1)}s)\n`);
      for (const c of failed) out(`        ✗ ${c.name}: ${c.detail}\n`);
    }
  }),
);
results.sort(
  (a, b) =>
    scenarios.findIndex((s) => s.id === a.scenario) -
    scenarios.findIndex((s) => s.id === b.scenario),
);

const passed = results.filter((r) => r.passed).length;
const checks = results.flatMap((r) => r.checks);
const score = (100 * passed) / results.length;
const summary = {
  model: modelName,
  at: new Date().toISOString(),
  scenarios: results.length,
  passed,
  score: Math.round(score * 10) / 10,
  checksPassed: checks.filter((c) => c.pass).length,
  checks: checks.length,
  byCategory: Object.fromEntries(
    [...new Set(results.map((r) => r.category))].map((c) => {
      const rs = results.filter((r) => r.category === c);
      return [c, `${rs.filter((r) => r.passed).length}/${rs.length}`];
    }),
  ),
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = args.out
  ? resolve(args.out)
  : join(root, 'reports', `${summary.at.replace(/[:.]/g, '-')}-${provider}`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'results.json'), `${JSON.stringify({ summary, results }, null, 2)}\n`);
writeFileSync(join(dir, 'report.md'), markdown());

out(
  `\n${passed}/${results.length} scenarios passed (${summary.score}%), ${summary.checksPassed}/${summary.checks} checks\nReport: ${join(dir, 'report.md')}\n`,
);
if (score < min) {
  out(`Score ${summary.score}% is below the minimum ${min}%\n`);
  process.exitCode = 1;
}

function markdown(): string {
  const rows = results.map(
    (r) =>
      `| ${r.passed ? '✅' : '❌'} | ${r.scenario} | ${r.category} | ${r.checks.filter((c) => c.pass).length}/${r.checks.length} | ${r.trace.length} | ${(r.durationMs / 1000).toFixed(1)}s |`,
  );
  const failures = results
    .filter((r) => !r.passed)
    .map(
      (r) =>
        `### ${r.scenario}\n\n${r.checks
          .filter((c) => !c.pass)
          .map((c) => `- ✗ **${c.name}**: ${c.detail}`)
          .join(
            '\n',
          )}\n\nTools called: ${r.trace.map((t) => t.tool).join(' → ') || 'none'}\n\n<details><summary>Answer</summary>\n\n${r.answer || '(empty)'}\n\n</details>\n`,
    );
  return `# Support eval report

- Model: ${summary.model}
- Run at: ${summary.at}
- Scenarios passed: **${passed}/${results.length} (${summary.score}%)**
- Checks passed: ${summary.checksPassed}/${summary.checks}
- By category: ${Object.entries(summary.byCategory)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}

| | Scenario | Category | Checks | Tool calls | Time |
| --- | --- | --- | --- | --- | --- |
${rows.join('\n')}
${failures.length ? `\n## Failures\n\n${failures.join('\n')}` : ''}`;
}
