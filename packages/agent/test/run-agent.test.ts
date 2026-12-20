import { ScriptedModel, ProviderError, type ToolCall } from '@chatbot/providers';
import { handbookScript } from '@chatbot/providers/scripts/handbook';
import { describe, expect, it } from 'vitest';
import {
  citationsIn,
  defaultTools,
  runAgent,
  searchHandbook,
  type AgentSink,
} from '../src/index.js';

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

const model = () => new ScriptedModel({ rules: handbookScript });

describe('searchHandbook', () => {
  it('finds the carry-over section', () => {
    expect(searchHandbook('leave carry-over policy')[0]?.id).toBe('handbook#leave-3');
  });
  it('returns nothing for an empty query', () => {
    expect(searchHandbook('the of')).toEqual([]);
  });
});

describe('runAgent', () => {
  it('searches the handbook, then answers with a verified citation', async () => {
    const r = recorder();
    const res = await runAgent({
      model: model(),
      tools: defaultTools,
      history: [],
      userText: 'Can I carry over unused leave?',
      sink: r.sink,
    });
    expect(r.log[0]).toBe('call:search_handbook');
    expect(r.log[1]).toMatch(/^result:search_handbook:Found Carrying over unused leave/);
    expect(res.text).toContain('five days');
    expect(r.text()).toBe(res.text);
    expect(res.citations).toEqual([
      {
        id: 'handbook#leave-3',
        title: 'Carrying over unused leave',
        excerpt: expect.stringContaining('up to five days'),
      },
    ]);
  });

  it('answers directly when no tool is needed', async () => {
    const r = recorder();
    const res = await runAgent({
      model: model(),
      tools: defaultTools,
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
        tools: defaultTools,
        history: [],
        userText: 'model outage',
        sink: r.sink,
      }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('stops calling tools at the step limit', async () => {
    const looping = new ScriptedModel({
      rules: [
        { toolCall: { name: 'search_handbook', input: { query: 'leave' } } },
        {
          afterTool: 'search_handbook',
          toolCall: { name: 'search_handbook', input: { query: 'leave' } },
        },
      ],
      fallbackReply: 'Done.',
    });
    const r = recorder();
    await runAgent({
      model: looping,
      tools: defaultTools,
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
    const retrieved = new Map([['handbook#leave-1', { id: 'handbook#leave-1', title: 'Leave' }]]);
    expect(citationsIn('A [doc:handbook#leave-1] B [doc:made-up#1]', retrieved)).toEqual([
      { id: 'handbook#leave-1', title: 'Leave' },
    ]);
  });
});
