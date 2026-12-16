#!/usr/bin/env bash
# M1 补充格：用 --inspect（SPEC 指定的堆读数口径）对照 /proc/<pid>/smaps_rollup 的 Rss/Pss。
# 用法：inspect-cell.sh <tag> <cwd> <inspect-port> <port> <cmd>
set -u
TAG="$1"; CWD="$2"; IPORT="$3"; PORT="$4"; CMD="$5"
W=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797384140042_27/worktree
OUT=/tmp/m1/out; RUN=/tmp/m1/run
mkdir -p "$OUT" "$RUN"; cd "$CWD"
export PORT="$PORT" WS_PORT=$((PORT+1)) BIND_ADDRESS=127.0.0.1
export DATA_DIR="$RUN/data-$TAG" STRATIX_DATA_DIR="$RUN/data-$TAG" STRATIX_LOG_DIR="$RUN/logs-$TAG"
export XDG_CACHE_HOME="$RUN/xdg-cache" XDG_STATE_HOME="$RUN/xdg-state" XDG_CONFIG_HOME="$RUN/xdg-config"
export PROBE_OUT="$RUN/probe-$TAG" PGID_FILE="$RUN/pgid-$TAG"
export NODE_OPTIONS="--require /tmp/m1/probe.cjs --inspect=127.0.0.1:$IPORT"
mkdir -p "$DATA_DIR" "$STRATIX_LOG_DIR"
LOG="$OUT/$TAG.log"; : > "$LOG"
{ echo "===== cell=$TAG (with --inspect) ====="; echo "cmd: $CMD"; echo "inspect: 127.0.0.1:$IPORT"; echo "NODE_OPTIONS=$NODE_OPTIONS"; } >>"$LOG"
rm -f "$PGID_FILE"
setsid /tmp/m1/launch.sh >>"$LOG" 2>&1 </dev/null &
for i in $(seq 1 20); do [ -s "$PGID_FILE" ] && break; sleep 0.5; done
PGID="$(cat "$PGID_FILE" | tr -d ' ')"
READY=0
for i in $(seq 1 90); do
  sleep 1
  curl -sf -m 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && { READY=1; break; }
done
echo "ready=$READY after ${i}s pgid=$PGID" >>"$LOG"
[ "$READY" = "1" ] || { kill -- -"$PGID" 2>/dev/null; exit 1; }
sleep 45
PID="$(ps -eo pid=,ppid= | awk -v g="$PGID" '$2==g {print $1}' | head -1)"
[ -z "$PID" ] && PID="$(pgrep -f "dist/stratix-gateway/index.js" | head -1)"
echo "--- inspector Runtime.getHeapUsage (pid=$PID) ---" >>"$LOG"
WSURL="$(curl -sf -m 5 "http://127.0.0.1:$IPORT/json/list" | python3 -c "import sys,json; d=json.load(sys.stdin); print(next((t['webSocketDebuggerUrl'] for t in d if t.get('type')=='node'),''))" 2>/dev/null)"
echo "ws=$WSURL" >>"$LOG"
if [ -n "$WSURL" ]; then
  node -e "
const url = process.argv[1];
const ws = new WebSocket(url);
ws.onopen = () => ws.send(JSON.stringify({id:1, method:'Runtime.getHeapUsage'}));
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { console.log(JSON.stringify(m.result)); ws.close(); } };
ws.onerror = (e) => { console.error('ws error'); process.exit(2); };
setTimeout(()=>{ console.error('timeout'); process.exit(3); }, 15000);
" "$WSURL" >>"$LOG" 2>&1
fi
echo "--- /proc/$PID/status + smaps_rollup ---" >>"$LOG"
grep -E '^(VmRSS|VmHWM|VmSize|Threads):' "/proc/$PID/status" >>"$LOG" 2>&1
grep -E '^(Rss|Pss|Pss_Anon|Pss_File|Private_Clean|Private_Dirty|Shared_Clean|Anonymous):' "/proc/$PID/smaps_rollup" >>"$LOG" 2>&1
echo "--- probe last sample ---" >>"$LOG"
for f in "$RUN"/probe-$TAG.*.jsonl; do
  python3 -c "
import json,sys
rs=[json.loads(l) for l in open('$f')]
r=max(rs,key=lambda x:(x['modulesCompiled'],x['rss']))
print(json.dumps({k:r[k] for k in ('pid','label','rss','heapTotal','heapUsed','external','arrayBuffers','modulesCompiled','compiledBytes')}, ensure_ascii=False))
" >>"$LOG" 2>&1
done
kill -- -"$PGID" 2>/dev/null; sleep 3; kill -KILL -- -"$PGID" 2>/dev/null; sleep 1
echo "--- residual (PGID $PGID) ---" >>"$LOG"
ps -eo pid=,pgid=,args= | awk -v g="$PGID" '$2==g' >>"$LOG" 2>&1
echo "(empty above = zero leftovers)" >>"$LOG"
echo "cell=$TAG done"
