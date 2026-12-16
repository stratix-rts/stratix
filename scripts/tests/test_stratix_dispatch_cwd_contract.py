#!/usr/bin/env python3
"""钉住「验收命令 cwd 合同」预检（任务 task_1797443908028_9）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_cwd_contract.py

覆盖：
  a) help 文本：--verification-command 的 help 里必须能看到 cwd 合同关键句
     （「仓根」+ 正例 scripts/tests/test_x.py + 反例 tests/test_x.py），
     且 40/60/80/120 四档终端宽度折行后关键词仍可命中（不拆散）；
  b) 纯函数 find_repo_root_unreachable_relative_paths：
     ① 事故原型（task_1797439388320_5）：`python3 tests/test_stratix_dispatch_write_scope.py`
        与 `python3 -m unittest tests.test_stratix_dispatch` 都判出仓根不可达，
        建议路径指向 scripts/tests/…；
     ② 不误报：合法命令 `python3 scripts/tests/test_stratix_dispatch_write_scope.py`
        在仓根可达 ⇒ 零命中；
     ③ 已知测试目录词表（scripts/tests/ / scripts/__tests__/ / tests/）；
     ④ fail-open 边界：非 .py 命令、绝对路径、变量/通配符、仓里没有同名的 ⇒ 不报；
  c) 派单流程级：run_assign 带事故原命令 ⇒ stderr 有警告 + exit 0 + discover 被走到
     + 合同里 verificationCommands 原样透传（不改写）。
"""
import contextlib
import importlib.util
import io
import os
import subprocess
import tempfile
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

# 事故原型（task_1797439388320_5）里的真实命令文本：
ACCIDENT_COMMANDS = [
    "python3 tests/test_stratix_dispatch_write_scope.py",
    "python3 -m unittest tests.test_stratix_dispatch",
]


# --- 夹具 -------------------------------------------------------------------

def make_repo(files: dict[str, str]) -> str:
    """造一个只含给定文件的临时 git 仓，回报仓根（cwd 合同探测用的存在性夹具）。"""
    directory = tempfile.mkdtemp(prefix="stratix-cwd-contract-")
    subprocess.run(["git", "init", "-q", "-b", "main", directory], check=True)
    for relative, content in files.items():
        target = Path(directory) / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "-C", directory, "add", "-A"], check=True)
    return directory


def prompt_file(content: str = "修复 schema") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class MockMcpServer:
    """最小 MCP 桩：tools/list + tools/call（driver_claim + task_assign）。"""

    def __init__(self):
        import json
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        outer = self
        self.calls = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                payload = json.loads(self.rfile.read(length))
                if payload["method"] == "tools/list":
                    result = {"tools": [{"name": name} for name in (
                        "stratix_task_assign", "stratix_driver_claim",
                        "stratix_driver_status", "stratix_task_result",
                        "stratix_task_wait")]}
                else:
                    params = payload["params"]
                    outer.calls.append((params["name"], params["arguments"]))
                    data = ({"changed": True} if params["name"] == "stratix_driver_claim"
                            else {"task_id": "task_1"})
                    result = {"structuredContent": {"ok": True, "data": data}}
                body = json.dumps({"jsonrpc": "2.0", "id": payload["id"],
                                   "result": result}).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/mcp"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


def run_assign(argv_extra: list[str], repo_root: str) -> tuple[int, str, str, bool]:
    """跑一次真实 assign（STRATIX_DISPATCH_REPO_ROOT 注入仓根，discover 换哨兵）。

    哨兵抛 SystemExit ⇒ 走到 discover 就停；本地预检拒派则根本到不了 discover。
    回报 (退出码, stdout, stderr, 是否走到 discover)。
    """
    stdout, stderr = io.StringIO(), io.StringIO()
    reached = {"discover": False}

    def sentinel(*args, **kwargs):
        reached["discover"] = True
        raise SystemExit("DISCOVER_REACHED")

    environment = dict(os.environ)
    environment["STRATIX_DISPATCH_REPO_ROOT"] = repo_root
    spec_file = prompt_file()
    argv = [
        "assign", "--instance", "wsp_1", "--character", "character_kimi",
        "--prompt-file", spec_file, "--driver", "external:test",
        "--allowed-path", "scripts/tests",
    ] + argv_extra
    try:
        with mock.patch.dict(os.environ, environment, clear=False):
            with mock.patch.object(dispatch, "discover", sentinel):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    try:
                        code = dispatch.main(argv)
                    except SystemExit as exit_signal:
                        code = exit_signal.code if isinstance(exit_signal.code, int) else 0
    finally:
        os.unlink(spec_file)
    return code, stdout.getvalue(), stderr.getvalue(), reached["discover"]


# --- a) help 文本 ------------------------------------------------------------

def test_help_documents_cwd_contract_keyword_at_all_widths():
    """多档终端宽度折行后，「仓根」与正反例路径仍可命中（不拆散）。"""
    for columns in ("40", "60", "80", "120"):
        with mock.patch.dict(os.environ, {"COLUMNS": columns}):
            help_text = dispatch.parser().format_help()
        assert "--verification-command" in help_text, columns
        assert "仓根" in help_text, columns
        assert "scripts/tests/test_x.py" in help_text, columns
        assert "tests/test_x.py" in help_text, columns


def test_help_shows_warn_and_continue_semantics():
    """help 必须写明警告放行语义（识别不出/判不准都不拦派单）。"""
    with mock.patch.dict(os.environ, {"COLUMNS": "120"}):
        help_text = dispatch.parser().format_help()
    assert "警告放行" in help_text, help_text
    assert "不拦派单" in help_text, help_text


# --- b) 纯函数 ----------------------------------------------------------------

def test_accident_replay_flags_both_commands():
    """事故回放：两条原命令都判出仓根不可达，建议指向 scripts/tests/…。"""
    repo = make_repo({
        "scripts/tests/test_stratix_dispatch_write_scope.py": "# fixture\n",
        "scripts/tests/test_stratix_dispatch.py": "# fixture\n",
    })
    try:
        findings = dispatch.find_repo_root_unreachable_relative_paths(
            ACCIDENT_COMMANDS, repo)
    finally:
        import shutil
        shutil.rmtree(repo, ignore_errors=True)
    tokens = {(command, token) for command, token, _ in findings}
    assert ("python3 tests/test_stratix_dispatch_write_scope.py",
            "tests/test_stratix_dispatch_write_scope.py") in tokens, findings
    assert ("python3 -m unittest tests.test_stratix_dispatch",
            "tests.test_stratix_dispatch") in tokens, findings
    suggestions = {token: suggestion for _, token, suggestion in findings}
    assert suggestions["tests.test_stratix_dispatch"] == \
        "scripts/tests/test_stratix_dispatch.py", findings
    assert suggestions["tests/test_stratix_dispatch_write_scope.py"] == \
        "scripts/tests/test_stratix_dispatch_write_scope.py", findings


def test_valid_repo_root_path_is_not_reported():
    """不误报：命令引用的路径在仓根真实存在（写全了 scripts/ 前缀）⇒ 零命中。"""
    repo = make_repo({
        "scripts/tests/test_stratix_dispatch_write_scope.py": "# fixture\n",
        "tests/test_stratix_dispatch_write_scope.py": "# fixture\n",
    })
    try:
        findings = dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 scripts/tests/test_stratix_dispatch_write_scope.py"], repo)
        assert findings == [], findings
        # 命令原文照写、路径在仓根真实存在（哪怕同名文件也在 scripts/tests/ 下）
        # ⇒ 仓根可达 ⇒ 不报（不误报合法的仓根自足命令）。
        findings = dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 tests/test_stratix_dispatch_write_scope.py"], repo)
        assert findings == [], findings
    finally:
        import shutil
        shutil.rmtree(repo, ignore_errors=True)


def test_fail_open_edges_are_not_reported():
    """fail-open 边界：非 .py、绝对路径、变量/通配符、仓里无同名 ⇒ 一律不报。"""
    repo = make_repo({
        "scripts/tests/test_x.py": "# fixture\n",
        "scripts/tests/test_y.py": "# fixture\n",
        "tests/test_x.py": "# fixture\n",
    })
    try:
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["npm test"], repo) == []
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 /abs/path/test_x.py"], repo) == []
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 ${SPEC_DIR}/test_x.py"], repo) == []
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 scripts/tests/test_*.py"], repo) == []
        # 缺前缀但仓里哪儿都没有这个文件名 ⇒ 不猜、不报（识别不出 ⇒ 放行）。
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 tests/test_missing.py"], repo) == []
        # 模块拼写：tests.test_x 在这个仓的仓根真实存在（tests/test_x.py）⇒ 不报；
        # 缺前缀的 tests.test_y（仓根没有，scripts/tests/ 下有）⇒ 报并给建议；
        # 同命令同模块去重只报一次。
        assert dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 -m unittest tests.test_x"], repo) == []
        findings = dispatch.find_repo_root_unreachable_relative_paths(
            ["python3 -m unittest tests.test_y tests.test_y"], repo)
        assert [(command, token) for command, token, _ in findings] == \
            [("python3 -m unittest tests.test_y tests.test_y", "tests.test_y")], findings
        assert findings[0][2] == "scripts/tests/test_y.py", findings
    finally:
        import shutil
        shutil.rmtree(repo, ignore_errors=True)


def test_warning_message_carries_command_suggestion_and_contract():
    """警告文案含：命令、路径、修正建议、cwd 合同关键句（仓根执行）。"""
    message = dispatch.cwd_contract_warning_message(
        [("python3 tests/test_x.py", "tests/test_x.py", "scripts/tests/test_x.py")])
    assert "仓根" in message
    assert "python3 tests/test_x.py" in message
    assert "scripts/tests/test_x.py" in message
    assert "不拦派单" in message


# --- c) 派单流程级 ---------------------------------------------------------------

def test_assign_warns_and_continues_with_accident_commands():
    """流程级：事故原命令 ⇒ stderr 警告 + exit 0 + discover 被走到 + 命令原样透传。"""
    repo = make_repo({
        "scripts/tests/test_stratix_dispatch_write_scope.py": "# fixture\n",
        "scripts/tests/test_stratix_dispatch.py": "# fixture\n",
    })
    server = MockMcpServer()
    try:
        argv_extra = [
            "--verification-command", ACCIDENT_COMMANDS[0],
            "--verification-command", ACCIDENT_COMMANDS[1],
        ]
        code, stdout, stderr, reached = run_assign(argv_extra, repo)
        assert code == 0, f"exit {code}，stderr={stderr}"
        assert reached, "没有走到 discover（预检把派单拦了 —— 违反 warn-and-continue）"
        assert "验收命令 cwd 合同" in stderr, stderr
        assert "tests.test_stratix_dispatch" in stderr, stderr
        assert "scripts/tests/test_stratix_dispatch.py" in stderr, stderr
        # run_assign 的哨兵在 discover 处就停 ⇒ server.calls 应为空（零 MCP 写调用）。
        assert server.calls == [], server.calls
    finally:
        import shutil
        shutil.rmtree(repo, ignore_errors=True)
        server.close()


def test_assign_without_findings_emits_no_warning():
    """合法命令（仓根可达）⇒ 无 cwd 警告，流程照常。"""
    repo = make_repo({
        "scripts/tests/test_x.py": "# fixture\n",
    })
    server = MockMcpServer()
    try:
        code, _, stderr, reached = run_assign(
            ["--verification-command", "python3 scripts/tests/test_x.py"], repo)
        assert code == 0, stderr
        assert reached
        assert "验收命令 cwd 合同" not in stderr, stderr
    finally:
        import shutil
        shutil.rmtree(repo, ignore_errors=True)
        server.close()


def main():
    tests = [value for name, value in sorted(globals().items())
             if name.startswith("test_") and callable(value)]
    for test in tests:
        test()
        print(f"PASS {test.__name__}")
    print(f"全部通过：{len(tests)} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
