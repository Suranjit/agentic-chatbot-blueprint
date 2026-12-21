# Build your own agent

The template is the platform: sign-in, sessions, turn admission, the worker with fenced leases, streaming and citations. The agent is a plug-in. The example, a Tier 2/3 support assistant, lives in [`packages/support`](../packages/support); nothing in `packages/core`, `packages/agent`, `packages/providers` or the worker's turn logic knows about it.

## The interface

An agent is an `AgentProfile` (from `@chatbot/agent`):

```ts
interface AgentProfile {
  system: string; // instructions and policy
  tools: () => Tool[]; // fresh tools for each turn
  maxSteps: number; // model calls per turn
}

interface Tool {
  spec: { name: string; description: string; inputSchema: object };
  run(input: Record<string, unknown>): Promise<{
    content: string; // what the model sees
    sources: { id: string; title: string; excerpt?: string; url?: string }[]; // what it may cite
    summary: string; // the tool step shown in the web app
    isError?: boolean;
  }>;
}
```

The model cites a source as `[doc:<id>]`. Only sources a tool returned in the same turn are kept, so the model can't invent citations.

## Steps

1. Create a package, such as `packages/my-agent`, that exports an `AgentProfile`. Use [`packages/support/src/agent.ts`](../packages/support/src/agent.ts) as the model.
2. Use it in the worker's entry point, [`apps/worker/src/main.ts`](../apps/worker/src/main.ts): pass your profile as `agent`, and a model from `providerFromEnv()` (or your own scripted model for tests).
3. In [`apps/api/src/main.ts`](../apps/api/src/main.ts), remove or replace the sample tickets (`tickets`), which the web app lists on an empty chat.
4. Write evals. Copy the pattern in [`packages/support/src/evaluate.ts`](../packages/support/src/evaluate.ts): scenarios with expected tool calls, citations and answer checks, plus a reference solution, so CI can check them without a model.
5. Update the e2e and browser tests in `tests/e2e`, which assert on the example's answers.

The two `main.ts` files are the only places that choose the agent.
