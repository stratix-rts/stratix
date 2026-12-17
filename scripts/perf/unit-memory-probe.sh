#!/usr/bin/env bash
# 单元级只读内存探针（stratix-autopilot.service 的 cgroup 账目）。
#
# 背景：worker 沙箱运行在独立 PID namespace 且无 CAP_SYS_ADMIN，
# 无法逐进程读宿主 /proc/<pid>/smaps（见 reports/perf/rss-composition-2026-12-18.md §2.0）。
# 但沙箱自身就挂在 stratix-autopilot.service 的 cgroup 里，单元级账目可直接读。
#
# 输出：/health 存活 + 单元 memory.stat 关键项 + socket 计数 + 沙箱自身可见进程 RSS。
# 红线：只读 cgroupfs / procfs / ss / 一次 GET /health；不发信号、不 kill、不写任何进程状态。
#
# 用法：scripts/perf/unit-memory-probe.sh [--label NAME]
set -uo pipefail

LABEL="probe"
while [ $# -gt 0 ]; do
  case "$1" in
    --label) LABEL="$2"; shift 2 ;;
    -h|--help) sed -n '1,20p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service
[ -d "$CG" ] || { echo "unit cgroup not found: $CG" >&2; exit 1; }

read_cg() { cat "$CG/$1" 2>/dev/null; }

health=$(curl -sS -m 5 http://127.0.0.1:7724/health 2>/dev/null | head -c 120)
hstat="UNREACHABLE"
[ -n "$health" ] && hstat="ok"

est7724=$(ss -H -tn state established 2>/dev/null | awk '$3 ~ /:7724$/ || $4 ~ /:7724$/' | wc -l)
est7725=$(ss -H -tn state established 2>/dev/null | awk '$3 ~ /:7725$/ || $4 ~ /:7725$/' | wc -l)

printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  label ts health est7724 est7725 mem_current_kb mem_peak_kb anon_kb file_kb kernel_kb slab_kb pids
for k in anon file kernel slab; do
  v=$(awk -v key="$k" '$1==key {print $2}' "$CG/memory.stat" 2>/dev/null)
  eval "cg_$k=${v:-NA}"
done
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  "$LABEL" "$(date +%s)" "$hstat" "$est7724" "$est7725" \
  "$(( $(read_cg memory.current) / 1024 ))" "$(( $(read_cg memory.peak) / 1024 ))" \
  "${cg_anon:-NA}" "${cg_file:-NA}" "${cg_kernel:-NA}" "${cg_slab:-NA}" \
  "$(read_cg pids.current)"

# 沙箱自身可见进程（本 worker 命令树）的 RSS 合计，用于把"探针自身足迹"从单元账目里摘出来
self_rss=0
for p in /proc/[0-9]*; do
  r=$(awk '$1=="Rss:" {print $2}' "$p/smaps_rollup" 2>/dev/null)
  [ -n "$r" ] && self_rss=$((self_rss + r))
done
echo "sandbox_self_visible_rss_kb=$self_rss  (探针自身进程树，单元账目含它，解读时需扣除)"
