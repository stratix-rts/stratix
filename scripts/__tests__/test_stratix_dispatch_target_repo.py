#!/usr/bin/env python3
"""`--target-repo` 派单旗标的 unittest discover 入口（task_1798418256307_41 · mission_1798418239893_56）。

为什么有这个文件：派单合同的验收命令是

    python3 -m unittest discover -s scripts/__tests__ -p 'test_stratix_dispatch*'

unittest discover 只收集**起始目录**下带 `unittest.TestCase` 的模块。`--target-repo` 旗标的用例真身在
`scripts/tests/test_stratix_dispatch_target_repo.py`（与其余 15 份派单脚本套件同目录、同跑法）——
R1（task_1798415991026_31）把 docs 线用例写在那里，合同命令对 `scripts/__tests__` 收 0 条、
exit 5（NO TESTS RAN）：门禁不是红在用例上，是根本没跑到用例。

这个文件是**桥，不是第二份用例**：按私有模块名加载真身套件，经 unittest 的 `load_tests` 协议把用例
原样交给发现器（不复制、不筛选、不改名 —— 用例只写一份，改真身即改这里的收集结果）。

真身里的仓路径按 `__file__` 自算（`parents[1] / "stratix-dispatch.py"`）：`scripts/tests/` 与
`scripts/__tests__/` 同深，从哪边加载都落到同一份脚本。

跑法：
    python3 -m unittest discover -s scripts/__tests__ -p 'test_stratix_dispatch*'   # 合同验收命令
    python3 scripts/tests/test_stratix_dispatch_target_repo.py                       # 真身直跑（不变）
"""

import importlib.util
from pathlib import Path
import unittest

_SUITE_PATH = Path(__file__).resolve().parents[1] / "tests" / "test_stratix_dispatch_target_repo.py"
# 私有模块名：不与本文件在发现器里的模块名（test_stratix_dispatch_target_repo）撞 —— 同名会互相顶掉 sys.modules 条目。
_SPEC = importlib.util.spec_from_file_location("stratix_dispatch_target_repo_suite", _SUITE_PATH)
_suite = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_suite)


def load_tests(loader: unittest.TestLoader, standard_tests: unittest.TestSuite,
               pattern: str) -> unittest.TestSuite:
    """unittest discover 协议：真身套件里的全部用例原样交出（deliberately 不过滤）。"""
    return loader.loadTestsFromModule(_suite)
