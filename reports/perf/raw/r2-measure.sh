#!/usr/bin/env bash
# R2 测量作业：electron 客户端（连 dev server，scripts/dev.mjs --electron 同构）。
# electron npm 包在只读 node_modules 里缺二进制（postinstall 未完成）⇒
# 用官方 release zip 解到 /tmp 后以 ELECTRON_OVERRIDE_DIST_PATH 注入包内启动器
# （index.js 原生支持该变量，与 dist/path.txt 同路径语义）——零仓库写入。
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
export ELECTRON_OZONE_PLATFORM_HINT=auto

echo "[R2] $(date '+%F %T%z') 启动 gateway + vite（electron 连同栈 dev server）"
setsid mise exec -- node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts >"$RAW/logs/gateway-r2.stdout.log" 2>&1 </dev/null &
GW_LAUNCH=$!
setsid mise exec -- node node_modules/vite/bin/vite.js --config reports/perf/raw/vite.perf.config.ts --host 127.0.0.1 --port 7523 --strictPort >"$RAW/logs/vite-r2.stdout.log" 2>&1 </dev/null &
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
  echo "[R2] 栈未就绪，中止"; kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" 2>/dev/null; exit 1
fi
echo "[R2] $(date '+%F %T%z') 栈就绪（GW=$GW_PID VITE=$VITE_PID）"
if [ ! -x "$PERF/electron-dist/electron" ]; then
  echo "[R2] $(date '+%F %T%z') 下载 electron v33.4.11 官方二进制到 /tmp（网络单线程，非 CPU 密集）"
  curl -sL --retry 2 -o "$PERF/electron.zip" https://github.com/electron/electron/releases/download/v33.4.11/electron-v33.4.11-linux-x64.zip
  unzip -q -o "$PERF/electron.zip" -d "$PERF/electron-dist"
  rm -f "$PERF/electron.zip"
fi
[ -x "$PERF/electron-dist/electron" ] || { echo "[R2] electron 二进制仍不可执行，中止"; kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" 2>/dev/null; exit 1; }
chmod +x "$PERF/electron-dist/electron" 2>/dev/null
export ELECTRON_OVERRIDE_DIST_PATH="$PERF/electron-dist"

echo "[R2] $(date '+%F %T%z') electron 主包构建（build:electron，CPU 密集，采样前串行完成）"
mise exec -- npm run build:electron >>"$RAW/logs/build-electron.stdout.log" 2>&1
BUILD_RC=$?
echo "[R2] build:electron rc=$BUILD_RC"
if [ "$BUILD_RC" -ne 0 ]; then kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" 2>/dev/null; exit 1; fi

echo "[R2] $(date '+%F %T%z') 启动 electron（与 dev.mjs 同参：. --config electron.config.json --remote-debugging-port=9222）"
export STRATIX_DEV_SERVER_URL=http://127.0.0.1:7523/
setsid "$PERF/electron-dist/electron" . --config electron.config.json --remote-debugging-port=9222 \
  --user-data-dir="$PERF/electron-userdata" >"$RAW/logs/electron-r2.stdout.log" 2>&1 </dev/null &
EL_LAUNCH=$!
EL_PID=""
for i in $(seq 1 45); do
  sleep 1
  if curl -sf -m 1 http://127.0.0.1:9222/json/list 2>/dev/null | grep -q webSocketDebuggerUrl; then
    EL_PID="$(pgrep -f 'remote-debugging-port=9222' | head -n1)"
    [ -n "$EL_PID" ] && break
  fi
done
if [ -z "$EL_PID" ]; then
  echo "[R2] electron 45s 未就绪，日志尾部："; grep -v 'mise WARN' "$RAW/logs/electron-r2.stdout.log" | tail -10 || true
  kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" -"$EL_LAUNCH" 2>/dev/null; exit 1
fi
echo "[R2] $(date '+%F %T%z') electron 就绪（EL_PID=$EL_PID），窗口加载预热 15s"
sleep 15
echo "[R2] $(date '+%F %T%z') T0 采样（electron 主进程 / gateway / vite）"
bash "$RAW/snapshot.sh" R2-T0 "$EL_PID" "$GW_PID" "$VITE_PID" | tee "$RAW/r2-t0.txt"
echo "--- electron 渲染子进程（--ppid EL_PID）---" >>"$RAW/r2-t0.txt"
ps -o pid,ppid,%cpu,rss,comm --ppid "$EL_PID" >>"$RAW/r2-t0.txt" 2>&1
echo "[R2] $(date '+%F %T%z') T0 完成，进入 30s 等待段（T1 前）"
sleep 30
echo "[R2] $(date '+%F %T%z') T1 采样"
bash "$RAW/snapshot.sh" R2-T1 "$EL_PID" "$GW_PID" "$VITE_PID" | tee "$RAW/r2-t1.txt"
echo "--- electron 渲染子进程（--ppid EL_PID）---" >>"$RAW/r2-t1.txt"
ps -o pid,ppid,%cpu,rss,comm --ppid "$EL_PID" >>"$RAW/r2-t1.txt" 2>&1
echo "[R2] $(date '+%F %T%z') T1 完成，清理"
kill -- -"$GW_LAUNCH" -"$VITE_LAUNCH" -"$EL_LAUNCH" 2>/dev/null
sleep 2
pkill -f 'node_modules/tsx/dist/cli.mjs src/stratix-gateway' 2>/dev/null
pkill -f 'node_modules/vite/bin/vite.js --config reports/perf/raw/vite.perf.config.ts' 2>/dev/null
pkill -f 'remote-debugging-port=9222' 2>/dev/null
sleep 1
echo "[R2] $(date '+%F %T%z') 残留复核："
pgrep -af 'tsx/dist/cli.mjs|vite/bin/vite.js|remote-debugging-port=9222' | grep -v pgrep || echo "(zero leftovers)"
