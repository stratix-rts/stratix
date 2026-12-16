#!/usr/bin/env bash
# M1 原始读数归档：把 /tmp/m1 下的测量产物拷进仓库 reports/perf/raw/m1-20261216/（唯一写入面）。
set -eu
W=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797384140042_27/worktree
DEST="$W/reports/perf/raw/m1-20261216"
# 只清子目录，保留手写的 README.md
rm -rf "$DEST/scripts" "$DEST/cells" "$DEST/probe"
mkdir -p "$DEST/scripts" "$DEST/cells" "$DEST/probe"

cp /tmp/m1/measure.sh /tmp/m1/probe.cjs /tmp/m1/launch.sh /tmp/m1/build.sh \
   /tmp/m1/batch.sh /tmp/m1/chain.sh /tmp/m1/chain2.sh /tmp/m1/chain3.sh /tmp/m1/chain4.sh /tmp/m1/chain5.sh /tmp/m1/analyze-modules.py \
   /tmp/m1/summarize.py /tmp/m1/inspect-cell.sh /tmp/m1/archive.sh "$DEST/scripts/"
# 栈回溯口径对照（内联 map：node 默认关 / --enable-source-maps 开）
mkdir -p "$DEST/scripts/smtest"
cp /tmp/m1/smtest/boom.ts /tmp/m1/smtest/boom.js "$DEST/scripts/smtest/" 2>/dev/null || true
# sql.js WASM 实例化代价最小化实测
cp /tmp/m1/wasm-cost.js "$DEST/scripts/" 2>/dev/null || true

for f in /tmp/m1/out/*.log; do
  b="$(basename "$f")"
  case "$b" in
    chain.log) continue ;;
  esac
  cp "$f" "$DEST/cells/"
done
cp /tmp/m1/out/*-long.txt "$DEST/cells/" 2>/dev/null || true
cp /tmp/m1/out/*.sum "$DEST/cells/" 2>/dev/null || true

# 探针时序（全量 jsonl）
cp /tmp/m1/run/*.jsonl "$DEST/probe/" 2>/dev/null || true
# 模块清单：只留每格「模块数最大」的那个进程（主线程），避免把 agent-detector 探针的碎片也塞进仓库
python3 - <<'EOF'
import glob, json, os, shutil
dest = '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797384140042_27/worktree/reports/perf/raw/m1-20261216/probe'
def _cell_of(path):
    stem = os.path.basename(path)
    for suf in ('.modules.json', '.jsonl'):
        if stem.endswith(suf):
            stem = stem[:-len(suf)]
            break
    if stem.startswith('probe-'):
        stem = stem[len('probe-'):]
    return stem.rsplit('.', 1)[0]


for cell in sorted({_cell_of(p) for p in glob.glob('/tmp/m1/run/probe-*.modules.json')}):
    files = glob.glob(f'/tmp/m1/run/probe-{cell}.*.modules.json')
    if not files:
        continue
    best, bestn = None, -1
    for f in files:
        try:
            n = json.load(open(f))['moduleCount']
        except Exception:
            continue
        if n > bestn:
            best, bestn = f, n
    if best:
        shutil.copy(best, os.path.join(dest, os.path.basename(best)))
EOF

# 产物形态清单
{
  echo "# 生产产物形态（M1，2026-12-16）"
  echo "# 生成脚本：reports/perf/raw/m1-20261216/scripts/build.sh"
  for v in a b c c-nomap; do
    d="/tmp/m1/build-$v/dist"
    [ -d "$d" ] || continue
    echo "build-$v: js_files=$(find "$d" -name '*.js' | wc -l) js_bytes=$(find "$d" -name '*.js' -printf '%s\n' | awk '{s+=$1} END {print s+0}') map_files=$(find "$d" -name '*.map' | wc -l) map_bytes=$(find "$d" -name '*.map' -printf '%s\n' | awk '{s+=$1} END {print s+0}')"
  done
} > "$DEST/artifact-builds.txt"

du -sh "$DEST"
find "$DEST" -type f | wc -l
