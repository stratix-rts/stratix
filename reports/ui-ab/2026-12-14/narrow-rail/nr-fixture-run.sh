#!/usr/bin/env bash
# 窄屏左栏高度约束复测 · 夹具通道总控（mission_1796754020384_1）：
# 抽基线快照 + 起夹具 + A/B 取证 + 收尾，全部在**同一命名空间**里完成
# （本机 harness 的 /tmp 按命令隔离 —— 抽取与使用必须同命令，见任务笔记）。
# 用法：nr-fixture-run.sh <基线检出目录|空则自动抽> <候选检出目录> <原图输出目录> <角色数>
set -uo pipefail
BASE_ROOT="${1:-}"
CAND_ROOT="${2:-}"
OUT="${3:-reports/ui-ab/2026-12-14/narrow-rail/capture/raw-fixture}"
CHARS="${4:-17}"
HERE="$(cd "$(dirname "$0")" && pwd)"
FIXTURE_PORT="${FIXTURE_PORT:-7723}"

if [ -z "$BASE_ROOT" ]; then
  BASE_ROOT=/tmp/nr-base
  rm -rf "$BASE_ROOT"
  mkdir -p "$BASE_ROOT"
  git -C "$(dirname "$HERE")/../../.." archive HEAD 2>/dev/null | tar -x -C "$BASE_ROOT" || {
    git archive HEAD | tar -x -C "$BASE_ROOT"
  }
  ln -sfn /home/hotjp/Work/stratix-autopilot/node_modules "$BASE_ROOT/node_modules"
  echo "baseline extracted → $BASE_ROOT"
fi

FIXTURE="reports/ui-ab/agent-panel-task-form/ab-fixture.mjs"
# 夹具相对仓库根：脚本在 reports/.../capture/ 下，仓库根 = HERE/../../..
FIXTURE_ABS="$(cd "$HERE/../../.." && pwd)/$FIXTURE"
[ -f "$FIXTURE_ABS" ] || FIXTURE_ABS="$FIXTURE"

EXTRA_CHARACTERS="$CHARS" node "$FIXTURE_ABS" "$FIXTURE_PORT" > "$OUT-fix-$CHARS.log" 2>&1 &
FIXPID=$!
for _ in $(seq 1 60); do
  (exec 3<>"/dev/tcp/127.0.0.1/${FIXTURE_PORT}") 2>/dev/null && break
  sleep 0.5
done
if ! (exec 3<>"/dev/tcp/127.0.0.1/${FIXTURE_PORT}") 2>/dev/null; then
  echo "fixture $FIXTURE_PORT not ready" >&2
  kill "$FIXPID" 2>/dev/null
  exit 1
fi
echo "fixture up on $FIXTURE_PORT (chars=$CHARS)"

WS_URL="ws://127.0.0.1:${FIXTURE_PORT}/ws/world-sync" \
  bash "$HERE/nr-run.sh" "$BASE_ROOT" "$CAND_ROOT" "$OUT"
RC=$?
kill "$FIXPID" 2>/dev/null
sleep 1
kill -9 "$FIXPID" 2>/dev/null
echo "fixture-run exit=$RC"
exit "$RC"
