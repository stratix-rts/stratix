# python 自测（发版验收链步骤）· 2026-12-17T11:44:03.593Z

- 判定：**红**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797507663162_37/worktree/tmp/red-drill-tree`
- 解释器：`python3`，单套件超时 180s
- 形态：2 个适用（直跑 1 · 模块 1），0 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：2

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_injected_red_drill.py | 直跑 | 1 | 52 | 红 | `python3 scripts/tests/test_injected_red_drill.py` |
| 2 | scripts/tests/test_injected_red_drill.py | 模块 | 1 | 51 | 红 | `python3 -m unittest scripts.tests.test_injected_red_drill` |

## 失败明细

### scripts/tests/test_injected_red_drill.py（直跑）

- 命令：`python3 scripts/tests/test_injected_red_drill.py`
- 退出码：1
- 输出字节：stdout 0 · stderr 789

```
【stderr】
F
======================================================================
FAIL: test_injected_red (__main__.InjectedRedDrill.test_injected_red)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797507663162_37/worktree/tmp/red-drill-tree/scripts/tests/test_injected_red_drill.py", line 6, in test_injected_red
    self.assertEqual(1, 2, "演练：故意注入的红例（应把验收链判红）")
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: 1 != 2 : 演练：故意注入的红例（应把验收链判红）

----------------------------------------------------------------------
Ran 1 test in 0.001s

FAILED (failures=1)
```

### scripts/tests/test_injected_red_drill.py（模块）

- 命令：`python3 -m unittest scripts.tests.test_injected_red_drill`
- 退出码：1
- 输出字节：stdout 0 · stderr 818

```
【stderr】
F
======================================================================
FAIL: test_injected_red (scripts.tests.test_injected_red_drill.InjectedRedDrill.test_injected_red)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797507663162_37/worktree/tmp/red-drill-tree/scripts/tests/test_injected_red_drill.py", line 6, in test_injected_red
    self.assertEqual(1, 2, "演练：故意注入的红例（应把验收链判红）")
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: 1 != 2 : 演练：故意注入的红例（应把验收链判红）

----------------------------------------------------------------------
Ran 1 test in 0.001s

FAILED (failures=1)
```

判定规则：任一适用形态退出码非零或超时 ⇒ 整体红 ⇒ 退出码 1 ⇒ 验收链挡发版。
