# 发版验证记录 · Stratix 专用服务 master `bf85369a`

> **性质**：**真实新版实跑验证**，不是再实现功能。本轮**未改动任何业务代码**，只写本报告一个文件。

- **验证对象 commit（被验证的发版 commit）**：`bf85369ab57b3096dc88a3d65ba89f29148ce1a0`
  - `git log -1 --format='%H %s'` → `bf85369ab57b3096dc88a3d65ba89f29148ce1a0 Merge pull request #77 from stratix-rts/autopilot/task-239-01-navigation-r3`
- **分支 / worktree**：`autopilot/post-release-bf85369a-verify`（Stratix 分配的独立 worktree：`task-workspaces/task_1796507498852_1/worktree`）
- **执行者**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **报告时间**：2026-12-06 05:52 CST（系统 `date` 读取）
- **禁止动作复核**：未 push、未开 PR、未 merge / rebase / amend、未写主检出、未写其他 worktree、未写 `.long-run-agent/`

## 0. 实际 Harness / 模型自报

| 项 | 实测值 | 依据 |
|---|---|---|
| Harness | Claude Code（`AI_AGENT=claude-code_2-1-337_agent`，`CLAUDECODE=1`，`CLAUDE_CODE_SESSION_ID=33ba01ea-b42c-42cf-946a-03bb4fe0fe23`） | 本会话环境变量 |
| 会话形态 | 子会话（`CLAUDE_CODE_CHILD_SESSION=1`） | 本会话环境变量 |
| **实际模型串（harness 自报）** | **`MiniMax-M3.1-Flash`** | 本会话 transcript 内 34 条 assistant 记录、全部 46 处 `"model"` 字段均为此值（`grep -o '"model":"[^"]*"' … \| sort \| uniq -c` → 46 次 `MiniMax-M3.1-Flash`，无其它取值） |
| API 出口 | `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic` | 本会话环境变量 |
| 模型档位别名（env） | `CLAUDE_CODE_SUBAGENT_MODEL=glm-5.3-flash`、`ANTHROPIC_DEFAULT_FABLE_MODEL=glm-5.3-flash`、`ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.3-flash` | 本会话环境变量 |
| 合同标签 / 预期模型 | **未记录** —— 本任务合同**没有**给出模型标签字段，故不沿用任何历史报告的假设 | 任务合同原文 |

> **如实区分**：harness 在 transcript 中自报的模型串是 `MiniMax-M3.1-Flash`；env 中另有一组指向 `glm-5.3-flash` 的档位别名，且请求出口是 MiniMax 的 anthropic 兼容端点。二者不是同一串串，本记录**分列**而不混写、不互相顶替。**不声称**本轮运行的是 `glm-5.3-flash`，也不声称是别的任何值 —— 唯一可核的事实是 transcript 里 harness 自己写下的 `MiniMax-M3.1-Flash`。

## 1. health 核实归属

**本任务未核实 health**。按任务合同，health 由**父会话另行核实**（父会话正使用 master 新脚本 `result --task-id <本任务> --wait` 等待）。

本记录**不填写**任何 health 结论、状态码或健康投影字段 —— 未跑过就不写，不从其他报告沿用。

## 2. 核验项 1：HEAD 与三处代码事实

| 核验项 | 结论 | 实测依据 |
|---|---|---|
| HEAD = `bf85369a` | ✅ | `git rev-parse HEAD` → `bf85369ab57b3096dc88a3d65ba89f29148ce1a0`；`git log -1 --oneline` → `bf85369a Merge pull request #77 from stratix-rts/autopilot/task-239-01-navigation-r3` |
| 「返回全局」发 `camera.overview` | ✅ | `src/hud/screens/main-screen-controls.ts:226` — `onReturnAtlasClick` 内 `if (adapter.latest?.activeInstanceId != null) adapter.dispatch({ type: 'camera.overview' });`。该按钮即「返回全局」：`src/hud/screens/main-screen-controls.ts:216` 注释「品牌位在项目内变为『返回全局』：缩小到当前 RTS 世界全景，不退出副本。」，绑定元素为 `data-role="return-atlas"` / `data-role="return-atlas-label"`（L217-218），点击监听在 L227 注册。 |
| `src/app/services/world-navigation-preferences.ts` 存在 | ✅ | `ls` 命中该路径，文件存在 |
| `scripts/stratix-dispatch.py` 的 result 分支调用 `run_result(wait)` | ✅ | `scripts/stratix-dispatch.py:269` — result 分支 `return run_result(base, a.task_id, a.wait, a.wait_timeout)`；`run_result` 定义在 L161，签名即 `run_result(base, task_id, wait, wait_timeout)`。`wait=True` 分支复用 `wait_until_terminal(...)`（L182，与 `assign --wait` 同一实现）等到终态后再调 `stratix_task_result` 取真实结果（L200）；`wait=False` 立即读一次（L168-171，公开默认不变）。 |

**结论**：四项代码事实全部与合同一致，无需返修。

## 3. 核验项 2：Jest 真实跑

命令（原样执行）：

```
npx jest src/core/__tests__/camera-overview-runtime.test.ts \
         src/app/__tests__/world-navigation-preferences.test.ts \
         src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts \
         src/hud/__tests__/main-screen.test.ts --runInBand --silent
```

**exit code：0**

真实输出尾部：

```
PASS src/app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts
PASS src/app/__tests__/world-navigation-preferences.test.ts
PASS src/core/__tests__/camera-overview-runtime.test.ts
PASS src/hud/__tests__/main-screen.test.ts

Test Suites: 4 passed, 4 total
Tests:       78 passed, 78 total
Snapshots:   0 total
Time:        6.678 s
```

- **4 / 4 suites 通过，78 / 78 tests 通过，0 failed，0 skipped，0 snapshots。**
- 关键用例（实测名称，非复述）：
  - `camera.overview 只转发同名事件，不改 activeInstanceId 或项目数据`
  - `有效值按固定 key 以 JSON 保存，正常记录最后一次成功进入的项目`
  - `损坏或非法存储值 "{bad json" 安全降级`
  - `连续 3 次客户端刷新，每次刷新后战场都拿到当前副本的单位`
  - `刷新后画布拿到的单位属于**当前副本**（副本隔离不回归）`
  - `快照在订阅之前到达时，订阅者立刻拿到那份快照（不是等下一份）`
- 4 个测试文件均确认存在后再执行，非空跑。

## 4. 核验项 3：Python 调度脚本单测

命令（原样执行）：

```
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py
```

**exit code：0**

真实输出尾部：

```
.............usage: python3 -m unittest [-h] [--instance INSTANCE] [--character CHARACTER]
                           [--prompt-file PROMPT_FILE]
                           ...
                           {status,assign,result}
python3 -m unittest: error: unrecognized arguments: --worktree /old/path
.
----------------------------------------------------------------------
Ran 14 tests in 6.861s

OK
```

- **Ran 14 tests / OK —— 14 / 14 通过**，0 failure、0 error，与合同预期一致。
- 输出中那段 `usage:` 文本是**测试自身触发的 argparse 报错（stderr）**，来自专门断言「未知参数被拒绝」的场景（`--worktree /old/path`），是**预期内的测试输出**，非失败信号 —— 最终统计 `Ran 14 tests` + `OK`、exit 0 已证明这一点。

### 4.1 pycache 复核（合同硬要求）

命令跑完后立即执行：

```
$ find scripts -name "__pycache__" -o -name "*.pyc"
（无输出）

$ git status --short
（无输出）
```

- **仓库内 `scripts/` 下无任何 `__pycache__` / `*.pyc` 生成**，未跟踪、未 stage、未提交。`PYTHONDONTWRITEBYTECODE=1` 生效。
- 交付前 `git status --short` 仍为**干净**（除本报告新增文件外无任何改动）。

## 5. 写范围与提交

- **本轮写范围**：仅 `reports/weak-model/post-release-bf85369a.md`（本文件）。**未改任何业务代码**、未改测试文件、未改 `scripts/stratix-dispatch.py`。
- `git diff --name-status`（相对 `bf85369a`）：

```
A	reports/weak-model/post-release-bf85369a.md
```

- **本报告所在 commit**：提交后即为本分支 HEAD，完整 hash 见交付信封（写入自身内容的 commit 无法在文件内自引，故不在正文杜撰）。
- **被验证的发版 commit**：`bf85369ab57b3096dc88a3d65ba89f29148ce1a0`（即任务给定的 master 专用服务最新 commit）。

## 6. 一次通过率 / 返修 / 越界 / 人工介入

| 项 | 事实 |
|---|---|
| 一次通过 | **是**。本轮为纯验证任务，**未发生返修**：3 项代码核验全部通过，2 条测试命令均 exit 0 且测试数与合同预期完全一致（78/78、14/14）。 |
| 返修轮数 | **0**。 |
| 越界次数 | **0**。写范围 = 1 个文件（`reports/weak-model/post-release-bf85369a.md`），业务代码零改动，pycache 零生成。 |
| 人工介入 | **0**。无用户交互、无手工改测试期望迁就实现、无「建议手动处理」式甩锅。 |
| 未做项（按合同排除） | 未做 A/B 重复评审；未改业务代码；未 push / PR / merge / rebase / amend。 |
| health | 未核实（按合同归父会话）。 |

## 7. 已知边界

- 本轮为**静态代码核验 + 单元测试实跑**，未做真机 UI / 交互实跑，也未做 A/B 重复评审（合同明确排除）。
- health 未在本轮核实，结论以父会话为准。
- 模型一栏只记录了 harness 自报的 `MiniMax-M3.1-Flash` 与 env 档位别名两串**分列**事实；实际计费/路由落点由服务方决定，本轮无独立观测手段，故未断言。
