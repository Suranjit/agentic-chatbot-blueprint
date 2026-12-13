# Agentic chatbot template

[![CI](https://github.com/OWNER/agentic-chatbot-template/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/agentic-chatbot-template/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/OWNER/agentic-chatbot-template/badge)](https://scorecard.dev/viewer/?uri=github.com/OWNER/agentic-chatbot-template)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

A production-shaped, agentic chatbot on AWS that you **build and test on [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/)**, with no AWS account, and then **deploy unchanged to a real AWS account** to validate it.

> **Status: spike (milestone 0).** The infrastructure, the AWS contract suite and the model providers are in place. The chat API, worker and web UI come next. See the [roadmap](docs/roadmap.md).

## Why this exists

Most chatbot demos skip what makes a chatbot hard in production. This template keeps that part:

- **Exactly-once turns:** a retried submission never creates a second answer.
- **One worker per turn:** a worker that lost its lease can't overwrite the result.
- **Resumable streaming:** a dropped connection picks up the answer where it stopped.
- **Tool calls with citations:** answers cite the documents they came from.
- **Tenant isolation:** one tenant can never read another's data.

It shows how to prove that behavior on a laptop, and how to show the same code behaves the same way in AWS.

## How "same code, two targets" works

```
                 ┌───────────── identical code, images and CDK app ─────────────┐
  emulator lane  │  AWS SDK ──▶ AWS Emulator (127.0.0.1:9297)   model: scripted │ Ollama
  AWS lane       │  AWS SDK ──▶ your AWS account                model: Bedrock  │
                 └──────────────────────────────────────────────────────────────┘
```

- **No endpoints in code.** The code never contains an endpoint, account or credential. [`scripts/lane.sh`](scripts/lane.sh) sets the environment, then checks the account through STS before it runs anything: the emulator lane must see `000000000000`, and the AWS lane must not.
- **One CDK app for both.** The same CDK app deploys to both targets with `cdk deploy`.
- **One contract suite for both.** [`tests/contract/`](tests/contract) pins down the exact DynamoDB, SQS, S3, Secrets Manager and Cognito behaviors the design relies on. It runs in both lanes, so any divergence between the emulator and AWS shows up as a failing test instead of a surprise in production.
- **The model is pluggable:**
  - a **scripted model** for deterministic tests
  - **Ollama**, or any OpenAI-compatible server, for a real local model
  - **Amazon Bedrock** on AWS only

  See [ADR 0002](docs/decisions/0002-model-providers-per-lane.md) for why.

## Quick start (emulator lane)

Prerequisites: Docker, Node.js 24 (`.nvmrc`), pnpm 9, AWS CLI v2. You don't need an AWS account.

```bash
pnpm install
make emulator-up        # builds AWS Emulator from the latest release, starts it on 127.0.0.1:9297
make deploy-emulator    # cdk bootstrap + cdk deploy of the data stack into the emulator
make test-emulator      # contract suite against the emulator
make check              # lint, typecheck, unit tests, synth
```

Real local model (optional):

```bash
ollama pull qwen3:4b
OLLAMA_MODEL=qwen3:4b make test-ollama   # tool-use round trip against your local model
```

## Deploy to AWS (AWS lane)

Use a **sandbox account**, never production. With credentials for that account in your shell:

```bash
export AWS_PROFILE=sandbox AWS_REGION=us-west-2
make deploy-aws STAGE=dev
BEDROCK_MODEL_ID=<a model or inference profile enabled in the account> make test-aws STAGE=dev
make destroy-aws STAGE=dev
```

The CI version of this is [`.github/workflows/aws-lane.yml`](.github/workflows/aws-lane.yml). It uses GitHub OIDC, so it needs no long-lived keys.

## Repository layout

| Path                  | What                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `infra/`              | AWS CDK v2 app. `DataStack`: DynamoDB single table, SQS queue + DLQ, S3, Secrets Manager, Cognito |
| `packages/providers/` | `ModelProvider` contract; scripted, OpenAI-compatible (Ollama) and Bedrock providers              |
| `packages/auth/`      | Cognito JWT verification that works the same on AWS and on the emulator                           |
| `tests/contract/`     | AWS behavior contract suite, run in both lanes                                                    |
| `docker/emulator/`    | AWS Emulator image, built from the latest LTS package                                             |
| `scripts/`            | `emulator.sh` (start/stop), `lane.sh` (lane environment and account guard)                        |
| `docs/`               | Architecture, decisions (ADRs), emulator compatibility evidence, roadmap                          |

## Documentation

- [Architecture](docs/architecture.md)
- [Emulator compatibility evidence](docs/emulator-compatibility.md)
- [Decision records](docs/decisions/)
- [Roadmap](docs/roadmap.md)

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). AWS Emulator is a separate project with its own license. This repository builds its container image from the public package but does not redistribute it.
