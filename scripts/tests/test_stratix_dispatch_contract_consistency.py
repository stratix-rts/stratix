#!/usr/bin/env python3
"""钉住「派单合同一致性」预检（任务 task_1797528857056_6 · mission_1797528823832_9）。

事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：派单把
验收命令钉成
    `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
而同一次 assign 的 allowedPaths 只有 src/app/services、src/app/__tests__、src/hud/lib、
src/hud/__tests__、src/hud/panels、reports/weak-model —— **不含 src/stratix-gateway/**。

口径演进（本套件同步）：预检判定已改为**只判写形状**引用（@since
task_1797926196239_11 · m17 SPEC，脚本侧镜像同步 task_1798217753500_37 ·
mission_1798192103818_6 案卷①；既定产品裁决，不许回退）—— 跑测试只需读，
`npx jest <测试路径>` 这类**读形状**引用（被验证对象）放行不拦；**写形状**
（重定向 `>` 落点 / tee / mkdir / touch 全参数 / cp·mv 末参目标）才是真落盘
⇒ 仍要求进写域。本套件据此逐条同步：事故原型改写成「写形状事故」
（jest 重定向落到合同外路径），同一越界路径的读形状形态断言「不拦」。
本套件钉住脚本层（scripts/stratix-dispatch.py）的同一把尺：
引用提取（读写形状分型）、覆盖判定、拒收/豁免文案与派单流程级行为。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_contract_consistency.py

覆盖：
  a) 纯函数 extract_verification_references（读写形状分型）：
     ① 写形状事故原型：`npx jest … > <路径>` 的重定向落点 = 写形状引用；
     ② 落盘形态命令（tee / mkdir / touch / cp·mv）的目标 = 写形状引用；
     ③ 读形状：jest 位置参数 = 被验证对象（不判写）；
     ④ `typecheck` / `npm run` 这类不带路径的命令**不算引用**；
     ⑤ 相对路径与 `./` 前缀归一；取值型旗标的值不算引用；
  b) 纯函数 find_contract_mismatch_findings：越界**写落点**逐条点名、
     在合同内的不误伤、读形状引用（含同路径既读又写按写算）各归其位；
  c) 文案：拒收文案点名越界写落点 + 「本次不派单」；豁免文案点名「放行（审计留痕）」；
  d) 派单流程级：越界写落点 ⇒ 零副作用拒派（连 driver_claim 都不发）；
     读形状事故原型 ⇒ 不拦派单；显式豁免 ⇒ 放行 + 留痕。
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

# 事故原型里的合同面（不含 src/stratix-gateway/**）与越界落点 —— 与当年派单一致。
ACCIDENT_ALLOWED_PATHS = [
    "src/app/services",
    "src/app/__tests__",
    "src/hud/lib",
    "src/hud/__tests__",
    "src/hud/panels",
    "reports/weak-model",
]
ACCIDENT_OUT_OF_SCOPE = "src/stratix-gateway/api/routes/__tests__/team-previews.test.ts"

# 事故原型改写成**写形状事故**：验收命令把结果重定向落到合同外路径
# （worker 无权写 src/stratix-gateway/** ⇒ 命令注定失败 —— 预检该拦的正是这个）。
ACCIDENT_WRITE_COMMAND = f"npx jest src/app/__tests__/… > {ACCIDENT_OUT_OF_SCOPE}"
# 同一越界路径的**读形状**事故（当年的原始形态）：只跑不写 ⇒ 新口径放行不拦。
ACCIDENT_READ_COMMAND = f"npx jest src/app/__tests__/… {ACCIDENT_OUT_OF_SCOPE} --silent"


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


# --- a) 引用提取（读写形状分型） -----------------------------------------------

def test_write_shape_redirect_target_is_a_reference():
    """写形状事故原型：`npx jest … > <路径>` 的重定向落点 = 写形状引用。"""
    assert dispatch.extract_verification_references(ACCIDENT_WRITE_COMMAND) == [
        {"path": "src/app/__tests__/…", "shape": "read"},
        {"path": ACCIDENT_OUT_OF_SCOPE, "shape": "write"},
    ]


def test_write_form_commands_are_write_references():
    """落盘形态命令（tee / mkdir / touch / cp·mv）的目标 = 写形状引用。"""
    assert dispatch.extract_verification_references(
        "npx jest src/app/__tests__/x.test.ts | tee " + ACCIDENT_OUT_OF_SCOPE) == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"},
        {"path": ACCIDENT_OUT_OF_SCOPE, "shape": "write"},
    ]
    # touch 的**全部**路径参数都是落点；cp / mv 只有**末参**是目标（源只读）。
    assert dispatch.extract_verification_references(
        "touch src/app/__tests__/x.test.ts src/hud/panels/y.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "write"},
        {"path": "src/hud/panels/y.test.ts", "shape": "write"},
    ]
    assert dispatch.extract_verification_references(
        "cp reports/weak-model/a.txt " + ACCIDENT_OUT_OF_SCOPE) == [
        {"path": ACCIDENT_OUT_OF_SCOPE, "shape": "write"},
    ]
    # 取值型旗标的值（`mkdir -m 755 …`）不是路径参数。
    assert dispatch.extract_verification_references(
        "mkdir -m 755 src/app/__tests__/d") == [
        {"path": "src/app/__tests__/d", "shape": "write"},
    ]


def test_read_shape_jest_arguments_are_not_write_references():
    """读形状（当年的事故原型形态）：jest 位置参数 = 被验证对象，不判写。"""
    assert dispatch.extract_verification_references(ACCIDENT_READ_COMMAND) == [
        {"path": "src/app/__tests__/…", "shape": "read"},
        {"path": ACCIDENT_OUT_OF_SCOPE, "shape": "read"},
    ]
    assert dispatch.extract_verification_references(
        "npx jest src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"},
    ]
    # 输入重定向 `<` 是**读**（源文件不需要写权限），也不是写落点。
    assert dispatch.extract_verification_references(
        "npx jest src/app/__tests__/x.test.ts < src/app/fixtures/input.json") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"},
    ]


def test_same_path_read_and_write_counts_as_write():
    """同一路径既读又写（`npx jest x > x`）⇒ 按写算（写落点必须进写域）。"""
    assert dispatch.extract_verification_references(
        f"npx jest {ACCIDENT_OUT_OF_SCOPE} > {ACCIDENT_OUT_OF_SCOPE}") == [
        {"path": ACCIDENT_OUT_OF_SCOPE, "shape": "write"},
    ]


def test_commands_without_paths_are_not_references():
    """`typecheck` / `npm run` 这类不带路径的命令不算引用（不误伤既有合同）。"""
    assert dispatch.extract_verification_references("npm run typecheck") == []
    assert dispatch.extract_verification_references("npm test") == []
    assert dispatch.extract_verification_references("npx tsc --noEmit") == []
    assert dispatch.extract_verification_references(
        "node scripts/check-python-selftests.mjs") == []


def test_relative_paths_are_normalized():
    """相对路径与 `./` 前缀归一（判覆盖前先归一）—— 以写形状命令驱动。"""
    assert dispatch.extract_verification_references(
        "touch ./src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "write"}]
    assert dispatch.extract_verification_references(
        "touch src//app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "write"}]
    assert dispatch.extract_verification_references(
        "touch src/app/__tests__/") == [
        {"path": "src/app/__tests__", "shape": "write"}]
    # 判不准的形态不提取：绝对路径、家目录、环境变量、glob、越界段。
    assert dispatch.extract_verification_references("touch /etc/passwd") == []
    assert dispatch.extract_verification_references("touch ~/notes.md") == []
    assert dispatch.extract_verification_references("touch $HOME/notes.md") == []
    assert dispatch.extract_verification_references('touch "src/**/*.test.ts"') == []
    assert dispatch.extract_verification_references("touch ../outside/x.test.ts") == []


def test_flag_values_are_not_references():
    """取值型旗标的值不是位置参数（配置路径 ≠ 被验证的文件）。"""
    assert dispatch.extract_verification_references(
        "npx jest --silent src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"}]
    assert dispatch.extract_verification_references(
        "npx jest --config jest.config.js src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"}]
    assert dispatch.extract_verification_references(
        "npx jest --config config/jest.config.js src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"}]


def test_composite_commands_only_count_the_jest_segment():
    """复合命令：只有 jest 那一段算引用。"""
    assert dispatch.extract_verification_references(
        "npm run typecheck && npx jest src/app/__tests__/x.test.ts") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"}]
    assert dispatch.extract_verification_references(
        "npx jest src/app/__tests__/x.test.ts && npm run build") == [
        {"path": "src/app/__tests__/x.test.ts", "shape": "read"}]


# --- b) 覆盖判定（只判写形状） ---------------------------------------------------

def test_write_shape_accident_command_flags_out_of_scope_target():
    """事故原型（写形状）：合同不含 src/stratix-gateway/** ⇒ 判出那个越界写落点。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_WRITE_COMMAND], ACCIDENT_ALLOWED_PATHS)
    assert len(findings) == 1, findings
    assert findings[0]["path"] == ACCIDENT_OUT_OF_SCOPE, findings
    assert findings[0]["command"] == ACCIDENT_WRITE_COMMAND, findings
    assert findings[0]["allowedPaths"] == ACCIDENT_ALLOWED_PATHS, findings


def test_read_shape_accident_command_is_not_reported():
    """同一越界路径的读形状事故（只跑不写）⇒ 放行不拦。

    why 不拦：跑测试只需读，把只读引用扩进写域是污染最小写域
    （实证 task_1798192047722_6 派单四连拒第一拒）。
    """
    assert dispatch.find_contract_mismatch_findings(
        [ACCIDENT_READ_COMMAND], ACCIDENT_ALLOWED_PATHS) == []


def test_covered_write_targets_are_not_reported():
    """覆盖了就零命中（目录前缀 / 精确相等 / 尾缀 glob 三种写法）。"""
    for allowed in (["src/app"], ["src/app/__tests__/x.test.ts"], ["src/app/**"]):
        findings = dispatch.find_contract_mismatch_findings(
            ["touch src/app/__tests__/x.test.ts"], allowed)
        assert findings == [], (allowed, findings)


def test_only_out_of_scope_write_targets_are_reported():
    """多落点部分越界：只点名越界的那条（在合同内的不误伤）。"""
    findings = dispatch.find_contract_mismatch_findings(
        ["touch src/app/__tests__/x.test.ts src/hud/panels/y.test.ts"],
        ["src/app/__tests__"])
    assert [item["path"] for item in findings] == ["src/hud/panels/y.test.ts"], findings


def test_path_segment_prefix_is_not_a_substring_match():
    """路径段前缀比：src/app 不压 src/application（不误伤）。"""
    findings = dispatch.find_contract_mismatch_findings(
        ["touch src/application/x.test.ts"], ["src/app"])
    assert [item["path"] for item in findings] == ["src/application/x.test.ts"], findings


def test_normalized_write_target_is_judged_after_normalization():
    """`./` 前缀归一后再判覆盖（写形状落点同样先归一）。"""
    assert dispatch.find_contract_mismatch_findings(
        ["touch ./src/app/__tests__/x.test.ts"], ["src/app"]) == []
    findings = dispatch.find_contract_mismatch_findings(
        ["touch ./src/other/x.test.ts"], ["src/app"])
    assert [item["path"] for item in findings] == ["src/other/x.test.ts"], findings


# --- c) 文案 ------------------------------------------------------------------

def test_violation_message_names_path_and_reject_semantics():
    """拒收文案点名越界写落点 + 「本次不派单」。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_WRITE_COMMAND], ACCIDENT_ALLOWED_PATHS)
    message = dispatch.contract_mismatch_violation_message(findings)
    assert ACCIDENT_OUT_OF_SCOPE in message, message
    assert ACCIDENT_WRITE_COMMAND in message, message  # findings 行点名命令本体
    assert "本次不派单" in message, message


def test_exemption_message_names_path_and_audit_semantics():
    """豁免文案点名越界写落点 + 「放行（审计留痕）」。"""
    findings = dispatch.find_contract_mismatch_findings(
        [ACCIDENT_WRITE_COMMAND], ACCIDENT_ALLOWED_PATHS)
    message = dispatch.contract_mismatch_exemption_message(findings)
    assert ACCIDENT_OUT_OF_SCOPE in message, message
    assert ACCIDENT_WRITE_COMMAND in message, message
    assert "放行（审计留痕）" in message, message


# --- d) 派单流程级 -------------------------------------------------------------

def test_assign_rejects_out_of_scope_write_without_side_effects():
    """越界写落点 ⇒ 零副作用拒派（连 driver_claim 都不发）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_WRITE_COMMAND,
        *[arg for entry in ACCIDENT_ALLOWED_PATHS for arg in ("--allowed-path", entry)],
    ])
    assert code == 2, (code, stderr)
    assert ACCIDENT_OUT_OF_SCOPE in stderr, stderr
    assert "本次不派单" in stderr, stderr
    assert called == [], called


def test_assign_accepts_covered_reference():
    """写落点在合同内 ⇒ 照常派单（零告警）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", "touch src/app/__tests__/x.test.ts",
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


def test_assign_allows_read_shape_accident_command():
    """读形状事故原型（只跑不写）⇒ 不拦派单（新口径：跑测试只需读）。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_READ_COMMAND,
        *[arg for entry in ACCIDENT_ALLOWED_PATHS for arg in ("--allowed-path", entry)],
    ])
    assert "本次不派单" not in stderr, stderr
    assert called == ["stratix_driver_claim"], called
    assert code != 2, (code, stderr)


def test_assign_exemption_flag_allows_and_leaves_a_trace():
    """显式豁免（--allow-contract-mismatch）⇒ 放行 + stderr 留痕一行。"""
    code, _, stderr, called = run_assign([
        "--verification-command", ACCIDENT_WRITE_COMMAND,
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
