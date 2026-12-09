# steer · S1 实现报告 · 所有任务记下 worker 会话 id 并落库（mission_1796770596115_10 · task_1796799678834_19）

## 开工现场

- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796799678834_19/worktree`
- `git rev-parse --abbrev-ref HEAD`：`autopilot/mission-steer-s1`
- 基线：`git rev-parse --short origin/master` = `a465a4b6`，与开工 HEAD 一致，无漂移。
- 模型标识（运行时上下文 Current model identity）：`newapi/qwen4-35b-a3b`
- `node -v`（`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置）：`v23.11.1`
- 报告时间：2026-12-09T07:10:23Z（`date -u`）

## 做了什么

### 第 1 步：DAO / StratixDatabase 补丁

`git apply --check steer-s1-dao-db.patch` **一次通过**，随即 `git apply` 成功。落地内容（grep -n 核对）：

- `src/app/services/persistence/task-record-dao.ts`：`PersistedTaskRecord.sessionId?: string | null`（:149）；`CHARACTER_TASKS_DDL` 末尾 `session_id TEXT`（:198）；新增 `ensureSessionIdColumn`（:346–352，`ALTER TABLE … ADD COLUMN session_id TEXT` :351）并在 `ensureCharacterTasksTable` 末尾调用（:418）；`upsertTask` 列清单/占位符/参数各加一个（:443、:480），冲突更新 `session_id = COALESCE(excluded.session_id, …)`（:460）；八个读口 SELECT 加 `session_id`（:491、:507、:563、:623、:692、:716、:797、:832）；`toPersistedTaskRecord` 带 `sessionId`（:675–676）。
- `src/stratix-database/StratixDatabase.ts`：`migrateTasks` 建表 DDL 加 `session_id TEXT`（:399，带注释 :398）；`migrateTaskExecutionColumns` 加 `ALTER TABLE character_tasks ADD COLUMN session_id TEXT`（:348，列存在性守卫 :347）。

### 第 2 步：task-service.ts 八处（(a)–(h)）

**未逐字手改**，而是应用了 dispatch-specs 里随附的 `steer-s1-task-service.patch`（`--check` 一次通过）。该补丁内容与合同 (a)–(h) 逐条一致，另含文件头一行版本注记（见「偏差」第 1 条）。落地锚点（grep -n）：

- (a) 值导入 `isCustomAgentKind`：`src/app/services/task-service.ts:199`
- (b) `TaskPersistRecord.sessionId?: string | null`（含注释）：:321–325
- (c) `taskSessionIds` 台账 :2106、`withTaskSessionId` :2109–2110、`persist` 内改调 `deps.persistTask(withTaskSessionId(record))` :2116
- (d) `noteTaskSessionId` :2134–2137、`rememberTaskSessionId` :2144–2151（同 id 不重复落快照 :2147）
- (e) `settle` 首行 `taskSessionIds.delete(record.id)` :2629–2630
- (f) `case 'task.cancelled'` 台账清掉 :2739
- (g) `runTaskInner`：注释两行 :3026–3027；`session` 分支去 `if (planFirst)` 并 `rememberTaskSessionId` :3108–3112；`done` 分支 `event.sessionId !== null` 判定 :3115–3119
- (h) `runContinuationInner`：首轮 sessionId 进台账 :3230–3231；续段 `done` 分支首行 remember :3283；续段 `session` 事件分支 remember + continue :3310–3313

### 第 3 步：测试

- 新文件 `src/app/__tests__/persistence/task-session-id-column.test.ts`：从 dispatch-specs 原样 `cp`，未改动。
- `src/app/__tests__/task-service.test.ts`：`git apply --check steer-s1-task-service-test.patch` 一次通过并应用（文件头说明、两处落库序列变四段、末尾新增五用例组；首轮 `spawn` 的 `sessionId: null` 断言未动）。

## 验收（钉 Node 23.11.1，全部前台等完）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm run typecheck` | 0 | 零错 |
| `npm run typecheck:app` | 0 | 零错 |
| `npm run typecheck:tests` | 0 | 零错 |
| `npx eslint --max-warnings 0`（合同点名的三个源文件） | 0 | 零告警 |
| `npx jest …task-service.test.ts …persistence …stratix-database …mcp/__tests__/task.test.ts …src/architecture --runInBand` | 0 | **58 套件全过、628 条全过** |
| `git diff --check` | 0 | 无输出 |

合同点名数字核对：`task-service.test.ts` **123 条全过**、`task-session-id-column.test.ts` **6 条全过**（两套件单跑合计 129，与 123+6 吻合）。父会话在导出树上的 58/59 里的唯一红（`repo-ignore-rules.test.ts`）在本 worktree 里也是绿的（本轮 58 套全过、零红）。

### 变异抽检（合同未要求，按 worker 技能补做）

- 变异：`task-record-dao.ts:460` 的 `session_id = COALESCE(excluded.session_id, …)` 改为直接覆盖 `session_id = excluded.session_id`（perl 精确替换，`diff -q` 确认改上，改动行打印核对）。
- 结果：`task-session-id-column.test.ts` **1 failed / 5 passed**，红的正是「后续快照不带 sessionId ⇒ 已落库的值不被抹掉」——用例咬住了 COALESCE 语义。
- 恢复：`cp` 回备份 + `cmp` 逐字节一致；`git status --short` 只剩写范围内 5 个文件。

## 提交

单 commit，message：`feat(task): 所有任务都记下 worker 会话 id 并落库 —— character_tasks.session_id 列，两份 DDL 同步，自定义 agent 不记（mission_1796770596115_10 · S1）`（见下方提交记录）。提交后 `git diff --check origin/master..HEAD` 无输出、退出码 0；`git status --short` 为空。

## 偏差 / 拿不准的

1. **第 2 步用补丁而非逐字手改**：合同写「八处手改」，但 dispatch-specs 目录里除点名的两个补丁外还有 `steer-s1-task-service.patch`，内容与合同 (a)–(h) 的代码逐字一致（我逐段对过），另多一行 `task-service.ts` 文件头的 mission 版本注记（:176，属写范围内文件的注释，不越界）。为免手抄漂移选择 `git apply`，锚点行号已全部 grep -n 核对并写进上文。请父会话复核此做法。
2. **ESLint 命令范围**：我多跑了一次把两个测试文件也传进去的版本，报 `File ignored because of a matching ignore pattern` warning（测试文件在 ESLint ignore 清单里，显式传参才会报），非代码问题；合同原样的三文件命令退出码 0。
3. 无其它拿不准的地方。改动全部落在写范围六个文件内；未碰 `src/core/`、`packages/`（typecheck 脚本自写的 `packages/task-engine/dist` 构建清单是 gitignored 产物，不在 `git status` 里）、未动 DAO 两处 CHECK 重建迁移、未动 `TARGET_SCHEMA_VERSION`、未改 core `CharacterTask`、未加 MCP 工具。
