#!/usr/bin/env python3
"""钉住**通配残段守卫**：散文词元不得切成幻影路径（task_1798577569358_3）。

事故形态（mission_1798572022726_45 checkpoint 三连实证）：
    编组 brief.deliverables 一句「禁止碰 package*.json/vendor/主检出。」——
    旧分词的 DELIVERABLE_PATH_TOKEN 字符类不含 `*` ⇒ 正则在 `package*` 的星号处断开，
    从 `.json` 重新起锚产出幻影 token「.json/vendor/」：
      ①派单回退：「brief.deliverables 交付路径未被 allowedPaths 覆盖：「.json/vendor/」」
      ②交付点验假缺项：「交付点验（task_1798573079346_1）：缺 1/4 项交付物：.json/vendor/」
    （另有 checkpoint①「写范围路径含不支持的通配符：package*.json」—— 那是
    packages/task-engine 合同归一层的真非法拒收，本守卫不碰、也不该碰。）

修法（不放宽校验）：候选起锚处前字符是 glob 元字符（* / ?）且再往前紧贴 ASCII
    字母/数字/下划线 ⇒ 判「通配词元残段」不提取 —— 散文词元（package*.json、
    vendor/**）不再产出幻影路径；真非法 glob 由合同归一层照旧拒，判据一字不动。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_wildcard_fragment_guard.py
"""
import importlib.util
import json
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

# mission_1798572022726_45 归档 brief.deliverables 终稿（逐字）。
MISSION_45_DELIVERABLES = (
    "单 commit；写范围＝src/stratix-gateway/service/**（workspace prepare 面与其 __tests__）、"
    "src/stratix-gateway/mcp/tools/**、scripts/tests、scripts/__tests__、docs/MCP-SPEC.md、"
    "reports/weak-model；禁止碰 package*.json/vendor/主检出。"
)
MISSION_45_ALLOWED = [
    "src/stratix-gateway/service/**",
    "src/stratix-gateway/mcp/tools/**",
    "scripts/tests",
    "scripts/__tests__",
    "docs/MCP-SPEC.md",
    "reports/weak-model",
]


def _case(title, text, want_extract, want_write=None):
    return (title, text, want_extract, want_write)


CASES = [
    _case("mission_45 原型：幻影不产出", "禁止碰 package*.json/vendor/主检出。", []),
    _case("相邻词元：package*.json 与 vendor/**", "禁止碰 package*.json 与 vendor/**。", []),
    _case("真非法措辞本身也不提（残段非路径）", "写 package.json 与 vendor/**。", []),
    _case("混排：幻影消失、真路径保留",
          "交付 package*.json/vendor/x 与 reports/a.md", ["reports/a.md"]),
    _case("强调记号不误杀：*reports/x.md*", "强调 *reports/x.md* 保持提取", ["reports/x.md"]),
    _case("正常交付零回归", "交付 src/a/b.ts 与 docs/d.md", ["src/a/b.ts", "docs/d.md"]),
    _case("占位残段同型：.json/task_<id>.md 不产出", "禁止碰 package*.json/task_<id>.md", []),
    _case("占位真路径照常提取",
          "交付 reports/weak-model/task_<id>.md", ["reports/weak-model/task_<id>.md"]),
    _case("问号变体：a?b.json/vendor/ 不产出", "a?b.json/vendor/ 不误杀", []),
]


def main() -> int:
    failures: list[str] = []

    # ① 逐形态：提取清单逐字断言（幻影消失 + 真路径零误杀）。
    for title, text, want_extract, _want_write in CASES:
        got = dispatch.extract_deliverable_paths(text)
        if got != want_extract:
            failures.append(f"提取[{title}]：got={got!r} want={want_extract!r}")

    # ② mission_45 终稿：split 两摞都不含幻影；覆盖预检零未覆盖（修复前正是这里拒派）。
    split = dispatch.split_deliverable_paths(MISSION_45_DELIVERABLES)
    for bucket in ("writePaths", "readPaths"):
        if ".json/vendor/" in split[bucket]:
            failures.append(f"mission_45 终稿 {bucket} 仍含幻影 token：{split[bucket]!r}")
    uncovered, warnings = dispatch.find_uncovered_deliverable_entries(
        MISSION_45_DELIVERABLES, MISSION_45_ALLOWED)
    if uncovered:
        failures.append(f"mission_45 终稿仍有未覆盖条目：{uncovered!r}")

    # ③ 点验清单口径：declared = split(...).writePaths（task-service 同一把尺）——
    #    幻影不进点验清单（修复前「缺 1/4 项交付物：.json/vendor/」）。
    declared = split["writePaths"]
    if any(".json/" in entry for entry in declared):
        failures.append(f"点验 declared 仍含幻影：{declared!r}")

    # ④ 覆盖预检混排形态：幻影消失后真路径照旧判覆盖（不静默放宽成全放）。
    uncovered_mixed, _ = dispatch.find_uncovered_deliverable_entries(
        "交付 package*.json/vendor/x 与 reports/a.md", [])
    if uncovered_mixed != ["reports/a.md"]:
        failures.append(f"混排覆盖判定漂移：{uncovered_mixed!r}")

    if failures:
        print(json.dumps({"failed": failures}, ensure_ascii=False, indent=1))
        print(f"FAIL {len(failures)} 例")
        return 1
    print(f"OK {len(CASES) + 3} 组断言全绿（通配残段守卫：幻影 token 不再产出，真路径零误杀）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
