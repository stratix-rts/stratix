#!/usr/bin/env bash
set -u
# 两个长驻档并发（各自独立进程组/端口/数据目录），随后跑短格批量
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7544 MEASURE_WS_PORT=7545 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-long 45 600 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
D=$!
MEASURE_CWD=/tmp/m1/build-a MEASURE_PORT=7546 MEASURE_WS_PORT=7547 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-a-long 45 600 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
P=$!
wait $D; echo "=== dev-tsx-long done $(date -Is)"
wait $P; echo "=== prod-a-long done $(date -Is)"
bash /tmp/m1/batch.sh
echo "=== ALL DONE $(date -Is)"
