# Agentic chatbot template — one command per task. Run `make help`.
SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help
STAGE ?= dev
CDK := pnpm --filter @chatbot/infra exec cdk

.PHONY: help install check lint typecheck test synth \
        emulator-build emulator-up emulator-down \
        deploy-emulator test-emulator test-e2e test-browser up spike-emulator \
        deploy-aws test-aws destroy-aws deploy-app-aws destroy-app-aws test-ollama \
        eval eval-ollama eval-bedrock eval-tau2 tau2-setup

help: ## Show targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-18s\033[0m %s\n",$$1,$$2}'

install: ## Install dependencies
	pnpm install --frozen-lockfile

check: lint typecheck test synth ## Everything CI runs without AWS or the emulator

lint: ## ESLint + Prettier
	pnpm lint

typecheck: ## TypeScript in every package
	pnpm typecheck

test: ## Unit tests (no network)
	pnpm test

synth: ## Synthesize the CDK app for both targets
	$(CDK) synth --quiet -c target=emulator -c stage=$(STAGE)
	$(CDK) synth --quiet -c target=aws -c stage=$(STAGE)

# ── Emulator lane ────────────────────────────────────────────────────────────────
emulator-build: ## Rebuild the AWS Emulator image from the latest release
	scripts/emulator.sh build

emulator-up: ## Start AWS Emulator on 127.0.0.1:9297 (telemetry off)
	scripts/emulator.sh up

emulator-down: ## Stop AWS Emulator (drops all state)
	scripts/emulator.sh down

deploy-emulator: ## cdk bootstrap + deploy the data stack to the emulator
	scripts/lane.sh emulator $(CDK) bootstrap -c target=emulator
	scripts/lane.sh emulator $(CDK) deploy -c target=emulator -c stage=$(STAGE) --require-approval never

test-emulator: ## Contract tests against the emulator
	STAGE=$(STAGE) scripts/lane.sh emulator pnpm test:contract

up: ## Run the chatbot locally: emulator, deploy, demo users, API, worker, web
	scripts/emulator.sh ensure
	$(MAKE) --no-print-directory deploy-emulator >/dev/null
	STAGE=$(STAGE) scripts/lane.sh emulator scripts/dev.sh

test-e2e: ## End-to-end chat tests (API + worker) against the emulator
	STAGE=$(STAGE) scripts/lane.sh emulator pnpm --filter @chatbot/e2e-tests test

test-browser: ## Browser tests (Playwright) against a locally running stack it starts itself
	STAGE=$(STAGE) scripts/lane.sh emulator pnpm --filter @chatbot/e2e-tests test:browser

spike-emulator: emulator-up deploy-emulator test-emulator ## Fresh emulator → deploy → contract tests

test-ollama: ## Live model-provider conformance against local Ollama (OLLAMA_MODEL=...)
	@[ -n "$$OLLAMA_MODEL" ] || { echo "set OLLAMA_MODEL, e.g. OLLAMA_MODEL=qwen3:4b"; exit 1; }
	pnpm --filter @chatbot/providers exec vitest run test/ollama.live.test.ts

# ── AWS lane (sandbox account; never production) ─────────────────────────────────
deploy-aws: ## Deploy the data stack to the AWS account in your profile
	scripts/lane.sh aws $(CDK) bootstrap -c target=aws
	scripts/lane.sh aws $(CDK) deploy -c target=aws -c stage=$(STAGE) --require-approval broadening

test-aws: ## Contract tests (+ Bedrock if BEDROCK_MODEL_ID is set) against AWS
	STAGE=$(STAGE) scripts/lane.sh aws pnpm test:contract
	@if [ -n "$$BEDROCK_MODEL_ID" ]; then scripts/lane.sh aws pnpm --filter @chatbot/providers exec vitest run test/bedrock.live.test.ts; fi

destroy-aws: ## Delete the data stack from AWS (non-prod stages only)
	@[ "$(STAGE)" != "prod" ] || { echo "refusing to destroy prod"; exit 1; }
	STAGE=$(STAGE) scripts/lane.sh aws scripts/empty-bucket.sh
	scripts/lane.sh aws $(CDK) destroy -c target=aws -c stage=$(STAGE) --force

# ── The app on AWS (API, worker, web, CDN): a public demo with a hard cost ceiling ────
# Limits and budgets have defaults in infra/bin/app.ts; override with CDK_ARGS="-c budgetDailyUsd=0.1".
# make deploy-app-aws STAGE=demo APP_DOMAIN=chat.example.com CERT_ARN=arn:aws:acm:us-east-1:... \
#   FRAME_ANCESTORS=https://example.com BEDROCK_MODEL_ID=qwen.qwen3-32b-v1:0
APP_CONTEXT = -c target=aws -c stage=$(STAGE) -c fixedCapacity=true \
  -c domain=$(APP_DOMAIN) -c certificateArn=$(CERT_ARN) \
  -c "frameAncestors=$(FRAME_ANCESTORS)" -c modelId=$(BEDROCK_MODEL_ID) -c webDist=$(CURDIR)/apps/web/dist

deploy-app-aws: ## Deploy the data and app stacks to AWS (APP_DOMAIN, CERT_ARN, BEDROCK_MODEL_ID)
	@[ -n "$(APP_DOMAIN)" ] && [ -n "$(CERT_ARN)" ] && [ -n "$(BEDROCK_MODEL_ID)" ] || \
	  { echo "set APP_DOMAIN, CERT_ARN and BEDROCK_MODEL_ID (see the Makefile)"; exit 1; }
	pnpm --filter @chatbot/web build
	scripts/lane.sh aws $(CDK) bootstrap -c target=aws
	scripts/lane.sh aws $(CDK) deploy --all $(APP_CONTEXT) $(CDK_ARGS) --require-approval broadening
	STAGE=$(STAGE) scripts/lane.sh aws scripts/aws-demo-user.sh

destroy-app-aws: ## Delete the app stack from AWS (keeps the data stack)
	@[ "$(STAGE)" != "prod" ] || { echo "refusing to destroy prod"; exit 1; }
	scripts/lane.sh aws $(CDK) destroy ChatbotApp-$(STAGE) $(APP_CONTEXT) --force

# ── Evals ────────────────────────────────────────────────────────────────────────
OLLAMA_MODEL ?= qwen3:30b
BEDROCK_MODEL_ID ?= us.amazon.nova-lite-v1:0
NUM_TASKS ?= 5

eval: ## Support scenarios with the scripted model (must score 100%; runs in CI)
	pnpm --filter @chatbot/evals eval

eval-ollama: ## Support scenarios with a local model (OLLAMA_MODEL=qwen3:30b)
	MODEL_PROVIDER=ollama OLLAMA_MODEL=$(OLLAMA_MODEL) pnpm --filter @chatbot/evals eval

eval-bedrock: ## Support scenarios with Bedrock in your AWS account (BEDROCK_MODEL_ID=...)
	scripts/lane.sh aws env MODEL_PROVIDER=bedrock BEDROCK_MODEL_ID=$(BEDROCK_MODEL_ID) \
	  pnpm --filter @chatbot/evals eval

tau2-setup: ## Install tau2-bench (needs uv), for eval-tau2 and the telecom agent in make up
	evals/tau2/setup.sh

eval-tau2: ## tau2-bench telecom tasks (AGENT_LLM=ollama_chat/qwen3:30b NUM_TASKS=5)
	NUM_TASKS=$(NUM_TASKS) evals/tau2/run.sh
