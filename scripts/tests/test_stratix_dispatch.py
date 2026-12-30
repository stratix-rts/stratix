import contextlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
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
                    name = params["name"]
                    outer.calls.append((name, params["arguments"]))
                    responses = outer.responses.get(name) or [{}]
                    structured = responses.pop(0) if len(responses) > 1 else responses[0]
                    result = {"structuredContent": structured}
                body = json.dumps({
                    "jsonrpc": "2.0",
                    "id": payload["id"],
                    "result": result,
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

    def respond(self, tool, data=None, structured=None):
        if structured is None:
            structured = {"ok": True, "data": data}
        self.responses.setdefault(tool, []).append(structured)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


class DispatchTest(unittest.TestCase):
    def server(self, tool_names=None):
        server = MockMcpServer(tool_names or [
            "stratix_task_assign",
            "stratix_driver_claim",
            "stratix_driver_status",
            "stratix_task_result",
            "stratix_task_wait",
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

    def test_assign_uses_new_schema_and_preserves_idempotency_key(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(), "--idempotency-key", "stable-key",
            "--base-ref", "origin/master", "--branch", "feature/task-1",
            "--no-retain", "--origin", "agent", "--driver", "external:test",
            "--allowed-path", "src/app", "--allowed-path", "scripts/tool.py",
            "--forbidden-path", "src/app/secret.ts", "--forbidden-path", "scripts/old.py",
            "--verification-command", "npm test", "--verification-command", "npm run typecheck",
            "--timeout-ms", "1800000",
        ], server)

        self.assertEqual(code, 0)
        self.assertEqual(server.calls[0], (
            "stratix_driver_claim", {"instance": "wsp_1", "driver": "external:test"},
        ))
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        self.assertEqual(args, {
            "character": "character_kimi",
            "prompt": "修复 schema",
            "workspace": {
                "base_ref": "origin/master",
                "retain": False,
                "branch": "feature/task-1",
            },
            "origin": "agent",
            "driver": "external:test",
            # 显式条目原样保留，后面追加派生的「同目录树 __tests__」缺省白名单
            # （src/app → src/__tests__；scripts/tool.py 的 parent 是 scripts → __tests__），
            # 最后追加自评目录缺省条目 docs/rubric/**（task_1797477898078_3：
            # 合同面缺省放行 worker 的自评目录，forbidden 压住时该条不出现）。
            "allowedPaths": [
                "src/app", "scripts/tool.py", "src/__tests__", "__tests__", "docs/rubric/**",
            ],
            "forbiddenPaths": ["src/app/secret.ts", "scripts/old.py"],
            # jest 削峰（task_1798589255167_17）：npm test 词形未带 --max-workers ⇒ 发 MCP 前注入。
            "verificationCommands": ["npm test -- --max-workers=2", "npm run typecheck"],
            "timeout_ms": 1800000,
            "idempotencyKey": "stable-key",
        })
        self.assertNotIn("instanceId", args)
        self.assertNotIn("characterId", args)
        self.assertNotIn("worktreePath", args)

    def test_assign_extra_rw_paths_repeatable_in_order(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            "--extra-rw-path", "/home/user/Work/stratix-world",
            "--extra-rw-path", "/home/user/Work/lpc-assets",
        ], server)

        self.assertEqual(code, 0)
        _, args = server.calls[1]
        # 按序进 workspace.extra_rw_paths（append 顺序即 argv 顺序）；同单未给
        # --branch / --no-retain ⇒ 那两个键照旧不出现，workspace 只有 base_ref 与新键。
        self.assertEqual(args["workspace"], {
            "base_ref": "origin/master",
            "extra_rw_paths": [
                "/home/user/Work/stratix-world",
                "/home/user/Work/lpc-assets",
            ],
        })

    def test_assign_without_extra_rw_path_omits_request_key(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
        ], server)

        self.assertEqual(code, 0)
        _, args = server.calls[1]
        # 不传 ⇒ 请求体不出现 extra_rw_paths 键（workspace 内外都不出现 —— 零回归）。
        self.assertNotIn("extra_rw_paths", args["workspace"])
        self.assertNotIn("extra_rw_paths", args)

    def test_extra_rw_path_is_assign_only(self):
        server = self.server(["stratix_driver_status"])

        with self.assertRaises(SystemExit) as caught:
            self.run_main(["status", "--extra-rw-path", "/home/user/Work/stratix-world"],
                          server)

        # ap.error 的退出码是 2，且发生在 discover 之前（零副作用，不触网）。
        self.assertEqual(caught.exception.code, 2)
        self.assertEqual(server.calls, [])

    def test_claim_failure_stops_before_assign(self):
        server = self.server()
        server.respond("stratix_driver_claim", structured={
            "ok": False, "error": {"code": "invalid_arguments", "message": "claim denied"},
        })

        code, _, stderr = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
        ], server)

        self.assertEqual(code, 1)
        self.assertIn("driver_claim 失败，未继续派单", stderr)
        self.assertEqual([name for name, _ in server.calls], ["stratix_driver_claim"])

    def test_wait_loops_to_terminal_then_fetches_result(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {
            "task_id": "task_1",
            "workspace": {"worktree_path": "/native/task-1"},
        })
        server.respond("stratix_task_wait", {"task_id": "task_1", "status": "running", "timed_out": True})
        server.respond("stratix_task_wait", {"task_id": "task_1", "status": "completed", "timed_out": False})
        server.respond("stratix_task_result", {"task_id": "task_1", "status": "completed", "summary": "done"})

        code, stdout, _ = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(), "--wait",
            "--allowed-path", "src/app", "--verification-command", "npm test",
        ], server)

        self.assertEqual(code, 0)
        self.assertEqual([name for name, _ in server.calls], [
            "stratix_driver_claim", "stratix_task_assign", "stratix_task_wait",
            "stratix_task_wait", "stratix_task_result",
        ])
        for name, args in server.calls[2:4]:
            self.assertEqual(name, "stratix_task_wait")
            self.assertEqual(args["task_id"], "task_1")
            self.assertLessEqual(args["timeout"], 60000)
        self.assertEqual(server.calls[4], ("stratix_task_result", {"task_id": "task_1"}))
        self.assertIn("worktree: /native/task-1", stdout)
        self.assertIn('"summary": "done"', stdout)

    def test_result_uses_task_id_and_unwraps_data(self):
        server = self.server()
        result = {
            "task_id": "task_9",
            "status": "completed",
            "workspace": {"path": "/native/task-9"},
        }
        server.respond("stratix_task_result", result)

        code, stdout, _ = self.run_main(["result", "--task-id", "task_9"], server)

        self.assertEqual(code, 0)
        self.assertEqual(server.calls, [("stratix_task_result", {"task_id": "task_9"})])
        self.assertEqual(json.loads(stdout), result)
        self.assertEqual(dispatch.worktree_path_of(result), "/native/task-9")

    def test_result_without_wait_never_calls_wait(self):
        server = self.server()
        server.respond("stratix_task_result", {"task_id": "task_9", "status": "running"})

        code, stdout, _ = self.run_main(["result", "--task-id", "task_9"], server)

        self.assertEqual(code, 0)
        self.assertEqual([name for name, _ in server.calls], ["stratix_task_result"])
        self.assertEqual(json.loads(stdout), {"task_id": "task_9", "status": "running"})

    def test_result_wait_loops_to_terminal_then_fetches_result(self):
        server = self.server()
        server.respond("stratix_task_wait", {"task_id": "task_1", "status": "running", "timed_out": True})
        server.respond("stratix_task_wait", {"task_id": "task_1", "status": "completed", "timed_out": False})
        server.respond("stratix_task_result", {
            "task_id": "task_1", "status": "completed", "summary": "done",
        })

        code, stdout, _ = self.run_main([
            "result", "--task-id", "task_1", "--wait",
        ], server)

        self.assertEqual(code, 0)
        self.assertEqual([name for name, _ in server.calls], [
            "stratix_task_wait", "stratix_task_wait", "stratix_task_result",
        ])
        for name, args in server.calls[:2]:
            self.assertEqual(name, "stratix_task_wait")
            self.assertEqual(args["task_id"], "task_1")
            self.assertLessEqual(args["timeout"], 60000)
        self.assertEqual(server.calls[2], ("stratix_task_result", {"task_id": "task_1"}))
        self.assertEqual(json.loads(stdout), {
            "task_id": "task_1", "status": "completed", "summary": "done",
        })

    def test_result_wait_total_timeout_reports_timed_out_without_faking_completed(self):
        server = self.server()
        server.respond("stratix_task_wait", {
            "task_id": "task_1", "status": "running", "timed_out": True,
        })

        code, stdout, stderr = self.run_main([
            "result", "--task-id", "task_1", "--wait", "--wait-timeout", "0.3",
        ], server)

        self.assertNotEqual(code, 0)
        payload = json.loads(stdout)
        self.assertIs(payload["timed_out"], True)
        self.assertEqual(payload["taskId"], "task_1")
        self.assertIn("error", payload)
        self.assertNotIn("completed", stdout)
        self.assertNotIn("completed", stderr)
        self.assertIn("等待超时", stderr)
        names = [name for name, _ in server.calls]
        self.assertIn("stratix_task_wait", names)
        self.assertNotIn("stratix_task_result", names)

    def test_result_wait_terminal_failure_keeps_real_result_and_fails(self):
        for terminal, key in (("failed", "failure_reason"), ("cancelled", "reason")):
            with self.subTest(status=terminal):
                server = self.server()
                server.respond("stratix_task_wait", {
                    "task_id": "task_1", "status": terminal, "timed_out": False,
                })
                server.respond("stratix_task_result", {
                    "task_id": "task_1", "status": terminal, key: "真实原因",
                })

                code, stdout, stderr = self.run_main([
                    "result", "--task-id", "task_1", "--wait",
                ], server)

                self.assertNotEqual(code, 0)
                self.assertEqual([name for name, _ in server.calls], [
                    "stratix_task_wait", "stratix_task_result",
                ])
                payload = json.loads(stdout)
                self.assertEqual(payload["status"], terminal)
                self.assertEqual(payload[key], "真实原因")
                self.assertIn(terminal, stderr)

    def test_result_missing_task_fails_without_fake_result(self):
        server = self.server()
        server.respond("stratix_task_result", structured={
            "ok": False,
            "error": {"code": "not_found", "message": "任务不存在"},
        })

        code, stdout, stderr = self.run_main([
            "result", "--task-id", "task_missing",
        ], server)

        self.assertNotEqual(code, 0)
        self.assertEqual(stdout, "")
        self.assertIn("结果失败", stderr)
        self.assertIn("not_found", stderr)
        self.assertNotIn("completed", stderr)

    def test_result_wait_missing_task_fails_honestly(self):
        server = self.server()
        server.respond("stratix_task_wait", structured={
            "ok": False,
            "error": {"code": "not_found", "message": "任务不存在"},
        })

        code, stdout, stderr = self.run_main([
            "result", "--task-id", "task_missing", "--wait",
        ], server)

        self.assertNotEqual(code, 0)
        self.assertEqual(stdout, "")
        self.assertIn("等待任务 task_missing 失败", stderr)
        self.assertIn("not_found", stderr)

    def test_status_accepts_empty_data(self):
        server = self.server()
        server.respond("stratix_driver_status", [])

        code, stdout, _ = self.run_main(["status"], server)

        self.assertEqual(code, 0)
        self.assertEqual(server.calls, [("stratix_driver_status", {})])
        self.assertTrue(stdout.rstrip().endswith("[]"))

    def test_discover_prefers_new_tools_over_older_service(self):
        old = self.server(["stratix_task_assign"])
        new = self.server()

        with mock.patch.object(dispatch, "candidates", return_value=[old.url, new.url]):
            self.assertEqual(dispatch.discover(), new.url)

    def test_candidates_expand_environment_and_include_autopilot_port(self):
        with mock.patch.dict(os.environ, {"STRATIX_MCP_URL": "http://first/mcp"}):
            first = dispatch.candidates()
            self.assertEqual(first[0], "http://first/mcp")
            self.assertIn("http://127.0.0.1:7724/mcp", first)
            os.environ["STRATIX_MCP_URL"] = "http://second/mcp"
            self.assertEqual(dispatch.candidates()[0], "http://second/mcp")

    def test_worktree_option_is_rejected(self):
        with self.assertRaises(SystemExit) as raised:
            dispatch.parser().parse_args([
                "assign", "--instance", "wsp_1", "--character", "character_kimi",
                "--prompt-file", "spec.md", "--worktree", "/old/path",
            ])
        self.assertEqual(raised.exception.code, 2)

    # ── task_227：assign 透传 idle_timeout_ms / max_output_events ──

    def assign_argv(self, *extra):
        return [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            *extra,
        ]

    def test_assign_passes_custom_budget_values_verbatim(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {
            "task_id": "task_1",
            "idle_timeout_ms": 90000,
            "max_output_events": 500,
        })

        code, stdout, _ = self.run_main(self.assign_argv(
            "--idle-timeout-ms", "90000", "--max-output-events", "500",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        self.assertEqual(args["idle_timeout_ms"], 90000)
        self.assertEqual(args["max_output_events"], 500)
        # 回执完整打印，实际生效值可读。
        self.assertIn('"idle_timeout_ms": 90000', stdout)
        self.assertIn('"max_output_events": 500', stdout)
        self.assertIn("idle_timeout_ms: 90000", stdout)
        self.assertIn("max_output_events: 500", stdout)

    def test_assign_passes_zero_verbatim_without_expanding_in_script(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {
            "task_id": "task_1",
            "idle_timeout_ms": 180000,
            "max_output_events": 10000,
        })

        code, _, _ = self.run_main(self.assign_argv(
            "--idle-timeout-ms", "0", "--max-output-events", "0",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 脚本不自行把 0 展开成默认：原样透传 0，由 MCP 权威展开。
        self.assertEqual(args["idle_timeout_ms"], 0)
        self.assertEqual(args["max_output_events"], 0)

    def test_assign_omits_budget_keys_by_default(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {
            "task_id": "task_1", "idle_timeout_ms": None, "max_output_events": None,
        })

        code, _, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省不发送 → 保持公开默认 idle_timeout_ms=null / max_output_events=null。
        self.assertNotIn("idle_timeout_ms", args)
        self.assertNotIn("max_output_events", args)

    def test_invalid_budget_values_exit_before_any_mcp_call(self):
        cases = [
            ("--idle-timeout-ms", "-1"),
            ("--max-output-events", "-5"),
            ("--idle-timeout-ms", "3600001"),
            ("--max-output-events", "1000001"),
            ("--idle-timeout-ms", "abc"),
            ("--max-output-events", "1.5"),
            ("--idle-timeout-ms", "1_0"),
        ]
        for flag, value in cases:
            with self.subTest(flag=flag, value=value):
                server = self.server()
                discover = mock.Mock(return_value=server.url)
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", discover):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main(self.assign_argv(flag, value))
                self.assertEqual(raised.exception.code, 2)
                # 零副作用：既没 discover，也没 driver_claim / assign。
                discover.assert_not_called()
                self.assertEqual(server.calls, [])
                self.assertEqual(stdout.getvalue(), "")

    def test_budget_flags_are_rejected_for_non_assign_commands(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args, "--idle-timeout-ms", "1000"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_budget_help_documents_semantics_caps_and_zero_expansion(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--idle-timeout-ms", help_text)
        self.assertIn("--max-output-events", help_text)
        self.assertIn("3600000", help_text)
        self.assertIn("1000000", help_text)
        self.assertIn("900000", help_text)
        self.assertNotIn("180000ms", help_text)  # 旧推荐档已上调（task_1798219418614_44 R2）
        self.assertIn("缺省不发送", help_text)

    # ── task_1798591680085_7：assign 透传 provision_timeout_ms（受理段快速失败窗口）──

    def test_assign_passes_provision_timeout_verbatim_and_echoes(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {
            "task_id": "task_prov_1",
            "provision_timeout_ms": 300000,
        })

        code, stdout, _ = self.run_main(self.assign_argv(
            "--provision-timeout-ms", "300000",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 原样透传（snake_case 键，与 idle 同款）。
        self.assertEqual(args["provision_timeout_ms"], 300000)
        # 回显循环把实际生效值打到 stdout。
        self.assertIn("provision_timeout_ms: 300000", stdout)

    def test_assign_omits_provision_timeout_by_default(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_prov_2"})

        code, _, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省不发送 → 请求体不出现 provision_timeout_ms 键（运行时按缺省 120000ms 判）。
        self.assertNotIn("provision_timeout_ms", args)

    def test_invalid_provision_timeout_values_exit_before_any_mcp_call(self):
        cases = [
            ("0", "0 无意义"),
            ("-1", None),
            ("3600001", None),
            ("abc", None),
        ]
        for value, _needle in cases:
            with self.subTest(value=value):
                server = self.server()
                discover = mock.Mock(return_value=server.url)
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", discover):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main(self.assign_argv("--provision-timeout-ms", value))
                self.assertEqual(raised.exception.code, 2)
                # 零副作用：既没 discover，也没 driver_claim / assign。
                discover.assert_not_called()
                self.assertEqual(server.calls, [])
                self.assertEqual(stdout.getvalue(), "")

    def test_provision_timeout_flag_is_rejected_for_non_assign_commands(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args, "--provision-timeout-ms", "300000"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_provision_timeout_help_documents_window_semantics(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--provision-timeout-ms", help_text)
        self.assertIn("受理段", help_text)
        self.assertIn("首个非 accepted", help_text)

    # ── task_1797616350988_28：assign 超时缺省带足（缺省发送 timeout_ms=1800000）──

    def test_assign_sends_default_timeout_1800000_when_flag_omitted(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1", "timeout_ms": 1800000})

        code, stdout, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省**发送** 1800000（不再「缺省不发送」让 MCP 侧 600000 生效 ——
        # task_1797614876281_11 跑满 600s 被 SIGTERM 误杀的同一坑）。
        self.assertEqual(args["timeout_ms"], 1_800_000)
        # 回执完整打印，实际生效值可读。
        self.assertIn('"timeout_ms": 1800000', stdout)

    def test_assign_passes_explicit_timeout_ms_verbatim(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1", "timeout_ms": 600000})

        code, _, _ = self.run_main(self.assign_argv("--timeout-ms", "600000"), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 显式值原样透传（用户值赢）：600000 本身也不被缺省值吞掉。
        self.assertEqual(args["timeout_ms"], 600_000)

    def test_timeout_help_documents_default_and_why(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--timeout-ms", help_text)
        # help 同步说明「缺省发送 1800000」与「为何缺省 1800000」。
        self.assertIn("缺省发送 1800000", help_text)
        self.assertIn("超时误杀", help_text)
        self.assertIn("600000", help_text)

    # ── task_269：assign 透传 title（目标标题）──

    def test_assign_passes_trimmed_title_verbatim(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1", "title": "熔断可观测口"})

        code, stdout, _ = self.run_main(self.assign_argv(
            "--title", "  熔断可观测口  ",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        self.assertEqual(args["title"], "熔断可观测口")
        # 摘要行回显回执里的标题。
        self.assertIn("title: 熔断可观测口", stdout)

    def test_assign_title_changes_nothing_else_in_the_request_body(self):
        with_title = self.server()
        with_title.respond("stratix_driver_claim", {"changed": True})
        with_title.respond("stratix_task_assign", {"task_id": "task_1", "title": "熔断可观测口"})
        code, _, _ = self.run_main(self.assign_argv("--title", "熔断可观测口"), with_title)
        self.assertEqual(code, 0)

        without_title = self.server()
        without_title.respond("stratix_driver_claim", {"changed": True})
        without_title.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_title)
        self.assertEqual(code, 0)

        titled_args = dict(with_title.calls[1][1])
        plain_args = dict(without_title.calls[1][1])
        self.assertEqual(titled_args.pop("title"), "熔断可观测口")
        # 其余键逐字一致（不多不少）。
        self.assertEqual(titled_args, plain_args)

    def test_assign_omits_title_key_by_default(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1", "title": None})

        code, stdout, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省不发送 → 请求体里不出现 title 键。
        self.assertNotIn("title", args)
        self.assertIn("title: null", stdout)

    def test_invalid_titles_exit_before_any_mcp_call(self):
        cases = [
            ("空白标题", "   "),
            ("含换行", "熔断\n可观测口"),
            ("81 个汉字", "熔" * 81),
            ("81 个 emoji", "😀" * 81),
        ]
        for label, value in cases:
            with self.subTest(case=label):
                server = self.server()
                discover = mock.Mock(return_value=server.url)
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", discover):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main(self.assign_argv("--title", value))
                self.assertEqual(raised.exception.code, 2)
                # 零副作用：既没 discover，也没 driver_claim / assign。
                discover.assert_not_called()
                self.assertEqual(server.calls, [])
                self.assertEqual(stdout.getvalue(), "")

    def test_title_is_rejected_for_non_assign_commands(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args, "--title", "熔断可观测口"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_result_summary_reports_goal_title_or_null(self):
        server = self.server()
        server.respond("stratix_task_result", {
            "task_id": "task_1", "status": "completed", "goalTitle": "熔断可观测口",
        })
        code, stdout, stderr = self.run_main(["result", "--task-id", "task_1"], server)
        self.assertEqual(code, 0)
        self.assertIn("goal_title: 熔断可观测口", stderr)
        # stdout 仍是纯 JSON（摘要行不污染结果信封的解析）。
        self.assertEqual(json.loads(stdout)["goalTitle"], "熔断可观测口")

        without = self.server()
        without.respond("stratix_task_result", {"task_id": "task_1", "status": "completed"})
        code, stdout, stderr = self.run_main(["result", "--task-id", "task_1"], without)
        self.assertEqual(code, 0)
        self.assertIn("goal_title: null", stderr)

    def test_title_help_documents_semantics_and_code_point_cap(self):
        # 多种终端宽度下都要能看到 --title 与「80 码点」的说明（help 文本会按宽度折行）。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("--title", help_text)
                self.assertIn("80 码点", help_text)

    # ── mission_1796617930506_135：assign 透传 mission_id（编组任务）──

    def test_assign_passes_trimmed_mission_id_verbatim(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(
            "--mission-id", "  mission_1796617930506_135  ",
        ), server)

        self.assertEqual(code, 0)
        # 现行契约：--mission-id 先经 stratix_mission_status 只读预检（本测试桩未注册
        # mission 回执 ⇒ 空对象不拦），再 driver_claim，最后才是 assign。
        self.assertEqual([name for name, _ in server.calls], [
            "stratix_mission_status", "stratix_driver_claim", "stratix_task_assign",
        ])
        name, args = server.calls[2]
        self.assertEqual(name, "stratix_task_assign")
        self.assertEqual(args["mission_id"], "mission_1796617930506_135")

    def test_assign_mission_id_changes_nothing_else_in_the_request_body(self):
        with_mission = self.server()
        with_mission.respond("stratix_driver_claim", {"changed": True})
        with_mission.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(
            "--mission-id", "mission_1796617930506_135"), with_mission)
        self.assertEqual(code, 0)

        without_mission = self.server()
        without_mission.respond("stratix_driver_claim", {"changed": True})
        without_mission.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_mission)
        self.assertEqual(code, 0)

        mission_args = dict(with_mission.calls[2][1])
        plain_args = dict(without_mission.calls[1][1])
        self.assertEqual(mission_args.pop("mission_id"), "mission_1796617930506_135")
        # 其余键逐字一致（不多不少）。
        self.assertEqual(mission_args, plain_args)

    def test_assign_omits_mission_id_key_by_default(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省不发送 → 请求体里不出现 mission_id 键。
        self.assertNotIn("mission_id", args)

    def test_mission_id_accepts_128_code_points_of_emoji(self):
        # 128 个 emoji = 128 个 Unicode 码点（不是 256 个 UTF-16 单元）→ 合法。
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(
            "--mission-id", "😀" * 128), server)

        self.assertEqual(code, 0)
        name, args = server.calls[2]
        self.assertEqual(name, "stratix_task_assign")
        self.assertEqual(args["mission_id"], "😀" * 128)

    def test_invalid_mission_ids_exit_before_any_mcp_call(self):
        cases = [
            ("空串", ""),
            ("纯空白", "   "),
            ("含换行", "mission_x\nmission_y"),
            ("129 个 ASCII 字符", "m" * 129),
            ("129 个 emoji", "😀" * 129),
        ]
        for label, value in cases:
            with self.subTest(case=label):
                server = self.server()
                discover = mock.Mock(return_value=server.url)
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", discover):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main(self.assign_argv("--mission-id", value))
                self.assertEqual(raised.exception.code, 2)
                # 零副作用：既没 discover，也没 driver_claim / assign。
                discover.assert_not_called()
                self.assertEqual(server.calls, [])
                self.assertEqual(stdout.getvalue(), "")

    def test_mission_id_is_rejected_for_non_assign_commands(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args, "--mission-id", "mission_1796617930506_135"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_mission_id_help_documents_semantics_and_code_point_cap(self):
        # 多种终端宽度下都要能看到 --mission-id 与「128 码点」的说明（help 文本会按宽度折行）。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("--mission-id", help_text)
                self.assertIn("128 码点", help_text)


    # ── assign 透传 --allow-empty-delivery（空交付合同）──

    def test_assign_passes_allow_empty_delivery_true(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv("--allow-empty-delivery"), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # MCP schema 字段名逐字一致（src/stratix-gateway/mcp/tools/task.ts：allowEmptyDelivery）。
        self.assertIs(args["allowEmptyDelivery"], True)

    def test_assign_omits_allow_empty_delivery_key_by_default(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 缺省不发送 → 请求体里不出现 allowEmptyDelivery 键（MCP 侧缺省 false）。
        self.assertNotIn("allowEmptyDelivery", args)

    def test_allow_empty_delivery_changes_nothing_else_in_the_request_body(self):
        with_flag = self.server()
        with_flag.respond("stratix_driver_claim", {"changed": True})
        with_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv("--allow-empty-delivery"), with_flag)
        self.assertEqual(code, 0)

        without_flag = self.server()
        without_flag.respond("stratix_driver_claim", {"changed": True})
        without_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_flag)
        self.assertEqual(code, 0)

        flagged_args = dict(with_flag.calls[1][1])
        plain_args = dict(without_flag.calls[1][1])
        self.assertIs(flagged_args.pop("allowEmptyDelivery"), True)
        # 其余键逐字一致（不多不少）——缺省 payload 与现状逐字不变。
        self.assertEqual(flagged_args, plain_args)

    def test_allow_empty_delivery_help_documents_semantics_and_audience(self):
        # 多种终端宽度下都要能看到 --allow-empty-delivery 与语义说明（help 按宽度折行）。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("--allow-empty-delivery", help_text)
                self.assertIn("allowEmptyDelivery", help_text)
                self.assertIn("零改动", help_text)
                self.assertIn("只读调研", help_text)


    # ── task_1797610162708_9：assign 的 retain 语义（缺省不物化）──

    def test_assign_omits_retain_key_by_default(self):
        """缺省保留**不物化**：请求体里不出现 retain 键。

        why：过去脚本一律发 retain=true（缺省也是 true）⇒ 登记处把「缺省保留」记成
        「人明确说了别删」⇒ 回收判据把整批工作区误伤成永不动
        （reports/ops/workspace-reclaim-stall.md §3）。
        """
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        self.assertNotIn("retain", args["workspace"])
        # 缺省保留的**有效行为**一点不变：base_ref 照旧在，缺省行为由 MCP 侧缺省决定。
        self.assertEqual(args["workspace"]["base_ref"], "origin/master")

    def test_assign_passes_retain_false_when_no_retain_flag_given(self):
        """显式 --no-retain ⇒ 请求体里显式带 retain=false（原样透传，不改写）。"""
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv("--no-retain"), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        self.assertIs(args["workspace"]["retain"], False)

    def test_retain_flag_changes_nothing_else_in_the_request_body(self):
        """给了 --no-retain ⇒ 只多一个 retain 键，其余键逐字一致。"""
        with_flag = self.server()
        with_flag.respond("stratix_driver_claim", {"changed": True})
        with_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv("--no-retain"), with_flag)
        self.assertEqual(code, 0)

        without_flag = self.server()
        without_flag.respond("stratix_driver_claim", {"changed": True})
        without_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_flag)
        self.assertEqual(code, 0)

        flagged_args = dict(with_flag.calls[1][1])
        plain_args = dict(without_flag.calls[1][1])
        flagged_workspace = dict(flagged_args.pop("workspace"))
        plain_workspace = dict(plain_args.pop("workspace"))
        self.assertIs(flagged_workspace.pop("retain"), False)
        # 其余键逐字一致（workspace 里除 retain 外也不多不少）。
        self.assertEqual(flagged_workspace, plain_workspace)
        self.assertEqual(flagged_args, plain_args)

    def test_retain_help_documents_default_not_materialized(self):
        # 多种终端宽度下都要能看到 --no-retain 与「缺省不物化」的说明（help 按宽度折行）。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("--no-retain", help_text)
                self.assertIn("retain=false", help_text)
                self.assertIn("不算「显式保留」", help_text)


    # ── task_1797439388320_5：assign --extra-verify-glob（定向门禁补强）──

    def test_regression_case_appends_sibling_contract_glob_to_verify_commands(self):
        """实证缺口回放（task_1797422322017_17）：改动域同层 __tests__ 契约并入定向门禁。"""
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", self.prompt_file(),
            "--allowed-path", "src/app/services/cli-transport",
            "--verification-command",
            "npx jest src/app/services/cli-transport --silent",
            "--extra-verify-glob", "src/app/__tests__/cli-transport-*.test.ts",
        ], server)

        self.assertEqual(code, 0)
        self.assertEqual([name for name, _ in server.calls], [
            "stratix_driver_claim", "stratix_task_assign",
        ])
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # glob 原样追加在显式验收命令**尾部**（jest 削峰只动 jest 词形那条：注入
        # --max-workers=2 在 jest 可执行名之后；glob 不是 jest 词形，原样不动）。
        self.assertEqual(args["verificationCommands"], [
            "npx jest --max-workers=2 src/app/services/cli-transport --silent",
            "src/app/__tests__/cli-transport-*.test.ts",
        ])

    def test_extra_verify_glob_is_repeatable_and_order_preserved(self):
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, _, _ = self.run_main(self.assign_argv(
            "--extra-verify-glob", "src/app/__tests__/a-*.test.ts",
            "--extra-verify-glob", "src/app/__tests__/b-*.test.ts",
            "--extra-verify-glob", "src/app/__tests__/a-*.test.ts",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 每出现一次追加一条：原样、保序、可重复（不去重不改写；`npm test` 是 jest 词形，
        # 削峰注入 --max-workers=2 —— 与 glob 无关）。
        self.assertEqual(args["verificationCommands"], [
            "npm test -- --max-workers=2",
            "src/app/__tests__/a-*.test.ts",
            "src/app/__tests__/b-*.test.ts",
            "src/app/__tests__/a-*.test.ts",
        ])

    def test_assign_without_extra_verify_glob_keeps_request_body_verbatim(self):
        with_flag = self.server()
        with_flag.respond("stratix_driver_claim", {"changed": True})
        with_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(
            "--extra-verify-glob", "src/app/__tests__/cli-transport-*.test.ts",
        ), with_flag)
        self.assertEqual(code, 0)

        without_flag = self.server()
        without_flag.respond("stratix_driver_claim", {"changed": True})
        without_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_flag)
        self.assertEqual(code, 0)

        flagged_args = dict(with_flag.calls[1][1])
        plain_args = dict(without_flag.calls[1][1])
        # 追加量 = 显式验收命令 + glob；不传旗标的一侧只有 jest 削峰注入（npm test 词形
        # ⇒ --max-workers=2，两侧同款），glob 条目原样不动。
        self.assertEqual(flagged_args.pop("verificationCommands"), [
            "npm test -- --max-workers=2", "src/app/__tests__/cli-transport-*.test.ts",
        ])
        self.assertEqual(plain_args.pop("verificationCommands"), ["npm test -- --max-workers=2"])
        # 除追加进 verificationCommands 的 glob 外逐字一致（不多不少）：
        # 不传旗标时请求体与既有公开默认行为逐字相同，不新增任何键。
        self.assertEqual(flagged_args, plain_args)
        self.assertNotIn("extraVerifyGlob", plain_args)
        self.assertNotIn("extra_verify_glob", plain_args)

    def test_extra_verify_glob_is_rejected_for_non_assign_commands(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover", mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args,
                                           "--extra-verify-glob",
                                           "src/app/__tests__/cli-transport-*.test.ts"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_extra_verify_glob_help_documents_semantics_and_discipline(self):
        # 多种终端宽度下都要能看到旗标、语义（verification_commands 尾部追加）与
        # 纪律一句话（改动域同层 __tests__ 契约）——help 按宽度折行。
        for columns in ("40", "60", "80", "120"):
            with self.subTest(columns=columns):
                with mock.patch.dict(os.environ, {"COLUMNS": columns}):
                    help_text = dispatch.parser().format_help()
                self.assertIn("--extra-verify-glob", help_text)
                self.assertIn("verification_commands", help_text)
                self.assertIn("__tests__", help_text)

    def test_extra_verify_glob_coexists_with_idempotency_mission_and_scope_precheck(self):
        """与既有幂等键 / --mission-id / 写范围自洽预检零冲突（三者照旧）。"""
        # ① 幂等键照旧：idempotencyKey 逐字保留，glob 照常追加。
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(
            "--idempotency-key", "stable-key",
            "--extra-verify-glob", "src/app/__tests__/cli-transport-*.test.ts",
        ), server)
        self.assertEqual(code, 0)
        _, idem_args = server.calls[1]
        self.assertEqual(idem_args["idempotencyKey"], "stable-key")
        self.assertEqual(idem_args["verificationCommands"], [
            "npm test -- --max-workers=2", "src/app/__tests__/cli-transport-*.test.ts",
        ])

        # ② --mission-id 照旧：mission_status 只读预检先行，mission_id 逐字透传。
        mission_server = self.server()
        mission_server.respond("stratix_mission_status", {})
        mission_server.respond("stratix_driver_claim", {"changed": True})
        mission_server.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(
            "--mission-id", "mission_demo",
            "--extra-verify-glob", "src/app/__tests__/cli-transport-*.test.ts",
        ), mission_server)
        self.assertEqual(code, 0)
        self.assertEqual([name for name, _ in mission_server.calls], [
            "stratix_mission_status", "stratix_driver_claim", "stratix_task_assign",
        ])
        _, mission_args = mission_server.calls[2]
        self.assertEqual(mission_args["mission_id"], "mission_demo")
        self.assertEqual(mission_args["verificationCommands"], [
            "npm test -- --max-workers=2", "src/app/__tests__/cli-transport-*.test.ts",
        ])

        # ③ 写范围自洽预检照旧：派生 __tests__ 被 forbidden 压住 ⇒ 零副作用拒派
        #    （--extra-verify-glob 在场也不放行）。
        #    （src/app/services 无扩展名按目录规则派生 src/app/__tests__。）
        discover = mock.Mock(return_value="local://mcp")
        guard_server = self.server()
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(dispatch, "discover", discover):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as raised:
                    dispatch.main([
                        "assign", "--instance", "wsp_1", "--character", "character_kimi",
                        "--prompt-file", self.prompt_file(),
                        "--allowed-path", "src/app/services",
                        "--forbidden-path", "src/app/__tests__",
                        "--verification-command", "npm test",
                        "--extra-verify-glob", "src/app/__tests__/cli-transport-*.test.ts",
                    ])
        self.assertEqual(raised.exception.code, 2)
        discover.assert_not_called()
        self.assertEqual(guard_server.calls, [])
        self.assertIn("自相矛盾", stderr.getvalue())


    # ── m45 · task_1797884560491_8：续 WIP 派单入口（--continue-from-task-id）──
    #
    # 口径与 MCP 侧 task.ts 的 continueFromTaskId 对齐（@since task_1797841741629_8）：
    #   基点由**登记处**解析 ⇒ 与 workspace.base_ref 互斥；入口只做透传与本地预检。

    def test_assign_passes_continue_from_task_id_verbatim(self):
        """三态之一：单独给 ⇒ 请求键 continueFromTaskId 原样透传（trim 后）。"""
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, stdout, _ = self.run_main(self.assign_argv(
            "--continue-from-task-id", "  task_1797841741629_8  ",
        ), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 线上键名 camelCase 零映射；trim 后原样透传（脚本不代 MCP 裁决存在性）。
        self.assertEqual(args["continueFromTaskId"], "task_1797841741629_8")
        # 基点归登记处 ⇒ 请求里不出现 workspace.base_ref（MCP 侧两键互斥，
        # 同给即 invalid_arguments 拒收 —— 入口这侧要先把基点从请求里摘掉）。
        self.assertNotIn("base_ref", args["workspace"])
        self.assertEqual(args["workspace"], {})
        # stdout 回显一行，调用方一眼核对进请求。
        self.assertIn("continue_from_task_id: task_1797841741629_8", stdout)

    def test_continue_from_task_id_with_base_ref_is_rejected_before_any_mcp_call(self):
        """三态之二：与 --base-ref 同给 ⇒ 入口预检即拒（零 MCP 调用）。"""
        server = self.server()
        discover = mock.Mock(return_value=server.url)
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(dispatch, "discover", discover):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as raised:
                    dispatch.main(self.assign_argv(
                        "--continue-from-task-id", "task_1797841741629_8",
                        "--base-ref", "origin/master",
                    ))
        self.assertEqual(raised.exception.code, 2)
        # 零副作用：discover 之前就拒了（不触网、不 driver_claim、不建单不派活）。
        discover.assert_not_called()
        self.assertEqual(server.calls, [])
        # 人话说清二选一（基点只有一个说法）。
        self.assertIn("二选一", stderr.getvalue())
        self.assertIn("基点只有一个说法", stderr.getvalue())

    def test_assign_omits_continue_from_task_id_key_by_default(self):
        """三态之三：不传 ⇒ 请求体里不出现 continueFromTaskId 键（零回归）。"""
        server = self.server()
        server.respond("stratix_driver_claim", {"changed": True})
        server.respond("stratix_task_assign", {"task_id": "task_1"})

        code, stdout, _ = self.run_main(self.assign_argv(), server)

        self.assertEqual(code, 0)
        name, args = server.calls[1]
        self.assertEqual(name, "stratix_task_assign")
        # 不传 ⇒ 请求体里不出现 continueFromTaskId 键（workspace 内外都不出现）。
        self.assertNotIn("continueFromTaskId", args)
        self.assertNotIn("continueFromTaskId", args["workspace"])
        # 既有请求形状逐字不变：base_ref 照旧发 origin/master。
        self.assertEqual(args["workspace"], {"base_ref": "origin/master"})
        self.assertNotIn("continue_from_task_id", stdout)

    def test_continue_from_task_id_changes_nothing_else_in_the_request_body(self):
        """给了旗标 ⇒ 除 continueFromTaskId 与 base_ref 外，其余键逐字一致。"""
        with_flag = self.server()
        with_flag.respond("stratix_driver_claim", {"changed": True})
        with_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(
            "--continue-from-task-id", "task_1797841741629_8",
        ), with_flag)
        self.assertEqual(code, 0)

        without_flag = self.server()
        without_flag.respond("stratix_driver_claim", {"changed": True})
        without_flag.respond("stratix_task_assign", {"task_id": "task_1"})
        code, _, _ = self.run_main(self.assign_argv(), without_flag)
        self.assertEqual(code, 0)

        flagged_args = dict(with_flag.calls[1][1])
        plain_args = dict(without_flag.calls[1][1])
        self.assertEqual(flagged_args.pop("continueFromTaskId"),
                         "task_1797841741629_8")
        # 基点从「调用方自报」换成「登记处解析」⇒ 请求里的 base_ref 键消失。
        self.assertEqual(flagged_args.pop("workspace"), {})
        self.assertEqual(plain_args.pop("workspace"), {"base_ref": "origin/master"})
        # 其余键逐字一致（不多不少）。
        self.assertEqual(flagged_args, plain_args)

    def test_continue_from_task_id_is_assign_only(self):
        for cmd_args in (["status"], ["result", "--task-id", "task_1"]):
            with self.subTest(cmd=cmd_args[0]):
                server = self.server()
                stdout = io.StringIO()
                stderr = io.StringIO()
                with mock.patch.object(dispatch, "discover",
                                       mock.Mock(return_value=server.url)):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main([*cmd_args, "--continue-from-task-id", "task_1"])
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(server.calls, [])

    def test_empty_continue_from_task_id_is_rejected_before_any_mcp_call(self):
        """空串（含全空白）⇒ 派单前拒收（零副作用），不当缺省处理。"""
        for value in ("", "   "):
            with self.subTest(value=repr(value)):
                server = self.server()
                discover = mock.Mock(return_value=server.url)
                stdout, stderr = io.StringIO(), io.StringIO()
                with mock.patch.object(dispatch, "discover", discover):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        with self.assertRaises(SystemExit) as raised:
                            dispatch.main(self.assign_argv(
                                "--continue-from-task-id", value))
                self.assertEqual(raised.exception.code, 2)
                discover.assert_not_called()
                self.assertEqual(server.calls, [])

    def test_continue_from_task_id_help_documents_usage_and_example(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--continue-from-task-id TASK_ID", help_text)
        # 用途：续 WIP / 返修链免手抄 sha、走登记处防伪造校验。
        self.assertIn("登记处", help_text)
        self.assertIn("防伪造", help_text)
        self.assertIn("续 WIP", help_text)
        # 示例：给一个真实的上一轮任务号。
        self.assertIn("task_1797841741629_8", help_text)
        # 互斥口径（基点只有一个说法）与缺省不物化。
        self.assertIn("互斥", help_text)
        self.assertIn("缺省不发送", help_text)


class MergeGuidanceTest(unittest.TestCase):
    """钉住「派单合同不再要求 worker 执行 git merge」（m12 · task_179788224957_17）。

    实证 task_1797881328461_13：沙箱内任务工作区的 .git 对共享检出只读，
    git merge / git fetch 物理不可达 —— 要求 worker merge 的合同步骤白烧两轮。
    产品化口径：worker 只做如实记录（merge-base / behind-ahead / 重叠面论证），
    基线落后由父会话 union 合并兜底（预期路径）；基线漂移警告族文案同步指路。
    """

    def test_worker_merge_step_guidance_never_requires_git_merge(self):
        guidance = dispatch.WORKER_MERGE_STEP_GUIDANCE
        # 不再要求 worker 执行 git merge / fetch（指令句不得出现）。
        self.assertNotIn("执行 git merge", guidance)
        self.assertNotIn("git fetch", guidance)
        self.assertIn("不要尝试合并基线", guidance)
        self.assertIn("不要把 merge 失败", guidance)
        # 改要求的三件事：merge-base、behind/ahead、重叠面论证。
        self.assertIn("merge-base", guidance)
        self.assertIn("behind/ahead", guidance)
        self.assertIn("重叠面论证", guidance)
        # 零重叠或论证充分即交付；父会话 union 合并兜底是预期路径。
        self.assertIn("零重叠或论证充分", guidance)
        self.assertIn("父会话 union 合并兜底", guidance)
        self.assertIn("预期路径", guidance)

    def make_drift_repo(self) -> str:
        """造一个 origin/master 落后于本地 master 的临时 git 仓，回报仓根。"""
        directory = tempfile.mkdtemp(prefix="stratix-merge-guidance-")
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)

        def git(*args):
            subprocess.run(
                ["git", "-C", directory, "-c", "user.email=t@example.test",
                 "-c", "user.name=t", *args],
                check=True, capture_output=True)

        subprocess.run(["git", "init", "-q", "-b", "master", directory], check=True)
        (Path(directory) / "a.txt").write_text("a\n", encoding="utf-8")
        git("add", "-A")
        git("commit", "-q", "-m", "base")
        # origin/master 钉在第一个提交上；本地 master 再长一个 ⇒ 两点漂移。
        base_sha = subprocess.run(
            ["git", "-C", directory, "rev-parse", "HEAD"],
            check=True, capture_output=True, text=True).stdout.strip()
        subprocess.run(["git", "-C", directory, "update-ref",
                        "refs/remotes/origin/master", base_sha], check=True)
        (Path(directory) / "b.txt").write_text("b\n", encoding="utf-8")
        git("add", "-A")
        git("commit", "-q", "-m", "local-ahead")
        return directory

    def test_drift_warning_documents_union_fallback(self):
        """落后基点 ⇒ 警告明说父会话 union 兜底为预期路径、worker 不必 merge。"""
        warning = dispatch.find_base_ref_drift_warning(
            self.make_drift_repo(), dispatch.BASE_REF_DEFAULT, False)
        self.assertIsNotNone(warning)
        self.assertIn("基线漂移警告", warning)
        # 既有指引逐字保留：钉本地头的动作指引与实证锚点。
        self.assertIn("--base-ref 钉本地头", warning)
        self.assertIn("task_1797768477783_30", warning)
        # m12 补的 union 兜底指引。
        self.assertIn("父会话 union 合并兜底是预期路径", warning)
        self.assertIn("不必让 worker 尝试 merge", warning)
        self.assertIn("merge-base 与重叠面论证", warning)

    def test_drift_warning_untriggered_cases_stay_silent(self):
        """无漂移 / 显式基点 / 判不了 ⇒ 无警告（判不了不猜，既有口径不变）。"""
        repo = self.make_drift_repo()
        self.assertIsNone(dispatch.find_base_ref_drift_warning(
            repo, dispatch.BASE_REF_DEFAULT, True))  # 显式 --base-ref ⇒ 不出警告
        empty = tempfile.mkdtemp(prefix="stratix-merge-guidance-empty-")
        self.addCleanup(shutil.rmtree, empty, ignore_errors=True)
        subprocess.run(["git", "init", "-q", "-b", "master", empty], check=True)
        self.assertIsNone(dispatch.find_base_ref_drift_warning(
            empty, dispatch.BASE_REF_DEFAULT, False))  # 解析不出 ⇒ 静默

    def test_base_ref_help_documents_union_fallback(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--base-ref", help_text)
        # 既有口径逐字保留。
        self.assertIn("对外安全缺省", help_text)
        self.assertIn("基线漂移警告", help_text)
        # m12 补的 union 兜底指引。
        self.assertIn("父会话 union 合并兜底", help_text)
        self.assertIn("预期路径", help_text)


if __name__ == "__main__":
    unittest.main()
