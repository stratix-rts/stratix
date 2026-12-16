#!/usr/bin/env bash
# M1 短格批量（可复跑）：每格 = 一个自包含后台作业，串行执行。
set -u
PROBE="--require /tmp/m1/probe.cjs"

cell() { # <tag> <cwd> <extra-node-options> <cmd>
  local tag="$1" cwd="$2" opts="$3" cmd="$4"
  echo "### $(date -Is) cell=$tag NODE_OPTIONS=$opts"
  MEASURE_CWD="$cwd" NODE_OPTIONS="$opts" bash /tmp/m1/measure.sh "$tag" 45 0 "$cmd" >/dev/null 2>&1
  echo "### $(date -Is) cell=$tag rc=$? $(cat /tmp/m1/out/$tag.T0.sum 2>/dev/null)"
}

# --- 生产产物形态对照（第二轮复测）---
cell prod-a-r2   /tmp/m1/build-a "$PROBE"                     "node dist/stratix-gateway/index.js"
cell prod-b-r2   /tmp/m1/build-b "$PROBE"                     "node dist/stratix-gateway/index.js"
# --- source map：--enable-source-maps 开/关 各两轮 ---
cell prod-a-sm-r1 /tmp/m1/build-a "$PROBE --enable-source-maps" "node dist/stratix-gateway/index.js"
cell prod-a-sm-r2 /tmp/m1/build-a "$PROBE --enable-source-maps" "node dist/stratix-gateway/index.js"
cell prod-b-sm-r1 /tmp/m1/build-b "$PROBE --enable-source-maps" "node dist/stratix-gateway/index.js"
# --- 外部 .map 文件在盘 vs 不在盘（同一份 js，只删 .map）---
cell prod-c-nomap /tmp/m1/build-c-nomap "$PROBE"             "node dist/stratix-gateway/index.js"
# --- V8 young generation 参数 ---
cell prod-b-semi2 /tmp/m1/build-b "$PROBE --max-semi-space-size=2" "node dist/stratix-gateway/index.js"
cell prod-a-semi2 /tmp/m1/build-a "$PROBE --max-semi-space-size=2" "node dist/stratix-gateway/index.js"
echo "### $(date -Is) batch done"
