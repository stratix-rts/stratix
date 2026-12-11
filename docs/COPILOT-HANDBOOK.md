# Stratix 副驾操作手册（Copilot Handbook）

> 面向读者：被引擎「叫副驾」事件唤醒的副驾 agent（通常是短命新会话，没有历史上下文）。
> 预算口径：**每次介入 ≤ 5 万 token、与历史无关**（DESIGN §12）—— 事件包只给最小事实，全文走任务的交付证据，不进包。
> 素材来源：[MCP-SPEC.md](MCP-SPEC.md)（v1.45）、[SAC-EVENTS.md](SAC-EVENTS.md)、[SAC-GATES.md](SAC-GATES.md)、
> [SAC-REVIEW.md](SAC-REVIEW.md)、[SAC-MERGE-TRAIN.md](SAC-MERGE-TRAIN.md)、[SAC-CONFLICT-CONTRACTS.md](SAC-CONFLICT-CONTRACTS.md)、
> `src/core/needs-you/`。协议细节以 SPEC 为准；**文档与实现不一致时以代码为准并立刻修文档**（SPEC §5.4）。

## 目录

1. [副驾的角色与介入时机](#1-副驾的角色与介入时机)
2. [事件消费：copilot-events 与「需要你」收件箱](#2-事件消费copilot-events-与-需要你收件箱)
3. [goal 协作循环：看山 → 提案 → 推进（含人审节点）](#3-goal-协作循环)
4. [冲突裁决：列车停下叫副驾时](#4-冲突裁决列车停下叫副驾时)
5. [评审介入：stratix_review_submit 与 verdict 纪律](#5-评审介入)
6. [常见问答（FAQ）](#6-常见问答faq)

---

## 1. 副驾的角色与介入时机

### 1.1 副驾是什么

副驾是**编排与裁决者**，不是 worker。它站在专用 MCP 端点 `/mcp/copilot` 后面，服务端按白名单裁工具
（`src/stratix-gateway/mcp/copilot.ts`）—— 即使客户端配置被改也越不了界：

| 副驾能做 | 副驾不能做（白名单不开） |
|---|---|
| 入队拉取式任务（`stratix_task_enqueue`）、取消 / 查状态 / 查结果 / 等待任务 | **认领与续租**（`stratix_task_claim` / `_heartbeat`）—— 认领是 worker 的事 |
| 编组全流程（`stratix_mission_create / decompose / confirm / cancel / checkpoint / status / ready`） | **报结局与提问**（`stratix_task_complete / _fail / _question`）—— worker 的出口 |
| 调度配置（`stratix_dispatch_policy_get/_set`、`stratix_label_define`、`stratix_capability_get`、`stratix_worker_profile_set`） | **交评审裁决**（`stratix_review_submit`）—— 裁决是 worker 的出口，副驾 host 不挂评审口 |
| goal 爬山三件（`stratix_goal_get / _propose / _advance`）与 program 编组三件（`stratix_program_create / _get / _advance`） | 唤醒 / 派单泵的内部操作 —— 泵是自动的，副驾别抢跑（见 §3 防双记账） |
| 只读面：`stratix_world_snapshot`、`stratix_copilot_status`、`stratix_registry`、会话五件等 | |

### 1.2 两条「叫副驾」的通道

引擎叫副驾走**两条独立的通道**，接手前先把两边都看一眼：

1. **事件包档案**（事后账）：`GET /api/copilot-events` —— 各出口追加进 `<dataDir>/copilot-events.jsonl`
   的事件包流（§2）。回答「**刚发生了什么**」。
2. **「需要你」收件箱**（现场账）：`stratix_copilot_status` 的 `needs_you` 段（或 `GET /api/needs-you`）
   —— 六路「在等人」的事项从当前状态实时投影。回答「**现在谁卡在谁身上**」。

两条通道**不互替**：有的出口两边都发（`unmatched`），有的出口今天只走收件箱
（门禁转副驾 / 阻塞提问 —— 状态在，jsonl 写档出口未接线，见 §2.4），有的只走事件包
（goal 状态变化、扇出拦截）。**只看一边会漏。**

### 1.3 收件箱六类：各自该做什么

`needs_you.items` 每条带 `kind` / `blockedKind` / `title` / `detail` / `action { tool, args }` / `since`。
`blockedKind` 只有三种：**approval**（等批准）/ **question**（等回答）/ **decision**（等裁决）。

| kind | blockedKind | 在等什么 | 副驾该做什么（action 指向的工具） |
|---|---|---|---|
| `task_approval` | approval | 计划待批准 | 批准走 `task.approve`、驳回走 `task.reject` —— **注意：这两个在 MCP 侧还没有对应工具，是板上已立的缺口**；今天经由界面 / 后续切片处置 |
| `mission_confirm` | decision | 编组待确认开工 | `stratix_mission_confirm`（确认或拒绝）；被依赖挡住的（detail 带「被依赖挡住：…」先解依赖） |
| `requirement_gate` | question / decision | 需求澄清门 / 对照门没过 | `stratix_mission_status` 看门的问题与差距，补答或补差距后重走门 |
| `eval_loop` | decision（needs_driver）/ question（needs_human） | 自循环缺副驾或缺人 | `needs_driver` → `stratix_driver_claim` 先认领；`needs_human` → `stratix_copilot_status` 看详情 |
| `atlas_block` | decision | Atlas 段被挡 | `stratix_copilot_status` 看详情后裁决 |
| `task_question` | question | worker 阻塞在提问上 | `stratix_task_status` 看提问原文与假设；处置路径见 §2.3 与 FAQ 租约条 |

读收件箱的三个口径：

- `items` **最多 20 条**、按等待时长降序、`ageUnknown` 排最后，且**按类别保底取舍**
  （`mission_confirm` 上限 8、`atlas_block` 上限 4、其余不设小上限；不回填）—— 积压的类别占不满窗口；
- `counts` 统计的是**取舍前的全量**（六个键恒在）—— 判断积压看 counts，处理顺序看 items；
- `since` 只取实体上已有的时间戳，没有就 `ageUnknown: true`、`waitingMs: null` —— **不编造时间**
  （例如 `task_approval` 一律 ageUnknown，因为任务没有「进入待批准」的时间戳）。

### 1.4 事件包十种 kind：各自该做什么

| kind | 什么时候发 | 副驾介入动作 |
|---|---|---|
| `gates_exhausted` | 交付门禁两轮未过（`MAX_GATE_ROUNDS=2`），任务转 `needs_copilot` | 读 `context.gateSummary` 定位红在哪条；判是环境问题（→ FAQ 沙箱）还是交付问题（→ 改 SPEC / 收窄范围，经 mission / enqueue 重新安排） |
| `review_changes_overflow` | 评审打回超限（两轮返修用完） | kind 与拼装器已立；**今天仓库还没有生产出口**（评审返修上限的接线在后续切片）—— 见到即按返修超限处置：收窄 SPEC 或人工兜底 |
| `unmatched` | 排队超过时限仍无人可领 | 读 `context.unmatchedReason`（`tier` / `modality` / `label` / `pool` / `busy` / `mutex` / `family`）：能力没登记 → 补画像 / 词表；池满 → 调 `stratix_dispatch_policy_set` 并发；互斥 / 族冲突 → 改标签或拆任务 |
| `task_question` | worker 阻塞提问（`pipeline.stage = needs_copilot`） | 读 `context.question` 与 `reason` 里的假设；裁决后经任务处置通道回答（steer 通道今天还没有 —— 别让提问挂过 4 小时超时，见 FAQ 租约条） |
| `worker_exited_without_result` | worker 回合结束没有显式交付（按 failed 收尾） | 通常不用救任务本身（已 failed，会重排）；频繁出现时查 worker 环境（沙箱 / 模型连通） |
| `goal_accepted` | goal 改写被采纳（严格更优，version + 1） | 知会即可；`context` 带本轮 `goalScore / goalRound / goalVersion`，继续让它爬 |
| `goal_converged` | 门禁全绿 + 评审 approve（满分 100） | 爬山收敛，收尾确认交付 |
| `goal_stalled` | 轮次触顶仍未达标（如实上报，不假装收敛） | 接手看山（§3）：判断是目标定歪了（propose 收窄）还是能力不够（换池 / 降范围），别盲目重跑 |
| `goal_aborted` | goal 爬山被外部取消（CLI `stratix goal abort`） | 确认取消是预期动作；要重爬经 CLI `stratix goal set` 重新挂 |
| `fanout_blocked` | 任务树扇出超上限，入队被拒（W1：缺省深度 3 层 / 每层 8 个） | 读 `context.fanoutReason`（`depth` / `fanout`）与 `fanoutParentId` 找树上的位置：**裁决砍枝**（少派几个）或**提额**（`stratix_dispatch_policy_set` 的 `fanout` 段） |

> 出口接线现状（截至本手册落笔）：`unmatched`（泵）、goal 四 kind（goal-service `emitEvent` + CLI abort 直写）、
> `fanout_blocked`（入队扇出闸）是**在产**的写档出口；`gates_exhausted` / `task_question` /
> `worker_exited_without_result` 的 kind 与拼装器就绪、jsonl 写档出口未接线（这两路的状态事实今天经
> 「需要你」收件箱可见，见 [SAC-EVENTS.md](SAC-EVENTS.md) §4）；`review_changes_overflow` 无生产出口。

---

## 2. 事件消费：copilot-events 与「需要你」收件箱

### 2.1 轮询姿势（GET /api/copilot-events）

```
GET /api/copilot-events?limit=50
→ 200 { success: true, data: { events: [...], skipped: 0, limit: 50 } }
→ 503 { success: false, error: 'copilot-events archive not attached', code: 'unavailable' }
```

姿势纪律（读口实现：`src/stratix-gateway/api/routes/copilot-events.ts`）：

1. **`limit` 缺省 50、上限 500**（= 档案容量）；非整数 / 负数按缺省。要更早的事件就整档自读
   `<dataDir>/copilot-events.jsonl`（一行一份 JSON，最旧在前）。
2. **`events` 最新的在前**。轮询增量消费：记住上次见到的最大 `createdAt`（同毫秒内多条按数组次序），
   下次只取更新的。
3. **文件是真相，每次现读**——别的进程（CLI、泵）可能追加过。**不要**在长驻进程里缓存一份列表；
   副驾本身是短命会话，天然没这个问题。
4. **`skipped > 0` = 档案里有 N 行认不了**（坏行跳过并计数）—— 如实当作「档案有坏行」，
   **不要**当作「没有事件」。
5. **503 = 读口未附着**（宿主没建档案实例），不是「没有事件」。换个附着了档案的宿主或直接读文件。

```bash
# 典型接入：起会话先看最近 50 条，抓出未处理的事件
curl -s "http://127.0.0.1:<port>/api/copilot-events?limit=50" | jq '.data.events[] | {kind, taskId, title, createdAt}'
```

### 2.2 事件包字段解读

```
CopilotEventPacket = {
  kind,            // 十种之一（§1.4 词表）
  taskId?,         // 来源任务 id；输入没给合法 id 时无此键
  title,           // 人话标题；缺省「任务 <id>」
  reason,          // 人话原因：为什么需要副驾（一条以内，细节在 context）
  context: { ... },// 给新会话看的最小事实；恒在（可能为空对象）
  createdAt,       // 拼装时刻（毫秒）
}
```

`context` 是**按 kind 收窄**的，没给的字段**不出现键**（缺省 = 键不存在，不是 null / undefined）：

| 键 | 哪些 kind 会带 | 含义 |
|---|---|---|
| `specExcerpt` | gates_exhausted / review_changes_overflow / goal 四 / fanout_blocked（带 spec 时） | 任务规格摘录，**≤ 1500 码点**（按码点截，不切坏代理对）—— 全文去任务的交付证据里找，不进包 |
| `gateSummary` | gates_exhausted（恒带）、goal 四（有门禁证据的轮） | 门禁汇总人话，与交付证据里的 `gates.json` 同源 |
| `question` | task_question | worker 的提问原文（假设在 `reason` 里，格式 `…；worker 的假设：<假设>`） |
| `unmatchedReason` | unmatched | 调度不匹配的粗词（七值，§1.4） |
| `diffStat` | review_changes_overflow（给了才带） | 交付 diff 统计（`git diff --stat` 那一类） |
| `goalScore` / `goalRound` / `goalVersion` | goal 四 kind 专用 | 本轮分数（0–100）/ 轮次（从 1 起）/ 事件时 goal 版本。aborted、半轮、没有可信分数时不带对应键 —— **缺省即事实不存在，不冒充 0** |
| `fanoutReason` / `fanoutLimit` / `fanoutParentId` | fanout_blocked 专用 | 撞了哪条上限（depth / fanout）、上限值、被挂的父任务 id（砍枝砍哪条） |

### 2.3 两条通道的配合

推荐的接手顺序（任何一次介入都适用）：

```
1. GET /api/copilot-events        ← 刚发生了什么（事件包，最新的在前）
2. stratix_copilot_status          ← 现在谁卡在谁身上（needs_you 六路 + 调度/门禁/会话现场）
3. stratix_task_status { task_id } ← 单条任务的完整现场（phase / pipeline.stage / question / claim）
4. 动手（§1.4 / §3 / §4 / §5 的对应处置）
```

`task_question` 的处置提示：任务停在 `running` + `pipeline.stage = needs_copilot`，**租约巡检豁免**
（不会因租约过期被收），但**提问有 4 小时超时**（`questionTimeoutMs` 缺省，自 `askedAt` 起）——
没人回答 ⇒ 任务按失败收（`question_timeout`）。所以阻塞提问是收件箱里**时效最硬**的一类：先答它，
再做不阻塞任何人的事（goal 提案、策略调整）。

### 2.4 档案本身的三条事实

- 落盘：`<dataDir>/copilot-events.jsonl`，**只追加**，容量上限 **500 条**滚动丢弃最旧（超限才整档重写）。
- 旁路属性：追加失败只告警不阻塞主流程；**事件丢了不代表状态没变** —— 拿不准就回到状态面
  （`stratix_copilot_status` / `stratix_task_status`）核对，事件包是观测面，不是状态机。
- CLI 例外：`stratix goal abort` 是离线面（直写 SQLite、不经进程内 emit），它的事件由 CLI 直接追加
  同一份 jsonl —— 所以「网关没开」期间的 goal 取消事件也会出现在档案里。

---

## 3. goal 协作循环

### 3.1 两个爬山单位

| | task 级 goal（E15） | program 级 goal（W4） |
|---|---|---|
| 工具 | `stratix_goal_get / _propose / _advance` | `stratix_program_create / _get / _advance` |
| 爬山单位 | 一条任务 | 一族叶子任务朝同一目标（wave / 里程碑） |
| 收敛判据 | 满分（100 = 门禁绿 60 + approve 40） | **全部叶子收敛 + 人审节点通过**（分数不参与收敛判据） |
| 挂载 | `character_tasks.goal` 列（CLI `stratix goal set`） | programs 表（叶子经服务面 `attachTask` 挂入，不占工具位） |
| 共用词表 | `GoalPhase` 四值：`climbing / converged / stalled / aborted` —— **是 goal 自己的字段，不是任务相位**，任务状态词表一字不动 | 同左（`goal_phase`） |

单条任务的爬山用 goal 三件；一族任务朝同一目标收敛才用 program。两边都是：**干活的是 worker，
打分靠门禁 + 评审证据，采纳与裁决在状态机手里 —— 副驾不能既爬山又改山。**

### 3.2 循环：goal_get → 看山 → goal_propose → goal_advance

**① `stratix_goal_get { task_id }` —— 看山。** 纯只读。返回：

- `goal`：文本与 `version`、`phase`、`round` / `max_rounds`（缺省 5）、`best_score`；
- `trail_tail`：轨迹文件最近几行（每轮一条：`round / goalVersion / score / verdict / accepted / at`）；
- `pending_proposals`：暂存里等消费的提案数；
- `trail_file`：`<dataDir>/task-artifacts/<task_id>/goal-trail.jsonl`（没跑过轮 = tail 空，是常态不是错）。

看山要回答的两个问题：**山爬到哪了**（phase / round / best_score）和**为什么没爬动**
（trail 里连续 reject-keep = 干活轮没变好；`goal_not_climbing` = 已经终态，先看是 converged 还是 stalled）。

**② `stratix_goal_propose { task_id, proposed_text, rationale? }` —— 提案改山（只提案，不采纳）。**

- 什么时候提案：干完一轮发现**goal 文本本身**该改（方向要收窄 / 验收要改写）。
  goal 没问题、只是这轮没干好 ⇒ **不要**提案，下一轮照原文爬。
- 机制：提案进服务端暂存（进程内存、同一条任务只留最新一份 latest-wins、advance 即消费）；
  下一轮推进时状态机按**那轮的分数**裁决 —— `score > 0 且 > 历史最优`（严格更优）才采纳 `version + 1`；
  平分、更差、门禁红一律保留原文。**采纳权在状态机**，rationale 只给人看、不进分数。
- 终态 goal（converged / stalled / aborted）提案报 `goal_not_climbing`（details.phase）—— 没有轮次可消费。

**③ `stratix_goal_advance { task_id, gate_result_ref, review_verdict_ref? }` —— 推进一轮（交证据打分）。**

- 证据：`gate_result_ref` **必给** —— 这条任务自己的 `gates.json`
  （交付门禁落盘在 `<dataDir>/task-artifacts/<task_id>/gates/`，顶层要有布尔 `passed`）；
  `review_verdict_ref` 可选 —— C08 verdict JSON（`{ decision, findings, note? }`）。
  读不了 / 形状不对 ⇒ `goal_evidence_unreadable`（details.ref，换有效证据重试）。
- 打分口径（`src/core/goal/score.ts`，唯一实现）：

  | 事实 | 分数 |
  |---|---|
  | 门禁红 / 缺证据 | **0**（fail-closed，该轮直接不采纳任何提案） |
  | 门禁全绿 | 基座 **60** |
  | + 评审 approve | **+40**（= 100 满分 ⇒ `converged`） |
  | + 评审 request_changes | 逐条计负：blocker **−25** / major **−12** / minor **−3**，下限 0 |

- 裁决（`src/core/goal/hill-climb.ts`，唯一实现）：满分 ⇒ `converged`；轮次触顶 ⇒ `stalled`（如实上报）；
  有暂存提案且严格更优 ⇒ `accept`（version + 1，发 `goal_accepted` 事件）；其余 ⇒ `reject-keep`
  （只记轮次与最优分，**不发事件** —— 轮次事实在轨迹行里）。

**⚠ 防双记账（最重要的纪律）**：泵会在门禁 / 评审出口**自动**推进
（task-service 的 `onGateOutcome`、review-service 的 `onVerdictApplied` / `onRoundWithoutVerdict`、
总线 `task.failed` 按 0 推进 —— **一轮只在一个出口记账**）。`stratix_goal_advance` 是**手动补记 / 复现**的口：

- **别调**：任务在泵的常规流水里（证据刚落、泵马上会推进）—— 抢跑会双记账；
- **可以调**：泵漏了 / 服务重启丢了内存态 / 你拿着证据文件想立即看一轮裁决。

program 同款纪律：叶子结局上报（总线 `task.completed / failed / cancelled`）时 program-service 自动聚合，
`stratix_program_advance` 是人审后立即收敛 / 补记用的口。

### 3.3 人审节点（program）

program 的收敛 = 全部叶子 converged + `human_review.passed`。聚合裁决的优先序
（`src/core/goal/program-climb.ts`，泵同款）：

```
converged                ← 全叶子 completed + 人审已过
blocked-human-review     ← 全叶子已收敛但人审未过（phase 保持 climbing，只差人点头）
stalled                  ← 轮次触顶 / 无叶可爬且未收敛
advance                  ← 其余（有叶子在爬）
```

见到 `action: "blocked-human-review"` 时，副驾 / 人的人审流程：

1. `stratix_program_get { program_id }` —— 看叶子列表（id / 任务相位 / 最新分数信号）与聚合轨迹；
   **叶子无 goal ⇒ 不带 `score` 键**（没有分数信号 ≠ 0 分）。
2. 人审叶子们的实际交付（交付证据在各自的 task-artifacts，不在 program 里）。
3. 过了 ⇒ 写一份人审证据 JSON（**顶层布尔 `passed`**，可选 `at` 毫秒时间戳）到一个可读路径，
   调 `stratix_program_advance { program_id, human_review_ref }` —— `passed=true` 翻人审节点，
   下一轮聚合即 `converged`。不给 `human_review_ref` = 不动人审字段，只聚合叶子事实（补记用）。
4. 没过 ⇒ 把打回意见写进对应叶子的处置通道（别改 program 的 goal 混过人审）。

聚合分 = 有分数信号的叶子取平均（四舍五入、夹 0–100，没信号 = 0 fail-closed），**只记录、不裁决**。

---

## 4. 冲突裁决：列车停下叫副驾时

### 4.1 什么时候轮到副驾

合并列车（`scripts/sac-merge-train.mjs`）逐条合切片分支、每合一条跑门禁。**冲突不自动解**：
停下前先查冲突合同表，命中就把合同全文打进报告（§2 对应分支条目下），未命中打
**「无合同，需副驾裁决」**；然后 `git merge --abort` 把工作区还原干净。副驾（或人）据此解冲突，
解完**重跑列车**（幂等：已合入的分支自动跳过）。

查表只提供信息、**不裁决**：表缺失 / 破损按「全部无合同」处理并写明原因，不许被消费方猜。

### 4.2 读合同表（`scripts/sac-conflict-contracts.mjs`）

机器可读源是 `docs/sac-conflict-contracts.json`，人读件 `docs/SAC-CONFLICT-CONTRACTS.md` 由它渲染
（同源；改合同改 JSON 再 `render`，别手改 md）。四条命令：

```bash
node scripts/sac-conflict-contracts.mjs list          # 全部合同（7 份）与各自计数
node scripts/sac-conflict-contracts.mjs show <file>   # 打印该文件的完整合同（列车冲突输出同款格式）
node scripts/sac-conflict-contracts.mjs check <file>  # 解完冲突后逐项核对清单
node scripts/sac-conflict-contracts.mjs validate      # 校验表 schema + 合同文件在仓内真实存在
```

`<file>` 接受全路径，也接受唯一可判定的尾段（如 `review-service.ts`）；歧义时报错列候选。

一份合同的四个段，按这个顺序读：

1. **拥有段（ownership）**——文件的哪些区域归哪个切片所有。**认归属用锚点（函数名 / 段落说明），
   别按行号想当然**（行号是写当时的坐标，会漂移）。冲突块先判：这几行落在谁的拥有段里，
   归谁的那边为准。
2. **让位规则（fieldRules）**——两个切片都改了同一处时，哪个字段让哪个字段。这是**裁决的直接依据**：
   冲突块横跨两个拥有段时，逐字段按规则合，不按「谁后合入谁赢」。
3. **合并后核对清单（callSiteChecklist）**——解完冲突逐项核对（`check <file>` 就是它）。
   合并正确 ≠ 文本不冲突：次序断言、件数断言、同口径常量这类「合完才炸」的坑都在这里。
4. **已知冲突事故（knownIncidents）**——同一处别再踩。每条带日期 / 事故 / 解法；你眼前的冲突
   长得像某条事故，直接照解法合。

### 4.3 裁决流程（列车停下后）

```
1. 读列车报告（--out 那份 md）§2：冲突文件清单 + 每个文件的合同段（或「无合同，需副驾裁决」）
2. 有合同的文件：show <file> 再读一遍全文 → 按 §4.2 的顺序裁决
   无合同的文件：读两边切片的意图（各自 reports/sac/*.md），保两边语义、次序取稳
   （先例见 reports/sac/INT-wave-a.md 的合并原则）
3. 解冲突、提交合并
4. check <file> 逐项核对（清单里有可执行断言就真跑：件数断言、jest 定向套件、错误码段序）
5. node scripts/sac-conflict-contracts.mjs validate   # 动过表的话
6. 重跑列车（幂等，从没合的分支继续）
```

三条纪律：

- **没有合同的共享文件 ≠ 能乱合**——冲突时仍按「需副驾裁决」的口径认真判，
  判完如果发现解法有普适口径 ⇒ 落一条 fieldRule 进 JSON（同提交里 `render`）。
- **踩了旧坑**（knownIncidents 里的形状）⇒ 解完往 incidents 追一行（ISO 日期）。
- 当前表里的 7 份合同（2026-12-11）：`delivery-gate-service.ts`、`wake-adapter.ts`、
  `dispatch-pump-service.ts`、`task-service.ts`、`review-service.ts`、`core/dispatch/pump.ts`、
  `docs/MCP-SPEC.md`。**MCP-SPEC.md 的核对清单**值得单独记：版本号行内残留逐处替换（不只改演进表）、
  抬头状态行与 §5.5 表顶一致、工具件数三处对齐（registry / transport / character-edit 测试的
  `registry.size` 断言）、错误码目录三处同序（envelope.ts / types.ts / 附录 A）、切片报告里的
  SPEC 版本号同步。

---

## 5. 评审介入

### 5.1 评审链路与副驾的位置

```
交付门禁 gates_passed
  └─ 自动排一条评审任务（kind=review，requires: ['skill:review']，reviewOf 带实现者池/族线索）
       └─ 评审 worker 认领（跨模型：FIX3 族排除 —— 同族 worker 被调度拒；判不出族就不排除）
            └─ stratix_review_submit 交结构化裁决（暂存）
                 └─ 评审任务收尾交付（stratix_task_complete）时裁决生效：
                      approve         → 被评审任务 review_passed
                      request_changes → 被评审任务返修（findings 并进 SPEC 附注、工作区按 C07 同一份
                                        实现归档、workspace 合同改写为新分支+上一轮 HEAD、spec version+1、
                                        status=queued、认领 epoch+1、attempts+1；两轮返修用完进「需要你」）
                      裁决读不出 / 评审任务失败 → 被评审任务 needs_copilot（副驾介入点）
```

**副驾不交裁决**——`stratix_review_submit` 不在副驾白名单（裁决是 worker 的出口，副驾 host 不挂评审口）。
副驾的评审介入只有三种：

1. **裁决读不出**（评审 worker 没调 submit、交付摘要尾部也没有合法 verdict JSON）⇒ 被评审任务
   `needs_copilot`（unparseable）：人工补看这次交付，决定放行（重排评审）或打回；
2. **评审任务失败**（没交付就收场）⇒ 被评审任务 `needs_copilot`（review_failed）：**评审没做成 ≠ 被评审任务
   有问题**，别把打回记在被评审任务头上 —— 重排一条评审任务即可；
3. **评审打回超限**（`review_changes_overflow`）⇒ 收窄 SPEC 或人工兜底（§1.4）。

### 5.2 verdict 纪律（评审 worker 侧的合同，副驾据此判评审质量）

裁决的结构（`src/core/review/verdict.ts`）与纪律：

| 项 | 纪律 |
|---|---|
| `decision` | 只有两值：`approve`（交付过评审）/ `request_changes`（要改）。approve 时 `findings` 给空数组 |
| `findings` | ≤ 32 条；每条 `severity` + `note`（必填），`file` / `line` 可选。severity 语义：**blocker = 不改不能过；major = 应当改；minor = 可改可不改**。note ≤ 600 码点，写清在哪、什么问题、为什么 |
| `note` | 总体意见 ≤ 2000 码点；request_changes 时排在 findings 前给被评审任务 worker 看 |
| 生效时机 | submit 只做持有校验 + 结构归一 + **暂存**（挂评审任务的认领上，有界 64、满丢最旧）；评审任务**收尾交付**时才驱动被评审任务 —— 别提前假设裁决已生效 |
| 身份 | 两路：自报 `worker_id`（driver 授权）+ `claim_epoch`，或作用域令牌（`scope_token` 入参，令牌绑定的 epoch 缺省补入）。**不声明 wake_ticket** —— 票绑定在实现者任务的认领上 |
| 降级通道 | 没调 submit 也可以：交付摘要结尾放一份 `{"decision":...,"findings":[...]}` 的 JSON，服务读回解析（围栏 / 裸对象都收、last-valid-wins）；**解析不出不猜文本** ⇒ needs_copilot |
| 与 goal 的耦合 | request_changes 的 findings 就是 §3 打分表里的负分项（blocker −25 / major −12 / minor −3）—— 评审写 severity 时想清楚：它既驱动返修，也压爬山分数 |

错误码速查：`task_not_held`（不在办 / 别人名下）/ `claim_epoch_mismatch`（租约过期 epoch 已递增，重新认领后再报）/
`task_not_found` / `driver_not_active`（自报 worker_id 且 driver 不活跃）/ `invalid_arguments`（结构不合法，
含「不是 kind=review 任务」）。

---

## 6. 常见问答（FAQ）

### Q1（令牌）：副驾需要作用域令牌（st_…）吗？见到的各种 token 怎么分？

不需要。`st_…` 作用域令牌是给 **worker** 的：认领成功时签发（回执 `scope_token`），把调用约束到
「那一个任务 + 作用域白名单十件」。副驾在 `/mcp/copilot` 上的约束是**服务端白名单**，不用令牌。
三条边界值得记：

- 两种载体同一校验、**头优先**（`Authorization: Bearer st_…` > 入参 `scope_token`）；校验不过一律拒，
  **不退回无令牌的全权路径**（否则令牌过期反而权限变大）。
- 令牌有效期 = 租约时长 + 5 分钟余量；心跳续租同步续令牌（只延不缩）；epoch 换代时旧令牌一并吊销。
- 端点鉴权 token（A34，`STRATIX_MCP_TOKEN`）是**另一回事**：配了端点 token 的部署里 worker 的
  `Bearer st_…` 头会被传输层 401 —— worker 要么改带端点 token（对 scope guard 算 legacy），
  要么换入参 `scope_token` 载体。**端点 token 不要用 `st_` 前缀**（那是作用域令牌的保留形状，撞了必拒）。

### Q2（租约）：任务显示 running 但 worker 早没声了，租约怎么算？

三层口径：

- **在办任务**靠 `stratix_task_heartbeat` 续租；租约过期由巡检按过期收，认领记录标过期、
  `claim_epoch` +1，任务重新可领。旧 worker 迟到的交付 / 失败 / 提问 / 裁决全部被 epoch fencing 拒掉
  （`claim_epoch_mismatch`）—— 这是特性不是 bug：挡旧回合晚到的结局误伤新 worker。
- **停在 `needs_copilot` 的阻塞提问**是例外：**不计租约**（巡检豁免，认领与 epoch 保持有效）——
  但提问自 `askedAt` 起有 **4 小时超时**（`questionTimeoutMs`），没人回答按失败收（`question_timeout`）。
  所以「等人回答」不等于「可以无限等」（§2.3）。
- **副驾自己的操作不涉及租约**：enqueue / cancel / goal 三件 / program 三件都不做持有校验；
  副驾从不需要心跳。

### Q3（沙箱）：worker 报「只读文件系统」/ 门禁挂在 EROFS 上，怎么判？

worker 与门禁命令跑在 **bwrap 沙箱**里：根文件系统只读，只有白名单目录可写
（任务 worktree、`<dataDir>/tmp`、`/tmp`、worktree 自己的 git 目录 + 公共 git 目录）。
典型症状是**最后一刻才炸**：读、改文件都正常，直到写 worktree 之外的元数据（git index.lock、
`~/.npm` 缓存）才报 `Read-only file system` / `EROFS`。

排查顺序（[SAC-SANDBOX.md](SAC-SANDBOX.md) §3）：① 看 `STRATIX_SANDBOX_RO` 有没有被设成 `0`
（`0` = 回退整根可写，可用来复现对比）；② 看 worker stderr 尾巴，报错的路径就是漏掉的白名单项；
③ 对照 `pid-namespace-command.ts` 的 `defaultSandboxWritableDirs()`；④ 加洞要在报告里写明为什么
（白名单是安全边界，不是许愿池；目录必须已存在，否则 bwrap 整体起不来）。
门禁那一路另有环境收敛：沙箱里只有 `PATH / HOME / LANG / TMPDIR` + 命令自带的 `SAC_*`；
`TMPDIR` 钉在 `<dataDir>/tmp`。副驾自己**不在沙箱里**—— 它的 MCP 调用直接到网关；沙箱纪律只在
裁决 worker 失败原因时用得上。

### Q4（回滚）：合错了 / 交付坏了，什么会自动回滚、什么不会？

分三层，别混：

- **任务内返修（自动）**：门禁或评审打回 ⇒ 工作区回收归档（`worktree remove --force` → prune →
  `branch -D` → fs 兜底）、SPEC 附注追加失败摘要、`spec.version+1`、任务回 queued、认领 epoch +1。
  v1.39 起 workspace 合同改写为「新分支 + 上一轮 HEAD」—— 下一轮认领**在原路径从上一轮落点接着干**，
  不是从零重做。上一轮的工作没丢，进了归档分支（去向写在 SPEC 附注末尾）。
- **合并列车（自动还原）**：冲突或门禁红 ⇒ `git merge --abort`，工作区还原干净、**没有半截合并**；
  已合入的分支留提交（可人工回退）。中断后重跑幂等继续。
- **已经合进 master 的提交（没有自动回滚）**：列车全绿 + 终评 approve 才 push —— 推出去之后
  任何回退都是人工 `git revert`。事件档案是只追加滚动（500 条）：**旧事件被挤掉 ≠ 那件事被回滚**，
  状态以 store / 数据库为准。

---

## 附：相关工作文件速查

| 文件 / 位置 | 管什么 |
|---|---|
| [MCP-SPEC.md](MCP-SPEC.md)（v1.45） | 工具协议唯一权威：§2.31–2.37 worker 协议与评审、§2.38–2.40 goal 三件、§2.41–2.43 program 三件、§4.5 作用域令牌、§4.6 端点鉴权、附录 A 错误码总表 |
| [SAC-EVENTS.md](SAC-EVENTS.md) | 事件包形状 / 存档 / 读口 / 出口接线现状（§4 给集成者） |
| `src/core/needs-you/` | 收件箱投影（`needs-you-summary.ts`）与事件包拼装（`event-packet.ts`）—— 纯函数层 |
| [SAC-GATES.md](SAC-GATES.md) | 交付门禁：门禁表 / 证据 / 裁决（放行 / 返修 / 转副驾）/ 防注入边界 |
| [SAC-REVIEW.md](SAC-REVIEW.md) | 评审链路 / 跨模型硬规则 / verdict 协议 |
| [SAC-MERGE-TRAIN.md](SAC-MERGE-TRAIN.md) | 合并列车：流程 / 报告六节 / 边界 |
| [SAC-CONFLICT-CONTRACTS.md](SAC-CONFLICT-CONTRACTS.md) + `docs/sac-conflict-contracts.json` | 冲突合同表（人读件由 JSON 渲染） |
| [SAC-SANDBOX.md](SAC-SANDBOX.md) | 沙箱形态 / 白名单 / EROFS 排查 |
| `reports/sac/INT-wave-a.md` | 无合同冲突的人工裁决先例 |
