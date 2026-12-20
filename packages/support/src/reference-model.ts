import type { GenerateRequest, ModelEvent, ModelProvider } from '@chatbot/providers';
import type { Scenario } from './scenario.js';

export interface ReferenceModelOptions {
  /** Used when the message names no known ticket (greetings, failure drills). */
  fallback: ModelProvider;
  chunkSize?: number;
  chunkDelayMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/**
 * A deterministic "model" that replays each scenario's reference solution: given a message
 * that names a ticket, it makes the reference tool calls one by one, then streams the reference
 * answer. It powers the demo and tests without a real model, and proves the graders accept a
 * correct solution.
 */
export class ReferenceModel implements ModelProvider {
  readonly id = 'scripted';
  readonly capabilities = { streaming: true, tools: true, contextWindow: 1_000_000 };
  private readonly byTicket: Map<string, Scenario>;

  constructor(
    scenarios: Scenario[],
    private readonly opts: ReferenceModelOptions,
  ) {
    this.byTicket = new Map(scenarios.map((s) => [s.ticket.id, s]));
  }

  async *generate(req: GenerateRequest): AsyncIterable<ModelEvent> {
    let lastUser = -1;
    req.messages.forEach((m, i) => {
      if (m.role === 'user') lastUser = i;
    });
    const text = lastUser >= 0 ? (req.messages[lastUser]!.content as string) : '';
    const ticketId = /\bSUP-\d+\b/i.exec(text)?.[0]?.toUpperCase();
    const scenario = ticketId ? this.byTicket.get(ticketId) : undefined;
    if (!scenario) {
      yield* this.opts.fallback.generate(req);
      return;
    }

    const done = req.messages
      .slice(lastUser + 1)
      .filter((m) => m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0).length;
    const toolSteps = scenario.reference.filter((s) => 'tool' in s);
    const next = scenario.reference[done];
    const canCall = req.tools?.some((t) => next && 'tool' in next && t.name === next.tool);

    if (next && 'tool' in next && canCall) {
      yield {
        type: 'tool-call',
        call: { id: `ref_${done + 1}`, name: next.tool, input: next.input },
      };
      yield { type: 'stop', reason: 'tool_use' };
      return;
    }
    // Out of steps or tools: answer with the reference answer.
    const answer = scenario.reference.find((s) => 'answer' in s);
    const reply = answer && 'answer' in answer ? answer.answer : 'No reference answer.';
    const size = this.opts.chunkSize ?? 24;
    for (let i = 0; i < reply.length; i += size) {
      await sleep(this.opts.chunkDelayMs ?? 0, req.signal);
      yield { type: 'text-delta', text: reply.slice(i, i + size) };
    }
    yield {
      type: 'stop',
      reason: 'end_turn',
      usage: { inputTokens: toolSteps.length * 400, outputTokens: Math.ceil(reply.length / 4) },
    };
  }
}
