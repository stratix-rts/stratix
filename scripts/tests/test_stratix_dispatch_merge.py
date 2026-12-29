#!/usr/bin/env python3
"""钉住派单脚本 merge 子命令（父会话收割身份通道 · task_1798427409286_5）。

背景：父会话收割此前只有 MCP 直调一条路，而公共端点缺省身份 external:mcp 不是项目
活跃 driver ⇒ driver_not_active（2026-12-28 上午 docs 冒烟实证：收割缺父会话身份通道）。
本套件钉住脚本侧的收割通道：

覆盖：
  a) 流程级（进程内 mock discover/call，绝不真连）：
     ① merge --task-id ⇒ stratix_delivery_merge 请求体恰含 {task_id, driver}（缺省
        driver=external:xunji —— 与 assign 的 driver_claim 同一身份），不含
        instance / rescue / merge_failed / supersede 键（缺省请求形状最小）；
     ② 显式 --instance / --merge-failed ⇒ 对应键原样透传（线上键名 snake_case
        零映射：instance / rescue / merge_failed）；
     ③ merged / already_merged ⇒ 退出码 0；dirty_tree ⇒ 退出码 1 + stdout 纯 JSON
        回执 + stderr 摘要行 merge_status（stdout 不混摘要行）；
     ④ MCP 报错（如 driver_not_active）⇒ 退出码 1 + stderr 一行死因；
     ⑤ 调用超时给足 300s（合并是真实 git 动作，不吃 call 缺省 90s）；
  b) 本地门禁（discover 之前 ap.error，退出码 2，零 MCP 调用）：
     ⑥ 缺 --task-id；⑦ --rescue 与 --merge-failed 同给（对齐 MCP invalid_arguments）；
     ⑧ --wait 与 merge 同给（merge 同步返回，不等待终态）；
     ⑨ --rescue / --merge-failed 用在别的子命令上 ⇒ 只适用于 merge；
     ⑩ assign 专用旗标（--target-repo）用在 merge 上 ⇒ 只适用于 assign（既有门禁覆盖 merge）；
  c) 合同文本：模块 docstring 与 --help 写明收割身份通道（external:xunji 缺省身份、
     external:mcp 直调被拒的 why、三条窄门互斥）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_merge.py
"""
import contextlib
import importlib.util
import io
import json
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)


class MergeSubcommandTest(unittest.TestCase):
    """merge 子命令：进程内 mock discover/call，断言请求体键值与退出码 —— 绝不真连真机。"""

    def _run(self, argv, receipt=None, error=None):
        recorded = {}

        def fake_call(base, tool, args, timeout=90):
            recorded["base"] = base
            recorded["tool"] = tool
            recorded["args"] = args
            recorded["timeout"] = timeout
            if error is not None:
                raise error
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

    def test_merge_sends_task_id_and_default_driver_only(self):
        """① 缺省请求形状最小：恰 {task_id, driver}，缺省身份 external:xunji。"""
        receipt = {
            "task_id": "task_1", "status": "merged", "branch": "stratix/task_1",
            "base_commit": "abc", "merge_commit": "def", "detail": None,
            "scene": None, "audit_file": "delivery-merges-audit.jsonl",
        }
        code, stdout, stderr, recorded = self._run(
            ["merge", "--task-id", "task_1"], receipt=receipt)
        self.assertEqual(code, 0)
        self.assertEqual(recorded["tool"], "stratix_delivery_merge")
        self.assertEqual(recorded["args"], {"task_id": "task_1", "driver": "external:xunji"})
        self.assertNotIn("instance", recorded["args"])
        self.assertNotIn("rescue", recorded["args"])
        self.assertNotIn("merge_failed", recorded["args"])
        self.assertNotIn("supersede", recorded["args"])
        # ⑤ 合并是真实 git 动作：超时给足 300s。
        self.assertEqual(recorded["timeout"], 300)
        # stdout 是纯 JSON 回执；摘要行只在 stderr。
        self.assertEqual(json.loads(stdout), receipt)
        self.assertIn("merge_status: merged", stderr)
        self.assertIn("merge_commit: def", stderr)
        self.assertNotIn("detail:", stderr)

    def test_merge_passes_optional_keys_verbatim(self):
        """② 显式 --instance / --merge-failed 原样透传（线上键名 snake_case 零映射）。"""
        receipt = {"task_id": "task_2", "status": "already_merged", "detail": "幂等"}
        code, _, stderr, recorded = self._run(
            ["merge", "--task-id", "task_2", "--instance", "wsp_x", "--merge-failed"],
            receipt=receipt)
        self.assertEqual(code, 0)
        self.assertEqual(recorded["args"], {
            "task_id": "task_2",
            "driver": "external:xunji",
            "instance": "wsp_x",
            "merge_failed": True,
        })
        self.assertIn("merge_status: already_merged", stderr)
        self.assertIn("detail: 幂等", stderr)

    def test_merge_rescue_key_maps_snake_case(self):
        """②b --rescue ⇒ 请求体 rescue:true（与 MCP schema 同名零映射）。"""
        receipt = {"task_id": "task_2b", "status": "merged", "source": "failed_rescued"}
        code, _, _, recorded = self._run(
            ["merge", "--task-id", "task_2b", "--rescue"], receipt=receipt)
        self.assertEqual(code, 0)
        self.assertTrue(recorded["args"]["rescue"])
        self.assertNotIn("merge_failed", recorded["args"])
        self.assertNotIn("instance", recorded["args"])

    def test_merge_supersede_key_maps_snake_case_and_exits_zero(self):
        """②c --supersede ⇒ 请求体 supersede:true；回执 status=superseded ⇒ 退出码 0
        （supersede 快速放行道 @since task_1798560169407_3：不做真合并的终态放行）。"""
        receipt = {
            "task_id": "task_2c", "status": "superseded", "source": "superseded",
            "detail": "supersede 快速放行：不做真合并，直接记 superseded 终态",
        }
        code, stdout, stderr, recorded = self._run(
            ["merge", "--task-id", "task_2c", "--supersede"], receipt=receipt)
        self.assertEqual(code, 0)
        self.assertTrue(recorded["args"]["supersede"])
        self.assertNotIn("rescue", recorded["args"])
        self.assertNotIn("merge_failed", recorded["args"])
        self.assertEqual(json.loads(stdout), receipt)
        self.assertIn("merge_status: superseded", stderr)

    def test_merge_dirty_tree_receipt_exits_one_with_honest_json(self):
        """③ dirty_tree：非成功终态 ⇒ 退出码 1，回执照实输出不粉饰。"""
        receipt = {"task_id": "task_3", "status": "dirty_tree", "scene": "/repo",
                   "detail": "working tree 有 tracked 未提交改动，合并停手"}
        code, stdout, stderr, _ = self._run(["merge", "--task-id", "task_3"], receipt=receipt)
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(stdout), receipt)
        self.assertIn("merge_status: dirty_tree", stderr)
        self.assertIn("scene: /repo", stderr)

    def test_merge_mcp_error_exits_one_with_reason(self):
        """④ MCP 报错（driver_not_active 形态）⇒ 退出码 1 + stderr 一行死因。"""
        code, _, stderr, recorded = self._run(
            ["merge", "--task-id", "task_4"],
            error=RuntimeError('{"code": "driver_not_active", "message": "不是活跃 driver"}'))
        self.assertEqual(code, 1)
        self.assertIn("driver_not_active", stderr)
        self.assertIn("merge 失败", stderr)
        self.assertEqual(recorded["tool"], "stratix_delivery_merge")

    def test_merge_requires_task_id_before_any_mcp_call(self):
        """⑥ 缺 --task-id ⇒ discover 之前拒收（退出码 2，零副作用）。"""
        code, stderr, recorded = self._run_expects_system_exit(["merge"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("merge 需要 --task-id", stderr)

    def test_merge_rejects_rescue_and_merge_failed_together(self):
        """⑦ 两窄门同给 ⇒ 入口拒收（对齐 MCP invalid_arguments），零 MCP 调用。"""
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_5", "--rescue", "--merge-failed"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("不能同时给", stderr)

    def test_merge_rejects_supersede_with_rescue_or_merge_failed(self):
        """⑦b --supersede 与 --rescue / --merge-failed 同给 ⇒ 入口拒收（三窄门互斥，
        对齐 MCP invalid_arguments），零 MCP 调用。"""
        for other in ("--rescue", "--merge-failed"):
            code, stderr, recorded = self._run_expects_system_exit(
                ["merge", "--task-id", "task_5b", "--supersede", other])
            self.assertEqual(code, 2, other)
            self.assertNotIn("discovered", recorded)
            self.assertIn("不能同时给", stderr)

    def test_wait_is_rejected_for_merge(self):
        """⑧ merge 同步返回：--wait 与 merge 同给 ⇒ 入口拒收。"""
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_6", "--wait"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("--wait 只适用于 assign / result", stderr)

    def test_rescue_merge_failed_flags_are_merge_only(self):
        """⑨ --rescue 用在 status 上 ⇒ 只适用于 merge，零 MCP 调用。"""
        code, stderr, recorded = self._run_expects_system_exit(["status", "--rescue"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("只适用于 merge", stderr)

    def test_supersede_flag_is_merge_only(self):
        """⑨b --supersede 用在 status 上 ⇒ 只适用于 merge，零 MCP 调用。"""
        code, stderr, recorded = self._run_expects_system_exit(["status", "--supersede"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("只适用于 merge", stderr)

    def test_assign_only_flags_stay_rejected_for_merge(self):
        """⑩ --target-repo 仍是 assign 专用（既有门禁覆盖 merge），discover 之前拒收。"""
        code, stderr, recorded = self._run_expects_system_exit(
            ["merge", "--task-id", "task_7", "--target-repo", "docs"])
        self.assertEqual(code, 2)
        self.assertNotIn("discovered", recorded)
        self.assertIn("只适用于 assign", stderr)

    def test_help_and_docstring_document_harvest_identity_channel(self):
        """c) --help 与模块 docstring 写明收割身份通道与窄门口径。"""
        help_text = dispatch.parser().format_help()
        self.assertIn("--rescue", help_text)
        self.assertIn("--merge-failed", help_text)
        self.assertIn("--supersede", help_text)
        doc = dispatch.__doc__ or ""
        self.assertIn("merge --task-id", doc)
        self.assertIn("external:xunji", doc)
        self.assertIn("external:mcp", doc)
        self.assertIn("driver_not_active", doc)
        self.assertIn("收割", doc)


if __name__ == "__main__":
    unittest.main()
