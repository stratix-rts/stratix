#!/usr/bin/env bash
# 带载基线腿（task_1798344639255_3）：**派单执行中**的 dev/prod RSS / CPU 采样（只测量，不优化）。
#
# 职责（对齐本单 SPEC）：
#   · prod 带载腿：起隔离 prod 实例（独立端口 + 独立 dataDir）→ 健康门 → 静置 → 采样窗内
#     经该实例自己的 MCP 端口**真派 1 条真实任务**（agent 读本工作区 docs/UBIQUITOUS-LANGUAGE.md
#     写一段摘要到该实例 dataDir 的 reports/ 下），任务保持 running 到采样窗结束 → 按标记收尾 → 端口核对。
#   · dev 带载腿：同一规程起 dev 实例（tsx 直跑网关入口 + vite dev server）→ 健康门 → 静置 → 采样。
#     dev 腿**不派单**：派单落地的任务工作区/进程树与本 dev 树无法区分，收尾按标记认领会越界杀到
#     载荷树 ⇒ 记为"dev 带载规程缺口"，如实写进报告（SPEC 设计结论③的 dev 带载没有干净的实现路径）。
#   · 差值基准不重跑：12-26 已留档同规程空载腿（reports/perf/data/{loaded,idle-control}-summary.json），
#     本单直接对照那份数据取差值（同 build 链 / 同 cwd 口径 / 同采样算法）。
#
# 复用（不另造）：sample-rss-cpu.mjs / find-run-pids.mjs / proc-sample.sh / proc-tree.sh 原样复用；
#   编排骨架与 measure-baseline.sh / measure-loaded.sh 同构（隔离 → 健康门 → 静置 → 采样 → 收尾）。
#
# 仓与 cwd（prod 腿真派单的前置，attempt1 教训）：
#   派单受理后网关要给任务建隔离工作区（`git worktree add -b …`，要在**共享 gitdir** 的
#   refs/heads/ 下建分支 lock）。attempt1（2026-12-27 12:18）实例 cwd=本工作区 ⇒ gitdir 指向
#   /home/hotjp/Work/stratix/.git，测量沙箱对共享检出只读 ⇒ 派单任务秒败 workspace_unavailable
#   （证据：reports/perf/data/loadprod-attempt1-gitdir-readonly.txt）。
#   ⇒ prod 腿实例 cwd 改挂**可写浅克隆仓** tmp/perf-loadrepo/<run_id>
#   （`git clone --depth=1 --no-local`：纯本地文件拷贝、不联网、不写共享 gitdir ⇒ owner 检出零接触）。
#
# CLI 通道选择（attempt2~4 教训，2026-12-27 12:22~12:33）：
#   测量沙箱对 $HOME 只读 ⇒ dsh CLI 首启铺 profile 写 ~/.dsh/profiles/… EROFS 秒崩
#   （failureCode=boot_crash）。attempt3/4 试过 HOME=cli-home（进程 env + STRATIX_CLI_ENV
#   注入）双通道，均无效：STRATIX_CLI_ENV 在任务执行路径被 resolveTaskExecutionEnv 的
#   BLOCKED_KEYS 剥掉（task-execution-environment.ts），HOME 又不在 assembleSpawnEnv 的
#   任何一级 ⇒ CLI 拿到的仍是只读真实 HOME。mise 三目录钉回真实路径更是自埋雷——
#   钉过去的 MISE_STATE_DIR 在 CLI 沙箱里只读（网关自身有 EROFS 补救，CLI 没有）。
#   ⇒ 零改动修法＝复刻 12-26 带载腿成功形状：载荷角色 archetype 用 openclaw
#   （CLI 种类由角色 agent_kind 决定；openclaw 状态目录 ~/.openclaw 可写，无 dsh 的
#   profile 首启写盘问题；12-26 manifest 的 character_kind=openclaw + --driver
#   external:xunji 实证驻留成功）。dsh 通道在此测量沙箱下的缺口如实披露进报告。
#
# 编排腿自杀保险（attempt2 教训）：采样结束后若 stdout 管道破裂（SIGPIPE/141），
#   腿会死在取证段 ⇒ 收尾（撤单/杀树/端口核对/manifest）全跳过。⇒ 全程忽略 SIGPIPE，
#   让腿无论如何走完收尾；收尾之后的产物落盘不依赖 stdout。
#   attempt3 补强：trap '' PIPE 只是把 SIGPIPE 变成 write EPIPE 报错，仍会被 set -e 收割。
#   ⇒ 采样窗一结束就 `exec > finalize.log 2>&1` 换道：收尾全程不再依赖外部管道存活
#   （代价：末尾几行进度只进 run 目录日志，不再上控制台——可接受，证据以文件为准）。
#
# 纪律（对齐派单合同）：
#   1. 独立端口 + 独立 dataDir/XDG（全落工作区 gitignored tmp/ 下，不写共享检出）；
#   2. prod 腿载荷 = 真实派单（fire-and-forget，不 wait，任务 running 到采样窗结束）；
#      派单只打本实例自己的 MCP 端口，不碰 owner 的 7724/7524 等实例；
#   3. 收尾**按环境变量标记**（STRATIX_PERF_RUN_ID）认领并杀掉自己起的进程树（不按命令行匹配）；
#   4. 收尾后核对端口已释放，证据落盘；tmp 大产物（构建副本 / 运行时目录）留给收尾脚本统一清理并留痕。
#
# 用法：
#   PERF_PROD_ROOT=<隔离构建副本> scripts/perf/measure-load.sh prod  [duration_s] [interval_s]
#   scripts/perf/measure-load.sh dev  [duration_s] [interval_s]
set -euo pipefail

MODE="${1:-prod}"
DURATION_S="${2:-120}"
INTERVAL_S="${3:-3}"
SETTLE_S="${PERF_SETTLE_S:-20}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

NODE_BIN="${PERF_NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  CAND="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node"
  if [ -x "${CAND}" ]; then NODE_BIN="${CAND}"; else NODE_BIN="$(command -v node)"; fi
fi

RUN_ID="stratix-perf-load${MODE}-$(date +%Y%m%d-%H%M%S)-$$"
BASE_DIR="${ROOT}/tmp/perf-runtime/${RUN_ID}"
DATA_DIR="${BASE_DIR}/data"
LOG_DIR="${BASE_DIR}/logs"
CACHE_DIR="${BASE_DIR}/cache"
STATE_DIR="${BASE_DIR}/state"
CONFIG_DIR="${BASE_DIR}/config"
VITE_CACHE="${BASE_DIR}/vite-cache"
RUN_HOME="${BASE_DIR}/cli-home"
OUT_DIR="${ROOT}/reports/perf/data"
# [订阅契约 docs/design/world-subscription-contract.md §7 · 本机开发兜底] perf 脚本不经服务启动：这里的 STRATIX_WORLD_PATH 与字面缺省路径
#   只是手工跑基线时的兜底（owner 本机布局），不是服务 reach-in；服务侧只读 <dataDir>/.stratix/world-manifest.json（§2 ①）。
WORLD_ROOT="${STRATIX_WORLD_PATH:-/home/hotjp/Work/stratix-world}"

# 测量腿必须走完收尾：stdout 管道破裂（读方提前关闭）时继续跑，不许 141 半途死。
trap '' PIPE
PROD_ROOT="${PERF_PROD_ROOT:-}"
REPO_DIR="${ROOT}/tmp/perf-loadrepo/${RUN_ID}"
DISPATCH_SCRIPT="${PERF_DISPATCH_SCRIPT:-/home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py}"
DOC_SRC="${DOC_SRC:-${ROOT}/docs/UBIQUITOUS-LANGUAGE.md}"

case "${MODE}" in
  dev)  LEG="loaddev";  GATEWAY_PORT="${PERF_DEV_GW_PORT:-7621}"; WS_PORT="${PERF_DEV_WS_PORT:-7622}"; VITE_PORT="${PERF_DEV_VITE_PORT:-7623}" ;;
  prod) LEG="loadprod"; GATEWAY_PORT="${PERF_PROD_GW_PORT:-7631}"; WS_PORT="${PERF_PROD_WS_PORT:-7632}"; VITE_PORT="" ;;
  *) echo "用法: measure-load.sh {dev|prod} [duration_s] [interval_s]" >&2; exit 2 ;;
esac

MCP_URL="http://127.0.0.1:${GATEWAY_PORT}/mcp"
CSV="${OUT_DIR}/${LEG}-rss-cpu.csv"
TREE_CSV="${OUT_DIR}/${LEG}-tree.csv"
SUMMARY="${OUT_DIR}/${LEG}-summary.json"
PROC_TSV="${OUT_DIR}/${LEG}-proc-sample.tsv"
PS_CSV="${OUT_DIR}/${LEG}-ps-crosscheck.csv"
MANIFEST="${OUT_DIR}/${LEG}-run-manifest.json"
TEARDOWN="${OUT_DIR}/${LEG}-teardown.txt"
TREE_EVIDENCE="${OUT_DIR}/${LEG}-proc-tree.txt"
POLL_CSV="${OUT_DIR}/${LEG}-task-poll.csv"
DISPATCH_OUT="${OUT_DIR}/${LEG}-dispatch-stdout.txt"
DISPATCH_ERR="${OUT_DIR}/${LEG}-dispatch-stderr.txt"
SESSION_OUT="${OUT_DIR}/${LEG}-task-session.txt"
PAYLOAD_PROOF="${OUT_DIR}/${LEG}-payload-proof.txt"

TASK_ID=""
CHARACTER_ID=""
DISPATCH_EXIT=0
START_TS=""
HEALTH_TS=""
HEALTH_JSON=""
END_TS=""
LEADERS=""
POLL_PID=""

log() { printf '[perf:load%s] %s\n' "${MODE}" "$*"; }

port_busy() { ss -ltn "sport = :$1" 2>/dev/null | tail -n +2 | grep -q .; }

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

collect_pids() {
  "${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" | cut -f1 | tr '\n' ' '
}

# 每拍：① 仓库既有只读采样器 proc-sample.sh ② ps 一行核对 ③ 首拍落进程树证据
run_sampling_loop() {
  local deadline=$(( $(date +%s) + DURATION_S + SETTLE_S + 120 ))
  local first=1 pid pid_args="" pids ppid_ rss pcpu comm ts
  while [ "$(date +%s)" -lt "${deadline}" ]; do
    pids="$(collect_pids)"
    pid_args=""
    for pid in ${pids}; do
      [ -d "/proc/${pid}" ] || continue
      pid_args+=" --pid ${pid}"
    done
    if [ -n "${pid_args}" ]; then
      echo "# tick $(date -Is) | scripts/perf/proc-sample.sh${pid_args} --interval ${INTERVAL_S} --label ${LEG}" >> "${PROC_TSV}"
      bash "${ROOT}/scripts/perf/proc-sample.sh"${pid_args} --interval "${INTERVAL_S}" --label "${LEG}" >> "${PROC_TSV}" 2>&1 || true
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
    for p in "${GATEWAY_PORT}" "${WS_PORT}" "${VITE_PORT:-}"; do
      [ -z "${p}" ] && continue
      if port_busy "${p}"; then echo "端口 ${p}: 仍被占用 !!"; else echo "端口 ${p}: 已释放 ✓"; fi
    done
    echo "=== teardown done @ $(date -Is) ==="
  } > "${TEARDOWN}" 2>&1
  cat "${TEARDOWN}"
}

write_manifest() {
  export PERF_RUN_ID="${RUN_ID}" PERF_ROOT="${ROOT}" PERF_LEG="${LEG}" PERF_MODE="${MODE}"
  export PERF_NODE_BIN="${NODE_BIN}" PERF_NODE_VERSION="$("${NODE_BIN}" -v)"
  export PERF_GATEWAY_PORT="${GATEWAY_PORT}" PERF_WS_PORT="${WS_PORT}" PERF_VITE_PORT="${VITE_PORT}"
  export PERF_DATA_DIR="${DATA_DIR}" PERF_LOG_DIR="${LOG_DIR}" PERF_PROD_ROOT="${PROD_ROOT}"
  export PERF_REPO_DIR="${REPO_DIR}"
  export PERF_RUN_HOME="${RUN_HOME}"
  export PERF_START_TS="${START_TS}" PERF_HEALTH_TS="${HEALTH_TS}" PERF_HEALTH_JSON="${HEALTH_JSON}"
  export PERF_END_TS="${END_TS}" PERF_SETTLE_S="${SETTLE_S}" PERF_DURATION_S="${DURATION_S}" PERF_INTERVAL_S="${INTERVAL_S}"
  export PERF_CHARACTER_ID="${CHARACTER_ID}" PERF_TASK_ID="${TASK_ID}" PERF_DISPATCH_EXIT="${DISPATCH_EXIT}"
  export PERF_DOC_SRC="${DOC_SRC}"
  export PERF_CSV="${CSV}" PERF_TREE_CSV="${TREE_CSV}" PERF_SUMMARY="${SUMMARY}"
  export PERF_PROC_TSV="${PROC_TSV}" PERF_PS_CSV="${PS_CSV}" PERF_TREE_EVIDENCE="${TREE_EVIDENCE}"
  export PERF_TEARDOWN="${TEARDOWN}" PERF_POLL_CSV="${POLL_CSV}" PERF_DISPATCH_OUT="${DISPATCH_OUT}" PERF_DISPATCH_ERR="${DISPATCH_ERR}"

  "${NODE_BIN}" --input-type=module -e '
    import fs from "node:fs";
    const env = process.env;
    const manifest = {
      leg: env.PERF_LEG,
      mode: env.PERF_MODE,
      task_id_of_this_measurement: "task_1798344639255_3",
      run_id: env.PERF_RUN_ID,
      node_binary: env.PERF_NODE_BIN,
      node_version: env.PERF_NODE_VERSION,
      repo_root: env.PERF_ROOT,
      ports: { gateway: Number(env.PERF_GATEWAY_PORT), ws: Number(env.PERF_WS_PORT),
               vite: env.PERF_VITE_PORT ? Number(env.PERF_VITE_PORT) : null },
      data_dir: env.PERF_DATA_DIR,
      log_dir: env.PERF_LOG_DIR,
      prod_root: env.PERF_PROD_ROOT || null,
      repo_dir: env.PERF_MODE === "dev" ? env.PERF_ROOT : env.PERF_REPO_DIR,
      run_home: env.PERF_RUN_HOME,
      start_command: env.PERF_MODE === "dev"
        ? "node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts + node scripts/perf/vite-server.mjs (cwd=" + env.PERF_ROOT + ")"
        : "node " + env.PERF_PROD_ROOT + "/dist/stratix-gateway/index.js (cwd=" + env.PERF_REPO_DIR + "，可写浅克隆仓)",
      started_at: env.PERF_START_TS,
      health_ok_at: env.PERF_HEALTH_TS,
      health_body: env.PERF_HEALTH_JSON,
      settle_s: Number(env.PERF_SETTLE_S),
      sampled_at: env.PERF_END_TS,
      duration_s: Number(env.PERF_DURATION_S),
      interval_s: Number(env.PERF_INTERVAL_S),
      load: {
        mode: env.PERF_TASK_ID ? "real-dispatch" : "none-dev-regime-gap",
        dispatch_doc_source: env.PERF_DOC_SRC || null,
        character_id: env.PERF_CHARACTER_ID || null,
        task_id: env.PERF_TASK_ID || null,
        dispatch_exit: Number(env.PERF_DISPATCH_EXIT),
        dispatch_stdout: env.PERF_DISPATCH_OUT || null,
        dispatch_stderr: env.PERF_DISPATCH_ERR || null,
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
if [ "${MODE}" = "prod" ] && { [ -z "${PROD_ROOT}" ] || [ ! -f "${PROD_ROOT}/dist/stratix-gateway/index.js" ]; }; then
  echo "PERF_PROD_ROOT 必须指向已构建的隔离副本（含 dist/stratix-gateway/index.js）" >&2
  exit 2
fi
if [ ! -f "${DOC_SRC}" ]; then
  echo "载荷原文缺失：${DOC_SRC}" >&2
  exit 2
fi

mkdir -p "${DATA_DIR}" "${LOG_DIR}" "${CACHE_DIR}" "${STATE_DIR}" "${CONFIG_DIR}" "${VITE_CACHE}" "${OUT_DIR}" "/tmp/sp-$$"

# prod 腿前置：可写浅克隆仓（真派单要建 git worktree ⇒ 实例的 gitdir 必须可写；见文件头注释）
setup_repo() {
  local src_repo="/home/hotjp/Work/stratix"
  log "浅克隆被测仓 → ${REPO_DIR}（--depth=1 --no-local：纯本地拷贝，不写共享 gitdir、不联网）"
  mkdir -p "$(dirname "${REPO_DIR}")"
  if ! git clone --quiet --depth=1 --no-local "${src_repo}" "${REPO_DIR}" 2> "${BASE_DIR}/git-clone.log"; then
    echo "浅克隆失败（见 ${BASE_DIR}/git-clone.log）" >&2
    cat "${BASE_DIR}/git-clone.log" >&2 || true
    exit 7
  fi
  git -C "${REPO_DIR}" rev-parse HEAD > "${BASE_DIR}/git-clone-head.txt"
  log "克隆就位：$(cat "${BASE_DIR}/git-clone-head.txt")（分支 $(git -C "${REPO_DIR}" rev-parse --abbrev-ref HEAD)）"
}
if [ "${MODE}" = "prod" ]; then setup_repo; fi

# /tmp inode 预检（unix socket / IPC 管道落 TMPDIR ⇒ inode 不足 ⇒ 起不来）
for i in $(seq 1 12); do
  FREE_INODES="$(df -i /tmp | awk 'NR==2 {print $4}')"
  if [ "${FREE_INODES:-0}" -ge 200 ]; then break; fi
  log "等待 /tmp 空闲 inode（当前 ${FREE_INODES}）..."
  sleep 5
done
log "/tmp 空闲 inode = $(df -i /tmp | awk 'NR==2 {print $4}')"

for p in "${GATEWAY_PORT}" "${WS_PORT}" "${VITE_PORT:-}"; do
  [ -z "${p}" ] && continue
  if port_busy "${p}"; then
    echo "端口 ${p} 已被占用 ⇒ 换端口再测（绝不碰别人在用的实例）" >&2
    exit 3
  fi
done

START_TS="$(date -Is)"
if [ "${MODE}" = "dev" ]; then
  # ① 后端：与 scripts/dev.mjs 的 backend launch 同一条命令（tsx 直跑网关入口），端口/目录改隔离值。
  log "起 dev backend（tsx 直跑 src/stratix-gateway/index.ts，端口 ${GATEWAY_PORT}/${WS_PORT}，dataDir=${DATA_DIR}）"
  ( cd "${ROOT}" && setsid --fork \
      env STRATIX_PERF_RUN_ID="${RUN_ID}" \
      PORT="${GATEWAY_PORT}" WS_PORT="${WS_PORT}" BIND_ADDRESS="127.0.0.1" \
      DATA_DIR="${DATA_DIR}" STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}" \
      XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}" \
      TMPDIR="/tmp/sp-$$" STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)" \
      "${NODE_BIN}" "${ROOT}/node_modules/tsx/dist/cli.mjs" src/stratix-gateway/index.ts \
      > "${LOG_DIR}/dev-backend.log" 2>&1 & )
  # ② 前端：仓库既有 perf 启动器（root/config=world 检出；cacheDir 覆写 ⇒ 不写共享 node_modules）
  ( cd "${ROOT}" && setsid --fork \
      env STRATIX_WORLD_PATH="${WORLD_ROOT}" PERF_VITE_PORT="${VITE_PORT}" PERF_VITE_CACHE_DIR="${VITE_CACHE}" \
      STRATIX_PERF_RUN_ID="${RUN_ID}" \
      "${NODE_BIN}" "${ROOT}/scripts/perf/vite-server.mjs" \
      > "${LOG_DIR}/dev-frontend.log" 2>&1 & )
else
  # prod 实例 cwd = 可写浅克隆仓（不是共享检出、也不是构建副本）：
  # 派单建任务工作区要在实例 gitdir 建分支 ref ⇒ gitdir 必须可写（attempt1 教训，见文件头注释）。
  log "起 prod 实例（cwd=${REPO_DIR}，端口 ${GATEWAY_PORT}/${WS_PORT}，dataDir=${DATA_DIR}）"
  # env 零特殊化（attempt4 教训）：不注 HOME、不注 STRATIX_CLI_ENV（任务路径会被
  # BLOCKED_KEYS 剥掉）、不钉 MISE_*（CLI 沙箱里真实 mise 路径只读 ⇒ 自埋 EROFS 雷；
  # 网关自身已有 mise EROFS 补救 + 走 mise wrapper 解析 CLI，与 12-26 成功腿同形）。
  ( cd "${REPO_DIR}" && setsid --fork \
      env -u STANDALONE_MODE -u STRATIX_MCP_TOKEN \
      STRATIX_PERF_RUN_ID="${RUN_ID}" \
      XDG_DATA_HOME="${RUN_HOME}/data" XDG_STATE_HOME="${STATE_DIR}" XDG_CACHE_HOME="${CACHE_DIR}" XDG_CONFIG_HOME="${CONFIG_DIR}" \
      PORT="${GATEWAY_PORT}" WS_PORT="${WS_PORT}" BIND_ADDRESS="127.0.0.1" \
      DATA_DIR="${DATA_DIR}" STRATIX_DATA_DIR="${DATA_DIR}" STRATIX_LOG_DIR="${LOG_DIR}" \
      TMPDIR="/tmp/sp-$$" STRATIX_GIT_COMMIT="$(git -C "${ROOT}" rev-parse HEAD 2>/dev/null || true)" \
      "${NODE_BIN}" "${PROD_ROOT}/dist/stratix-gateway/index.js" \
      > "${LOG_DIR}/prod-backend.log" 2>&1 & )
fi

log "等待健康检查通过 /health 与 /api/health ..."
READY=0
for i in $(seq 1 300); do
  if health_probe "${GATEWAY_PORT}"; then READY=1; break; fi
  sleep 1
done
if [ "${READY}" -ne 1 ]; then
  log "健康检查超时 ⇒ 放弃测量并收尾"
  for f in "${LOG_DIR}"/*.log; do [ -f "${f}" ] || continue; echo "--- ${f} (tail 25) ---" >&2; tail -25 "${f}" >&2 || true; done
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

log "静置 ${SETTLE_S}s（吸收启动期一次性开销）"
sleep "${SETTLE_S}"

# ---------- prod 腿：派单前置（建角色；空实例名册为空，缺角色 ⇒ 派单必回 unknown_character） ----------
if [ "${MODE}" = "prod" ]; then
  CHARACTER_JSON="$(python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_character_create \
    --args '{"name":"试锋","archetype":"openclaw","persona":"性能测量载荷：读 docs/UBIQUITOUS-LANGUAGE.md 写一段摘要到本实例 dataDir 的 reports/ 下。除此之外不碰任何文件。"}' 2>&1 || true)"
  CHARACTER_ID="$(printf '%s' "${CHARACTER_JSON}" | json_field character_id)"
  if [ -z "${CHARACTER_ID}" ] || [ "${CHARACTER_ID}" = "-" ]; then
    echo "角色建档失败：${CHARACTER_JSON}" >&2
    teardown
    exit 6
  fi
  log "角色就位：试锋 → ${CHARACTER_ID}"
fi

LEADERS="$("${NODE_BIN}" "${ROOT}/scripts/perf/find-run-pids.mjs" --marker "${RUN_ID}" --leaders | cut -f1 | tr '\n' ',' | sed 's/,$//')"
log "采样根（会话首进程）：${LEADERS}"

# ---------- 采样 + 载荷 ----------
# 证据文件按腿**覆盖**而非追加：proc-sample.tsv / ps-crosscheck.csv 是逐拍追加写的，
#   不清空会把上几腿的行混进同一份证据（12-26 实测教训）。
: > "${PROC_TSV}"
: > "${PS_CSV}"

( run_sampling_loop ) &
LOOP_PID=$!

"${NODE_BIN}" "${ROOT}/scripts/perf/sample-rss-cpu.mjs" \
  --label "${LEG}" --root-pid "${LEADERS}" \
  --duration-s "${DURATION_S}" --interval-s "${INTERVAL_S}" \
  --out "${CSV}" --tree-out "${TREE_CSV}" --summary-out "${SUMMARY}" &
SAMPLER_PID=$!

sleep 2

if [ "${MODE}" = "prod" ]; then
  # 真实派单：载荷任务读本工作区 docs/UBIQUITOUS-LANGUAGE.md，写摘要到本实例 dataDir 的 reports/ 下。
  # prompt 全文落载荷自己的 BASE_DIR（隔离 dataDir 内），不落共享检出。
  cat > "${BASE_DIR}/dispatch-prompt.md" <<EOF
# 性能采样载荷（带载腿）：写一份摘要

你是一次性能测量里的真实载荷。只做一件事：

1. 读本任务工作区里的 docs/UBIQUITOUS-LANGUAGE.md（约 437 行的术语表）。
2. 把它写成一段 150~250 字的中文摘要，保存到本任务工作区的 reports/perf/data/loadprod-payload-summary.md
   （目录不存在就先建）。文件开头加一行标题「# 带载腿载荷摘要（自动生成）」。
3. 完成后回复一行：已完成摘要写入。

边界：除上述这一个新文件外，禁止创建/修改/删除任何其他文件；
禁止运行构建、测试、安装命令；禁止 git commit / push / PR / merge。
EOF

  log "派单开始（角色 试锋/${CHARACTER_ID}，超时 ${PERF_TASK_TIMEOUT_MS:-900000}ms，fire-and-forget）"
  set +e
  env STRATIX_MCP_URL="${MCP_URL}" timeout 240 python3 "${DISPATCH_SCRIPT}" assign \
    --instance "${PERF_INSTANCE_ID:-wsp_sandbox}" \
    --character "${CHARACTER_ID}" \
    --prompt-file "${BASE_DIR}/dispatch-prompt.md" \
    --allowed-path reports/perf \
    --verification-command 'bash -lc "test -f reports/perf/data/loadprod-payload-summary.md"' \
    --timeout-ms "${PERF_TASK_TIMEOUT_MS:-900000}" \
    --baseline-preflight off \
    --driver "${PERF_DRIVER_ID:-external:xunji}" \
    --title "perf带载采样载荷" \
    > "${DISPATCH_OUT}" 2> "${DISPATCH_ERR}"
  DISPATCH_EXIT=$?
  set -e
  log "派单命令退出码 ${DISPATCH_EXIT}"

  TASK_ID="$(grep -oE '"task_id"[[:space:]]*:[[:space:]]*"[^"]+"' "${DISPATCH_OUT}" | head -1 | grep -oE '"[^"]+"$' | tr -d '"' || true)"
  if [ -z "${TASK_ID}" ]; then
    TASK_ID="$(grep -oE '^task_id: [^ ]+' "${DISPATCH_OUT}" | head -1 | awk '{print $2}' || true)"
  fi
  if [ -n "${TASK_ID}" ]; then
    log "派单受理：task_id=${TASK_ID}（任务保持 running 至采样窗结束）"
    poll_task "${TASK_ID}" &
    POLL_PID=$!
  else
    log "派单未受理（详见 ${DISPATCH_ERR}）⇒ 本腿无载荷，如实记录"
  fi
else
  printf 'timestamp_iso,task_id,status,run_state,event_count,note\n' > "${POLL_CSV}"
  printf '%s,,-,-,-,dev-leg-no-dispatch\n' "$(date -Is)" >> "${POLL_CSV}"
  log "dev 腿按本脚本口径不派单（收尾认领越界风险，见脚本头注释）⇒ 仅采样"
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

# ---------- 载荷证据 ----------
# 收尾换道（attempt3 教训）：外部管道已不可信，从此 stdout/stderr 落 run 目录日志。
exec > "${LOG_DIR}/finalize.log" 2>&1
# 收尾取证（attempt4 教训：finalize.log 空但 proof 已写 ⇒ 死点无行号证据）：
#   换道后开 xtrace（PS4 带行号），并装 EXIT trap 留痕——腿无论死在哪一行，都留下行号与退出码。
set -x
PS4='+L$LINENO '
# 收尾段 = 尽力取证（attempt5 定谳）：`set -euo pipefail` 之下，组内 `find | head -30`
# 会因 head 截断让 find 吃 SIGPIPE ⇒ pipefail 判管道非零 ⇒ set -e 收割整个收尾段
# （attempt4/5 同一条线，attempt2 外层 SIGPIPE 同族）。收尾不许任何一步炸掉后续步骤 ⇒ set +e。
set +e
trap 'rc=$?; echo "[exit-trap] 腿以 rc=${rc} 结束 @ $(date -Is)" >> "${LOG_DIR}/finalize.log"' EXIT

if [ -n "${TASK_ID}" ]; then
  {
    echo "=== 载荷侧证据 @ $(date -Is) (task_id=${TASK_ID}) ==="
    python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_task_status \
      --args "{\"taskId\":\"${TASK_ID}\"}" 2>&1 || true
    echo "--- 载荷摘要文件（若已落盘） ---"
    ls -la "${DATA_DIR}/task-workspaces/${TASK_ID}/worktree/reports/perf/data/" 2>&1 || true
    # 不用 `[ -f … ] && head`：文件缺席时 AND-list 返回 1 会被 set -e 收割（attempt4 死点）。
    if [ -f "${DATA_DIR}/task-workspaces/${TASK_ID}/worktree/reports/perf/data/loadprod-payload-summary.md" ]; then
      head -20 "${DATA_DIR}/task-workspaces/${TASK_ID}/worktree/reports/perf/data/loadprod-payload-summary.md"
    fi
    echo "--- 会话事件流（该任务 worktree 内 evidence/，若保留） ---"
    find "${DATA_DIR}/task-workspaces/${TASK_ID}" -maxdepth 4 -type f \( -name "*.json" -o -name "*.txt" -o -name "*.md" \) 2>/dev/null | head -30
  } > "${PAYLOAD_PROOF}" 2>&1
  cat "${PAYLOAD_PROOF}"
  # 撤单带兜底（attempt4 教训：撤单回执文件缺席会让 log 行吃「无此文件」噪声）
  rm -f "${OUT_DIR}/${LEG}-task-cancel.json"
  python3 "${ROOT}/scripts/perf/mcp-call.py" --url "${MCP_URL}" --tool stratix_task_cancel \
    --args "{\"taskId\":\"${TASK_ID}\",\"driver\":\"${PERF_DRIVER_ID:-external:xunji}\"}" > "${OUT_DIR}/${LEG}-task-cancel.json" 2>&1 || true
  log "撤单回执：$(head -c 300 "${OUT_DIR}/${LEG}-task-cancel.json" 2>/dev/null)"
fi

teardown
write_manifest
cp "${LOG_DIR}/finalize.log" "${OUT_DIR}/${LEG}-finalize.log" 2>/dev/null || true

log "产物：${CSV} / ${TREE_CSV} / ${SUMMARY} / ${PROC_TSV} / ${PS_CSV} / ${POLL_CSV} / ${MANIFEST} / ${TEARDOWN} / ${TREE_EVIDENCE}"
log "完成（run_id=${RUN_ID}，载荷 task_id=${TASK_ID:-none}）"
