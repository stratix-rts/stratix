#!/usr/bin/env bash
# R2 诊断 v2（完全自包含）：/tmp 跨 bash 调用会被清空 ⇒ 目录与 electron 二进制必须在作业内重建。
# 目标：观察 electron 起后 60s 内 CDP /json/list 何时出现 page、进程是否中途退出、日志真实错误。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
PERF=/tmp/stratix-perf-m0
mkdir -p "$PERF/runtime-data/xdg-cache" "$PERF/runtime-data/xdg-state" "$PERF/logs"
export DATA_DIR="$PERF/runtime-data" STRATIX_DATA_DIR="$PERF/runtime-data"
export XDG_CACHE_HOME="$PERF/runtime-data/xdg-cache" XDG_STATE_HOME="$PERF/runtime-data/xdg-state"
export STRATIX_LOG_DIR="$PERF/logs"
export ELECTRON_OZONE_PLATFORM_HINT=auto
export STRATIX_DEV_SERVER_URL=http://127.0.0.1:7523/

if [ ! -x "$PERF/electron-dist/electron" ]; then
  echo "[diag] 下载 electron v33.4.11 ..."
  curl -sL --retry 2 -o "$PERF/electron.zip" https://github.com/electron/electron/releases/download/v33.4.11/electron-v33.4.11-linux-x64.zip
  unzip -q -o "$PERF/electron.zip" -d "$PERF/electron-dist" && rm -f "$PERF/electron.zip"
fi
chmod +x "$PERF/electron-dist/electron" 2>/dev/null
[ -x "$PERF/electron-dist/electron" ] || { echo "[diag] electron 二进制缺失，中止"; exit 1; }
export ELECTRON_OVERRIDE_DIST_PATH="$PERF/electron-dist"

setsid "$PERF/electron-dist/electron" . --config electron.config.json --remote-debugging-port=9222 \
  --user-data-dir="$PERF/electron-userdata" >"$PERF/logs/electron-diag.stdout.log" 2>&1 </dev/null &
EL_LAUNCH=$!
sleep 8
for i in $(seq 1 12); do
  echo "=== t=$((8+(i-1)*5))s $(date '+%T') ==="
  if pgrep -f 'remote-debugging-port=9222' >/dev/null 2>&1; then
    echo "[alive] pid: $(pgrep -f 'remote-debugging-port=9222' | tr '\n' ' ')"
    EL1="$(pgrep -f 'remote-debugging-port=9222' | head -n1)"
    ps -o pid,ppid,rss,comm --ppid "$EL1" 2>/dev/null | head -8
  else
    echo "[DEAD] 进程已退出（launch pid=$EL_LAUNCH）"
  fi
  if curl -s -m 2 http://127.0.0.1:9222/json/list -o "$PERF/logs/cdp-$i.json" 2>/dev/null; then
    echo "cdp: $(head -c 500 "$PERF/logs/cdp-$i.json" | tr '\n' ' ')"
  else
    echo "cdp: <no response>"
  fi
  sleep 5
done
echo "=== 60s 末存活数：$(pgrep -cf 'remote-debugging-port=9222' 2>/dev/null || echo 0) ==="
pkill -f 'remote-debugging-port=9222' 2>/dev/null
echo "=== electron 日志（滤掉 agent-detector/dconf/Fontconfig/Gtk 噪音）==="
grep -viE "agent-detector|dconf|Fontconfig|Gtk-WARNING" "$PERF/logs/electron-diag.stdout.log" | head -40
echo "=== 日志尾部原始 10 行 ==="
tail -10 "$PERF/logs/electron-diag.stdout.log"
