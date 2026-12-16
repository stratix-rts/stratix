#!/usr/bin/env bash
# 启动器：写下自己的 pid（= 新会话 leader / PGID），再 exec 被测命令。
set -u
echo $$ > "$PGID_FILE"
exec bash -c "$CMD_STR"
