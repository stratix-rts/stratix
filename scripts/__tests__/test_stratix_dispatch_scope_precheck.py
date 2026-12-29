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
  ④ 尾缀 glob 折叠（task_1797464265460_23 · mission_1797461042900_42）：写范围条目的
     `dir/**` / `dir**` / 裸 `**` 折叠为等价裸目录前缀参与覆盖与自洽判定（与 MCP 侧
     isPathPrefix 同一把尺）；其余通配保持字面；报错文案仍原样显示合同条目。
  ⑤ 路径 token 三类分型（本单 mission_1797464289135_53）：预检 B 只把**授权性提及**
     当授权 —— ① 显式写域指令（把 X 写进 Y / 落盘到 Z）照旧要求入 allowedPaths
     （防放水）；② 禁止段（禁改 / 不得写）不提取；③ 说明示例（语义示例 / 对比
     向量 / 行号与代码位置引用）不提取；判不准 fail-open 放行 + 警告（绝不静默
     冤杀）。真实误报钉子：mission_1797461042900_42 的 SPEC 说明段「某目录加双星
     折叠为该目录」折叠语义示例里的 `dir**` / `reports/**` 字面形不再判授权
     （单元级 + 派单流程级各一条）。
  ⑩ 删除动词误伤合法模块名（task_1798082123044_35 · mission_1798082037670_42）：
     ① 合法复合模块名（src/core/character/delete-guard.ts）出现在派单 prompt 里
     ⇒ 不触发硬拦（派单流程级：原 brief 进 assign 走到 discover）；
     ② 「删除 src/foo.ts」式真删除指令在删除处不在写范围时仍硬拦拒派
     （标识符形态的既有口径一并守住，不弱化）。
  ⑪ remove-verb 动词-对象配对收敛 R3（task_1798151326622_3 · mission_1798151293645_4）：
     括注裸 token（两案实证形态：mission id / existsSync）只 warn 不拦；路径形态
     对象（含分隔符 / A9 已知后缀词表 / 基线已存在路径）仍按删除目标判授权面；
     动词紧邻窗口外（跨行 / 隔散文）不配对；既有 case-1 直连宾语钉不弱化。
  ⑫ baselinePreflight 三档透传（mission_1798151338933_9 · task_1798153945382_13）：
     显式 fast/all/off 各一钉（assign 请求体 camelCase baselinePreflight 键值
     逐字透传，前置形状零漂移）；缺省一钉（请求体不含该键，形状与改动前一致）；
     越界值一钉（argparse 本地拒派，零 MCP 侧调用）。
  ⑭ remove-verb 触发词嵌在驼峰名内部（task_1798222853145_56 · mission_1798208590920_17）：
     SPEC 散文里引用既有函数名 `dropSteerDeliveryOutcome`（词头 drop-）⇒ 旧口径把
     驼峰词头当独立删除动词、把名字后半截（SteerDeliveryOutcome）当成被点名的删除对象
     ⇒ 去基线 grep 该词引用处（src/app/services/task-service.ts）⇒ 该文件不在写范围
     ⇒ **正常引用即被拒派**。修后：ASCII 触发词嵌在驼峰 / 字母数字名内部 ⇒ 不是独立
     动词（纯提及零目标）；真删除意图（「删除 dropSteerDeliveryOutcome 函数」）仍判目标、
     仍拒派；CJK 触发词不适用该规则（「删除src/foo.ts」无空格真删除仍拦）。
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


# --- 预检 B 分型（mission_1797464289135_53）的公共样例 ----------------------

# 真实误报句式（SPEC 给定的钉子）：说明段里的折叠语义示例，带路径形 token。
# （带 allowed： 键 —— 事故里这段就长在 allowed 段里，token 被判授权才整单拒派。）
MISSION_EXEMPLAR_SAMPLE = (
    "allowed：折叠语义示例：某目录加双星折叠为该目录"
    "（`dir**` ⇔ `dir/**`，覆盖 reports/** 同目录子路径与兄弟文件）；\n"
)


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


def test_case_3_dispatch_layer_warns_and_proceeds_to_claim():
    """③ 派单流程级：brief.constraints 授权的目录没进合同 ⇒ **警告放行**走到派单。

    ratchet 变更（@since task_1798217753500_37 · mission_1798192103818_6 案卷③）：
    旧口径 allowed 段越界 ⇒ 派单前拒收（exit 2）—— 历史授权（上一轮合同原样继承）
    与本单写范围不同源是常态而非异常，强制继承判拒会让实证任务
    task_1798192047722_6 连吃三拒。新口径：violations 照常计算、逐条点名
    （stderr 留痕「警告放行（审计留痕）」），但不再拦派单 —— 流程走到
    driver_claim（哨兵捕获）；零副作用语义不变（预检仍只读 mission_status）。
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
        assert code != 2, f"降级后不再以 2 拦派单：code={code}，stderr={stderr.getvalue()}"
        # 走到了 driver_claim（哨兵抛 UNEXPECTED_CALL）= 警告放行的可证伪证据；
        # 还没走到 task_assign（哨兵先在 driver_claim 拦下）。
        assert calls == ["stratix_mission_status", "stratix_driver_claim"], calls
        # 留痕不静默：逐条点名越界授权 + 「警告放行（审计留痕）」语义。
        stderr_text = stderr.getvalue()
        assert "src/app/services/__tests__" in stderr_text, stderr_text
        assert "警告放行（审计留痕）" in stderr_text, stderr_text
        assert "本次不派单" not in stderr_text, stderr_text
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
    """「不要删除 X」不是删除意图 ⇒ 不当目标。

    （R3 起 find_identifier_targets 返回 (targets, warnings) 元组 —— [0] 取目标表，
    断言语义与原钉逐字一致：否定句零目标；直连宾语句目标点名 toggle-demo-session。）
    """
    assert dispatch.find_identifier_targets(
        "不要删除 toggle-demo-session，也不得移除它。")[0] == []
    assert dispatch.find_identifier_targets(
        "删除 toggle-demo-session 宿主动作。")[0] == [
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


# --- ④ 尾缀 glob 折叠（task_1797464265460_23 · mission_1797461042900_42）------

def test_suffix_glob_entry_covers_children_and_sibling_files():
    """④ 尾缀 `reports/**` 覆盖同目录子路径与兄弟文件；兄弟目录不回退（路径段边界）。"""
    deliverables = "- `reports/weak-model/x.md`\n- `reports/y.md`\n- `reportsx/a.md`"
    assert dispatch.find_uncovered_deliverables(
        deliverables, ["reports/**"]) == ["reportsx/a.md"]
    # 裸前缀回归：reports 压 reports/a.md，不压 reports-x/a.md（同名前缀兄弟目录）。
    assert dispatch.find_uncovered_deliverables(
        "- `reports/a.md`\n- `reports-x/a.md`", ["reports"]) == ["reports-x/a.md"]
    # 折叠语义 = 裸目录前缀语义：reports/** 与 reports 覆盖判定同判。
    assert dispatch.find_uncovered_deliverables(
        "- `reports/a.md`\n- `reports-x/a.md`", ["reports/**"]) == ["reports-x/a.md"]


def test_non_suffix_wildcards_stay_literal():
    """④ 其余通配保持字面：单星、中间双星、星号点扩展名都覆盖不到真实路径。"""
    deliverables = "- `reports/a.md`\n- `reports/weak-model/x.md`\n- `a/x/b/c.ts`\n- `docs/note.md`"
    for entry in ("reports/*", "a/**/b", "docs/*.md"):
        uncovered = dispatch.find_uncovered_deliverables(deliverables, [entry])
        assert uncovered == [
            "reports/a.md", "reports/weak-model/x.md", "a/x/b/c.ts", "docs/note.md"], \
            f"{entry} 意外产生了覆盖：{uncovered}"
    # 单星 forbidden 同样按字面压不住（与 MCP 侧 isPathPrefix 字面分支同判）。
    assert dispatch.find_scope_consistency_conflict(
        ["reports/a.md"], ["reports/*"]) is None


def test_bare_double_star_covers_whole_repo():
    """④ 裸 `**` = 仓根全仓：一切非空路径都被覆盖；自洽预检里它压住一切 allowed。"""
    assert dispatch.find_uncovered_deliverables(
        "- `src/a/b.ts`\n- `reports/y.md`", ["**"]) == []
    assert dispatch.find_scope_consistency_conflict(
        ["src/a/b.ts"], ["**"]) == ("src/a/b.ts", "**")


def test_two_suffix_glob_shapes_fold_identically():
    """④ 「目录名紧跟双星（无斜杠）」与「目录名/加双星」折叠同效。"""
    deliverables = "- `reports/a.md`\n- `reports/weak-model/x.md`\n- `reportsx/a.md`"
    assert dispatch.find_uncovered_deliverables(deliverables, ["reports**"]) == \
        dispatch.find_uncovered_deliverables(deliverables, ["reports/**"]) == \
        ["reportsx/a.md"]
    # 自洽预检同效：allowed 落在 forbidden 尾缀 glob 之内 ⇒ 两形态同判矛盾。
    assert dispatch.find_scope_consistency_conflict(
        ["reports/secret/x.md"], ["reports**"]) == ("reports/secret/x.md", "reports**")
    assert dispatch.find_scope_consistency_conflict(
        ["reports/secret/x.md"], ["reports/**"]) == ("reports/secret/x.md", "reports/**")


def test_bare_prefix_does_not_swallow_prefix_sibling_dirs_in_conflict():
    """④ 自洽预检按路径段比：裸前缀不压同名前缀兄弟目录（src/app ≠ src/archive）。"""
    assert dispatch.find_scope_consistency_conflict(
        ["src/app"], ["src/archive"]) is None
    assert dispatch.find_scope_consistency_conflict(
        ["src/app/x.ts"], ["src/app"]) == ("src/app/x.ts", "src/app")


def test_fold_only_affects_verdict_messages_stay_verbatim():
    """④ 折叠只影响覆盖判定：审计/报错文案仍原样显示用户写的合同条目。"""
    uncovered = dispatch.find_uncovered_deliverables("- `reports/x.md`", ["reports/*"])
    assert uncovered == ["reports/x.md"], uncovered
    assert dispatch.deliverable_scope_violation_message(uncovered) == \
        "brief.deliverables 交付路径未被 allowedPaths 覆盖：「reports/x.md」 —— 本次不派单"
    assert dispatch.scope_consistency_conflict_message("reports/**", "reports") == \
        ("写范围合同自相矛盾：allowedPaths「reports/**」被 "
         "forbiddenPaths「reports」压住 —— 本次不派单")


def test_suffix_glob_allowed_path_passes_dispatch_preflight():
    """④ 派单流程级：allowed `reports/**` 覆盖 reports 交付 ⇒ 放行到 discover（零副作用）。"""
    spec_file = prompt_file("交付物写范围预检（不点名标识符）。\n")
    try:
        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "reports/**",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（stderr={stderr}）"
        assert reached_discover, "尾缀 glob 合同应放行到 discover（预检不得误杀）"
    finally:
        os.unlink(spec_file)


def test_suffix_glob_conflict_rejects_before_discover():
    """④ 派单流程级：forbidden `reports/**` 压住 allowed `reports/secret/x.ts` ⇒ 拒派零副作用。

    反方向（allowed `reports/**` 撞 forbidden `reports/secret`）是收窄写范围，
    不算矛盾照旧放行 —— 与 MCP 侧 findScopeConsistencyConflict 同判。
    """
    spec_file = prompt_file("交付物写范围预检（不点名标识符）。\n")
    try:
        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "reports/secret/x.ts",
            "--forbidden-path", "reports/**",
            "--verification-command", "npm test",
        ])
        assert code == 2, f"退出码 {code}（预期 2）"
        assert not reached_discover, "自洽预检拒派前不该走到 discover"
        assert "reports/**" in stderr, stderr
        assert "reports/secret/x.ts" in stderr, stderr

        # 收窄方向放行：allowed `reports/**` 撞 forbidden `reports/secret` ⇒ 走到 discover。
        code, _stdout, _stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", prompt_file("再跑一次收窄方向。"),
            "--allowed-path", "reports/**",
            "--forbidden-path", "reports/secret",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（预期 0）"
        assert reached_discover, "收窄方向（forbidden 落在 allowed 内）不算矛盾，应放行"
    finally:
        os.unlink(spec_file)


# --- ⑤ 预检 B 分型（mission_1797464289135_53）：三类路径 token ----------------

def test_exemplar_semantic_sample_is_not_authorization():
    """③-a 语义示例（例如 / 示例：/ 假设）里的路径形 token 不提取。"""
    paths, warnings = dispatch.extract_constraint_paths(
        "allowed：例如 `src/app/task.ts` 就是一个任务入口；\n")
    assert paths == [], f"语义示例被当授权提取了：{paths}"
    assert any("src/app/task.ts" in warning for warning in warnings), \
        f"非授权性提及跳过时没留警告（静默冤杀/静默放行都不行）：{warnings}"


def test_exemplar_line_ref_is_not_authorization():
    """③-b 行号引用 / 反引号代码位置引用里的路径形 token 不提取。"""
    paths, warnings = dispatch.extract_constraint_paths(
        "allowed：入口见 src/app/task.ts:123，另一处见 `src/app/task.ts`；\n")
    assert paths == [], f"行号/代码位置引用被当授权提取了：{paths}"
    assert warnings, "行号引用跳过时没留警告"


def test_exemplar_real_false_positive_sample_is_not_authorization():
    """③-c 真实误报钉子：mission_1797461042900_42 的 SPEC 说明段（折叠语义示例）。

    原句「某目录加双星折叠为该目录」带 `dir**` / `dir/**` / `reports/**` 字面形，
    修复前整单拒派；修复后该段是说明文字 ⇒ 不判授权 ⇒ 不拦（且留警告，不静默）。
    """
    paths, warnings = dispatch.extract_constraint_paths(MISSION_EXEMPLAR_SAMPLE)
    assert paths == [], f"折叠语义示例的字面形被当授权提取了：{paths}"
    assert warnings, "真实误报样例跳过时没留警告"


def test_exemplar_false_positive_no_longer_rejects_dispatch():
    """③-d 派单流程级钉子：brief.constraints 里的折叠语义示例不拦派单（零副作用）。

    镜像 test_case_3_dispatch_layer_rejects_before_assign 的夹具：真实误报样例
    进 brief.constraints。修复前这段的字面形被判授权 ⇒ 整单拒派（退出码 2）；
    修复后说明文字不是授权 ⇒ 放行继续派单流程（走到 driver_claim / task_assign），
    fail-open 警告留痕进 stderr（不许静默）。
    """
    mission_status = {
        "mission": {
            "id": "mission_demo",
            "brief": {
                "requirements": "写折叠语义说明文档。",
                "acceptance": "不发真实 assign",
                "deliverables": "无",
                "constraints": MISSION_EXEMPLAR_SAMPLE,
            },
        },
    }
    calls: list[str] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append(tool)
        if tool == "stratix_mission_status":
            return mission_status
        if tool in ("stratix_driver_claim", "stratix_task_assign"):
            return {"received": True}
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
                        "--allowed-path", "reports/**",
                        "--verification-command", "npm test",
                    ])
        assert code == 0, f"退出码 {code}（预期 0，说明示例不得拒派）；stderr={stderr.getvalue()}"
        assert "stratix_driver_claim" in calls, f"预检误拦，没走到派单调用：{calls}"
        assert "stratix_task_assign" in calls, calls
        captured = stderr.getvalue()
        assert "说明示例" in captured and "dir" in captured, \
            f"fail-open 警告没进 stderr（不许静默）：{captured}"
    finally:
        os.unlink(spec_file)


def test_prohibition_segment_is_not_authorization():
    """② 禁止段（禁改 / 不得写入）里的路径 token 不提取，只留警告。"""
    paths, warnings = dispatch.extract_constraint_paths(
        "allowed：其余一切（禁改 src/hud/screens；不得写入 src/hud/screens/）；\n")
    assert paths == [], f"禁止段里的路径被当授权提取了：{paths}"
    assert warnings, "禁止段跳过时没留警告"


def test_prohibition_does_not_block_dispatch():
    """②-b 流程级：禁止段里的提及不算授权缺口 ⇒ 不拦（禁止本就不该要求入白名单）。"""
    constraints = "allowed：说明：禁改 src/hud/screens；\nforbidden：其余一切；\n"
    allowed = ["src/hud/task.ts"]
    violations, warnings = dispatch.precheck_constraint_coverage([constraints], allowed)
    assert violations == [], f"禁止段提及被当授权缺口拦单了：{violations}"
    assert warnings, "禁止段跳过时没留警告"


def test_write_instruction_still_requires_allowed_paths():
    """①-a 防放水：显式写域指令（把 X 写进 Y）照旧要求入 allowedPaths。"""
    constraints = "allowed：把勘误表写进 reports/sac/；\n"
    violations, _warnings = dispatch.precheck_constraint_coverage([constraints], ["src/app/task.ts"])
    assert violations, "显式写域指令没拦：allowed 段授权的写盘位置必须入合同写范围"
    assert any("reports/sac" in entry for entry in violations), violations
    # 补列后放行（不冤杀）。
    violations, _ = dispatch.precheck_constraint_coverage([constraints], ["reports/sac"])
    assert violations == [], violations


def test_write_instruction_pure_list_still_requires_allowed_paths():
    """①-b 防放水：清单纯形态（裸路径条目 / 键值行）照旧是授权，照旧拦截。"""
    constraints = "allowed：src/app/services/__tests__；\n"
    violations, _ = dispatch.precheck_constraint_coverage([constraints], ["src/app/task.ts"])
    assert violations, "清单纯形态授权没拦（放水了）"
    violations, _ = dispatch.precheck_constraint_coverage([constraints], ["src/app/services/__tests__"])
    assert violations == [], "补列后应放行"


def test_unclassified_token_fails_open_with_warning():
    """判不准 ⇒ fail-open 放行 + 警告（绝不静默冤杀）。"""
    paths, warnings = dispatch.extract_constraint_paths(
        "allowed：补充说明 src/app/unknown-widget.ts 位于主流程；\n")
    assert paths == [], f"判不准的 token 被当授权提取了：{paths}"
    assert warnings, "判不准 fail-open 时没留警告（不许静默）"


def test_dir_scoped_exemplar_is_not_authorization():
    """③-e dir-scoped 句式带示例标记 ⇒ 不提取；真实授权句式照旧提取（防误杀）。"""
    paths, warnings = dispatch.extract_constraint_paths(
        "allowed：例如 src/hud 下 onboarding 相关测试；\n")
    assert paths == [], f"示例句式的 dir-scoped 授权被提取了：{paths}"
    assert warnings, "dir-scoped 示例跳过时没留警告"
    # 真实授权句式（无示例标记）零回退：照旧提取并拦截。
    constraints = "allowed：src/hud 下 onboarding 相关测试；\n"
    violations, _ = dispatch.precheck_constraint_coverage(
        [constraints], ["src/hud/components/onboarding-tour/onboarding-tour.ts"])
    assert violations, "真实 dir-scoped 授权句式不再拦截（误杀了）"


def test_unclassified_and_dir_scoped_still_cover_together():
    """混合段：说明示例 + 真实 dir-scoped-tests 授权并存 ⇒ 只提取后者，照旧拦/放。"""
    constraints = (
        "allowed：例如 `src/app/task.ts` 是入口；另外 src/hud 下 onboarding 相关测试；\n"
    )
    # 合同只有派生的 src/hud/__tests__ 之外的条目 ⇒ 拦（真实授权仍生效）。
    violations, warnings = dispatch.precheck_constraint_coverage(
        [constraints], ["src/app/task.ts"])
    assert violations, "混合段里的真实授权没拦（示例跳过把真实授权也丢了）"
    assert any("src/hud/__tests__" in entry for entry in violations), violations
    assert warnings, "混合段里示例 token 跳过时没留警告"
    # 补列后放行。
    violations, _ = dispatch.precheck_constraint_coverage(
        [constraints], ["src/app/task.ts", "src/hud/__tests__"])
    assert violations == [], violations



# --- ⑥ 自评目录缺省放行（task_1797477898078_3）-----------------------------

def run_assign_capturing(argv: list[str]) -> tuple[int, str, str, list[tuple[str, dict]]]:
    """跑一次真实 assign 并抓住 MCP 调用的工具名与入参（派单流程级钉子用）。

    discover 换哨兵地址、call 换假实现：不发真实请求、零副作用 ——
    只为观察「合同装配出的 allowedPaths 到底长什么样」。
    """
    calls: list[tuple[str, dict]] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append((tool, args))
        return {"received": True}

    stdout, stderr = io.StringIO(), io.StringIO()
    with mock.patch.object(dispatch, "discover", lambda: "local://mcp"):
        with mock.patch.object(dispatch, "call", fake_call):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = dispatch.main(argv)
    return code, stdout.getvalue(), stderr.getvalue(), calls


def assigned_allowed_paths(calls: list[tuple[str, dict]]) -> list[str]:
    """从派单调用里取出实际送出的 allowedPaths（没派出去 ⇒ 空表）。"""
    for tool, args in calls:
        if tool == "stratix_task_assign":
            return list(args.get("allowedPaths") or [])
    return []


def test_rubric_default_is_appended_when_not_explicitly_listed():
    """⑥-① 未显式列 rubric ⇒ 缺省含 docs/rubric/**（纯函数 + 派单流程级）。

    why 有这一条：worker 的自评按仓内惯例落 docs/rubric/agent_*.md，
    合同没显式列 docs/rubric 时，那份自评会被写范围判越界 ⇒ 好交付被冤杀。
    """
    assert dispatch.deriveDefaultRubricSelfEvalPaths(["src/app"], []) == ["docs/rubric/**"]
    # 缺省条目按既有尾缀 glob 折叠语义覆盖自评文件（同把尺，不另造判定）。
    assert dispatch.find_uncovered_deliverables(
        "- `docs/rubric/agent_task_x.md`", ["docs/rubric/**"]) == []
    # 派单流程级：实际送出的 allowedPaths 含该缺省条目。
    spec_file = prompt_file("合同正文（不点名标识符）。\n")
    try:
        code, _stdout, stderr, calls = run_assign_capturing([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "src/app",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（预期 0），stderr={stderr}"
        allowed = assigned_allowed_paths(calls)
        assert "docs/rubric/**" in allowed, allowed
        # 自评缺省条目不进 __tests__ 派生（派生只吃显式条目）。
        assert "docs/rubric/__tests__" not in allowed, allowed
    finally:
        os.unlink(spec_file)


def test_rubric_default_is_not_duplicated_when_explicitly_listed():
    """⑥-② 显式列过 ⇒ 不重复追加（幂等：含更宽的父目录也算列过）。"""
    for explicit in (["docs/rubric"], ["docs/rubric/**"], ["docs"], ["docs/**"], ["**"]):
        assert dispatch.deriveDefaultRubricSelfEvalPaths(explicit, []) == [], explicit
    # 派单流程级：显式列过自评目录时，送出清单里该条目只出现一次。
    spec_file = prompt_file("合同正文（不点名标识符）。\n")
    try:
        code, _stdout, stderr, calls = run_assign_capturing([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "docs/rubric",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（预期 0），stderr={stderr}"
        allowed = assigned_allowed_paths(calls)
        assert allowed.count("docs/rubric") == 1, allowed
        assert "docs/rubric/**" not in allowed, allowed
    finally:
        os.unlink(spec_file)


def test_rubric_default_is_suppressed_when_forbidden_covers_it():
    """⑥-③ forbidden 压住自评目录 ⇒ 不放行（forbidden 压制优先）。

    why 连「forbidden 落在 docs/rubric 之内」也压：那种 forbidden 与补进去的
    docs/rubric/** 撞车 ⇒ 合同自相矛盾 ⇒ 派单被拒（把默认放行变成新的冤杀）。
    """
    for forbidden in (["docs/rubric"], ["docs"], ["docs/**"], ["**"],
                    ["docs/rubric/agent_x.md"]):
        assert dispatch.deriveDefaultRubricSelfEvalPaths(["src/app"], forbidden) == [], \
            forbidden
    # 派单流程级：forbidden 压住 rubric 时合同里没有该缺省条目，且照常派单（零副作用）。
    spec_file = prompt_file("合同正文（不点名标识符）。\n")
    try:
        code, _stdout, stderr, calls = run_assign_capturing([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file,
            "--allowed-path", "src/app",
            "--forbidden-path", "docs/rubric",
            "--verification-command", "npm test",
        ])
        assert code == 0, f"退出码 {code}（预期 0），stderr={stderr}"
        allowed = assigned_allowed_paths(calls)
        assert "docs/rubric/**" not in allowed, allowed
        assert "stratix_task_assign" in [tool for tool, _ in calls], calls
    finally:
        os.unlink(spec_file)


def test_rubric_default_keeps_existing_verdicts_and_ruler():
    """⑥-④ 既有判定不变：别的路径逐字不变；尾缀 glob 折叠语义照旧。"""
    # 非 rubric 路径的覆盖判定逐字不变（缺省条目不改变别的路径的结论）。
    assert dispatch.find_uncovered_deliverables(
        "- `src/app/x.ts`\n- `docs/notes/y.md`", ["src/app"]) == ["docs/notes/y.md"]
    # 尾缀 glob 折叠语义照旧：docs/rubric/** 与裸 docs/rubric 覆盖判定同判。
    assert dispatch.find_uncovered_deliverables(
        "- `docs/rubric/a.md`\n- `docs/notes/b.md`", ["docs/rubric/**"]) == \
        dispatch.find_uncovered_deliverables(
        "- `docs/rubric/a.md`\n- `docs/notes/b.md`", ["docs/rubric"]) == ["docs/notes/b.md"]
    # 自洽预检口径不变：显式条目撞 forbidden 仍判矛盾。
    assert dispatch.find_scope_consistency_conflict(
        ["docs/rubric/x.md"], ["docs/rubric"]) == ("docs/rubric/x.md", "docs/rubric")
    # 派生 __tests__ 白名单口径不变（派生只吃显式条目）。
    assert dispatch.deriveDefaultTestScopePaths(["src/app"]) == ["src/__tests__"]


# --- ⑦ 占位形态路径（task_1797514271846_72 · mission_1797513983405_90）------
#
# 事故形态（task_1797504099445_16）：编组 brief.deliverables 写占位形态路径
# （reports/weak-model/task_<id>.md），合同 allowedPaths 未含 reports/weak-model；
# 预检识别不出 ⇒ fail-open 放行 ⇒ worker 照 brief 写出真实路径 ⇒ G2
# write_scope_violation ⇒ 任务 failed、编组 cancelled（整轮白跑约 18 分钟）。
#
# 判定口径：占位形态按**前缀目录归口校验** —— 取占位路径的已知目录前缀
# （第一个占位段之前的目录段），校验 allowedPaths 是否覆盖该前缀目录。

PLACEHOLDER_DELIVERABLE = "- `reports/weak-model/task_<id>.md`"


def test_placeholder_deliverable_is_judged_by_prefix_directory():
    """⑦-① 归口校验：前缀目录没被 allowedPaths 覆盖 ⇒ 未覆盖清单点名该占位路径。"""
    uncovered = dispatch.find_uncovered_deliverables(
        PLACEHOLDER_DELIVERABLE, ["src"])
    assert uncovered == ["reports/weak-model/task_<id>.md"], uncovered
    # 拒收文案点名「占位形态按前缀目录归口校验」并给出缺失目录。
    message = dispatch.deliverable_scope_violation_message(uncovered)
    assert "占位形态按前缀目录归口校验" in message, message
    assert "reports/weak-model" in message, message
    assert "reports/weak-model/task_<id>.md" in message, message
    assert message == (
        "brief.deliverables 交付路径未被 allowedPaths 覆盖："
        "「reports/weak-model/task_<id>.md」"
        "（占位形态按前缀目录归口校验：缺失目录「reports/weak-model」）"
        " —— 本次不派单"), message


def test_placeholder_deliverable_passes_when_prefix_is_covered():
    """⑦-② 覆盖即放行：前缀目录本身 / 父目录 / 尾缀 glob 三种写法都算覆盖。"""
    for allowed in (["reports/weak-model"], ["reports"], ["reports/**"], ["reports**"]):
        uncovered = dispatch.find_uncovered_deliverables(
            PLACEHOLDER_DELIVERABLE, allowed)
        assert uncovered == [], f"{allowed} 意外产生了覆盖：{uncovered}"
    # 只列了同级的其它目录 ⇒ 仍然拦（不误放）。
    uncovered = dispatch.find_uncovered_deliverables(
        PLACEHOLDER_DELIVERABLE, ["reports/perf"])
    assert uncovered == ["reports/weak-model/task_<id>.md"], uncovered


def test_placeholder_without_known_prefix_fails_open_with_warning():
    """⑦-③ 完全解析不了（占位段在首段 ⇒ 没有已知目录前缀）⇒ fail-open + 警告。"""
    uncovered = dispatch.find_uncovered_deliverables("- `task_<id>.md`", ["src"])
    assert uncovered == [], f"完全解析不了的输入被当违规拦了：{uncovered}"
    warnings = dispatch.find_placeholder_scope_warnings("- `task_<id>.md`")
    assert warnings, "fail-open 时没留警告（不许静默）"
    assert "占位形态按前缀目录归口校验" in warnings[0], warnings
    # 占位段在中间段 ⇒ 已知前缀是它之前的目录段（reports）。
    uncovered = dispatch.find_uncovered_deliverables(
        "- `reports/<dir>/x.md`", ["src"])
    assert uncovered == ["reports/<dir>/x.md"], uncovered
    assert dispatch.find_uncovered_deliverables(
        "- `reports/<dir>/x.md`", ["reports"]) == []


def test_placeholder_and_concrete_deliverables_are_judged_together():
    """⑦-④ 占位形态与普通路径并存 ⇒ 各判各的；普通路径的文案逐字不变。"""
    deliverables = "- `reports/a.md`\n- `reports/weak-model/task_<id>.md`"
    uncovered = dispatch.find_uncovered_deliverables(deliverables, ["src"])
    assert uncovered == [
        "reports/a.md", "reports/weak-model/task_<id>.md"
    ], uncovered
    message = dispatch.deliverable_scope_violation_message(uncovered)
    assert "「reports/a.md」" in message, message
    assert "（占位形态按前缀目录归口校验：缺失目录「reports/weak-model」）" in message, message


def test_placeholder_deliverable_rejects_dispatch_before_assign():
    """⑦-⑤ 派单流程级：占位形态交付路径的目录没进合同 ⇒ 派单前拒收（零副作用）。

    镜像真实事故（task_1797504099445_16）：断言不发 driver_claim、不发 task_assign。
    """
    mission_status = {
        "mission": {
            "id": "mission_demo",
            "brief": {
                "requirements": "写验证报告。",
                "acceptance": "不发 assign",
                "deliverables": PLACEHOLDER_DELIVERABLE,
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

    spec_file = prompt_file("合同正文。\n")
    stdout, stderr = io.StringIO(), io.StringIO()
    try:
        with mock.patch.object(dispatch, "discover", lambda: "local://mcp"):
            with mock.patch.object(dispatch, "call", fake_call):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    code = dispatch.main([
                        "assign", "--instance", "wsp_test", "--character", "character_test",
                        "--prompt-file", spec_file, "--mission-id", "mission_demo",
                        "--allowed-path", "src",
                        "--verification-command", "npm test",
                    ])
        assert code == 2, f"退出码 {code}（预期 2），stderr={stderr.getvalue()}"
        assert "stratix_task_assign" not in calls, calls
        assert "stratix_driver_claim" not in calls, calls
        captured = stderr.getvalue()
        assert "占位形态按前缀目录归口校验" in captured, captured
        assert "reports/weak-model" in captured, captured
    finally:
        os.unlink(spec_file)


def test_placeholder_deliverable_passes_dispatch_when_prefix_covered():
    """⑦-⑥ 派单流程级：前缀目录进了合同 ⇒ 放行（不冤杀占位形态交付物）。"""
    mission_status = {
        "mission": {
            "id": "mission_demo",
            "brief": {
                "requirements": "写验证报告。",
                "acceptance": "不发真实 assign",
                "deliverables": PLACEHOLDER_DELIVERABLE,
                "constraints": "无",
            },
        },
    }
    calls: list[str] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append(tool)
        if tool == "stratix_mission_status":
            return mission_status
        if tool in ("stratix_driver_claim", "stratix_task_assign"):
            return {"received": True}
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
                        "--allowed-path", "reports/weak-model",
                        "--verification-command", "npm test",
                    ])
        assert code == 0, f"退出码 {code}（预期 0），stderr={stderr.getvalue()}"
        assert "stratix_task_assign" in calls, calls
        assert "占位形态按前缀目录归口校验" not in stderr.getvalue(), stderr.getvalue()
    finally:
        os.unlink(spec_file)


# --- ⑧ 读 / 写意图分档（task_1797798855141_17）-----------------------------

READ_REFERENCE_DELIVERABLE = "先读 docs/WEAK-MODEL-EVAL.md（只读参考不修改）"
WRITE_DELIVERABLE = "交付物：docs/WEAK-MODEL-EVAL.md"


def test_read_reference_with_trailing_read_only_qualifier_is_not_a_deliverable():
    """⑧-① 「先读 …（只读参考不修改）」是读语义，allowedPaths 不含 docs/ 也放行。"""
    split = dispatch.split_deliverable_paths(READ_REFERENCE_DELIVERABLE)
    assert split == {
        "writePaths": [],
        "readPaths": ["docs/WEAK-MODEL-EVAL.md"],
    }, split
    assert dispatch.find_uncovered_deliverables(
        READ_REFERENCE_DELIVERABLE, ["scripts/"]) == []


def test_write_deliverable_still_requires_allowed_paths_coverage():
    """⑧-② 「交付物：…」是写语义，allowedPaths 未覆盖时照旧拒派。"""
    split = dispatch.split_deliverable_paths(WRITE_DELIVERABLE)
    assert split == {
        "writePaths": ["docs/WEAK-MODEL-EVAL.md"],
        "readPaths": [],
    }, split
    uncovered = dispatch.find_uncovered_deliverables(WRITE_DELIVERABLE, ["scripts/"])
    assert uncovered == ["docs/WEAK-MODEL-EVAL.md"], uncovered
    assert dispatch.deliverable_scope_violation_message(uncovered) == (
        "brief.deliverables 交付路径未被 allowedPaths 覆盖："
        "「docs/WEAK-MODEL-EVAL.md」 —— 本次不派单")


# --- ⑨ 基线漂移警告（task_1797804696360_7 · mission_1797769994841_9）---------
#
# 实证 task_1797768477783_30：父会话本地合并未 push 即派补丁单 ⇒ worktree 被切到
# origin/master（旧 master）⇒ worker 改动引用新引擎类型 ⇒ 网关验证 TS 全红。
# 预检在「未显式 --base-ref 且 baseCommit ≠ 本地 master HEAD」时出一行警告（含两 sha
# + 钉本地头提示），不阻断；显式 --base-ref 与无漂移时不出警告。

def make_repo_with_master(base_content: str = "x\n") -> tuple[str, str]:
    """造带本地 master 与 refs/remotes/origin/master 的临时仓，回报 (仓根, HEAD sha)。"""
    repo, sha = make_repo({"fixture.txt": base_content})
    # 本地 master 与伪 origin/master 都钉在基提交上（无漂移起点）。
    subprocess.run(["git", "-C", repo, "update-ref", "refs/heads/master", sha],
                   check=True)
    subprocess.run(
        ["git", "-C", repo, "update-ref", "refs/remotes/origin/master", sha],
        check=True)
    return repo, sha


def advance_master(repo: str, name: str, content: str) -> str:
    """在仓里追加一次提交并把本地 master 推到它，回报新 sha。"""
    target = Path(repo) / name
    target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "-C", repo, "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", repo, "-c", "user.email=t@t", "-c", "user.name=t",
         "-c", "commit.gpgsign=false", "commit", "-q", "-m", "ahead"],
        check=True)
    sha = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"],
                         check=True, capture_output=True, text=True).stdout.strip()
    subprocess.run(["git", "-C", repo, "update-ref", "refs/heads/master", sha],
                   check=True)
    return sha


def assign_argv_for_drift(*extra: str) -> list[str]:
    return [
        "assign", "--instance", "wsp_test", "--character", "character_test",
        "--prompt-file", prompt_file("修个东西"),
        "--allowed-path", "reports/weak-model",
        "--verification-command", "npm test",
        *extra,
    ]


def test_drift_warning_unit_lists_both_short_shas():
    """⑨-① 单元级：本地 master 领先 ⇒ 警告含两侧短 sha 与钉本地头提示。"""
    repo, base_sha = make_repo_with_master()
    ahead_sha = advance_master(repo, "ahead.txt", "y\n")
    warning = dispatch.find_base_ref_drift_warning(repo, "origin/master", False)
    assert warning is not None
    assert base_sha[:8] in warning, warning
    assert ahead_sha[:8] in warning, warning
    assert "--base-ref 钉本地头" in warning, warning
    # 显式 --base-ref ⇒ 调用方已自行选择 ⇒ 不出警告。
    assert dispatch.find_base_ref_drift_warning(repo, "origin/master", True) is None
    # 无漂移（origin/master == 本地 master HEAD）⇒ 不出警告。
    repo2, _sha2 = make_repo_with_master()
    assert dispatch.find_base_ref_drift_warning(repo2, "origin/master", False) is None


def test_drift_warning_missing_refs_stay_silent():
    """⑨-② 判不了不猜：无 origin/master 或无本地 master ⇒ 静默跳过（不刷噪音）。"""
    repo, _sha = make_repo_with_master()
    # 无本地 master 分支 ⇒ 静默。
    subprocess.run(["git", "-C", repo, "update-ref", "-d", "refs/heads/master"],
                   check=True)
    assert dispatch.find_base_ref_drift_warning(repo, "origin/master", False) is None
    # 无 origin/master ⇒ 静默（解析失败已有预检 A 的 fail-open 警告，不重复刷行）。
    repo2, _sha2 = make_repo({"fixture.txt": "x\n"})
    assert dispatch.find_base_ref_drift_warning(repo2, "origin/master", False) is None


def test_assign_warns_baseline_drift_without_blocking():
    """⑨-③ 流程级：未显式 --base-ref 且本地 master 领先 ⇒ 警告出现且含两 sha，
    但不阻断（照常走到 discover，缺省基线语义不变）。"""
    repo, base_sha = make_repo_with_master()
    ahead_sha = advance_master(repo, "ahead.txt", "y\n")
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_drift()
        argv[argv.index("--prompt-file") + 1] = spec_file
        code, _stdout, stderr, reached = run_assign(argv, repo_root=repo)
        assert "基线漂移警告" in stderr, stderr
        assert base_sha[:8] in stderr, stderr
        assert ahead_sha[:8] in stderr, stderr
        assert "--base-ref 钉本地头" in stderr, stderr
        # 不阻断：警告后照常走到 discover（哨兵）。
        assert reached, f"未走到 discover：stderr={stderr}"
        assert code == 0, f"退出码 {code}（预期 0），stderr={stderr}"
    finally:
        os.unlink(spec_file)


def test_assign_explicit_base_ref_suppresses_drift_warning():
    """⑨-④ 流程级：同样漂移，显式 --base-ref（即使是 origin/master）⇒ 无警告。"""
    repo, _base_sha = make_repo_with_master()
    advance_master(repo, "ahead.txt", "y\n")
    spec_file = prompt_file("修个东西")
    try:
        for explicit in ("master", "origin/master"):
            argv = assign_argv_for_drift("--base-ref", explicit)
            argv[argv.index("--prompt-file") + 1] = spec_file
            _code, _stdout, stderr, reached = run_assign(argv, repo_root=repo)
            assert "基线漂移警告" not in stderr, (explicit, stderr)
            assert reached, f"显式 --base-ref {explicit} 未走到 discover：{stderr}"
    finally:
        os.unlink(spec_file)


def test_assign_no_warning_when_local_master_equals_origin():
    """⑨-⑤ 流程级：本地 master = origin/master ⇒ 无警告（缺省姿势零新增噪音）。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_drift()
        argv[argv.index("--prompt-file") + 1] = spec_file
        _code, _stdout, stderr, reached = run_assign(argv, repo_root=repo)
        assert "基线漂移警告" not in stderr, stderr
        assert reached, f"未走到 discover：stderr={stderr}"
    finally:
        os.unlink(spec_file)


# --- ⑩ 删除动词误伤合法模块名（task_1798082123044_35 · mission_1798082037670_42）----
#
# 实证（2026-12-24 11:13）：父会话派 mission_1798069513340_12（给
# src/core/character/delete-guard.ts 补单测）被预检 A 硬拦拒派 —— 触发词 "delete"
# 嵌在文件名里，旧口径把文件名整体 token 化后拆成「动词段 + 对象段」，对象段
# "guard.ts" 被当成删除动作点名的标识符 ⇒ 基线上 30+ 个无关文件（heapsnapshot /
# perf 探针 json / repo-split manifest）被点名 ⇒ 合法写单测的单被判成删代码单。
# 二次实证：连修复本缺陷的派单 SPEC 都因要写出该文件名而被同一规则硬拦。
#
# ① 合法复合模块名出现在派单 prompt 里 ⇒ 不触发硬拦；
# ② 「删除 src/foo.ts」式真删除指令在删除处不在写范围时仍硬拦拒派（真删除不被放过）。

# mission_1798069513340_12 的 brief 原文（requirements / acceptance / deliverables /
# constraints 四段，逐字取自 mission-metadata 里的编组任务 brief）。
MISSION_12_BRIEF = {
    "requirements":
        "2026-12-24 分支审计实证：master 的 src/core/character/delete-guard.ts 零测试引用"
        "（git grep delete-guard 于 __tests__ 零命中）；历史分支 qwen4/t2-tests 曾为旧路径 "
        "src/core/character-delete-guard.ts 写过 408 行单测但未合并，模块重构搬家后测试未跟上。"
        "角色删除是数据安全守卫，无测试保护属真实缺口。",
    "acceptance":
        "①src/core/character/__tests__/delete-guard.test.ts 覆盖允许/拒绝两类路径与引用存在性"
        "检查边界（至少 5 个用例）；②npx jest src/core/character/__tests__/delete-guard.test.ts "
        "全绿；③npm run typecheck 绿；④测试断言行为而非实现细节。",
    "deliverables":
        "src/core/character/__tests__/delete-guard.test.ts + "
        "reports/weak-model/<task_id>.md（记录一次通过率口径的自报模型与返修轮数）。",
    "constraints":
        "独立 worktree（git worktree add -b）；禁 push/PR/merge/npm ci/改 package*.json；"
        "先读 delete-guard.ts 及其调用方源码再写；术语按 docs/UBIQUITOUS-LANGUAGE.md；"
        "卡住走 stratix_task_question；idle 240s；60min 硬顶。",
}


def test_compound_module_name_in_prompt_is_not_a_removal_target():
    """① 单元级：复合模块名（delete-guard.ts / 路径形态）不被当成删除动作点名的对象。

    修复前：文件名被拆成「动词段 delete + 对象段 guard.ts」⇒ guard.ts 成为删除目标。
    修复后：触发词嵌在名字 / 路径里 ⇒ 不是独立动词 ⇒ 零目标。
    """
    for text in (
        "给 src/core/character/delete-guard.ts 补单测",
        "先读 delete-guard.ts 及其调用方源码再写",
        "master 的 src/core/character/delete-guard.ts 零测试引用",
        "旧路径 src/core/character-delete-guard.ts 曾写过单测",
    ):
        # （R3 起返回 (targets, warnings) 元组，[0] 取目标表；断言语义不变。）
        assert dispatch.find_identifier_targets(text)[0] == [], \
            f"{text} 里的复合模块名被当成删除目标了"
    # 留痕：名字 / 路径形态的触发词片段要能被点名（绝不静默）。
    assert "src/core/character/delete-guard.ts" in \
        dispatch.find_name_only_triggers("给 src/core/character/delete-guard.ts 补单测")


def test_legitimate_compound_module_name_does_not_reject_dispatch():
    """① 派单流程级：mission_1798069513340_12 的原 brief 进 assign ⇒ 不被预检 A 硬拦。

    修复前：预检 A 把「guard.ts」当删除目标 ⇒ 基线上 30+ 个无关文件被点名 ⇒
    整单拒派（合法写单测的单被判成删代码单）。
    修复后：零违规 ⇒ 走到 discover（哨兵），不建单、不占角色。
    """
    repo, sha = make_repo({
        "src/core/character/delete-guard.ts":
            "export function guardDelete(): boolean { return true; }\n",
        "src/core/character/manager.ts":
            "import { guardDelete } from './delete-guard';\n",
        "src/core/character/__tests__/delete-guard.test.ts":
            "test('guard', () => { expect(true).toBe(true); });\n",
    })
    allowed = ["src/core/character/__tests__", "reports/weak-model"]
    try:
        violations, _warnings = dispatch.precheck_reference_coverage(
            list(MISSION_12_BRIEF.values()), allowed, sha, repo_root=repo)
        assert not violations, f"合法复合模块名被当成删除动作拦下了：{violations}"

        spec_file = prompt_file(
            "## 背景\n" + "\n".join(MISSION_12_BRIEF[key] for key in
                                   ("requirements", "acceptance", "deliverables", "constraints"))
            + "\n")
        try:
            code, _stdout, stderr, reached_discover = run_assign([
                "assign", "--instance", "wsp_test", "--character", "character_test",
                "--prompt-file", spec_file, "--base-ref", sha,
                "--allowed-path", "src/core/character/__tests__",
                "--allowed-path", "reports/weak-model",
                "--verification-command", "npm test",
            ], repo_root=repo)
            assert code == 0, f"退出码 {code}（预期 0），stderr={stderr}"
            assert reached_discover, f"预检 A 误拦，没走到 discover：{stderr}"
        finally:
            os.unlink(spec_file)
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


def test_real_delete_instruction_is_still_rejected():
    """② 真删除指令仍硬拦拒派（修复不许把「真要删除」的口子打开）。

    (a)「删除 src/foo.ts」式 —— 删除目标不在写范围内 ⇒ 拒派（零副作用，走不到 discover）；
    (b)「删除 <标识符>」式 —— 标识符在基线上的引用处不在写范围内 ⇒ 拒派（既有口径不弱化）。
    """
    repo, sha = make_repo({
        "src/foo.ts": "export const foo = 1;\n",
        "src/registry.ts": "import { foo } from './foo';\n",
        "src/hud/lib/app-actions.ts":
            "export const actions = ['toggle-demo-session'];\n",
        "src/hud/screens/main-screen.ts":
            "registerAppAction('toggle-demo-session', () => {});\n",
    })
    try:
        # (a) 路径形态的真删除指令：删除目标不在写范围 ⇒ 拒派。
        violations, _warnings = dispatch.precheck_reference_coverage(
            ["合同要求删除 src/foo.ts 并迁移其调用方。"],
            ["src/app"], sha, repo_root=repo)
        assert violations, "「删除 src/foo.ts」式真删除指令被放行了（口子被打开）"
        assert any("src/foo.ts" in entry for entry in violations), violations

        # 目标在写范围内 ⇒ 放行（不误杀）。
        violations, _warnings = dispatch.precheck_reference_coverage(
            ["合同要求删除 src/foo.ts 并迁移其调用方。"],
            ["src/foo.ts", "src/registry.ts"], sha, repo_root=repo)
        assert not violations, violations

        # (b) 标识符形态的真删除指令：引用处不在写范围 ⇒ 拒派（既有口径不弱化）。
        violations, _warnings = dispatch.precheck_reference_coverage(
            ["合同要求删除 toggle-demo-session 宿主动作并不留死代码。"],
            ["src/hud/lib/app-actions.ts"], sha, repo_root=repo)
        assert violations, "「删除 <标识符>」式真删除指令被放行了（口径被弱化）"
        assert any("src/hud/screens/main-screen.ts" in entry for entry in violations), violations

        # 派单流程级：路径形态的真删除指令 ⇒ 本地拒派且零副作用。
        spec_file = prompt_file("合同要求删除 src/foo.ts 并迁移其调用方。\n")
        try:
            code, _stdout, stderr, reached_discover = run_assign([
                "assign", "--instance", "wsp_test", "--character", "character_test",
                "--prompt-file", spec_file, "--base-ref", sha,
                "--allowed-path", "src/app",
                "--verification-command", "npm test",
            ], repo_root=repo)
            assert code == 2, f"退出码 {code}（预期 2），stderr={stderr}"
            assert not reached_discover, "真删除指令拒派前不该走到 discover"
            assert "src/foo.ts" in stderr, stderr
        finally:
            os.unlink(spec_file)
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


# ---------------------------------------------------------------------------
# ⑪ remove-verb 动词-对象配对收敛 R3（task_1798151326622_3 · mission_1798151293645_4）
# ---------------------------------------------------------------------------

# 两案实证的原文形态（收敛前被零副作用硬拦的冤案，按原文复现）。
CASE_A_MISSION_1798069513340_12 = (
    "角色删除守卫单测补全（mission_1798069513340_12）：为 delete-guard 补齐"
    "角色删除守卫的单测。")
CASE_B_MISSION_1798150263573_30 = (
    "确认目录被删（existsSync=false）后回报，并同步更新文档。")


def test_r3_bracket_allusion_bare_tokens_warn_without_blocking():
    """① 两案实证：括注里的裸 token 只 warn 不拦（零副作用拒派是病灶）。

    (a) mission_1798069513340_12：「删除」后随括注 mission id —— 不得进目标表；
    (b) mission_1798150263573_30：「删」后括注裸 token（existsSync=false）—— 同上。
    两案都要留痕：warnings 里看得见「为什么没拦」（绝不静默）。
    """
    targets, warnings = dispatch.find_identifier_targets(CASE_A_MISSION_1798069513340_12)
    assert targets == [], f"括注裸 token 被当成删除目标了：{targets}"
    assert warnings, "裸 token 没留痕（静默放行）"
    assert "mission_1798069513340_12" in warnings[0], warnings

    targets, warnings = dispatch.find_identifier_targets(CASE_B_MISSION_1798150263573_30)
    assert targets == [], f"括注裸 token 被当成删除目标了：{targets}"
    assert warnings, "裸 token 没留痕（静默放行）"

    # 预检全流程级：两案原文过 precheck ⇒ 零违规（不再零副作用拒派）。
    repo, sha = make_repo({"src/foo.ts": "export const foo = 1;\n"})
    try:
        violations, _w = dispatch.precheck_reference_coverage(
            [CASE_A_MISSION_1798069513340_12, CASE_B_MISSION_1798150263573_30],
            ["src/foo.ts"], sha, repo_root=repo)
        assert not violations, f"两案实证原文仍被硬拦：{violations}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


def test_r3_path_shaped_objects_are_still_targets():
    """② 路径形态对象仍按删除目标判（收敛不许把真删除口子打开）。

    (a) 含路径分隔符（src/foo.ts）—— 既有 A8 口径；
    (b) 命中 A9 已知文件后缀词表（foo.ts 纯文件名）；
    (c) 命中基线（base_ref）已存在路径（裸形但基线上真实存在）。
    """
    # (a) 含路径分隔符（src/foo.ts）—— R3 配对通道按设计让位 A8 通道（token
    #     词表不含分隔符），A8 收整条路径；全流程仍硬拦（真删除口子不打开）。
    assert dispatch.find_path_removal_targets("删除 src/foo.ts。") == ["src/foo.ts"], \
        "A8 通道没收含路径分隔符的删除对象"
    repo, sha = make_repo({"src/foo.ts": "export const foo = 1;\n",
                           "src/registry.ts": "import { foo } from './foo';\n"})
    try:
        violations, _w = dispatch.precheck_reference_coverage(
            ["删除 src/foo.ts。"], ["src/app"], sha, repo_root=repo)
        assert any("src/foo.ts" in entry for entry in violations), \
            f"路径形态真删除没拦（口子被打开）：{violations}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)

    targets, _w = dispatch.find_identifier_targets("删除 foo.ts。")
    assert targets == [("remove-verb", "remove", "foo.ts")], \
        "A9 后缀词表命中的纯文件名没进目标表"

    repo, sha = make_repo({"src/legacy.ts": "export const legacy = 1;\n"})
    try:
        targets, _w = dispatch.find_identifier_targets(
            "删除 legacy.ts 并迁移调用方。", dispatch.BaselinePaths(repo, sha))
        assert any(token == "legacy.ts" for _r, _k, token in targets), \
            "基线已存在路径（basename 口径）没进目标表"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


def test_r3_pairing_window_requires_verb_adjacency():
    """③ 配对窗口限定动词紧邻：跨行 / 远距不配对。

    (a) 对象与动词隔着换行 —— 不配对（零目标，连 warn 都不留：远处的 token
        不算这个动词的对象）；
    (b) 动词后隔着散文才出现 token —— 不配对；
    (c) 对照组：同括号内紧随（「删除（src/foo.ts）」）—— 照配对（真目标）。
    """
    targets, warnings = dispatch.find_identifier_targets(
        "删除以下内容：\nsrc/foo.ts 和其他文件。")
    assert targets == [], f"跨行对象被配对了：{targets}"
    assert warnings == [], f"窗口外 token 不该留配对痕迹：{warnings}"

    targets, warnings = dispatch.find_identifier_targets(
        "删除逻辑要重写，注意 toggle-demo-session 的调用方。")
    assert targets == [], f"远距 token 被配对了：{targets}"
    assert warnings == [], warnings

    # 对照组：同括号内紧随真路径 ⇒ A8 通道收整条路径（R3 的 `/` 前缀让位 A8
    # 不重复收录），预检全流程仍拦 —— 真删除口子不因收敛而打开。
    repo, sha = make_repo({"src/foo.ts": "export const foo = 1;\n",
                           "src/registry.ts": "import { foo } from './foo';\n"})
    try:
        violations, _w = dispatch.precheck_reference_coverage(
            ["删除（src/foo.ts）及其引用。"], ["src/app"], sha, repo_root=repo)
        assert any("src/foo.ts" in entry for entry in violations), \
            f"同括号紧随的真路径删除没拦（漏真删除）：{violations}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


def test_r4_line_end_object_does_not_crash_and_path_shaped_still_blocked():
    """R4 钉①：对象 token 顶到配对窗口末尾（行尾）不崩，真去除对象仍拦。

    缺陷实证（R3 fc4098c3）：token 末尾==窗口末尾时 `window[end]` 越界读，
    IndexError 炸穿 precheck_reference_coverage → assign 整体崩溃。
    (a) 行尾路径形态对象（delete-guard.ts 顶行尾）⇒ 不崩，①路径形态判据照走
        （配对层仍收目标），预检全流程仍拦（真去除口子不因设防而打开）；
    (b) 对照：token 后有标点 ⇒ 照常判读，行为不变。
    """
    # (a) 配对层：行尾路径形态对象仍收目标（判读行为不变）
    targets, _w = dispatch.find_identifier_targets("- 删除 delete-guard.ts")
    assert any(token == "delete-guard.ts" for _r, _k, token in targets), \
        f"行尾路径形态对象丢失：{targets}"
    # (a) 预检全流程：不崩，且真去除对象（基线已存在、不在写范围内）仍拦
    repo, sha = make_repo({"delete-guard.ts": "export const guard = 1;\n"})
    try:
        violations, _w2 = dispatch.precheck_reference_coverage(
            ["- 删除 delete-guard.ts"], ["src/**"], sha, repo_root=repo)
        assert any("delete-guard.ts" in entry for entry in violations), \
            f"行尾真去除对象没拦（漏真删除）：{violations}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)

    # (b) 对照：token 后有标点（「删除 useLegacySync（旧同步钩子）」）不崩
    _t, _w3 = dispatch.find_identifier_targets("- 删除 useLegacySync（旧同步钩子）")


def test_r4_line_end_bare_identifier_follows_bare_token_bucket():
    """R4 钉②：行尾裸标识符（useLegacySync 顶行尾）不按崩溃路径处理。

    缺陷实证同钉①：修复前行尾 token 一律 IndexError。修复后判读必须与
    R3 既有口径完全一致 —— 直连宾语且像代码符号 ⇒ 既有目标判（case-1 同款，
    行尾与行中等价）；预检入口（真实崩溃面）不崩、返回面不变形。
    """
    # 配对层：行尾判读 == 行中判读（既有判据，不因越界设防而变向）
    targets_end, _ = dispatch.find_identifier_targets("- 删除 useLegacySync")
    targets_mid, _ = dispatch.find_identifier_targets(
        "- 删除 useLegacySync 后清理缓存")
    assert targets_end == targets_mid, \
        f"行尾与行中判读不等价：{targets_end} != {targets_mid}"
    assert any(token == "useLegacySync" for _r, _k, token in targets_end), \
        f"行尾直连宾语代码符号丢了既有目标判（case-1 口径）：{targets_end}"
    # 预检入口（真实崩溃面）：不崩，行尾裸标识符照走既有引用面分档 ——
    # 基线有引用且不在写范围内 ⇒ 既有「引用处越界」拦截（fail-closed 不变）。
    repo, sha = make_repo({"src/legacy.ts":
                           "import { useLegacySync } from './legacy-sync';\n"})
    try:
        violations, precheck_warnings = dispatch.precheck_reference_coverage(
            ["- 删除 useLegacySync"], ["docs/**"], sha, repo_root=repo)
        assert any("useLegacySync" in entry for entry in violations), \
            f"行尾裸标识符引用面判读变形：{violations}"
        assert isinstance(precheck_warnings, list), precheck_warnings
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


# --- ⑫ baselinePreflight 三档透传（mission_1798151338933_9 · task_1798153945382_13）
# ----------------------------------------------------------------------------
#
# SPEC：scripts/stratix-dispatch.py 的 assign 参数构造段缺 baselinePreflight 键 ⇒
# 修「已知稳定红」类任务（验收命令在基线上必然红）时 fast 档基线实跑必拒派，
# 父会话被迫 MCP 直调绕行。本组钉子守住：显式 fast / all / off 三值逐字透传
# （camelCase 键、值原样、档位语义不改 —— 对齐 MCP 侧 task.ts 的
# BASELINE_PREFLIGHT_MODES）、缺省不发送（请求形状与改动前逐字一致）、
# 三值之外本地拒派零副作用（argparse choices，不 discover、不 driver_claim、
# 不发 assign）。捕获方式：discover / call 全换哨兵 —— assign 请求体原样
# 落进 captured，逐键断言；真源自查与仓根定位都钉到临时仓（零宿主依赖）。


def assign_argv_for_preflight(*extra: str) -> list[str]:
    return [
        "assign", "--instance", "wsp_test", "--character", "character_test",
        "--prompt-file", prompt_file("修个东西"),
        "--allowed-path", "reports/weak-model",
        "--verification-command", "npm test",
        *extra,
    ]


def run_assign_capture(argv: list[str], repo_root: str
                       ) -> tuple[int, str, str, dict, list]:
    """跑一次真实 assign（discover / call 换哨兵捕获），回报
    (退出码, stdout, stderr, captured, calls)。

    captured["assign_args"] = 发给 stratix_task_assign 的请求体原样字典；
    calls = [(工具名或 "discover", 参数)] 全序列 —— 越界拒派钉子用它断言零调用。
    环境钉：STRATIX_DISPATCH_REPO_ROOT 与 STRATIX_DISPATCH_SOURCE_VERSION_REPO
    都指向临时仓（真源自查 / 仓根定位对宿主检出零依赖；临时仓本地 master 与
    伪 origin/master 同钉基提交 ⇒ 无基线漂移噪音）。
    """
    captured: dict = {"assign_args": None}
    calls: list = []

    def fake_discover(candidate_urls=None):
        calls.append(("discover", None))
        return "http://127.0.0.1:1/mcp"

    def fake_call(base, tool, args, timeout=90):
        calls.append((tool, args))
        if tool == "stratix_task_assign":
            captured["assign_args"] = args
        return {"task_id": "task_capture", "title": "透传捕获"}

    stdout, stderr = io.StringIO(), io.StringIO()
    environment = dict(os.environ)
    environment["STRATIX_DISPATCH_REPO_ROOT"] = repo_root
    environment["STRATIX_DISPATCH_SOURCE_VERSION_REPO"] = repo_root
    with mock.patch.dict(os.environ, environment, clear=False):
        with mock.patch.object(dispatch, "discover", fake_discover), \
                mock.patch.object(dispatch, "call", fake_call):
            with contextlib.redirect_stdout(stdout), \
                    contextlib.redirect_stderr(stderr):
                try:
                    code = dispatch.main(argv)
                except SystemExit as exit_signal:
                    code = exit_signal.code if isinstance(exit_signal.code, int) else 0
    return code, stdout.getvalue(), stderr.getvalue(), captured, calls


def assert_assign_request_shape(args: dict, baseline_preflight) -> None:
    """assign 请求体逐键断言：除 baselinePreflight 外，与改动前公开缺省形状一致。

    baseline_preflight=None ⇒ 键不得出现（缺省不发送）；否则必须恰为该档位值
    （值原样透传，不改名不改档）。其余既有键按「改动前缺省请求形状」钉住 ——
    新键只许是加法，不许漂移任何既有键。
    """
    if baseline_preflight is None:
        assert "baselinePreflight" not in args, args
    else:
        assert args.get("baselinePreflight") == baseline_preflight, args
    assert args["timeout_ms"] == 1_800_000, args
    assert args["workspace"] == {"base_ref": "origin/master"}, args
    assert "idle_timeout_ms" not in args, args
    assert "max_output_events" not in args, args
    assert "title" not in args, args
    assert "mission_id" not in args, args
    assert "allowEmptyDelivery" not in args, args
    assert "allowContractMismatch" not in args, args
    assert "whitespaceExemptPaths" not in args, args
    assert "continueFromTaskId" not in args, args
    assert "allow_reroute" not in args, args
    assert "reroute_policy" not in args, args


def test_assign_baseline_preflight_fast_passthrough():
    """⑫-①a 显式 fast：camelCase baselinePreflight 键逐字透传，其余形状零漂移。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_preflight("--baseline-preflight", "fast")
        argv[argv.index("--prompt-file") + 1] = spec_file
        code, _stdout, stderr, captured, calls = run_assign_capture(argv, repo)
        assert code == 0, f"fast 档派单失败：stderr={stderr}"
        args = captured["assign_args"]
        assert args is not None, f"未发出 stratix_task_assign：stderr={stderr}"
        assert_assign_request_shape(args, "fast")
        assert [name for name, _args in calls] == [
            "discover", "stratix_driver_claim", "stratix_task_assign"], calls
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_assign_baseline_preflight_all_passthrough():
    """⑫-①b 显式 all：all 全量实跑档逐字透传（长套件「已知稳定红」场景）。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_preflight("--baseline-preflight", "all")
        argv[argv.index("--prompt-file") + 1] = spec_file
        code, _stdout, stderr, captured, calls = run_assign_capture(argv, repo)
        assert code == 0, f"all 档派单失败：stderr={stderr}"
        args = captured["assign_args"]
        assert args is not None, f"未发出 stratix_task_assign：stderr={stderr}"
        assert_assign_request_shape(args, "all")
        assert [name for name, _args in calls] == [
            "discover", "stratix_driver_claim", "stratix_task_assign"], calls
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_assign_baseline_preflight_off_passthrough():
    """⑫-①c 显式 off：off 完全跳过档逐字透传。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_preflight("--baseline-preflight", "off")
        argv[argv.index("--prompt-file") + 1] = spec_file
        code, _stdout, stderr, captured, calls = run_assign_capture(argv, repo)
        assert code == 0, f"off 档派单失败：stderr={stderr}"
        args = captured["assign_args"]
        assert args is not None, f"未发出 stratix_task_assign：stderr={stderr}"
        assert_assign_request_shape(args, "off")
        assert [name for name, _args in calls] == [
            "discover", "stratix_driver_claim", "stratix_task_assign"], calls
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_assign_baseline_preflight_default_key_absent():
    """⑫-② 缺省钉：不带旗标 ⇒ 请求体不含 baselinePreflight 键，
    形状与改动前逐字一致（零回归）。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = assign_argv_for_preflight()
        argv[argv.index("--prompt-file") + 1] = spec_file
        code, _stdout, stderr, captured, calls = run_assign_capture(argv, repo)
        assert code == 0, f"缺省派单失败：stderr={stderr}"
        args = captured["assign_args"]
        assert args is not None, f"未发出 stratix_task_assign：stderr={stderr}"
        assert_assign_request_shape(args, None)
        assert [name for name, _args in calls] == [
            "discover", "stratix_driver_claim", "stratix_task_assign"], calls
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_assign_baseline_preflight_invalid_value_rejects_zero_side_effect():
    """⑫-③ 越界钉：三值之外（含 true/false 旧拼写）本地拒派零副作用 ——
    argparse 报错写清合法取值，不 discover、不 driver_claim、不发 assign。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        for bad in ("stable", "true", "false"):
            argv = assign_argv_for_preflight("--baseline-preflight", bad)
            argv[argv.index("--prompt-file") + 1] = spec_file
            code, _stdout, stderr, _captured, calls = run_assign_capture(argv, repo)
            assert code == 2, f"bad={bad} 退出码 {code}（预期 2）：stderr={stderr}"
            assert f"invalid choice: '{bad}'" in stderr, (bad, stderr)
            for legal in ("fast", "all", "off"):
                assert f"'{legal}'" in stderr, (bad, legal, stderr)
            assert calls == [], f"bad={bad} 越界拒派不得产生任何调用：{calls}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


# ----------------------------------------------------------------------------
# --- ⑬ 案卷①②③预检修正（@since task_1798217753500_37 · mission_1798192103818_6）---
# ----------------------------------------------------------------------------
#
# SPEC：实证 task_1798192047722_6 派单四连拒 —— 关单验收单本质只读，却被三类
# 「写域缺口」误伤拦派：
#   ① 只读验收命令（npx jest 位置参数）被判「worker 无权写 ⇒ 注定失败」拒派；
#   ② --allow-contract-mismatch 豁免①后，brief.deliverables 历史交付路径
#      （docs/MISSION-GOVERNANCE.md）不在 allowedPaths ⇒ 再拒；
#   ③ constraints allowed 段历史授权（task-service.ts、src/app/__tests__）
#      强制继承进本单写范围 ⇒ 三拒。
# 修正口径（本组钉子逐条守住）：
#   ① 读/写形状分型（镜像 MCP 侧 m17）：jest 位置参数 = 读形状不拦；写形状
#      （重定向落点 / tee·mkdir·touch·cp·mv 目标）仍拦（零回归）；
#   ①' 显式 --verification-readonly ⇒ 预检整段跳过 + 透传 verificationReadonly
#      （stderr 留痕一行，缺省请求形状零漂移）；
#   ② deliverables 覆盖 × --allow-contract-mismatch ⇒ 警告放行（缺省仍拒派）；
#   ③ allowed 段越界 ⇒ 无条件警告放行（历史授权不强制继承）。

# 只读验收命令（案卷①原型：验收只跑合同外测试目录，不落任何盘）。
READONLY_VERIFICATION_COMMAND = (
    "npx jest src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts")
# 写形状命令（案卷①对照面：重定向落点 src/stratix-gateway/** 不在 allowedPaths）。
WRITE_SHAPE_COMMAND = "npx jest src/app/__tests__/x.test.ts > src/stratix-gateway/mcp/out.txt"


def readonly_case_mission_status(deliverables: str = "无", constraints: str = "无") -> dict:
    """案卷②场景的最小 mission_status（brief 两段可替换注入）。"""
    return {"mission": {"id": "mission_demo", "brief": {
        "requirements": "只测预检", "acceptance": "不发 assign",
        "deliverables": deliverables, "constraints": constraints}}}


def run_mission_assign(argv: list[str], mission_status: dict) -> tuple[int, str, str, list]:
    """--mission-id 场景的 assign 全流程（discover / call 换哨兵捕获）。

    回报 (退出码, stdout, stderr, calls)；calls[0] 必是 stratix_mission_status。
    """
    calls: list[str] = []

    def fake_call(base, tool, args, timeout=90):
        calls.append(tool)
        if tool == "stratix_mission_status":
            return mission_status
        return {"task_id": "task_capture", "title": "捕获"}

    spec_file = prompt_file("合同正文。\n")
    stdout, stderr = io.StringIO(), io.StringIO()
    try:
        with mock.patch.object(dispatch, "discover", lambda: "local://mcp"), \
                mock.patch.object(dispatch, "call", fake_call):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                try:
                    code = dispatch.main(argv + ["--prompt-file", spec_file])
                except SystemExit as exit_signal:
                    code = exit_signal.code if isinstance(exit_signal.code, int) else 0
    finally:
        os.unlink(spec_file)
    return code, stdout.getvalue(), stderr.getvalue(), calls


def test_case_1_readonly_verification_command_proceeds_to_claim():
    """⑬-① 只读验收命令引用合同外测试目录 ⇒ 不拦派单（走到 driver_claim）。

    ratchet 变更：旧口径 jest 位置参数全当「要写」⇒ exit 2 拒派；新口径读形状
    放行 —— 实证 task_1798192047722_6 第一拒（关单验收命令被误判注定失败）。
    """
    argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
            "--allowed-path", "reports/weak-model",
            "--verification-command", READONLY_VERIFICATION_COMMAND,
            "--mission-id", "mission_demo"]
    code, _out, err, calls = run_mission_assign(argv, readonly_case_mission_status())
    assert calls[:1] == ["stratix_mission_status"], calls
    assert "stratix_driver_claim" in calls, calls
    assert code != 2, f"只读验收命令不得拦派单：code={code}，stderr={err}"
    assert "本次不派单" not in err, err


def test_write_shape_verification_command_still_rejects():
    """⑬-①对照 写形状（重定向落点越界）仍拦派单（零副作用，exit 2 零调用）。"""
    argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
            "--allowed-path", "reports/weak-model",
            "--verification-command", WRITE_SHAPE_COMMAND]
    code, _out, err, calls = run_mission_assign(argv, readonly_case_mission_status())
    assert code == 2, f"写形状越界必须拦派单：code={code}，stderr={err}"
    assert calls == [], f"零副作用拒派不得产生任何调用：{calls}"
    assert "src/stratix-gateway/mcp/out.txt" in err, err
    assert "本次不派单" in err, err


def test_verification_readonly_skips_preflight_and_passes_through():
    """⑬-①' 显式 --verification-readonly：预检整段跳过 + 透传 verificationReadonly。

    写形状命令（缺省必拦）+ 旗标 ⇒ 放行；stderr 留痕「声明只读验收」；请求体
    camelCase verificationReadonly=True 逐字透传。
    """
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
                "--prompt-file", spec_file,
                "--allowed-path", "reports/weak-model",
                "--verification-command", WRITE_SHAPE_COMMAND,
                "--verification-readonly"]
        code, _out, err, captured, calls = run_assign_capture(argv, repo)
        assert code == 0, f"显式只读声明必须放行：code={code}，stderr={err}"
        assert calls, "放行后必须走到 discover 之后的调用链"
        assert captured["assign_args"] is not None, calls
        assert captured["assign_args"].get("verificationReadonly") is True, captured
        assert "声明只读验收 —— 合同一致性预检跳过（审计留痕）" in err, err
        assert "本次不派单" not in err, err
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_verification_readonly_absent_by_default():
    """⑬-①'对照 缺省不给旗标 ⇒ 请求体不出现 verificationReadonly 键（形状零漂移）。"""
    repo, _sha = make_repo_with_master()
    spec_file = prompt_file("修个东西")
    try:
        argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
                "--prompt-file", spec_file,
                "--allowed-path", "reports/weak-model",
                "--verification-command", "npm test"]
        code, _out, err, captured, _calls = run_assign_capture(argv, repo)
        assert code == 0, f"缺省派单失败：code={code}，stderr={err}"
        assert captured["assign_args"] is not None
        assert "verificationReadonly" not in captured["assign_args"], captured
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)
        os.unlink(spec_file)


def test_case_2_deliverables_exemption_warns_and_proceeds():
    """⑬-② deliverables 历史交付路径漏列 × --allow-contract-mismatch ⇒ 警告放行。

    ratchet 变更：旧口径 deliverables 越界必拒（exit 2）；新口径显式豁免降级为
    警告放行 —— 实证 task_1798192047722_6 第二拒（历史交付路径
    docs/MISSION-GOVERNANCE.md 不在本单合同内）。
    """
    mission = readonly_case_mission_status(deliverables="docs/MISSION-GOVERNANCE.md")
    argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
            "--allowed-path", "reports/weak-model",
            "--verification-command", "npm test",
            "--mission-id", "mission_demo",
            "--allow-contract-mismatch"]
    code, _out, err, calls = run_mission_assign(argv, mission)
    assert calls[:1] == ["stratix_mission_status"], calls
    assert "stratix_driver_claim" in calls, calls
    assert code != 2, f"显式豁免必须放行：code={code}，stderr={err}"
    assert "docs/MISSION-GOVERNANCE.md" in err, err
    assert "警告放行（审计留痕）" in err, err
    assert "本次不派单" not in err, err


def test_case_2_without_exemption_still_rejects_deliverables_gap():
    """⑬-②对照 缺省（无豁免旗标）⇒ deliverables 漏列仍拒派（exit 2 零写调用）。"""
    mission = readonly_case_mission_status(deliverables="docs/MISSION-GOVERNANCE.md")
    argv = ["assign", "--instance", "wsp_test", "--character", "character_test",
            "--allowed-path", "reports/weak-model",
            "--verification-command", "npm test",
            "--mission-id", "mission_demo"]
    code, _out, err, calls = run_mission_assign(argv, mission)
    assert code == 2, f"缺省仍须拦派单：code={code}，stderr={err}"
    assert calls == ["stratix_mission_status"], calls
    assert "docs/MISSION-GOVERNANCE.md" in err, err
    assert "本次不派单" in err, err


# ---------------------------------------------------------------------------
# --- ⑭ remove-verb 触发词嵌在驼峰名内部（task_1798222853145_56 · mission_1798208590920_17）---
# ---------------------------------------------------------------------------
#
# 实证（本单派单文本自身即复现材料）：SPEC 散文里引用既有函数名
# `dropSteerDeliveryOutcome`（steer 交付出队既有函数，词头 drop-）⇒ 旧口径只查
# 「左右粘连」（A6 ① 左边界 / ② 右粘连 - _ .）⇒ 驼峰**词头**的 "drop" 两侧都不粘连
# （左是空格 / 反引号，右是字母 "S"）⇒ 被当成独立删除动词 ⇒ 把驼峰名的**后半截**
# （SteerDeliveryOutcome）当成被点名的删除对象 ⇒ 去基线 grep 该词的引用处
# （src/app/services/task-service.ts）⇒ 该文件不在写范围 ⇒ **正常引用即被拒派**。
#
# 修后语义（判定收紧不放宽 —— 真删除意图零弱化）：
#   ① ASCII 触发词嵌在驼峰 / 字母数字名内部 ⇒ 不是独立动词 ⇒ 纯提及零目标；
#   ② 真删除意图（「删除 dropSteerDeliveryOutcome 函数」）仍判目标、仍拒派；
#   ③ CJK 触发词不适用驼峰规则（「删除src/foo.ts」无空格真删除仍拦）。

# 本单实证句式（逐字取自派单文本）。
CASE_DROP_PREFIXED_MENTION = (
    "实证：SPEC 散文里引用既有函数名 `dropSteerDeliveryOutcome`"
    "（steer 交付出队既有函数，词头 drop-），remove-verb 判定把它当成"
    "「要求删除该符号」→ 正常引用即被拒派。")
# 报告体形态（纯提及 + 读口并列）—— 同一误报族的第二种句式。
CASE_DROP_PREFIXED_REPORT = (
    "  `dropSteerDeliveryOutcome`（**只清 outcome===null 的**）+ "
    "读口 `steerDeliveryOutcome`。")
# 对照面：动词真的指向那个符号名 ⇒ 必须仍判删除。
CASE_DROP_PREFIXED_REAL_DELETE = "删除 dropSteerDeliveryOutcome 函数"
CASE_DROP_PREFIXED_REAL_DELETE_EN = "remove dropSteerDeliveryOutcome now"

# 夹具仓里那个「被点名的既有符号」所在文件（真实仓内位置，用于复现引用处越界）。
DROP_SYMBOL_FILE = "src/app/services/task-service.ts"
DROP_SYMBOL_BODY = (
    "const dropSteerDeliveryOutcome = (taskId: string): void => {\n"
    "  deliveries.delete(taskId);\n"
    "};\n"
    "export { dropSteerDeliveryOutcome };\n")


def test_drop_prefixed_symbol_mention_is_not_removal_target():
    """⑭-① 纯提及既有 drop 前缀 API 名 ⇒ 零删除目标（不再误判删除意图）。

    实证句式（本单派单文本原句 + 报告体同族句式）都不得进目标表；也不留
    「只警示不拦截」的噪声留痕 —— 触发词在名字内部 ⇒ 连警示都不该有。
    """
    for text in (CASE_DROP_PREFIXED_MENTION, CASE_DROP_PREFIXED_REPORT):
        targets, warnings = dispatch.find_identifier_targets(text)
        assert targets == [], f"纯提及被当成删除目标了：{targets}"
        assert warnings == [], f"纯提及不该留配对痕迹：{warnings}"


def test_drop_prefixed_symbol_mention_passes_preflight_and_dispatch():
    """⑭-① 预检全流程 + 派单流程级：纯提及零违规、零副作用放行（不拒派）。

    夹具仓里放一个「词头 drop-」的既有函数；SPEC 只提及它 ⇒ 该文件不在写范围
    也**不得**被判成「合同点名的删除标识符引用处越界」。
    """
    repo, sha = make_repo({DROP_SYMBOL_FILE: DROP_SYMBOL_BODY,
                           "src/other/keep.ts": "export const keep = 1;\n"})
    spec_file = prompt_file(CASE_DROP_PREFIXED_MENTION + "\n")
    try:
        violations, _warnings = dispatch.precheck_reference_coverage(
            [CASE_DROP_PREFIXED_MENTION], ["src/other/keep.ts"], sha, repo_root=repo)
        assert not violations, f"纯提及被判成删除目标 ⇒ 误拒派：{violations}"

        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file, "--base-ref", sha,
            "--allowed-path", "src/other/keep.ts",
            "--verification-command", "npm test",
        ], repo_root=repo)
        assert reached_discover, f"纯提及被本地拒派了（走到 discover 前就退）：{stderr}"
        assert code != 2, f"纯提及不得拦派单：code={code}，stderr={stderr}"
        assert "本次不派单" not in stderr, stderr
    finally:
        os.unlink(spec_file)
        subprocess.run(["rm", "-rf", repo], check=False)


def test_real_delete_intent_on_drop_prefixed_symbol_still_blocked():
    """⑭-② 对照面：真删除意图仍判目标、仍拒派（判定收紧不放宽）。

    「删除 dropSteerDeliveryOutcome 函数」⇒ 目标必须是**整个符号名**
    （dropSteerDeliveryOutcome），且不得再冒出名字后半截（SteerDeliveryOutcome）
    这种「驼峰词头被当动词」的伪目标。
    """
    targets, _warnings = dispatch.find_identifier_targets(CASE_DROP_PREFIXED_REAL_DELETE)
    assert ("remove-verb", "remove", "dropSteerDeliveryOutcome") in targets, targets
    assert not any(token == "SteerDeliveryOutcome" for _r, _k, token in targets), \
        f"驼峰后半截仍被当成独立删除对象：{targets}"

    targets_en, _w = dispatch.find_identifier_targets(CASE_DROP_PREFIXED_REAL_DELETE_EN)
    assert ("remove-verb", "remove", "dropSteerDeliveryOutcome") in targets_en, targets_en

    repo, sha = make_repo({DROP_SYMBOL_FILE: DROP_SYMBOL_BODY})
    spec_file = prompt_file(CASE_DROP_PREFIXED_REAL_DELETE + "\n")
    try:
        violations, _w = dispatch.precheck_reference_coverage(
            [CASE_DROP_PREFIXED_REAL_DELETE], ["src/other"], sha, repo_root=repo)
        assert violations, "真删除意图没拦（口子被打开）"
        assert any(DROP_SYMBOL_FILE in entry for entry in violations), violations

        code, _stdout, stderr, reached_discover = run_assign([
            "assign", "--instance", "wsp_test", "--character", "character_test",
            "--prompt-file", spec_file, "--base-ref", sha,
            "--allowed-path", "src/other",
            "--verification-command", "npm test",
        ], repo_root=repo)
        assert not reached_discover, "真删除意图不该走到 discover（应本地拒派）"
        assert code == 2, f"真删除意图必须拦派单：code={code}，stderr={stderr}"
        assert DROP_SYMBOL_FILE in stderr, stderr
    finally:
        os.unlink(spec_file)
        subprocess.run(["rm", "-rf", repo], check=False)


def test_camel_case_embedded_english_verbs_are_not_triggers():
    """⑭-③ 英文动词嵌在驼峰 / 字母数字名内部 ⇒ 不是独立动词（成族覆盖）。

    覆盖：动词在词头（removeHandler / deleteGuard / dropSteerX）、动词在词中
    （左边界已覆盖，回归守）、动词的英文变体（removed / retired）、以及名字里
    的触发词出现在路径形态里（delete-guard.ts，②右粘连已覆盖，回归守）。
    """
    for text in (
        "调用 removeHandler(taskId) 与 deleteGuard 两个调用点。",
        "removeHandler 与 deleteGuard 两处调用点要改。",
        "retired 的旧实现与 removed 的残留分支都要清理。",
        "src/core/character/delete-guard.ts",
    ):
        targets, _warnings = dispatch.find_identifier_targets(text)
        assert targets == [], f"驼峰 / 复合名里的动词被当成删除动作：{targets}（{text}）"


def test_existing_removal_pins_not_weakened():
    """⑭-④ 既有钉零弱化：真删除意图各形态仍判目标 / 仍拦。

    （a）case-1 直连宾语（既有钉）：「删除 toggle-demo-session 宿主动作」仍判目标；
    （b）A8 路径形态：「删除 src/foo.ts」仍收路径目标并按授权面拦；
    （c）无空格 CJK 动词：「删除src/foo.ts」仍收路径目标（驼峰规则只管 ASCII 触发词）；
    （d）A9 纯文件名：「删除 foo.ts」仍判目标。
    """
    targets, _w = dispatch.find_identifier_targets(
        f"删除 {CASE1_IDENTIFIER} 宿主动作并不留死代码。")
    assert ("remove-verb", "remove", CASE1_IDENTIFIER) in targets, targets

    assert dispatch.find_path_removal_targets("删除 src/foo.ts。") == ["src/foo.ts"], \
        "A8 通道没收含路径分隔符的删除对象"
    assert dispatch.find_path_removal_targets("删除src/foo.ts。") == ["src/foo.ts"], \
        "无空格 CJK 动词后的真删除对象丢了"

    targets, _w = dispatch.find_identifier_targets("删除 foo.ts。")
    assert targets == [("remove-verb", "remove", "foo.ts")], \
        "A9 后缀词表命中的纯文件名没进目标表"

    repo, sha = make_repo({"src/foo.ts": "export const foo = 1;\n"})
    try:
        violations, _w = dispatch.precheck_reference_coverage(
            ["删除 src/foo.ts。"], ["src/app"], sha, repo_root=repo)
        assert any("src/foo.ts" in entry for entry in violations), \
            f"路径形态真删除没拦（口子被打开）：{violations}"
    finally:
        subprocess.run(["rm", "-rf", repo], check=False)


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
