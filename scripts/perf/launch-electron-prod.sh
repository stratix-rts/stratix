#!/usr/bin/env bash
# electron 生产形态启动器：先把自己的 pid 写进 pidfile，再 exec 成 electron 本体。
#
# why 需要 pidfile（实测 2026-12-27）：
#   仓库既有的 scripts/perf/find-run-pids.mjs 按**环境变量标记**认领进程
#   （STRATIX_PERF_RUN_ID=...）—— 这对 node 进程有效，但**对 electron 无效**：
#   Chromium 的 browser/zygote/renderer 子进程会清洗环境变量 ⇒ marker 不在它们的 environ 里
#   ⇒ 实测 find-run-pids --marker 对 electron 树恒返回空。
#   ⇒ electron 树只能按 **pid 认领**：本启动器把 exec 前的 pid 写进 pidfile
#   （exec 不换 pid ⇒ pidfile 里的 pid 就是 electron 主进程），
#   进程树再按 /proc ppid 逐层展开（仓库既有 scripts/perf/proc-tree.sh 干这件事）。
#
# 用法：launch-electron-prod.sh <pidfile> <cmd> [args...]
set -euo pipefail
PIDFILE="${1:?pidfile 必填}"
shift
echo $$ > "${PIDFILE}"
exec "$@"
