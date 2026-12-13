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
            # （src/app → src/__tests__；scripts/tool.py 的 parent 是 scripts → __tests__）。
            "allowedPaths": ["src/app", "scripts/tool.py", "src/__tests__", "__tests__"],
            "forbiddenPaths": ["src/app/secret.ts", "scripts/old.py"],
            "verificationCommands": ["npm test", "npm run typecheck"],
            "timeout_ms": 1800000,
            "idempotencyKey": "stable-key",
        })
        self.assertNotIn("instanceId", args)
        self.assertNotIn("characterId", args)
        self.assertNotIn("worktreePath", args)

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
        self.assertEqual(payload["task_id"], "task_1")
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
        self.assertIn("180000", help_text)
        self.assertIn("缺省不发送", help_text)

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
        name, args = server.calls[1]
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

        mission_args = dict(with_mission.calls[1][1])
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
        name, args = server.calls[1]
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


if __name__ == "__main__":
    unittest.main()
