#!/usr/bin/env python3
"""钉住派单入口 --workspace-exclude-path 旗标（环境产物排除追加 · task_1798573079346_1）。

背景（双实证）：task_1798569526236_40 按 SPEC 跑 `npm run -s typecheck` 后，
sync-dev-fallback 物化 `scripts/repo-split/dev-fallback-manifest.json`、node_modules
软链、gitdir 迁移产物 `.git-local/` 被增量提交纪律的 `git add -A` 卷进 WIP 提交 ⇒
越界门拒收整条交付。网关 prepWorkspace 缺省清单（代码内置四类）之外，个别任务
还要追加本单点名的产物条目 —— 合同能力都要有旗标表达（--whitespace-exempt-path /
--preset-path / --side-effect-exempt-path 同模式纪律）。

覆盖：
  a) 纯函数 workspace_exclude_path_text：trim 后透传；空串拒收
     （形态裁决留在 MCP —— 合同解析禁绝对路径 / .. / 反斜杠 / .git 段）；
  b) 派单流程级（进程内 mock discover/call，绝不真连）：
     ① 可重复、append 顺序即 argv 顺序，顶层键 workspaceExcludePaths（camelCase
        零映射，不在 workspace 之内）；
     ② trim 生效：argv 里带首尾空白的条目，进请求体的是 trim 后的值；
     ③ 不传旗标 ⇒ 请求体不出现 workspaceExcludePaths 键（既有请求形状逐字不变）；
     ④ 回显：显式给了才打一行 workspaceExcludePaths: ...；没给不打；
  c) assign-only：status 子命令带该旗标 ⇒ ap.error（退出码 2，零 MCP 调用）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_workspace_exclude.py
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


def prompt_file(content: str = "派单入口环境产物排除追加旗标自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class WorkspaceExcludePathTextTest(unittest.TestCase):
    """入口类型助手：trim 后透传，空串当场拒收。"""

    def test_trims_surrounding_whitespace(self):
        self.assertEqual(
            dispatch.workspace_exclude_path_text("  tmp/generated/  "),
            "tmp/generated/",
        )

    def test_plain_repo_relative_path_passes_through(self):
        self.assertEqual(
            dispatch.workspace_exclude_path_text("build/cache"),
            "build/cache",
        )

    def test_blank_entry_is_rejected(self):
        with self.assertRaises(argparse.ArgumentTypeError):
            dispatch.workspace_exclude_path_text("   ")

    def test_form_ruling_left_to_mcp(self):
        """绝对路径等形态不在本地判 —— 形态裁决留在 MCP（合同解析是权威门禁）。"""
        self.assertEqual(dispatch.workspace_exclude_path_text("/abs/path"), "/abs/path")


class AssignPassthroughTest(unittest.TestCase):
    """派单流程级：进程内 mock discover/call，断言请求体键与值 —— 绝不真连真机。"""

    def _run_assign(self, extra_argv):
        """跑一条最小合法 assign，返回 (exit_code, stdout, assign 请求体)。"""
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
            "--workspace-exclude-path", "tmp/generated/",
            "--workspace-exclude-path", "build/cache",
        ])
        self.assertEqual(code, 0)
        # 顶层 camelCase 键零映射（MCP schema 就是 workspaceExcludePaths），
        # append 顺序即 argv 顺序；不在 workspace 之内。
        self.assertEqual(args["workspaceExcludePaths"], ["tmp/generated/", "build/cache"])
        self.assertNotIn("workspaceExcludePaths", args["workspace"])

    def test_entries_are_trimmed_before_passthrough(self):
        code, _, args = self._run_assign([
            "--workspace-exclude-path", "  tmp/generated/  ",
        ])
        self.assertEqual(code, 0)
        self.assertEqual(args["workspaceExcludePaths"], ["tmp/generated/"])

    def test_flag_omitted_keeps_request_shape_unchanged(self):
        code, _, args = self._run_assign([])
        self.assertEqual(code, 0)
        # 不传 ⇒ 请求体不出现该键（workspace 内外都不出现 —— 既有请求形状逐字不变）。
        self.assertNotIn("workspaceExcludePaths", args)
        self.assertNotIn("workspaceExcludePaths", args["workspace"])

    def test_stdout_echoes_exclude_paths_when_given(self):
        code, stdout, _ = self._run_assign([
            "--workspace-exclude-path", "tmp/a/",
            "--workspace-exclude-path", "tmp/b.txt",
        ])
        self.assertEqual(code, 0)
        self.assertIn("workspaceExcludePaths: tmp/a/, tmp/b.txt", stdout)

    def test_stdout_has_no_echo_when_flag_omitted(self):
        code, stdout, _ = self._run_assign([])
        self.assertEqual(code, 0)
        self.assertNotIn("workspaceExcludePaths", stdout)

    def test_blank_entry_rejected_before_discover(self):
        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            "--workspace-exclude-path", "   ",
        ]
        with mock.patch.object(dispatch, "discover") as discover, \
                mock.patch.object(dispatch, "call") as call:
            with self.assertRaises(SystemExit) as ctx:
                dispatch.main(argv)
        self.assertEqual(ctx.exception.code, 2)
        discover.assert_not_called()
        call.assert_not_called()

    def test_flag_is_rejected_on_status_subcommand(self):
        argv = ["status", "--workspace-exclude-path", "tmp/generated/"]
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", side_effect=AssertionError(
                "assign-only 旗标必须在 discover 之前拒收")):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as caught:
                    dispatch.main(argv)
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("只适用于 assign", stderr.getvalue())

    def test_help_states_relative_path_rules(self):
        parser = dispatch.parser()
        help_text = parser.format_help()
        self.assertIn("--workspace-exclude-path", help_text)
        self.assertIn("相对路径", help_text)
        self.assertIn("git exclude", help_text)


if __name__ == "__main__":
    unittest.main()
