#!/usr/bin/env python3
"""钉住派单预检的「G2 空白豁免证据目录」确定性提示（task_1798315719212_72；
判据扩宽 task_1798317765372_3）。

背景（2026-12-26 实证 · task_1798308370278_60）：测量单交付 85 份证据转储进
reports/perf/data（proc-tree / ps 输出天然带行尾空白），派单时漏配
--whitespace-exempt-path ⇒ G2 内置空白检查（git diff --check）exit 2 ⇒
verification_failed。该单合同只写 reports/perf、验收链无 --check 词形 ——
上一单按旧判据交付的提示对它**不触发**（reports/weak-model/
task_1798315719212_72.md §6 的如实观察）。

判据扩宽（task_1798317765372_3，父会话拍板；仍是 warn-and-continue、不拦截、
fail-open 不猜）：
  a. 验收链含 `git diff --check` 词形 **或** MCP 内置空白检查恒在（按恒真）；
  b. 证据型落点形态任一：`reports/**/data` 目录、`reports/<任一层级>/` 目录
     （新扩）、`*.tsv` / `*.csv` 转储、`proc-tree` 捕获；
  c. 豁免未前缀覆盖。
a ∧ b ∧ c ⇒ stderr 提示 + exit 0；误报取舍已裁决：warn-only 容忍噪声，不为降
误报收窄判据。

内置检查恒在的源码依据（实现注释同样写明）：交付审计主流程**无条件**调用
runCommittedWhitespaceCheck —— src/app/services/task-delivery-node.ts:1714-1715；
命令构造 `git diff --check <range>` 同文件 :1455/1468/1546；kind 常量
src/app/services/task-delivery-whitespace.ts:37。脚本侧窥见不了 gateway 登记
⇒ 判据 a 按恒真处理。

覆盖：
  ① 词形（保留）：词边界 / 引号串 / 管道段 / env 前缀 / 重定向 —— 恒真臂只影响
     「无词形时是否提示」，不放松词边界本身；
  ② 形态（四条任一）：R1 reports/**/data、R2 tsv·csv、R3 proc-tree、
     R4 reports/<任一层级>/（新扩）+ fail-open；
  ③ 判据组合（新语义）：无 --check 词形也提示（内置恒在）—— 旧语义「无词形 ⇒
     不提示」用例如实翻转，不留旧语义假绿；task_60 形状（合同只写 reports/perf）
     ⇒ 提示；给了豁免 ⇒ 不提示；
  ④ 文案两态：词形命中引用命令；仅内置触发注明「含内置检查」；
  ⑤ 两段式：brief 四段补扫语义不变（本地段报过的目录不重复报）。

流程级用例进程内 mock discover / call（绝不真连）与 maybe_warn_stale_source_version
（它含 git fetch —— 本套件不触网）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_whitespace_evidence_hint.py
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

HINT_HEADER = "空白豁免提示（**不进差集**，共 "
GIT_DIFF_CHECK = "git diff --check origin/master"
# task_1798308370278_60 死因案卷的真实形状：验收链两条都不含 --check 词形，
# 合同写范围只写 reports/ 子目录（无 data 子目录、无转储文件名）。
TASK_60_VERIFICATION = ("git diff --exit-code -- src packages",
                        "test -f reports/perf/data/feprod-r1-proc-tree.txt")
TASK_60_ALLOWED = ("scripts/perf", "reports/perf", "reports/weak-model")
# 判据 a 恒真（内置检查恒在）的证据：实现里的恒真常量（注释写明源码出处）。
BUILTIN_ALWAYS = dispatch._BUILTIN_WHITESPACE_ALWAYS_PRESENT


def prompt_file(content: str = "派单预检空白豁免证据目录提示自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class GitDiffCheckWordShapeTest(unittest.TestCase):
    """判据 a 的词形臂：同一命令段内连续三个 word token 逐字相等 `git` `diff` `--check`。

    扩宽后词形命中决定**文案引用哪条命令**（否则注明「含内置检查」）—— 词边界
    本身不放松：`--checksum` 这类同前缀旗标仍不算命中。
    """

    def test_plain_and_range_forms_hit(self):
        for command in ("git diff --check", "git diff --check 52c97e..HEAD",
                        "git  diff   --check"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_git_diff_check_command([command]), command)

    def test_flag_in_between_is_not_the_word_form(self):
        # `--cached` 夹在中间：不是 G2 内置检查的同形写法 —— 词形不命中
        # （扩宽后这类派单走恒真臂照样提示，但文案注明「含内置检查」）。
        self.assertIsNone(dispatch.find_git_diff_check_command(["git diff --cached --check"]))

    def test_same_prefix_flag_does_not_hit(self):
        # 词边界：`--checksum` / `--check=foo` 不是整词 `--check`。
        for command in ("git diff --checksum", "git diff --check=foo"):
            with self.subTest(command=command):
                self.assertIsNone(dispatch.find_git_diff_check_command([command]))

    def test_quoted_string_does_not_hit(self):
        # 引号串是一个 token（不等于 `git`）—— 打印这串字不是在跑空白检查。
        self.assertIsNone(dispatch.find_git_diff_check_command(['echo "git diff --check"']))

    def test_hits_in_second_pipeline_segment_and_after_env_prefix(self):
        for command in ("npx jest src/a && git diff --check",
                        "env PATH=x git diff --check",
                        "git diff --check > out.txt"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_git_diff_check_command([command]), command)

    def test_returns_first_hit_across_chain_and_none_when_absent(self):
        chain = ["npm test", GIT_DIFF_CHECK, "git diff --check HEAD~1"]
        self.assertEqual(dispatch.find_git_diff_check_command(chain), GIT_DIFF_CHECK)
        self.assertIsNone(dispatch.find_git_diff_check_command(["npm test", "npx jest src/a"]))


class EvidenceDumpDirectoryTest(unittest.TestCase):
    """判据 b 的形态识别：四条证据型落点形态任一命中；判不出 ⇒ None（fail-open）。"""

    def test_reports_data_directory(self):
        # R1：`reports/**/data`。
        for path, expected in (
                ("reports/perf/data", "reports/perf/data"),
                ("reports/perf/data/", "reports/perf/data"),
                ("reports/data", "reports/data"),
                ("reports/perf/data/sub", "reports/perf/data"),
                ("reports/perf/data/*.csv", "reports/perf/data"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_tsv_csv_dump_takes_parent_directory(self):
        # R2：转储文件 ⇒ 父目录。
        for path, expected in (
                ("reports/perf/**/*.tsv", "reports/perf"),
                ("reports/perf/data/feprod-rss-cpu.csv", "reports/perf/data"),
                ("scripts/perf/data.csv", "scripts/perf"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_proc_tree_capture_marker(self):
        # R3：proc-tree 捕获 ⇒ 文件取父目录、目录取自身。
        for path, expected in (
                ("reports/perf/feprod-electron-r1-proc-tree.txt", "reports/perf"),
                ("reports/perf/proc-tree/r1.txt", "reports/perf/proc-tree"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_reports_any_level_directory(self):
        # R4（task_1798317765372_3 新扩）：`reports/<任一层级>/` —— task_60 真实
        # 合同只写 reports/perf 也算候选；目录取到含 reports 段的自身前缀。
        # 旧语义下 reports/perf 等形状判 None 的断言按新语义如实翻转。
        for path, expected in (
                ("reports/perf", "reports/perf"),
                ("reports/perf/", "reports/perf"),
                ("reports/weak-model", "reports/weak-model"),
                ("reports/perf/**", "reports/perf"),
                ("src/reports/nightly", "src/reports/nightly"),
                ("/reports/perf", "/reports/perf"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_bare_reports_segment_is_itself_the_landing_zone(self):
        # 裸 `reports`（无后续段）也是 R4 落点：合同只写 reports ⇒ 整棵 reports 树
        # 都可能落证据，提醒 reports/（R4 的「含 reports 段 ⇒ 条目自身」口径）。
        self.assertEqual(dispatch.evidence_dump_directory("reports"), "reports")

    def test_non_evidence_shapes_return_none(self):
        # data 目录不在 reports 之下、普通目录、普通 glob —— 都不是证据型落点。
        # （reports/ 树已整棵算候选 —— R4 —— 相关旧断言移入 R4 用例翻转。）
        for path in ("src/data", "scripts/tests", "docs/rubric/**",
                     "src/app/**/__tests__", "src", "README.md"):
            with self.subTest(path=path):
                self.assertIsNone(dispatch.evidence_dump_directory(path))

    def test_unrecognizable_shapes_fail_open(self):
        # 非尾段的中间通配（任意深度 ⇒ 不是单一前缀）、`..`、冒号、`$`、空白 ⇒
        # 判不出 ⇒ 放行不猜。
        for path in ("reports/*/data", "reports/perf/data/..", "reports/perf/data:5",
                     "$HOME/reports/data", "reports/perf/my data"):
            with self.subTest(path=path):
                self.assertIsNone(dispatch.evidence_dump_directory(path))
        # 对照：**尾段**通配会被剥掉（`**` / `proc-tree-*.txt` 都是尾段）⇒ 落点
        # 是剥完后的 reports/perf，不算 fail-open。
        self.assertEqual(
            dispatch.evidence_dump_directory("reports/perf/**/proc-tree-*.txt"),
            "reports/perf")


class FindWhitespaceEvidenceHintsTest(unittest.TestCase):
    """判据 a ∧ b ∧ c 的纯函数组合与豁免前缀覆盖（扩宽后的新语义）。"""

    def test_builtin_presence_constant_is_true(self):
        # 判据 a 的恒真臂要有代码事实钉着：常量为真、注释写明依据文件与行号。
        self.assertTrue(BUILTIN_ALWAYS)
        source = Path(dispatch.__file__).read_text(encoding="utf-8")
        self.assertIn("_BUILTIN_WHITESPACE_ALWAYS_PRESENT", source)
        self.assertIn("task-delivery-node.ts:1714", source)
        self.assertIn("task-delivery-whitespace.ts:37", source)

    def test_all_three_conditions_yield_hints(self):
        # 词形命中 ⇒ 提示引用命令（不带 builtin 键）；R1 data 目录与 R4 子目录各报一条。
        hints = dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK],
            ["scripts/perf", "reports/perf/data/**", "reports/weak-model"],
            [])
        self.assertEqual(hints, [{"command": GIT_DIFF_CHECK,
                                  "directory": "reports/perf/data"},
                                 {"command": GIT_DIFF_CHECK,
                                  "directory": "reports/weak-model"}])

    def test_no_word_form_still_hints_via_builtin_check(self):
        # 判据 a 扩宽（task_1798317765372_3）：无 --check 词形也提示（内置恒在）。
        # 旧语义「无词形 ⇒ 不提示」的用例在此如实翻转，不留旧语义假绿。
        self.assertEqual(
            dispatch.find_whitespace_evidence_hints(
                ["npm test", "git diff --cached --check"], ["reports/perf/data"], []),
            [{"builtin": True, "directory": "reports/perf/data"}])

    def test_task_60_contract_shape_hints_reports_dirs(self):
        # task_1798308370278_60 真实合同形状：验收链无 --check 词形 + 写范围只写
        # reports/ 子目录（无 data、无转储、无 proc-tree 落点条目）⇒ 扩宽后应提示。
        hints = dispatch.find_whitespace_evidence_hints(
            list(TASK_60_VERIFICATION), list(TASK_60_ALLOWED), [])
        self.assertEqual(hints, [
            {"builtin": True, "directory": "reports/perf"},
            {"builtin": True, "directory": "reports/weak-model"},
        ])

    def test_task_60_shape_covered_by_exempt_flag_prints_nothing(self):
        # 同形状给足豁免（两目录都前缀覆盖）⇒ b ∧ c 不成立 ⇒ 不提示。
        self.assertEqual(dispatch.find_whitespace_evidence_hints(
            list(TASK_60_VERIFICATION), list(TASK_60_ALLOWED),
            ["reports/perf/", "reports/weak-model/"]), [])

    def test_task_60_shape_partially_covered_lists_only_uncovered(self):
        # 只豁免 reports/perf ⇒ reports/weak-model 仍要报。
        hints = dispatch.find_whitespace_evidence_hints(
            list(TASK_60_VERIFICATION), list(TASK_60_ALLOWED), ["reports/perf"])
        self.assertEqual([hint["directory"] for hint in hints], ["reports/weak-model"])

    def test_exempt_entry_prefix_covers_directory(self):
        # 目录条目带不带尾斜杠都算覆盖；更粗的前缀（reports/）也覆盖。
        for exempt in ("reports/xxx/data", "reports/xxx/data/", "reports/"):
            with self.subTest(exempt=exempt):
                self.assertEqual(dispatch.find_whitespace_evidence_hints(
                    [GIT_DIFF_CHECK], ["reports/xxx/data"], [exempt]), [])

    def test_exempt_entry_does_not_cover_sibling_or_deeper_entry(self):
        # `a/bc` 不压住 `a/b`；比落点更深的条目也压不住落点本身。
        for exempt in ("reports/xxx/database", "reports/xxx/data/sub"):
            with self.subTest(exempt=exempt):
                hints = dispatch.find_whitespace_evidence_hints(
                    [GIT_DIFF_CHECK], ["reports/xxx/data"], [exempt])
                self.assertEqual([hint["directory"] for hint in hints], ["reports/xxx/data"])

    def test_partial_coverage_lists_only_uncovered_directories_in_order(self):
        hints = dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK],
            ["reports/a/data", "reports/b/data", "reports/a/data/*.tsv"],
            ["reports/b/data/"])
        self.assertEqual([hint["directory"] for hint in hints], ["reports/a/data"])

    def test_no_evidence_directory_means_no_hint_even_with_builtin(self):
        # 判据 b 仍是闸门：写范围里没有任何证据型落点 ⇒ 判据 a 恒真也不提示
        # （零回归：普通业务单的派单输出不被本提示打扰）。
        self.assertEqual(dispatch.find_whitespace_evidence_hints(
            ["npm test"], ["src/app", "scripts/tests/", "docs/rubric/**"], []), [])

    def test_brief_free_text_is_scanned_for_path_like_tokens(self):
        hints = dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK],
            ["把 proc-tree 捕获落到 reports/perf/data/ 下，rss 写 reports/perf/data/feprod.csv。"],
            [])
        self.assertEqual([hint["directory"] for hint in hints], ["reports/perf/data"])

    def test_non_string_entries_are_skipped(self):
        self.assertEqual(dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK], [None, 42, "reports/perf/data"], []),
            [{"command": GIT_DIFF_CHECK, "directory": "reports/perf/data"}])


class MissionBriefTextsTest(unittest.TestCase):
    """brief 四段抽取：只取字符串段；brief 不是 dict ⇒ []。"""

    def test_extracts_four_string_sections(self):
        brief = {"requirements": "r", "acceptance": "a", "deliverables": "d",
                 "constraints": "c", "title": "t"}
        self.assertEqual(dispatch.mission_brief_texts(brief), ["r", "a", "d", "c"])

    def test_skips_non_string_sections_and_non_dict(self):
        self.assertEqual(dispatch.mission_brief_texts(
            {"requirements": "r", "deliverables": ["x"]}), ["r"])
        self.assertEqual(dispatch.mission_brief_texts(None), [])
        self.assertEqual(dispatch.mission_brief_texts("text"), [])


class WarningMessageTest(unittest.TestCase):
    """文案格式对齐 compile_config_warning_message：总起 + 逐条「落点 → 建议」。

    扩宽后触发原因两态：词形命中引用命令；仅内置触发注明「含内置检查」。
    """

    def test_header_and_bullet_format_for_word_form_hits(self):
        hints = [{"command": GIT_DIFF_CHECK, "directory": "reports/perf/data"},
                 {"command": GIT_DIFF_CHECK, "directory": "reports/a/data"}]
        text = dispatch.whitespace_evidence_warning_message(hints)
        lines = text.split("\n")
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "2 条）："))
        self.assertIn(f"验收命令「{GIT_DIFF_CHECK}」含 git diff --check 词形", lines[0])
        self.assertNotIn("含内置检查", lines[0])
        self.assertIn("warn-and-continue", lines[0])
        self.assertEqual(
            lines[1],
            "  · 空白豁免：落点「reports/perf/data」→ 建议 --whitespace-exempt-path reports/perf/data/")
        self.assertEqual(
            lines[2],
            "  · 空白豁免：落点「reports/a/data」→ 建议 --whitespace-exempt-path reports/a/data/")

    def test_builtin_trigger_names_builtin_check_and_not_a_command(self):
        hints = [{"builtin": True, "directory": "reports/perf"}]
        text = dispatch.whitespace_evidence_warning_message(hints)
        lines = text.split("\n")
        self.assertEqual(len(lines), 2)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "1 条）："))
        self.assertIn("MCP 内置空白检查恒在", lines[0])
        self.assertIn("含内置检查", lines[0])
        self.assertNotIn("验收命令「", lines[0])
        self.assertIn("warn-and-continue", lines[0])
        self.assertEqual(
            lines[1],
            "  · 空白豁免：落点「reports/perf」→ 建议 --whitespace-exempt-path reports/perf/")

    def test_task_60_shape_message_reads_as_builtin_triggered(self):
        # task_60 形状的整段文案：内置触发 + 两目录逐条建议。
        hints = dispatch.find_whitespace_evidence_hints(
            list(TASK_60_VERIFICATION), list(TASK_60_ALLOWED), [])
        text = dispatch.whitespace_evidence_warning_message(hints)
        self.assertIn("含内置检查", text.split("\n")[0])
        self.assertIn("· 空白豁免：落点「reports/perf」", text)
        self.assertIn("· 空白豁免：落点「reports/weak-model」", text)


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

    # ① 词形命中（a 的词形臂 ∧ b ∧ c）⇒ 提示出现（discover 之前）、exit 0、
    #    assign 照发、请求体不被改写。

    def test_hit_prints_hint_before_discover_and_continues(self):
        code, stderr, args, at_discover = self._run_assign(
            [], verification=(GIT_DIFF_CHECK,), allowed=("scripts/perf", "reports/perf/data/**"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn("  · 空白豁免：落点「reports/perf/data」"
                      "→ 建议 --whitespace-exempt-path reports/perf/data/", stderr)
        # 本地段在 discover 之前打印（零 MCP 调用）。
        self.assertIn(HINT_HEADER, at_discover)
        # warn-and-continue：assign 照发；提示不改写合同 —— 豁免键仍不出现。
        self.assertNotIn("whitespaceExemptPaths", args)

    def test_hit_lists_each_uncovered_directory_once(self):
        code, stderr, _, _ = self._run_assign(
            [], verification=(GIT_DIFF_CHECK,),
            allowed=("reports/perf/data", "reports/a/data/*.csv", "reports/perf/data"))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "2 条）：", stderr)
        self.assertEqual(stderr.count("· 空白豁免：落点「reports/perf/data」"), 1)

    # ② 同形状但 --whitespace-exempt-path 已前缀覆盖 ⇒ 不提示（透传照旧）。

    def test_covered_by_exempt_flag_prints_no_hint(self):
        code, stderr, args, _ = self._run_assign(
            ["--whitespace-exempt-path", "reports/xxx/data"],
            verification=(GIT_DIFF_CHECK,), allowed=("reports/xxx/data/**",))
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)
        # 旗标既有行为不动：trim 后原样透传到顶层键。
        self.assertEqual(args["whitespaceExemptPaths"], ["reports/xxx/data"])

    # ③ 判据 a 扩宽后的翻转用例：验收链无 --check 词形 ⇒ 旧语义不提示、
    #    新语义（内置恒在）应提示，且文案注明「含内置检查」。

    def test_builtin_check_hints_without_word_form(self):
        code, stderr, args, _ = self._run_assign(
            [], verification=("npm test", "git diff --cached --check"),
            allowed=("reports/perf/data/**",))
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER + "1 条）：", stderr)
        self.assertIn("含内置检查", stderr)
        # 本提示没引用任何命令（引用形态是「…」含 git diff --check 词形）—— 不能用泛化的
        # 「验收命令「」判：jest 削峰提示（task_1798589255167_17）同样以「验收命令「…」」引用命令。
        self.assertNotIn("」含 git diff --check 词形", stderr)
        # warn-and-continue：assign 照发，请求体不被本提示改写。
        self.assertNotIn("whitespaceExemptPaths", args)

    def test_word_form_without_evidence_prints_no_hint(self):
        # 判据 b 仍是闸门：无证据型落点 ⇒ 不提示（零回归：普通业务单输出零打扰）。
        code, stderr, _, _ = self._run_assign(
            [], verification=(GIT_DIFF_CHECK,), allowed=("src/app", "scripts/tests/"))
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)

    # ④ task_60 形状（task_1798308370278_60 死因案卷的合同原样）：无 --check 命令、
    #    合同只写 reports/perf ⇒ 应提示；给足豁免 ⇒ 不提示。

    def test_task_60_shape_hints_before_discover_and_continues(self):
        code, stderr, args, at_discover = self._run_assign(
            [], verification=TASK_60_VERIFICATION, allowed=TASK_60_ALLOWED)
        self.assertEqual(code, 0)
        # 本地段（discover 之前）就提示 —— R4 形态：reports/perf 与 reports/weak-model。
        self.assertIn(HINT_HEADER + "2 条）：", at_discover)
        self.assertEqual(stderr.count(HINT_HEADER), 1)
        self.assertIn("· 空白豁免：落点「reports/perf」"
                      "→ 建议 --whitespace-exempt-path reports/perf/", stderr)
        self.assertIn("· 空白豁免：落点「reports/weak-model」"
                      "→ 建议 --whitespace-exempt-path reports/weak-model/", stderr)
        # 触发原因是内置检查（验收链两条都不含 --check 词形）。
        self.assertIn("含内置检查", stderr)
        # warn-and-continue：assign 照发，请求体不被本提示改写。
        self.assertNotIn("whitespaceExemptPaths", args)

    def test_task_60_shape_covered_by_exempt_flags_prints_no_hint(self):
        code, stderr, args, _ = self._run_assign(
            ["--whitespace-exempt-path", "reports/perf/",
             "--whitespace-exempt-path", "reports/weak-model/"],
            verification=TASK_60_VERIFICATION, allowed=TASK_60_ALLOWED)
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)
        # 旗标既有行为不动：trim 后按序透传到顶层键。
        self.assertEqual(args["whitespaceExemptPaths"],
                         ["reports/perf/", "reports/weak-model/"])

    # ⑤ 两段式：编组 brief 四段在 brief 读到之后补扫；本地段报过的目录不重复报。
    #    （扩宽后本地段对 reports/ 子目录本身也会提示 —— ⑥ 第一例按新语义改写。）

    def test_mission_brief_evidence_adds_hint_after_brief_is_read(self):
        brief = {
            "requirements": "测量证据落点 reports/perf/data/（proc-tree 捕获与 rss 采样转储）",
            "acceptance": "以主报告为准",
            "deliverables": "reports/perf/data/rounds.csv",
            "constraints": "验收以主报告为准",
        }
        code, stderr, args, at_discover = self._run_assign(
            ["--mission-id", "mission_1"], verification=(GIT_DIFF_CHECK,),
            allowed=("reports/perf",), mission_brief=brief)
        self.assertEqual(code, 0)
        # 本地段（discover 之前）扫 allowedPaths=reports/perf ⇒ R4 命中 ⇒ 先提示。
        self.assertIn(HINT_HEADER + "1 条）：", at_discover)
        # brief 补扫段命中 reports/perf/data（本地段没报过的目录）⇒ 再提示一段；
        # 两段各报各的目录，reports/perf 不重复报。
        self.assertEqual(stderr.count(HINT_HEADER), 2)
        self.assertEqual(stderr.count("· 空白豁免：落点「reports/perf」"), 1)
        self.assertEqual(stderr.count("· 空白豁免：落点「reports/perf/data」"), 1)
        self.assertNotIn("whitespaceExemptPaths", args)

    def test_mission_brief_does_not_repeat_directory_hinted_locally(self):
        brief = {"requirements": "证据落 reports/perf/data/",
                 "acceptance": "a", "deliverables": "reports/perf/data/x.csv",
                 "constraints": "c"}
        code, stderr, _, at_discover = self._run_assign(
            ["--mission-id", "mission_1"], verification=(GIT_DIFF_CHECK,),
            allowed=("reports/perf/data",), mission_brief=brief)
        self.assertEqual(code, 0)
        self.assertIn(HINT_HEADER, at_discover)
        self.assertEqual(stderr.count(HINT_HEADER), 1)
        self.assertEqual(stderr.count("· 空白豁免：落点「reports/perf/data」"), 1)

    def test_mission_brief_covered_by_coarse_exempt_flag_prints_no_hint(self):
        # 扩宽后 allowed=reports/perf 本身就是 R4 落点 ⇒ 豁免也要给到这一级
        # （更粗的前缀 reports/perf/ 同时压住其下 reports/perf/data）。
        brief = {"requirements": "证据落 reports/perf/data/",
                 "acceptance": "a", "deliverables": "reports/perf/data/x.csv",
                 "constraints": "c"}
        code, stderr, args, _ = self._run_assign(
            ["--mission-id", "mission_1", "--whitespace-exempt-path", "reports/perf/"],
            verification=(GIT_DIFF_CHECK,), allowed=("reports/perf",), mission_brief=brief)
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)
        self.assertEqual(args["whitespaceExemptPaths"], ["reports/perf/"])


class DocstringTest(unittest.TestCase):
    """模块文档写明本提示的口径（警告级 / warn-and-continue / fail-open / 内置恒在）。"""

    def test_module_docstring_documents_the_hint(self):
        self.assertIn("空白豁免证据目录提示", dispatch.__doc__)
        self.assertIn("warn-and-continue", dispatch.__doc__)
        self.assertIn("fail-open", dispatch.__doc__)
        self.assertIn("task_1798317765372_3", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
