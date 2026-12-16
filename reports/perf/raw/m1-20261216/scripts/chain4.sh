#!/usr/bin/env bash
set -u
# 1:1 配对轮次：dev 与生产同机同刻各跑一个（1:1 并发，负载条件对等），用于给「生产 − dev worker」差距取配对读数
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7570 MEASURE_WS_PORT=7571 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-p2 45 0 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
A=$!
MEASURE_CWD=/tmp/m1/build-a MEASURE_PORT=7572 MEASURE_WS_PORT=7573 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-a-p2 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
B=$!
wait $A $B
echo "=== chain4 ALL DONE $(date -Is)"
