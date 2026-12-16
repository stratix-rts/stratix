#!/usr/bin/env bash
# M2 测量作业（可复跑）：一个口径 = 一个自包含后台作业。
# 口径与 M1（reports/perf/raw/m1-20261216/scripts/measure.sh）**逐条对齐**：
#   就绪探测 → 静置 settle_s → T0 采样 → （可选长驻采样）→ 按 PGID 回收 → 零残留复核。
# 差异仅两处（均为 M2 必需）：
#   ① OUT/RUN 从 /tmp/m1 换到 /tmp/m2（不与 M1 的归档目录互相覆盖）；
#   ② 默认 worktree 指向本单工作区（M1 的硬编码路径在别的 worktree 上不存在）。
# 用法：measure.sh <tag> <settle_s> <long_secs> <command...>
#   tag         格名
#   settle_s    就绪后静置秒数（采样前）
#   long_secs   >0 时进入长驻采样（每 30s 一次，共 long_secs 秒）
#   command     被测启动命令（bash -c 执行，cwd = MEASURE_CWD 或本单工作区）
# 运行时写入全部落在 /tmp/m2（绝对路径）；进程组自回收；结束复核零残留。
set -u

TAG="$1"; shift
SETTLE="$1"; shift
LONGS="$1"; shift
CMD_STR="$*"
export CMD_STR

W=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797394747202_12/worktree
OUT=/tmp/m2/out
RUN=/tmp/m2/run
mkdir -p "$OUT" "$RUN"
cd "${MEASURE_CWD:-$W}"

export PORT=${MEASURE_PORT:-7544} WS_PORT=${MEASURE_WS_PORT:-7545} BIND_ADDRESS=127.0.0.1
export DATA_DIR="$RUN/data-$TAG" STRATIX_DATA_DIR="$RUN/data-$TAG"
export STRATIX_LOG_DIR="$RUN/logs-$TAG"
export XDG_CACHE_HOME="$RUN/xdg-cache" XDG_STATE_HOME="$RUN/xdg-state" XDG_CONFIG_HOME="$RUN/xdg-config"
mkdir -p "$DATA_DIR" "$STRATIX_LOG_DIR" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME"
export PROBE_OUT="$RUN/probe-$TAG"
export PGID_FILE="$RUN/pgid-$TAG"

LOG="$OUT/$TAG.log"
: > "$LOG"
{
  echo "===== cell=$TAG ====="
  echo "started_at: $(date -Is)"
  echo "cmd: $CMD_STR"
  echo "node: $(node -v)  cwd: $PWD"
  echo "NODE_OPTIONS=${NODE_OPTIONS:-<unset>}"
} >>"$LOG"

rm -f "$PGID_FILE"
setsid "$(dirname "$0")/launch.sh" >>"$LOG" 2>&1 </dev/null &
LAUNCH=$!
for i in $(seq 1 20); do [ -s "$PGID_FILE" ] && break; sleep 0.5; done
PGID="$(cat "$PGID_FILE" 2>/dev/null | tr -d ' ')"
echo "launcher_pid=$LAUNCH session_leader_pgid=$PGID" >>"$LOG"

READY=0
for i in $(seq 1 120); do
  sleep 1
  if curl -sf -m 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then READY=1; break; fi
done
echo "ready=$READY after ${i}s" >>"$LOG"
if [ "$READY" != "1" ]; then
  echo "!!! 未就绪，作业中止" >>"$LOG"
  kill -- -"$PGID" 2>/dev/null; sleep 2;   exit 1
fi

sleep "$SETTLE"

tree_pids() {
  ps -eo pid=,ppid= | awk -v root="$PGID" '
    { pid[NR]=$1; ppid[NR]=$2 }
    END {
      inTree[root]=1;
      for (pass=1; pass<=8; pass++)
        for (i=1; i<=NR; i++)
          if (inTree[ppid[i]] && !inTree[pid[i]]) inTree[pid[i]]=1;
      for (i=1; i<=NR; i++) if (inTree[pid[i]]) print pid[i];
    }' | sort -n
}

snapshot() {
  local label="$1"
  echo "--- sample: $label at $(date -Is) ---" >>"$LOG"
  local pids; pids="$(tree_pids)"
  echo "tree_pids: $(echo $pids)" >>"$LOG"
  local sum_rss=0 sum_pss=0 sum_hwm=0 n=0
  for pid in $pids; do
    [ -r "/proc/$pid/status" ] || continue
    local cmd rss hwm thr pss
    cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | cut -c1-170)"
    rss="$(awk '/^VmRSS:/{print $2}' "/proc/$pid/status")"
    hwm="$(awk '/^VmHWM:/{print $2}' "/proc/$pid/status")"
    thr="$(awk '/^Threads:/{print $2}' "/proc/$pid/status")"
    pss="$(awk '/^Pss:/{print $2}' "/proc/$pid/smaps_rollup" 2>/dev/null)"
    [ -n "$rss" ] || continue
    n=$((n+1))
    sum_rss=$((sum_rss + rss)); sum_hwm=$((sum_hwm + hwm)); sum_pss=$((sum_pss + ${pss:-0}))
    echo "PID=$pid RSS=[$rss kB] HWM=[$hwm kB] PSS=[${pss:-NA} kB] Threads=[$thr] cmd=$cmd" >>"$LOG"
    if [ -r "/proc/$pid/smaps_rollup" ]; then
      echo "  smaps_rollup[$pid]:" >>"$LOG"
      grep -E '^(Rss|Pss|Pss_Anon|Pss_File|Private_Clean|Private_Dirty|Shared_Clean|Anonymous|FilePmdMapped):' "/proc/$pid/smaps_rollup" | sed 's/^/    /' >>"$LOG"
    fi
  done
  echo "SUBTOTAL pids=$n sum_VmRSS_kB=$sum_rss sum_VmHWM_kB=$sum_hwm sum_Pss_kB=$sum_pss" >>"$LOG"
  echo "$sum_rss $sum_pss $n" > "$OUT/$TAG.$label.sum"
}

snapshot T0

if [ "$LONGS" -gt 0 ]; then
  LONGLOG="$OUT/$TAG-long.txt"
  : > "$LONGLOG"
  echo "# cell=$TAG long sampling start $(date -Is) interval=30s duration=${LONGS}s" >>"$LONGLOG"
  elapsed=0
  while [ "$elapsed" -lt "$LONGS" ]; do
    sleep 30
    elapsed=$((elapsed + 30))
    line="$(date -Is)"
    for pid in $(tree_pids); do
      [ -r "/proc/$pid/status" ] || continue
      rss="$(awk '/^VmRSS:/{print $2}' "/proc/$pid/status")"
      hwm="$(awk '/^VmHWM:/{print $2}' "/proc/$pid/status")"
      [ -n "$rss" ] || continue
      line="$line pid=$pid rss_kB=$rss hwm_kB=$hwm"
    done
    echo "$line" >>"$LONGLOG"
  done
  echo "# cell=$TAG long sampling end $(date -Is)" >>"$LONGLOG"
  snapshot T1
fi

echo "cleanup: kill -- -$PGID" >>"$LOG"
kill -- -"$PGID" 2>/dev/null
sleep 3
kill -KILL -- -"$PGID" 2>/dev/null
sleep 1
sleep 1
echo "--- residual verification ---" >>"$LOG"
LEFT="$(ps -eo pid=,pgid=,args= | awk -v g="$PGID" '$2==g' || true)"
if [ -z "$LEFT" ]; then echo "(zero leftovers: no process left in PGID $PGID)" >>"$LOG"; else echo "$LEFT" >>"$LOG"; fi
echo "machine-wide node gateway procs (for the record, other agents' instances included):" >>"$LOG"
ps -eo pid=,args= | grep -E 'tsx/dist/cli[.]mjs src/stratix-gateway|dist/stratix-gateway/index[.]js' | grep -v 'grep -E' || echo "(none visible in this PID namespace)" >>"$LOG"
PORTLEFT="$(ss -ltnp 2>/dev/null | grep ":${PORT}\\b" || true)"
if [ -z "$PORTLEFT" ]; then echo "(port $PORT free)" >>"$LOG"; else echo "$PORTLEFT" >>"$LOG"; fi
echo "ended_at: $(date -Is)" >>"$LOG"
echo "cell=$TAG done"
