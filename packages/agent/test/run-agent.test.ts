import {
  ScriptedModel,
  ProviderError,
  type ModelEvent,
  type ModelProvider,
  type ToolCall,
} from '@chatbot/providers';
import { describe, expect, it } from 'vitest';
import { citationsIn, runAgent, type AgentSink, type Tool } from '../src/index.js';

/** A one-document knowledge base, enough to exercise the loop. */
const lookup: Tool = {
  spec: {
    name: 'search_docs',
    description: 'Search the docs.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  run: async (input) =>
    String(input.query).includes('leave')
      ? {
          content: '[{"id":"docs#leave-3","text":"Carry over up to five days."}]',
          sources: [{ id: 'docs#leave-3', title: 'Leave', excerpt: 'Carry over up to five days.' }],
          summary: 'Found Leave',
        }
      : { content: '[]', sources: [], summary: 'No matches' },
};
const tools = [lookup];
const system = 'Answer from the docs and cite them.';

function recorder() {
  const log: string[] = [];
  let text = '';
  const sink: AgentSink = {
    text: async (d) => {
      text += d;
    },
    toolCall: async (c: ToolCall) => {
      log.push(`call:${c.name}`);
    },
    toolResult: async (c, summary) => {
      log.push(`result:${c.name}:${summary}`);
    },
  };
  return { sink, log, text: () => text };
}

const model = () =>
  new ScriptedModel({
    rules: [
      { when: /carry over/i, toolCall: { name: 'search_docs', input: { query: 'leave' } } },
      {
        afterTool: 'search_docs',
        reply: 'You can carry over up to five days. [doc:docs#leave-3] [doc:made-up#1]',
      },
      { when: /model outage/i, fail: { afterChunks: 0 } },
      { when: /^hello/i, reply: 'Hello!' },
    ],
  });

describe('runAgent', () => {
  it('calls a tool, then answers with only the citations it retrieved', async () => {
    const r = recorder();
    const res = await runAgent({
      model: model(),
      tools,
      system,
      history: [],
      userText: 'Can I carry over unused leave?',
      sink: r.sink,
    });
    expect(r.log).toEqual(['call:search_docs', 'result:search_docs:Found Leave']);
    expect(res.text).toContain('five days');
    expect(r.text()).toBe(res.text);
    expect(res.citations).toEqual([
      { id: 'docs#leave-3', title: 'Leave', excerpt: 'Carry over up to five days.' },
    ]);
  });

  it('answers directly when no tool is needed', async () => {
    const r = recorder();
    const res = await runAgent({
      model: model(),
      tools,
      system,
      history: [],
      userText: 'hello',
      sink: r.sink,
    });
    expect(r.log).toEqual([]);
    expect(res.text).toMatch(/^Hello!/);
    expect(res.citations).toEqual([]);
  });

  it('surfaces a model outage as a ProviderError', async () => {
    const r = recorder();
    await expect(
      runAgent({
        model: model(),
        tools,
        system,
        history: [],
        userText: 'model outage',
        sink: r.sink,
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('stops calling tools at the step limit', async () => {
    const looping = new ScriptedModel({
      rules: [
        { toolCall: { name: 'search_docs', input: { query: 'leave' } } },
        {
          afterTool: 'search_docs',
          toolCall: { name: 'search_docs', input: { query: 'leave' } },
        },
      ],
      fallbackReply: 'Done.',
    });
    const r = recorder();
    await runAgent({
      model: looping,
      tools,
      system,
      history: [],
      userText: 'x',
      sink: r.sink,
      maxSteps: 3,
    });
    expect(r.log.filter((l) => l.startsWith('call:'))).toHaveLength(2);
  });
});

describe('citationsIn', () => {
  it('drops citations of documents that were not retrieved', () => {
    const retrieved = new Map([['docs#leave-1', { id: 'docs#leave-1', title: 'Leave' }]]);
    expect(citationsIn('A [doc:docs#leave-1] B [doc:made-up#1]', retrieved)).toEqual([
      { id: 'docs#leave-1', title: 'Leave' },
    ]);
  });
});

/** A model that answers with nothing for its first `empties` calls, then says "Hi!". */
function flaky(empties: number) {
  let calls = 0;
  const m: ModelProvider = {
    id: 'flaky',
    capabilities: { streaming: true, tools: true, contextWindow: 8192 },
    async *generate(): AsyncIterable<ModelEvent> {
      if (calls++ >= empties) yield { type: 'text-delta', text: 'Hi!' };
      yield { type: 'stop', reason: 'end_turn' };
    },
  };
  return { m, calls: () => calls };
}

describe('empty model replies', () => {
  it('asks the model again when a step returns nothing', async () => {
    const { m, calls } = flaky(2);
    const r = recorder();
    const out = await runAgent({
      model: m,
      system,
      tools,
      history: [],
      userText: 'hello',
      sink: r.sink,
    });
    expect(out.text).toBe('Hi!');
    expect(calls()).toBe(3);
  });

  it('fails the turn when the model never answers', async () => {
    const { m, calls } = flaky(99);
    const r = recorder();
    await expect(
      runAgent({ model: m, system, tools, history: [], userText: 'hello', sink: r.sink }),
    ).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    expect(calls()).toBe(3);
  });
});
