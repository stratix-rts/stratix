# task_281 执行报告（弱模型验证轮 R1）

**任务**：P2 —— 轻引导「老用户」判定：`historyTasks` 计数口改读**任务库**（持久层），不再数世界态内存集合。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 观澜（claude-code 通道 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（本次会话 harness 自报） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796613658296_7/worktree` |
| 分支 | `autopilot/task-281-history-tasks-count` |
| 基线 HEAD（开工时） | `db7b0e85`（专用实例 master） |
| 开工时间（UTC） | `2026-12-07T03:21:05Z` |
| 交表时间（UTC） | `2026-12-07T03:31:02Z` |
| 质量返修轮数 | **0**（实现一次写成；无返修） |
| 一次通过率 | **待父会话复核**（本 worker 不预写通过/不通过） |
| 越界（写范围外）改动文件数 | **0**（`git status --porcelain` 只含写范围内 9 个文件 + 本报告） |
| 既有断言改动 | **0 条**（三个测试文件只新增用例，既有断言一字未改） |

改动统计（`git diff --stat`，开工时基线 `db7b0e85` → 交付提交）：

```
 src/app/__tests__/onboarding-preference.test.ts                | 104 +++++++++++++++++++++
 src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts |  57 +++++++++++
 src/app/__tests__/task-result-envelope.test.ts                 |  25 +++++
 src/app/services/persistence/task-record-dao.ts                |  25 +++++
 src/app/services/task-result-node.ts                           |  14 +++++
 src/app/services/task-result.ts                                |   7 ++
 src/core/preferences.ts                                        |   2 +-
 src/stratix-gateway/api/routes/preferences.ts                  |  20 ++--
 src/stratix-gateway/index.ts                                   |  20 ++--
 reports/weak-model/task_281.md                                 |  （本报告，新增）
```

合计 **9 个代码/测试文件 + 1 个报告**，**0 个越界文件**。

---

## 二、A–D 逐条「做了什么」

### A. 任务库读口加一个计数 ✅

**改的文件**：`src/app/services/persistence/task-record-dao.ts`（+25）

- 新增 `countTerminalTasks(db, options)`（**567–584 行**）：
  - 一条 SQL：`SELECT COUNT(*) AS total FROM character_tasks WHERE status IN ('completed','failed','cancelled')`（**578–580 行**）—— **不把整库任务读进内存再 filter**。
  - 终态口径与原来 `index.ts` 注入处一致（completed / failed / cancelled 三态合计）—— 变的只是「数哪一份」，不是「算什么」。
  - 副本范围沿用 `instanceScopeCondition(options.instanceId)`（**570 行**）：缺省 = 不过滤（与 `listTaskPage` 的默认口径相同）；给了副本 ⇒ 按步 N2 的 `COALESCE(instance_id, ?) = ?` 命中口径数那一副本的行。
  - 放在 `listTaskPage`（520 行）正下方，两处共用同一份「副本范围」出处。

### B. 结果服务暴露计数 ✅

**改的文件**：`src/app/services/task-result.ts`（+7）、`src/app/services/task-result-node.ts`（+14）

- `TaskResultService` 接口加**可选**成员 `readonly countTerminal?: () => Promise<number | null>`（**task-result.ts:60**）：
  - 可选是为了不让别处的测试夹具 / 桩对象（例：`src/app/__tests__/eval-optimize-api.test.ts` 里 4 处 `const tasks: TaskResultService = {...}`）因为缺它而 typecheck 红 —— **没有为此改任何夹具**。
- `createNodeTaskResultService` 增 `countTerminal()`（**task-result-node.ts:378–390**）：
  - 内部调 A 的 `countTerminalTasks(options.db)`（**385 行**）。
  - 读抛错 ⇒ 按 `null`（**387–389 行**的 `catch`），**不编 0**，也不把错误往上抛。
  - import 在 **task-result-node.ts:19**。

### C. 计数口改接任务库 ✅

**改的文件**：`src/stratix-gateway/index.ts`、`src/stratix-gateway/api/routes/preferences.ts`、`src/core/preferences.ts`（只改注释）

- `index.ts`（**416–428 行**）：注入处**不再数世界态内存集合**，改为
  `countTerminalTasks: async () => (await taskResults.countTerminal?.()) ?? null`（**424–427 行**）。
  - 旧的 `service.store.getState().tasks ? {...} : {}` 条件注入整段删掉；`taskResults` 在本文件里是**无条件创建**的常量（**329 行**），因此计数口始终注入，读不到时由 `countTerminal` 回 `null` ⇒ 路由回 `null`（「不注入 ⇒ null」的现状在读不到时等价成立）。
  - 路由注释改写为「**任务库（持久层）**里已到终态的条数」，并写明 task_281 的原因（**419–423 行**）。
- `routes/preferences.ts`：
  - `PreferencesRouteOptions.countTerminalTasks` 类型放宽为可同步可异步：`() => number | null | Promise<number | null>`（**24 行**）。
  - `historyTasks()` 改 async 并 `await`（**44–52 行**）：`typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null` —— 「不是非负整数 ⇒ null」口径不变；「读不到 / 抛错 ⇒ null，不许把整个读取拖挂」口径不变（`catch` 内回 `null`，**49–51 行**）。
  - `GET /onboarding`（**82–92 行**）与 `PUT /onboarding`（**95–108 行**）改 async 并 `await historyTasks()`；两条路由的失败出口仍是 `sendError`。
  - 路由注释改掉「service 角色任务集合」的说法，写明是任务库（持久层）（**19–24 行**）。
- `src/core/preferences.ts`（**34 行**，只改注释一句）：
  `service 任务库里已到终态的任务数` → `任务库（持久层）里已到终态的任务数`。**类型一个字没动。**
- 渲染进程侧判定（`src/app/main/onboarding-tour-launch.ts`）**一行未动**（不在写范围，也没碰）。

### D. 测试（只增不删）✅

**改的文件**：`src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts`、`src/app/__tests__/onboarding-preference.test.ts`、`src/app/__tests__/task-result-envelope.test.ts`

1. **DAO**（`task-orphan-queued-reconcile.test.ts` **261–314 行**，新增 `describe('character_tasks 终态计数读口（task_281）')`）：
   真 sqlite 夹具里写本副本 3 条终态（completed / failed / cancelled）+ 1 条 running，另一副本 2 条终态 ⇒
   `countTerminalTasks(db)` = **5**（不给副本 = 与 `listTaskPage` 默认口径相同）、给 `wsp_live_a` = **3**、给 `wsp_other` = **2**。
2. **路由**（`onboarding-preference.test.ts` **264–360 行**，新增 `describe('轻引导历史任务计数：读任务库而不是世界态内存集合（task_281）')`）：
   - **真机事故钉成用例**：真 sqlite 任务库 3 条终态 + **世界态 0 条任务**（`createStore()` 断言 `tasks` 为空）⇒ `GET /api/preferences/onboarding` 的 `historyTasks` = **3**（任务库的条数），不是重启后的 0。
   - 计数口回 `null` / 抛错 / 回负数（-1）/ 回小数（1.5）⇒ `historyTasks: null` 且 GET 仍 **200**（四种各跑一遍）。
   - 计数口是**异步**的也接得住（`async () => 4`）⇒ GET 与 PUT 都回 4。
3. **task-result-node**（`task-result-envelope.test.ts` **386–410 行**，新增一条 `test`）：
   真 sqlite 3 条终态 + 1 条 running ⇒ `countTerminal()` = **3**；把库换成 `prepare`/`exec` 一律抛错的桩 ⇒ `countTerminal()` = **null**（不编 0、不往上抛）。

既有断言**一条未改**；三个测试文件都只做「新增用例 + 必要的 import」。

---

## 三、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内，`node_modules` 指向自动驾驶检出的符号链接，未动）：

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/app/__tests__/onboarding-preference.test.ts \
  src/app/__tests__/backend-preferences.test.ts \
  src/app/__tests__/task-result-envelope.test.ts \
  src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts \
  src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts \
  src/architecture --runInBand
```

输出摘要（末行）：`Test Suites: 8 passed, 8 total` / `Tests: 63 passed, 63 total` / `Snapshots: 0 total` / `Time: 7.347 s`。
新增用例全绿，其中：`character_tasks 终态计数读口（task_281）` 1 条、`轻引导历史任务计数…（task_281）` 3 条、`countTerminal：数的是任务库里的终态条数…` 1 条；架构铁律 LAW-1~LAW-5 未豁免违规 0 条。

> 过程记录：第一次跑这一条时 **2 套失败**，失败原因是新写的 `historyTasks` 里 `value` 可能为 `null`（TS18047，`Number.isInteger` 不做类型收窄）⇒ 已改成 `typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null`（`preferences.ts:48`），改后复跑全绿。这是实现期的一次编译修正，**不是父会话返修轮**（返修轮数仍为 0）。

### 2) 三段 typecheck

```
npm run typecheck        → 退出码 0（tsc --noEmit，无输出）
npm run typecheck:app    → 退出码 0（tsc -p tsconfig.app.json --noEmit，无输出）
npm run typecheck:tests  → 退出码 0（tsc -p tsconfig.test.json --noEmit，无输出）
```

（三条都以 `> stratix@0.1.0 build:task-engine` 与 task-engine 的 `dist/build-manifest.json` 写入行结束，无诊断输出。）

### 3) ESLint（只 lint 改动文件，不列测试文件）

```
npx eslint --max-warnings 0 src/stratix-gateway/api/routes/preferences.ts \
  src/stratix-gateway/index.ts src/app/services/task-result.ts \
  src/app/services/task-result-node.ts src/app/services/persistence/task-record-dao.ts
```

输出摘要：**无任何输出**，退出码 **0**（逐文件单跑一遍同样全 0；用不存在的路径探过一次 ⇒ eslint 退出码 2，确认上面 0 不是「文件没匹配上」的假绿）。

### 4) 空白/冲突检查

```
git diff --check  → 退出码 0（无输出）
```

### 5) 写范围核对

```
git status --porcelain
 M src/app/__tests__/onboarding-preference.test.ts
 M src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts
 M src/app/__tests__/task-result-envelope.test.ts
 M src/app/services/persistence/task-record-dao.ts
 M src/app/services/task-result-node.ts
 M src/app/services/task-result.ts
 M src/core/preferences.ts
 M src/stratix-gateway/api/routes/preferences.ts
 M src/stratix-gateway/index.ts
```

⇒ 越界文件数 **0**（`reports/weak-model/task_281.md` 为合同指定的报告文件）。未跑全量 Jest（按合同由父会话负责）。

---

## 四、未验证项（如实列出）

1. **专用实例重启前后的真机对照**（重启前 `historyTasks` 保持库里的老任务数、重启后不再掉到 0）—— 按合同**由父会话**在本提交进专用实例 master 后做；本 worker 没有重启专用实例，也没有碰任何运行中的实例。
2. **`GET /api/preferences/onboarding` 在真 gateway 进程里的行为**：`src/stratix-gateway/index.ts` 的组合根接线本仓**没有 HTTP 级测试夹具**（`startGatewayService` 全仓无测试引用），新增这样的夹具要新建写范围外的文件 ⇒ 本轮不做。接线本身由 typecheck + node 层 `countTerminal` 用例覆盖（`index.ts:424–427` 只是把 `taskResults.countTerminal?.()` 的结果转成 `number | null`）。
3. **`GET /api/tasks?view=done` 等其它读口**未受影响：本轮只加了一个新读口与一个新注入，未改任何既有分页/过滤逻辑（`listTaskPage` 一字未改）。
4. **全量 Jest** 未跑（合同规定父会话负责）。

---

## 五、备注

- 未 push、未开 PR、未 merge / rebase / amend；只在 `autopilot/task-281-history-tasks-count` 分支上提交**一个** commit（message 含 `task_281`）。
- 未改依赖 / lockfile；未写主检出与 `.long-run-agent`；未碰 `packages/task-engine/**`；未碰渲染进程侧判定 `src/app/main/onboarding-tour-launch.ts`。
- 性能口径：计数口是**一条 SQL COUNT**（持久层读口），不随世界态内存集合增长，也不把整库读进内存；读口在 `GET/PUT /onboarding` 触发，单次调用一次 COUNT。

---

## 父会话复核（寻迹，2026-12-07 11:36–11:42）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`，10 个改动文件全在 12 条写范围路径内）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`）。派单 11:20:58 → 终态 11:34:59，约 14 分钟。
- Stratix 门禁实测（G2，专用实例 db7b0e85）：四条验收命令退出码全 0；写范围审计通过。
- 父会话实跑（集成分支 `autopilot/task-281-history-tasks-count-final` = `origin/master db7b0e85` + 单提交 `fd274cc0`）：三段 typecheck 0；eslint 五个源码文件 0 problems；受影响 + 架构铁律 8 套 **63/63**；`git diff --check` 0；**全量 jest：490 套通过（1 套既有 skip）、7781 条通过、19 条既有 skip、0 失败**（比上一版多 5 条，全部是本单新增）。
- 合同核对：A（`countTerminalTasks(db, scope)` 一条 `SELECT COUNT(*)`，副本范围沿用 `instanceScopeCondition`）✓；B（`countTerminal(): Promise<number | null>`，读抛错回 null；接口成员可选，没有为此改任何夹具）✓；C（注入处不再数 `service.store.getState().tasks`；路由计数口放宽为可同步可异步并 `await`；`core/preferences.ts` 只改一句注释；渲染进程侧判定一行未动）✓；D（路由 / DAO / 结果服务三层共 5 条新用例，既有断言 0 改动）✓。
- 一处比合同更简的地方已核实：合同写「`taskResults` 不存在时保持不注入 ⇒ null」，实际 `index.ts:329` 的 `taskResults` 是无条件构造的常量，注入点（约 416 行）拿得到 ⇒ worker 去掉旧的条件展开是对的，不是漏做。
- **未验证项（如实）**：worker 没碰运行实例。父会话在专用实例重启到含本提交的 master 后做真机对照（重启前 / 重启后各读一次 `GET /api/preferences/onboarding` 原文，回填 PR 评论）。
