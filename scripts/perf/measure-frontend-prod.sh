#!/usr/bin/env bash
# 前端生产形态两腿测量驱动（vite 生产静态面 + electron 生产形态）—— 只测量，不优化。
#
# 用法：
#   scripts/perf/measure-frontend-prod.sh static  <round>   # 腿 A：vite 生产静态面（prod 网关代发）
#   scripts/perf/measure-frontend-prod.sh electron <round>   # 腿 B：electron 生产形态（file:// 读静态面）
#
# 量纲口径（与 reports/perf/baseline-2026-12-26.md §2 逐项同源，零发明）：
#   · RSS   = /proc/<pid>/status 的 VmRSS（kB ÷1024 → MB）
#   · PSS   = /proc/<pid>/smaps_rollup 的 Pss（共享页按映射者均摊）
#   · CPU%  = 区间差分 Δ(utime+stime) ÷ 区间墙钟（单核百分比，>100 = 多核并行）
#   · 采样  = 仓库既有 scripts/perf/sample-rss-cpu.mjs（时间序列 + 树合计 + summary JSON）
#             + 仓库既有 scripts/perf/proc-sample.sh（PSS / 线程 / anon / file）
#   · 就绪门 = GET /health 200 **且** GET /api/health 的 booted === true
#             （静态腿再加：GET / 命中构建产物 index.html、GET 该产物引用的资源文件 200）
#   · 静置  = 就绪后 20s（吸收启动期一次性开销）
#   · 收尾  = 按环境变量标记认领（不按命令行匹配 ⇒ 不误伤别人的实例）⇒ SIGTERM 进程组 ⇒ SIGKILL 兜底
#             ⇒ 端口释放核对 ⇒ 合同残留核对（pgrep -f "electron . --config electron.config.json"）
#
# 纪律（对齐派单硬口径）：
#   1. 独立端口 + 独立 dataDir/XDG 目录（落工作区 gitignored 的 tmp/ 下）；
#   2. 全程只读观测：只发 GET，不改任何任务状态；
#   3. electron 用独立 user-data-dir（/tmp 下自建），XDG_RUNTIME_DIR=/run/user/1000、
#      WAYLAND_DISPLAY=wayland-1 按 baseline-2026-12-15.md §9.4 原样；
#   4. 腿 B 启动前必须确认 7523-7530 无监听 —— electron 主进程会扫这些端口找 dev server，
#      有监听就改走 http://（那就测成 dev 形态了，腿就废了）⇒ 该腿直接报错退出，不拿错形态充数；
#   5. 腿 B 自带的 7524 后端用**独立标记**起（与 electron 树分开认领）⇒ 采样树里不含后端进程；
#      后端**不开** STRATIX_SERVE_FRONTEND —— 否则 electron 的 dev 端口扫描会命中它，
#      主进程就会改走 http:// 而不是本地 file://（测的形态就错了）。
set -euo pipefail

LEG="${1:-}"
ROUND="${2:-1}"
if [ "${LEG}" != "static" ] && [ "${LEG}" != "prodctl" ] && [ "${LEG}" != "electron" ]; then
  echo "用法: scripts/perf/measure-frontend-prod.sh {static|prodctl|electron} <round>" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="${PERF_NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  CAND="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node"
  if [ -x "${CAND}" ]; then NODE_BIN="${CAND}"; else NODE_BIN="$(command -v node)"; fi
fi

DURATION_S="${PERF_FE_DURATION_S:-60}"
INTERVAL_S="${PERF_FE_INTERVAL_S:-4}"
SETTLE_S="${PERF_FE_SETTLE_S:-20}"
BUILD_ROOT="${PERF_FE_BUILD_ROOT:-${ROOT}/tmp/perf-fe-prod-20261227}"
REPO="${BUILD_ROOT}/repo"
OUT_DIR="${ROOT}/reports/perf/data"
RUN_ID="stratix-perf-fe-${LEG}-r${ROUND}-$(date +%Y%m%d-%H%M%S)-$$"
BACKEND_RUN_ID="${RUN_ID}-backend"
BASE_DIR="${ROOT}/tmp/perf-runtime-fe/${RUN_ID}"
DATA_DIR="${BASE_DIR}/data"
LOG_DIR="${BASE_DIR}/logs"
CACHE_DIR="${BASE_DIR}/cache"
STATE_DIR="${BASE_DIR}/state"
CONFIG_DIR="${BASE_DIR}/config"
BACKEND_DIR="${BASE_DIR}/backend"
PROFILE_DIR="/tmp/perf-fe-profile-${RUN_ID}"
PREFIX="feprod-${LEG}-r${ROUND}"

CSV="${OUT_DIR}/${PREFIX}-rss-cpu.csv"
TREE_CSV="${OUT_DIR}/${PREFIX}-tree.csv"
SUMMARY="${OUT_DIR}/${PREFIX}-summary.json"
PROC_TSV="${OUT_DIR}/${PREFIX}-proc-sample.tsv"
PS_CSV="${OUT_DIR}/${PREFIX}-ps-crosscheck.csv"
MANIFEST="${OUT_DIR}/${PREFIX}-run-manifest.json"
TEARDOWN="${OUT_DIR}/${PREFIX}-teardown.txt"
TREE_EVIDENCE="${OUT_DIR}/${PREFIX}-proc-tree.txt"
READY_EVIDENCE="${OUT_DIR}/${PREFIX}-readiness.txt"

GATEWAY_PORT=""
WS_PORT=""
BACKEND_PORT=""
BACKEND_WS_PORT=""
GATEWAY_CMD=""
ELECTRON_CMD=""
ELECTRON_BIN=""
ELECTRON_PID=""
PIDFILE="${BASE_DIR}/electron.pid"
BACKEND_STARTED=0
TEARDOWN_DONE=0
HEALTH_JSON=""
READY_TS=""
END_TS=""
ROOT_PIDS=""

log() { printf '[perf:fe:%s:r%s] %s\n' "${LEG}" "${ROUND}" "$*"; }

port_busy() {
  ss -ltn "sport = :$1" 2>/dev/null | tail -n +2 | grep -q .
}

health_probe() {
  "${NODE_BIN}" --input-type=module -e '
    const port = process.argv[1];
    const one = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(2000) }); return r.ok; } catch { return false; } };
    const live = async () => {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/api/health", { signal: AbortSignal.timeout(2000) });
        if (!r.ok) return false;
        const j = await r.json();
        return j && j.booted === true;
      } catch { return false; }
    };
    const ok = (await one("http://127.0.0.1:" + port + "/health")) && (await live());
    process.exit(ok ? 0 : 1);
  ' "$1"
}

health_body() {
  "${NODE_BIN}" --input-type=module -e '
    const port = process.argv[1];
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/api/health", { signal: AbortSignal.timeout(3000) });
      console.log((await r.text()).replaceAll("\n", " "));
    } catch (e) { console.log("health fetch failed: " + e.message); }
  ' "$1"
}

# electron 腿按 pid 认领（Chromium 清洗子进程环境变量 ⇒ marker 认领不到 electron 树，
# 见 scripts/perf/launch-electron-prod.sh 的 why）；其它腿仍用环境变量标记
# （node 进程有效 ⇒ 收尾精确，不误伤别人的实例）。
electron_tree_pids() {
  [ -n "${ELECTRON_PID}" ] || return 0
  bash "${ROOT}/scripts/perf/proc-tree.sh" --root "${ELECTRON_PID}" --cmd 2>/dev/null | awk '{print $1}'
}

# 渲染进程判定：**读完整 cmdline**（不靠 proc-tree.sh 的 --cmd 输出 ——
#   它把 cmdline 截到 160 字符，而 electron 渲染进程的 --type=renderer 落在 160 字符之后
#   ⇒ 实测 2026-12-27 首轮按 grep --cmd 判定恒为空，就绪门 120s 超时）。
electron_tree_has_renderer() {
  local pid
  for pid in $(electron_tree_pids); do
    if tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null | grep -q -- "--type=renderer"; then
      return 0
    fi
  done
  return 1
}

# 树形快照（完整 cmdline）—— 超时/收尾时落证据用
electron_tree_dump() {
  local pid
  for pid in $(electron_tree_pids); do
    [ -d "/proc/${pid}" ] || continue
    printf '%s ppid=%s :: %s\n' "${pid}" \
      "$(awk '/^PPid:/ {print $2}' "/proc/${pid}/status" 2>/dev/null)" \
      "$(tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null | cut -c1-300)"
  done
}

collect_pids() {
  if [ "${LEG}" = "electron" ]; then
    electron_tree_pids | tr '\n' ' '
  else
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1 | tr '\n' ' '
  fi
}

# ---------- 腿 A：vite 生产静态面（prod 网关开 STRATIX_SERVE_FRONTEND 代发静态面） ----------
start_static_leg() {
  GATEWAY_PORT="${PERF_FE_STATIC_PORT:-7651}"
  WS_PORT="${PERF_FE_STATIC_WS_PORT:-7652}"
  if port_busy "${GATEWAY_PORT}" || port_busy "${WS_PORT}"; then
    echo "腿 A 端口 ${GATEWAY_PORT}/${WS_PORT} 被占用 ⇒ 换端口再测（绝不碰别人在用的实例）" >&2
    exit 3
  fi
  export PORT="${GATEWAY_PORT}" WS_PORT BIND_ADDRESS="127.0.0.1"
  export DATA_DIR STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}"
  export XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}"
  export TMPDIR="/tmp/sp-$$"
  export STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)"
  # 只在 static 腿开静态托管；prodctl 是**同场对照腿**（同一 build、同一规程、不开静态面）
  # ⇒ 两条腿的差值就是"生产静态面的常驻成本"，不靠跨天相减。
  if [ "${LEG}" = "static" ]; then export STRATIX_SERVE_FRONTEND=1; fi
  ( cd "${REPO}" && setsid --fork \
      env STRATIX_PERF_RUN_ID="${RUN_ID}" "${NODE_BIN}" "${REPO}/dist/stratix-gateway/index.js" \
      > "${LOG_DIR}/prod-backend.log" 2>&1 & )
  GATEWAY_CMD="node ${REPO}/dist/stratix-gateway/index.js (PORT=${GATEWAY_PORT} WS_PORT=${WS_PORT} STRATIX_SERVE_FRONTEND=${STRATIX_SERVE_FRONTEND:-unset} DATA_DIR=${DATA_DIR})"
  log "prod gateway（代发静态面）：${GATEWAY_CMD}"
}

# 静态面就绪门：证明**构建产物的静态面**真被读出来了
#   why 用 new URL(asset, base) 解析相对引用：构建产物里的资源引用是 "./assets/xxx.js"
#   （相对规则，file:// 与 http 同一条）⇒ 直接字符串拼接会拼出 "http://127.0.0.1:7651./assets/…"
#   ⇒ URL 解析直接抛 InvalidURL（实测 2026-12-27 首轮就这样炸的）。
static_surface_probe() {
  "${NODE_BIN}" --input-type=module -e '
    const port = process.argv[1];
    const dir = process.argv[2];
    const base = "http://127.0.0.1:" + port + "/";
    // 生产形态的入口是 <entryPath>（world/src/app/entry-paths.ts: NEW_ENTRY_HTML = 'index.html'），
    // 而 '/' 是网关自己的 API 根（返回 JSON）⇒ 静态面就绪门必须打入口路径，不是 '/'。
    const entry = "index.html";
    const lines = [];
    let ok = false;
    try {
      const fs = await import("node:fs");
      const path = await import("node:path");
      const html = fs.readFileSync(path.join(dir, entry), "utf8");
      const m = html.match(/(?:src|href)="([^"]*assets[^"]*)"/);
      const asset = m ? m[1] : null;
      const rootRes = await fetch(base, { signal: AbortSignal.timeout(5000) });
      const rootBody = await rootRes.text();
      lines.push("GET / → status=" + rootRes.status + " bytes=" + rootBody.length + " content-type=" + (rootRes.headers.get("content-type") || "-") + "（网关 API 根，不是静态面）");
      const entryRes = await fetch(new URL(entry, base).toString(), { signal: AbortSignal.timeout(5000) });
      const entryBody = await entryRes.text();
      lines.push("GET /" + entry + " → status=" + entryRes.status + " bytes=" + entryBody.length + " content-type=" + (entryRes.headers.get("content-type") || "-"));
      ok = entryRes.ok && entryBody.length > 500 && entryBody.toUpperCase().includes("<!DOCTYPE HTML>");
      lines.push("entry_is_built_index=" + ok);
      if (asset) {
        const assetUrl = new URL(asset, base).toString();
        const ar = await fetch(assetUrl, { signal: AbortSignal.timeout(5000) });
        const ab = await ar.text();
        lines.push("GET " + assetUrl + " → status=" + ar.status + " bytes=" + ab.length);
        ok = ok && ar.ok && ab.length > 1000;
      } else {
        lines.push("index.html 未找到 assets 引用（跳过资源探测）");
      }
    } catch (e) {
      lines.push("probe error: " + (e && e.message ? e.message : String(e)));
      ok = false;
    }
    console.log(lines.join("\n"));
    process.exit(ok ? 0 : 1);
  ' "$1" "${REPO}/dist/frontend"
}

# ---------- 腿 B：electron 生产形态（file:// 读构建静态面） ----------
# 7524 后端：prod 形态下前端的网关基址就是 http://127.0.0.1:7524
#   （world 面 hud/bridge/team-preview-client.ts：protocol === 'file:' ⇒ DEFAULT_GATEWAY_BASE_URL）
#   ⇒ 不起后端的话渲染层连不上 API，量到的是"没接通"的壳，不算生产形态。
start_backend_7524() {
  BACKEND_PORT=7524
  BACKEND_WS_PORT=7525
  mkdir -p "${BACKEND_DIR}/data" "${BACKEND_DIR}/logs" "${BACKEND_DIR}/cache" "${BACKEND_DIR}/state" "${BACKEND_DIR}/config"
  ( cd "${REPO}" && setsid --fork \
      env STRATIX_PERF_RUN_ID="${BACKEND_RUN_ID}" \
          PORT="${BACKEND_PORT}" WS_PORT="${BACKEND_WS_PORT}" BIND_ADDRESS="127.0.0.1" \
          DATA_DIR="${BACKEND_DIR}/data" STRATIX_DATA_DIR="${BACKEND_DIR}/data" \
          STRATIX_LOG_DIR="${BACKEND_DIR}/logs" \
          XDG_STATE_HOME="${BACKEND_DIR}/state" XDG_CACHE_HOME="${BACKEND_DIR}/cache" XDG_CONFIG_HOME="${BACKEND_DIR}/config" \
          TMPDIR="/tmp/sp-$$" \
          STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)" \
      "${NODE_BIN}" "${REPO}/dist/stratix-gateway/index.js" \
      > "${BACKEND_DIR}/logs/backend.log" 2>&1 & )
  for i in $(seq 1 180); do
    if health_probe "${BACKEND_PORT}"; then
      BACKEND_STARTED=1
      log "7524 后端就绪（独立标记，与 electron 树分开认领）"
      return 0
    fi
    sleep 1
  done
  log "7524 后端健康检查超时 ⇒ 本轮不带后端（如实标注）"
  return 0
}

start_electron_leg() {
  ELECTRON_BIN="${REPO}/node_modules/electron/dist/electron"
  if [ ! -x "${ELECTRON_BIN}" ]; then
    echo "electron 二进制缺失：${ELECTRON_BIN}" >&2
    exit 2
  fi
  # 硬前提：7523-7530 必须无监听 —— electron 主进程会扫这些端口找 dev server
  for p in 7523 7524 7525 7526 7527 7528 7529 7530; do
    if port_busy "${p}"; then
      echo "端口 ${p} 有监听 ⇒ electron 会改走 dev server（测成 dev 形态）⇒ 本轮拒绝启动" >&2
      exit 4
    fi
  done
  mkdir -p "${PROFILE_DIR}"
  ELECTRON_CMD="${ELECTRON_BIN} . --config electron.config.json --user-data-dir=${PROFILE_DIR} (STRATIX_REMOTE=1)"
  # STRATIX_REMOTE=1 是**生产形态的硬前提**（实测 2026-12-27 首轮就撞在这里）：
  #   electron main（world/src/electron/main.ts:388）isRemoteMode = process.env.STRATIX_REMOTE === '1'；
  #   不给这个开关 ⇒ main 走"本地回退"通道 ⇒ require('@stratix/service') —— 而 @stratix/service
  #   是**不进生产包的内部 dev 包**（main.ts:132-135 铁律 7 渐进迁移：生产构建不带该包，
  #   误用时立即报错是期望的失败模式）⇒ 本仓 packages/ 只有 contracts + task-engine，
  #   node_modules/@stratix/ 同样只有这两个 ⇒ 壳起不来：
  #     "[Electron] Failed to start: ... 本地回退包 @stratix/service 不可用" ⇒ 进程自行退出。
  #   生产拓扑就是 CLAUDE.md 写的那套：service（常驻网关）持有大脑，Electron 退化为纯视图壳
  #   ⇒ 壳侧零 server 能力、数据面走远程模式 ⇒ 必须 STRATIX_REMOTE=1。
  #   渲染侧则**缺省即开**（world/src/app/main/dev-flags.ts isRemoteModeEnabled：task_153 默认反转），
  #   且 preload 透传 process.env ⇒ 运行时 env 这一路优先级高于构建期 vite define ✓。
  ( cd "${REPO}" && setsid --fork \
      bash "${ROOT}/scripts/perf/launch-electron-prod.sh" "${PIDFILE}" \
        env STRATIX_PERF_RUN_ID="${RUN_ID}" \
            XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-1 \
            STRATIX_REMOTE=1 \
        "${ELECTRON_BIN}" . --config electron.config.json --user-data-dir="${PROFILE_DIR}" \
      > "${LOG_DIR}/electron.log" 2>&1 & )
  # 等 pidfile 落地（launch-electron-prod.sh 在 exec 前写；exec 不换 pid）
  for i in $(seq 1 60); do
    if [ -s "${PIDFILE}" ]; then ELECTRON_PID="$(cat "${PIDFILE}")"; break; fi
    sleep 1
  done
  if [ -z "${ELECTRON_PID}" ] || [ ! -d "/proc/${ELECTRON_PID}" ]; then
    echo "electron 主进程 pid 未落地（pidfile=${PIDFILE}）⇒ 放弃" >&2
    exit 5
  fi
  log "electron（生产形态）：${ELECTRON_CMD}"
  log "electron 主进程 pid = ${ELECTRON_PID}（会话首进程，收尾按进程组杀）"
}

# electron 就绪门：主进程日志出现 "Loading from local file"（=走 file:// 读静态面，不是 dev server）
#                  + 渲染进程（--type=renderer）确实在位
electron_ready_probe() {
  local deadline=$(( $(date +%s) + 120 ))
  while [ "$(date +%s)" -lt "${deadline}" ]; do
    if grep -q "Loading from local file:" "${LOG_DIR}/electron.log" 2>/dev/null; then
      if electron_tree_has_renderer; then
        echo "renderer 就位 @ $(date -Is)"
        return 0
      fi
    fi
    sleep 2
  done
  echo "electron 就绪门超时（120s）—— 当前 electron 树（完整 cmdline）：" >&2
  electron_tree_dump >&2
  return 1
}

# ---------- 采样（与 baseline 同构：仓库既有采样器 + 既有区间差分采样器） ----------
run_sampling_loop() {
  local deadline=$(( $(date +%s) + DURATION_S + SETTLE_S + 30 ))
  local first=1 pid pid_args="" pids ts ppid_ rss pcpu comm
  while [ "$(date +%s)" -lt "${deadline}" ]; do
    pids="$(collect_pids)"
    pid_args=""
    for pid in ${pids}; do
      [ -d "/proc/${pid}" ] || continue
      pid_args+=" --pid ${pid}"
    done
    if [ -n "${pid_args}" ]; then
      echo "# tick $(date -Is) | scripts/perf/proc-sample.sh${pid_args} --interval ${INTERVAL_S} --label ${PREFIX}" >> "${PROC_TSV}"
      bash "${ROOT}/scripts/perf/proc-sample.sh"${pid_args} --interval "${INTERVAL_S}" --label "${PREFIX}" >> "${PROC_TSV}" 2>&1 || true
      for pid in ${pids}; do
        [ -d "/proc/${pid}" ] || continue
        read -r ppid_ rss pcpu comm <<<"$(ps -o ppid=,rss=,pcpu=,comm= -p "${pid}" 2>/dev/null | head -1)"
        [ -n "${rss:-}" ] || continue
        ts="$(date -Is)"
        printf '%s,%s,%s,%s,%s,%s,%s\n' "${ts}" "${pid}" "${ppid_}" "${rss}" "${pcpu}" "${comm}" \
          "ps -o ppid=,rss=,pcpu=,comm= -p ${pid}" >> "${PS_CSV}"
      done
      if [ "${first}" = "1" ]; then
        first=0
        {
          echo "# 进程树证据 @ $(date -Is)（仓库既有只读工具 scripts/perf/proc-tree.sh --root <pid> --cmd）"
          for pid in ${pids}; do
            echo "--- root ${pid} ---"
            bash "${ROOT}/scripts/perf/proc-tree.sh" --root "${pid}" --cmd 2>&1 || true
          done
        } > "${TREE_EVIDENCE}"
      fi
    fi
    sleep 1
  done
}

kill_marker_group() {
  local marker="$1" groups g self_pgid
  groups="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${marker}" --groups 2>/dev/null || true)"
  self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
  for g in ${groups}; do
    [ "${g}" = "${self_pgid}" ] && continue
    kill -TERM -- "-${g}" 2>/dev/null && echo "SIGTERM -> pgid ${g}" || true
  done
}

teardown() {
  TEARDOWN_DONE=1
  {
    echo "=== teardown @ $(date -Is) (leg=${LEG} round=${ROUND} run_id=${RUN_ID}) ==="
    echo "--- 收尾前进程清单（按环境变量标记认领，不按命令行匹配） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1-3 || true
    echo "--- SIGTERM 进程组 ---"
    kill_marker_group "${RUN_ID}"
    if [ -n "${ELECTRON_PID}" ]; then
      kill -TERM -- "-${ELECTRON_PID}" 2>/dev/null && echo "SIGTERM -> pgid ${ELECTRON_PID}（electron 树，按 pid 认领）" || true
    fi
    if [ "${BACKEND_STARTED}" = "1" ]; then
      echo "--- SIGTERM 进程组（7524 后端，独立标记） ---"
      kill_marker_group "${BACKEND_RUN_ID}"
    fi
    sleep 5
    echo "--- 仍存活的进程（若有则 SIGKILL） ---"
    kill_marker_group "${RUN_ID}"
    if [ -n "${ELECTRON_PID}" ]; then
      kill -KILL -- "-${ELECTRON_PID}" 2>/dev/null && echo "SIGKILL -> pgid ${ELECTRON_PID}" || true
    fi
    if [ "${BACKEND_STARTED}" = "1" ]; then kill_marker_group "${BACKEND_RUN_ID}"; fi
    sleep 2
    echo "--- 收尾后进程清单（应为空） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" || true
    if [ "${BACKEND_STARTED}" = "1" ]; then
      "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${BACKEND_RUN_ID}" || true
    fi
    echo "--- electron 树残留核对（按 pid 认领） ---"
    if [ -n "${ELECTRON_PID}" ] && [ -d "/proc/${ELECTRON_PID}" ]; then
      echo "electron 主进程 ${ELECTRON_PID} 仍存活 !!"
      bash "${ROOT}/scripts/perf/proc-tree.sh" --root "${ELECTRON_PID}" --cmd 2>/dev/null || true
    else
      echo "electron 主进程 ${ELECTRON_PID:-none}：已退出 ✓"
    fi
    echo "--- 合同残留核对：pgrep -f 'electron . --config electron.config.json' ---"
    pgrep -af "electron . --config electron.config.json" || echo "(无匹配 ⇒ 无残留)"
    echo "--- 端口占用核对 ---"
    for p in "${GATEWAY_PORT}" "${WS_PORT}" "${BACKEND_PORT}" "${BACKEND_WS_PORT}"; do
      [ -z "${p}" ] && continue
      if port_busy "${p}"; then echo "端口 ${p}: 仍被占用 !!"; else echo "端口 ${p}: 已释放 ✓"; fi
    done
    echo "=== teardown done @ $(date -Is) ==="
  } > "${TEARDOWN}" 2>&1
  cat "${TEARDOWN}"
}

# 兜底：任何非零退出（含探针炸）都必须收尾，否则会留下占端口的孤儿实例
on_exit() {
  local code=$?
  if [ "${TEARDOWN_DONE}" != "1" ]; then
    teardown >/dev/null 2>&1 || true
  fi
  exit ${code}
}
trap on_exit EXIT

write_manifest() {
  "${NODE_BIN}" -e '
    const fs = require("fs");
    const env = process.env;
    const manifest = {
      leg: env.PERF_LEG,
      round: Number(env.PERF_ROUND),
      run_id: env.PERF_RUN_ID,
      started_at: env.PERF_START_TS,
      ready_at: env.PERF_READY_TS,
      ended_at: env.PERF_END_TS,
      build_root: env.PERF_BUILD_ROOT,
      repo_root: env.PERF_REPO,
      build_root_artifacts: fs.existsSync(env.PERF_ARTIFACTS) ? fs.readFileSync(env.PERF_ARTIFACTS, "utf8").trim().split("\n") : [],
      world_source: env.PERF_WORLD_SRC,
      leg_command: env.PERF_LEG_CMD,
      gateway_command: env.PERF_GATEWAY_CMD,
      backend_started: env.PERF_BACKEND_STARTED === "1",
      backend_port: env.PERF_BACKEND_PORT || null,
      electron_profile_dir: env.PERF_PROFILE_DIR,
      electron_env: "XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-1 STRATIX_REMOTE=1",
      sample_params: { duration_s: Number(env.PERF_DURATION_S), interval_s: Number(env.PERF_INTERVAL_S), settle_s: Number(env.PERF_SETTLE_S) },
      health_body: env.PERF_HEALTH_JSON,
      readiness_evidence: env.PERF_READY_EVIDENCE,
      sample_csv: env.PERF_CSV,
      tree_csv: env.PERF_TREE_CSV,
      summary_json: env.PERF_SUMMARY,
      proc_sample_tsv: env.PERF_PROC_TSV,
      ps_crosscheck_csv: env.PERF_PS_CSV,
      proc_tree_evidence: env.PERF_TREE_EVIDENCE,
      teardown_evidence: env.PERF_TEARDOWN,
      root_pids: env.PERF_ROOT_PIDS,
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
  ' "${MANIFEST}"
}

# ---------- 主体 ----------
mkdir -p "${DATA_DIR}" "${LOG_DIR}" "${CACHE_DIR}" "${STATE_DIR}" "${CONFIG_DIR}" "${OUT_DIR}" "/tmp/sp-$$"
: > "${PROC_TSV}"
: > "${PS_CSV}"
START_TS="$(date -Is)"

if [ "${LEG}" = "static" ] || [ "${LEG}" = "prodctl" ]; then
  start_static_leg
  log "等待健康检查通过 /health 与 /api/health ..."
  READY=0
  for i in $(seq 1 300); do
    if health_probe "${GATEWAY_PORT}"; then READY=1; break; fi
    sleep 1
  done
  if [ "${READY}" -ne 1 ]; then
    log "健康检查超时 ⇒ 放弃测量并收尾"
    tail -25 "${LOG_DIR}/prod-backend.log" >&2 || true
    exit 4
  fi
  HEALTH_JSON="$(health_body "${GATEWAY_PORT}")"
  log "健康检查通过：${HEALTH_JSON}"
  log "静态面就绪门：GET / + 构建产物资源文件 ..."
  PROBE_RC=0
  {
    echo "=== readiness @ $(date -Is) (leg=${LEG} round=${ROUND}) ==="
    if [ "${LEG}" = "static" ]; then
      static_surface_probe "${GATEWAY_PORT}" || PROBE_RC=$?
    else
      echo "对照腿（prodctl）：不开 STRATIX_SERVE_FRONTEND ⇒ 只验健康门"
      health_body "${GATEWAY_PORT}"
    fi
    echo "frontend_dir=${REPO}/dist/frontend"
    echo "frontend_bytes=$(du -sb "${REPO}/dist/frontend" | cut -f1)"
  } > "${READY_EVIDENCE}" 2>&1
  cat "${READY_EVIDENCE}"
  if [ "${PROBE_RC}" != "0" ]; then
    log "静态面就绪门未过（rc=${PROBE_RC}）⇒ 放弃测量"
    exit 5
  fi
  READY_TS="$(date -Is)"
  log "静置 ${SETTLE_S}s"
  sleep "${SETTLE_S}"
else
  start_electron_leg
  start_backend_7524
  log "等待 electron 就绪（file:// 读本地静态面 + 渲染进程在位）..."
  READY_RC=0
  {
    echo "=== readiness @ $(date -Is) (leg=electron round=${ROUND}) ==="
    electron_ready_probe || READY_RC=$?
    grep -E "Loading from local file|Loading from Vite|Entry:" "${LOG_DIR}/electron.log" 2>/dev/null || true
    echo "backend_started=${BACKEND_STARTED} backend_port=${BACKEND_PORT:-none}"
  } > "${READY_EVIDENCE}" 2>&1
  cat "${READY_EVIDENCE}"
  if [ "${READY_RC}" != "0" ]; then
    log "electron 就绪门未过 ⇒ 放弃测量"
    tail -30 "${LOG_DIR}/electron.log" >&2 || true
    exit 5
  fi
  HEALTH_JSON="n/a"
  READY_TS="$(date -Is)"
  log "静置 ${SETTLE_S}s"
  sleep "${SETTLE_S}"
fi

if [ "${LEG}" = "electron" ]; then
  ROOT_PIDS="${ELECTRON_PID}"
else
  ROOT_PIDS="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --leaders | cut -f1 | tr '\n' ',' | sed 's/,$//')"
fi
log "采样根（会话首进程）：${ROOT_PIDS}"

log "采样 ${DURATION_S}s（间隔 ${INTERVAL_S}s）"
( run_sampling_loop ) &
LOOP_PID=$!
"${NODE_BIN}" "${ROOT}/scripts/perf/sample-rss-cpu.mjs" \
  --label "${PREFIX}" --root-pid "${ROOT_PIDS}" \
  --duration-s "${DURATION_S}" --interval-s "${INTERVAL_S}" \
  --out "${CSV}" --tree-out "${TREE_CSV}" --summary-out "${SUMMARY}" &
SAMPLER_PID=$!
wait "${SAMPLER_PID}" || true
kill "${LOOP_PID}" 2>/dev/null || true
wait "${LOOP_PID}" 2>/dev/null || true
END_TS="$(date -Is)"
log "采样结束 @ ${END_TS}"

teardown

# manifest 的环境变量（write_manifest 用 node 读 env ⇒ 必须导出）
export PERF_LEG="${LEG}" PERF_ROUND="${ROUND}" PERF_RUN_ID="${RUN_ID}"
export PERF_START_TS="${START_TS}" PERF_READY_TS="${READY_TS}" PERF_END_TS="${END_TS}"
export PERF_BUILD_ROOT="${BUILD_ROOT}" PERF_REPO="${REPO}"
export PERF_ARTIFACTS="${BUILD_ROOT}/artifacts.env"
# [订阅契约 docs/design/world-subscription-contract.md §7 · 本机开发兜底] perf 脚本不经服务启动：这里的 STRATIX_WORLD_PATH 与字面缺省路径
#   只是手工跑基线时的兜底（owner 本机布局），不是服务 reach-in；服务侧只读 <dataDir>/.stratix/world-manifest.json（§2 ①）。
export PERF_WORLD_SRC="${STRATIX_WORLD_PATH:-/home/hotjp/Work/stratix-world}"
export PERF_GATEWAY_CMD="${GATEWAY_CMD}" PERF_ELECTRON_CMD="${ELECTRON_CMD}"
export PERF_LEG_CMD="${GATEWAY_CMD}${ELECTRON_CMD}"
export PERF_BACKEND_STARTED="${BACKEND_STARTED}" PERF_BACKEND_PORT="${BACKEND_PORT:-}"
export PERF_PROFILE_DIR="${PROFILE_DIR}"
export PERF_DURATION_S="${DURATION_S}" PERF_INTERVAL_S="${INTERVAL_S}" PERF_SETTLE_S="${SETTLE_S}"
export PERF_HEALTH_JSON="${HEALTH_JSON}" PERF_READY_EVIDENCE="${READY_EVIDENCE}"
export PERF_CSV="${CSV}" PERF_TREE_CSV="${TREE_CSV}" PERF_SUMMARY="${SUMMARY}"
export PERF_PROC_TSV="${PROC_TSV}" PERF_PS_CSV="${PS_CSV}"
export PERF_TREE_EVIDENCE="${TREE_EVIDENCE}" PERF_TEARDOWN="${TEARDOWN}"
export PERF_ROOT_PIDS="${ROOT_PIDS}"

write_manifest
log "产物：${CSV} / ${TREE_CSV} / ${SUMMARY} / ${PROC_TSV} / ${PS_CSV} / ${READY_EVIDENCE} / ${TEARDOWN}"
log "完成（leg=${LEG} round=${ROUND} run_id=${RUN_ID}）"
