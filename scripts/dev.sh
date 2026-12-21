#!/usr/bin/env bash
# Run the chatbot locally against the emulator: API, worker and web app, plus the τ²-bench
# telecom bridge when τ²-bench is installed (make tau2-setup).
# Expects the emulator lane environment (run it as `scripts/lane.sh emulator scripts/dev.sh`,
# or `make up`). Ctrl-C stops all three.
#
# Environment: MODEL_PROVIDER (scripted | ollama), OLLAMA_MODEL, API_PORT, WEB_PORT,
# TAU2_BRIDGE_PORT
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[ "${TARGET:-}" = "emulator" ] || { echo "run through scripts/lane.sh emulator" >&2; exit 1; }
export API_PORT="${API_PORT:-8080}" WEB_PORT="${WEB_PORT:-5173}"
export TAU2_BRIDGE_PORT="${TAU2_BRIDGE_PORT:-8091}"
tau2=""
[ -x evals/.cache/tau2-bench/.venv/bin/python ] && tau2=1

ports=("$API_PORT" "$WEB_PORT")
[ -n "$tau2" ] && ports+=("$TAU2_BRIDGE_PORT")
for port in "${ports[@]}"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use: is the chatbot already running in another terminal?" >&2
    echo "Stop it with Ctrl-C there, or pick other ports: API_PORT=8090 WEB_PORT=5183 make up" >&2
    exit 1
  fi
done

pnpm --silent --filter @chatbot/e2e-tests exec tsx seed-demo-users.ts

pids=()
# pnpm starts node as a child: stop each process tree, children first.
killtree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do killtree "$c"; done
  kill "$1" 2>/dev/null || true
}
cleanup() {
  trap - EXIT INT TERM
  for p in "${pids[@]}"; do killtree "$p"; done
}
trap cleanup EXIT INT TERM

if [ -n "$tau2" ]; then
  scripts/tau2-bridge.sh &
  pids+=($!)
  for _ in $(seq 90); do
    curl -sf "http://127.0.0.1:${TAU2_BRIDGE_PORT}/healthz" >/dev/null 2>&1 && break
    kill -0 "${pids[0]}" 2>/dev/null || { echo "the tau2 bridge failed to start" >&2; exit 1; }
    sleep 1
  done
  export TAU2_BRIDGE_URL="http://127.0.0.1:${TAU2_BRIDGE_PORT}"
fi

PORT="$API_PORT" COGNITO_PUBLIC_URL=/cognito/ pnpm --silent --filter @chatbot/api start &
pids+=($!)
pnpm --silent --filter @chatbot/worker start &
pids+=($!)
API_URL="http://127.0.0.1:${API_PORT}" COGNITO_PROXY_TARGET="$AWS_ENDPOINT_URL" \
  pnpm --silent --filter @chatbot/web exec vite --clearScreen false --logLevel warn --bypass-lock &
pids+=($!)
# (--bypass-lock: the port check above already stops a second copy on the same ports, and other
# ports must work, e.g. for the browser tests while `make up` runs.)

for _ in $(seq 60); do
  curl -sf "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null 2>&1 && break
  sleep 1
done
echo
echo "Chatbot is running: http://127.0.0.1:${WEB_PORT}  (model: ${MODEL_PROVIDER:-scripted}; Ctrl-C to stop)"
if [ -n "$tau2" ]; then
  echo "Agents: Kubernetes support desk, Telecom customer support (τ²-bench)"
else
  echo "Agents: Kubernetes support desk  (for the τ²-bench telecom agent: make tau2-setup, then restart)"
fi
# Stop everything as soon as one process exits.
while :; do
  for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null || { echo "a process exited; stopping" >&2; exit 1; }; done
  sleep 1
done
