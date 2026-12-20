# Architecture

## Request flow (planned)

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
