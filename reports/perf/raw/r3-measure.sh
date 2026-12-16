#!/usr/bin/env bash
# R3 测量作业：生产口径 gateway —— npm run build（backend+frontend 完整产物）后 node dist/stratix-gateway/index.js。
# 运行时写入落 /tmp/stratix-perf-m0（作业私有）；DATA_DIR/STRATIX_DATA_DIR 绝对路径硬校验。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
RAW=reports/perf/raw
PERF=/tmp/stratix-perf-m0
ENVDIR="$PERF/runtime-data"
mkdir -p "$ENVDIR/xdg-cache" "$ENVDIR/xdg-state" "$PERF/logs"
export DATA_DIR="$ENVDIR" STRATIX_DATA_DIR="$ENVDIR"
export XDG_CACHE_HOME="$ENVDIR/xdg-cache" XDG_STATE_HOME="$ENVDIR/xdg-state"
export STRATIX_LOG_DIR="$PERF/logs"
export PORT=7524 WS_PORT=7525

echo "[R3] $(date '+%F %T%z') npm run build 开始（build:backend=tsc+tsc-alias + build:frontend=vite build；CPU 密集，采样前串行完成）"
mise exec -- npm run build >"$RAW/logs/build-all.stdout.log" 2>&1
BUILD_RC=$?
echo "[R3] build rc=$BUILD_RC（日志尾部见下）"
tail -4 "$RAW/logs/build-all.stdout.log"
[ "$BUILD_RC" -eq 0 ] || exit 1
ls dist/stratix-gateway/index.js >/dev/null 2>&1 || { echo "[R3] dist/stratix-gateway/index.js 不存在，中止"; exit 1; }

echo "[R3] $(date '+%F %T%z') 生产启动：node dist/stratix-gateway/index.js"
setsid mise exec -- node dist/stratix-gateway/index.js >"$RAW/logs/gateway-prod.stdout.log" 2>&1 </dev/null &
GW_LAUNCH=$!
GW_PID=""
for i in $(seq 1 40); do
  sleep 1
  if curl -sf -m 1 http://127.0.0.1:7524/api/health >/dev/null 2>&1; then
    GW_PID="$(pgrep -f 'node dist/stratix-gateway/index.js' | head -n1)"
    [ -n "$GW_PID" ] && break
  fi
done
if [ -z "$GW_PID" ]; then
  echo "[R3] 生产 gateway 40s 未就绪，日志尾部："; grep -v 'mise WARN' "$RAW/logs/gateway-prod.stdout.log" | tail -8 || true
  kill -- -"$GW_LAUNCH" 2>/dev/null; exit 1
fi
echo "[R3] $(date '+%F %T%z') 就绪（GW_PID=$GW_PID），静置 20s"
sleep 20
echo "[R3] $(date '+%F %T%z') T0 采样"
bash "$RAW/snapshot.sh" R3-T0 "$GW_PID" | tee "$RAW/r3-t0.txt"
echo "[R3] $(date '+%F %T%z') T0 完成，进入 30s 等待段（T1 前）"
sleep 30
echo "[R3] $(date '+%F %T%z') T1 采样"
bash "$RAW/snapshot.sh" R3-T1 "$GW_PID" | tee "$RAW/r3-t1.txt"
echo "[R3] $(date '+%F %T%z') T1 完成，清理"
kill -- -"$GW_LAUNCH" 2>/dev/null
sleep 2
pkill -f 'node dist/stratix-gateway/index.js' 2>/dev/null
sleep 1
echo "[R3] $(date '+%F %T%z') 残留复核："
pgrep -af 'dist/stratix-gateway/index.js' | grep -v pgrep || echo "(zero leftovers)"
