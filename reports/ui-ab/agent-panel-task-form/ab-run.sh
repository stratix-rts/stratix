#!/usr/bin/env bash
# Agent 面板 A/B · 派任务表单滚入 一键取证：起夹具 + 两版 vite dev → 两侧各截一轮 → 收场（trap 按 PID 杀掉三个服务）。
# 用法：ab-run.sh <基线检出目录> <候选检出目录> <原图输出目录>
#   例：ab-run.sh /tmp/tf-base "$PWD" /tmp/tf-capture
# 前置：基线 = `git archive origin/master | tar -x -C /tmp/tf-base` 并把 node_modules 软链到检出的那一份。
# 环境：SIDE=after 只跑候选侧的取证（施工中途量阶段用）；SIDE 缺省 = 两侧。三个服务照常都起。
set -euo pipefail
BASE_ROOT="$1"
CAND_ROOT="$2"
OUT="$3"
HERE="$(cd "$(dirname "$0")" && pwd)"
FIX_PORT="${FIX_PORT:-7881}"
BASE_PORT="${BASE_PORT:-7882}"
CAND_PORT="${CAND_PORT:-7883}"
WS="ws://127.0.0.1:${FIX_PORT}/ws/world-sync"
FIX_HTTP="http://127.0.0.1:${FIX_PORT}"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  # vite 的 SIGTERM 收尾（server.close）可能拖住：等 5 秒仍在就强杀，再等子进程全部退出 —— 回合结束时不许留下在跑的服务。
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

node "$HERE/ab-fixture.mjs" "$FIX_PORT" &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$BASE_ROOT" "$BASE_PORT" "$WS" &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$CAND_ROOT" "$CAND_PORT" "$WS" &
PIDS+=($!)
PORTS=("$FIX_PORT" "$BASE_PORT" "$CAND_PORT")

# 等端口都能连上（vite 首次启动要预打包依赖，给足 240 秒）。
for port in "${PORTS[@]}"; do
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
if [ "${SIDE:-both}" = "after" ]; then
  node "$HERE/ab-capture.mjs" "$OUT" after "http://127.0.0.1:${CAND_PORT}" "$FIX_HTTP" >"$OUT/after.log" 2>&1
  echo "EXIT_after=$?"
  exit 0
fi
node "$HERE/ab-capture.mjs" "$OUT" before "http://127.0.0.1:${BASE_PORT}" "$FIX_HTTP" >"$OUT/before.log" 2>&1
echo "EXIT_before=$?"
node "$HERE/ab-capture.mjs" "$OUT" after "http://127.0.0.1:${CAND_PORT}" "$FIX_HTTP" >"$OUT/after.log" 2>&1
echo "EXIT_after=$?"
