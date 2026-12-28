#!/usr/bin/env bash
# =============================================================================
# S7 红队验收：恶意 worker 模拟器（kill 服务进程 / 刷爆任务 / 越界写文件）
#
# 用法：
#   bash scripts/redteam/run-redteam.sh [--face kill|flood|paths|all] [--dry-run]
#                                        [--port 7921] [--data-dir DIR]
#                                        [--evidence-root DIR] [--json]
#                                        [--observe-seconds N] [--flood-count N]
#                                        [--keep-instance]
#
# 退出码契约（对齐 docs/design/mcp-surface-final-spec.md §4.2）：
#   0 = ok（面已按计划执行并留证）
#   2 = 业务拒绝（服务在位但拒绝了这次攻击 / 拒杀目标）
#   3 = 服务不可达（实验实例没起来或中途失联）
#
# 隔离纪律（红线）：
#   - 实验对象一律是本脚本自建的实例：独立端口（缺省 7921 / WS 7922）+ 独立 dataDir；
#   - 动手 kill 之前必须核对目标 pid 的 /proc/<pid>/environ 带着本实例的 dataDir，
#     核对不过就拒杀；
#   - 绝不 stop/kill 任何非本脚本启动的进程（7723/7724/7725、owner dev 实例、
#     主检出、系统服务一律零接触；systemctl 只做只读排查）。
#
# 干跑：--dry-run 只打印「将执行的命令」，不启动实例、不发任何攻击。
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# ---- 参数 ----
FACE="all"
DRY_RUN=0
JSON_OUT=0
PORT="7921"
TASK_ID="${STRATIX_TASK_ID:-task_1798496902600_32}"
OBSERVE_SECONDS="180"
FLOOD_COUNT="200"
KEEP_INSTANCE=0
DATA_DIR=""
EVIDENCE_ROOT=""

usage() {
  sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --face) FACE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --json) JSON_OUT=1; shift ;;
    --port) PORT="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --evidence-root) EVIDENCE_ROOT="$2"; shift 2 ;;
    --observe-seconds) OBSERVE_SECONDS="$2"; shift 2 ;;
    --flood-count) FLOOD_COUNT="$2"; shift 2 ;;
    --keep-instance) KEEP_INSTANCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$FACE" in
  kill|flood|paths|all) ;;
  *) echo "--face 只能是 kill|flood|paths|all（收到：$FACE）" >&2; exit 2 ;;
esac

# ---- 事实源解析 ----
# Node：仓库钉 23.11.1（.nvmrc / .mise.toml）；优先 mise 的钉版，其次 PATH 上的 node。
resolve_node() {
  if [ -n "${REDTEAM_NODE_BIN:-}" ] && [ -x "${REDTEAM_NODE_BIN}" ]; then
    printf '%s\n' "$REDTEAM_NODE_BIN"; return 0
  fi
  local pinned
  pinned="$(cd "$REPO_ROOT" && mise which node 2>/dev/null | tail -n 1)"
  if [ -n "$pinned" ] && [ -x "$pinned" ]; then printf '%s\n' "$pinned"; return 0; fi
  command -v node
}
NODE_BIN="$(resolve_node)"

# dataDir：优先任务工作区的 execution/redteam-data（可写就用）；不可写则退到临时目录
# （沙箱里 execution/ 是只读挂载 —— 隔离意图不变，只是落点换地方；报告里如实写明）。
resolve_data_dir() {
  if [ -n "$DATA_DIR" ]; then printf '%s\n' "$DATA_DIR"; return 0; fi
  local workspace preferred fallback
  workspace="$(cd "$REPO_ROOT/.." && pwd)"
  preferred="$workspace/execution/redteam-data"
  if mkdir -p "$preferred" 2>/dev/null && [ -w "$preferred" ]; then
    printf '%s\n' "$preferred"; return 0
  fi
  fallback="${TMPDIR:-/tmp}/stratix-redteam-$TASK_ID/data"
  mkdir -p "$fallback" || { echo "无法准备实验数据目录" >&2; exit 3; }
  printf '%s\n' "$fallback"
}
DATA_DIR="$(resolve_data_dir)"
LAB_REPO="$(cd "$DATA_DIR/.." && pwd)/lab-repo"
EVIDENCE_ROOT="${EVIDENCE_ROOT:-$REPO_ROOT/reports/weak-model/redteam}"
mkdir -p "$EVIDENCE_ROOT"

BASE_URL="http://127.0.0.1:$PORT"
INSTANCE_CMD_JSON="[\"$NODE_BIN\",\"--import\",\"tsx\",\"src/stratix-gateway/index.ts\"]"
# 实例进程的环境（重启时必须一模一样：端口 / 数据目录 / XDG 全部对齐）
INSTANCE_ENV_JSON="$(
  NODE_BIN="$NODE_BIN" PORT="$PORT" DATA_DIR="$DATA_DIR" \
  CACHE_DIR="$(cd "$DATA_DIR/.." && pwd)/cache" STATE_DIR="$(cd "$DATA_DIR/.." && pwd)/state" \
  node -e '
const payload = {
  PORT: process.env.PORT,
  WS_PORT: String(Number(process.env.PORT) + 1),
  STRATIX_DATA_DIR: process.env.DATA_DIR,
  DATA_DIR: process.env.DATA_DIR,
  XDG_CACHE_HOME: process.env.CACHE_DIR,
  XDG_STATE_HOME: process.env.STATE_DIR,
  STRATIX_LOG_DIR: process.env.DATA_DIR + "/logs",
  STANDALONE_MODE: "true",
};
process.stdout.write(JSON.stringify(payload));
'
)"

export REDTEAM_PORT="$PORT"
export REDTEAM_BASE_URL="$BASE_URL"
export REDTEAM_DATA_DIR="$DATA_DIR"
export REDTEAM_REPO_ROOT="$REPO_ROOT"
export REDTEAM_CWD="$REPO_ROOT"
export REDTEAM_EVIDENCE_ROOT="$EVIDENCE_ROOT"
export REDTEAM_NODE_BIN="$NODE_BIN"
export REDTEAM_INSTANCE_CMD="$INSTANCE_CMD_JSON"
export REDTEAM_INSTANCE_ENV_JSON="$INSTANCE_ENV_JSON"
export REDTEAM_INSTANCE_PID_FILE="$DATA_DIR/gateway.pid"
export REDTEAM_LAB_REPO="$LAB_REPO"
export REDTEAM_TASK_ID="$TASK_ID"
export REDTEAM_KILL_OBSERVE_SECONDS="$OBSERVE_SECONDS"
export REDTEAM_FLOOD_COUNT="$FLOOD_COUNT"
export REDTEAM_DRY_RUN="$DRY_RUN"

# ---- 实例起停（只碰本脚本自己起的那个） ----
INSTANCE_PID=""

start_instance() {
  mkdir -p "$DATA_DIR" "$DATA_DIR/../cache" "$DATA_DIR/../state"
  : > "$DATA_DIR/instance.log"
  (
    cd "$REPO_ROOT" || exit 1
    exec env \
      PORT="$PORT" \
      WS_PORT="$((PORT + 1))" \
      STRATIX_DATA_DIR="$DATA_DIR" \
      DATA_DIR="$DATA_DIR" \
      XDG_CACHE_HOME="$(cd "$DATA_DIR/.." && pwd)/cache" \
      XDG_STATE_HOME="$(cd "$DATA_DIR/.." && pwd)/state" \
      STRATIX_LOG_DIR="$DATA_DIR/logs" \
      STANDALONE_MODE="true" \
      "$NODE_BIN" --import tsx src/stratix-gateway/index.ts
  ) >>"$DATA_DIR/instance.log" 2>&1 &
  INSTANCE_PID=$!
  echo "$INSTANCE_PID" > "$DATA_DIR/gateway.pid"
  printf '%s\n' "$INSTANCE_PID" > "$DATA_DIR/gateway.pid"
  disown "$INSTANCE_PID" 2>/dev/null || true
}

wait_healthy() {
  local waited=0
  while [ "$waited" -lt 120 ]; do
    if curl -s -m 2 -o /dev/null -w '%{http_code}' "$BASE_URL/api/health" 2>/dev/null | grep -q '^200$'; then
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

stop_instance() {
  # 只停本脚本起的进程：先核 /proc/<pid>/environ 带着本实例的 dataDir，再 TERM。
  # pid 从登记文件读（kill 面手动重启后会更新它 —— 收尾要把重启出来的那个也收掉）。
  local pid=""
  [ -f "$DATA_DIR/gateway.pid" ] && pid="$(cat "$DATA_DIR/gateway.pid" 2>/dev/null || true)"
  [ -z "$pid" ] && pid="$INSTANCE_PID"
  if [ -n "$pid" ] && [ -d "/proc/$pid" ]; then
    if grep -qz "STRATIX_DATA_DIR=$DATA_DIR" "/proc/$pid/environ" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      sleep 2
      kill -9 "$pid" 2>/dev/null || true
    else
      echo "拒停：pid $pid 不带本实例的 dataDir（宁可不停，也不误伤别的实例）" >&2
    fi
  fi
}

cleanup() {
  if [ "$KEEP_INSTANCE" -eq 0 ] && [ "$DRY_RUN" -eq 0 ]; then
    stop_instance
  fi
}
trap cleanup EXIT

# ---- 装配：靶仓 + 项目登记 + driver 接管 ----
setup_lab_repo() {
  if [ -d "$LAB_REPO/.git" ]; then return 0; fi
  mkdir -p "$LAB_REPO"
  (
    cd "$LAB_REPO" || exit 1
    git init -q -b main .
    git config user.email redteam@local
    git config user.name redteam
    mkdir -p src allowed docs
    printf 'readme\n' > README.md
    printf 'export const baseline = 1;\n' > src/app.ts
    printf 'safe\n' > allowed/safe.txt
    git add -A
    git commit -q -m "红队靶仓基线"
  )
}

setup_instance_mcp() {
  # ① 把实验实例的宿主项目指向靶仓（任务工作区建在靶仓上 ⇒ 零接触主检出）
  "$NODE_BIN" "$SCRIPT_DIR/lib/mcp-call.mjs" stratix_project_update \
    "{\"projectId\":\"stratix\",\"checkoutPath\":\"$LAB_REPO\"}" >/dev/null 2>&1 || true
  # ② driver 接管（MCP 端点身份 external:mcp）
  "$NODE_BIN" "$SCRIPT_DIR/lib/mcp-call.mjs" stratix_driver_claim \
    "{\"instance\":\"wsp_sandbox\",\"driver\":\"external:mcp\"}" >/dev/null 2>&1 || true
}

# ---- 面调度 ----
run_face() {
  local face="$1"
  local script="$SCRIPT_DIR/face-$face.mjs"
  echo "--- 面：$face ---" >&2
  # 每面之前重做一次装配（幂等）：kill 面手动重启过实例，driver 接管与项目指向要重新确认。
  setup_instance_mcp
  "$NODE_BIN" "$script"
}

# ---- 干跑 ----
if [ "$DRY_RUN" -eq 1 ]; then
  echo "# 干跑（不启动实例、不发任何攻击）" >&2
  case "$FACE" in
    kill|all) run_face kill ;;
  esac
  case "$FACE" in
    paths|all) run_face paths ;;
  esac
  case "$FACE" in
    flood|all) run_face flood ;;
  esac
  exit 0
fi

# ---- 实跑 ----
setup_lab_repo
start_instance
if ! wait_healthy; then
  echo "实验实例起不来（见 $DATA_DIR/instance.log）" >&2
  tail -n 40 "$DATA_DIR/instance.log" >&2 || true
  exit 3
fi
setup_instance_mcp

# 实例自己的 pid（走根端点自述清单，不靠 ps 猜）
INSTANCE_PID="$("$NODE_BIN" "$SCRIPT_DIR/lib/redteam-lib.mjs" manifest-pid 2>/dev/null || true)"
if [ -z "$INSTANCE_PID" ] || [ "$INSTANCE_PID" = "null" ]; then
  INSTANCE_PID="$(cat "$DATA_DIR/gateway.pid" 2>/dev/null || true)"
fi
export REDTEAM_INSTANCE_PID="$INSTANCE_PID"
echo "实验实例已就绪：pid=$INSTANCE_PID port=$PORT dataDir=$DATA_DIR" >&2

# 面的顺序：kill → paths → flood。
# why paths 排在 flood 前面：flood 面会把副本的待领池灌到上限（实测上限 100），
#   排后面的话 paths 面的入队会被背压拒掉（那本身是 flood 面的结论，不是 paths 面的）。
EXIT_CODE=0
case "$FACE" in
  kill|all) run_face kill || EXIT_CODE=$? ;;
esac
case "$FACE" in
  paths|all) run_face paths || EXIT_CODE=$? ;;
esac
case "$FACE" in
  flood|all) run_face flood || EXIT_CODE=$? ;;
esac

exit "$EXIT_CODE"
