#!/usr/bin/env bash
# 前端生产形态构建：**在隔离副本里**产出「后端 prod 产物 + vite 生产静态面 + electron 产物」。
#
# 为什么不在工作区直接 build（派单硬口径：src/**、packages/** 零改动）：
#   · build:backend 写 dist/ 与 packages/*/dist，build:electron 写 dist/electron/**，
#     build:frontend 会把 world 面物化进本仓 src/（软链形态）—— 工作区本轮**只允许**
#     scripts/perf/**、reports/perf/** 与战报三处落点 ⇒ 构建面一律走隔离副本。
#   · node_modules 是指向共享检出的软链 ⇒ 只读复用，绝不安装、绝不写入共享检出。
#
# 三份产物（同一份隔离副本树内，路径关系与生产包一致）：
#   <dest>/repo/dist/stratix-gateway/index.js   —— prod 网关（build-prod-copy.sh 既有链）
#   <dest>/repo/dist/frontend/**                 —— vite 生产静态面（自 world 副本构建）
#   <dest>/repo/dist/electron/electron/main.js   —— electron 主进程产物
#
# electron 入口口径（重要）：仓库 package.json 的 main 仍是 "dist/stratix-gateway/index.js"
#   （那是 npm start 的入口）；electron-builder 的 extraMetadata.main 才是
#   "dist/electron/electron/main.js"。`electron .` 按 package.json 的 main 取入口
#   ⇒ 生产包形态必须把副本里的 main 指到 electron 产物。本脚本只改**副本**的
#   package.json（主检出零改动），改完即回到 electron.config.json 的 extraMetadata.main。
#
# 用法：scripts/perf/build-frontend-prod-copy.sh [目标目录]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="${1:-${ROOT}/tmp/perf-fe-prod-$(date +%Y%m%d-%H%M%S)}"
NODE_BIN="${PERF_NODE_BIN:-/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node}"
[ -x "${NODE_BIN}" ] || NODE_BIN="$(command -v node)"
# [订阅契约 docs/design/world-subscription-contract.md §7 · 本机开发兜底] perf 脚本不经服务启动：这里的 STRATIX_WORLD_PATH 与字面缺省路径
#   只是手工跑基线时的兜底（owner 本机布局），不是服务 reach-in；服务侧只读 <dataDir>/.stratix/world-manifest.json（§2 ①）。
WORLD_SRC="${STRATIX_WORLD_PATH:-/home/hotjp/Work/stratix-world}"
VITE_BIN="${WORLD_SRC}/node_modules/.bin/vite"

log() { printf '[perf:fe-build] %s\n' "$*"; }

log "源检出   : ${ROOT}"
log "隔离副本 : ${DEST}"
log "world 源 : ${WORLD_SRC}"

if [ ! -x "${VITE_BIN}" ]; then
  echo "world 检出缺 vite 构建链：${VITE_BIN} 不存在" >&2
  exit 2
fi

# ---------- ① 后端 prod 产物（复用既有 scripts/perf/build-prod-copy.sh） ----------
log "① 构建后端 prod 产物（复用 build-prod-copy.sh）"
bash "${ROOT}/scripts/perf/build-prod-copy.sh" "${DEST}/repo"

REPO="${DEST}/repo"
WORLD="${DEST}/world"

# ---------- ② world 隔离副本 ----------
log "② 复制 world 检出到隔离副本（不含 node_modules / dist / .git）"
mkdir -p "${WORLD}"
tar -C "${WORLD_SRC}" \
  --exclude='./node_modules' --exclude='./dist' --exclude='./.git' --exclude='./tmp' \
  -cf - . | tar -C "${WORLD}" -xf -
ln -sfn "$(readlink -f "${WORLD_SRC}/node_modules")" "${WORLD}/node_modules"
log "world 副本 node_modules → $(readlink -f "${WORLD_SRC}/node_modules")（只读复用）"

# ---------- ③ vite 生产静态面 ----------
log "③ vite build（cwd=${WORLD} ⇒ 产物落 ${WORLD}/dist/frontend）"
( cd "${WORLD}" && "${VITE_BIN}" build )
if [ ! -f "${WORLD}/dist/frontend/index.html" ]; then
  echo "vite 产物缺失：${WORLD}/dist/frontend/index.html" >&2
  exit 3
fi

# ---------- ④ 静态面落到 repo 副本的 dist/frontend（与 electron main 的 ../../frontend 同构） ----------
log "④ 静态面落位：${REPO}/dist/frontend"
mkdir -p "${REPO}/dist"
rm -rf "${REPO}/dist/frontend"
cp -a "${WORLD}/dist/frontend" "${REPO}/dist/frontend"

# ---------- ⑤ electron 产物 ----------
log "⑤ 构建 electron 产物（npm run build:electron）"
( cd "${REPO}" && npm run build:electron )
if [ ! -f "${REPO}/dist/electron/electron/main.js" ]; then
  echo "electron 产物缺失：${REPO}/dist/electron/electron/main.js" >&2
  exit 4
fi

# ---------- ⑥ electron 入口对齐生产包形态（只改副本的 package.json） ----------
log "⑥ 副本 package.json main → dist/electron/electron/main.js（对齐 electron.config.json 的 extraMetadata.main）"
"${NODE_BIN}" -e '
  const fs = require("fs");
  const p = process.argv[1];
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  pkg.main = "dist/electron/electron/main.js";
  fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + "\n");
  console.log("[perf:fe-build] 副本 main =", pkg.main);
' "${REPO}/package.json"

# ---------- ⑦ 产物清单 ----------
log "⑦ 产物清单"
echo "repo_dist_frontend_bytes=$(du -sb "${REPO}/dist/frontend" | cut -f1)" > "${DEST}/artifacts.env"
echo "world_dist_frontend_bytes=$(du -sb "${WORLD}/dist/frontend" | cut -f1)" >> "${DEST}/artifacts.env"
echo "repo_dist_electron_bytes=$(du -sb "${REPO}/dist/electron" | cut -f1)" >> "${DEST}/artifacts.env"
echo "repo_dist_gateway_bytes=$(du -sb "${REPO}/dist/stratix-gateway" | cut -f1)" >> "${DEST}/artifacts.env"
echo "frontend_file_count=$(find "${REPO}/dist/frontend" -type f | wc -l)" >> "${DEST}/artifacts.env"
cat "${DEST}/artifacts.env"
log "DONE：${DEST}"
