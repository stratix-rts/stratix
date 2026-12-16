# python 自测（发版验收链步骤）· 2026-12-16T17:25:27.790Z

- 判定：**绿**
- 被测树：`/home/hotjp/Work/stratix`
- 解释器：`python3`，单套件超时 180s
- 形态：10 个适用（直跑 6 · 模块 4），2 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：0

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 32186 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 2 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 32181 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 3 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6256 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 4 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6280 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 5 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 805 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 6 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 777 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 7 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3702 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 8 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 9 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 135 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 10 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 116 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |
| 11 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 直跑 | 0 | 463 | 绿 | `python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py` |
| 12 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.__tests__.test_stratix_dispatch_scope_precheck` |

## 失败明细

无：全部适用形态绿。

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
