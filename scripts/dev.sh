#!/usr/bin/env bash
# Run the chatbot locally against the emulator: API, worker and web app.
# Expects the emulator lane environment (run it as `scripts/lane.sh emulator scripts/dev.sh`,
# or `make up`). Ctrl-C stops all three.
#
# Environment: MODEL_PROVIDER (scripted | ollama), OLLAMA_MODEL, API_PORT, WEB_PORT
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[ "${TARGET:-}" = "emulator" ] || { echo "run through scripts/lane.sh emulator" >&2; exit 1; }
export API_PORT="${API_PORT:-8080}" WEB_PORT="${WEB_PORT:-5173}"

for port in "$API_PORT" "$WEB_PORT"; do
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

PORT="$API_PORT" COGNITO_PUBLIC_URL=/cognito/ pnpm --silent --filter @chatbot/api start &
pids+=($!)
pnpm --silent --filter @chatbot/worker start &
pids+=($!)
API_URL="http://127.0.0.1:${API_PORT}" COGNITO_PROXY_TARGET="$AWS_ENDPOINT_URL" \
  pnpm --silent --filter @chatbot/web exec vite --clearScreen false --logLevel warn &
pids+=($!)

for _ in $(seq 60); do
  curl -sf "http://127.0.0.1:${WEB_PORT}/healthz" >/dev/null 2>&1 && break
  sleep 1
done
echo
echo "Chatbot is running: http://127.0.0.1:${WEB_PORT}  (model: ${MODEL_PROVIDER:-scripted}; Ctrl-C to stop)"
# Stop everything as soon as one of the three exits.
while :; do
  for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null || { echo "a process exited; stopping" >&2; exit 1; }; done
  sleep 1
done
