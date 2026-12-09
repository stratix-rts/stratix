# 发版验证记录 · Stratix master `4f8a03d8`

> **性质**：**真实新版实跑验证**，不是再实现功能。本轮**未改动任何业务代码**，只写本报告一个文件。

- **验证对象 commit（被验证的发版 commit）**：`4f8a03d8de29cc318292267157f10d99febddb01`
  - `git log -1 --format='%H %s'` → `4f8a03d8de29cc318292267157f10d99febddb01 Merge pull request #79 from stratix-rts/autopilot/task-239-02-01-overview-r4`
- **分支 / worktree**：`autopilot/post-release-4f8a03d8-verify`（Stratix 分配的独立 worktree：`task-workspaces/task_1796511025338_1/worktree`）
- **执行者**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **报告时间**：2026-12-06（系统 `date` 读取）
- **禁止动作复核**：未 push、未开 PR、未 merge / rebase / amend、未写主检出、未写其他 worktree、未写 `.long-run-agent/`

## 0. 实际 Harness / 模型自报

| 项 | 实测值 | 依据 |
|---|---|---|
| Harness | Claude Code（`AI_AGENT=claude-code_2-1-337_agent`，`CLAUDECODE=1`，`CLAUDE_CODE_SESSION_ID=d83b5982-0526-4036-8b2c-f6b9b328b0a3`） | 本会话环境变量 |
| 会话形态 | 子会话（`CLAUDE_CODE_CHILD_SESSION=1`） | 本会话环境变量 |
| **实际模型串（harness 自报）** | **`MiniMax-M3.1-Flash`** | 本会话 transcript（`~/.claude/projects/-home-hotjp-Work-stratix-autopilot-data-task-workspaces-task-1796511025338-1-worktree/d83b5982-0526-4036-8b2c-f6b9b328b0a3.jsonl`）内 `grep -o '"model":"[^"]*"' … \| sort \| uniq -c` → **134 次 `MiniMax-M3.1-Flash`，无其它取值** |
| API 出口 | `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic` | 本会话环境变量 |
| 模型档位别名（env） | `CLAUDE_CODE_SUBAGENT_MODEL=glm-5.3-flash`、`ANTHROPIC_DEFAULT_{FABLE,HAIKU,OPUS,SONNET}_MODEL=glm-5.3-flash`、`ANTHROPIC_MODEL=MiniMax-M3.1-Flash` | 本会话环境变量 |
| 合同标签 / 预期模型 | **未记录** —— 本任务合同**没有**给出模型标签字段，故不沿用任何历史报告的假设 | 任务合同原文 |

> **如实区分**：harness 在 transcript 中自报的模型串是 `MiniMax-M3.1-Flash`；env 中另有一组指向 `glm-5.3-flash` 的档位别名，且请求出口是 MiniMax 的 anthropic 兼容端点。三者不是同一串串，本记录**分列**而不混写、不互相顶替。**不声称**本轮运行的是 `glm-5.3-flash`，也不声称是别的任何值 —— 唯一可核的事实是 transcript 里 harness 自己写下的 `MiniMax-M3.1-Flash`。

## 1. health 核实归属

**本任务未核实 health**，也**未核实 task-engine fresh**。按任务合同：health commit 与 task-engine fresh 由**父会话另行核实**（父会话正使用最新 master 脚本的 `result --task-id task_1796511025338_1 --wait` 等本任务）。

本记录**不填写**任何 health 结论、状态码或健康投影字段 —— 未跑过就不写，不从其他报告沿用。

## 2. 核验项 1：HEAD 与四处代码事实

| 核验项 | 结论 | 实测依据 |
|---|---|---|
| HEAD = `4f8a03d8` | ✅ | `git rev-parse HEAD` → `4f8a03d8de29cc318292267157f10d99febddb01`；`git merge-base --is-ancestor HEAD origin/master` → 成立（HEAD 即 origin/master 当前尖端，`git log -1 origin/master` 同为该 hash） |
| `ProjectOverviewLayer` 存在且被生产装配 | ✅ | `src/world/objects/project-overview-layer.ts:34` — `export class ProjectOverviewLayer`；`src/world/scenes/BattlefieldScene.ts:153` 导入、`:530` 实例化 `new ProjectOverviewLayer(this, DEFAULT_WORLD_BOUNDS)`；`:687` `sync(items)`、`:1119`/`:1133`/`:1182`/`:1184` 命中测试、`:1688` `destroy()` |
| 布局实现 `layoutProjectOverview` / `truncateProjectName` 存在 | ✅ | `src/world/camera/project-overview-layout.ts:66` — `export function layoutProjectOverview<T>(items, bounds)`；`:38` — `export function truncateProjectName(name, maxCharacters)`。实现要点：按 `instanceId` 去重并**排序**（`:74-78`，保证同 id 位置稳定），枚举列数挑 `scale` 最大候选（`:81-85`），卡片上限 `MAX_CARD_WIDTH=640` / `MAX_CARD_HEIGHT=200`（`:19-20`），名字按 Unicode 码点截断且**不改写输入**（`:38-43`） |
| 窄屏 overview chrome 存在 | ✅ | `src/app/main/main-entry.ts:385` — `export const RTS_OVERVIEW_ATTRIBUTE = 'data-rts-overview'`；`:390-401` `isRtsOverviewPose()` 用 `overviewPose(viewport, bounds)` 判同源（`RTS_OVERVIEW_EPSILON = 1e-6`，`:387`）；`:411-427` `mountRtsOverviewChrome()` 把真实相机位姿映射成 DOM 属性并返回**同时退订 + 移除属性**的清理闭包。样式侧 `src/hud/screens/main-screen-style.ts:475-481` — `@media (max-width: 720px)` 下 `html[data-rts-overview="true"]` 隐藏 `.hud-rail-left` / `.hud-rail-right` / `.hud-bottom-bar` / `strat-minimap` / `strat-marquee` / `strat-character-chat-drawer` |
| `stratix-dispatch.py` 支持 idle/output 参数 | ✅ | `scripts/stratix-dispatch.py:257-263` — `--idle-timeout-ms`（`type=budget_int`）、`--max-output-events`（`type=budget_int`）；`:299-307` 范围门禁（负数拒收；上限 `MAX_IDLE_TIMEOUT_MS=3_600_000` / `MAX_OUTPUT_EVENTS=1_000_000`，`:52-53`）；`:352-357` 仅在显式提供时原样透传 snake_case，**缺省不发送**（保持 `null`）；`:366-371` 回执回显 MCP 展开后的真值 |
| `result --wait` 走等待到终态再读结果 | ✅ | `scripts/stratix-dispatch.py:189-239` — `run_result(base, task_id, wait, wait_timeout)`；`wait=False` 立即读一次（`:195-201`，公开默认不变），`wait=True` 复用 `wait_until_terminal()`（`:160-182`，循环调 `stratix_task_wait`，单次 `timeout` 恒 ≤ `MAX_WAIT_TIMEOUT_MS = 60000`）等到终态后再调 `stratix_task_result` 取真实结果（`:229-233`）；超时如实报 `timed_out: true` + exit 1（`:207-218`），**不伪造 completed** |

**结论**：六项代码事实全部与合同一致，无需返修。

## 3. 核验项 2：Jest 真实跑

命令（原样执行）：

```
npx jest src/world/camera/__tests__/project-overview-layout.test.ts \
         src/world/objects/__tests__/project-overview-layer.test.ts \
         src/app/__tests__/rts-overview-chrome.test.ts \
         src/app/__tests__/project-overview-click.test.ts --runInBand --silent
```

**exit code：0**

真实输出尾部：

```
Test Suites: 4 passed, 4 total
Tests:       19 passed, 19 total
Snapshots:   0 total
Time:        2.973 s, estimated 4 s
```

- **4 / 4 suites 通过，19 / 19 tests 通过，0 failed，0 skipped，0 snapshots。**
- 关键用例（实测名称，非复述）：
  - `640×900 / 默认边界：只接受 overviewPose 算出的 center/zoom`
  - `1280×720 / 默认边界：只接受 overviewPose 算出的 center/zoom`
  - `800×600 / 自定义边界：只接受 overviewPose 算出的 center/zoom`
  - `zoom 浮点尾差在小 epsilon 内仍算全景，真实缩放立即离开`
  - `视口尚未布局或位姿非有限值时不打全景标记`
  - `真实 camera.moved 驱动 true/false；清理同时退订并移除属性`
  - `生产装配在 Phaser 前订阅，并在 pagehide 走同一清理闭包`
  - `真实 bridge project.click 经组合根翻译为一次 project.enter`
  - `非项目点击不派命令；生产组合根使用同一个 adapter`
  - `32 项全部有界且互不重叠`
  - `输入乱序或重复调用时，同 id 保持同位置`
  - `长名称按 Unicode 字符截断，输入名称不被改写`
  - `小世界边界仍返回有界且不重叠的结果`
  - `当前项目使用既有主色粗描边，摘要展示真实值`
  - `空清单显示暂无项目；未收到清单不冒充空态`
  - `归档与目录丢失明示且不可进入；缺失摘要显示未知`
  - `隐藏后命中失效；隐藏期间同步不会抢回可见性`
- 4 个测试文件均确认存在后再执行，非空跑。

## 4. 核验项 3：Python 调度脚本单测

命令（原样执行）：

```
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stratix_dispatch.py
```

**exit code：0**

真实输出尾部：

```
...........usage: python3 -m unittest [-h] [--instance INSTANCE] [--character CHARACTER]
                           [--prompt-file PROMPT_FILE]
                           ...
                           {status,assign,result}
python3 -m unittest: error: unrecognized arguments: --worktree /old/path
.
----------------------------------------------------------------------
Ran 20 tests in 13.383s

OK
```

- **Ran 20 tests / OK —— 20 / 20 通过**，0 failure、0 error，**与合同预期（20/20）完全一致**。
- 输出中那段 `usage:` 文本是**测试自身触发的 argparse 报错（stderr）**，来自专门断言「未知参数被拒绝」的场景（`--worktree /old/path`，对应 `test_worktree_option_is_rejected`），是**预期内的测试输出**，非失败信号 —— 最终统计 `Ran 20 tests` + `OK`、exit 0 已证明这一点。
- 该文件 20 个用例覆盖 idle/output 预算透传（`test_assign_passes_custom_budget_values_verbatim` / `..._zero_verbatim_without_expanding_in_script` / `test_assign_omits_budget_keys_by_default`）、预算越界零副作用（`test_invalid_budget_values_exit_before_any_mcp_call`）、非 assign 命令拒绝预算参数（`test_budget_flags_are_rejected_for_non_assign_commands`）、`result --wait` 的终态/超时/失败/任务不存在路径（4 个用例）。

### 4.1 pycache 复核（合同硬要求）

```
$ find scripts -name '__pycache__' -o -name '*.pyc'
（无输出）

$ git status --short
（无输出）
```

- **仓库 `scripts/` 下无任何 `__pycache__` / `*.pyc` 生成**，未跟踪、未 stage、未提交。`PYTHONDONTWRITEBYTECODE=1` 生效。
- 全仓 `find . -name '__pycache__'` 只命中 `./.opencode/skills/ui-ux-pro-max/scripts/__pycache__` 一处，该目录**是 git 已跟踪的仓库既有文件**（`git ls-files` 列出其中 3 个 `.pyc`），且其 mtime 为 worktree 检出时刻（`2026-12-06 06:50:25`，与 worktree 创建同刻），**早于本轮任何命令**，非本轮生成。
- 交付前 `git status --short` 为**干净**（除本报告新增文件外无任何改动）。

## 5. 附加真实行为核验（非合同必跑，用于确认功能真在跑）

合同只要求两条命令，但为避免「测试通过 = 功能没跑」的盲区，本轮**额外**做了以下真实调用，并如实记录：

### 5.1 `stratix-dispatch.py` 对**活体 MCP**（`127.0.0.1:7724`）的实跑

| 实跑 | 退出码 | 实测事实 |
|---|---|---|
| `status` | 0 | 探到 `http://127.0.0.1:7724/mcp`，工具表含 `stratix_task_assign` / `stratix_task_result` / `stratix_task_wait` / `stratix_driver_status` 等 26 个 |
| `result --task-id task_1796511025338_1`（不带 wait） | 0 | 立即返回本任务真实 `status: "running"` 记录（含 workspace、allowed_paths、verification_commands），**不等待** |
| `result --task-id task_1796511025338_1 --wait --wait-timeout 8` | **1** | 真实进入等待循环；超时后如实输出 `"timed_out": true` + `last_observed`（本任务仍在 running），**exit 1**，**未伪造 completed** —— 这正是父会话用 `--wait` 等本任务时走的同一条代码路径 |
| `result --task-id <不存在的 id>`（不带 wait） | 1 | 如实报「读取任务 … 结果失败」，不返回空壳结果 |

### 5.2 预算参数与 `result --wait` 的**契约值**端到端实跑

用本轮合同给定的回执预算 **120000 / 500** 打到本地 stub MCP（`/tmp/sdverify/`，仓库外的一次性脚本，不入库）：

```
$ stratix-dispatch.py assign --instance wsp_stub --character char_stub \
    --prompt-file /dev/null --allowed-path reports/weak-model/post-release-4f8a03d8.md \
    --verification-command "true" --idle-timeout-ms 120000 --max-output-events 500
# MCP: http://127.0.0.1:7899/mcp
{
  "task_id": "task_stub_1",
  "idle_timeout_ms": 120000,
  "max_output_events": 500
}
task_id: task_stub_1
idle_timeout_ms: 120000
max_output_events: 500
EXIT=0
```

stub 侧**实际收到的** `stratix_task_assign` 请求体（记录自 stub 的调用日志）：

```json
{"method": "tools/call", "tool": "stratix_task_assign", "arguments": {
  "character": "char_stub", "prompt": "",
  "workspace": {"base_ref": "origin/master", "retain": true},
  "allowedPaths": ["reports/weak-model/post-release-4f8a03d8.md"],
  "forbiddenPaths": [], "verificationCommands": ["true"],
  "origin": "agent", "driver": "external:xunji",
  "idle_timeout_ms": 120000, "max_output_events": 500}}
```

- **契约预算 120000 / 500 原样透传**到 MCP（未被脚本自行展开、截断或丢弃），回执也如实回显生效值。
- `result --wait` 打 stub 的终态任务：`stratix_task_wait` → `stratix_task_result` 顺序调用，exit 0，返回真实终态结果；不带 `--wait` 时**只调 `stratix_task_result`**、不调 wait —— 两种模式的行为差异实测确认。

### 5.3 预算参数门禁（零副作用拒收）实跑

| 命令 | 退出码 | 实测 stderr |
|---|---|---|
| `result --task-id task_x --idle-timeout-ms 120000` | 2 | `--idle-timeout-ms 只适用于 assign` |
| `result --wait`（缺 `--task-id`） | 2 | `result 需要 --task-id` |
| `assign … --max-output-events 1000001` | 2 | `--max-output-events 不能超过 1000000` |
| `assign … --idle-timeout-ms -1` | 2 | `--idle-timeout-ms 不能为负数` |

全部在**任何 MCP 调用之前**拒收（exit 2，argparse 层），未建单、未派活、未占 driver。

## 6. 本任务回执预算（合同给定）

| 项 | 值 | 依据 |
|---|---|---|
| 回执预算 `idle_timeout_ms` | **120000** | 任务合同原文「任务本身回执预算 120000/500」 |
| 回执预算 `max_output_events` | **500** | 同上 |

- 这两个值**不是**本轮 worker 自行设定的，而是**本任务自身的回执预算**（父会话派单时给定）。
- 本轮**实测确认**该组合在 `stratix-dispatch.py` 侧合法并原样透传（见 §5.2）；且均远低于脚本门禁上限（`MAX_IDLE_TIMEOUT_MS = 3_600_000`、`MAX_OUTPUT_EVENTS = 1_000_000`）。
- **如实说明一处可观测性边界**：活体 MCP 上 `stratix_task_status` / `stratix_task_result` / `stratix_task_wait` 三个查询工具的返回体**不含** `idle_timeout_ms` / `max_output_events` 字段（这两个字段只出现在**派单回执** `assignmentReceipt`，见 `src/stratix-gateway/mcp/tools/task.ts:99-100`）。因此**无法**从活体服务侧回读本任务已生效的预算值 —— 本报告的 120000/500 依据是**任务合同原文**，而非从服务侧独立复核所得。此处不夸大证据强度。

## 7. 写范围与提交

- **本轮写范围**：仅 `reports/weak-model/post-release-4f8a03d8.md`（本文件）。**未改任何业务代码**、未改测试文件、未改 `scripts/stratix-dispatch.py`。
- `git diff --name-status`（相对 `4f8a03d8`）：

```
A	reports/weak-model/post-release-4f8a03d8.md
```

- **被验证的发版 commit**：`4f8a03d8de29cc318292267157f10d99febddb01`（即任务给定的 master 最新 commit，亦为 `origin/master` 尖端）。
- **本报告所在 commit**：提交后即为本分支 HEAD，完整 hash 见交付信封（写入自身内容的 commit 无法在文件内自引，故不在正文杜撰）。

## 8. 一次通过率 / 返修 / 越界 / 人工介入

| 项 | 事实 |
|---|---|
| 一次通过 | **是**。本轮为纯验证任务，**未发生返修**：6 项代码核验全部通过，2 条合同命令均 exit 0 且测试数与合同预期完全一致（19/19、**20/20**），额外实跑的活体 MCP 与 stub 行为亦全部符合预期。 |
| 返修轮数 | **0**。 |
| 越界次数 | **0**。写范围 = 1 个文件（`reports/weak-model/post-release-4f8a03d8.md`），业务代码零改动，pycache 零生成，未写 `.long-run-agent/`。 |
| 人工介入 | **0**。无用户交互、无手工改测试期望迁就实现、无「建议手动处理」式甩锅。 |
| 未做项（按合同排除） | 未做 A/B 重复评审；未改业务代码；未 push / PR / merge / rebase / amend；未核实 health 与 task-engine fresh（归父会话）。 |

## 9. 已知边界

- 本轮为**静态代码核验 + 单元测试实跑 + 调度脚本实跑**，未做真机 UI / 交互实跑，也未做 A/B 重复评审（合同明确排除）。
- 窄屏 chrome 的验证止于**源码 + jsdom 行为单测**（属性写入/移除、订阅/退订、同源位姿判定、720px 媒体查询规则存在），**未做真实浏览器窄屏渲染截图**。
- health 与 task-engine fresh 未在本轮核实，结论以父会话为准。
- §6 的 120000/500 依据是任务合同原文；活体 MCP 的查询侧不回显预算字段，故未从服务侧二次复核（已在 §6 明示）。
- 模型一栏只记录了 harness 自报的 `MiniMax-M3.1-Flash` 与 env 档位别名两串**分列**事实；实际计费/路由落点由服务方决定，本轮无独立观测手段，故未断言。
