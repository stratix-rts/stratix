#!/usr/bin/env python3
"""钉住派单预检的「G2 空白豁免证据目录」确定性提示（task_1798315719212_72）。

背景（2026-12-26 实证 · task_1798308370278_60）：测量单交付 85 份证据转储进
reports/perf/data（proc-tree / ps 输出天然带行尾空白），派单时漏配
--whitespace-exempt-path ⇒ G2 内置空白检查（git diff --check）exit 2 ⇒
verification_failed，只能死后返修 R2 补豁免。本套件钉住入口新增的**警告级**提示：
  a. 验收命令含 `git diff --check` 词形 ∧
  b. 写范围条目 / 编组 brief 四段里出现证据型落点 ∧
  c. 已给豁免条目未前缀覆盖
  ⇒ stderr 提示 + exit 0（warn-and-continue：不拦派单、不改写合同、不进差集）。

覆盖：
  ① 流程级：a ∧ b ∧ c ⇒ 提示出现（且在 discover 之前）、exit 0、assign 照发、
     请求体不被本提示改写（whitespaceExemptPaths 键仍不出现）；
  ② 流程级：同形状但 --whitespace-exempt-path 已前缀覆盖 ⇒ 不提示（透传照旧）；
  ③ 流程级：有证据型落点但验收命令无 git diff --check ⇒ 不提示；
  ④ 纯函数级：词边界（git diff --cached --check / git diff --checksum /
     git diff --check=foo / 引号串不命中；git diff --check <range> / 管道第二段 /
     env 前缀 / 重定向命中）；
  ⑤ 纯函数级：证据型落点形态识别与 fail-open（reports/**/data、*.tsv / *.csv、
     proc-tree；中间通配 / `..` / 冒号 / `$` ⇒ 判不出 ⇒ 放行）；
  ⑥ 两段式：编组 brief 四段里的证据型落点在 brief 读到之后补扫，本地段报过的
     目录不重复报。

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


def prompt_file(content: str = "派单预检空白豁免证据目录提示自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


class GitDiffCheckWordShapeTest(unittest.TestCase):
    """判据 a 的词形：同一命令段内连续三个 word token 逐字相等 `git` `diff` `--check`。"""

    def test_plain_and_range_forms_hit(self):
        for command in ("git diff --check", "git diff --check 52c97e..HEAD",
                        "git  diff   --check"):
            with self.subTest(command=command):
                self.assertEqual(dispatch.find_git_diff_check_command([command]), command)

    def test_flag_in_between_does_not_hit(self):
        # `--cached` 夹在中间：不是 G2 内置检查的同形写法 —— 不替调用方猜。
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
    """判据 b 的形态识别：三条证据型落点形态任一命中；判不出 ⇒ None（fail-open）。"""

    def test_reports_data_directory(self):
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
        for path, expected in (
                ("reports/perf/**/*.tsv", "reports/perf"),
                ("reports/perf/data/feprod-rss-cpu.csv", "reports/perf/data"),
                ("scripts/perf/data.csv", "scripts/perf"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_proc_tree_capture_marker(self):
        for path, expected in (
                ("reports/perf/feprod-electron-r1-proc-tree.txt", "reports/perf"),
                ("reports/perf/proc-tree/r1.txt", "reports/perf/proc-tree"),
        ):
            with self.subTest(path=path):
                self.assertEqual(dispatch.evidence_dump_directory(path), expected)

    def test_non_evidence_shapes_return_none(self):
        # data 目录不在 reports 之下、普通目录、普通 glob —— 都不是证据型落点。
        for path in ("reports/perf", "reports/perf/**", "src/data", "scripts/tests",
                     "docs/rubric/**", "src/app/**/__tests__", "reports/weak-model/x.md"):
            with self.subTest(path=path):
                self.assertIsNone(dispatch.evidence_dump_directory(path))

    def test_unrecognizable_shapes_fail_open(self):
        # 中间通配（任意深度 ⇒ 不是单一前缀）、`..`、冒号、`$`、空白 ⇒ 判不出 ⇒ 放行不猜。
        for path in ("reports/*/data", "reports/perf/**/proc-tree-*.txt",
                     "reports/perf/data/..", "reports/perf/data:5",
                     "$HOME/reports/data", "reports/perf/my data"):
            with self.subTest(path=path):
                self.assertIsNone(dispatch.evidence_dump_directory(path))


class FindWhitespaceEvidenceHintsTest(unittest.TestCase):
    """判据 a ∧ b ∧ c 的纯函数组合与豁免前缀覆盖。"""

    def test_all_three_conditions_yield_hints(self):
        hints = dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK],
            ["scripts/perf", "reports/perf/data/**", "reports/weak-model"],
            [])
        self.assertEqual(hints, [{"command": GIT_DIFF_CHECK, "directory": "reports/perf/data"}])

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

    def test_no_git_diff_check_means_no_hint(self):
        self.assertEqual(dispatch.find_whitespace_evidence_hints(
            ["npm test", "npx jest src/a"], ["reports/perf/data"], []), [])

    def test_no_evidence_directory_means_no_hint(self):
        self.assertEqual(dispatch.find_whitespace_evidence_hints(
            [GIT_DIFF_CHECK], ["src/app", "scripts/tests/", "docs/rubric/**"], []), [])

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
    """文案格式对齐 compile_config_warning_message：总起 + 逐条「落点 → 建议」。"""

    def test_header_and_bullet_format(self):
        hints = [{"command": GIT_DIFF_CHECK, "directory": "reports/perf/data"},
                 {"command": GIT_DIFF_CHECK, "directory": "reports/a/data"}]
        text = dispatch.whitespace_evidence_warning_message(hints)
        lines = text.split("\n")
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith(HINT_HEADER + "2 条）："))
        self.assertIn(f"验收命令「{GIT_DIFF_CHECK}」含 git diff --check 词形", lines[0])
        self.assertIn("warn-and-continue", lines[0])
        self.assertEqual(
            lines[1],
            "  · 空白豁免：落点「reports/perf/data」→ 建议 --whitespace-exempt-path reports/perf/data/")
        self.assertEqual(
            lines[2],
            "  · 空白豁免：落点「reports/a/data」→ 建议 --whitespace-exempt-path reports/a/data/")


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

    # ① a ∧ b ∧ c ⇒ 提示出现（discover 之前）、exit 0、assign 照发、请求体不被改写。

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

    # ③ 有证据型落点但验收命令无 git diff --check ⇒ 不提示。

    def test_evidence_without_git_diff_check_prints_no_hint(self):
        code, stderr, _, _ = self._run_assign(
            [], verification=("npm test", "git diff --cached --check"),
            allowed=("reports/perf/data/**",))
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)

    def test_git_diff_check_without_evidence_prints_no_hint(self):
        # 零回归：既有派单形状（无证据型落点）输出里不出现本提示。
        code, stderr, _, _ = self._run_assign(
            [], verification=(GIT_DIFF_CHECK,), allowed=("src/app", "scripts/tests/"))
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)

    # ⑥ 两段式：编组 brief 四段在 brief 读到之后补扫；本地段报过的不重复报。

    def test_mission_brief_evidence_is_hinted_after_brief_is_read(self):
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
        # 本地段（discover 之前）扫 allowedPaths=reports/perf ⇒ 不是证据型落点 ⇒ 无提示；
        # brief 补扫段命中 reports/perf/data ⇒ 提示恰一条。
        self.assertNotIn(HINT_HEADER, at_discover)
        self.assertEqual(stderr.count(HINT_HEADER + "1 条）："), 1)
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

    def test_mission_brief_covered_by_exempt_flag_prints_no_hint(self):
        brief = {"requirements": "证据落 reports/perf/data/",
                 "acceptance": "a", "deliverables": "reports/perf/data/x.csv",
                 "constraints": "c"}
        code, stderr, _, _ = self._run_assign(
            ["--mission-id", "mission_1", "--whitespace-exempt-path", "reports/perf/data/"],
            verification=(GIT_DIFF_CHECK,), allowed=("reports/perf",), mission_brief=brief)
        self.assertEqual(code, 0)
        self.assertNotIn("空白豁免提示", stderr)


class DocstringTest(unittest.TestCase):
    """模块文档写明本提示的口径（警告级 / warn-and-continue / fail-open）。"""

    def test_module_docstring_documents_the_hint(self):
        self.assertIn("空白豁免证据目录提示", dispatch.__doc__)
        self.assertIn("warn-and-continue", dispatch.__doc__)
        self.assertIn("fail-open", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
