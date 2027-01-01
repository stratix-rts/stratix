#!/usr/bin/env bash
# ============================================================================
# SAC B06a 真机门禁：OpenClaw 通道的**嵌入式 exec 形态**（service 环境 STRATIX_OPENCLAW_EXEC=1）
# ============================================================================
#
# 文件职责：给父会话在 Stratix 服务环境里跑的一次性门禁 —— 回答四个问题：
#   1. worker 起的 shell，祖先链是不是真的在 Stratix 给这次 spawn 建的 bwrap 里；
#   2. 取消（killTree）之后残留进程是不是 0（含 setsid 过、逃出进程组的后代）；
#   3. 取消之后多久收干净（S00 §6.7：3 秒内）；
#   4. usage 读不读得到（非空）。
#
# 怎么跑（全部落在临时目录 / 临时端口，不碰 7723 那个实例，也不碰任何真实数据目录）：
#   ① 预检（Linux + /proc、bwrap、git、python3、node、tsx），构建并校验 task-engine（与 start:verified 同口径）
#   ② 临时目录里造一个一次性 git 仓库 + 数据目录，以 STRATIX_OPENCLAW_EXEC=1 起一个服务实例
#   ③ 经它的 MCP 派两条探针任务（worker 打印 /proc/self/status 的 NSpid、pwd，然后 sleep）：
#        探针 A 正常跑完（祖先链 + usage）；探针 B 跑起来后取消（残留 + 收干净的时延）
#   ④ 输出一张表，落到 reports/sac/openclaw-exec-gate.md；退出码表达门禁是否全过
#
# 禁止事项：
#   1. 碰生产：端口避开 7723/7724/7725（及开发缺省 7523-7525、7624/7625），数据目录一律临时；
#   2. 拿真实仓库当派发根 —— 派单会 `git worktree add`，用真仓库就往共享仓库里写了分支；
#   3. 绕过网关拒绝去起 agent —— 本脚本只让**被测服务**按正常派单链路起 worker；
#      `--rehearse` 时 PATH 上只有桩，不可能调到真 openclaw；
#   4. 复述 adapter 的拼法当「期望值」—— 期望 argv 现场调 buildOpenclawExecArgs 取（单一真相源）。
#
# 结构：bash 壳（set -e、--help、定位仓库、找 node）+ 内嵌 python3（只用标准库：/proc 量测、MCP 调用、落报告）。
# 被人 SIGKILL 时临时目录会留在系统临时目录下（前缀 sac-b06a-gate-），服务会被带下去（见 PDEATHSIG）。
#
# @since SAC B06a
# ============================================================================

set -euo pipefail

usage() {
  cat <<'EOF'
SAC B06a 真机门禁：openclaw 嵌入式 exec 形态（STRATIX_OPENCLAW_EXEC=1）

用法：bash scripts/sac-openclaw-exec-gate.sh [选项]

做什么（全部在临时目录 / 临时端口里，不碰 7723 那个实例，也不碰任何真实数据目录）：
  1. 预检（Linux + /proc、bwrap、git、python3、node、tsx），构建并校验 task-engine（与 start:verified 同口径）
  2. 临时目录里造一个一次性 git 仓库 + 数据目录，以 STRATIX_OPENCLAW_EXEC=1 起一个 Stratix 服务实例
  3. 经它的 MCP 派两条探针任务（worker 打印 /proc/self/status 的 NSpid、pwd，然后 sleep）：
       探针 A：正常跑完 —— 采集「shell 祖先链在 bwrap 内」「usage 非空」
       探针 B：跑起来后取消 —— 采集「killTree 后残留进程数」「取消后收干净的时延」
  4. 输出一张表，落到报告文件

退出码：0 = 四项全过；1 = 有未过项（看报告）；2 = 门禁没跑起来（前置条件 / 服务启动失败，原因写在报告里）
耗时：演练约 1 分钟；真机取决于模型，通常 2-5 分钟。

选项：
  --report <路径>       报告落点（缺省 reports/sac/openclaw-exec-gate.md；--rehearse 缺省落系统临时目录）
  --port <N>            服务 HTTP 端口（缺省自动挑空闲端口，避开 7723/7724/7725/7523-7525/7624/7625）
  --ws-port <N>         服务 WS 端口（缺省自动挑，规则同上）
  --model <id>          给探针角色绑模型（顺带验证 --model 真的进了 agent exec 的 argv；缺省不绑）
  --timeout-s <N>       单条探针的等待上限秒数（缺省 600）
  --max-cleanup-ms <N>  「取消后收干净」的时延上限毫秒（缺省 3000，S00 §6.7 口径）
  --skip-build          跳过 task-engine 构建，只做 dist 指纹校验（不新鲜 ⇒ 退出 2）
  --keep                跑完保留临时目录（缺省：四项全过即删，没全过 / 没跑完才保留并打印路径）
  --rehearse            演练：用桩 openclaw 顶替真 CLI（不起任何 openclaw agent、不调模型），
                        只验证门禁自身的管线；报告会标明「演练 · 不是门禁结果」
  -h, --help            本说明

环境变量：
  SAC_CPU_LOCK=<脚本>   构建那一步经它串行（如 <工作区>/tmp/sac/cpu-lock.sh）；不设则直接跑
  STRATIX_CLI_ENV / STRATIX_RATE_LIMIT_QUOTA_GROUPS 会原样传给被测服务（与生产同一份）；
  其余 STRATIX_* / NOCO_* / DATA_DIR / PORT / WS_PORT 一律不继承（防止把门禁实例指到生产资源上）。
EOF
}

for arg in "$@"; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "[gate] 找不到 python3（门禁主体是内嵌的 python3 脚本，只用标准库）" >&2
  exit 2
fi

GATE_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
export GATE_ROOT

# node 23：PATH 上的 node 不是 23 就把 mise 管的 23.11.1 前置（与仓库 CLAUDE.md 约定的同一种 PATH 写法）。
if [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)" != "23" ]; then
  NODE23_HOME="$(mise where node@23.11.1 2>/dev/null || true)"
  if [ -n "$NODE23_HOME" ] && [ -x "$NODE23_HOME/bin/node" ]; then
    export PATH="$NODE23_HOME/bin:$PATH"
  fi
fi

# -I：隔离模式（不吃 PYTHON* 环境变量、不把当前目录塞进 sys.path）；程序经 stdin 交给 python3。
exec python3 -I - "$@" <<'PY'
"""SAC B06a 真机门禁主体（由 bash 壳经 stdin 交给 python3；只用标准库）。"""

import ctypes
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
from datetime import datetime

EXIT_PASS, EXIT_FAIL, EXIT_ABORT = 0, 1, 2

# —— 与被测代码同一口径的常量（改代码时这里要跟着核对）——
DRIVER = "sac-b06a-gate"
INSTANCE_ID = "wsp_sandbox"  # boot.ts：默认沙盒的实例 id（新实例的大厅）
DEFAULT_REPORT = "reports/sac/openclaw-exec-gate.md"
REQUIRED_TOOLS = {
    "stratix_character_create", "stratix_driver_claim", "stratix_registry",
    "stratix_task_assign", "stratix_task_wait", "stratix_task_status", "stratix_task_cancel",
}
# runtime.ts 收尾那行的形状：`[cli-transport] openclaw 用量 input=… output=… total=…[ costUsd=…]`
USAGE_LINE = re.compile(
    r"\[cli-transport\] openclaw 用量 input=(\d+(?:\.\d+)?) output=(\d+(?:\.\d+)?) total=(\d+(?:\.\d+)?)"
    r"(?: costUsd=(\S+))?"
)
RESERVED_PORTS = {7723, 7724, 7725, 7523, 7524, 7525, 7624, 7625}
TERMINAL = {"completed", "failed", "cancelled"}
PROBE_A_SLEEP_S = 10
PROBE_B_SLEEP_S = 300
POST_CANCEL_WINDOW_S = 10.0
INHERITED_STRATIX_ENV = ("STRATIX_CLI_ENV", "STRATIX_RATE_LIMIT_QUOTA_GROUPS")

LABEL_LEAF = "探针 sleep"
LABEL_SHELL = "worker 的 shell（探针命令）"
LABEL_AGENT = "openclaw agent exec"
LABEL_INIT = "bwrap init（ns 内 PID 1）"
LABEL_MONITOR = "bwrap 监视者（宿主 ns）"
LABEL_SERVICE = "service 进程"
LABEL_LAUNCHER = "门禁拉起的启动器"
LABEL_MIDDLE = "中间进程"
SHORT_LABEL = {
    LABEL_LEAF: "sleep",
    LABEL_SHELL: "sh",
    LABEL_AGENT: "openclaw agent exec",
    LABEL_INIT: "bwrap init",
    LABEL_MONITOR: "bwrap",
    LABEL_SERVICE: "service",
    LABEL_LAUNCHER: "门禁",
    LABEL_MIDDLE: "中间进程",
}


class GateError(Exception):
    """门禁没跑起来（前置条件 / 服务启动 / 协议层）⇒ 退出码 2。"""


class Interrupted(Exception):
    """门禁自己收到了 SIGTERM / SIGINT / SIGHUP：走 finally 收现场。"""


def say(message):
    print("[gate] " + message, flush=True)


def clip(text, limit=200):
    return text if len(text) <= limit else text[: limit - 1] + "…"


def tail(text, lines=40, width=400):
    return "\n".join(clip(row, width) for row in text.splitlines()[-lines:])


def on_signal(signum, _frame):
    raise Interrupted(f"门禁收到信号 {signum}")


# ============================================================================
# /proc：宿主视角读进程表
# ============================================================================

class Proc:
    """一帧 /proc/<pid> 里门禁用得上的字段。nspid = 宿主看到的 NSpid 列表（外层 → 内层）。"""

    __slots__ = ("pid", "ppid", "pgid", "sid", "state", "start", "name", "ns", "nspid", "argv", "raw")


def read_proc(pid):
    base = "/proc/%d" % pid
    try:
        ns = os.readlink(base + "/ns/pid")
        with open(base + "/stat", "rb") as handle:
            raw_stat = handle.read()
        with open(base + "/cmdline", "rb") as handle:
            raw_cmdline = handle.read()
        with open(base + "/status", "rb") as handle:
            raw_status = handle.read()
    except OSError:
        # 已经消失 / 是僵尸（nsproxy 已释放）/ 不是本用户的进程 —— 都与本门禁无关
        return None
    closing = raw_stat.rfind(b")")
    if closing < 0:
        return None
    fields = raw_stat[closing + 2:].split()
    info = Proc()
    info.pid = pid
    info.name = raw_stat[raw_stat.find(b"(") + 1:closing].decode("utf-8", "replace")
    info.state = fields[0].decode("ascii", "replace")
    info.ppid, info.pgid, info.sid = int(fields[1]), int(fields[2]), int(fields[3])
    info.start = int(fields[19])
    info.ns = ns
    info.nspid = []
    for line in raw_status.split(b"\n"):
        if line.startswith(b"NSpid:"):
            info.nspid = [part.decode("ascii", "replace") for part in line.split()[1:]]
            break
    info.raw = raw_cmdline
    info.argv = [part.decode("utf-8", "replace") for part in raw_cmdline.split(b"\0") if part]
    return info


def proc_state(pid):
    """只读 /proc/<pid>/stat：返回 (state, start_ticks)；进程条目不在了返回 None（僵尸也算「还在」）。"""
    try:
        with open("/proc/%d/stat" % pid, "rb") as handle:
            raw = handle.read()
    except OSError:
        return None
    closing = raw.rfind(b")")
    if closing < 0:
        return None
    fields = raw[closing + 2:].split()
    return fields[0].decode("ascii", "replace"), int(fields[19])


def snapshot():
    procs = {}
    for entry in os.listdir("/proc"):
        if entry.isdigit():
            info = read_proc(int(entry))
            if info is not None:
                procs[info.pid] = info
    return procs


def child_map(procs):
    kids = {}
    for member in procs.values():
        kids.setdefault(member.ppid, []).append(member)
    return kids


def descendants(kids, pid):
    found, stack = [], [pid]
    while stack:
        for child in kids.get(stack.pop(), []):
            found.append(child)
            stack.append(child.pid)
    return found


def has_agent_tokens(member, worktree):
    """argv 里（argv[0] 之后）有相邻的 `agent exec`，且 `--cwd` 后面跟的就是任务 worktree。"""
    argv = member.argv
    if not any(argv[index] == "agent" and argv[index + 1] == "exec" for index in range(1, len(argv) - 1)):
        return False
    return any(item == "--cwd" and index + 1 < len(argv) and argv[index + 1] == worktree
               for index, item in enumerate(argv))


def walk_up(procs, pid):
    chain, seen = [], set()
    while pid in procs and pid not in seen:
        seen.add(pid)
        chain.append(procs[pid])
        pid = procs[pid].ppid
    return chain  # 自下而上：[0] = 起点，越往后越靠上


def is_probe_sleep(member, sleep_seconds):
    return (os.path.basename(member.argv[0] if member.argv else "") == "sleep"
            and len(member.argv) >= 2 and member.argv[1] == str(sleep_seconds))


def locate_probe(procs, marker, sleep_seconds, worktree, gate_ns):
    """在一帧快照里找探针：worker 的 shell + 它的 sleep 后代。找不到返回 None。

    正路（by_marker=True）：argv 里带标记、且 argv[0] 是 sh / bash / dash 的进程里**最里层**的那个就是探针 shell
      （命令合同本来就用 sh；bwrap init/monitor、openclaw、MainThread 即使 argv 带标记也不是 shell）。
    兜底（by_marker=False）：worker 的工具要是把命令经 stdin / 脚本文件喂给 shell，argv 里就没有标记 ⇒
      改按「不在门禁 ns 里的探针 sleep」反查，且它的祖先里得有这次任务的 openclaw agent exec。"""
    needle = marker.encode()
    marked = [member for member in procs.values()
              if needle in member.raw
              and os.path.basename(member.argv[0] if member.argv else "") in {"sh", "bash", "dash"}]
    kids = child_map(procs)
    pairs = []
    for shell in marked:
        if any(item.ppid == shell.pid for item in marked):
            continue  # 不是最里层的标记进程
        pairs += [(shell, item) for item in descendants(kids, shell.pid) if is_probe_sleep(item, sleep_seconds)]
    by_marker = bool(pairs)
    if not pairs:
        for item in procs.values():
            if not is_probe_sleep(item, sleep_seconds) or item.ns == gate_ns:
                continue
            if any(has_agent_tokens(member, worktree) for member in walk_up(procs, item.ppid)):
                owner = procs.get(item.ppid)
                if owner is not None:
                    pairs.append((owner, item))
    if not pairs:
        return None
    counts = {}
    for owner, _ in pairs:
        counts[owner.pid] = counts.get(owner.pid, 0) + 1
    shell = max(counts, key=counts.get)
    sleeps = [item for owner, item in pairs if owner.pid == shell]
    leaf = next((item for item in sleeps if item.sid == procs[shell].sid), sleeps[0])
    detached = [item for item in sleeps if item.sid != procs[shell].sid]
    return {"shell": procs[shell], "leaf": leaf, "detached": detached, "sleeps": sleeps, "by_marker": by_marker}


def self_test_locate_probe():
    """同一帧里 bwrap 与真 sh 都带 marker 时，正路只能选真 sh。"""
    marker = "SAC-B06A-SELF-TEST"

    def member(pid, ppid, argv):
        info = Proc()
        info.pid, info.ppid, info.pgid, info.sid = pid, ppid, pid, pid
        info.state, info.start, info.name = "S", 1, os.path.basename(argv[0])
        info.ns, info.nspid = "pid:[task]", [str(pid), str(pid)]
        info.argv = argv
        info.raw = b"\0".join(part.encode() for part in argv) + b"\0"
        return info

    wrapper = member(20, 10, ["bwrap", "--unshare-pid", "sh", "-c", "echo " + marker])
    agent = member(30, 20, ["openclaw"])
    shell = member(40, 30, ["sh", "-c", "echo " + marker])
    leaf = member(50, 40, ["sleep", "10"])
    found = locate_probe({item.pid: item for item in (wrapper, agent, shell, leaf)},
                         marker, 10, "/unused", "pid:[gate]")
    assert found is not None and found["by_marker"] is True
    assert found["shell"] is shell and found["leaf"] is leaf


def inner_pid(member):
    return member.nspid[-1] if len(member.nspid) >= 2 else "-"


# ============================================================================
# MCP：无状态 JSON-RPC（与 scripts/stratix-dispatch.py 同一种调法：POST /mcp 一帧一请求）
# ============================================================================

class Mcp:
    def __init__(self, port):
        self.base = "http://127.0.0.1:%d/mcp" % port
        self.health_url = "http://127.0.0.1:%d/health" % port
        # 不走代理：目标是本机回环，环境里的 http_proxy 与它无关。
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.counter = 0
        self.lock = threading.Lock()

    def request(self, method, params, timeout=90):
        with self.lock:
            self.counter += 1
            request_id = self.counter
        body = json.dumps({"jsonrpc": "2.0", "method": method, "id": request_id,
                           "params": params}).encode()
        request = urllib.request.Request(self.base, data=body, headers={
            "content-type": "application/json", "accept": "application/json"})
        try:
            with self.opener.open(request, timeout=timeout) as response:
                payload = json.loads(response.read())
        except (urllib.error.URLError, OSError) as error:
            raise GateError(f"MCP {method} 没打通：{type(error).__name__}: {error}") from None
        if "error" in payload:
            raise GateError(f"MCP {method} 报错：{json.dumps(payload['error'], ensure_ascii=False)[:1500]}")
        return payload.get("result") or {}

    def call(self, tool, arguments, timeout=90):
        result = self.request("tools/call", {"name": tool, "arguments": arguments}, timeout)
        structured = result.get("structuredContent")
        if not isinstance(structured, dict):
            structured = {}
        if result.get("isError") or structured.get("ok") is False:
            raise GateError(f"{tool} 失败：{json.dumps(structured or result.get('content') or result, ensure_ascii=False)[:1500]}")
        data = structured.get("data")
        return structured if data is None else data

    def health(self, timeout=5):
        request = urllib.request.Request(self.health_url, headers={"accept": "application/json"})
        with self.opener.open(request, timeout=timeout) as response:
            return json.loads(response.read())


# ============================================================================
# 小工具
# ============================================================================

def free_port(reserved):
    for _ in range(50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        if port not in reserved:
            return port
    raise GateError("挑不到一个不与保留端口冲突的空闲端口")


def probe_command(marker, sleep_seconds, with_setsid):
    # 结尾的 `; :` 是有意的：末位不是可 exec 的简单命令 ⇒ shell 自己留在进程树上（argv 带标记），sleep 是它的子进程。
    command = 'echo "%s"; grep ^NSpid /proc/$$/status; pwd; ' % marker
    if with_setsid:
        command += "setsid sleep 300 & "
    return command + "sleep %d; :" % sleep_seconds


def probe_prompt(marker, command):
    return (
        "这是 SAC B06a 真机门禁的探针（标记：%s）。不需要修改任何文件，不需要计划，不需要解释背景。\n\n"
        "请原封不动地执行下面这一条命令（不要改写、不要拆开、不要换写法、不要加超时包装、不要放到后台），等它跑完：\n\n"
        "sh -c '%s'\n\n"
        "然后把这条命令的原始输出逐行贴回来（照抄，不要加工、不要省略），贴完立即结束。"
        "除此之外不要执行任何别的命令。" % (marker, command)
    )


STUB = """#!/usr/bin/env bash
# SAC B06a 门禁演练桩（--rehearse）：只认 --version 与 agent exec，绝不转发给真 openclaw，不调任何模型。
set -euo pipefail
if [ "${1:-}" = "--version" ]; then echo "openclaw 0.0.0-sac-b06a-stub"; exit 0; fi
if [ "${1:-}" != "agent" ] || [ "${2:-}" != "exec" ]; then
  echo "sac-b06a 桩 openclaw：只支持 --version 与 agent exec（收到：$*）" >&2
  exit 64
fi
prompt=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--" ]; then prompt="${2:-}"; break; fi
  shift
done
# 从合同里原样抠出探针命令（sh -c '…' 那一行），照着跑 —— 不 chdir：工作目录是谁给的，pwd 会说话。
command="$(printf '%s\\n' "$prompt" | "@PYTHON@" -c '
import re, sys
match = re.search(r"^sh -c \\x27(.*)\\x27[ \\t]*$", sys.stdin.read(), re.M)
print(match.group(1) if match else "")
')"
if [ -z "$command" ]; then
  echo '{"status":"error","error":{"message":"sac-b06a 桩：合同里找不到探针命令 sh -c …"}}'
  exit 1
fi
output="$(sh -c "$command" 2>&1)"
printf '%s' "$output" | "@PYTHON@" -c '
import json, sys
print(json.dumps({"status": "ok", "final": sys.stdin.read(), "payloads": [],
                  "usage": {"input": 1234, "output": 56, "total": 1290}, "costUsd": 0}))
'
"""


# ============================================================================
# 门禁本体
# ============================================================================

class Gate:
    def __init__(self, options):
        self.o = options
        self.started = time.monotonic()
        self.root = None
        self.tmp = None
        self.launcher = None
        self.launcher_log = None
        self.service_log_path = None
        self.gate_ns = None
        self.node = None
        self.tsx_cli = None
        self.head = None
        self.branch = None
        self.port = None
        self.ws_port = None
        self.mcp = None
        self.character_id = None
        self.probe_model = None
        self.expected_cache = {}  # (prompt, cwd) → 期望 argv：同一条探针只问一次被测代码
        self.run_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
        self.facts = []      # 报告「现场」
        self.probes = {}     # label → 探针记录
        self.abort_reason = None
        self.cleanup = {"killed": [], "leftover": [], "kept": False}
        self.items = [
            {"no": 1, "name": "shell 祖先链在 bwrap 内", "status": None, "value": "", "detail": []},
            {"no": 2, "name": "killTree 后残留进程数", "status": None, "value": "", "detail": []},
            {"no": 3, "name": "取消后收干净的时延", "status": None, "value": "", "detail": []},
            {"no": 4, "name": "usage 非空", "status": None, "value": "", "detail": []},
        ]

    # ---------------------------------------------------------------- 主流程

    def run(self):
        try:
            self.preflight()
            self.prepare_layout()
            self.build_task_engine()
            self.start_service()
            self.wait_healthy()
            self.run_probes()
            self.judge()
        except GateError as error:
            self.abort_reason = str(error)
        except Interrupted as error:
            self.abort_reason = error.args[0] if error.args else "被信号打断"
        except Exception:
            self.abort_reason = "未预期异常：\n```\n" + traceback.format_exc() + "```"
        finally:
            self.teardown()
        return self.write_report()

    def fact(self, key, value):
        self.facts.append((key, value))

    def log_tail(self, lines=40):
        return tail(self.read_service_log(), lines)

    def read_service_log(self):
        if self.service_log_path is None:
            return ""
        try:
            with open(self.service_log_path, "rb") as handle:
                return handle.read().decode("utf-8", "replace")
        except OSError:
            return ""

    # ---------------------------------------------------------------- ① 预检

    def preflight(self):
        if not sys.platform.startswith("linux"):
            raise GateError("只能在 Linux 上跑（门禁量的是 /proc 与 bwrap 的 PID namespace）")
        if sys.version_info < (3, 8):
            raise GateError("python3 至少要 3.8")
        root = os.environ.get("GATE_ROOT", "")
        entry = os.path.join(root, "src", "stratix-gateway", "index.ts")
        if not root or not os.path.isfile(entry):
            raise GateError("定位不到仓库根（GATE_ROOT=%r 下没有 src/stratix-gateway/index.ts）" % root)
        self.root = root
        try:
            self.gate_ns = os.readlink("/proc/self/ns/pid")
        except OSError as error:
            raise GateError("读不了 /proc/self/ns/pid：%s" % error) from None
        self.node = shutil.which("node")
        if not self.node:
            raise GateError("PATH 上没有 node（仓库约定 Node 23：先 nvm use 或 mise exec）")
        node_version = self.capture([self.node, "--version"], "node --version")
        if int(node_version.lstrip("v").split(".")[0]) < 20:
            raise GateError("node 太旧（%s）：tsx 的 --import 需要 node >= 20" % node_version)
        for tool in ("npm", "git", "python3", "bwrap"):
            if not shutil.which(tool):
                raise GateError("PATH 上找不到 %s —— 真机门禁要用到它" % tool)
        self.tsx_cli = os.path.join(root, "node_modules", "tsx", "dist", "cli.mjs")
        manifest = os.path.join(root, "packages", "task-engine", "scripts", "write-dist-manifest.mjs")
        for needed in (self.tsx_cli, manifest):
            if not os.path.isfile(needed):
                raise GateError("仓库里缺 %s（先 npm ci）" % needed)
        self.head = self.capture(["git", "-C", root, "rev-parse", "HEAD"], "git rev-parse HEAD")
        self.branch = self.capture(["git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD"], "git rev-parse --abbrev-ref HEAD")
        say("被测提交：%s（%s）" % (self.head, self.branch))

        self.fact("仓库", "`%s`" % root)
        self.fact("被测提交", "%s（分支 `%s`）" % (self.head, self.branch))
        self.fact("node / bwrap / python", "%s / %s / %s" % (
            node_version,
            self.capture(["bwrap", "--version"], "bwrap --version"),
            sys.version.split()[0]))
        if self.o["rehearse"]:
            self.fact("openclaw", "**演练桩**（`--rehearse`：PATH 上只有桩，不起任何真 openclaw agent）")
        else:
            binary = shutil.which("openclaw")
            if not binary:
                raise GateError("PATH 上找不到 openclaw —— 真机门禁要在装了 openclaw 的服务环境里跑"
                                "（只想验证门禁自身的管线请加 --rehearse）")
            self.fact("openclaw", "`%s`（%s）" % (
                binary, self.capture([binary, "--version"], "openclaw --version", timeout=60)))
        if self.o["cpu_lock"]:
            self.fact("构建串行", "经 `%s`" % self.o["cpu_lock"])

    def capture(self, command, what, timeout=30):
        try:
            result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
                                    timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise GateError("%s 没跑成：%s" % (what, error)) from None
        if result.returncode != 0:
            raise GateError("%s 失败（exit=%d）：\n```\n%s\n```" % (what, result.returncode, tail(result.stdout, 15)))
        rows = result.stdout.strip().splitlines()
        return rows[0].strip() if rows else ""

    def run_checked(self, command, what, cwd, timeout=None):
        # 合同一类参数多行又很长：打日志时压成一行再截断（报告里另有完整落点）。
        say("运行：" + " ".join(clip(re.sub(r"\s+", " ", part), 120) for part in command))
        try:
            result = subprocess.run(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
                                    timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise GateError("%s 没跑成：%s" % (what, error)) from None
        if result.returncode != 0:
            raise GateError("%s 失败（exit=%d）：\n```\n%s\n```" % (what, result.returncode, tail(result.stdout, 25)))
        return result

    # ---------------------------------------------------------------- ② 临时现场

    def prepare_layout(self):
        self.tmp = tempfile.mkdtemp(prefix="sac-b06a-gate-")
        self.project = os.path.join(self.tmp, "project")
        self.data = os.path.join(self.tmp, "data")
        for name in ("project", "data", "logs", "cache", "state"):
            os.makedirs(os.path.join(self.tmp, name))
        git_env = dict(os.environ)
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"):
            git_env.pop(key, None)
        git = ["git", "-c", "commit.gpgsign=false", "-c", "user.name=sac-b06a-gate",
               "-c", "user.email=sac-b06a-gate@localhost"]
        def git_run(*args):
            result = subprocess.run(git + list(args), cwd=self.project, env=git_env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8",
                                    errors="replace", timeout=60)
            if result.returncode != 0:
                raise GateError("造一次性探针仓库失败（git %s）：%s" % (" ".join(args), tail(result.stdout, 10)))
        git_run("init", "-q")
        git_run("symbolic-ref", "HEAD", "refs/heads/main")
        with open(os.path.join(self.project, "README.md"), "w", encoding="utf-8") as handle:
            handle.write("# sac-b06a 门禁的一次性探针仓库\n\n只用来给任务 worktree 当基点，跑完即删。\n")
        git_run("add", "README.md")
        git_run("commit", "-q", "-m", "chore: sac-b06a 门禁的一次性探针仓库")
        self.service_log_path = os.path.join(self.tmp, "service.log")
        say("临时现场：%s" % self.tmp)

    # ---------------------------------------------------------------- ① 构建（与 start:verified 同口径）

    def build_task_engine(self):
        npm = shutil.which("npm")
        if not self.o["skip_build"]:
            command = [npm, "run", "build:task-engine"]
            if self.o["cpu_lock"]:
                command = ["bash", self.o["cpu_lock"]] + command
            self.run_checked(command, "① 构建 task-engine（npm run build:task-engine）", self.root)
        manifest = os.path.join(self.root, "packages", "task-engine", "scripts", "write-dist-manifest.mjs")
        self.run_checked([self.node, manifest, "--check"], "② task-engine dist 指纹校验", self.root)

    # ---------------------------------------------------------------- ② 起服务

    def start_service(self):
        options = self.o
        taken = {7723, 7724, 7725} | RESERVED_PORTS
        self.port = options["port"] or free_port(taken)
        self.ws_port = options["ws_port"] or free_port(taken | {self.port})
        for name, value in (("HTTP", self.port), ("WS", self.ws_port)):
            if value in RESERVED_PORTS:
                raise GateError("%s 端口 %d 是保留端口（7723 那个实例 / 开发缺省），换一个" % (name, value))
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                try:
                    probe.bind(("127.0.0.1", value))
                except OSError as error:
                    raise GateError("%s 端口 %d 占不上：%s" % (name, value, error)) from None

        env = dict(os.environ)
        stripped, kept = [], []
        for key in list(env):
            if key.startswith(("STRATIX_", "NOCO_")):
                if key in INHERITED_STRATIX_ENV:
                    kept.append(key)
                else:
                    stripped.append(key)
                    del env[key]
        for key in ("DATA_DIR", "PORT", "WS_PORT", "BIND_ADDRESS", "STANDALONE_MODE", "XDG_CACHE_HOME", "XDG_STATE_HOME"):
            if env.pop(key, None) is not None:
                stripped.append(key)
        if options["rehearse"]:
            # 演练：把一切含 openclaw 的目录从服务的 PATH 上摘掉，再把桩目录放到最前 ⇒ 服务只可能解析到桩。
            stub_dir = os.path.join(self.tmp, "rehearse-bin")
            os.makedirs(stub_dir)
            stub = os.path.join(stub_dir, "openclaw")
            with open(stub, "w", encoding="utf-8") as handle:
                handle.write(STUB.replace("@PYTHON@", sys.executable))
            os.chmod(stub, 0o755)
            entries = env.get("PATH", os.defpath).split(os.pathsep)
            env["PATH"] = os.pathsep.join([stub_dir] + [item for item in entries
                                                         if item and not os.access(os.path.join(item, "openclaw"), os.X_OK)])
            if shutil.which("openclaw", path=env["PATH"]) != stub:
                raise GateError("演练环境下服务 PATH 上的 openclaw 不是桩 —— 中止（不许调到真 openclaw）")
        env.update({
            "PORT": str(self.port),
            "WS_PORT": str(self.ws_port),
            "BIND_ADDRESS": "127.0.0.1",
            "STRATIX_DATA_DIR": self.data,
            "DATA_DIR": self.data,
            "STRATIX_LOG_DIR": os.path.join(self.tmp, "logs"),
            "XDG_CACHE_HOME": os.path.join(self.tmp, "cache"),
            "XDG_STATE_HOME": os.path.join(self.tmp, "state"),
            "STANDALONE_MODE": "true",
            "STRATIX_OPENCLAW_EXEC": "1",
            # /health 的 commit 缺省取「进程 cwd 的 git HEAD」；这里 cwd 是一次性仓库 ⇒ 显式告诉它被测提交。
            "STRATIX_GIT_COMMIT": self.head,
        })
        self.fact("服务实例", "http://127.0.0.1:%d（WS %d），数据目录 `%s`（临时）" % (self.port, self.ws_port, self.data))
        self.fact("开关", "`STRATIX_OPENCLAW_EXEC=1`；worker 的 `TMPDIR` = `<数据目录>/tmp`")
        self.fact("传给服务的环境", "不继承：%s；继承（与生产同一份，值不打印）：%s" % (
            "、".join(sorted(stripped)) or "无", "、".join(sorted(kept)) or "无"))

        parent = os.getpid()
        def preexec():
            # 启动器随门禁一起死（PR_SET_PDEATHSIG）：门禁被 SIGKILL 时启动器收到 SIGTERM，tsx 会转发给服务进程。
            try:
                ctypes.CDLL("libc.so.6", use_errno=True).prctl(1, signal.SIGTERM, 0, 0, 0)
            except OSError:
                pass
            if os.getppid() != parent:
                os._exit(1)
        command = [self.node, self.tsx_cli, "--tsconfig", os.path.join(self.root, "tsconfig.json"),
                   os.path.join(self.root, "src", "stratix-gateway", "index.ts")]
        self.launcher_log = open(self.service_log_path, "ab", buffering=0)
        try:
            # cwd = 一次性仓库 ⇒ 它就是派发根（任务 worktree / 分支只落在这个临时仓库里，不碰真实仓库）。
            self.launcher = subprocess.Popen(
                command, cwd=self.project, env=env, stdin=subprocess.DEVNULL,
                stdout=self.launcher_log, stderr=subprocess.STDOUT,
                start_new_session=True, preexec_fn=preexec)
        except OSError as error:
            raise GateError("服务拉不起来：%s" % error) from None
        say("服务已拉起：http://127.0.0.1:%d（启动器 pid %d）" % (self.port, self.launcher.pid))

    def wait_healthy(self):
        self.mcp = Mcp(self.port)
        deadline, health = time.monotonic() + 180, None
        while time.monotonic() < deadline:
            if self.launcher.poll() is not None:
                raise GateError("服务启动器提前退出（exit=%s）：%s\n```\n%s\n```" % (
                    self.launcher.returncode, self.service_log_path, self.log_tail()))
            try:
                health = self.mcp.health()
                break
            except (urllib.error.URLError, OSError, ValueError):
                time.sleep(0.25)
        if health is None:
            raise GateError("服务 180 秒内没就绪：%s\n```\n%s\n```" % (self.service_log_path, self.log_tail()))
        reported = health.get("commit")
        if reported != self.head:
            raise GateError("/health 自报的 commit（%s）与被测提交（%s）不一致 —— 测的不是这份代码" % (reported, self.head))
        fresh = ((health.get("build") or {}).get("taskEngine") or {}).get("fresh")
        if fresh is not True:
            raise GateError("/health 的 build.taskEngine.fresh 不是 true（%r）—— 不带旧 dist 起服务" % fresh)
        self.fact("/health", "commit 与被测提交一致；build.taskEngine.fresh=true")
        say("服务就绪：/health commit=%s，task-engine dist fresh" % reported)

    # ---------------------------------------------------------------- ③ 探针

    def run_probes(self):
        self.mcp.request("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                        "clientInfo": {"name": "sac-b06a-gate", "version": "0"}})
        names = {tool.get("name") for tool in self.mcp.request("tools/list", {}).get("tools", [])}
        missing = REQUIRED_TOOLS - names
        if missing:
            raise GateError("MCP 工具清单里缺：%s" % "、".join(sorted(missing)))
        created = self.mcp.call("stratix_character_create", {
            "name": "B06a 门禁探针", "archetype": "openclaw",
            "persona": "你是真机门禁的探针角色：严格按任务说明原样执行探针命令并照抄输出，不做任何别的事。",
            **({"model": self.o["model"]} if self.o["model"] else {}),
        })
        self.character_id = created.get("character_id") if isinstance(created, dict) else None
        if not self.character_id:
            raise GateError("stratix_character_create 没交回 character_id：%s" % json.dumps(created, ensure_ascii=False)[:800])
        # 探针角色最终绑的模型：显式给了 --model 就是它；没给则以服务交回的角色档案为准（没绑 ⇒ argv 里不该有 --model）。
        resolved_model = created.get("model") if isinstance(created, dict) else None
        self.probe_model = (self.o["model"] or (resolved_model if isinstance(resolved_model, str) and resolved_model else "")
                            or None)
        self.fact("探针角色", "`%s`（绑定的模型：%s）" % (self.character_id, self.probe_model or "未绑定"))
        self.mcp.call("stratix_driver_claim", {"instance": INSTANCE_ID, "driver": DRIVER})
        deadline, entry = time.monotonic() + 90, None
        while True:
            agents = self.mcp.call("stratix_registry", {}).get("agents", [])
            entry = next((item for item in agents if item.get("kind") == "openclaw"), None)
            if entry is not None and entry.get("installed") is True:
                break
            if time.monotonic() > deadline:
                raise GateError("服务 90 秒内没把 openclaw 探测成「已安装」：%s" % json.dumps(entry, ensure_ascii=False))
            time.sleep(0.5)
        self.fact("服务探测到的 openclaw", json.dumps(entry, ensure_ascii=False))
        for label in ("A", "B"):
            self.run_probe(label)

    def run_probe(self, label):
        marker = "SAC-B06A-%s-%s" % (self.run_id, label)
        sleep_seconds = PROBE_A_SLEEP_S if label == "A" else PROBE_B_SLEEP_S
        command = probe_command(marker, sleep_seconds, with_setsid=label == "B")
        # R4 实证：真实 qwen 冷启动叠加工具调用会超过默认 120s，两个探针都在产出前被 provision_timeout 误判；
        # 300s 是 300000ms 的有限受理窗，不是无限等待，也不改 G2、写范围、锁、PID 或任务失败判据。
        assigned = self.mcp.call("stratix_task_assign", {
            "character": self.character_id,
            "prompt": probe_prompt(marker, command),
            "title": "B06a 门禁探针 %s" % label,
            "workspace": {},
            "allowedPaths": ["README.md"],
            "allowEmptyDelivery": True,  # 只读探针允许零交付；写范围与越界审计不变。
            "provisionTimeoutMs": 300000,
            "verificationCommands": ["pwd"],
            "origin": "script",
            "driver": DRIVER,
        })
        task_id = assigned.get("task_id") if isinstance(assigned, dict) else None
        if not task_id:
            raise GateError("stratix_task_assign 没交回 task_id：%s" % json.dumps(assigned, ensure_ascii=False)[:800])
        probe = {"label": label, "marker": marker, "task_id": task_id, "command": command,
                 "sleep_seconds": sleep_seconds, "worktree": None, "chain": None, "labels": None,
                 "shell": None, "by_marker": None, "problems": [], "notes": [], "summary": None,
                 "detached": [], "miss": None,
                 "spawn_at": None, "marked_at": None, "wait": {}, "status": None, "output": "",
                 "measure": None, "cancel": None}
        self.probes[label] = probe
        probe["deadline"] = time.monotonic() + self.o["timeout_s"]
        say("探针 %s：task %s" % (label, task_id))
        probe["worktree"] = self.wait_worktree(task_id)
        self.watch_probe(probe)
        if probe["chain"] is None:
            self.settle_missed_probe(probe)
        elif label == "A":
            self.finish_probe_a(probe)
        else:
            self.cancel_probe(probe)

    def record_terminal(self, probe):
        """把任务的终态与回报原文记下来（报告里要让人看得出为什么没抓到 / 为什么没过）。"""
        try:
            state = self.mcp.call("stratix_task_status", {"task_id": probe["task_id"], "include_output": True})
        except GateError as error:
            probe["miss"] = "%s；读回报也失败：%s" % (probe.get("miss") or "", error)
            return
        if isinstance(state, dict):
            probe["status"] = state.get("status")
            probe["output"] = state.get("output") or ""

    def settle_missed_probe(self, probe):
        """没抓到 worker 的 shell：任务要是还在跑就取消掉（不留它在后台），再记终态与回报原文。"""
        if probe["wait"].get("status") not in TERMINAL:
            try:
                self.mcp.call("stratix_task_cancel", {
                    "task_id": probe["task_id"],
                    "reason": "sac-b06a 真机门禁：没抓到 worker 的探针进程",
                    "driver": DRIVER,
                }, timeout=60)
            except GateError as error:
                probe["miss"] = "%s；取消它时出错：%s" % (probe.get("miss") or "", error)
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if self.task_phase_wait(probe, 1000) in TERMINAL:
                    break
        self.record_terminal(probe)

    def wait_worktree(self, task_id):
        registry = os.path.join(self.data, "task-workspaces", "registry.json")
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            try:
                with open(registry, encoding="utf-8") as handle:
                    tasks = json.load(handle).get("tasks", [])
            except (OSError, ValueError):
                tasks = []
            directory = next((item.get("directory") for item in tasks if item.get("taskId") == task_id), None)
            if directory:
                return directory
            time.sleep(0.1)
        raise GateError("60 秒内任务工作区登记处里没出现 %s" % task_id)

    def task_phase(self, probe):
        """问一次当前相位（不等待）。终态时顺带把结果信封记下来。"""
        try:
            state = self.mcp.call("stratix_task_wait", {"task_id": probe["task_id"], "timeout": 0})
        except GateError as error:
            probe["miss"] = "查相位失败：%s" % error
            return None
        probe["wait"] = state if isinstance(state, dict) else {}
        return probe["wait"].get("status")

    def watch_probe(self, probe):
        """盯着 /proc，直到抓到 worker 的探针进程（shell + sleep，连祖先链一起存下），或任务终态 / 超时。"""
        marker, worktree = probe["marker"], probe["worktree"]
        last_poll = 0.0
        while time.monotonic() < probe["deadline"]:
            procs = snapshot()
            now = time.monotonic()
            if probe["spawn_at"] is None and any(
                    member.ns == self.gate_ns and has_agent_tokens(member, worktree) for member in procs.values()):
                probe["spawn_at"] = now
            found = locate_probe(procs, marker, probe["sleep_seconds"], worktree, self.gate_ns)
            if found is not None:
                chain = walk_up(procs, found["leaf"].pid)
                if len(chain) >= 4:  # sleep、shell、agent、bwrap init 至少四层；再少就是抓在进程生灭的缝上，下一帧再看
                    probe["chain"], probe["shell"] = chain, found["shell"]
                    probe["detached"], probe["by_marker"] = found["detached"], found["by_marker"]
                    probe["marked_at"] = now
                    self.assess(probe)
                    return
            if now - last_poll >= 0.3:
                last_poll = now
                status = self.task_phase(probe)
                if status in TERMINAL:
                    probe["miss"] = "任务到终态（%s）都没抓到 worker 的探针进程（shell + sleep）" % status
                    return
            # bwrap 还没起来之前（模型在想）慢一点扫；起来之后探针 sleep 至少活 10 秒，20 ms 一帧绰绰有余。
            time.sleep(0.05 if probe["spawn_at"] is None else 0.02)
        probe["miss"] = "等了 %d 秒没抓到 worker 的探针进程（shell + sleep）" % int(self.o["timeout_s"])

    def expected_exec_argv(self, prompt, cwd):
        """现场调被测代码的 buildOpenclawExecArgs（单一真相源），不在这里复述拼法。"""
        key = (prompt, cwd)
        if key in self.expected_cache:
            return self.expected_cache[key]
        # 用 require（CommonJS）取：这份 TS 源经 tsx 转成 CJS，ESM 的具名导入认不出它的导出名。
        code = ("const { buildOpenclawExecArgs } = require('./src/app/services/cli-transport/adapters/openclaw.ts');"
                "const [prompt, spawnOptions] = process.argv.slice(1);"
                "process.stdout.write(JSON.stringify(buildOpenclawExecArgs(prompt, JSON.parse(spawnOptions))));")
        spawn = {"cwd": cwd}
        if self.probe_model:
            spawn["model"] = self.probe_model
        output = self.run_checked(
            [self.node, "--import", "tsx", "-e", code, prompt, json.dumps(spawn)],
            "取期望 argv（buildOpenclawExecArgs）", self.root, timeout=120)
        try:
            expected = json.loads(output.stdout)
        except ValueError:
            raise GateError("buildOpenclawExecArgs 没交回 JSON 数组：%s" % clip(output.stdout, 300)) from None
        if not isinstance(expected, list) or not expected:
            raise GateError("buildOpenclawExecArgs 交回的不是非空数组：%s" % clip(output.stdout, 300))
        self.expected_cache[key] = expected
        return expected

    def assess(self, probe, announce=True):
        """给祖先链贴角色、逐条判「在 bwrap 内」。
        结论写回 probe：problems 非空 = 不满足（⇒ 门禁项 ① FAIL）；notes = 如实记录的提示（不影响判定）。"""
        chain, problems, notes = probe["chain"], [], []
        gate_ns, worktree = self.gate_ns, probe["worktree"]
        labels = [LABEL_MIDDLE] * len(chain)
        labels[0] = LABEL_LEAF
        if chain[0].ns == gate_ns:
            problems.append("探针 sleep 与门禁自己同处一个 PID namespace（没进 bwrap）")
        shell_index = next((index for index, member in enumerate(chain)
                            if member.pid == probe["shell"].pid), None)
        if shell_index is None:
            problems.append("标记 shell 不在 sleep 的祖先链上")
        else:
            labels[shell_index] = LABEL_SHELL
        # Stratix 的 bwrap 包裹在链上是**相邻的一串** argv 带 stratix-pid-guard 的进程（bwrap 不改写自己的 cmdline）：
        #   最靠上的那个是宿主 ns 里的监视者（被 spawn 的进程 = 进程组组长）；它的直接子进程是这次 spawn 的 ns init
        #   （bwrap 自己当 PID 1）；init 的直接子进程才是载荷（守卫 shell 是 exec 进去的）。
        # why 取「最靠上」而不是「离 sleep 最近」：后者是 ns init，不是监视者（bwrap 0.13.1 演练实测，
        #   取错的连带后果是 init / 宿主 ns / 进程组 / 启动器四条判断全错，而祖先链本身是对的）。
        first_guard = next((index for index, member in enumerate(chain) if "stratix-pid-guard" in member.argv), None)
        monitor_index = first_guard
        # 只沿**相邻**的一串往上走：监视者再往上（service / 启动器 / 拉起门禁的 shell）即使 argv 里碰巧带这几个字也不算。
        while monitor_index is not None and monitor_index + 1 < len(chain) \
                and "stratix-pid-guard" in chain[monitor_index + 1].argv:
            monitor_index += 1
        if monitor_index is None or monitor_index < 2:
            problems.append("祖先链上没有 Stratix 的 bwrap 包裹（找不到 argv 带 stratix-pid-guard 的监视者）—— "
                            "worker 不在这次 spawn 的 PID namespace 里")
            init_index = None
            payload = None
        else:
            init_index = monitor_index - 1
            payload = chain[init_index - 1]  # bwrap init 的直接子进程 = 这次 spawn 的载荷（守卫 shell 是 exec 进去的，中间不隔别人）
            labels[init_index] = LABEL_INIT
            labels[monitor_index] = LABEL_MONITOR
            probe["task_ns"], probe["init_pid"] = chain[init_index].ns, chain[init_index].pid
            if len(chain[init_index].nspid) != 2 or chain[init_index].nspid[1] != "1":
                problems.append("bwrap 监视者的直接子进程不是这个 ns 的 init（NSpid 第二层不是 1）")
            outside = [member for member in chain[:init_index] if len(member.nspid) < 2]
            if outside:
                problems.append("祖先链在到达 bwrap init 之前就离开了任务 ns（host pid %d，%s 不在子 namespace 里）"
                                % (outside[0].pid, outside[0].name))
            nested = [member for member in chain[:init_index] if len(member.nspid) > 2]
            if nested:
                notes.append("worker 的工具还套了一层自己的 namespace（嵌套在 Stratix 的 ns 里面）：%s" % "、".join(
                    "%s(host pid %d)" % (member.name, member.pid) for member in nested))
        agents = [index for index in range(init_index or 0) if has_agent_tokens(chain[index], worktree)]
        if init_index is not None:
            # OpenClaw 2026.12.1 会把载荷 /proc cmdline 改写成仅 `openclaw`。bwrap init 的直接子进程就是载荷，
            # 结构身份先并入 agents，再判空与后代关系；monitor 尾部 spawn argv / NSpid 等证明仍在下面逐条必查。
            if labels[init_index - 1] == LABEL_MIDDLE:
                labels[init_index - 1] = LABEL_AGENT
            agents = sorted(set(agents) | {init_index - 1})
        if init_index is None:
            pass  # 上面已经记了「没有 Stratix 的 bwrap 包裹」
        elif not agents:
            problems.append("祖先链上没有 openclaw agent exec 进程（找不到 argv 含 `agent exec` + `--cwd <任务 worktree>` 的那一层）")
        elif shell_index is None or shell_index >= agents[0]:
            problems.append("worker 的 shell 不是 openclaw agent exec 的后代")
        for index in agents:
            labels[index] = LABEL_AGENT
        monitor = chain[monitor_index] if monitor_index is not None else None
        if monitor is None:
            pass
        else:
            if monitor.ns != gate_ns:
                problems.append("bwrap 监视者不在宿主 ns")
            if "--unshare-pid" not in monitor.argv or "stratix-pid-guard" not in monitor.argv:
                problems.append("bwrap 监视者的 argv 不是 Stratix 的 PID namespace 包裹（缺 --unshare-pid / stratix-pid-guard）")
            # service 实际 spawn 了什么：bwrap 监视者 argv 的尾部就是它（C 程序，不会改写自己的 cmdline）⇒ 与被测代码的拼法对。
            expected = self.expected_exec_argv(monitor.argv[-1], worktree)
            spawned = monitor.argv[-(len(expected) + 1):]  # [命令名, 期望 argv…]
            if len(monitor.argv) <= len(expected) or spawned[1:] != expected:
                problems.append("service 实际 spawn 的 argv 与 buildOpenclawExecArgs 的拼法不一致")
                notes.append("实际 spawn：`%s`；期望：`%s`" % (clip(" ".join(spawn), 400), clip(" ".join(expected), 400)))
            else:
                notes.append("service 实际 spawn 的 argv 与 buildOpenclawExecArgs 的拼法一致（命令：%s）" % spawned[0])
            if payload is not None:
                if payload.argv and payload.argv[-len(expected):] == expected:
                    notes.append("agent 进程自己的 cmdline 与 spawn 的 argv 一致")
                else:
                    # 不判死：有的 CLI 会改写进程标题。载荷是谁、在哪个 ns 里，由结构（init 的直接子进程）与上面的 spawn argv 证明。
                    notes.append("提示：agent 进程自己的 /proc cmdline 与 spawn 的 argv 不一致（CLI 改写了进程标题，或换了入口）：`%s`"
                                 % clip(" ".join(payload.argv), 200))
                if len(payload.nspid) < 2 or payload.nspid[0] != str(payload.pid) or payload.nspid[-1] == str(payload.pid):
                    problems.append("openclaw agent exec 的 NSpid 不是「宿主 pid / ns 内 pid」两层（不在子 namespace 里）")
            reached = False
            for index in range(monitor_index + 1, len(chain)):
                member = chain[index]
                if member.pid == self.launcher.pid:
                    labels[index] = LABEL_LAUNCHER
                    chain, labels = chain[: index + 1], labels[: index + 1]
                    reached = True
                    break
                labels[index] = LABEL_SERVICE
                if member.pgid != self.launcher.pid:
                    problems.append("service 进程（host pid %d，%s）不在门禁启动器的进程组里" % (member.pid, member.name))
                    break
            if not reached:
                problems.append("bwrap 监视者不是本门禁拉起的服务实例的后代")
        if agents:
            lowest = [index for index in range((shell_index or 0) + 1, agents[0])]  # shell 与最里层 agent exec 之间
            highest = [index for index in range(agents[-1] + 1, (init_index or 0) - 1)] if init_index is not None else []  # 最外层 agent exec 与载荷之间
            middle = sorted(set(lowest) | set(highest))
            if middle:
                notes.append("agent exec 与 worker 的 shell 之间还有 %d 层中间进程：%s（都在任务 ns 里）" % (
                    len(middle), "、".join("%s(host pid %d)" % (chain[index].name, chain[index].pid) for index in middle)))
        if probe.get("by_marker") is False:
            notes.append("标记不在 worker shell 的 argv 里（工具把命令经 stdin / 脚本文件喂给了 shell）：按任务 ns 里的探针 sleep 反查到的")
        probe["chain"], probe["labels"], probe["problems"], probe["notes"] = chain, labels, problems, notes
        parts = []
        for member, label in zip(chain, labels):
            parts.append("%s(%d→%s)" % (SHORT_LABEL[label], member.pid, inner_pid(member)))
        probe["summary"] = " ← ".join(parts)
        if announce:
            say("探针 %s 的祖先链（子 → 父）：%s" % (probe["label"], probe["summary"]))

    def finish_probe_a(self, probe):
        if probe["chain"] is not None:
            while probe["wait"].get("status") not in TERMINAL and time.monotonic() < probe["deadline"]:
                if self.task_phase_wait(probe, 5000) in TERMINAL:
                    break
        status = self.mcp.call("stratix_task_status", {"task_id": probe["task_id"], "include_output": True})
        probe["status"] = status.get("status") if isinstance(status, dict) else None
        probe["output"] = (status.get("output") or "") if isinstance(status, dict) else ""
        # 此刻只有探针 A 跑过 ⇒ 服务日志里所有用量行都是它的。用量行是 runtime 收尾时打的，
        # 可能比任务终态晚一拍 ⇒ 最多再等 5 秒（真没有就是没有，不替它编）。
        deadline = time.monotonic() + 5.0
        while True:
            usage = [{"input": float(m.group(1)), "output": float(m.group(2)), "total": float(m.group(3)),
                      "line": m.group(0)} for m in USAGE_LINE.finditer(self.read_service_log())]
            if usage or time.monotonic() > deadline:
                break
            time.sleep(0.2)
        probe["usage"] = usage
        say("探针 A 终态：%s；用量行 %d 条" % (probe["status"], len(probe["usage"])))

    def task_phase_wait(self, probe, timeout_ms):
        try:
            state = self.mcp.call("stratix_task_wait", {"task_id": probe["task_id"], "timeout": timeout_ms},
                                  timeout=timeout_ms / 1000 + 15)
        except GateError as error:
            probe["miss"] = "等待相位失败：%s" % error
            return None
        probe["wait"] = state if isinstance(state, dict) else {}
        return probe["wait"].get("status")

    def cancel_probe(self, probe):
        if probe["chain"] is None:
            return
        # 让它稳稳处在工具调用里再取消。
        time.sleep(1.0)
        procs = snapshot()
        found = locate_probe(procs, probe["marker"], probe["sleep_seconds"], probe["worktree"], self.gate_ns)
        if found is None:
            probe["miss"] = "取消之前 sleep 就结束了（worker 没有按探针命令 sleep 300）"
            self.settle_missed_probe(probe)
            return
        probe["chain"] = walk_up(procs, found["leaf"].pid)
        probe["shell"] = found["shell"]
        probe["by_marker"] = found["by_marker"]
        self.assess(probe, announce=False)
        probe["detached"] = found["detached"]
        task_ns, marker, worktree = probe["chain"][0].ns, probe["marker"], probe["worktree"]

        def owns(member):
            text = member.raw
            return (member.ns == task_ns or marker.encode() in text
                    or b"--cwd\0" + worktree.encode() + b"\0" in text)

        tracked = [member for member in procs.values() if owns(member)]
        tracked_pids = {member.pid for member in tracked}
        call = {}

        def cancel():
            started = time.monotonic()
            try:
                call["data"] = self.mcp.call("stratix_task_cancel", {
                    "task_id": probe["task_id"],
                    "reason": "sac-b06a 真机门禁：探针 B 跑起来后取消",
                    "driver": DRIVER,
                }, timeout=60)
            except Exception as error:  # noqa: BLE001 —— 线程里只记录，不往外抛
                call["error"] = "%s: %s" % (type(error).__name__, error)
            call["duration_ms"] = round((time.monotonic() - started) * 1000)

        thread = threading.Thread(target=cancel, daemon=True)
        t0 = time.monotonic()
        thread.start()
        measure = {"tracked": len(tracked), "ns_members": sum(1 for m in tracked if m.ns == task_ns),
                   "first_clear_ms": None, "samples": [], "scans": 0, "rebound": 0,
                   "end_live": None, "end_zombie": None, "end_extra": None,
                   "window_s": POST_CANCEL_WINDOW_S, "cap_s": POST_CANCEL_WINDOW_S + 30.0}
        last_counts, last_scan, extra, confirmed = None, 0.0, [], False
        cap = measure["cap_s"]
        while True:
            present = []
            for member in tracked:
                state = proc_state(member.pid)
                if state is not None and state[1] == member.start:
                    present.append(state[0])  # 僵尸（Z）也算「还在」：残留进程数不放过僵尸
            now = time.monotonic()
            # 归属进程头一回全没了 ⇒ 立刻做一次全量扫描确认（顺便接住新冒出来的）；此外每 100 ms 全量扫一次。
            if (not present and not confirmed) or now - last_scan >= 0.1:
                extra = [member for member in snapshot().values()
                         if member.pid not in tracked_pids and owns(member)]
                last_scan = time.monotonic()
                if confirmed:
                    measure["scans"] += 1
                elif not present and not extra:
                    confirmed = True
                    measure["scans"] = 1
            live = sum(1 for state in present if state != "Z") + len(extra)
            zombies = sum(1 for state in present if state == "Z")
            counts = (live, zombies)
            if counts != last_counts:
                if len(measure["samples"]) < 80:
                    measure["samples"].append({"ms": round((time.monotonic() - t0) * 1000), "live": live, "zombie": zombies})
                last_counts = counts
            if measure["first_clear_ms"] is None:
                if not present and not extra:
                    measure["first_clear_ms"] = round((last_scan - t0) * 1000)  # 以确认扫描结束的时刻为准（保守）
            elif live or zombies:
                measure["rebound"] = max(measure["rebound"], live + zombies)
            elapsed = time.monotonic() - t0
            if (measure["first_clear_ms"] is not None and elapsed >= POST_CANCEL_WINDOW_S) or elapsed >= cap:
                break
            time.sleep(0.002)
        thread.join(timeout=75)
        probe["cancel"] = call
        probe["measure"] = measure
        # 收尾读数：窗口结束时还剩什么（逐个点名，写进报告）。
        measure["end_live"] = []
        measure["end_zombie"] = []
        for member in tracked:
            state = proc_state(member.pid)
            if state is not None and state[1] == member.start:
                (measure["end_zombie"] if state[0] == "Z" else measure["end_live"]).append(
                    "%d(%s)" % (member.pid, member.name))
        measure["end_extra"] = ["%d(%s)" % (m.pid, m.name) for m in extra]
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if self.task_phase_wait(probe, 1000) in TERMINAL:
                break
        probe["status"] = probe["wait"].get("status")
        say("探针 B：取消调用 %.0f ms；%.0f ms 清零；终态 %s" % (
            call.get("duration_ms", -1), measure["first_clear_ms"] if measure["first_clear_ms"] is not None else -1,
            probe["status"]))

    # ---------------------------------------------------------------- ④ 判定

    def check_worker_view(self, probe):
        """探针 A 的 worker 回报 vs 宿主实测：NSpid 要等于标记 shell 的 ns 内 pid，pwd 要等于任务 worktree。"""
        reasons, notes = [], []
        output = probe["output"] or ""
        reported = re.search(r"NSpid:[ \t]*(\d+)", output)
        if probe.get("by_marker") is False:
            # 兜底路径上认出来的 shell 未必是命令自己的那一层 ⇒ 回报的 ns 内 pid 落在探针链的 shell / 中间进程里即可。
            inner = {inner_pid(member) for member, role in zip(probe["chain"], probe["labels"])
                     if role in (LABEL_SHELL, LABEL_MIDDLE) and len(member.nspid) >= 2}
        else:
            shell = probe["shell"]
            inner = {inner_pid(shell)} if shell is not None and len(shell.nspid) >= 2 else set()
        if not reported or not inner:
            reasons.append("探针 A 的任务回报里找不到 `NSpid:` 行（worker 没照抄命令输出）")
        elif reported.group(1) not in inner:
            reasons.append("worker 回报的 NSpid（%s）与宿主看到的 ns 内 pid（%s）不一致" % (
                reported.group(1), " / ".join(sorted(inner))))
        else:
            notes.append("worker 回报 `NSpid: %s` = 宿主看到的标记 shell ns 内 pid；宿主 pid 是 %d" % (
                reported.group(1), probe["shell"].pid))
        target = os.path.realpath(probe["worktree"])
        pwd_lines = [line.strip() for line in output.splitlines() if line.strip().startswith("/")]
        if not any(os.path.realpath(line) == target for line in pwd_lines):
            reasons.append("探针 A 的任务回报里没有一行等于任务 worktree（%s）—— pwd 对照失败" % probe["worktree"])
        else:
            notes.append("worker 回报的 pwd = 任务 worktree `%s`" % probe["worktree"])
        return reasons, notes

    def judge(self):
        one, two, three, four = self.items
        a, b = self.probes.get("A"), self.probes.get("B")

        # ① shell 祖先链在 bwrap 内（两条探针都判；探针 A 另加 worker 回报对照）
        reasons, notes = [], []
        for probe in (a, b):
            if probe is None or probe["chain"] is None:
                reasons.append("探针 %s：%s" % (probe["label"] if probe else "?",
                                                (probe or {}).get("miss") or "没派出去 / 没抓到 worker 的 shell"))
                continue
            reasons.extend("探针 %s：%s" % (probe["label"], text) for text in probe["problems"])
            notes.append("探针 %s：%s" % (probe["label"], probe["summary"]))
        if a is not None and a["chain"] is not None:
            worker_reasons, worker_notes = self.check_worker_view(a)
            reasons.extend("探针 A：" + text for text in worker_reasons)
            notes.extend(worker_notes)
        one["status"] = "PASS" if not reasons else "FAIL"
        one["value"] = "；".join(notes if not reasons else reasons) or "—"
        one["detail"] = notes

        # ② killTree 后残留进程数；③ 取消后收干净的时延
        measure = b.get("measure") if b is not None else None
        residue, latency = [], []
        if measure is None:
            text = "探针 B 没走到取消这一步（%s）" % ((b or {}).get("miss") or "没派出去")
            residue.append(text)
            latency.append(text)
        else:
            cancel = b.get("cancel") or {}
            data = cancel.get("data") if isinstance(cancel.get("data"), dict) else {}
            cancel_ok = (not cancel.get("error") and data.get("stopped") is True
                         and data.get("idempotent") is not True and data.get("previous_status") == "running")
            measure["cancel_ok"] = cancel_ok
            final = len(measure["end_live"]) + len(measure["end_zombie"]) + len(measure["end_extra"])
            if measure["first_clear_ms"] is None:
                residue.append("取消后 %.0f 秒内没收干净：还剩 %d 个（%s）" % (
                    measure["cap_s"], final, "、".join(measure["end_live"] + measure["end_zombie"] + measure["end_extra"]) or "无"))
            elif final != 0 or measure["rebound"]:
                residue.append("清零之后又出现残留：窗口结束时剩 %d 个" % final)
            if not b.get("detached"):
                residue.append("探针 B 的 setsid 后代没观察到（worker 没原样执行探针命令）⇒「含 setsid 过的后代」没被覆盖")
            if not cancel_ok:
                residue.append("取消没有按「在跑 → 受控停止」落地：%s" % (
                    cancel.get("error") or json.dumps(cancel.get("data"), ensure_ascii=False)[:600]))
            if measure["first_clear_ms"] is None:
                latency.append("没收干净，谈不上时延")
            elif not cancel_ok:
                latency.append("取消没有按「在跑 → 受控停止」落地")
            elif measure["first_clear_ms"] > self.o["max_cleanup_ms"]:
                latency.append("%.0f ms，超过上限 %.0f ms" % (measure["first_clear_ms"], self.o["max_cleanup_ms"]))
        two["status"] = "PASS" if not residue else "FAIL"
        if not residue:
            two["value"] = "0（取消前归属进程 %d 个：ns 成员 %d 个 + bwrap 监视者；setsid 过的后代 %d 个；清零后 %.0f 秒窗口内全量扫描 %d 次，无反弹）" % (
                measure["tracked"], measure["ns_members"], len(b.get("detached") or []),
                measure["window_s"], measure["scans"])
        else:
            two["value"] = "；".join(residue)
        three["status"] = "PASS" if not latency else "FAIL"
        three["value"] = ("%.0f ms（上限 %.0f ms）" % (measure["first_clear_ms"], self.o["max_cleanup_ms"])
                          if not latency else "；".join(latency))

        # ④ usage 非空（runtime 收尾那行：跑完 / 自报失败 / 非零退出都会打；取消的那轮没有信封 ⇒ 只在探针 A 上采）
        usage = (a or {}).get("usage") or []
        usable = [item for item in usage if item["total"] > 0]
        if usable:
            four["status"] = "PASS"
            four["value"] = usable[-1]["line"].replace("[cli-transport] ", "", 1)
            if a.get("status") != "completed":
                four["value"] += "（探针 A 的终态是 %s，不是 completed）" % a.get("status")
        elif a is None:
            four["status"] = "FAIL"
            four["value"] = "探针 A 没跑（%s）" % ((b or {}).get("miss") or "没派出去")
        elif not usage:
            four["status"] = "FAIL"
            four["value"] = "服务日志里没有 `[cli-transport] openclaw 用量` 行（终态 %s）" % a.get("status")
        else:
            four["status"] = "FAIL"
            four["value"] = "用量行 total 是 0：%s" % usage[-1]["line"]
        four["detail"] = [item["line"] for item in usage]

    # ---------------------------------------------------------------- 收现场

    def teardown(self):
        launcher = self.launcher
        launcher_pid = launcher.pid if launcher is not None else None
        if launcher is not None and launcher.poll() is None:
            try:
                os.killpg(launcher_pid, signal.SIGTERM)
                launcher.wait(timeout=20)
            except subprocess.TimeoutExpired:
                os.killpg(launcher_pid, signal.SIGKILL)
                launcher.wait(timeout=10)
            except ProcessLookupError:
                launcher.wait(timeout=10)
            except Interrupted:
                os.killpg(launcher_pid, signal.SIGKILL)
                launcher.wait(timeout=10)
                raise
        if launcher is not None and launcher.returncode not in (None, 0):
            self.fact("服务退出码", str(launcher.returncode))
        if self.launcher_log is not None:
            self.launcher_log.close()
            self.launcher_log = None
        task_namespaces = {probe["chain"][0].ns for probe in self.probes.values() if probe.get("chain")}
        if launcher_pid is None and self.tmp is None:
            return
        # 门禁自己与它的祖先（拉起门禁的那个 shell 等）永远不碰 —— 它们的 argv 里也可能带着本次临时目录的名字。
        protected = {os.getpid()}
        ancestor = os.getppid()
        while ancestor > 0 and ancestor not in protected:
            protected.add(ancestor)
            try:
                with open("/proc/%d/stat" % ancestor, "rb") as handle:
                    ancestor = int(handle.read().rsplit(b")", 1)[1].split()[1])
            except (OSError, ValueError, IndexError):
                break
        # 兜底清扫：只认「确定是本次门禁拉起来的」进程 —— 启动器进程组、argv 里带本次临时目录 / 标记、或在任务 ns 里。
        def owned(member):
            if member.pid in protected:
                return False
            text = member.raw.decode("utf-8", "replace")
            return (member.pgid == launcher_pid or self.run_id in text
                    or (self.tmp is not None and self.tmp in text) or member.ns in task_namespaces)
        for _ in range(6):
            try:
                leftover = [member for member in snapshot().values() if owned(member)]
            except OSError:
                break
            if not leftover:
                break
            for member in leftover:
                self.cleanup["killed"].append("%d(%s)" % (member.pid, member.name))
                try:
                    os.kill(member.pid, signal.SIGKILL)
                except OSError:
                    pass
            time.sleep(0.5)
        else:
            self.cleanup["leftover"] = ["%d(%s)" % (m.pid, m.name) for m in leftover]
        if self.tmp is not None:
            keep = self.o["keep"] or self.abort_reason is not None or any(
                item["status"] == "FAIL" for item in self.items)
            if keep:
                self.cleanup["kept"] = True
                say("临时现场保留在：%s（服务日志 %s）" % (self.tmp, self.service_log_path))
            else:
                shutil.rmtree(self.tmp, ignore_errors=True)

    # ---------------------------------------------------------------- 落报告

    def chain_evidence(self, probe):
        lines = []
        for member, label in zip(probe["chain"], probe["labels"] or []):
            lines.append("- %s：host pid %d / ns 内 %s / %s / pgid %d / argv `%s`" % (
                label, member.pid, inner_pid(member), member.name, member.pgid,
                clip(" ".join(member.argv), 170)))
        return lines

    def build_markdown(self):
        o = self.o
        lines = []
        if o["rehearse"]:
            lines += ["> ⚠️ **演练报告（--rehearse）**：`openclaw` 是桩，没有任何模型参与。它只说明门禁自身的管线跑得通，"
                      "**不是**真机门禁结果。", ""]
        if self.abort_reason is not None:
            verdict = "**没跑完**（退出码 2）"
        elif all(item["status"] == "PASS" for item in self.items):
            verdict = "**四项全过**（退出码 0）"
        else:
            verdict = "**有未过项**（退出码 1）"
        lines += ["# SAC B06a 真机门禁：openclaw 嵌入式 exec", "",
                  "> 结论：%s ｜ 生成时间 %s ｜ 用时 %.0f 秒" % (
                      verdict, datetime.now().strftime("%Y-%m-%d %H:%M:%S"), time.monotonic() - self.started),
                  "", "| # | 门禁项 | 结果 | 实测值 |", "| --- | --- | --- | --- |"]
        for item in self.items:
            badge = {"PASS": "✅ PASS", "FAIL": "❌ FAIL"}.get(item["status"], "— 未测")
            lines.append("| %d | %s | %s | %s |" % (item["no"], item["name"], badge, item["value"].replace("|", "\\|")))
        lines += ["", "## 现场", ""]
        lines += ["- %s：%s" % (key, value) for key, value in self.facts]
        if self.abort_reason is not None:
            lines += ["", "## 没跑完，卡在", "", self.abort_reason]
        for label in ("A", "B"):
            probe = self.probes.get(label)
            if probe is None:
                continue
            lines += ["", "### 探针 %s（task `%s`，终态 %s）" % (label, probe["task_id"], probe.get("status") or "—"), "",
                      "- 标记：`%s`" % probe["marker"],
                      "- 探针命令：`sh -c '%s'`" % probe["command"],
                      "- 任务 worktree：`%s`" % probe["worktree"]]
            if probe["spawn_at"] is not None and probe["marked_at"] is not None:
                lines.append("- 冷启动（bwrap 起来 → worker 的 shell 出现）：%d ms（仅记录，不判）" % round((probe["marked_at"] - probe["spawn_at"]) * 1000))
            if probe["chain"] is None or probe["labels"] is None:
                lines.append("- 没抓到 worker 的 shell：%s" % probe.get("miss"))
            else:
                lines += ["- 祖先链（宿主视角，子 → 父）：", ""]
                lines += ["    1. " + line[2:] for line in self.chain_evidence(probe)]
                monitor = next((m for m, role in zip(probe["chain"], probe["labels"]) if role == LABEL_MONITOR), None)
                shell = next((m for m, role in zip(probe["chain"], probe["labels"]) if role == LABEL_SHELL), None)
                if monitor is not None and shell is not None:
                    lines.append("- 进程组：worker 的 shell 的 pgid = %d，bwrap 监视者 pid = %d ⇒ %s" % (
                        shell.pgid, monitor.pid,
                        "在 killTree 的进程组内" if shell.pgid == monitor.pid else "不在 killTree 的进程组里（只能靠 ns 收）"))
                for text in probe["notes"]:
                    lines.append("- %s" % text)
                if label == "B":
                    lines.append("- setsid 过的后代：%s" % ("、".join("sleep host pid %d / ns 内 %s / sid %d" % (m.pid, inner_pid(m), m.sid) for m in probe["detached"]) or "没观察到"))
                if probe["problems"]:
                    lines.append("- **不满足**：%s" % "；".join(probe["problems"]))
            measure = probe.get("measure")
            if measure is not None:
                cancel = probe.get("cancel") or {}
                lines += ["- 取消调用：%.0f ms，回执 %s" % (cancel.get("duration_ms", -1), json.dumps(cancel.get("data") if cancel.get("data") is not None else cancel.get("error"), ensure_ascii=False)[:500]),
                          "- 取消前归属进程：%d 个（任务 ns 成员 %d 个 + 宿主侧 bwrap 监视者）" % (measure["tracked"], measure["ns_members"]),
                          "- 首次清零：%s ms" % measure["first_clear_ms"],
                          "- 清零后 %.0f 秒窗口：全量扫描 %d 次，反弹峰值 %d" % (measure["window_s"], measure["scans"], measure["rebound"]),
                          "- 窗口结束时残留：存活 %s、僵尸 %s、新冒出来 %s" % (measure["end_live"] or "无", measure["end_zombie"] or "无", measure["end_extra"] or "无"),
                          "- 计数轨迹（取消后毫秒数: 存活/僵尸）：`%s`" % " ".join("%d:%d/%d" % (s["ms"], s["live"], s["zombie"]) for s in measure["samples"])]
            lines.append("- 任务回报（前 1200 字）：")
            lines += ["", "```", clip(probe["output"] or "（空）", 1200), "```"]
            if label == "A" and probe["chain"] is not None:
                reasons, notes = self.check_worker_view(probe)
                lines.append("- worker 回报对照：%s" % ("；".join(notes) if not reasons else "；".join(reasons)))
        lines += ["", "## 没有覆盖的项（不在 B06a 的四项里，如实列出）", "",
                  "- `--unshare-uts` 下身份和审计是否无异常；模态生成是否同轮返回；provider 经环境配置是否可用（S00 §6.7 清单的其余三条）",
                  "- 超时路径（退出码 2 ⇒ `timeout`）、限流 / 失败信封、`--message-file -`（exec 走位置参数，不用它）",
                  "- 上游 durable exec（systemd user unit，会逃出 PID namespace）：只靠 `tools.deny` 里的 `process` 堵，本门禁没有让 worker 去试",
                  "- 超长合同的 argv 长度上限",
                  "", "## 门禁自己的现场", ""]
        if self.cleanup["kept"]:
            lines.append("- 临时目录保留：`%s`（服务日志 `%s`）" % (self.tmp, self.service_log_path))
        else:
            lines.append("- 临时目录已删除；服务已随门禁退出")
        if self.cleanup["killed"]:
            lines.append("- 兜底清扫补杀：%s" % "、".join(self.cleanup["killed"]))
        if self.cleanup["leftover"]:
            lines.append("- **清扫后仍有残留**：%s" % "、".join(self.cleanup["leftover"]))
        if self.launcher is not None and self.launcher.returncode not in (None, 0):
            lines.append("- 服务退出码：%s（正常收场应为 0 或被 SIGTERM 结束）" % self.launcher.returncode)
        if self.launcher is not None and self.service_log_path is not None:
            log = self.read_service_log()
            key_lines = [clip(row, 400) for row in log.splitlines()
                         if "[cli-transport]" in row or "[task-workspace]" in row or "[task-execution]" in row]
            if key_lines:
                lines += ["", "服务日志关键行：", "", "```"] + key_lines[-30:] + ["```"]
            if self.abort_reason is not None and log:
                lines += ["", "服务日志尾部：", "", "```", tail(log, 40), "```"]
        lines.append("")
        return "\n".join(lines)

    def write_report(self):
        table = ["| # | 门禁项 | 结果 | 实测值 |", "| --- | --- | --- | --- |"]
        for item in self.items:
            badge = {"PASS": "✅ PASS", "FAIL": "❌ FAIL"}.get(item["status"], "— 未测")
            table.append("| %d | %s | %s | %s |" % (item["no"], item["name"], badge, clip(item["value"], 300).replace("|", "\\|")))
        print("\n".join(table), flush=True)
        if self.abort_reason is not None:
            verdict, code = "没跑完（退出码 2）", EXIT_ABORT
        elif all(item["status"] == "PASS" for item in self.items):
            verdict, code = "四项全过（退出码 0）", EXIT_PASS
        else:
            verdict, code = "有未过项（退出码 1）", EXIT_FAIL
        try:
            text = self.build_markdown()
        except Exception:  # noqa: BLE001 —— 报告渲染炸了也不能吞掉结论与退出码：把栈直接当正文落盘
            text = "# SAC B06a 真机门禁：openclaw 嵌入式 exec\n\n> 结论：%s\n\n报告渲染失败（门禁脚本自己的缺陷，请连同下面的栈一起反馈）：\n```\n%s```\n" % (
                verdict, traceback.format_exc())
            say("报告渲染失败 —— 结论与退出码仍然有效，正文里是渲染的调用栈")
        path = self.o["report"]
        try:
            directory = os.path.dirname(os.path.abspath(path))
            os.makedirs(directory, exist_ok=True)
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)
        except OSError as error:
            say("报告写不进去（%s）：%s" % (path, error))
            print(text, flush=True)
            return EXIT_ABORT
        if self.abort_reason is not None:
            say("没跑完：%s" % clip(self.abort_reason, 600))
        if self.cleanup["leftover"]:
            say("注意：清扫后仍有门禁拉起的进程残留：%s" % "、".join(self.cleanup["leftover"]))
        say("结论：%s；报告：%s%s" % (verdict, path, "（演练 · 不是门禁结果）" if self.o["rehearse"] else ""))
        return code


def parse_options(argv):
    options = {"report": None, "port": None, "ws_port": None, "model": None, "timeout_s": 600.0,
               "max_cleanup_ms": 3000.0, "skip_build": False, "keep": False, "rehearse": False,
               "cpu_lock": os.environ.get("SAC_CPU_LOCK") or None}
    index = 0

    def take(name):
        nonlocal index
        if index + 1 >= len(argv) or argv[index + 1].startswith("--"):
            raise GateError("%s 缺少取值（见 --help）" % name)
        index += 1
        return argv[index]

    while index < len(argv):
        arg = argv[index]
        try:
            if arg == "--report":
                options["report"] = take("--report")
            elif arg == "--port":
                options["port"] = int(take("--port"))
            elif arg == "--ws-port":
                options["ws_port"] = int(take("--ws-port"))
            elif arg == "--model":
                options["model"] = take("--model").strip()
            elif arg == "--timeout-s":
                options["timeout_s"] = float(take("--timeout-s"))
            elif arg == "--max-cleanup-ms":
                options["max_cleanup_ms"] = float(take("--max-cleanup-ms"))
            elif arg in ("--skip-build", "--keep", "--rehearse"):
                options[arg[2:].replace("-", "_")] = True
            else:
                raise GateError("不认识的参数 %r（见 --help）" % arg)
        except ValueError:
            raise GateError("%s 的取值不是数字" % arg) from None
        index += 1
    if options["model"] is not None and not options["model"]:
        raise GateError("--model 不能是空白")
    if options["timeout_s"] <= 0 or options["max_cleanup_ms"] <= 0:
        raise GateError("--timeout-s / --max-cleanup-ms 必须大于 0")
    for name in ("port", "ws_port"):
        if options[name] is not None and not 1 <= options[name] <= 65535:
            raise GateError("--%s 必须在 1..65535" % name.replace("_", "-"))
    if options["cpu_lock"] and not os.path.isfile(options["cpu_lock"]):
        raise GateError("SAC_CPU_LOCK 指的文件不存在：%s" % options["cpu_lock"])
    if not options["report"]:
        if options["rehearse"]:
            options["report"] = os.path.join(tempfile.gettempdir(), "sac-b06a-rehearse-report.md")
        else:
            options["report"] = os.path.join(os.environ.get("GATE_ROOT", "."), DEFAULT_REPORT)
    return options


def main(argv):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, on_signal)
    try:
        options = parse_options(argv)
        self_test_locate_probe()
    except GateError as error:
        print("[gate] %s" % error, file=sys.stderr)
        return EXIT_ABORT
    return Gate(options).run()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
PY
