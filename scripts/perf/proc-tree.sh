#!/usr/bin/env bash
# 只读：打印某根进程及其全部后代的父子链（PPid 来自 /proc/<pid>/status）。
#
# 红线：不发信号、不 kill、不写进程状态。
#
# 用法：scripts/perf/proc-tree.sh --root <pid> [--depth N] [--cmd]
set -uo pipefail

ROOT=""
DEPTH=8
SHOW_CMD=0

while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --depth) DEPTH="$2"; shift 2 ;;
    --cmd) SHOW_CMD=1; shift ;;
    -h|--help) sed -n '1,12p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$ROOT" ]; then echo "need --root" >&2; exit 1; fi

ALL=$(ls /proc 2>/dev/null | grep -E '^[0-9]+$')

ppid_of() { awk '/^PPid:/ {print $2}' "/proc/$1/status" 2>/dev/null; }
comm_of() { awk '/^Name:/ {print $2}' "/proc/$1/status" 2>/dev/null; }
cmd_of()  { tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null | cut -c1-160; }

children_of() {
  local target="$1" p pp
  for p in $ALL; do
    [ "$p" = "$target" ] && continue
    pp=$(ppid_of "$p")
    [ "$pp" = "$target" ] && echo "$p"
  done
}

walk() {
  local pid="$1" depth="$2" prefix="$3"
  local ppid comm c
  ppid=$(ppid_of "$pid")
  comm=$(comm_of "$pid")
  if [ "$SHOW_CMD" = "1" ]; then
    c=$(cmd_of "$pid")
    echo "${prefix}${pid} (ppid=${ppid}) ${comm} :: ${c}"
  else
    echo "${prefix}${pid} (ppid=${ppid}) ${comm}"
  fi
  [ "$depth" -ge "$DEPTH" ] && return
  local kid
  for kid in $(children_of "$pid"); do
    walk "$kid" $((depth + 1)) "${prefix}  "
  done
}

walk "$ROOT" 0 ""
