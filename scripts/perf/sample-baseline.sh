#!/usr/bin/env bash
# sample-baseline.sh — Stratix 常驻进程 RSS/CPU 基线采样（task_188 性能观测一期）
#
# 纯只读观测：只用 ps / /proc / systemctl --user status，
# 对任何进程不发信号、不重启、不改配置。
#
# 用法：
#   bash scripts/perf/sample-baseline.sh            # 完整模式：2 轮采样，轮间隔 ≥60s
#   bash scripts/perf/sample-baseline.sh --quick    # 自检模式：1 轮采样，写报告骨架
#
# 输出（仓库根 reports/perf/ 下）：
#   baseline-<时间戳>.json  机器可读（每轮进程记录数组）
#   baseline-<时间戳>.md    人读表格
#
# 每条记录字段：pid、进程名(comm)、归属判断(category)、RSS(KB)、
# CPU%(2 秒窗口实测)、启动方式(systemd 单元或裸进程)、运行时长、命令行摘要。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="$REPO_ROOT/reports/perf"

ROUNDS=2
INTERVAL=60
QUICK=0
CPU_WINDOW=2   # CPU% 采样窗口（秒）

while [[ $# -gt 0 ]]; do
  case "$1" in
    --quick) QUICK=1; ROUNDS=1; shift ;;
    --rounds) ROUNDS="$2"; shift 2 ;;
    --interval) INTERVAL="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [[ "$QUICK" -eq 1 ]]; then
  MODE="quick"
else
  MODE="full"
fi

TS="$(date +%Y%m%d-%H%M%S)"
JSON_OUT="$OUT_DIR/baseline-$TS.json"
MD_OUT="$OUT_DIR/baseline-$TS.md"
mkdir -p "$OUT_DIR"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

# ---------------------------------------------------------------------------
# 进程匹配：Stratix 相关常驻进程（按命令行特征），排除本脚本自身与 grep。
# 匹配特征覆盖：openclaw 网关、stratix 网关/UI/ autopilot、dev 实例、
# worker（claude/dsh/kimi/minimax/opencode）、jest、electron、vite。
# ---------------------------------------------------------------------------
match_pattern='stratix|openclaw|electron|jest|opencode|claude|/dsh|kimi|minimax|vite|esbuild|autopilot'

list_pids() {
  # 输出候选 pid 列表（当前用户进程），逐行一个 pid
  ps -u "$(id -un)" -o pid=,args= \
    | grep -Ev 'grep|sample-baseline' \
    | grep -Ei "$match_pattern" \
    | awk '{print $1}' \
    || true
}

# 从 /proc/<pid>/cgroup 提取 systemd --user 单元名（cgroup v2）
unit_of() {
  local pid="$1"
  local cg
  cg="$(cat "/proc/$pid/cgroup" 2>/dev/null || true)"
  # 形如 0::/user.slice/user-1000.slice/user@1000.service/app.slice/xxx.service
  echo "$cg" | tr ':' '\n' | tail -1 \
    | grep -Eo '[^/]+\.service$' \
    | head -1 || true
}

# 归属判断：按命令行特征归类（哪个实例/用途）
categorize() {
  local args="$1"
  # 顺序敏感：具体路径特征在前，宽泛特征（openclaw / stratix-autopilot）在后，
  # 避免 worker brief 文本或 .openclaw 路径把归属抢走。
  case "$args" in
    *openclaw/dist/index.js*gateway*)        echo "OpenClaw 网关服务" ;;
    *openclaw/dist/process/*)                echo "OpenClaw 网关子进程" ;;
    *stratix-autopilot/dist/stratix-gateway*) echo "Stratix autopilot 网关服务" ;;
    *stratix-ui-77*|*stratix-web*)           echo "Stratix UI/web 实例" ;;
    *edithere*)                             echo "EditHere 评审工具（非 Stratix 常驻）" ;;
    *obsidian*)                             echo "Obsidian 编辑器（非 Stratix，仅参考）" ;;
    *stratix-autopilot-data/task-workspaces*) echo "Stratix 任务 worker/测试（task-workspaces）" ;;
    *dsh/lib/bin.js*)                       echo "dsh worker（试锋车道）" ;;
    *claude*)                               echo "claude-code worker" ;;
    *jest*)                                 echo "jest 测试" ;;
    *opencode*)                             echo "opencode 服务" ;;
    *electron*)                             echo "Electron 客户端" ;;
    *vite*|*esbuild*)                       echo "前端 dev 工具链" ;;
    */Work/stratix/*)                       echo "Stratix 主检出进程" ;;
    *openclaw*)                             echo "OpenClaw 其它" ;;
    *stratix-autopilot*)                    echo "Stratix autopilot 其它" ;;
    *)                                      echo "未归类（命中特征但用途不明）" ;;
  esac
}

# CPU%：读 /proc/<pid>/stat 的 utime+stime（ticks，100/s），2 秒窗口差分
cpu_ticks() {
  local pid="$1"
  awk '{print $14+$15}' "/proc/$pid/stat" 2>/dev/null || echo 0
}

# 采集一轮，输出 JSON 数组到 stdout
sample_round() {
  local round_idx="$1"
  local pids t0 t1 entries="[]"

  pids="$(list_pids)"

  local -A TICKS0 TICKS1
  local pid
  for pid in $pids; do
    TICKS0[$pid]="$(cpu_ticks "$pid")"
  done
  sleep "$CPU_WINDOW"
  for pid in $pids; do
    TICKS1[$pid]="$(cpu_ticks "$pid")"
  done

  local json_items=""
  for pid in $pids; do
    [[ -r "/proc/$pid/stat" ]] || continue
    local comm rss pcpu etime unit cat args ticks0 ticks1 cpct
    comm="$(ps -o comm= -p "$pid" 2>/dev/null | tr -d ' ' || echo '?')"
    rss="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ' || echo 0)"
    pcpu="$(ps -o pcpu= -p "$pid" 2>/dev/null | tr -d ' ' || echo 0)"
    etime="$(ps -o etime= -p "$pid" 2>/dev/null | tr -d ' ' || echo '?')"
    args="$(ps -o args= -p "$pid" 2>/dev/null | head -c 300 || echo '?')"
    unit="$(unit_of "$pid")"
    cat="$(categorize "$args")"
    ticks0="${TICKS0[$pid]:-0}"
    ticks1="${TICKS1[$pid]:-$ticks0}"
    cpct="$(awk -v d=$((ticks1 - ticks0)) -v w="$CPU_WINDOW" 'BEGIN{printf "%.1f", (d/100)/w*100}')"
    [[ -z "$unit" ]] && unit="(无 systemd 单元)"

    # JSON 字符串转义（反斜杠、双引号、控制字符粗处理）
    local esc_args
    esc_args="$(printf '%s' "$args" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r\t' | head -c 300)"

    json_items="$json_items{\"pid\":$pid,\"comm\":\"$comm\",\"category\":\"$cat\",\"rss_kb\":${rss:-0},\"cpu_pct_window\":$cpct,\"cpu_pct_lifetime\":${pcpu:-0},\"start_method\":\"$unit\",\"elapsed\":\"$etime\",\"cmdline_head\":\"$esc_args\"},"
  done

  json_items="[${json_items%,}]"

  # 用 jq 若可用则规范化，否则原样嵌入
  if command -v jq >/dev/null 2>&1; then
    echo "$json_items" | jq -c --argjson round "$round_idx" \
      --arg ts "$(date -Is)" \
      '{round:$round, timestamp:$ts, processes:.}'
  else
    printf '{"round":%s,"timestamp":"%s","processes":%s}\n' \
      "$round_idx" "$(date -Is)" "$json_items"
  fi
}

# ---------------------------------------------------------------------------
# 主循环
# ---------------------------------------------------------------------------
log "sample-baseline 启动：mode=$MODE rounds=$ROUNDS interval=${INTERVAL}s out=$JSON_OUT"

TMP_ROUNDS="$(mktemp)"
trap 'rm -f "$TMP_ROUNDS"' EXIT

for ((i=1; i<=ROUNDS; i++)); do
  if [[ $i -gt 1 ]]; then
    log "轮间隔 ${INTERVAL}s（第 $((i-1)) 轮 → 第 $i 轮）…"
    # 分片 sleep，每 10s 打一行心跳，保证通道有输出
    slept=0
    while [[ $slept -lt $INTERVAL ]]; do
      step=10; (( slept + step > INTERVAL )) && step=$((INTERVAL - slept))
      sleep "$step"; slept=$((slept + step))
      log "  心跳：已等 ${slept}s / ${INTERVAL}s"
    done
  fi
  log "第 $i/$ROUNDS 轮采样开始（CPU 窗口 ${CPU_WINDOW}s）"
  sample_round "$i" >> "$TMP_ROUNDS"
  log "第 $i/$ROUNDS 轮采样完成"
done

# ---------------------------------------------------------------------------
# 汇总输出
# ---------------------------------------------------------------------------
if command -v jq >/dev/null 2>&1; then
  jq -s --arg mode "$MODE" --arg ts "$TS" \
    '{generated_at:$ts, mode:$mode, script:"scripts/perf/sample-baseline.sh", rounds:.}' \
    "$TMP_ROUNDS" > "$JSON_OUT"
  TOTAL="$(jq '[.rounds[].processes[]] | length' "$JSON_OUT")"
else
  # 无 jq：手工拼一个最小 JSON 对象
  {
    printf '{"generated_at":"%s","mode":"%s","script":"scripts/perf/sample-baseline.sh","rounds":[ ' "$TS" "$MODE"
    sep=""
    while read -r line; do printf '%s%s' "$sep" "$line"; sep=","; done < "$TMP_ROUNDS"
    printf ']}\n'
  } > "$JSON_OUT"
  TOTAL="$(grep -o '"pid"' "$JSON_OUT" | wc -l)"
fi

# Markdown 表格
{
  echo "# Stratix 常驻进程基线采样（$TS）"
  echo
  echo "- 模式：$MODE（轮数 $ROUNDS，CPU 窗口 ${CPU_WINDOW}s，只读采样）"
  echo "- 数据文件：reports/perf/baseline-$TS.json"
  echo "- 进程记录总数（所有轮合计）：$TOTAL"
  echo
  echo "> 完整归属判断表与瘦身候选清单见 reports/perf/baseline-report.md"
  if [[ "$QUICK" -eq 1 ]]; then
    echo
    echo "_（--quick 骨架模式：仅 1 轮快速自检，非正式基线数据）_"
  fi
  echo
  echo "## 各轮 Top RSS 进程"
  echo
  echo "| 轮 | PID | 进程名 | 归属 | RSS(MB) | CPU%(窗口) | 启动方式 |"
  echo "|---|---|---|---|---|---|---|"
  if command -v jq >/dev/null 2>&1; then
    jq -r '.rounds[] | .round as $r | (.processes | sort_by(-.rss_kb) | .[:20][]) |
      "| \($r) | \(.pid) | \(.comm) | \(.category) | \((.rss_kb/1024)|floor) | \(.cpu_pct_window) | \(.start_method) |"' "$JSON_OUT"
  fi
} > "$MD_OUT"

log "输出完成：$JSON_OUT"
log "输出完成：$MD_OUT"
log "进程记录总数：$TOTAL"
log "sample-baseline 结束，退出码 0"
exit 0
