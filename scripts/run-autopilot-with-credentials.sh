#!/usr/bin/env bash
# 自动驾驶服务凭据接线（task_1797962459326_3）：ExecStart 包裹脚本。
#
# 背景：systemd-run --set-env 内联的明文键会被复制进 transient 单元属性
# （systemctl --user cat 可见）。owner 纪律：凭据只引用不复制 —— 单元改走
# LoadCredential drop-in（creds.conf，单源 0600），本脚本在 ExecStart 位置把
# $CREDENTIALS_DIRECTORY/STRATIX_DSH_API_KEY 的内容导入进程环境后 exec 原启动命令。
#
# 约束：凭据值只经管道进环境变量，不落任何文件 / 日志 / 输出（脚本里只有 cat 引用）。
# 启动命令与 scripts/start-gateway-verified.mjs（npm run start:verified 的载体）对齐。
set -euo pipefail

cred_dir="${CREDENTIALS_DIRECTORY:-}"
if [[ -z "$cred_dir" ]]; then
  echo "run-autopilot-with-credentials: CREDENTIALS_DIRECTORY 未设置（需 systemd LoadCredential= 注入）" >&2
  exit 1
fi
if [[ ! -r "$cred_dir/STRATIX_DSH_API_KEY" ]]; then
  echo "run-autopilot-with-credentials: $cred_dir/STRATIX_DSH_API_KEY 不可读" >&2
  exit 1
fi

cd "$(dirname "$0")/.."

# 值经命令替换直接进环境，不回显、不落盘；export 的只有变量名。
export STRATIX_DSH_API_KEY="$(cat "$CREDENTIALS_DIRECTORY/STRATIX_DSH_API_KEY")"

exec npm run start:verified "$@"
