#!/usr/bin/env bash
# scripts/verify-clean-install.sh —— 干净安装 boot 验收（干净目录 npm install → 真起 gateway → /health）
#
# 依据：docs/design/mcp-surface-final-spec.md §7.2「干净安装 boot（0.1.4 教训入纪律）」。
# 本脚本是这条验收的**可复跑**落点，两个模式：
#
#   模式一（全链实跑，缺省）：
#     ① 隔离副本：把本仓拷到 /tmp/stratix-boot-<ts>-XXXXXX/src（排除 .git）；node_modules 沿用
#        共享检出的**只读**软链（本脚本不在任何共享检出里跑 npm ci / npm install）。
#        src/{electron,hud,world,spike} 四面是物理出树到 world 仓的软链面，worktree 里不存在 ⇒
#        按仓内既有事实源 scripts/sync-dev-fallback.mjs 物化（物化只发生在隔离副本里）。
#     ② 构建：npm run build:backend（产物只落隔离副本，不落共享检出）。
#     ③ 打包：scripts/repo-split/pack-server.mjs --public → stratix-<version>.tgz
#        （公开包 manifest：沿用根仓 bin 接线 bin/stratix.js 与根仓版本/engines，
#          运行时依赖全是 registry 包；仓内两个包以产物副本内嵌）。
#     ④ 净目录安装：npm install --prefix <隔离目录>/app <tarball>
#        （真解包 + 真装依赖 + 建 .bin 软链；消费方 package.json 全新生成 ⇒ 净目录）。
#     ⑤ 起服务：<隔离目录>/app/node_modules/.bin/stratix start（现有 start 路由，不发明新命令），
#        PORT=7841、WS_PORT=7842、dataDir=<隔离目录>/data、独立进程组（setsid）。
#     ⑥ 探活：curl 轮询 http://127.0.0.1:7841/health（≤90s），响应落 health.json。
#     ⑦ 收尾：整组 SIGTERM 杀净 + 进程真退出 + 端口释放核对。
#     ⑧ 证据：reports/weak-model/boot-verify/<ts>/{install.log（尾 50 行）, boot.log, health.json}
#        —— 证据一律落 worktree 内（/tmp 不跨调用持久）。
#
#   模式二（--assert-evidence <证据目录>）：
#     校验证据三件套齐全、health.json 可解析且含 commit 字段（40 位十六进制）、health 状态 ok、
#     boot.log 无崩溃痕迹 ⇒ 退出码 0；不重装、不重跑（快速门用）。
#
# 退出码：0 = 通过；非 0 = 阶段失败（阶段名 + 阶段码打在 stderr）：
#   2 用法错误 / 10 prepare / 11 pack / 12 install / 13 boot / 14 health / 15 shutdown
#   / 16 assert / 17 evidence
#
# 术语：口径见 docs/UBIQUITOUS-LANGUAGE.md（验收 / 留证 / 门禁）。

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WORKTREE="$(cd -- "$SCRIPT_DIR/.." && pwd)"

PORT=7841
WS_PORT=7842
HEALTH_TIMEOUT_SEC=90
SHUTDOWN_TIMEOUT_SEC=20
MODE=full
EVIDENCE_DIR=""
TARBALL_OVERRIDE=""
KEEP_TMP=0
TS="$(date +%Y%m%d-%H%M%S)"

# 禁碰端口：owner 的 dev 实例与链路默认端口（7723 / 7724 / 7725 / 7524 / 7525）。
FORBIDDEN_PORTS="7524 7525 7723 7724 7725 8080"

BOOT_ROOT=""
SRC_DIR=""
APP_DIR=""
DATA_DIR=""
TARBALL=""
COMMIT=""
SERVICE_PID=""
INSTALL_MS=0
BOOT_MS=0

log() { printf '[verify-clean-install] %s\n' "$*"; }
log_stage() { printf '[verify-clean-install] 阶段「%s」开始\n' "$*"; }

stage_fail() {
  local stage="$1" code="$2"
  shift 2
  printf '[verify-clean-install] 阶段「%s」失败（退出码 %s）：%s\n' "$stage" "$code" "$*" >&2
  exit "$code"
}

usage() {
  cat <<'EOF'
用法：
  scripts/verify-clean-install.sh                        模式一：全链实跑（干净目录 install → 起服务 → /health）
  scripts/verify-clean-install.sh --assert-evidence <dir> 模式二：断言既有证据（不重装）

选项：
  --assert-evidence <dir>  模式二；证据目录（含 install.log / boot.log / health.json）
  --tarball <path>         模式一：直接装既有 tarball（跳过副本/构建/打包三步）
  --port <n>               HTTP 端口（缺省 7841；禁碰清单外的端口）
  --ws-port <n>            WebSocket 端口（缺省 7842）
  --evidence-dir <dir>     证据落点（缺省 <worktree>/reports/weak-model/boot-verify/<时间戳>）
  --keep                   保留 /tmp 隔离目录（调试用；缺省收尾删掉）
  -h, --help               本帮助

环境变量：
  STRATIX_WORLD_PATH           world 仓路径（物化 src/{electron,hud,world,spike} 兜底面用）
  STRATIX_DEV_FALLBACK_CACHE   已物化的 .dev-fallback 缓存路径（world 仓不可达时的退路）
EOF
}

# 端口是否有人听（bash 内建 /dev/tcp 探针；不依赖 ss）。
port_open() {
  local port="$1"
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    return 0
  fi
  return 1
}

# 进程是否还活着（僵尸不算活着：/proc/<pid>/stat 第 3 字段是状态位）。
proc_alive() {
  local pid="$1" state
  [ -n "$pid" ] || return 1
  [ -d "/proc/$pid" ] || return 1
  state="$(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null || echo Z)"
  [ "$state" != "Z" ] && return 0
  return 1
}

# ---------------------------------------------------------------- 阶段：prepare

# 物化 world 兜底面：四面（electron/hud/world/spike）物理出树到 world 仓，主仓侧是软链；
# worktree 里不存在 ⇒ 副本里必须物化，否则 tsc 报 TS2307（如 ../../hud/screens/…）。
materialize_fallback() {
  local face need=0
  for face in electron hud world spike; do
    [ -e "$SRC_DIR/src/$face" ] || need=1
  done
  if [ "$need" -eq 0 ]; then
    log "world 兜底面已在位（无需物化）"
    return 0
  fi

  local world="" cand
  for cand in "${STRATIX_WORLD_PATH:-}" "$WORKTREE/../stratix-world" "/home/hotjp/Work/stratix-world"; do
    if [ -n "$cand" ] && [ -d "$cand/src" ]; then
      world="$cand"
      break
    fi
  done
  if [ -n "$world" ]; then
    log "物化 world 兜底面：$world"
    ( cd "$SRC_DIR" && node scripts/sync-dev-fallback.mjs --world "$world" ) > "$BOOT_ROOT/fallback.log" 2>&1
    if [ $? -ne 0 ]; then
      tail -n 20 "$BOOT_ROOT/fallback.log" >&2
      stage_fail prepare 10 "world 兜底面物化失败（world=$world）"
    fi
  else
    local cache="" c
    for c in "${STRATIX_DEV_FALLBACK_CACHE:-}" "/home/hotjp/Work/stratix-autopilot/.dev-fallback"; do
      if [ -n "$c" ] && [ -d "$c/src" ]; then
        cache="$c"
        break
      fi
    done
    if [ -z "$cache" ]; then
      stage_fail prepare 10 "找不到 world 兜底面来源（设 STRATIX_WORLD_PATH 或 STRATIX_DEV_FALLBACK_CACHE）"
    fi
    log "复制已物化的兜底面缓存：$cache"
    rsync -a "$cache/" "$SRC_DIR/.dev-fallback/" || stage_fail prepare 10 "兜底面缓存拷贝失败"
  fi

  for face in electron hud world spike; do
    if [ ! -e "$SRC_DIR/src/$face" ]; then
      ln -s "../.dev-fallback/src/$face" "$SRC_DIR/src/$face" \
        || stage_fail prepare 10 "兜底面软链建立失败：$face"
    fi
  done
}

prepare_stage() {
  log_stage "prepare"
  BOOT_ROOT="$(mktemp -d "/tmp/stratix-boot-${TS}-XXXXXX")" || stage_fail prepare 10 "mktemp 建隔离目录失败"
  SRC_DIR="$BOOT_ROOT/src"
  mkdir -p "$SRC_DIR"
  log "隔离目录：$BOOT_ROOT"

  # 拷贝本仓（排除 .git；node_modules 是指向共享检出的软链 ⇒ rsync 按软链原样带走，只读消费）
  rsync -a --exclude='.git' --exclude='.stratix-scratch' "$WORKTREE/" "$SRC_DIR/" \
    || stage_fail prepare 10 "隔离副本拷贝失败"

  materialize_fallback

  ( cd "$SRC_DIR" && npm run build:backend ) > "$BOOT_ROOT/build.log" 2>&1
  local rc=$?
  if [ $rc -ne 0 ]; then
    tail -n 20 "$BOOT_ROOT/build.log" >&2
    stage_fail prepare 10 "后端构建失败（退出码 $rc），详见 $BOOT_ROOT/build.log"
  fi
  [ -f "$SRC_DIR/dist/stratix-gateway/index.js" ] \
    || stage_fail prepare 10 "构建产物缺失：dist/stratix-gateway/index.js"
  log "后端构建完成（$SRC_DIR/dist/stratix-gateway/index.js）"
}

# ---------------------------------------------------------------- 阶段：pack

pack_stage() {
  log_stage "pack"
  local outdir="$BOOT_ROOT/pack"
  mkdir -p "$outdir"
  ( cd "$SRC_DIR" && node scripts/repo-split/pack-server.mjs --public --out-dir "$outdir" ) \
    > "$BOOT_ROOT/pack.log" 2>&1
  local rc=$?
  if [ $rc -ne 0 ]; then
    tail -n 20 "$BOOT_ROOT/pack.log" >&2
    stage_fail pack 11 "打包失败（退出码 $rc），详见 $BOOT_ROOT/pack.log"
  fi
  TARBALL="$(ls -1 "$outdir"/*.tgz 2>/dev/null | head -n 1)"
  [ -n "$TARBALL" ] || stage_fail pack 11 "打包产物（*.tgz）缺失"
  log "tarball：$TARBALL"
}

# ---------------------------------------------------------------- 阶段：install

install_stage() {
  log_stage "install"
  APP_DIR="$BOOT_ROOT/app"
  mkdir -p "$APP_DIR"
  # 净目录消费方：全新 package.json（无任何预置依赖）
  printf '{\n  "name": "stratix-clean-install-probe",\n  "version": "0.0.0",\n  "private": true,\n  "description": "干净安装 boot 验收用的一次性消费方"\n}\n' \
    > "$APP_DIR/package.json"

  local start end rc
  start="$(date +%s%3N)"
  ( cd "$APP_DIR" && npm install --prefix "$APP_DIR" --no-audit --no-fund "$TARBALL" ) \
    > "$BOOT_ROOT/install.log" 2>&1
  rc=$?
  end="$(date +%s%3N)"
  INSTALL_MS=$(( end - start ))
  if [ $rc -ne 0 ]; then
    tail -n 30 "$BOOT_ROOT/install.log" >&2
    stage_fail install 12 "npm install 失败（退出码 $rc），详见 $BOOT_ROOT/install.log"
  fi
  [ -x "$APP_DIR/node_modules/.bin/stratix" ] \
    || stage_fail install 12 "安装后缺 bin 软链：node_modules/.bin/stratix"
  log "安装耗时：${INSTALL_MS} ms"
}

# ---------------------------------------------------------------- 阶段：boot

boot_stage() {
  log_stage "boot"
  DATA_DIR="$BOOT_ROOT/data"
  mkdir -p "$DATA_DIR/logs"

  local bin="$APP_DIR/node_modules/.bin/stratix"
  local pidfile="$BOOT_ROOT/service.pid"

  # 运行身份：装出来的包没有 .git ⇒ commit 读不到 ⇒ 显式注入**打包源树**的 HEAD（40 位十六进制）。
  COMMIT="$(git -C "$WORKTREE" rev-parse HEAD 2>/dev/null || true)"
  if ! printf '%s' "$COMMIT" | grep -Eq '^[0-9a-f]{40}$'; then
    COMMIT=""
    log "取不到源树 HEAD ⇒ 运行身份的 commit 字段将如实为 null"
  fi

  local -a envargs=(
    "PORT=$PORT"
    "WS_PORT=$WS_PORT"
    "STRATIX_DATA_DIR=$DATA_DIR"
    "STRATIX_LOG_DIR=$DATA_DIR/logs"
  )
  [ -n "$COMMIT" ] && envargs+=("STRATIX_GIT_COMMIT=$COMMIT")

  # setsid ⇒ 独立进程组 ⇒ 收尾能整组杀（不留孤儿）。
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$pidfile" env "${envargs[@]}" "$bin" start \
    > "$BOOT_ROOT/boot.log" 2>&1 &
  local launcher=$!

  local i=0
  while [ $i -lt 50 ]; do
    if [ -s "$pidfile" ]; then
      SERVICE_PID="$(tr -dc '0-9' < "$pidfile")"
      break
    fi
    sleep 0.2
    i=$(( i + 1 ))
  done
  [ -n "$SERVICE_PID" ] || {
    tail -n 20 "$BOOT_ROOT/boot.log" >&2
    stage_fail boot 13 "服务 pid 落不下来（launcher=$launcher）"
  }
  BOOT_START_MS="$(date +%s%3N)"
  log "服务 pid：$SERVICE_PID（http $PORT / ws $WS_PORT，dataDir $DATA_DIR）"
}

# ---------------------------------------------------------------- 阶段：health

health_stage() {
  log_stage "health"
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SEC ))
  local ok=0
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if ! proc_alive "$SERVICE_PID"; then
      tail -n 30 "$BOOT_ROOT/boot.log" >&2
      stage_fail health 14 "服务进程（pid $SERVICE_PID）在探活期间退出"
    fi
    if curl -fsS --max-time 5 "http://127.0.0.1:$PORT/health" -o "$BOOT_ROOT/health.json" 2>/dev/null; then
      ok=1
      break
    fi
    sleep 1
  done
  if [ "$ok" -ne 1 ]; then
    tail -n 30 "$BOOT_ROOT/boot.log" >&2
    stage_fail health 14 "${HEALTH_TIMEOUT_SEC}s 内 /health 未就绪"
  fi
  BOOT_MS=$(( $(date +%s%3N) - BOOT_START_MS ))
  log "启动到 /health 200：${BOOT_MS} ms"

  node -e '
const fs = require("fs");
let raw = "";
try { raw = fs.readFileSync(process.argv[1], "utf8"); } catch (e) { console.error("读不出 health.json：" + e.message); process.exit(1); }
let j = null;
try { j = JSON.parse(raw); } catch (e) { console.error("health.json 不是合法 JSON：" + e.message); process.exit(2); }
if (!j || typeof j !== "object" || Array.isArray(j)) { console.error("health.json 不是 JSON 对象"); process.exit(3); }
if (!("commit" in j)) { console.error("health.json 缺 commit 字段"); process.exit(4); }
if (j.status !== "ok") { console.error("health.json 的 status 不是 ok：" + JSON.stringify(j.status)); process.exit(5); }
console.log("[verify-clean-install] health.json：status=ok commit=" + JSON.stringify(j.commit));
' "$BOOT_ROOT/health.json" || stage_fail health 14 "health.json 不可解析 / 缺 commit 字段 / status 非 ok"
}

# ---------------------------------------------------------------- 阶段：shutdown

shutdown_stage() {
  log_stage "shutdown"
  kill -TERM -- "-$SERVICE_PID" 2>/dev/null || kill -TERM "$SERVICE_PID" 2>/dev/null || true
  local deadline=$(( $(date +%s) + SHUTDOWN_TIMEOUT_SEC ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    proc_alive "$SERVICE_PID" || break
    sleep 0.5
  done
  if proc_alive "$SERVICE_PID"; then
    kill -KILL -- "-$SERVICE_PID" 2>/dev/null || kill -KILL "$SERVICE_PID" 2>/dev/null || true
    sleep 1
  fi
  if proc_alive "$SERVICE_PID"; then
    stage_fail shutdown 15 "服务进程杀不净（pid $SERVICE_PID）"
  fi
  wait 2>/dev/null || true
  if port_open "$PORT"; then
    stage_fail shutdown 15 "端口 $PORT 未释放"
  fi
  log "服务已杀净（pid $SERVICE_PID），端口 $PORT 已释放"
}

# ---------------------------------------------------------------- 阶段：evidence

evidence_stage() {
  log_stage "evidence"
  if [ -z "$EVIDENCE_DIR" ]; then
    EVIDENCE_DIR="$WORKTREE/reports/weak-model/boot-verify/$TS"
  fi
  mkdir -p "$EVIDENCE_DIR" || stage_fail evidence 17 "证据目录建不出来：$EVIDENCE_DIR"

  tail -n 50 "$BOOT_ROOT/install.log" > "$EVIDENCE_DIR/install.log"

  {
    printf '# stratix-clean-install 验收元信息\n'
    printf '# timestamp=%s\n' "$TS"
    printf '# service_pid=%s\n' "$SERVICE_PID"
    printf '# port=%s ws_port=%s\n' "$PORT" "$WS_PORT"
    printf '# data_dir=%s\n' "$DATA_DIR"
    printf '# tarball=%s\n' "$TARBALL"
    printf '# commit=%s\n' "$COMMIT"
    printf '# install_ms=%s boot_ms=%s\n' "$INSTALL_MS" "$BOOT_MS"
    printf '# ---- 服务日志原样（下方起）----\n'
    cat "$BOOT_ROOT/boot.log"
  } > "$EVIDENCE_DIR/boot.log"

  cp "$BOOT_ROOT/health.json" "$EVIDENCE_DIR/health.json"
  log "证据目录：$EVIDENCE_DIR"
}

# ---------------------------------------------------------------- 模式二：assert

assert_stage() {
  log_stage "assert"
  local dir="$EVIDENCE_DIR"
  if [ -z "$dir" ]; then
    printf '用法错误：--assert-evidence 需要目录参数\n' >&2
    exit 2
  fi
  [ -d "$dir" ] || stage_fail assert 16 "证据目录不存在：$dir"

  local f
  for f in install.log boot.log health.json; do
    [ -s "$dir/$f" ] || stage_fail assert 16 "证据文件缺失或为空：$dir/$f"
  done

  node -e '
const fs = require("fs");
const path = process.argv[1];
let raw = "";
try { raw = fs.readFileSync(path, "utf8"); } catch (e) { console.error("读不出 health.json：" + e.message); process.exit(1); }
let j = null;
try { j = JSON.parse(raw); } catch (e) { console.error("health.json 不是合法 JSON：" + e.message); process.exit(2); }
if (!j || typeof j !== "object" || Array.isArray(j)) { console.error("health.json 不是 JSON 对象"); process.exit(3); }
if (!("commit" in j)) { console.error("health.json 缺 commit 字段"); process.exit(4); }
if (typeof j.commit !== "string" || !/^[0-9a-f]{40}$/.test(j.commit)) {
  console.error("commit 不是 40 位十六进制：" + JSON.stringify(j.commit));
  process.exit(5);
}
if (j.status !== "ok") { console.error("health.json 的 status 不是 ok：" + JSON.stringify(j.status)); process.exit(6); }
console.log("[verify-clean-install] health.json 断言通过：status=ok commit=" + j.commit);
' "$dir/health.json" || stage_fail assert 16 "health.json 断言失败（细节见上）"

  if grep -qiE 'crash|uncaughtException|Segmentation fault' "$dir/boot.log"; then
    grep -inE 'crash|uncaughtException|Segmentation fault' "$dir/boot.log" | head -n 5 >&2
    stage_fail assert 16 "boot.log 里有崩溃痕迹"
  fi

  log "证据断言通过：$dir"
}

# ---------------------------------------------------------------- 退出兜底

# 任何阶段失败退出时都必须把服务杀净（不留孤儿进程、不占端口）。
# why 放 EXIT trap：阶段失败走 stage_fail ⇒ exit ⇒ 没走完 shutdown 阶段。
cleanup_on_exit() {
  local rc=$?
  trap - EXIT
  if [ -n "$SERVICE_PID" ] && proc_alive "$SERVICE_PID"; then
    kill -TERM -- "-$SERVICE_PID" 2>/dev/null || kill -TERM "$SERVICE_PID" 2>/dev/null || true
    local i=0
    while [ $i -lt 20 ] && proc_alive "$SERVICE_PID"; do
      sleep 0.5
      i=$(( i + 1 ))
    done
    if proc_alive "$SERVICE_PID"; then
      kill -KILL -- "-$SERVICE_PID" 2>/dev/null || kill -KILL "$SERVICE_PID" 2>/dev/null || true
    fi
    printf '[verify-clean-install] 退出兜底：已杀净服务进程（pid %s）\n' "$SERVICE_PID" >&2
  fi
  exit "$rc"
}
trap cleanup_on_exit EXIT

# ---------------------------------------------------------------- 主流程

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --assert-evidence)
        [ $# -ge 2 ] || { printf '用法错误：--assert-evidence 缺目录参数\n' >&2; exit 2; }
        MODE=assert
        EVIDENCE_DIR="$2"
        shift 2
        ;;
      --tarball)
        [ $# -ge 2 ] || { printf '用法错误：--tarball 缺路径参数\n' >&2; exit 2; }
        TARBALL_OVERRIDE="$2"
        shift 2
        ;;
      --port)
        [ $# -ge 2 ] || { printf '用法错误：--port 缺端口\n' >&2; exit 2; }
        PORT="$2"
        shift 2
        ;;
      --ws-port)
        [ $# -ge 2 ] || { printf '用法错误：--ws-port 缺端口\n' >&2; exit 2; }
        WS_PORT="$2"
        shift 2
        ;;
      --evidence-dir)
        [ $# -ge 2 ] || { printf '用法错误：--evidence-dir 缺目录\n' >&2; exit 2; }
        EVIDENCE_DIR="$2"
        shift 2
        ;;
      --keep)
        KEEP_TMP=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        printf '未知参数：%s\n' "$1" >&2
        usage >&2
        exit 2
        ;;
    esac
  done

  local p
  for p in $FORBIDDEN_PORTS; do
    if [ "$PORT" = "$p" ] || [ "$WS_PORT" = "$p" ]; then
      printf '拒绝执行：端口 %s 在禁碰清单（%s）里\n' "$p" "$FORBIDDEN_PORTS" >&2
      exit 2
    fi
  done

  if [ "$MODE" = "assert" ]; then
    assert_stage
    printf '[verify-clean-install] 验收通过（模式二·证据断言）\n'
    exit 0
  fi

  if port_open "$PORT"; then
    printf '拒绝执行：端口 %s 已被占用（换端口或先处理旧实例）\n' "$PORT" >&2
    exit 2
  fi

  if [ -n "$TARBALL_OVERRIDE" ]; then
    TARBALL="$(cd -- "$(dirname -- "$TARBALL_OVERRIDE")" && pwd)/$(basename -- "$TARBALL_OVERRIDE")"
    [ -f "$TARBALL" ] || stage_fail prepare 10 "tarball 不存在：$TARBALL"
    BOOT_ROOT="$(mktemp -d "/tmp/stratix-boot-${TS}-XXXXXX")" || stage_fail prepare 10 "mktemp 建隔离目录失败"
    SRC_DIR="$BOOT_ROOT/src"
    log "使用既有 tarball：$TARBALL（跳过副本/构建/打包）"
  else
    prepare_stage
    pack_stage
  fi

  install_stage
  boot_stage
  health_stage
  shutdown_stage
  evidence_stage

  if [ "$KEEP_TMP" -eq 1 ]; then
    log "保留隔离目录（--keep）：$BOOT_ROOT"
  else
    case "$BOOT_ROOT" in
      /tmp/stratix-boot-*) rm -rf "$BOOT_ROOT" ;;
      *) log "隔离目录路径异常，不自动删除：$BOOT_ROOT" ;;
    esac
  fi

  printf '[verify-clean-install] 验收通过（模式一·全链实跑）：install_ms=%s boot_ms=%s 证据=%s\n' \
    "$INSTALL_MS" "$BOOT_MS" "$EVIDENCE_DIR"
  exit 0
}

main "$@"
