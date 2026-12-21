#!/usr/bin/env bash
# Download τ²-bench (Sierra Research, MIT) at a pinned commit into evals/.cache (git-ignored)
# and install it with uv. Used by evals/tau2/run.sh and by the telecom agent's bridge.
set -euo pipefail

TAU2_REPO=https://github.com/sierra-research/tau2-bench
TAU2_SHA=9daa383b5fe51615248e320759c86a9e100ba5fa # pinned: results are comparable across runs

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CACHE="$ROOT/evals/.cache/tau2-bench"

command -v uv >/dev/null || { echo "tau2: needs uv (https://docs.astral.sh/uv/)" >&2; exit 1; }

if [ "$(git -C "$CACHE" rev-parse HEAD 2>/dev/null)" != "$TAU2_SHA" ]; then
  echo "tau2: fetching tau2-bench at ${TAU2_SHA:0:7}"
  mkdir -p "$CACHE"
  git -C "$CACHE" init -q
  git -C "$CACHE" fetch -q --depth 1 "$TAU2_REPO" "$TAU2_SHA"
  git -C "$CACHE" -c advice.detachedHead=false checkout -q FETCH_HEAD
fi
(cd "$CACHE" && uv sync --locked --quiet)
echo "tau2: ready in $CACHE"
