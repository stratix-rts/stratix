# python 自测（发版验收链步骤）· 2026-12-17T11:48:06.923Z

- 判定：**绿**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797507663162_37/worktree`
- 解释器：`python3`，单套件超时 120s
- 形态：13 个适用（直跑 8 · 模块 5），3 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：0

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_python_selftest_report_evidence.py | 直跑 | 0 | 215 | 绿 | `python3 scripts/tests/test_python_selftest_report_evidence.py` |
| 2 | scripts/tests/test_python_selftest_report_evidence.py | 模块 | 0 | 204 | 绿 | `python3 -m unittest scripts.tests.test_python_selftest_report_evidence` |
| 3 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 32185 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 4 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 32185 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 5 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6221 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 6 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6216 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 7 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 直跑 | 0 | 1192 | 绿 | `python3 scripts/tests/test_stratix_dispatch_cwd_contract.py` |
| 8 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_cwd_contract` |
| 9 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 571 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 10 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 578 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 11 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3685 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 12 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 13 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 112 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 14 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 107 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |
| 15 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 直跑 | 0 | 315 | 绿 | `python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py` |
| 16 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.__tests__.test_stratix_dispatch_scope_precheck` |

## 失败明细

无：全部适用形态绿。

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
