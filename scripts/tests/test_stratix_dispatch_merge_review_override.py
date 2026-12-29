#!/usr/bin/env python3
"""钉住派单脚本 merge 子命令的「假红裁决通道」（--review-override / --review-evidence，
@since task_1798567595020_35）。

口径（与 MCP 侧 stratix_delivery_merge 的 review_override / review_evidence 逐字一致）：
  ① 缺省请求形状不变：不带两个旗标 ⇒ 请求体恰 {task_id, driver}（+ 其它已给旗标），
     **不出现** review_override / review_evidence 键；
  ② 两个旗标同给 ⇒ review_override: True + review_evidence: <原样对象>（三字段 trim 后）；
     **只与它们自己同给**（R2 互斥口径：与 --rescue / --merge-failed / --supersede 都互斥，
     强开走法 = 只带 override 直调 —— failed 快照成形 ⇒ MCP 侧正门默认档）；
  ③ 入口门禁（全部 discover 之前、退出码 2、零副作用，对齐 MCP 侧 invalid_arguments）：
     只给 --review-override / 只给 --review-evidence / 与 --rescue 同给 / 用在别的子命令 /
     证据不是 JSON 对象 / 表外键 / 字段缺失或空白 / 字段超长（码点，含多字节）；
  ④ 回执带 review_override 事实时 stdout 纯 JSON 原样（摘要行只在 stderr）。

流程级用例进程内 mock discover/call，断言请求体键值与退出码 —— 绝不真连真机。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_merge_review_override.py
"""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

EVIDENCE = {
    "reviewer": "寻迹（父会话）",
    "sampled_scope": "docs/rubric/agent_acceptance_presets.md 全文 + docs/MCP-SPEC.md 增量",
    "reason": '验收命令 test -n "$(git status --porcelain docs/ reports/)" 在 worker 提交后恒空',
}
MERGED_RECEIPT = {
    "task_id": "task_26", "status": "merged", "source": "failed_merged",
    "branch": "stratix/task_26", "base_commit": "abc", "merge_commit": "def",
    "review_override": {"source": "review_override", "reviewer": EVIDENCE["reviewer"],
                        "sampled_scope": EVIDENCE["sampled_scope"], "reason": EVIDENCE["reason"],
                        "override_failure_code": "verification_failed"},
    "detail": None, "scene": None, "audit_file": "delivery-merges-audit.jsonl",
}


class MergeReviewOverrideTest(unittest.TestCase):
    """merge 子命令：进程内 mock discover/call，断言请求体键值与退出码 —— 绝不真连真机。"""

    def _run(self, argv, receipt=None):
        recorded = {}

        def fake_call(base, tool, args, timeout=90):
            recorded["tool"] = tool
            recorded["args"] = args
            recorded["timeout"] = timeout
            return receipt if receipt is not None else {}

        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(dispatch, "discover", return_value="http://sentinel/mcp"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        return code, stdout.getvalue(), stderr.getvalue(), recorded

    def _run_expects_system_exit(self, argv):
        """跑一条注定被本地门禁拒收的 argv：断言 SystemExit(2) 且 discover 之前就拒（零副作用）。"""
        recorded = {}

        def fake_discover(candidate_urls=None):
            recorded["discovered"] = True
            return "http://sentinel/mcp"

        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", side_effect=fake_discover), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as ctx:
                dispatch.main(argv)
        return ctx.exception.code, stderr.getvalue(), recorded

    # ① 缺省请求形状逐字不变。

    def test_default_merge_sends_no_override_keys(self):
        code, _, _, recorded = self._run(
            ["merge", "--task-id", "task_26", "--merge-failed"],
            receipt={"task_id": "task_26", "status": "merged", "source": "failed_merged"})
        self.assertEqual(code, 0)
        self.assertEqual(recorded["tool"], "stratix_delivery_merge")
        self.assertEqual(recorded["args"],
                         {"task_id": "task_26", "driver": "external:xunji", "merge_failed": True})
        self.assertNotIn("review_override", recorded["args"])
        self.assertNotIn("review_evidence", recorded["args"])

    # ② 两个旗标同给 ⇒ 键原样透传（线上键 snake 零映射）；与 --merge-failed 可同给。

    def test_override_flags_pass_through_verbatim(self):
        code, stdout, stderr, recorded = self._run(
            ["merge", "--task-id", "task_26", "--review-override",
             "--review-evidence", json.dumps(EVIDENCE, ensure_ascii=False)],
            receipt=MERGED_RECEIPT)
        self.assertEqual(code, 0)
        self.assertEqual(recorded["args"], {
            "task_id": "task_26", "driver": "external:xunji",
            "review_override": True,
            "review_evidence": {"reviewer": EVIDENCE["reviewer"],
                                "sampled_scope": EVIDENCE["sampled_scope"],
                                "reason": EVIDENCE["reason"]},
        })
        # 回执 stdout 纯 JSON 原样（override 事实在回执里看得见）；摘要行只在 stderr。
        self.assertEqual(json.loads(stdout), MERGED_RECEIPT)
        self.assertIn("merge_status: merged", stderr)
        self.assertNotIn("review_override", stderr.split("merge_status")[0])

    def test_override_without_merge_failed_also_passes(self):
        """直调默认档 + 强开：不带 --merge-failed 也照传（资格门由 MCP 侧判）。"""
        code, _, _, recorded = self._run(
            ["merge", "--task-id", "task_26", "--review-override",
             "--review-evidence", json.dumps(EVIDENCE, ensure_ascii=False)],
            receipt=MERGED_RECEIPT)
        self.assertEqual(code, 0)
        self.assertEqual(recorded["args"]["review_override"], True)
        self.assertEqual(recorded["args"]["review_evidence"]["sampled_scope"], EVIDENCE["sampled_scope"])
        self.assertNotIn("merge_failed", recorded["args"])

    def test_evidence_fields_are_trimmed(self):
        padded = {key: f"  {value}  " for key, value in EVIDENCE.items()}
        code, _, _, recorded = self._run(
            ["merge", "--task-id", "task_26", "--review-override",
             "--review-evidence", json.dumps(padded, ensure_ascii=False)],
            receipt=MERGED_RECEIPT)
        self.assertEqual(code, 0)
        self.assertEqual(recorded["args"]["review_evidence"], EVIDENCE)

    # ③ 入口门禁：discover 之前、退出码 2、零副作用。

    def test_override_without_evidence_exits_two_before_discover(self):
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_26", "--review-override"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("--review-override 与 --review-evidence 必须同给", stderr)

    def test_evidence_without_override_exits_two_before_discover(self):
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_26", "--review-evidence", json.dumps(EVIDENCE)])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("必须同给", stderr)

    def test_rescue_with_override_exits_two(self):
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_26", "--rescue", "--review-override",
             "--review-evidence", json.dumps(EVIDENCE)])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("--review-override 与 --rescue / --merge-failed / --supersede 不能同时给", stderr)

    def test_override_flags_on_other_subcommands_exit_two(self):
        for argv in (["result", "--task-id", "task_26", "--review-override",
                      "--review-evidence", json.dumps(EVIDENCE)],
                     ["status", "--review-evidence", json.dumps(EVIDENCE)]):
            with self.subTest(argv=argv):
                code, stderr, recorded = self._run_expects_system_exit(argv)
                self.assertEqual(code, 2)
                self.assertNotIn("discovered", recorded)
                self.assertIn("只适用于 merge", stderr)

    def test_bad_evidence_shapes_exit_two(self):
        bad_values = {
            "not json": "{reviewer: x}",
            "not object": '["x"]',
            "unknown key": json.dumps({**EVIDENCE, "extra": "x"}),
            "missing field": json.dumps({"reviewer": "a", "reason": "b"}),
            "blank field": json.dumps({**EVIDENCE, "reviewer": "   "}),
            "non string field": json.dumps({**EVIDENCE, "sampled_scope": 42}),
            "too long": json.dumps({**EVIDENCE, "reason": "长" * 501}),
        }
        for label, value in bad_values.items():
            with self.subTest(label=label):
                code, stderr, recorded = self._run_expects_system_exit(
                    ["merge", "--task-id", "task_26", "--review-override", "--review-evidence", value])
                self.assertEqual(code, 2)
                self.assertNotIn("discovered", recorded)
                self.assertIn("--review-evidence", stderr)

    def test_evidence_at_code_point_limit_is_accepted(self):
        """上限按码点算（含多字节）：恰好 500 个汉字放行。"""
        exact = {**EVIDENCE, "reason": "理" * 500}
        code, _, _, recorded = self._run(
            ["merge", "--task-id", "task_26", "--review-override",
             "--review-evidence", json.dumps(exact, ensure_ascii=False)],
            receipt=MERGED_RECEIPT)
        self.assertEqual(code, 0)
        self.assertEqual(len(recorded["args"]["review_evidence"]["reason"]), 500)


if __name__ == "__main__":
    unittest.main()
