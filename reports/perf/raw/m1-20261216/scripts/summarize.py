#!/usr/bin/env python3
"""M1 各格 T0/T1 汇总（从 cells/*.log 抽 SUBTOTAL 行 + 进程内探针的堆读数）。

用法：python3 summarize.py [raw_dir]
  raw_dir 缺省 = 本脚本所在目录（归档形态：cells/ 与 probe/ 在同级）；
  也可传 `/tmp/m1`（测量期形态：out/ 与 run/ 在同级）。
"""
import glob, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
# 脚本住在 <raw>/scripts/ 时，raw 取其上级目录
BASE = os.path.dirname(HERE) if os.path.basename(HERE) == 'scripts' else HERE
raw = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else BASE
if os.path.isdir(os.path.join(raw, 'cells')):
    logs = sorted(glob.glob(os.path.join(raw, 'cells', '*.log')))
    probes = sorted(glob.glob(os.path.join(raw, 'probe', '*.jsonl')))
else:
    logs = sorted(glob.glob(os.path.join(raw, 'out', '*.log')))
    probes = sorted(glob.glob(os.path.join(raw, 'run', 'probe-*.jsonl')))

rows = []
for log in logs:
    tag = os.path.basename(log)[:-4]
    if tag.startswith('chain') or tag.startswith('smoke'):
        continue
    txt = open(log, errors='replace').read()
    subs = re.findall(r'SUBTOTAL pids=(\d+) sum_VmRSS_kB=(\d+) sum_VmHWM_kB=(\d+) sum_Pss_kB=(\d+)', txt)
    nod = re.search(r'NODE_OPTIONS=(.*)', txt)
    cmd = re.search(r'cmd: (.*)', txt)
    if not subs:
        continue
    for i, (p, rss, hwm, pss) in enumerate(subs):
        rows.append((tag, 'T0' if i == 0 else 'T1', int(p), int(rss), int(hwm), int(pss),
                     (nod.group(1).strip() if nod else ''), (cmd.group(1).strip() if cmd else '')))

print(f"{'cell':16s} {'samp':4s} {'pids':>4s} {'RSS kB':>9s} {'RSS MiB':>8s} {'HWM kB':>9s} {'PSS kB':>9s} {'PSS MiB':>8s}  NODE_OPTIONS")
for tag, s, p, rss, hwm, pss, nod, cmd in rows:
    print(f"{tag:16s} {s:4s} {p:4d} {rss:9d} {rss/1024:8.1f} {hwm:9d} {pss:9d} {pss/1024:8.1f}  {nod}")

print()
print("--- 进程内探针（每格取 modulesCompiled 最大的进程的最后一个样本）---")
print(f"{'cell':16s} {'pid':>7s} {'rss MiB':>8s} {'heapTot':>8s} {'heapUsed':>9s} {'external':>9s} {'arrBuf':>7s} {'mods':>5s} {'compiled MiB':>12s}")
for f in probes:
    # 文件名形态：probe-<tag>.<pid>.jsonl（tag 本身不含点号）
    stem = os.path.basename(f)[:-len('.jsonl')]
    if stem.startswith('probe-'):
        stem = stem[len('probe-'):]
    cell = stem.rsplit('.', 1)[0]
    if cell.startswith('smoke'):
        continue
    try:
        rs = [json.loads(l) for l in open(f)]
    except Exception:
        continue
    if not rs:
        continue
    best = max(rs, key=lambda r: (r['modulesCompiled'], r['rss']))
    if best['modulesCompiled'] < 100:
        continue
    print(f"{cell:16s} {best['pid']:7d} {best['rss']/1048576:8.1f} {best['heapTotal']/1048576:8.1f} "
          f"{best['heapUsed']/1048576:9.1f} {best['external']/1048576:9.1f} {best['arrayBuffers']/1048576:7.1f} "
          f"{best['modulesCompiled']:5d} {best['compiledBytes']/1048576:12.2f}")
