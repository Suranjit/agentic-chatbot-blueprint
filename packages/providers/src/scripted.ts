import {
  ProviderError,
  type ChatMessage,
  type GenerateRequest,
  type ModelEvent,
  type ModelProvider,
  type ToolCall,
} from './types.js';

/**
 * One scripted model reply. Rules are matched against the conversation in order; the first match
 * answers. This is the deterministic fixture from spec §10 "Local development": it powers unit,
 * contract and browser tests with no model access at all.
 */
export interface ScriptRule {
  /** Matches the latest user message (string = case-insensitive substring). */
  when?: RegExp | string;
  /** Matches only when the last message is a result for this tool. */
  afterTool?: string;
  /** Text to stream. `{{tool}}` is replaced with the latest tool result's content. */
  reply?: string;
  /** Ask for a tool instead of answering. */
  toolCall?: { name: string; input: Record<string, unknown> };
  /** Fail before any output (inference outage) or after N chunks (mid-stream drop). */
  fail?: { afterChunks: number };
}

export interface ScriptedModelOptions {
  rules: ScriptRule[];
  /** Characters per text delta. */
  chunkSize?: number;
  /** Delay between deltas, so tests can observe partial text. */
  chunkDelayMs?: number;
  /** Completion-only mode: one delta with the whole answer (spec §10). */
  streaming?: boolean;
  fallbackReply?: string;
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

/** Split on code points, never inside a surrogate pair. */
function chunks(text: string, size: number): string[] {
  const cps = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < cps.length; i += size) out.push(cps.slice(i, i + size).join(''));
  return out;
}

function matches(rule: ScriptRule, messages: ChatMessage[]): boolean {
  const last = messages.at(-1);
  if (rule.afterTool !== undefined) {
    if (last?.role !== 'tool') return false;
    const call = findCall(messages, last.toolCallId);
    if (call?.name !== rule.afterTool) return false;
  } else if (last?.role === 'tool') {
    return false;
  }
  if (rule.when === undefined) return true;
  const user = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  return typeof rule.when === 'string'
    ? user.toLowerCase().includes(rule.when.toLowerCase())
    : rule.when.test(user);
}

function findCall(messages: ChatMessage[], id: string): ToolCall | undefined {
  for (const m of messages) {
    if (m.role === 'assistant') {
      const c = m.toolCalls?.find((t) => t.id === id);
      if (c) return c;
    }
  }
  return undefined;
}

export class ScriptedModel implements ModelProvider {
  readonly id = 'scripted';
  readonly capabilities;
  private calls = 0;

  constructor(private readonly opts: ScriptedModelOptions) {
    this.capabilities = {
      streaming: opts.streaming ?? true,
      tools: true,
      contextWindow: 1_000_000,
    };
  }

  async *generate(req: GenerateRequest): AsyncIterable<ModelEvent> {
    const rule = this.opts.rules.find((r) => matches(r, req.messages));
    const size = this.opts.chunkSize ?? 8;
    const delay = this.opts.chunkDelayMs ?? 0;

    if (rule?.fail?.afterChunks === 0) {
      throw new ProviderError('scripted outage', 'MODEL_UNAVAILABLE', false);
    }

    if (rule?.toolCall) {
      if (!req.tools?.some((t) => t.name === rule.toolCall!.name)) {
        // Mirrors a real model: it cannot call a tool it was not offered.
        yield* this.text(`I can't use ${rule.toolCall.name} here.`, size, delay, req.signal);
        yield { type: 'stop', reason: 'end_turn', usage: this.usage(req, 8) };
        return;
      }
      const call: ToolCall = { id: `call_${++this.calls}`, ...rule.toolCall };
      yield { type: 'tool-call', call };
      yield { type: 'stop', reason: 'tool_use', usage: this.usage(req, 16) };
      return;
    }

    let reply =
      rule?.reply ?? this.opts.fallbackReply ?? "I don't have a scripted answer for that.";
    const last = req.messages.at(-1);
    if (last?.role === 'tool') reply = reply.replaceAll('{{tool}}', last.content);

    let emitted = 0;
    for await (const e of this.text(reply, size, delay, req.signal)) {
      if (rule?.fail && emitted >= rule.fail.afterChunks) {
        throw new ProviderError('scripted stream drop', 'GENERATION_INTERRUPTED', true);
      }
      emitted++;
      yield e;
    }
    yield { type: 'stop', reason: 'end_turn', usage: this.usage(req, Array.from(reply).length) };
  }

  private async *text(reply: string, size: number, delay: number, signal?: AbortSignal) {
    if (!this.capabilities.streaming) {
      await sleep(delay, signal);
      yield { type: 'text-delta' as const, text: reply };
      return;
    }
    for (const c of chunks(reply, size)) {
      await sleep(delay, signal);
      yield { type: 'text-delta' as const, text: c };
    }
  }

  /** Deterministic pseudo-token counts (≈4 chars per token). */
  private usage(req: GenerateRequest, outChars: number) {
    const inChars = req.messages.reduce((n, m) => n + m.content.length, req.system?.length ?? 0);
    return { inputTokens: Math.ceil(inChars / 4), outputTokens: Math.ceil(outChars / 4) };
  }
}
