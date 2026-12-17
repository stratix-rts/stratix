# python 自测（发版验收链步骤）· 2026-12-17T03:32:27.715Z

- 判定：**红**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797477898078_3/worktree`
- 解释器：`python3`，单套件超时 180s
- 形态：11 个适用（直跑 7 · 模块 4），3 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：3

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_stratix_dispatch.py | 直跑 | 1 | 31655 | 红 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 2 | scripts/tests/test_stratix_dispatch.py | 模块 | 1 | 31652 | 红 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 3 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6192 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 4 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6188 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 5 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 直跑 | 0 | 1156 | 绿 | `python3 scripts/tests/test_stratix_dispatch_cwd_contract.py` |
| 6 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_cwd_contract` |
| 7 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 521 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 8 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 527 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 9 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 1 | 623 | 红 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 10 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 11 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 88 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 12 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 111 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |
| 13 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 直跑 | 0 | 362 | 绿 | `python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py` |
| 14 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.__tests__.test_stratix_dispatch_scope_precheck` |

## 失败明细

### scripts/tests/test_stratix_dispatch.py（直跑）

- 命令：`python3 scripts/tests/test_stratix_dispatch.py`
- 退出码：1

```

```

### scripts/tests/test_stratix_dispatch.py（模块）

- 命令：`python3 -m unittest scripts.tests.test_stratix_dispatch`
- 退出码：1

```

```

### scripts/tests/test_stratix_dispatch_write_scope.py（直跑）

- 命令：`python3 scripts/tests/test_stratix_dispatch_write_scope.py`
- 退出码：1

```

```

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
