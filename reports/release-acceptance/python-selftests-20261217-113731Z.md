# python 自测（发版验收链步骤）· 2026-12-17T11:37:31.180Z

- 判定：**红**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797506904163_30/worktree`
- 解释器：`python3`，单套件超时 120s
- 形态：13 个适用（直跑 8 · 模块 5），3 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：2

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_stratix_artifact_sink.py | 直跑 | 1 | 561 | 红 | `python3 scripts/tests/test_stratix_artifact_sink.py` |
| 2 | scripts/tests/test_stratix_artifact_sink.py | 模块 | 1 | 570 | 红 | `python3 -m unittest scripts.tests.test_stratix_artifact_sink` |
| 3 | scripts/tests/test_stratix_dispatch.py | 直跑 | 0 | 31200 | 绿 | `python3 scripts/tests/test_stratix_dispatch.py` |
| 4 | scripts/tests/test_stratix_dispatch.py | 模块 | 0 | 32164 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch` |
| 5 | scripts/tests/test_stratix_dispatch_character.py | 直跑 | 0 | 6184 | 绿 | `python3 scripts/tests/test_stratix_dispatch_character.py` |
| 6 | scripts/tests/test_stratix_dispatch_character.py | 模块 | 0 | 6175 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_character` |
| 7 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 直跑 | 0 | 1155 | 绿 | `python3 scripts/tests/test_stratix_dispatch_cwd_contract.py` |
| 8 | scripts/tests/test_stratix_dispatch_cwd_contract.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_cwd_contract` |
| 9 | scripts/tests/test_stratix_dispatch_wrapper.py | 直跑 | 0 | 449 | 绿 | `python3 scripts/tests/test_stratix_dispatch_wrapper.py` |
| 10 | scripts/tests/test_stratix_dispatch_wrapper.py | 模块 | 0 | 430 | 绿 | `python3 -m unittest scripts.tests.test_stratix_dispatch_wrapper` |
| 11 | scripts/tests/test_stratix_dispatch_write_scope.py | 直跑 | 0 | 3637 | 绿 | `python3 scripts/tests/test_stratix_dispatch_write_scope.py` |
| 12 | scripts/tests/test_stratix_dispatch_write_scope.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.tests.test_stratix_dispatch_write_scope` |
| 13 | scripts/tests/test_stratix_mem.py | 直跑 | 0 | 71 | 绿 | `python3 scripts/tests/test_stratix_mem.py` |
| 14 | scripts/tests/test_stratix_mem.py | 模块 | 0 | 65 | 绿 | `python3 -m unittest scripts.tests.test_stratix_mem` |
| 15 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 直跑 | 0 | 251 | 绿 | `python3 scripts/__tests__/test_stratix_dispatch_scope_precheck.py` |
| 16 | scripts/__tests__/test_stratix_dispatch_scope_precheck.py | 模块 | — | — | 不适用 | `python3 -m unittest scripts.__tests__.test_stratix_dispatch_scope_precheck` |

## 失败明细

### scripts/tests/test_stratix_artifact_sink.py（直跑）

- 命令：`python3 scripts/tests/test_stratix_artifact_sink.py`
- 退出码：1

```

```

### scripts/tests/test_stratix_artifact_sink.py（模块）

- 命令：`python3 -m unittest scripts.tests.test_stratix_artifact_sink`
- 退出码：1

```

```

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
