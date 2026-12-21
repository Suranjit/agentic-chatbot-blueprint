#!/usr/bin/env bash
# Start the τ²-bench telecom bridge on 127.0.0.1 (TAU2_BRIDGE_PORT, default 8091).
# Needs `make tau2-setup` first.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="$ROOT/evals/.cache/tau2-bench"
[ -x "$CACHE/.venv/bin/python" ] || { echo "tau2 is not installed: run make tau2-setup" >&2; exit 1; }
cd "$CACHE"
# tau2 logs a lot at DEBUG level; keep the bridge's own output.
export LOGURU_LEVEL="${LOGURU_LEVEL:-WARNING}"
# Import tau2 from source (see the note in evals/tau2/run.sh about macOS and .pth files).
exec env TAU2_SRC="$CACHE/src" .venv/bin/python -I "$ROOT/packages/telecom/bridge/tau2_bridge.py"
