import {
  ProviderError,
  type ChatMessage,
  type ModelProvider,
  type ToolCall,
} from '@chatbot/providers';
import type { Source, Tool } from './tools.js';

/**
 * Everything that makes one agent different from another: its instructions, its tools and how
 * many model calls a turn may take. The worker runs whichever profile its entry point gives it.
 */
export interface AgentProfile {
  system: string;
  /** Tools for one turn. The context says which session the turn belongs to. */
  tools: (ctx: TurnContext) => Tool[];
  maxSteps: number;
  /**
   * Extra context for the system prompt, fetched at the start of each turn: for example what
   * the agent's tools did in earlier turns (history keeps only the text of past turns).
   */
  context?: (ctx: TurnContext) => Promise<string | undefined>;
}

export interface TurnContext {
  tenant: string;
  sessionId: string;
  turnId: string;
}

export interface AgentSink {
  text(delta: string): Promise<void>;
  toolCall(call: ToolCall): Promise<void>;
  toolResult(call: ToolCall, summary: string, isError: boolean): Promise<void>;
}

export interface RunAgentOptions {
  model: ModelProvider;
  /** The system prompt: the agent's instructions and policy. */
  system: string;
  tools: Tool[];
  /** Earlier turns of the session, oldest first. */
  history: { user: string; assistant: string }[];
  userText: string;
  sink: AgentSink;
  signal?: AbortSignal;
  maxSteps?: number;
}

/**
 * How many times one step is asked again when the model returns nothing: no text and no tool
 * call. Thinking models (qwen3 on Ollama) sometimes spend a whole reply on hidden reasoning.
 */
const EMPTY_RETRIES = 2;

export interface AgentResult {
  text: string;
  citations: Source[];
}

/**
 * The agent loop: let the model answer or call tools, run the tools, and repeat until it
 * answers or the step limit is hit. Model failures throw (a ProviderError) to the caller.
 */
export async function runAgent(opts: RunAgentOptions): Promise<AgentResult> {
  const maxSteps = opts.maxSteps ?? 4;
  const messages: ChatMessage[] = [
    ...opts.history.flatMap((h): ChatMessage[] => [
      { role: 'user', content: h.user },
      { role: 'assistant', content: h.assistant },
    ]),
    { role: 'user', content: opts.userText },
  ];
  const byName = new Map(opts.tools.map((t) => [t.spec.name, t]));
  const retrieved = new Map<string, Source>();
  let answer = '';

  for (let step = 0; step < maxSteps; step++) {
    const lastStep = step === maxSteps - 1;
    let text = '';
    const calls: ToolCall[] = [];
    for (let attempt = 0; attempt <= EMPTY_RETRIES && !text && !calls.length; attempt++) {
      for await (const e of opts.model.generate({
        system: opts.system,
        messages,
        // On the last step the model must answer with what it has.
        ...(lastStep ? {} : { tools: opts.tools.map((t) => t.spec) }),
        ...(opts.signal ? { signal: opts.signal } : {}),
      })) {
        if (e.type === 'text-delta') {
          text += e.text;
          await opts.sink.text(e.text);
        } else if (e.type === 'tool-call') {
          calls.push(e.call);
        }
      }
    }
    answer += text;
    if (calls.length === 0) break;

    messages.push({ role: 'assistant', content: text, toolCalls: calls });
    for (const call of calls) {
      await opts.sink.toolCall(call);
      const tool = byName.get(call.name);
      const result = tool
        ? await tool.run(call.input).catch((err: unknown) => ({
            content: `Tool failed: ${(err as Error).message}`,
            sources: [],
            summary: 'Tool failed',
            isError: true,
          }))
        : {
            content: `Unknown tool ${call.name}`,
            sources: [],
            summary: 'Unknown tool',
            isError: true,
          };
      for (const s of result.sources) retrieved.set(s.id, s);
      await opts.sink.toolResult(call, result.summary, result.isError ?? false);
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        content: result.content,
        ...(result.isError ? { isError: true } : {}),
      });
    }
  }

  if (!answer.trim()) {
    // A turn that "completes" with no answer looks stuck to the user: fail it visibly instead.
    throw new ProviderError('the model returned no answer', 'BAD_RESPONSE', false);
  }
  return { text: answer, citations: citationsIn(answer, retrieved) };
}

/** Citations in the answer, limited to documents a tool actually returned in this turn. */
export function citationsIn(text: string, retrieved: Map<string, Source>): Source[] {
  const out = new Map<string, Source>();
  for (const m of text.matchAll(/\[doc:([^\]\s]+)\]/g)) {
    const s = retrieved.get(m[1]!);
    if (s) out.set(s.id, s);
  }
  return [...out.values()];
}
