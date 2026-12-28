# Stratix MCP 接口参考 · B 版（v2 候选面完整接口规范）

> 状态：**定稿（文档级）**。基线：origin/master `9d4ea081`。骨架 = A2 调优版（`mcp-surface-v2-exam-doc-A2.md`），增补 = 11 项清单（`mcp-surface-v2-blindeval-results.md` L117–L124 / L164–L173）+ A2 文档矛盾 2 处（同文 L126–L129）。
> 读者：Stratix 副驾（copilot）与编排自动化。Worker 只看 §3。
> 口径：**工具签名与返回体以源码为准**；本文每条都标了层：
> - **[现役]** —— 源码在 `9d4ea081` 已有。参数名、返回键名照源码抄（源码返回键多为 snake_case，如 `mission_id`；个别工具混用驼峰，如 steer 的 `taskId`）。行内给「现役工具名」与 文件:行。
> - **[v2]** —— 本文设计的增补，源码尚无。只写文档级 API（动作 / 参数 / 返回 / 错误），不写代码。
> 两者冲突时以 [现役] 为事实、[v2] 为目标；差异汇总在 §8。

---

## 目录

- §0 名词、调用约定与返回体规范（含验收①：id 具名）
- §1 状态机：编组任务 / 任务两张迁移表 + 失败传播（验收②⑤）
- §2 编排视图工具（copilot）
- §3 Worker 运行时视图
- §4 11 项增补的 API 设计（验收⑥）
- §5 枚举与 verdict 表（验收④）
- §6 Runbook 四条：派单 / 收割 / 连坐恢复 / 卡单干预（验收③）
- §7 采样约定
- §8 与 A2 骨架的差异清单（源码对照修订表）

---

## 0. 名词、调用约定与返回体规范

### 0.1 名词（按 `docs/UBIQUITOUS-LANGUAGE.md`）

| 名词 | 含义 | 要点 |
|---|---|---|
| **编组任务（mission）** | 一条解题线的容器，由若干角色任务构成（UL §2 L47） | 相位字段叫 **`phase`**，取值见 §1.1 |
| **任务 / 角色任务（task）** | 单个执行单元，由一个角色执行（UL §3） | 状态字段叫 **`status`**，取值见 §1.2；`pipeline.stage` 是执行子阶段 |
| **角色（character）** | worker 档案：名字 + 人设 + 绑定的执行体（`agent_kind`）+ 模型 | 建档即上场（`server.ts:165`），没有单独的「入场」动作 |
| **执行体（executor）** | CLI agent 种类（claude-code / dsh / kimi / minimax / openclaw …） | 就是角色档案的 **`agent_kind`**（`tools/registry.ts:82`） |
| **驾驶者（driver）** | 一个项目副本的**唯一活跃编排权**标识（如 `xunji`、`openclaw:main`、`ui-copilot`） | **不是**执行体车道。`stratix_driver_claim(instance, driver)` 接管的是编排权（`tools/driver.ts:46–59`） |
| **战场单位（unit）** | 角色在战场上的投影，id 形如 `unit_<角色 id>`（`mission-machine.ts:1178`） | 编组任务的 `units` 名单记的是它（§2.1） |
| **副驾（copilot）** | 编排者视角的调用方 | 只见 §2 |
| **worker** | 认领任务的执行方 | 只见 §3 |
| **结果信封** | 任务终态后的结构化读回（UL §3 L101） | 经 `task.result` 读 |
| **门禁（G1–G5）** | 交付验收门，在任务 worktree 内真实执行验收命令（UL §3 L107） | 门禁红 ⇒ 任务 failed |

### 0.2 工具形态与命名

- v2 形态 = **域级单工具 + `action`**：`stratix_<域>` + `action: <动词>`。
- 现役形态 = **一动作一工具**：`stratix_<域>_<动词>`。本文的「现役工具名」列给出它；映射规则就是去掉下划线、动词进 `action`。
- 现役缺省注册表 = `DEFAULT_MCP_TOOLS`（`server.ts:120–194`，83 件）。`stratix_executor_probe / verify`、`stratix_atlas_*`、`stratix_memo_*`、`stratix_integration_run` 在源码里有定义但**不在缺省注册表**（executor 两件在 `EXECUTOR_ONBOARD_MCP_TOOLS`，`executor-verify.ts:507`），本文不列。

### 0.3 信封（[现役] `envelope.ts:34–44`、`:376–382`）

```jsonc
// 成功
{ "ok": true,  "data": { /* 领域对象，见各 action「返回」列 */ } }
// 失败
{ "ok": false, "error": { "code": "<McpErrorCode>", "message": "<人话>", "retryable": true|false,
                          "hint": "<下一步怎么做>", "details": { /* 结构化上下文，可缺 */ } } }
```

- 工具结果同时放在 `content[0].text`（JSON 字符串）与 `structuredContent`（同一份信封）。
- A2 的「所有写操作返回 `{ ok, id, state }`」（A2 L12）**不是源码形态**：成功信封永远多一层 `data`，且没有泛型 `id` / `state` 键。B 版以源码为准。

### 0.4 返回体规范：id 具名（验收①）

**规则 R1（三个 id 永远具名）**：返回体里指代编组任务 / 任务 / 角色的键，只能叫 **`missionId` / `taskId` / `characterId`**，禁止用裸 `id` 指代这三类实体。

**规则 R2（源码现名）**：现役返回键是 snake_case —— `mission_id` / `task_id` / `character.id`（`mission.ts:592`、`task.ts:597`），嵌套对象里是 `character: { id, name }`（`task.ts:5001–5004`）。驼峰 ↔ 下划线一一对应，本文「返回」列写成 `taskId`（源码 `task_id`）。v2 实施时统一成驼峰（与入参方言层的对外口径一致，`dialect.ts:1–10`）；实施前调用方按下划线读。

**规则 R3（状态键按域命名）**：编组任务用 **`phase`**、任务用 **`status`**（与 `packages/task-engine/src/types.ts:168` / `:373` 同名），不统一成 `state`。

**规则 R4（嵌套具名）**：嵌套对象里的 `id` 只允许出现在类型无歧义的对象内（`units[].id` = 单位 id，`characters[].id` = 角色 id，`registry.ts:80` / `:96`）。v2 要求嵌套键也具名（`unitId` / `characterId`）。

**规则 R5（写回执首键）**：写操作 `data` 的**第一个键**是具名主键（`missionId` / `taskId` / `characterId` / `sessionId` / `pipelineId` / `programId`），第二个键是该对象的状态（`phase` / `status`）。现役已全部满足（例：`mission.ts:592–594`、`task.ts:637–639`）。

**修 A2「id vs missionId 二义」**：二义来源是 A2 L12 的泛型 `id`。B 版取消泛型 `id`；每个 action 的「返回」列逐条写明主键名。

### 0.5 入参命名与方言（[现役] `dialect.ts:1–30`、`:37`）

- 对外广播的 schema 一律 **驼峰**（`missionId`、`continueFromTaskId`）；下划线拼写（`mission_id`）也收，拼写归一层转成驼峰后进 schema 门。
- 本文参数一律写驼峰；现役源码里是下划线的，在「现役工具名」列附注。

### 0.6 错误码总表（[现役] `types.ts:337` 起，按域分组）

| 组 | 错误码 | 触发 | `details` 常见键 |
|---|---|---|---|
| 参数 | `invalid_arguments` | 形状 / 词表外 / 必填缺失 | `reason`、`issues`、`findings` |
| 角色 | `unknown_character` / `character_not_in_active_instance` / `character_unbound` / `agent_not_installed` / `character_offline`（可重试） | 派单目标不可用 | `character_id`、`retryAfterMs`、`channel` |
| 任务 | `task_not_found` / `task_not_cancellable` / `task_not_steerable` / `task_capacity_exceeded`（可重试） | 读不到 / 停不掉 / 不接追加 / 角色忙 | `code`（拒因）、`reason`、`occupants` |
| 编组 | `mission_not_found` / `mission_capacity_exceeded`（可重试）/ `mission_terminal` / `illegal_transition` | 不存在 / 满额 / 终态 / 相位不对 | `reason`（`mission_terminal_done` / `mission_terminal_cancelled` / `mission_pending_not_confirmed` / `token_budget_confirmation_required`） |
| 身份 | `driver_not_active` | 调用方不是本项目活跃 driver | —— |
| 拉取 | `no_claimable_task`（可重试）/ `claim_conflict`（可重试）/ `task_not_claimable` / `task_not_held` / `claim_epoch_mismatch` / `wake_ticket_invalid` / `wake_receipt_mismatch` | 认领与持有校验 | `reason`、`next_candidate`、`units_pinned`、`tasks` |
| 目标族 | `goal_not_found` / `goal_not_climbing` / `program_not_found` / `program_not_climbing` / `pipeline_not_found` / `pipeline_rejected` | 爬山与管线 | `issues` |
| 治理 | `eval_loop_not_found` / `eval_loop_not_confirmable` / `eval_self_approval_forbidden` / `eval_decision_conflict`（可重试）/ `eval_decision_rejected` / `fanout_blocked` / `dualtrack_rejected` | 评审 / 扇出 / 双轨 | `status`、`fanout_gate` |
| 会话/标签/能力/策略 | `session_not_found` / `unknown_label` / `capability_not_found` / `unknown_pool` / `dispatch_policy_invalid` / `context_capacity_exceeded` / `chat_busy` / `unsupported_kind` | 各域守门 | —— |
| 系统 | `internal_error` / `task_scope_violation` | 端口未接 / 越界 | —— |

**幂等**：`task.assign` 支持 `idempotencyKey`（同键重放返回同一 `taskId`，`task.ts:646`）；`task.claim` 同票幂等（`pull.ts:862`）；`delivery.merge` 已并回回 `status=already_merged`；`task.discard_delivery` 重复回 `already_discarded`。其余写操作按「终态不改写历史」纪律拒重复。

### 0.7 视图

- **[copilot]** §2 全部；**[worker]** 只有 §3。worker 调编排动作在现役靠**持有校验**拒绝（`task_not_held`），不是靠 `view_forbidden`（源码无此码）；v2 的 `tools/list` 角色过滤是设计目标。

---

## 1. 状态机（验收②⑤）

### 1.1 编组任务（mission）`phase` 迁移表 [现役]

取值 7 个（`packages/task-engine/src/types.ts:111–120`）：`draft` / `pending` / `confirmed` / `running` / `awaiting_review` / `done` / `cancelled`。
**终态 = `done` / `cancelled`**（`mission-machine.ts:139`）；`awaiting_review` 是**在办**相位（等父会话复核），不是终态。

| # | 动作 | 前置 phase | 结果 phase | 守门 / 备注 | 出处 |
|---|---|---|---|---|---|
| M1 | `create(units 非空)` | —— | `pending`（或 `autoConfirm` 时直落 `running`，见 M3） | units 空 ⇒ `draft` | `mission-machine.ts:1015–1022` |
| M2 | `create(autoConfirm:false)` | —— | `pending` / `draft` | `autoConfirm:true` 且有效名单为空 ⇒ `illegal_transition` 不建档 | `mission.ts:280–284` |
| M3 | `confirm`（= decide+start 合并） | `pending` | `running` | 依赖未满足 ⇒ 留 `pending`（回执 `blocked_by_dependencies` / `blocked_by_gates`）；token 超阈值 ⇒ 停 `confirmed` 回 `token_budget_confirmation_required`，再 confirm 一次放行 | `mission.ts:2963–3010` |
| M3a | （机内）`decide accept` | `pending` | `confirmed` | `mission-machine.ts:1024–1029` | |
| M3b | （机内）`start` | `confirmed` | `running` | `mission-machine.ts:1030–1033` | |
| M4 | （任务完成回报）`settle` | `running` | `awaiting_review` | 需任务凭据（挂载任务记录 > 0 或聚合放行） | `mission-machine.ts:1076–1080` |
| M5 | `reopen` | `awaiting_review` | `running` | 返修回路；顺带清 `manualReviewReason` | `mission-machine.ts:1081–1084`、`mission.ts:4033–4046` |
| M6 | `complete` | `awaiting_review` | `done` | 聚合验收门：父单下有未 `done` 子任务 ⇒ `illegal_transition` | `mission-machine.ts:1085–1088`、`mission.ts:3803–3850` |
| M7 | `cancel`（未开工） | `draft` / `pending` | 从战场**移除**，不留墓碑 | `removed:true` | `mission.ts:3339–3352`、UL L62 |
| M7a | `cancel`（放弃出口 / 受控释放） | `running`（挂门卡住）/ `awaiting_review` / 名下挂载全终态 | `cancelled`（墓碑） | 名下仍有在办挂载 ⇒ 拒并点名 | `mission.ts:3191–3212` |
| M8 | `halt`（叫停） | 任意非终态 | `cancelled`（墓碑） | 先落一条 checkpoint 审计再 cancel；**叫停不停挂载任务**（要停逐条 `task.cancel`）；终态 ⇒ `mission_terminal` | `mission.ts:3655–3710` |
| M9 | `withdraw`（撤回确认） | `confirmed` | `pending` | 可逆，可再 confirm | `mission-machine.ts:185–198`、`:1108–1119` |
| M9a | `withdraw` | `running` 且名下零挂载 | `pending` | 有挂载 ⇒ 拒（`withdraw-mount-not-settled`） | 同上 |
| M9b | `withdraw`（撤单） | `pending` 且零挂载 | `cancelled`（墓碑） | 建了从未派工的单，撤它就是撤单本身 | `mission-machine.ts:216–230` |
| M10 | （运营死因改道 / 零交付改道）`defer` | `running` | `pending` | 保留 brief / units / labels，可再 confirm | `mission-machine.ts:1134–1137` |
| M11 | （收割收尾）`harvest-complete` | `pending` | `done` | 需 `mergedDeliveryCount > 0` | `mission-machine.ts:1122–1127`、`:312–319` |
| M12 | `checkpoint` / `update` | 任意非终态 | 不变 | 终态 ⇒ `illegal_transition` | `mission.ts:2699`、`:2566` |

```
draft ──create(units)──▶ pending ──confirm──▶ running ──settle(任务回报)──▶ awaiting_review ──complete──▶ done
                          ▲   │                  │  ▲              │ reopen(返修)
                          │   │                  │  └──────────────┘
              withdraw ◀──┘   │                  │
              (confirmed/     │                  ├── defer(运营死因) ──▶ pending
               running·零挂载) │                  ├── cancel/halt ──▶ cancelled（墓碑）
                               └── cancel(未开工) ──▶ 移除（无墓碑）
```

### 1.2 任务（task）`status` 迁移表 [现役]

取值 6 个（`types.ts:202–208`）：`queued` / `running` / `awaiting_approval` / `completed` / `failed` / `cancelled`。
**终态 = `completed` / `failed` / `cancelled`**（`task-machine.ts:109`）。状态机**不改写历史**：终态上唯一受控出口是 `proxyReject`（`completed → failed`，代位拒收，`task-machine.ts:255–266`）。

| # | 动作 | 前置 status | 结果 status | 副作用 / 备注 | 出处 |
|---|---|---|---|---|---|
| T1 | `enqueue` | —— | `queued` | 进待领池；排队原因 `queueReason` | `pull.ts:404`、`task.ts:4568` |
| T2 | `assign`（直接派单） | —— | `queued` → 泵拉起 | 入队即返回；每角色并发 1 | `task.ts:2494` |
| T3 | `claim` | `queued` | `running` | 写 `claim{workerId, epoch, leaseUntil}`，`pipeline.stage=implementing` | `task-machine.ts:301–321` |
| T3a | （机内）`start` | `queued` | `running` | `task-machine.ts:217–220` | |
| T4 | `heartbeat`（renewLease） | `running` | `running` | 延长 `leaseUntil` | `task-machine.ts:322–329` |
| T4a | （租约到期）expireLease | `running` | `running`，`stage=lease_expired` | epoch +1，旧 worker 作废 | `task-machine.ts:330–353` |
| T5 | `complete` | `running` | `completed` | 写 `output` 摘要、`artifacts`；G2 门禁在交付时跑 | `task-machine.ts:221–229`、`pull.ts:1377` |
| T6 | `fail` | 任意非终态 | `failed` | 写 `output=reason` | `task-machine.ts:230–235`、`pull.ts:1458` |
| T7 | （机内）`requestApproval` | `running` | `awaiting_approval` | 挂 `plan`（执行计划待批） | `task-machine.ts:236–239` |
| T8 | `approve`（批准计划） | `awaiting_approval` | `running` | 写 `approvedAt` | `task-machine.ts:240–245`、`task.ts:5854` |
| T9 | `reject`（驳回计划） | `awaiting_approval` | `awaiting_approval`（不变） | 写 `rejectedAt` / `rejectedBy`；**不是失败**，不触发失败结算 | `task-machine.ts:246–254`、UL L235 |
| T9a | （机内）`resubmit` | `awaiting_approval` 且有 `rejectedAt` | `awaiting_approval` | `resubmissionCount+1` | `task-machine.ts:268–274`、UL L238 |
| T10 | `cancel`（排队撤单） | `queued` | `cancelled` | `task-machine.ts:289–297` | |
| T10a | `cancel`（在办撤单） | `running` / `awaiting_approval` | `cancelled` | 写 `cancelledAt`；**不触发连坐**（disposition=hold） | `task-machine.ts:276–288`、`mission-machine.ts:583` |
| T11 | （代位拒收）proxyReject | `completed` | `failed` | 唯一终态出口；`rejectedBy` 必带 | `task-machine.ts:255–266` |
| T12 | `steer(instruction)` | `running`（或 `pipeline.stage=needs_copilot`） | 不变 | 中止当前轮按新指令续一轮（`mode=resume` / `restart`）；作为阻塞提问的回答时 `mode=answered` | `task.ts:5519–5532`、`:5770–5833` |

**执行子阶段 `pipeline.stage`**（开放词表，`types.ts:708–725`；源码出现值）：`queued` / `implementing` / `needs_copilot`（worker 阻塞提问，等副驾）/ `lease_expired` / `review_passed` / `gates_passed` / `delivered`。

```
queued ──claim/start──▶ running ──complete──▶ completed ──proxyReject──▶ failed
  │                      │ ├──fail──▶ failed            （唯一终态出口）
  │                      │ ├──requestApproval──▶ awaiting_approval ──approve──▶ running
  └──cancel──▶ cancelled  │ │                         └──reject（不变，记 rejectedAt）──resubmit──▶ awaiting_approval
                          │ └──cancel(在办撤单)──▶ cancelled
                          └──fail（任意非终态）──▶ failed
```

### 1.3 终态与可恢复口径（修 A2 矛盾 ②）

**v2 规范表述**（本文定稿，替代 A2 L28 的「done/rejected/cancelled 为终态；failed/held 非终态」）：

- **编组任务**：`done` / `cancelled` 是终态（历史不改写）；`awaiting_review` 是在办相位 —— 可 `reopen` 回 `running`、可 `complete` 关单；`pending` / `confirmed` / `running` 可 `cancel` / `withdraw` / `defer`。
- **任务**：`done`（现役 `completed`）是唯一不可逆终态；`failed` / `rejected` / `cancelled` **可恢复**（`reopen → pending`，续 WIP 承接）；`held`（现役 `pipeline.stage=needs_copilot` 或 `lease_expired`）`resume` 回原态。

**现役源码口径**（实施 v2 前以这条为准）：

- 任务 `failed` / `cancelled` 在状态机里**是终态**（`task-machine.ts:109`），没有 `task.reopen`。「可恢复」在现役靠三条不改写历史的路径：
  1. **交付可复核**：失败留下交付快照（`failedDelivery.state=formed`，UL L186）⇒ `delivery.merge`（默认档 / `merge_failed=true`，UL L189）把交付并回，任务仍 failed；
  2. **续 WIP 新单**：`task.assign(continueFromTaskId=旧单)` 从旧单登记处的 WIP 快照提交起基点（`task.ts:2508`、UL L168），新 `taskId` 承接谱系；
  3. **编组回位**：编组落在 `awaiting_review` ⇒ `mission.reopen` 回 `running` 后重派；落在 `pending` ⇒ `mission.confirm` 重派；落在 `running`（hold 档）⇒ 直接重派。
- 现役没有 `rejected` / `held` 两个任务状态：驳回 = `awaiting_approval` + `rejectedAt`（T9），暂停 = `pipeline.stage=needs_copilot`（worker 阻塞提问）或 `lease_expired`（租约过期）。
- v2 的 `task.reopen` / `task.hold` 是**新增能力**，设计见 §4.1 与 §4.2。

### 1.4 失败传播：任务 failed / cancelled 如何沿 mission ↔ task 传播（验收②）

判据单源：`src/core/mission/failed-delivery-disposition.ts:417–484`（`missionDispositionForFailedTask`，比 task-engine 包内的四档多一个 `defer_pending`），接线在 `src/app/services/task-service.ts:10452–10462`。

| 处置（disposition） | 触发（按判定顺序） | 编组 phase | 任务本身 | 留痕 | 恢复路径 |
|---|---|---|---|---|---|
| **`abort`（连坐中止）** | ⓪ 门禁红 / 人为否决码 ∈ `FAILED_ABORT_EXEMPT_FAILURE_CODES`（`verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` / `node_modules_real_directory` / `size_limit_exceeded` / `proxy_rejected` / `aborted`，L114–122）；或兜底（worker 做砸了：CLI 报错、超时…且交付不可复核） | **→ `cancelled`（墓碑）** | `failed` | 取消审计链 | 终态不可 reopen：新建编组 + `task.assign(continueFromTaskId)` 承接 WIP（§6 R3） |
| **`hold`（不连坐）** | `workspace_unavailable` / `execution_body_lost` / `verification_environment_unavailable` / `mission_report_missing`；`idle_timeout` 且 WIP 快照非空；任务被撤单（`cancelled`） | **不变**（留在原相位） | `failed` / `cancelled` | 检查点「基础设施相位失败，不连带 cancel」 | 补齐环境 / 战报后对同一编组重派 `task.assign(missionId)` |
| **`defer_pending`（改道退回）** | 零交付（`zero_change` 且 verdict≠unknown，或 `failedDeliveryVerdict=no_delivery`，L246–264）；运营死因码 ∈ `OPERATIONAL_FAILURE_CODES`（`spawn_failed` / `timeout` / `output_budget_exceeded` / `wall_clock_timeout` / `rate_limited`，`mission-deferral.ts:96–102`） | **→ `pending`** | `failed` | `mission_deferred` 审计 + 改道计数 | 修正环境后 `mission.confirm` 重派（同需求同名单） |
| **`awaiting_review`（崩溃改判 / 可复核）** | ① 受信标注 `cli_crash_but_gates_green`（`nonzero_exit` / `cli_error` + 验尸门禁绿 + 交付非空，`mission-machine.ts:455–509`）；② 交付快照 `reviewable`（`failedDelivery.state=formed`） | **→ `awaiting_review`** | `failed`（如实） | 崩溃改判标注 | 父会话复核：`delivery.merge` 并回 → `mission.complete`；或 `mission.reopen` 续派 |
| **`reassign`（通道病）** | `idle_timeout` 且无 WIP 快照 | **→ `cancelled`**（自 task_1798308183915_58 起；改道计数仍记） | `failed` | 通道病审计 + `automaticReassignCount` | 同 `abort`：新建编组承接 |

**连坐语义三条**：
1. **只有 `abort` / `reassign` 连坐**，且连坐只动编组相位；**名下其余任务保持原状态不连锁**（`mission.ts:3693–3697` 叫停同理）。
2. **任务被撤单（`cancelled`）不连坐**（`mission-machine.ts:583`）：撤单是「这单不要了」，不是「做砸了」。
3. **连坐后的恢复不靠改写墓碑**：`cancelled` 编组不可 reopen；恢复 = 新建编组（或对仍非终态的编组按上表路径回位）+ `continueFromTaskId` 承接。A2 L57–59 的「`mission reopen(→pending) → confirm(→running)`」在现役不存在（`reopen` 只认 `awaiting_review`）。

**mission 动作对子任务的影响**（级联语义，[现役]）：

| mission 动作 | 在跑任务 | 排队 / 待批任务 |
|---|---|---|
| `confirm` | —— | 允许挂载（`pending` 编组拒挂载：`mission_pending_not_confirmed`，`task.ts:2527`） |
| `halt`（→ cancelled） | **不动**（叫停不停挂载任务，`mission.ts:3693–3697`） | 不动 |
| `cancel` | 未开工编组：无挂载可动；放弃出口要求挂载全终态或在办清单点名 | 不动 |
| `complete` | 前置 = 聚合验收门（父单下子任务全 `done`） | —— |
| `reopen` | 可续派 | 可续派 |
| 任务终态回报 | `completed` ⇒ 编组 `settle`（→ awaiting_review）；`failed` ⇒ 按 §1.4 处置表 | —— |

---

## 2. 编排视图工具 [copilot]

列说明：**动作** = v2 `action`；**现役工具名** = 源码工具；**参数**（驼峰；`?` 可选）；**返回** = `data` 的键（源码现名 snake_case 处已注明）；**错误** = 该动作特有码（通用码见 §0.6）。

### 2.1 `stratix_mission`（编组任务）

| 动作 | 现役工具名 | 参数 | 返回（`data`） | 错误 / 备注 |
|---|---|---|---|---|
| `create` [现役] | `stratix_mission_create`（`mission.ts:267`） | `title`*、`units?`（战场单位 id 或角色 id 数组，≤256）、`autoConfirm?`（缺省 true）、`priority?`（P0–P3，缺省 P2）、`brief?`{requirements, acceptance, deliverables, constraints}、`dependsOn?`[]（≤32）、`labels?`[]、`duplicateCheckThreshold?` | `missionId`（`mission_id`）、`title`、`phase`、`priority`、`autoConfirmApplied`（`auto_confirm_applied`，落 running 才 true）、`units[]{id,name}`、`droppedUnits`、`unitsMapped[]?`{from,to,characterId,characterName}、`createdAt`、`labels?`、`briefFields?`、`dependsOn?`、`blockedByDependencies?`、`blockedByGates?`、`duplicateSuspect?`{candidates[{missionId,title,phase,evidence}]}、`next{tool,args,hint}`、`poll` | `invalid_arguments` / `unknown_label` / `mission_capacity_exceeded` / `illegal_transition`（autoConfirm 且名单空）。**`units` 唯一语义见下** |
| `confirm` [现役] | `stratix_mission_confirm`（`:2822`） | `missionId`* | `missionId`、`title`、`phase`、`confirmed:true`、`confirmedAt?`、`units[]`、`next`、`poll` | `illegal_transition`（相位不对 / 依赖未满足 / 门没过）；token 超阈值 ⇒ `illegal_transition` + `details.code=token_budget_confirmation_required`，再调一次放行 |
| `decompose` [现役] | `stratix_mission_decompose`（`:675`） | `missionId`*、`children`*（2–6 个带 brief 与依赖 DAG 的子编组）、`tokenBudgetThreshold?` | `parentId`、`parentPhase`、`children[]`、`decomposition{dependencyEdges, droppedUnits, tokenBudget}`、`poll` | `invalid_arguments` / `pipeline_rejected` 族校验在 core |
| `dualtrack` [现役] | `stratix_mission_dualtrack`（`:1134`） | `missionId`*、`tracks`*（2–3 条 `{characterId, label}`，agentKind 互异）、`brief`* | `missionId`、`parent{id,title,phase}`、`tracks[]{label, characterId, characterName, agentKind, taskId, unitIds, phase}`、`twins[[taskId,taskId]]`、`next`、`poll` | `dualtrack_rejected` / `invalid_arguments` |
| `dualtrack_synthesize` [现役] | `stratix_dualtrack_synthesize`（`:1414`） | `missionId`*、`sections`*（1–64 条 `{topic*, adopted*, sourceTrack?, reason*}`）、`decision`*、`dissent?`、`madeBy?` | `missionId`、`version`、`synthesisPath`、`synthesisBytes`、`auditPath`、`auditEntries`、`tracks[]`、`sectionsCount`、`adoptedCount`、`poll` | 只留痕不做语义合成 |
| `checkpoint` [现役] | `stratix_mission_checkpoint`（`:2615`） | `missionId`*、`note`*（≤500 码点） | `missionId`、`title`、`phase`、`note`、`at`、`checkpointCount`、`checkpointLimit`、`next`、`poll` | 终态 ⇒ `illegal_transition` |
| `update` [现役] | `stratix_mission_update`（`:2320`） | `missionId?` / `missionIds?`（批量）、`priority?`、`labels?`、`brief?`（子集）、`units?`（仅 draft/pending，替换语义） | `updatedCount`、`priority`、`labels`、`brief`、`next`、`poll` | 终态 ⇒ `illegal_transition`；units 改名单只在 draft/pending |
| `status` [现役] | `stratix_mission_status`（`:1801`） | `missionId?`、`limit?` | 单条：`mission{id, title, phase, priority, labels, unitCount, createdAt, dependsOn, automaticReassignCount, automaticReassignLimit, manualReviewRequired, manualReviewReason, units[], checkpoints[], checkpointCount, checkpointLimit, aggregation, tasks[]{taskId, character{id,name}, status}, total, completed, running, failed}`；列表：`missions{...}` | `mission_not_found` |
| `ready` [现役] | `stratix_mission_ready`（`governance.ts:475`） | `wipLimit?` | 就绪队列 + `wipOccupants[]`（含 `settle.note` 处置建议） | —— |
| `complete` [现役] | `stratix_mission_complete`（`:3718`） | `missionId`* | `missionId`、`title`、`previousPhase`、`phase`（=done）、`closed:true`、`note`、`poll` | `illegal_transition`（只认 awaiting_review；父单下有未 done 子任务） / `mission_terminal` |
| `halt` [现役] | `stratix_mission_halt`（`:3582`） | `missionId`*、`reason?` | `missionId`、`title`、`previousPhase`、`phase`（=cancelled）、`halted:true`、`audit`、`mountedTasks{total, active[]{id,status}}`、`note`、`poll` | `mission_terminal`（终态）；**现役 halt = 取消留墓碑，不可 resume**。v2 的 `halt → halted` + `resume` 见 §4.2 |
| `resume` **[v2]** | —— | `missionId`*、`instruction?` | `missionId`、`previousPhase`（halted）、`phase`（running）、`resumedTasks[]{taskId, status}`、`poll` | §4.2 |
| `reopen` [现役] | `stratix_mission_reopen`（`:4027`） | `missionId`*、`reason`*（≤500）、`taskId?`（返修对应的任务 id，顺带记返修检查点） | `missionId`、`title`、`previousPhase`、`phase`（=running）、`reopened:true`、`manualReviewCleared`、`checkpoint{...}`、`note`、`poll` | `illegal_transition`（只认 awaiting_review）/ `mission_terminal` |
| `withdraw` [现役] | `stratix_mission_withdraw`（`:3441`） | `missionId`* | `missionId`、`title`、`previousPhase`、`phase`（pending 或 cancelled，见 M9）、`withdrawn:true`、`mountedTasks{...}`、`note`、`poll` | `illegal_transition`（有挂载 / 相位不对） |
| `cancel` [现役] | `stratix_mission_cancel`（`:3187`） | `missionId`*、`reason?` | 未开工：`missionId`、`title`、`previousPhase`、`removed:true`、`reason?`、`unitsReleased`、`note`、`poll`；放弃出口：`phase`=cancelled 墓碑 | `illegal_transition`（名下有在办挂载）/ `mission_terminal` |
| `events` **[v2]** | —— | `missionId`*、`since?` | `events[]{at, kind, actor?, note?, taskId?, escalateId?}`、`nextCursor?` | §4.10（审计闭环：状态迁移 / checkpoint / 连坐 / escalate 全留痕可读） |

**`units` 的唯一语义（修 A2 矛盾 ①，出处 UL L75–84）**：`units` = 建单时的**记名（roster record）**—— 把选中的单位记到编组任务名下，可读、可作派单偏好与改道候选，**不是派单闸、更不是子任务清单**。`task.assign(missionId)` 不校验承接角色是否在名单里（跨车道挂载合法）；名单只在 `draft` / `pending` 可改；唯一例外是改道：编组 units 钉死点名角色时 `allowReroute` 一律不许（`task.ts:2503`）。

**建任务的三条路径（更正 A2 L82）**：
1. `mission.create` 只建**编组容器 + 记名名单**，不产生任务；
2. `mission.decompose` 把一条编组拆成 2–6 个**子编组**（各带 brief 与依赖 DAG），也不是角色任务；
3. 角色任务只有两条产生路径：`task.assign(characterId, prompt, missionId, …)` 直接派给点名角色（`task.ts:2489`），或 `task.enqueue` 放进待领池由 worker `claim`（`pull.ts:404` / `:852`）。

### 2.2 `stratix_task`（编排面）

| 动作 | 现役工具名 | 参数 | 返回（`data`） | 错误 / 备注 |
|---|---|---|---|---|
| `assign` [现役] | `stratix_task_assign`（`task.ts:2489`） | `characterId`*（源码 `character`）、`prompt`*（≤20000 码点）、`title?`、`missionId?`、`workspace`*{baseRef?, branch?, retain?, targetRepo?, extraRwPaths?}、`allowedPaths`*（非空）、`verificationCommands`*（非空）、`forbiddenPaths?`、`continueFromTaskId?`（与 `workspace.baseRef` 互斥）、`idempotencyKey?`、`timeoutMs?`（缺省 600000，上限 3600000）、`idleTimeoutMs?`、`maxOutputEvents?`、`priority?`、`allowReroute?` / `reroutePolicy?`（`allow_reroute` / `queue`）、`referenceFiles?`、`instance?`、`origin?`（mcp/agent/script）、`allowEmptyDelivery?`、`allowLargeFiles?`、`nodeModulesDependency?`、`allowContractMismatch?`、`verificationReadonly?`、`baselinePreflight?`（fast/all/off）、`allowForeign?`、`assetLanding?`、`presetPaths?`、`sideEffectExemptPaths?`、`whitespaceExemptPaths?`、`fanout?`{…} | `taskId`（`task_id`）、`character{id,name,agentKind}`、`status`、`title`、`missionId`（`mission_id`）、`driver`、`origin`、`idempotencyKey`、`idempotentReplay`、`timeoutMs`、`idleTimeoutMs`、`maxOutputEvents`、`workspace{baseRef, branch, retain, allowedPaths, forbiddenPaths, verificationCommands, extraRwPaths?, targetRepo?}`、`rerouteNotice?` / `requestedCharacter` / `landedCharacter` / `rerouteReason`、`fanoutCostEstimate?`、`runReceipt?`、`wipPreflight?`、`verificationOutputScope?`、`gitignoreConflict?`、`deliverableIgnoreConflict?`、`contractMismatchExemption?`、`verificationReadonly?`、`deliverableScopeExemption?`、`contractAcceptanceConsistency?`（`task.ts:593–`、`:4458–4505`） | 派单前多道预检（写范围自洽 / 交付路径覆盖 / 通道凭据 / ESLint ignore / 验收命令输出副作用 / 合同一致性 / 验收环境 PATH / 基线实跑 / 续 WIP / 扇出两道闸 / 改道拒收）全部零副作用拒收（见描述 `task.ts:2494–2530`）。**执行体来自角色的 `agentKind`，没有 `driverName` 参数**（A2 L70 的 `driverName` 不存在） |
| `enqueue` [现役] | `stratix_task_enqueue`（`pull.ts:404`） | `title`*、`prompt`*、`kind`*、`delivery`*{allowedPaths*, verificationCommands*, forbiddenPaths?}、`missionId?`、`priority?`、`baseRef?`、`timeoutMs?`、`idleTimeoutMs?`、`family?` / `difficulty?` / `risk?` / `needs?` / `requires?` / `excludes?` / `poolHint?`、`driver?` | `taskId`、`title`、`status`（queued）、`source`、`instanceId`、`kind`、`requires`、`excludes`、`needs`、`poolHint`、`family`、`difficulty`、`risk`、`priority`、`missionId`、`driver`、`pipeline`、`workspace{…}`（`pull.ts:287–`） | 拉取式入队；承接人到 worker claim 时才定 |
| `status` [现役] | `stratix_task_status`（`task.ts:4887`） | `taskId?`、`includeOutput?` | `taskId`、`character{id,name}`、`status`、`failureCode`、`fromStore`、`missionId`、`driver`、`timeoutDefaultWarning?`、`pendingQuestions[]`{question, blocking, askedAt, requestedPaths, assumption?}、`pendingQuestionsWarning?`、`blocked`、`pendingQuestion`{text, assumption?, askedAt} \| null、`outputActivity{lastOutputAt}` \| null、`runReceipt?`、`createdAt`、`startedAt`、`endedAt`、`output`、`outputTruncated`、`plan`、`workspace{baseRef, branch, retain, allowedPaths, forbiddenPaths, verificationCommands, extraRwPaths?}`、`poll`、`reconcileDeath?`（`task.ts:5000–5085`） | 先读世界态，未命中按 id 回读账本并收编 |
| `list` [现役] | `stratix_task_list`（`task.ts:4563`） | `view?`（`active` / `done` / `failed` / `aggregate`，缺省 active）、`instance?` / `project?`、`driver?`、`cursor?`、`limit?`（≤100） | `tasks[]`（含排队项 `queueReason` / `blockingTaskId` / `queueWaitMs`）、`nextCursor`、`readScope`；aggregate：`projects[]`、`instances[]`、`totals` | **没有 `filter{missionId, state, repository, characterId}`**（A2 L72 的 filter 对象不存在）。v2 `filter` 见 §4.6 |
| `result` [现役] | `stratix_task_result`（`task.ts:4520`） | `taskId`* | 完整结果信封（状态 / `workspace{headCommit, baseCommit, branch}` / `verification` / `g2` / `timeline` / `failureCode` / `failedDelivery{state,…}` / `model` / `links` …） | `task_not_found` |
| `events` [现役] | `stratix_task_events`（`orchestration.ts:394`） | `taskIds?`（≤100，直读面）、`instance?`、`cursor?`、`limit?` | 终态信封摘要列表（`taskId` / `status` / `failureCode` / `reason` / 起止 / `workspace` 摘要）、`nextCursor` | **是「终态事件清单」不是单任务时间线**（A2 L76 的 `events(taskId, since?)` 不存在）；单任务时间线在 `result.timeline` 与 `session.get` |
| `wait` [现役] | `stratix_task_wait`（`task.ts:4742`） | `taskId`*、`timeout?`（毫秒 0–60000，缺省 30000；A2 写 `timeoutSec` 是错的） | `{...结果信封, timedOut}` | `task_not_found` |
| `approve` [现役] | `stratix_task_approve`（`task.ts:5854`） | `taskId`*、`driver?` | `taskId`、`status`（running）、`previousStatus`（awaiting_approval）、`approvedAt`、`poll` | **只批准待批执行计划**（T8）；**不能把 failed 改判成 done**（A2 L94 的「允许对 failed 直接人工改判」在源码不存在） |
| `reject` [现役] | `stratix_task_reject`（`task.ts:5947`） | `taskId`*、`reason?`、`driver?` | `taskId`、`status`（awaiting_approval 不变）、`rejectedAt`、`reason?`、`poll` | 驳回计划（T9），不是失败 |
| `reopen` **[v2]** | —— | `taskId`*、`reason`* | `taskId`、`previousStatus`、`status`（queued）、`lineage{fromTaskId}`、`poll` | §4.1 |
| `retry` **[v2]** | —— | `fromTaskId`*、`characterId`*、`carryWip?`（缺省 true）、`extraBrief?`、`missionId?`、`allowedPaths?`、`verificationCommands?` | `taskId`（新）、`fromTaskId`、`baseCommit`、`branch`、`handoff{state: sealed→claimed, sealedAt, workspace}`、`status`、`poll` | §4.1（原子 handoff） |
| `cancel` [现役] | `stratix_task_cancel`（`task.ts:5221`） | `taskId`*、`reason?`、`driver?` | `taskId`、`status`、`previousStatus`、`stopped:true`、`idempotent`、`reason`、`output`、`poll` | `task_not_cancellable` / `illegal_transition`（终态）；自循环任务要走 evaluation halt |
| `steer` [现役] | `stratix_task_steer`（`task.ts:5514`） | `taskId`*、`by`*、`instruction?`（≤8000 码点）**或** `allowedPaths?`+`reason`（补授权）**或** `timeoutMs?`+`reason`（延墙钟）—— 三选一 | 追加：`taskId`、`mode`（`answered` / `resume` / `restart`）、`at`、`instructionChars`、`deliveryOutcome`（`delivered` / `queued` / `bounced` / null；`answered` 时恒 null）、`details?`（bounced 原因与重投指引）、`poll`；补授权：`taskId`、`taskStatus`、`addedPaths`、`allowedPaths`、`forbiddenPaths`、`at`、`auditPath`、`workspace`、`g2`、`poll`；延墙钟：`taskId`、`taskStatus`、`oldDeadlineAt`、`newDeadlineAt`、`addedMs`、`at`、`poll`（`task.ts:5686–5833`） | `task_not_steerable`（`details.code`：not_running / already_terminal / no_active_run / awaiting_approval / evaluation_active / already_steering）。**这就是副驾回答 worker 阻塞提问的出口**（`mode=answered`） |
| `ask_progress` [现役] | `stratix_task_ask_progress`（`ask-progress.ts:57`） | `taskId`*、`by`* | 能力判定与支路 + 会话尾部（`tail`）/ `outputTail`；**不暂停任务**（A2 L153「任务暂停 pausedOn=ask」是错的） | `task_not_steerable` / `driver_not_active` |
| `checkpoint` **[v2]** | —— | `taskId`*、`text`* | `taskId`、`checkpointId`、`at`、`checkpointCount` | §4.5（任务级留痕；现役只有 mission 级 `mission.checkpoint`） |
| `attach_link` [现役] | `stratix_task_attach_link`（`task.ts:6273`） | `taskId`*、`url`*、`label?` | `taskId`、`linkId` / `links[]`、`poll` | 结果信封 `links` 段唯一写入口 |
| `question` **[v2]** | —— | `taskId`*、`answer`*、`escalateId?` | `taskId`、`mode: answered`、`clearedQuestion{id, text, askedAt}`、`escalateId?`、`poll` | §4.6 / §4.10。**现役没有副驾侧 `question` 动作**：`stratix_task_question` 是 **worker 提问**（`pull.ts:1476–1487`「本工具只管问，不管答」），回答走 `steer` |
| `discard_delivery` [现役] | `stratix_task_discard_delivery`（`governance.ts:2434`） | `taskId`*、`reason`* | `taskId`、`status`（`discarded` / `already_discarded`）、`at`、`by`、`verdict?`、`poll` | 只作废交付层：不改相位、不删分支/工作区（A2 L100 正确） |
| `verify` **[v2]** | —— | `taskId`*、`acceptance[]`* | `taskId`、`verdict`（pass / fail）、`results[]{check, exitCode, passed, outputTail}`、`at` | §4.9 |
| `get` **[v2]** | —— | `taskId`* | 任务全文（brief / spec / delivery 合同 / timeline），`status` 保持轻量 | §4.6 |
| `update` **[v2]** | —— | `taskId`*、`patch`（brief / allowedPaths 增量）、`reason`* | `taskId`、`taskStatus`、`auditPath`、`at` | 等价现役 `steer(allowedPaths+reason)` 的补授权语义 |
| `hold` **[v2]** | —— | `taskId`*、`reason?` | `taskId`、`status`（held）、`previousStatus`、`poll` | §4.2 |

### 2.3 `stratix_pipeline`（有序任务管线）

| 动作 | 现役工具名 | 参数 | 返回 | 备注 |
|---|---|---|---|---|
| `create` [现役] | `stratix_pipeline_create`（`pipeline.ts:55`） | `missionIds`*（1..MAX 段，逐条在册）、`title?` | `pipelineId`、`title`、`segments[]{missionId, state}` | **管线 = 编组任务的有序序列**（每段挂一个 mission），**不是** `stages[{id,kind,title,brief}]`（A2 L106 错）。排的是执行顺序：前段 done 后下段在推进时自动 confirm |
| `query` [现役] | `stratix_pipeline_query`（`:129`） | `pipelineId?` | 全量：`pipelines[]{pipelineId, title, segments}`；单条：`pipelineId`、`title`、`segments[]{missionId, state}`，段状态 `pending` / `active` / `done` | 无失败态：段挂编组被叫停则卡住，处置权在人 |
| `advance` [现役] | `stratix_pipeline_advance`（`:193`） | `pipelineId`* | 归约后 `segments[]` + 状态（含 `stalled`） | 幂等可重入；激活被拒（WIP 满 / 依赖未满足）时段保持 active 等重试，**不返回结构化拒因**（缺口 → §4.4） |

### 2.4 `stratix_program`（目标层编组）

| 动作 | 现役工具名 | 参数 | 返回 | 备注 |
|---|---|---|---|---|
| `create` [现役] | `stratix_program_create`（`program.ts:87`） | `goalText`*、`maxRounds?` | `programId`、`goalText`、`phase`（climbing）、`round` | 叶子任务经服务面 attachTask 挂入，**MCP 无 `missions[]` 参数**（A2 L107 错） |
| `get` [现役] | `stratix_program_get`（`:139`） | `programId`* | `goal`{text, phase}、`round`、`maxRounds`、`scoreHistory[]`、`humanReview`、`leaves[]{taskId, status, score}`、`trailTail[]` | —— |
| `advance` [现役] | `stratix_program_advance`（`:197`） | `programId`*、`humanReviewRef?` | 聚合裁决 `action`（advance / converged / blocked-human-review / stalled）+ 轨迹 | —— |

### 2.5 `stratix_goal`（任务级目标爬山）

| 动作 | 现役工具名 | 参数 | 返回 | 备注 |
|---|---|---|---|---|
| `get` [现役] | `stratix_goal_get`（`goal.ts:68`） | `taskId`* | `goal`{text, version}、`phase`（climbing / converged / stalled / aborted）、`round`、`maxRounds`、`bestScore`、`trailTail[]` | **goal 挂在任务上，键是 `taskId`，没有 `goalId`**（A2 L108 错） |
| `propose` [现役] | `stratix_goal_propose`（`:120`） | `taskId`*、`proposedText`*、`rationale?` | `taskId`、`proposal{text, rationale, at}`、`status: proposed` | 只提案不采纳；下一轮严格更优才 version+1 |
| `advance` [现役] | `stratix_goal_advance`（`:180`） | `taskId`*、`gateResultRef`*、`reviewVerdictRef?` | `phase`、`round`、`score`、`verdict`、`accepted`、`goalVersion`、`bestScore` | `goal_not_climbing` / `goal_evidence_unreadable` |
| `close` **[v2]** | —— | `taskId`*、`summary`* | `taskId`、`phase`（closed）、`summary`、`closedAt` | §4.3 |
| `link` **[v2]** | —— | `taskId`*、`missionId`* | `taskId`、`missionId`、`linked: true`、`poll` | §4.3 |

### 2.6 `stratix_session`（会话）

| 动作 | 现役工具名 | 参数 | 返回 | 备注 |
|---|---|---|---|---|
| `list` [现役] | `stratix_session_list`（`session.ts:59`） | `kind?`、`status?`、`limit?`、`offset?` | `sessions[]{id, kind, title, status, participants, refId, eventCount, createdAt, lastEventAt, closedAt}`、`total` | —— |
| `get` [现役] | `stratix_session_get`（`:167`） | `sessionId`*、`beforeSeq?`、`limit?`、`includeRaw?` | `session{id, kind, title, status, participants, refId, eventCount, createdAt, lastEventAt, closedAt}`、`events{returned, items[], nextBeforeSeq, archivedReturned}`、`poll` | **没有 `lastHeartbeatAt` / `taskId` 键**（A2 L109 错）；任务关联靠 `refId` |
| `interrupt` [现役] | `stratix_session_interrupt`（`:327`） | `sessionId`* | `sessionId`、`status`（interrupted）、`eventSeq` | 会话转 interrupted 并落标记事件；**停不住任务**（描述原话「中断会话停不住任务」，`:335`），不会把任务转 held |
| `resume` [现役] | `stratix_session_resume`（`:447`） | `sessionId`* | `sessionId`、`status`（active）、`replayed` | 恢复被中断的**互聊会话**并回灌上文 |
| `fork` [现役] | `stratix_session_fork`（`:569`） | `sessionId`*、`atSeq`* | `sessionId`（新）、`fromSessionId`、`atSeq` | 从某事件处分叉；**不是 `fork(spec)`**（A2 L109 错） |
| `diagnose` **[v2]** | —— | `sessionId?` / `taskId?` | `{alive, heartbeatAgeSec, resumable, recommendedAction, evidence[]}` | §4.2 / §4.5（任务执行会话的机器可读恢复性判定） |

### 2.7 `stratix_delivery`（交付并回）

| 动作 | 现役工具名 | 参数 | 返回 | 备注 |
|---|---|---|---|---|
| `merge` [现役] | `stratix_delivery_merge`（`orchestration.ts:778`） | `taskId`*、`rescue?`（failed 且已并回 ⇒ 补台账）、`mergeFailed?`（failed 有快照 ⇒ 原生并回）、`instance?`、`driver?` | `taskId`、`status`（`merged` / `already_merged` / `dirty_tree`）、`source`（`completed` / `failed_rescued` / `delivered-from-failed` / `failed_merged`）、`branch`、`baseCommit`、`mergeCommit`、`detail?`、`scene`、`auditFile`、`poll` | 先核 G2 证据（passed 且 verification exitCode=0）；**failed 交付默认档**：快照成形即并回（`task.ts` 描述 `orchestration.ts:790`）。`illegal_transition`（没跑完 / 门禁证据不足 / 合并失败——现场保留带 `detail` + `scene`） |
| `unmerged` [现役] | `stratix_unmerged_deliveries`（`governance.ts:1777`） | `instanceId?`、`limit?`、`cursor?`、`completedAfter?` / `completedBefore?`、`excludedTaskIds?`、`includeSuperseded?`、`includeAdopted?` | `instanceId`、`items[]`（含 `verdict`: unmerged/merged/discarded/unknown）、`returned`、`unmergedCount`、`unknownCount`、`scannedCount`、`discardedExcludedCount`、`mergedExcludedCount`、`supersededCount`、`mergeLedgerState`、`discardLedgerState`、`nextCursor?` | 只读清单 |
| `dryRun` **[v2]** | —— | `taskId`* | `taskId`、`mergeable`、`conflicts[]{path, kind}`、`wouldMergeCommit?`、`scene` | §4.1（合并前探路；现役只能真合并撞 `merge_conflict`） |

### 2.8 其余编排域（结构同上，摘要）

| v2 工具 | 动作 | 现役工具名 | 参数 → 返回 | 备注 |
|---|---|---|---|---|
| `stratix_driver` | `status` | `stratix_driver_status`（`driver.ts:17`） | `instance?` → `[{instanceId, driver, updatedAt, external}]` | 驾驶者 = 项目编排权 |
| | `claim` | `stratix_driver_claim`（`:46`） | `instance`*、`driver`* → `{instanceId, driver, previousDriver, updatedAt, changed}` | **不是 `claim(characterId, executorName)`，没有 `lane_busy`，没有 `release`**（A2 L114 错） |
| `stratix_team` | `create` | `stratix_team_create`（`team.ts:966`） | `goal`*、`formation?`、`confirm?`、`instanceId?`、`idempotencyKey?` → 团队预览 / 建队结果 | 一句话建队 |
| | `bootstrap` / `wizard` | `stratix_team_bootstrap` / `stratix_team_wizard` | 一句话 + 行业模板 → 组合队形 + 护栏 + 建队事件流 | m33 R2 已合并（`server.ts:193`） |
| | `roster_create` / `roster_edit` / `roster_delete` | `stratix_character_create` / `_edit` / `_delete`（`character.ts:128` / `:462` / `:309`） | create: `name`*、`archetype?`、`persona?`、`skinId?`、`model?` → `characterId`…；edit: `characterId`*、`name?`、`persona?`、`contextEnabled?`、`model?`；delete: `characterId`* | 建档即上场，**没有 `field.deploy`**（A2 L113 的 deploy 不存在；「名册即战场」是现成事实） |
| | `registry` | `stratix_registry`（`tools/registry.ts:24`） | 无参 → `agents[]{kind, tier, installed, status, version}`、`characters[]{id, name, agentKind, model, level, online, unitId, roleId, channelLabelConsistency}`、`units[]{id, name, characterId, status, online}`、`totals`、`activeInstanceId` | 角色 id 在 `characters[].id`；执行体在 `agentKind` |
| `stratix_field` | `battlefield_snapshot` | `stratix_world_snapshot`（`world.ts:235`） | `filters?{domains[]}`、`limit?` → 计数 + 精简条目（units / tasks / missions / characters，characters 带 `model` 与 `pool`）、`truncated`、`server?` | 只读 |
| | `queue_status` | `stratix_queue_status`（`queue.ts:79`） | `instance?` → 排队清单 + 池在办/上限 | —— |
| | `copilot_status` | `stratix_copilot_status`（`governance.ts:1309`） | `instanceId?`、`wipLimit?` → `instanceId`、`ready`、`running{count, items[]}`、`wipOccupants[]`、`awaitingReview`、`blocked`、`done`、`inProgress`、`wipLimit`、`inProgressBasis`、`driver`、`latestDelivery`、`risks`、`riskCapabilities`、`gapLedger`、`requirementGates`、`needsYou{items[]{blockedKind, action, since, ageUnknown…}, counts, sources}` | `needsYou` 是「等人事项」清单（含拉取式任务的阻塞提问） |
| `stratix_ledger` | `usage_list` | `stratix_usage_list`（`usage.ts:117`） | `day?`（YYYY-MM-DD）、`limit?`、`instanceId?`、`groupBy?`（instance / character / task / project / pool）、`series?`、`days?` → `day`、`instanceId`、`groupBy`、`groups[]`、（series 时）`series[]` | **没有 `filter{missionId, characterId, taskId, since}`**（A2 L117 错）；只能分组不能按 id 筛。v2 filter 见 §4.11 |
| | `reconcile_report` | `stratix_reconcile_report`（`reconcile.ts:22`） | 无参 → 跨重启对账快照 | —— |
| `stratix_governance` | `review_submit` | `stratix_review_submit`（`pull.ts:1633`） | `taskId`*（kind=review 的评审任务）、`decision`*（approve / request_changes）、`findings`*[{severity, note, file?, line?}]、`note?` → `taskId`、`decision`、`findingsCount`、`note?`、`reviewer`、`reviewedAt`、`next` | **是 worker 动作**（评审者提交裁决）；裁决在评审任务 complete 时驱动**被评审任务**：approve ⇒ `pipeline.stage=review_passed`；request_changes ⇒ 返修（两轮用完进 needs_you）。A2 L118「只留评审记录，不改任务状态」错。编排面用它读回 ⇒ §4.9 |
| | `escalate_report` | `stratix_escalate_report`（`orchestration.ts:1164`） | `event`*（≤120）、`level`*（`copilot` / `human`）、`taskId?`、`context?`（≤500）、`driver?` → `status: delivered`、`level`、`event`、`taskId`、`deliveredTo`（human 时为落点文件）、`escalationFile`、`auditFile`、`at`、`by` | **没有 `escalateId`**，只有台账文件名；`level` 是 `copilot/human` 不是 `owner/ops`（A2 L118 / L131 错）。闭环设计见 §4.10 |
| | `eval_confirm` | `stratix_eval_confirm`（`eval.ts:96`） | `taskId`*、`decision`*（continue / rework / abort / approve_merge）、`driverId`*、`summary`*、`headCommit?`、`additionalAttempts?`、`additionalOutputEvents?`、`additionalCostUnits?` → 自循环新状态 + 预算 | 只认 `needs_driver` 的自循环；实现者不能自批。A2 写 `eval_confirm{evalId}` 错 |
| `stratix_executor` | `capability` | `stratix_capability_get` | 能力登记表读面 | `probe` / `verify` 不在缺省注册表 |
| `stratix_dispatch` | `policy_get` / `policy_set` | `stratix_dispatch_policy_get` / `_set`（`dispatch-policy.ts`） | get → 当前策略与来路；set{policy} → diff 预览 / 确认落盘 + 审计 | —— |
| `stratix_release` | `deploy` / `drift` | `stratix_release_deploy`（`orchestration.ts:1023`）/ `stratix_release_drift`（`release.ts:35`） | deploy → 重启 + health.commit 核对；drift → 落后合并清单 | —— |
| `stratix_project` | `register` / `list` / `update` / `archive` | `stratix_project_*`（`project.ts`） | 项目登记面 | —— |
| `stratix_context` | `append` / `compact` / `get` | `stratix_context_append` / `_compact` / `_get` | append{text} / compact / get | `context_capacity_exceeded`（2000 码点） |
| `stratix_label` | `define` | `stratix_label_define`（`labels.ts`） | `{name, appliesTo}` 加 / 移除 / 列 | `unknown_label` |
| `stratix_vision` | `describe` | `stratix_vision_describe` | `{imagePath, question, model?}` | 白名单内截图给视觉模型 |

---

## 3. Worker 运行时视图 [worker]

### 3.1 `stratix_work`

| 动作 | 现役工具名 | 参数 | 返回（`data`） | 错误 / 备注 |
|---|---|---|---|---|
| `claim` [现役] | `stratix_task_claim`（`pull.ts:852`） | `wakeTicket?` / `workerId?`（二选一必给）、`claim?`（缺省 true；false = 只看候选）、`limit?`（1–3，仅候选视图）、`scopeToken?`、`driver?` | 认领：`taskId`（`task_id`）、`identity`、`workerId`、`workspace{path, branch, baseCommit}`、`spec`（SPEC 全文）、`delivery`（交付合同）、`verificationCommands`、`scopeToken`、`claimEpoch`、`leaseUntil`、`poll`、`heartbeat`（`task-service.ts:3796–3811`、`pull.ts:949–963`）；候选：`claim:false`、`candidates[]{taskId, title, kind, priority, waitingMs}`、`excluded[]`、`returned`、`total`、`truncated` | `no_claimable_task`（可重试）/ `claim_conflict`（可重试，`details.next_candidate`）/ `task_not_claimable` / `wake_ticket_invalid` / `wake_receipt_mismatch` / `driver_not_active`。**回执没有 `driverName`**（执行体来自角色绑定；§4.2 给出 v2 口径） |
| `heartbeat` [现役] | `stratix_task_heartbeat`（`:978`） | `taskId?`（带作用域令牌时可省）、`claimEpoch?` / `scopeToken?` | `taskId`、`status: running`、`claimEpoch`、`leaseUntil`、`leaseMs`、`heartbeat` | 租约缺省 15 分钟（`types.ts:737`）；过期 ⇒ `claim_epoch_mismatch` |
| `status` [现役] | `stratix_task_status`（`task.ts:4887`） | `taskId?`、`includeOutput?` | 同 §2.2 `status` | 自己任务的状态与 brief（brief 全文在 claim 回执的 `spec`） |
| `complete` [现役] | `stratix_task_complete`（`:1277`） | `summary`*、`commit?`、`taskId?` | `taskId`、`status`、`stage`、`commit`、`claimEpoch`、`identity`、`result{tool,args}`、`extraRw?` | 显式交付（回合结束不算交付）；G2 门禁在此跑，红 ⇒ `failed` |
| `fail` [现役] | `stratix_task_fail`（`:1395`） | `reasonCode`*、`detail`*、`taskId?` | `taskId`、`status`、`reasonCode`、`claimEpoch`、`identity`、`statusCheck` | 显式失败带原因码；触发 §1.4 处置 |
| `question` [现役] | `stratix_task_question`（`:1472`） | `question`*、`blocking`*、`assumption?`、`taskId?` | `taskId`、`event: task.question_asked`、`blocking`、`stage?`（blocking ⇒ `needs_copilot`） | `blocking:true` ⇒ `pipeline.stage=needs_copilot`，进 `copilot_status.needsYou`；回答由副驾 `steer` 给 |
| `review_submit` [现役] | `stratix_review_submit`（`:1633`） | 见 §2.8 | 见 §2.8 | 评审 worker 专用 |
| `report_progress` **[v2]** | —— | `taskId`*、`text`*（≤2000）、`wipCommit?`、`percent?`、`blocked?` | `taskId`、`progressId`、`at`、`sequence`、`wipCommit?` | §4.5 |

### 3.2 `stratix_task_ask_progress`（副驾动作，worker 只需知道它不暂停任务）

参数 `taskId`*、`by`*；按执行体能力走四条支路（活体旁支提问 / 活体只读尾部 / 死体验尸 / 回 stdout 尾部），回执带能力判定与支路、会话尾部。不改变任务状态。

### 3.3 域选配

- `stratix_camera`（enter_overview / exit_overview / center{x,y} / focus_unit{unitId}）：战场取景（camera 域 4 件，`server.ts:185`）。`stratix_vision_describe`：白名单截图看图。

---

## 4. 11 项增补的 API 设计（验收⑥）

每项：**缺口**（盲测出处）→ **现役源码现状**（文件:行）→ **v2 设计**（动作 / 参数 / 返回 / 错误）→ **迁移**。

### 4.1 ① 任务承接谱系一等化：continueFrom / 原子 handoff / reopen（缺口清单 L119）

- **缺口**：「保留 WIP 承接重派」只能靠 brief 文本约定；无原子 handoff（承接靠手工搬字 + 竞态窗口）；failed 任务无 reopen 翻案口。
- **现役**：`task.assign(continueFromTaskId)` 已是续 WIP 派单一等入口（`task.ts:2508`、prop `:2702`；UL L168）—— 基点只认旧单登记处的 WIP 快照提交，与 `workspace.baseRef` 互斥，续 WIP 预检整段跳过。**没有**：显式谱系字段、原子 handoff、`task.reopen`。
- **v2 设计**：
  - **谱系字段**（读面）：`task.status` 与 `task.result` 增 `lineage{fromTaskId?, toTaskIds[], rootTaskId, depth}`；`lineage.fromTaskId` = 本单 `continueFromTaskId`，`toTaskIds` = 以本单为基点的后继单。
  - **`task.retry{fromTaskId, characterId, carryWip=true, extraBrief?, missionId?, allowedPaths?, verificationCommands?}` → 原子承接**：一步 = 读旧单登记处 WIP 快照 + 封存旧工作区（`handoff.state: sealed`，旧单 epoch 作废、租约不可续）+ 建新单（基点 = 快照提交，分支 `stratix/<新 taskId>`，合同缺省继承旧单 `allowedPaths` / `verificationCommands`，可被参数覆盖）+ 新单直接 `assigned` 到点名角色。返回 `taskId`、`fromTaskId`、`baseCommit`、`branch`、`handoff{state, sealedAt, workspace}`、`status`。**原子性**：任一步失败整体回滚，旧单现场不动；错误 `illegal_transition`（`details.reason`: `wip_not_formed` / `old_task_still_running` / `lineage_cycle`）。
  - **`task.reopen{taskId, reason}`**：`failed` / `rejected` / `cancelled` → `queued`（不是 completed）；不建新单、`taskId` 不变、`lineage.reopenedAt` 记一笔；原合同原样复用。返回 `taskId`、`previousStatus`、`status`、`lineage`。编组侧：编组若因本单 `abort` 落 `cancelled`，reopen 任务**不**自动复活编组（墓碑不动），调用方需另建编组并把任务挂上去（`missionId` 参数可选改挂）。
- **迁移**：现役用 `task.assign(continueFromTaskId)`；v2 实施后 `retry` 成为主路径，`assign.continueFromTaskId` 保留为等价拼写。

### 4.2 ② halt–resume 配对 + 执行会话恢复判定（R2 共识 #3、#10；缺口清单 L124）

- **缺口**：mission halt 无配对 resume；interrupt / resume 副作用未定义；session 无机器可读恢复性判定。
- **现役**：`mission.halt` = 任意非终态 → **cancelled 墓碑**（`mission.ts:3655–3710`），不可 resume；叫停不停挂载任务。`session.interrupt` 只转互聊会话为 interrupted，停不住任务（`session.ts:335`）。
- **v2 设计**：
  - **`mission.halt{missionId, reason, maxWaitSec?, onTimeout?}` → `halted`（新相位，在办）**：在跑任务逐条转 `held`（执行会话 interrupt，现场保留：worktree / WIP 快照 / epoch 不作废）；排队任务冻结不派；返回 `missionId`、`previousPhase`、`phase: halted`、`heldTasks[]{taskId, previousStatus}`、`frozenTasks[]`、`audit`。`maxWaitSec` 到点按 `onTimeout`（`resume` / `cancel`）自动处置，缺省等人。
  - **`mission.resume{missionId, instruction?}` → `running`**：`heldTasks` 逐条回原态（`running` 的续跑可带 `instruction`），冻结任务解冻；返回 `missionId`、`previousPhase: halted`、`phase: running`、`resumedTasks[]`。
  - **`task.hold{taskId, reason?}` / `task.resume{taskId, instruction?}`**：单任务级配对（held ⇄ 原态），`held` 不计失败、不触发连坐。
  - **`session.diagnose{sessionId? | taskId?}` → `{alive, heartbeatAgeSec, resumable, recommendedAction, evidence[]}`**：`recommendedAction` ∈ `resume` / `steer` / `cancel_and_retry` / `wait`；判据只取事实（最近心跳、租约、会话尾部可读性），判不了如实 `resumable: unknown`。
  - 现役替代路径（实施前）：要「暂停后恢复」用 `mission.withdraw`（confirmed / running·零挂载 → pending，可再 confirm）或运营死因自动 `defer`；要「停但保留现场」用 `task.cancel`（在办撤单）+ `continueFromTaskId` 续派。`halt` 是终局动作，与 resume 语义互斥，**实施 v2 时须把现役 halt 改名 `mission.abandon` 或保留 halt=取消语义另立 `pause`** —— 建议后者：`mission.pause` / `mission.resume`，`halt` 维持取消留墓碑（与 UL L62 墓碑语义一致）。

### 4.3 ③ goal close + goal↔mission linkage（R2 共识 #4）

- **缺口**：goal 无 close / complete；goal 与 mission 无显式绑定，联动只能文本双写。
- **现役**：goal 挂在**任务**上（`stratix_goal_get(taskId)`，`goal.ts:83`），相位 `climbing / converged / stalled / aborted`；没有 close，没有 mission 关联。program 聚合叶子任务（`program.ts:87`），叶子经服务面挂入。
- **v2 设计**：
  - **`goal.close{taskId, summary}` → `phase: closed`**：显式收口（与 converged 自动收敛区分：closed 是人的决定，可带「为什么不再爬」）；返回 `taskId`、`phase`、`summary`、`closedAt`、`finalVersion`、`bestScore`。closed 后 `propose` / `advance` 回 `goal_not_climbing`。
  - **`goal.link{taskId, missionId}`**：任务上的 goal 与编组显式绑定（一任务一 goal，一 goal 可绑多编组）；返回 `taskId`、`missionId`、`linked: true`。`mission.status` 增 `goalRefs[]{taskId, phase, bestScore}`；`goal.get` 增 `linkedMissionIds[]`。`mission.complete` 守门可读 goal 相位（`stalled` / `aborted` 的 goal 挂着时提示但不拦）。
  - **`goal.unlink{taskId, missionId}`**：解除绑定，留审计。
- **迁移**：现役用 program 做目标层聚合；v2 的 link 落在任务级 goal 上，program 不变。

### 4.4 ④ 管线阶段 ↔ 任务绑定 + advance 拒因可查（R2 共识 #5；缺口清单 L118，三家共识）

- **缺口**：阶段与任务归属不可查；承接任务怎么挂进阶段 2 无接口；advance 被拒原因不可查、失败节点无替换解锁。
- **现役**：管线段 = 编组任务（`pipeline.ts:59–68`），段状态三值 `pending / active / done`，无失败态；`query` 只回 `segments[]{missionId, state}`；`advance` 幂等，激活被拒不返回结构化拒因（`pipeline.ts:197–205`）。任务↔编组绑定靠 `task.missionId`，阶段级绑定不存在。
- **v2 设计**：
  - **`pipeline.create{missionIds, stages?}`**：可选给每段 `stages[]{missionId, kind, title}`（kind 开放词表，如 `implement` / `review` / `release`）；不给则按现役只排 mission。
  - **`pipeline.attach{pipelineId, stageIndex, taskIds[]}`**：把任务显式挂进某段（任务 `missionId` 必须等于该段 mission，否则 `invalid_arguments`）。`task.enqueue` / `task.assign` 增 `stageId?` 等价参数。
  - **`pipeline.detach{pipelineId, stageIndex, taskIds[]}`**：换人 / 替换节点时先解绑。
  - **`pipeline.query` 返回增**：`segments[]{missionId, kind?, state, taskIds[], failedTaskIds[], readyToAdvance, blockers[]}`；`readyToAdvance` = 段内任务全终态且无 failed；`blockers[]` 列出挡门的 `{taskId, status, failureCode}`。
  - **`pipeline.advance{pipelineId, dryRun?}` 返回增 `blockedBy[]`**：激活被拒时 `blockedBy[]{reason: wip_full | dependency_unmet | gate_not_passed | stage_has_failed_tasks, missionId?, taskId?[], missingDependencyIds[]}`；`dryRun=true` 只算不激活。段内有 failed 任务 ⇒ `stage_has_failed_tasks`，处置路径 = `task.retry` 承接 / `task.reopen` / `mission.reopen` 后重派，或 `pipeline.detach` 把失败任务移出段再 advance。
- **迁移**：现役用 `mission.cancel` 叫停段挂编组让管线卡住、人工改排；v2 实施后按 `blockedBy` 走对应处置。

### 4.5 ⑤ worker 运行中 WIP 落账：report_progress + 任务级 checkpoint（缺口清单 L121；R1 共识 #7）

- **缺口**：worker 无运行中进度落账接口，副驾只能 `ask_progress` 看会话尾部；任务级 checkpoint 缺位（只有 mission 级）。
- **现役**：进度只能经 `heartbeat`（只续租，`pull.ts:1019`）与 `question(blocking:false, assumption)`（只记事件）；副驾侧 `ask_progress` 读会话尾部（`ask-progress.ts:61–84`）。
- **v2 设计**：
  - **`work.report_progress{taskId, text, wipCommit?, percent?, blocked?}`**（worker 视图）：写一条进度事件（`task.progress_reported`）并刷新心跳；`wipCommit` 非空时在登记处记「当前 WIP 提交」（承接时的基点候选，仍以终态快照为准）；`percent` 可选、不校验；`blocked:true` 等价 `question(blocking:true)` 的占位（不进 needs_you，只标色）。返回 `taskId`、`progressId`、`at`、`sequence`、`wipCommit?`。上限：每任务 200 条，超出淘汰最旧（`sequence` 单调递增）。
  - **读面**：`task.status` 增 `progress{text, at, wipCommit?, percent?, blocked?} | null`（最近一条）；`task.events{taskId, since?}`（v2 单任务时间线，替代现役 `task_events` 终态清单）返回 `progress_reported` / `checkpoint` / `steer_received` / `question_asked` / `question_answered` / `task_failed{by}` 等类型。
  - **`task.checkpoint{taskId, text}`**（编排面任务级留痕，R1 共识 #7）：返回 `taskId`、`checkpointId`、`at`、`checkpointCount`；进 `task.events`。
- **迁移**：现役用 `ask_progress` + `question(blocking:false)`；v2 后 worker 模板改调 `report_progress`。

### 4.6 ⑥ pendingAsk 结构化读回 + 待裁队列（缺口清单 L122）

- **缺口**：worker 问了什么读不到结构化字段；待裁队列筛不出。
- **现役**：`task.status` 已回 `pendingQuestion{text, assumption?, askedAt}`、`blocked`、`pendingQuestions[]`（合同提问，`task.ts:5028–5039`）；`copilot_status.needsYou.items[]` 列阻塞提问并带 `action`（`governance.ts:1327`）；`task.list` 无 `blocked` 过滤。
- **v2 设计**：
  - **`task.status` 增 `pendingAsk{id, text, askedAt, assumption?, options?[], escalateId?, blocking: true} | null`**（替代 `pendingQuestion`，加 `id` 与 `options`）；`task.get` 同。
  - **`task.list{filter{blocked?: true, pausedOn?: 'ask' | 'approval' | 'lease'}}`**：待裁队列一键筛出。
  - **`task.question{taskId, answer, escalateId?}`**（编排面）：= `steer(instruction=answer)` 的语义化拼写，返回 `mode: answered`、`clearedAsk{id, text, askedAt}`、`escalateId?`。
  - `task.events` 增 `ask_raised` / `ask_answered`。
- **迁移**：现役用 `task.status.blocked` + `pendingQuestion.text`，回答用 `task.steer(instruction)`；队列用 `copilot_status.needsYou`（`blockedKind=task_question`）。

### 4.7 ⑦ 双轨数据模型（R2 共识 #6）

- **缺口**：track 登记方式、胜负指定、synthesize 输入不明。
- **现役**（已有模型，`mission.ts:1134–1298`、`:1414–1490`；UL §5）：`dualtrack(missionId, tracks[{characterId, label}] 2–3, brief)` 原子派生 —— 每轨一条子编组 + 一条角色任务（`tracks[]{label, characterId, characterName, agentKind, taskId, unitIds, phase}`），`twins[[taskId, taskId]]` 两两配对；`dualtrack_synthesize(missionId, sections[{topic, adopted, sourceTrack?, reason}], decision, dissent?, madeBy?)` 逐议题记「采纳自哪轨」，落 `synthesis.json`（version 递增）+ `audit.jsonl`。**没有**：显式 `winnerTrack`、轨道状态聚合读面。
- **v2 设计（补齐）**：
  - `dualtrack` 返回增 `trackIds[]{trackLabel, missionId, taskId}`（轨道子编组 id 显式给出，现役要靠 `next.args.missionId` 推）。
  - `dualtrack_synthesize` 增可选 `winnerTrack?`（整轨胜出时记一笔；逐议题仍以 `sections[].adopted/sourceTrack` 为准，两者冲突 ⇒ `invalid_arguments`）。
  - `mission.status` 对双轨父单增 `dualtrack{tracks[]{label, taskId, missionId, phase, status}, twins[], synthesis{version, path} | null}`。
- **迁移**：现役模型直接沿用，v2 只增读面与 `winnerTrack`。

### 4.8 ⑧ 跨仓一等参数（R2 共识 #7）

- **缺口**：repo / writeAllowlist / 验收 cwd 无一等参数，无仓库授权面。
- **现役**：已有三处分散能力 —— ① `task.assign.workspace.targetRepo`（目标仓回执段 `targetRepo`，`task.ts:626–632`）；② `assetLanding`（素材类交付的跨仓落点登记，`types.ts:342` 起）；③ `extraRwPaths`（附加可写仓，UL L171）+ 项目域 `stratix_project_*`（项目 = 仓库检出 + 数据目录）。**没有**：`repository` / `writeAllowlist` / `acceptanceCwd` 这三个 A2 命名的参数（A2 L69）。
- **v2 设计**：
  - `task.assign` / `task.enqueue` 增 **`repository?`**（项目 id 或已登记仓别名，缺省 = 派单根所在项目）—— 它决定 worktree 基址与 `acceptanceCwd` 缺省值；**`writeAllowlist`** 作为 `allowedPaths` 的别名拼写（同一字段）；**`acceptanceCwd?`**（验收命令工作目录，repo-relative，缺省 = 检出根）。
  - **仓库授权面**：`repository` 必须是 `stratix_project_list` 在册项目，否则 `invalid_arguments`（`details.reason: repository_not_registered`）；`extraRwPaths` 指向的附加仓同样要在册。
  - 回执：`workspace` 段统一带 `repository`、`acceptanceCwd`。
- **迁移**：现役 `targetRepo` / `assetLanding` / `extraRwPaths` 保留为等价拼写。

### 4.9 ⑨ 治理枚举 + verdict 读回（R2 共识 #8）

- **缺口**：verdict / level / evalId 枚举缺失；approve 与 review_submit 双验收路径关系不明。
- **现役**（枚举见 §5）：评审裁决 `decision ∈ {approve, request_changes}` + `severity ∈ {blocker, major, minor}`（`src/core/review/verdict.ts:38–43`）；升级 `level ∈ {copilot, human}`（`orchestration.ts:1183`）；自循环确认 `decision ∈ {continue, rework, abort, approve_merge}`（`eval.ts:103`）。**没有**：副驾侧 verdict 读回动作（裁决随评审任务 complete 落被评审任务的 `pipeline.stage` 与 SPEC 附注，MCP 只能从 `task.result` / `task.status` 间接看）。
- **v2 设计**：
  - **`task.verify{taskId, acceptance[]}`**：编排面对一条 done 任务重跑一组验收命令（只读验收，不改相位），返回 `verdict`（pass / fail）+ `results[]{check, exitCode, passed, outputTail}`。
  - **`governance.review_get{taskId}`**：读被评审任务上的最新裁决 `{decision, findings[], note?, reviewer, reviewedAt, round}`；`round` = 返修轮次（上限 `MAX_GATE_ROUNDS`，超限进 needs_you）。
  - **分工口径（定稿）**：`task.approve/reject` = **执行计划**审批（awaiting_approval ⇄ running）；`review_submit` = **交付评审**裁决（驱动被评审任务的 `pipeline.stage`）；`task.verify` = 副驾**自验**；`delivery.merge` = 并回。四者互不替代。
- **迁移**：现役用 `task.result` 读 `g2` / `postMortem` 段。

### 4.10 ⑩ escalate 裁决闭环 + mission.events（R2 共识 #9；缺口清单 L120、L124）

- **缺口**：escalate_report ≠ 已通知 owner；如何拿回裁决无路径；mission.events 只写不读。
- **现役**：`escalate_report` 回 `status: delivered` + 台账文件名（`orchestration.ts:1138–1150`），**无 escalateId、无已读、无回执**；`task.question` 无 `escalateId` 关联；编组履历只有 `checkpoints[]`（`mission.ts:2699`）。
- **v2 设计**：
  - **`governance.escalate_report{event, level, taskId?, missionId?, context?}` → `escalateId`**（新增）：返回增 `escalateId`、`state: open`、`ask{text, options?[]}`、`createdAt`。`level` 词表不变（`copilot` / `human`）；`escalateId` 形如 `esc_<毫秒>_<序号>`，同时写台账行。
  - **`governance.escalate_get{escalateId}` → `{escalateId, state: open | acknowledged | answered, event, level, taskId?, missionId?, answer?, decidedBy?, decidedAt?, askedAt, acknowledgedAt?}`**。
  - **`governance.escalate_wait{escalateId, timeoutSec}`**：阻塞到 `answered` 或超时（超时回 `state` 当时值 + `timedOut: true`）。
  - **裁决落账入口**：owner 的回答经外部渠道回传后，由副驾调 **`governance.escalate_answer{escalateId, answer, decidedBy}`**（要求活跃 driver）落账；或 worker 提问时带 `escalateId`，副驾 `task.question{taskId, answer, escalateId}` 一次清两边。
  - **`mission.events{missionId, since?}`**：返回编组全履历事件（`phase_changed` / `checkpoint` / `task_settled` / `collateral_cancel` / `deferred` / `escalated` / `reopened`），游标分页。
- **迁移**：现役 escalate 只投递不回执 —— 调用方必须自己经飞书等外部渠道拿裁决，并在 `mission.checkpoint` 里手记因果；v2 后用 `escalate_wait`。

### 4.11 ⑪ usage_list.filter 增 taskId（缺口清单 L123，三家共识）

- **缺口**：usage 只能按任务分组、不能按 taskId 筛；mission / character 维度同样缺筛。
- **现役**：`usage_list(day?, limit?, instanceId?, groupBy?, series?, days?)`，`groupBy ∈ {instance, character, task, project, pool}`（`usage.ts:44`、`:142–173`）。
- **v2 设计**：增 **`filter{taskId?, missionId?, characterId?, since?, until?}`**；`taskId` 命中只算该任务（含其 `continueFromTaskId` 后继单可选：`includeLineage?: true`）；`missionId` 命中算名下全部任务；`since/until` 为 `YYYY-MM-DD`。与 `groupBy` 正交。返回增 `filter` 回显与 `matchedTasks`。
- **迁移**：现役用 `groupBy=task` 再人工找。

---

## 5. 枚举与 verdict 表（验收④）

| 枚举 | 取值 | 含义 | 触发路径 | 出处 |
|---|---|---|---|---|
| **review.decision**（评审裁决） | `approve` | 通过 | 评审 worker `review_submit`；评审任务 complete ⇒ 被评审任务 `pipeline.stage=review_passed` | `src/core/review/verdict.ts:38` |
| | `request_changes` | 返修 | 同上 ⇒ 被评审任务返修（findings 进 SPEC 附注）；返修轮用完（`MAX_GATE_ROUNDS`）进 needs_you | `verdict.ts:38`、`:10–11` |
| **review.severity** | `blocker` / `major` / `minor` | 必须返修 / 应当返修 / 建议项 | 每条 finding 必带；goal 打分按 -25 / -12 / -3 计负 | `verdict.ts:42`、`goal.ts:187` |
| **eval.decision**（自循环确认） | `continue` / `rework` / `abort` / `approve_merge` | 续跑下一轮 / 返工 / 停掉 / 批准合并 | 副驾 `eval_confirm`（只认 `needs_driver`） | `eval.ts:103` |
| **escalate.level** | `copilot` / `human` | 投副驾事件档案 / 落人类通道台账 + 落点文件 | `escalate_report` | `orchestration.ts:1169`、`:1184` |
| **goal.phase** | `climbing` / `converged` / `stalled` / `aborted` | 在爬 / 满分收敛 / 触顶 / 中止 | `goal_advance` 裁决 | `goal.ts:73` |
| **program.action** | `advance` / `converged` / `blocked-human-review` / `stalled` | 有叶子在爬 / 全叶子收敛且人审过 / 只差人点头 / 触顶或无叶 | `program_advance` | `program.ts:203` |
| **pipeline.segment.state** | `pending` / `active` / `done` | 没轮到 / 轮到了 / 段收尾 | `pipeline_query` | `pipeline.ts:136` |
| **task.pipeline.stage** | `queued` / `implementing` / `needs_copilot` / `lease_expired` / `review_passed` / `gates_passed` / `delivered` | 执行子阶段 | 认领 / 阻塞提问 / 租约过期 / 评审通过 / 门禁过 / 已交付 | `types.ts:708`（开放词表） |
| **failedDelivery.state** | `formed` / `none` / `unknown` | 快照已成形 / 零交付 / 判不了 | 失败结算时算 | UL L186 |
| **failedDeliveryVerdict** | `no_delivery` / `reviewable` / `unknown` | 没东西可复核 / 可复核 / 判不了 | `failedDeliveryVerdict()` | `failed-delivery-disposition.ts:246` |
| **disposition**（任务失败对编组的处置） | `abort` / `hold` / `defer_pending` / `awaiting_review` / `reassign` | 连坐中止 / 不连坐 / 退回 pending / 转待复核 / 通道病 | `missionDispositionForFailedTask` | `failed-delivery-disposition.ts:319–324` |
| **priority** | `P0` / `P1` / `P2` / `P3` | P0 最高，缺省 P2 | `mission.create` / `task.assign` | `mission.ts:323` |
| **steer.mode** | `answered` / `resume` / `restart` | 作为阻塞提问的回答落账 / 同会话续一轮 / 重发原合同 | `task.steer(instruction)` | `task.ts:5808` |
| **steer.deliveryOutcome** | `delivered` / `queued` / `bounced` / null | CLI 真接了 / 进 busy 重投队列 / 窗口耗尽退回 / 无结局可报 | 同上 | `task.ts:5815–5821` |
| **queueReason** | `character_busy` / `dependency_not_ready` / `instance_not_ready` / `unknown` | 角色执行位被占（会自动出队）/ 依赖没满足 / 副本未进入 / 没人会来出队 | `task.list(view=active)` 排队项 | `task.ts:4568` |
| **mission.phase** / **task.status** | 见 §1.1 / §1.2 | | | `types.ts:111`、`:202` |

**A2 枚举表的更正**：`governance.verdict = pass / fail`（A2 L130）源码不存在，评审裁决是 `approve / request_changes`；`escalate.level = owner / ops`（A2 L131）源码是 `copilot / human`；`character.state = idle / claimed / running`（A2 L132）源码战场单位只见到 `idle`，角色忙闲看 `registry.characters[].online` 与 `task.list` 的 `queueReason=character_busy`；`task.state = pending / assigned / running / held / done / failed / rejected / cancelled`（A2 L129）源码是 §1.2 六值；`mission.state = pending / running / halted / done / cancelled`（A2 L129）源码是 §1.1 七值、无 `halted`。

---

## 6. Runbook 四条（验收③）

每步写「动作(参数) → 看什么」。现役工具名按 §0.2 规则换算；**[v2]** 步骤在实施前用括号里的现役替代。

### R-派单

1. `driver.status(instance?)` → 确认自己是该项目的活跃 driver（`external` / `driver` 字段）；不是就 `driver.claim(instance, driver)`。
2. `team.registry()` → 拿 `characters[].id`（角色 id）与 `agentKind`、`online`；确认目标角色在线且绑定了执行体。
3. `mission.create(title, brief{requirements, acceptance, deliverables, constraints}, units?[角色 id 数组], autoConfirm:false, priority?, dependsOn?)` → 看 `missionId`、`phase`（pending）、`blockedByDependencies` / `blockedByGates`（有则先解依赖）。
4. `mission.confirm(missionId)` → 看 `phase`（running）；回 `token_budget_confirmation_required` 就评估后再 confirm 一次。
5. 需要拆子编组时 `mission.decompose(missionId, children)`；需要双轨时 `mission.dualtrack(missionId, tracks, brief)` 并对每条轨道子编组各做一次 `mission.confirm`。
6. `task.assign(characterId, prompt, missionId, workspace{baseRef?, branch?, targetRepo?}, allowedPaths, verificationCommands, forbiddenPaths?, timeoutMs≥1800000（沙箱）, idleTimeoutMs:0, continueFromTaskId?（返修承接）, idempotencyKey?, origin:"agent")` → 看回执**首行**：`rerouteNotice`（改道）、`taskId`、`status`、`missionId`、`workspace.branch`、`timeoutDefaultWarning`、`wipPreflight` / `gitignoreConflict` / `verificationOutputScope` 等告警键。被 `invalid_arguments` 拒 ⇒ 按 `message` 点名的预检修合同（写范围 / 验收命令引用 / 环境可执行文件）。
7. 拉取式场景改用 `task.enqueue(title, prompt, kind, delivery{allowedPaths, verificationCommands}, missionId)` → `taskId`（queued），由 worker `work.claim`。
8. `mission.checkpoint(missionId, note="已派 <taskId> 给 <角色>")` 留痕。
9. `task.wait(taskId, timeout:60000)` 循环直到终态，或 `task.events()` 每轮扫收尾面。

### R-收割

1. `task.result(taskId)` → 看 `status`（completed）、`g2.status=passed` 且 `verification[].exitCode=0`、`workspace.headCommit / baseCommit`、`links`。
2. 需要并回：`delivery.merge(taskId)` → 看 `status`（`merged` / `already_merged`）、`mergeCommit`、`source`。回 `dirty_tree` 先清现场；回 `illegal_transition` 看 `detail` + `scene`（合并失败现场保留，人工处理后重试）。
3. 不并回（探针 / 半成品）：`task.discard_delivery(taskId, reason)` → `status: discarded`；它不删分支和工作区。
4. `delivery.unmerged()` → 核对 `unmergedCount` 归零（本编组的任务不在 `items[]` 里；`verdict=unknown` 的要人工判）。
5. 编组已随任务 completed 落 `awaiting_review`（`mission.status(missionId)` 看 `phase` 与 `aggregation`）；复核通过 ⇒ `mission.complete(missionId)` → `phase: done`；回 `illegal_transition` 看 `hint`（父单下有未 done 子任务 ⇒ 先收子单）。
6. `mission.checkpoint(missionId, note="<taskId> 已并回 <mergeCommit>")`；后续 `release.drift()` / `release.deploy()` 视需要。

### R-连坐恢复

1. `task.result(taskId)` → 读 `failureCode` 与 `failedDelivery.state`（formed / none / unknown）、`g2` / `postMortem`。
2. `mission.status(missionId)` → 读 `phase`，对照 §1.4 处置表判定落在哪一档：
   - **`awaiting_review`**（崩溃改判 / 交付可复核）：交付 formed 且门禁不红 ⇒ `delivery.merge(taskId)`（默认档；显式 `mergeFailed:true` 等价）→ `source=delivered-from-failed`；然后 `mission.complete` 或 `mission.reopen(missionId, reason, taskId)` 续派返修。
   - **`pending`**（defer_pending：零交付 / 运营死因）：修环境（拉起车道 / 补额度 / 修验收环境）后 `mission.confirm(missionId)` 重派；零交付的单要重写 brief 的可交付部分。
   - **`running`**（hold：工作区 / 执行体 / 验收环境 / 战报缺失）：补齐后直接 `task.assign(characterId, prompt, missionId, …, continueFromTaskId=taskId)` 对同一编组重派。
   - **`cancelled`**（abort / reassign 连坐，墓碑）：终态不可 reopen —— `mission.create(同 title + 「(续)」, 原 brief, units, autoConfirm:true)` → 新 `missionId`；`task.assign(…, missionId=新, continueFromTaskId=旧 taskId)` 承接 WIP；`mission.checkpoint(新, note="承接自已取消编组 <旧 missionId>，死因 <failureCode>")` 留因果链。**[v2]** `task.retry(fromTaskId, characterId, missionId=新)` 一步完成承接。
3. 死因是 `write_scope_violation`（合同漏列）：`task.steer(taskId, by, allowedPaths[...], reason)` 对 failed 交付补授权并复验（不改相位）；再按上一步重派时把路径写进 `allowedPaths`。
4. 误判兜底：`mission.reopen` 只认 `awaiting_review`；其它相位的「误判」靠上面的承接路径，不改写旧单历史。
5. `mission.checkpoint(missionId, note="连坐恢复：<failureCode> → <处置> → <新 taskId>")`。

### R-卡单干预

1. `task.status(taskId)` → 先分四类：
   - `status=running` 且 `blocked:true` / `pendingQuestion.text` 非空（worker 阻塞提问，`pipeline.stage=needs_copilot`）⇒ 回答：`task.steer(taskId, by, instruction=<回答>)` → 看 `mode: answered`；**[v2]** `task.question(taskId, answer)`。
   - `status=running` 无进展（`outputActivity.lastOutputAt` 很久）⇒ 第 2 步。
   - `status=queued` ⇒ `task.list(view:"active")` 看该条的 `queueReason` / `blockingTaskId`：`character_busy` 等它自动出队；`dependency_not_ready` 先收上游；不要了就 `task.cancel(taskId, reason)`。
   - `status=awaiting_approval` ⇒ 看 `plan`，`task.approve(taskId)` 或 `task.reject(taskId, reason)`（驳回后 worker `resubmit`）。
2. `task.ask_progress(taskId, by)` → 看支路与 `tail`（配额耗尽 / 工具报错 / 上下文满了这类真因只在会话里）。
3. 能继续：`task.steer(taskId, by, instruction=<纠偏指令>)` → 看 `deliveryOutcome`：`delivered` 续跑；`queued` 等下一拍；`bounced` 按 `details.redeliveryHint` 重投或改走 `chat.send`。快到墙钟还在干 ⇒ `task.steer(taskId, by, timeoutMs=增量, reason)`。
4. 不能继续：`task.cancel(taskId, reason)`（在办撤单，不触发连坐）→ `task.assign(…, continueFromTaskId=taskId)` 换人重派；**[v2]** `task.retry`。
5. 需要人裁决：`governance.escalate_report(event, level:"human", taskId, context)` → 现役只拿到 `deliveredTo` 落点文件，裁决经外部渠道回传后 `mission.checkpoint` 手记；**[v2]** `escalate_wait(escalateId)`。
6. 编组级要停：`mission.halt(missionId, reason)` 是**取消留墓碑**（不可 resume，叫停不停挂载任务）；只想暂停 **[v2]** 用 `mission.pause` / `mission.resume`；现役要「停了还能再派」用 `mission.withdraw(missionId)`（零挂载时退回 pending）。

---

## 7. 采样约定

- `*` = 必填；`?` = 可选（缺省值已标注）；`[v2]` = 本文设计、源码尚无。
- 「返回」列写的是 `data` 的键；`poll` / `next` / `heartbeat` / `result` / `statusCheck` 这类导航键（`{tool, args, hint?}`）各动作都有，表中只在首次出现处列出。
- 源码现名 snake_case 的键，本文按 §0.4 R2 写成驼峰；引用源码行时给的是现名。
- `<...>` 占位符 = 上一步返回体里的 id 值。

---

## 8. 与 A2 骨架的差异清单（源码对照修订表）

| # | A2 表述（行） | 源码事实（文件:行） | B 版处理 |
|---|---|---|---|
| 1 | 写操作返回 `{ok, id, state}`（L12） | 信封 `{ok:true, data:{…}}` / `{ok:false, error:{…}}`（`envelope.ts:34–44`）；无泛型 `id` / `state` | §0.3–0.4 重写；id 具名三规则 |
| 2 | task 状态 `pending/assigned/running/held/done/failed/rejected/cancelled`（L28–L42） | `queued/running/awaiting_approval/completed/failed/cancelled`（`types.ts:202–208`） | §1.2 重写；v2 口径与现役口径分列（§1.3） |
| 3 | mission 状态 `pending/running/halted/done/cancelled`（L44–L54） | 七相位含 `draft/confirmed/awaiting_review`，无 `halted`（`types.ts:111–120`） | §1.1 重写 |
| 4 | `halt → halted`、`resume → running`（L46、L52） | `halt` = 任意非终态 → `cancelled` 墓碑（`mission.ts:3655–3710`）；无 `resume` 工具 | §2.1 按现役写；v2 配对设计 §4.2 |
| 5 | `reopen(→pending)`，仅终态可调（L52） | `reopen` 只认 `awaiting_review → running`（`mission-machine.ts:1081`、`mission.ts:4033`） | §1.1 M5 |
| 6 | 连坐恢复 `mission reopen → confirm`（L57–L62） | cancelled 不可 reopen；恢复靠 disposition 分档 + continueFromTaskId | §1.4 + §6 R3 |
| 7 | `create(units=[])` 一词两义（L69 vs L82） | `units` = 记名名单，非派单闸、非子任务（UL L75–84；`mission.ts:276–284`） | §2.1 唯一语义 + 三条路径更正 |
| 8 | `decompose(missionId, tasks[{title, brief}])`（L68） | `decompose(missionId, children 2–6 子编组, tokenBudgetThreshold?)`（`mission.ts:695–789`） | §2.1 |
| 9 | `assign(taskId, characterId, driverName)`（L70） | `stratix_task_assign(character, prompt, workspace, allowedPaths, verificationCommands, …)` —— 直接派单，无 `taskId` 入参、无 `driverName`（`task.ts:2489–2829`） | §2.2；执行体来自角色 `agentKind` |
| 10 | `approve` 允许对 failed 改判 → done（L94） | `approve` 只认 `awaiting_approval → running`（`task-machine.ts:240`） | §2.2；翻案路径 §1.3 |
| 11 | `question(taskId, answer)` = 副驾回答（L103） | `stratix_task_question` 是 worker 提问；回答走 `steer`（`pull.ts:1476–1487`） | §2.2 / §3.1 / §4.6 |
| 12 | `ask_progress` 使任务暂停 `pausedOn=ask`（L153） | 不暂停，读会话尾部（`ask-progress.ts:61–84`） | §2.2 / §3.2 |
| 13 | `list(filter{missionId, state, repository, characterId})`（L72） | `list(view, instance/project, driver, cursor, limit)`（`task.ts:4574–4586`） | §2.2；v2 filter §4.6 |
| 14 | `events(taskId, since?)` 单任务时间线（L76） | `stratix_task_events(taskIds?, cursor?)` 是终态清单（`orchestration.ts:394–411`） | §2.2；v2 时间线 §4.5 |
| 15 | `wait(timeoutSec)`（L77） | `wait(task_id, timeout 毫秒)`（`task.ts:4745`） | §2.2 |
| 16 | `pipeline.create{missionId, stages[{id,kind,title,brief}]}`（L106） | `pipeline_create(mission_ids[], title?)`（`pipeline.ts:55–80`） | §2.3；v2 阶段绑定 §4.4 |
| 17 | `program.create{goalId?, missions[]?}`（L107） | `program_create(goal_text, max_rounds?)`（`program.ts:87–110`） | §2.4 |
| 18 | `goal.propose(text) → goalId / advance(goalId) / get → {state, progress, linkedMissionIds[]}`（L108） | goal 挂任务：`goal_get(task_id)` / `propose(task_id, proposed_text)` / `advance(task_id, gate_result_ref)`（`goal.ts:68–209`） | §2.5；close/link §4.3 |
| 19 | `session.fork(spec)`、`get → {state, lastHeartbeatAt, taskId}`、`interrupt → 任务转 held`（L109） | 会话域是互聊会话：`fork(session_id, at_seq)`、无 `taskId` 键、interrupt 停不住任务（`session.ts:167–600`） | §2.6 |
| 20 | `team.roster_create` / `stratix_field.deploy`（L111–L113） | 角色三件是 `stratix_character_create/edit/delete`；无 deploy（建档即上场，`server.ts:165`） | §2.8 |
| 21 | `driver.claim(characterId, executorName)`、`lane_busy`、`release`（L114） | `driver_claim(instance, driver)` = 项目编排权接管；无 lane 概念（`driver.ts:46–59`） | §0.1 / §2.8 |
| 22 | `ledger.usage_list{filter{missionId, characterId, since}}`（L117） | `usage_list(day, limit, instance_id, group_by, series, days)`，无 filter（`usage.ts:142–173`） | §2.8；v2 filter §4.11 |
| 23 | `governance.review_submit{taskId, verdict(pass/fail), notes}` 只留记录不改状态（L118） | `review_submit(task_id, decision{approve/request_changes}, findings, note)` 是 worker 动作，裁决驱动被评审任务阶段（`pull.ts:1637–1650`） | §2.8 / §4.9 / §5 |
| 24 | `escalate_report` 返回 `escalateId`；`level = owner/ops`（L118、L131） | 返回 `status: delivered` + 台账文件名，无 escalateId；`level = copilot/human`（`orchestration.ts:1138–1150`、`:1184`） | §2.8；闭环 §4.10 |
| 25 | `eval_confirm{evalId}`（L119） | `eval_confirm(task_id, decision 四选一, driver_id, summary, …)`（`eval.ts:96–156`） | §2.8 |
| 26 | `character.state = idle/claimed/running`（L132） | 源码单位状态只见 `idle`；忙闲看 `registry.characters[].online` 与 `queueReason` | §5 更正 |
| 27 | `view_forbidden`（L14） | 无此错误码；worker 越权靠持有校验（`task_not_held`） | §0.7 |

**未在源码找到、按 v2 设计落节的 A2 动作**：`mission.resume`、`task.reopen`、`task.checkpoint`、`task.hold`、`goal.close`、`goal.link`、`field.deploy`、`driver.release`、`task.fail`（编排面主动标失败——现役只有 worker 的 `stratix_task_fail`；副驾要让任务失败走 `task.cancel` 或 `delivery.discard`）。`field.deploy` 与 `driver.release` 因语义不存在于源码模型，本文**不采纳**（§2.8 已说明）。
