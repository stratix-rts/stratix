#!/usr/bin/env python3
"""M1 模块图分析：把探针记录的编译模块清单按 npm 包聚合，并做两口径差集。
用法：analyze-modules.py <modules.json> [<other-modules.json>]
"""
import json, os, sys, collections

def load(p):
    d = json.load(open(p))
    return d

def pkg_of(path):
    # 形如 .../node_modules/<pkg>/... 或 .../node_modules/@scope/<pkg>/...
    parts = path.split('/node_modules/')
    if len(parts) < 2:
        return None
    tail = parts[-1].split('/')
    if tail[0].startswith('@') and len(tail) > 1:
        return tail[0] + '/' + tail[1]
    return tail[0]

def agg(d):
    by = collections.defaultdict(lambda: [0, 0])  # pkg -> [files, bytes]
    local = [0, 0]
    for f in d['files']:
        p = pkg_of(f['file'])
        if p is None:
            local[0] += 1; local[1] += f['bytes']
        else:
            by[p][0] += 1; by[p][1] += f['bytes']
    return by, local

def du(path):
    total = 0
    for root, dirs, files in os.walk(path):
        for fn in files:
            fp = os.path.join(root, fn)
            try:
                total += os.path.getsize(fp)
            except OSError:
                pass
    return total

d = load(sys.argv[1])
by, local = agg(d)
print(f"== {sys.argv[1]}")
print(f"pid={d['pid']} argv={' '.join(d['argv'])[:120]}")
print(f"NODE_OPTIONS={d['nodeOptions']!r} execArgv={d['execArgv']}")
print(f"modules={d['moduleCount']} compiledBytes={d['compiledBytes']} ({d['compiledBytes']/1048576:.2f} MiB)")
print(f"repo-local modules: {local[0]} files / {local[1]/1048576:.2f} MiB")
print("-- by npm package (files / compiled MiB / node_modules disk MiB) --")
rows = []
for pkg, (n, b) in by.items():
    disk = du(f"/home/hotjp/Work/stratix-autopilot/node_modules/{pkg}")
    rows.append((b, pkg, n, disk))
rows.sort(reverse=True)
for b, pkg, n, disk in rows:
    print(f"  {pkg:38s} {n:4d} files  compiled={b/1048576:7.2f} MiB  disk={disk/1048576:8.1f} MiB")

if len(sys.argv) > 2:
    d2 = load(sys.argv[2])
    by2, local2 = agg(d2)
    f1 = {f['file'] for f in d['files']}
    f2 = {f['file'] for f in d2['files']}
    only1 = f1 - f2
    only2 = f2 - f1
    b1 = sum(f['bytes'] for f in d['files'] if f['file'] in only1)
    b2 = sum(f['bytes'] for f in d2['files'] if f['file'] in only2)
    print(f"== diff: {sys.argv[1]} only={len(only1)} files/{b1/1048576:.2f} MiB ; "
          f"{sys.argv[2]} only={len(only2)} files/{b2/1048576:.2f} MiB")
    p1 = collections.Counter(pkg_of(f) or '<local>' for f in only1)
    p2 = collections.Counter(pkg_of(f) or '<local>' for f in only2)
    print("-- only in A (by pkg) --")
    for pkg, n in p1.most_common(25):
        print(f"  {pkg:38s} {n}")
    print("-- only in B (by pkg) --")
    for pkg, n in p2.most_common(25):
        print(f"  {pkg:38s} {n}")
