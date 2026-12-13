# Roadmap

| Milestone               | Scope                                                                                                                                      | Exit evidence                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0 · Spike** (current) | `DataStack` on the emulator and AWS, AWS contract suite, model providers, JWT verifier, repo tooling                                       | Contract suite green on the emulator ✅ and in a sandbox account; Ollama tool round trip ✅; Bedrock tool round trip                                                             |
| 1 · Walking skeleton    | `packages/core` (admission, lease, journal, coordinator), `api` (Fastify + SSE), `worker`, web app + `useChat`, docker compose, Playwright | Handbook question end to end on the emulator: progressive text, disconnect and resume, one terminal outcome, a duplicate key returns the same receipt, a second tenant is denied |
| 2 · Agentic             | Two orchestrators (scripted planner, model tool-calling), a handbook search tool with citations, a write tool behind user approval         | Orchestrators swappable by config; citations restricted to retrieved IDs; an approval is consumed exactly once                                                                   |
| 3 · AWS deploy          | `ServiceStack` (VPC, ALB, ECS Fargate), `WebStack` (S3 + CloudFront), full AWS lane in CI                                                  | The same API and e2e suites pass on AWS with Bedrock; the stack destroys cleanly                                                                                                 |
| 4 · Docs                | Walkthrough, "extend it" guides for each deferred capability                                                                               | A new user goes from clone to first answer in under 10 minutes                                                                                                                   |

## Deferred capabilities (extension points)

These come from the full platform design. They are deliberately out of scope for the template. Each one maps to an interface, so a fork can add it:

- Multi-cell routing and multi-region recovery.
- Redis fan-out for SSE. The template polls the journal instead.
- OpenSearch hybrid retrieval. The template uses a simple lexical index over S3.
- MCP and REST tool adapters, signed plugin manifests, canary rollout and the kill switch.
- Historical redaction, erasure workers and the evaluation pipeline.
