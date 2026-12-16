#!/usr/bin/env python3
"""M2 复测读数汇总（可复跑）。

默认读本目录归档的 cells/ 与 probe/，输出各轮 T0 RSS/PSS 与进程内 heapUsed，
并给出两个形态的中位数与差值。也可传目录读测量期形态（/tmp/m2）。

用法：
    python3 scripts/summarize.py                # 读本目录归档
    python3 scripts/summarize.py /tmp/m2        # 读测量期目录
"""
import glob
import json
import os
import statistics
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = sys.argv[1] if len(sys.argv) > 1 else HERE
CELLS = os.path.join(ROOT, "cells")
PROBE = os.path.join(ROOT, "probe")
VARIANTS = ("m2-baseline", "m2-new")


def load_rows():
    rows = []
    for sumf in sorted(glob.glob(os.path.join(CELLS, "*.T0.sum"))):
        tag = os.path.basename(sumf)[: -len(".T0.sum")]
        parts = open(sumf).read().split()
        if len(parts) < 3:
            continue
        row = {"tag": tag, "rss_kB": int(parts[0]), "pss_kB": int(parts[1]),
               "pids": int(parts[2])}
        best = None
        for jf in sorted(glob.glob(os.path.join(PROBE, "probe-%s.*.jsonl" % tag))):
            lines = [l for l in open(jf) if l.strip()]
            if not lines:
                continue
            last = json.loads(lines[-1])
            mc = last.get("modulesCompiled") or 0
            if best is None or mc > best[0]:
                best = (mc, last)
        if best:
            last = best[1]
            row["heapUsed_MiB"] = round(last["heapUsed"] / 1048576, 1)
            row["compiledBytes_MiB"] = round(last.get("compiledBytes", 0) / 1048576, 1)
            row["modulesCompiled"] = best[0]
        rows.append(row)
    return rows


def main():
    rows = load_rows()
    if not rows:
        print("no cells found under %s" % CELLS)
        return
    print("== 各轮 T0 读数 ==")
    print("tag, rss_kB, rss_MiB, pss_kB, pids, heapUsed_MiB, compiledBytes_MiB")
    for r in rows:
        print("%s, %d, %.1f, %d, %d, %s, %s" % (
            r["tag"], r["rss_kB"], r["rss_kB"] / 1024.0, r["pss_kB"], r["pids"],
            r.get("heapUsed_MiB", "NA"), r.get("compiledBytes_MiB", "NA")))
    print()
    print("== 各形态中位数 ==")
    med = {}
    for v in VARIANTS:
        sel = [r for r in rows if r["tag"].startswith(v)]
        if not sel:
            continue
        for key in ("rss_kB", "pss_kB", "heapUsed_MiB"):
            vals = [r[key] for r in sel if key in r]
            if vals:
                med[(v, key)] = statistics.median(vals)
        print("%s: RSS=%.1f MiB  PSS=%.1f MiB  heapUsed=%.1f MiB  (n=%d)" % (
            v, med[(v, "rss_kB")] / 1024.0, med[(v, "pss_kB")] / 1024.0,
            med[(v, "heapUsed_MiB")], len(sel)))
    if all((v, "rss_kB") in med for v in VARIANTS):
        d = med[("m2-baseline", "rss_kB")] - med[("m2-new", "rss_kB")]
        print("RSS 中位差（基线 - 新形态）= %.1f MiB" % (d / 1024.0))
        print("验收线 ≤140MiB ⇒ %s" % ("PASS" if med[("m2-new", "rss_kB")] / 1024.0 <= 140 else "FAIL"))


if __name__ == "__main__":
    main()
