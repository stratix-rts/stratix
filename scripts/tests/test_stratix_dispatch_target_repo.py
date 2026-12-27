#!/usr/bin/env python3
"""钉住派单入口 --target-repo 旗标（world-源任务交付形态 · task_1798354347777_3）。

背景：派单合同此前不知道「worktree 物化在哪一份仓」—— 一条写范围纯 world 文件
（如 src/hud/**）的单子若按缺省 server 派，worktree 物化在主仓，交付落错仓、
永不并回。本套件钉住脚本侧的合同表达：

覆盖：
  a) 派单流程级（进程内 mock discover/call，绝不真连）：
     ① --target-repo world ⇒ workspace.target_repo = "world"（snake_case 线上键，
        不在顶层 —— 与 extra_rw_paths 同段）；
     ② 显式 target_repo ⇒ assign 请求体带 instance 键（= --instance 原值；
        world 项目按 projectId=实例 id 字面量直登，MCP 受理面要用它定位副本）；
     ③ 不传旗标 ⇒ 请求体**两键都不出现**（target_repo / instance 都不发 ——
        既有请求形状逐字不变，零回归）；
     ④ 回显：显式给了才打一行 target_repo: world；没给不打；
  b) 词表门禁：--target-repo 取值只在 server|world 里（choices ⇒ 退出码 2）；
  c) assign-only：status 子命令带该旗标 ⇒ discover 之前 ap.error（退出码 2，
     零 MCP 调用）；
  d) help 与模块 docstring 写明口径（词表 / 缺省 server / 归属清单交叉校验）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_target_repo.py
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


def prompt_file(content: str = "派单目标仓旗标自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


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

    def test_world_lands_in_workspace_as_snake_key(self):
        code, _, args = self._run_assign(["--target-repo", "world"])
        self.assertEqual(code, 0)
        # workspace 段内 snake_case 线上键零映射（MCP schema 就是 workspace.target_repo）；
        # 不在顶层（与 extra_rw_paths 同段、与 whitespaceExemptPaths 异段）。
        self.assertEqual(args["workspace"]["target_repo"], "world")
        self.assertNotIn("target_repo", args)

    def test_server_declaration_lands_verbatim(self):
        # server 也走「显式声明」一路（词表两值同形态）：原样透传 + instance 透传 ——
        # MCP 受理面对显式 server 单同样做归属交叉校验（写范围纯 world ⇒ 拒收并给改派建议）。
        code, _, args = self._run_assign(["--target-repo", "server"])
        self.assertEqual(code, 0)
        self.assertEqual(args["workspace"]["target_repo"], "server")
        self.assertEqual(args["instance"], "wsp_1")

    def test_declared_target_repo_passes_instance_through(self):
        code, _, args = self._run_assign(["--target-repo", "world"])
        self.assertEqual(code, 0)
        # instance 顶层 camelCase 键零映射（MCP schema 顶层 instance），
        # 值 = --instance 原值（driver_claim 与 assign 各透传一次，这里只看 assign）。
        self.assertEqual(args["instance"], "wsp_1")
        # instance 是顶层键，不落 workspace 之内。
        self.assertNotIn("instance", args["workspace"])

    def test_flag_omitted_keeps_request_shape_unchanged(self):
        code, _, args = self._run_assign([])
        self.assertEqual(code, 0)
        # 不传 ⇒ 请求体两键都不出现（既有请求形状逐字不变 —— 零回归钉）。
        self.assertNotIn("target_repo", args)
        self.assertNotIn("target_repo", args["workspace"])
        self.assertNotIn("instance", args)

    def test_stdout_echoes_target_repo_when_given(self):
        code, stdout, _ = self._run_assign(["--target-repo", "world"])
        self.assertEqual(code, 0)
        self.assertIn("target_repo: world", stdout)

    def test_stdout_has_no_echo_when_flag_omitted(self):
        code, stdout, _ = self._run_assign([])
        self.assertEqual(code, 0)
        self.assertNotIn("target_repo", stdout)

    def test_world_choice_outside_vocabulary_rejected(self):
        # choices 门禁（词表 server|world 之外 ⇒ 退出码 2，零副作用）。
        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
            "--allowed-path", "src/app", "--verification-command", "npm test",
            "--target-repo", "galaxy",
        ]
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", side_effect=AssertionError(
                "词表外取值必须在 discover 之前拒收")):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as caught:
                    dispatch.main(argv)
        self.assertEqual(caught.exception.code, 2)
        self.assertIn("--target-repo", stderr.getvalue())


class AssignOnlyTest(unittest.TestCase):
    """旗标只对 assign 生效：status 带旗标 ⇒ discover 之前 ap.error。"""

    def test_flag_is_rejected_on_status_subcommand(self):
        argv = ["status", "--target-repo", "world"]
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
    """help 写明口径：词表两值；缺省 server；归属清单交叉校验；instance 透传。"""

    def test_help_states_vocabulary_and_default(self):
        parser = dispatch.parser()
        help_text = parser.format_help()
        self.assertIn("--target-repo", help_text)
        self.assertIn("server", help_text)
        self.assertIn("world", help_text)
        self.assertIn("manifest.json", help_text)

    def test_module_docstring_documents_the_flag(self):
        self.assertIn("--target-repo", dispatch.__doc__)
        self.assertIn("target_repo", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
