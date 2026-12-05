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
            "assign", "--instance", "wsp_1", "--character", "kimi",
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
            "character": "kimi",
            "prompt": "修复 schema",
            "workspace": {
                "base_ref": "origin/master",
                "retain": False,
                "branch": "feature/task-1",
            },
            "origin": "agent",
            "driver": "external:test",
            "allowedPaths": ["src/app", "scripts/tool.py"],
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
            "assign", "--instance", "wsp_1", "--character", "kimi",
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
            "assign", "--instance", "wsp_1", "--character", "kimi",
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
                "assign", "--instance", "wsp_1", "--character", "kimi",
                "--prompt-file", "spec.md", "--worktree", "/old/path",
            ])
        self.assertEqual(raised.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
