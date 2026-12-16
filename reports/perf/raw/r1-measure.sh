#!/usr/bin/env bash
# R1 测量作业：dev gateway（tsx 直跑，scripts/dev.mjs backend 同款命令）+ vite dev server。
# 沙箱按命令回收进程 ⇒ 启动→就绪→T0→30s→T1→清理必须在同一个作业内闭环。
# 运行时写入全部落在 /tmp/stratix-perf-m0（作业私有，进程回收即清）：
#   - DATA_DIR/STRATIX_DATA_DIR 必须绝对路径（runtime-paths.ts 硬校验）且必须出 reports/
#     （vite watch 根虽已排除 reports/，但把全部易变写入挪出仓库树最稳）；
#   - vite cacheDir 已由 vite.perf.config.ts 覆写到 /tmp（node_modules 只读）。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
RAW=reports/perf/raw
PERF=/tmp/stratix-perf-m0
ENVDIR="$PERF/runtime-data"
mkdir -p "$ENVDIR/xdg-cache" "$ENVDIR/xdg-state" "$PERF/vite-cache" "$PERF/logs"
export DATA_DIR="$ENVDIR" STRATIX_DATA_DIR="$ENVDIR"
export XDG_CACHE_HOME="$ENVDIR/xdg-cache" XDG_STATE_HOME="$ENVDIR/xdg-state"
export STRATIX_LOG_DIR="$PERF/logs"

echo "[R1] $(date '+%F %T%z') 启动 gateway(tsx) + vite dev（7524/7523/7525）"
setsid mise exec -- node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts >"$RAW/logs/gateway-dev.stdout.log" 2>&1 </dev/null &
GW_LAUNCH=$!
setsid mise exec -- node node_modules/vite/bin/vite.js --config reports/perf/raw/vite.perf.config.ts --host 127.0.0.1 --port 7523 --strictPort >"$RAW/logs/vite-dev.stdout.log" 2>&1 </dev/null &
VITE_LAUNCH=$!

GW_PID=""; VITE_PID=""
for i in $(seq 1 60); do
  sleep 1
  if curl -sf -m 1 http://127.0.0.1:7524/api/health >/dev/null 2>&1 && curl -sf -m 1 http://127.0.0.1:7523/ >/dev/null 2>&1; then
    GW_PID="$(pgrep -f 'node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts' | head -n1)"
    VITE_PID="$(pgrep -f 'node_modules/vite/bin/vite.js --config reports/perf/raw/vite.perf.config.ts' | head -n1)"
    [ -n "$GW_PID" ] && [ -n "$VITE_PID" ] && break
  fi
done
if [ -z "$GW_PID" ] || [ -z "$VITE_PID" ]; then
  echo "[R1] $(date '+%F %T%z') 就绪等待超时（60s）"
  echo "--- gateway log tail ---"; grep -v 'mise WARN' "$RAW/logs/gateway-dev.stdout.log" | tail -5 || true
  echo "--- vite log tail ---"; grep -v 'mise WARN' "$RAW/logs/vite-dev.stdout.log" | tail -5 || true
  kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" 2>/dev/null
  exit 1
fi
echo "[R1] $(date '+%F %T%z') 就绪：GW_PID=$GW_PID VITE_PID=$VITE_PID；预热（拉入口 HTML 触发编译）后静置 20s"
curl -s -m 5 http://127.0.0.1:7523/ >/dev/null
sleep 20
echo "[R1] $(date '+%F %T%z') T0 采样"
bash "$RAW/snapshot.sh" R1-T0 "$GW_PID" "$VITE_PID" | tee "$RAW/r1-t0.txt"
echo "[R1] $(date '+%F %T%z') T0 完成，进入 30s 等待段（T1 前）"
sleep 30
echo "[R1] $(date '+%F %T%z') T1 采样"
bash "$RAW/snapshot.sh" R1-T1 "$GW_PID" "$VITE_PID" | tee "$RAW/r1-t1.txt"
echo "[R1] $(date '+%F %T%z') T1 完成，清理"
kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" 2>/dev/null
sleep 2
pkill -f 'node_modules/tsx/dist/cli.mjs src/stratix-gateway' 2>/dev/null
pkill -f 'node_modules/vite/bin/vite.js --config reports/perf/raw/vite.perf.config.ts' 2>/dev/null
sleep 1
echo "[R1] $(date '+%F %T%z') 残留复核："
pgrep -af 'tsx/dist/cli.mjs|vite/bin/vite.js' | grep -v pgrep || echo "(zero leftovers)"
