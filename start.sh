#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

export PATH="/root/.local/bin:/usr/local/bin:${PATH}"

GG_PORT="${GG_PORT:-8080}"
GG_HTTP_PORT="${GG_HTTP_PORT:-8081}"
export GRAFTCODE_MCP_URL="${GRAFTCODE_MCP_URL:-http://127.0.0.1:${GG_PORT}/mcp}"
export PORT="${PORT:-${AGENT_UI_PORT:-10000}}"

if [ -z "${GC_PROJECT_KEY:-}" ]; then
  echo "ERROR: GC_PROJECT_KEY environment variable is not set." >&2
  exit 1
fi

GG_BIN="$(command -v gg || true)"
if [ -z "$GG_BIN" ] && [ -x "./gg" ]; then
  GG_BIN="./gg"
fi
if [ -z "$GG_BIN" ]; then
  echo "Graftcode Gateway (gg) not found; downloading Linux binary..."
  ARCH_RAW="$(uname -m)"
  case "$ARCH_RAW" in
    aarch64|arm64) GG_ARCH="arm64" ;;
    *) GG_ARCH="amd64" ;;
  esac
  TMP_DIR="$(mktemp -d)"
  curl -fsSL "https://github.com/grft-dev/graftcode-gateway/releases/latest/download/gg_linux_${GG_ARCH}.tar.gz" -o "${TMP_DIR}/gg.tar.gz"
  tar -xzf "${TMP_DIR}/gg.tar.gz" -C "${TMP_DIR}"
  FOUND_GG="$(find "${TMP_DIR}" -type f -name gg | head -n 1 || true)"
  if [ -z "$FOUND_GG" ]; then
    echo "ERROR: Could not locate gg binary inside archive." >&2
    rm -rf "${TMP_DIR}"
    exit 1
  fi
  mv "$FOUND_GG" ./gg
  chmod +x ./gg
  rm -rf "${TMP_DIR}"
  GG_BIN="./gg"
fi
if [ -z "$GG_BIN" ]; then
  echo "ERROR: Graftcode Gateway binary (gg) not found after install." >&2
  exit 1
fi

echo "Starting Graftcode Gateway on port ${GG_PORT} (HTTP ${GG_HTTP_PORT})..."
"$GG_BIN" \
  --runtime nodejs \
  --modules ./backend-ops \
  --projectKey "$GC_PROJECT_KEY" \
  --port "$GG_PORT" \
  --httpPort "$GG_HTTP_PORT" \
  --gatewayName ops-incident-mcp \
  --corsAllowedOrigins=* &
GG_PID=$!

cleanup() {
  if kill -0 "$GG_PID" 2>/dev/null; then
    kill "$GG_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Wait in background so Render detects the Node HTTP port immediately
(
  for _ in $(seq 1 180); do
    if curl -fsS "http://127.0.0.1:${GG_PORT}/status" >/dev/null 2>&1; then
      echo "Graftcode MCP ready at ${GRAFTCODE_MCP_URL}"
      exit 0
    fi
    if ! kill -0 "$GG_PID" 2>/dev/null; then
      echo "ERROR: Graftcode Gateway exited prematurely." >&2
      exit 1
    fi
    sleep 1
  done
  echo "WARNING: Graftcode Gateway still initializing after 180s." >&2
) &

echo "Starting OpsPulse UI on port ${PORT}..."
exec node ./agent-app/dist/server.js
