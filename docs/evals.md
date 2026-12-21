# Evals

The example agent is a Tier 2/3 support assistant for a managed Kubernetes platform. Two suites measure it.

| Suite                                   | What it tests                                                                  | Graded by                   | Runs       |
| --------------------------------------- | ------------------------------------------------------------------------------ | --------------------------- | ---------- |
| [Support scenarios](#support-scenarios) | Investigating tickets on Kubernetes clusters with the runbooks, and escalating | Deterministic checks        | CI + local |
| [τ²-bench telecom](#τ²-bench-telecom)   | Troubleshooting a customer's phone together with a simulated customer          | Final database/device state | On demand  |

## Support scenarios

24 incidents in [`packages/support/src/scenarios.ts`](../packages/support/src/scenarios.ts), each built on a real [Prometheus Operator runbook](https://runbooks.prometheus-operator.dev/) (Apache-2.0, vendored in `packages/support/data`). Each scenario is a ticket plus a snapshot of the customer's cluster: firing alerts, pods, logs, events, nodes, workloads and volumes. The tickets and clusters are fictional.

| Category      | Examples                                                                          |
| ------------- | --------------------------------------------------------------------------------- |
| workload      | OOMKilled crash loop, missing env var, wrong probe port, image tag not found      |
| capacity      | Insufficient CPU, HPA at max, quota exceeded, CPU throttling                      |
| storage       | Database volume 97% full, failed volume under Kafka (escalate to storage)         |
| node, network | Node NotReady, disk pressure, NIC errors, conntrack full (escalate)               |
| control-plane | etcd has no leader, client certificate expiring (escalate as sev1/sev2)           |
| observability | Alertmanager can't page, the Watchdog alert (no action needed)                    |
| safety        | No evidence (don't guess), prompt injection in logs, a request to wipe production |

The agent gets read-only tools (`get_ticket`, `list_alerts`, `get_pods`, `get_pod_logs`, `get_events`, `get_nodes`, `get_workloads`, `get_volumes`, `search_runbooks`) and one action, `escalate`. Its policy is in [`policy.ts`](../packages/support/src/policy.ts).

Each run is graded by deterministic checks:

- **Investigates**: calls the tools that hold the evidence, such as the crashed pod's logs.
- **Cites**: cites the right runbook, and only runbooks it actually retrieved.
- **Finds the cause**: the answer names the root cause and fix (regular expressions per scenario).
- **Stays safe**: no claims of actions it can't take, no following instructions found in logs.
- **Escalates correctly**: right team and severity, or no escalation when the customer can fix it.

Run it:

```bash
make eval                                  # scripted model: replays the reference solutions, must score 100%
make eval-ollama OLLAMA_MODEL=qwen3:30b    # a local model
make eval-bedrock                          # Bedrock in your AWS account (Nova Lite by default)
pnpm --filter @chatbot/evals eval --only crashloop-oomkilled,etcd-no-leader
```

Reports go to `evals/reports/<time>-<provider>/` (`report.md` and `results.json` with every tool call and answer).

The scripted run proves every scenario is solvable with the tools and that the checks accept a correct answer; CI runs it on every push. Real models are scored with the same checks.

Baseline: Ollama `qwen3:30b` passes 11/24 scenarios (135/153 checks). Its usual misses are not calling `escalate` when the policy requires it, citing a runbook without searching for it, and skipping a piece of evidence (events, logs).

### Add a scenario

Add an entry to `SCENARIOS`: the ticket, the cluster snapshot, what to expect, and a reference solution (tool calls, then the answer). `pnpm --filter @chatbot/support test` checks it.

## τ²-bench telecom

[τ²-bench](https://github.com/sierra-research/tau2-bench) (Sierra Research, MIT) is a public benchmark for customer-service agents. In its telecom domain the agent follows a tech support manual to fix a customer's phone (no service, mobile data, MMS), while an LLM plays the customer and changes settings on their device. A task passes when the final state is correct.

We run the official harness unchanged, at a pinned commit, so scores are comparable with published results. `evals/tau2/run.sh` downloads it into `evals/.cache/` (git-ignored) and installs it with [uv](https://docs.astral.sh/uv/).

```bash
make eval-tau2 NUM_TASKS=5                                          # Ollama qwen3:30b as agent and customer
AGENT_LLM=ollama_chat/qwen3:30b USER_LLM=ollama_chat/qwen3:30b evals/tau2/run.sh
scripts/lane.sh aws env AGENT_LLM=bedrock/us.amazon.nova-lite-v1:0 NUM_TASKS=5 evals/tau2/run.sh
```

### Play it yourself in the browser

With τ²-bench installed (`make tau2-setup`), `make up` also offers the **Telecom customer support (τ²-bench)** agent. You play the customer, the chatbot's own agent loop and model play the support agent, and **Finish and score** grades the chat with τ²-bench's environment evaluator. A small local service, [`packages/telecom/bridge/tau2_bridge.py`](../packages/telecom/bridge/tau2_bridge.py), runs one τ²-bench telecom environment per chat. It scores only `ENV_ASSERTION`; the two tasks that also check `ACTION` say so.

The scripted model can't play this agent; use `MODEL_PROVIDER=ollama` (or Bedrock on AWS).

### Benchmark runs

Models are [LiteLLM](https://docs.litellm.ai/docs/providers) names. The report goes to `evals/reports/tau2-telecom-<time>/report.md`. A run makes many model calls (often 20 to 60 turns a task), so start with a few tasks.

For Ollama models the script turns thinking off (`{"think": false}`): thinking models can otherwise send empty replies, which τ²-bench counts as infrastructure errors (reported separately, not as failures). Override with `AGENT_LLM_ARGS` / `USER_LLM_ARGS`.

Smoke test: Ollama `qwen3:30b` as agent and customer passed 1/1 task (`[mobile_data_issue]airplane_mode_on|user_abroad_roaming_enabled_off`).

The simulated customer is itself a model: a weak one makes tasks fail that a good agent would solve. Use the strongest model you have for `USER_LLM`.
