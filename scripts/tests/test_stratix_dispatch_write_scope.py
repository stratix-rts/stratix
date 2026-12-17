#!/usr/bin/env python3
"""钉住「派单合同写范围缺省含被测源码同目录树 __tests__」。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_write_scope.py

覆盖：
  a) 实证回放：allowed=["src/stratix-gateway/service/__tests__", "src/app/services"]
     ⇒ 派生含 "src/app/__tests__"（task_1797038240485_19 被冤杀的形状）；
  b) 显式行为不变：无可派生条目时，合同 allowedPaths 与旧逻辑逐字一致；
  c) 已在 __tests__ 内的条目不二次派生；重复条目去重不膨胀。
  另：显式条目原样保序；派生只进 allowed_paths，forbidden 判定原样不动。
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)


class MockMcpServer:
    """只回两个工具的最小 MCP 桩：driver_claim 与 task_assign。"""

    def __init__(self):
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


def prompt_file(content="修复 schema"):
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


def run_assign(allowed, forbidden=(), server=None):
    """跑一次真实 assign，回报（请求体 allowedPaths/forbiddenPaths, stdout）。"""
    owned = server is None
    server = server or MockMcpServer()
    stdout, stderr = io.StringIO(), io.StringIO()
    spec_file = prompt_file()
    argv = [
        "assign", "--instance", "wsp_1", "--character", "character_kimi",
        "--prompt-file", spec_file, "--driver", "external:test",
        "--verification-command", "npm test",
    ]
    for path in allowed:
        argv += ["--allowed-path", path]
    for path in forbidden:
        argv += ["--forbidden-path", path]
    try:
        with mock.patch.object(dispatch, "discover", return_value=server.url):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = dispatch.main(argv)
        assert code == 0, f"assign 退出码 {code}，stderr={stderr.getvalue()}"
        names = [name for name, _ in server.calls]
        assert "stratix_task_assign" in names, f"没有发出 task_assign：{names}"
        args = server.calls[names.index("stratix_task_assign")][1]
        return args, stdout.getvalue()
    finally:
        if owned:
            server.close()
        os.unlink(spec_file)


# --- a) 实证回放 -----------------------------------------------------------

def test_empirical_replay_derives_sibling_tests_dir():
    """task_1797038240485_19：allowed 里没有 src/app/__tests__ ⇒ 派单时得补上。"""
    entries = ["src/stratix-gateway/service/__tests__", "src/app/services"]
    derived = dispatch.deriveDefaultTestScopePaths(entries)
    assert "src/app/__tests__" in derived, derived

    args, stdout = run_assign(entries)
    assert "src/app/__tests__" in args["allowedPaths"], args["allowedPaths"]
    assert "src/app/__tests__" in stdout, stdout


def test_evidence_replay_shape_matches_dispatch_call():
    """实证回放里交付写的是 src/app/__tests__/xxx.test.ts —— 前缀必须被合同覆盖。"""
    args, _ = run_assign(["src/stratix-gateway/service/__tests__", "src/app/services"])
    changed = "src/app/__tests__/cli-transport-output-events-p0.test.ts"
    assert any(changed == prefix or changed.startswith(prefix + "/")
               for prefix in args["allowedPaths"]), args["allowedPaths"]


# --- 派生规则 ---------------------------------------------------------------

def test_directory_entry_rule():
    assert dispatch.deriveDefaultTestScopePaths(["src/app/services"]) == ["src/app/__tests__"]
    assert dispatch.deriveDefaultTestScopePaths(["src/core/theme"]) == ["src/core/__tests__"]
    assert dispatch.deriveDefaultTestScopePaths(["src/app/services/"]) == ["src/app/__tests__"]


def test_file_entry_rule():
    assert dispatch.deriveDefaultTestScopePaths(
        ["src/app/services/cli-transport.ts"]) == ["src/app/__tests__"]
    assert dispatch.deriveDefaultTestScopePaths(
        ["src/app/services/cli-transport/index.ts"]) == ["src/app/services/__tests__"]


def test_entries_already_in_tests_dir_are_not_derived():
    """c) 已在 __tests__ 内的条目不二次派生。"""
    assert dispatch.deriveDefaultTestScopePaths(["src/app/__tests__"]) == []
    assert dispatch.deriveDefaultTestScopePaths(
        ["src/app/__tests__/foo.test.ts"]) == []
    # 显式已含 src/app/__tests__ 时，派生结果与既有条目去重 ⇒ 不再补第二条。
    assert dispatch.deriveDefaultTestScopePaths(
        ["src/app/__tests__", "src/app/services"]) == []
    args, _ = run_assign(["src/app/__tests__", "src/app/services"])
    assert args["allowedPaths"].count("src/app/__tests__") == 1, args["allowedPaths"]


def test_duplicate_entries_do_not_inflate():
    """c) 重复条目去重不膨胀：多条派生到同一处只留一条。"""
    entries = ["src/app/services", "src/app/services", "src/app/services/cli-transport.ts"]
    derived = dispatch.deriveDefaultTestScopePaths(entries)
    assert derived == ["src/app/__tests__"], derived
    # 派生结果与既有条目去重：显式已含 src/app/__tests__ 时不再补。
    assert dispatch.deriveDefaultTestScopePaths(
        ["src/app/__tests__", "src/app/services"]) == []


def test_illegal_entries_are_not_derived():
    """非法路径不派生（本来就该被 MCP 侧合同校验拒收，脚本不替它编白名单）。"""
    for entry in ["", "   ", "/absolute/path", "src/../outside", "./src", "~/x"]:
        assert dispatch.deriveDefaultTestScopePaths([entry]) == [], entry


def test_explicit_entries_kept_verbatim_and_in_order():
    """显式条目原样保序（既有行为零改动），派生条目追加在后面。

    尾段顺序：派生的 __tests__ 白名单在前，自评目录缺省条目（docs/rubric/**）在最后
    （task_1797477898078_3）。
    """
    explicit = ["src/stratix-gateway/service/__tests__", "src/app/services"]
    args, _ = run_assign(explicit)
    assert args["allowedPaths"][:len(explicit)] == explicit, args["allowedPaths"]
    assert args["allowedPaths"][len(explicit):] == ["src/app/__tests__", "docs/rubric/**"], \
        args["allowedPaths"]


# --- b) 显式行为不变 --------------------------------------------------------

def test_contract_unchanged_when_nothing_derivable():
    """b) 无可派生条目时，合同 allowedPaths 除自评目录缺省条目外与旧逻辑逐字一致。

    自评目录缺省条目（task_1797477898078_3）**不属于 __tests__ 派生**：它是合同面的
    独立缺省 —— 合同没显式列 docs/rubric 时补一条 docs/rubric/**，让 worker 按仓内
    惯例写的自评不被写范围判越界。派生的语义逐字不变（无可派生条目 ⇒ 派生段仍为空）。
    """
    explicit = ["src/stratix-gateway/service/__tests__", "src/core/theme/__tests__/x.test.ts"]
    args, stdout = run_assign(explicit)
    assert args["allowedPaths"] == explicit + ["docs/rubric/**"], args["allowedPaths"]
    assert "allowed_paths (derived): none" in stdout, stdout
    assert "allowed_paths (rubric default): docs/rubric/**" in stdout, stdout


def test_forbidden_paths_are_untouched():
    """只补白名单：forbidden 判定原样（不派生、不改写）。"""
    args, _ = run_assign(["src/app/services"], forbidden=["src/app/services/secret.ts"])
    assert args["forbiddenPaths"] == ["src/app/services/secret.ts"], args["forbiddenPaths"]


def test_stdout_marks_derived_paths():
    """assign 回显里派生条目标注 derived。"""
    _, stdout = run_assign(["src/app/services"])
    assert "allowed_paths (explicit): src/app/services" in stdout, stdout
    assert "allowed_paths (derived): src/app/__tests__" in stdout, stdout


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
