#!/usr/bin/env python3
"""派单前写范围预检 A / B 的自测（任务 task_1797205777337_35 · mission_1796731777738_12）。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py

覆盖：
  ① 案例一（task_1796730398081_15）：合同点名删 toggle-demo-session，写范围漏了登记处
     ⇒ 预检 A 拦下（真实历史回放 + 临时仓夹具各一条断言）；
  ② 案例二（task_1797202187842_18）：allowed 段授权「src/hud 下 onboarding 相关测试」，
     合同只有派生的 src/hud/components/__tests__ ⇒ 预检 B 拦下；
  ③ 案例三（task_1797202141806_16）：allowed 段授权 src/app/services/__tests__，
     R2 重派漏列 ⇒ 预检 B 拦下；补列后放行（不误杀）。
  另：fail-open（识别不了 ⇒ 放行 + 警告）、否定语义、派单流程级「本地拒派且零副作用」。
"""
import contextlib
import importlib.util
import io
import os
import subprocess
import tempfile
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

# 案例一里的真实标识符与登记处（取自 2026-12-08 事故合同原文）。
CASE1_IDENTIFIER = "toggle-demo-session"
CASE1_REGISTRATION_SITE = "src/hud/screens/main-screen.ts"
# 案例一 R1 的基线提交（worker 的 WIP 提交 1222f414 的父提交）—— 真实历史回放用。
CASE1_BASELINE_REF = "1222f414^"


# --- 临时 git 仓夹具 --------------------------------------------------------

def make_repo(files: dict[str, str]) -> tuple[str, str]:
    """造一个只含给定文件的临时 git 仓，回报 (仓根, HEAD 提交 sha)。"""
    directory = tempfile.mkdtemp(prefix="stratix-scope-precheck-")
    subprocess.run(["git", "init", "-q", "-b", "main", directory], check=True)
    for relative, content in files.items():
        target = Path(directory) / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "-C", directory, "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", directory, "-c", "user.email=t@t", "-c", "user.name=t",
         "-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture"],
        check=True)
    sha = subprocess.run(["git", "-C", directory, "rev-parse", "HEAD"],
                         check=True, capture_output=True, text=True).stdout.strip()
    return directory, sha


def prompt_file(content: str) -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False, suffix=".md")
    with handle:
        handle.write(content)
    return handle.name


def run_assign(argv: list[str], repo_root: str | None = None) -> tuple[int, str, str, bool]:
    """跑一次真实 assign（discover 换成哨兵），回报 (退出码, stdout, stderr, 是否走到 discover)。

    哨兵抛 SystemExit ⇒ 走到 discover 就停；本地预检拒派则根本到不了 discover。
    """
    stdout, stderr = io.StringIO(), io.StringIO()
    reached = {"discover": False}

    def sentinel(*args, **kwargs):
        reached["discover"] = True
        raise SystemExit("DISCOVER_REACHED")

    environment = dict(os.environ)
    if repo_root:
        environment["STRATIX_DISPATCH_REPO_ROOT"] = repo_root
    with mock.patch.dict(os.environ, environment, clear=False):
        with mock.patch.object(dispatch, "discover", sentinel):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                try:
                    code = dispatch.main(argv)
                except SystemExit as exit_signal:
                    code = exit_signal.code if isinstance(exit_signal.code, int) else 0
    return code, stdout.getvalue(), stderr.getvalue(), reached["discover"]


# --- 案例一：预检 A（合同点名的删除/改名标识符 ⇒ 引用处必须都可写） -----------

def test_case_1_reference_coverage_blocks_missing_registration_site():
    """① 夹具：合同点名删 toggle-demo-session，写范围只列定义处 ⇒ 登记处被点名。"""
    repo, sha = make_repo({
        "src/hud/lib/app-actions.ts":
            "export const actions = ['toggle-demo-session'];\n",
        "src/hud/lib/command-registry.ts":
            "registry.set('toggle-demo-session', handler);\n",
        CASE1_REGISTRATION_SITE:
            "registerAppAction('toggle-demo-session', () => {});\n",
    })
    try:
        allowed = ["src/hud/lib/app-actions.ts", "src/hud/lib/command-registry.ts"]
        violations, _ = dispatch.precheck_reference_coverage(
            [f"合同要求删除 {CASE1_IDENTIFIER} 宿主动作并不留死代码。"],
            allowed, sha, repo_root=repo)
        assert violations, "预检 A 没拦下：写范围漏了登记处却放行了"
        assert any(CASE1_REGISTRATION_SITE in entry for entry in violations), violations

        # 补列登记处 ⇒ 放行（不误杀）。
        violations, _ = dispatch.precheck_reference_coverage(
            [f"合同要求删除 {CASE1_IDENTIFIER} 宿主动作并不留死代码。"],
            allowed + [CASE1_REGISTRATION_SITE], sha, repo_root=repo)
        assert not violations, violations
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


def test_case_1_real_history_replay():
    """① 真实历史回放：在事故基线（1222f414^）上跑同一条预检。

    仓库里没有该提交（浅克隆 / 历史被改写）⇒ 跳过，不算失败。
    """
    root, reason = dispatch.resolve_repo_root()
    if root is None:
        print(f"SKIP test_case_1_real_history_replay（{reason}）")
        return
    commit, reason = dispatch.resolve_base_commit(root, CASE1_BASELINE_REF)
    if commit is None:
        print(f"SKIP test_case_1_real_history_replay（{reason}）")
        return
    allowed = ["src/hud/lib/app-actions.ts", "src/hud/lib/command-registry.ts"]
    violations, _ = dispatch.precheck_reference_coverage(
        [f"合同要求删除 {CASE1_IDENTIFIER} 宿主动作并不留死代码。"],
        allowed, CASE1_BASELINE_REF, repo_root=root)
    assert violations, "真实基线上预检 A 没能拦下漏列登记处的合同"
    assert any(CASE1_REGISTRATION_SITE in entry for entry in violations), violations


def test_case_1_dispatch_layer_rejects_before_discover():
    """① 派单流程级：本地拒派且零副作用（走不到 discover / driver_claim）。"""
    repo, sha = make_repo({
        "src/hud/lib/app-actions.ts":
            "export const actions = ['toggle-demo-session'];\n",
        CASE1_REGISTRATION_SITE:
            "registerAppAction('toggle-demo-session', () => {});\n",
    })
    spec_file = prompt_file(
        f"合同要求删除 {CASE1_IDENTIFIER} 宿主动作并不留死代码。\n")
    try:
        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file, "--base-ref", sha,
            "--allowed-path", "src/hud/lib/app-actions.ts",
            "--verification-command", "npm test",
        ], repo_root=repo)
        assert code == 2, f"退出码 {code}（预期 2）"
        assert not reached_discover, "预检 A 拒派前不该走到 discover"
        assert CASE1_REGISTRATION_SITE in stderr, stderr
    finally:
        os.unlink(spec_file)
        subprocess.run(["rm", "-rf", repo], check=False)


# --- 案例二 / 案例三：预检 B（allowed 段的路径必须都在写范围之内） -----------

def test_case_2_constraint_allowed_section_blocks_uncovered_hud_tests():
    """② 允许「src/hud 下 onboarding 相关测试」，合同只有派生的 components/__tests__ ⇒ 拦下。"""
    constraints = (
        "写范围：src/hud/components/onboarding-tour/onboarding-tour.ts\n"
        "allowed：src/hud 下 onboarding 相关测试；\n"
        "forbidden：其余一切；\n"
    )
    allowed = ["src/hud/components/onboarding-tour/onboarding-tour.ts"]
    allowed += dispatch.deriveDefaultTestScopePaths(allowed)
    violations, _ = dispatch.precheck_constraint_coverage([constraints], allowed)
    assert violations, "预检 B 没拦下：合同写范围盖不住 allowed 段授权的 hud 测试目录"
    assert any("src/hud/__tests__" in entry for entry in violations), violations

    # 补列 src/hud/__tests__ ⇒ 放行（不误杀）。
    allowed_full = allowed + ["src/hud/__tests__"]
    violations, _ = dispatch.precheck_constraint_coverage([constraints], allowed_full)
    assert not violations, violations


def test_case_3_constraint_allowed_section_blocks_uncovered_services_tests():
    """③ R2 漏列 src/app/services/__tests__ ⇒ 拦下；R1 补列过 ⇒ 放行。"""
    constraints = "allowed：src/app/services/__tests__；\nforbidden：其余一切；\n"
    r2_allowed = ["src/app/services/delivery-lineage-node.ts"]
    r2_allowed += dispatch.deriveDefaultTestScopePaths(r2_allowed)
    violations, _ = dispatch.precheck_constraint_coverage([constraints], r2_allowed)
    assert violations, "预检 B 没拦下：R2 漏列 src/app/services/__tests__ 却放行了"
    assert any("src/app/services/__tests__" in entry for entry in violations), violations

    r1_allowed = ["src/app/services/__tests__"]
    violations, _ = dispatch.precheck_constraint_coverage([constraints], r1_allowed)
    assert not violations, violations


def test_case_3_dispatch_layer_rejects_before_assign():
    """③ 派单流程级：brief.constraints 授权的目录没进合同 ⇒ 派单前拒收（零副作用）。

    断言「不发 driver_claim、不发 task_assign」—— 拒收发生在任何写调用之前。
    """
    mission_status = {
        "mission": {
            "id": "mission_demo",
            "brief": {
                "requirements": "只测预检",
                "acceptance": "不发 assign",
                "deliverables": "无",
                "constraints": "allowed：src/app/services/__tests__；\nforbidden：其余一切；\n",
            },
        },
    }
    calls: list[str] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append(tool)
        if tool == "stratix_mission_status":
            return mission_status
        raise RuntimeError(f"UNEXPECTED_CALL:{tool}")

    spec_file = prompt_file("合同正文。\n")
    stdout, stderr = io.StringIO(), io.StringIO()
    try:
        with mock.patch.object(dispatch, "discover", lambda: "local://mcp"):
            with mock.patch.object(dispatch, "call", fake_call):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    code = dispatch.main([
                        "assign", "--instance", "wsp_test", "--character", "character_test",
                        "--prompt-file", spec_file, "--mission-id", "mission_demo",
                        "--allowed-path", "src/app/services/delivery-lineage-node.ts",
                        "--verification-command", "npm test",
                    ])
        assert code == 2, f"退出码 {code}（预期 2），stderr={stderr.getvalue()}"
        assert "stratix_task_assign" not in calls, calls
        assert "stratix_driver_claim" not in calls, calls
        assert "src/app/services/__tests__" in stderr.getvalue(), stderr.getvalue()
    finally:
        os.unlink(spec_file)


def test_mission_brief_requirements_are_scanned_for_removal_targets():
    """编组任务 brief 的 requirements 点名的删除目标同样被扫（漏列登记处 ⇒ 拒派）。"""
    repo, sha = make_repo({
        "src/hud/lib/app-actions.ts":
            "export const actions = ['toggle-demo-session'];\n",
        CASE1_REGISTRATION_SITE:
            "registerAppAction('toggle-demo-session', () => {});\n",
    })
    mission_status = {
        "mission": {
            "id": "mission_demo",
            "brief": {
                "requirements": f"删除 {CASE1_IDENTIFIER} 宿主动作，不留死代码。",
                "acceptance": "不发 assign",
                "deliverables": "无",
                "constraints": "无",
            },
        },
    }
    calls: list[str] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append(tool)
        if tool == "stratix_mission_status":
            return mission_status
        raise RuntimeError(f"UNEXPECTED_CALL:{tool}")

    spec_file = prompt_file("合同正文（不点名标识符）。\n")
    stdout, stderr = io.StringIO(), io.StringIO()
    try:
        with mock.patch.dict(os.environ, {"STRATIX_DISPATCH_REPO_ROOT": repo}, clear=False):
            with mock.patch.object(dispatch, "discover", lambda: "local://mcp"):
                with mock.patch.object(dispatch, "call", fake_call):
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        code = dispatch.main([
                            "assign", "--instance", "wsp_test", "--character", "character_test",
                            "--prompt-file", spec_file, "--mission-id", "mission_demo",
                            "--base-ref", sha,
                            "--allowed-path", "src/hud/lib/app-actions.ts",
                            "--verification-command", "npm test",
                        ])
        assert code == 2, f"退出码 {code}（预期 2），stderr={stderr.getvalue()}"
        assert "stratix_task_assign" not in calls, calls
        assert CASE1_REGISTRATION_SITE in stderr.getvalue(), stderr.getvalue()
    finally:
        os.unlink(spec_file)
        subprocess.run(["rm", "-rf", repo], check=False)


# --- fail-open / 语义钉子 --------------------------------------------------

def test_fail_open_when_nothing_identifiable():
    """识别不出 ⇒ 放行（零违规、零崩溃），不静默也不误杀。"""
    violations, warnings = dispatch.precheck_reference_coverage(
        ["修复登录页的样式问题。"], ["src/app"], "origin/master")
    assert not violations, violations
    violations, warnings = dispatch.precheck_constraint_coverage(
        ["写范围按仓库惯例。"], ["src/app"])
    assert not violations, violations


def test_fail_open_warns_when_git_unavailable():
    """基线解析不出 ⇒ 放行 + 警告（fail-open 于解析，绝不静默）。"""
    violations, warnings = dispatch.precheck_reference_coverage(
        ["删除 toggle-demo-session 宿主动作。"], ["src/app"], "no-such-ref-xyz")
    assert not violations, violations
    assert warnings, "基线解析失败没有留下警告"


def test_negated_removal_is_not_a_target():
    """「不要删除 X」不是删除意图 ⇒ 不当目标。"""
    assert dispatch.find_identifier_targets(
        "不要删除 toggle-demo-session，也不得移除它。") == []
    assert dispatch.find_identifier_targets(
        "删除 toggle-demo-session 宿主动作。") == [
            ("remove-verb", "remove", "toggle-demo-session")]


def test_rule_tables_are_declared():
    """规则表存在且带说明（SPEC：规则表驱动）。"""
    assert dispatch.IDENTIFIER_TARGET_RULES, "预检 A 的规则表为空"
    assert dispatch.CONSTRAINT_PATH_RULES, "预检 B 的规则表为空"
    assert dispatch.REFERENCE_SCAN_EXCLUDES, "预检 A 的排除项表为空"
    for rule_id, kind, pattern in dispatch.IDENTIFIER_TARGET_RULES:
        assert kind in ("remove", "rename"), rule_id
        assert pattern, rule_id


def test_clean_contract_passes_through_to_discover():
    """合同自洽 ⇒ 不被预检误伤（走到 discover 哨兵）。"""
    spec_file = prompt_file("修复登录页的样式问题。\n")
    try:
        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "src/app",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（stderr={stderr}）"
        assert reached_discover, "自洽合同应放行到 discover（预检不得误伤）"
    finally:
        os.unlink(spec_file)


def main():
    tests = [value for name, value in sorted(globals().items())
             if name.startswith("test_") and callable(value)]
    for test in tests:
        test()
        print(f"PASS {test.__name__}")
    print(f"全部通过：{len(tests)} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
