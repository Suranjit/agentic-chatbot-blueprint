# Architecture

## Request flow

```
browser ──POST turn──▶ api ──transaction──▶ DynamoDB
   ▲                    └──message──▶ SQS ──▶ worker ──▶ model + tools
   └──── SSE stream ◀──── journal ◀──────────────┘
```

## Key guarantees

| Guarantee            | How                                                             |
| -------------------- | --------------------------------------------------------------- |
| No duplicate turns   | One DynamoDB transaction writes the turn, receipt, slot, outbox |
| One worker per turn  | Lease with a fence number; the final write checks the fence     |
| Resumable streaming  | Answer chunks are journaled; SSE resumes from the last event ID |
| Pluggable agent loop | Swappable orchestrator and model provider                       |
| Auth                 | Cognito tokens, verified with keys found through OIDC discovery |

## Code

| Path                 | What                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| `apps/web`           | React chat page: sign-in, sessions, streaming answers, sources        |
| `apps/api`           | Fastify API: sessions, turn admission, SSE event stream               |
| `apps/worker`        | SQS consumer: claims a turn, runs the agent, journals output, commits |
| `packages/core`      | DynamoDB and SQS access: admission, lease, journal, outbox            |
| `packages/agent`     | Agent loop and citation checks                                        |
| `packages/support`   | Example agent (a plug-in): support tools, runbooks, policy, evals     |
| `packages/telecom`   | Example agent: τ²-bench telecom support, via a local Python bridge    |
| `packages/providers` | Model providers: scripted, Ollama, Bedrock                            |
| `packages/auth`      | Cognito token verification                                            |
| `infra`              | CDK app                                                               |
| `tests/contract`     | AWS behaviors the design relies on, run on the emulator and on AWS    |
| `tests/e2e`          | API + worker end-to-end tests, and browser tests                      |
| `evals`              | Eval runner for the support scenarios, and the τ²-bench runner        |

## A turn, step by step

1. **Admit.** `POST /v1/sessions/:id/turns` with an `Idempotency-Key`. One transaction writes the turn, a receipt for the key, the session's active-turn slot and an outbox item. A retry gets the same turn back; a second message while one is running gets `409`.
2. **Dispatch.** The API sends the turn to SQS. If that fails, the worker's outbox sweep sends it later.
3. **Claim.** A worker takes a lease on the turn and gets a fence number. Every write it makes afterwards checks that fence, so a stalled worker that lost the turn can't write anything.
4. **Run.** The agent calls the model and tools. Text, tool calls and tool results go to the journal as numbered events.
5. **Stream.** `GET .../events` replays the journal after `Last-Event-ID` and follows it live, so a reconnect continues where it stopped.
6. **Commit.** One transaction stores the answer, writes the final event and frees the session.

## Stacks

| Stack          | Contents                                          | Status  |
| -------------- | ------------------------------------------------- | ------- |
| `DataStack`    | DynamoDB, SQS + DLQ, S3, Secrets Manager, Cognito | Done    |
| `ServiceStack` | VPC, load balancer, ECS Fargate api + worker      | Planned |
| `WebStack`     | S3 + CloudFront                                   | Planned |

## Local vs AWS

Only these differ:

| What       | Local                     | AWS                  |
| ---------- | ------------------------- | -------------------- |
| Model      | Scripted or Ollama        | Bedrock              |
| Compute    | Docker Compose            | ECS Fargate          |
| Token keys | Fetched from the emulator | Fetched from Cognito |
