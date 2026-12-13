# 2. Scripted and Ollama models locally, Bedrock only on AWS

- Status: accepted
- Date: 2026-12-12

## Context

The agent loop needs streaming text and native tool use. The AWS Emulator compatibility check (v1.0.1217) has failing traces for both `bedrock-runtime:ConverseStream` and the `Converse` tool-use round trip, so the emulator's Bedrock can't be trusted to behave like a real model. Tests also need deterministic answers, which no real model gives.

## Decision

All providers implement one `ModelProvider` contract (`packages/providers`), selected by `MODEL_PROVIDER`:

| Provider                                | Lane           | Purpose                                                                                                                |
| --------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `scripted`                              | both (default) | Deterministic fixture: chunked streaming, completion-only mode, tool calls, an outage before output, a drop mid-stream |
| `ollama` (any OpenAI-compatible server) | local          | A real model on the developer's machine. No AWS credentials, and no external fallback                                  |
| `bedrock`                               | AWS only       | Production provider. `providerFromEnv` refuses it when `TARGET=emulator`                                               |

A shared conformance suite (`packages/providers/test/conformance.ts`) runs against every provider:

- a plain streamed answer with exactly one stop event
- a full tool round trip: tool call → tool result → grounded answer

## Consequences

- CI never depends on model access or model nondeterminism.
- Bedrock correctness is proven only in the AWS lane, through `make test-aws` with `BEDROCK_MODEL_ID`.
- Adding a provider means implementing one interface and passing the conformance suite.
