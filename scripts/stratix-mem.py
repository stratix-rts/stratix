#!/usr/bin/env python3
"""Measure explicitly selected Stratix processes without scanning other instances."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time

SQLITE_NOTE = (
    "SQLite is embedded; its RSS/PSS is already included in the owning "
    "service/Electron process. File sizes are reported separately."
)


def read_text(path):
    try:
        return Path(path).read_text(errors="replace")
    except OSError:
        return ""


def classify(exe, args, cwd=""):
    name = os.path.basename(exe).lower()
    lowered = args.lower()
    command = os.path.basename(args.strip().split(maxsplit=1)[0]).lower() if args.strip() else ""
    if "electron" in name:
        return "客户端 Electron"
    if name in {"kimi", "kimi-code", "claude", "opencode"} or command in {
        "kimi", "kimi-code", "claude", "opencode"
    } or any(
        f"/{agent}" in lowered for agent in ("kimi", "kimi-code", "claude", "opencode")
    ):
        return "Agent CLI"
    if "esbuild" in name or "esbuild" in lowered:
        return "构建器 esbuild"
    if "vite" in lowered:
        return "前端 Vite"
    if "stratix-gateway" in lowered or ("tsx" in lowered and "stratix" in (cwd + args).lower()):
        return "服务端 service"
    return "其他（已选进程）"


def parse_stat(raw, page_size, ticks_per_second):
    if ")" not in raw:
        raise ValueError("invalid /proc stat: missing command terminator")
    fields = raw[raw.rfind(")") + 2 :].split()
    if len(fields) < 22:
        raise ValueError("invalid /proc stat: too few fields")
    cpu_ticks = int(fields[11]) + int(fields[12])
    return {
        "cpuTicks": cpu_ticks,
        "cpuSeconds": cpu_ticks / ticks_per_second,
        "rssKb": int(fields[21]) * page_size // 1024,
    }


def pss_kb(proc_root, pid):
    for line in read_text(Path(proc_root) / str(pid) / "smaps_rollup").splitlines():
        if line.startswith("Pss:"):
            return int(line.split()[1])
    return None


def snapshot_process(pid, proc_root="/proc", page_size=None, ticks_per_second=None):
    proc = Path(proc_root) / str(pid)
    raw = read_text(proc / "stat")
    if not raw:
        return None
    page_size = page_size or os.sysconf("SC_PAGE_SIZE")
    ticks_per_second = ticks_per_second or os.sysconf("SC_CLK_TCK")
    try:
        stat = parse_stat(raw, page_size, ticks_per_second)
        args = (proc / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace").strip()
        try:
            exe = os.path.basename(os.readlink(proc / "exe"))
        except OSError:
            exe = ""
        try:
            cwd = os.readlink(proc / "cwd")
        except OSError:
            cwd = ""
        return {
            "pid": pid,
            "role": classify(exe, args, cwd),
            "exe": exe,
            "args": args,
            "cwd": cwd,
            "rssKb": stat["rssKb"],
            "pssKb": pss_kb(proc_root, pid),
            "cpuTicks": stat["cpuTicks"],
            "cpuSeconds": stat["cpuSeconds"],
        }
    except (OSError, ValueError):
        return None


def cpu_percent(start_ticks, end_ticks, elapsed_seconds, ticks_per_second):
    if elapsed_seconds <= 0:
        raise ValueError("elapsed_seconds must be positive")
    return (end_ticks - start_ticks) / ticks_per_second / elapsed_seconds * 100


def sqlite_inventory(directories):
    files = []
    seen = set()
    for directory in directories:
        for path in sorted(Path(directory).rglob("*.sqlite*")):
            try:
                if not path.is_file():
                    continue
                resolved = str(path.resolve())
                if resolved in seen:
                    continue
                seen.add(resolved)
                files.append({"path": resolved, "sizeBytes": path.stat().st_size})
            except OSError:
                continue
    return {
        "note": SQLITE_NOTE,
        "files": files,
        "totalBytes": sum(item["sizeBytes"] for item in files),
    }


def collect_samples(
    pids,
    duration,
    root,
    sqlite_dirs,
    proc_root="/proc",
    page_size=None,
    ticks_per_second=None,
    sleep=time.sleep,
    monotonic=time.monotonic,
):
    if duration <= 0:
        raise ValueError("duration must be positive")
    page_size = page_size or os.sysconf("SC_PAGE_SIZE")
    ticks_per_second = ticks_per_second or os.sysconf("SC_CLK_TCK")
    unique_pids = list(dict.fromkeys(pids))
    started = monotonic()
    first = {
        pid: snapshot_process(pid, proc_root, page_size, ticks_per_second)
        for pid in unique_pids
    }
    sleep(duration)
    last = {
        pid: snapshot_process(pid, proc_root, page_size, ticks_per_second)
        for pid in unique_pids
    }
    ended = monotonic()
    elapsed = ended - started
    processes = []
    for pid in unique_pids:
        before = first[pid]
        after = last[pid]
        if before is None or after is None:
            source = before or after
            processes.append({
                "pid": pid,
                "role": source["role"] if source else None,
                "exe": source["exe"] if source else "",
                "args": source["args"] if source else "",
                "cwd": source["cwd"] if source else "",
                "rssKb": None,
                "pssKb": None,
                "cpuPercent": None,
                "status": "exited",
                "exitPhase": "before-sample" if before is None else "during-sample",
            })
            continue
        processes.append({
            "pid": pid,
            "role": after["role"],
            "exe": after["exe"],
            "args": after["args"],
            "cwd": after["cwd"],
            "rssKb": after["rssKb"],
            "pssKb": after["pssKb"],
            "cpuPercent": cpu_percent(
                before["cpuTicks"], after["cpuTicks"], elapsed, ticks_per_second
            ),
            "status": "alive",
            "exitPhase": None,
        })
    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "root": str(Path(root).resolve()),
        "sampleSeconds": elapsed,
        "requestedSampleSeconds": duration,
        "clockTicksPerSecond": ticks_per_second,
        "processes": processes,
        "byRole": role_totals(processes),
        "totals": totals(processes),
        "sqlite": sqlite_inventory(sqlite_dirs),
    }


def role_totals(processes):
    result = {}
    for process in processes:
        if process["status"] != "alive":
            continue
        role = process["role"]
        bucket = result.setdefault(role, {
            "processCount": 0,
            "rssKb": 0,
            "pssKb": 0,
            "cpuPercent": 0.0,
        })
        bucket["processCount"] += 1
        bucket["rssKb"] += process["rssKb"]
        bucket["pssKb"] += process["pssKb"] or 0
        bucket["cpuPercent"] += process["cpuPercent"]
    return result


def totals(processes):
    alive = [process for process in processes if process["status"] == "alive"]
    return {
        "processCount": len(alive),
        "exitedProcessCount": len(processes) - len(alive),
        "rssKb": sum(process["rssKb"] for process in alive),
        "pssKb": sum(process["pssKb"] or 0 for process in alive),
        "cpuPercent": sum(process["cpuPercent"] for process in alive),
    }


def mib(value):
    return "—" if value is None else f"{value / 1024:.2f}"


def render_table(report):
    lines = [
        f"Stratix 常驻内存报告  {report['timestamp']}",
        f"root={report['root']}  窗口={report['sampleSeconds']:.3f}s",
        f"{'角色':<20}{'PID':>8}{'RSS MiB':>12}{'PSS MiB':>12}{'CPU %':>10}  状态  命令",
    ]
    for process in sorted(report["processes"], key=lambda item: (item["role"] or "", item["pid"])):
        cpu = "—" if process["cpuPercent"] is None else f"{process['cpuPercent']:.3f}"
        lines.append(
            f"{process['role'] or '未知':<20}{process['pid']:>8}{mib(process['rssKb']):>12}"
            f"{mib(process['pssKb']):>12}{cpu:>10}  {process['status']}  {process['args'][:100]}"
        )
    lines.append("\n按角色汇总（只计存活进程）：")
    for role, values in sorted(report["byRole"].items()):
        lines.append(
            f"{role:<20}{values['processCount']:>8}{mib(values['rssKb']):>12}"
            f"{mib(values['pssKb']):>12}{values['cpuPercent']:>10.3f}"
        )
    total = report["totals"]
    lines.append(
        f"{'总计':<20}{total['processCount']:>8}{mib(total['rssKb']):>12}"
        f"{mib(total['pssKb']):>12}{total['cpuPercent']:>10.3f}"
        f"  exited={total['exitedProcessCount']}"
    )
    if not report["byRole"]:
        lines.append("没有存活的匹配进程；未生成伪测量值。")
    lines.append("\nSQLite 数据文件（内嵌，内存已归入所属进程）：")
    if not report["sqlite"]["files"]:
        lines.append("  未找到 *.sqlite* 文件")
    for item in report["sqlite"]["files"]:
        lines.append(f"  {item['sizeBytes'] / 1048576:8.3f} MiB  {item['path']}")
    lines.append(f"  合计 {report['sqlite']['totalBytes']} bytes")
    return "\n".join(lines)


def parser():
    result = argparse.ArgumentParser(
        description="只测量显式 --pid 指定的隔离进程；CPU 为真实窗口百分比。"
    )
    result.add_argument("--root", default=os.getcwd(), help="样本所属 worktree 根目录")
    result.add_argument("--pid", action="append", type=int, required=True, help="被测 PID，可重复")
    result.add_argument(
        "--interval", type=float, default=5.0, help="CPU 采样墙钟窗口秒数，必须大于 0（默认 5）"
    )
    result.add_argument(
        "--sqlite-dir", action="append", help="SQLite 文件扫描目录，可重复；默认只扫描 --root"
    )
    result.add_argument("--json", dest="json_path", help="同时写入结构化 JSON")
    return result


def main(argv=None):
    args = parser().parse_args(argv)
    if args.interval <= 0:
        parser().error("--interval 必须大于 0")
    if any(pid <= 0 for pid in args.pid):
        parser().error("--pid 必须是正整数")
    report = collect_samples(
        args.pid,
        args.interval,
        args.root,
        args.sqlite_dir or [args.root],
    )
    text = render_table(report)
    print(text)
    if args.json_path:
        Path(args.json_path).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    return 0 if report["byRole"] else 2


if __name__ == "__main__":
    sys.exit(main())
