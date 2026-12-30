#!/usr/bin/env python3
"""钉住派单预检的「tsc 验收需先构建 dist」前置提示（task_1798319735414_9）。

背景（2026-12-27 双实证）：
  task_1798317732446_1 —— 验收命令 `npx tsc --noEmit` exit 2：任务工作区缺
  packages/task-engine/dist 时，@stratix-rts/task-engine 的包解析落到源码
  packages/task-engine/src/index.ts，越 app 侧 tsconfig rootDir
  （TS6059: File ... is not under 'rootDir'）；父会话在同一工作区补跑
  `npm run build:task-engine` 后同一条 tsc 命令 0 错 —— 死于验收链缺前置构建。
  task_1798319598398_7 —— R2 血统单同样死于裸 `npx tsc --noEmit`：本仓
  tsconfig.json rootDir=src 且 paths 把 @stratix-rts/task-engine 钉进
  packages/task-engine/src，裸跑必报 TS6059；权威门禁是 npm run typecheck
  （pretypecheck → sync:dev-fallback → build:task-engine →
  tsc -p tsconfig.typecheck.json，master exit 0 实证）。

口径：判据**复用 find_compile_config_hints 的命中，不新造**——编译配置面提示
（\\b(?:typecheck|tsc|jest)\\b 词形）触发时才考察本提示；其中只有 tsc /
typecheck 词形命中才追加（同族正则 \\b(?:tsc|typecheck)\\b，同词边界、去掉 jest
分支）；jest-only 命中不追加；tsc/typecheck 与 jest 都命中时追加。
**warn-and-continue**：stderr 打印、exit 0、不拦派单、不改写合同；零命中 ⇒
不打印（既有派单输出零回归）。

流程级用例进程内 mock discover / call（绝不真连）与 maybe_warn_stale_source_version
（它含 git fetch —— 本套件不触网）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_tsc_dist_build_hint.py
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

HINT_HEADER = "tsc dist 构建前置提示（**不进差集**，共 "
COMPILE_HEADER = "编译配置面提示（**不进差集**，共 "
DEAD_TASK_TSC = ('env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc --noEmit')


def prompt_file(content: str = "派单预检 tsc dist 构建前置提示自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class FindTscDistBuildCommandsTest(unittest.TestCase):
    """纯函数判据：复用编译配置面命中面，按 tsc / typecheck 词形复判（按序去重语义与
    find_compile_config_hints 同形 —— 逐条命令整条判，词边界不放松）。"""

    def test_tsc_and_typecheck_word_shapes_hit(self):
        for command in ("npx tsc --noEmit", "npm run typecheck",
                        "npm run -s typecheck", "npx tsc --noEmit && npx jest src/a",
                        "npx jest src/a && npx tsc --noEmit"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_tsc_dist_build_commands([command]),
                                 [command])

    def test_task_1798317732446_1_env_prefixed_command_hits(self):
        # 死因案卷的验收命令原样（env 前缀不影响词形命中）。
        self.assertEqual(dispatch.find_tsc_dist_build_commands([DEAD_TASK_TSC]),
                         [DEAD_TASK_TSC])

    def test_returns_each_hit_in_order_across_chain(self):
        chain = ["npm test", "npx tsc --noEmit", "npm run typecheck"]
        self.assertEqual(dispatch.find_tsc_dist_build_commands(chain),
                         ["npx tsc --noEmit", "npm run typecheck"])

    def test_word_boundary_rejects_substring_only_commands(self):
        # 词边界口径与 find_compile_config_hints 一致：只含子串的命令不命中
        # （build:task-engine 里没有独立的 tsc / typecheck 词形）。
        for command in ("npm run build:task-engine", "npm test", "echo build:task-engine"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_tsc_dist_build_commands([command]), [])

    def test_jest_only_chain_does_not_match(self):
        # jest 词形属于编译配置面但不属于本提示：jest-only 不追加。
        for command in ("npx jest", "npx jest src/app/__tests__",
                        "npx jest src/a && npm test"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_tsc_dist_build_commands([command]), [])

    def test_empty_chain_and_no_hits_mean_no_commands(self):
        # 零命中（含空验收链）⇒ [] ⇒ 调用点不打印（零回归）。
        self.assertEqual(dispatch.find_tsc_dist_build_commands([]), [])
        self.assertEqual(dispatch.find_tsc_dist_build_commands(["npm test"]), [])


class TscDistBuildWarningMessageTest(unittest.TestCase):
    """文案钉子：主建议 = npm run typecheck；勿裸跑 npx tsc --noEmit + 根因 + 双出处。

    文案要点来自追加指令（父会话实锤 task_1798319598398_7）与原始任务
    （task_1798317732446_1）：格式对齐 compile_config_warning_message。
    """

    def test_message_pins_main_suggestion_and_bare_tsc_warning(self):
        text = dispatch.tsc_dist_build_warning_message(["npx tsc --noEmit"])
        lines = text.split("\n")
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "1 条）："))
        # ① 主建议：验收链用 npm run typecheck（自带 build:task-engine 前置与
        #    专用 tsconfig.typecheck.json）。
        self.assertIn("验收链用 npm run typecheck", text)
        self.assertIn("build:task-engine 前置与专用 tsconfig.typecheck.json", text)
        # ② 勿裸跑 npx tsc --noEmit：本仓 tsconfig.json rootDir+paths 必报 TS6059
        #    （task_1798319598398_7 实证）。
        self.assertIn("勿裸跑 npx tsc --noEmit", text)
        self.assertIn("rootDir+paths", text)
        self.assertIn("task_1798319598398_7", text)
        # ③ 根因一行 + 出处 task_1798317732446_1。
        self.assertIn("packages/task-engine/src", text)
        self.assertIn("越 app tsconfig rootDir（TS6059，task_1798317732446_1）", text)
        self.assertIn("task_1798317732446_1", text)
        # ④ warn-and-continue 口径与逐条命令引用。
        self.assertIn("warn-and-continue", text)
        self.assertIn("「npx tsc --noEmit」", text)

    def test_message_lists_every_hit_command_as_bullet(self):
        commands = ["npx tsc --noEmit", "npm run typecheck"]
        text = dispatch.tsc_dist_build_warning_message(commands)
        lines = text.split("\n")
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "2 条）："))
        self.assertIn("「npx tsc --noEmit」", lines[1])
        self.assertIn("「npm run typecheck」", lines[2])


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

    # ① 验收命令含 npx tsc --noEmit ⇒ 编译配置面提示出现，且其后追加 build 前置提示。

    def test_tsc_command_prints_compile_hint_then_build_hint_before_discover(self):
        code, stderr, args, at_discover = self._run_assign(
            [], verification=("npx tsc --noEmit",))
        self.assertEqual(code, 0)
        self.assertIn(COMPILE_HEADER, stderr)
        self.assertIn(HINT_HEADER, stderr)
        # build 前置提示追加在编译配置面提示**之后**（且都在 discover 之前 —— 零 MCP 调用）。
        self.assertLess(stderr.index(COMPILE_HEADER), stderr.index(HINT_HEADER))
        self.assertIn(COMPILE_HEADER, at_discover)
        self.assertIn(HINT_HEADER, at_discover)
        # warn-and-continue：assign 照发；提示不改写验收命令。
        self.assertEqual(args["verificationCommands"], ["npx tsc --noEmit"])

    def test_task_1798317732446_1_shape_hints_and_continues(self):
        # 死因案卷原样命令（env 前缀 + 裸 tsc）：提示引用那条命令、exit 0、assign 照发。
        code, stderr, args, _ = self._run_assign([], verification=(DEAD_TASK_TSC,))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn(f"「{DEAD_TASK_TSC}」", stderr)
        self.assertEqual(args["verificationCommands"], [DEAD_TASK_TSC])

    def test_typecheck_command_also_appends_build_hint(self):
        # typecheck 词形同样追加（它已自带构建前置，提示仍给出主建议口径，warn-only）。
        code, stderr, _, _ = self._run_assign([], verification=("npm run typecheck",))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER, stderr)
        self.assertIn("验收链用 npm run typecheck", stderr)

    # ② 验收命令仅含 npx jest ⇒ 编译配置面提示照旧（既有行为不变），无 build 前置提示行。

    def test_jest_only_keeps_compile_hint_but_no_build_hint(self):
        code, stderr, args, _ = self._run_assign([], verification=("npx jest",))
        self.assertEqual(code, 0)
        # 既有行为不变：编译配置面提示照打印。
        self.assertIn(COMPILE_HEADER, stderr)
        # 本提示不追加：jest-only 命中不受影响。请求里的 --max-workers=2 来自 jest 削峰
        # （task_1798589255167_17，注入在 jest 可执行名之后），不是本提示改写的。
        self.assertNotIn(HINT_HEADER, stderr)
        self.assertEqual(args["verificationCommands"], ["npx jest --max-workers=2"])

    def test_mixed_tsc_and_jest_chain_appends_build_hint(self):
        # tsc/typecheck 与 jest 都命中 ⇒ 追加（以实现的判据为准：逐条命令含
        # tsc / typecheck 词形即追加，jest 词形不排除）。
        code, stderr, _, _ = self._run_assign(
            [], verification=("npx jest src/app/__tests__", "npx tsc --noEmit"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn("「npx tsc --noEmit」", stderr)

    # ③ 无词形命中 ⇒ 两者都不打印（既有派单输出零回归）。

    def test_no_word_form_prints_neither_hint(self):
        code, stderr, _, _ = self._run_assign([], verification=("npm test",))
        self.assertEqual(code, 0)
        self.assertNotIn(COMPILE_HEADER, stderr)
        self.assertNotIn(HINT_HEADER, stderr)

    def test_empty_command_chain_yields_no_hints(self):
        # 无验收命令（空链）⇒ 两判据都零命中 ⇒ 都不打印（纯函数级：assign 入口
        # argparse 强制至少一条 --verification-command，空链形态由纯函数钉住）。
        self.assertEqual(dispatch.find_compile_config_hints([]), [])
        self.assertEqual(dispatch.find_tsc_dist_build_commands([]), [])


if __name__ == "__main__":
    unittest.main()
