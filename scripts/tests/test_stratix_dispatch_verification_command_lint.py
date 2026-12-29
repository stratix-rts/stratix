#!/usr/bin/env python3
"""钉住派单预检的「验收命令词形提示」（task_1798567595020_35 · git status --porcelain 家族）。

背景（2026-12-30 实证 task_1798565207495_26）：验收命令
  test -n "$(git status --porcelain docs/ reports/)"
只看**未提交**改动；交付要求 worker 先 commit（未提交工作区交付被拒付），G2 在提交之后
跑 ⇒ 输出恒空 ⇒ 该命令恒 exit 1 ⇒ verification_failed 假红；好交付被 merge 窄门拒、
被迫整轮 R2 零内容重交付。对称形态 `test -z "$(...)"` 恒真 —— 验收失效。

口径：**warn-and-continue** —— stderr 打印、exit 0、不拦派单、不改写合同；零命中不打印
（既有派单输出零回归）。挂点两段：① 本地预检段（discover 之前，零 MCP 调用）扫
--verification-command；② --mission-id 的 brief 四段读到之后按行补扫（零新增 MCP 调用）。
判据与 MCP 侧 contract-consistency.ts 的 detectVerificationCommandLints 跨语言同源
（守卫在 src/stratix-gateway/mcp/tools/__tests__/contract-consistency-verification-lint.test.ts）。

流程级用例进程内 mock discover / call（绝不真连）与 maybe_warn_stale_source_version
（它含 git fetch —— 本套件不触网）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_verification_command_lint.py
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

HINT_HEADER = "验收命令词形提示（**不进差集**，共 "
DEAD_TASK_COMMAND = 'test -n "$(git status --porcelain docs/ reports/)"'
# 本任务自己的 brief 里就有一句禁令提到词形 —— 散文扫描对它也会提醒一次（warn-only 容忍噪声）。
BRIEF_PROHIBITION_LINE = "- `test -n \"$(git status --porcelain docs/ reports/)\"`（commit 内容为锚）"


def prompt_file(content: str = "派单预检验收命令词形提示自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class DetectorTest(unittest.TestCase):
    """纯函数判据：真机词形命中、字面量 / 非 porcelain 旗标不命中（与 MCP 侧同源的向量）。"""

    def test_real_incident_shape_hits(self):
        self.assertEqual(dispatch.find_git_status_porcelain_commands([DEAD_TASK_COMMAND]), [DEAD_TASK_COMMAND])

    def test_porcelain_family_variants_hit(self):
        for command in ("$(git status --porcelain docs/ reports/) | wc -l",
                        'git -C "$REPO" status --porcelain',
                        "git --no-optional-locks status -s",
                        "git status --short", "git status -sb", "git status --porcelain=v2 -b",
                        "npx jest src/a && git status --porcelain | wc -l",
                        'test -n "`git status --porcelain`"'):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_git_status_porcelain_commands([command]), [command])

    def test_literals_and_non_porcelain_shapes_do_not_hit(self):
        for command in ('echo "git status --porcelain"', "git status", "git log --oneline",
                        "git diff --name-only abc..HEAD", "npm run typecheck",
                        "git status --show-stash"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_git_status_porcelain_commands([command]), [])

    def test_dedupe_in_order_and_empty_chain(self):
        self.assertEqual(dispatch.find_git_status_porcelain_commands(
            ["npm test", DEAD_TASK_COMMAND, DEAD_TASK_COMMAND, "git status -s"]),
            [DEAD_TASK_COMMAND, "git status -s"])
        self.assertEqual(dispatch.find_git_status_porcelain_commands([]), [])

    def test_brief_lines_are_scanned_per_line_and_deduped(self):
        brief = ("- `npm run -s typecheck` 退出码 0；\n"
                 "  " + BRIEF_PROHIBITION_LINE + "\n"
                 + BRIEF_PROHIBITION_LINE + "\n"
                 "- `npx jest src/a`\n")
        # 同一行出现两次（trim 后相等）只报一次；无关行不报。
        self.assertEqual(dispatch.find_git_status_porcelain_lines([brief]),
                         [BRIEF_PROHIBITION_LINE])
        # 非字符串段跳过；空 / None ⇒ []。
        self.assertEqual(dispatch.find_git_status_porcelain_lines([None, 42, "", None]), [])


class MessageTest(unittest.TestCase):
    """文案钉子：词形 + 成因 + 事故出处 + 改法 + warn-and-continue。"""

    def test_header_and_bullet_for_commands(self):
        text = dispatch.verification_command_lint_warning_message([DEAD_TASK_COMMAND])
        lines = text.split("\n")
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "1 条）："))
        self.assertIn("git status --porcelain", text)
        self.assertIn("只看未提交改动", text)
        self.assertIn("非空断言恒红（假红）、空断言恒真（验收失效）", text)
        self.assertIn("task_1798565207495_26", text)
        self.assertIn("git diff --name-only <base>..HEAD", text)
        self.assertIn("warn-and-continue", text)
        self.assertIn(f"「{DEAD_TASK_COMMAND}」", lines[1])

    def test_brief_lines_are_quoted_as_brief_entries(self):
        text = dispatch.verification_command_lint_warning_message([], [BRIEF_PROHIBITION_LINE])
        self.assertTrue(text.startswith(HINT_HEADER + "1 条）："))
        self.assertIn("验收词形（brief）", text)


class AssignFlowTest(unittest.TestCase):
    """派单流程级：进程内 mock discover/call，断言 stderr 与请求体 —— 绝不真连真机。"""

    def _run_assign(self, extra_argv, *, verification=("npm test",), allowed=("src/app",),
                    mission_brief=None):
        """跑一条最小合法 assign，返回 (exit_code, stderr, assign 请求体, discover 时的 stderr 快照)。"""
        calls = []

        def fake_call(base, tool, args, timeout=90):
            calls.append((tool, args))
            if tool == "stratix_task_assign":
                return {"task_id": "task_1"}
            if tool == "stratix_mission_status":
                return {"mission": {"brief": mission_brief}} if mission_brief is not None else {}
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

    # ① 词形命中 ⇒ 提示出现（discover 之前、零 MCP 调用）、exit 0、assign 照发、命令不改写。

    def test_hit_prints_hint_before_discover_and_continues(self):
        code, stderr, args, at_discover = self._run_assign(
            [], verification=(DEAD_TASK_COMMAND,), allowed=("docs", "reports/weak-model"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn(f"「{DEAD_TASK_COMMAND}」", stderr)
        # 本地段在 discover 之前打印（零 MCP 调用）。
        self.assertIn(HINT_HEADER, at_discover)
        # warn-and-continue：assign 照发；提示不改写验收命令。
        self.assertEqual(args["verificationCommands"], [DEAD_TASK_COMMAND])

    def test_task_26_chain_warns_once_for_the_one_dead_command(self):
        # 死因案卷的验收链形态：typecheck 绿 + jest 绿 + 一条恒空探针 ⇒ 只点名那条。
        code, stderr, args, _ = self._run_assign(
            [], verification=("npm run -s typecheck", "npx jest --silent src/a", DEAD_TASK_COMMAND),
            allowed=("src", "docs", "reports/weak-model"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertEqual(stderr.count("· 验收词形："), 1)
        self.assertEqual(len(args["verificationCommands"]), 3)

    def test_verification_readonly_does_not_skip_the_lint(self):
        # --verification-readonly 只跳过「合同一致性预检」（写范围面）；本提示判的是验收命令
        # 自身的语义有效性 ⇒ 照常提醒。
        code, stderr, _, _ = self._run_assign(
            ["--verification-readonly"], verification=(DEAD_TASK_COMMAND,),
            allowed=("docs", "reports/weak-model"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER, stderr)
        self.assertIn("声明只读验收", stderr)

    # ② 无词形命中 ⇒ 不打印（既有派单输出零回归）。

    def test_no_word_form_prints_no_hint(self):
        code, stderr, _, _ = self._run_assign([], verification=("npm test", "git diff --name-only abc..HEAD"))
        self.assertEqual(code, 0)
        self.assertNotIn(HINT_HEADER, stderr)

    def test_plain_git_status_and_diff_check_do_not_hint(self):
        # `git diff --check` 是 G2 内置检查的词形（空白豁免提示会管它），本提示不扩到它。
        code, stderr, _, _ = self._run_assign(
            [], verification=("git diff --check", "git status"), allowed=("src/app",))
        self.assertEqual(code, 0)
        self.assertNotIn(HINT_HEADER, stderr)

    # ③ --mission-id 的 brief 四段补扫：brief 里命中 ⇒ 读到 brief 之后提醒、不重复本地段、派单继续。

    def test_mission_brief_hit_adds_hint_after_brief_is_read(self):
        brief = {"acceptance": "- `npm run -s typecheck` 退出码 0；\n  " + BRIEF_PROHIBITION_LINE,
                 "requirements": "只动 docs。", "deliverables": ["docs/x.md"], "constraints": ""}
        code, stderr, args, at_discover = self._run_assign(
            ["--mission-id", "mission_1"], verification=("npm test",), mission_brief=brief)
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn("验收词形（brief）", stderr)
        self.assertIn(f"`{BRIEF_PROHIBITION_LINE}`", stderr)
        # 本地段零命中 ⇒ discover 之前没有提示；brief 提示在 brief 读到之后才出现。
        self.assertNotIn(HINT_HEADER, at_discover)
        self.assertEqual(args["mission_id"], "mission_1")

    def test_mission_brief_without_word_form_prints_no_hint(self):
        brief = {"acceptance": "- `npm run typecheck`", "requirements": "只动 docs。",
                 "deliverables": ["docs/x.md"], "constraints": ""}
        code, stderr, _, _ = self._run_assign(
            ["--mission-id", "mission_1"], verification=("npm test",), mission_brief=brief)
        self.assertEqual(code, 0)
        self.assertNotIn(HINT_HEADER, stderr)

    def test_command_and_brief_hits_are_both_reported(self):
        brief = {"acceptance": "  " + BRIEF_PROHIBITION_LINE}
        code, stderr, _, _ = self._run_assign(
            ["--mission-id", "mission_1"], verification=(DEAD_TASK_COMMAND,), mission_brief=brief,
            allowed=("docs", "reports/weak-model"))
        self.assertEqual(code, 0)
        # 本地段一条（命令）+ brief 补扫一条（行）：两次打印、各 1 条。
        self.assertEqual(stderr.count(HINT_HEADER + "1 条）："), 2)
        self.assertIn("· 验收词形：命令「", stderr)
        self.assertIn("· 验收词形（brief）：", stderr)


if __name__ == "__main__":
    unittest.main()
