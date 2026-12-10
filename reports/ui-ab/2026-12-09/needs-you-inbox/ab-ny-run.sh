#!/usr/bin/env bash
# 收件箱 A/B 一键取证（父会话复核用；从仓根执行）。夹具 = 同目录 ab-fixture-ny.mjs，dev 启动器复用 reports/ui-ab/agent-panel-task-form/ab-dev.mjs。
# 用法：bash reports/ui-ab/2026-12-09/needs-you-inbox/ab-ny-run.sh <基线检出目录> <候选检出目录> <输出目录> [EXTRA_CHARACTERS=15]；NY_SCALE=2 出 2x 裁图（给看图模型用）
set -euo pipefail
BASE_ROOT="$1"; CAND_ROOT="$2"; OUT="$3"; export EXTRA_CHARACTERS="${4:-15}"
HERE="$(cd "$(dirname "$0")" && pwd)"; FIX_PORT=7981; BASE_PORT=7982; CAND_PORT=7983
WS="ws://127.0.0.1:${FIX_PORT}/ws/world-sync"; FIX_HTTP="http://127.0.0.1:${FIX_PORT}"
PIDS=()
cleanup(){ for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done; for p in "${PIDS[@]:-}"; do for _ in $(seq 1 50); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done; kill -9 "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
mkdir -p "$OUT"
node $HERE/ab-fixture-ny.mjs $FIX_PORT & PIDS+=($!)
node reports/ui-ab/agent-panel-task-form/ab-dev.mjs "$BASE_ROOT" $BASE_PORT "$WS" & PIDS+=($!)
node reports/ui-ab/agent-panel-task-form/ab-dev.mjs "$CAND_ROOT" $CAND_PORT "$WS" & PIDS+=($!)
for port in $FIX_PORT $BASE_PORT $CAND_PORT; do for _ in $(seq 1 240); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && break; sleep 1; done; done
sleep 2
NY_SCALE="${NY_SCALE:-1}" node $HERE/ab-ny-capture.mjs "$OUT" before "http://127.0.0.1:$BASE_PORT" "$FIX_HTTP" > "$OUT/before.log" 2>&1; echo "EXIT_before=$?"
NY_SCALE="${NY_SCALE:-1}" node $HERE/ab-ny-capture.mjs "$OUT" after "http://127.0.0.1:$CAND_PORT" "$FIX_HTTP" > "$OUT/after.log" 2>&1; echo "EXIT_after=$?"
