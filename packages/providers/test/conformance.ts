import { expect, it } from 'vitest';
import { collect, type ModelProvider, type ToolSpec } from '../src/index.js';

export const searchTool: ToolSpec = {
  name: 'search_handbook',
  description: 'Search the employee handbook. Returns excerpts with citation ids.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, topK: { type: 'integer', minimum: 1, maximum: 10 } },
    required: ['query'],
  },
};

export const system =
  'You are an HR assistant. For any question about company policy you MUST call search_handbook ' +
  'first, then answer only from its result and cite the id in square brackets.';

/**
 * Behaviour every ModelProvider must show for the agentic loop. The same cases run against the
 * scripted model (always), Ollama (opt-in) and Bedrock (AWS lane).
 */
export function providerConformance(make: () => ModelProvider, { live = false } = {}) {
  it('streams a plain answer and ends with exactly one stop event', async () => {
    const events = [];
    for await (const e of make().generate({
      system: 'Answer in one short sentence.',
      messages: [{ role: 'user', content: 'hello' }],
    })) {
      events.push(e);
    }
    const stops = events.filter((e) => e.type === 'stop');
    expect(stops).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('stop');
    expect(events.filter((e) => e.type === 'text-delta').length).toBeGreaterThan(0);
  });

  it('runs a tool round trip: tool call, tool result, grounded answer', async () => {
    const model = make();
    const question = 'How many days of unused leave can I carry over?';
    const first = await collect(
      model.generate({
        system,
        tools: [searchTool],
        messages: [{ role: 'user', content: question }],
      }),
    );
    expect(first.stop.reason).toBe('tool_use');
    expect(first.toolCalls).toHaveLength(1);
    const call = first.toolCalls[0]!;
    expect(call.name).toBe('search_handbook');
    expect(typeof call.input.query).toBe('string');

    const second = await collect(
      model.generate({
        system,
        tools: [searchTool],
        messages: [
          { role: 'user', content: question },
          { role: 'assistant', content: first.text, toolCalls: [call] },
          {
            role: 'tool',
            toolCallId: call.id,
            content:
              '[doc:handbook#leave-3] Employees may carry over up to five (5) days of unused annual ' +
              'leave. Carried-over days expire on 31 March.',
          },
        ],
      }),
    );
    expect(second.stop.reason).toBe('end_turn');
    expect(second.text).toMatch(/five|5/i);
    if (!live) expect(second.text).toContain('[doc:handbook#leave-3]');
  });
}
