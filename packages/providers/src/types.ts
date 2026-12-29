/**
 * Model provider contract (spec §4 "Model provider", §10 "Capability selection").
 * Every provider normalizes its output to the same event stream, so the coordinator, journal
 * and SSE layer never know which model produced it.
 */

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool's input object. */
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string; isError?: boolean };

export interface GenerateRequest {
  system?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | 'other';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export type ModelEvent =
  /** Only new user-visible text (spec §10 "Wire contract"). */
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; call: ToolCall }
  | { type: 'stop'; reason: StopReason; usage?: Usage };

export interface ModelCapabilities {
  /** Delivers text incrementally; otherwise one delta with the whole answer. */
  streaming: boolean;
  /** Supports native tool calls. */
  tools: boolean;
  contextWindow: number;
}

export interface ModelProvider {
  /** Stable profile id, e.g. `scripted`, `ollama:qwen3:4b`, `bedrock:<model id>`. */
  readonly id: string;
  readonly capabilities: ModelCapabilities;
  /** Stream one model step. Must end with exactly one `stop` event unless it throws. */
  generate(req: GenerateRequest): AsyncIterable<ModelEvent>;
}

/** Thrown when the provider fails; `afterOutput` tells the worker whether text was emitted. */
export class ProviderError extends Error {
  override name = 'ProviderError';
  constructor(
    message: string,
    readonly code:
      'MODEL_UNAVAILABLE' | 'GENERATION_INTERRUPTED' | 'BAD_RESPONSE' | 'BUDGET_EXHAUSTED',
    readonly afterOutput: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Drain a stream into its final text, tool calls and stop event (tests, completion-only UIs). */
export async function collect(stream: AsyncIterable<ModelEvent>) {
  let text = '';
  const toolCalls: ToolCall[] = [];
  let stop: Extract<ModelEvent, { type: 'stop' }> | undefined;
  for await (const e of stream) {
    if (e.type === 'text-delta') text += e.text;
    else if (e.type === 'tool-call') toolCalls.push(e.call);
    else stop = e;
  }
  if (!stop)
    throw new ProviderError('stream ended without a stop event', 'BAD_RESPONSE', text.length > 0);
  return { text, toolCalls, stop };
}
