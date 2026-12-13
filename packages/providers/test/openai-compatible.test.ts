import { describe, expect, it } from 'vitest';
import { OpenAICompatibleModel, ProviderError, collect, sseData } from '../src/index.js';

/** A Response whose body arrives in the given byte chunks (to split frames and code points). */
function chunkedResponse(parts: Uint8Array[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const enc = new TextEncoder();
const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

/** Split a byte string every `n` bytes (cuts through UTF-8 sequences and SSE frames). */
const splitEvery = (s: string, n: number) => {
  const b = enc.encode(s);
  const out: Uint8Array[] = [];
  for (let i = 0; i < b.length; i += n) out.push(b.slice(i, i + n));
  return out;
};

const model = (fetchImpl: typeof fetch) =>
  new OpenAICompatibleModel({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', fetch: fetchImpl });

describe('sseData', () => {
  it('reassembles frames and multi-byte characters split across chunks', async () => {
    const text = frame({ t: 'héllo 😀' }) + ': heartbeat\n\n' + frame({ t: 'wörld' });
    for (const n of [1, 2, 3, 5, 7]) {
      const out: string[] = [];
      for await (const d of sseData(chunkedResponse(splitEvery(text, n)).body!)) out.push(d);
      expect(out.map((d) => JSON.parse(d).t)).toEqual(['héllo 😀', 'wörld']);
    }
  });
});

describe('OpenAICompatibleModel', () => {
  it('maps text deltas, usage and finish reason', async () => {
    const body =
      frame({ choices: [{ delta: { content: 'Hel' } }] }) +
      frame({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] }) +
      frame({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }) +
      'data: [DONE]\n\n';
    const r = await collect(
      model(async () => chunkedResponse(splitEvery(body, 3))).generate({
        messages: [{ role: 'user', content: 'hi' }],
      }),
    );
    expect(r.text).toBe('Hello');
    expect(r.stop).toEqual({
      type: 'stop',
      reason: 'end_turn',
      usage: { inputTokens: 7, outputTokens: 2 },
    });
  });

  it('accumulates streamed tool-call arguments', async () => {
    const body =
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'c1', function: { name: 'search_handbook', arguments: '{"que' } },
              ],
            },
          },
        ],
      }) +
      frame({
        choices: [
          { delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"leave"}' } }] } },
        ],
      }) +
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) +
      'data: [DONE]\n\n';
    const r = await collect(
      model(async () => chunkedResponse([enc.encode(body)])).generate({
        messages: [{ role: 'user', content: 'q' }],
      }),
    );
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'search_handbook', input: { query: 'leave' } }]);
    expect(r.stop.reason).toBe('tool_use');
  });

  it('sends tool results back in OpenAI shape', async () => {
    let sent: { messages: unknown[] } | undefined;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return chunkedResponse([
        enc.encode(frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })),
      ]);
    }) as typeof fetch;
    await collect(
      model(fetchImpl).generate({
        system: 'sys',
        messages: [
          { role: 'user', content: 'q' },
          { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 't', input: { a: 1 } }] },
          { role: 'tool', toolCallId: 'c1', content: 'result' },
        ],
      }),
    );
    expect(sent?.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 't', arguments: '{"a":1}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'result' },
    ]);
  });

  it('reports an unreachable endpoint as MODEL_UNAVAILABLE before output', async () => {
    const err = await collect(
      model(async () => {
        throw new TypeError('fetch failed');
      }).generate({
        messages: [{ role: 'user', content: 'q' }],
      }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code: 'MODEL_UNAVAILABLE', afterOutput: false });
  });

  it('reports HTTP errors as MODEL_UNAVAILABLE', async () => {
    await expect(
      collect(
        model(async () => new Response('busy', { status: 503 })).generate({
          messages: [{ role: 'user', content: 'q' }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });
});
