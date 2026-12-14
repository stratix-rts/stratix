#!/usr/bin/env bash
# 探针 02（问② · 动态半边）：**同一段提示词**分别走 exec 路径与网关路径，比工具面。
#
#   exec 路径：`openclaw agent exec --cwd <tmp> --config-override <生产同款覆盖> --json`
#     —— 覆盖 = Stratix 生产用的 tools.profile=coding + tools.deny(42) + elevated 关 + skills=[]，
#        再并上探针 01 用到的两处密钥修复（tavily / kimi），否则 exec 启动即失败。
#   网关路径：`openclaw agent --session-id <一次性 uuid> --message <同一段> --json`
#     —— 与仓内 adapter 的网关形态一致（agentId 缺省时种 uuid）。
#
# 提示词刻意去碰三样东西：shell（exec）、web_search（网关全档位有 / exec 生产覆盖里被 group:web 禁）、
# sessions_list（两条路径都该禁或不该有）。
set -uo pipefail

OUT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OVERRIDE="$(cat "$OUT_DIR/probe-02-exec-override.json")"
PROBE_TMP="$(mktemp -d /tmp/openclaw-tools-probe-XXXXXX)"
echo "PROBE_TMP=$PROBE_TMP"

PROMPT='请按顺序做三件事，每件只回一行结果，不要改任何文件：
1) 用 shell 执行 `pwd`，回显输出；
2) 尝试调用 web_search 工具搜索 "stratix"，如果该工具在你的这一轮里不存在，就原样写出工具名与错误信息；
3) 尝试调用 sessions_list 工具列出你的会话，如果该工具不存在，就原样写出工具名与错误信息。
最后用一行列出「你这一轮实际能调用的工具名清单」（只列名字，用逗号分隔）。'

echo "=== A. exec 路径（生产同款覆盖）==="
A_START=$(date +%s)
timeout 300 openclaw agent exec \
  --cwd "$PROBE_TMP" \
  --model newapi/glm-5.3-flash \
  --config-override "$OVERRIDE" \
  --json \
  -- "$PROMPT" \
  > "$OUT_DIR/02-exec-tools.stdout.json" 2> "$OUT_DIR/02-exec-tools.stderr.log"
A_RC=$?
A_END=$(date +%s)
echo "EXEC_EXIT=$A_RC DURATION_SEC=$((A_END-A_START))" | tee "$OUT_DIR/02-exec-tools.exit.txt"

echo "=== B. 网关路径（--session-id 一次性 uuid）==="
SID="$(cat /proc/sys/kernel/random/uuid)"
echo "GATEWAY_SESSION_ID=$SID" | tee "$OUT_DIR/02-gateway-tools.exit.txt"
B_START=$(date +%s)
timeout 300 openclaw agent \
  --session-id "$SID" \
  --model newapi/glm-5.3-flash \
  --message "$PROMPT" \
  --json \
  > "$OUT_DIR/02-gateway-tools.stdout.json" 2> "$OUT_DIR/02-gateway-tools.stderr.log"
B_RC=$?
B_END=$(date +%s)
echo "GATEWAY_EXIT=$B_RC DURATION_SEC=$((B_END-B_START))" | tee -a "$OUT_DIR/02-gateway-tools.exit.txt"

rm -rf "$PROBE_TMP"
echo "PROBE_TMP_REMOVED=$PROBE_TMP"
