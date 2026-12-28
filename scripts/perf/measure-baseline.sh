#!/usr/bin/env bash
# dev/prod 常驻进程性能基线测量驱动（只测量，不优化）。
#
# 用法：
#   scripts/perf/measure-baseline.sh dev  [duration_s] [interval_s]
#   scripts/perf/measure-baseline.sh prod [duration_s] [interval_s]   # 需 PERF_PROD_ROOT=隔离构建副本
#
# 事实源（不发明新入口）：
#   · dev  后端 = scripts/dev.mjs 的 backend launch（tsx 直跑 src/stratix-gateway/index.ts）
#   · dev  前端 = scripts/perf/vite-server.mjs（仓库既有 perf 启动器：root/config=world 检出，
#            cacheDir 覆写到隔离目录 ⇒ 不写共享检出的 node_modules/.vite）
#   · prod 网关 = package.json 的 "start"（node dist/stratix-gateway/index.js）
#   · 采样     = scripts/perf/proc-sample.sh（仓库既有只读 /proc 采样器）+ proc-tree.sh（进程树证据）
#
# 纪律（对齐派单合同）：
#   1. 独立端口 + 独立 dataDir/XDG 目录（全部落 /tmp，不写工作区、不写共享检出）；
#   2. 全程只读观测：只 GET 健康检查，不发任何写请求，不改任何任务状态；
#   3. 收尾**按环境变量标记**认领并杀掉自己起的进程树（不按命令行匹配 ⇒ 不可能误伤 owner 实例）；
#   4. 收尾后核对端口已释放，证据落盘。
set -euo pipefail

MODE="${1:-dev}"
DURATION_S="${2:-90}"
INTERVAL_S="${3:-4}"
SETTLE_S="${PERF_SETTLE_S:-20}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

NODE_BIN="${PERF_NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  CAND="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node"
  if [ -x "${CAND}" ]; then NODE_BIN="${CAND}"; else NODE_BIN="$(command -v node)"; fi
fi

RUN_ID="stratix-perf-${MODE}-$(date +%Y%m%d-%H%M%S)-$$"
BASE_DIR="${ROOT}/tmp/perf-runtime/${RUN_ID}"
DATA_DIR="${BASE_DIR}/data"
LOG_DIR="${BASE_DIR}/logs"
CACHE_DIR="${BASE_DIR}/cache"
STATE_DIR="${BASE_DIR}/state"
CONFIG_DIR="${BASE_DIR}/config"
VITE_CACHE="${BASE_DIR}/vite-cache"
OUT_DIR="${ROOT}/reports/perf/data"
# [订阅契约 docs/design/world-subscription-contract.md §7 · 本机开发兜底] perf 脚本不经服务启动：这里的 STRATIX_WORLD_PATH 与字面缺省路径
#   只是手工跑基线时的兜底（owner 本机布局），不是服务 reach-in；服务侧只读 <dataDir>/.stratix/world-manifest.json（§2 ①）。
WORLD_ROOT="${STRATIX_WORLD_PATH:-/home/hotjp/Work/stratix-world}"
PROD_ROOT="${PERF_PROD_ROOT:-}"

case "${MODE}" in
  dev)  GATEWAY_PORT="${PERF_DEV_GW_PORT:-7601}"; WS_PORT="${PERF_DEV_WS_PORT:-7602}"; VITE_PORT="${PERF_DEV_VITE_PORT:-7603}" ;;
  prod) GATEWAY_PORT="${PERF_PROD_GW_PORT:-7611}"; WS_PORT="${PERF_PROD_WS_PORT:-7612}"; VITE_PORT="" ;;
esac

mkdir -p "${DATA_DIR}" "${LOG_DIR}" "${CACHE_DIR}" "${STATE_DIR}" "${CONFIG_DIR}" "${VITE_CACHE}" "${OUT_DIR}" "/tmp/sp-$$"

# 隔离环境**导出**（子进程经 setsid 继承）⇒ 端口/dataDir/XDG 全部落在本次测量的隔离目录，
# 不碰 owner 的实例，也不写共享检出的默认位置。
BIND_ADDRESS="127.0.0.1"
export PORT="${GATEWAY_PORT}" WS_PORT BIND_ADDRESS
export DATA_DIR STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}"
export XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}"
# TMPDIR 同样隔离：tsx 的 IPC 管道落 /tmp（实测 /tmp inode 被全局占满 ⇒ ENOSPC 起不来）
export TMPDIR="/tmp/sp-$$"   # unix socket 路径 ≤108 字节 ⇒ 必须短
# 运行身份溯源：副本无 .git ⇒ 显式钉住本工作区的 commit（健康路由读 STRATIX_GIT_COMMIT）
export STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)"
CSV="${OUT_DIR}/${MODE}-rss-cpu.csv"
TREE_CSV="${OUT_DIR}/${MODE}-tree.csv"
SUMMARY="${OUT_DIR}/${MODE}-summary.json"
PROC_TSV="${OUT_DIR}/${MODE}-proc-sample.tsv"
PS_CSV="${OUT_DIR}/${MODE}-ps-crosscheck.csv"
MANIFEST="${OUT_DIR}/${MODE}-run-manifest.json"
TEARDOWN="${OUT_DIR}/${MODE}-teardown.txt"
TREE_EVIDENCE="${OUT_DIR}/${MODE}-proc-tree.txt"

log() { printf '[perf:%s] %s\n' "${MODE}" "$*"; }

port_busy() {
  ss -ltn "sport = :$1" 2>/dev/null | tail -n +2 | grep -q .
}

# /tmp inode 预检（tsx 的 IPC 管道落 TMPDIR ⇒ inode 不足 ⇒ listen ENOSPC ⇒ 网关起不来）
for i in $(seq 1 12); do
  FREE_INODES="$(df -i /tmp | awk 'NR==2 {print $4}')"
  if [ "${FREE_INODES:-0}" -ge 200 ]; then break; fi
  log "等待 /tmp 空闲 inode（当前 ${FREE_INODES}）..."
  sleep 5
done
log "/tmp 空闲 inode = $(df -i /tmp | awk 'NR==2 {print $4}')（TMPDIR=${TMPDIR}）"

for p in ${GATEWAY_PORT} ${WS_PORT} ${VITE_PORT:-""}; do
  [ -z "${p}" ] && continue
  if port_busy "${p}"; then
    echo "端口 ${p} 已被占用 ⇒ 换端口再测（绝不碰别人在用的实例）" >&2
    exit 3
  fi
done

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

iso_env_unused() {
  env STRATIX_PERF_RUN_ID="${RUN_ID}" \
      PORT="${GATEWAY_PORT}" WS_PORT="${WS_PORT}" BIND_ADDRESS="127.0.0.1" \
      DATA_DIR="${DATA_DIR}" STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}" \
      XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}" \
      "$@"
}

start_dev() {
  # ① 后端：与 scripts/dev.mjs 的 backend launch 同一条命令（tsx 直跑网关入口），端口/目录改隔离值。
  ( cd "${ROOT}" && setsid --fork \
      env STRATIX_PERF_RUN_ID="${RUN_ID}" "${NODE_BIN}" "${ROOT}/node_modules/tsx/dist/cli.mjs" src/stratix-gateway/index.ts \
      > "${LOG_DIR}/dev-backend.log" 2>&1 & )
  DEV_BACKEND_CMD="node ${ROOT}/node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts (PORT=${GATEWAY_PORT} WS_PORT=${WS_PORT} DATA_DIR=${DATA_DIR})"
  log "dev backend: ${DEV_BACKEND_CMD}"

  # ② 前端：仓库既有 perf 启动器（root/config=world 检出；cacheDir 覆写 ⇒ 不写共享 node_modules）
  ( cd "${ROOT}" && setsid --fork \
      env STRATIX_WORLD_PATH="${WORLD_ROOT}" PERF_VITE_PORT="${VITE_PORT}" PERF_VITE_CACHE_DIR="${VITE_CACHE}" \
      env STRATIX_PERF_RUN_ID="${RUN_ID}" "${NODE_BIN}" "${ROOT}/scripts/perf/vite-server.mjs" \
      > "${LOG_DIR}/dev-frontend.log" 2>&1 & )
  DEV_FRONTEND_CMD="node ${ROOT}/scripts/perf/vite-server.mjs (PERF_VITE_PORT=${VITE_PORT} PERF_VITE_CACHE_DIR=${VITE_CACHE} STRATIX_WORLD_PATH=${WORLD_ROOT})"
  log "dev frontend: ${DEV_FRONTEND_CMD}"
}

start_prod() {
  if [ -z "${PROD_ROOT}" ] || [ ! -f "${PROD_ROOT}/dist/stratix-gateway/index.js" ]; then
    echo "PERF_PROD_ROOT 必须指向已构建的隔离副本（含 dist/stratix-gateway/index.js）" >&2
    exit 2
  fi
  ( cd "${PROD_ROOT}" && setsid --fork \
      env STRATIX_PERF_RUN_ID="${RUN_ID}" "${NODE_BIN}" "${PROD_ROOT}/dist/stratix-gateway/index.js" \
      > "${LOG_DIR}/prod-backend.log" 2>&1 & )
  PROD_CMD="node ${PROD_ROOT}/dist/stratix-gateway/index.js (PORT=${GATEWAY_PORT} WS_PORT=${WS_PORT} DATA_DIR=${DATA_DIR})"
  log "prod gateway: ${PROD_CMD}"
}

collect_pids() {
  "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1 | tr '\n' ' '
}

# 每拍：① 仓库既有只读采样器 proc-sample.sh ② ps 一行核对 ③ 首拍落进程树证据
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
      echo "# tick $(date -Is) | scripts/perf/proc-sample.sh${pid_args} --interval ${INTERVAL_S} --label ${MODE}" >> "${PROC_TSV}"
      bash "${ROOT}/scripts/perf/proc-sample.sh"${pid_args} --interval "${INTERVAL_S}" --label "${MODE}" >> "${PROC_TSV}" 2>&1 || true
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

teardown() {
  {
    echo "=== teardown @ $(date -Is) (run_id=${RUN_ID}) ==="
    echo "--- 收尾前进程清单（按环境变量标记认领，不按命令行匹配） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1-3 || true
    echo "--- SIGTERM 进程组 ---"
    local groups g p
    groups="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --groups || true)"
    self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
    groups="$(echo ${groups} | tr ' ' '
' | grep -v "^${self_pgid}$" | tr '
' ' ')"
    for g in ${groups}; do kill -TERM -- "-${g}" 2>/dev/null && echo "SIGTERM -> pgid ${g}" || true; done
    sleep 5
    echo "--- 仍存活的进程（若有则 SIGKILL） ---"
    groups="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --groups || true)"
    self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
    groups="$(echo ${groups} | tr ' ' '
' | grep -v "^${self_pgid}$" | tr '
' ' ')"
    for g in ${groups}; do kill -KILL -- "-${g}" 2>/dev/null && echo "SIGKILL -> pgid ${g}" || true; done
    sleep 2
    echo "--- 收尾后进程清单（应为空） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" || true
    echo "--- 端口占用核对（应为空） ---"
    for p in ${GATEWAY_PORT} ${WS_PORT} ${VITE_PORT:-""}; do
      [ -z "${p}" ] && continue
      if port_busy "${p}"; then echo "端口 ${p}: 仍被占用 !!"; else echo "端口 ${p}: 已释放 ✓"; fi
    done
    echo "=== teardown done @ $(date -Is) ==="
  } > "${TEARDOWN}" 2>&1
  cat "${TEARDOWN}"
}

# ---------- 主体 ----------
START_TS="$(date -Is)"
if [ "${MODE}" = "dev" ]; then start_dev; else start_prod; fi

log "等待健康检查通过 http://127.0.0.1:${GATEWAY_PORT}/health 与 /api/health ..."
READY=0
for i in $(seq 1 300); do
  if health_probe "${GATEWAY_PORT}"; then READY=1; break; fi
  sleep 1
done
if [ "${READY}" -ne 1 ]; then
  log "健康检查超时 ⇒ 放弃测量并收尾"
  for f in "${LOG_DIR}"/*.log; do
    [ -f "${f}" ] || continue
    echo "--- ${f} (tail 25) ---" >&2
    tail -25 "${f}" >&2 || true
  done
  teardown
  exit 4
fi
HEALTH_TS="$(date -Is)"
HEALTH_JSON="$(health_body "${GATEWAY_PORT}")"
log "健康检查通过 @ ${HEALTH_TS}：${HEALTH_JSON}"

if [ -n "${VITE_PORT}" ]; then
  log "等待 vite dev server 就绪 http://127.0.0.1:${VITE_PORT}/ ..."
  VITE_READY=0
  for i in $(seq 1 120); do
    if "${NODE_BIN}" --input-type=module -e '
      try { const r = await fetch("http://127.0.0.1:" + process.argv[1] + "/", { signal: AbortSignal.timeout(2000) }); process.exit(r.ok ? 0 : 1); } catch { process.exit(1); }
    ' "${VITE_PORT}"; then VITE_READY=1; break; fi
    sleep 1
  done
  if [ "${VITE_READY}" -ne 1 ]; then
    log "vite 未就绪 ⇒ 放弃测量并收尾"
    for f in "${LOG_DIR}"/*.log; do [ -f "${f}" ] || continue; echo "--- ${f} (tail 25) ---" >&2; tail -25 "${f}" >&2 || true; done
    teardown
    exit 5
  fi
  log "vite 就绪 @ $(date -Is)"
fi

log "静置 ${SETTLE_S}s（吸收启动期一次性开销），随后采样 ${DURATION_S}s / 间隔 ${INTERVAL_S}s"
sleep "${SETTLE_S}"

LEADERS="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --leaders | cut -f1 | tr '\n' ',' | sed 's/,$//')"
log "本次实例的会话首进程（采样根）：${LEADERS}"

( run_sampling_loop ) &
LOOP_PID=$!

"${NODE_BIN}" "${ROOT}/scripts/perf/sample-rss-cpu.mjs" \
  --label "${MODE}" --root-pid "${LEADERS}" \
  --duration-s "${DURATION_S}" --interval-s "${INTERVAL_S}" \
  --out "${CSV}" --tree-out "${TREE_CSV}" --summary-out "${SUMMARY}"

kill "${LOOP_PID}" 2>/dev/null || true
wait "${LOOP_PID}" 2>/dev/null || true

END_TS="$(date -Is)"
teardown

# 运行清单：用 env 传值（免去 shell 里拼 JSON 的转义地狱）
export PERF_MODE="${MODE}" PERF_RUN_ID="${RUN_ID}" PERF_ROOT="${ROOT}"
export PERF_NODE_BIN="${NODE_BIN}" PERF_NODE_VERSION="$("${NODE_BIN}" -v)"
export PERF_GATEWAY_PORT="${GATEWAY_PORT}" PERF_WS_PORT="${WS_PORT}" PERF_VITE_PORT="${VITE_PORT}"
export PERF_DATA_DIR="${DATA_DIR}" PERF_LOG_DIR="${LOG_DIR}"
export PERF_WORLD_ROOT="$([ "${MODE}" = "dev" ] && echo "${WORLD_ROOT}" || true)"
export PERF_PROD_ROOT="$([ "${MODE}" = "prod" ] && echo "${PROD_ROOT}" || true)"
export PERF_START_TS="${START_TS}" PERF_HEALTH_TS="${HEALTH_TS}" PERF_HEALTH_JSON="${HEALTH_JSON}"
export PERF_END_TS="${END_TS}" PERF_SETTLE_S="${SETTLE_S}" PERF_DURATION_S="${DURATION_S}" PERF_INTERVAL_S="${INTERVAL_S}"
export PERF_CSV="${CSV}" PERF_TREE_CSV="${TREE_CSV}" PERF_SUMMARY="${SUMMARY}"
export PERF_PROC_TSV="${PROC_TSV}" PERF_PS_CSV="${PS_CSV}" PERF_TREE_EVIDENCE="${TREE_EVIDENCE}" PERF_TEARDOWN="${TEARDOWN}"
export PERF_START_CMDS="$(printf '%s\n' "${DEV_BACKEND_CMD:-}" "${DEV_FRONTEND_CMD:-}" "${PROD_CMD:-}" | sed '/^$/d')"

"${NODE_BIN}" --input-type=module -e '
  import fs from "node:fs";
  const env = process.env;
  const manifest = {
    mode: env.PERF_MODE,
    run_id: env.PERF_RUN_ID,
    node_binary: env.PERF_NODE_BIN,
    node_version: env.PERF_NODE_VERSION,
    repo_root: env.PERF_ROOT,
    ports: {
      gateway: Number(env.PERF_GATEWAY_PORT),
      ws: Number(env.PERF_WS_PORT),
      vite: env.PERF_VITE_PORT ? Number(env.PERF_VITE_PORT) : null,
    },
    data_dir: env.PERF_DATA_DIR,
    log_dir: env.PERF_LOG_DIR,
    world_root: env.PERF_WORLD_ROOT || null,
    prod_root: env.PERF_PROD_ROOT || null,
    start_commands: (env.PERF_START_CMDS || "").split("\n").filter(Boolean),
    started_at: env.PERF_START_TS,
    health_ok_at: env.PERF_HEALTH_TS,
    health_body: env.PERF_HEALTH_JSON,
    settle_s: Number(env.PERF_SETTLE_S),
    sampled_at: env.PERF_END_TS,
    duration_s: Number(env.PERF_DURATION_S),
    interval_s: Number(env.PERF_INTERVAL_S),
    sample_csv: env.PERF_CSV,
    tree_csv: env.PERF_TREE_CSV,
    summary_json: env.PERF_SUMMARY,
    proc_sample_tsv: env.PERF_PROC_TSV,
    ps_crosscheck_csv: env.PERF_PS_CSV,
    proc_tree_evidence: env.PERF_TREE_EVIDENCE,
    teardown_evidence: env.PERF_TEARDOWN,
  };
  fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
' "${MANIFEST}"

log "产物：${CSV} / ${TREE_CSV} / ${SUMMARY} / ${PROC_TSV} / ${PS_CSV} / ${MANIFEST} / ${TEARDOWN} / ${TREE_EVIDENCE}"
log "完成（run_id=${RUN_ID}）"
