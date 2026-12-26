#!/usr/bin/env python3
"""极小 MCP JSON-RPC 客户端（只读观测 / 载荷侧派单辅助用）。

为什么不用 curl：MCP 的 JSON-RPC 请求体是 JSON 字符串，curl 要么拼转义地狱、
要么依赖 jq；这里只用标准库 urllib，零依赖、可在任意机器复跑。

用法：
  python3 scripts/perf/mcp-call.py --url http://127.0.0.1:7631/mcp --tool stratix_task_status \
      --args '{"taskId":"task_x"}' [--raw]
  python3 scripts/perf/mcp-call.py --url http://127.0.0.1:7631/mcp --list

输出：stdout 打 JSON（--raw 时打完整信封，缺省打 structuredContent）。
退出码：0 成功；1 工具报错 / RPC 错误；2 参数错误；3 网络故障。
"""

import argparse
import json
import sys
import urllib.error
import urllib.request


def rpc(url: str, method: str, params: dict, timeout: float):
    body = json.dumps({"jsonrpc": "2.0", "method": method, "id": 1, "params": params}).encode()
    request = urllib.request.Request(
        url,
        data=body,
        headers={"content-type": "application/json", "accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True, help="MCP 端点（如 http://127.0.0.1:7631/mcp）")
    parser.add_argument("--tool", help="要调用的工具名")
    parser.add_argument("--args", default="{}", help="工具入参（JSON 字符串）")
    parser.add_argument("--list", action="store_true", help="只列工具名")
    parser.add_argument("--timeout", type=float, default=60.0)
    parser.add_argument("--raw", action="store_true", help="打完整 JSON-RPC 信封")
    options = parser.parse_args()

    try:
        arguments = json.loads(options.args)
    except json.JSONDecodeError as error:
        print(f"--args 不是合法 JSON：{error}", file=sys.stderr)
        return 2

    try:
        if options.list:
            payload = rpc(options.url, "tools/list", {}, options.timeout)
            names = [tool["name"] for tool in payload.get("result", {}).get("tools", [])]
            print(json.dumps(names, ensure_ascii=False))
            return 0
        if not options.tool:
            print("要么给 --tool，要么给 --list", file=sys.stderr)
            return 2
        payload = rpc(
            options.url,
            "tools/call",
            {"name": options.tool, "arguments": arguments},
            options.timeout,
        )
    except urllib.error.URLError as error:
        print(f"MCP 端点不可达：{error}", file=sys.stderr)
        return 3
    except (OSError, ValueError) as error:
        print(f"MCP 调用失败：{error}", file=sys.stderr)
        return 3

    if options.raw:
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    if "error" in payload:
        print(json.dumps(payload["error"], ensure_ascii=False), file=sys.stderr)
        return 1
    result = payload.get("result", {})
    structured = result.get("structuredContent")
    if isinstance(structured, dict):
        if result.get("isError") or structured.get("ok") is False:
            print(json.dumps(structured, ensure_ascii=False), file=sys.stderr)
            return 1
        data = structured.get("data", structured)
        print(json.dumps(data, ensure_ascii=False))
        return 0
    print(json.dumps(result.get("content", result), ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
