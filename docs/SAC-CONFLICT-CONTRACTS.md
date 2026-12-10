# SAC 冲突合同表
> **机器可读源**：[`docs/sac-conflict-contracts.json`](sac-conflict-contracts.json) —— 本文件由它渲染，**同源生成**：改合同改 JSON，再跑 `node scripts/sac-conflict-contracts.mjs render`，不要手改本文件。
> 来源：PLATFORM-DESIGN §5.2（specs/L3-conflict-contracts.md）；素材：2026-12-10 四组手解冲突 + R4/R5 评审跨切片 findings（reports/sac/FIX5/FIX6/INT-wave-a）。行号 @ 2026-12-11 基线（sac/l3-conflict-contracts 分支头），会漂移 —— 以锚点符号为准。
> 用法：解冲突前 `node scripts/sac-conflict-contracts.mjs show <file>`；解完后 `node scripts/sac-conflict-contracts.mjs check <file>` 逐项核对。合并列车（scripts/sac-merge-train.mjs）冲突时自动查表输出，无合同的文件按「需副驾裁决」停下。
> 版本 1｜生成于 2026-12-11｜共 7 份合同。
## 目录
| # | 文件 | 拥有段 | 让位规则 | 核对项 | 事故 |
|---|---|---|---|---|---|
| 1 | [`src/app/services/delivery-gate-service.ts`](#1-src/app/services/delivery-gate-service.ts) | 3 | 3 | 4 | 1 |
| 2 | [`src/app/services/wake-adapter.ts`](#2-src/app/services/wake-adapter.ts) | 3 | 3 | 3 | 1 |
| 3 | [`src/app/services/dispatch-pump-service.ts`](#3-src/app/services/dispatch-pump-service.ts) | 3 | 2 | 3 | 2 |
| 4 | [`src/app/services/task-service.ts`](#4-src/app/services/task-service.ts) | 3 | 3 | 3 | 1 |
| 5 | [`src/app/services/review-service.ts`](#5-src/app/services/review-service.ts) | 3 | 3 | 3 | 1 |
| 6 | [`src/core/dispatch/pump.ts`](#6-src/core/dispatch/pump.ts) | 3 | 2 | 3 | 1 |
| 7 | [`docs/MCP-SPEC.md`](#7-docs/mcp-spec.md) | 2 | 3 | 5 | 2 |
## 1. `src/app/services/delivery-gate-service.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| archiveReworkWorkspace（:358-388）与整个「返修归档」语义：git worktree move 到 -r<attempt>（目录腾开）、分支原样保留、登记条目跟着挪（directory 改归档位、branch 字段不动）、挪不动只记问题按未归档处理 | FIX4a / C07（门禁侧拥有；评审侧只消费） |
| createGateCommandRunner 的沙箱 fail-closed 分支（:233-252）：bwrap 调不起 ⇒ 早退 { exit: null, timedOut: false, output: 「沙箱建立失败（fail closed…）」 }，位置在 return await new Promise(...) 之前的 async 函数体里 | FIX4a R3-04 / B06b（沙箱形状） |
| attempt 口径（:443 task.pipeline?.attempts ?? 1）与证据文件名形状 r<attempt>-<n>.log / gates.json / changed-files-r<attempt>-<n>.txt | C07 门禁侧（评审侧消费同一口径，不许另立） |
### 字段让位规则
- **fail-closed 早退位置**：沙箱建立失败的 return 必须留在 new Promise executor 之前 —— executor 里的 return 只退出 executor，外层 async 函数继续走到 spawn，Promise 永不 settle，且 noImplicitReturns 编译不过（2026-12-10 B06b×C08 手解实证，提交 a6ed3f95 收尾）
- **attempt 缺省**：archiveReworkWorkspace 的 attempt 参数两侧同口径 pipeline?.attempts ?? 1（门禁侧 :443 → 归档调用 :606；评审侧 review-service.ts:539）；合并后出现一侧写死 1 = 回到 R4-02 修前的病根（下一轮认领撞分支已存在 fatal）
- **workspace 合同改写守卫**：两侧同形状：归档成功（archived 非空）且 current.workspace 才写 baseRef/branch（门禁侧 :636-640；评审侧 review-service.ts:484-486 另加 roundOneHead !== undefined 守卫）；基点 = entry.headCommit ?? entry.baseCommit；两侧守卫都保留，合并不许互相「抹平」
### 合并后核对清单
- [ ] 门禁侧归档调用点（delivery-gate-service.ts:606）：attempt 传 :443 的同一读数
- [ ] 评审侧归档调用点（review-service.ts:539）：attempt 传 target.pipeline?.attempts ?? 1
- [ ] 两处 workspace 合同改写（门禁 :636-640 / 评审 review-service.ts:484-486）形状一致：archived && current.workspace（评审侧另加基点非 undefined）才写
- [ ] 归档去向附注两侧同一句式（「上一轮交付已保留：分支 X（HEAD yyy、目录 zzz）…」；评审侧少「；证据 …」—— 评审没有门禁证据路径）
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | B06b×C08 两切片同改 createGateCommandRunner，手解冲突时 fail-closed 早退被挪进 new Promise executor：return 只退出 executor，外层继续 spawn，Promise 永不 settle，noImplicitReturns 直接编译红 | 提交 a6ed3f95：早退移回 Promise 之前的函数体；killTree + detached（R3-06 杀整棵进程组）与箭头函数形状恢复保留 |
## 2. `src/app/services/wake-adapter.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| exec argv 形态契约（B06a）：buildOpenclawExecArgs(prompt, { cwd, model })（import :54、拼装 :576，来自 cli-transport/adapters/openclaw）—— 内层 exec 一个字节不改；沙箱只在外面裹 bwrap（:579-586），不碰内层 argv | B06a |
| WakeAdapterOptions 可选注入口字段族：env（:326）、onProcessExit（:335）、getTaskLink / setTaskLink / readTaskScore（E16，:341-351）、killRounds / retainTtlMs（:353-355）、onShiftUsage（L2，:362） | 共用扩展位（各切片只加不夺） |
| 开关解析段：STRATIX_SANDBOX_RO（:392 起，缺省开）与 STRATIX_SESSION_REUSE（:398 起，缺省 on）—— 显式 =0 才关，关的时候 spawn 形态与旧版逐字节一致 | B06b（沙箱）/ E14·E16（会话复用） |
### 字段让位规则
- **options 字段并存**：WakeAdapterOptions 字段冲突时双方都保留 —— 全部是可选注入口，互不排斥；合并把对方字段顶掉 = 那条切片的功能静默消失（B06b×FIX4b 手解实证）
- **测试 rig 桩形态**：wake-adapter.test.ts 的 rig()：env: patch.env ?? { STRATIX_SANDBOX_RO: '0' } —— 不传 env = 沙箱钉在关（旧 argv 形态断言用）；要测缺省开必须显式 rig({ env: {} })（空 env = 缺省开）。合并两边的 rig 改动时不许把缺省钉法改成另一种语义（FIX4b×B06b 实证）
- **secret 不变式**：wakeTicketSecret 只作票据召回键、只进 prompt，不进日志与事件（:276-280 注释即合同）—— 合并任何一侧都不得让 secret 进 logger
### 合并后核对清单
- [ ] B06b 用例口径：包裹后的 argv 摘出内层（innerInvocation），断言 inner.args 与 buildOpenclawExecArgs(...) 逐项相等 —— 内层一个字节不丢不改
- [ ] 组合根透传链（stratix-service → dispatch-pump-service → adapter）：onProcessExit / recallConsumedWakeTicket / onShiftUsage 三口都还在
- [ ] FIX6 N1 分工：泵退出上报绑定 recalled.consumedForTaskId ?? info.taskId —— adapter 只递 secret，改 adapter 不改这条分工
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | B06b×FIX4b 同改 WakeAdapterOptions 与测试 rig：options 字段族（env / onProcessExit）在冲突手解时互相顶掉；rig 的 env 缺省钉法被改成语义不同的形态，旧 argv 断言全挂 | 手解口径落成本合同：可选注入口并存全保留；rig 不传 env = 沙箱关、显式 { env: {} } = 缺省开，两种形态各自保留 |
## 3. `src/app/services/dispatch-pump-service.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| onProcessExit 接线（:536-568）：recallConsumedWakeTicket(secret) 召回 → claimEpoch 必带 → endPullTaskRound；endedTaskId = recalled.consumedForTaskId ?? info.taskId（FIX6 N1） | FIX4b R3-02 + FIX5 R4-03 + FIX6 N1（泵侧退出上报链，按合入顺序叠层） |
| reconcileBoundTickets（:634-656）回执绑定对账（错配 ⇒ 告警事件 + 撤票 + 绑定任务当拍重排）与签票 bindTaskId（:755、:769） | FIX5 R4-01 泵侧 |
| 端口声明：endPullTaskRound（:157-161，claimEpoch 必填）与 recallConsumedWakeTicket（:168-172）—— 结构化类型，不 import task-service | FIX4b / FIX5（端口形状归收修单，消费方组合根只透传） |
### 字段让位规则
- **退出上报载荷**：endPullTaskRound 的 claimEpoch 必填（R4-03 类型级关死）：不许合回「epoch 可选」的旧形状；召不回票（worker 没认领过）⇒ 跳过收尾记日志，不许不带 epoch 调
- **上报绑定任务**：endedTaskId = recalled?.consumedForTaskId ?? info.taskId（FIX6 N1）—— 首选被合法换成备选后按备选收尾；合并不许把这条回退成 info.taskId
### 合并后核对清单
- [ ] wake-adapter → pump：WakeProcessExitInfo.wakeTicketSecret 随上报走、不进日志（R4-03 不变量）
- [ ] task-service 端：endPullTaskRound 按 claimEpoch 做 fencing，epoch 对不上 ⇒ 过期轮归档 kept/stale_round + 轨迹日志，不改任务状态
- [ ] 绑定票错配链路：认领侧回 wake_receipt_mismatch（票不消费、worker 不受罚）+ 泵侧 reconcile 告警并重排绑定任务 —— 两侧常量同源（PIPELINE_STAGE_NEEDS_COPILOT）
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | R4 评审（R4-03）：泵进程退出上报只传 {taskId, outputTail} 不带 claimEpoch ⇒ endPullTaskRound 的 fencing 整段跳过，旧 worker 迟到退出把被重新认领后的新 worker 在办按 worker_exited_without_result 误收 | 提交 6407271f：claimEpoch 类型级必填 + 票召回（recallConsumedWakeTicket 按 secret 取消费时记下的 consumedEpoch）；召不回 ⇒ 不代收尾记日志 |
| 2026-12-10 | R5 评审（N1）：绑定票被合法换成备选任务后，退出上报仍绑定计划首选 info.taskId ⇒ 首选被误收、真正在办的备选没人收尾（租约过期挂在 running） | 提交 d293ba94：endedTaskId = recalled.consumedForTaskId ?? info.taskId，日志附注写明换票事实 |
## 4. `src/app/services/task-service.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| 绑定票认领校验（:3157-3167：绑定票错配 ⇒ wake_receipt_mismatch、票不消费、不当幂等命中；:2397-2403 票面 bindTaskId；:2004 错误码） | FIX5 R4-01 |
| goal 字段（:414-418 TaskGoal 快照类型；:1545-1548 随快照落库；:1691-1695 goalRounds 钩子；:3426-3435 门禁裁决回调 onGateOutcome） | E15 |
| persistTask / persistTaskStrict 落库钩子链（:1645、:1812-1817、调用点 :2765-2767 与 :2949-2950）—— L1 账本投影经这两个钩子出（storage 侧 syncTaskProjection 消费） | A1（钩子本身）/ L1（投影消费方）共用 |
### 字段让位规则
- **三方共改**：回执校验（FIX5）/ goal（E15）/ 投影同步钩子（L1）三方都有改动权；改动必须最小钩子化并在报告注明改了哪段 —— 不许整段重排共享函数（task-service 5400+ 行，任何整段重排都会把另外两方的锚点炸掉）
- **goal 快照落库**：goal 随任务快照走（:1548 ...(task.goal !== undefined ? { goal: task.goal } : {})），不动其他快照字段的次序与条件形状
- **persist 两口语义**：persistTaskStrict 失败必须抛错（A1 语义：认领提交前强一致）；投影跟写失败只告警（L1 fire-and-forget）—— 合并不许把两种失败语义互换
### 合并后核对清单
- [ ] 认领入口（:3157-3167）：needs_copilot 在办不顶掉绑定票认领（与泵侧同一常量）；无绑定票的幂等重问语义逐字不变
- [ ] goalRounds 三回调（onGateOutcome :3435 / onVerdictApplied approve+rework 两侧 / onRoundWithoutVerdict 评审任务失败）一轮只在一处记账
- [ ] persistTask（:2765-2767）与 persistTaskStrict（:2949-2950）两个调用点都在 —— 合并后确认没被对方的重构挤掉
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | R4 评审（R4-01）：认领侧幂等短路按「这个 worker 手上有在办」顶掉带票认领 ⇒ 绑定票的 worker 拿回等副驾旧任务的回执，新任务永远领不走 | 提交 bfd8576e：绑定票认领不把 needs_copilot 算占位；绑定票与在办错配 ⇒ 新错误码 wake_receipt_mismatch（MCP-SPEC 附录 A） |
## 5. `src/app/services/review-service.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| verdict 解析与消费：解析形状（:268-286 verdict / why: verdict\|unparseable\|review_failed）、暂存（:352）、approve 侧（:437-443）、request_changes 返修路径（:448-497）、评审任务失败（:499-513） | C08 + FIX5 R4-02 |
| recycleRetainedWorkspace（:520-546）：归档走 C07 同一份 archiveReworkWorkspace，attempt 与门禁侧同口径（:539），problems 如实返回 | FIX5 R4-02（消费 FIX4a 拥有段，不另立归档语义） |
| workspace 合同改写（:484-486）：archived && current.workspace && roundOneHead !== undefined 才写 baseRef/branch，roundOneHead = entry.headCommit ?? entry.baseCommit（:459） | FIX5 R4-02（与门禁侧同口径同形状） |
### 字段让位规则
- **attempt 口径**：评审侧 attempt = target.pipeline?.attempts ?? 1（:455 返修轮次、:539 归档参数），与门禁侧 delivery-gate-service :443 同口径 —— 不许写死 1（R4-02 修前病根）
- **workspace 合同改写**：与门禁侧同形状：archived && current.workspace && roundOneHead !== undefined 才写，不写 undefined 进合同；分支名取归档返回的 archived.branch（-r<attempt+1>），不自己另拼
- **归档失败口径**：归档未成 ⇒ 返修照常裁决 + problems 进「工作区回收有残留」日志 + 附注写「下一轮认领可能失败」—— 不绑架返修（R3-07 语义）；修前恒 return [] 使日志分支不可达，合并不许退回那个形状
### 合并后核对清单
- [ ] 返修下一轮 prepare：按改写后的合同 worktree add -b <合同分支> <原路径> <合同基点> 必须成功（R4-02 反例④钉住）
- [ ] 归档去向附注句与门禁侧同一句式（少「；证据 …」）
- [ ] problems 日志分支可达：recycleRetainedWorkspace 返回 { archived, entry, problems } 三件都被消费（:457）
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | C08 评审返修复用 archiveReworkWorkspace 时丢了返回值、没改写 workspace 合同、attempt 写死 1（review-service.ts:492 修前）⇒ 归档把目录挪到 -rN 但分支原样保留，下一轮 prepare 硬跑 worktree add -b <旧分支> 撞「分支已存在」fatal；recycleRetainedWorkspace 恒 return []，「回收有残留」日志分支不可达 | FIX5 R4-02（评审返修接上工作区合同改写）：接住 archived、roundOneHead = headCommit ?? baseCommit、改写合同、attempt 同口径（attempts ?? 1）、problems 如实上报 |
## 6. `src/core/dispatch/pump.ts`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| decide()（:825 起）并发位判法：claimedByWorker 统计跳过 needs_copilot（:851-859，PIPELINE_STAGE_NEEDS_COPILOT 从 ../task 导入）；loads = claimed + pending（:859） | B05 + FIX4b R3-10 |
| workerGroupsOf（:444-480）：pool 必填（FIX4b R3-08）—— pool-less 记录不产出池归属、不派并发位、计 invalid | B05（函数）/ FIX4b R3-08（pool 必填语义） |
| 配套 match.ts：池门十条按固定次序（pool_hint → pool_reserved → claim_grace → pool_throttled → pool_backoff → pool_breaker_open → pool_half_open → pool_full → pool_budget → pool_budget_reserved）、得分 scoreMatch（:499，固定权重 池 0.3/标签 0.2/档位 0.2/负载 0.15/最久没用 0.15）与排序 rankWorkersForTask（:619） | B05（提交 52b2e66a 落地，六道门 + 池门 + 得分） |
### 字段让位规则
- **core 改动最小化**：回执校验（FIX5 R4-01）的泵侧改动落在 decide() 的 claimedByWorker 统计与 service 层 reconcile —— 不动 match.ts 的池门次序与得分权重形状；core 侧改动一律最小钩子化并在报告注明
- **口径同源**：决策侧与 match 侧口径一致：invalidWorkers 计数与 workerGroupsOf 的 invalid 同源（R3-08「不可被 match 选中」含决策面）；needs_copilot 排除在 pump.ts 与 task-service 认领侧用同一常量 PIPELINE_STAGE_NEEDS_COPILOT
### 合并后核对清单
- [ ] match.test.ts 的池门次序断言与 pump.test.ts 的并发位断言都绿 —— 池门十条固定次序没被重排
- [ ] needs_copilot 排除三处同源：pump.ts decide() / task-service 认领侧 / 组合根并发位读数
- [ ] pool-less 记录在决策侧（invalidWorkers）与 match 侧（不产出池归属）两头都挡住
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | FIX4b 的 R3-08/R3-10 与 B05 既有池门/并发位判法同段（workerGroupsOf 与 decide() 的 claimedByWorker）：池规则与并发位判法都住在 core 泵，只改 match.ts 会造成决策侧与 match 侧口径不一致 | FIX4b 报告 §波及：core 侧两处（workerGroupsOf 跳过 pool-less / decide() 排除 needs_copilot）与 service 层缺省池兜底同单落地，两侧口径同源 |
## 7. `docs/MCP-SPEC.md`
### 拥有段
| 区域（锚点符号为准，行号会漂移） | 所属切片 |
|---|---|
| §5.5 版本演进记录（标题 :2945、表头 :2949 起，本表按版本倒序、只追加）：每次工具面变更新增一行，旧行不改、不删、不重写 | 全体切片共用 —— 后合入方负责撞号重编号 |
| 抬头状态行的 Spec 版本、§2 工具条目、§3 只读/写面清单、§4.2 动词域表、附录 A 错误码总表 | 新增方在自己的条目行内维护（行内自引用的版本号一并归它管） |
### 字段让位规则
- **版本号单调递增**：版本号按合入顺序单调递增；并行分支各写版本号撞号时，后合入方重编号为自己的合入序位，并全文替换行内引用（E15×FIX5 撞号实证：E15 标 v1.37 与 FIX5 的 R4-01 行相撞，FIX6 重编号 v1.37→v1.41 共 9 处）
- **新条目区合并**：两条分支都在同一区插新节时，git 按形同实异的行（inputSchema 抬头 / json 括号）切成交错小块，逐块「两边都要」会把两份 schema 拼进同一代码块 —— 改整区重建：公共前缀 + 先合分支整区 + 后合分支整区 + 基线收尾 + 公共后缀（INT-wave-a 原则 4）
- **追加内容取舍**：两边都是追加的都留，先后按合并顺序（先合的在前）；件数 / 版本号 / 节号 / 排序位按合并后的实际值改（INT-wave-a 原则 1-2）；错误码行的次序：新码排在 internal_error 之前、task_scope_violation 保持末位（A3 registry.test.ts 钉住）
### 合并后核对清单
- [ ] grep 全文旧版本号残留 —— 行内引用要逐处替换，不能只改演进表行（FIX6 清了 9 处 v1.37→v1.41；另有 5 处 v1.37 是 FIX5 R4-01「回执唯一绑定」的历史锚点，按评审要求原样保留）
- [ ] 抬头状态行 Spec 版本与 §5.5 表顶最新行一致
- [ ] 工具件数与 tools/list 位次三处对齐：registry.test.ts / transport.test.ts / character-edit.test.ts（character-edit 里有全局 registry.size 断言）
- [ ] 错误码目录（envelope.ts MCP_ERROR_CATALOG）↔ 联合类型（types.ts McpErrorCode）↔ 附录 A 三处同序
- [ ] 切片报告（reports/sac/*.md）里引用的 SPEC 版本号同步（E15 报告 :97 即此类）
### 已知冲突事故
| 日期 | 事故 | 解法 |
|---|---|---|
| 2026-12-10 | E15 与 FIX5 并行收修各写版本号：E15 全文标注 v1.37，与演进表里 FIX5 R4-01（回执唯一绑定）已占的 v1.37 相撞 | 提交 c3644038（FIX6 评审 minor）：E15 版本标注 9 处 v1.37→v1.41 重编号，演进表 v1.41 行挪表顶（本表倒序）；FIX5 的 5 处 v1.37 锚点原样保留 |
| 2026-12-09 | wave-a 首轮集成：三条加工具的分支（A2/A0/A1）在各自分支上都把自己编号成 v1.26、§2.26 起，逐条合入时后合方全要让号 | INT-wave-a 原则 2：每合一条给后合的让号并全文替换行内引用（A2=v1.27 行内 9 处、A0=v1.28 16 处、A1 顺延）；同轮确立「新条目区整区重建」解法 |
## 维护口径
- 新增 / 修订合同：改 `docs/sac-conflict-contracts.json` → `node scripts/sac-conflict-contracts.mjs render` → 两个文件同一提交。
- 行号是「写当时的坐标」，会漂移；拥有段以函数名 / 段落锚点为准，行号只作落点提示。
- 撞了新的冲突且解法有普适口径 ⇒ 落一条 fieldRule；踩了旧坑 ⇒ 往 knownIncidents 追一行（date 用 ISO 日期）。
- 查表只提供信息、不裁决：没有合同的共享文件冲突，仍按列车语义停下叫副驾。
