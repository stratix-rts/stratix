#!/usr/bin/env bash
#
# LPC 素材安装脚本（task_213）—— 从**官方上游**取真实素材到既有运行时布局。
#
# ★ 这个脚本解决的断裂（2026-12-06 实测）：
#   仓库里写着「LPC 素材在 assets/spritesheets/（1.3G，gitignore）」，但**没人装过它**：
#     · assets/spritesheets/ 与 assets/sheet_definitions/ 在干净 clone 里根本不存在；
#     · 元数据生成脚本把结果写到 public/spritesheets/，而运行时读的是 assets/spritesheets/
#       （vite publicDir:'assets' ⇒ 站点根下的 /spritesheets/）—— 生成一处、读的是另一处。
#   于是：装素材 → 现生成元数据 → 现生成署名，全在**同一个脚本**里串起来，
#   中间没有手抄环节，也就没有第二份真相。
#
# ★ 为什么钉在 `old-version` 分支的 commit（而不是 master HEAD）：
#   上游 master 在 2026 年把「可重着色层」从「每变体一张 PNG」改成了「一张基准 PNG + 调色板定义」
#   （sheet_definitions 里的 `recolors` + palette_definitions/），
#   可重着色层的**变体文件被删掉**了 —— body / hair / torso / feet 等全是这类。
#   本仓运行时拼的是 `{layer}/{animation}/{variant}.png`（如 body/bodies/male/walk/amber.png），
#   对着 master 的素材**必然 404**（合成出来是空角色）。
#   `old-version` 分支头是同一官方仓库里**仍带每变体 PNG** 的快照，布局与本仓运行时一致。
#   ⇒ 钉 3c8bd05cebcb92fc30a41a8baea7f659c79829b9（old-version，2025-10-13）。
#   想试别的 commit：`LPC_ASSETS_COMMIT=<sha> bash scripts/setup-lpc-assets.sh`
#   —— 脚本会做**布局体检**，布局对不上直接非零退出（不会装出一份坏素材）。
#
# ★ 配套文档：docs/LPC-ASSETS.md（上游、版本钉、布局口径、许可与署名的完整说明）。
#
# ★ 幂等：同一个 commit 再跑一次 = 不重新下载（复用缓存），只重跑元数据/署名生成。
#   强制重下：`--force`。
#
# 用法：
#   bash scripts/setup-lpc-assets.sh
#   bash scripts/setup-lpc-assets.sh --force
#   bash scripts/setup-lpc-assets.sh --commit <sha>
#
# 环境变量：
#   LPC_ASSETS_REPO_URL   上游仓库地址
#   LPC_ASSETS_COMMIT     上游 commit（默认 old-version 头）
#   LPC_ASSETS_CACHE_DIR  本地缓存目录（默认 <repo>/temp/lpc-upstream）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

LPC_ASSETS_REPO_URL="${LPC_ASSETS_REPO_URL:-https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator}"
LPC_ASSETS_COMMIT="${LPC_ASSETS_COMMIT:-3c8bd05cebcb92fc30a41a8baea7f659c79829b9}"
LPC_ASSETS_CACHE_DIR="${LPC_ASSETS_CACHE_DIR:-$PROJECT_DIR/temp/lpc-upstream}"
# 上游分支/快照的**标签**（只写进版本记录，方便人读；不代表脚本会去拉这个分支）。
LPC_ASSETS_REF_LABEL="${LPC_ASSETS_REF_LABEL:-old-version}"

ASSETS_DIR="$PROJECT_DIR/assets"
SPRITESHEETS_DIR="$ASSETS_DIR/spritesheets"
SHEET_DEFINITIONS_DIR="$ASSETS_DIR/sheet_definitions"
VERSION_RECORD="$SPRITESHEETS_DIR/lpc-assets.json"

FORCE=0
SKIP_GENERATE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --skip-generate) SKIP_GENERATE=1; shift ;;
    --commit)
      LPC_ASSETS_COMMIT="$2"; shift 2 ;;
    --repo-url)
      LPC_ASSETS_REPO_URL="$2"; shift 2 ;;
    --cache-dir)
      LPC_ASSETS_CACHE_DIR="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,40p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *)
      echo "❌ 未知参数：$1" >&2
      exit 2 ;;
  esac
done

log() { printf '[setup-lpc-assets] %s\n' "$*"; }
die() { printf '[setup-lpc-assets] ❌ %s\n' "$*" >&2; exit 1; }

# ============================================================================
# ① 前置检查
# ============================================================================

command -v git >/dev/null 2>&1 || die "找不到 git（素材安装依赖 git 取上游快照）"
command -v rsync >/dev/null 2>&1 || die "找不到 rsync（素材安装依赖 rsync 同步目录）"

# 素材是 gitignore 的 —— 装之前先确认，别把 1.4G 提交进仓。
cd "$PROJECT_DIR"
git check-ignore -q "assets/spritesheets/" || die "assets/spritesheets/ 没有被 .gitignore 忽略 —— 拒绝安装（否则 1.4G 会进 git）"
git check-ignore -q "assets/sheet_definitions/" || die "assets/sheet_definitions/ 没有被 .gitignore 忽略 —— 拒绝安装"

# ============================================================================
# ② 取上游快照（幂等：命中缓存就不下载）
# ============================================================================

mkdir -p "$LPC_ASSETS_CACHE_DIR"
CACHE_COMMIT=""
if [ -d "$LPC_ASSETS_CACHE_DIR/.git" ]; then
  CACHE_COMMIT="$(git -C "$LPC_ASSETS_CACHE_DIR" rev-parse HEAD 2>/dev/null || true)"
fi

if [ "$FORCE" = "1" ] || [ "$CACHE_COMMIT" != "$LPC_ASSETS_COMMIT" ]; then
  if [ "$CACHE_COMMIT" = "$LPC_ASSETS_COMMIT" ] && [ "$FORCE" = "1" ]; then
    log "强制重取：$LPC_ASSETS_COMMIT"
  else
    log "取上游快照：$LPC_ASSETS_REPO_URL @ $LPC_ASSETS_COMMIT"
  fi
  if [ ! -d "$LPC_ASSETS_CACHE_DIR/.git" ]; then
    # ★ 只清「空目录」——
    #   LPC_ASSETS_CACHE_DIR 是**调用方给的可变路径**（可以是任意目录），
    #   裸 rm -rf 会把用户目录里的数据整个删掉（误指到 ~/Documents 就是一场事故）。
    #   这里看清空再动手：非空 ⇒ 拒绝，**不替用户做删除决定**（fail closed）。
    if [ -e "$LPC_ASSETS_CACHE_DIR" ] && [ -n "$(ls -A "$LPC_ASSETS_CACHE_DIR" 2>/dev/null)" ]; then
      die "缓存目录非空、且不是 git 仓库：$LPC_ASSETS_CACHE_DIR
   拒绝清空它（那可能是你的数据，不是缓存）。请换个空目录，或用默认缓存
   （temp/lpc-upstream），或先自己把它清空。"
    fi
    rm -rf "$LPC_ASSETS_CACHE_DIR"
    mkdir -p "$LPC_ASSETS_CACHE_DIR"
    git init -q "$LPC_ASSETS_CACHE_DIR"
    git -C "$LPC_ASSETS_CACHE_DIR" remote add origin "$LPC_ASSETS_REPO_URL"
  fi
  # 浅取单个 commit（不拉全历史 —— 全历史是几十 G 的无用负担）。
  git -C "$LPC_ASSETS_CACHE_DIR" fetch --depth 1 --no-tags origin "$LPC_ASSETS_COMMIT" \
    || die "取上游失败：$LPC_ASSETS_COMMIT（网络问题或 commit 不存在）"
  git -C "$LPC_ASSETS_CACHE_DIR" checkout -q FETCH_HEAD
  CACHE_COMMIT="$(git -C "$LPC_ASSETS_CACHE_DIR" rev-parse HEAD)"
  [ "$CACHE_COMMIT" = "$LPC_ASSETS_COMMIT" ] || die "取到的 commit 与要求的不一致：$CACHE_COMMIT"
else
  log "复用缓存快照：$CACHE_COMMIT（同一 commit，不重新下载）"
fi

UPSTREAM_DIR="$LPC_ASSETS_CACHE_DIR"

# ============================================================================
# ③ 布局体检（装出来的东西必须能被运行时拼出路径）
# ============================================================================

[ -d "$UPSTREAM_DIR/spritesheets" ] || die "上游快照里没有 spritesheets/ —— 不是可用的 LPC 素材仓"
[ -d "$UPSTREAM_DIR/sheet_definitions" ] || die "上游快照里没有 sheet_definitions/ —— 不是可用的 LPC 素材仓"

# 运行时拼的是 `{layer}/{animation}/{variant}.png`；这三张是**运行时关键路径**上的样本
# （body=肤色、hair=发型、eyes=眼睛），少任何一张都说明布局不是本仓运行时认的那一版。
for probe in \
  "spritesheets/body/bodies/male/walk/light.png" \
  "spritesheets/hair/afro/adult/walk/black.png" \
  "spritesheets/eyes/human/adult/default/walk/blue.png"
do
  [ -f "$UPSTREAM_DIR/$probe" ] || die "上游快照的素材布局与本仓运行时对不上（缺 $probe）。\
本仓运行时拼的是 {layer}/{animation}/{variant}.png；上游 master 已把可重着色层改成\
「一张基准 PNG + 调色板」，需要 old-version 分支的快照。详见 scripts/setup-lpc-assets.sh 头部说明。"
done
log "布局体检通过（运行时关键样本齐全）"

# ============================================================================
# ④ 同步到既有运行时目录（assets/spritesheets + assets/sheet_definitions）
# ============================================================================

log "同步素材到 $SPRITESHEETS_DIR"
mkdir -p "$SPRITESHEETS_DIR" "$SHEET_DEFINITIONS_DIR"
rsync -a --delete "$UPSTREAM_DIR/spritesheets/" "$SPRITESHEETS_DIR/"
rsync -a --delete "$UPSTREAM_DIR/sheet_definitions/" "$SHEET_DEFINITIONS_DIR/"

# 上游的逐图署名表与许可正文一并落到运行时资产目录（署名要能随包分发）。
if [ -f "$UPSTREAM_DIR/CREDITS.csv" ]; then
  cp -f "$UPSTREAM_DIR/CREDITS.csv" "$SPRITESHEETS_DIR/CREDITS.csv"
fi
if [ -f "$UPSTREAM_DIR/LICENSE" ]; then
  cp -f "$UPSTREAM_DIR/LICENSE" "$SPRITESHEETS_DIR/UPSTREAM-LICENSE.txt"
fi

PNG_COUNT="$(find "$SPRITESHEETS_DIR" -type f -name '*.png' | wc -l | tr -d ' ')"
PNG_BYTES="$(du -sb "$SPRITESHEETS_DIR" | cut -f1)"
DEF_COUNT="$(find "$SHEET_DEFINITIONS_DIR" -type f -name '*.json' | wc -l | tr -d ' ')"
log "素材就位：${PNG_COUNT} 张 PNG / ${PNG_BYTES} 字节；sheet 定义 ${DEF_COUNT} 个"

# ============================================================================
# ⑤ 版本记录（精确 commit + 本次落地的体量）
# ============================================================================

GENERATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

cat > "$VERSION_RECORD" <<JSON
{
  "upstream": {
    "url": "$LPC_ASSETS_REPO_URL",
    "commit": "$LPC_ASSETS_COMMIT",
    "ref": "$LPC_ASSETS_REF_LABEL",
    "note": "同仓库的布局兼容快照；master HEAD 已改为「基准 PNG + 调色板」，与本仓运行时的 {layer}/{animation}/{variant}.png 拼路径口径不兼容"
  },
  "installedAt": "$GENERATED_AT",
  "spritesheets": {
    "pngFiles": $PNG_COUNT,
    "bytes": $PNG_BYTES
  },
  "sheetDefinitions": {
    "jsonFiles": $DEF_COUNT
  },
  "runtimePaths": {
    "spritesheetRootUrl": "/spritesheets",
    "metadataUrl": "/spritesheets/item-metadata.json",
    "attributionUrl": "/spritesheets/ATTRIBUTION.md"
  }
}
JSON
log "版本记录：$VERSION_RECORD"

# ============================================================================
# ⑥ 生成元数据 + 署名（与安装同一入口，避免「生成一处、读的是另一处」）
# ============================================================================

if [ "$SKIP_GENERATE" = "1" ]; then
  log "跳过元数据/署名生成（--skip-generate）"
  exit 0
fi

TSX="$PROJECT_DIR/node_modules/.bin/tsx"
if [ ! -x "$TSX" ]; then
  die "找不到 node_modules/.bin/tsx —— 先跑 npm ci（或用 --skip-generate 跳过生成）"
fi

log "生成运行时元数据（assets/spritesheets/item-metadata.json）"
"$TSX" "$PROJECT_DIR/scripts/generate-metadata.ts"

log "生成许可与署名（assets/spritesheets/ATTRIBUTION.md + credits.json）"
"$TSX" "$PROJECT_DIR/scripts/generate-lpc-attribution.ts" \
  --commit "$LPC_ASSETS_COMMIT" \
  --upstream-url "$LPC_ASSETS_REPO_URL" \
  --generated-at "$GENERATED_AT"

log "✅ 完成。上游 commit=$LPC_ASSETS_COMMIT，PNG=${PNG_COUNT} 张（${PNG_BYTES} 字节）"
