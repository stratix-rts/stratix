#!/usr/bin/env bash
# 启动器：写下自己的 pid（= 新会话 leader / PGID），再 exec 被测命令。
# why 必须走 setsid + 独立启动器：测量作业要能按 **进程组** 整体回收，
# 不能用模式匹配 kill（M1 事故 2：pkill -f 命中调用方 shell 自身）。
set -u
echo $$ > "$PGID_FILE"
exec bash -c "$CMD_STR"
