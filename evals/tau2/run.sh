#!/usr/bin/env bash
# Run the τ²-bench telecom domain (Sierra Research, MIT) against a model, unchanged.
#
# The agent troubleshoots a customer's phone (no service, mobile data, MMS) with tools over a
# simulated telecom back end, while an LLM plays the customer and acts on their device. Each
# task is scored 0 or 1 against the final database and device state.
#
#   AGENT_LLM=ollama_chat/qwen3:30b NUM_TASKS=5 evals/tau2/run.sh
#   scripts/lane.sh aws env AGENT_LLM=bedrock/us.amazon.nova-lite-v1:0 evals/tau2/run.sh
#
# Model names are LiteLLM names. USER_LLM defaults to AGENT_LLM.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CACHE="$ROOT/evals/.cache/tau2-bench"
AGENT_LLM="${AGENT_LLM:-ollama_chat/qwen3:30b}"
USER_LLM="${USER_LLM:-$AGENT_LLM}"
NUM_TASKS="${NUM_TASKS:-5}"
CONCURRENCY="${CONCURRENCY:-1}"
OUT="$ROOT/evals/reports/tau2-telecom-$(date -u +%Y%m%dT%H%M%SZ)"

"$ROOT/evals/tau2/setup.sh"
cd "$CACHE"

# macOS: Python 3.12.10+ skips .pth files with the "hidden" flag, and macOS can set that flag on
# files in the venv (for example in an iCloud-synced folder), which breaks the editable install
# ("No module named 'tau2'"). Put tau2's source on the path directly instead.
export PYTHONPATH="$CACHE/src${PYTHONPATH:+:$PYTHONPATH}"

# Thinking models on Ollama (qwen3, ...) can put a whole reply into reasoning and send an empty
# message, which tau2 rejects as an infrastructure error. Turn thinking off by default.
OLLAMA_ARGS='{"temperature":0,"think":false}'
case "$AGENT_LLM" in ollama*/*) AGENT_LLM_ARGS="${AGENT_LLM_ARGS:-$OLLAMA_ARGS}" ;; esac
case "$USER_LLM" in ollama*/*) USER_LLM_ARGS="${USER_LLM_ARGS:-$OLLAMA_ARGS}" ;; esac

args=(--domain telecom --agent-llm "$AGENT_LLM" --user-llm "$USER_LLM"
  --num-tasks "$NUM_TASKS" --num-trials 1 --max-concurrency "$CONCURRENCY" --save-to "$OUT")
[ -n "${AGENT_LLM_ARGS:-}" ] && args+=(--agent-llm-args "$AGENT_LLM_ARGS")
[ -n "${USER_LLM_ARGS:-}" ] && args+=(--user-llm-args "$USER_LLM_ARGS")

# LiteLLM calls Bedrock through boto3, which tau2 installs only with its voice extras.
with=()
case "$AGENT_LLM $USER_LLM" in *bedrock/*) with=(--with boto3) ;; esac

echo "tau2: telecom, $NUM_TASKS tasks, agent $AGENT_LLM, user $USER_LLM"
uv run --locked --no-sync ${with[@]+"${with[@]}"} tau2 run "${args[@]}"
python3 -I "$ROOT/evals/tau2/summarize.py" "$OUT" "$AGENT_LLM" "$USER_LLM"
