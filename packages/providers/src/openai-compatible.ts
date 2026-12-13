import {
  ProviderError,
  type ChatMessage,
  type GenerateRequest,
  type ModelEvent,
  type ModelProvider,
  type StopReason,
} from './types.js';

export interface OpenAICompatibleOptions {
  /** e.g. `http://127.0.0.1:11434/v1` for Ollama. Must be an explicitly configured host. */
  baseUrl: string;
  model: string;
  apiKey?: string;
  contextWindow?: number;
  /** Abort if no first byte arrives in time (spec §9 "Inference unavailable before text"). */
  firstByteTimeoutMs?: number;
  fetch?: typeof fetch;
  /** Profile id prefix; defaults to `openai-compatible`. */
  idPrefix?: string;
}

interface ChunkChoice {
  delta?: {
    content?: string | null;
    tool_calls?: {
      index: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    }[];
  };
  finish_reason?: string | null;
}
interface Chunk {
  choices?: ChunkChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

function toOpenAI(system: string | undefined, messages: ChatMessage[]) {
  const out: Record<string, unknown>[] = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
    } else out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
  }
  return out;
}

const stopReason = (r: string | null | undefined): StopReason =>
  r === 'stop'
    ? 'end_turn'
    : r === 'tool_calls'
      ? 'tool_use'
      : r === 'length'
        ? 'max_tokens'
        : 'other';

/**
 * Parse a `text/event-stream` body: tolerant of frames and UTF-8 code points split across
 * network chunks (spec §10 "Transport and rendering").
 */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buf += decoder.decode(value, { stream: !done });
      let i: number;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(buf[i] === '\r' ? i + 4 : i + 2);
        const data = frame
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Any OpenAI-compatible chat completions server: Ollama, vLLM, LM Studio, llama.cpp. Used for
 * the local "real model" lane; it never needs AWS credentials.
 */
export class OpenAICompatibleModel implements ModelProvider {
  readonly id: string;
  readonly capabilities;

  constructor(private readonly opts: OpenAICompatibleOptions) {
    this.id = `${opts.idPrefix ?? 'openai-compatible'}:${opts.model}`;
    this.capabilities = {
      streaming: true,
      tools: true,
      contextWindow: opts.contextWindow ?? 32_768,
    };
  }

  async *generate(req: GenerateRequest): AsyncIterable<ModelEvent> {
    const doFetch = this.opts.fetch ?? fetch;
    const timeout = AbortSignal.timeout(this.opts.firstByteTimeoutMs ?? 120_000);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;

    let res: Response;
    try {
      res = await doFetch(`${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.opts.model,
          stream: true,
          stream_options: { include_usage: true },
          messages: toOpenAI(req.system, req.messages),
          ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
          ...(req.tools?.length
            ? {
                tools: req.tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.inputSchema },
                })),
              }
            : {}),
        }),
        signal,
      });
    } catch (err) {
      throw new ProviderError(
        `model endpoint unreachable: ${(err as Error).message}`,
        'MODEL_UNAVAILABLE',
        false,
        {
          cause: err,
        },
      );
    }
    if (!res.ok || !res.body) {
      throw new ProviderError(
        `model endpoint returned HTTP ${res.status}`,
        'MODEL_UNAVAILABLE',
        false,
      );
    }

    const calls = new Map<number, { id: string; name: string; args: string }>();
    let finish: string | null | undefined;
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    let emitted = false;

    try {
      for await (const data of sseData(res.body)) {
        if (data === '[DONE]') break;
        const chunk = JSON.parse(data) as Chunk;
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
          };
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const text = choice.delta?.content;
        if (text) {
          emitted = true;
          yield { type: 'text-delta', text };
        }
        for (const tc of choice.delta?.tool_calls ?? []) {
          const cur = calls.get(tc.index) ?? { id: '', name: '', args: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(tc.index, cur);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(
        `model stream failed: ${(err as Error).message}`,
        emitted ? 'GENERATION_INTERRUPTED' : 'MODEL_UNAVAILABLE',
        emitted,
        { cause: err },
      );
    }

    for (const [i, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      let input: Record<string, unknown>;
      try {
        input = c.args ? (JSON.parse(c.args) as Record<string, unknown>) : {};
      } catch {
        throw new ProviderError(
          `tool call ${c.name} has invalid JSON arguments`,
          'BAD_RESPONSE',
          emitted,
        );
      }
      yield { type: 'tool-call', call: { id: c.id || `call_${i}`, name: c.name, input } };
    }
    // Some servers report finish_reason "stop" even when they returned tool calls.
    const reason = calls.size > 0 ? 'tool_use' : stopReason(finish);
    yield usage ? { type: 'stop', reason, usage } : { type: 'stop', reason };
  }
}

/** Ollama through its OpenAI-compatible API. */
export const ollama = (
  model: string,
  baseUrl = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434/v1',
) => new OpenAICompatibleModel({ baseUrl, model, idPrefix: 'ollama' });
