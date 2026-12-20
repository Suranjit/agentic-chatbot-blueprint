# Agentic Chatbot Blueprint

[![CI](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Build and test an agentic chatbot locally on [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), then deploy the same code to a real AWS account.

> **Status:** early. The chatbot runs end to end on the emulator: sign-in, streaming answers, a handbook search tool and citations. Deploying the app (not just its data stack) to AWS is next.

## How it works

|           | Local                      | AWS                 |
| --------- | -------------------------- | ------------------- |
| AWS calls | AWS Emulator               | Your AWS account    |
| Model     | Scripted test model/Ollama | Amazon Bedrock      |
| Code      | Same                       | Same                |
| Tests     | Same contract tests        | Same contract tests |

A question goes from the web app to the API, which stores it in DynamoDB and queues it in SQS. A worker runs the agent (model plus tools), and the answer streams back to the browser as it is written.

## Run locally

Requirements: Docker, Node.js 24, pnpm, AWS CLI. You don't need an AWS account.

```bash
pnpm install
make up
```

Open http://127.0.0.1:5173 and sign in with a demo user. `make up` prints the usernames and passwords (also saved in `.aws-emulator/demo-users.json`). Ask "Can I carry over unused leave?".

Use a real local model instead of the scripted one:

```bash
ollama pull qwen3:4b
MODEL_PROVIDER=ollama OLLAMA_MODEL=qwen3:4b make up
```

Run the tests:

```bash
make check           # lint, typecheck, unit tests (no emulator needed)
make test-emulator   # AWS behavior contract tests
make test-e2e        # API + worker end to end
make test-browser    # the web app in Chromium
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
