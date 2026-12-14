#!/usr/bin/env bash
# 轻引导（三步）e2e 的**独立 service 实例**（@since task_1797271373430_111 / mission_181）。
#
# why 需要它：轻引导（三步）的「首开出现」口径在 service 拓扑下不只看后端的一次性标记，
#   还看**任务库里已到终态的任务数**（shouldAutoStartTour 第三条口径，
#   见 src/app/main/onboarding-tour-launch.ts）—— 任务库非空 ⇒ 轻引导按「老用户」处理、不自动出现。
#   而 historyTasks 是**只读**的（HTTP 面没有写口能复位它）⇒ 解法只能是**隔离数据目录的独立实例**：
#   数据目录是空的 ⇒ 任务库为空 ⇒ historyTasks = 0 ⇒ 轻引导按「新用户」口径自动出现。
#
# 与渲染侧的关系：渲染侧在**本地直连**模式（?stratix-remote=0）下读的是
#   http://127.0.0.1:7524（src/app/main/main-entry.ts 的 serviceBaseUrl），
#   vite dev server 也把 /api 代理到同一台 —— 所以这个实例就是这批 e2e 眼里的「那台 service」。
#
# 跑法（前台阻塞；Ctrl-C 停）：
#   bash tests/e2e/scripts/start-isolated-service.sh
#   PORT=7624 WS_PORT=7626 bash tests/e2e/scripts/start-isolated-service.sh
#
# 停止后要确认 7524 上没有别的 service 在跑（否则 e2e 会打到别人的实例上）：
#   curl -s http://127.0.0.1:7524/api/preferences/onboarding

set -euo pipefail

PORT="${PORT:-7524}"
WS_PORT="${WS_PORT:-7526}"
# 数据目录必须在本脚本名下、且位于 /tmp 之下 —— 清空它才谈得上「任务库为空」。
DATA_DIR="${STRATIX_E2E_DATA_DIR:-/tmp/stratix-e2e-onboarding-service}"
REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"

case "$DATA_DIR" in
  /tmp/stratix-e2e-*) ;;
  *)
    echo "[start-isolated-service] 拒绝清空非本脚本名下的数据目录：$DATA_DIR" >&2
    echo "  （只允许 /tmp/stratix-e2e-* —— 这个目录会被清空）" >&2
    exit 2
    ;;
esac

# 每次起都从空数据目录开始：任务库为空 ⇒ historyTasks = 0（轻引导按新用户口径出现）。
rm -rf "$DATA_DIR"
mkdir -p "$DATA_DIR"

echo "[start-isolated-service] 数据目录=$DATA_DIR（已清空）"
echo "[start-isolated-service] HTTP=$PORT  world-sync=$WS_PORT"

cd "$REPO_ROOT"
STRATIX_DATA_DIR="$DATA_DIR" PORT="$PORT" WS_PORT="$WS_PORT" \
  exec npx tsx src/stratix-gateway/index.ts
