#!/usr/bin/env bash
# M2 同负载档位对照（可复跑）：两个口径**同时**跑（同一台机器、同一并发档位），
# 读数才可比 —— M1 §4.4 的教训：不同产物形态的 RSS 离散度与并发档位相关，
# 1:1 配对轮与 5 路并发轮落在不同档位 ⇒ 跨档比较会把档位差当成产物差。
#
# 本单要回答的问题只有一个：**关掉内联 sourcemap 后，生产 gateway 空载 RSS 降了多少**。
# 口径与 M1 的 prod-a / prod-b 完全一致（同一 measure.sh、同一 settle=45s、同一 T0 采样），
# 唯一变量是产物的 sourcemap 形态。
#
# 用法：bash chain-paired.sh <rounds>
set -u
ROUNDS="${1:-3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT=/tmp/m2

# 端口逐格唯一：7544+ 起，避开真机 7723/7724/7725 与 M1 用过的格位。
BASE_PORT=7544
STEP=2   # 每格占 PORT + WS_PORT 两个端口

for r in $(seq 1 "$ROUNDS"); do
  P_BASE=$((BASE_PORT + (r - 1) * 10))
  P_NEW=$((P_BASE + STEP))
  echo "=== round $r: baseline port=$P_BASE  new port=$P_NEW  $(date -Is) ==="

  # 两个口径并发拉起（同一并发档位）
  MEASURE_CWD="$ROOT/build-baseline" MEASURE_PORT="$P_BASE" MEASURE_WS_PORT=$((P_BASE + 1)) \
    NODE_OPTIONS="--require $HERE/probe.cjs" \
    bash "$HERE/measure.sh" "m2-baseline-r$r" 45 0 "node dist/stratix-gateway/index.js" \
    >/dev/null 2>&1 &
  PID_BASE=$!

  MEASURE_CWD="$ROOT/build-new" MEASURE_PORT="$P_NEW" MEASURE_WS_PORT=$((P_NEW + 1)) \
    NODE_OPTIONS="--require $HERE/probe.cjs" \
    bash "$HERE/measure.sh" "m2-new-r$r" 45 0 "node dist/stratix-gateway/index.js" \
    >/dev/null 2>&1 &
  PID_NEW=$!

  wait "$PID_BASE" "$PID_NEW"
  echo "=== round $r done $(date -Is) ==="
done
echo "ALL ROUNDS DONE"
