# python 自测（发版验收链步骤）· 2026-12-17T11:45:01.248Z

- 判定：**红**
- 被测树：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797507663162_37/worktree/tmp/red-drill-tree`
- 解释器：`python3`，单套件超时 180s
- 形态：2 个适用（直跑 1 · 模块 1），0 个不适用（自写 runner 套件无 unittest.TestCase，模块形态不适用）
- 失败形态：2

| # | 套件 | 形态 | 退出码 | 耗时(ms) | 判定 | 命令 |
|---|------|------|--------|----------|------|------|
| 1 | scripts/tests/test_injected_red_drill.py | 直跑 | 1 | 52 | 红 | `python3 scripts/tests/test_injected_red_drill.py` |
| 2 | scripts/tests/test_injected_red_drill.py | 模块 | 1 | 49 | 红 | `python3 -m unittest scripts.tests.test_injected_red_drill` |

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
