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

TAU2_REPO=https://github.com/sierra-research/tau2-bench
TAU2_SHA=9daa383b5fe51615248e320759c86a9e100ba5fa # pinned: results are comparable across runs

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CACHE="$ROOT/evals/.cache/tau2-bench"
AGENT_LLM="${AGENT_LLM:-ollama_chat/qwen3:30b}"
USER_LLM="${USER_LLM:-$AGENT_LLM}"
NUM_TASKS="${NUM_TASKS:-5}"
CONCURRENCY="${CONCURRENCY:-1}"
OUT="$ROOT/evals/reports/tau2-telecom-$(date -u +%Y%m%dT%H%M%SZ)"

command -v uv >/dev/null || { echo "tau2: needs uv (https://docs.astral.sh/uv/)" >&2; exit 1; }

if [ "$(git -C "$CACHE" rev-parse HEAD 2>/dev/null)" != "$TAU2_SHA" ]; then
  echo "tau2: fetching tau2-bench at ${TAU2_SHA:0:7}"
  mkdir -p "$CACHE"
  git -C "$CACHE" init -q
  git -C "$CACHE" fetch -q --depth 1 "$TAU2_REPO" "$TAU2_SHA"
  git -C "$CACHE" -c advice.detachedHead=false checkout -q FETCH_HEAD
fi

cd "$CACHE"
uv sync --locked --quiet
# macOS: Python 3.12.10+ skips .pth files with the "hidden" flag, which breaks the editable
# install of tau2 ("No module named 'tau2'"). Clear the flag.
if [ "$(uname)" = Darwin ]; then chflags nohidden .venv/lib/python*/site-packages/*.pth; fi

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
