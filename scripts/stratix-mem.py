#!/usr/bin/env python3
"""Stratix 常驻内存与 CPU 报告：客户端 / 服务 / 前端 / 构建器 / agent CLI / SQLite。

用法：python3 stratix-mem.py [--root /home/hotjp/Work]
RSS 含共享库，PSS 按共享比例折算（更接近真实占用）；两列都给。
SQLite 若为内嵌（better-sqlite3），其内存在所属进程内，另列数据文件体积。
"""
import glob
import os
import sys
import time

ROOT = sys.argv[sys.argv.index("--root") + 1] if "--root" in sys.argv else "/home/hotjp/Work"


def read(path: str) -> str:
    try:
        with open(path, errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def pss_kb(pid: str) -> int:
    for line in read(f"/proc/{pid}/smaps_rollup").splitlines():
        if line.startswith("Pss:"):
            return int(line.split()[1])
    return 0


ALLOWED = ("node", "electron", "esbuild", "kimi", "claude", "opencode")


def classify(exe: str, args: str, cwd: str) -> str | None:
    if exe not in ALLOWED or "stratix-mem.py" in args:
        return None
    related = "stratix" in cwd or "stratix" in args
    if "electron" in exe and related:
        return "客户端 Electron"
    if "kimi" in exe or "claude" in exe or "opencode" in exe:
        return "Agent CLI" if related or "/Work/" in cwd else None
    if not related:
        return None
    if "esbuild" in args:
        return "构建器 esbuild"
    if "vite" in args:
        return "前端 Vite"
    if "tsx" in args or "stratix-gateway" in args:
        return "服务端 service"
    return "其他（npm/dev 脚本）"


rows: dict[str, list] = {}
total_rss = total_pss = 0.0
for proc in glob.glob("/proc/[0-9]*"):
    pid = proc.rsplit("/", 1)[1]
    args = read(f"{proc}/cmdline").replace("\0", " ").strip()
    if not args:
        continue
    cwd = os.readlink(f"{proc}/cwd") if os.path.exists(f"{proc}/cwd") else ""
    exe = os.path.basename(os.readlink(f"{proc}/exe")) if os.path.exists(f"{proc}/exe") else ""
    role = classify(exe, args, cwd)
    if not role:
        continue
    raw = read(f"{proc}/stat")
    stat = raw[raw.rfind(")") + 2:].split() if ")" in raw else []
    if len(stat) < 22:
        continue
    rss = int(stat[21]) * os.sysconf("SC_PAGE_SIZE") / 1048576
    pss = pss_kb(pid) / 1024
    ticks = os.sysconf("SC_CLK_TCK")
    cpu = (int(stat[11]) + int(stat[12])) / ticks
    rows.setdefault(role, []).append((int(pid), rss, pss, cpu, args[:70]))
    total_rss += rss
    total_pss += pss

print(f"Stratix 常驻内存报告  {time.strftime('%Y-%m-%d %H:%M:%S')}")
print(f"{'角色':<16}{'PID':>8}{'RSS MB':>10}{'PSS MB':>10}{'CPU 秒':>9}  命令")
for role, items in sorted(rows.items()):
    for pid, rss, pss, cpu, args in sorted(items, key=lambda x: -x[1]):
        print(f"{role:<16}{pid:>8}{rss:>10.0f}{pss:>10.0f}{cpu:>9.0f}  {args}")
    print(f"{'  小计 ' + role:<16}{'':>8}{sum(i[1] for i in items):>10.0f}{sum(i[2] for i in items):>10.0f}")
print(f"\n{'总计':<16}{'':>8}{total_rss:>10.0f}{total_pss:>10.0f}   (MB)")

print("\nSQLite 数据文件（内嵌库时内存已计入所属进程）：")
for db in glob.glob(f"{ROOT}/**/*.sqlite*", recursive=True) + glob.glob(os.path.expanduser("~/.stratix/**/*.sqlite*"), recursive=True):
    try:
        print(f"  {os.path.getsize(db) / 1048576:8.1f} MB  {db}")
    except OSError:
        pass
