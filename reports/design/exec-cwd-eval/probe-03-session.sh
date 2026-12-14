#!/usr/bin/env bash
# 探针 03（问③ + exec 副作用）：
#   1. exec 产生的 sessionId 在**网关会话表**里能不能被查到（sessions.list / sessions.get）？
#   2. exec 的临时状态目录落在哪 —— cwd 里还是 TMPDIR 里？（生产上 cwd = 任务 worktree ⇒ 会污染仓库）
#   3. exec 的 sessionId 能不能被 Stratix 的会话面操作？（静态查 Stratix 会话域：见报告）
set -uo pipefail

OUT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OVERRIDE="$(cat "$OUT_DIR/probe-02-exec-override.json")"

PROBE_CWD="$(mktemp -d /tmp/openclaw-cwd2-XXXXXX)"
PROBE_TMP="$(mktemp -d /tmp/openclaw-tmp2-XXXXXX)"
echo "PROBE_CWD=$PROBE_CWD PROBE_TMP=$PROBE_TMP"

START=$(date +%s)
timeout 300 openclaw agent exec \
  --cwd "$PROBE_CWD" \
  --model newapi/glm-5.3-flash \
  --config-override "$OVERRIDE" \
  --json \
  -- "只回复一行 JSON：{\"ok\":true}" \
  > "$OUT_DIR/03-exec-session.stdout.json" 2> "$OUT_DIR/03-exec-session.stderr.log"
RC=$?
END=$(date +%s)
echo "EXIT=$RC DURATION_SEC=$((END-START))" | tee "$OUT_DIR/03-exec-session.exit.txt"

EXEC_SID="$(node -e "try{process.stdout.write(require('$OUT_DIR/03-exec-session.stdout.json').sessionId||'')}catch(e){}" )"
echo "EXEC_SESSION_ID=$EXEC_SID" | tee -a "$OUT_DIR/03-exec-session.exit.txt"

{
  echo "--- cwd 目录树（找 exec 的状态目录落点）---"
  find "$PROBE_CWD" -maxdepth 3 -printf '%y %p\n' | sort
  echo "--- TMPDIR 目录树 ---"
  find "$PROBE_TMP" -maxdepth 3 -printf '%y %p\n' | sort
} | tee "$OUT_DIR/03-state-dir-layout.txt"

echo "=== 网关会话表里查这个 exec sessionId ==="
timeout 60 openclaw gateway call sessions.list --json > "$OUT_DIR/03-gateway-sessions-list.json" 2> "$OUT_DIR/03-gateway-sessions-list.stderr.log"
echo "SESSIONS_LIST_EXIT=$?"
{
  echo "--- sessions.list 里是否出现 exec 的 sessionId ---"
  if grep -q "$EXEC_SID" "$OUT_DIR/03-gateway-sessions-list.json"; then
    echo "FOUND: $EXEC_SID"
  else
    echo "NOT FOUND: $EXEC_SID"
  fi
  echo "--- 对 exec sessionId 直接取会话 ---"
  timeout 60 openclaw gateway call sessions.get --params "{\"sessionId\":\"$EXEC_SID\"}" --json 2>&1 | head -20
} | tee "$OUT_DIR/03-session-addressability.txt"

rm -rf "$PROBE_CWD" "$PROBE_TMP"
echo "CLEANED=$PROBE_CWD $PROBE_TMP"
