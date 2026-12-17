#!/usr/bin/env bash
# 只读 /proc 采样器：RSS/PSS/线程数/CPU% 一次采齐。
#
# 口径：
#   RSS  = /proc/<pid>/smaps_rollup 的 Rss（含共享页全量）
#   PSS  = 同文件 Pss（共享页按映射者数量均摊，是"实际占用"口径）
#   RssAnon = 同文件 RssAnon（私有匿名内存，≈ JS 堆 + 私有缓冲）
#   Threads = /proc/<pid>/status 的 Threads
#   CPU%  = (utime+stime 差分 tick) / (间隔秒 × CLK_TCK) × 100（单核百分比，>100 表示多核并行）
#
# 红线：本脚本只读 /proc，不发信号、不 kill、不写任何进程状态。
#
# 用法：
#   scripts/perf/proc-sample.sh --pid 1234 --pid 5678 [--interval 2] [--label NAME]
#   scripts/perf/proc-sample.sh --root 1234 [--tree] [--interval 2]
set -uo pipefail

CLK_TCK=$(getconf CLK_TCK 2>/dev/null || echo 100)

PIDS=()
ROOT=""
TREE=0
INTERVAL=0
LABEL="sample"

while [ $# -gt 0 ]; do
  case "$1" in
    --pid) PIDS+=("$2"); shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    --tree) TREE=1; shift ;;
    --interval) INTERVAL="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    -h|--help) sed -n '1,25p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

# 读单个 /proc/<pid>/stat 的 utime+stime（字段 14/15）。comm 可能含空格与括号，
# 因此从最后一个 ')' 之后开始切字段，避免 comm 里的空格打乱编号。
read_cpu_ticks() {
  local pid="$1" stat rest
  stat=$(cat "/proc/$pid/stat" 2>/dev/null) || { echo ""; return; }
  rest="${stat##*) }"
  # rest 的第 1..N 个字段对应 stat 的第 3..N 个；utime=第14位, stime=第15位
  echo "$rest" | awk '{print $12 + $13}'
}

read_field() {
  # read_field <pid> <smaps_rollup 键>  → kB
  local pid="$1" key="$2"
  awk -v k="$key:" '$1==k {print $2; found=1} END{if(!found) print ""}' "/proc/$pid/smaps_rollup" 2>/dev/null
}

read_threads() {
  awk '/^Threads:/ {print $2}' "/proc/$1/status" 2>/dev/null
}

# status 里的 RssAnon / RssFile / RssShmem（smaps_rollup 没有 RssAnon 这一键）
read_status_kb() {
  awk -v k="$2:" '$1==k {print $2; found=1} END{if(!found) print ""}' "/proc/$1/status" 2>/dev/null
}

collect_descendants() {
  local root="$1"
  local all kids kid
  all=$(ls /proc 2>/dev/null | grep -E '^[0-9]+$')
  # 逐层扩展（PPid 链）
  local frontier="$root"
  local seen="$root"
  for _ in 1 2 3 4 5 6 7 8; do
    kids=""
    for p in $all; do
      pp=$(awk '/^PPid:/ {print $2}' "/proc/$p/status" 2>/dev/null)
      [ -z "$pp" ] && continue
      for f in $frontier; do
        if [ "$pp" = "$f" ]; then kids="$kids $p"; fi
      done
    done
    [ -z "$kids" ] && break
    seen="$seen $kids"
    frontier="$kids"
  done
  echo "$seen"
}

if [ -n "$ROOT" ]; then
  if [ "$TREE" = "1" ]; then
    for p in $(collect_descendants "$ROOT"); do PIDS+=("$p"); done
  else
    PIDS+=("$ROOT")
  fi
fi

if [ ${#PIDS[@]} -eq 0 ]; then
  echo "no pids to sample" >&2
  exit 1
fi

# --- 第一轮：内存 / 线程 / CPU 计数 ---
declare -A T0
for p in "${PIDS[@]}"; do
  [ -d "/proc/$p" ] || continue
  T0[$p]=$(read_cpu_ticks "$p")
done

# --- 可选：等待间隔后再读第二轮 CPU 计数，做差分 ---
if [ "$INTERVAL" -gt 0 ] 2>/dev/null; then
  sleep "$INTERVAL"
fi

printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  label pid ppid comm rss_kb pss_kb rss_anon_kb rss_file_kb pss_anon_kb private_dirty_kb threads cpu_pct
printf -- '-\t-\t-\t-\t-\t-\t-\t-\t-\t-\t-\t-\n'

for p in "${PIDS[@]}"; do
  [ -d "/proc/$p" ] || continue
  ppid=$(awk '/^PPid:/ {print $2}' "/proc/$p/status" 2>/dev/null)
  comm=$(awk '/^Name:/ {print $2}' "/proc/$p/status" 2>/dev/null)
  rss=$(read_field "$p" "Rss")
  pss=$(read_field "$p" "Pss")
  anon=$(read_status_kb "$p" "RssAnon")
  rfile=$(read_status_kb "$p" "RssFile")
  pssanon=$(read_field "$p" "Pss_Anon")
  pd=$(read_field "$p" "Private_Dirty")
  thr=$(read_threads "$p")
  t1=$(read_cpu_ticks "$p")
  t0=${T0[$p]:-0}
  cpu=""
  if [ "$INTERVAL" -gt 0 ] 2>/dev/null && [ -n "$t1" ] && [ -n "$t0" ]; then
    cpu=$(awk -v d="$((t1 - t0))" -v s="$INTERVAL" -v hz="$CLK_TCK" \
      'BEGIN { if (s*hz > 0) printf "%.1f", (d/(s*hz))*100; else print "" }')
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$LABEL" "$p" "$ppid" "$comm" "${rss:-NA}" "${pss:-NA}" "${anon:-NA}" "${rfile:-NA}" "${pssanon:-NA}" "${pd:-NA}" "${thr:-NA}" "${cpu:-NA}"
done
