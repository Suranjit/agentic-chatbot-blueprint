# Build your own agent

The template is the platform: sign-in, sessions, turn admission, the worker with fenced leases, streaming and citations. The agent is a plug-in. The example, a Tier 2/3 support assistant, lives in [`packages/support`](../packages/support); nothing in `packages/core`, `packages/agent`, `packages/providers` or the worker's turn logic knows about it.

## The interface

An agent has two parts, both defined in `@chatbot/agent`. The worker runs an `AgentProfile`:

```ts
interface AgentProfile {
  system: string; // instructions and policy
  tools: (ctx: TurnContext) => Tool[]; // tools for one turn; ctx = { tenant, sessionId, turnId }
  maxSteps: number; // model calls per turn
  context?: (ctx: TurnContext) => Promise<string | undefined>; // extra system-prompt context per turn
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

The API lists an `AgentEntry`: its name and description for the web app's agent picker, optional `scenarios` (sample tickets, test cases), a `startSession` hook, and optional `routes` under `/v1/sessions/:sessionId/...` that run behind sign-in and session ownership checks.

Two agents ship as examples:

| Agent                         | Package                                   | Shows                                                                     |
| ----------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| Kubernetes support desk       | [`packages/support`](../packages/support) | In-process tools, citations, a scripted model, graded evals               |
| Telecom customer support (τ²) | [`packages/telecom`](../packages/telecom) | Tools served by another process, per-session state, extra routes, scoring |

## Steps

1. Create a package, such as `packages/my-agent`, that exports an `AgentProfile` and an `AgentEntry` with the same `id`. Use [`packages/support`](../packages/support) as the model.
2. Add the profile to `agents` in the worker's entry point, [`apps/worker/src/main.ts`](../apps/worker/src/main.ts).
3. Add the entry to `agents` in the API's entry point, [`apps/api/src/main.ts`](../apps/api/src/main.ts). The first entry is the default agent.
4. Write evals. Copy the pattern in [`packages/support/src/evaluate.ts`](../packages/support/src/evaluate.ts): scenarios with expected tool calls, citations and answer checks, plus a reference solution, so CI can check them without a model.
5. Update the e2e and browser tests in `tests/e2e`, which assert on the example's answers.

The two `main.ts` files are the only places that choose the agent.
