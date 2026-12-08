#!/usr/bin/env bash
# 「历史抽屉送进可视区」A/B 一键取证（mission_1796734849055_11）。
#
# 前台一次跑完：导出基线 → 起夹具 + 两版 dev server → 两侧 × 两视口取证 → 左右拼图；
# trap 里按 PID 收服务，跑完不留监听。整屏原图与日志留 /tmp/drw-ab，仓内只进拼图 + 右栏裁图 + 读数 JSON。
#
# 用法（worktree 内）：bash reports/ui-ab/session-panel-drawer/ab-run.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
export PATH="$(mise where node@23.11.1)/bin:$PATH"

BASE_DIR=/tmp/drw-base          # A：基线（origin/master 的 git archive 导出树）
WORK=/tmp/drw-ab                # 日志与中间产物
CAP="$HERE/capture"             # 进仓的证据
FIX_PORT=7841
A_PORT=7842
B_PORT=7843
STITCH=/home/hotjp/Work/stratix-docs/scripts/ab-stitch.py

rm -rf "$BASE_DIR" "$WORK" "$CAP"
mkdir -p "$BASE_DIR" "$WORK" "$CAP"

# A（基线）：git archive origin/master + 软链候选 worktree 的 node_modules（不 clone、不拷对象）。
git -C "$ROOT" archive origin/master | tar -x -C "$BASE_DIR"
ln -s "$ROOT/node_modules" "$BASE_DIR/node_modules"
git -C "$ROOT" rev-parse --short origin/master > "$WORK/base-commit.txt"

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT

node "$HERE/ab-fixture.mjs" "$FIX_PORT" > "$WORK/fixture.log" 2>&1 &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$BASE_DIR" "$A_PORT" "ws://127.0.0.1:$FIX_PORT/ws/world-sync" > "$WORK/dev-a.log" 2>&1 &
PIDS+=($!)
node "$HERE/ab-dev.mjs" "$ROOT" "$B_PORT" "ws://127.0.0.1:$FIX_PORT/ws/world-sync" > "$WORK/dev-b.log" 2>&1 &
PIDS+=($!)

for port in "$FIX_PORT" "$A_PORT" "$B_PORT"; do
  for _ in $(seq 1 120); do
    (echo > "/dev/tcp/127.0.0.1/$port") 2>/dev/null && break
    sleep 0.5
  done
done
sleep 3

set +e
node "$HERE/ab-capture.mjs" "$CAP" before "http://127.0.0.1:$A_PORT" "http://127.0.0.1:$FIX_PORT" > "$WORK/cap-a.log" 2>&1
echo "EXIT_capture_before=$?"
node "$HERE/ab-capture.mjs" "$CAP" after "http://127.0.0.1:$B_PORT" "http://127.0.0.1:$FIX_PORT" > "$WORK/cap-b.log" 2>&1
echo "EXIT_capture_after=$?"
# 候选在 prefers-reduced-motion: reduce 下再跑一轮（只进读数 JSON，证明降级档不平滑滚动、几何一致）。
AB_REDUCED_MOTION=1 node "$HERE/ab-capture.mjs" "$WORK/capture-reduced" after "http://127.0.0.1:$B_PORT" "http://127.0.0.1:$FIX_PORT" > "$WORK/cap-b-reduced.log" 2>&1
echo "EXIT_capture_after_reduced=$?"
set -e
[ -f "$WORK/capture-reduced/ab-drawer-after-reduced.json" ] && cp "$WORK/capture-reduced/ab-drawer-after-reduced.json" "$CAP/"

grep -E '^(before|after) ' "$WORK/cap-a.log" "$WORK/cap-b.log" | sed "s#$WORK/##" || true

# 左右拼图：左 A 基线 / 右 B 候选（点第一行后、不滚动）。
for lens in wide narrow; do
  size=$([ "$lens" = wide ] && echo '1440×900' || echo '640×1200')
  [ -f "$CAP/before-$lens-expanded.png" ] && [ -f "$CAP/after-$lens-expanded.png" ] || { echo "MISSING_PNG_$lens"; continue; }
  python3 "$STITCH" "$CAP/before-$lens-expanded.png" "$CAP/after-$lens-expanded.png" \
    "$HERE/ab-$lens-drawer.png" "A · 基线 $size · 点第一行后不滚动" "B · 候选 $size · 点第一行后不滚动"
  echo "EXIT_stitch_$lens=$?"
done

echo "EVIDENCE_BYTES=$(du -sb "$HERE" | cut -f1)"
echo DONE
