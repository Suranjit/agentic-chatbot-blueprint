import {
  ProviderError,
  type GenerateRequest,
  type ModelEvent,
  type ModelProvider,
} from './types.js';

/** Where spending is counted: atomic, shared by every worker (ChatStore implements it). */
export interface SpendLedger {
  /** Add `amount`, unless the period's total would pass `limit`; false if refused. */
  take(name: string, limit: number, amount: number, period: 'day' | 'month'): Promise<boolean>;
  giveBack(name: string, amount: number, period: 'day' | 'month'): Promise<void>;
}

export interface BudgetOptions {
  ledger: SpendLedger;
  /** US dollars per million tokens. */
  inputPerMillion: number;
  outputPerMillion: number;
  /** Hard limits in US dollars, per UTC day and per calendar month. */
  dailyUsd: number;
  monthlyUsd: number;
  /** Output tokens allowed per model call (also sent to the model as its maximum). */
  maxOutputTokens: number;
}

/** Amounts are counted in micro-dollars, so the ledger only ever adds integers. */
const MICRO = 1_000_000;

/**
 * A model that cannot spend past its budget. Before each call it reserves the worst case (an
 * over-estimate of the input tokens plus the full output allowance) against the daily and
 * monthly limits, and refuses the call if either reservation does not fit. After the call it
 * returns the unused part of the reservation. Spending can therefore never pass the limits,
 * whatever any client sends, and concurrent workers share one ledger.
 */
export function withBudget(model: ModelProvider, o: BudgetOptions): ModelProvider {
  const micro = (input: number, output: number) =>
    Math.ceil(((input * o.inputPerMillion + output * o.outputPerMillion) / 1e6) * MICRO);
  const day = Math.floor(o.dailyUsd * MICRO);
  const month = Math.floor(o.monthlyUsd * MICRO);

  return {
    id: model.id,
    capabilities: model.capabilities,
    async *generate(req: GenerateRequest): AsyncIterable<ModelEvent> {
      const maxTokens = Math.min(req.maxTokens ?? o.maxOutputTokens, o.maxOutputTokens);
      // Tokens are never fewer than characters / 2 for text and JSON, so this over-estimates.
      const chars =
        (req.system?.length ?? 0) +
        JSON.stringify(req.messages).length +
        JSON.stringify(req.tools ?? []).length;
      const reserve = micro(Math.ceil(chars / 2), maxTokens);

      if (!(await o.ledger.take('spend', day, reserve, 'day'))) {
        throw new ProviderError('daily model budget reached', 'BUDGET_EXHAUSTED', false);
      }
      if (!(await o.ledger.take('spend', month, reserve, 'month'))) {
        await o.ledger.giveBack('spend', reserve, 'day');
        throw new ProviderError('monthly model budget reached', 'BUDGET_EXHAUSTED', false);
      }

      let actual = reserve; // if the model reports no usage, keep the whole reservation
      try {
        for await (const e of model.generate({ ...req, maxTokens })) {
          if (e.type === 'stop' && e.usage) {
            actual = Math.min(reserve, micro(e.usage.inputTokens, e.usage.outputTokens));
          }
          yield e;
        }
      } finally {
        await o.ledger.giveBack('spend', reserve - actual, 'day');
        await o.ledger.giveBack('spend', reserve - actual, 'month');
      }
    },
  };
}
