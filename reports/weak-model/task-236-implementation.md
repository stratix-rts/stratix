# task_236 —— 顶栏当前任务与任务看板进行中同源（实施记录）

- 角色：拾薪（弱模型工程托底验证）。基线：`origin/master` = `2d82b060`（本 worktree 起点提交）。
- 分支：`autopilot/task-236-current-task-projection`（本 worktree 内）；**未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**。
- 契约：task_236「顶栏当前任务与任务看板进行中同源」。开工前已读 `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md`。

## 0. 轮次与验收状态（如实记录）

| 项 | 值 |
|---|---|
| 模型（会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报「You are powered by the model MiniMax-M3.1-Flash」；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） |
| 是否一次通过 | **是**（自报初值；一次通过由父会话判） |
| 返修轮数 | **0**（自报初值，以父会话 G2 判定为准） |
| 越界次数 | **0**（自报初值；**以 G2 判定为准**） |
| 人工介入 | **0** |
| 起止时间 | 2026-12-06 01:59 → 02:06（Asia/Shanghai；起点取会话开始，终点取交付前 `date`） |
| worker commit | `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb` |

- 未跑全量 Jest（按性能纪律与合同范围：只跑合同点名的 3 个 suite + 新增 suite + HUD 全目录 + 架构套件）；**全量 Jest 与界面 A/B 由父会话补判**。
- 未启停任何 Gateway / Electron / 真实服务；未发信号给既有进程。
- 未改 LRA 文件、未改 package 锁文件、未提交构建产物（`packages/task-engine/dist` 未进 git status）。
- 未做视觉改动（无 CSS / 布局改动），未新增第二份本地缓存，未改任务状态机，未改看板结果信封数据源，**未改 `@stratix/task-engine`**。

## 1. 读源码后确认的事实（与合同「已定位事实」一致）

| 事实 | 证据（改动前） |
|---|---|
| 顶栏「当前任务」原先吃 `MissionView[]` | `src/hud/screens/main-screen-view.ts:26`（旧签名 `currentTaskLine(missions: readonly MissionView[])`，按 `phase` 过滤 done/cancelled，取 `createdAt` 最大的一条的 `title`） |
| 初始渲染调用点 | `src/hud/screens/main-screen.ts:281` `currentTaskLine(adapter.latest?.missions ?? [])` |
| world-sync 订阅调用点 | `src/hud/screens/main-screen-controls.ts:365` `currentTaskLine(state.missions)` |
| 看板「进行中」列的口径 | `src/hud/panels/task-board-catalog.ts:78`（旧）`taskBoardColumn()`：`running` 与 `awaiting_approval` → `running` 列，`queued` → `queued` 列 |
| 角色任务真源 | `WorldState.tasks?: CharacterTask[]`（`src/core/types.ts:1458`；`CharacterTask` 定义在 `packages/task-engine/src/types.ts:81`，含 `prompt` / `status` / `createdAt` / `startedAt`） |
| `isActiveTaskStatus` 不能直接用 | `packages/task-engine/src/task-machine.ts:33` = `!isTerminalTaskStatus()` ⇒ 把 `queued` 也算 active；本单「进行中」必须排除 `queued`，故**没有**复用它，也**没有**改它 |

## 2. 改了什么（最小变更）

| 文件 | 改动 | 证据（改动后） |
|---|---|---|
| `src/hud/panels/task-board-catalog.ts` | 新增 `ONGOING_TASK_STATUSES = ['running', 'awaiting_approval']`（「进行中」唯一一份定义）；`taskBoardColumn()` 改为按该常量判列（**语义逐条不变**，只是把「进行中」的定义收敛到一处，避免看板与顶栏再次漂移） | `:23` 常量；`:87-96` `taskBoardColumn()` |
| `src/hud/screens/main-screen-view.ts` | `currentTaskLine` 入参改为 `readonly CharacterTask[] \| undefined`：先按 `ONGOING_TASK_STATUSES` 过滤，再确定性选一条，标题取真实 `prompt`（空白时退回 `task.id`，不虚构摘要） | `:34` `currentTaskLine()`；`:44` `pickOngoing()`；`:53` `startedAtOf()`；`:57` `isMoreRecent()` |
| `src/hud/screens/main-screen.ts` | 初始渲染改读 `adapter.latest?.tasks ?? []` | `:283` |
| `src/hud/screens/main-screen-controls.ts` | world-sync 订阅改读 `state.tasks` | `:367` |
| `src/hud/__tests__/current-task-projection.test.ts`（新增） | 22 条回归测试：纯函数口径 11 条、与看板同源 4 条、主屏接线 6 条、owner 场景 DOM 级 2 条（其中 owner 场景 1 条与看板组件同屏断言） | 见 §4 命令 #1 |

### 2.1 「进行中」的判定与确定性选择（口径说明）

- **集合**：`running` + `awaiting_approval`（= `ONGOING_TASK_STATUSES`）。`queued` 归「待完成」，`completed` / `failed` / `cancelled` 为终态，一律不显示。空态文案沿用既有「暂无进行中的任务」。
- **多条进行中时的选择（稳定 tie-break，实现说明）**：① `startedAt` 较大者优先（`startedAt` 为 `null` 视为最旧 = `-1`，不压过已启动的任务）；② `startedAt` 相同则 `createdAt` 较大者优先；③ 两者都相同则 **`id` 字典序升序（小 id 胜）**。三条合起来是全序 ⇒ 结果与入参顺序无关（测试用 `[...tasks].reverse()` 验证过）。
- **标题**：真实 `CharacterTask.prompt`（`trim()` 后）；`prompt` 为空白时退回 `task.id`，**不编摘要**。视觉截断仍由既有 `.truncate` class 负责，未改 CSS。

### 2.2 未改动（有意）

- `@stratix/task-engine`（`isActiveTaskStatus` / 状态机）—— 本单不需要改，未动。
- `src/hud/panels/task-board.ts`（看板组件）与结果信封数据源 —— 未动。
- `src/hud/screens/main-screen-layout.ts`（顶栏布局）—— 未动，无视觉改动。
- **态势胶囊「任务」计数**（`main-screen-controls.ts:43` `mission-count`）与**态势徽标「活跃任务」**（`:355-360`）仍按 `state.missions` 计数 —— 那是「战场编组任务数」的另一个元素，**不在本单「当前任务」口径内**；按最小变更未动。若父会话要一并收敛为角色任务口径，请另开一单（会影响既有断言）。
- 状态机、信封读取口、任何本地缓存 —— 未动。

## 3. 真实跑过的命令与原始结果

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest --runInBand src/hud/__tests__/main-screen.test.ts src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/current-task-projection.test.ts` | **4 suites / 86 tests / 0 failed**（合同点名的 3 个 suite + 新增 suite） |
| 2 | `npx jest --runInBand src/hud/__tests__/` | **76 suites / 1460 tests / 0 failed**（HUD 全目录回归） |
| 3 | `npx jest --runInBand src/architecture` | **3 suites / 21 tests / 0 failed**（LAW-1：hud ↔ world 不互引 —— 本单只加 hud 内部 `screens → panels` 引用） |
| 4 | `npm run typecheck` | **exit 0** |
| 5 | `npm run typecheck:app` | **exit 0** |
| 6 | `npm run typecheck:tests` | **exit 0** |
| 7 | `git diff --check`（工作区与 `--cached` 各一次） | **exit 0**（无空白错误） |
| 8 | `npx eslint --max-warnings 0 <4 个改动的源文件>` | **0 error 由本单引入**；`main-screen-controls.ts:16` 报 1 个 `import/order` error —— **改动前 HEAD 同文件同位置同样报错**（已把 HEAD 版本单独取出跑 eslint 复核），属既有遗留，按最小变更**未顺手改**（会在 diff 里混入无关行） |
| 9 | `npx eslint <新增测试文件>` | 该路径命中 eslint ignore 规则（既有约定），无告警 |

**未跑**：全量 Jest（父会话补判）、Playwright e2e（`tests/e2e/type-scale.spec.ts` 只量顶栏字号，不看文案，本单未改布局）。

### 3.1 变异校验（证明新测试不是空跑）

把两个调用点临时改回旧口径（`currentTaskLine(state.missions)` / `currentTaskLine(adapter.latest?.missions ?? [])`，仅本单临时改动，已还原且 `git diff` 复核在位）后重跑新增 suite：

**5 failed / 17 passed** —— 变红的正是要红的：`初始渲染`、`world-sync: 任务转 running 后顶栏更新`、`world-sync: 多条进行中`、`接线: 两条路径都只喂角色任务投影`、`owner 场景 DOM 级`。
⇒ 新测试确实能抓住「顶栏读 missions / 只修一处」这两类回归。

（另：旧实现的 `currentTaskLine` 语义本身已改，故「纯函数口径」11 条属于新口径的锚点，不参与变异对比。）

## 4. 新增回归测试的覆盖对照（合同第 4 条）

| 合同要求 | 覆盖用例（`src/hud/__tests__/current-task-projection.test.ts`） |
|---|---|
| owner 场景：`missions=[]` 且角色任务/结果信封有一条 running ⇒ 看板 running count=1、顶栏非空态、显示同一 prompt | `:264`（纯投影 + 看板列断言）、`:404`（DOM 级：真挂 `<strat-task-board>`，`panel.model.columns.running.count === 1` 且顶栏文案相同） |
| queued 不得显示进行中 | `:190`、`:277`、`:421`（顶栏空态 + 看板 `queued.count=1` / `running.count=0`） |
| awaiting_approval 算进行中 | `:185`、`:288` |
| 终态（completed/failed/cancelled）不得显示 | `:195`、`:298` |
| 多任务选择（确定性） | `:217`（startedAt 优先）、`:225`（createdAt 次之）、`:233`（id tie-break，且与入参顺序无关）、`:242`（startedAt 缺省）、`:250`（终态不参与竞争）、`:343`（DOM 级与纯函数一致） |
| world-sync 更新 | `:325`（running → 显示；转 completed → 回空态）、`:343` |
| 初始渲染与订阅**两处**都换（不许只修一处） | `:315`（初始渲染）、`:325`（订阅）、`:368`（接线断言：把 `currentTaskLine` 包 spy，核对挂载时与 world-sync 后**两次**调用的入参都只有 `status`/`prompt` 字段、**没有** `phase`/`title` ⇒ 绝不可能是 missions） |

## 5. 已知限制与给父会话的建议

1. **界面 A/B 同数据截图与 25 镜头评审未做** —— 合同明确由父会话执行，worker 不伪称完成。本单**无 CSS / 布局改动**，但顶栏文案来源变了（从编组任务标题变成角色任务 prompt），A/B 时请重点看：① 无进行中任务时的「暂无进行中的任务」空态；② 有任务时显示的是角色任务 prompt（可能较长，靠既有 `.truncate` 截断）；③ 与左栏任务看板「进行中」列是否逐条对得上。
2. **态势胶囊的「任务」计数与态势徽标的「活跃任务」仍是 missions 口径**（见 §2.2）—— 界面上会同时出现「任务数（编组）」与「当前任务（角色）」两套计数，是否收敛请父会话裁决（本单未擅自扩大范围）。
3. **`ONGOING_TASK_STATUSES` 放在 `task-board-catalog.ts`** —— 顶栏（`screens/`）现在 import 面板（`panels/`）的一个常量。架构法（LAW-1）只禁 hud ↔ world 互引，hud 内部引用合法，`src/architecture` 套件 21 tests 全绿。若父会话偏好「顶栏不依赖面板模块」，可把该常量下沉到 `src/hud/` 下更中立的模块（一处移动 + 一处 import 改写），但本单按最小变更未做。
4. **`main-screen-controls.ts:16` 的既有 `import/order` eslint error**（HEAD 即存在）未修 —— 见 §3 命令 #8。若父会话要求 lint 全绿，本单**建议不在本单修**（无关行），可另开一单。
5. **未做跨副本过滤** —— 顶栏显示的是**全局**进行中的角色任务（与看板一致，看板也是全局分栏）；若将来产品要求「只显示当前副本的任务」，需要另加实例过滤（属新口径，非本单）。

## 6. 改动清单（commit 内容）

worker commit `bd12c8f930ac2b71ef30fe3115da1f4d97e6f6bb`：

- `M src/hud/panels/task-board-catalog.ts`
- `M src/hud/screens/main-screen-controls.ts`
- `M src/hud/screens/main-screen-view.ts`
- `M src/hud/screens/main-screen.ts`
- `A src/hud/__tests__/current-task-projection.test.ts`
- `A reports/weak-model/task-236-implementation.md`（本文件，随第二个 commit 落库）
