#!/usr/bin/env python3
"""钉住**否定禁令句式**不进写语义（task_1798201245503_33 · mission_1798178011642_17）。

事故形态（实证 task_1798177835749_12 派单）：SPEC 正文一句
    「**不要改 `src/stratix-gateway/mcp/types.ts`**（并行在途单占用）」
被分型判成**写语义**（必动触点）⇒ 该落点同时落在 forbiddenPaths 内 ⇒ 预检反判
「合同自相矛盾（要求动却禁改）」⇒ 危险方向：诱导派单方错误扩大 forbidden 红线。

根因：脚本侧的读 / 写分档**没有禁令词表** ⇒ 禁令句里的路径一律落进 writePaths ⇒
真·禁令句与真·授权句不可区分。

本套件钉住脚本层（scripts/stratix-dispatch.py）与 MCP 侧
（src/stratix-gateway/mcp/tools/contract-consistency.ts）**同一判定语义**：
  ① 否定禁令句式（不要改 / 禁改 / 禁止 / 不许动 / 不要动 / 不得改 / 勿动 …）
     ⇒ 路径落 readPaths（不是授权），不判写语义；
  ② 真授权提及（动 X / 改 X / 修改 X / 扩展 X）⇒ 照旧落 writePaths（零变化）。

R2 追加（@since task_1798202406040_41）：词表补齐后实测仍有**同类漏判** ——
「不准改 X」「不能改 X」「无需改 X」在本侧仍落 writePaths ⇒ 补进
PROHIBITION_PHRASES_R2（硬禁令「不准 / 不能」+ 无需授权「无需 / 不必 / 不用 /
不需要」），与 MCP 侧 NEGATIVE_PROHIBITION_STEMS 逐字同源。

跑法（零第三方依赖，python3 直接跑）：
    python3 scripts/tests/test_stratix_dispatch_negative_prohibition.py
"""
import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "stratix-dispatch.py"
SPEC = importlib.util.spec_from_file_location("stratix_dispatch", SCRIPT)
dispatch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dispatch)

# 事故原型里的落点（并行在途单占用 ⇒ 落在 forbiddenPaths 内）。
CONFLICT_PATH = "src/stratix-gateway/mcp/types.ts"

# 否定禁令句式词表（SPEC 点名的七条 + 两条同形变体）。
PROHIBITION_PHRASES = (
    "不要改",
    "禁改",
    "禁止",
    "不许动",
    "不要动",
    "不得改",
    "勿动",
    "禁止修改",
    "不许改",
)

# R2 补齐的否定禁令句式（@since task_1798202406040_41）。
#
# why 这一簇：R1 补齐「不要改 / 不许动 / 不要动 / 不得改 / 勿动」后，实测
#   **「不准改 X」「不能改 X」在本侧仍落 writePaths** ⇒ 与本套件要钉的事故形态
#   完全同类（禁令句被判写语义 ⇒ 触发「写范围未覆盖」/ 自相矛盾告警）。
# why 分两类，语义都是「不是授权」：① 硬禁令（不准 / 不能）；② 无需授权
#   （无需 / 不必 / 不用 / 不需要 —— 「无需改 X」不是落点，判成写语义同样是误报）。
PROHIBITION_PHRASES_R2 = (
    "不准改",
    "不准动",
    "不能改",
    "不能动",
    "无需改",
    "无需修改",
    "不必改",
    "不必动",
    "不用改",
    "不需要新增",
)

# 真授权句式词表（降噪不许降过头：这几种照旧是写语义落点）。
AUTHORIZATION_PHRASES = ("动", "改", "修改", "扩展")


def _sentence(phrase: str) -> str:
    return f"**{phrase} `{CONFLICT_PATH}`**（并行在途单占用）"


# --- ① 否定禁令句式 ⇒ 不是授权 ------------------------------------------------

def test_prohibition_phrases_are_not_write_semantics():
    """否定禁令句式里的路径一律落 readPaths（不进 writePaths）。"""
    for phrase in PROHIBITION_PHRASES:
        split = dispatch.split_deliverable_paths(_sentence(phrase))
        assert split["writePaths"] == [], (phrase, split)
        assert split["readPaths"] == [CONFLICT_PATH], (phrase, split)


def test_prohibition_path_is_not_reported_as_uncovered():
    """禁令句里的路径不进「写范围未覆盖」清单（不判写授权 ⇒ 不触发自相矛盾）。"""
    uncovered, _warnings = dispatch.find_uncovered_deliverable_entries(
        _sentence("不要改"), allowed_paths=["src/stratix-gateway/mcp/tools/**"])
    assert uncovered == [], uncovered


def test_prohibition_keeps_sibling_authorization():
    """同一行里禁令与授权各判各的：禁令的降读，授权的照旧判写。"""
    split = dispatch.split_deliverable_paths(
        f"不要改 `{CONFLICT_PATH}`，但请修改 `src/stratix-gateway/mcp/tools/deliverable-intent.ts`")
    assert split["writePaths"] == ["src/stratix-gateway/mcp/tools/deliverable-intent.ts"], split
    assert split["readPaths"] == [CONFLICT_PATH], split


def test_prohibition_phrases_r2_are_not_write_semantics():
    """R2 补齐簇（不准 / 不能 / 无需 / 不必 / 不用 / 不需要）⇒ 一律不判写语义。"""
    for phrase in PROHIBITION_PHRASES_R2:
        split = dispatch.split_deliverable_paths(_sentence(phrase))
        assert split["writePaths"] == [], (phrase, split)
        assert split["readPaths"] == [CONFLICT_PATH], (phrase, split)


def test_prohibition_phrases_r2_are_not_reported_as_uncovered():
    """R2 补齐簇 ⇒ 不进「写范围未覆盖」清单（不触发自相矛盾告警）。"""
    for phrase in PROHIBITION_PHRASES_R2:
        uncovered, _warnings = dispatch.find_uncovered_deliverable_entries(
            _sentence(phrase), allowed_paths=["src/stratix-gateway/mcp/tools/**"])
        assert uncovered == [], (phrase, uncovered)


def test_prohibition_r2_keeps_sibling_authorization():
    """R2 补齐簇不许吞真落点：同句里真授权的路径照旧判写。"""
    split = dispatch.split_deliverable_paths(
        f"不准改 `{CONFLICT_PATH}`，但请修改 `src/stratix-gateway/mcp/tools/deliverable-intent.ts`")
    assert split["writePaths"] == ["src/stratix-gateway/mcp/tools/deliverable-intent.ts"], split
    assert split["readPaths"] == [CONFLICT_PATH], split


# --- ② 真授权提及 ⇒ 零变化 ---------------------------------------------------

def test_authorization_phrases_stay_write_semantics():
    """真授权句式照旧是写语义落点（降噪不许降过头）。"""
    for phrase in AUTHORIZATION_PHRASES:
        split = dispatch.split_deliverable_paths(f"{phrase} `{CONFLICT_PATH}` 的实现")
        assert split["writePaths"] == [CONFLICT_PATH], (phrase, split)
        assert split["readPaths"] == [], (phrase, split)


def test_authorization_path_still_requires_coverage():
    """真授权落点不在写范围内 ⇒ 照旧进「写范围未覆盖」清单（自相矛盾照旧报）。"""
    uncovered, _warnings = dispatch.find_uncovered_deliverable_entries(
        f"改 `{CONFLICT_PATH}` 的实现", allowed_paths=["src/stratix-gateway/mcp/tools/**"])
    assert uncovered == [CONFLICT_PATH], uncovered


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
