#!/usr/bin/env bash
# 性能基线采样器（可复跑）：对指定 pid 抓 /proc/<pid>/status 的 VmRSS/VmHWM、
# smaps_rollup 的 Pss，以及 ps -o pid,%cpu,time 原始输出。
# 用法：snapshot.sh <tag> <pid> [<pid>...]
set -u
tag="$1"; shift
stamp="$(date '+%Y-%m-%d %H:%M:%S%z')"
for pid in "$@"; do
  echo "===== tag=$tag pid=$pid time=$stamp ====="
  echo "--- ps -p $pid -o pid,%cpu,time,etime,comm,args ---"
  ps -p "$pid" -o pid,%cpu,time,etime,comm,args
  echo "--- grep '^(Name|VmRSS|VmHWM|VmSize|VmPeak|Threads)' /proc/$pid/status ---"
  grep -E '^(Name|VmRSS|VmHWM|VmSize|VmPeak|Threads):' "/proc/$pid/status" 2>&1
  echo "--- cat /proc/$pid/smaps_rollup ---"
  cat "/proc/$pid/smaps_rollup" 2>&1
  echo
done
