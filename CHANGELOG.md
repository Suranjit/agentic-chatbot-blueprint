# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Public demo on AWS (`make deploy-app-aws`, [docs/deploy-public-demo.md](docs/deploy-public-demo.md)): web app on S3 and CloudFront, API and worker on one t4g.micro behind a VPC origin, a shared "Try the demo" login, and a hard cost ceiling (turn limits, a model budget the worker enforces before every call, fixed DynamoDB capacity, and an AWS Budgets action that stops the instance).
- Agent picker: a new chat chooses an agent and a scenario. Sessions record their agent; the worker runs the turn's agent.
- Telecom customer support agent (`packages/telecom`): play the customer in a τ²-bench telecom task in the browser, with a phone panel for your device actions and **Finish and score** using τ²-bench's evaluator. `make tau2-setup`, then `make up`.
- Example agent: a Tier 2/3 Kubernetes support assistant (`packages/support`), replacing the handbook demo.
  - Knowledge base: 108 Prometheus Operator runbooks (Apache-2.0), vendored unmodified; BM25 search.
  - Read-only cluster tools over simulated customer clusters, and an `escalate` action with a written policy.
  - 24 graded incident scenarios; `make eval` (scripted, in CI), `make eval-ollama`, `make eval-bedrock`.
  - τ²-bench telecom runner (`make eval-tau2`), pinned and unchanged.
  - The agent is a plug-in (`AgentProfile`); only the worker and API entry points choose it. Guide: `docs/your-own-agent.md`.
  - Web app lists the sample tickets; answers render bold and code; sources link to the full runbook.
- Milestone 1, first working chatbot (on the emulator):
  - Web app (React): sign-in, sessions, streaming answers with tool steps and cited sources; a reload resumes a running answer.
  - API (Fastify): sessions, idempotent turn admission, one running turn per session, SSE stream with `Last-Event-ID` resume.
  - Worker: SQS consumer with fenced leases, journaled output, exactly-once commit, outbox sweep and failover.
  - Agent loop with tools; citations limited to retrieved documents.
  - `make up` runs everything locally with demo users; `make test-e2e` and `make test-browser`.
- Milestone 0 spike:
  - CDK `DataStack`, deployable to AWS Emulator and to AWS with `cdk deploy`.
  - AWS behavior contract suite for DynamoDB admission transactions, fenced leases, journal and GSI queries, SQS redelivery and DLQ, S3, Secrets Manager and Cognito.
  - `ModelProvider` contract with scripted, OpenAI-compatible (Ollama) and Bedrock providers.
  - Cognito JWT verifier that locates keys through OIDC discovery on the configured endpoint.
- Repository tooling: CI (lint, typecheck, unit tests, synth, emulator lane), AWS lane via GitHub OIDC, CodeQL, dependency review, OpenSSF Scorecard and Dependabot.
