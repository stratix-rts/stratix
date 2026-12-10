# SAC 评审面（C08）：交付过门禁后自动派评审

> 状态：C08 切片实现（分支 `sac/c08-review`）；配套协议 `docs/MCP-SPEC.md` §2.37（v1.36）。
> 上游：交付门禁（C07，`reports/sac/C07-gates.md`）、能力登记与标签（A0）、调度族排除语义（FIX3）。

## 1. 这张文档管什么

SAC 交付链的前四环（认领 → 交付/失败/提问 → 门禁）解决的是「活儿做得成、守得住底线」；缺的一环是
「做得对的活，**质量**谁说了算」。本切片把评审接进同一条 worker 协议：

1. 交付门禁放行（`pipeline.stage = gates_passed`）后，**自动排一条评审任务**（`kind=review`，
   `requires: ['skill:review']`）—— 不需要人盯，也不需要副驾记一笔；
2. 评审 worker（**跨模型**：默认不在实现者的同族池里挑）认领、评审、用 `stratix_review_submit`
   交一份结构化裁决；
3. 评审任务收尾交付时，评审服务按裁决**驱动被评审任务**：approve → `review_passed`；
   request_changes → 返修（带 findings 重新入队）；评审没做成 → `needs_copilot`。

## 2. 数据模型

| 件 | 字段 / 语义 | 定义处 |
|----|------------|--------|
| 裁决 | `decision`（approve / request_changes）+ `findings[]`（severity blocker/major/minor、note、file?、line?）+ `note?`；上限 32 条、单条 600 码点、总 note 2000 | `src/core/review/verdict.ts` |
| 评审任务 | `labels = { kind: 'review', requires: ['skill:review'] }`；`reviewOf = { taskId, pool?, family? }`（实现者线索） | `src/core/review/review-task.ts` |
| 实现者线索 | `reviewOf.pool`（认领时的池）+ `reviewOf.family`（池的 modelFamilies；查不到登记表就只写 taskId —— **没依据不硬猜**） | 同上 |
| 暂存裁决 | 评审任务 id → verdict，有界 64、满了丢最旧；评审任务收尾时消费 | `src/app/services/review-service.ts` |

## 3. 链路

```
交付门禁 gates_passed
  └─ enqueueReviewTask（delivery-gate-service 追加的一次调用，fire-and-forget）
       ├─ 幂等：已有在途评审任务就不重排
       ├─ 线索：从 store 读被评审任务的认领（workerId → capabilityKey → 登记表 → 池/族）
       ├─ 入队：TaskManager.assignTask 入队分支（source='pull'，占位 pool:unclaimed）
       └─ 被评审任务打 reviewOf 补丁（同一次 setState）+ 落库

评审 worker：stratix_task_claim（requires skill:review 才领得到）
  └─ stratix_review_submit（裁决：结构校验在 core/review，持有校验复用 adjudicatePullTaskHolder）
       └─ 暂存

评审任务收尾（stratix_task_complete 交付 / 总线 task.completed|task.failed）
  └─ consumeReviewVerdict / consumeReviewFailed
       ├─ approve → pipelineAfterReviewApproved：被评审任务 stage=review_passed
       ├─ request_changes → 返修：note+findings 并进 SPEC 附注、回收保留的工作区、
       │    spec version+1、status=queued、认领 epoch+1、pipelineAfterGateRework（attempts+1）
       ├─ 裁决读不出（无暂存且摘要里没有合法 JSON）→ needs_copilot（unparseable）
       └─ 评审任务失败 → needs_copilot（review_failed：评审没做成 ≠ 被评审任务的问题）
```

## 4. 跨模型硬规则（FIX3 族排除的兑现）

评审任务带实现者的族线索；调度匹配（`core/dispatch/match.ts`）读到 `reviewOf.family` 后：

- **同族 worker 被拒**（`family_conflict`）：实现者的同族（同池 modelFamilies）不评审自己族的工作 ——
  这是跨模型评审的硬规则，不是偏好；
- **判不出就不排除**：`reviewOf` 只有 `taskId`（登记表查不到实现者）时**不排除任何族** ——
  调度不猜族别，宁可同族评审也不让任务卡死。

端到端用例：`src/app/__tests__/review-dispatch-e2e.test.ts`（真实 `enqueueReviewTask` + 真实
`TaskManager` 入队 + 真实 `matchTaskWorker`；用例一验「写的就是读的那份」，用例二验「没线索不排除」）。

## 5. 协议面（MCP-SPEC §2.37，v1.36）

- `stratix_review_submit`：`task_id` + `decision` + `findings` 必填；身份两路 = 自报 `worker_id`
  （driver 授权）或 `scope_token`（守门校验通过即身份）；**不声明 `wake_ticket`** —— 票绑定在实现者
  任务的认领上，评审服务收了票也无法做持有校验。
- 没调本工具也能交裁决：交付摘要尾部放一份 `{"decision":...,"findings":[...]}` JSON，服务读回时解析
  （`parseVerdictOutput`：围栏/裸对象都收、last-valid-wins、扫描有上限；解析不出不猜文本）。
- 错误映射：`not_review_task` 归 `invalid_arguments`（持有校验都过了、只是任务形状不对，details 带
  task_id/status）；`task_not_held` / `claim_epoch_mismatch` / `task_not_found` 复用附录 A 既有码。

## 6. 安全与拓扑

- 裁决是 **worker 的出口**：`stratix_review_submit` 不进副驾白名单；副驾 host 不挂评审口
  （`src/stratix-gateway/index.ts` 只挂公共 /mcp）。
- 持有校验先于 kind 检查：非持有者拿不到「这是不是评审任务」的形状信息（与结局三件同一口径）。
- 评审服务在组合根直建（`TaskService` 禁改）：store 与 `createTaskManager` 同源（core/runtime 的
  同一份 store），落库走 `taskEventToRecord` → service 的 `persistTask`，**不经 core 命令总线**。

## 7. 边界（本版不做）

- 返修轮上限沿用门禁的 `MAX_GATE_ROUNDS = 2`：两轮返修用完 → `needs_copilot`（人接手）。
- 评审任务的**再评审**（评审评审任务）不在本版：`enqueueReviewTask` 只认 `gates_passed` 的实现任务。
- 副驾人工评审（不走 worker）不在本版：`needs_copilot` 是兜底出口。
