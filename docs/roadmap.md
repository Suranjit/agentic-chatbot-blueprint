# Roadmap

| Milestone      | Scope                                        | Status                        |
| -------------- | -------------------------------------------- | ----------------------------- |
| 0 · Spike      | Infra, model providers, auth, contract tests | Done locally; AWS run pending |
| 1 · First chat | API with streaming, worker, web UI           | Next                          |
| 2 · Agentic    | Tool calls, citations, approval for actions  |                               |
| 3 · AWS deploy | Compute and web stacks, full AWS run in CI   |                               |
| 4 · Docs       | Walkthrough and extension guides             |                               |

## Out of scope

Multi-region, Redis, OpenSearch, MCP tool adapters, redaction and evaluation. Each sits behind an interface, so a fork can add it.
