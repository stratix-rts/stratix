# 设计：编组任务 quota 类失败语义 —— transient 挂起与原单重派

| 项 | 值 |
|---|---|
| 任务 | task_1797059453133_16 · mission_1797059201042_7 |
| 日期 | 2026-12-12 |
| 作者 | 试锋（dsh 通道） |
| 性质 | **纯设计，零代码改动** |
| 术语 | docs/UBIQUITOUS-LANGUAGE.md（「编组任务 / 任务合同 / 结果信封 / 门禁 G1–G5」） |
| 参照 | docs/MISSION-GOVERNANCE.md §9/§10、docs/MISSION-LIFECYCLE.md（相位呈现面） |

> 本单只定语义与落点，不改任何 `src` / `packages` 文件。文中所有 file:line 均出自
> stratix/task_1797059453133_16 分支工作区（HEAD a014f387）。

---

## 0. 现状与实证

**现状链路（任务 failed → 编组任务 cancelled 的判定链）**：

1. 角色任务到终态时，`task-service` 的收尾副作用调 `onMissionSettled`
   （src/app/services/task-service.ts:4269-4273）；
2. 本地模式组合根把 `failed` 一律映射成 `cancelMission`
   （src/app/main/main-entry.ts:2398-2401：`else if (record.status === 'failed') missionManager.cancelMission(record.missionId)`）；
3. 远程（gateway/service 进程）模式是同一判定的第二份接线
   （src/stratix-gateway/service/stratix-service.ts:615-621 → src/stratix-gateway/service/mission-report.ts:190-196：
   `report.status === 'failed' ? deps.mission.cancelMission(missionId) : null`）；
4. `cancelMission` 走引擎动作 `cancel`（src/core/mission/manager.ts:404-409 →
   packages/task-engine/src/mission-machine.ts:185-187），落终态 `cancelled`，墓碑保留。

**问题**：这条链对「为什么失败」全盲。2026-12-12 14:56 前后两条在途任务死于同一上游配额错误
（minimax 池 `failureCode=cli_error` 零改动；claude-code 池 429 同文案、死在验证阶段、有 WIP 提交），
两条都判 failed，两个编组任务被自动 cancelled，SPEC 与 checkpoint 作废，只能整单重建返修。

**已有但没被编组层利用的信号**（worker 侧早已存在）：

- 限流分类 `RateLimitKind = 'transient' | 'quota_exhausted'`（src/app/services/cli-transport/transport.ts:48）；
- 分类纯策略 `classifyRateLimitKind`：2056 / 结构化配额码 / 「配额语义+耗尽语义」文本
  （src/app/services/cli-transport/rate-limit-breaker.ts:55,64-72,85-103,147-151）；
- 配额冷却时长与来源可审计：`resolveQuotaRecovery` 优先级
  `resetAt > retryAfterMs > configured > default_unknown`（rate-limit-breaker.ts:243-270），
  缺省窗口 5 小时（:187）、封顶 24 小时（:190）；
- 熔断器 `createRateLimitBreaker`（src/app/services/task-service.ts:778）：
  冷却期拒单不 spawn，直接 `error{code:'rate_limited', retryAfterMs, rateLimitKind}`
  （task-service.ts:2690-2705）；真实限流当场开闸结算（:2736-2745）；
- 熔断状态可持久化恢复（src/app/services/rate-limit-breaker-store.ts:36-55，
  `cooldownUntil` 是绝对时刻）——该文件头注记的原话就是本单要治的病：
  「重启后同一通道再派 ⇒ 立刻 429 ⇒ failed，并把挂着的编组任务打成 cancelled」（:5-7）；
- 限流失败文本留证：失败原因追加「上游原文：<evidence>」行（task-service.ts:5163-5178），
  另有结构化 `RateLimitFailureEvidence { kind, retryAfterMs?, message, evidence? }`
  （:5186-5201，装配于 :5203-5213）。

**结论**：分类信号（kind）、恢复时间（retryAfterMs/cooldownUntil）、失败留证（上游原文行）三样都齐了，
缺的只是编组层的一拍：**把「基建没电」和「活儿干砸」分开处置**。

---

## 1. 失败分类学

### 1.1 判定的输入基座（不新增任务相位、不扩结果信封 schema）

判定只读**既有字段**：

| 字段 | 出处 | 说明 |
|---|---|---|
| `task.status` | packages/task-engine/src/types.ts:83-89 | 六态；判定只看 `failed` |
| `task.startedAt` / `endedAt` | types.ts:110-111 | 零改动判据（从未 start） |
| `task.output` 首句 | 收尾由 `taskErrorText` 组装 | `taskFailureCode` 靠首句前缀定 `failureCode`（packages/task-engine/src/result.ts:115-141） |
| `failureCode` | result.ts:84（信封字段） | 既有词表：`cli_error` / `verification_failed` / … |
| 限流留证 `RateLimitFailureEvidence` | task-service.ts:5186-5201 | service 进程内结构化证据（含 `kind` 与 `retryAfterMs`） |
| 熔断通道态 `RateLimitBreakerSnapshotChannel` | rate-limit-breaker-store.ts:36-47 | `lastKind` / `cooldownUntil` / `quotaFailures` |

`failureCode` 现有词表（result.ts:118-136 前缀映射）不动——本设计**消费**它，不扩它。
`cli_error` 本身**不构成** transient 判据（CLI 报错大多是真任务失败），必须叠加限流证据。

### 1.2 「transient 基建失败」判据（按优先级，命中任一即成立）

> 判据只认**失败原因语境**的文本与结构化证据，绝不读 agent 正文——
> 与分类器自己的口径同款：「文本判据只在错误语境里生效，agent 正文里提到 quota 不算」
> （rate-limit-breaker.ts:82-83）。

| # | 判据 | 字段与来源 | 例 |
|---|---|---|---|
| A | **限流终局证据** | 收尾时装配的 `RateLimitFailureEvidence.kind === 'quota_exhausted'` 或 `'transient'`（task-service.ts:5203-5213 只认 `code==='rate_limited'`） | 429 + `retryAfterMs`；2056 配额码 |
| B | **熔断期拒单** | 任务从未 start（`startedAt === null`）且 output 首句为「上游限流…」拒单文案，且收尾时刻落在某通道 `cooldownUntil` 窗口内（rate-limit-breaker-store.ts:41） | 冷却期快速失败，`error{rate_limited}`，零 spawn（task-service.ts:2690-2705） |
| C | **限流文案兜底** | `output` 首句命中 `QUOTA_EXHAUSTED_TEXT_PATTERNS`（rate-limit-breaker.ts:85-103）或含 `(2056)`（`extractParenthesizedCodes`，:163-170） | 「CLI 报错：上游限流（429）已达到 Token Plan 用量上限\n上游原文：…」 |

成立 ⇒ **transient 基建失败**：不是 worker 的错，也不是 SPEC 的错，重试有意义。
落点见 §2（挂起，不取消）。

### 1.3 「真实任务失败」判据

一切**不命中 §1.2** 的 failed：`verification_failed`、`write_scope_violation`、
`delivery_evidence_incomplete`、`idle_timeout`、`timeout`、`nonzero_exit`、
`spawn_failed`（环境问题但无恢复时间语义，走返修）、`aborted`（人为停止，
task-service.ts:5144-5151）……维持既有链 `failed → cancelMission → cancelled`（中止语义逐字不变，
对照 docs/MISSION-LIFECYCLE.md:92-93 对 mission_1796617843257_126 的既有裁决），
后续返修走**既有返修单流程**，本设计不碰。

### 1.4 边界案例裁决

| 边界案例 | 裁决 | 依据/理由 |
|---|---|---|
| **worker 误报**（agent 正文里说 quota，实际失败另有原因） | 不误挂：判据只读首句失败原因 + service 装配的结构化证据，正文不算 | 失败原因首句由 `taskErrorText` 组装（service 侧），不是 worker 自由输出；测试 T13 钉死 |
| **熔断期零改动任务**（连 spawn 都没发生） | transient 挂起；resume 重派时**只重派没跑过的任务**，同 SPEC 原样复用 | 判据 B 专管这条；阶段感知重派按 `startedAt === null` 区分（types.ts:110） |
| **部分交付后死亡**（有 WIP 提交，如 claude-code 那条死在验证阶段） | transient 挂起；worktree 与分支**不回收**，checkpoint 补一条挂起记录；resume 后重派同 SPEC，worker 靠 checkpoint 与既有分支续做 | 任务完成 ≠ 编组任务完成；挂起保留现场正是本单目的 |
| **分类证据缺失**（老任务、进程重启后只剩文本） | 判据 C 兜底（文本 + 2056）；连文案都不像 ⇒ 按真实失败走 cancelled，**宁可漏判不错放** | 漏判的代价 = 一次整单重建（现状）；错放的代价 = 一条真失败占着编组任务挂 5 小时 |
| **熔断器重启丢内存态** | 不影响挂起计时：`suspendedUntil` 记在编组任务上（独立于熔断器）；resume 时先问 `admit()`，仍拒 ⇒ 回 suspended 并顺延 | 快照恢复是尽力而为（rate-limit-breaker-store.ts:13-14「不猜、不自动迁移」） |
| **transient 挂起后同通道又挂一条** | 各自独立挂起，共用同一通道的恢复时刻；resume 排程按通道聚合（同配额组 `parseRateLimitQuotaGroups`，rate-limit-breaker.ts:293-342） | claude-code/minimax 共享一条熔断通道是既有事实（task_260） |

### 1.5 小结

| 维度 | transient 基建失败 | 真实任务失败 |
|---|---|---|
| 判据来源 | 限流证据（§1.2 A/B/C） | 其余全部 |
| 责任方 | 上游/基建 | worker 或 SPEC |
| 编组任务落点 | `suspended`（新相位，§2） | `cancelled` + 返修单（现状不动） |
| SPEC / checkpoint | 保留 | cancelled 墓碑保留，SPEC 由返修单重建 |
| 重试意义 | 有（配额会恢复） | 无（原样重跑还会砸） |

---

## 2. 状态迁移设计

### 2.1 核心决策：新增第八相位 `suspended`

在 `MISSION_PHASES` 词表（packages/task-engine/src/types.ts:29-37）追加 `'suspended'`，
编组任务动作 `MissionAction`（packages/task-engine/src/mission-machine.ts:22-40）追加两个：

- `{ type: 'suspend' }`：`running → suspended`；
- `{ type: 'resume' }`：`suspended → running`。

**why 新增相位而不是「留在 running + 挂字段」**：

1. **WIP 语义天然正确**。在制口径只数 `confirmed / running`
   （packages/task-engine/src/mission-queue.ts:52-53）。配额窗口 5 小时起步（rate-limit-breaker.ts:187），
   挂起的活若继续占 WIP，会把整个副本的就绪队列饿死整个窗口。`suspended` 相位让
   「不占 WIP、不进 ready」成为机制的默认，而不是每处读口记得跳过一个字段
   ——这正是 awaiting_review 先例的同一论证（mission-queue.ts:48-51）。
2. **状态语义显式建模**。MISSION-GOVERNANCE §9.1 的移植教训原文：「状态语义要显式建模，
   别只在服务层隐式表达」（MISSION-GOVERNANCE.md:92）。字段方案里「挂起」与「在跑」混在同一相位，
   resume/超时/看板裁决全要靠字段分辨。
3. **呈现面免费**。看板/`stratix_mission_status` 的相位过滤词表与相位机同一份
   （docs/MISSION-LIFECYCLE.md:86-88「相位词表与相位机同一份」），新词自动透传，只需补标签「已挂起」。

**why 只从 `running` 入边**：`draft/pending/confirmed` 还没有任务在跑（无失败信号），
`awaiting_review` 是等复核不是等配额——两者挂起都没有意义。一条入边，判定面最小。

### 2.2 相位语义（`suspended`）

| 口径 | 值 | 理由 |
|---|---|---|
| 终态？ | **否**（不进 `TERMINAL_PHASES`，mission-machine.ts:43 仍只含 done/cancelled） | 恢复后要回 running |
| 可移除？ | **否**（`canRemoveMission` 仍只认 draft/pending，mission-machine.ts:54-56） | 开工过的任务撤不掉，只能取消留墓碑 |
| 占 WIP？ | **否**（`inProgress` 不数它，mission-queue.ts:52-53 不改判定式、词表覆盖后天然排除） | 活儿不在 worker 手上 |
| 进 ready？ | **否**（ready 只收 pending，mission-queue.ts:57） | 挂起不是「可开工」 |
| 满足依赖？ | **否**（`isDependencyStatusSatisfied` 不含 suspended，mission-machine.ts:50-52） | 依赖方必须等它复活或取消 |

### 2.3 完整状态迁移表

既有边全部不动（对照 docs/MISSION-LIFECYCLE.md:47-58 文字版迁移表），只增三行：

| 迁移 | 触发者 | 引擎动作 | 前置条件 | 落点与伴随写 |
|---|---|---|---|---|
| **running → suspended** | 宿主：任务收尾判定为 transient（§1.2）时调 `suspendMission(missionId, reason)`（core 新方法，对称于 cancelMission，manager.ts:404） | `suspend` | 当前相位 = `running` | checkpoint 追加「因上游配额挂起：<分类>，预计恢复 <suspendedUntil 或 unknown>」；不删任何字段 |
| **suspended → running** | 宿主 resume 排程（§2.4）**或** 配额探针复活信号，经 `resumeMission(missionId)` | `resume` | 当前相位 = `suspended` **且** `admit()` 放行（§2.4） | checkpoint 记「配额恢复，原单重派」；随后以同 SPEC 派新任务（带同 `missionId`），checkpoint 记新任务 id（行为对称于 reopenMission 的记账，manager.ts:531-549） |
| **suspended → cancelled** | owner 手工 `stratix_mission_cancel`（最高优先，§2.7）；或挂起超时对账（§2.5） | `cancel`（既有动作，mission-machine.ts:185-187，无相位前置，天然放行） | — | 墓碑 + checkpoint 记取消原因（手工/超时）；返修走既有返修单流程 |

非法迁移（引擎 `illegal-transition` 拒绝，mission-machine.ts:146-148 终态先拒 + case 内相位守门）：

- `draft/pending/confirmed/awaiting_review → suspend`：拒绝；
- `running → resume` / `suspended → suspend`：拒绝；
- `suspended → done / settle / complete`：拒绝（done 只认 awaiting_review 的显式关闭，:180-184）。

**与「真实失败 → cancelled + 返修单」并存**：同一拍收尾，判定分流（§1.2）——
transient 走 `suspendMission`，其余走既有 `cancelMission`。两条路互斥且各有测试钉死（T7/T9）。

### 2.4 resume 触发与原单重派

**触发源两个**：

1. **retryAfter 到期**：挂起时记 `suspendedUntil = min(retryAfterMs/cooldown, 24h 封顶)`（取值即
   `resolveQuotaRecovery` 的产出，rate-limit-breaker.ts:243-270；封顶用 :190 的 24h 常量）。
   宿主排程器到点调 `resumeMission`。
2. **探针复活**：配额探针（背景实证里的 canary 池探针同类）在冷却期内成功跑通 ⇒ 视为提前复活，
   允许提前 resume。探针机制本身另单设计，本设计只承认它是 resume 的合法触发之一。

**resume 的硬前置：先问闸，后迁移**。`resumeMission` 在 `commit([{type:'resume'}])` **之前**
必须调该任务通道的 `breaker.admit(kind)`（拒单语义同 task-service.ts:2690-2705）：

- 放行 ⇒ 迁移到 running 并重派；
- 仍拒 ⇒ **相位不动**（返回 null，同 reopenMission 的静默口径，manager.ts:535-537），
  顺延 `suspendedUntil = now + admission.retryAfterMs` 并补 checkpoint。

为什么迁移前问闸：到期时刻只是预估，熔断器的 `admit()` 才是当前真相
（「文件是快照，不是第二真相源；裁决只在熔断器里」rate-limit-breaker-store.ts:10）。
没有这一拍，熔断器重启丢内存后（快照恢复失败 ⇒ 通道全通启动）resume 会立刻再撞一次 429。

**重派语义（同 SPEC）**：resume 后宿主按原任务合同重派——同 `missionId`、同 SPEC 文本与版本基线、
同写范围；对 §1.4「零改动」任务原样重发，对「部分交付」任务凭 checkpoint/分支续做。
`spec.notes` 追加一条挂起说明（SAC C07 的既有附注通道，packages/task-engine/src/types.ts:380-381），
版本随之递增——这是**附注**，不是新合同。

### 2.5 suspended 超时上限

- 上限常量：复用 `RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS`（24h，rate-limit-breaker.ts:190）——
  挂起不应比熔断器自身能表达的最长冷却更久。
- 超时处理：宿主定时对账扫描 `suspended` 且 `now > suspendedUntil + 上限` ⇒ `cancel`（墓碑），
  checkpoint 记「挂起超时，转返修」。**不自动重派、不自动返修**——超时说明恢复信号与排程都失灵了，
  该升级给人/副驾，不是机器硬闯。
- 缺省之外 owner 可配更短上限（配置项落宿主，不动引擎常量）。

### 2.6 owner 手工 cancel 的优先级

`stratix_mission_cancel` 对 `suspended` 恒可用（既有 cancel 动作无相位前置），
**优先级高于一切自动行为**：

- 手工 cancel 后，挂起排程器看到终态即跳过（`isTerminalPhase` 拦截，mission-machine.ts:146-148）；
- 熔断中途 owner 想放弃 ⇒ 立即生效，不等配额窗口；
- 与「awaiting_review 也可放弃」的既有口径一致（docs/MISSION-LIFECYCLE.md:62）。

### 2.7 迁移图（追加边加粗）

```
draft → pending → confirmed → running → awaiting_review → done
                     │            │  ▲            │
                     │            │  │            ├─ complete（显式关单）
                     │            │  └─ reopen ───┘（返修回路）
                     │            │
                     │            ├── **suspend（transient 配额失败）→ suspended**
                     │            │                       │     │
                     │            │      **resume（问闸放行/探针复活，原单重派）**
                     │            │                       │     │
                     │            │      cancel（owner 手工，最高优先）│
                     │            │      cancel（挂起超 24h 上限对账）│
                     │            │                       ▼     ▼
                     └────────────┴──────────────────► cancelled ◄── cancel（任意非终态）
```

---

## 3. 实现落点（本单不实施，仅指路）

### 3.1 分工总则

| 层 | 职责 | 不许做 |
|---|---|---|
| `@stratix-rts/task-engine` | 相位词表 + `suspend`/`resume` 动作 + 纯机判定；零 IO、零时钟（同 rate-limit-breaker.ts:10 的纯函数纪律） | 不 import 宿主/熔断器 |
| `src/core/mission` | `suspendMission` / `resumeMission` / 超时对账入口；resume 前置问闸经注入端口 | 不自建第二份判定 |
| `src/app/services/task-service.ts` | 收尾分流（§1.2 判定器）+ transient 证据传递 | 不改任务六态 |
| `src/stratix-gateway` | 远程模式同一接线的第二落点（stratix-service.ts:615-621 / mission-report.ts:190-196） | 不另写一套判定（「权威实现只有一份」口径，task-service.ts:129） |

### 3.2 `@stratix-rts/task-engine`

| 落点 | 改动 |
|---|---|
| packages/task-engine/src/types.ts:29-37 | `MISSION_PHASES` 追加 `'suspended'`；注释补相位链 `running → suspended → running` 与挂起语义 |
| packages/task-engine/src/mission-machine.ts:22-40 | `MissionAction` 追加 `{ type: 'suspend' }` / `{ type: 'resume' }` |
| packages/task-engine/src/mission-machine.ts:171-179 旁 | 新增两个 case：`suspend` 只认 `running`；`resume` 只认 `suspended`（对照 settle/reopen 的写法） |
| packages/task-engine/src/mission-machine.ts:43 | `TERMINAL_PHASES` **不动**（suspended 是在办） |
| packages/task-engine/src/mission-queue.ts:48-53 | 注释补一句「suspended 不计在制」（判定式无需改——它只数 confirmed/running）；如现有过滤是白名单则确认排除 |
| packages/task-engine/src/types.ts:266-277 | `TASK_TIMELINE_EVENT_TYPES` 是否追加 `suspended`/`resumed`：**建议追加**（时间线记「发生过什么」，挂起/复活是重要中间拍）；任务相位词表不动 |

### 3.3 `src/core/mission`

| 落点 | 改动 |
|---|---|
| src/core/mission/manager.ts:404-409 旁 | 新增 `suspendMission(missionId, reason)`：`commit([{type:'suspend'}])` + checkpoint |
| src/core/mission/manager.ts:531-549 旁 | 新增 `resumeMission(missionId)`：问闸端口注入（`admitGate?: () => {allowed, retryAfterMs}`）→ 放行才 `commit([{type:'resume'}])`；拒则顺延挂起时刻（纯数据字段，落在 mission 扩展或 checkpoint） |
| src/core/mission/manager.ts（接口声明区，:205/:211 附近） | 接口同步两个方法 |
| core 相位过滤词表/呈现 | `stratix_mission_status` 等读口透传新词（词表与相位机同一份原则） |

### 3.4 `task-service` / 组合根 / gateway

| 落点 | 改动 |
|---|---|
| src/app/services/task-service.ts（:4269-4273 附近） | 收尾分流：新增纯判定函数 `classifyTaskFailure(record): 'transient' | 'real'`（§1.2 优先级 A→B→C，证据取 `rateLimitFailureOf` 装配的 :5203-5213 与 `RateLimitFailureEvidence` :5186-5201）；transient 调 `onMissionSuspended`（新端口），其余 `onMissionSettled` 原样 |
| src/app/main/main-entry.ts:2398-2401 | 组合根接 `onMissionSuspended: (record) => missionManager.suspendMission(record.missionId, …)` |
| src/stratix-gateway/service/stratix-service.ts:615-621 | 同上接线（远程真相源） |
| src/stratix-gateway/service/mission-report.ts:190-196 | settled 三值裁决扩为：`completed → settle`；`failed + transient 证据 → suspend`；`failed 其余 → cancel`；非法回报仍走 :198-205 既有留痕 |
| 挂起排程（宿主新模块或并入现有对账） | 扫描 `suspended`：到期且 `admit()` 放行 ⇒ `resumeMission` + 原单重派；超 24h ⇒ cancel。放 src/stratix-gateway/service（远程跑任务的一侧，与 task-service 同进程真相） |
| MCP 工具 | src/stratix-gateway/mcp/tools/mission.ts:1377（`stratix_mission_cancel`）描述补「suspended 也可取消」；`stratix_mission_status`（:798）相位文案表补「suspended = 已挂起（上游配额，自动恢复中）」；新增只读 `stratix_mission_suspended` 列表工具（可选，P2） |

### 3.5 回归测试清单

新增 packages/task-engine/tests/mission-machine.quota.test.ts、src/app/__tests__/task-service-quota-suspend.test.ts；
扩充 src/core/__tests__/mission.test.ts、src/stratix-gateway/service/__tests__/mission-report.test.ts。

| # | 名称 | 断言 | 场景 |
|---|---|---|---|
| T1 | suspend 只认 running | `running→suspend` changed=true；`draft/pending/confirmed/awaiting_review→suspend` error=illegal-transition；`suspended→suspend` 拒 | 放行 1 / 拒绝 5 |
| T2 | resume 只认 suspended | `suspended→resume` changed=true 且 phase=running；`running→resume` 拒 | 放行 1 / 拒绝 1 |
| T3 | suspended 非终态不可撤 | `isTerminalPhase('suspended')===false`；`canRemoveMission` 对 suspended 为 false；`isActivePhase` 为 true | 拒绝（防误清） |
| T4 | suspended 不占 WIP 不进 ready | `buildMissionQueue` 含 1 条 suspended：`inProgress` 不计它、`ready` 不含它 | 放行（其余任务正常排队） |
| T5 | suspended 不满足依赖 | `resolveMissionDependencies` 对 suspended 依赖 satisfied=false；依赖方不解锁 | 拒绝（依赖方等待） |
| T6 | cancel 自 suspended 合法 | `suspended→cancel` changed=true、终态 cancelled | 放行（owner 手工） |
| T7 | quota 失败挂起 | `failureCode='cli_error'` + 证据 `kind='quota_exhausted'` ⇒ 调 `suspendMission`，phase=suspended，checkpoint 含「挂起」 | 放行 |
| T8 | 熔断拒单零改动挂起 | `startedAt===null` + 拒单文案 ⇒ transient 挂起，SPEC 原样保留 | 放行 |
| T9 | 真实失败不被误挂 | `verification_failed` ⇒ 仍 `cancelMission` → cancelled（判定分流互斥） | 拒绝（防错放） |
| T10 | 判据优先级 | 记录同时命中 B（拒单文案）与真实失败标记（write_scope_violation 前缀）⇒ 按真实失败 cancelled | 拒绝（A/B/C 短路序） |
| T11 | resume 问闸 | `admit()` 拒 ⇒ phase 仍 suspended、`suspendedUntil` 顺延、返回 null；放行 ⇒ phase=running | 放行 1 / 拒绝 1 |
| T12 | 挂起超时 | `now > suspendedUntil + 24h` ⇒ 对账后 cancelled、checkpoint「挂起超时」；未到期 ⇒ 保持 suspended | 拒绝（不自动重派） |
| T13 | worker 误报防线 | output 后续行含 quota 字样但首句 `交付验证失败：` ⇒ 真实失败 cancelled | 拒绝（正文不算数） |
| T14 | 原单重派同 SPEC | resume 后派的新任务带同 missionId、同 SPEC 基线、`spec.notes` 追加挂起说明；checkpoint 记新任务 id | 放行 |
| T15 | gateway 三值裁决 | mission-report：`failed`+transient 证据 ⇒ suspend；`failed` 无证据 ⇒ cancel；非法回报 rejected 留痕不变（mission-report.ts:198-205） | 放行 1 / 拒绝 2 |
| T16 | 词表同源透传 | `MISSION_PHASES` 含 `suspended`；world snapshot / `stratix_mission_status` 过滤词表同源不漏词 | 放行 |
| T17 | 手工 cancel 最高优先 | suspended + 熔断未解除 + `stratix_mission_cancel` ⇒ 立即 cancelled，排程器不再触碰 | 放行 |
| T18 | 重启丢熔断不炸挂起 | 快照恢复为 null（rate-limit-breaker-store.ts:13-14）时，suspended mission 原样保留、resume 仍走问闸被拒顺延 | 拒绝（不放行） |

---

## 4. 兼容性

### 4.1 `stratix_mission_cancel` 不受影响

- 引擎侧 `cancel` 动作零改动（packages/task-engine/src/mission-machine.ts:185-187，无相位前置），
  `suspended` 只是**新增一条合法来路**；draft/pending 语义、墓碑行为、`removeMission` 口径
  （canRemoveMission 仍只认 draft/pending）全部不变。
- 工具描述文案补一句（mission.ts:4「撤掉没开工的编组任务」→ 补「running/suspended 中止亦走此动作」），
  属文档性修改。
- **没有任何既有迁移被收紧**：本设计只加边（suspend/resume），不改不删既有边——
  不违反「不得放宽既有门禁」边界（门禁五条、G1–G5 全部原样）。

### 4.2 返修单流程不受影响

- 真实失败路径（failed → cancelled → 返修单）逐字不动；
  `reopenMission` 仍只认 `awaiting_review`（src/core/mission/manager.ts:535-537），
  **不复用也不改动**——suspended 的重派走新 `resumeMission`，两个「回到 running」语义不同源
  （reopen=返修回路；resume=基建恢复重派），混用会让检查点说不清自己是谁。
- 已 cancelled 的存量编组任务（含 2026-12-12 14:56 事故两条）**不迁移、不复活**，
  返修仍按既有流程整单重建。

### 4.3 MISSION-GOVERNANCE §9/§10 需随设计更新的段落

| 段落 | 更新内容 |
|---|---|
| §9（MISSION-GOVERNANCE.md:88-108） | 追加第 9 条：「基建失败挂起语义」——LRA 的「卡死恢复走唯一受控通道，不放开状态机」思想（:94 第 3 条）同样适用于 quota 类失败：`suspended` 是受审计的专用相位，resume 是受问闸约束的唯一恢复通道；并引用第 6 条 `needs_recovery` 显式状态先例（:97）。§9 其余条目不动。 |
| §10（:111-124） | 「认领仍走 G1/G2 与在制上限，空闲才接」（:117）补一句：**suspended 编组任务不占在制名额、也不可被认领新任务**（它不是空闲，是挂起）；自造任务三约束（:121）不受影响，但补注：给 suspended 编组任务自造「返修子任务」属于越权——恢复排程归机制管，不归认领者管。 |
| 关联文档（非 §9/§10，须同步） | docs/MISSION-LIFECYCLE.md：相位图（:40-49）、迁移表（:47-58）、`awaiting_review` 口径表（:62-74）各补 `suspended` 行；UBIQUITOUS-LANGUAGE.md §3 领域概念表补「挂起 / suspended」术语行（其规则第 1 条：新概念先进术语表，UBIQUITOUS-LANGUAGE.md:45）。 |

### 4.4 数据与信封兼容

- 任务六态（types.ts:83-89）、`TaskResultEnvelope.failureCode`（result.ts:84）词表零变化；
- 编组任务新增相位对老数据是纯增量：无 `suspended` 键即旧行为，读口按词表透传不炸
  （与 awaiting_review 当年同款兼容策略，types.ts:19-28 注释先例）；
- 挂起时刻/恢复来源的持久化：随编组任务检查点落（append-only，不改既有 checkpoint 语义：
  core 侧 `checkpointMission`，src/core/mission/manager.ts:239 声明 / :717 实现；引擎侧
  `appendMissionCheckpoint`，packages/task-engine/src/mission-machine.ts:191-202 的现成通道），
  不新开存储面。

---

## 5. 开放问题（交 owner/后续单裁决）

1. **suspended 上限**是否独立成常量（本设计借用熔断器 24h 封顶 `RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS`，
   rate-limit-breaker.ts:190）还是单独可配——涉及配置面归属。
2. **配额探针**的正式形态（触发方、频次、判定口径）：本设计只承认「探针复活」是 resume 的
   合法触发源之一；探针机制本身（含 canary 任务与熔断器的交互）建议另开一单。
