#!/usr/bin/env bash
# M2 产物形态构建（可复跑）：在 /tmp 造两个生产产物变体，供同负载档位对照测量。
#
#   build-baseline —— 现网形态：内联 sourcemap（inlineSourceMap + inlineSources）
#   build-new      —— M2 形态：关内联 sourcemap，产物目录不落任何 .map
#
# 两者的**唯一变量**是内联 sourcemap：
#   declarationMap 两侧同为 false —— 让 `.map` 落盘这件事不进本次对照的变量
#   （现网 HEAD 是 declarationMap=true，会多落 885 个 `.d.ts.map`；
#     那部分磁盘代价 M1 已单列为瘦身项②，不在本单重复计价）。
#
# 产物编译不进仓库（只写 /tmp），零仓库写入。
# 用法：bash build.sh [worktree 绝对路径]   （ROOT 可用环境变量改，默认 /tmp/m2）
set -eu
W="${1:-/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797394747202_12/worktree}"
ROOT="${ROOT:-/tmp/m2}"
mkdir -p "$ROOT"

# ---------- 公共：node_modules 软链农场 ----------
# 逐条目软链主检出的包（只读、零拷贝），其中 @stratix-rts/task-engine 改指**本工作区**自建产物
# —— 主检出那份是 G2 体积守卫合并之前的旧包，会让被测 gateway 编译期缺
# TaskDeliverySizeAudit / TaskDeliverySizeGuardAudit / TaskDeliverySizeViolation 导出。
link_node_modules() {
  local dir="$1"
  mkdir -p "$dir/node_modules"
  local entry
  for entry in "$W"/node_modules/*; do
    ln -sfn "$entry" "$dir/node_modules/$(basename "$entry")"
  done
  ln -sfn "$W/node_modules/.bin" "$dir/node_modules/.bin"
  ln -sfn "$W/packages/task-engine" "$dir/node_modules/@stratix-rts/task-engine"
}

# ---------- 变体一：基线（内联 sourcemap 开着）----------
# 从 HEAD 取现网 tsconfig，把 declarationMap 拨成 false 以隔离变量。
build_baseline() {
  local dir="$ROOT/build-baseline"
  rm -rf "$dir"; mkdir -p "$dir"
  cp -a "$W/src" "$dir/src"
  cp -a "$W/package.json" "$dir/"
  git -C "$W" show HEAD:tsconfig.json > "$dir/tsconfig.json"
  python3 - "$dir/tsconfig.json" <<'PY'
import json, sys
p = sys.argv[1]
cfg = json.load(open(p))
cfg["compilerOptions"]["declarationMap"] = False
json.dump(cfg, open(p, "w"), indent=2)
PY
  link_node_modules "$dir"
  ( cd "$dir" && "$W/node_modules/.bin/tsc" -p tsconfig.json && "$W/node_modules/.bin/tsc-alias" -p tsconfig.json )
  report "$dir" build-baseline
}

# ---------- 变体二：新形态（关内联 sourcemap）----------
# 产物 = 本工作区 `npm run build:backend` 的 dist（当前 tsconfig.json 已是 M2 形态），
# 原样拷进 /tmp 并补上 node_modules 软链农场。
build_new() {
  local dir="$ROOT/build-new"
  rm -rf "$dir"; mkdir -p "$dir"
  if [ ! -d "$W/dist" ]; then
    echo "!! $W/dist 不存在：先在 worktree 跑 npm run build:backend" >&2
    exit 1
  fi
  cp -a "$W/dist" "$dir/dist"
  link_node_modules "$dir"
  report "$dir" build-new
}

report() {
  local dir="$1" name="$2"
  local njs bjs nmap inline
  njs="$(find "$dir/dist" -name '*.js' -type f | wc -l)"
  bjs="$(find "$dir/dist" -name '*.js' -type f -printf '%s\n' | awk '{s+=$1} END {print s+0}')"
  nmap="$(find "$dir/dist" -name '*.map' -type f | wc -l)"
  inline="$(grep -rl 'sourceMappingURL=data:' "$dir/dist" --include='*.js' 2>/dev/null | wc -l || true)"
  echo "$name: js_files=$njs js_bytes=$bjs map_files=$nmap inline_map_files=$inline"
}

build_baseline
build_new
