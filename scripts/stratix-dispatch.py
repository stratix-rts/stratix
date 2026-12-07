#!/usr/bin/env python3
"""通过 Stratix MCP 派单、等待终态并读取结构化结果。

用法：
  stratix-dispatch.py status
  stratix-dispatch.py assign --instance wsp_xxx --character kimi --prompt-file spec.md \
      [--base-ref origin/master] [--branch BRANCH] [--no-retain] [--title TITLE] \
      [--mission-id ID] \
      --allowed-path PATH [--allowed-path PATH ...] \
      [--forbidden-path PATH ...] --verification-command CMD [--verification-command CMD ...] \
      [--timeout-ms MS] [--wait] [--idle-timeout-ms MS] [--max-output-events N]
  stratix-dispatch.py result --task-id task_xxx
  stratix-dispatch.py result --task-id task_xxx --wait [--wait-timeout SEC]

预算参数（仅 assign 生效；缺省不发送，保持公开默认）：
  --idle-timeout-ms   连续无输出判死阈值（毫秒），透传 MCP 的 idle_timeout_ms。
                      缺省不发送 → 公开默认 idle_timeout_ms=null（不启用判死）。
                      传 0 由 MCP 展开为推荐默认 180000ms；正整数原样透传。
                      上限 3600000（1 小时）。
  --max-output-events 非终态输出事件数预算，透传 MCP 的 max_output_events。
                      缺省不发送 → 公开默认 max_output_events=null（不限）。
                      传 0 由 MCP 展开为默认 10000；正整数原样透传。
                      上限 1000000。
  负数、非整数、超上限的值在派单前直接拒绝（零副作用：不 discover、不 driver_claim、
  不建单不派活）；脚本不自行把 0 展开成默认值 —— 权威门禁留在 MCP。

目标标题（仅 assign 生效；缺省不发送，保持公开默认）：
  --title          目标标题：trim 后 1..80 码点（Unicode code point，不是 UTF-16 单元）、
                   单行（不含 \r / \n）。
                   给了就把 trim 后的标题原样透传给 MCP 的 title（脚本只做读取、
                   本地校验与原样透传，不替 MCP 做业务裁决，也不自行拼接需求全文）。
                   缺省不发送 → 请求体里**不出现** title 键，标题由需求全文首句推导。
                   空标题、含换行、超 80 码点在派单前直接拒绝（零副作用：不 discover、
                   不 driver_claim、不建单不派活）。

编组任务（仅 assign 生效；缺省不发送，保持公开默认）：
  --mission-id    把任务挂在这条编组任务上：trim 后 1..128 码点（Unicode code point，
                   不是 UTF-16 单元）、单行（不含回车 / 换行）。
                   给了就把 trim 后的 id 原样透传给 MCP 的 mission_id（脚本只做读取、
                   本地校验与原样透传，不替 MCP 判断这个 id 存不存在）。
                   缺省不发送 → 请求体里**不出现** mission_id 键。
                   空 id、含换行、超 128 码点在派单前直接拒绝（零副作用：不 discover、
                   不 driver_claim、不建单不派活）。

等待语义（assign 与 result 复用同一个 wait_until_terminal 实现）：
  --wait           先用 stratix_task_wait 循环等待任务进入终态，拿到终态后
                   再调用 stratix_task_result 打印真实结果。
  --wait-timeout   总等待秒数上限；单次 MCP wait 始终不超过 60000ms。
  不带 --wait 的 result 保持旧行为：立即读取一次并打印结果。

退出码：
  0   成功（result --wait 走到 completed 终态）
  1   等待总超时（stdout 输出 {"timed_out": true, ...}）、终态 failed/cancelled
      （仍打印真实结果）、任务不存在或 MCP 调用报错（错误如实输出，不吞错）

STRATIX_MCP_URL 优先参与探测；具备 result/driver/wait 新工具的服务优先于旧服务。
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request

MCP_PORTS = (7724, 7524, 7624, 7525, 7625)
NEW_TOOLS = {"stratix_task_result", "stratix_driver_status", "stratix_task_wait"}
TERMINAL_STATUSES = {"completed", "failed", "cancelled"}
MAX_WAIT_TIMEOUT_MS = 60000
# 预算参数上限（与 MCP 侧 task.ts 的 MAX_TASK_IDLE_TIMEOUT_MS / MAX_TASK_OUTPUT_EVENTS 对齐）。
MAX_IDLE_TIMEOUT_MS = 3_600_000
MAX_OUTPUT_EVENTS = 1_000_000
# 目标标题的码点上限（与 MCP 侧 task.ts 的 MAX_TASK_TITLE_LEN 对齐）。
MAX_TITLE_CODE_POINTS = 80
# 编组任务 id 的码点上限（脚本侧本地门禁；MCP 侧另有 mission_not_found 存在性校验）。
MAX_MISSION_ID_CODE_POINTS = 128
_id = [100]


def candidates() -> list[str]:
    urls = [os.environ.get("STRATIX_MCP_URL")] + [
        f"http://127.0.0.1:{port}/mcp" for port in MCP_PORTS
    ]
    return list(dict.fromkeys(url for url in urls if url))


def budget_int(value: str) -> int:
    """把命令行预算参数解析成整数：非整数在这里就拒收（零副作用，退出码 2）。

    用严格十进制字面量判定（不借用 int() 的宽松解析：int() 还会接受 "1_0"、
    "١٢" 这类下划线/unicode 数字，那不是调用方写下的十进制整数）。
    """
    text = str(value).strip()
    if not re.fullmatch(r"[+-]?[0-9]+", text):
        raise argparse.ArgumentTypeError(f"必须是整数（收到 {value!r}）")
    return int(text)


def title_text(value: str) -> str:
    """把 --title 校验成一句可透传的标题：trim 后非空、单行、不超 80 码点。

    与 budget_int 同一口径 —— **派单前直接拒收**（argparse 退出码 2，零副作用：
    不 discover、不 driver_claim、不建单不派活）。

    口径与 MCP 侧 task.ts 的 optionalTitle 一致：
      - 空值判 **trim 后**（空标题与没给标题是两回事，后者合法）；
      - 换行判 **原值**（尾随换行 trim 后看不见，但仍说明调用方没把标题当一行写）；
      - 长度判 **trim 后**的 Unicode 码点数（Python 的 str.len 就是码点数，
        不是 UTF-16 单元 —— 80 个 emoji 是 80 个码点）。
    返回 trim 后的标题，调用方原样透传，脚本不替 MCP 做业务裁决。
    """
    raw = str(value)
    trimmed = raw.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--title 要么不给，要么给一句非空标题）")
    if "\r" in raw or "\n" in raw:
        raise argparse.ArgumentTypeError(
            "不能含换行（--title 是一行短标题；展开的内容请写进 prompt 正文）")
    if len(trimmed) > MAX_TITLE_CODE_POINTS:
        raise argparse.ArgumentTypeError(
            f"不能超过 {MAX_TITLE_CODE_POINTS} 码点（收到 {len(trimmed)} 码点）")
    return trimmed


def mission_id_text(value: str) -> str:
    """把 --mission-id 校验成一条可透传的编组任务 id：trim 后非空、单行、不超 128 码点。

    与 title_text 同一口径 —— **派单前直接拒收**（argparse 退出码 2，零副作用：
    不 discover、不 driver_claim、不建单不派活）。

    口径逐条对应 title_text：
      - 空值判 **trim 后**（空 id 与没给 id 是两回事，后者合法）；
      - 换行判 **原值**（尾随换行 trim 后看不见，但仍说明调用方没把 id 当一行写）；
      - 长度判 **trim 后**的 Unicode 码点数（Python 的 str.len 就是码点数，
        不是 UTF-16 单元 —— 128 个 emoji 是 128 个码点）。
    返回 trim 后的 id，调用方原样透传，脚本不替 MCP 判断这个 id 存不存在
    （存在性由 MCP 侧的 mission_not_found 门禁裁决）。
    """
    raw = str(value)
    trimmed = raw.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--mission-id 要么不给，要么给一条非空编组任务 id）")
    if "\r" in raw or "\n" in raw:
        raise argparse.ArgumentTypeError(
            "不能含换行（--mission-id 是一行 id；展开的内容请写进 prompt 正文）")
    if len(trimmed) > MAX_MISSION_ID_CODE_POINTS:
        raise argparse.ArgumentTypeError(
            f"不能超过 {MAX_MISSION_ID_CODE_POINTS} 码点（收到 {len(trimmed)} 码点）")
    return trimmed


def request(base: str, method: str, params: dict, timeout: float = 90) -> dict:
    _id[0] += 1
    body = json.dumps({"jsonrpc": "2.0", "method": method, "id": _id[0],
                       "params": params}).encode()
    req = urllib.request.Request(base, data=body, headers={
        "content-type": "application/json", "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        payload = json.loads(response.read())
    if "error" in payload:
        raise RuntimeError(json.dumps(payload["error"], ensure_ascii=False))
    return payload.get("result", {})


def call(base: str, tool: str, args: dict, timeout: float = 90):
    result = request(base, "tools/call", {"name": tool, "arguments": args}, timeout)
    structured = result.get("structuredContent", {})
    if result.get("isError") or (isinstance(structured, dict) and structured.get("ok") is False):
        detail = structured or result.get("content") or result
        raise RuntimeError(f"{tool} 失败: {json.dumps(detail, ensure_ascii=False)}")
    if isinstance(structured, dict) and "data" in structured and (
            "ok" in structured or len(structured) == 1):
        return structured["data"]
    return structured


def tools(base: str, timeout: float = 5) -> list[str]:
    result = request(base, "tools/list", {}, timeout)
    return [tool["name"] for tool in result.get("tools", [])]


def discover(candidate_urls: list[str] | None = None) -> str:
    fallback = None
    for base in candidate_urls if candidate_urls is not None else candidates():
        try:
            names = set(tools(base))
        except Exception:
            continue
        if NEW_TOOLS.issubset(names):
            return base
        if fallback is None and any(name.startswith("stratix_") for name in names):
            fallback = base
    if fallback is not None:
        return fallback
    raise SystemExit("未发现运行中的 Stratix MCP（7724/7524/7624/7525/7625）")


def task_id_of(value) -> str | None:
    if not isinstance(value, dict):
        return None
    task_id = value.get("task_id") or value.get("taskId")
    if task_id:
        return task_id
    task = value.get("task")
    if isinstance(task, dict):
        return task.get("task_id") or task.get("taskId") or task.get("id")
    return None


def worktree_path_of(value):
    if isinstance(value, dict):
        for key in ("worktreePath", "worktree_path"):
            path = value.get(key)
            if isinstance(path, str) and path:
                return path
        for key in ("worktree", "workspace"):
            child = value.get(key)
            if isinstance(child, dict) and isinstance(child.get("path"), str) and child["path"]:
                return child["path"]
        for child in value.values():
            path = worktree_path_of(child)
            if path:
                return path
    elif isinstance(value, list):
        for child in value:
            path = worktree_path_of(child)
            if path:
                return path
    return None


def is_terminal(value) -> bool:
    return isinstance(value, dict) and value.get("status") in TERMINAL_STATUSES


def wait_until_terminal(base: str, task_id: str, overall_timeout: float | None = None,
                        on_wait=None):
    """等待任务进入终态。

    overall_timeout 是总等待秒数上限；单次 MCP wait 始终不超过 MAX_WAIT_TIMEOUT_MS。
    on_wait 是可选回调，每轮拿到 wait 结果后调用一次（用于如实回显最后观测到的状态）。
    """
    deadline = time.monotonic() + overall_timeout if overall_timeout is not None else None
    while True:
        timeout_ms = MAX_WAIT_TIMEOUT_MS
        if deadline is not None:
            remaining_ms = int((deadline - time.monotonic()) * 1000)
            if remaining_ms <= 0:
                raise TimeoutError(f"等待任务 {task_id} 超过 {overall_timeout} 秒")
            timeout_ms = min(timeout_ms, remaining_ms)
        waited = call(base, "stratix_task_wait", {
            "task_id": task_id,
            "timeout": timeout_ms,
        }, timeout=timeout_ms / 1000 + 5)
        if on_wait is not None:
            on_wait(waited)
        if is_terminal(waited):
            return waited


def print_json(value) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


def summary_value(value) -> str:
    """摘要行里的值：字符串原样打印，其余（None / 缺省）打印 null。

    why 不直接用 json.dumps：摘要是给人读的 `key: 值` 行，标题不该带引号。
    """
    if value is None:
        return "null"
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def print_goal_title(envelope) -> None:
    """打印结果信封里的目标标题摘要行（没有 ⇒ null）。

    why 走 stderr：stdout 是结果信封的 JSON（调用方按行解析），摘要行混进去
    会让 stdout 不再是合法 JSON —— 既有行为保持逐字不变。
    """
    value = envelope.get("goalTitle") if isinstance(envelope, dict) else None
    print(f"goal_title: {summary_value(value)}", file=sys.stderr)


def run_result(base: str, task_id: str, wait: bool, wait_timeout: float | None) -> int:
    """读取任务结果。

    不带 wait：立即读一次（公开默认行为不变）。
    带 wait：复用 assign --wait 的 wait_until_terminal 等到终态，再读真实结果。
    """
    if not wait:
        try:
            envelope = call(base, "stratix_task_result", {"task_id": task_id})
        except Exception as error:
            print(f"读取任务 {task_id} 结果失败: {error}", file=sys.stderr)
            return 1
        print_json(envelope)
        print_goal_title(envelope)
        return 0

    last_waited: list = []

    def remember(waited) -> None:
        last_waited.clear()
        last_waited.append(waited)

    try:
        waited = wait_until_terminal(base, task_id, wait_timeout, on_wait=remember)
    except TimeoutError as error:
        payload = {
            "timed_out": True,
            "task_id": task_id,
            "error": str(error),
        }
        if last_waited:
            payload["last_observed"] = last_waited[0]
        print_json(payload)
        print(f"result 等待超时，未到终态: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"等待任务 {task_id} 失败: {error}", file=sys.stderr)
        return 1

    print(f"等待到终态: {json.dumps(waited, ensure_ascii=False)}", file=sys.stderr)
    try:
        final = call(base, "stratix_task_result", {"task_id": task_id})
    except Exception as error:
        print(f"读取任务 {task_id} 结果失败: {error}", file=sys.stderr)
        return 1
    print_json(final)
    print_goal_title(final)
    status = final.get("status") if isinstance(final, dict) else None
    if status in ("failed", "cancelled"):
        print(f"任务 {task_id} 终态为 {status}", file=sys.stderr)
        return 1
    return 0


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("cmd", choices=["status", "assign", "result"])
    ap.add_argument("--instance", help="项目实例 id，仅用于 driver_claim")
    ap.add_argument("--character")
    ap.add_argument("--prompt-file")
    ap.add_argument("--idempotency-key")
    ap.add_argument("--base-ref", default="origin/master")
    ap.add_argument("--branch")
    ap.add_argument("--no-retain", dest="retain", action="store_false", default=True)
    ap.add_argument("--allowed-path", action="append", default=[],
                    help="允许写入的 repo-relative 文件或目录前缀；可重复，至少一次")
    ap.add_argument("--forbidden-path", action="append", default=[],
                    help="禁止写入的 repo-relative 文件或目录前缀；可重复，优先于 allowed")
    ap.add_argument("--verification-command", action="append", default=[],
                    help="在任务 worktree 内真实执行的验收命令；可重复，至少一次")
    ap.add_argument("--timeout-ms", type=int, help="可选：透传任务每轮 CLI 超时 timeout_ms")
    ap.add_argument("--idle-timeout-ms", type=budget_int, metavar="MS",
                    help="可选：透传 idle_timeout_ms（连续无输出判死阈值，毫秒）；"
                         "缺省不发送（公开默认 null = 不启用判死）；"
                         "传 0 由 MCP 展开为推荐默认 180000ms，正整数原样透传；上限 3600000")
    ap.add_argument("--max-output-events", type=budget_int, metavar="N",
                    help="可选：透传 max_output_events（非终态输出事件数预算）；"
                         "缺省不发送（公开默认 null = 不限）；"
                         "传 0 由 MCP 展开为默认 10000，正整数原样透传；上限 1000000")
    ap.add_argument("--title", type=title_text, metavar="TITLE",
                    help="80 码点上限的目标标题（trim 后 1..80 码点、单行、不含换行）；"
                         "给了就 trim 后原样透传给 MCP 的 title；"
                         "缺省不发送（请求体不出现 title 键，标题由需求全文首句推导）；"
                         "空标题、含换行、超 80 码点在派单前直接拒绝（零副作用）")
    ap.add_argument("--mission-id", type=mission_id_text, metavar="ID",
                    help="128 码点上限的编组任务 id（trim 后 1..128 码点、单行、不含换行）；"
                         "把任务挂在这条编组任务上（id 须来自 stratix_mission_create 回执）；"
                         "给了就 trim 后原样透传给 MCP 的 mission_id，"
                         "任务 completed 时该编组任务自动收尾；"
                         "缺省不发送（请求体不出现 mission_id 键）；"
                         "空 id、含换行、超 128 码点在派单前直接拒绝（零副作用）")
    ap.add_argument("--origin", choices=["mcp", "agent", "script"], default="agent")
    ap.add_argument("--driver", default="external:xunji")
    ap.add_argument("--task-id")
    ap.add_argument("--wait", action="store_true",
                    help="循环等待到终态，再调用 result（assign 与 result 均适用）")
    ap.add_argument("--wait-timeout", type=float,
                    help="可选的总等待秒数；单次 MCP wait 始终不超过 60000ms")
    return ap


def main(argv: list[str] | None = None) -> int:
    ap = parser()
    a = ap.parse_args(argv)
    if a.wait_timeout is not None and a.wait_timeout <= 0:
        ap.error("--wait-timeout 必须大于 0")
    if a.cmd == "assign" and not all([a.instance, a.character, a.prompt_file]):
        ap.error("assign 需要 --instance、--character 和 --prompt-file")
    if a.cmd == "assign" and not a.allowed_path:
        ap.error("assign 至少需要一个显式 --allowed-path；脚本不会伪造默认白名单")
    if a.cmd == "assign" and not a.verification_command:
        ap.error("assign 至少需要一个显式 --verification-command；脚本不会伪造默认测试命令")
    if a.cmd == "assign" and a.timeout_ms is not None and a.timeout_ms <= 0:
        ap.error("--timeout-ms 必须大于 0")
    if a.cmd == "result" and not a.task_id:
        ap.error("result 需要 --task-id")
    # 预算参数门禁：必须在 discover / driver_claim 之前拒收，保证零副作用
    # （不建单、不派活、不占 driver）。0 是合法值 —— 由 MCP 展开成推荐默认，
    # 脚本不自行展开（权威门禁留在 MCP 侧）。
    if a.cmd != "assign":
        for flag, value in (("--idle-timeout-ms", a.idle_timeout_ms),
                            ("--max-output-events", a.max_output_events),
                            ("--title", a.title),
                            ("--mission-id", a.mission_id)):
            if value is not None:
                ap.error(f"{flag} 只适用于 assign")
    else:
        if a.idle_timeout_ms is not None:
            if a.idle_timeout_ms < 0:
                ap.error("--idle-timeout-ms 不能为负数")
            if a.idle_timeout_ms > MAX_IDLE_TIMEOUT_MS:
                ap.error(f"--idle-timeout-ms 不能超过 {MAX_IDLE_TIMEOUT_MS}")
        if a.max_output_events is not None:
            if a.max_output_events < 0:
                ap.error("--max-output-events 不能为负数")
            if a.max_output_events > MAX_OUTPUT_EVENTS:
                ap.error(f"--max-output-events 不能超过 {MAX_OUTPUT_EVENTS}")

    base = discover()
    print(f"# MCP: {base}", file=sys.stderr)

    if a.cmd == "status":
        names = tools(base)
        print("可用工具:", ", ".join(names))
        if "stratix_driver_status" in names:
            print_json(call(base, "stratix_driver_status", {}))
        else:
            print("\n注意：运行中的服务没有 stratix_driver_status，说明它跑的是旧代码；\n"
                  "结果信封/driver/自循环相关工具需要重启服务到最新 master 后才可用。")
        return 0

    if a.cmd == "result":
        return run_result(base, a.task_id, a.wait, a.wait_timeout)

    try:
        call(base, "stratix_driver_claim", {"instance": a.instance, "driver": a.driver})
    except Exception as error:
        print(f"driver_claim 失败，未继续派单: {error}", file=sys.stderr)
        return 1

    with open(a.prompt_file, encoding="utf-8") as prompt_file:
        prompt = prompt_file.read()
    workspace = {"base_ref": a.base_ref, "retain": a.retain}
    if a.branch:
        workspace["branch"] = a.branch
    args = {
        "character": a.character,
        "prompt": prompt,
        "workspace": workspace,
        "allowedPaths": a.allowed_path,
        "forbiddenPaths": a.forbidden_path,
        "verificationCommands": a.verification_command,
        "origin": a.origin,
        "driver": a.driver,
    }
    if a.idempotency_key:
        args["idempotencyKey"] = a.idempotency_key
    if a.timeout_ms is not None:
        args["timeout_ms"] = a.timeout_ms
    # 预算参数：只在调用方显式提供时透传（snake_case 原样交给 MCP），
    # 缺省不发送 —— 保持公开默认 idle_timeout_ms=null / max_output_events=null。
    # 0 也原样透传：MCP 负责把 0 展开成推荐默认，脚本不自行展开。
    if a.idle_timeout_ms is not None:
        args["idle_timeout_ms"] = a.idle_timeout_ms
    if a.max_output_events is not None:
        args["max_output_events"] = a.max_output_events
    # 目标标题：只在调用方显式提供时透传（trim 后的原值），缺省不发送 ——
    # 请求体里不出现 title 键，标题由需求全文首句推导。
    if a.title is not None:
        args["title"] = a.title
    # 编组任务 id：只在调用方显式提供时透传（trim 后的原值），缺省不发送 ——
    # 请求体里不出现 mission_id 键（脚本不替 MCP 判断这个 id 存不存在）。
    if a.mission_id is not None:
        args["mission_id"] = a.mission_id
    out = call(base, "stratix_task_assign", args)
    print_json(out)
    task_id = task_id_of(out)
    if task_id:
        print(f"task_id: {task_id}")
    worktree_path = worktree_path_of(out)
    if worktree_path:
        print(f"worktree: {worktree_path}")
    # 回执里回显实际生效的预算值（MCP 展开后的真值），便于调用方确认。
    if isinstance(out, dict):
        for key in ("idle_timeout_ms", "max_output_events"):
            value = out.get(key)
            if value is not None:
                print(f"{key}: {value}")
    # 回执里的目标标题：派单方给了才有，没给（或回执没带）是 null。
    print(f"title: {summary_value(out.get('title') if isinstance(out, dict) else None)}")
    if a.wait:
        if not task_id:
            print("assign 回执缺少 task_id，无法等待", file=sys.stderr)
            return 1
        waited = wait_until_terminal(base, task_id, a.wait_timeout)
        print_json(waited)
        final = call(base, "stratix_task_result", {"task_id": task_id})
        print_json(final)
    return 0


if __name__ == "__main__":
    sys.exit(main())
