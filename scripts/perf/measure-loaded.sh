#!/usr/bin/env bash
# 带载腿测量驱动：**派单执行中**的 RSS / CPU 峰值采样（只测量，不优化）。
#
# 用法：
#   PERF_PROD_ROOT=<隔离构建副本> scripts/perf/measure-loaded.sh [duration_s] [interval_s]
#
# 三种腿（同一脚本、同一 build、同一 cwd ⇒ 逐项可比）：
#   1. 带载腿（默认）           ：采样窗内用仓库既有派单入口（stratix-dispatch.py assign）派 1 条最小任务；
#   2. 空载对照腿               ：PERF_LOADED_NO_DISPATCH=1 —— 同参数不派单 ⇒ 带载腿的差值基准；
#   3. 嵌入式 exec 形态带载腿   ：STRATIX_OPENCLAW_EXEC=1 + PERF_LOADED_BASE_PARENT=/tmp（见文件末注释）。
#
# 与基线腿（scripts/perf/measure-baseline.sh prod）的差异：
#   1. 采样窗内**施加载荷**（真实派单，覆盖 排队→执行→收尾）；
#   2. 实例的 cwd = 本工作区（不是构建副本）—— 派单落地的任务工作区要能从**真 git 检出**
#      建出 worktree（构建副本里那份是一次性 git init、没有提交 ⇒ 建不出 worktree）。
#
# 纪律（对齐派单合同）：
#   1. 独立端口 + 独立 dataDir/XDG 目录（全部落 gitignored 的 tmp/ 下，不写共享检出）；
#   2. 载荷 = 真实派单（短超时、fire-and-forget）；派单不可用时退化为只读调用风暴；
#   3. 收尾**按环境变量标记**认领并杀掉自己起的进程树（不按命令行匹配 ⇒ 不误伤 owner 实例）；
#   4. 收尾后核对端口已释放，证据落盘。
set -euo pipefail

DURATION_S="${1:-120}"
INTERVAL_S="${2:-3}"
SETTLE_S="${PERF_SETTLE_S:-20}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="${PERF_NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  CAND="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node"
  if [ -x "${CAND}" ]; then NODE_BIN="${CAND}"; else NODE_BIN="$(command -v node)"; fi
fi

GATEWAY_PORT="${PERF_LOADED_GW_PORT:-7631}"
WS_PORT="${PERF_LOADED_WS_PORT:-7632}"
CHARACTER_NAME="${PERF_LOADED_CHARACTER:-砌墨}"
CHARACTER_KIND="${PERF_LOADED_CHARACTER_KIND:-openclaw}"
INSTANCE_ID="${PERF_LOADED_INSTANCE:-wsp_sandbox}"
DRIVER_ID="${PERF_LOADED_DRIVER:-external:xunji}"
TASK_TIMEOUT_MS="${PERF_LOADED_TASK_TIMEOUT_MS:-120000}"
PROD_ROOT="${PERF_PROD_ROOT:-}"
DISPATCH_SCRIPT="${PERF_DISPATCH_SCRIPT:-/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py}"
MCP_URL="http://127.0.0.1:${GATEWAY_PORT}/mcp"
OUT_DIR="${ROOT}/reports/perf/data"

# 腿标签：同一规程下可跑多腿（默认 "loaded"；例：PERF_LEG_LABEL=loaded-exec 跑嵌入式 exec 形态）。
# 标签只影响证据文件名，不改任何测量口径。
LABEL="${PERF_LEG_LABEL:-loaded}"

# 运行时根：默认落工作区 gitignored 的 tmp/ 下。
# PERF_LOADED_BASE_PARENT 可改父目录（例：/tmp）—— 嵌入式 exec 形态把 CLI 的 TMPDIR 钉在
# <dataDir>/tmp，而任务沙箱只把 /tmp 整目录以可写方式 bind ⇒ dataDir 落 /tmp 下才跑得通。
BASE_PARENT="${PERF_LOADED_BASE_PARENT:-${ROOT}/tmp/perf-runtime}"

RUN_ID="stratix-perf-${LABEL}-$(date +%Y%m%d-%H%M%S)-$$"
BASE_DIR="${BASE_PARENT}/${RUN_ID}"
DATA_DIR="${BASE_DIR}/data"
LOG_DIR="${BASE_DIR}/logs"
CACHE_DIR="${BASE_DIR}/cache"
STATE_DIR="${BASE_DIR}/state"
CONFIG_DIR="${BASE_DIR}/config"

CSV="${OUT_DIR}/${LABEL}-rss-cpu.csv"
TREE_CSV="${OUT_DIR}/${LABEL}-tree.csv"
SUMMARY="${OUT_DIR}/${LABEL}-summary.json"
PROC_TSV="${OUT_DIR}/${LABEL}-proc-sample.tsv"
PS_CSV="${OUT_DIR}/${LABEL}-ps-crosscheck.csv"
MANIFEST="${OUT_DIR}/${LABEL}-run-manifest.json"
TEARDOWN="${OUT_DIR}/${LABEL}-teardown.txt"
TREE_EVIDENCE="${OUT_DIR}/${LABEL}-proc-tree.txt"
POLL_CSV="${OUT_DIR}/${LABEL}-task-poll.csv"
DISPATCH_OUT="${OUT_DIR}/${LABEL}-dispatch-stdout.txt"
DISPATCH_ERR="${OUT_DIR}/${LABEL}-dispatch-stderr.txt"

TASK_ID=""
DISPATCH_EXIT=0
LOAD_START_TS=""
LOAD_END_TS=""
CHARACTER_ID=""
START_TS=""
HEALTH_TS=""
HEALTH_JSON=""
END_TS=""
LEADERS=""
POLL_PID=""

log() { printf '[perf:loaded] %s\n' "$*"; }

port_busy() { ss -ltn "sport = :$1" 2>/dev/null | tail -n +2 | grep -q .; }

collect_pids() {
  "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1 | tr '\n' ' '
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

# 从 stdin 的 JSON 里取一个字段（点号路径）；取不到 ⇒ 打印 "-"
json_field() {
  "${NODE_BIN}" -e '
    const path = process.argv[1].split(".");
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      try {
        let value = JSON.parse(raw);
        for (const key of path) {
          if (value === null || value === undefined) { value = undefined; break; }
          value = value[key];
        }
        console.log(value === undefined || value === null ? "-" : value);
      } catch { console.log("-"); }
    });
  ' "$1"
}

# 每拍：① 仓库既有只读采样器 proc-sample.sh ② ps 一行核对 ③ 首拍落进程树证据
run_sampling_loop() {
  local deadline=$(( $(date +%s) + DURATION_S + SETTLE_S + 30 ))
  local first=1 pid pid_args="" pids ppid_ rss pcpu comm ts
  while [ "$(date +%s)" -lt "${deadline}" ]; do
    pids="$(collect_pids)"
    pid_args=""
    for pid in ${pids}; do
      [ -d "/proc/${pid}" ] || continue
      pid_args+=" --pid ${pid}"
    done
    if [ -n "${pid_args}" ]; then
      echo "# tick $(date -Is) | scripts/perf/proc-sample.sh${pid_args} --interval ${INTERVAL_S} --label ${LABEL}" >> "${PROC_TSV}"
      bash "${ROOT}/scripts/perf/proc-sample.sh"${pid_args} --interval "${INTERVAL_S}" --label "${LABEL}" >> "${PROC_TSV}" 2>&1 || true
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

# 载荷侧只读观测：每 10s 读一次任务状态（记录 排队→执行→收尾 的相位；读面，非载荷）
poll_task() {
  local task_id="$1"
  printf 'timestamp_iso,task_id,status,run_state,event_count,note\n' > "${POLL_CSV}"
  local i payload status run_state events
  for i in $(seq 1 $(( DURATION_S / 10 + 2 ))); do
    payload="$(python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_task_status \
      --args "{\"taskId\":\"${task_id}\"}" 2>/dev/null || true)"
    status="$(printf '%s' "${payload}" | json_field status)"
    run_state="$(printf '%s' "${payload}" | json_field run_receipt.state)"
    events="$(printf '%s' "${payload}" | json_field run_receipt.event_count)"
    printf '%s,%s,%s,%s,%s,\n' "$(date -Is)" "${task_id}" "${status}" "${run_state}" "${events}" >> "${POLL_CSV}"
    case "${status}" in completed|failed|cancelled) break ;; esac
    sleep 10
  done
}

# 收尾：按环境变量标记认领 ⇒ SIGTERM ⇒ 残留 SIGKILL ⇒ 端口释放核对
teardown() {
  {
    echo "=== teardown @ $(date -Is) (run_id=${RUN_ID}) ==="
    echo "--- 收尾前进程清单（按环境变量标记认领，不按命令行匹配） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1-3 || true
    echo "--- SIGTERM 进程组 ---"
    local groups g self_pgid
    groups="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --groups || true)"
    self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
    groups="$(echo ${groups} | tr ' ' '\n' | grep -v "^${self_pgid}$" | tr '\n' ' ')"
    for g in ${groups}; do kill -TERM -- "-${g}" 2>/dev/null && echo "SIGTERM -> pgid ${g}" || true; done
    sleep 5
    echo "--- 仍存活的进程（若有则 SIGKILL） ---"
    groups="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --groups || true)"
    self_pgid="$(ps -o pgid= -p $$ | tr -d ' ')"
    groups="$(echo ${groups} | tr ' ' '\n' | grep -v "^${self_pgid}$" | tr '\n' ' ')"
    for g in ${groups}; do kill -KILL -- "-${g}" 2>/dev/null && echo "SIGKILL -> pgid ${g}" || true; done
    sleep 2
    echo "--- 收尾后进程清单（应为空） ---"
    "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" || true
    echo "--- 端口占用核对（应为空） ---"
    for p in "${GATEWAY_PORT}" "${WS_PORT}"; do
      if port_busy "${p}"; then echo "端口 ${p}: 仍被占用 !!"; else echo "端口 ${p}: 已释放 ✓"; fi
    done
    echo "=== teardown done @ $(date -Is) ==="
  } > "${TEARDOWN}" 2>&1
  cat "${TEARDOWN}"
}

write_manifest() {
  export PERF_RUN_ID="${RUN_ID}" PERF_ROOT="${ROOT}" PERF_LEG_LABEL="${LABEL}"
  export PERF_NODE_BIN="${NODE_BIN}" PERF_NODE_VERSION="$("${NODE_BIN}" -v)"
  export PERF_GATEWAY_PORT="${GATEWAY_PORT}" PERF_WS_PORT="${WS_PORT}"
  export PERF_DATA_DIR="${DATA_DIR}" PERF_LOG_DIR="${LOG_DIR}" PERF_PROD_ROOT="${PROD_ROOT}"
  export PERF_START_TS="${START_TS}" PERF_HEALTH_TS="${HEALTH_TS}" PERF_HEALTH_JSON="${HEALTH_JSON}"
  export PERF_END_TS="${END_TS}" PERF_SETTLE_S="${SETTLE_S}" PERF_DURATION_S="${DURATION_S}" PERF_INTERVAL_S="${INTERVAL_S}"
  export PERF_CHARACTER_ID="${CHARACTER_ID}" PERF_CHARACTER_NAME="${CHARACTER_NAME}" PERF_CHARACTER_KIND="${CHARACTER_KIND}"
  export PERF_TASK_ID="${TASK_ID}" PERF_DISPATCH_EXIT="${DISPATCH_EXIT}"
  export PERF_LOAD_START_TS="${LOAD_START_TS}" PERF_LOAD_END_TS="${LOAD_END_TS}"
  export PERF_CSV="${CSV}" PERF_TREE_CSV="${TREE_CSV}" PERF_SUMMARY="${SUMMARY}"
  export PERF_PROC_TSV="${PROC_TSV}" PERF_PS_CSV="${PS_CSV}" PERF_TREE_EVIDENCE="${TREE_EVIDENCE}"
  export PERF_TEARDOWN="${TEARDOWN}" PERF_POLL_CSV="${POLL_CSV}" PERF_DISPATCH_OUT="${DISPATCH_OUT}" PERF_DISPATCH_ERR="${DISPATCH_ERR}"

  "${NODE_BIN}" --input-type=module -e '
    import fs from "node:fs";
    const env = process.env;
    const manifest = {
      leg: env.PERF_LEG_LABEL || "loaded",
      run_id: env.PERF_RUN_ID,
      node_binary: env.PERF_NODE_BIN,
      node_version: env.PERF_NODE_VERSION,
      repo_root: env.PERF_ROOT,
      ports: { gateway: Number(env.PERF_GATEWAY_PORT), ws: Number(env.PERF_WS_PORT) },
      data_dir: env.PERF_DATA_DIR,
      log_dir: env.PERF_LOG_DIR,
      prod_root: env.PERF_PROD_ROOT,
      start_command: "node " + env.PERF_PROD_ROOT + "/dist/stratix-gateway/index.js (cwd=" + env.PERF_ROOT +
        " PORT=" + env.PERF_GATEWAY_PORT + " WS_PORT=" + env.PERF_WS_PORT + " DATA_DIR=" + env.PERF_DATA_DIR + ")",
      started_at: env.PERF_START_TS,
      health_ok_at: env.PERF_HEALTH_TS,
      health_body: env.PERF_HEALTH_JSON,
      settle_s: Number(env.PERF_SETTLE_S),
      sampled_at: env.PERF_END_TS,
      duration_s: Number(env.PERF_DURATION_S),
      interval_s: Number(env.PERF_INTERVAL_S),
      load: {
        mode: env.PERF_TASK_ID ? "real-dispatch"
          : (env.PERF_LOAD_NO_DISPATCH === "1" ? "idle-control" : "readonly-storm"),
        character_name: env.PERF_CHARACTER_NAME,
        character_id: env.PERF_CHARACTER_ID,
        character_kind: env.PERF_CHARACTER_KIND,
        task_id: env.PERF_TASK_ID || null,
        dispatch_exit: Number(env.PERF_DISPATCH_EXIT),
        load_started_at: env.PERF_LOAD_START_TS,
        load_accepted_at: env.PERF_LOAD_END_TS,
        dispatch_command: "STRATIX_MCP_URL=http://127.0.0.1:" + env.PERF_GATEWAY_PORT + "/mcp python3 " +
          "/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py assign --instance wsp_sandbox --character " +
          env.PERF_CHARACTER_NAME + " --allowed-path reports/perf --timeout-ms 120000 --baseline-preflight off --driver external:xunji",
        dispatch_stdout: env.PERF_DISPATCH_OUT,
        dispatch_stderr: env.PERF_DISPATCH_ERR,
      },
      sample_csv: env.PERF_CSV,
      tree_csv: env.PERF_TREE_CSV,
      summary_json: env.PERF_SUMMARY,
      proc_sample_tsv: env.PERF_PROC_TSV,
      ps_crosscheck_csv: env.PERF_PS_CSV,
      proc_tree_evidence: env.PERF_TREE_EVIDENCE,
      task_poll_csv: env.PERF_POLL_CSV,
      teardown_evidence: env.PERF_TEARDOWN,
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
  ' "${MANIFEST}"
}

# ---------- 主体 ----------
if [ -z "${PROD_ROOT}" ] || [ ! -f "${PROD_ROOT}/dist/stratix-gateway/index.js" ]; then
  echo "PERF_PROD_ROOT 必须指向已构建的隔离副本（含 dist/stratix-gateway/index.js）" >&2
  exit 2
fi
if [ "${PERF_LOADED_NO_DISPATCH:-0}" != "1" ] && [ ! -f "${DISPATCH_SCRIPT}" ]; then
  echo "派单入口不存在：${DISPATCH_SCRIPT}（可用 PERF_DISPATCH_SCRIPT 覆盖）" >&2
  exit 2
fi

mkdir -p "${DATA_DIR}" "${LOG_DIR}" "${CACHE_DIR}" "${STATE_DIR}" "${CONFIG_DIR}" "${OUT_DIR}" "/tmp/sp-$$"

# /tmp inode 预检（unix socket / IPC 管道落 TMPDIR ⇒ inode 不足 ⇒ 起不来）
for i in $(seq 1 12); do
  FREE_INODES="$(df -i /tmp | awk 'NR==2 {print $4}')"
  if [ "${FREE_INODES:-0}" -ge 200 ]; then break; fi
  log "等待 /tmp 空闲 inode（当前 ${FREE_INODES}）..."
  sleep 5
done
log "/tmp 空闲 inode = $(df -i /tmp | awk 'NR==2 {print $4}')"

for p in "${GATEWAY_PORT}" "${WS_PORT}"; do
  if port_busy "${p}"; then
    echo "端口 ${p} 已被占用 ⇒ 换端口再测（绝不碰别人在用的实例）" >&2
    exit 3
  fi
done

START_TS="$(date -Is)"
log "起 prod 实例（leg=${LABEL}，cwd=${ROOT}，端口 ${GATEWAY_PORT}/${WS_PORT}，dataDir=${DATA_DIR}）"
(
  cd "${ROOT}" && setsid --fork \
    env -u STANDALONE_MODE -u STRATIX_MCP_TOKEN \
    STRATIX_PERF_RUN_ID="${RUN_ID}" \
    PORT="${GATEWAY_PORT}" WS_PORT="${WS_PORT}" BIND_ADDRESS="127.0.0.1" \
    DATA_DIR="${DATA_DIR}" STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}" \
    XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}" \
    TMPDIR="/tmp/sp-$$" STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)" \
    "${NODE_BIN}" "${PROD_ROOT}/dist/stratix-gateway/index.js" \
    > "${LOG_DIR}/prod-backend.log" 2>&1 &
)

log "等待健康检查通过 /health 与 /api/health ..."
READY=0
for i in $(seq 1 300); do
  if health_probe "${GATEWAY_PORT}"; then READY=1; break; fi
  sleep 1
done
if [ "${READY}" -ne 1 ]; then
  log "健康检查超时 ⇒ 放弃测量并收尾"
  for f in "${LOG_DIR}"/*.log; do [ -f "${f}" ] || continue; echo "--- ${f} (tail 25) ---" >&2; tail -25 "${f}" >&2 || true; done
  exit 4
fi
HEALTH_TS="$(date -Is)"
HEALTH_JSON="$(health_body "${GATEWAY_PORT}")"
log "健康检查通过 @ ${HEALTH_TS}：${HEALTH_JSON}"

log "静置 ${SETTLE_S}s（吸收启动期一次性开销）"
sleep "${SETTLE_S}"

# ---------- 名册供给：建角色（派单要先有角色，否则 unknown_character） ----------
if [ "${PERF_LOADED_NO_DISPATCH:-0}" != "1" ]; then
  CHARACTER_JSON="$(python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_character_create \
    --args "{\"name\":\"${CHARACTER_NAME}\",\"archetype\":\"${CHARACTER_KIND}\",\"persona\":\"只读性能测量用的最小角色：被派单后只回一行说明，不写文件、不跑构建。\"}" 2>&1 || true)"
  CHARACTER_ID="$(printf '%s' "${CHARACTER_JSON}" | json_field character_id)"
  if [ -z "${CHARACTER_ID}" ] || [ "${CHARACTER_ID}" = "-" ]; then
    echo "角色建档失败：${CHARACTER_JSON}" >&2
    exit 5
  fi
  log "角色就位：${CHARACTER_NAME} → ${CHARACTER_ID}（archetype=${CHARACTER_KIND}）"
fi

LEADERS="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --leaders | cut -f1 | tr '\n' ',' | sed 's/,$//')"
log "采样根（会话首进程）：${LEADERS}"

# ---------- 采样 + 载荷 ----------
# 证据文件按腿**覆盖**而非追加：proc-sample.tsv / ps-crosscheck.csv 是逐拍追加写的，
#   不清空会把上几腿的行混进同一份证据（实测 2026-12-26：同文件里出现两腿的 pid）。
: > "${PROC_TSV}"
: > "${PS_CSV}"

( run_sampling_loop ) &
LOOP_PID=$!

"${NODE_BIN}" "${ROOT}/scripts/perf/sample-rss-cpu.mjs" \
  --label "${LABEL}" --root-pid "${LEADERS}" \
  --duration-s "${DURATION_S}" --interval-s "${INTERVAL_S}" \
  --out "${CSV}" --tree-out "${TREE_CSV}" --summary-out "${SUMMARY}" &
SAMPLER_PID=$!

sleep 2
LOAD_START_TS="$(date -Is)"

if [ "${PERF_LOADED_NO_DISPATCH:-0}" = "1" ]; then
  # 空载对照腿：同一脚本、同一 build、同一 cwd、同一采样参数，**不派单** ⇒ 与带载腿逐项可比。
  log "空载对照腿（PERF_LOADED_NO_DISPATCH=1）⇒ 不派单，仅采样"
  export PERF_LOAD_NO_DISPATCH=1
  printf 'timestamp_iso,task_id,status,run_state,event_count,note\n' > "${POLL_CSV}"
  printf '%s,,-,-,-,idle-control-leg\n' "$(date -Is)" >> "${POLL_CSV}"
  LOAD_END_TS="$(date -Is)"
else
  log "派单开始 @ ${LOAD_START_TS}（角色 ${CHARACTER_NAME}，超时 ${TASK_TIMEOUT_MS}ms，fire-and-forget）"
  cat > "${BASE_DIR}/dispatch-prompt.md" <<'EOF'
# 性能采样用最小派单（只读）

这是一次性能采样用的最小派单。请只做一件事：回复一行「测量载荷已执行」。

禁止：创建/修改/删除任何文件；运行构建、测试、安装命令；git commit / push / PR / merge。
EOF

  set +e
  env STRATIX_MCP_URL="${MCP_URL}" timeout 240 python3 "${DISPATCH_SCRIPT}" assign \
    --instance "${INSTANCE_ID}" \
    --character "${CHARACTER_NAME}" \
    --prompt-file "${BASE_DIR}/dispatch-prompt.md" \
    --allowed-path reports/perf \
    --verification-command 'bash -lc "git rev-parse HEAD"' \
    --timeout-ms "${TASK_TIMEOUT_MS}" \
    --baseline-preflight off \
    --driver "${DRIVER_ID}" > "${DISPATCH_OUT}" 2> "${DISPATCH_ERR}"
  DISPATCH_EXIT=$?
  set -e
  log "派单命令退出码 ${DISPATCH_EXIT}"

  TASK_ID="$(grep -oE '"task_id"[[:space:]]*:[[:space:]]*"[^"]+"' "${DISPATCH_OUT}" | head -1 | grep -oE '"[^"]+"$' | tr -d '"' || true)"
  if [ -z "${TASK_ID}" ]; then
    TASK_ID="$(grep -oE '^task_id: [^ ]+' "${DISPATCH_OUT}" | head -1 | awk '{print $2}' || true)"
  fi
  LOAD_END_TS="$(date -Is)"
  if [ -n "${TASK_ID}" ]; then
    log "派单受理：task_id=${TASK_ID}（起 ${LOAD_START_TS} / 受理 ${LOAD_END_TS}）"
    poll_task "${TASK_ID}" &
    POLL_PID=$!
  else
    log "派单未受理（详见 ${DISPATCH_ERR}）⇒ 载荷退化为只读调用风暴"
    python3 - <<PY > "${OUT_DIR}/${LABEL}-readonly-storm.txt" 2>&1 &
import json, time, urllib.request
url = "${MCP_URL}"
end = time.time() + ${DURATION_S}
calls = 0
while time.time() < end:
    for tool, args in (("stratix_task_list", {}), ("stratix_queue_status", {}), ("stratix_registry", {})):
        body = json.dumps({"jsonrpc": "2.0", "method": "tools/call", "id": calls + 1,
                           "params": {"name": tool, "arguments": args}}).encode()
        request = urllib.request.Request(url, data=body, headers={"content-type": "application/json", "accept": "application/json"})
        try:
            urllib.request.urlopen(request, timeout=10).read()
            calls += 1
        except Exception:
            pass
    time.sleep(1)
print("只读风暴调用次数:", calls)
PY
    POLL_PID=$!
  fi
fi

wait "${SAMPLER_PID}" || true
kill "${LOOP_PID}" 2>/dev/null || true
wait "${LOOP_PID}" 2>/dev/null || true
if [ -n "${POLL_PID}" ]; then
  kill "${POLL_PID}" 2>/dev/null || true
  wait "${POLL_PID}" 2>/dev/null || true
fi
END_TS="$(date -Is)"
log "采样结束 @ ${END_TS}"

# ---------- 收尾 ----------
# 载荷侧收尾：先撤单（让网关自己回收 CLI），再杀进程树（兜底）。
if [ -n "${TASK_ID}" ]; then
  python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_task_cancel \
    --args "{\"taskId\":\"${TASK_ID}\",\"driver\":\"${DRIVER_ID}\"}" > "${OUT_DIR}/${LABEL}-task-cancel.json" 2>&1 || true
  log "撤单回执：$(head -c 300 "${OUT_DIR}/${LABEL}-task-cancel.json" 2>/dev/null)"
fi

teardown
write_manifest

log "产物：${CSV} / ${TREE_CSV} / ${SUMMARY} / ${PROC_TSV} / ${PS_CSV} / ${POLL_CSV} / ${MANIFEST} / ${TEARDOWN} / ${TREE_EVIDENCE}"
log "完成（run_id=${RUN_ID}，载荷 task_id=${TASK_ID:-none}）"
