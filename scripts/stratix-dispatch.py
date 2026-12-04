#!/usr/bin/env python3
"""通过 Stratix MCP 派单/等待/取结果：让"用 Stratix 开发 Stratix"成为一条命令。

用法：
  stratix-dispatch.py status                          # 探测服务与 driver
  stratix-dispatch.py assign --instance wsp_xxx --character kimi --prompt-file spec.md \
      [--idempotency-key KEY] [--worktree PATH] [--wait]
  stratix-dispatch.py result --task-id task_xxx

端口自动探测：环境变量 STRATIX_MCP_URL 优先，否则扫描 7524/7624/7525/7625。
"""
import argparse
import json
import os
import sys
import urllib.request

CANDIDATES = [os.environ.get("STRATIX_MCP_URL")] + [
    f"http://127.0.0.1:{p}/mcp" for p in (7524, 7624, 7525, 7625)
]
_id = [100]


def call(base: str, tool: str, args: dict, timeout: int = 90) -> dict:
    _id[0] += 1
    body = json.dumps({"jsonrpc": "2.0", "method": "tools/call", "id": _id[0],
                       "params": {"name": tool, "arguments": args}}).encode()
    req = urllib.request.Request(base, data=body, headers={
        "content-type": "application/json", "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read())
    if "error" in d:
        raise RuntimeError(d["error"])
    return d.get("result", {}).get("structuredContent", {})


def tools(base: str, timeout: int = 5) -> list[str]:
    body = json.dumps({"jsonrpc": "2.0", "method": "tools/list", "id": 1, "params": {}}).encode()
    req = urllib.request.Request(base, data=body, headers={
        "content-type": "application/json", "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.loads(r.read())
    return [t["name"] for t in d.get("result", {}).get("tools", [])]


def discover() -> str:
    for base in CANDIDATES:
        if not base:
            continue
        try:
            names = tools(base)
            if any(n.startswith("stratix_") for n in names):
                return base
        except Exception:
            continue
    raise SystemExit("未发现运行中的 Stratix MCP（7524/7624/7525/7625）")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["status", "assign", "result"])
    ap.add_argument("--instance")
    ap.add_argument("--character")
    ap.add_argument("--prompt-file")
    ap.add_argument("--idempotency-key")
    ap.add_argument("--worktree")
    ap.add_argument("--task-id")
    ap.add_argument("--wait", action="store_true")
    a = ap.parse_args()
    base = discover()
    print(f"# MCP: {base}", file=sys.stderr)

    if a.cmd == "status":
        names = tools(base)
        print("可用工具:", ", ".join(names))
        if "stratix_driver_status" in names:
            print(json.dumps(call(base, "stratix_driver_status", {}), ensure_ascii=False, indent=2))
        else:
            print("\n注意：运行中的服务没有 stratix_driver_status，说明它跑的是旧代码；\n"
                  "结果信封/driver/自循环相关工具需要重启服务到最新 master 后才可用。")
        return 0
    if a.cmd == "result":
        print(json.dumps(call(base, "stratix_task_result", {"taskId": a.task_id}), ensure_ascii=False, indent=2))
        return 0

    prompt = open(a.prompt_file).read()
    args = {"instanceId": a.instance, "characterId": a.character, "prompt": prompt}
    if a.idempotency_key:
        args["idempotencyKey"] = a.idempotency_key
    if a.worktree:
        args["worktreePath"] = a.worktree
    try:
        call(base, "stratix_driver_claim", {"instanceId": a.instance, "driver": "external:xunji"})
    except Exception as e:
        print(f"# driver_claim: {e}", file=sys.stderr)
    out = call(base, "stratix_task_assign", args)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    task_id = out.get("taskId") or out.get("task", {}).get("id")
    if a.wait and task_id:
        waited = call(base, "stratix_task_wait", {"taskId": task_id, "timeout": 3000}, timeout=3100)
        print(json.dumps(waited, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
