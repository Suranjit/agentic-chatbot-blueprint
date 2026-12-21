import { describe, expect, it } from 'vitest';
import { Tau2Client, Tau2Error, sessionKey, telecomAgent } from '../src/index.js';

/** A fake bridge: records requests and answers from a table. */
function fakeBridge(routes: Record<string, (body: unknown) => [number, unknown]>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const impl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, body });
    const route = routes[`${method} ${url.pathname}`];
    const [status, data] = route ? route(body) : [404, { error: 'not found' }];
    return new Response(JSON.stringify(data), { status });
  };
  return { client: new Tau2Client('http://bridge', impl), calls };
}

const agentInfo = {
  system: '<instructions>You are a customer service agent</instructions><policy>…</policy>',
  tools: [
    {
      name: 'get_customer_by_phone',
      description: 'Find a customer by phone number.',
      parameters: {
        type: 'object',
        properties: { phone_number: { type: 'string' } },
        required: ['phone_number'],
      },
    },
  ],
};

describe('telecomAgent', () => {
  it('uses the bridge policy and runs tools in the session environment', async () => {
    const key = sessionKey('acme', 's1');
    const { client, calls } = fakeBridge({
      'GET /agent': () => [200, agentInfo],
      [`POST /sessions/${key}/agent-tool`]: () => [
        200,
        { content: '{"customer_id": "C1001"}', isError: false },
      ],
    });
    const agent = await telecomAgent(client);
    expect(agent.system).toContain('customer service agent');
    expect(agent.system).toContain('cannot see or change their phone');

    const [tool] = agent.tools({ tenant: 'acme', sessionId: 's1', turnId: 't1' });
    expect(tool!.spec).toMatchObject({
      name: 'get_customer_by_phone',
      inputSchema: { required: ['phone_number'] },
    });
    const r = await tool!.run({ phone_number: '555-123-2002' });
    expect(r).toMatchObject({ content: '{"customer_id": "C1001"}', isError: false, sources: [] });
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: `/sessions/${key}/agent-tool`,
      body: { name: 'get_customer_by_phone', arguments: { phone_number: '555-123-2002' } },
    });
  });

  it('reminds the agent of its earlier tool calls', async () => {
    const key = sessionKey('acme', 's1');
    const { client } = fakeBridge({
      'GET /agent': () => [200, agentInfo],
      [`GET /sessions/${key}/log`]: () => [
        200,
        {
          log: [
            {
              name: 'get_customer_by_phone',
              arguments: { phone_number: '555' },
              result: 'C1001',
            },
          ],
        },
      ],
    });
    const agent = await telecomAgent(client);
    const ctx = await agent.context!({ tenant: 'acme', sessionId: 's1', turnId: 't2' });
    expect(ctx).toContain('get_customer_by_phone({"phone_number":"555"}) → C1001');
  });

  it('adds no context before the first tool call', async () => {
    const { client } = fakeBridge({
      'GET /agent': () => [200, agentInfo],
      [`GET /sessions/${sessionKey('acme', 's1')}/log`]: () => [200, { log: [] }],
    });
    const agent = await telecomAgent(client);
    expect(await agent.context!({ tenant: 'acme', sessionId: 's1', turnId: 't1' })).toBeUndefined();
  });
});

describe('Tau2Client', () => {
  it('surfaces bridge errors with their status', async () => {
    const { client } = fakeBridge({
      'POST /sessions/a:b': () => [400, { error: 'unknown scenario' }],
    });
    await expect(client.start('a:b', 'nope')).rejects.toEqual(
      new Tau2Error(400, 'unknown scenario'),
    );
  });

  it('keys sessions by tenant', () => {
    expect(sessionKey('acme', 's1')).not.toBe(sessionKey('globex', 's1'));
  });
});
