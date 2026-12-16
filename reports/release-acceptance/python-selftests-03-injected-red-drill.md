# python 自测（发版验收链步骤）· 2026-12-16T17:12:05.216Z

- 判定：**红**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797440603134_10/worktree/tmp/green-tree`
- 解释器：`python3`，单套件超时 180s
- 形态：11 个适用（直跑 6 · 模块 5），1 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：2

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_injected_red_drill.py | 直跑 | 1 | 54 | 红 | `python3 scripts/tests/test_injected_red_drill.py` |
| 2 | scripts/tests/test_injected_red_drill.py | 模块 | 1 | 54 | 红 | `python3 -m unittest scripts.tests.test_injected_red_drill` |
| 3 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 27637 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 4 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 27636 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 5 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6238 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 6 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6237 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 7 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 500 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 8 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 495 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 9 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3200 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 10 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 11 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 161 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 12 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 150 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |

## 失败明细

### scripts/tests/test_injected_red_drill.py（直跑）

- 命令：`python3 scripts/tests/test_injected_red_drill.py`
- 退出码：1

```

```

### scripts/tests/test_injected_red_drill.py（模块）

- 命令：`python3 -m unittest scripts.tests.test_injected_red_drill`
- 退出码：1

```

```

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
