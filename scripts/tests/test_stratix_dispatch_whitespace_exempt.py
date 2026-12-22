#!/usr/bin/env python3
"""钉住派单入口 --whitespace-exempt-path 旗标（G2 空白豁免透传 · task_1797978468578_15）。

背景（2026-12-22 实证 · task_1797916649390_17 误杀案）：G2 空白豁免能力上线后
（whitespaceExemptPaths 进派单合同，merge 5b9d06ca），派单脚本没有对应旗标 ——
父会话被迫绕开脚本用 MCP 直派。本套件钉住「合同能力都要有旗标表达」的既有纪律
（--allow-empty-delivery / --allow-contract-mismatch / --extra-rw-path 同模式）。

覆盖：
  a) 纯函数 whitespace_exempt_path_text：trim 后透传；空串拒收；含冒号拒收
     （与 MCP 侧 task.ts 同一把尺 —— 判罚行定位是 `文件:行` 形状）；
  b) 派单流程级（进程内 mock discover/call，绝不真连）：
     ① 可重复、append 顺序即 argv 顺序，顶层键 whitespaceExemptPaths（camelCase
        零映射，不在 workspace 之内）；
     ② trim 生效：argv 里带首尾空白的条目，进请求体的是 trim 后的值；
     ③ 不传旗标 ⇒ 请求体不出现 whitespaceExemptPaths 键（既有请求形状逐字不变）；
     ④ 回显：显式给了才打一行 whitespaceExemptPaths: ...；没给不打；
  e) assign-only：status 子命令带该旗标 ⇒ discover 之前 ap.error（退出码 2，
     零 MCP 调用）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_whitespace_exempt.py
"""
import contextlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import argparse

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)


def prompt_file(content: str = "派单入口空白豁免旗标自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class WhitespaceExemptPathTextTest(unittest.TestCase):
    """入口类型助手：trim 后透传，空串与含冒号当场拒收。"""

    def test_trims_surrounding_whitespace(self):
        self.assertEqual(
            dispatch.whitespace_exempt_path_text("  tests/fixtures/capture.txt  "),
            "tests/fixtures/capture.txt",
        )

    def test_plain_repo_relative_path_passes_through(self):
        self.assertEqual(
            dispatch.whitespace_exempt_path_text("src/app/__fixtures__/sample.txt"),
            "src/app/__fixtures__/sample.txt",
        )

    def test_trailing_slash_directory_prefix_passes_through(self):
        # `目录/` 前缀形态是 MCP 侧的合法条目（匹配该目录内全部判罚行），
        # 入口只设非空与禁冒号两条门禁 —— 形态裁决留在 MCP。
        self.assertEqual(
            dispatch.whitespace_exempt_path_text("tests/fixtures/"),
            "tests/fixtures/",
        )

    def test_blank_entry_is_rejected(self):
        with self.assertRaises(argparse.ArgumentTypeError):
            dispatch.whitespace_exempt_path_text("   ")

    def test_colon_entry_is_rejected_with_file_line_rationale(self):
        with self.assertRaises(argparse.ArgumentTypeError) as caught:
            dispatch.whitespace_exempt_path_text("src/x.txt:21")
        self.assertIn("文件:行", str(caught.exception))


class AssignPassthroughTest(unittest.TestCase):
    """派单流程级：进程内 mock discover/call，断言请求体键与值 —— 绝不真连真机。"""

    def _run_assign(self, extra_argv):
        """跑一条最小合法 assign，返回 (exit_code, stdout, assign 请求体)。

        discover 返回哨兵 url、call 对 stratix_driver_claim 回 {}，只记录
        stratix_task_assign 的 args —— assign 全程不触网、不真连。
        """
        calls = []

        def fake_call(base, tool, args, timeout=90):
            calls.append((tool, args))
            if tool == "stratix_task_assign":
                return {"task_id": "task_1"}
            return {}

        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            *extra_argv,
        ]
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", return_value="http://mock/mcp"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        assign_args = next(args for tool, args in calls if tool == "stratix_task_assign")
        return code, stdout.getvalue(), assign_args

    def test_repeatable_flag_lands_top_level_in_order(self):
        code, _, args = self._run_assign([
            "--whitespace-exempt-path",
            "src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt",
            "--whitespace-exempt-path", "tests/fixtures/",
        ])
        self.assertEqual(code, 0)
        # 顶层 camelCase 键零映射（MCP schema 就是 whitespaceExemptPaths），
        # append 顺序即 argv 顺序；不在 workspace 之内（与 extra_rw_paths 的
        # 顶层差异点）。
        self.assertEqual(args["whitespaceExemptPaths"], [
            "src/app/services/cli-transport/adapters/__fixtures__/task-1797916649390_17/codex-0.179.0-exec-help.txt",
            "tests/fixtures/",
        ])
        self.assertNotIn("whitespaceExemptPaths", args["workspace"])

    def test_entries_are_trimmed_before_passthrough(self):
        code, _, args = self._run_assign([
            "--whitespace-exempt-path", "  tests/fixtures/capture.txt  ",
        ])
        self.assertEqual(code, 0)
        self.assertEqual(args["whitespaceExemptPaths"], ["tests/fixtures/capture.txt"])

    def test_flag_omitted_keeps_request_shape_unchanged(self):
        code, _, args = self._run_assign([])
        self.assertEqual(code, 0)
        # 不传 ⇒ 请求体不出现该键（workspace 内外都不出现 —— 既有请求形状逐字不变）。
        self.assertNotIn("whitespaceExemptPaths", args)
        self.assertNotIn("whitespaceExemptPaths", args["workspace"])

    def test_stdout_echoes_exempt_paths_when_given(self):
        code, stdout, _ = self._run_assign([
            "--whitespace-exempt-path", "tests/fixtures/a.txt",
            "--whitespace-exempt-path", "tests/fixtures/b.txt",
        ])
        self.assertEqual(code, 0)
        self.assertIn(
            "whitespaceExemptPaths: tests/fixtures/a.txt, tests/fixtures/b.txt",
            stdout,
        )

    def test_stdout_has_no_echo_when_flag_omitted(self):
        code, stdout, _ = self._run_assign([])
        self.assertEqual(code, 0)
        self.assertNotIn("whitespaceExemptPaths", stdout)

    def test_colon_entry_rejected_before_discover(self):
        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            "--whitespace-exempt-path", "src/x.txt:21",
        ]
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", side_effect=AssertionError(
                "含冒号条目必须在 discover 之前拒收")):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as caught:
                    dispatch.main(argv)
        # argparse 类型助手的退出码是 2，且零副作用（不 discover、不真连）。
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("--whitespace-exempt-path", stderr.getvalue())


class AssignOnlyTest(unittest.TestCase):
    """旗标只对 assign 生效：status 带旗标 ⇒ discover 之前 ap.error。"""

    def test_flag_is_rejected_on_status_subcommand(self):
        argv = ["status", "--whitespace-exempt-path", "tests/fixtures/a.txt"]
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", side_effect=AssertionError(
                "assign-only 旗标必须在 discover 之前拒收")):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as caught:
                    dispatch.main(argv)
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("只适用于 assign", stderr.getvalue())


class HelpTextTest(unittest.TestCase):
    """help 写明口径：仅 G2 内置空白检查豁免；条目禁冒号；目录前缀匹配。"""

    def test_help_states_scope_colon_and_prefix_rules(self):
        parser = dispatch.parser()
        help_text = parser.format_help()
        self.assertIn("--whitespace-exempt-path", help_text)
        self.assertIn("git diff --check", help_text)
        self.assertIn("禁冒号", help_text)
        self.assertIn("前缀匹配", help_text)

    def test_module_docstring_documents_the_flag(self):
        self.assertIn("--whitespace-exempt-path", dispatch.__doc__)
        self.assertIn("whitespaceExemptPaths", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
