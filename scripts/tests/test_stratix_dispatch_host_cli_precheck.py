#!/usr/bin/env python3
"""宿主 CLI 预检（预检 C）三态钉子（task_1798556009947_15）。

背景（真机证据，2026-12-29 晚）：d77bab40（restore S4 CLI publish packaging）上
master 后，gateway 对带工作区的 spawn 注入 <stratix-worker-bootstrap> 版本门
（src/stratix-gateway/service/task-execution.ts 的 workerPromptWithVersionGate
—— 有 workspacePath 才注入），worker 开工第一步必须跑 `stratix version --json`，
退出码非 0 即停止后续动作。当晚宿主上没有任何全局 stratix 命令 ⇒ 两单领单即死：
task_1798554761904_3（发版验收）/ task_1798554803542_6（m5 首派）各 ~78 秒
零交付失败（zero_change）。本套件钉住派单侧受理预检三态：

  ① 宿主无 stratix ⇒ assign 业务拒绝（exit 2，discover 之前零副作用：
     不触网、不 driver_claim、不建单不派活），报错文案带可操作修复提示
     （补 shim ~/.local/bin/stratix → `exec node <仓>/bin/stratix.js "$@"`，
     或 npm link）；
  ② 宿主有 stratix ⇒ 放行（exit 0，assign 照发，请求形状零变化，
     stderr 无预检输出 —— 既有派单输出零回归）；
  ③ --skip-host-cli-precheck ⇒ 放行（exit 0，assign 照发，stderr 留痕一行，
     不静默）。

不依赖真机状态：shutil.which 经 mock.patch 注入命中与否；discover / call
进程内 mock（绝不真连）。跑法（零第三方依赖，python3 直接跑）：

    python3 scripts/tests/test_stratix_dispatch_host_cli_precheck.py
"""
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

REJECT_HEADER = "宿主 CLI 预检（预检 C）"
SKIP_TRACE = "# 宿主 CLI 预检跳过"


def prompt_file(content: str = "派单宿主 CLI 预检自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class HostCliPrecheckGateTest(unittest.TestCase):
    """派单流程级三态：进程内 mock which / discover / call —— 绝不真连真机，
    不依赖宿主真机有没有 stratix 命令。"""

    def _run_assign(self, extra_argv=(), *, which_value="/usr/local/bin/stratix"):
        """跑一条最小合法 assign，返回 (exit_code, stderr, assign 请求体, mcp 调用序列)。

        which 按 which_value 注入（None = 宿主解析不出 stratix）；discover / call
        记录调用序列且不触网 —— 预检若放行，序列应含 stratix_task_assign；
        若拒绝，discover 之前就该返回，序列必须为空（零副作用）。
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
        with mock.patch.object(dispatch.shutil, "which", return_value=which_value), \
                mock.patch.object(dispatch, "discover", return_value="http://mock/mcp"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        assign_args = next((args for tool, args in calls
                            if tool == "stratix_task_assign"), None)
        return code, stderr.getvalue(), assign_args, [tool for tool, _ in calls]

    # ① 宿主无 stratix ⇒ 业务拒绝（exit 2，discover 之前零副作用）。

    def test_missing_host_cli_rejected_with_exit_2(self):
        code, stderr, assign_args, tools_called = self._run_assign(
            [], which_value=None)
        self.assertEqual(code, 2)
        self.assertIsNone(assign_args)
        self.assertEqual(tools_called, [])
        self.assertIn(REJECT_HEADER, stderr)

    def test_missing_host_cli_rejection_names_both_remedies(self):
        code, stderr, _, _ = self._run_assign([], which_value=None)
        self.assertEqual(code, 2)
        # 可操作修复提示：补 shim（含逐字命令形状）或 npm link。
        self.assertIn("shim", stderr)
        self.assertIn("~/.local/bin/stratix", stderr)
        self.assertIn('exec node <仓>/bin/stratix.js "$@"', stderr)
        self.assertIn("npm link", stderr)
        # why 锚点：worker 版本门第一步命令 + 两起实证任务号。
        self.assertIn("stratix version --json", stderr)
        self.assertIn("task_1798554761904_3", stderr)
        self.assertIn("task_1798554803542_6", stderr)

    def test_missing_host_cli_rejection_happens_before_discover(self):
        # discover 未被调用 ⇒ 零副作用（不触网、不 driver_claim、不建单不派活）。
        with mock.patch.object(dispatch.shutil, "which", return_value=None), \
                mock.patch.object(dispatch, "discover",
                                  side_effect=AssertionError("拒绝路径不该触网 / discover")), \
                mock.patch.object(dispatch, "call",
                                  side_effect=AssertionError("拒绝路径不该发 MCP 请求")):
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = dispatch.main([
                    "assign", "--instance", "wsp_1", "--character", "character_kimi",
                    "--prompt-file", prompt_file(),
                    "--allowed-path", "src/app", "--verification-command", "npm test",
                ])
        self.assertEqual(code, 2)
        self.assertIn(REJECT_HEADER, stderr.getvalue())

    # ② 宿主有 stratix ⇒ 放行（assign 照发、请求形状零变化、stderr 零预检输出）。

    def test_present_host_cli_passes_and_assign_goes_out(self):
        code, stderr, args, tools_called = self._run_assign(
            [], which_value="/fake/bin/stratix")
        self.assertEqual(code, 0)
        self.assertIsNotNone(args)
        self.assertIn("stratix_task_assign", tools_called)
        # 既有派单输出零回归：放行路径不打印任何预检行。
        self.assertNotIn("宿主 CLI 预检", stderr)
        # 请求形状零变化：workspace 仍只有缺省 base_ref，无预检相关键。
        self.assertEqual(args["workspace"], {"base_ref": "origin/master"})

    def test_gate_judges_injected_which_not_real_host(self):
        # 钉「不依赖真机状态」：真机 stratix 可解析（~/.local/bin/stratix 在），
        # 注入 None 仍必须拒 —— 判据只看注入值。
        code, stderr, assign_args, _ = self._run_assign([], which_value=None)
        self.assertEqual(code, 2)
        self.assertIn(REJECT_HEADER, stderr)
        # 反向注入：真机即便没有 stratix，注入命中值也必须放行。
        code, stderr, assign_args, _ = self._run_assign(
            [], which_value="/tmp/fake-only-for-test/stratix")
        self.assertEqual(code, 0)
        self.assertIsNotNone(assign_args)
        self.assertNotIn("宿主 CLI 预检", stderr)

    # ③ --skip-host-cli-precheck ⇒ 放行（宿主无 stratix 也放行，stderr 留痕）。

    def test_skip_flag_passes_even_without_host_cli(self):
        code, stderr, args, tools_called = self._run_assign(
            ["--skip-host-cli-precheck"], which_value=None)
        self.assertEqual(code, 0)
        self.assertIsNotNone(args)
        self.assertIn("stratix_task_assign", tools_called)
        self.assertIn(SKIP_TRACE, stderr)
        self.assertIn("--skip-host-cli-precheck", stderr)

    def test_skip_flag_trace_absent_when_gate_active(self):
        # 没给跳过旗标 ⇒ 不出现跳过留痕行（放行 / 拒绝两态都不该有）。
        code, stderr, _, _ = self._run_assign(
            [], which_value="/fake/bin/stratix")
        self.assertEqual(code, 0)
        self.assertNotIn(SKIP_TRACE, stderr)
        code, stderr, _, _ = self._run_assign([], which_value=None)
        self.assertEqual(code, 2)
        self.assertNotIn(SKIP_TRACE, stderr)


class HostCliPrecheckUnitTest(unittest.TestCase):
    """纯函数与文档钉子：拒收文案、--help、模块 docstring。"""

    def test_violation_message_pins_remedies_and_evidence(self):
        message = dispatch.host_cli_precheck_violation_message()
        self.assertIn(REJECT_HEADER, message)
        self.assertIn("shim", message)
        self.assertIn("~/.local/bin/stratix", message)
        self.assertIn('exec node <仓>/bin/stratix.js "$@"', message)
        self.assertIn("npm link", message)
        self.assertIn("stratix version --json", message)
        self.assertIn("task_1798554761904_3", message)
        self.assertIn("task_1798554803542_6", message)
        self.assertIn("--skip-host-cli-precheck", message)
        self.assertIn("不 discover、不 driver_claim、不建单不派活", message)

    def test_help_documents_the_flag(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--skip-host-cli-precheck", help_text)
        self.assertIn("预检 C", help_text)

    def test_module_docstring_documents_the_flag(self):
        self.assertIn("--skip-host-cli-precheck", dispatch.__doc__)
        self.assertIn("宿主 CLI 预检", dispatch.__doc__)

    def test_flag_defaults_to_not_skipping(self):
        args = dispatch.parser().parse_args([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", "spec.md", "--allowed-path", "src/app",
            "--verification-command", "npm test",
        ])
        self.assertFalse(args.skip_host_cli_precheck)
        args = dispatch.parser().parse_args([
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", "spec.md", "--allowed-path", "src/app",
            "--verification-command", "npm test", "--skip-host-cli-precheck",
        ])
        self.assertTrue(args.skip_host_cli_precheck)

    def test_gate_reads_flag_off_argv_not_environment(self):
        # 判据只认显式旗标：环境里同名变量不影响预检（fail-closed 缺省不松动）。
        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(), "--allowed-path", "src/app",
            "--verification-command", "npm test",
        ]
        stdout = io.StringIO()
        stderr = io.StringIO()
        calls = []

        def fake_call(base, tool, args, timeout=90):
            calls.append((tool, args))
            if tool == "stratix_task_assign":
                return {"task_id": "task_1"}
            return {}

        environ = dict(os.environ)
        environ["STRATIX_SKIP_HOST_CLI_PRECHECK"] = "1"
        with mock.patch.object(dispatch.shutil, "which", return_value=None), \
                mock.patch.dict(os.environ, environ, clear=True), \
                mock.patch.object(dispatch, "discover", return_value="http://mock/mcp"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        self.assertEqual(code, 2)
        self.assertEqual(calls, [])
        self.assertIn(REJECT_HEADER, stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
