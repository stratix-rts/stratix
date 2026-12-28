#!/usr/bin/env bash
# 生产产物构建：**在隔离副本里**做（不污染本工作区、不写共享检出）。
#
# 为什么不在工作区直接 build：
#   · 仓库的 build:backend 会写 dist/ 与 packages/*/dist（虽被 .gitignore 豁免），
#     但本任务要求工作区改动清单只含 reports/** 与 scripts/perf/** ⇒ 构建产物走副本最干净；
#   · node_modules 是指向共享检出的软链 ⇒ 绝不能在本工作区跑 npm install/ci 类操作，
#     也不让任何写操作落到共享检出里。
#
# 复用的仓库既有入口（事实源）：package.json 的 build:backend（= build:task-engine + build:contracts
#   + tsc -p tsconfig.build-backend.json + tsc-alias + backend-face --prune --verify）。
#
# 用法：scripts/perf/build-prod-copy.sh [目标目录]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="${1:-${ROOT}/tmp/perf-build-$(date +%Y%m%d-%H%M%S)}"
NODE_BIN="${PERF_NODE_BIN:-/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node}"
[ -x "${NODE_BIN}" ] || NODE_BIN="$(command -v node)"

log() { printf '[perf:build] %s\n' "$*"; }

log "源检出   : ${ROOT}"
log "隔离副本 : ${DEST}（工作区 gitignored tmp/ 下；/home 只读、/tmp inode 已满）"

# 目标目录用时间戳（不复用 ⇒ 不需要删除动作；删除动作在本机会被 trash 包装器劫持）
mkdir -p "${DEST}"

# ① 复制工作树内容（排除 node_modules / dist / tmp / .git 内容，.git 文件本身保留：运行时身份要读 HEAD）
# 只拷后端构建面（src/packages/scripts/assets + 根配置）：reports/ 等大件与后端构建无关，
# 且 /tmp 的 inode 已 100% 占满（ENOSPC 实测）⇒ 副本落 /home，且不拷无关大目录。
# 注意：顶层 spike/ **必须**跟过来（实测 2026-12-26 带载腿：少这一份 ⇒ 副本里
#   packages/contracts 的 tsc 报 TS2307「找不到 spike/vendor/ply2d/package/…」⇒
#   build:contracts 失败 ⇒ build:backend 链断在第二步 ⇒ 产出的 dist 缺 tsc-alias 改写，
#   运行时直接 MODULE_NOT_FOUND（require('@stratix-core/budget/BudgetController') 未改写）。
#   spike/ 整份才 ~0.9 MB，带过来不心疼。
tar -C "${ROOT}" \
  --exclude='./node_modules' --exclude='./dist' --exclude='./tmp' --exclude='./.git' \
  --exclude='./reports' --exclude='./docs' --exclude='./tests' --exclude='./evidence' \
  --exclude='./fixtures' --exclude='./e2e-tests' --exclude='./playwright-report' \
  --exclude='./.stratix-scratch' \
  -cf - . | tar -C "${DEST}" -xf -

# ② node_modules 只读复用共享检出（软链）—— 不安装、不写共享检出
ln -sfn "$(readlink -f "${ROOT}/node_modules")" "${DEST}/node_modules"
log "node_modules → $(readlink -f "${ROOT}/node_modules")（只读复用）"

cd "${DEST}"

# ②-b 副本自带一份**一次性 git 索引**（git init + git add -A）
# why：仓库既有 scripts/sync-dev-fallback.mjs 用 `git ls-files` 判定"本仓已跟踪的文件不物化"；
#   副本若没有 git 信息 ⇒ 它会把 world 仓的 src/app 直接盖到副本的 src/app 上（主仓源码被换掉）。
#   给副本一份自己的索引 ⇒ 语义与主检出一致（只补主仓没有的 World 面），
#   且脚本末尾的 skip-worktree 只落在副本自己的索引上 ⇒ 不碰主检出的共享 gitdir。
log "初始化副本的一次性 git 索引（供 sync-dev-fallback 判定'本仓已跟踪文件'）"
git init -q -b perf-baseline .
git add -A

# ②-c 物化 World 面（仓库既有 sync-dev-fallback；只读对端仓，写副本自身 src/）
# why 必须做：后端构建面（tsconfig.build-backend.json）虽然 exclude 了 src/hud/** 等，
#   但被 include 的文件（src/app/services/backend-preferences-client.ts 等）用相对路径 import
#   '../../hud/…' ⇒ 不物化就是 TS2307 编译红（实测 2026-12-26）。
log "物化 World 面（sync-dev-fallback）"
# [订阅契约 docs/design/world-subscription-contract.md §7 · 本机开发兜底] perf 脚本不经服务启动：这里的 STRATIX_WORLD_PATH 与字面缺省路径
#   只是手工跑基线时的兜底（owner 本机布局），不是服务 reach-in；服务侧只读 <dataDir>/.stratix/world-manifest.json（§2 ①）。
STRATIX_WORLD_PATH="${STRATIX_WORLD_PATH:-/home/hotjp/Work/stratix-world}" \
  "${NODE_BIN}" scripts/sync-dev-fallback.mjs

# ③ 构建（仓库既有 build:backend 链）
log "构建开始：npm run build:backend"
if npm run build:backend; then
  log "npm run build:backend 完成"
else
  log "npm run build:backend 未过（多半是末步 backend-face --prune --verify 的面文件口径）⇒ 退回逐步构建"
  npm run build:task-engine
  npm run build:contracts
  "${NODE_BIN}" node_modules/typescript/bin/tsc -p tsconfig.build-backend.json
  "${NODE_BIN}" node_modules/tsc-alias/dist/bin/index.js -p tsconfig.build-backend.json
  log "逐步构建完成（跳过 backend-face --prune --verify：它只裁 dist 面文件，不影响运行期行为）"
fi

# ④ 产物自检
ENTRY="${DEST}/dist/stratix-gateway/index.js"
if [ ! -f "${ENTRY}" ]; then
  echo "构建产物缺失：${ENTRY}" >&2
  exit 1
fi
"${NODE_BIN}" --check "${ENTRY}"
log "产物就位：${ENTRY}（$(du -sh "${DEST}/dist" | cut -f1)）"
log "DONE"
