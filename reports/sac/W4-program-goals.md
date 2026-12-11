# W4 · program 级 goal 编组（目标治理 v2）交付报告

> 日期：2026-12-11　分支：`sac/w4-program-goals`（不切分支不 push 不 merge）　合同：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/W4-program-goals.md`

## 结论

**完成。** program 级 goal 编组全链落地：schema v22（programs 实体 + `character_tasks.program_id` 增量列）→ core 纯状态机 `program-climb`（四动作 + 人审节点）→ 服务层 `program-service`（聚合 + 泵订阅 + attachTask 缝）→ MCP 三工具（29.97–29.99）→ SPEC v1.44 + `docs/SAC-PROGRAM-GOALS.md` → 测试四件全分支。五条门禁真实跑全绿；全量 jest **10707 通过 / 19 skip / 0 失败**（52–54s，`--maxWorkers=4`）。

## 交付了什么

### 1. schema v22（contract §1）

- `TARGET_SCHEMA_VERSION` 21 → 22（`src/stratix-database/schema-version.ts`）。
- 新实体 **programs 表**：id / goal_text / goal_version / goal_phase（CHECK 四值词表）/ max_rounds / round / score_history（JSON）/ human_review（JSON 可空）/ created_at / updated_at。DDL 同构两处：`StratixDatabase.migratePrograms` + DAO `ensureProgramsTable`（缺表老库迁移链补建，DAO 路径幂等兜底）。
- `character_tasks` 加列 `program_id TEXT`：可空、无 DEFAULT、存量行 NULL；两条补列兜底（`migrateTaskExecutionColumns` + `ensureCharacterTasksTable`）；INSERT/SELECT/upsert/COALESCE 全链同步（旧快照回写不抹归属）；`PersistedTaskRecord.programId` ↔ `CharacterTask.programId` 往返（instance-loader / task-service 同步）。
- 落库读口不抛：`parseProgramRecord` 坏形状整行判 null；score_history 读口防御性剪到 50 条。

### 2. core 纯状态机（contract §2）

`src/core/goal/program-climb.ts`：`advanceProgramRound` 四动作优先序 **converged（全叶 completed + 人审过）→ blocked-human-review（全叶 completed + 人审未过，phase 保持 climbing）→ stalled（轮次触顶 / 无叶可爬且未收敛）→ advance**；`aggregateProgramScore`（有分叶平均、夹 0–100、无信号 0 fail-closed；**分数不参与收敛判据**）；叶子判据（completed / queued-running-awaiting_approval / 其余）；终态全定义 no-op；`abortProgram`；轨迹行编解码（字段面冻结、坏行回 null）。纯函数零时钟（`updatedAt` 由服务层盖 —— E15 同一口径）；`goalPhase` 复用 `GoalPhase` 四值词表，与任务相位零交集（测试钉住）。

### 3. 服务层 + 泵（contract §4）

`src/app/services/program-service.ts`：createProgram（建档 fail-closed 文本校验）/ describeProgram（快照 + 叶子 + 轨迹尾 10 行）/ advanceProgram（人审证据装载：顶层布尔 `passed` JSON、`at` 取证据值缺省取时钟；passed=false 只如实记录）/ attachTask（store 写 programId + 落库；幂等；`program_task_conflict {attachedTo}` 一树一主）。**泵钩子**：自订阅总线 `task.completed` / `task.failed` / `task.cancelled`（叶子带 program_id 且 program 在 climbing ⇒ 自动聚合推进，与 MCP 手动口同函数，一轮只在一处记账）；泵不碰人审（blocked 轮如实落，等证据）；叶子分数只读 `readLatestGoalTrailLine`（E15 零改动）。轨迹落 `<dataDir>/program-artifacts/<programId>/program-trail.jsonl`。

### 4. MCP 三工具（contract §3）

`stratix_program_create`（29.97，写）/ `stratix_program_get`（29.98，只读）/ `stratix_program_advance`（29.99，写）；`program` 域登记（三动词全在受控表内，无新动词）；三件全开副驾白名单；新错误码 `program_not_found` / `program_not_climbing` / `program_evidence_unreadable`（envelope 目录 + union 同步，插在 goal 三码之后、`fanout_blocked` 之前 —— 与 `internal_error` 保持距离）；宿主端口 `McpHost.programService` 组合根接线（gateway 双宿主：MCP + copilot）。

### 5. 文档（contract §5）

- `docs/MCP-SPEC.md` → **v1.44**：§2.41–§2.43 三条目（排序位 / description / inputSchema / 回执 / 错误表）、目录、§3.1 写面落点表、§3.4 只读写面分界、§4.2 `program` 域登记、附录 A 三码（goal 段与 fanout_blocked 之间）、§5.5 版本行。
- `docs/SAC-PROGRAM-GOALS.md`：层级图（program→task）、人审节点、与 E15 对照表、schema 说明、测试清单。

### 6. 测试（contract §6）

| 文件 | 覆盖 |
|------|------|
| `src/core/goal/__tests__/program-climb.test.ts` | 四动作全分支 + 优先序钉子 + 聚合分 + 全输入有定义 + 轨迹编解码 + 词表零交集 |
| `src/app/__tests__/persistence/task-program-column.test.ts` | 真实 sql.js：v22 建库、两条补列兜底、DAO 往返、COALESCE 保护、programs 表往返 / CHECK 拒写 / 坏形状不外泄 / 剪枝 |
| `src/app/__tests__/program-service.test.ts` | 建档 / attach（幂等 / 冲突）/ advance / 人审证据四路 / 泵三事件 + 退订 / 终态拒绝 / E15 零改动钉子 |
| `src/stratix-gateway/mcp/__tests__/program.test.ts` | 登记契约、白名单、参数门（越界 max_rounds 拦在 schema）、码与 details 映射、回执蛇形形状 |

既有面同步（合同外必要联动，均有先例）：件数钉 46→49（registry / transport / character-edit）；schema 版本钉 21→22（17 个 persistence 测试文件）+ 尾部列序断言 `slice(-6)→slice(-7)`（task-pull-fields —— memory「列序断言清扫」验证命中）；错误码段序钉（pull-result：program 三码占 internalAt-4…-2）；清单尾钉（pull-result `slice(-8)→slice(-11)`、review-submit `length-4→length-7`）；sac-doctor 夹具改跟 `TARGET_SCHEMA_VERSION`（下波 bump 不再炸）。

## 与 SPEC 的偏差与取舍

1. **schema v21 → v22**：合同写 v21，但 v21 已被 E16（link 列）占用。按 W5 先例（合同 v20 → 实际 21）顺延到 v22，报告备案。
2. **stalled 语义扩展**：合同四动作词表只点名「轮次触顶」⇒ stalled；「无叶可爬且未收敛」（叶子全 failed/cancelled 收场）无人可推也到不了收敛 —— 如实并入 stalled（头注释写明），不新增第五个动作。
3. **aborted 的全定义 no-op**：四动作词表没有 aborted 对应项 ⇒ 终态重报时标签取最近项 stalled、**状态一个字段不动**（不撒谎；`abortProgram` 由服务面/编排侧显式调用，泵永不转 aborted）。
4. **挂叶子不占工具位**：合同工具面恰三件 ⇒ `attachTask` 是服务层缝（store + persistTask），供组合根 / 后续 CLI / 编排用；MCP 端口类型刻意不含它（types.ts 注释备案）。
5. **服务面两码不上 MCP**：`program_text_invalid`（create 的文本问题在 schema 门就被拦成 `invalid_arguments`，到不了服务）、`program_task_conflict`（attachTask 不在工具面）⇒ 附录 A 只登记三码；工具层对这两个码防御性映射 internal_error（附说明，服务契约被破坏时如实报）。
6. **泵订阅含 task.cancelled**：合同点名「结局上报」；cancelled 与 failed 同为收场事实（叶子不可能再爬）——按收场语义并入泵触发面。
7. **副驾事件包未加**：E15 有 goal 四 kind 事件；W4 合同未点名事件面 ⇒ program 聚合事实走 MCP get / 轨迹文件（已知尾巴 §B1）。

## 门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| # | 门禁 | 结果 |
|---|------|------|
| 1 | `npx tsc --noEmit` | ✅ exit 0 |
| 2 | `npx tsc --noEmit -p tsconfig.app.json` | ✅ exit 0 |
| 3 | `npx tsc --noEmit -p tsconfig.test.json` | ✅ exit 0 |
| 4 | `npx eslint --cache`（17 个改动源文件；测试文件按 ignorePatterns 纪律不列） | 首跑 6 个 import/order → `--fix` 修复 → 复跑 ✅ exit 0 |
| 5 | 定向 jest `--maxWorkers=1`（4 新套件 + goal-service 回归 + 3 件数钉）→ 全量 `npx jest --maxWorkers=4` → `git diff --check` | 定向 ✅ 126/126；全量 ✅ **10707 通过 / 19 skip / 0 失败**（~53s）；diff --check ✅ 无空白错误 |

过程记录（真实失败与修复，非一次跑绿）：
- 全量首跑 47 失败 / 21 套件 —— 全部是**版本钉与位次钉**（21→22 批量、program 三码段序、清单尾钉、sac-doctor 夹具硬编码 21、task-pull-fields 尾列序），逐类清扫后复跑绿；单一残留失败经复跑判定为 SessionRuntime 计时偶发（memory 已知，连续两次全量绿确认非回归）。
- 程序服务夹具第一版把叶子的 programId 写死，与建档时钟生成的真 id 对不上 —— 改为建档后 store.patch 挂真 id。
- 程序服务总线是进程级（mitt 全局），第一版 close 只关库不退订，上一条用例的泵处理器带着已关的库响应下一条用例的 emit —— close 改为先 stop() 再关库。
- 工具描述里的 `stratix_goal_*` 通配被 tool-contract 的悬空引用检查按字面抓走 —— 换具体工具名。
- task-program-column 坏形状用例里 `UPDATE goal_phase='completed'` 被 DDL 的 CHECK 拒写（0 行匹配不抛是另一处：先 upsert 再 UPDATE）—— CHECK 拒写改为正向断言，词表复核留给读口测。

## 已知尾巴

- **A1** `abortProgram` 已备（core + 测试）但无入口：服务面没接 CLI / 编排（合同没点名 abort 面；后续波次接）。
- **A2** 挂叶子无 CLI：attachTask 只在服务面 —— 编组目前只能经代码 / 测试组装，编排方接入是下波的事。
- **A3** live 机库（`~/.local/share/stratix`）是旧 schema：无 program_id / programs，真机冒烟需先走迁移链（存量非回归，memory 已知）。
- **A4** program 域不发副驾事件包：聚合事实的观察面是 `stratix_program_get` + 轨迹 jsonl；要进 D11 事件流需下波补 CopilotEventKind。

## 提交清单

| 提交 | 内容 |
|------|------|
| `feat(sac): schema v22 —— programs 实体 + character_tasks.program_id 增量列` | schema-version / StratixDatabase / task-record-dao / instance-loader / task-service / task-engine types + 持久化钉清扫（17 文件 21→22 + 尾列序）+ task-program-column.test.ts |
| `feat(sac): program-climb 纯状态机 + program-service —— 聚合裁决 / 人审节点 / 泵订阅 / attachTask 缝` | core/goal（program-climb + index 导出）/ program-record-dao / program-service + program-climb.test.ts + program-service.test.ts |
| `feat(sac): MCP 三工具 stratix_program_create/get/advance —— 注册 + 白名单 + 错误码 + SPEC v1.44 + SAC-PROGRAM-GOALS 文档` | tools/program / mcp types+envelope+server+copilot+context / gateway index / MCP-SPEC.md / SAC-PROGRAM-GOALS.md / program.test.ts + 件数钉与位次钉清扫 + sac-doctor 夹具 |
| `docs(sac): W4 报告` | reports/sac/W4-program-goals.md |
