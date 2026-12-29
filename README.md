# Agentic Chatbot Blueprint

[![CI](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/Suranjit/agentic-chatbot-blueprint/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Build and test an agentic chatbot locally on [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), then deploy the same code to a real AWS account.

The example agent is a Tier 2/3 support assistant for Kubernetes. It reads the ticket, inspects the customer's cluster, looks up the [Prometheus Operator runbooks](https://runbooks.prometheus-operator.dev/), finds the root cause, and escalates when the policy says so. It ships with graded evals.

> **Status:** early. The chatbot runs end to end on the emulator: sign-in, streaming answers, the support agent with tools and cited runbooks, and evals. Deploying the app (not just its data stack) to AWS is next.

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

Open http://127.0.0.1:5173 and sign in with a demo user. `make up` prints the usernames and passwords (also saved in `.aws-emulator/demo-users.json`). Pick a sample ticket, such as SUP-1001 (checkout keeps restarting).

The default model is scripted: it replays a correct investigation for each of the 24 sample tickets, so you need no model to try it.

### Play the customer with the τ²-bench telecom agent

```bash
make tau2-setup                                          # once: installs τ²-bench (needs uv)
MODEL_PROVIDER=ollama OLLAMA_MODEL=qwen3:30b make up
```

Start a new chat, choose **Telecom customer support (τ²-bench)** and pick a scenario. You play the customer: read your situation, chat with the agent, and use the **Your phone** panel to do what it asks (toggle roaming, run a speed test, ...). Then **Finish and score**: τ²-bench checks the final phone and account state.

### Use a real local model

Use a real local model instead of the scripted one:

```bash
ollama pull qwen3:30b
MODEL_PROVIDER=ollama OLLAMA_MODEL=qwen3:30b make up
```

Run the tests:

```bash
make check           # lint, typecheck, unit tests (no emulator needed)
make test-emulator   # AWS behavior contract tests
make test-e2e        # API + worker end to end
make test-browser    # the web app in Chromium
```

## Evals

```bash
make eval                                 # 24 support scenarios, scripted model (runs in CI)
make eval-ollama OLLAMA_MODEL=qwen3:30b   # the same scenarios with a real model
make eval-tau2 NUM_TASKS=5                # τ²-bench telecom, the public benchmark
```

See [Evals](docs/evals.md).

## Deploy to AWS

Use a sandbox account.

```bash
export AWS_PROFILE=sandbox AWS_REGION=us-west-2
make deploy-aws
BEDROCK_MODEL_ID=<model-id> make test-aws
make destroy-aws
```

To put the whole app online as a public demo with a hard monthly cost ceiling, see [docs/deploy-public-demo.md](docs/deploy-public-demo.md).

Run `make help` to list all commands.

## Learn more

- [Architecture](docs/architecture.md)
- [Evals](docs/evals.md)
- [Build your own agent](docs/your-own-agent.md)
- [Roadmap](docs/roadmap.md)
- [Contributing](CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE). Third-party content is listed in [NOTICE](NOTICE).
