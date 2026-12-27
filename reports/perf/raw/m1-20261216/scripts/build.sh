#!/usr/bin/env bash
# M1 生产产物构建脚本（可复跑）：在 /tmp 里重建三个变体，零仓库写入。
#   build-a  = 生产现状（tsconfig.json：inlineSourceMap + inlineSources）
#   build-b  = 同源，关掉 sourcemap（inlineSourceMap/inlineSources = false）
#   build-c  = 同源，外置 sourcemap（sourceMap: true，独立 .map 文件）
# 用法：bash build.sh <repo-worktree-abs-path>
set -eu
W="${1:?需要 worktree 绝对路径}"
ROOT=/tmp/m1
TS="/home/hotjp/Work/stratix-autopilot/node_modules/.bin/tsc"
TSA="/home/hotjp/Work/stratix-autopilot/node_modules/.bin/tsc-alias"

stage() { # <dir>
  rm -rf "$1"; mkdir -p "$1"
  cp -a "$W/src" "$1/src"
  cp -a "$W/package.json" "$W/tsconfig.json" "$W/tsconfig.build.json" "$1/"
  ln -sfn /home/hotjp/Work/stratix-autopilot/node_modules "$1/node_modules"
  # worktree 的 src/node_modules/@stratix-rts/task-engine 指向未构建的 packages/task-engine
  # → 改指已构建的同名包（磁盘量级参照用的 node_modules 也在同一路径下）
  ln -sfn /home/hotjp/Work/stratix-autopilot/packages/task-engine "$1/src/node_modules/@stratix-rts/task-engine"
}

for v in a b c; do stage "$ROOT/build-$v"; done

python3 - <<'EOF'
p = '/tmp/m1/build-b/tsconfig.json'
s = open(p).read().replace('"inlineSourceMap": true', '"inlineSourceMap": false').replace('"inlineSources": true', '"inlineSources": false')
open(p, 'w').write(s)
p = '/tmp/m1/build-c/tsconfig.json'
s = open(p).read().replace('"inlineSourceMap": true', '"sourceMap": true').replace('"inlineSources": true', '"inlineSources": false')
open(p, 'w').write(s)
EOF

for v in a b c; do
  ( cd "$ROOT/build-$v" && "$TS" -p tsconfig.json && "$TSA" -p tsconfig.json )
  echo "build-$v: js=$(find "$ROOT/build-$v/dist" -name '*.js' | wc -l) bytes=$(find "$ROOT/build-$v/dist" -name '*.js' -printf '%s\n' | awk '{s+=$1} END {print s}') map=$(find "$ROOT/build-$v/dist" -name '*.map' | wc -l)"
done

# build-c-nomap：与 build-c 同一份 js，但 .map 文件不在盘上（隔离「map 文件存在」与「sourceMappingURL 注释」）
rm -rf "$ROOT/build-c-nomap"; cp -a "$ROOT/build-c" "$ROOT/build-c-nomap"
find "$ROOT/build-c-nomap/dist" -name '*.map' -delete
echo "build-c-nomap: js=$(find "$ROOT/build-c-nomap/dist" -name '*.js' | wc -l) map=$(find "$ROOT/build-c-nomap/dist" -name '*.map' | wc -l)"
