import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  type ContentBlock,
  type ConverseStreamCommandOutput,
  type Message,
  type Tool,
} from '@aws-sdk/client-bedrock-runtime';
import {
  ProviderError,
  type ChatMessage,
  type GenerateRequest,
  type ModelEvent,
  type ModelProvider,
  type StopReason,
} from './types.js';

export interface BedrockModelOptions {
  /** Model ID or inference profile ID enabled in the account. */
  modelId: string;
  client?: Pick<BedrockRuntimeClient, 'send'>;
  contextWindow?: number;
}

/** Bedrock wants alternating roles; tool results travel as a user message. */
function toBedrock(messages: ChatMessage[]): Message[] {
  const out: Message[] = [];
  const push = (role: 'user' | 'assistant', block: ContentBlock) => {
    const last = out.at(-1);
    if (last?.role === role) last.content!.push(block);
    else out.push({ role, content: [block] });
  };
  for (const m of messages) {
    if (m.role === 'user') push('user', { text: m.content });
    else if (m.role === 'assistant') {
      if (m.content) push('assistant', { text: m.content });
      for (const c of m.toolCalls ?? []) {
        push('assistant', { toolUse: { toolUseId: c.id, name: c.name, input: c.input as never } });
      }
    } else {
      push('user', {
        toolResult: {
          toolUseId: m.toolCallId,
          content: [{ text: m.content }],
          status: m.isError ? 'error' : 'success',
        },
      });
    }
  }
  return out;
}

const stopReason = (r: string | undefined): StopReason =>
  r === 'end_turn' || r === 'tool_use' || r === 'max_tokens' || r === 'stop_sequence' ? r : 'other';

/**
 * Amazon Bedrock through ConverseStream. Used only on the AWS lane: the emulator's Bedrock is not
 * a faithful model, so local runs use the scripted model or Ollama instead.
 */
export class BedrockModel implements ModelProvider {
  readonly id: string;
  readonly capabilities;
  private readonly client: Pick<BedrockRuntimeClient, 'send'>;

  constructor(private readonly opts: BedrockModelOptions) {
    this.id = `bedrock:${opts.modelId}`;
    this.client = opts.client ?? new BedrockRuntimeClient({});
    this.capabilities = {
      streaming: true,
      tools: true,
      contextWindow: opts.contextWindow ?? 200_000,
    };
  }

  async *generate(req: GenerateRequest): AsyncIterable<ModelEvent> {
    let res: ConverseStreamCommandOutput;
    try {
      res = (await this.client.send(
        new ConverseStreamCommand({
          modelId: this.opts.modelId,
          messages: toBedrock(req.messages),
          ...(req.system ? { system: [{ text: req.system }] } : {}),
          ...(req.maxTokens ? { inferenceConfig: { maxTokens: req.maxTokens } } : {}),
          ...(req.tools?.length
            ? {
                toolConfig: {
                  tools: req.tools.map((t): Tool => ({
                    toolSpec: {
                      name: t.name,
                      description: t.description,
                      inputSchema: { json: t.inputSchema as never },
                    },
                  })),
                },
              }
            : {}),
        }),
        req.signal ? { abortSignal: req.signal } : {},
      )) as ConverseStreamCommandOutput;
    } catch (err) {
      throw new ProviderError(
        `bedrock unavailable: ${(err as Error).name}`,
        'MODEL_UNAVAILABLE',
        false,
        {
          cause: err,
        },
      );
    }

    const tools = new Map<number, { id: string; name: string; json: string }>();
    let reason: StopReason = 'other';
    let emitted = false;
    try {
      for await (const e of res.stream ?? []) {
        if (e.contentBlockStart?.start?.toolUse) {
          const t = e.contentBlockStart.start.toolUse;
          tools.set(e.contentBlockStart.contentBlockIndex ?? 0, {
            id: t.toolUseId ?? '',
            name: t.name ?? '',
            json: '',
          });
        } else if (e.contentBlockDelta?.delta) {
          const d = e.contentBlockDelta.delta;
          if (d.text) {
            emitted = true;
            yield { type: 'text-delta', text: d.text };
          } else if (d.toolUse?.input !== undefined) {
            const t = tools.get(e.contentBlockDelta.contentBlockIndex ?? 0);
            if (t) t.json += d.toolUse.input;
          }
        } else if (e.contentBlockStop) {
          const t = tools.get(e.contentBlockStop.contentBlockIndex ?? 0);
          if (t) {
            yield {
              type: 'tool-call',
              call: {
                id: t.id,
                name: t.name,
                input: t.json ? (JSON.parse(t.json) as Record<string, unknown>) : {},
              },
            };
          }
        } else if (e.messageStop) {
          reason = stopReason(e.messageStop.stopReason);
        } else if (e.metadata) {
          const u = e.metadata.usage;
          yield {
            type: 'stop',
            reason,
            ...(u
              ? { usage: { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 } }
              : {}),
          };
          return;
        }
      }
    } catch (err) {
      throw new ProviderError(
        `bedrock stream failed: ${(err as Error).name}`,
        emitted ? 'GENERATION_INTERRUPTED' : 'MODEL_UNAVAILABLE',
        emitted,
        { cause: err },
      );
    }
    // Stream ended without metadata: still close the step.
    yield { type: 'stop', reason };
  }
}
