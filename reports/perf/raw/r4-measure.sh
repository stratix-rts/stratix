#!/usr/bin/env bash
# R4 测量作业：npm run dev:backend（nodemon --watch src → tsx src/stratix-gateway/index.ts）。
# tsx watch 语义由 nodemon 承担（仓库真实口径）；采样 nodemon 的 tsx 子进程，附带列出父进程链。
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

echo "[R4] $(date '+%F %T%z') npm run dev:backend（nodemon）启动"
setsid mise exec -- npm run dev:backend >"$RAW/logs/gateway-nodemon.stdout.log" 2>&1 </dev/null &
NB_LAUNCH=$!
GW_PID=""
for i in $(seq 1 60); do
  sleep 1
  if curl -sf -m 1 http://127.0.0.1:7524/api/health >/dev/null 2>&1; then
    # why 不用 'tsx src/stratix-gateway' 直接匹配：nodemon 父进程的 args（--exec tsx src/…）
    # 也包含该子串（R4 首轮实测：父被误当子，pid 1922 双重命中）。父按 .bin/nodemon，
    # 子按 .bin/tsx 或 tsx/dist/cli.mjs + 入口路径区分（comm 不可用：node 23 下均显示 MainThread）。
    GW_PID="$(pgrep -f '(\.bin/tsx|tsx/dist/cli\.mjs) src/stratix-gateway' | head -n1)"
    [ -n "$GW_PID" ] && break
  fi
done
if [ -z "$GW_PID" ]; then
  echo "[R4] 60s 未就绪，日志尾部："; grep -v 'mise WARN' "$RAW/logs/gateway-nodemon.stdout.log" | tail -8 || true
  kill -- -"$NB_LAUNCH" 2>/dev/null; exit 1
fi
NB_PID="$(pgrep -f 'node_modules/.bin/nodemon' | head -n1)"
[ -n "$NB_PID" ] || NB_PID="$(ps -o ppid= -p "$GW_PID" | tr -d ' ')"
echo "[R4] $(date '+%F %T%z') 就绪：NB_PID=$NB_PID GW_PID=$GW_PID（comm: $(cat /proc/$GW_PID/comm 2>/dev/null)），进程树："
ps -o pid,ppid,%cpu,rss,comm,args -p "$NB_LAUNCH" "$NB_PID" "$GW_PID" 2>/dev/null || true
sleep 20
echo "[R4] $(date '+%F %T%z') T0 采样（nodemon 父 + tsx 子）"
bash "$RAW/snapshot.sh" R4-T0 ${NB_PID:+"$NB_PID"} "$GW_PID" | tee "$RAW/r4-t0.txt"
echo "[R4] $(date '+%F %T%z') T0 完成，进入 30s 等待段（T1 前）"
sleep 30
echo "[R4] $(date '+%F %T%z') T1 采样"
bash "$RAW/snapshot.sh" R4-T1 ${NB_PID:+"$NB_PID"} "$GW_PID" | tee "$RAW/r4-t1.txt"
echo "[R4] $(date '+%F %T%z') T1 完成，清理"
kill -- -"$NB_LAUNCH" 2>/dev/null
sleep 3
pkill -f 'node_modules/.bin/nodemon' 2>/dev/null
pkill -f '(\.bin/tsx|tsx/dist/cli\.mjs) src/stratix-gateway' 2>/dev/null
sleep 2
echo "[R4] $(date '+%F %T%z') 残留复核："
pgrep -af 'nodemo[n]|\.[b]in/tsx|tsx/dist/cli\.[m]js src/stratix-gateway' || echo "(zero leftovers)"
