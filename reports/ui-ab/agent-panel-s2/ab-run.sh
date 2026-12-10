#!/usr/bin/env bash
# Agent 面板 A/B · S2 一键取证：起夹具 + 两版 vite dev → 两侧各截一轮 → 收场（trap 杀掉三个服务）。
# 用法：ab-run.sh <基线检出目录> <候选检出目录> <原图输出目录>
#   例：ab-run.sh /tmp/m34s2-base "$PWD" /tmp/m34s2-capture
# 前置：基线 = `git archive origin/master | tar -x -C /tmp/m34s2-base` 并把 node_modules 软链到检出的那一份。
set -euo pipefail
BASE_ROOT="$1"
CAND_ROOT="$2"
OUT="$3"
HERE="$(cd "$(dirname "$0")" && pwd)"
FIX_PORT="${FIX_PORT:-7871}"
BASE_PORT="${BASE_PORT:-7872}"
CAND_PORT="${CAND_PORT:-7873}"
WS="ws://127.0.0.1:${FIX_PORT}/ws/world-sync"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT

node "$HERE/ab-fixture.mjs" "$FIX_PORT" &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$BASE_ROOT" "$BASE_PORT" "$WS" &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$CAND_ROOT" "$CAND_PORT" "$WS" &
PIDS+=($!)

# 等三个端口都能连上（vite 首次启动要预打包依赖，给足 240 秒）。
for port in "$FIX_PORT" "$BASE_PORT" "$CAND_PORT"; do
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
node "$HERE/ab-capture.mjs" "$OUT" before "http://127.0.0.1:${BASE_PORT}" >"$OUT/before.log" 2>&1
echo "EXIT_before=$?"
node "$HERE/ab-capture.mjs" "$OUT" after "http://127.0.0.1:${CAND_PORT}" >"$OUT/after.log" 2>&1
echo "EXIT_after=$?"
set -e
