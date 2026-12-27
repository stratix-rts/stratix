# mission_1796649463041_3 K1 执行报告 —— 任务看板「待办（编组任务）」区视图模型（纯逻辑）

**任务**：P0 —— 任务看板看不见待办：增加「待办（编组任务）」区，按优先级列出 pending / draft 编组任务。
本单是 **K1（纯逻辑，不碰 DOM）**：视图模型 + 类型 + 用例；画到看板上是 K2，没提前做。

## 执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（openclaw 通道 worker） |
| 模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796671558884_4/worktree` |
| 分支 | `autopilot/mission-board-backlog-k1-catalog` |
| 基线核对 | 派单写「基线 = master」。开工时 HEAD `91d6e94d` = `origin/master` `91d6e94d`（merge-base 同）⇒ 相对 origin/master **零漂移**。主检出的本地 `master` 引用停在 `c2ae86bd`（落后 origin/master；主检出 HEAD 游离在 `91d6e94d`），不是本分支的起点。未 rebase、未改基线。写报告前复核（19:42:28Z）：origin/master 仍 `91d6e94d`，领先 0 个提交 |
| 运行时 | `.mise.toml` / `.nvmrc` 钉 node `23.11.1`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；实跑 `node -v` = v23.11.1、`npm -v` = 10.9.2（默认 node 是 v24.22.1，没用它）。没用 `mise exec --` |
| 子进程版本取证 | `NODE_OPTIONS="-r /tmp/k1_probe.cjs"` 包住同一批命令另跑一轮：**28 个 node 进程全部自报 v23.11.1**，execPath 均为 `…/mise/installs/node/23.11.1/bin/node`（含 npx → jest、npm run → tsc）。探针与日志都在 `/tmp`，不在 worktree |
| 开工时间（UTC） | `2026-12-07T19:26:06Z` |
| 末次验收起止（UTC） | `2026-12-07T19:40:01Z` → `2026-12-07T19:40:43Z`（最后一次代码改动之后，按派单顺序） |
| 报告取时（UTC） | `2026-12-07T19:42:28Z` |
| 轮数 | 首轮；质量返修轮数 **0** |
| 一次通过率 | **待父会话复核** |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有写范围内 2 个源码/测试文件 + 本报告） |
| 既有断言改动 | **0 条**（既有测试文件一字未改） |
| 人工介入次数 | **0** |

时间线（全部取自 `date -u`）：开工 19:26:06Z → 改动前基线 19:28:01Z–19:28:45Z → 变异批 19:37:14Z–19:38:44Z → 存活变异复跑 19:39:26Z–19:39:29Z → 末次验收 19:40:01Z–19:40:43Z → 探针轮 19:41:02Z–19:41:43Z。

---

## 一、改了什么

### `src/hud/panels/task-board-catalog.ts`（追加；`git diff --numstat` = +166 / −1）

- 第 10–22 行：既有的一行 `import { deriveGoalTitle, GOAL_TITLE_MAX } from '@stratix-rts/task-engine';` 扩成多行，**原有两个名字原样保留**，追加 `compareMissionReadiness`、`DEFAULT_MISSION_WIP_LIMIT`、`missionPriorityOf`、`resolveMissionDependencies`、`scopeOf`、`shortMissionId`、`type MissionDependencyStatus`、`type MissionPriority`、`type MissionView`（那 1 行删除就是它，见「偏差」1）。
- 其余全是文件尾追加（第 323–473 行）：
  - `MISSION_BACKLOG_COLLAPSE_AT = 10`（:323）、`MissionBacklogPhase`（:325）、`MissionBacklogRow`（:327）、`MissionBacklogModel`（:346），字段与合同逐条对齐。
  - `resolveMissionBacklog`（:398）：作用域 = `scopeOf(mission.instanceId) === scopeOf(state.activeInstanceId)`（缺省都算默认副本）；行 = pending / draft，`.sort(compareMissionReadiness)`；`blockedBy` = `resolveMissionDependencies(mission, scoped)` 里未满足的，draft 照算；`inProgress` = confirmed + running；`atWipLimit = inProgress >= limit`；在制已满时 rows 照给全。
  - `missionBacklogSignature`（:447）：当前副本里 pending / draft / confirmed / running 的编组任务，每条 `id:phase:priority:未满足依赖id:unitIds.length:title:createdAt`，加 `activeInstanceId:…`、`limit:…`；brief 不进签名。
  - 没导出的内部件：`isBacklogMission`（类型守卫，:369）、`isInProgressMission`（:374）、`isBacklogRelevantMission`（:379）、`missionBacklogScope`（:391）。
- 既有导出一个没动、一个没少；`task-board.ts` 没碰。

### `src/hud/__tests__/task-board-catalog-backlog.test.ts`（新，521 行，`@jest-environment node`）

夹具全部经 `@stratix-rts/task-engine` 的 `createMission` / `applyMissionAction` 产出（pending → confirmed → running → done 走状态机，不手写违反状态机的对象）；只有「降级数据」用例用 `as unknown as WorldState` 表达运行时的脏形状（那正是被测的东西）。

## 二、用例清单（33 个 test 块，`test.each` ×4 ⇒ 36 条，全过）

**resolveMissionBacklog**

| 行 | 用例 |
|---|---|
| 118 | `state` 为 null ⇒ 空模型：无行、计数全 0、在制 0、不折叠；limit 取入参（缺省 = DEFAULT_MISSION_WIP_LIMIT） |
| 123 | `missions` 缺失 / null / 非数组对象 / 字符串（降级数据）⇒ 空模型、不抛（×4） |
| 136 | `missions` 数组里混进空项 ⇒ 跳过空项、不抛 |
| 144 | done / cancelled / confirmed / running 不进行列，pending 与 draft 进行列；各计数正确；快照原顺序不动 |
| 170 | 行的形状：pending 行（显式 P0、两个单位）与 draft 行（短 id `mission_3`、没单位、缺省 P2） |
| 205 | 排序：P2（早）排在 P1（晚）后面，P1 排在 P0（最晚）后面 |
| 213 | 同优先级按创建时间升序；创建时间也相同按 id 升序 |
| 222 | draft 与 pending 同一张表排，不分区；没写优先级当 P2 |
| 230 | 逐项等于 `compareMissionReadiness`（P0–P3 全覆盖） |
| 246 | 别的副本的 pending 不进行列、running 不计入在制；instanceId 缺省 ≠ 当前副本 |
| 261 | `activeInstanceId` 缺省 / null ⇒ 按默认副本算（与 `buildMissionQueue` 对照） |
| 282 | A 依赖 B（B pending）⇒ A.blocked，`blockedBy` 恰好是 B 且 `satisfied === false`；B 不被阻断 |
| 299 | B 完成后（done）⇒ A 不再被阻断，B 离开待办，签名跟着变 |
| 310 | draft 的单子也照算阻断 |
| 322 | `blockedBy` 只留未满足的：done / cancelled 算满足；在制中的依赖算未满足 |
| 334 | 依赖找不到 ⇒ 沿用引擎口径视为满足 |
| 345 | 在制已满（2 running、limit 2）⇒ `atWipLimit`，rows 仍然给全（对照：同一份状态 `buildMissionQueue(...).ready` 为空） |
| 366 | confirmed + running 都算在制；恰好等于上限即已满；未到上限 false；limit 取入参 |
| 382 | 折叠阈值常量是 10：10 条 ⇒ 不折叠；11 条 ⇒ collapsed |
| 391 | 折叠只数待办：在制与终态不占名额，draft 也占名额 |

**missionBacklogSignature**

| 行 | 用例 |
|---|---|
| 411 | null ⇒ 空串 |
| 415 | 同输入 ⇒ 同输出 |
| 420 | 无关变化签名不变：改一条 done 的 brief、增删 done / cancelled |
| 437 | brief 全文不进签名：pending 的 brief 变了签名不变 |
| 444 | pending 的优先级变了 ⇒ 签名变 |
| 450 | `activeInstanceId` 变了 ⇒ 签名变（作用域里一条待办都没有也要变）；null 与缺省同义 |
| 461 | limit 变了 ⇒ 签名变；不传 limit 与传默认上限等价 |
| 467 | 相位变化 ⇒ 签名变（pending→confirmed、running→done、draft→pending） |
| 476 | 依赖满足情况翻转 ⇒ 签名变；挡路的换了一条 ⇒ 签名变；已满足的依赖换一条 ⇒ 不变 |
| 493 | 单位数变了 ⇒ 签名变 |
| 498 | 标题、创建时间变了 ⇒ 签名变 |
| 504 | 快照里数组先后变了 ⇒ 签名不变 |
| 512 | 只看当前副本：别的副本怎么变，签名都不变 |

## 三、验收命令真实输出（末次，19:40:01Z–19:40:43Z；最后一次代码改动之后）

| # | 命令 | 退出码 | 输出摘要 |
|---|---|---|---|
| 1 | `npx jest src/hud/__tests__/task-board-catalog-backlog.test.ts src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/architecture --runInBand` | 0 | `Test Suites: 6 passed, 6 total` / `Tests: 86 passed, 86 total` / `Time: 7.47 s`；六套全 PASS（backlog、task-board、task-board-real-data、architecture-laws、task-engine-boundary、lint-waivers） |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 / 0 / 0 | 三段各 exit 0；`error TS` 命中 0 / 0 / 0 |
| 3 | `npx eslint --max-warnings 0 src/hud/panels/task-board-catalog.ts` | 0 | 输出 0 字节 |
| 4 | `git diff --check` | 0 | 无输出 |

改动前基线（19:28:01Z–19:28:45Z，同一批命令，jest 少跑还没建的新文件）：`5 passed / 50 passed`、typecheck 三段 0、eslint 0、`git diff --check` 0 —— 全绿，之后的红才归得清因。

**施工中红过的验收命令：无。** 新测试文件首跑 36 passed；唯一一次改用例是变异抽检发现没咬住（见下），改完仍 36 passed，随后整轮重跑。

## 四、变异抽检（写报告之前做；脚本 / 日志在 `/tmp/k1_mutation.*`，改坏 → 跑新测试文件 → 还原 → `cmp` 确认）

29 处变异，逐条单独跑（stderr 已并入，开跑前用已知会被杀的 M01 校准过脚本）：

- **杀死 28 / 存活 1**（首轮，19:37:14Z–19:38:44Z）。无「编译失败」类，无没改上的。
- 存活的 M07：签名里去掉 `activeInstanceId` 分量。原因在用例：原用例切 `activeInstanceId` 的同时把进作用域的编组任务也换了，条目本来就变，显式分量删了也看不出来。**改用例不改实现**：补「作用域里一条待办都没有」的空态断言（:450）。复跑（19:39:26Z–19:39:29Z）：`Tests: 1 failed, 35 passed` ⇒ 已杀死。
- 合计 **29 / 29 杀死，存活 0**。还原后 `cmp` 一致；变异没留在 worktree。

覆盖到的点：在制 `>=` 与 `>`、折叠 `>` 与 `>=`、作用域过滤、活动副本缺省、行排序、`blockedBy` 过滤、签名的 `activeInstanceId` / `limit` / 标题 / 创建时间 / 单位数 / 在制相位 / 取消态 / 依赖分量 / 规范排序 / null、`draft`、`pendingCount`、`draftCount`、`blockedCount`、`total`、在制只算 running、`shortId`、优先级、行相位、`unitCount`、空项守卫、数组守卫。

## 五、偏差与自裁（留给父会话裁决）

1. **「只追加、其余一个字符都不要动」 vs 要从 `@stratix-rts/task-engine` 拿新符号。** 做法：把第 10 行那条 import 扩成多行（+9 个名字，原 2 个名字不动）。理由：同一模块再写第二条 import 会被 `import/no-duplicates`（`plugin:import/recommended`，`--max-warnings 0`）判红；绕道 `../../core/mission/*` 转发模块会改掉派单点名的「HUD 复用 task-engine 纯函数」口径，而且 `scopeOf`、`MissionDependencyStatus`、`MissionPriority` 那边没有。除这一行外文件原有字符逐字未动。
2. **条款 6 要把 `limit` 纳入签名，但合同声明的 `missionBacklogSignature(state)` 没有 limit 入参。** 做法：加可选第二参 `limit: number = DEFAULT_MISSION_WIP_LIMIT`。只传 `state` 的调用形态不变，签名仍向后兼容。
3. **条款 6 的字段清单没有 `title` / `createdAt`。** 做法：在清单字段之后追加这两个（放条目末位）。理由：行上要画的就是标题，`renameMission` 能改 pending 编组任务的标题 —— 不进签名就是改了名不重画；创建时间决定同优先级内的先后。brief 全文按合同不进。属于超集：合同点名的三种情形全部满足。
4. **「dependsOn 满足情况」的编码。** 做法：只列**未满足**依赖的 id（= 行上 `blockedBy` 画的那几条），不是每条依赖一个 0/1。理由：已满足的依赖不出现在行上，换一条已满足的不该重画；挡路的换了一条必须重画（有用例钉住）。
5. **签名条目的顺序。** 做法：按条目排序（规范序），不照快照里 `state.missions` 的先后。理由：行的顺序由 `compareMissionReadiness` 决定，与数组先后无关；`taskBoardMetadataSignature` 用快照序是因为它的列保序，这里不成立。同一批编组任务换个先后不该重画（有用例）。
6. **`activeInstanceId` 为 null 的语义有出入。** `src/core/types.ts:1582` 的注解说 null 恒义「大厅 / 未归属」；合同条款 2 说 null 按默认副本算（与 `buildMissionQueue` 一致）。**按合同做**。`src/core/types.ts` 不在写范围，没动；这条留给父会话看要不要订正注释。
7. **补了一条合同没写的降级路径**：`missions` 是数组但混进 `null` 项 ⇒ 跳过空项、不抛（合同只写了「不是数组」）。有用例。
8. **`scopeOf` 直接用包里导出的那个**（`mission-machine.ts`，函数体与 `buildMissionQueue` 里私有的那个相同），没有再抄一遍 `instanceId ?? DEFAULT_INSTANCE_ID`。

## 六、未验证项与说明

- 没跑全量 Jest（派单说父会话负责）。只跑了派单点名的 3 个测试文件 + `src/architecture`。
- **K2 没做**：`task-board.ts` 一字未动，待办区还画不到看板上；本交付物是纯函数 + 类型，没有接线、没有界面可看。
- `@jest-environment node` 下只验了纯逻辑，没有浏览器 / 真机证据可给。
- `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md` 里没有「编组任务 / 待办 / 前置依赖 / 在制上限 / 优先级」的词条（只有副本、任务看板等），本单按代码口径做，没改文档（不在写范围）。
- `git diff --check` 不查未跟踪文件。提交前在暂存区上另跑 `git diff --cached --check`，与暂存、提交放在同一条 `&&` 链里：它非空则链在这一步停下、提交不成立（提交若成立即说明它为空）。
