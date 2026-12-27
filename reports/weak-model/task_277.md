# task_277 执行报告（弱模型验证轮 R1）

**任务**：P0 —— 派单容量守门对齐 core，终态历史不再堵住 MCP 派单入口

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 织云（弱模型工程验证轮 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（由本会话 harness 自报；无法从上游响应体回读模型字段，故以 harness 自报值为准，若父会话要求以响应体为准则应记为 `unknown`） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796598671811_6/worktree` |
| 分支 | `autopilot/task-277-task-capacity-guard` |
| 基线 HEAD（开工时） | `b1d73bf7a9a7eefdf4c577c86d488c00b4e5191a`（= 专用实例 master `b1d73bf7`） |
| 返修轮数 | **0**（本轮内无返工、无二次提交） |
| 一次通过率 | **待父会话复核** —— 本 worker 无权判定，不预写通过 |
| 报告时间（真实 `date -u +"%Y-%m-%dT%H:%M:%SZ"`） | `2026-12-06T23:26:52Z`（本地 CST 2026-12-07 07:26） |
| 越界（写范围外）改动文件数 | **0** |

改动统计（`git diff --numstat`，报告写入前）：

```
176   1  src/stratix-gateway/mcp/__tests__/task.test.ts
 19   3  src/stratix-gateway/mcp/tools/task.ts
```

合计 **2 个文件**、195 增 4 删，**全部落在合同允许的写范围内**；`git status --short` 除这 2 个文件外无任何未跟踪/越界文件（`packages/task-engine/dist/` 是 typecheck 脚本产出的构建物，已被 `.gitignore` 的 `dist/` 覆盖，`git status` 不显示）。

**关于「删」的 4 行**：`tools/task.ts` 删 3 行 = 被替换掉的旧守门 1 行 + 两行旧 import；`__tests__/task.test.ts` 删 1 行 = 改写后的 import 行（加了 `MAX_TASKS` 与 `type CharacterTask`）。**既有断言一条未改**（详见 A/B 节的「既有断言改动数」）。

---

## 二、A–B 逐条「做了什么」

### A. 前置守门与 core 同一把尺子 ✅

**改的文件**：`src/stratix-gateway/mcp/tools/task.ts`

合同要求「只动 `tools/task.ts` 那一处」，实际改动**收敛在两处**：判定处 + import 处。

#### A-1 判定处（`src/stratix-gateway/mcp/tools/task.ts:511-528`）

**改前**（把世界态里**所有**任务条数当容量）：

```ts
if ((state.tasks ?? []).length >= MAX_TASKS) {
  throw new McpToolError('task_capacity_exceeded', `任务队列已满（上限 ${MAX_TASKS}）`, {
    hint: '等在办任务收尾后重试',
  });
}
```

**改后**（与 core `assignTask` **逐条同源**的判定积木）：

```ts
const capacityScope = scopeOf(state.activeInstanceId);
const scopedTasks = filterInstanceScope(state.tasks ?? [], capacityScope);
const keptTasks = dropSettledTasks(scopedTasks, MAX_TASKS - 1);
if (keptTasks.length >= MAX_TASKS) {
  throw new McpToolError('task_capacity_exceeded', `任务队列已满（上限 ${MAX_TASKS}）`, {
    hint: '等在办任务收尾后重试',
  });
}
```

**逐条对齐 core `assignTask`（`src/core/task/manager.ts:276-284`）**：

| 积木 | core（`manager.ts`） | 本单（`tools/task.ts`） | 一致？ |
|---|---|---|---|
| 作用域 | `scopeOf(state.activeInstanceId)` | `scopeOf(state.activeInstanceId)` | ✅ 同一个表达式（**不是**承接角色的 instanceId —— 合同明写要求） |
| 副本过滤 | `filterInstanceScope(state.tasks ?? [], scope)` | `filterInstanceScope(state.tasks ?? [], capacityScope)` | ✅ |
| 腾位子 | `dropSettledTasks(scoped, this.maxTasks - 1)` | `dropSettledTasks(scopedTasks, MAX_TASKS - 1)` | ✅ `maxTasks` 缺省即 `MAX_TASKS`（`manager.ts:208`） |
| 满了的判据 | `if (kept.length >= this.maxTasks) return state;` | `if (keptTasks.length >= MAX_TASKS) throw` | ✅ |
| 错误码 / 文案 / hint | — | `task_capacity_exceeded` / `任务队列已满（上限 100）` / `等在办任务收尾后重试` | ✅ **一字未改** |

**关键语义点**：`dropSettledTasks(tasks, keep)` 只丢**终态历史**（`completed` / `failed` / `cancelled`），**在办任务一条不丢**（`packages/task-engine/src/task-machine.ts:140-150`）。所以 `kept.length` 的含义是「腾完位子之后还剩多少条**在办**任务」—— 这正是 core 建单时真正会看到的数。守门与 core 因此**不可能再给出相反结论**。

#### A-2 import 处（`src/stratix-gateway/mcp/tools/task.ts:56-64`）

```ts
import { dropSettledTasks, GOAL_TITLE_MAX } from '@stratix-rts/task-engine';
...
import { filterInstanceScope, scopeOf } from '../../../core/project/entity-scope';
```

- `dropSettledTasks` 来自 **`@stratix-rts/task-engine`**（gateway → 包，方向合法）。**没有**在工具里另写一遍「什么算终态」的规则 —— 终态口径只有包里那一份定义。
- `filterInstanceScope` / `scopeOf` 来自 **`../../../core/project/entity-scope`**（gateway → core，方向合法）。`scopeOf` 本文件原本就已 import（用于 `tools/task.ts:921-922` 的跨副本判定），本次只是**补上 `filterInstanceScope`**，没有新增一条到 core 的依赖边。
- **同一函数实例已实测核对**：写了一条临时 jest 用例断言 `core/task/machine.ts`（core 的再导出）与 `@stratix-rts/task-engine` 的 `dropSettledTasks` 是**同一个函数对象**（`expect(...).toBe(...)` 通过）⇒ 工具与 core 走的是**同一份**腾位子实现，不会漂移。

#### A-3 注释（why，`@since task_277`）

判定处上方写明了 why（`tools/task.ts:511-520`）：

- 容量是「**在办任务**」的上限，不是「历史条数」的上限；
- 终态历史由 core 在建单时腾位子；前置守门若把终态历史也算进去，命令根本发不到 core；
- 开机恢复每次都把世界态装满到上限 ⇒ **每次重启之后 MCP 派单入口都是死的，重启也解不开**（2026-12-07 真机事故）；
- 判定积木与 core 逐条同源；「什么算终态」不在工具里另写一份；
- 副本口径：上限是**每副本**的（别的副本的任务不占本副本的位子，design §1.4 B4a）。

import 处另有一段注释说明为什么从包里取 `dropSettledTasks` 而不是自己判终态（抄一份必然漂移：core 丢终态、工具不丢，两边对不齐）。

**本项刻意没做的事（合同明令）**：`MAX_TASKS` 未改；`src/core/task/manager.ts` 未改；`src/app/services/persistence/instance-loader-node.ts`（开机恢复）未改；`packages/task-engine/**` 未改。

### B. 测试（只增不删；既有断言一条不许改）✅

**改的文件**：`src/stratix-gateway/mcp/__tests__/task.test.ts`

新增一个独立 describe 块：`stratix_task_assign：容量守门与 core 同一把尺子（task_277）`（`__tests__/task.test.ts:1401` 起，块首有一段事故背景注释 `:1386-1400`）。**未删改任何既有用例的 `expect`。**

**夹具（照既有派单用例）**：`makeStore` + `createCoreRuntime({ store })` + **真 core 总线**（`emitCommand`）⇒ 派单真的过一遍 core 状态机，不是打桩。dispatch 侧另包一层记录器（`bootWorld` 内的 `dispatch` 闭包），用来数「派单命令到底发出几条」—— 这样「零派单命令」是**直接观测**而不是靠数任务间接猜。

夹具里两个造任务的助手（`__tests__/task.test.ts:1404-1441`）：

- `settledTasks(count, tag, instanceId?)` —— **终态历史**（completed / failed 交替）；
- `activeTasks(count, tag, instanceId?)` —— **在办**任务（running / queued 交替）。

两者都带可选 `instanceId`，用于副本口径用例。`bootWorld` 先 `stopRuntime?.()` 停掉上一个运行时再起新的 —— core runtime 订阅的是**进程内全局总线**，两个 runtime 同时在跑会让一条命令被两个 store 都接走（串台）。

#### 四组用例（逐条对合同）

| # | 合同要求 | 用例名（`__tests__/task.test.ts` 行号） | 断言要点 |
|---|---|---|---|
| 1 | 事故复现：99 条终态（completed/failed 混合）+ 1 条 running ⇒ **派单成功** | `:1492` `事故复现：99 条终态历史 + 1 条在办 ⇒ 派单成功（终态历史不算占位子）` | 夹具正好 100 条（63 completed + 36 failed + 1 running，与真机事故同形）；断言 `assignCommands()` **1 条**、core 世界态里**真的有**那条 queued 任务（`prompt` 逐字相等） |
| 2 | 真的满了仍拒：100 条非终态（running/queued）⇒ `task_capacity_exceeded`，派单命令 **0 条** | `:1510` `真的满了仍拒：100 条在办任务（running / queued）⇒ task_capacity_exceeded，零派单命令` | 断言 `code === 'task_capacity_exceeded'`、message 逐字 = `任务队列已满（上限 100）`、hint 逐字 = `等在办任务收尾后重试`、`assignCommands()` **0 条**、世界态仍是 100 条（零副作用） |
| 3 | 副本口径：别的副本的 100 条（终态**或**在办各验一组）⇒ 不占本副本位子，派单成功 | `:1523`（在办 100 条）、`:1535`（终态历史 100 条） | 本副本 `activeInstanceId = DEFAULT_INSTANCE_ID`、100 条任务全带 `instanceId = 'wsp_other'`；断言 `assignCommands()` 1 条、core 里真的有那条 queued 任务 |
| 4 | 边界：99 条非终态 + 0 条终态 ⇒ 成功（腾位子后 99 < 100）；100 条非终态 ⇒ 拒 | `:1546` | 前半：99 条在办 ⇒ 放行、命令 1 条、任务落库；后半：100 条在办 ⇒ `task_capacity_exceeded`、命令 **0 条** |

**用例 2 的 message 断言用 `MAX_TASKS` 常量拼**（`任务队列已满（上限 ${MAX_TASKS}）`），不是硬编码 `100` —— 上限改了文案自动跟着改，断言不会假绿。

**既有断言改动数：0**。唯一的既有行改动是 import 行（加 `MAX_TASKS` 与 `type CharacterTask`）—— 这是**新增用例需要用到的类型/常量**，不是改断言。`git diff` 里该文件删掉的行**只有那 1 行 import**，没有任何 `expect` 被删或被改。

---

## 三、验证命令的真实输出摘要（全部为实际执行输出）

全部命令在 worktree 根目录、**串行**执行（不并行跑 jest / eslint / tsc，遵守 CLAUDE.md 的硬件保护与 Subagent 资源纪律）。

### 1. `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts src/core/__tests__/task.test.ts src/architecture --runInBand`

```
Test Suites: 6 passed, 6 total
Tests:       153 passed, 153 total
Snapshots:   0 total
Time:        5.191 s
```

✅ 全绿，**0 失败、0 跳过**。其中本次新增的 5 条用例全部通过（输出里可见 `stratix_task_assign：容量守门与 core 同一把尺子（task_277）` 块下 5 个 ✓）。

### 2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三条**全部通过（退出码 0）**。每条末尾输出 task-engine dist 清单行：

```
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

✅ 无 TS 报错（tsc 分别编译 src / app / tests 三个 project；`typecheck:tests` 覆盖到新增测试文件的类型）。

### 3. `npx eslint --max-warnings 0 src/stratix-gateway/mcp/tools/task.ts`

```
EXIT=0
```

✅ 零输出、退出码 0（`--max-warnings 0` 下无任何 warning）。**只 lint 改动的源码文件**，未把测试文件列进 eslint（仓库 `ignorePatterns` 排除了 `**/__tests__/**` 与 `**/*.test.ts`，列进去会被判死）。

### 4. `git diff --check`

```
EXIT=0
```

✅ 无空白错误 / 无冲突标记。

### 5. 附加核对（非合同要求，为把「同一把尺子」钉死）

`node -e "require('@stratix-rts/task-engine')"` 实测 `dropSettledTasks` 在**运行期**（CJS dist）可解析、`typeof === 'function'`；另加一条临时 jest 用例断言 core 再导出的 `dropSettledTasks` 与包里的**是同一个函数对象**（`toBe` 通过），临时文件已删除。

---

## 四、未验证 / 未覆盖项（明写，不掩饰）

1. **未跑全量 Jest** —— 按合同「不要跑全量 Jest，父会话负责」。全量回归**由父会话执行**。本单只跑了合同点名的 4 个路径（6 个 suite）。
2. **未做真机端到端** —— **重启后的专用实例上经真源派一单再读回**这一步**由父会话做**（本 worker 无权重启专用实例 / 不写主检出）。本单验证在「进程内夹具 + 真 core 总线（`emitCommand` → runtime → `assignTask` 同步，故回读立刻可见）」层面完成。
3. **一次通过率未判定** —— 待父会话复核后确定，本报告不预写。
4. **模型身份来自 harness 自报** —— 无法从上游响应体回读模型字段；若父会话要求以响应体为准，此处应记为 `unknown`。
5. **`packages/task-engine/**` 未改** —— 按合同本单不碰该包（且 worktree 的 `@stratix-rts/task-engine` 解析到自动驾驶检出的 dist，改了自带验证看不到）。三条 typecheck 脚本会重建其 `dist/`（已 gitignore，`git status` 干净）。运行期解析到的是 `.../stratix-autopilot/packages/task-engine/dist/cjs/index.js`，其中**本就有** `dropSettledTasks`（实测确认），故本单不需要动那个包。
6. **`MAX_TASKS` / core / 开机恢复均未改** —— 按合同只动工具那一处。开机恢复仍会把世界态装满到上限（那是**有界广播**的正当约束，不是不变量）；本单修的是「派单入口按在办任务数判容量」这一处 —— 恢复装满历史不再堵住派单。

---

## 五、结论

A、B 两项合同全部落地；越界改动 **0** 个文件；四条强制验证命令**全部真实执行且全绿**（153/153 测试通过、三段 typecheck 退出码 0、eslint 0 warning、`git diff --check` rc=0）。

改动是**既有断言零改动**（195 增 4 删，4 处删除全是「被替换的旧判定/旧 import 行」，无一条 `expect` 被删改）。

工具侧的容量守门与 core `assignTask` 现在用**同一组判定积木、同一份终态定义**（`dropSettledTasks` 实测为同一函数对象）⇒ 两边不可能再给出相反结论，2026-12-07 那个「重启后派单入口全死」的事故根因（前置守门把终态历史算进容量，命令根本没发到 core）被消除。

报告人：织云 · `2026-12-06T23:26:52Z`

## 父会话复核（寻迹，2026-12-07 07:30）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从上游响应体回读）。派单 07:11 → 终态 07:27，约 16 分钟。
- 派单方式（如实）：本单是在 MCP 派单入口被本缺陷堵死期间，经 Stratix 自己的 world-sync 命令面（与 HUD 同一条 `command.forward`）派出的 —— core 的 `assignTask` 腾了一个终态位子后建单成功，正好反证「core 会腾位子、堵的只是 MCP 工具的前置守门」。
- Stratix 门禁实测（G2，专用实例）：受影响三套 + 架构铁律全绿；三段 typecheck 退出码 0；eslint 0 problems；`git diff --check` rc=0。
- 父会话实跑（集成分支 `autopilot/task-277-task-capacity-guard-final` = `origin/master b1d73bf7` + 单提交 `3d1832e4`）：三段 typecheck 0；eslint 0 problems；受影响 + 架构铁律 6 套 **153/153**；**全量 jest：488 套通过（1 套既有 skip）、7660 条通过、0 失败**（`full-jest-277-3d1832e4.log`）。
- 合同核对：
  - **A 同一把尺子** ✓：前置守门改为 `scopeOf(state.activeInstanceId)` → `filterInstanceScope` → `dropSettledTasks(scoped, MAX_TASKS - 1)` → `kept.length >= MAX_TASKS` 才拒；`dropSettledTasks` 取自 `@stratix-rts/task-engine`，`filterInstanceScope` / `scopeOf` 取自 core —— 没有第二份「什么算终态」。错误码、文案、hint 未变。
  - **B 测试** ✓：事故复现（99 终态 + 1 在办 ⇒ 成功）、真的满了仍拒（100 在办 ⇒ 拒且零派单命令）、副本口径两组（别的副本的在办 / 终态都不占位）、边界（99 在办成功 / 100 在办拒）；既有断言 0 改动（测试文件只动了一行 import）。
- **未验证项（如实）**：重启后的专用实例上经真源派一单读回 —— 要等没有在途任务时把服务重启到含本提交的 master 后做，届时回填 PR 评论。
