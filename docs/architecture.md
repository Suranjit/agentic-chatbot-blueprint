# Architecture

The template implements a deliberately small slice of a larger platform design. It keeps that design's correctness invariants and defers its scale machinery behind interfaces.

## Request path (target design)

```
browser ──POST /v1/sessions/{id}/turns──▶ api ──TransactWriteItems──▶ DynamoDB
   ▲                                       │   (turn + receipt + slot + outbox)
   │                                       └──SendMessage──▶ SQS ──▶ worker
   │                                                                   │ fenced lease (UpdateItem)
   └──────GET /v1/events (SSE, Last-Event-ID)◀── journal (Query) ◀─────┤ coordinator ▸ orchestrator
                                                                       │ ▸ tools ▸ ModelProvider
                                                                       └ terminal commit (fence)
```

| Concern              | How the template does it                                                                                                                                                          | Spec reference |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Idempotent admission | A single DynamoDB transaction writes the turn, idempotency receipt, active-turn slot and outbox item. Positional `CancellationReasons` tell a duplicate apart from a busy session | §2.2, §11      |
| Dispatch             | The API sends to SQS after commit. A sweeper republishes overdue outbox items. Consumers deduplicate by durable state                                                             | §2.2           |
| Worker ownership     | A conditional `UpdateItem` lease with a monotonically increasing fence. The terminal commit is conditional on the fence                                                           | §2.3, §11      |
| Streaming            | Deltas are journaled by sequence. SSE replays from an opaque cursor, and an expired replay returns 410                                                                            | §3, §10        |
| Agent loop           | The coordinator enforces step limits and authorization. The orchestrator and `ModelProvider` are pluggable                                                                        | §4             |
| Identity             | Cognito. Tokens are verified against the issuer's JWKS, found through OIDC discovery                                                                                              | §1, §6         |

## Stacks

| Stack                                                        | Emulator lane                       | AWS lane                      |
| ------------------------------------------------------------ | ----------------------------------- | ----------------------------- |
| `DataStack` (table, queue + DLQ, bucket, secret, user pool)  | `cdk deploy` into AWS Emulator      | `cdk deploy` into the account |
| `ServiceStack` (VPC, ALB, ECS Fargate api + worker), planned | docker compose runs the same images | `cdk deploy`                  |
| `WebStack` (S3 + CloudFront), planned                        | Vite dev server                     | `cdk deploy`                  |

`DataStack` must stay free of asset-backed custom resources, such as `autoDeleteObjects`, so it deploys to the emulator without Lambda. A unit test enforces this.

## Where the lanes differ, and why

| Port            | Emulator lane                        | AWS lane                             | Why                                                                                                                                       |
| --------------- | ------------------------------------ | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ModelProvider` | `scripted`, `ollama`                 | `bedrock`                            | [ADR 0002](decisions/0002-model-providers-per-lane.md)                                                                                    |
| JWKS location   | OIDC discovery on `AWS_ENDPOINT_URL` | OIDC discovery on the Cognito issuer | The emulator signs tokens with the real issuer string but serves the keys itself ([emulator-compatibility.md](emulator-compatibility.md)) |
| Compute         | docker compose                       | ECS Fargate                          | The emulator lane tests AWS API behavior, not container orchestration                                                                     |

Everything else is identical: the code, the CDK constructs, the contract tests and the claim checks.
