import type { ConverseStreamCommand, ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import { describe, expect, it } from 'vitest';
import { BedrockModel, collect } from '../src/index.js';

/** A fake Bedrock client that replays a ConverseStream event sequence and records the input. */
function fakeClient(events: ConverseStreamOutput[], seen: { input?: unknown } = {}) {
  return {
    send: async (cmd: ConverseStreamCommand) => {
      seen.input = cmd.input;
      return {
        stream: (async function* () {
          for (const e of events) yield e;
        })(),
      };
    },
  } as never;
}

describe('BedrockModel (event mapping; live calls run only on the AWS lane)', () => {
  it('maps text deltas, stop reason and usage', async () => {
    const m = new BedrockModel({
      modelId: 'test-model',
      client: fakeClient([
        { messageStart: { role: 'assistant' } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'Hel' } } },
        { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'lo' } } },
        { contentBlockStop: { contentBlockIndex: 0 } },
        { messageStop: { stopReason: 'end_turn' } },
        {
          metadata: {
            usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
            metrics: { latencyMs: 1 },
          },
        },
      ] as ConverseStreamOutput[]),
    });
    const r = await collect(m.generate({ messages: [{ role: 'user', content: 'hi' }] }));
    expect(r.text).toBe('Hello');
    expect(r.stop).toEqual({
      type: 'stop',
      reason: 'end_turn',
      usage: { inputTokens: 5, outputTokens: 2 },
    });
  });

  it('assembles a streamed toolUse block', async () => {
    const m = new BedrockModel({
      modelId: 'test-model',
      client: fakeClient([
        {
          contentBlockStart: {
            contentBlockIndex: 1,
            start: { toolUse: { toolUseId: 'tu1', name: 'search_handbook' } },
          },
        },
        { contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input: '{"query":' } } } },
        { contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input: '"leave"}' } } } },
        { contentBlockStop: { contentBlockIndex: 1 } },
        { messageStop: { stopReason: 'tool_use' } },
        {
          metadata: {
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            metrics: { latencyMs: 1 },
          },
        },
      ] as ConverseStreamOutput[]),
    });
    const r = await collect(m.generate({ messages: [{ role: 'user', content: 'q' }] }));
    expect(r.toolCalls).toEqual([
      { id: 'tu1', name: 'search_handbook', input: { query: 'leave' } },
    ]);
    expect(r.stop.reason).toBe('tool_use');
  });

  it('sends tool results as a user toolResult block and tools as toolConfig', async () => {
    const seen: { input?: any } = {};
    const m = new BedrockModel({
      modelId: 'test-model',
      client: fakeClient(
        [{ messageStop: { stopReason: 'end_turn' } }] as ConverseStreamOutput[],
        seen,
      ),
    });
    await collect(
      m.generate({
        system: 'sys',
        tools: [{ name: 't', description: 'd', inputSchema: { type: 'object' } }],
        messages: [
          { role: 'user', content: 'q' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'tu1', name: 't', input: { a: 1 } }],
          },
          { role: 'tool', toolCallId: 'tu1', content: 'r' },
        ],
      }),
    );
    expect(seen.input.system).toEqual([{ text: 'sys' }]);
    expect(seen.input.toolConfig.tools[0].toolSpec.name).toBe('t');
    expect(seen.input.messages).toEqual([
      { role: 'user', content: [{ text: 'q' }] },
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId: 'tu1', name: 't', input: { a: 1 } } }],
      },
      {
        role: 'user',
        content: [
          { toolResult: { toolUseId: 'tu1', content: [{ text: 'r' }], status: 'success' } },
        ],
      },
    ]);
  });
});
