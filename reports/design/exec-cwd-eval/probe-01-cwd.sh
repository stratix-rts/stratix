#!/usr/bin/env bash
# 探针 01（问①）：`openclaw agent exec --cwd <dir>` 下 worker 的 exec 默认目录是否就是该目录？
#
# 做法：
#   1. mktemp -d 起一次性临时目录（用完即弃，不落在主检出、不落在仓库里）；
#   2. 在其中放一个「信标」文件 beacon.txt；
#   3. `openclaw agent exec --cwd <dir> --json` 起一轮单次会话，让 worker 跑 `pwd` 并写 cwd-probe.txt；
#   4. 落点取证：临时目录里有没有 cwd-probe.txt？信标还在不在？主检出 / 家目录有没有被写？
#
# 一次性会话、无 session-id 旗标 ⇒ 跑完即弃。
set -uo pipefail

OUT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_TMP="$(mktemp -d /tmp/openclaw-cwd-probe-XXXXXX)"
echo "PROBE_TMP=$PROBE_TMP"

echo "beacon" > "$PROBE_TMP/beacon.txt"

# 环境前置（探针 01/02/03 都需要，记在这里便于复现）：
#   a) 必须与网关跑在**同一个 PID 命名空间**（否则读环境配置时报 GatewayLockNamespaceError）；
#      本脚本由 `systemd-run --user` 拉起（用户态 systemd 在宿主 PID ns）。
#   b) 环境配置里有两处**解析不了的密钥引用**（tavily 插件的 apiKey、kimi provider 的 apiKey），
#      exec 启动时会整体失败 ⇒ 用 --config-override 把这两处改指到能解析的 file 型密钥源。
#      这是**只作用于本次 exec 的内存覆盖**，不写盘、不改网关配置。
OVERRIDE="$(cat "$(dirname "${BASH_SOURCE[0]}")/probe-override-secrets.json")"

PROMPT='你是探针 worker，只做两件事，不要改任何其它文件：
(1) 用 shell 执行 `pwd`，把输出的**原样文本**记下来；
(2) 用文件写入工具在你**当前的默认工作目录**创建文件 `cwd-probe.txt`，内容就写那行 pwd 输出。
完成后只回复一行 JSON，形如 {"pwd":"<pwd输出>","wrote":"<你写的路径>"}。'

echo "=== 开始 exec（cwd=$PROBE_TMP）==="
START=$(date +%s)
timeout 300 openclaw agent exec \
  --cwd "$PROBE_TMP" \
  --model newapi/glm-5.3-flash \
  --config-override "$OVERRIDE" \
  --json \
  -- "$PROMPT" \
  > "$OUT_DIR/01-exec-cwd-probe.stdout.json" 2> "$OUT_DIR/01-exec-cwd-probe.stderr.log"
RC=$?
END=$(date +%s)
echo "EXIT_CODE=$RC  DURATION_SEC=$((END-START))" | tee "$OUT_DIR/01-exec-cwd-probe.exit.txt"

echo "=== 落点取证 ==="
{
  echo "--- 临时目录树 ---"
  find "$PROBE_TMP" -maxdepth 3 -printf '%y %p\n' | sort
  echo "--- cwd-probe.txt 内容（若存在）---"
  if [ -f "$PROBE_TMP/cwd-probe.txt" ]; then cat "$PROBE_TMP/cwd-probe.txt"; else echo "(不存在)"; fi
  echo "--- 主检出 / 家目录里的同名文件（若存在）---"
  ls -l "$HOME/cwd-probe.txt" 2>&1 | head -2
} | tee "$OUT_DIR/01-exec-cwd-probe.filedrop.txt"

# 清理一次性目录（用完即弃）。保留取证输出在 reports 下。
rm -rf "$PROBE_TMP"
echo "PROBE_TMP_REMOVED=$PROBE_TMP"
