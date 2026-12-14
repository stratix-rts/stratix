#!/usr/bin/env bash
# 窄屏左栏高度约束复测 · 一键取证（mission_1796754020384_1）：
# 基线（/tmp/nr-base，HEAD 快照）+ 候选（本 worktree）各起一个 vite dev（7746 / 7745），
# 都代理同一台共享 service（7724）—— 真实数据。两侧各跑一轮 nr-capture.mjs。
# 用法：nr-run.sh <基线检出目录> <候选检出目录> <原图输出目录>
set -euo pipefail
BASE_ROOT="$1"
CAND_ROOT="$2"
OUT="$3"
HERE="$(cd "$(dirname "$0")" && pwd)"
BASE_PORT="${BASE_PORT:-7746}"
CAND_PORT="${CAND_PORT:-7745}"
WS_URL="${WS_URL:-ws://127.0.0.1:7724/ws/world-sync}"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]:-}"; do
    for _ in $(seq 1 50); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -9 "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT

node "$HERE/nr-dev.mjs" "$BASE_ROOT" "$BASE_PORT" "$WS_URL" &
PIDS+=($!)
node "$HERE/nr-dev.mjs" "$CAND_ROOT" "$CAND_PORT" "$WS_URL" &
PIDS+=($!)

for port in "$BASE_PORT" "$CAND_PORT"; do
  ready=0
  for _ in $(seq 1 240); do
    if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
      ready=1
      break
    fi
    sleep 1
  done
  if [ "$ready" -ne 1 ]; then
    echo "port ${port} not ready" >&2
    exit 1
  fi
done
sleep 2

mkdir -p "$OUT"
set +e
node "$HERE/nr-capture.mjs" "$OUT" before "http://127.0.0.1:${BASE_PORT}" >"$OUT/before.log" 2>&1
echo "EXIT_before=$?"
node "$HERE/nr-capture.mjs" "$OUT" after "http://127.0.0.1:${CAND_PORT}" >"$OUT/after.log" 2>&1
echo "EXIT_after=$?"
cat "$OUT/before.log" "$OUT/after.log"
