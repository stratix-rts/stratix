#!/usr/bin/env bash
set -u
# 同负载档位对照批：5 种口径各起 1 个、同时跑（1:5 并发），
# 使「生产 4 种产物形态」与「dev worker」在同一台机器、同一并发档位下可比。
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7580 MEASURE_WS_PORT=7581 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-lvl 45 0 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
A=$!
MEASURE_CWD=/tmp/m1/build-a MEASURE_PORT=7582 MEASURE_WS_PORT=7583 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-a-lvl 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
B=$!
MEASURE_CWD=/tmp/m1/build-b MEASURE_PORT=7584 MEASURE_WS_PORT=7585 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-b-lvl 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
C=$!
MEASURE_CWD=/tmp/m1/build-c MEASURE_PORT=7586 MEASURE_WS_PORT=7587 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-c-lvl 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
D=$!
MEASURE_CWD=/tmp/m1/build-c-nomap MEASURE_PORT=7588 MEASURE_WS_PORT=7589 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-cnomap-lvl 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
E=$!
wait $A $B $C $D $E
echo "=== chain5 ALL DONE $(date -Is)"
