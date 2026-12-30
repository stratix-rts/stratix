#!/usr/bin/env python3
"""钉住派单预检的「已知副产物改写」提示与 --side-effect-exempt-path 接线
（task_1798322048567_1）。

背景（task_1798310733147_64 实证）：验收链 pretypecheck → sync:dev-fallback
会自动改写 scripts/repo-split/dev-fallback-manifest.json（worldRoot 相对形态 +
sourceBlob 漂移），该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等
父会话裁决「快照排除还是收录」，收尾多一轮往返。

口径：
  ① 预检提示 —— 判据**纯函数、逐字词形**（pretypecheck 独立词 / sync:dev-fallback
     家族三个已知脚本名整体相等）；**warn-and-continue**（stderr 打印、exit 0、
     不拦派单、不改写合同、不进差集、零命中不打印 —— 既有派单输出零回归）；
  ② 豁免登记 —— `--side-effect-exempt-path`（append 语义，可重复传）assign-only，
     落进请求体 `sideEffectExemptPaths`；未声明 ⇒ 请求体不出键（行为逐字不变）。

流程级用例进程内 mock discover / call（绝不真连）与 maybe_warn_stale_source_version
（它含 git fetch —— 本套件不触网）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_side_effect_hint.py
"""
import contextlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

HINT_HEADER = "已知副产物改写提示（**不进差集**，共 "


def prompt_file(content: str = "派单预检已知副产物改写提示自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class FindSideEffectRewriteCommandsTest(unittest.TestCase):
    """纯函数判据：逐字词形（npm 脚本名整体一个 word token，冒号不是词字符），
    按序去重；带尾巴/前缀的近亲与重定向目标不命中（确定性优先，不猜）。"""

    def test_pretypecheck_and_sync_family_hit(self):
        for command in ("npm run pretypecheck", "pretypecheck",
                        "npm run sync:dev-fallback",
                        "npm run sync:dev_fallback",
                        "npm run sync:devfallback"):
            self.assertEqual(dispatch.find_side_effect_rewrite_commands([command]), [command],
                             f"{command} 应命中")

    def test_word_form_is_case_insensitive(self):
        self.assertEqual(dispatch.find_side_effect_rewrite_commands(["NPM RUN PRETYPECHECK"]),
                         ["NPM RUN PRETYPECHECK"])

    def test_tailed_or_prefixed_tokens_do_not_hit(self):
        # 带尾巴 / 连字符近亲 / 数字尾巴：不逐字相等 ⇒ 不命中（不猜）。
        for command in ("echo sync:dev-fallback-x", "npm run sync-dev-fallback",
                        "grep pretypecheck2 src"):
            self.assertEqual(dispatch.find_side_effect_rewrite_commands([command]), [],
                             f"{command} 不应命中")

    def test_redirect_target_is_not_a_word_form(self):
        # 重定向目标不算词形命中：`echo foo > sync:dev-fallback` 不提醒。
        self.assertEqual(dispatch.find_side_effect_rewrite_commands(
            ["echo foo > sync:dev-fallback"]), [])

    def test_returns_each_hit_in_order_across_chain_and_dedups(self):
        chain = ["npm run pretypecheck", "npm test", "npm run sync:dev-fallback",
                 "npm run pretypecheck"]
        self.assertEqual(dispatch.find_side_effect_rewrite_commands(chain),
                         ["npm run pretypecheck", "npm run sync:dev-fallback"])

    def test_empty_chain_and_no_hits_mean_no_commands(self):
        self.assertEqual(dispatch.find_side_effect_rewrite_commands([]), [])
        self.assertEqual(dispatch.find_side_effect_rewrite_commands(["npm test"]), [])


class SideEffectRewriteWarningMessageTest(unittest.TestCase):
    """文案钉子：头行（条数 + 不进差集）、主建议（登记豁免 / 补写范围）、
    warn-and-continue 口径、逐条命令引用。"""

    def test_message_pins_header_suggestion_and_continue_policy(self):
        message = dispatch.side_effect_rewrite_warning_message(["npm run pretypecheck"])
        self.assertIn(HINT_HEADER + "1 条）：", message)
        self.assertIn("--side-effect-exempt-path", message)
        self.assertIn("scripts/repo-split/dev-fallback-manifest.json", message)
        self.assertIn("task_1798310733147_64", message)
        self.assertIn("不拦派单、不改写合同", message)

    def test_message_lists_every_hit_command_as_bullet(self):
        chain = ["npm run pretypecheck", "npm run sync:dev-fallback"]
        message = dispatch.side_effect_rewrite_warning_message(chain)
        for command in chain:
            self.assertIn(f"「{command}」", message)


class AssignFlowTest(unittest.TestCase):
    """派单流程级：进程内 mock discover/call，断言 stderr 与请求体 —— 绝不真连真机。"""

    def _run_assign(self, extra_argv, *, verification, allowed=("src/app",)):
        """跑一条最小合法 assign，返回 (exit_code, stderr, assign 请求体, discover 时的 stderr 快照)。"""
        calls = []

        def fake_call(base, tool, args, timeout=90):
            calls.append((tool, args))
            if tool == "stratix_task_assign":
                return {"task_id": "task_1"}
            return {}

        argv = [
            "assign", "--instance", "wsp_1", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
        ]
        for path in allowed:
            argv += ["--allowed-path", path]
        for command in verification:
            argv += ["--verification-command", command]
        argv += list(extra_argv)
        stdout = io.StringIO()
        stderr = io.StringIO()
        snapshot = {}

        def fake_discover():
            # 提示若在 discover 之前打印，此刻 stderr 里已经能看到它。
            snapshot["stderr_at_discover"] = stderr.getvalue()
            return "http://mock/mcp"

        with mock.patch.object(dispatch, "discover", side_effect=fake_discover), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                mock.patch.object(dispatch, "maybe_warn_stale_source_version"), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        assign_args = next(args for tool, args in calls if tool == "stratix_task_assign")
        return code, stderr.getvalue(), assign_args, snapshot["stderr_at_discover"]

    # ① 验收命令含已知副产物改写词形 ⇒ stderr 出提示（discover 之前，零 MCP 调用），
    #    exit 0、assign 照发、验收命令不被改写。

    def test_pretypecheck_command_prints_hint_before_discover(self):
        code, stderr, args, at_discover = self._run_assign(
            [], verification=("npm run pretypecheck",))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER, stderr)
        self.assertIn("「npm run pretypecheck」", stderr)
        self.assertIn(HINT_HEADER, at_discover)
        self.assertEqual(args["verificationCommands"], ["npm run pretypecheck"])

    def test_sync_dev_fallback_command_prints_hint_and_continues(self):
        # task_64 死因案卷命令形状：提示引用那条命令、exit 0、assign 照发。
        code, stderr, args, _ = self._run_assign([], verification=("npm run sync:dev-fallback",))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn("「npm run sync:dev-fallback」", stderr)
        self.assertEqual(args["verificationCommands"], ["npm run sync:dev-fallback"])

    # ② 零命中 ⇒ 不打印（既有派单输出零回归）。

    def test_plain_test_command_prints_no_hint(self):
        code, stderr, args, _ = self._run_assign([], verification=("npm test",))
        self.assertEqual(code, 0)
        self.assertNotIn(HINT_HEADER, stderr)
        # 本提示不改写命令；请求里的 --max-workers=2 来自 jest 削峰（task_1798589255167_17），
        # 与本提示无关。
        self.assertEqual(args["verificationCommands"], ["npm test -- --max-workers=2"])

    def test_tailed_near_relative_prints_no_hint(self):
        code, stderr, _, _ = self._run_assign(
            [], verification=("echo sync:dev-fallback-x",))
        self.assertEqual(code, 0)
        self.assertNotIn(HINT_HEADER, stderr)

    # ③ 豁免登记接线：--side-effect-exempt-path（append，可重复）落请求体；
    #    未声明 ⇒ 请求体不出键。

    def test_side_effect_exempt_path_lands_in_request_body(self):
        code, stderr, args, _ = self._run_assign(
            ["--side-effect-exempt-path", "scripts/repo-split/dev-fallback-manifest.json",
             "--side-effect-exempt-path", "scripts/gen/"],
            verification=("npm run sync:dev-fallback",))
        self.assertEqual(code, 0)
        self.assertEqual(args["sideEffectExemptPaths"],
                         ["scripts/repo-split/dev-fallback-manifest.json", "scripts/gen/"])

    def test_without_declaration_request_body_has_no_key(self):
        code, _, args, _ = self._run_assign([], verification=("npm test",))
        self.assertEqual(code, 0)
        self.assertNotIn("sideEffectExemptPaths", args)

    def test_exempt_path_requires_assign(self):
        # assign-only 参数：status 子命令带上它 ⇒ argparse 拒收 exit 2（零 MCP 调用）。
        stdout = io.StringIO()
        stderr = io.StringIO()

        def refuse_network(*_args, **_kwargs):
            raise AssertionError("不该触网 / 不该发请求")

        with mock.patch.object(dispatch, "discover", side_effect=refuse_network), \
                mock.patch.object(dispatch, "call", side_effect=refuse_network), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            # argparse 拒收走 SystemExit(2)，不是返回值。
            with self.assertRaises(SystemExit) as exited:
                dispatch.main(["status", "--instance", "wsp_1", "--task", "task_1",
                               "--side-effect-exempt-path", "scripts/"])
        self.assertEqual(exited.exception.code, 2)
        self.assertIn("--side-effect-exempt-path", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
