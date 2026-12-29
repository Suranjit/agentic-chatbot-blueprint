# Agentic Chatbot Blueprint

[![CI](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

A production-shaped agentic chatbot on AWS that you build and test locally on [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), then deploy unchanged to an AWS account.

- **Platform:** Cognito sign-in, DynamoDB, SQS, S3, Secrets Manager and Bedrock, defined in AWS CDK. Answers stream, turns run exactly once, and conversations are isolated per user and tenant.
- **Agent:** a plug-in. The example is a Tier 2/3 Kubernetes support agent that investigates tickets with tools and cites the [Prometheus Operator runbooks](https://runbooks.prometheus-operator.dev/), with 24 graded scenarios.
- **Models:** a scripted model for tests, Ollama locally, Bedrock on AWS.

## Requirements

Docker, Node.js 24, pnpm 9 and the AWS CLI. No AWS account is needed to run locally.

## Run locally

```bash
pnpm install
make up
```

Open http://127.0.0.1:5173 and sign in with a demo user: `make up` prints the usernames and passwords. Pick a sample ticket.

The default model is scripted, so no model is needed. To use a real one:

```bash
ollama pull qwen3:30b
MODEL_PROVIDER=ollama OLLAMA_MODEL=qwen3:30b make up
```

## Test

```bash
make check           # lint, typecheck, unit tests
make test-emulator   # AWS behavior contract tests
make test-e2e        # API and worker end to end
make test-browser    # the web app in Chromium
make eval            # the 24 support scenarios
```

## Deploy to AWS

```bash
export AWS_PROFILE=<profile> AWS_REGION=<region>
make deploy-aws      # data stack; make test-aws, make destroy-aws
```

To put the whole app online as a public demo with a hard monthly cost ceiling, see [Deploy a public demo](docs/deploy-public-demo.md).

## Docs

- [Architecture](docs/architecture.md)
- [Build your own agent](docs/your-own-agent.md)
- [Evals](docs/evals.md), including the τ²-bench telecom agent
- [Emulator compatibility](docs/emulator-compatibility.md)
- [Contributing](CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE). Third-party content is listed in [NOTICE](NOTICE).
