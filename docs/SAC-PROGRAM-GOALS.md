# SAC-PROGRAM-GOALS：program 级 goal 编组（W4 · 目标治理 v2）

> **状态**：已实现（SAC W4）　**层级**：本文与 [E15 goal 爬山](#与-e15-task-级-goal-的关系) 平级 —— E15 管**一条任务**怎么爬山，W4 管**一族任务**朝同一个目标怎么收敛。
> **实现位置**：core 纯状态机 `src/core/goal/program-climb.ts`；服务层 `src/app/services/program-service.ts`；DAO `src/app/services/persistence/program-record-dao.ts`；MCP 三工具 `src/stratix-gateway/mcp/tools/program.ts`（Spec v1.44，§2.41–§2.43）。

---

## 1. 层级：program → task

goal 不再只挂在单条任务上。**program 是一个目标档**：goal 文本挂在它身上，一族叶子任务经 `program_id` 挂在它下面；叶子任务各干各的 SPEC 合同，program 负责回答「这一族离目标还有多远、收敛了没有」。

```
program（programs 表，schema v22 新实体）
├── goal_text        「把 W4 的目标治理 v2 落地」   ← goal 在这一层
├── goal_version     1（爬山单位 = 目标版本）
├── goal_phase       climbing / converged / stalled / aborted   ← 复用 E15 的 GoalPhase 词表
├── max_rounds / round / score_history               ← 聚合轮次与每轮聚合分
├── human_review     { passed, at? }                 ← 人审节点（§2）
│
├── task_a  program_id=…  status=completed   goal 轨迹最新分 70   ← 叶子只挂 SPEC 合同
├── task_b  program_id=…  status=running     goal 轨迹最新分 55      （E15 的 task.goal 原样保留）
└── task_c  program_id=…  status=queued      （还没跑，无分数信号）
```

- **一个叶子只归一个 program**（`program_task_conflict` 守门：一棵树只归一个 program）。
- **挂叶子的入口是服务面 `attachTask`**（服务层 / 后续 CLI），不占 MCP 工具位 —— 合同的工具面就三件（§5）。
- **聚合分**（`aggregateProgramScore`）：有分数信号的叶子取平均（四舍五入、夹 0–100），没有信号 = 0（fail-closed）。**分数不参与收敛判据** —— 收敛只看叶子相位 + 人审事实，分数只进 `score_history` 留痕。

## 2. 人审节点（human review）

机器不能替人宣布收敛。program 的收敛判据是**两个条件同时成立**：

1. **全部叶子任务 `completed`**（状态机自己能看见）；
2. **人审节点通过**（只有人能写）。

人审节点 `humanReview: { passed, at? }` 的翻转只有一个入口：`stratix_program_advance` 带 `human_review_ref` —— 一份**顶层布尔 `passed` 的 JSON**（可选 `at` 毫秒时间戳）。`passed=true` 翻节点（`at` 取证据值，缺省取时钟）；`passed=false` 只如实记录「审过但没过」（节点不动）。证据读不了或形状不对 ⇒ `program_evidence_unreadable`（`details.ref` 带回）—— 绝不猜。

**泵不碰人审**：叶子结局上报时泵自动聚合，但泵面没有证据参数 —— 全收敛而人审未过的轮，如实落 `blocked-human-review`（phase 保持 `climbing`，等人点头），不会假装收敛也不会停在原地浪费轮次。

## 3. 聚合状态机（core 纯函数，唯一裁决点）

`advanceProgramRound({ program, leafTasks })`（`src/core/goal/program-climb.ts`）—— MCP 手动口与泵的自动聚合走**同一个函数**，一轮只在一处记账。裁决优先序：

| 优先 | 条件 | 裁决 | phase |
|------|------|------|-------|
| ① | 全叶子 completed + 人审已过 | `converged` | → `converged`（终态） |
| ② | 全叶子 completed + 人审未过 | `blocked-human-review` | 保持 `climbing`（等人审，不冤枉轮次） |
| ③ | 轮次触顶（完成轮 ≥ maxRounds）**或** 无叶在爬且未收敛（有叶子 failed / cancelled 收场） | `stalled` | → `stalled`（终态，如实上报不假装收敛） |
| ④ | 其余（有叶子在爬） | `advance` | 保持 `climbing`，round + 1 |

- ② 排在 ③ 前：触顶前只差人审的 program 不落终态 —— 人审过后下一轮即收敛。
- 终态 program（converged / stalled / aborted）再聚合一律 no-op（泵跳过；MCP 口报 `program_not_climbing`）。外部叫停走 `abortProgram`（服务面，留给后续 CLI / 编排）。
- 纯函数零时钟：`updatedAt` 由服务层在裁决后盖（时间戳归 IO 边界，E15 同一口径）。

## 4. 泵钩子：叶子结局上报即聚合

program-service 自订阅世界总线：叶子任务 `task.completed` / `task.failed` / `task.cancelled` 且带 `program_id`、program 在 `climbing` 时，自动捞叶子 → 聚合裁决 → 落库 + 轨迹 jsonl 追加一行（`<dataDir>/program-artifacts/<program_id>/program-trail.jsonl`，字段面冻结：round / goalVersion / score / action / leaves / converged / at）。

- **一轮只在一处记账**：泵与 MCP 手动口同函数；手动口是人审后立即收敛 / 补记用的，别与泵抢跑。
- **泵只动 program**：叶子任务的 `status` 与 E15 的 `task.goal` 一字不动；叶子分数**只读**各叶子的 goal 轨迹最新一行（`readLatestGoalTrailLine`）。

## 5. MCP 工具面（Spec v1.44，排序位 29.97–29.99）

| 工具 | 作用 | 读/写 |
|------|------|-------|
| `stratix_program_create` | 建档：`goal_text`（+ 可选 `max_rounds`，缺省 5 上限 50）→ climbing、round 0、人审未过 | 写 |
| `stratix_program_get` | 只读快照：program + 叶子列表（id / 相位 / 最新分）+ score_history + 轨迹尾部 | 读 |
| `stratix_program_advance` | 聚合推进一轮（可选 `human_review_ref` 人审证据）→ action / score / 迁移后 program / leaf_summary | 写 |

错误码（附录 A）：`program_not_found` / `program_not_climbing`（均不可重试）/ `program_evidence_unreadable`（换有效证据重试）。三件全开在副驾白名单。

## 6. 与 E15（task 级 goal）的关系

| | E15 task 级 goal | W4 program 级 goal |
|---|---|---|
| goal 挂在哪 | `character_tasks.goal` JSON 列（schema v20） | `programs` 表（schema v22 新实体） |
| 爬山单位 | 任务的一轮（证据 → 打分 → 采纳/保留） | 目标版本（叶子聚合 + 人审） |
| 裁决函数 | `advanceGoalRound`（hill-climb.ts） | `advanceProgramRound`（program-climb.ts） |
| 打分 | `computeGoalScore`（门禁 + 评审） | `aggregateProgramScore`（叶子平均，**不参与收敛**） |
| 泵钩子 | 门禁 / 评审出口 + `task.failed` | 叶子结局上报（completed / failed / cancelled） |
| 人审 | 评审 verdict（approve / request_changes，进打分） | 人审节点（布尔 gate，**独立于分数**） |

**两套词表零交集**（测试钉住）：`goalPhase`（climbing / converged / stalled / aborted）是 goal/program 自己的字段，任务相位（TaskStatus：queued / running / completed / failed / cancelled / awaiting_approval / …）零改动 —— 这是「不新增任务相位取值」铁律的实现方式。

**复用点**：`GoalPhase` 词表、`MAX_GOAL_TEXT_LEN` / `DEFAULT_GOAL_MAX_ROUNDS` / `MAX_GOAL_ROUNDS` 上限、轨迹 jsonl 形状纪律（字段面冻结 + 坏行回 null）、叶子分数信号只读 `readLatestGoalTrailLine`。E15 的字段、工具、泵、CLI **零改动**。

## 7. schema v22

- `character_tasks` 加列 `program_id TEXT`（可空、无 DEFAULT，存量行 NULL；两条补列兜底：`StratixDatabase.migrateTaskExecutionColumns` + DAO `ensureCharacterTasksTable`，COALESCE 保写方旧快照不抹归属）。
- 新表 `programs`（DDL 同构两处：`StratixDatabase.migratePrograms` + DAO `ensureProgramsTable`；`goal_phase` CHECK 词表守门；读口坏形状整行判 null 不外泄）。
- 注：合同写「schema v21」，v21 已被 E16 link 列占用 → 实际落 **v22**（W5 同款先例：合同 v20 → 实际 21）。

## 8. 测试

- `src/core/goal/__tests__/program-climb.test.ts` —— 四动作全分支 + 优先序 + 聚合分 + 全输入有定义（终态 no-op）+ 轨迹编解码 + 词表钉子。
- `src/app/__tests__/persistence/task-program-column.test.ts` —— 真实 sql.js：v22 建库、两条补列兜底、DAO 往返、COALESCE 保护、programs 表往返 / CHECK 守门 / 坏形状不外泄 / 剪枝。
- `src/app/__tests__/program-service.test.ts` —— 建档 / attach / advance / 人审证据 / 泵订阅 / 终态拒绝 / E15 零改动钉子。
- `src/stratix-gateway/mcp/__tests__/program.test.ts` —— 协议层：登记与契约、白名单、参数门、码与 details 映射、回执形状。
