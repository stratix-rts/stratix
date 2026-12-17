#!/usr/bin/env python3
"""钉住「派单合同一致性」预检（任务 task_1797528857056_6 · mission_1797528823832_9）。

事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：派单把
验收命令钉成
    `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
而同一次 assign 的 allowedPaths 只有 src/app/services、src/app/__tests__、src/hud/lib、
src/hud/__tests__、src/hud/panels、reports/weak-model —— **不含 src/stratix-gateway/**。
那条套件编译失败需要改 team-previews.test.ts，worker 无权写 ⇒ 任务注定 failed、
白烧 10 分钟，还连坐取消了编组 mission_1797527718292_1。

合同自相矛盾（要求验一个无权修的文件）应当在派单入口被拦下，而不是让 worker 烧完
超时才知道。本套件钉住脚本层（scripts/stratix-dispatch.py）的同一把尺：
引用提取、覆盖判定、拒收/豁免文案与派单流程级行为。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_contract_consistency.py

覆盖：
  a) 纯函数 extract_verification_path_references：
     ① 事故原型：jest 的位置参数 = 被验证命令引用的仓内路径；
     ② `typecheck` / `npm run` 这类不带路径的命令**不算引用**；
     ③ 相对路径与 `./` 前缀归一；取值型旗标的值不算引用；
  b) 纯函数 find_contract_mismatch_findings：越界路径逐条点名、在合同内的不误伤；
  c) 文案：拒收文案点名越界路径 + 「本次不派单」；豁免文案点名「放行（审计留痕）」；
  d) 派单流程级：越界 ⇒ 零副作用拒派（连 driver_claim 都不发）；显式豁免 ⇒ 放行 + 留痕。
"""
import contextlib
import importlib.util
import io
import os
import tempfile
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

# 事故原型里的验收命令与合同面（合同不含 src/stratix-gateway/**）。
ACCIDENT_COMMAND = (
    "npx jest src/app/__tests__/… "
    "src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent"
)
ACCIDENT_ALLOWED_PATHS = [
    "src/app/services",
    "src/app/__tests__",
    "src/hud/lib",
    "src/hud/__tests__",
    "src/hud/panels",
    "reports/weak-model",
]
ACCIDENT_OUT_OF_SCOPE = "src/stratix-gateway/api/routes/__tests__/team-previews.test.ts"


def prompt_file(content: str = "派单合同一致性预检") -> str:
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False)
    with handle:
        handle.write(content)
    return handle.name


def run_assign(argv_extra: list[str]) -> tuple[int, str, str, list[str]]:
    """跑一次 assign（discover 换哨兵；driver_claim 桩记录并抛错）。

    回报 (退出码, stdout, stderr, 走到的 MCP 调用清单)。
    本地预检拒派 ⇒ 清单为空（连 driver_claim 都没发 ⇒ 零副作用）。
    """
    stdout, stderr = io.StringIO(), io.StringIO()
    called: list[str] = []

    def sentinel(*args, **kwargs):
        # discover 只是找 MCP 端点；换成假端点即可（本地预检已过才会走到它）。
        return "local://mcp"

    def fake_call(base, tool, args, timeout=90):
        called.append(tool)
        if tool == "stratix_driver_claim":
            raise RuntimeError("DRIVER_CLAIM_REACHED")
        raise RuntimeError("UNEXPECTED_ASSIGN")

    spec_file = prompt_file()
    argv = [
        "assign", "--instance", "wsp_1", "--character", "character_kimi",
        "--prompt-file", spec_file, "--driver", "external:test",
    ] + argv_extra
    try:
        with mock.patch.object(dispatch, "discover", sentinel):
            with mock.patch.object(dispatch, "call", fake_call):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    try:
                        code = dispatch.main(argv)
                    except SystemExit as exit_signal:
                        code = exit_signal.code if isinstance(exit_signal.code, int) else 0
    finally:
        os.unlink(spec_file)
    return code, stdout.getvalue(), stderr.getvalue(), called


# --- a) 引用提取 ---------------------------------------------------------------

def test_jest_positional_arguments_are_references():
    """jest（含 npx jest）的位置参数 = 被验证命令引用的仓内路径。"""
    assert dispatch.extract_verification_path_references(ACCIDENT_COMMAND) == [
        "src/app/__tests__/…",
        ACCIDENT_OUT_OF_SCOPE,
    ]
    assert dispatch.extract_verification_path_references(
        "npx jest src/app/__tests__/x.test.ts") == ["src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "jest src/app/__tests__/x.test.ts") == ["src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "./node_modules/.bin/jest src/app/__tests__/x.test.ts") == [
        "src/app/__tests__/x.test.ts"]
    # 目录也算引用（允许是文件或目录）。
    assert dispatch.extract_verification_path_references(
        "npx jest src/app/__tests__") == ["src/app/__tests__"]


def test_commands_without_paths_are_not_references():
    """`typecheck` / `npm run` 这类不带路径的命令不算引用（不误伤既有合同）。"""
    assert dispatch.extract_verification_path_references("npm run typecheck") == []
    assert dispatch.extract_verification_path_references("npm test") == []
    assert dispatch.extract_verification_path_references("npx tsc --noEmit") == []
    assert dispatch.extract_verification_path_references(
        "node scripts/check-python-selftests.mjs") == []


def test_relative_paths_are_normalized():
    """相对路径与 `./` 前缀归一（判覆盖前先归一）。"""
    assert dispatch.extract_verification_path_references(
        "npx jest ./src/app/__tests__/x.test.ts") == ["src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "npx jest src//app/__tests__/x.test.ts") == ["src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "npx jest src/app/__tests__/") == ["src/app/__tests__"]
    # 判不准的形态不提取：绝对路径、家目录、环境变量、glob、越界段。
    assert dispatch.extract_verification_path_references("npx jest /etc/passwd") == []
    assert dispatch.extract_verification_path_references("npx jest ~/notes.md") == []
    assert dispatch.extract_verification_path_references("npx jest $HOME/notes.md") == []
    assert dispatch.extract_verification_path_references(
        'npx jest "src/app/**/*.test.ts"') == []
    assert dispatch.extract_verification_path_references(
        "npx jest ../outside/x.test.ts") == []


def test_flag_values_are_not_references():
    """取值型旗标的值不是位置参数（配置路径 ≠ 被验证的文件）。"""
    assert dispatch.extract_verification_path_references(
        "npx jest --silent src/app/__tests__/x.test.ts") == [
        "src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "npx jest --config jest.config.js src/app/__tests__/x.test.ts") == [
        "src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "npx jest --config config/jest.config.js src/app/__tests__/x.test.ts") == [
        "src/app/__tests__/x.test.ts"]


def test_composite_commands_only_count_the_jest_segment():
    """复合命令：只有 jest 那一段算引用。"""
    assert dispatch.extract_verification_path_references(
        "npm run typecheck && npx jest src/app/__tests__/x.test.ts") == [
        "src/app/__tests__/x.test.ts"]
    assert dispatch.extract_verification_path_references(
        "npx jest src/app/__tests__/x.test.ts && npm run build") == [
        "src/app/__tests__/x.test.ts"]


# --- b) 覆盖判定 ---------------------------------------------------------------

def test_accident_command_flags_out_of_scope_reference():
    """事故原型：合同不含 src/stratix-gateway/** ⇒ 判出那条越界引用。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS)
    assert len(findings) == 1, findings
    assert findings[0]["path"] == ACCIDENT_OUT_OF_SCOPE, findings
    assert findings[0]["command"] == ACCIDENT_COMMAND, findings
    assert findings[0]["allowedPaths"] == ACCIDENT_ALLOWED_PATHS, findings


def test_covered_references_are_not_reported():
    """覆盖了就零命中（目录前缀 / 精确相等 / 尾缀 glob 三种写法）。"""
    for allowed in (["src/app"], ["src/app/__tests__/x.test.ts"], ["src/app/**"]):
        findings = dispatch.find_contract_mismatch_findings(
            ["npx jest src/app/__tests__/x.test.ts"], allowed)
        assert findings == [], (allowed, findings)


def test_only_out_of_scope_paths_are_reported():
    """多路径部分越界：只点名越界的那条（在合同内的不误伤）。"""
    findings = dispatch.find_contract_mismatch_findings(
        ["npx jest src/app/__tests__/x.test.ts src/hud/panels/y.test.ts"],
        ["src/app/__tests__"])
    assert [item["path"] for item in findings] == ["src/hud/panels/y.test.ts"], findings


def test_path_segment_prefix_is_not_a_substring_match():
    """路径段前缀比：src/app 不压 src/application（不误伤）。"""
    findings = dispatch.find_contract_mismatch_findings(
        ["npx jest src/application/x.test.ts"], ["src/app"])
    assert [item["path"] for item in findings] == ["src/application/x.test.ts"], findings


def test_normalized_reference_is_judged_after_normalization():
    """`./` 前缀归一后再判覆盖。"""
    assert dispatch.find_contract_mismatch_findings(
        ["npx jest ./src/app/__tests__/x.test.ts"], ["src/app"]) == []
    findings = dispatch.find_contract_mismatch_findings(
        ["npx jest ./src/other/x.test.ts"], ["src/app"])
    assert [item["path"] for item in findings] == ["src/other/x.test.ts"], findings


# --- c) 文案 ------------------------------------------------------------------

def test_violation_message_names_path_and_reject_semantics():
    """拒收文案点名越界路径 + 「本次不派单」。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS)
    message = dispatch.contract_mismatch_violation_message(findings)
    assert ACCIDENT_OUT_OF_SCOPE in message, message
    assert "本次不派单" in message, message


def test_exemption_message_names_path_and_audit_semantics():
    """豁免文案点名越界路径 + 「放行（审计留痕）」。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_COMMAND], ACCIDENT_ALLOWED_PATHS)
    message = dispatch.contract_mismatch_exemption_message(findings)
    assert ACCIDENT_OUT_OF_SCOPE in message, message
    assert "放行（审计留痕）" in message, message


# --- d) 派单流程级 -------------------------------------------------------------

def test_assign_rejects_out_of_scope_reference_without_side_effects():
    """越界引用 ⇒ 零副作用拒派（连 driver_claim 都不发）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_COMMAND,
        *[arg for entry in ACCIDENT_ALLOWED_PATHS for arg in ("--allowed-path", entry)],
    ])
    assert code == 2, (code, stderr)
    assert ACCIDENT_OUT_OF_SCOPE in stderr, stderr
    assert "本次不派单" in stderr, stderr
    assert called == [], called


def test_assign_accepts_covered_reference():
    """引用在合同内 ⇒ 照常派单（零告警）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", "npx jest src/app/__tests__/x.test.ts",
        "--allowed-path", "src/app",
    ])
    assert "派单合同一致性预检" not in stderr, stderr
    assert called == ["stratix_driver_claim"], called
    assert code != 2, (code, stderr)


def test_assign_does_not_misjudge_typecheck_commands():
    """`typecheck` / `npm test` 这类命令不误伤（照常派单）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", "npm run -s typecheck",
        "--verification-command", "npm test",
        "--allowed-path", "src/app",
    ])
    assert "派单合同一致性预检" not in stderr, stderr
    assert called == ["stratix_driver_claim"], called
    assert code != 2, (code, stderr)


def test_assign_exemption_flag_allows_and_leaves_a_trace():
    """显式豁免（--allow-contract-mismatch）⇒ 放行 + stderr 留痕一行。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_COMMAND,
        *[arg for entry in ACCIDENT_ALLOWED_PATHS for arg in ("--allowed-path", entry)],
        "--allow-contract-mismatch",
    ])
    assert "派单合同一致性预检" in stderr, stderr
    assert "放行（审计留痕）" in stderr, stderr
    assert ACCIDENT_OUT_OF_SCOPE in stderr, stderr
    assert called == ["stratix_driver_claim"], called
    assert code != 2, (code, stderr)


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
