#!/usr/bin/env python3
"""钉住「--character 角色名确定性解析 + id 直传零改动」（mission_1796617749459_64）。

事故（2026-12-13）：按脚本用法示例传 --character kimi 被 unknown_character 拒绝，
实际必须传 character_<id>。修后两段口径：
  1. id 直传优先：character_ 前缀的值视为 id，逐字透传，不查 registry；
  2. 其余值按角色名在 stratix_registry（只读、测试里打桩）精确匹配：
     唯一命中 ⇒ 自动换 id；不存在 / 重名 ⇒ 拒绝派单（exit 非 0，列出候选），
     不做静默猜测，且解析失败发生在 driver_claim 之前 —— 零副作用。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_character.py
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)


class MockMcpServer:
    """最小 MCP 桩：记录每次 tools/call，按预置队列回 structuredContent。"""

    def __init__(self, tool_names):
        outer = self
        self.tool_names = tool_names
        self.responses = {}
        self.calls = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                payload = json.loads(self.rfile.read(length))
                if payload["method"] == "tools/list":
                    result = {"tools": [{"name": name} for name in outer.tool_names]}
                else:
                    params = payload["params"]
                    outer.calls.append((params["name"], params["arguments"]))
                    responses = outer.responses.get(params["name"]) or [{}]
                    structured = responses.pop(0) if len(responses) > 1 else responses[0]
                    result = {"structuredContent": structured}
                body = json.dumps({
                    "jsonrpc": "2.0", "id": payload["id"], "result": result,
                }).encode()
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

    def respond(self, tool, structured):
        self.responses.setdefault(tool, []).append(structured)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def tool_names_of(self, name, *_):
        return [name for name, _ in self.calls]


def registry_payload(characters):
    """stratix_registry 的回执形状（与 src/stratix-gateway/mcp/tools/registry.ts 对齐）。"""
    return {"ok": True, "data": {
        "agents": [], "characters": characters, "units": [],
        "totals": {"agents": 0, "characters": len(characters), "units": 0},
        "active_instance_id": "wsp_sandbox",
    }}


ROSTER = [
    {"id": "character_1796572467106_1", "name": "试锋", "agent_kind": "dsh",
     "model": None, "level": 6, "online": True, "unit_id": "unit_1"},
    {"id": "character_1796572467106_2", "name": "执矩", "agent_kind": "claude-code",
     "model": None, "level": 6, "online": False, "unit_id": "unit_2"},
    {"id": "character_1796572467106_3", "name": "疾锋", "agent_kind": "claude-code",
     "model": "glm-4.6", "level": 5, "online": False, "unit_id": "unit_3"},
]


class CharacterResolutionTest(unittest.TestCase):
    def server(self):
        server = MockMcpServer([
            "stratix_task_assign", "stratix_driver_claim", "stratix_driver_status",
            "stratix_task_result", "stratix_task_wait", "stratix_registry",
        ])
        self.addCleanup(server.close)
        return server

    def prompt_file(self, content="修复 schema"):
        handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
        with handle:
            handle.write(content)
        self.addCleanup(os.unlink, handle.name)
        return handle.name

    def run_main(self, argv, server):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", return_value=server.url):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = dispatch.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def assign_argv(self, character, *extra):
        return [
            "assign", "--instance", "wsp_1", "--character", character,
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            *extra,
        ]

    # ── 唯一名成功 ──────────────────────────────────────────────

    def test_unique_name_resolves_to_id_and_assigns(self):
        server = self.server()
        server.respond("stratix_registry", registry_payload(ROSTER))
        server.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        server.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})

        code, stdout, stderr = self.run_main(
            self.assign_argv("执矩"), server)

        self.assertEqual(code, 0)
        names = [name for name, _ in server.calls]
        # registry 只读先行，claim / assign 在后。
        self.assertEqual(names, [
            "stratix_registry", "stratix_driver_claim", "stratix_task_assign",
        ])
        _, assign_args = server.calls[2]
        self.assertEqual(assign_args["character"], "character_1796572467106_2")
        # 换算过程回显在 stderr（stdout 仍是 assign 回执与合同回显）。
        self.assertIn("解析为 id: character_1796572467106_2", stderr)
        self.assertIn("allowed_paths (explicit)", stdout)

    def test_unique_name_resolution_changes_nothing_else_in_request_body(self):
        with_name = self.server()
        for _ in range(2):
            with_name.respond("stratix_registry", registry_payload(ROSTER))
        with_name.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        with_name.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})
        code, _, _ = self.run_main(self.assign_argv("执矩"), with_name)
        self.assertEqual(code, 0)

        with_id = self.server()
        with_id.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        with_id.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})
        code, _, _ = self.run_main(
            self.assign_argv("character_1796572467106_2"), with_id)
        self.assertEqual(code, 0)

        name_args = dict(with_name.calls[2][1])
        id_args = dict(with_id.calls[1][1])
        # 除 character 键外逐字一致：名字解析只是换 id，不动合同其余部分。
        self.assertEqual(name_args.pop("character"), "character_1796572467106_2")
        # id 直传路径上请求体带 character 键；名字路径换算后的请求体应与之同形。
        self.assertEqual(name_args, {k: v for k, v in id_args.items() if k != "character"})

    def test_name_match_is_exact_and_trimmed(self):
        server = self.server()
        server.respond("stratix_registry", registry_payload(ROSTER))
        server.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        server.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})

        # 「执」是「执矩」的前缀但不是全等 —— 不做模糊匹配，必须报不存在。
        code, _, stderr = self.run_main(self.assign_argv("  执矩  "), server)
        self.assertEqual(code, 0)
        _, assign_args = server.calls[2]
        self.assertEqual(assign_args["character"], "character_1796572467106_2")

        server2 = self.server()
        server2.respond("stratix_registry", registry_payload(ROSTER))
        code, _, stderr = self.run_main(self.assign_argv("执"), server2)
        self.assertEqual(code, 1)
        self.assertIn("不在 stratix_registry 名册里", stderr)
        # 失败在 driver_claim 之前：只调了 registry 这一件只读工具。
        self.assertEqual([name for name, _ in server2.calls], ["stratix_registry"])

    # ── 不存在名报错 ───────────────────────────────────────────

    def test_unknown_name_fails_before_claim_with_zero_side_effects(self):
        server = self.server()
        server.respond("stratix_registry", registry_payload(ROSTER))

        code, stdout, stderr = self.run_main(self.assign_argv("kimi"), server)

        self.assertEqual(code, 1)
        self.assertIn("--character 解析失败，未派单", stderr)
        self.assertIn("kimi", stderr)
        self.assertIn("试锋", stderr)  # 名册点名，方便换 id 直传
        # 零副作用：不 driver_claim、不建单不派活；只调了只读 registry。
        self.assertEqual([name for name, _ in server.calls], ["stratix_registry"])
        self.assertEqual(stdout, "")

    def test_registry_failure_fails_honestly_without_assign(self):
        server = self.server()
        server.respond("stratix_registry", {
            "ok": False, "error": {"code": "internal_error", "message": "名册读不出来"},
        })

        code, stdout, stderr = self.run_main(self.assign_argv("执矩"), server)

        self.assertEqual(code, 1)
        self.assertIn("--character 解析失败，未派单", stderr)
        self.assertIn("internal_error", stderr)
        self.assertIn("名册读不出来", stderr)
        self.assertEqual([name for name, _ in server.calls], ["stratix_registry"])
        self.assertEqual(stdout, "")

    def test_registry_without_characters_fails_without_guessing(self):
        server = self.server()
        server.respond("stratix_registry", {"ok": True, "data": {"agents": [], "units": []}})

        code, stdout, stderr = self.run_main(self.assign_argv("执矩"), server)

        self.assertEqual(code, 1)
        self.assertIn("没有 characters 名册", stderr)
        self.assertEqual([name for name, _ in server.calls], ["stratix_registry"])

    # ── 重名报错列候选 ─────────────────────────────────────────

    def test_ambiguous_name_lists_all_candidates_and_fails(self):
        twins = [
            {"id": "character_100", "name": "疾锋", "agent_kind": "claude-code"},
            {"id": "character_200", "name": "疾锋", "agent_kind": "claude-code"},
            {"id": "character_300", "name": "执矩", "agent_kind": "claude-code"},
        ]
        server = self.server()
        server.respond("stratix_registry", registry_payload(twins))

        code, stdout, stderr = self.run_main(self.assign_argv("疾锋"), server)

        self.assertEqual(code, 1)
        self.assertIn("2 个同名角色", stderr)
        self.assertIn("character_100（疾锋）", stderr)
        self.assertIn("character_200（疾锋）", stderr)
        self.assertNotIn("character_300", stderr)
        # 零副作用：不 driver_claim、不建单不派活。
        self.assertEqual([name for name, _ in server.calls], ["stratix_registry"])
        self.assertEqual(stdout, "")

    # ── id 直传逐字不变 ────────────────────────────────────────

    def test_character_id_passthrough_never_queries_registry(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        server.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})

        code, _, stderr = self.run_main(
            self.assign_argv("character_kimi"), server)

        self.assertEqual(code, 0)
        names = [name for name, _ in server.calls]
        # id 直传零查询：registry 不在调用序列里。
        self.assertEqual(names, ["stratix_driver_claim", "stratix_task_assign"])
        _, assign_args = server.calls[1]
        self.assertEqual(assign_args["character"], "character_kimi")
        self.assertNotIn("解析为 id", stderr)

    def test_character_id_shape_tolerates_surrounding_whitespace(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"ok": True, "data": {"changed": True}})
        server.respond("stratix_task_assign", {"ok": True, "data": {"task_id": "task_1"}})

        code, _, _ = self.run_main(
            self.assign_argv("  character_kimi  "), server)

        self.assertEqual(code, 0)
        _, assign_args = server.calls[1]
        # 直传口径：strip 后逐字透传（与 argparse 其它参数同一 trim 口径）。
        self.assertEqual(assign_args["character"], "character_kimi")

    def test_bare_prefix_is_not_treated_as_id(self):
        server = self.server()
        server.respond("stratix_registry", registry_payload(ROSTER))

        # 恰好只有前缀本身没有尾段 —— 不是合法 id 形态，按名字走解析（必然报不存在）。
        code, _, stderr = self.run_main(self.assign_argv(dispatch.CHARACTER_ID_PREFIX), server)

        self.assertEqual(code, 1)
        self.assertIn("解析失败", stderr)
        self.assertEqual([name for name, _ in server.calls], ["stratix_registry"])

    # ── 帮助示例可执行 ─────────────────────────────────────────

    def test_help_example_uses_character_id_placeholder(self):
        # 多种终端宽度下都要能看到（help 文本会按宽度折行，逐条断言前拼整段）。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("character_<id>", help_text)
                self.assertIn("stratix_registry", help_text)

    def test_module_docstring_no_longer_shows_bare_name_example(self):
        self.assertNotIn("--character kimi", dispatch.__doc__)
        self.assertIn("--character character_<id>", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
