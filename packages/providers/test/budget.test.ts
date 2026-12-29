import { describe, expect, it } from 'vitest';
import type { ProviderError } from '../src/index.js';
import { withBudget, type ModelEvent, type ModelProvider, type SpendLedger } from '../src/index.js';

function ledger(): SpendLedger & { totals: Map<string, number> } {
  const totals = new Map<string, number>();
  return {
    totals,
    async take(name, limit, amount, period) {
      const k = `${name}:${period}`;
      const used = totals.get(k) ?? 0;
      if (used + amount > limit) return false;
      totals.set(k, used + amount);
      return true;
    },
    async giveBack(name, amount, period) {
      const k = `${name}:${period}`;
      totals.set(k, (totals.get(k) ?? 0) - amount);
    },
  };
}

/** 1000 input and 100 output tokens per call; records the maxTokens it was given. */
function model(seen: number[] = []): ModelProvider {
  return {
    id: 'm',
    capabilities: { streaming: true, tools: true, contextWindow: 8192 },
    async *generate(req): AsyncIterable<ModelEvent> {
      seen.push(req.maxTokens ?? -1);
      yield { type: 'text-delta', text: 'ok' };
      yield { type: 'stop', reason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 100 } };
    },
  };
}

const opts = {
  inputPerMillion: 1,
  outputPerMillion: 10,
  maxOutputTokens: 500,
} as const;
const drain = async (m: ModelProvider) => {
  for await (const _ of m.generate({ system: 'x', messages: [{ role: 'user', content: 'hi' }] })) {
    // drain
  }
};

describe('withBudget', () => {
  it('records the real cost and caps output tokens', async () => {
    const l = ledger();
    const seen: number[] = [];
    const m = withBudget(model(seen), { ...opts, ledger: l, dailyUsd: 1, monthlyUsd: 10 });
    await drain(m);
    // 1000 × $1/M + 100 × $10/M = $0.002 = 2000 micro-dollars
    expect(l.totals.get('spend:day')).toBe(2000);
    expect(l.totals.get('spend:month')).toBe(2000);
    expect(seen).toEqual([500]);
  });

  it('refuses a call whose worst case does not fit the daily budget', async () => {
    const l = ledger();
    // The worst case of one call is 500 output tokens × $10/M = $0.005 plus input.
    const m = withBudget(model(), { ...opts, ledger: l, dailyUsd: 0.004, monthlyUsd: 10 });
    await expect(drain(m)).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' });
    expect(l.totals.get('spend:day') ?? 0).toBe(0);
  });

  it('never passes the limits, however many calls are made', async () => {
    const l = ledger();
    const m = withBudget(model(), { ...opts, ledger: l, dailyUsd: 0.05, monthlyUsd: 10 });
    let refused = 0;
    for (let i = 0; i < 100; i++)
      await drain(m).catch(
        (e: ProviderError) => (refused += e.code === 'BUDGET_EXHAUSTED' ? 1 : 0),
      );
    expect(refused).toBeGreaterThan(0);
    expect(l.totals.get('spend:day')!).toBeLessThanOrEqual(50_000);
  });

  it('returns the daily reservation when the monthly budget refuses', async () => {
    const l = ledger();
    const m = withBudget(model(), { ...opts, ledger: l, dailyUsd: 1, monthlyUsd: 0.001 });
    await expect(drain(m)).rejects.toMatchObject({ code: 'BUDGET_EXHAUSTED' });
    expect(l.totals.get('spend:day')).toBe(0);
  });
});
