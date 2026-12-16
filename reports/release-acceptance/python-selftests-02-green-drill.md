# python 自测（发版验收链步骤）· 2026-12-16T17:12:36.463Z

- 判定：**绿**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797440603134_10/worktree/tmp/green-tree`
- 解释器：`python3`，单套件超时 180s
- 形态：9 个适用（直跑 5 · 模块 4），1 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：0

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 27643 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 2 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 27639 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 3 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6234 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 4 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6241 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 5 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 497 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 6 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 513 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 7 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3195 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 8 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 9 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 148 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 10 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 145 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |

## 失败明细

无：全部适用形态绿。

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
