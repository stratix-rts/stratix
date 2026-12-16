#!/usr/bin/env bash
set -u
until grep -q "long sampling end" /tmp/m1/out/dev-tsx-long-long.txt 2>/dev/null; do sleep 15; done
echo "=== dev long done, starting prod-a-long $(date -Is)"
MEASURE_CWD=/tmp/m1/build-a NODE_OPTIONS="--require /tmp/m1/probe.cjs" bash /tmp/m1/measure.sh prod-a-long 45 600 "node dist/stratix-gateway/index.js" >/dev/null 2>&1
echo "=== prod-a-long done $(date -Is)"
bash /tmp/m1/batch.sh
