#!/usr/bin/env python3
"""仓落点预检钉子（task_1798586015494_5 · mission_1798582251273_31）。

背景（实证 mission_1798580310948_3）：合同的 allowedPaths 在目标实例检出里一条
都不存在 —— 派单链全绿放行，worker 领单后对着空仓无处下笔，阻塞 ~3.5 分钟即终态
（零交付），白烧一轮派发。本套件钉住派单侧的仓落点预检：

  ① --target-repo world 且合同写范围（显式 + 派生 __tests__ + 自评缺省）在
     --instance 登记检出里**全部**不存在 ⇒ 拒派（exit 2）：一行死因点名
     「这些路径在该实例的仓里不存在，是否派错实例/仓」，零写副作用
     （只读 stratix_project_list，不 driver_claim、不建单不派活）；
  ② 部分存在 ⇒ 放行 + stderr 一行 warning（fail-open 不拦）；
  ③ 前缀条目（尾缀 /** / 裸目录）探其根段：根段在 ⇒ 放行；
  ④ 检出根解析不出（读口失败 / 未登记 / 非活跃 / checkout_path 缺失或盘上
     不存在）⇒ 整段跳过（fail-open，不新增派单失败面，stderr 留痕）；
  ⑤ 正常仓（路径都在）⇒ 零警告通过（stderr 无仓落点行）；
  ⑥ --skip-checkout-scope-precheck ⇒ 显式跳过（留痕一行，连读口都不调）；
  ⑦ 闸只认 world：server / docs / 不带 target_repo 不进闸（零新增 MCP 调用）；
  ⑧ 续 WIP（--continue-from-task-id）整段跳过。

读口钉子：stratix_project_list 按 project_id **直查**实例 id 原值；未命中走
**显式**迁移映射（wsp_sandbox / wsp_demo → stratix），**不做** wsp_ 前缀通配。

跑法（零第三方依赖，python3 直接跑）：

    python3 scripts/tests/test_stratix_dispatch_checkout_scope.py
"""
import contextlib
import importlib.util
import io
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

REJECT_PHRASE = "这些路径在该实例的仓里不存在"
WRONG_TARGET_PHRASE = "派错实例/仓"
SKIP_TRACE = "# 仓落点预检跳过"
WARNING_HEADER = "# 仓落点预检警告"
PRECHECK_MARK = "仓落点预检"


def prompt_file(content: str = "派单仓落点预检自测") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


def make_checkout(*relative_paths: str) -> str:
    """造一个临时「实例检出」：按给定 repo-relative 路径建目录（跑完即清）。"""
    root = tempfile.mkdtemp(prefix="stratix-dispatch-checkout-scope-")
    for relative in relative_paths:
        (Path(root) / relative).mkdir(parents=True, exist_ok=True)
    return root


def listing_for(checkout_path, project_id="wsp_world", status="active"):
    """stratix_project_list 的回执形状（与 MCP 侧 projectView 同形：snake_case）。"""
    return {"projects": [{"project_id": project_id,
                          "checkout_path": checkout_path,
                          "status": status}]}


class PureFunctionTest(unittest.TestCase):
    """纯函数：探测、读口、文案、进闸词表。"""

    def setUp(self):
        self.root = make_checkout("src/app", "docs/rubric")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def test_probe_present_and_missing_split(self):
        present, missing = dispatch.probe_allowed_paths_against_checkout(
            ["src/app", "reports/weak-model"], self.root)
        self.assertEqual(present, ["src/app"])
        self.assertEqual(missing, ["reports/weak-model"])

    def test_probe_file_entry_and_prefix_root_segment(self):
        (Path(self.root) / "src" / "app" / "cli.ts").write_text("x\n", encoding="utf-8")
        present, missing = dispatch.probe_allowed_paths_against_checkout(
            ["src/app/cli.ts", "docs/**", "reports/**"], self.root)
        self.assertEqual(present, ["src/app/cli.ts", "docs/**"])
        self.assertEqual(missing, ["reports/**"])

    def test_probe_bare_glob_means_repo_root(self):
        present, missing = dispatch.probe_allowed_paths_against_checkout(["**"], self.root)
        self.assertEqual(present, ["**"])
        self.assertEqual(missing, [])

    def test_probe_skips_invalid_entries(self):
        # 非法条目（绝对路径 / .. 段 / .git）不计入探测 —— 裁决权在 MCP 路径合法性。
        present, missing = dispatch.probe_allowed_paths_against_checkout(
            ["/abs/path", "a/../b", ".git/config", "src/app"], self.root)
        self.assertEqual(present, ["src/app"])
        self.assertEqual(missing, [])

    def test_probe_dedupes_and_keeps_original_order(self):
        present, missing = dispatch.probe_allowed_paths_against_checkout(
            ["src/app", "src/app", "nope", "nope"], self.root)
        self.assertEqual(present, ["src/app"])
        self.assertEqual(missing, ["nope"])

    def test_probe_tolerates_none(self):
        self.assertEqual(
            dispatch.probe_allowed_paths_against_checkout(None, self.root), ([], []))

    def test_read_resolves_direct_hit_by_instance_id(self):
        # world 项目按 projectId=实例 id 字面量直登 ⇒ 直查原值命中；只调一次只读读口。
        calls = []

        def fake_call(base, tool, args, timeout=90):
            calls.append(tool)
            return listing_for(self.root)

        with mock.patch.object(dispatch, "call", side_effect=fake_call):
            resolved = dispatch.project_checkout_path_for_instance(
                "http://mock/mcp", "wsp_world")
        self.assertEqual(resolved, self.root)
        self.assertEqual(calls, ["stratix_project_list"])

    def test_read_falls_back_to_explicit_legacy_map_only(self):
        # 未直查命中 ⇒ 显式迁移映射回落（wsp_sandbox → stratix）；
        # 未登记的 wsp_* **不**走前缀通配（wsp_custom 拿不到 stratix 条目）。
        with mock.patch.object(dispatch, "call", return_value=listing_for(self.root, "stratix")):
            self.assertEqual(
                dispatch.project_checkout_path_for_instance("http://mock/mcp", "wsp_sandbox"),
                self.root)
            self.assertIsNone(
                dispatch.project_checkout_path_for_instance("http://mock/mcp", "wsp_custom"))

    def test_read_rejects_inactive_missing_or_ghost_checkout(self):
        cases = [
            listing_for(self.root, status="archived"),
            {"projects": [{"project_id": "wsp_world", "status": "active"}]},
            listing_for("/nonexistent/checkout/ghost"),
            listing_for("   "),
            {},
            {"projects": "not-a-list"},
        ]
        for listing in cases:
            with self.subTest(listing=listing):
                with mock.patch.object(dispatch, "call", return_value=listing):
                    self.assertIsNone(dispatch.project_checkout_path_for_instance(
                        "http://mock/mcp", "wsp_world"))

    def test_read_swallows_tool_failure(self):
        # 读口失败（工具报错）⇒ None ⇒ 调用方整段跳过（fail-open，不新增失败面）。
        with mock.patch.object(dispatch, "call",
                               side_effect=RuntimeError("stratix_project_list 失败")):
            self.assertIsNone(dispatch.project_checkout_path_for_instance(
                "http://mock/mcp", "wsp_world"))

    def test_violation_message_names_paths_and_question(self):
        message = dispatch.checkout_missing_scope_violation_message(
            "wsp_world", self.root, ["reports/weak-model", "docs/rubric/**"])
        self.assertIn(PRECHECK_MARK, message)
        self.assertIn(REJECT_PHRASE, message)
        self.assertIn(WRONG_TARGET_PHRASE, message)
        self.assertIn("wsp_world", message)
        self.assertIn(self.root, message)
        self.assertIn("reports/weak-model", message)
        self.assertIn("docs/rubric/**", message)
        # 零写副作用声明 + 可操作核对指引（--instance / --target-repo）。
        self.assertIn("不 driver_claim、不建单不派活", message)
        self.assertIn("--instance", message)
        self.assertIn("--target-repo", message)
        self.assertNotIn("\n", message)

    def test_warning_message_is_non_blocking(self):
        message = dispatch.checkout_partial_scope_warning_message(
            "wsp_world", self.root, ["reports/weak-model"])
        self.assertIn(WARNING_HEADER, message)
        self.assertIn("放行", message)
        self.assertIn("reports/weak-model", message)
        self.assertNotIn("\n", message)

    def test_gate_vocabulary_pins_world_only(self):
        # 进闸词表只有 world：docs 派单根 = 主仓（路径必在），缺省 server 语义不变。
        self.assertEqual(dispatch.CHECKOUT_SCOPE_PROBE_TARGET_REPOS, ("world",))
        # 显式迁移映射两把尺：不做前缀通配（没有「wsp_ 前缀 → stratix」的通配条目）。
        self.assertEqual(dispatch.LEGACY_REGISTERED_PROJECT_ID_MAP,
                         {"wsp_sandbox": "stratix", "wsp_demo": "stratix"})


class FlowLevelTest(unittest.TestCase):
    """派单流程级三态：进程内 mock discover/call/which，绝不真连真机。"""

    def _run_assign(self, allowed_paths, extra_argv=(), *, listing=None,
                    project_list_error=None, target_repo="world"):
        """跑一条 assign，返回 (exit_code, stderr, MCP 工具调用序列)。

        stratix_project_list 按 listing 注入（project_list_error 非 None ⇒ 抛错）；
        stratix_driver_claim / stratix_task_assign 回最小回执；其余工具回 {}。
        放行 ⇒ 序列含 stratix_task_assign；预检拒派 ⇒ 序列只有只读读口
        （无 driver_claim / assign）—— 零写副作用钉在这里。
        """
        tools_called = []

        def fake_call(base, tool, args, timeout=90):
            tools_called.append(tool)
            if tool == "stratix_project_list":
                if project_list_error is not None:
                    raise project_list_error
                return listing
            if tool == "stratix_task_assign":
                return {"task_id": "task_1"}
            return {}

        argv = [
            "assign", "--instance", "wsp_world", "--character", "character_kimi",
            "--prompt-file", prompt_file(),
            "--verification-command", "npm test",
        ]
        if target_repo:
            argv += ["--target-repo", target_repo]
        for entry in allowed_paths:
            argv += ["--allowed-path", entry]
        argv += list(extra_argv)
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.object(dispatch, "discover", return_value="http://mock/mcp"), \
                mock.patch.object(dispatch.shutil, "which", return_value="/usr/bin/stratix"), \
                mock.patch.object(dispatch, "call", side_effect=fake_call), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = dispatch.main(argv)
        return code, stderr.getvalue(), tools_called

    # ① 全部不存在 ⇒ 拒（死因文案 + 零写副作用）。

    def test_all_missing_rejected_with_death_cause(self):
        checkout = make_checkout("src/app")
        self.addCleanup(shutil.rmtree, checkout, ignore_errors=True)
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model", "reports/evidence"], listing=listing_for(checkout))
        self.assertEqual(code, 2)
        self.assertIn(REJECT_PHRASE, stderr)
        self.assertIn(WRONG_TARGET_PHRASE, stderr)
        self.assertIn("reports/weak-model", stderr)
        self.assertIn(checkout, stderr)
        self.assertIn("wsp_world", stderr)
        # 零写副作用：只读 stratix_project_list，不 driver_claim、不建单不派活。
        self.assertEqual(tools_called, ["stratix_project_list"])

    # ② 部分存在 ⇒ 放行 + warning。

    def test_partial_present_passes_with_warning(self):
        checkout = make_checkout("src", "src/app")
        self.addCleanup(shutil.rmtree, checkout, ignore_errors=True)
        code, stderr, tools_called = self._run_assign(
            ["src/app", "reports/weak-model"], listing=listing_for(checkout))
        self.assertEqual(code, 0)
        self.assertIn(WARNING_HEADER, stderr)
        self.assertIn("reports/weak-model", stderr)
        self.assertNotIn(REJECT_PHRASE, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    # ③ 前缀条目根段存在 ⇒ 放行（零警告）。

    def test_prefix_entry_root_present_passes(self):
        # docs/** 派生 __tests__ 条目（docs/__tests__）也在探测集合里，夹具一并备齐
        # ⇒ 前缀根段（docs/）存在 ⇒ 放行且零仓落点输出。
        checkout = make_checkout("docs/rubric", "docs/__tests__")
        self.addCleanup(shutil.rmtree, checkout, ignore_errors=True)
        code, stderr, tools_called = self._run_assign(
            ["docs/**"], listing=listing_for(checkout))
        self.assertEqual(code, 0)
        self.assertNotIn(PRECHECK_MARK, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    # ④ checkout 缺失 / 读口失败 ⇒ 跳过（fail-open）。

    def test_unregistered_instance_skips_gate(self):
        # 未登记：读口查无此项目 ⇒ 解析不出 ⇒ 整段跳过，照常派单。
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing={"projects": []})
        self.assertEqual(code, 0)
        self.assertIn(SKIP_TRACE, stderr)
        self.assertIn("fail-open", stderr)
        self.assertNotIn(REJECT_PHRASE, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    def test_project_list_failure_skips_gate(self):
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing={"projects": []},
            project_list_error=RuntimeError("stratix_project_list 失败"))
        self.assertEqual(code, 0)
        self.assertIn(SKIP_TRACE, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    def test_ghost_checkout_path_skips_gate(self):
        # 登记检出路径在盘上不存在（登记漂移）⇒ 解析不出 ⇒ 跳过，不判死。
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing=listing_for("/nonexistent/ghost/checkout"))
        self.assertEqual(code, 0)
        self.assertIn(SKIP_TRACE, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    # ⑤ 正常仓（路径都在）⇒ 零警告通过。

    def test_healthy_checkout_passes_with_zero_precheck_lines(self):
        # 派生 __tests__（reports/__tests__）与自评缺省（docs/rubric/**）也在探测集合里，
        # 夹具一并备齐 —— 正常仓零「仓落点预检」输出。
        checkout = make_checkout("reports/weak-model", "reports/__tests__", "docs/rubric")
        self.addCleanup(shutil.rmtree, checkout, ignore_errors=True)
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing=listing_for(checkout))
        self.assertEqual(code, 0)
        self.assertNotIn(PRECHECK_MARK, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    # ⑥ --skip-checkout-scope-precheck ⇒ 显式跳过（留痕，零读口）。

    def test_skip_flag_leaves_trace_and_passes(self):
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], ["--skip-checkout-scope-precheck"],
            listing=listing_for("/nonexistent/unused"))
        self.assertEqual(code, 0)
        self.assertIn(SKIP_TRACE, stderr)
        self.assertIn("--skip-checkout-scope-precheck", stderr)
        self.assertNotIn(REJECT_PHRASE, stderr)
        self.assertIn("stratix_task_assign", tools_called)
        # 跳过路径零读口：连 stratix_project_list 都不调。
        self.assertNotIn("stratix_project_list", tools_called)

    # ⑦ 闸只认 world：server / docs / 缺省不进闸（零新增 MCP 调用）。

    def test_server_target_not_gated(self):
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing={"projects": []}, target_repo="server")
        self.assertEqual(code, 0)
        self.assertNotIn("stratix_project_list", tools_called)
        self.assertNotIn(PRECHECK_MARK, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    def test_default_target_not_gated(self):
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"], listing={"projects": []}, target_repo=None)
        self.assertEqual(code, 0)
        self.assertNotIn("stratix_project_list", tools_called)
        self.assertNotIn(PRECHECK_MARK, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    def test_docs_target_not_gated(self):
        code, stderr, tools_called = self._run_assign(
            ["docs/x.md"], listing={"projects": []}, target_repo="docs")
        self.assertEqual(code, 0)
        self.assertNotIn("stratix_project_list", tools_called)
        self.assertNotIn(PRECHECK_MARK, stderr)
        self.assertIn("stratix_task_assign", tools_called)

    # ⑧ 续 WIP 整段跳过（world × continueFromTaskId 在受理面互斥，本地不拦）。

    def test_continue_wip_skips_gate(self):
        code, stderr, tools_called = self._run_assign(
            ["reports/weak-model"],
            ["--target-repo", "world", "--continue-from-task-id", "task_prev"],
            listing=listing_for("/nonexistent/unused"))
        self.assertEqual(code, 0)
        self.assertNotIn("stratix_project_list", tools_called)
        self.assertNotIn(REJECT_PHRASE, stderr)
        self.assertIn("stratix_task_assign", tools_called)


class FlagAndDocTest(unittest.TestCase):
    """旗标缺省与文档钉子：--help、模块 docstring。"""

    def test_flag_defaults_to_not_skipping(self):
        base = ["assign", "--instance", "wsp_world", "--character", "character_kimi",
                "--prompt-file", "spec.md", "--allowed-path", "src/app",
                "--verification-command", "npm test"]
        args = dispatch.parser().parse_args(base)
        self.assertFalse(args.skip_checkout_scope_precheck)
        args = dispatch.parser().parse_args(base + ["--skip-checkout-scope-precheck"])
        self.assertTrue(args.skip_checkout_scope_precheck)

    def test_help_documents_the_flag(self):
        help_text = dispatch.parser().format_help()
        self.assertIn("--skip-checkout-scope-precheck", help_text)
        self.assertIn(PRECHECK_MARK, help_text)

    def test_module_docstring_documents_the_precheck(self):
        self.assertIn(PRECHECK_MARK, dispatch.__doc__)
        self.assertIn(WRONG_TARGET_PHRASE, dispatch.__doc__)
        self.assertIn("--skip-checkout-scope-precheck", dispatch.__doc__)


if __name__ == "__main__":
    unittest.main()
