#!/usr/bin/env bash
set -u
# 追加轮次：dev 同源 3 格 + 生产现网形态 2 格（各独立进程组/端口/数据目录），用于给「生产 − dev」差距取多轮中位
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7560 MEASURE_WS_PORT=7561 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-r2 45 0 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
A=$!
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7562 MEASURE_WS_PORT=7563 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-r3 45 0 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
B=$!
MEASURE_CWD=/tmp/m1/dev-src MEASURE_PORT=7564 MEASURE_WS_PORT=7565 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh dev-tsx-r4 45 0 "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts" >/dev/null 2>&1 &
C=$!
MEASURE_CWD=/tmp/m1/build-a MEASURE_PORT=7566 MEASURE_WS_PORT=7567 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-a-r3 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
D=$!
MEASURE_CWD=/tmp/m1/build-a MEASURE_PORT=7568 MEASURE_WS_PORT=7569 NODE_OPTIONS="--require /tmp/m1/probe.cjs" \
  bash /tmp/m1/measure.sh prod-a-r4 45 0 "node dist/stratix-gateway/index.js" >/dev/null 2>&1 &
E=$!
wait $A $B $C $D $E
echo "=== chain3 ALL DONE $(date -Is)"
