# Agentic Chatbot Blueprint

[![CI](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Build and test an agentic chatbot locally on [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), then deploy the same code to a real AWS account.

> **Status:** early. The infrastructure, model providers and contract tests work. The chat API and UI are next.

## How it works

|           | Local                      | AWS                 |
| --------- | -------------------------- | ------------------- |
| AWS calls | AWS Emulator               | Your AWS account    |
| Model     | Scripted test model/Ollama | Amazon Bedrock      |
| Code      | Same                       | Same                |
| Tests     | Same contract tests        | Same contract tests |

## Run locally

Requirements: Docker, Node.js 24, pnpm, AWS CLI. You don't need an AWS account.

```bash
pnpm install
make emulator-up       # start AWS Emulator
make deploy-emulator   # deploy the stack
make test-emulator     # run the contract tests
```

Optional, with a real local model:

```bash
ollama pull qwen3:4b
OLLAMA_MODEL=qwen3:4b make test-ollama
```

## Deploy to AWS

Use a sandbox account.

```bash
export AWS_PROFILE=sandbox AWS_REGION=us-west-2
make deploy-aws
BEDROCK_MODEL_ID=<model-id> make test-aws
make destroy-aws
```

Run `make help` to list all commands.

## Learn more

- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [Contributing](CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE)
