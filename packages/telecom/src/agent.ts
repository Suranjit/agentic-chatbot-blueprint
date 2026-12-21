import type { AgentProfile, Tool } from '@chatbot/agent';
import type { Tau2Client } from './client.js';
import { sessionKey, type ToolSchema } from './client.js';

const CHAT_NOTE = `This is a live chat. Each message you write is sent to the customer, who replies in the next turn.
The customer performs any action on their phone themselves (toggling settings, rebooting, running a speed test) and tells you the result; you cannot see or change their phone.`;

const short = (s: string) => (s.length > 90 ? `${s.slice(0, 90)}…` : s);

/**
 * The τ²-bench telecom support agent, run by this chatbot's own agent loop and model. Its policy
 * and tools come from the bridge; each tool call runs in the session's τ²-bench environment.
 */
export async function telecomAgent(client: Tau2Client): Promise<AgentProfile> {
  const { system, tools } = await client.agent();
  return {
    system: `${system}\n\n${CHAT_NOTE}`,
    maxSteps: 12,
    tools: (ctx) => tools.map((t) => toTool(client, sessionKey(ctx.tenant, ctx.sessionId), t)),
    // Past turns keep only their text: remind the agent what its tools already returned.
    context: async (ctx) => {
      const log = await client.log(sessionKey(ctx.tenant, ctx.sessionId)).catch(() => []);
      if (log.length === 0) return undefined;
      const lines = log
        .slice(-20)
        .map((e) => `- ${e.name}(${JSON.stringify(e.arguments)}) → ${e.result.slice(0, 600)}`);
      return `<earlier_tool_calls>\nTool calls you made earlier in this conversation:\n${lines.join('\n')}\n</earlier_tool_calls>`;
    },
  };
}

function toTool(client: Tau2Client, key: string, t: ToolSchema): Tool {
  return {
    spec: { name: t.name, description: t.description, inputSchema: t.parameters },
    run: async (input) => {
      const r = await client.agentTool(key, t.name, input);
      return { content: r.content, sources: [], summary: short(r.content), isError: r.isError };
    },
  };
}
