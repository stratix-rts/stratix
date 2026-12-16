# python 自测（发版验收链步骤）· 2026-12-16T18:24:23.669Z

- 判定：**绿**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797443908028_9/worktree`
- 解释器：`python3`，单套件超时 180s
- 形态：11 个适用（直跑 7 · 模块 4），3 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：0

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 31700 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 2 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 31693 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 3 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6234 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 4 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 5728 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 5 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 直跑 | 0 | 1184 | 绿 | `python3 scripts/tests/test_stratix_dispatch_cwd_contract.py` |
| 6 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_cwd_contract` |
| 7 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 483 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 8 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 421 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 9 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3683 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 10 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 11 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 120 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 12 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 116 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |
| 13 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 直跑 | 0 | 262 | 绿 | `python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py` |
| 14 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.__tests__.test_stratix_dispatch_scope_precheck` |

## 失败明细

无：全部适用形态绿。

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
