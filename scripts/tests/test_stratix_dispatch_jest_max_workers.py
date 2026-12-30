#!/usr/bin/env python3
"""钉住派单验收链的 jest 削峰（task_1798589255167_17 · mission_1798589236956_27）。

背景（reports/perf/baseline-report.md 瘦身候选 #3，2026-12-30 06:15 采样）：派单验收链
跑 jest 时两个 jest-worker 各占 1325 / 1502MB、合计 CPU 306%，autopilot systemd 单元
cgroup peak 3.9G（上限 high=5G）；自动驾驶并行 3-4 车道，多条任务的验收链同时跑全量
jest 会撞顶被 OOM 杀 —— 资源上限要在撞上之前治。

口径：发给 MCP 前对验收命令链过一遍 throttle_jest_max_workers（**纯函数**）——
  ① jest 词形未带 --max-workers / --maxWorkers ⇒ 注入 --max-workers=JEST_MAX_WORKERS_INJECT：
     直接 jest 形态（npx jest / jest / node_modules/.bin/jest，允许 TMPDIR=… 与 env 前缀）
     插在 jest 可执行名**之后**；npm test / npm run test 形态经 npm 的 `--` 透传追加段尾，
     段内已有 `--` ⇒ 紧跟其后（不加第二个 `--`）；
  ② 已有 ⇒ 原样尊重不覆盖（长词形 --max-workers / --maxWorkers 两种 + jest 之后的 `-w`
     短形：jest 29.7 实测 yargs 同键先出现者赢，注入在 `-w 4` 之前会压掉用户值）；
  ③ 非 jest 词形（typecheck / tsc / python3 / bash / npm run <其它脚本> / `echo jest`）
     零改动。
注入发生 ⇒ stderr 每条命令一行（注入事实 + 值 + 注入后原文），不静默；只动「发给 MCP
的验收命令文本」这一层 —— 本地预检段读的仍是原始命令（预检门禁 / 退出码零改动）。

分词内核 _scan_command_spans 是 _tokenize_command 的同一把尺加字符跨度（插字按原串
跨度、不重拼 token）；本套件钉住跨度自洽与投影等价。

流程级用例进程内 mock discover / call（绝不真连）与 maybe_warn_stale_source_version
（它含 git fetch —— 本套件不触网）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_jest_max_workers.py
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

NOTICE_HEAD = "jest 削峰：验收命令「"
FLAG = "--max-workers=2"
# 合同手工实测命令原文（任务步骤 4）。
MANUAL_COMMAND = "TMPDIR=/tmp npx jest"
MANUAL_COMMAND_INJECTED = "TMPDIR=/tmp npx jest --max-workers=2"
# 运行时钉子形态（AGENTS.md「Stratix 派单施工」：env PATH=… 逐条前置 + npx）。
ENV_PINNED_JEST = 'env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/a --silent'
ENV_PINNED_JEST_INJECTED = ENV_PINNED_JEST.replace("npx jest", "npx jest --max-workers=2")


def prompt_file(content: str = "派单验收链 jest 削峰自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class TokenizerSpanTest(unittest.TestCase):
    """分词内核：跨度自洽（每个 token 的 [起:止] 切出来就是它自己）+ 投影等价
    （_tokenize_command == 去跨度的 _scan_command_spans）。既有预检全靠前者。"""

    CORPUS = (
        MANUAL_COMMAND, ENV_PINNED_JEST, "npx jest src/a --silent && npm run build",
        "npm run test -- --coverage", "npm test 2>&1", "npm test &> log", "npm test &>> log",
        "npx jest src/a > out.txt", "ls 1>>x", "test -n \"$(git status --porcelain)\"",
        "! npx jest src/a", "\"jest\" src/a", "echo 'sq' y", "a&&b", "a||b", "a|b", "a;b",
        "cat \"a b\"", "2> out", "> out", "", "   ", "a-b=c",
    )

    def test_spans_slice_to_their_own_text(self):
        for command in self.CORPUS:
            for text, kind, start, end in dispatch._scan_command_spans(command):
                raw = command[start:end]
                with self.subTest(command=command, token=text):
                    if kind == "operator":
                        self.assertEqual(raw, text)
                    else:
                        # 词 / 重定向目标可带一层引号（引号字符被剥掉，其余逐字）。
                        self.assertEqual(raw.replace('"', "").replace("'", ""), text)
                        self.assertLessEqual(raw.count('"') + raw.count("'"), 2)
                        self.assertLessEqual(start, end)

    def test_tokenize_command_is_the_span_projection(self):
        for command in self.CORPUS:
            with self.subTest(command=command):
                self.assertEqual(
                    dispatch._tokenize_command(command),
                    [(text, kind) for text, kind, _s, _e in dispatch._scan_command_spans(command)])


class ThrottleJestMaxWorkersTest(unittest.TestCase):
    """纯函数三态：无旗标的 jest 词形注入；已有的不覆盖；非 jest 词形零改动。"""

    # ① 直接 jest 形态：插在 jest 可执行名之后（位置参数 / 旗标 / 重定向都留在后面）。

    def test_jest_word_shapes_without_flag_get_injected_after_executable(self):
        cases = {
            "npx jest": "npx jest --max-workers=2",
            "jest": "jest --max-workers=2",
            MANUAL_COMMAND: MANUAL_COMMAND_INJECTED,
            ENV_PINNED_JEST: ENV_PINNED_JEST_INJECTED,
            "npx jest src/app/__tests__ --silent": "npx jest --max-workers=2 src/app/__tests__ --silent",
            "node_modules/.bin/jest src/a": "node_modules/.bin/jest --max-workers=2 src/a",
            "./node_modules/.bin/jest src/a": "./node_modules/.bin/jest --max-workers=2 src/a",
            "npx --no-install jest src/a": "npx --no-install jest --max-workers=2 src/a",
            "yarn jest": "yarn jest --max-workers=2",
            "pnpm exec jest src/a": "pnpm exec jest --max-workers=2 src/a",
            "\"jest\" src/a": "\"jest\" --max-workers=2 src/a",
            "! npx jest src/a": "! npx jest --max-workers=2 src/a",
            "npx jest src/a 2>&1": "npx jest --max-workers=2 src/a 2>&1",
            "npx jest src/a > out.txt": "npx jest --max-workers=2 src/a > out.txt",
            "NODE_OPTIONS=--max-old-space-size=6144 npx jest":
                "NODE_OPTIONS=--max-old-space-size=6144 npx jest --max-workers=2",
        }
        for command, expected in cases.items():
            with self.subTest(command=command):
                throttled, injections = dispatch.throttle_jest_max_workers([command])
                self.assertEqual(throttled, [expected])
                self.assertEqual(len(injections), 1)
                self.assertEqual(injections[0]["injected"], expected)

    # ② npm test 形态：经 npm 的 `--` 透传追加段尾；已有 `--` ⇒ 紧跟其后。

    def test_npm_test_shapes_get_injected_via_double_dash(self):
        cases = {
            "npm test": "npm test -- --max-workers=2",
            "npm run test": "npm run test -- --max-workers=2",
            "npm run -s test": "npm run -s test -- --max-workers=2",
            "npm test --silent": "npm test --silent -- --max-workers=2",
            "npm --silent test": "npm --silent test -- --max-workers=2",
            "npm test 2>&1": "npm test -- --max-workers=2 2>&1",
            # 已有 `--`：不加第二个（jest 侧 yargs 会把它之后当位置参数 ⇒ 限档失效）。
            "npm run test -- --coverage": "npm run test -- --max-workers=2 --coverage",
        }
        for command, expected in cases.items():
            with self.subTest(command=command):
                self.assertEqual(dispatch.throttle_jest_max_workers([command])[0], [expected])

    def test_default_value_is_the_single_knob(self):
        # 值一处可调：常量钉 "2"；传参即换值（测试不依赖常量具体数字）。
        self.assertEqual(dispatch.JEST_MAX_WORKERS_INJECT, "2")
        self.assertEqual(dispatch.throttle_jest_max_workers(["npx jest"], "3")[0],
                         ["npx jest --max-workers=3"])
        self.assertEqual(dispatch.throttle_jest_max_workers(["npm test"], "1")[0],
                         ["npm test -- --max-workers=1"])

    # ③ 已有 --max-workers / --maxWorkers ⇒ 原样尊重，零注入。

    def test_existing_workers_flag_is_respected_verbatim(self):
        for command in ("npx jest --max-workers=4 src/a", "npx jest --maxWorkers=50% src/a",
                        "npx jest --maxWorkers 3", "npx jest --max-workers 1",
                        "npm test -- --max-workers=1", "npm run test -- --maxWorkers=2 --coverage",
                        "NODE_OPTIONS=1 npx jest --maxWorkers=2"):
            with self.subTest(command=command):
                throttled, injections = dispatch.throttle_jest_max_workers([command])
                self.assertEqual(throttled, [command])
                self.assertEqual(injections, [])

    def test_existing_short_flag_after_jest_is_respected(self):
        # jest 29.7 实测：yargs 同键先出现者赢 ⇒ 注入在 `-w 4` 之前会压掉用户值；
        # 所以 jest 之后的 -w 短形（三种写法）同样按「已有」尊重。
        for command in ("npx jest -w 4", "jest -w 50%", "npx jest -w4 src/a",
                        "npx jest -w=4", "npx jest src/a -w 1"):
            with self.subTest(command=command):
                throttled, injections = dispatch.throttle_jest_max_workers([command])
                self.assertEqual(throttled, [command])
                self.assertEqual(injections, [])

    def test_npm_segment_short_flag_is_workspace_not_workers(self):
        # npm 段的 `-w` 是 workspace 旗标，不当 workers 旗标认；但带值旗标后面的脚本名
        # 认不出（`npm -w pkg test` 不注入 —— 保守不猜值表），裸 `npm test -w` 仍注入。
        self.assertEqual(dispatch.throttle_jest_max_workers(["npm -w pkg test"])[0],
                         ["npm -w pkg test"])
        self.assertEqual(dispatch.throttle_jest_max_workers(["npm test -w"])[0],
                         ["npm test -w -- --max-workers=2"])

    # ④ 非 jest 词形零改动（typecheck / python / bash / 其它 npm 脚本 / jest 不是命令词）。

    def test_non_jest_commands_untouched(self):
        for command in ("npm run typecheck", "npx tsc --noEmit",
                        ENV_PINNED_JEST.replace("npx jest", "npx tsc"),
                        "python3 -m unittest discover -s scripts/tests", "bash scripts/x.sh",
                        "npm run build:task-engine", "npm run pretypecheck",
                        "npm run sync:dev-fallback", "npm install", "npm run test:arch",
                        "npm run test:watch", "npm run test:e2e", "git diff --check",
                        "test -n \"$(git status --porcelain docs/ reports/)\""):
            with self.subTest(command=command):
                throttled, injections = dispatch.throttle_jest_max_workers([command])
                self.assertEqual(throttled, [command])
                self.assertEqual(injections, [])

    def test_jest_as_non_command_word_is_not_injected(self):
        # jest 只是参数 / 路径 / 文件名，不是命令词 ⇒ 不命中（与 _is_jest_executable 同口径）。
        for command in ("echo jest", "cat jest.config.js", "src/jest", "npx jest.config.js",
                        "echo npx jest", "mkdir -p jest", "npm run jest"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.throttle_jest_max_workers([command]), ([command], []))

    def test_wrappers_with_value_flags_are_conservatively_skipped(self):
        # `sudo -u x npx jest`：`-u x` 是带独立值的旗标，值表猜不准 ⇒ 宁可不注入。
        for command in ("sudo -u x npx jest", "sudo npx jest", "env -i npx jest"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.throttle_jest_max_workers([command]), ([command], []))

    # ⑤ 分段：按 `&&` / `||` / `|` / `;` 切段逐段判，重定向不切段。

    def test_segment_scoped_injection(self):
        cases = {
            "npx jest a && git diff --check": "npx jest --max-workers=2 a && git diff --check",
            "npm run typecheck && npx jest src/a": "npm run typecheck && npx jest --max-workers=2 src/a",
            "npm run typecheck || npx jest src/a": "npm run typecheck || npx jest --max-workers=2 src/a",
            "npx jest a | tee out": "npx jest --max-workers=2 a | tee out",
            # 第二段已有 ⇒ 只注第一段（逐段独立，显式值赢）。
            "npx jest a && npx jest b --max-workers=4":
                "npx jest --max-workers=2 a && npx jest b --max-workers=4",
            # 两段都无 ⇒ 两处注入，一条记录 count=2。
            "npx jest a && npx jest b": "npx jest --max-workers=2 a && npx jest --max-workers=2 b",
            "npx jest a; npm test": "npx jest --max-workers=2 a; npm test -- --max-workers=2",
            # `|` 两侧：左边 npm test 注入（重定向 2>&1 留在后面）；右边 tee 不是 jest 不动。
            "npm test 2>&1 | tee log": "npm test -- --max-workers=2 2>&1 | tee log",
        }
        for command, expected in cases.items():
            with self.subTest(command=command):
                throttled, injections = dispatch.throttle_jest_max_workers([command])
                self.assertEqual(throttled, [expected])
                self.assertEqual(len(injections), 1)

    def test_segment_scoped_injection_counts_every_jest_segment(self):
        _, injections = dispatch.throttle_jest_max_workers(["npx jest a && npx jest b"])
        self.assertEqual(injections[0]["count"], 2)
        _, injections = dispatch.throttle_jest_max_workers(
            ["npx jest a && npx jest b --max-workers=4"])
        self.assertEqual(injections[0]["count"], 1)

    # ⑥ 返回形状：新 list（输入不改）、记录按序、空链零行为。

    def test_returns_new_list_and_records_in_order(self):
        original = ["npm run typecheck", "npx jest", "python3 -m unittest", "npm test"]
        throttled, injections = dispatch.throttle_jest_max_workers(original)
        self.assertEqual(original, ["npm run typecheck", "npx jest", "python3 -m unittest", "npm test"])
        self.assertIsNot(throttled, original)
        self.assertEqual(throttled, ["npm run typecheck", "npx jest --max-workers=2",
                                     "python3 -m unittest", "npm test -- --max-workers=2"])
        self.assertEqual([(item["index"], item["command"], item["injected"], item["count"])
                          for item in injections], [
            (1, "npx jest", "npx jest --max-workers=2", 1),
            (3, "npm test", "npm test -- --max-workers=2", 1),
        ])
        self.assertEqual(dispatch.throttle_jest_max_workers([]), ([], []))


class JestMaxWorkersInjectionNoticeTest(unittest.TestCase):
    """文案钉子：每条被注入命令一行；含注入事实 + 值 + 常量名 + 注入后原文；多处注入标 count。"""

    def test_notice_pins_fact_value_and_injected_text_per_line(self):
        _, injections = dispatch.throttle_jest_max_workers([MANUAL_COMMAND, "npm run test -- --coverage"])
        text = dispatch.jest_max_workers_injection_notice(injections)
        lines = text.split("\n")
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith(NOTICE_HEAD + MANUAL_COMMAND + "」"))
        self.assertIn("未带 --max-workers / --maxWorkers", lines[0])
        self.assertIn(f"已注入 {FLAG}", lines[0])
        self.assertIn("JEST_MAX_WORKERS_INJECT", lines[0])
        self.assertIn("→「TMPDIR=/tmp npx jest --max-workers=2」", lines[0])
        self.assertNotIn("共 ", lines[0])
        self.assertIn("→「npm run test -- --max-workers=2 --coverage」", lines[1])

    def test_notice_marks_multiple_injection_points(self):
        _, injections = dispatch.throttle_jest_max_workers(["npx jest a && npx jest b"])
        text = dispatch.jest_max_workers_injection_notice(injections)
        self.assertEqual(text.count("\n"), 0)
        self.assertIn(f"已注入 {FLAG}（共 2 处）", text)

    def test_notice_follows_custom_value(self):
        _, injections = dispatch.throttle_jest_max_workers(["npx jest"], "3")
        self.assertIn("已注入 --max-workers=3", dispatch.jest_max_workers_injection_notice(injections, "3"))


class AssignFlowTest(unittest.TestCase):
    """派单流程级：进程内 mock discover/call，断言请求体与 stderr —— 绝不真连真机。"""

    def _run_assign(self, extra_argv, *, verification, allowed=("src/app",)):
        """跑一条最小合法 assign，返回 (exit_code, stderr, assign 请求体或 None, 调用过的工具名)。"""
        calls = []
        captured = {}

        def fake_call(base, tool, args, timeout=90):
            calls.append(tool)
            if tool == "stratix_task_assign":
                captured["args"] = dict(args)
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
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", return_value="http://mock/mcp"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                mock.patch.object(dispatch, "maybe_warn_stale_source_version"), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        return code, stderr.getvalue(), captured.get("args"), calls

    # ① 无 --max-workers 的 jest 词形 ⇒ 请求体已注入 + stderr 一行提示 + exit 0 + assign 照发。

    def test_jest_without_flag_is_injected_in_request_and_noted_on_stderr(self):
        # 合同手工实测命令原文（步骤 4）：TMPDIR=/tmp npx jest 走真实构造路径。
        code, stderr, args, calls = self._run_assign([], verification=(MANUAL_COMMAND,))
        self.assertEqual(code, 0)
        self.assertEqual(args["verificationCommands"], [MANUAL_COMMAND_INJECTED])
        self.assertIn(NOTICE_HEAD + MANUAL_COMMAND + "」", stderr)
        self.assertIn(f"→「{MANUAL_COMMAND_INJECTED}」", stderr)
        self.assertIn(f"已注入 {FLAG}", stderr)
        self.assertEqual(stderr.count("jest 削峰："), 1)
        self.assertIn("stratix_task_assign", calls)

    def test_mixed_chain_only_jest_entries_change(self):
        code, stderr, args, _ = self._run_assign(
            [], verification=("npm run typecheck", ENV_PINNED_JEST, "npm test"))
        self.assertEqual(code, 0)
        self.assertEqual(args["verificationCommands"], [
            "npm run typecheck", ENV_PINNED_JEST_INJECTED, "npm test -- --max-workers=2"])
        self.assertEqual(stderr.count("jest 削峰："), 2)
        self.assertNotIn("「npm run typecheck」未带", stderr)

    # ② 已有 ⇒ 请求体原样、零提示。

    def test_existing_flag_is_respected_in_request_and_silent(self):
        command = "npx jest --max-workers=4 src/app/__tests__"
        code, stderr, args, calls = self._run_assign([], verification=(command,))
        self.assertEqual(code, 0)
        self.assertEqual(args["verificationCommands"], [command])
        self.assertNotIn("jest 削峰", stderr)
        self.assertIn("stratix_task_assign", calls)

    # ③ 非 jest 词形 ⇒ 请求体原样、零提示。

    def test_non_jest_chain_untouched_and_silent(self):
        chain = ("npm run typecheck", "python3 -m unittest discover -s scripts/tests")
        code, stderr, args, _ = self._run_assign([], verification=chain)
        self.assertEqual(code, 0)
        self.assertEqual(args["verificationCommands"], list(chain))
        self.assertNotIn("jest 削峰", stderr)

    # ④ 预检门禁零改动：写落点越界的 jest 命令仍按**原始命令**拒派（exit 2），零写调用、零提示。
    #    （m18 起 jest 位置参数是只读引用不要求进写域，拒派形态得用写形状：重定向落点越界。）

    def test_contract_mismatch_precheck_reads_original_command(self):
        command = "npx jest src/app/__tests__/x.test.ts > src/stratix-gateway/out.json"
        code, stderr, args, calls = self._run_assign(
            [], verification=(command,), allowed=("src/app",))
        self.assertEqual(code, 2)
        self.assertIn("派单合同一致性预检", stderr)
        self.assertIn(f"命令「{command}」", stderr)
        self.assertIn("本次不派单", stderr)
        self.assertNotIn("--max-workers", stderr)
        self.assertNotIn("jest 削峰", stderr)
        self.assertIsNone(args)
        self.assertNotIn("stratix_driver_claim", calls)
        self.assertNotIn("stratix_task_assign", calls)

    # ⑤ --extra-verify-glob 追加进来的 jest 命令同样过削峰。

    def test_extra_verify_glob_jest_command_is_throttled_too(self):
        code, stderr, args, _ = self._run_assign(
            ["--extra-verify-glob", "npx jest src/b"], verification=("npm test",))
        self.assertEqual(code, 0)
        self.assertEqual(args["verificationCommands"], [
            "npm test -- --max-workers=2", "npx jest --max-workers=2 src/b"])
        self.assertEqual(stderr.count("jest 削峰："), 2)


if __name__ == "__main__":
    unittest.main()
