#!/usr/bin/env python3
"""钉住「验收命令输出副作用」派单预检（任务 task_1797515427097_81 · mission_1797506992990_50）。

事故形态（task_1797504576321_19）：worker 按合同跑验收命令
`scripts/check-python-selftests.mjs`，该脚本自身往仓内 reports/release-acceptance/
落了 10 份取证文件；合同 allowedPaths 未含该根 ⇒ 写范围审计判 write_scope_violation ⇒
任务 failed、编组 mission_1797503725679_13 连坐 cancelled。预检 A / B 全绿放行 =
fail-open 盲区：既有预检只管 brief 的交付路径，不管验收命令自己往哪儿写。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_verification_output_scope.py

覆盖：
  a) 纯函数 find_verification_output_scope_findings：
     ① 事故原型：命令含 check-python-selftests、allowedPaths 缺 reports/release-acceptance
        ⇒ 判出分型 A（default_root，警告）；
     ② 覆盖了就零命中（目录前缀 / 父目录 / 尾缀 glob 三种写法）；
     ③ 不认识的命令零命中（识别不出 ⇒ 放行）；
     ④ 显式 --out / --json 指向未覆盖的仓内路径 ⇒ 分型 B（explicit_output，阻断），
        且仓外绝对路径与格式词不提取；
  b) 文案：警告文案点名根 + 「不拦派单」；拒收文案点名路径 + 「本次不派单」；
  c) 派单流程级：缺根 ⇒ stderr 警告 + 放行；显式输出越界 ⇒ 零副作用拒派
     （不发 driver_claim / assign）。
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

# 事故原型里的验收命令：脚本自身往仓内 reports/release-acceptance/ 落取证文件。
ACCIDENT_COMMAND = "node scripts/check-python-selftests.mjs"


def prompt_file(content: str = "验收命令输出副作用预检") -> str:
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


# --- a) 纯函数 ----------------------------------------------------------------

def test_accident_command_flags_missing_report_root():
    """事故原型：缺 reports/release-acceptance ⇒ 判出分型 A（警告）。"""
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND], ["src"])
    assert len(findings) == 1, findings
    assert findings[0]["kind"] == "default_root", findings
    assert findings[0]["root"] == "reports/release-acceptance", findings
    assert findings[0]["script"] == "scripts/check-python-selftests.mjs", findings
    assert findings[0]["command"] == ACCIDENT_COMMAND, findings


def test_npm_alias_form_is_recognized():
    """npm 脚本别名形态同样认得出（调用形态不止 node scripts/x.mjs 一种）。"""
    findings = dispatch.find_verification_output_scope_findings(
        ["npm run -s verify:python-selftests"], ["src"])
    assert [item["kind"] for item in findings] == ["default_root"], findings


def test_covered_root_is_not_reported():
    """覆盖了就零命中（目录前缀 / 父目录 / 尾缀 glob 三种写法）。"""
    for allowed in (["reports/release-acceptance"], ["reports"], ["reports/**"]):
        findings = dispatch.find_verification_output_scope_findings(
            [ACCIDENT_COMMAND], allowed)
        assert findings == [], (allowed, findings)


def test_unknown_commands_are_not_reported():
    """不认识的命令零命中（识别不出 ⇒ 放行，不误伤既有合同）。"""
    assert dispatch.find_verification_output_scope_findings(["npm test"], ["src"]) == []
    assert dispatch.find_verification_output_scope_findings(
        ["python3 scripts/tests/test_x.py"], ["src"]) == []


def test_explicit_output_path_is_flagged_as_blocking():
    """显式 --out / --json 指向未覆盖的仓内路径 ⇒ 分型 B（可证 ⇒ 阻断）。"""
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND + " --out reports/release-acceptance/x.md"], ["src"])
    assert len(findings) == 1, findings
    assert findings[0]["kind"] == "explicit_output", findings
    assert findings[0]["path"] == "reports/release-acceptance/x.md", findings
    # = 连写形态同样认得出。
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND + " --json=reports/release-acceptance/x.json"], ["src"])
    assert findings[0]["kind"] == "explicit_output", findings
    assert findings[0]["path"] == "reports/release-acceptance/x.json", findings
    # 被覆盖 ⇒ 零命中。
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND + " --out reports/release-acceptance/x.md"],
        ["reports/release-acceptance"])
    assert findings == [], findings


def test_non_repo_relative_outputs_are_not_extracted():
    """仓外落点与格式词不提取（判不出 ⇒ 不当成仓内路径）。"""
    assert dispatch.extract_explicit_output_paths(
        ACCIDENT_COMMAND + " --out /tmp/selftest.md") == []
    assert dispatch.extract_explicit_output_paths(
        ACCIDENT_COMMAND + " --out $OUT_DIR/selftest.md") == []
    assert dispatch.extract_explicit_output_paths(
        ACCIDENT_COMMAND + " --out json") == []
    assert dispatch.extract_explicit_output_paths(
        ACCIDENT_COMMAND + " --out ../outside/x.md") == []
    assert dispatch.extract_explicit_output_paths(
        ACCIDENT_COMMAND + " --out reports/release-acceptance/x.md") == [
        "reports/release-acceptance/x.md"]


# --- b) 文案 ------------------------------------------------------------------

def test_warning_message_names_root_and_warn_semantics():
    """警告文案点名报告根 + 「不拦派单」。"""
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND], ["src"])
    message = dispatch.verification_output_scope_warning_message(findings)
    assert "reports/release-acceptance" in message, message
    assert "不拦派单" in message, message
    assert "scripts/check-python-selftests.mjs" in message, message


def test_violation_message_names_path_and_reject_semantics():
    """拒收文案点名输出路径 + 「本次不派单」。"""
    findings = dispatch.find_verification_output_scope_findings(
        [ACCIDENT_COMMAND + " --out reports/release-acceptance/x.md"], ["src"])
    message = dispatch.verification_output_scope_violation_message(findings)
    assert "reports/release-acceptance/x.md" in message, message
    assert "本次不派单" in message, message


# --- c) 派单流程级 --------------------------------------------------------------

def test_assign_warns_and_continues_when_root_missing():
    """流程级：缺报告根 ⇒ stderr 警告 + 放行（仍走到 driver_claim）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_COMMAND,
        "--allowed-path", "src",
    ])
    assert "验收命令输出副作用预检" in stderr, stderr
    assert "reports/release-acceptance" in stderr, stderr
    assert called == ["stratix_driver_claim"], called
    assert code != 2, (code, stderr)


def test_assign_is_silent_when_root_covered():
    """报告根已覆盖 ⇒ 零告警，流程照常。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_COMMAND,
        "--allowed-path", "reports/release-acceptance",
    ])
    assert "验收命令输出副作用预检" not in stderr, stderr
    assert called == ["stratix_driver_claim"], called


def test_assign_rejects_explicit_outside_scope_without_side_effects():
    """显式输出越界 ⇒ 零副作用拒派（连 driver_claim 都不发）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_COMMAND + " --out reports/release-acceptance/x.md",
        "--allowed-path", "src",
    ])
    assert code == 2, (code, stderr)
    assert "reports/release-acceptance/x.md" in stderr, stderr
    assert "本次不派单" in stderr, stderr
    assert called == [], called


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
