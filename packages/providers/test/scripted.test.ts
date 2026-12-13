import { describe, expect, it } from 'vitest';
import { ProviderError, ScriptedModel, collect, providerFromEnv } from '../src/index.js';
import { handbookScript } from '../src/scripts/handbook.js';
import { providerConformance, searchTool } from './conformance.js';

const make = (opts: Partial<ConstructorParameters<typeof ScriptedModel>[0]> = {}) =>
  new ScriptedModel({ rules: handbookScript, ...opts });

describe('ScriptedModel', () => {
  providerConformance(() => make());

  it('streams in chunks with partial text observable before completion', async () => {
    const seen: string[] = [];
    for await (const e of make({ chunkSize: 4, chunkDelayMs: 1 }).generate({
      messages: [{ role: 'user', content: 'hello there' }],
    })) {
      if (e.type === 'text-delta') seen.push(e.text);
    }
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.join('')).toBe('Hello! Ask me about the employee handbook.');
  });

  it('completion-only mode delivers one delta (spec §10)', async () => {
    const deltas = [];
    for await (const e of make({ streaming: false }).generate({
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      if (e.type === 'text-delta') deltas.push(e);
    }
    expect(deltas).toHaveLength(1);
  });

  it('never splits a surrogate pair across deltas', async () => {
    const m = new ScriptedModel({ rules: [{ reply: '😀😀😀😀😀' }], chunkSize: 1 });
    for await (const e of m.generate({ messages: [{ role: 'user', content: 'x' }] })) {
      if (e.type === 'text-delta') expect(e.text).toBe('😀');
    }
  });

  it('fails before output for a scripted outage', async () => {
    const err = await collect(
      make().generate({ messages: [{ role: 'user', content: 'model outage' }] }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code: 'MODEL_UNAVAILABLE', afterOutput: false });
  });

  it('fails mid-stream after emitting text', async () => {
    const texts: string[] = [];
    const run = async () => {
      for await (const e of make({ chunkSize: 4 }).generate({
        messages: [{ role: 'user', content: 'stream drop' }],
      })) {
        if (e.type === 'text-delta') texts.push(e.text);
      }
    };
    await expect(run()).rejects.toMatchObject({
      code: 'GENERATION_INTERRUPTED',
      afterOutput: true,
    });
    expect(texts).toHaveLength(2);
  });

  it('does not call a tool it was not offered', async () => {
    const r = await collect(
      make().generate({ messages: [{ role: 'user', content: 'can I carry over leave?' }] }),
    );
    expect(r.toolCalls).toHaveLength(0);
    expect(r.stop.reason).toBe('end_turn');
  });

  it('honours abort', async () => {
    const ac = new AbortController();
    const it = make({ chunkDelayMs: 50 }).generate({
      messages: [{ role: 'user', content: 'hello' }],
      signal: ac.signal,
      tools: [searchTool],
    });
    setTimeout(() => ac.abort(new Error('cancelled')), 10);
    await expect(collect(it)).rejects.toThrow('cancelled');
  });
});

describe('providerFromEnv', () => {
  it('defaults to the scripted model', () => {
    expect(providerFromEnv({}).id).toBe('scripted');
  });
  it('builds an Ollama profile', () => {
    expect(providerFromEnv({ MODEL_PROVIDER: 'ollama', OLLAMA_MODEL: 'qwen3:4b' }).id).toBe(
      'ollama:qwen3:4b',
    );
  });
  it('refuses Bedrock on the emulator lane', () => {
    expect(() =>
      providerFromEnv({ MODEL_PROVIDER: 'bedrock', TARGET: 'emulator', BEDROCK_MODEL_ID: 'x' }),
    ).toThrow(/AWS lane/);
  });
});
