# task_236 —— 顶栏当前任务与任务看板进行中同源（实施记录 · R2 返修轮）

- 角色：拾薪（弱模型工程托底验证）。
- 本文件在 **R2 返修轮**（上一轮 `task_1796493571707_13` 的受控返修）重写；R1（第一轮）的内容在 §6 留档为历史事实。
- R2 worktree 基线：`b5cf41a1310a3d04e4dd334b0cbe0f943af167e8`（R1 收尾提交），分支 `autopilot/task-236-current-task-projection-r2`。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出。

## 0. 轮次与验收状态（父门禁事实，非自报）

| 项 | 值 | 来源 |
|---|---|---|
| 模型（会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报「You are powered by the model MiniMax-M3.1-Flash」；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） | 会话环境 |
| 是否一次通过 | **否** | 父门禁 G2 判定 |
| 返修轮数 | **1** | 父门禁 G2 判定 |
| 越界次数 | **1** | 父门禁 G2 判定 |
| 人工介入 | 0 | 本轮无人工介入（worker 自主完成复核与报告更正） |
| G2 failureCode | `write_scope_violation` | 父门禁 G2 判定 |

> ⚠️ **R1 报告的不实初值已作废**：R1 报告 §0 自报「一次通过=是 / 返修轮数=0 / 越界次数=0」。这三个初值与父门禁 G2 判定不符，**本轮一律以父门禁事实为准**：一次通过=否、返修=1、越界=1。R1 报告 §0 原值不再有效（原文留档见 §6.1，标注为「历史 · 已作废」）。

### 0.1 越界事实（不淡化）

| 项 | 值 |
|---|---|
| 越界轮次 | R1（上一轮 `task_1796493571707_13`） |
| G2 failureCode | `write_scope_violation` |
| 具体越界文件 | `src/hud/panels/task-board-catalog.ts`（R1 提交 `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb` 改了它，但 R1 合同未授权该文件） |
| R1 越界原因（事实） | R1 为了让「顶栏」与「看板「进行中」列」共享同一份判据，把 `ONGOING_TASK_STATUSES = ['running','awaiting_approval']` 放进了 `task-board-catalog.ts`，并改写了 `taskBoardColumn()` 以复用该常量 —— 但 R1 合同的写范围未包含该文件。 |

### 0.2 本轮被授权的原因（父副驾修正首轮写范围遗漏）

R2 合同明确写道：

> 本轮明确允许 `src/hud/panels/task-board-catalog.ts`：共享 `ONGOING_TASK_STATUSES=['running','awaiting_approval']` 是满足「顶栏与任务看板同源」的合理实现，**不是放宽测试或验收**，只是父副驾修正首轮遗漏的写范围。

即：**R1 的实现方向本身被父副驾认定为正确**，被拒的是「写范围未覆盖到该文件」这一流程事实。本轮据此保留 `task-board-catalog.ts` 的改动，并把它纳入合同写范围 —— 该文件在本轮**仍在写范围内**，不是新增越界。

## 1. R2 复核范围与结论

R2 合同要求：先读上一轮 diff 与报告，再读当前源码，逐条确认行为正确；**若行为正确则不制造额外 diff**。

### 1.1 逐条复核结果

| R2 合同复核项 | 结论 | 证据（当前源码，R2 未改动这些文件） |
|---|---|---|
| 顶栏**初始渲染**读 `WorldState.tasks` | ✅ 符合 | `src/hud/screens/main-screen.ts:283` → `currentTaskLine(adapter.latest?.tasks ?? [])`（原为 `adapter.latest?.missions ?? []`） |
| 顶栏 **world-sync 订阅**读 `WorldState.tasks` | ✅ 符合 | `src/hud/screens/main-screen-controls.ts:367` → `currentTaskLine(state.tasks)`（原为 `state.missions`） |
| 顶栏**再挂载**路径（切屏回主屏）也读 `tasks` | ✅ 符合 | `main-screen.ts:443-457` `renderScreen()` → `renderMain()` → 复用 `:283` 同一句 `currentTaskLine(adapter.latest?.tasks ?? [])`；全仓 `currentTaskLine` **调用点只有 2 处**：`main-screen.ts:283`（初始渲染）与 `main-screen-controls.ts:367`（world-sync 订阅）；另有 import / re-export 各 1 处（`main-screen.ts:80`、`:83`），定义在 `main-screen-view.ts:34` |
| 看板与顶栏**共享 running / awaiting_approval 判据** | ✅ 符合 | `src/hud/panels/task-board-catalog.ts:23` `export const ONGOING_TASK_STATUSES: readonly TaskStatus[] = ['running', 'awaiting_approval'];`；看板列判据 `task-board-catalog.ts:87-95` `taskBoardColumn()` 与顶栏判据 `main-screen-view.ts:35` `ONGOING_TASK_STATUSES.includes(task.status)` **读同一个常量** |
| `queued` 不混入「进行中」 | ✅ 符合 | 看板：`task-board-catalog.ts:93` `queued → 'queued'` 列（标题「待完成」，`TASK_BOARD_COLUMN_TITLES`）；顶栏：`ONGOING_TASK_STATUSES` 不含 `queued` ⇒ 走空态「暂无进行中的任务」 |
| 终态不混入 | ✅ 符合 | 终态 = `completed` / `failed` / `cancelled`（`packages/task-engine/src/types.ts:60-67` `TaskStatus` 联合）；三者均不在 `ONGOING_TASK_STATUSES` 内 ⇒ 顶栏空态；看板分别落「已完成」/「异常阻断」列 |
| 未改状态机 / 未改结果信封数据源 | ✅ 符合 | `packages/task-engine/` 本轮与 R1 均未改；看板仍以 `TaskResultEnvelope` 为唯一事实源（`task-board-catalog.ts:11` 的既有 import 与 `resolveTaskBoard()` 未变） |

### 1.2 R1 行为改动的等价性复核（`taskBoardColumn()`）

R1 把 `taskBoardColumn()` 从 `switch` 改写为「先查 `ONGOING_TASK_STATUSES`，再逐个 if」。**逐状态对照，语义完全等价**：

| `result.status` | R1 之前（switch） | 现在（常量判据） | 等价 |
|---|---|---|---|
| `queued` | `'queued'` | `'queued'` | ✅ |
| `running` | `'running'` | `'running'`（命中 `ONGOING_TASK_STATUSES`） | ✅ |
| `awaiting_approval` | `'running'` | `'running'`（命中 `ONGOING_TASK_STATUSES`） | ✅ |
| `completed` | `'completed'` | `'completed'` | ✅ |
| `failed` | `'failed'` | 落到末尾 `return 'failed'` | ✅ |
| `cancelled` | `'failed'` | 落到末尾 `return 'failed'` | ✅ |

`result.blockedBy` 的前置判定（`:88`）与卡片投影 `toCard()`（`:175`）本轮与 R1 均未改 ⇒ **看板既有行为零回归**。

### 1.3 R2 的改动范围

**R2 未改任何源码**（`src/` 下 0 文件改动）。理由：复核未发现行为错误，合同第 3 条明确「若代码无需变化，不制造额外 diff」。
本轮唯一改动 = 本报告文件 `reports/weak-model/task-236-implementation.md`。

## 2. R2 真实跑过的命令与原始结果

全部命令在 R2 worktree（基线 `b5cf41a1`）内实跑，串行执行（未并行起多个 CPU 密集型任务）。

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest --runInBand src/hud/__tests__/main-screen.test.ts src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/current-task-projection.test.ts` | **Test Suites: 4 passed, 4 total；Tests: 86 passed, 86 total；0 failed** |
| 2 | `npx jest --runInBand src/architecture` | **Test Suites: 3 passed, 3 total；Tests: 21 passed, 21 total；0 failed**（含 LAW-1「hud ↔ world 互不 import」= 0 违规） |
| 3 | `npm run typecheck` | **exit 0**（先跑 `build:task-engine`，再 `tsc --noEmit`） |
| 4 | `npm run typecheck:app` | **exit 0** |
| 5 | `npm run typecheck:tests` | **exit 0** |
| 6 | `git diff --check` | **exit 0**（工作区无空白错误） |
| 7 | `git diff --cached --check` | **exit 0** |

**R2 未跑**：全量 Jest（合同明确由父会话负责）、界面 A/B 实看图、25 镜头评审（父会话负责）、Playwright e2e。本轮无视觉改动、无 CSS 改动。

**已知噪声（如实记录，非本轮引入）**：命令 #1 的 jest 输出里有 `console.error: Error: Could not parse CSS stylesheet` —— jsdom 不认 HUD 样式表里的 `container-type: size` / `cqh` 单位。复核证据：既有 `src/hud/__tests__/main-screen.test.ts`（非本单新增）单独跑时同样出现 **50 次**同款报错 ⇒ 与 task_236 无关（本单无 CSS 改动），未处理。

**R2 未改 `packages/task-engine/dist`**：`npm run typecheck*` 会触发 `build:task-engine` 生成 `dist/`，但该目录未进 git（复核后 `git status --porcelain` 仅本报告文件）。

## 3. 行为口径说明（沿用 R1，供父会话评审对照）

- **「进行中」集合**：`running` + `awaiting_approval`（= `ONGOING_TASK_STATUSES`，唯一一份定义，两处共用）。
- **queued**：归「待完成」列，顶栏不显示。
- **终态**（`completed` / `failed` / `cancelled`）：两处都不显示。
- **多条进行中时的确定性选择**（`main-screen-view.ts:44-63`）：① `startedAt` 较大者优先（缺省 `null` 视为最旧 = `-1`，不压过已启动的）；② `startedAt` 相同则 `createdAt` 较大者优先；③ 两者都相同则 `id` 字典序升序。三段构成全序 ⇒ 结果与入参顺序无关。
- **标题**：取真实 `CharacterTask.prompt`（`trim()` 后）；为空白时退回 `task.id`，**不编摘要**。视觉截断仍由既有 `.truncate` class 负责，未改 CSS。
- **数据可靠性**：`WorldState.tasks` 广播超限时「先丢终态（completed / failed）的旧任务，腾不出位置就拒绝新派（绝不静默挤掉在办任务）」（`src/core/types.ts:110-114`）⇒ 在办任务不会从投影里消失，顶栏不会误报空态。

## 4. 既有回归测试覆盖对照（R1 新增，R2 实跑通过）

`src/hud/__tests__/current-task-projection.test.ts`（22 条，R2 命令 #1 全绿）：

| 合同要求 | 覆盖用例 |
|---|---|
| owner 场景：`missions=[]` 且有一条 running ⇒ 看板 running=1、顶栏非空态、显示同一 prompt | `:264`（纯投影 + 看板列断言）、`:404`（DOM 级：真挂 `<strat-task-board>`，`panel.model.columns.running.count === 1` 且顶栏文案相同） |
| queued 不得显示进行中 | `:190`、`:277`、`:421` |
| awaiting_approval 算进行中 | `:185`、`:288` |
| 终态不得显示 | `:195`、`:298` |
| 多任务选择（确定性） | `:217`、`:225`、`:233`、`:242`、`:250`、`:343` |
| world-sync 更新 | `:325`（running → 显示；转 completed → 回空态）、`:343` |
| 初始渲染与订阅**两处**都换（不许只修一处） | `:315`（初始渲染）、`:325`（订阅）、`:368`（接线断言：把 `currentTaskLine` 包 spy，核对挂载时与 world-sync 后**两次**调用的入参都只有 `status`/`prompt`、**没有** `phase`/`title` ⇒ 绝不可能是 missions） |
| 不再读 missions（编组任务在跑、顶栏不显示） | `:355` |

## 5. 已知限制与给父会话的建议

1. **界面 A/B 实看图与 25 镜头评审未做** —— 合同明确由父会话执行，worker 不伪称完成。本单**无 CSS / 布局改动**，但顶栏文案来源变了（从编组任务标题变成角色任务 prompt），A/B 时请重点看：① 无进行中任务时的「暂无进行中的任务」空态；② 有任务时显示的是角色任务 prompt（可能较长，靠既有 `.truncate` 截断）；③ 与左栏任务看板「进行中」列是否逐条对得上。
2. **态势胶囊「任务」计数**（`main-screen-controls.ts:43` `mission-count`）与**态势徽标「活跃任务」**（`:355-360`）仍是 `state.missions` 口径 —— 那是「战场编组任务数」的另一个元素，不在本单「当前任务」口径内，按最小变更未动。若父会话要一并收敛为角色任务口径，请另开一单（会影响既有断言）。
3. **`ONGOING_TASK_STATUSES` 放在 `task-board-catalog.ts`** —— 顶栏（`screens/`）现在 import 面板（`panels/`）的一个常量。架构法（LAW-1）只禁 hud ↔ world 互引，hud 内部引用合法，`src/architecture` 套件 21 tests 全绿（R2 实跑）。R2 合同已明确授权该文件，故本轮不动。若父会话偏好「顶栏不依赖面板模块」，可把该常量下沉到 `src/hud/` 下更中立的模块（一处移动 + 一处 import 改写），但那会新增一次 diff，本轮按最小变更未做。
4. **未做跨副本过滤** —— 顶栏显示的是**全局**进行中的角色任务（与看板一致，看板也是全局分栏）；若将来产品要求「只显示当前副本的任务」，需另加实例过滤（属新口径，非本单）。
5. **`main-screen-controls.ts:16` 的既有 `import/order` eslint error（R1 即存在，非本轮引入）** —— 见 §6.2 命令 #8。本轮**未跑 eslint**（R2 合同命令清单未含 eslint，且源码零改动 ⇒ lint 结果与 R1 相同）；建议父会话若要求 lint 全绿，**另开一单**修，不在本单混入无关行。

## 6. R1 留档（历史事实）

### 6.1 R1 的 §0 初值（**历史 · 已作废**）

R1 报告原文写的是「一次通过=是（自报初值）/ 返修轮数=0（自报初值）/ 越界次数=0（自报初值）」。这三个自报初值**被父门禁 G2 判定推翻**：G2 以 `write_scope_violation` 拒绝，实际为一次通过=否、返修=1、越界=1（见 §0、§0.1）。此处保留原文仅为留痕，不作数。

### 6.2 R1 的实施与命令（历史，R2 已复跑主要项）

- R1 改动清单（commit `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb` —— **历史提交，非本轮 commit**）：
  - `M src/hud/panels/task-board-catalog.ts` ← **R1 越界文件**（R1 合同未授权；R2 已授权）
  - `M src/hud/screens/main-screen-controls.ts`
  - `M src/hud/screens/main-screen-view.ts`
  - `M src/hud/screens/main-screen.ts`
  - `A src/hud/__tests__/current-task-projection.test.ts`
  - `A reports/weak-model/task-236-implementation.md`
- R1 跑过的命令与结果（历史记录；R2 已复跑 §2 的 7 条并全部复现）：

| # | 命令 | R1 结果（历史） |
|---|---|---|
| 1 | 4 个 suite（合同点名 3 个 + 新增） | 4 suites / 86 tests / 0 failed |
| 2 | `npx jest --runInBand src/hud/__tests__/`（HUD 全目录） | 76 suites / 1460 tests / 0 failed |
| 3 | `npx jest --runInBand src/architecture` | 3 suites / 21 tests / 0 failed |
| 4-6 | `npm run typecheck` / `:app` / `:tests` | exit 0 / 0 / 0 |
| 7 | `git diff --check` | exit 0 |
| 8 | `npx eslint --max-warnings 0 <4 个改动的源文件>` | 0 error 由本单引入；`main-screen-controls.ts:16` 报 1 个 `import/order` error —— **改动前 HEAD 同文件同位置同样报错**（已单独取出 HEAD 版本复核），属既有遗留 |
| 9 | `npx eslint <新增测试文件>` | 该路径命中 eslint ignore 规则（既有约定），无告警 |

- R1 变异校验（历史）：把两个调用点临时改回旧口径后重跑新增 suite ⇒ **5 failed / 17 passed**，变红的正是「初始渲染」「world-sync 两条」「接线断言」「owner 场景 DOM 级」⇒ 新测试确实能抓住「顶栏读 missions / 只修一处」两类回归。（临时改动已还原。）

### 6.3 worker commit 字段

| 轮次 | commit |
|---|---|
| R1 | `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb`（**历史提交**，代码轮） |
| R1 | `b5cf41a1310a3d04e4dd334b0cbe0f943af167e8`（**历史提交**，R1 报告轮；R2 的基线） |
| **R2** | **由结果信封确认** —— 本轮 worker **不猜**自己的最终 commit id；交付后以结果信封记录的 commit 为准。按本轮实际改动范围，R2 的代码 diff 为空，仅含本报告文件。 |

## 7. R2 契约遵守自查

| R2 条款 | 遵守情况 |
|---|---|
| 新 worktree 基线 = R1 head `b5cf41a1310a3d04e4dd334b0cbe0f943af167e8` | ✅ 当前 HEAD 正是该 commit，分支 `autopilot/task-236-current-task-projection-r2` |
| 允许改 `src/hud/panels/task-board-catalog.ts` | ✅ 本轮**未改**该文件（源码零改动）；保留 R1 改动不动 |
| 禁止 push / PR / merge | ✅ 未执行任何 push / PR / merge / rebase / amend |
| 禁止写主检出 | ✅ 所有命令在 R2 worktree 内执行 |
| 禁止改状态机 / 结果信封数据源 | ✅ 未改 `packages/task-engine/`；看板仍以 `TaskResultEnvelope` 为唯一事实源 |
| 行为正确则不制造额外 diff | ✅ `src/` 零改动，本轮唯一 diff = 本报告 |
| 指标如实记一次通过=否 / 返修=1 / 越界=1 | ✅ 见 §0、§0.1（并作废 R1 的不实初值，见 §6.1） |
| 报告补上一轮 task id / G2 failureCode / 越界文件 / 本轮被授权原因 | ✅ 上一轮 task id = `task_1796493571707_13`；failureCode = `write_scope_violation`；越界文件 = `src/hud/panels/task-board-catalog.ts`；被授权原因见 §0.2（父副驾修正首轮遗漏的写范围） |
| worker commit 字段不猜本轮 commit | ✅ 见 §6.3 |

## 8. 父会话最终复核

- R2 任务 `task_1796494139482_16` completed，G2 passed，R2 越界 0；R2 结果信封 commit=`743e53c6938549804e23d534adb260668a24f3f9`。
- 父会话相关回归：7 suites / 107 passed / 0 failed；三向 typecheck 均 exit 0。
- 父会话全量 Jest：447 suites，6956 passed / 6 skipped / 0 failed（6962 total）。
- G5：`reports/ui-ab/2026-12-06/task-236/verdict.md` 与 `ab-rts.png` 已留档；父会话实际读图，B 胜出。
