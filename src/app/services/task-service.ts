/**
 * 文件职责：**角色任务执行服务**（task_037）—— 每角色 FIFO 队列、并发 1，把 core/task 派出的
 *   queued 任务经 CLI transport 执行完一个回合，并把相位回报给 core（start / complete / fail）。
 * 输入：core 总线上的 task.* 生命周期事件（task.queued 出队；TeamPlan evaluation lane 不进 FIFO，
 *   由执行单显式准备 worktree、开工并交给 EvalOptimizeLoopService，终态仍走本服务收尾；其余转发落库）；
 *   WorldState 快照（characters + detectedAgents，守门用）；注入的 transport 工厂。
 * 输出：core TaskManager 的相位迁移调用（写 WorldState.tasks + 单位忙闲派生 + 再发事件）；
 *   任务落库回调（tasks 表：状态快照随事件落，**全文输出**随 complete 落 —— 状态里只有摘要）。
 * 禁止事项：
 *   1. import child_process / node-process / cli-transport 的**实现**文件 —— 本模块**不碰子进程**：
 *      两种宿主（渲染进程：子进程在 Electron 主进程经 IPC 桥跑；service 进程：子进程在本进程跑，
 *      见 service-split A2 / task_078）都由调用方注入 transport 工厂，本模块只 import
 *      transport.ts 的纯类型；
 *   2. 在这里认识任何一家 CLI 的字段 —— 事件翻译在 adapters，这里只认公共 TransportEvent 词表；
 *   3. 引入新依赖 —— core 契约 + 注入端口，仅此而已；
 *   4. 自动重试失败任务 —— 规格⑤明确：failed 即终态，手动重派是 038 的 UI 动作（新任务）。
 *      **唯一例外（@since task_1797546021157_1 · 2026-12-18 事故）**：上游**瞬时过载**
 *      （`error{code:'rate_limited', rateLimitKind:'transient'}`，如 503 过载）时，
 *      任务**保持 running**、按**有界退避 + 抖动**等一会儿**重拉同一任务轮**
 *      （重试次数用尽 / 超时预算不够 ⇒ 才按既有路径 failed，失败原因带累计证据）。
 *      其余失败（配额耗尽 / 认证失败 / aborted / timeout / 其余 cli_error）**一律不重试**。
 *      why 这条例外：2026-12-18 五条任务因上游瞬时过载**立即 failed**、编组被连坐 cancelled ——
 *      过载是**会自愈**的，等一下就能过，不该当成真失败。
 *
 * ============ 复用 chat IPC 链路（vs 新开 task:* 通道）的选择与理由 ============
 * 任务执行复用 035 的 chat:run / chat:abort IPC 通道 + chat-transport-bridge 的工厂：
 *   - 该通道本来就是通用的「kind + prompt + sessionId + timeout → 事件流」单轮执行管道，
 *     不含任何聊天语义（聊天语义全在 chat-service 里），任务需要的正是同一形状；
 *   - runId 路由保证并发轮次互不串台，任务与聊天共用通道不会互相污染事件流；
 *   - 新开 task:* 三条通道（main + preload + 桥）零增益、双倍维护面 —— 主进程侧 transport
 *     构造逻辑一模一样。选择复用，若将来任务需要 chat 不具备的执行参数（如多轮工具循环），
 *     再分家不迟（那时再在两侧文件头同步改说明）。
 *
 * ============ 任务会话与聊天会话隔离（规格④）============
 * 常规任务首发传 sessionId=null；任务会话与聊天会话仍严格隔离：
 *   - 不读角色的 externalSessionId（那是聊天会话的落库回执）；
 *   - 不把 CLI 回报的 session id 回写角色档案（回写会污染下一次聊天的续会话判断）；
 *   - session id 只记任务行与任务内存台账，供 steer、审批续段和开机续接使用。
 * 主轮统一内嵌 persona（buildTaskPrompt，与 chat-service 的 buildFirstPrompt 同一拼装式样，
 *   措辞换成任务语境）。**开机续接例外（S2 / 设计 B1）**：仅带 task_meta.restartResume
 *   标记的 queued 任务传落库 sessionId，续接同一任务；普通首发仍逐字传 null。
 * **审批门例外（@since v3.25，task_049）**：plan-first 任务的计划轮**要记 session id**
 *   （挂单表的sessionId 字段，不回写角色档案）—— 批准后的续发复用 035 的会话延续语义：
 *   同 sessionId 续发只发短指令「计划已批准，按计划执行」（persona / 计划都在会话上下文里）；
 *   session 丢失（CLI 未回 / 服务重启）则退回首发拼装（persona + 原指令 + 计划全文重述）。
 *   —— task_055 复核：这两分支即统一重启恢复策略（有效→透传 resume / 无效→首发重建）的
 *   任务侧口径，已有单测固化（「批准 → 同 session 续发短指令」/「session 丢失 → 重讲」），不动。
 *
 * ============ 派发时的 cwd（@since v3.44，task_166 / §8 M0-02）============
 * 每次派发（首发 runTask / 批准后续段 runContinuation）都往 SpawnOptions 填 **cwd**，
 *   取值 = **活跃实例的项目根**；取值规则只有一份（dispatch-cwd.ts 的 resolveDispatchCwd），
 *   本服务不自己判断目录 ⇒ 派发链上 cwd 不散落。
 * M0 阶段供给口缺省恒 undefined ⇒ cwd 仍为 undefined ⇒ 子进程继承宿主进程 cwd，
 *   **行为与今天逐字节一致**（S6b 接入活跃实例后才给值）。
 *
 * ============ 任务工作区块（@since task_1796751133278_9）============
 * 每条派单信封带一段【任务工作区】（任务号 + 工作区绝对路径 + 分支名；路径与分支各通道同源；
 *   按依赖形态追加软链使用或依赖缺席告知）——
 *   why：各通道 exec 的初始目录不统一（Claude Code 通道 = 任务 worktree；OpenClaw 通道 =
 *   OpenClaw 自己的工作区），信封不带路径时 worker 只能猜，猜错就把交付写进别的任务的工作区。
 *   基础块文本由 buildTaskWorkspaceBlock 渲染（纯函数），可选告知取自租约；runTask 在**租约准备好之后**才拼 prompt
 *   （路径与分支取自租约，不另存一份任务状态）；session 丢失的重讲（buildResumedTaskPrompt）
 *   同样带。没有独立工作区也出一段（写明「无独立工作区」并要 worker 回报 pwd）——
 *   worker 分不清「信封没写」和「不建 worktree」；同 session 的短续段不动。
 *
 * ============ 项目契约块注入（@since v3.3，task_170 / §8 M0-06）============
 * 派单 prompt 里的 `<stratix-project>` 块（`.stratix` 项目契约快照）**与 `<stratix-context>`
 *   战场现状块同一注入点**（都是 runTask 里拼装首发 prompt 时取一次快照），
 *   但**独立标签**（不嵌进战场现状块内部 —— 两块语义不同：一个是项目契约，一个是战场现状）。
 *   位置：**角色设定之后、引用会话之前**（首发一次；引用会话是「接着的那段历史」，
 *   项目契约是「这是哪个项目」—— 契约在前，历史在后）。
 * 续发**不重注**：buildResumedTaskPrompt 不传项目块 ⇒ 续段 prompt 里没有 `<stratix-project>`。
 *   why 与 dsh 同构：dsh 的 session 是 **append-only 事件 log**，resume **重放历史** ⇒
 *   首发那一条里的项目块仍在上下文里，再注一遍就是重复注入（prompt 膨胀 + 契约版本歧义）。
 * 取件口：deps.provideProjectContext（ProjectContextSource 端口，M0-04 的 provider 三段式）——
 *   缺省 = 不注入；provider 抛错 ⇒ resolveProjectContextBlock 吞错降级为无块
 *   （「上下文是增强，不是依赖，坏了不能绑架任务回路」）。
 *
 * ============ 任务审批门（@since v3.25，task_049）============
 * plan-first 人设（personaPlanFirst 判定，两路：手写「先出计划」/ plan-first 预设）的任务：
 *   ① 派发拼装时在 prompt 尾部追加「先输出执行计划并以单独一行 PLAN_WAIT 结束」指令；
 *   ② 计划轮流结束后检测输出含标记行（extractPlanDraft）→ manager.requestApproval 挂起
 *     （六态机 awaiting_approval，plan 字段存已剥离标记行的草稿，状态机截断到上限）；
 *   ③ 挂起期间该角色 busy **不释放**（审批门占位：批准前不泵下一条 —— 门的意义就是
 *     「这个角色先停一停」）；挂起**不限时**：等多久都行，驱动是事件（命令）不是时钟。
 *     **跨重启（@since task_249 / AGENT-AUTOLOOP P0-1）**：挂单上下文（kind / sessionId /
 *     referenceBlock / 原指令 / 计划 / worktree 租约引用）落进**版本化的持久记录**
 *     （deps.continuationStore），重启后按需水合回挂单表 + 角色占位 ⇒ 批准能续发；
 *     没接 store 的宿主（渲染进程侧）仍是内存态，重启即丢、批准走 TASK_MSG_RESUME_LOST
 *     诚实失败（**不假装已持久化**）；
 *   ④ 批准（task.approve 命令 → manager.approveTask → task.approved 事件）：本服务听事件
 *     接手 —— 同 session 续发 TASK_APPROVAL_RESUME_PROMPT；续段完成 → completeTask（output
 *     = 续段产出全文；计划全文已在 awaiting 快照与 plan 列存档）；续段出错 → failTask；
 *     找不到挂单（重启后残留的 awaiting 任务被批准）→ failTask(TASK_MSG_RESUME_LOST)
 *     兑底，状态机不留无人驱动的 running；
 *     **重复 / 并发批准只续发一次**（continuingTasks 闸）；批准开始续段前**先消费持久记录**
 *     ⇒ 续段中途崩溃由既有 running 孤儿对账诚实收尾，不会二次续发；
 *   ⑤ 驳回（task.reject 命令 → manager.rejectTask → task.rejected 事件）：保持 awaiting_approval，
 *     写 rejectedAt 并落时间线；不 settle、不发 exp、不释放审批占位。修订后 resubmitTask 重提，
 *     task.resubmitted 另落一拍并递增计数；批准仍走上面的续段路径，外部 fail 才释放挂单。
 *   ⑥ 非 plan-first 任务即使输出碰巧含 PLAN_WAIT 也不走门（没有指令就没有协议义务 ——
 *     那只是普通文本，检测只对 plan-first 任务生效）。
 *
 * ============ 取消的队列纪律（task_047）============
 * task.cancelled 事件到达时把该任务从内存队列剔除（emitWorldEvent 是同步广播，取消与出队
 *   不会真的交错 —— 但剔除发生在下一次 pump 之前，队里从此没有它）；pump 出队时再查一次
 *   WorldState.tasks 的相位做**双层防御**：只有仍是 queued 的任务才进 transport，其余跳过继续
 *   泵下一条（防外部直改状态的同帧竞态与未来新路径）。取消的任务：不进 transport、不发 exp、
 *   不触发 onTaskSettled 回流（没跑过，没有可回的结果）；cancelled 快照照常落库（审计可见）。
 *
 * ============ 受控停止在跑的任务（task_252）============
 * 事故：`task_1796529617753_9` 在 running 相位挂了 20 多分钟没有产出，而外部 driver 手里的
 *   两个入口都停不住它 —— `stratix_task_cancel` 只认 queued（返 task_not_cancellable）、
 *   `stratix_session_interrupt` 只认 peer_chat（返 unsupported_kind）⇒ 只能等硬超时。
 * 口径（**权威实现只有这一份**，工具层只是它的入口，不另写一套判定）：
 *   - 权威实现 = 本服务的 `stopTask`：只有它握着那一轮执行的 AbortController 与 transport 现场；
 *   - running ⇒ `AbortController.abort` ⇒ transport 走**既有**终止路径（killTree 杀整棵进程树 /
 *     PID namespace 边界退出 / 有界 KILL 兜底）⇒ 流以 error{aborted} 收尾 ⇒ 走既有收尾链；
 *   - awaiting_approval ⇒ 没有 CLI 在跑 ⇒ 走**既有**失败收尾（释放审批占位 + 消费续段记录 +
 *     worktree 现场保存一次）；
 *   - **不新增第七态**：停止后的终态仍是既有六态里的 failed / cancelled；普通停止的失败原因
 *     仍以「已中断：」开头（@stratix-rts/task-engine 的 taskFailureCode 据此把 failureCode 判成
 *     既有的 aborted）；
 *   - 幂等：同一条任务的第二次停止直接回「已受理过」—— 不二次 abort、不二次 settle（不双收尾）；
 *   - 角色占位与队列：收尾走既有路径 ⇒ busy 释放 + 同角色队列的下一条继续跑；
 *   - 停止**不碰评估自循环**：自循环的停止仍走既有 evaluation halt（见 MCP 侧任务工具的边界说明）。
 *
 * ============ 父会话撤单与「停止」的分工（@since task_1798237110467_6 · mission_1798089710171_23）============
 * 撤单与失败是两件事 —— 撤单是「这单不要了」（父会话的判断），失败是「这单做砸了」（worker 的
 *   问题）⇒ 前者不该让编组陪葬（旧口径按失败收尾 ⇒ 编组被连坐成 cancelled 墓碑 ⇒ 父会话带
 *   missionId 重派被 mission_terminal 拒）。
 * 口径（判据单源 = @stratix-rts/task-engine 的 task-cancel.ts）：
 *   - **谁要求这次收尾**：停止受理记录里那条原因**带 `父会话撤单：` 判据前缀** ⇒ 父会话撤单；
 *     不带 ⇒ 服务关停 / 超时收尸 / 普通停止 ⇒ 既有口径逐字不变（落 failed）；
 *   - **落哪个相位**：父会话撤单 ⇒ cancelled（既有终态，不新增第七态）+ 撤单原因进任务 output；
 *     ⇒ **编组不连坐**（编组保持原相位，可原地重派），编组检查点留痕「父会话撤单（任务 cancelled）」；
 *   - **在哪分岔**：失败收尾链的唯一汇聚点（`failTaskWithRescue`）—— 判一次，各条失败路径
 *     一律同口径（失败专用 machinery 在撤单这条路上不跑：没有交付物要裁定，也不该触发连坐）。
 *
 * ============ 落库口径（独立 tasks 表，与聊天审计分离）============
 * persistTask 回调随每条 task.* 事件落状态快照（queued / failed 的 output 都很短；running
 *   自 task_1797489309069_9 起例外：60s 一拍的运行中产出尾巴快照，见 persistRunningOutputSnapshot
 *   —— 库面读口 stratix_task_status(include_output) 在任务跑着时不再整段空窗）；
 * completed 单独走：本服务持有执行**全文输出**（transport 流式拼接），complete 时全文落库 ——
 * 状态里只存摘要（MAX_TASK_SUMMARY_LEN，见 core/task/machine.summarizeTaskOutput），
 * 全文只在 SQLite。fire-and-forget：落库失败记日志，不绑架任务执行回路（与 035 同一口径）。
 *
 * ============ 成果物解析与落列（task_048）============
 * complete 时同步多算一步：parseTaskArtifacts(全文) → serializeTaskArtifacts 落进记录的
 * artifacts 字段（JSON 字符串，缺省 = 解析不出）。解析是纯正则、永不抛（解析器内部兜底
 * 返回空），它在 done 收尾主路径上 —— 坏了不能拖累任务收尾，兜底语义写在解析器里。
 * 非终态快照（queued/running/failed/cancelled）不解析不带字段 —— 成果物只在 completed
 * 有意义（失败任务是没产出，不是产出不明）。onTaskSettled 回调携带同一份序列化串，
 * 消费方（task-report / 任务输出面板）各自反序列化，坏形状宽容降级（回落纯文本）。
 *
 * ============ 终态收尾的副作用：结果回流 + mission 回报 + exp 事件 ============
 * 任务到终态（completed / failed）时的副作用都是 fire-and-forget（抛错只记日志，
 * 绝不倒灌任务执行回路）：
 *   ① onTaskSettled 回调：把带**全文输出**的终态记录交给注入方（组合根接 task-report，
 *     组装「任务报告」消息注入角色会话 + 落 character_chat_messages + hud 轻提示）；
 *   ② 发 exp.gained 总线事件（source=task_completed / task_failed）：失败也发 —— 「做过就有
 *     收获」是养成口径。发射点时机与口径：
 *       - completed 在 runTask 的 done 收尾处（全文在手，回调拿全文）；
 *       - failed 挂在 handleEvent 的 task.failed 分支 —— 状态机事件是失败相位的唯一真相源，
 *         服务内四条失败路径（守门拦截 / transport 报错 / 防御性收尾 / 异常兑底）与外部直发的
 *         task.failed 事件都恰好流经这里一次，不会双发也不会漏发。
 *   amount 由注入的 expWeight 换算，缺省 app/services/exp-config.ts 的临时常量；
 *   **数值表归 task_040 的 progression 模块**（交接注记见 exp-config.ts 文件头，两侧已注明）。
 *   ③ task_076 / mission_1796617843257_126：有 missionId 时调 onMissionSettled（组合根
 *     completed→settleMission、failed→noteTaskFailure：追加失败检查点并保持 running）；
 *     workspace_unavailable / zero_change / spawn_failed（车道拉起失败 · @since
 *     task_1797691693486_44）走 hold 例外，编组任务留在原相位，并发
 *     source=app/task-service、带 missionId 的 Notice；普通任务不进入这条旁路。
 *     @since task_1797268131392_88（崩溃改判）：CLI/transport 崩溃类失败若**验尸真门禁绿 +
 *     交付非空**，任务**仍**落 failed（failed 取值不动），只多带一个受信标注
 *     `cli_crash_but_gates_green` ⇒ 编组改落 awaiting_review，等父会话复核裁决；
 *     真门禁红与其余失败路径逐字不变（mission 连坐 cancelled 语义不动）。
 *
 * ============ 会话域接线（@since v3.43，task_093 / v3.2a S3）============
 * 任务侧接入会话域，两种 kind，口径见 docs/SESSION-PLAN.md §2 接线表：
 *   - task_run：**全量事件化**（@since v3.46，task_105 / v3.2b-B6）—— 任务**执行路径**埋点，
 *     事件序列 task_started → step（关键节点）→ output_tail（尾 500 字）→ completed / failed，
 *     同一 task 的事件数上限 env `SX_TASK_EVENT_CAP`（默认 50，超限只记终态）；
 *   - mission_run：任务带单跑完、任务单随之到终态时，记一条（LITE：建 + 收尾两事件）。
 *   任务执行细节（全文 / 计划 / 成果物）仍在 character_tasks 表，**不搬** ——
 *   会话域只回答"这单跑过没有、跑到哪一步了"，不回答"全文写了什么"。
 * 会话记录是**旁路**：会话口缺席或记账失败都不打断任务收尾（可用性优先于历史完整性）。
 * 埋点实现见 services/task-session-recorder.ts（单独成模块：埋点不许改执行行为）。
 *
 * ============ 流式输出转发（task_046）============
 * 执行期每个 message 事件的文本 chunk 经 onTaskChunk 端口原序转发（组合根接 hud 任务输出
 * 面板的 appendTaskOutput —— running 任务的实时 tail 视图）。fire-and-forget（与 persistTask
 * 同一纪律）：回调抛错只记日志，绝不绑架执行回路；tool_use / tool_result / session 事件不转发
 * （任务结果只收 message 文本，与 output 拼接同一口径）。转发在 startTask 之后开始 ——
 * 总线同步广播保证了订阅方先见到 running 再见到 chunk，面板的开工对账（清空重开）不会丢流。
 *
 * ============ 拉取式任务：认领 / 软预留 / 租约（@since SAC A1）============
 * 拉取式任务（source = pull）**不进角色 FIFO**：副驾只入队（task.enqueued），worker 一步认领
 *   （claimPullTask）。裁决本身在两个纯模块里（core/task/claim.ts、wake-ticket.ts），本服务只做四件事：
 *   ① 泵跳过：task.queued / enqueue / pump / requeueOnBoot 四处都不把 pull 任务交给旧泵；
 *   ② 认领入口：校验票 → 重读任务 → 重算候选与互斥 → 写 claim → **同步落库** → 才回执。
 *      读-判-写在**一个同步段**里完成（进门到 manager.claimTask 提交之间没有任何 await）；
 *      唯一的 await（worktree 托管器 prepare）在提交之后、只有赢家走；
 *   ③ 心跳与租约：heartbeatPullTask 续租；到期只做「标过期并递增 epoch」（扫租约器每分钟一趟，
 *      每次认领 / 心跳也顺带扫一遍）；
 *   ④ 唤醒票台：issueWakeTicket（泵在后续切片调用；本切片只提供函数与内存表，落盘后置 ——
 *      进程重启票台清空，在途票作废）。
 * pull 任务的终态副作用（回流 / exp / mission 回报 / 会话记账）本切片**不接** —— 显式
 *   complete / fail 归后续切片；这里只落快照、清认领簿记。
 *
 * @since v3.16（task_037）；v3.18（task_039）追加终态副作用；v3.22（task_046）追加流转发端口；
 *   v3.23（task_047）追加取消的队列纪律（事件剔除 + 出队防御）；v3.24（task_048）追加成果物解析落列；
 *   v3.25（task_049）追加任务审批门（plan-first 挂起 / 批准续发 / 驳回落位）；
 *   v3.30（task_054）追加离线守门（units.online 位拦截 + toast 去重）与 transport 异常上报口；
 *   v3.41（task_078 / service-split A2）本模块成为**两种宿主共用**的执行环实现 ——
 *   渲染进程（transport 经 IPC 桥）与 service 进程（transport 直接 spawn 子进程）共用同一份
 *   FIFO / 并发 1 / 守门 / 相位回报逻辑，两边只是 transport 工厂的来源不同；
 *   v3.43（task_093 / v3.2a S3）追加会话域接线（task_run / mission_run：LITE 建 + 收尾两事件）。
 *   v3.3（task_170 / §8 M0-06）追加项目契约块注入点（`<stratix-project>`，首发注 / 续发不注）。
 *   mission_1796770596115_10（steer S1）所有任务都记下 worker 会话 id 并随快照落库（session_id 列）。
 *   SAC A1 追加拉取式任务：认领入口 claimPullTask / 心跳 heartbeatPullTask / 唤醒票 issueWakeTicket，
 *   泵跳过 pull 任务（见上方「拉取式任务」一节）。
 *   SAC B04 追加 worker 协议：显式结局 completePullTask / failPullTask / askPullTaskQuestion 与回合收尾
 *   endPullTaskRound（回合结束不算交付）；裁决本身是纯函数（core/task/worker-result.ts），这里只做读-判-写。
 *   SAC FIX2 · F-05 追加拉取式回合执行环 runPullTaskRound：给认领持有中的 pull 任务跑一轮 worker transport，
 *   transport 一结束（done / error / 流结束 / 抛错）就调 endPullTaskRound —— 回合结束规则从此有调用方。
 */

import path from 'path';

import {
  CLI_CRASH_BUT_GATES_GREEN,
  cliCrashReviewReason,
  claimLeaseStateOf,
  DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT,
  IDLE_TIMEOUT_FAILURE_CODE,
  MISSION_DEFERRED_AUDIT_EVENT,
  missionCancelAuditNote,
  missionHoldNote,
  ORPHAN_SETTLE_GRACE_MS,
  orphanExecutionFailureText,
  nextAutoReassignUnit,
  taskFailureCode,
  ZERO_CHANGE_FAILURE_CODE,
  TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX,
  buildResumedTaskPrompt,
  buildSteerRestartBlock,
  buildSteerResumePrompt,
  buildTaskPrompt,
  buildTaskWorkspaceBlock,
  extractGeneratedTaskTitle,
  extractPlanDraft,
  MAX_TASK_SUMMARY_LEN,
  BOOT_CRASH_FAILURE_PREFIX,
  BOOT_CRASH_RETRY_STEP_LABEL,
  BOOT_CRASH_REROUTE_STEP_LABEL,
  bootCrashStepText,
  decideBootCrashRetry,
  isBootCrashFailure,
  isParentSessionCancelReason,
  missionParentCancelNote,
  pipelineAfterSteerAnswer,
  silentExitFailureText,
  steerDeadLetterFailureText,
  steerDeadLetterSettlementOf,
  steerDeadLetterStepDetail,
  STEER_DEAD_LETTER_STEP_LABEL,
  taskErrorText,
  WALL_CLOCK_TIMEOUT_FAILURE_CODE,
  WALL_CLOCK_TIMEOUT_FAILURE_PREFIX,
  // 附加仓交付血统（@since task_1798317732446_1 · mission_38）：纯判据单源在 task-engine，
  //   本模块只做「证据搬运 + 守门闭包合并」—— 不另抄一份判据。
  evaluateMissionExtraRepoLineage,
  extraRepoDeliveryOf,
  toLineageViolationShape,
  type CliCrashButGatesGreen,
  type ExecutionSiteState,
  type ExtraRepoLineageProbe,
  type ExtraRepoLineageProbeResult,
  type MissionExtraRepoDelivery,
  type TaskDeliveryExtraRwChange,
  type MissionDeferralResult,
  type MissionView,
  type SelfAuthoredTaskRecord,
  type SteerDeadLetterFacts,
  type TaskClaimLock,
} from '@stratix-rts/task-engine';

import { emitWorldEvent, onState, onWorldEvent } from '../../core/bus';
import { personaPlanFirst } from '../../core/character/persona';
import { CHARACTER_UNIT_ID_PREFIX } from '../../core/character/unit-projection';
import { poolHintIsHard } from '../../core/dispatch/match';
import { DELIVERY_LINEAGE_BASELINE_REFS, DELIVERY_LINEAGE_MASTER_REF } from '../../core/dispatch/target-repo';
import { poolUsageClassOf } from '../../core/dispatch-policy/usage-class';
import {
  evaluateMissionDeliveryLineage,
  setMissionDeliveryLineageGuard,
  setMissionSettlementLedger,
  // @since task_1797854573942_16：failed 任务的编组相位判据（分类码维 + **交付状态维**）——
  //   判据单一出处（core 侧 failed-delivery-disposition.ts）；本模块只做分流与留痕，不另抄一份判据。
  failedDeliveryState,
  // @since task_1798409510735_1：失败原因里的**交付事实信封**（失联判死那条路把判死前
  //   取到的工作区事实随失败原因带下来）⇒ 换乘表空时的兜底事实来源。
  //   why 需要它：失联判死**不经**本模块的失败收尾 ⇒ 换乘表（failedDeliveryStates）恒空
  //   ⇒ 判据的交付状态维输入恒为 `unknown` ⇒ P3-R2 的 hold 档在那条路径上恒不可达
  //   ⇒ 编组被连坐烧成 `cancelled`（真机 mission_1798403314022_24）。
  failedDeliveryFactsFromFailureOutput,
  isOperationalFailureCodeExtended,
  missionDispositionForFailedTask,
  RATE_LIMITED_FAILURE_CODE,
  // 失败检查点 note 的有界纪律（@since task_1798251146645_4）：交付点验信号的 note 用同一
  //   上限 —— 编组检查点里所有新写手共用一份「note 不超 300 码点」约定（core 单一出处）。
  MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS,
  type FailedDeliveryFacts,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
  type MissionSettlementLedgerPort,
} from '../../core/mission';
import { filterInstanceScope, scopeOf } from '../../core/project/entity-scope';
import {
  // 限流留证 step 的标签（core/session 是唯一出处：标签与「这类留证要留多长」是同一份约定）。
  SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL,
  type SessionManager,
  type SessionEventReadPort,
  type SessionEventView,
  type SessionTitleService,
} from '../../core/session';
import {
  adjudicatePullTaskHolder,
  adjudicateWorkerRoundEnd,
  createWakeTicketTable,
  failReasonText,
  isInFlightTask,
  isPullQuestionTimedOut,
  isPullTask,
  pipelineAfterDelivery,
  pipelineAfterFail,
  pipelineAfterQuestion,
  pipelineAfterQuestionTimeout,
  pullCandidateContextOf,
  pullCandidateExclusion,
  pullTaskTitle,
  selectPullCandidates,
  taskQueueReasonOf,
  DEFAULT_QUESTION_TIMEOUT_MS,
  QUESTION_TIMEOUT,
  PIPELINE_STAGE_NEEDS_COPILOT,
  WORKER_EXITED_WITHOUT_RESULT,
  type IssuedWakeTicket,
  type PullTaskFailReasonCode,
  type PullTaskHolder,
  type PullTaskHoldCode,
  type PullTaskNotHeldReason,
  type PullCandidateExcluded,
  type PullCandidateExclusion,
  // 钉死独立回执通道（引擎侧产出；m127 接线到认领失败面 —— taskId + detail 原样透传，不自造措辞）
  type PullCandidateUnitsPinnedExcluded,
  type TaskManager,
  type TaskQueueReasonResult,
  type WakeTicketRecord,
} from '../../core/task';
// 跨副本任务行读口 / 写口的 store 类型（@since task_1798725039410_7）。
import type { CoreStore } from '../../core/store';
import type {
  AgentKind,
  BuiltinAgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
  ExpSource,
  MissionPriority,
  Notice,
  ProjectInstanceId,
  TaskClaim,
  TaskDeliveryContract,
  TaskDifficulty,
  TaskFamily,
  TaskGoal,
  TaskLabels,
  TaskLinkRecord,
  TaskPipeline,
  TaskRisk,
  TaskSource,
  TaskSpec,
  TaskStatus,
  TaskTimelineEntry,
  TaskTimelineEventType,
  TaskWorkspaceSpec,
  WorldEvent,
  WorldState,
} from '../../core/types';
import {
  AGENT_KINDS,
  DEFAULT_CLAIM_LEASE_MS,
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_TASK_IDLE_TIMEOUT_MS,
  DEFAULT_TASK_TIMEOUT_MS,
  MAX_TASKS,
  isBindableAgentKind,
  isCustomAgentKind,
  MISSION_TITLE_PENDING,
  NOTICE_TTL_MS,
  TASK_PLAN_WAIT_MARKER,
  taskTimelineDay,
} from '../../core/types';
import { resolveCharacterPool, type CapabilityRecord } from '../../core/capability';
import type { DispatchPolicy } from '../../core/dispatch-policy/types';
// 模型切换事实的**纯模型**（@since task_1797910368377_15）—— 判定 / 合并 / 面板投影都在那边；
//   本文件只做「派单侧接线」：什么时候算一次切换、事件怎么落台账、面板读数从哪读。
import {
  mergeModelFact,
  MODEL_SWITCH_SOURCE_LABELS,
  noteActualModel,
  projectModelFact,
  resolveModelSwitch,
  type ModelFact,
  type ModelFactView,
  type ModelSwitchEvent,
} from '../../core/usage/model-switch';
import type { UsageEvent } from '../../core/usage/usage-extract';

export {
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  DEFAULT_TASK_TIMEOUT_MS,
} from '../../core/types';

// ⚠️ 契约层的 `DEFAULT_TASK_IDLE_TIMEOUT_MS`（180s）**不再从这里转发**（@since task_1798219418614_44）：
//   idle 推荐缺省已上调到 900s，生效值收在 `app/services/idle-timeout-default.ts`
//   （`RECOMMENDED_IDLE_TIMEOUT_MS`）—— 派单面（公开缺省）与 runner 面（拉取缺省）都从那儿取。
//   转发一份陈旧值等于给下游留一个静默漂移的口子 ⇒ 这里**不再导出**它。
//   契约层那份待写范围放开后同步（合同提问回路，见本单战报「数据面缺口」段）。

import {
  applyHeartbeatResult,
  CHANNEL_HEARTBEAT_BASE_INTERVAL_MS,
  CHANNEL_HEARTBEAT_MAX_INTERVAL_MS,
  CHANNEL_HEARTBEAT_MIN_INTERVAL_MS,
  CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD,
  createChannelHeartbeatState,
  DEFAULT_CHANNEL_HEARTBEAT_TUNING,
  ensureHeartbeatScheduled,
  heartbeatDue,
  heartbeatIntervalFor,
  isChannelUsable,
  LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD,
  markDegraded,
  noteZeroOutputDeathState,
  requestHeartbeatNow as requestHeartbeatNowState,
  scheduleHeartbeat,
  setHeartbeatIntervalOverride,
  type ChannelHeartbeatOutcome,
  type ChannelHeartbeatState,
  type ChannelHeartbeatTuning,
  type ChannelObservationStatus,
} from './channel-heartbeat';
import {
  LANE_FAILOVER_MAX,
  LANE_FAILOVER_STEP_LABEL,
  decideLaneWarmupDisposition,
  laneFailoverExhaustedReason,
  laneFailoverStepText,
  laneOf,
  laneWarmupRejectReason,
  runLaneWarmup,
  type LaneFailoverDeath,
  type LaneFailoverStop,
  type LaneFailoverTarget,
  type LaneRule,
  type LaneWarmupDegradeOptIn,
  type LaneWarmupDisposition,
  type LaneWarmupOutcome,
} from './cli-transport/lane-warmup';
// 输出块的「信息量」判据（@since task_1798406627999_3）：只认有进展的输出，不认进度点 ——
//   活性锚 / 会话面输出活动 / 零产出账三处都从这里取判据（单源）。
import { informativeOutputChars } from './cli-transport/output-informative';
import {
  RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER,
  RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS,
  RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS,
  parseRateLimitQuotaGroups,
  resolveQuotaRecovery,
} from './cli-transport/rate-limit-breaker';
// 熔断派单前置探针（@since mission_1798208597515_20 · m4 接线）：
//   前置门判「探 / 不探」，处置层判「放行 / 顺延留延后档」并携带本轮结构化错误证据。
import {
  RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS,
  decideRateLimitProbe,
  handleRateLimitProbeOutcome,
  type RateLimitProbeOutcome,
} from './cli-transport/rate-limit-probe';
import { TASK_TIMEOUT_REAP_REASON } from './cli-transport/timeout-reason';
import type {
  TaskExecutionAbortOutcome,
  TaskExecutionVerdictOutcome,
  TaskWorkspaceActivityFacts,
} from './cli-transport/workspace-activity-contract';
import type {
  IdleCheckInfo,
  RateLimitKind,
  SpawnOptions,
  TransportErrorCode,
  TransportEvent,
  TransportUsage,
} from './cli-transport/transport';
import {
  buildRateLimitEvidence,
  DEATH_SOURCE_CHAIN_LABEL,
  MODEL_FLAG_KINDS,
} from './cli-transport/transport';
import type {
  DeliveryGateOutcome,
  DeliveryGatePipelineInput,
  DeliveryGateRunner,
} from './delivery-gate';
import { buildContractQuestionPromptBlock } from './dispatch-contract-question';
// 交付点验信号（@since task_1798251146645_4）的路径提取口径与派单预检**同源**：
// gateway 侧的纯提取器（零 I/O、零 import），app 层 import 纯文件有先例（task-reference-files-node
// 引 mcp/types）。只 import 函数与常量，不拖 MCP 工具层其余依赖进 app 依赖图。
import {
  isPlaceholderPath,
  placeholderDirectoryPrefix,
  splitDeliverablePaths,
} from '../../stratix-gateway/mcp/tools/deliverable-intent';
// 编组战报门禁（@since task_1798366969699_57 · 交付门禁治本）：判定本体在引擎包
//   （missingDeclaredMissionReport 纯函数 + 分类码/前缀常量），本层只组装（deliverables
//   提取 + G2 审计改动清单 → 判定 → 拦截）。
import {
  MISSION_REPORT_MISSING_FAILURE_PREFIX,
  missingDeclaredMissionReport,
} from '@stratix-rts/task-engine';
import {
  defaultDispatchCwdProvider,
  resolveDispatchCwd,
  type DispatchCwdProvider,
} from './dispatch-cwd';
import { defaultExpWeight } from './exp-config';
import type { GoalPumpHooks } from './goal-service';
import {
  resolveMemoContextBlock,
  type MemoContextSource,
} from './memo-context-block';
// run 回执的**持久化形状**（@since task_1797896411455_20 · Agent 兼容 S4）——
//   类型单向引用（import type ⇒ 运行期无依赖边 ⇒ 不进客户端静态 import 图）；
//   形状的**唯一出处**在 DAO（落点那侧），任务面只搬运不另立一份。
// 各副本的实体镜像（@since task_1798725039410_7 · 跨副本 steer / 合同修订回路）——
//   「活动副本之外的那条任务」在本进程里唯一还记得它的地方（store 一次只装一本副本）。
//   本模块零 IO（只读 store），不进客户端静态图的危险面。
import {
  publishInstanceEntities,
  readInstanceEntities,
  readInstanceEntityGroups,
} from './persistence/instance-loader-mirror';
import type {
  PersistedTaskRunReceipt,
  TaskRunState as PersistedTaskRunState,
} from './persistence/task-record-dao';
import {
  resolveProjectContextBlock,
  type ProjectContextSource,
} from './project-context';
import {
  rankPullCandidatesByAffinity,
  resolveWorkerAffinityProfile,
} from './pull-affinity';
import {
  RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
  type RateLimitBreakerPersistence,
  type RateLimitBreakerSnapshot,
  type RateLimitBreakerSnapshotChannel,
} from './rate-limit-breaker-store';
import {
  createSelfAuthoredTaskService,
  type SelfAuthoredTaskProposalInput,
  type SelfAuthoredTaskProposalOutcome,
} from './self-authored-task-service';
import {
  resolveSessionReferences,
  type SessionReferenceService,
} from './session-reference';
import { resolveStratixContextBlock, type StratixContextSource } from './stratix-context';
import {
  appendTaskArtifactNotice,
  taskArtifactRescueNotice,
  type TaskArtifactRescue,
} from './task-artifact-rescue';
import { parseTaskArtifacts, serializeTaskArtifacts } from './task-artifacts';
import type { TaskClaimCredentialService } from './task-claim-credential';
import {
  createTaskClaimLockService,
  type TaskClaimLockAuditEntry,
} from './task-claim-lock-service';
import {
  TASK_CONTINUATION_VERSION,
  type TaskContinuationEntry,
  type TaskContinuationRecord,
  type TaskContinuationStore,
} from './task-continuation-store';
import { baseStaleNotice } from './task-delivery-base-stale';
import {
  planDeliveryRedelivery,
  TASK_DELIVERY_GIVE_UP_STEP_LABEL,
  TASK_DELIVERY_QUEUED_STEP_LABEL,
  TaskDeliveryQueueWait,
} from './task-delivery-queue';
import { taskDeliveryFailureTextWithHints } from './task-delivery-whitespace';
import { createTaskSessionRecorder } from './task-session-recorder';
import {
  registerTaskTimeoutRenewalPort,
  type TaskTimeoutRenewalOutcome,
  type TaskTimeoutRenewalPort,
} from './task-timeout-renewal-port';
import {
  taskWorkspaceSettlementNotice,
  type TaskWorkspaceLease,
  type TaskWorkspaceLeaseRef,
  type TaskWorkspaceLifecycle,
  type TaskWorkspaceSettlement,
  type TaskWorkspaceDeliveryReview,
} from './task-workspace-lifecycle';
import type {
  WorkspaceLifecycleReclaimPort,
  WorkspaceLifecycleTrigger,
} from './workspace-lifecycle-reclaim';

// ============================================================================
// prompt-shaping 纯逻辑族的薄适配（@since task-engine-extract-s2）
// ============================================================================
// 拼装面（任务信封 / 续发重讲 / 工作区块 / 标题与计划草稿抽取 / 失败原因文案 / steer 续轮文案）
// 已迁入 @stratix-rts/task-engine（packages/task-engine/src/prompt-shaping.ts / task-failure-text.ts /
// steer-prompt.ts，逐字迁移）。本文件**只做再导出**（消费方 import 路径一律不变），
// 内部照常调用包内那一份 —— 两边各判一次必然漂移（一边追加计划指令、另一边不追加 ⇒ 审批门形同虚设）。
export {
  buildResumedTaskPrompt,
  buildTaskPrompt,
  buildTaskWorkspaceBlock,
  extractGeneratedTaskTitle,
  extractPlanDraft,
  silentExitFailureText,
  taskErrorText,
};

// 只在本文件出口露面、内部不再引用的常量（随拼装面一并迁入包内）。
export {
  MAX_GENERATED_TASK_TITLE,
  TASK_PLAN_INSTRUCTION,
  TASK_TITLE_INSTRUCTION,
} from '@stratix-rts/task-engine';

export type {
  PromptCharacter,
  TaskPromptOptions,
  TaskWorkspaceBlockInput,
} from '@stratix-rts/task-engine';

// 附加可写仓（extra_rw_paths）差量条目的类型出口（@since task_1797950282510_19 · R2 补齐）：
//   task-delivery-node 的审计键 `extraRwChanges` 吃的就是它 —— 类型经 @stratix-rts/task-engine
//   （delivery-gates.ts）→ 本文件再导出 → task-delivery.ts 出面，消费方 import 路径不变
//   （`from './task-delivery'`）。R1 断点正是缺这一段再导出 ⇒ TS2305（module has no
//   exported member 'TaskDeliveryExtraRwChange'）编译不过。
export type { TaskDeliveryExtraRwChange } from '@stratix-rts/task-engine';

/**
 * 挂载任务的工作区段（@since task_1797277180972_7）——
 *   空闲看门狗的 **git 提交活性**信号源：worktree 绝对路径 + 分支 + 派单基点提交。
 *
 * why 从**租约**取而不是从 cwd 猜：基点提交只存在于租约里（TaskWorkspaceLease.baseCommit），
 *   而 cwd 可能是活跃实例的项目根（owner dev 检出）—— 拿它当基点会把「主检出前进了一格」
 *   误读成「worker 交付了成果」⇒ 白白豁免一次看门狗。路径与基点**同源**（同一份租约）⇒ 配不错。
 * 没有挂载工作区 ⇒ null ⇒ 看门狗不读 git（行为与本单引入前逐字一致）。
 */
function workspaceSegmentOf(lease: TaskWorkspaceLease | null): SpawnOptions['workspace'] {
  if (lease === null) return null;
  return { path: lease.cwd, branch: lease.branch, baseCommit: lease.baseCommit };
}

function workspacePromptBlockOf(
  taskId: string,
  lease: TaskWorkspaceLease | null,
  snapshotOnly: boolean,
): string {
  const block = buildTaskWorkspaceBlock({
    taskId,
    cwd: lease?.cwd ?? null,
    branch: lease?.branch ?? null,
    snapshotOnly,
  });
  // 【合同修订回路】块（@since task_1797742123403_1 · mission_1797734977554_72）：紧跟【任务工作区】块 ——
  //   提问文件与裁决回执都落在**这个**工作区里，路径与工作区同源（同一份租约）⇒ 不会拼错路径。
  //   没有独立工作区 ⇒ 没有落盘通道 ⇒ 不出这一段（不编路径、不给一条走不通的通道）。
  //   why 放这儿而不是任务指令里：任务指令是父会话写的 SPEC 原文（不改它）；这一段是**服务侧**的
  //   操作约定，与【任务工作区】块同一层（都是「怎么在这个工作区里干活」）。
  const questionBlock = lease?.cwd
    ? buildContractQuestionPromptBlock({ taskId, cwd: lease.cwd })
    : '';
  const parts = [block];
  if (questionBlock.length > 0) parts.push(questionBlock);
  if (lease?.nodeModulesDependencyNotice) parts.push(lease.nodeModulesDependencyNotice);
  if (lease?.nodeModulesStalenessNotice) parts.push(lease.nodeModulesStalenessNotice);
  return parts.join('\n\n');
}

// ============================================================================
// 车道（lane）—— 池容量表 + 预热探针 + 冷启动宽限（@since task_1797483518554_3）
// ============================================================================

/**
 * 千问车道：**闲置阈值**（ms）—— 车道闲置超过 1h ⇒ 首单派前发预热 ping。
 *
 * why 是 1h：本地千问端点闲置 1h 后自动卸载（真机事实），卸载前的最后一次使用时刻
 *   就是挂载的保鲜期 —— 超过它就可能被卸载。
 */
export const LANE_QWEN_IDLE_THRESHOLD_MS = 60 * 60 * 1000;

/**
 * 千问车道：**预热 ping 的有界等待上限**（ms）。
 *
 * why 是 40s：真机挂载要 30–40s 才出首 token ⇒ 上限取 40s（刚好够等完）；
 *   到点仍未回话 ⇒ **降级为直接放行**（如实记一行），绝不无限等。
 */
export const LANE_QWEN_PING_TIMEOUT_MS = 40 * 1000;

/**
 * 千问车道：**冷启动宽限窗**（ms）—— 首 token 还没出来的那一段里，空闲看门狗不判死。
 *
 * why 是 120s：宽限窗要盖住「挂载（≤40s）+ 首 token 往返」并留出余量；
 *   窗是**绝对有界**的（从 spawn 时刻算起），窗一过看门狗口径原样恢复
 *   （豁免上限照常生效 ⇒ 真挂死照样按时收尸）。
 */
export const LANE_QWEN_COLD_START_GRACE_MS = 120 * 1000;

/** 千问车道：预热 ping 的提示词（1-token 级；明确要求别干活）。 */
export const LANE_QWEN_PING_PROMPT = '只回一个字「好」，不要做任何别的事。';

/**
 * 千问车道：**idle 看门狗窗口**（ms，@since task_1797493732943_7 · 车道画像）。
 *
 * why 是 360s：千问 CLI（openclaw exec 形态）**缓冲 stdout 到退出才吐** —— 全程没有
 *   输出活动拍，判死双条件全靠三级探活豁免撑着；窗口决定豁免的节拍（每整窗一拍）。
 *   六连死实证（reports/weak-model/metrics-2026-12-17.md）：180s 缺省窗下，缓冲型通道
 *   进程树探活判 dead，缺省体制连豁 2 次后第 3 拍强收 ⇒ 实际误杀点 540s
 *   （R4 task_1797489265182_7，540s 判死，WIP d2bea292），而本地 35B 单任务真实耗时
 *   10–30 分钟。360s 与现行人工缓解（千问单卡 `--idle-timeout-ms 360000`）对齐：
 *   把误杀窗整体后移到盖住真实耗时。
 *
 * 优先级：**任务显式值（task.idleTimeoutMs）> 车道画像（本值）> 服务级 deps.idleTimeoutMs
 *   > 缺省不启用**（展开见 executionOptionsFor 与四个 spawn 点）。
 */
export const LANE_QWEN_IDLE_BUDGET_MS = 360 * 1000;

/**
 * 千问车道：**豁免顺延总时长预算**（ms，@since task_1797493732943_7 · 车道画像）。
 *
 * why 是 30 分钟：缓冲型通道的进程树探活会判 dead（CLI 等本地推理时子进程树也静默、
 *   无 productiveChildren），缺省体制的连豁上限（IDLE_EXEMPTION_MAX_CONSECUTIVE = 2）
 *   第 3 拍就强收 —— 六连死正死在那里（任何时长预算都轮不到）。命中车道画像的 spawn
 *   进**车道体制**：唯一封顶 = 本预算（绝对 1800s，盖住真实耗时 10–30 分钟的下沿）；
 *   没命中车道的 spawn 走**缺省体制**，连豁上限与静默预算逐字不动。预算到顶仍必杀
 *   （idle_timeout）：判死语义只收紧面不改宽 —— 流式通道不配车道画像，逐字节不变。
 *
 * 优先级：**车道画像（本值）> runtime 常量缺省体制**——豁免预算是通道画像口径，
 *   任务面没有逐单字段（经 deps.laneIdleProfileFor 注入 runtime）。
 */
export const LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS = 30 * 60 * 1000;

/**
 * **静默思考期宽限**（ms，@since task_1798219418614_44 · R2）—— 首个真实输出**之前**的那段
 * 静默（模型在读源码摸底、还没吐流式输出）**不计入 idle**。
 *
 * 口径（传输层键 `thinkingGraceMs`，见 cli-transport/transport.ts）：
 *   - 思考期开着时 ⇒ idle 看门狗**不计时**（定时器改挂「思考期上限」那一拍）；
 *     首个真实输出一到 ⇒ idle 窗口从**那一刻**起算（摸底期的静默不占产出后的静默预算）；
 *   - 思考期**绝对有界**（从 spawn 时刻起算）：上限到点仍无输出 ⇒ 按既有口径**立即裁决**
 *     （真挂死照旧收尸 —— 判死能力从不让渡）。
 *
 * why 是 900s（15 分钟）：国产思考型模型（glm / qwen / minimax / DeepSeek）的「雷霆大思考」
 *   —— 读源码摸底阶段十几分钟不吐流式输出是常态；180s 的 idle 窗会把这段静默当挂死收尸
 *   （零交付整轮浪费）。15 分钟盖住真实摸底耗时，同时**有界**（到点照收尸）。
 *
 * 优先级：**车道画像（`LaneRule.thinkingGraceMs`）> 服务级派单参数（`deps.thinkingGraceMs`）
 *   > 本缺省**。逐单覆盖（按任务点名）需要 core 的 CharacterTask 字段（写范围外）⇒
 *   本层是**服务级**派单参数（与 `preheatDegradeAllowed` 同一条既有先例）。
 */
export const DEFAULT_THINKING_GRACE_MS = 15 * 60 * 1000;

/**
 * **输出预算的未成形宽限窗**（ms，@since task_1798366434405_50 · mission_1798359647229_41）——
 * 输出事件到预算、且交付成形探针明确判「未成形」（HEAD 未相对派单基点前移）时，
 * 不即刻 SIGTERM：停输入 + 停 idle 判死，给一个**有限**窗口让 worker 落盘收尾
 * （写战报 / 状态文件）；窗满仍在跑且 HEAD 仍未前移 ⇒ 照旧 output_budget_exceeded 收尸。
 *
 * 背景（R1 事故 task_1798354347777_3）：dsh 车道 worker 跑 64 分钟，到预算 1000 被直接判死，
 * 实现 + 测试完整但战报没来得及写（纯文件落盘、未 commit ⇒ HEAD 未动 ⇒ 成形探针判未成形）。
 *
 * why 是 60s（SPEC 建议区间 30–60s 取上限）：收尾 = 模型思考 + 生成 ~3–5K 字战报 + 落盘，
 * 主流旗舰模型实测 20–50s；取上限留余量 —— 窗满照旧击杀，最坏多等 60s；
 * 取下限则半份战报被砍等于白给。墙钟不让渡（窗内到点照旧 timeout 收尸），
 * 所以宽限窗不延长任务硬超时；没有墙钟的单也**有界**（窗定时器本身就是上界）。
 *
 * 口径：服务级派单参数（`deps.budgetOverflowGraceMs`，与 `thinkingGraceMs` 同一条既有先例）；
 * 缺省 = 本值；给 0 / 非正数 = **不启用**（传输层即刻击杀语义逐字恢复）。
 * 逐单覆盖需要 core 的 CharacterTask 字段（写范围外）⇒ 本层不新造任务面字段。
 */
export const DEFAULT_BUDGET_OVERFLOW_GRACE_MS = 60 * 1000;

/**
 * **配置化池容量表**（@since task_1797483518554_3 · mission_1797470201593_128）——
 *   一条车道 = 一份共享资源（本地模型端点）；表里一行 = 一条车道的全部约束。
 *
 * 口径（三条铁则）：
 *   1. **键缺省不设 = 行为不变** —— 表里没有的角色**不受任何车道约束**
 *      （不预热、不限并发、不放宽看门狗）；这与「非千问车道逐字不变」是同一条纪律；
 *   2. **只读配置** —— 进程内常量，改它要改代码（可审计、可回滚）；
 *   3. **与限流熔断不冲突** —— 熔断管「上游让不让我们用」，车道管「我们自己能同时用几个」：
 *      容量闸只让任务**留在队列里等**（不判死、不失败），熔断闸照旧在 spawn 前快速失败。
 */
export const LANE_TABLE: readonly LaneRule[] = Object.freeze([
  {
    // 千问车道（负暄 / 砌墨）：走 openclaw exec 形态，绑的是千问模型。
    lane: 'qwen',
    agentKinds: ['openclaw'],
    modelKeywords: ['qwen'],
    // 池容量 = 1：同一时刻只跑一条（端点并发跑多条互相拖慢）。
    capacity: 1,
    // 预热：闲置 1h 后，首单派前发 1-token ping 等挂载完成。
    warmup: {
      idleThresholdMs: LANE_QWEN_IDLE_THRESHOLD_MS,
      pingTimeoutMs: LANE_QWEN_PING_TIMEOUT_MS,
      pingPrompt: LANE_QWEN_PING_PROMPT,
    },
    // 冷启动宽限：首 token 还没出来的这一段，看门狗不判死（挂载中 ≠ 死亡）。
    coldStartGraceMs: LANE_QWEN_COLD_START_GRACE_MS,
    // 车道画像（@since task_1797493732943_7）：idle 窗口与豁免顺延预算按车道可配 ——
    //   缓冲型通道（千问 exec 形态全程无输出活动拍）的误杀窗整体后移；
    //   键缺省不设 = 行为不变（流式通道不配，逐字节不变）。取值依据见两常量注释。
    idleTimeoutMs: LANE_QWEN_IDLE_BUDGET_MS,
    idleExemptionBudgetMs: LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS,
  },
]);

/**
 * **空闲看门狗的零产出豁免连坐上限**（@since task_1798130490415_29 · 事故 task_1798062788683_1）——
 *   **连续**零产出豁免到第 {@link IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS} 次后，
 *   再来一次零产出豁免 ⇒ **强制判死**（idle_timeout），不再顺延。
 *
 * why 需要（2026-12-24 实证，task_1798062788683_1）：
 *   openclaw 型 worker 从执行起 **36 分钟零输出事件、工作区零变更**，看门狗每 240s 一拍，
 *   连续 8 拍「主进程仍活；活跃子进程 1；裁决 豁免顺延」，第 9 拍才判死 idle_timeout。
 *   ⇒ 「子进程还活着」被当成了「有人在产出」⇒ 卡死 worker 白占车道与 WIP 名额 36 分钟，
 *   违反 owner 从严令「不要让弱模型硬等到硬超时才失败」。
 *
 * 口径（判死能力从不让渡）：
 *   - 「零产出」= **输出事件 / 工作区文件变更 / 会话事件流推进**三者皆无（见
 *     {@link advanceIdleZeroProduction} 的 produced 口径）；
 *   - 有任一产出 ⇒ 连续计数**归零**（它还活着，且有产出 ⇒ 不连坐）；
 *   - 计数到顶后的下一次零产出豁免 ⇒ 走既有停止链收尸（abort ⇒ runtime 杀树 ⇒ exit 143），
 *     结算口径 `idle_timeout`（与看门狗自己的判死口径同名，便于既有分类码识别）。
 *
 * why 是 2：与传输层既有的豁免连坐上限（`IDLE_EXEMPTION_MAX_CONSECUTIVE = 2`）同量级 ——
 *   给「刚好处在静默里、但确实还在动」的 worker 留两拍余量，第三拍还零产出就收尸。
 */
export const IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS = 2;

/**
 * 空闲看门狗的**零产出账**推进（@since task_1798130490415_29）—— 纯函数，便于单测钉死。
 *
 * 口径：
 *   - `produced = true`（有产出）⇒ 连续计数归零，**永不**触发强制判死；
 *   - `produced = false`（零产出）⇒ 连续计数 +1；
 *   - 连续计数 > {@link IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS} ⇒ `forcedKill = true`
 *     （⇒ 强制判死 idle_timeout）。
 *
 * why 单独一个函数：这条口径**只有一份真相** —— 服务侧记账、传输侧看门狗、
 * 单测夹具都读它（写两份就迟早分叉 ⇒ 分叉了事故就复发）。
 */
export function advanceIdleZeroProduction(input: {
  /** 上一拍之后的连续零产出豁免次数。 */
  readonly previousStreak: number;
  /** 本拍有没有产出（输出事件 / 工作区文件变更 / 会话事件流推进）。 */
  readonly produced: boolean;
}): { readonly streak: number; readonly forcedKill: boolean } {
  const streak = input.produced ? 0 : input.previousStreak + 1;
  return { streak, forcedKill: streak > IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS };
}

/**
 * **一次车道预热的结果**（@since task_1797807603173_21 · mission_1797807517607_21）——
 *   探针回执 + 处置口径（proceed / degrade-allow / reject）。
 *
 * why 两样一起给：调用方（派单链）要的**不是**「探针成没成」而是「这条派单还发不发」——
 *   成没成在 `outcome.ok` 里，发不发在 `disposition` 里；合成一处免得两处各判一次
 *   （两处判迟早会不一致 —— 不一致的时候人查不出来）。
 */
export interface LaneWarmupRun {
  /** 探针回执（如实报事实）。 */
  readonly outcome: LaneWarmupOutcome;
  /** 处置口径：`proceed` 放行 / `degrade-allow` 降级放行 / `reject` 拒派。 */
  readonly disposition: LaneWarmupDisposition;
}

// ============================================================================
// 端口与常量
// ============================================================================

/** transport 端口：能跑一轮对话即可（结构上即 cli-transport 的 CliTransport / chat-service 的口）。 */
export interface TaskTransportPort {
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}

/** transport 工厂：agent 种类 → transport（生产复用 chat-transport-bridge 的 IPC 工厂；单测打桩）。 */
export type TaskTransportFactory = (kind: AgentKind) => TaskTransportPort;

/** task_meta.restartResume 的水合形状；只用于开机后的同 session 续接，不是任务相位。 */
export interface RestartResumeMarker {
  readonly sessionId: string;
  readonly interruptedAt: number;
  readonly workspaceLeaseRef?: TaskWorkspaceLeaseRef;
}

export function restartResumeMarkerOf(task: CharacterTask): RestartResumeMarker | null {
  return (task as CharacterTask & { readonly restartResume?: RestartResumeMarker }).restartResume ?? null;
}

/**
 * 任务落库记录（与 SQLite tasks 表一行同构）。
 * completed 的 output 是**全文**（调用方传全文覆盖事件里的摘要）。
 * artifacts（task_048）：completed 才携带 —— parseTaskArtifacts(全文) 的序列化成果物
 * （JSON 字符串）；缺省 = 无（非终态快照 / 解析不出）。
 * plan（task_049）：awaiting_approval（含被驳回待重提）快照携带 —— 计划草稿全文
 * （已剥离标记行）；approved 后 completed 的记录也带（溯源：这单是按哪份计划做完的）。
 * 缺省 = 无（非 plan-first 任务）。
 */
export interface TaskPersistRecord {
  readonly id: string;
  readonly characterId: string;
  readonly prompt: string;
  readonly status: TaskStatus;
  readonly output: string;
  /**
   * 崩溃改判的**受信标注**（@since task_1797268131392_88）。
   *
   * what：执行环核对验尸审计后写下的 `cli_crash_but_gates_green` —— 意思是
   *   「这次 failed 是 CLI/transport 崩溃，但验尸门禁全绿且交付非空」。
   * why 走任务记录而不是另立一份状态：编组处置需要它，而编组处置就在任务收尾这条既有路径上；
   *   另立状态会造出第二份任务真相。
   * why 标成受信类型（不是任意 string）：外部文本（worker 自述 / 回报载荷）**不能**伪造它 ——
   *   只有执行环内部算出来的才能带上这个键。
   */
  readonly failureReviewReason?: CliCrashButGatesGreen;
  /**
   * **交付事实**（@since task_1797854573942_16）—— 这次失败留下了什么交付物。
   *
   * what：零交付（`none`）/ 快照已成形（`formed`）/ 判不了（`unknown`）+ 指名哪笔 head 提交 ——
   *   编组相位判据的**交付状态维**输入（零交付 ⇒ 编组回 pending 可重派；
   *   快照已成形 ⇒ 编组不连坐 cancelled，落待复核等父会话并回）。
   * why 随终态记录走：结算事实（工作区 head 提交 vs 登记基点）只有执行环拿得到，
   *   终态事件里没有 —— 换乘一次（`failedDeliveries` 换乘表，取走即删），
   *   不落库（它是**这次失败**的判据输入，不是任务状态）。
   */
  readonly failedDelivery?: FailedDeliveryFacts;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  /** @since v3.24（task_048）；'' 不出现在这里 —— 解析不出就是缺省，不占字段。 */
  readonly artifacts?: string;
  /** @since v3.25（task_049）：计划草稿全文（见上）；落库层落进 character_tasks.plan 列。 */
  readonly plan?: string;
  /**
   * 任务类型（task-214 契约增补①，`kind` 列）：词表由项目类型包定义，本层只搬运。
   * 缺省 = 没给类型（老数据按缺省，不炸）。
   */
  readonly kind?: string;
  /**
   * 批准时刻（task-214 契约增补②，`approved_at` 列）：awaiting_approval → running 的那一刻。
   * 缺省 / null = 没被批准过。
   */
  readonly approvedAt?: number | null;
  /**
   * 取消时刻（task-214 契约增补②，`cancelled_at` 列）：queued → cancelled 的那一刻。
   * 缺省 / null = 没被取消过。
   */
  readonly cancelledAt?: number | null;
  /** 最近一次计划驳回时刻（task-214 契约增补⑦，`rejected_at` 列）。 */
  readonly rejectedAt?: number | null;
  /** 计划重提次数（task-214 契约增补⑦，`task_meta` JSON）。 */
  readonly resubmissionCount?: number;
  /** 前置角色任务 id（task-214 契约增补⑧，`task_meta` JSON）。 */
  readonly dependsOn?: readonly string[];
  /** @since v3.36（task_076）：关联 mission；缺省 / null = 普通任务，不触发 mission 回报。 */
  readonly missionId?: string | null;
  /**
   * 所属副本（@since v3.3，task_207 / M2-10 验收发现并修掉的写侧欠账）。
   *
   * why 必须带：`character_tasks` 的读口按副本过滤（`COALESCE(instance_id, 'wsp_sandbox')`）
   *   —— 写侧不写这一列 ⇒ 任务行永远落 NULL ⇒ **副本里派的任务在本副本读不回来**
   *   （反倒算进默认沙盒的池子）。core 的 `CharacterTask.instanceId` 是副本归属的真相源
   *   （M2-07 起任务创建时就盖上），这里只做**搬运**，不另立口径。
   * 缺省 / null = 未标注（老行 / 不带归属的来件）。
   */
  readonly instanceId?: ProjectInstanceId | null;
  /** @since v3.50（task-timeout）：任务自身超时；缺省 / NULL 老行按 DEFAULT_TASK_TIMEOUT_MS 读取。 */
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly maxOutputEvents?: number;
  /** 幂等派单键随快照落库；与 core 的 CharacterTask 字段一一对应。 */
  readonly idempotencyKey?: string;
  /** 驱动者来源随每次快照保留；后续写方缺字段时 DAO 会保留首次值。 */
  readonly driver?: string;
  /**
   * worker 会话 id（steer S1，mission_1796770596115_10）：落库层落进 character_tasks.session_id 列。
   * 缺省 / null = 没有会话（custom agent 无 session 语义 / 没进 transport）。
   */
  readonly sessionId?: string | null;
  /**
   * 拉取式任务字段（SAC A1）：与 core 的 CharacterTask 同名字段一一对应，随快照落库
   * （source / priority 进独立列，其余进 `task_meta` JSON）。
   * 缺省 = 旧的派单式快照（不带键，落库后与字段落地前的行逐列相同）。
   * workspace **push 任务也带**（@since task_1797944001849_18）—— 交付合同对两条派发路径
   *   都要跨重启保真（认领重算互斥 / 回执原样给 / extraRwPaths 的沙箱可写洞）；
   *   搬运挪进 taskEventToRecord（push / pull 同一车位），不再在这里判源。
   */
  readonly source?: TaskSource;
  readonly priority?: MissionPriority;
  readonly workspace?: TaskWorkspaceSpec;
  readonly spec?: TaskSpec;
  readonly labels?: TaskLabels;
  readonly family?: TaskFamily;
  readonly difficulty?: TaskDifficulty;
  readonly needs?: readonly string[];
  readonly risk?: TaskRisk;
  readonly poolHint?: readonly string[];
  readonly claim?: TaskClaim;
  readonly pipeline?: TaskPipeline;
  /**
   * goal 爬山循环状态（SAC E15）：落库层落进 character_tasks.goal 列（一段 JSON）。
   * 与 core 的 CharacterTask.goal 一一对应，随快照搬运；缺省 = 无 goal（不进爬山循环）。
   * goal.phase 是 goal 自己的相位（GOAL_PHASES），**不是**任务相位。
   */
  readonly goal?: TaskGoal;
  /**
   * 工作链在档记录（SAC E16）：落库层落进 character_tasks.link 列（一段 JSON）。
   * 与 core 的 CharacterTask.link 一一对应，随快照搬运；缺省 = 无链（不在任何衔接判定里）。
   * link.state 是链自己的状态词表（LINK_STATES），**不是**任务相位。
   */
  readonly link?: TaskLinkRecord;
  /**
   * 所属 program（SAC W4）：落库层落进 character_tasks.program_id 列。
   * 与 core 的 CharacterTask.programId 一一对应，随快照搬运；缺省 = 不属于任何 program。
   */
  readonly programId?: string;
  /**
   * **run 回执**（@since task_1797896411455_20 · Agent 兼容 S4）—— 本条快照所属那一轮的
   *   run 事实：runId + 受理 / 完成两态 + 观测到的 seq 跨度。
   *
   * why 走独立表（不落 character_tasks 的列）：那张表的 DDL 与 StratixDatabase **同构**、
   *   两处同步改（加列要连那份镜像一起动 —— 那是另一条线的写域）；run 回执是**旁挂**事实。
   * 缺省 = 这条快照不带 run 上下文（老写方逐字不变 ⇒ 落库面逐字不变）。
   */
  readonly runReceipt?: TaskRunReceipt;
  /**
   * **模型事实**（@since task_1797910368377_15）—— 本条快照所属任务的**双字段模型读数**：
   *   名义模型（请求的）+ 实跑模型（usage 回执自报的）+ 切换痕迹。
   *
   * why 走独立表（不落 character_tasks 的列）：同 run 回执 —— 那张表的 DDL 与
   *   StratixDatabase **同构**、两处同步改（加列要连那份镜像一起动 —— 那是另一条线的写域）；
   *   模型事实是**旁挂**事实（一任务一行、可独立回查）。
   * 缺省 = 这条快照不带模型事实（老写方逐字不变 ⇒ 落库面逐字不变）。
   */
  readonly modelFact?: ModelFact;
}

/**
 * **run 回执终态**（@since task_1797896411455_20 · Agent 兼容 S4）——
 *   `accepted` = **已受理**（进程已拉起、本轮在跑 —— **≠ 完成**）；
 *   `done` = **已完成**；`error` = 出错收尾。
 * why 与传输层事件词表逐字同源（accepted / done / error）：受理 ≠ 完成是 AGENT-COMPAT §7.3
 *   的硬口径，回执面不许另造近义词。
 */
export type TaskRunState = PersistedTaskRunState;

/**
 * **任务面 run 回执**（@since task_1797896411455_20 · Agent 兼容 S4）——
 *   一条任务**当前这一轮**的 run 受理事实（形状 = 落库那一行，见 task_run_receipts）。
 */
export type TaskRunReceipt = PersistedTaskRunReceipt;

/**
 * **任务面模型事实**（@since task_1797910368377_15）——
 *   一条任务的**双字段模型读数**：名义模型（请求的）+ 实跑模型（usage 回执自报的）+ 切换痕迹。
 * 形状与落库那一行同源（`task_model_facts`），判定与合并归 core 的纯模型
 *   （`src/core/usage/model-switch.ts`）—— 任务面只搬运不另立一份口径。
 */
export type TaskModelFact = ModelFact;

/**
 * **面板读数投影**（@since task_1797910368377_15）——
 *   面板显示「名义 / 实跑 / 有没有换过」的**唯一口径**（纯投影，无自持状态）。
 */
export type TaskModelFactView = ModelFactView;

// ---- 守门与占位文案（导出供单测断言，别在测试里抄一遍字符串）----

/**
 * 零运行事件终局的死因文案（@since task_1798051043267_16 · R2 引入；R3 触发条件收窄后口径不变）。
 *
 * what：把传输层给的终局证据拼成一句人话 —— 「CLI 压根没跑起来（一条运行事件都没产出）」。
 * why 模块级一份：执行环记账面 / 交付收尾面 / 回归测试共用同一口径（文案不许两处各写一份漂）。
 *
 * R3 说明：触发条件收窄后，本函数**只在**「有输出 且 零运行事件 且 零 message 投递」时被调用
 *   （text 模式整段收 —— message 已投递 ⇒ 不是异常形态 ⇒ 根本走不到这里）。
 */
export function zeroEventTerminalCauseText(evidence: {
  readonly parsedEventCount: number;
  readonly exitCode: number;
  readonly stderrTail: string;
  readonly lifetimeMs: number;
  readonly cwd: string | null;
  readonly swallowedParseCount?: number;
  readonly swallowedParseFirst?: string | null;
}): string {
  const parts: string[] = [
    'CLI 未产出任何运行事件即终局（零运行事件 · 零模型事件）',
    `exit=${evidence.exitCode}`,
    `存活=${Math.max(0, Math.round(evidence.lifetimeMs))}ms`,
    `cwd=${evidence.cwd ?? '<未设置>'}`,
  ];
  if ((evidence.swallowedParseCount ?? 0) > 0) {
    parts.push(`解析异常被吞 ${evidence.swallowedParseCount} 条`);
    if (evidence.swallowedParseFirst !== null && evidence.swallowedParseFirst !== undefined) {
      parts.push(`首条=${evidence.swallowedParseFirst}`);
    }
  }
  const stderr = evidence.stderrTail.trim();
  if (stderr.length > 0) parts.push(`stderr=${stderr}`);
  return parts.join('；');
}

/** agent 未检出 / 未安装（出队守门拦截 → 任务直接 failed）。 */
export const TASK_MSG_NOT_INSTALLED = '该 CLI 未安装，任务无法执行';

/** 角色没绑 agent 种类（老档案 / 引导没走完）。 */
export const TASK_MSG_UNBOUND = '该角色未绑定 CLI agent，任务无法执行';

/** 角色档案不在状态里（刚被删 / 快照未到）。 */
export const TASK_MSG_NO_PROFILE = '未找到该角色的档案，任务无法执行';

/**
 * 角色绑定的 CLI 已被健康监测判离线（@since v3.30，task_054：035 守门只看「在档 + 已检出」
 * —— 二进制在盘上但进程级掉线（崩溃 / 探测连续失败）时照样能过田门；这里补上在线位裁决）。
 * 导出构建器供单测断言，别在测试里抄字符串。
 */
export function taskOfflineReason(name: string): string {
  return `「${name}」当前离线，任务无法执行`;
}

// @since task-engine-extract-s2：传输层错误码 → 任务失败原因前缀的词表迁入 @stratix-rts/task-engine
//   （packages/task-engine/src/task-failure-text.ts，与 taskErrorText 同源，逐字不变）——
//   本文件不再另持一份（两份词表必然漂移：一边前缀改了、另一边按旧前缀反推失败码）。

/**
 * 「输出活动」会话埋点的最小间隔（ms）—— @since task_1797232279463_33。
 *
 * why 需要：worker 的 stdout / stderr **不落会话事件** —— 会话面（task_run session）
 *   此前只有 task_started / step / output_tail / completed / failed 五类，
 *   而 `message` 事件只进任务输出缓冲与实时 tail 视图 ⇒ **干着活的 worker 在会话面看过去像挂死**
 *   （真机事故 2026-12-14 14:38–15:05，task_1797229384787_24：resume 续轮 27 分钟零会话事件，
 *   运维只能靠 session.log 判断，判成「挂死」）。
 * why 是 60s：一条会话的事件数有上限（DEFAULT_TASK_EVENT_CAP = 50）——
 *   每秒一条会把上限吃光（后续 step 埋点全被挤掉）；每分钟一条足够回答「还活着吗 / 在推进吗」。
 * why 不按字数记：字数多不代表在推进（worker 可以反复刷同一段），按**时间**节流才看得出节奏。
 * why 起步窗口内不记（同一个 60s）：短任务（毫秒级跑完）不需要「活着」的证据 ——
 *   它的会话事件序列与本改动前**逐字一致**（既有钉子 src/app/__tests__/task-session-events.test.ts
 *   与 src/stratix-gateway/service/__tests__/session-wiring.test.ts 都钉死了成功路径的事件序列）。
 */
const OUTPUT_ACTIVITY_EVENT_INTERVAL_MS = 60_000;

// ============================================================================
// 上游限流熔断器（@since task_246）
// ============================================================================

/**
 * 熔断器参数（可注入时钟 —— **单测不得真睡**）。
 *
 * why 有界：Token Plan 的用量上限是**配额**（不是崩溃）—— 冷却必须能自己到期，
 *   且退避有上限，否则一次事故就把这条 kind 封死到天荒地老。
 */
export interface RateLimitBreakerOptions {
  /** 时钟（缺省 Date.now）。单测注入可控时钟。 */
  readonly now?: () => number;
  /** 首次 429 的冷却时长（ms；缺省 60s）。 */
  readonly baseCooldownMs?: number;
  /** 冷却上限（ms；缺省 30min）—— 指数退避与上游建议的等待都受它封顶。 */
  readonly maxCooldownMs?: number;
  /** 指数退避的倍数上限（缺省 8）。 */
  readonly maxBackoffMultiplier?: number;
  /**
   * 配额耗尽时**配置明确给出**的冷却时长（ms；@since task_248）。
   *
   * why 单独一项：普通限流的冷却上限是 30min，配额耗尽要走的是**长窗口**
   *   （MiniMax Token Plan 是 5 小时滚动窗口）—— 两者不可共用同一套上限。
   *   缺省 = 没说 ⇒ 走 `resolveQuotaRecovery` 的默认窗口策略（可审计的兜底，不是上游事实）。
   */
  readonly quotaCooldownMs?: number;
  /**
   * 配额冷却的**上限**（ms；缺省 24h）—— @since task_248。
   *
   * why 独立于 `maxCooldownMs`：配额冷却**不受**普通 30min 上限截断，
   *   但任何来源（上游 / 配置 / 默认 × 退避）都必须受这个 24h 上限封顶 ⇒ 有界。
   */
  readonly quotaMaxCooldownMs?: number;
  /**
   * 配额冷却的**默认窗口**（ms；**生产缺省 45 分钟**）—— @since task_248；
   *   @since task_1798078688024_14（生产缺省从「写死的 5h」改为**可配置**，缺省 45 分钟）。
   *
   * why 5h 那套不再是生产缺省：owner 事实是「MiniMax Token Plan 采用 5 小时滚动窗口」，
   *   但**上游没给恢复时刻**时，这个窗口只是**猜测** —— 真机 2026-12-24 09:31 实证：
   *   429 的 payload 里 `rateLimits=null`（无 reset 信息），真实窗口 ≈10 分钟就恢复，
   *   盲等 5 小时白丢整条车道。猜测的上界不该是 5 小时 ⇒ 生产缺省 45 分钟
   *   （可由 `STRATIX_QUOTA_COOLDOWN_MS` 覆盖，见 {@link RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS}）。
   *
   * 上游给了恢复时刻（`resetAt` / `retryAfterMs`）⇒ **仍优先用上游的值**（既有语义零改动）。
   */
  readonly quotaDefaultCooldownMs?: number;
  /** 配额连续耗尽的退避倍数（缺省 2）—— 再耗尽要更久，但受 24h 上限封顶（有界）。 */
  readonly quotaBackoffMultiplier?: number;
  /**
   * **心跳的缺省第一档间隔**（ms；缺省 15min）—— @since mission_1797720454678_8。
   *
   * why 独立于冷却参数：心跳节奏是**问上游还在不在**的节奏，
   *   与「上游让我们等多久」（退避提示）是两件事 —— 前者是我们定的，后者是上游给的。
   */
  readonly heartbeatBaseIntervalMs?: number;
  /**
   * **心跳间隔的上限档**（ms；缺省 30min）—— 退避涨到它为止（**有界**）。
   *
   * why 要上限：通道可能永久坏（凭据失效 / 账号停用）⇒ 心跳间隔不许无限增长，
   *   否则「越坏越久才探一次」会变成事实上的停止探活。
   */
  readonly heartbeatMaxIntervalMs?: number;
  /** 心跳间隔的退避倍数（缺省 8）—— 与上限档一起把缺省节奏定成 15 / 30 两档。 */
  readonly heartbeatIntervalMultiplier?: number;
  /**
   * 两次心跳探测之间的**地板**（ms；缺省 30s）—— 防「探针自旋」。
   *
   * why：心跳间隔可被配得很小（甚至 0），照排期就会每次探测都真打一次上游
   *   ⇒ 白烧额度还占 CPU。地板只管探测频率，不影响受理判据。
   */
  readonly heartbeatMinIntervalMs?: number;
  /**
   * 连续**零产出判死**多少次 ⇒ 派单均衡排除这条车道（@since task_1798549269842_121；
   * 缺省 {@link LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD}）。
   *
   * why 与心跳账分开配：零产出判死是**任务侧证据**（受理后零产出 = 车道坏了），
   *   心跳失败是**探测侧证据**（上游还认不认我们）—— 阈值可以按各自的实际灵敏度配。
   */
  readonly zeroOutputDeathThreshold?: number;
  /**
   * 配额分组（@since task_260）—— 同组的 kind **共用一条熔断通道**。
   *
   * why 需要：`claude-code` 与 `minimax` 在本机**共用同一个 MiniMax Token Plan** ——
   *   配额是**同一份额度**，一条耗尽另一条也该停；各封各的会让两条路轮流把额度烧穿。
   *
   * 语义（分组后自然成立）：
   *   - 同组的所有 kind 落到**同一条** RateLimitChannel（status / cooldownUntil /
   *     failures / quotaFailures / lastKind / generation **全部共享**）；
   *   - half-open 的「只放一路试通」在**整组范围内**严格单路（整组共用一个试通名额）；
   *   - 任意一路 **done** ⇒ **整组**恢复（closed）并清零退避；
   *   - 未分组的 kind 行为与今天**逐字一致**（缺省 = 不分组）。
   *   - 唯一附加维度：openclaw 显式模型按 `kind + model` 分域；无模型角色与其它 kind 仍走上面的旧键。
   *
   * 构造期校验（违反即 `throw new Error`，**不静默忽略**）：
   *   同一个 kind 出现在两个分组 / 某组去重后成员少于 2 个 / 成员不是合法内置 kind。
   */
  readonly quotaGroups?: readonly (readonly AgentKind[])[];
  /**
   * 熔断状态的持久化端口（@since task_1796755150215_15）。
   *
   * 口径：文件是熔断器的**快照**，不是第二个真相源 —— 裁决（admit / settle）只在这里；
   *   构造期 `load()` 一次（只恢复**未过期**的冷却），之后通道态确实变了才 `save`。
   *   缺省 / 不给 ⇒ 不落盘、不恢复（渲染侧 / 既有单测行为**逐字不变**）。
   */
  readonly persistence?: RateLimitBreakerPersistence;
  /**
   * 熔断器自己的日志口（@since task_1796755150215_15；缺省静默）：
   *   恢复 / 丢弃 / 落盘失败各记一行（「恢复还是新建」要能从日志看出来）。
   */
  readonly logger?: (line: string) => void;
  /**
   * 通道观察态变化的通知口（@since mission_1797720454678_8；缺省静默）。
   *
   * 什么时候会响：**只有两处**（其余变化不打扰人）：
   *   - `channel_unavailable` —— 连续心跳失败达阈值 ⇒ 标注「疑似永久不可用」
   *     （**一次性**：同一条通道的同一次不可用只响一次，恢复前不再响）；
   *   - `channel_recovered` —— 撤标注回岗（恢复后响一次）。
   *
   * why 是口而不是直接写日志：通知要送到**副驾 / owner** 面前（HUD 通知面），
   *   日志只有运维看得见；组合根接 pushNotice 那一族。
   */
  readonly onChannelHealthEvent?: (event: ChannelHealthEvent) => void;
  /**
   * 「疑似永久不可用」的判定阈值（连续心跳失败次数；缺省 3）——
   * @since mission_1797720454678_8。
   *
   * why 可配：不同上游的抖动幅度不同（有的通道偶发失败很正常），
   *   阈值太低会把**偶发**失败误标成「永久不可用」（误封一条好通道）；
   *   太高则真坏了也不标（派单方还在往里撞）。
   */
  readonly heartbeatUnavailableThreshold?: number;
}

/**
 * 通道观察态的**变化事件**（@since mission_1797720454678_8）。
 *
 * why 只这两种：观察态的其余变化（失败计数 +1、档位前进）不值钱，
 *   只有「疑似永久不可用」与「恢复回岗」这两件事需要人知道。
 */
export type ChannelHealthEvent =
  | {
      readonly type: 'channel_unavailable';
      /** 通道键（分组 = 组内首个成员；未分组 = kind 本身）。 */
      readonly channel: string;
      /** 落在这条通道上的全部 kind（配额分组时不止一个）。 */
      readonly kinds: readonly string[];
      /** 连续心跳失败次数（达阈值那一刻的计数）。 */
      readonly consecutiveFailures: number;
      /** 事件时刻（ms；熔断器时钟口径）。 */
      readonly at: number;
    }
  | {
      readonly type: 'channel_recovered';
      readonly channel: string;
      readonly kinds: readonly string[];
      /** 恢复前连续失败过多少次（0 = 没失败过就恢复了）。 */
      readonly consecutiveFailures: number;
      readonly at: number;
    };

/**
 * 心跳间隔的**缺省第一档**（15 分钟）—— @since mission_1797720454678_8。
 *
 * why 从「首次 429 冷却 1 分钟」改成 15 分钟：owner 定调「通道管理收敛为观察态 + 心跳，
 *   节奏缺省 15 / 30 分钟」—— 那一分钟是**猜**上游何时恢复，心跳是**问**。
 *   上游给了恢复提示（Retry-After / resetAt）时照旧采纳上游的（证据优先，见 settleInner）。
 */
export const RATE_LIMIT_BASE_COOLDOWN_MS = 15 * 60_000;
/** 心跳间隔上限（30 分钟）—— 退避再高也不许超过它（**有界**）。 */
export const RATE_LIMIT_MAX_COOLDOWN_MS = 30 * 60_000;
/** 指数退避的倍数上限（缺省 8 ⇒ 缺省两档：15 分钟 → 30 分钟封顶）。 */
export const RATE_LIMIT_MAX_BACKOFF_MULTIPLIER = 8;
/** 心跳探测的最小提示与有界等待。 */
export const RATE_LIMIT_HEARTBEAT_PROMPT = 'Reply with OK.';
export const RATE_LIMIT_HEARTBEAT_TIMEOUT_MS = 60_000;
/**
 * 单路心跳探测的输出事件预算（@since mission_1797720449036_5）。
 *
 * why 不是 1：jsonl adapter（claude-code 等）真实流**首条是 init/system 前导行**，解析成
 *   session 事件 —— `pumpEvents` 里它在 `applySession` 去重后照样经 `admitOutputEvent()`
 *   计入预算，第二条才是 assistant 回复。旧预算 1 下第二个计数事件必然触发
 *   `terminate('output_budget_exceeded')` ⇒ 探针收到 error ⇒ 心跳结算 failed
 *   续窗 —— 结构性必败（journal 实证：12-20 00:05→06:35 连续 14 个 generation
 *   均死于该码，`结果=done` 计数 0）。2 = 覆盖「前导计数事件至多 1 条 + 首条 message」的
 *   **最小**常数：前导已与回复同行的形态（opencode 同行 session+text）也恰好够；
 *   失控保护语义不放松 —— 前导之后的垃圾真实产出超预算仍照旧终止（回归钉子见
 *   `src/app/services/cli-transport/__tests__/quota-probe-jsonl-budget.test.ts`）。
 *   探测循环结算语义（首 message ⇒ done）与 60s 墙钟逐字不动；正式任务的全局预算口径
 *   不经此处（`executionOptionsFor` 链路零变化）。
 */
export const RATE_LIMIT_HEARTBEAT_MAX_OUTPUT_EVENTS = 2;

/** 通道状态：closed（正常） / open（冷却中） / half_open（试通中）。 */
export type RateLimitStatus = 'closed' | 'open' | 'half_open';

/** 通道状态的只读视图（观察口：单测 / 调试）。 */
export interface RateLimitChannelView {
  readonly status: RateLimitStatus;
  /** 冷却到什么时候（ms 时间戳；closed 时为 0）。 */
  readonly cooldownUntil: number;
  /**
   * **观察态**（@since mission_1797720454678_8）—— 受理判据就是它
   * （健康 / 异常 / 疑似永久不可用），`status` 是近端探测记账。
   */
  readonly observation: ChannelObservationStatus;
  /**
   * 下一次心跳到期时刻（ms；0 = 没有排期 = 通道健康不必探）——
   * @since mission_1797720454678_8。
   *
   * why 与 `cooldownUntil` 分开：`cooldownUntil` 是**退避提示**（上游给的恢复时刻），
   *   `nextHeartbeatAt` 是**心跳排期**（我们什么时候去问）—— 受理看后者。
   */
  readonly nextHeartbeatAt: number;
  /** 连续心跳失败次数（达阈值 ⇒ 疑似永久不可用）。 */
  readonly heartbeatFailures: number;
  /** 最近一次心跳探测时刻（ms；0 = 从没探过）。 */
  readonly lastHeartbeatAt: number;
  /** 最近一次心跳探测结果（true = 上游有响应；null = 从没探过）。 */
  readonly lastHeartbeatOk: boolean | null;
  /** 这条通道是不是「疑似永久不可用」（连续心跳失败达阈值；心跳仍在继续）。 */
  readonly unavailable: boolean;
  /**
   * 连续**零产出判死**次数（@since task_1798549269842_121）—— 通道健康账的另一个格子。
   *
   * why 进视图：派单均衡的排除判据（gateway assign / 调度泵）只吃**读口快照**，
   *   不摸熔断器内部态 —— 计数不进视图，两处消费面就看不见这本账。
   *   why 可选：`RateLimitChannelView` 是跨层契约面，旧快照 / 桩没带它 = 从没出过事
   *   （消费面按 `(view.zeroOutputDeaths ?? 0)` 判，缺字段语义无损）。
   *   进程内计数（**不落盘**，见 persist 的取舍注）：成功心跳 / 人工复位清零。
   */
  readonly zeroOutputDeaths?: number;
  /** 连续 429 次数（退避档位；成功清零）。 */
  readonly failures: number;
  /**
   * 连续**配额耗尽**次数（@since task_248）—— 与普通 429 的 `failures` **分开记**。
   *
   * why 分开：两者的退避档位完全不同（普通 429 是分钟级、配额耗尽是小时级），
   *   混在一个计数器里会让「撞了 3 次普通 429」把配额档位也抬上去（把通道封得更久）。
   */
  readonly quotaFailures: number;
  /** 最近一次限流结算的分类（@since task_248；没限流过 = undefined）。 */
  readonly lastKind?: RateLimitKind;
  /** 状态世代：每次开闸 +1 —— 用来识别「更早那批任务」的迟到终态。 */
  readonly generation: number;
  /**
   * 这条通道的熔断态是不是**重启后从快照恢复来的**（@since task_1796755150215_15）。
   *
   *   - true = 冷却是上个进程定的（重启不算「再试一次」）；
   *   - 通道转到 closed 时清回 false（之后的熔断都是本进程新建的）。
   */
  readonly restored: boolean;
}

/**
 * 通道的**只读清单条目**（@since task_264）—— 观察口的对外形状。
 *
 * why 是清单而不是裸视图：一条通道（channel）可能承载**多个** kind
 *   （配额分组时同组共用一条通道）⇒ 只给 kind + 状态是不够的 ——
 *   读口必须能说清「这条通道上有谁」。
 */
export interface RateLimitChannelSummary {
  /** 通道键（分组 = 组内首个成员；未分组 = kind 本身）。 */
  readonly key: AgentKind;
  /** openclaw 显式模型分域；缺省 = 既有 kind / 配额组通道。 */
  readonly model?: string;
  /** 落在这条通道上的全部 kind（未分组 = `[key]`）。 */
  readonly kinds: readonly AgentKind[];
  /** 既有观察口的状态（status / cooldownUntil / failures / quotaFailures / lastKind / generation）。 */
  readonly view: RateLimitChannelView;
}

/**
 * 限流熔断的**只读快照**（@since task_264）—— 读口唯一的数据形状。
 *
 * why 只是一份投影：不新增第二份状态 —— quotaGroups 是**配置**（回显），
 *   channels 是**既有熔断器**的投影，now 是读这一刻的时刻。
 */
export interface TaskRateLimitSnapshot {
  /** 解析后的配额分组（未配置 = `[]`）。 */
  readonly quotaGroups: readonly (readonly AgentKind[])[];
  /** 已经建出来的通道（没建过 = `[]`，如实不编造）。 */
  readonly channels: readonly RateLimitChannelSummary[];
  /** 读这一刻的时刻（ms 时间戳；与冷却剩余同一时钟口径）。 */
  readonly now: number;
}

/** 准入结果：允许（带世代号）/ 拒绝（带原因与剩余冷却）。 */
export interface RateLimitAdmission {
  readonly allowed: boolean;
  readonly generation: number;
  readonly message?: string;
  readonly retryAfterMs?: number;
  /**
   * 本次熔断的**限流分类**（@since task_248）—— 配额耗尽时是 `quota_exhausted`。
   *
   * why 带上：快速失败的那条 error 事件要能说明「是配额没了（等几小时）」还是
   *   「普通限流（等几十秒）」—— 上层展示与审计都靠它。
   */
  readonly rateLimitKind?: RateLimitKind;
  /**
   * 拒绝的**原因分类**（@since task_1797270673953_105；@since mission_1797720454678_8 扩词表）——
   *   `heartbeat_pending`（心跳还没到期：最近一次证据是异常，通道状态未知）/
   *   `probe_busy`（探活名额已被占）/ `channel_unavailable`（疑似永久不可用）。
   *
   * why 要分类：几种拒绝的**后续动作不同** ——
   *   `heartbeat_pending` 是「通道此刻异常，等下一次心跳给证据」（调用方照 retryAfterMs 再来）；
   *   `probe_busy` 是「有一路正在探活，通道马上就要恢复」
   *   （这一路**原地等待**即可 —— 烧掉它是白烧：进程压根没拉起，单子却被判死，
   *     编组任务跟着连坐，见 mission_147 事故）；
   *   `channel_unavailable` 是「这条通道大概坏了」（心跳仍在继续，但派单方该改道或排队）。
   */
  readonly blockedBy?: 'heartbeat_pending' | 'probe_busy' | 'channel_unavailable';
}

/** 终局口径：done（成功）/ rate_limited（限流）/ failed（其它失败）。 */
export type RateLimitOutcome = 'done' | 'rate_limited' | 'failed';

/**
 * 零产出判死的**均衡排除阈值**常量转发（@since task_1798549269842_121）——
 *   真值与纯判据都收在 `./channel-heartbeat`（单一出处）；这里转发一份，
 *   给 gateway 均衡排除判据（`incidentLaneReason` 第三档）用 —— 阈值只有一份。
 */
export { LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD } from './channel-heartbeat';

/**
 * 限流结算的**附加信息**（@since task_248）—— `settle` 的可选末参。
 *
 * why 是可选末参而不是改既有签名：`settle(kind, generation, outcome, retryAfterMs)`
 *   是既有调用形状（task_246 起的全部调用点），保持**逐字兼容**；
 *   老调用不传 ⇒ 语义不变（按普通限流结算）。
 */
export interface RateLimitSettleInfo {
  /** 限流分类（缺省 = 普通限流 transient）。 */
  readonly rateLimitKind?: RateLimitKind;
  /** 上游明确给出的**绝对恢复时刻**（ms 时间戳）；上游没给就没有这个字段。 */
  readonly resetAt?: number;
}

/**
 * 限流结算的结果（@since task_268）—— `settle()` 的返回值。
 *
 * why 要返回值：观测日志必须能说清「这次结算**生效了没有**」——
 *   此前只有一句「冷却=unknown」，读起来像「不知道」，
 *   实际是「这次结算没生效」（换代保护丢弃）—— 两件事运维分不出来。
 *
 * 口径：
 *   - `applied: true`  —— 结算**生效**（含「本来就不需要改状态」的情形：
 *     通道本来就通、旧终态之外的普通结算）；
 *   - `applied: false` —— 结算被**换代保护丢弃**（迟到的旧终态不许改动更新的状态）。
 */
export type RateLimitSettleResult =
  | { readonly applied: true }
  | { readonly applied: false; readonly reason: 'stale_generation' };

/**
 * 一路**心跳探测**的租约（@since mission_1797720454678_8）——
 * 不占用正式任务的 half-open 试通名额。
 *
 * why 独立租约：心跳探测是**问上游还在不在**（最小提示 + 有界等待），
 *   不是业务任务 —— 它不该占掉业务任务的探活名额，也不该被业务任务的结算改写。
 */
export interface ChannelHeartbeatLease {
  readonly kind: AgentKind;
  /** openclaw 显式模型分域；缺省 = 既有 kind / 配额组通道。 */
  readonly model?: string;
  readonly generation: number;
  readonly token: number;
}

export interface RateLimitBreaker {
  /** 准入：这条任务能不能真的拉起 CLI 进程。 */
  admit(kind: AgentKind, model?: string | null): RateLimitAdmission;
  /**
   * 终局回报（按准入时的世代结算 —— 迟到的旧终态不覆盖更新的状态）。
   *
   * @since task_268：**429（rate_limited）不受换代保护丢弃** ——
   *   429 是「此刻」的证据，与这条任务何时 admitted 无关；
   *   `done` / `failed` 的换代语义**一字不改**（旧任务的成功不许把刚开的熔断关掉）。
   *   返回值说明这次结算**是否生效**（见 {@link RateLimitSettleResult}）。
   */
  settle(
    kind: AgentKind,
    generation: number,
    outcome: RateLimitOutcome,
    retryAfterMs?: number,
    rateLimit?: RateLimitSettleInfo,
    model?: string | null
  ): RateLimitSettleResult;
  /** 观察口。 */
  stateOf(kind: AgentKind, model?: string | null): RateLimitChannelView;
  /**
   * 等通道恢复（@since task_1797270673953_105）——
   *   **半开试通名额被占**时的那一路：原地等，等试通结算、通道恢复后**自动续跑**。
   *
   * why 要这个口（mission_147 事故）：half-open 期间同通道的并发另一路，
   *   今天被判死（failed）⇒ **零工作**（进程压根没拉起）却把编组任务连坐掉。
   *   这一路的正确归宿是「等」—— 通道一恢复它就该跑，而不是白死一次。
   *
   * 口径：返回**准入通过**的那份 admission（调用方照常拉起进程）；
   *   调用方被中止 ⇒ 返回 `null`（调用方按既有收尾口径处理，不静默挂死）。
   */
  waitForAdmission(
    kind: AgentKind,
    options?: { readonly signal?: AbortSignal; readonly model?: string | null }
  ): Promise<RateLimitAdmission | null>;
  /**
   * 观察口：**通道清单**（@since task_264）—— 已经建出来的那些通道。
   *
   * 口径：
   *   - **懒建语义**：只列真正创建过的通道（`stateFor` 建过的）——
   *     列清单**不得**顺手把没碰过的 kind 也建出来（否则「清单里有几条」就是假的）；
   *   - **一条通道 = 一组 kind**：分组时（task_260）同组共用一条通道 ⇒
   *     清单项必须带 `kinds`（这条通道上有谁），否则读口说不清「封的是哪几条路」；
   *   - 按通道键排序（稳定序 ⇒ 读口输出可 diff）。
   */
  list(): readonly RateLimitChannelSummary[];
  /**
   * 观察口：**解析后的配额分组**（@since task_264）—— 原样回显构造期解析出的分组。
   *
   * why 要回显：读口得让人知道「这些通道为什么会共用」——
   *   清单只给通道不给分组，就没法区分「分组共用」与「各管各的」。
   */
  quotaGroups(): readonly (readonly AgentKind[])[];
  /**
   * **下一次心跳到期**的时刻（ms；null = 没有待探测的通道）——
   * @since mission_1797720454678_8。
   *
   * why 是「最早的那一个」：调度器据此排下一次定时器（单飞 ⇒ 一次只探一条通道）。
   */
  nextHeartbeatAt(): number | null;
  /**
   * 认领一路**到期**的心跳探测（@since mission_1797720454678_8）。
   *
   * 口径：只认领**观察态异常**的通道（健康的不必探）；单飞（一条通道同时只一路探测）。
   */
  claimHeartbeat(kind?: AgentKind, model?: string | null): ChannelHeartbeatLease | null;
  /**
   * 结算心跳探测（@since mission_1797720454678_8）：
   *   - 成功 ⇒ **观察态回健康**（受理恢复）+ 审计 + 通知；
   *   - 失败 ⇒ 连续失败 +1、按档位排下一次心跳；
   *     连续失败**达阈值** ⇒ 标注「疑似永久不可用」（**一次性**通知），心跳**继续**。
   */
  settleHeartbeat(lease: ChannelHeartbeatLease, outcome: ChannelHeartbeatOutcome): RateLimitSettleResult;
  /** 服务停止时释放未结算租约，不改变已落快照的下次探测相位。 */
  releaseHeartbeat(lease: ChannelHeartbeatLease): void;
  /**
   * **提前探**（@since mission_1797720454678_8）：把某条通道的下一次心跳提到此刻。
   *
   * why 需要：心跳节奏是缺省档（15 / 30 分钟），但**有派单需求**时不该等那么久 ——
   *   副驾传参（`heartbeat_probe`）走这个口。
   *
   * @returns 有没有真的提前（通道健康 ⇒ 本来就没有排期 ⇒ 无事可做）。
   */
  requestHeartbeatNow(kind: AgentKind, model?: string | null): boolean;
  /**
   * **调整心跳节奏**（@since mission_1797720454678_8）：覆盖某条通道的心跳间隔。
   *
   * @param intervalMs 新间隔（ms）；null = 撤掉覆盖（回到缺省档）。
   * @returns 有没有生效（通道压根没建过 ⇒ false）。
   */
  setHeartbeatInterval(kind: AgentKind, intervalMs: number | null, model?: string | null): boolean;
  /**
   * **记一笔零产出判死**（@since task_1798549269842_121）——
   *   受理后**零产出**的运营死因（失败分类码 `idle_timeout`：空闲看门狗判死 /
   *   空闲零产出豁免连坐到顶 / openclaw 受理段 provision_timeout fail-fast）进**通道健康账**：
   *   同通道累计达阈值（缺省 3，可配）⇒ 观察态落 degraded + 心跳排期兜底，
   *   **派单均衡排除该车道**（受理判据零改动 —— 拒单门仍只认既有口径）。
   *
   * why 走窄口而不是直接改观察态：观察态的其余写入口都有各自的证据链
   *   （429 结算 / 心跳结算 / 人工复位），零产出判死是**任务侧**的新证据源 ——
   *   从窄口进，谁在什么时候喂了账，一眼看得见。
   *
   * @returns 有没有生效（通道压根没建过 ⇒ false；生效即 true）。
   */
  noteZeroOutputDeath(kind: AgentKind, model?: string | null): boolean;
  /**
   * **复位观察态**（@since mission_1797720454678_8）—— **逃生舱**。
   *
   * 口径：把这条通道的观察态拉回**健康**（撤「疑似永久不可用」标注、清心跳排期、
   *   清退避计数与冷却点）—— 前提是**人**确认了通道其实可用（例如刚换了凭据）。
   *
   * why 需要：观察态是**结论**，结论会过期。没有逃生舱 ⇒ 一次误判就把这条通道
   *   永久停用（心跳虽在探，但探不出好结果时永远回不来）。
   *   这是**唯一**的人工写入口 —— 其余状态变化一律来自上游证据。
   *
   * @returns 有没有生效（通道压根没建过 ⇒ false）。
   */
  resetObservation(kind: AgentKind, model?: string | null): boolean;
}

/** 通道内部态（可变）。 */
interface RateLimitChannel {
  /** 既有 kind / 配额组通道键；显式模型只作为 openclaw 的附加分域。 */
  readonly key: AgentKind;
  /** openclaw 显式模型；缺省字段不在 = 旧通道。 */
  readonly model?: string;
  status: RateLimitStatus;
  /**
   * **退避提示**：上游给的（或本地退避算出的）恢复时刻（ms）——
   * @since mission_1797720454678_8 起**不参与受理裁决**（受理看心跳排期）。
   */
  cooldownUntil: number;
  failures: number;
  /** 连续配额耗尽次数（与 `failures` 分开）。 */
  quotaFailures: number;
  /** 最近一次限流结算的分类。 */
  lastKind?: RateLimitKind;
  generation: number;
  /** 熔断态是否重启后从快照恢复来的（转到 closed 时清回 false）。 */
  restored: boolean;
  /**
   * **心跳态**（观察态 + 排期 + 连续失败）—— @since mission_1797720454678_8。
   *
   * why 与 `status` 分开：`status` 是**近端探测记账**（谁占着探活名额），
   *   心跳态是**观察结论**（这条通道现在能不能派活）—— 生命周期不同，混一份会失真。
   */
  heartbeat: ChannelHeartbeatState;
  /** 本进程内的心跳单飞令牌；不落盘，重启后旧探测自然失效。 */
  heartbeatToken?: number;
  /** 发起本轮心跳的 kind；分组通道沿用同一路径探测。 */
  heartbeatKind?: AgentKind;
}

/** 快照里带的心跳相位字段（@since mission_1797720454678_8）。 */
interface RateLimitHeartbeatSnapshotFields {
  readonly nextHeartbeatAt?: number;
  readonly heartbeatFailures?: number;
  readonly lastHeartbeatAt?: number;
  readonly lastHeartbeatOk?: boolean | null;
  readonly unavailable?: boolean;
  readonly unavailableNotified?: boolean;
}

/**
 * 造熔断器（默认每个 kind / 配额组一条通道；openclaw 显式模型另按模型分域）。
 *
 * ============ 状态机 ============
 *   closed  ──429──▶  open ──冷却到期──▶  half_open ──done──▶ closed（退避清零）
 *                      ▲                    │
 *                      └────429（退避 +1）───┘
 *
 * 口径：
 *   - **open**：同 kind 的新任务在**调用真实 transport.spawn 之前**快速失败
 *     （不创建 CLI 进程）—— 事故里两个任务各撞了 10 次 429，就是缺这道闸；
 *   - **half_open**：只放**一路**真实任务试通，同 kind 的并发另一路快速失败；
 *     **试通结算前严格单路**（不设超时回收兜底 —— 兜底会让第二个真实任务与
 *     仍在运行的试通并发，一起撞上游配额）；
 *   - **done**：通道恢复（closed）并清零退避 ⇒ 下次 429 从第一档重新算；
 *   - **再次 429**：冷却按有界指数退避增长（上游给了 retryAfterMs 就**直接采纳**它，
 *     仅受上限封顶 —— 不许用本地退避把它拉长）。
 *
 * ============ 配额耗尽 vs 普通限流（@since task_248）============
 *   同样是「上游不让用了」，但**处置完全不同**：
 *   - **普通限流（transient）**：短退避 + 采纳上游 Retry-After（既有语义，一字不改）；
 *   - **配额耗尽（quota_exhausted）**：**长窗口** —— 恢复时间按
 *     `resetAt > retryAfterMs > 配置 > 默认` 解析（`resolveQuotaRecovery`），
 *     **不受**普通 30min 上限截断，但受配额自己的 24h 上限封顶（⇒ 有界）。
 *   - 两条计数**分开记**（`failures` / `quotaFailures`）：退避档位不同，混记会互相抬高；
 *   - 配额长窗口内另有独立低成本探针：首次 15min，失败指数退避且受普通 30min 上限封顶；
 *     探针不占 half-open 名额，成功立即 closed；其失败计数与正式任务的两类 429 计数分离；
 *   - 成功（done）后**两者都清零**；
 *   - half-open 的非 429 失败（CLI 崩了 / 超时 / 被取消）**仍按既有短冷却**结算 ——
 *     不许拿配额窗口（几小时）去盖一次普通失败（那会把通道误封成小时级）。
 *
 * ============ 换代保护与「在途旧任务的 429」（@since task_268）============
 *   换代保护的本意是「**旧任务的成功**不许把刚开的熔断关掉」；
 *   但同一道门若把**在途旧任务此刻刚收到的 429**也丢了，熔断就会**少计失败** ——
 *   那是真证据（CLI 刚被上游拒绝），丢掉它等于放更多注定失败的任务去撞上游。
 *   口径（settle 的 `outcome === 'rate_limited'`）：
 *     - **不受换代保护丢弃**（429 是「此刻」的证据，与何时 admitted 无关）；
 *     - 通道 `closed` ⇒ 按一次失败开闸（failures + 1、冷却按既有退避 / retryAfterMs 口径）并**换代**；
 *     - 通道 `half_open` ⇒ 重新开闸（failures + 1）并**换代**（与「试通又撞 429」逐字一致）；
 *     - 通道 `open`（且这次结算来自**换代前派出的旧任务**）⇒ **不改冷却**（不缩短也不延长）、
 *       **不换代**（这一轮冷却照旧），但失败**照记**；
 *     - **同世代**的 429 走既有路径**一字不改**（含「冷却中又把冷却顶到上限」那条既有语义）；
 *     - `done` / `failed` 的换代语义**一字不改**（世代不符 ⇒ 丢弃，返回 stale_generation）。
 *
 * ============ 配额分组：共用一条通道（@since task_260）============
 *   `claude-code` 与 `minimax` 在本机共用同一个 MiniMax Token Plan —— 配额是**同一份额度**，
 *   所以分组后（同组共用一条 RateLimitChannel）的语义是：
 *   - **同组的所有 kind 共享** status / cooldownUntil / failures / quotaFailures /
 *     lastKind / generation（一条路配额耗尽 ⇒ 整组一起进长窗口冷却）；
 *   - half-open 的「只放一路试通」在**整组范围内严格单路**（整组只有一个试通名额）；
 *   - 任意一路 **done** ⇒ **整组**恢复（closed）并清零退避；
 *   - 未分组的 kind 行为与今天**逐字一致**（缺省 = 不分组）。
 *   - 唯一附加维度：openclaw 显式模型按 `kind + model` 分域；无模型角色与其它 kind 仍走上面的旧键。
 */
export function createRateLimitBreaker(options: RateLimitBreakerOptions = {}): RateLimitBreaker {
  const now = options.now ?? ((): number => Date.now());
  const baseCooldownMs = Math.max(0, options.baseCooldownMs ?? RATE_LIMIT_BASE_COOLDOWN_MS);
  const maxCooldownMs = Math.max(
    baseCooldownMs,
    options.maxCooldownMs ?? RATE_LIMIT_MAX_COOLDOWN_MS
  );
  const maxMultiplier = Math.max(1, options.maxBackoffMultiplier ?? RATE_LIMIT_MAX_BACKOFF_MULTIPLIER);
  // 配额侧的三档（与普通限流**完全独立**）：配置冷却 / 上限 / 默认窗口。
  const quotaCooldownMs = options.quotaCooldownMs;
  const quotaMaxCooldownMs = Math.max(
    0,
    options.quotaMaxCooldownMs ?? RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS
  );
  const quotaDefaultCooldownMs = Math.max(
    0,
    options.quotaDefaultCooldownMs ?? RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS
  );
  const quotaBackoffMultiplier = Math.max(
    1,
    options.quotaBackoffMultiplier ?? RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER
  );
  /**
   * **心跳节奏**（@since mission_1797720454678_8）—— 缺省 15 / 30 分钟两档。
   *
   * why 独立于退避那三档参数（`baseCooldownMs` / `maxCooldownMs` / `maxBackoffMultiplier`）：
   *   冷却是**上游给的等待提示**（退避提示，不参与受理裁决），
   *   心跳是**我们问上游还在不在的节奏** —— 两者语义不同，混用会把「上游说等 250ms」
   *   变成「我们 250ms 探一次上游」（那是探针自旋）。
   *   缺省值因此是 15 分钟起步、30 分钟封顶（= owner 要的两档）。
   */
  const heartbeatTuning: ChannelHeartbeatTuning = {
    baseIntervalMs: Math.max(
      0,
      options.heartbeatBaseIntervalMs ?? CHANNEL_HEARTBEAT_BASE_INTERVAL_MS
    ),
    maxIntervalMs: Math.max(
      Math.max(0, options.heartbeatBaseIntervalMs ?? CHANNEL_HEARTBEAT_BASE_INTERVAL_MS),
      options.heartbeatMaxIntervalMs ?? CHANNEL_HEARTBEAT_MAX_INTERVAL_MS
    ),
    intervalMultiplier: Math.max(
      1,
      options.heartbeatIntervalMultiplier ?? DEFAULT_CHANNEL_HEARTBEAT_TUNING.intervalMultiplier
    ),
    unavailableThreshold: Math.max(
      1,
      options.heartbeatUnavailableThreshold ?? CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD
    ),
    zeroOutputThreshold: Math.max(
      1,
      options.zeroOutputDeathThreshold ?? LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD
    ),
    minIntervalMs: Math.max(
      0,
      options.heartbeatMinIntervalMs ?? CHANNEL_HEARTBEAT_MIN_INTERVAL_MS
    ),
  };
  const channels = new Map<string, RateLimitChannel>();

  /**
   * 配额分组的登记表（@since task_260）：kind → 通道键（= 组内首个成员）。
   *
   * why 用「登记表 + 通道键」而不是给每个 kind 各建一条通道：
   *   同组的 kind 必须**共用同一条** RateLimitChannel（status / cooldownUntil /
   *   failures / quotaFailures / lastKind / generation 全部共享）——
   *   否则「一条路配额耗尽」封不住共用同一份额度的另一条路。
   */
  const groupChannel = new Map<AgentKind, AgentKind>();
  /** 通道键 → 组员（用于拒绝文案里的分组标签）。 */
  const groupMembers = new Map<AgentKind, readonly AgentKind[]>();
  /**
   * 解析后的分组（@since task_264）—— 读口回显用（不另存第二份状态：
   *   这里存的就是上面登记表**推导**出来的分组，构造期一次算清）。
   */
  const parsedQuotaGroups: (readonly AgentKind[])[] = [];

  /**
   * 登记配额分组（构造期校验 —— 违反即抛，**不静默忽略**）。
   *
   * why 抛而不忽略：分组配错 = 「额度其实已经没了却还以为通道是通的」——
   *   静默降级会让真实事故重演（两条路各撞一轮额度）。
   */
  for (const group of options.quotaGroups ?? []) {
    const members = [...group];
    for (const member of members) {
      if (!AGENT_KINDS.includes(member as BuiltinAgentKind)) {
        throw new Error(
          `限流配额分组配置非法：未知 kind「${member}」。可用 kind：${AGENT_KINDS.join(' / ')}`
        );
      }
    }
    const unique = [...new Set(members)];
    if (unique.length < 2) {
      throw new Error(
        `限流配额分组配置非法：分组至少要有两个成员（${members.join('+')}）。可用 kind：${AGENT_KINDS.join(' / ')}`
      );
    }
    for (const member of unique) {
      if (groupChannel.has(member)) {
        throw new Error(
          `限流配额分组配置非法：kind「${member}」出现在多个分组里。可用 kind：${AGENT_KINDS.join(' / ')}`
        );
      }
    }
    const key = unique[0];
    for (const member of unique) groupChannel.set(member, key);
    groupMembers.set(key, unique);
    parsedQuotaGroups.push(unique);
  }

  const scopedModelFor = (kind: AgentKind, model?: string | null): string | null =>
    kind === 'openclaw' && typeof model === 'string' && model.trim().length > 0 ? model : null;
  const channelKeyFor = (kind: AgentKind, model?: string | null): string => {
    const key = groupChannel.get(kind) ?? kind;
    const scopedModel = scopedModelFor(kind, model);
    return scopedModel === null ? key : `${key}\0${scopedModel}`;
  };

  const stateFor = (kind: AgentKind, model?: string | null): RateLimitChannel => {
    // 旧通道仍按 kind / 配额组共享；只有 openclaw 显式模型增加一个分域。
    const key = groupChannel.get(kind) ?? kind;
    const scopedModel = scopedModelFor(kind, model);
    const internalKey = channelKeyFor(kind, scopedModel);
    const existing = channels.get(internalKey);
    if (existing) return existing;
    const created: RateLimitChannel = {
      key,
      ...(scopedModel !== null ? { model: scopedModel } : {}),
      status: 'closed',
      cooldownUntil: 0,
      failures: 0,
      quotaFailures: 0,
      generation: 0,
      restored: false,
      // 新通道 = **健康**（从没出过事 ⇒ 没有心跳排期）。
      heartbeat: { ...createChannelHeartbeatState(), intervalMs: heartbeatTuning.baseIntervalMs },
    };
    channels.set(internalKey, created);
    return created;
  };

  /**
   * 拒绝文案里的标签：分组的 kind 显示整组（`claude-code / minimax`），
   *   未分组的仍显示 kind 本身。
   */
  const labelFor = (kind: AgentKind): string => {
    const members = groupMembers.get(groupChannel.get(kind) ?? kind);
    return members ? members.join(' / ') : kind;
  };

  /** 有界指数退避：base * mult^(failures-1)，封顶 maxCooldownMs。 */
  const backoffFor = (failures: number): number =>
    Math.min(baseCooldownMs * maxMultiplier ** (failures - 1), maxCooldownMs);

  // ---- 跨重启持久化（@since task_1796755150215_15）----

  /** 持久化端口；缺省 = 不落盘、不恢复。 */
  const persistence = options.persistence;

  /**
   * 熔断器自己的日志口 —— 没给就静默。
   * why 包一层 try：日志口是外部注入的，它抛了不许绑架构造 / 准入 / 结算。
   */
  const logBreaker = (line: string): void => {
    if (!options.logger) return;
    try {
      options.logger(line);
    } catch {
      // 日志口抛错不绑架熔断裁决。
    }
  };
  const describeBreakerError = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  /**
   * 启动恢复（@since task_1796755150215_15）—— 构造期读一次快照，逐条通道处理。
   *
   * 口径（owner 2026-12-20：**观察态跨重启保留**；冷却提示只是提示，不再是主闸）：
   *   - **观察态**原样恢复（健康 / 异常 / 疑似永久不可用）—— 这是 v2 快照的核心：
   *     重启不等于「通道好了」，发版重启后照旧知道「上次探到没有」
   *     （否则同一条通道立刻再被派活 ⇒ 再撞一次 429）；
   *   - 心跳排期原样恢复；**已过期 ⇒ 拉回此刻**（重启后第一次心跳立刻可探，不空等一整档）；
   *   - `half_open` ⇒ 恢复成 `open` + **一段短冷却**（baseCooldownMs），计数保留。
   *     why 不恢复成 half_open：half-open 是「严格单路」—— 那一路试通任务是旧进程派的，
     *     随旧进程消失了，**永远不会有 settle**；照原样恢复成 half_open 会让通道永久卡死
   *     （admit 一律拒）。短冷却之后照常放一路试通（那时冷却早已过期，没有提前试探的问题）；
   *   - 快照里的 key 不是合法 kind ⇒ 跳过并记日志；
   *   - 快照**不存 kinds**：落位与标签一律按**当前配置**的分组重新算（不信任旧分组）。
   */
  const restore = (): void => {
    if (!persistence) return;
    let snapshot: RateLimitBreakerSnapshot | null;
    try {
      snapshot = persistence.load();
    } catch (error) {
      logBreaker(
        `[task-service] 限流熔断恢复：快照读取失败，按无快照启动（${describeBreakerError(error)}）`
      );
      return;
    }
    if (!snapshot) return;
    const at = now();
    /** 目标通道键 → 已恢复进去的那条快照的 key（多条快照并到同一条通道时日志要说得清）。 */
    const restoredKeys = new Map<AgentKind, string>();
    for (const channel of snapshot.channels) {
      // 端口是注入的：key 在运行时可能是任何值 ⇒ 先按字符串过合法性，再当 AgentKind 用。
      const key: unknown = channel.key;
      if (typeof key !== 'string' || !isBindableAgentKind(key)) {
        logBreaker(`[task-service] 限流熔断恢复跳过：「${String(key)}」不是合法的 agent kind`);
        continue;
      }
      const targetKey = groupChannel.get(key) ?? key;
      const label = labelFor(key);
      /**
       * **观察态跨重启保留**（@since mission_1797720454678_8）——
       *   「这条通道上次探到没有」是**观察结论**，不是一次性的冷却提示：
       *   发版重启后若把观察态清掉，同一条通道会立刻再被派活 ⇒ 再撞一次 429
       *   （这正是 v2 快照要记观察态的原因）。
       *   快照里**只有异常通道**（健康的压根不落盘）⇒ 恢复出来要么「疑似永久不可用」，
       *   要么「异常（degraded）」。
       */
      const observation: ChannelObservationStatus = channel.unavailable
        ? 'unavailable'
        : 'degraded';
      const cooldownUntil =
        channel.status === 'half_open' ? at + baseCooldownMs : channel.cooldownUntil;
      // 心跳排期：快照里的值；已过期 ⇒ 拉回 now（重启后第一次心跳立刻可探，不空等一整档）。
      const restoredHeartbeatAt = Math.max(at, channel.nextHeartbeatAt);
      const keptKey = restoredKeys.get(targetKey);
      const previous = channels.get(targetKey);
      // 多条快照通道落到当前配置的**同一条**通道（旧配置未分组、新配置并成一组）⇒
      //   保守：留**排期更晚**的那条（并组后额度是同一份，短的那一方不代表整组已恢复）。
      if (
        previous &&
        keptKey !== undefined &&
        (previous.heartbeat.nextHeartbeatAt ?? 0) > (restoredHeartbeatAt ?? 0)
      ) {
        logBreaker(
          `[task-service] 限流熔断恢复：${key}（${label}）与 ${keptKey} 在当前配置下共用一条通道，心跳排期更晚的是 ${keptKey}，跳过 ${key}`
        );
        continue;
      }
      channels.set(targetKey, {
        key: targetKey,
        status: 'open',
        cooldownUntil,
        failures: channel.failures,
        quotaFailures: channel.quotaFailures,
        ...(channel.lastKind !== null ? { lastKind: channel.lastKind } : {}),
        generation: channel.generation,
        restored: true,
        heartbeat: {
          observation,
          nextHeartbeatAt: restoredHeartbeatAt,
          intervalMs: heartbeatTuning.baseIntervalMs,
          failures: channel.heartbeatFailures,
          lastHeartbeatAt: channel.lastHeartbeatAt === 0 ? null : channel.lastHeartbeatAt,
          lastHeartbeatOk: channel.lastHeartbeatOk,
          unavailableNotified: channel.unavailableNotified,
          overrideIntervalMs: null,
          // 零产出判死账是**进程内**计数，快照里没有 ⇒ 从零起账（取舍：重启清零，
          //   快照 v2 形状零改动）。
          zeroOutputDeaths: 0,
        },
        heartbeatKind: key,
      });
      restoredKeys.set(targetKey, key);
      if (keptKey !== undefined) {
        logBreaker(
          `[task-service] 限流熔断恢复：${key}（${label}）与 ${keptKey} 在当前配置下共用一条通道，冷却更晚结束的是 ${key}，覆盖 ${keptKey}`
        );
      }
      if (observation === 'unavailable') {
        logBreaker(
          `[task-service] 限流熔断恢复：${key}（${label}）上次标注「疑似永久不可用」，观察态跨重启保留，心跳继续探（恢复即回岗）`
        );
      } else {
        logBreaker(
          `[task-service] 限流熔断恢复：${key}（${label}）观察态为异常（跨重启保留），心跳排期约 ${Math.ceil((restoredHeartbeatAt - at) / 1000)} 秒后`
        );
      }
    }
  };
  restore();

  /** 通道态指纹（判「这次结算到底改没改状态」用；只在接了持久化时算）。 */
  const fingerprintOf = (state: RateLimitChannel): string =>
    `${state.status}|${state.cooldownUntil}|${state.failures}|${state.quotaFailures}|${String(state.lastKind)}|${state.generation}|${state.heartbeat.observation}|${String(state.heartbeat.nextHeartbeatAt)}|${state.heartbeat.failures}|${String(state.heartbeat.lastHeartbeatAt)}|${String(state.heartbeat.lastHeartbeatOk)}|${String(state.heartbeat.unavailableNotified)}|${state.heartbeat.zeroOutputDeaths}`;

  /**
   * 落盘（@since task_1796755150215_15）—— 把**当前**的 open / half_open 通道写成一份快照。
   *
   * why 每次都写整份：文件是熔断器的快照 ⇒ 通道关掉（closed）之后也要写（全关 = 空清单），
   *   否则下一次重启会把早已恢复的通道再封一遍。
   * 失败不抛、不影响结算：落盘只关系「重启后能不能恢复」，不关系本进程的裁决。
   */
  const persist = (): void => {
    if (!persistence) return;
    const saved: RateLimitBreakerSnapshotChannel[] = [];
    for (const state of channels.values()) {
      // 默认旧快照原样保留；显式模型分域不写入旧 kind 键，也不从默认 GLM 状态猜健康。
      if (state.model !== undefined) continue;
      // 只存**异常**通道（健康 = 没有排期 = 没有观察结论要记）。
      if (state.status === 'closed' && state.heartbeat.observation === 'healthy') continue;
      // 快照的 status 只认 open / half_open（closed 的通道没有「异常」要记；
      //   万一观察态还异常着，落成 open —— 恢复时按观察态重建）。
      const status: 'open' | 'half_open' = state.status === 'half_open' ? 'half_open' : 'open';
      saved.push({
        key: state.key,
        status,
        cooldownUntil: state.cooldownUntil,
        nextHeartbeatAt: state.heartbeat.nextHeartbeatAt ?? 0,
        failures: state.failures,
        quotaFailures: state.quotaFailures,
        heartbeatFailures: state.heartbeat.failures,
        lastHeartbeatAt: state.heartbeat.lastHeartbeatAt ?? 0,
        lastHeartbeatOk: state.heartbeat.lastHeartbeatOk,
        unavailable: state.heartbeat.observation === 'unavailable',
        unavailableNotified: state.heartbeat.unavailableNotified,
        lastKind: state.lastKind ?? null,
        generation: state.generation,
      });
    }
    saved.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    try {
      persistence.save({ version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION, savedAt: now(), channels: saved });
    } catch (error) {
      logBreaker(
        `[task-service] 限流熔断落盘失败（不影响本轮结算）：${describeBreakerError(error)}`
      );
    }
  };

  /**
   * 准入裁决（@since mission_1797720454678_8：**受理判据 = 最近一次心跳证据**）。
   *
   * ============ 三档观察态 ⇒ 三种裁决 ============
   *   `healthy`     —— 最近一次证据是好的 ⇒ **受理**。
   *   `degraded`    —— 最近一次证据是异常（上游拒绝过 / 心跳失败过）⇒ 通道状态**未知**：
   *                    - 上游给的等待窗口**没过** ⇒ 拒（`heartbeat_pending`）：
   *                      等下一次心跳给证据（retryAfterMs = 距下一次心跳 / 窗口到期的较早者）；
   *                    - 等待窗口**已过** ⇒ 放**一路**真实任务去取新证据
   *                      （= 旧的试通名额；这一路成功 ⇒ 观察态回健康）。
   *   `unavailable` —— 连续心跳失败达阈值（疑似永久不可用）⇒ **一律不受理**
   *                    （`channel_unavailable`）；心跳**继续**探，恢复了自动回岗。
   *
   * ============ 为什么没有「封禁 / 解禁」 ============
   *   旧口径是「冷却到期 ⇒ 放行」（猜上游何时恢复）；现在改成「**心跳 OK 才放行**」
   *   （问上游还在不在）。`cooldownUntil` 降级为**退避提示**（上游说等多久就等多久），
   *   不再是受理的主闸。
   *
   * why 单飞（`probe_busy`）还在：同一通道同时只探一路 ——
   *   两个进程一起撞上游配额是旧事故的根因，那道闸不许拆。
   */
  const admitInner = (kind: AgentKind, model?: string | null): RateLimitAdmission => {
    const state = stateFor(kind, model);
    const at = now();
    const observation = state.heartbeat.observation;

    if (state.status === 'half_open') {
      // 探活 / 试通名额已被占（同一通道的并发另一路 → 快速失败）。
      // **严格单路**：试通结算（done / rate_limited / failed）之前一律拒绝 ——
      //   不设超时回收兜底（兜底会让第二个真实任务与仍在运行的试通并发，
      //   两个进程一起撞上游配额）。既有任务的 timeout / abort / transport 收尾
      //   都会 settleOnce('failed')，不需要额外的自动重试。
      // @since task_260：分组的 kind —— 「同 kind」升级成**同通道**（整组共用一个试通名额）。
      return {
        allowed: false,
        generation: state.generation,
        message: `「${labelFor(kind)}」正在探活（同一通道只放一路），同通道的并发任务快速失败`,
        retryAfterMs: baseCooldownMs,
        blockedBy: 'probe_busy',
        ...(state.lastKind !== undefined ? { rateLimitKind: state.lastKind } : {}),
      };
    }

    if (observation === 'unavailable') {
      // 疑似永久不可用 ⇒ 不受理（心跳仍在继续，恢复了自动回岗）。
      const nextIn =
        state.heartbeat.nextHeartbeatAt === null
          ? heartbeatTuning.maxIntervalMs
          : Math.max(0, state.heartbeat.nextHeartbeatAt - at);
      return {
        allowed: false,
        generation: state.generation,
        message:
          `「${labelFor(kind)}」连续心跳失败 ${state.heartbeat.failures} 次，疑似永久不可用` +
          `（心跳仍在继续，恢复即回岗；派单可改道健康通道）`,
        retryAfterMs: nextIn,
        blockedBy: 'channel_unavailable',
        ...(state.lastKind !== undefined ? { rateLimitKind: state.lastKind } : {}),
      };
    }

    if (observation === 'degraded') {
      // 观察态异常：等**证据**（心跳），别猜上游何时恢复。
      if (at < state.cooldownUntil) {
        const remaining = state.cooldownUntil - at;
        const heartbeatIn =
          state.heartbeat.nextHeartbeatAt === null
            ? remaining
            : Math.max(0, state.heartbeat.nextHeartbeatAt - at);
        return {
          allowed: false,
          generation: state.generation,
          message:
            `「${labelFor(kind)}」最近一次证据异常，等待心跳确认` +
            `（上游给的等待窗口约 ${Math.ceil(remaining / 1000)} 秒，心跳约 ${Math.ceil(heartbeatIn / 1000)} 秒后）`,
          retryAfterMs: Math.max(0, Math.min(remaining, heartbeatIn)),
          blockedBy: 'heartbeat_pending',
          ...(state.lastKind !== undefined ? { rateLimitKind: state.lastKind } : {}),
        };
      }
      // 上游给的等待窗口已过 ⇒ 放**一路**真实任务去取新证据（这一路成功 ⇒ 回健康）。
      state.status = 'half_open';
      return { allowed: true, generation: state.generation };
    }

    return { allowed: true, generation: state.generation };
  };

  /**
   * 等通道恢复的**订阅表**（@since task_1797270673953_105）——
   *   通道键 → 在等这一路的唤醒回调集合。
   *
   * why 是订阅而不是纯轮询：试通那一路**结算**（done / rate_limited / failed）就是恢复的信号 ——
   *   熔断器是唯一知道「这条通道的状态变了」的地方 ⇒ 它一改就唤醒在等的那些路
   *   （冷却到期没有事件可订阅 —— 过期是惰性判的 —— 那一段靠轮询兜底，见 {@link waitForChannelChange}）。
   */
  const channelWaiters = new Map<string, Set<() => void>>();

  /** 唤醒这条通道上的等待者（通道状态变了）。 */
  const notifyChannelWaiters = (kind: AgentKind, model?: string | null): void => {
    const key = channelKeyFor(kind, model);
    const waiters = channelWaiters.get(key);
    if (!waiters) return;
    channelWaiters.delete(key);
    for (const wake of waiters) wake();
  };

  /**
   * 等一次「通道状态变化 / 轮询到期 / 被中止」（@since task_1797270673953_105）。
   *
   * @returns 通道变了或轮询到期 ⇒ `true`（继续问准入）；被中止 ⇒ `false`（调用方收尾）。
   */
  const waitForChannelChange = (
    kind: AgentKind,
    delayMs: number,
    signal?: AbortSignal,
    model?: string | null
  ): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const key = channelKeyFor(kind, model);
      let settled = false;
      const waiters = channelWaiters.get(key) ?? new Set<() => void>();
      channelWaiters.set(key, waiters);
      const cleanup = (): void => {
        clearTimeout(timer);
        waiters.delete(wake);
        signal?.removeEventListener('abort', onAbort);
      };
      const finish = (woken: boolean): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(woken);
      };
      const wake = (): void => finish(true);
      const onAbort = (): void => finish(false);
      const timer = setTimeout(() => finish(true), delayMs);
      waiters.add(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) finish(false);
    });

  /**
   * 等通道恢复（@since task_1797270673953_105）—— 见 {@link RateLimitBreaker.waitForAdmission}。
   *
   * 口径：循环问准入 —— 通了就交出去；没通就等（通道变化靠订阅、冷却到期靠轮询）。
   *   被中止 ⇒ `null`（调用方自己收尾，不挂死）。
   */
  const waitForAdmission = async (
    kind: AgentKind,
    options?: { readonly signal?: AbortSignal; readonly model?: string | null }
  ): Promise<RateLimitAdmission | null> => {
    const signal = options?.signal;
    for (;;) {
      if (signal?.aborted) return null;
      const admission = admit(kind, options?.model);
      if (admission.allowed) return admission;
      // 轮询兜底：冷却到期没有事件可订阅（熔断器惰性判过期）⇒ 按剩余冷却定期再问一次。
      //   上限 250ms（不热轮询）；下限 25ms（冷却已过期时很快就能再问一次）。
      const delay = Math.min(Math.max(admission.retryAfterMs ?? 0, 25), 250);
      const woken = await waitForChannelChange(kind, delay, signal, options?.model);
      if (!woken) return null;
    }
  };

  const settleInner = (
    kind: AgentKind,
    generation: number,
    outcome: RateLimitOutcome,
    retryAfterMs?: number,
    rateLimit?: RateLimitSettleInfo,
    model?: string | null
  ): RateLimitSettleResult => {
    const state = stateFor(kind, model);
    const at = now();

    if (outcome === 'rate_limited') {
      // 分类：缺省 = 普通限流（老调用形状不变 ⇒ 既有行为逐字保持）。
      const limitKind: RateLimitKind = rateLimit?.rateLimitKind ?? 'transient';

      // @since task_268：**不受换代保护丢弃** ——
      //   429 是「此刻」的证据（CLI 刚被上游拒绝），与这条任务何时 admitted 无关；
      //   换代保护只针对「旧任务的成功/失败不许改动更新的状态」。
      if (generation !== state.generation && state.status === 'open') {
        // 换代前派出的旧任务，此刻在冷却期内又收到 429：
        //   **这一轮冷却照旧**（不缩短也不延长）、**不换代**（冷却与退避档位是一对）；
        //   但失败**照记** —— 这是一次真实的上游拒绝，少计失败会放更多注定失败的任务去撞上游。
        //   why 不动 lastKind：这一轮冷却的成因（transient / quota）不能被后来的证据改写
        //   （否则短冷却会被报成配额长窗口 —— 与 task_248 R3 同一纪律）。
        if (limitKind === 'quota_exhausted') state.quotaFailures += 1;
        else state.failures += 1;
        // 观察态 ⇒ 异常（这一条 429 就是**证据**）；心跳排期**不推迟**（已有排期照旧）。
        state.heartbeat = ensureHeartbeatScheduled(state.heartbeat, at, heartbeatTuning);
        return { applied: true };
      }

      state.lastKind = limitKind;

      if (limitKind === 'quota_exhausted') {
        // 配额耗尽：**长窗口** —— 恢复时间按 resetAt > retryAfterMs > 配置 > 默认解析。
        state.quotaFailures += 1;
        const recovery = resolveQuotaRecovery({
          now: at,
          ...(rateLimit?.resetAt !== undefined ? { resetAt: rateLimit.resetAt } : {}),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          ...(quotaCooldownMs !== undefined ? { configuredCooldownMs: quotaCooldownMs } : {}),
          defaultCooldownMs: quotaDefaultCooldownMs,
          // 配额冷却**不受**普通 maxCooldownMs 截断，但受配额自己的上限封顶（⇒ 有界）。
          maxCooldownMs: quotaMaxCooldownMs,
          backoffMultiplier: quotaBackoffMultiplier,
          failures: state.quotaFailures,
        });
        state.status = 'open';
        state.cooldownUntil = at + recovery.cooldownMs;
        state.heartbeatKind = kind;
        // 观察态 ⇒ 异常；心跳排期**不推迟**（已排好的照旧走 —— 心跳不许被连续的 429 推后）。
        state.heartbeat = ensureHeartbeatScheduled(state.heartbeat, at, heartbeatTuning);
        state.generation += 1; // 换代：在途的旧任务不得再改动本轮熔断状态
        return { applied: true };
      }

      state.failures += 1;
      // 上游给了建议等待就**直接采纳**它（仅受上限封顶）：
      //   不用本地退避把它拉长（上游说 250ms 就等 250ms —— 拉长只会多撞配额）。
      const cooldown =
        retryAfterMs === undefined
          ? backoffFor(state.failures)
          : Math.min(retryAfterMs, maxCooldownMs);
      state.status = 'open';
      state.cooldownUntil = at + cooldown;
      state.heartbeatKind = kind;
      state.heartbeat = ensureHeartbeatScheduled(state.heartbeat, at, heartbeatTuning);
      state.generation += 1; // 换代：在途的旧任务不得再改动本轮熔断状态
      return { applied: true };
    }

    // 换代保护：更早那批任务的迟到终态不许覆盖更新的状态
    //   （旧任务的成功不许把「刚开的熔断」关掉）。
    if (generation !== state.generation) return { applied: false, reason: 'stale_generation' };

    if (state.status !== 'half_open') return { applied: true }; // 通道本来就通：无熔断状态要改

    if (outcome === 'done') {
      state.status = 'closed';
      state.failures = 0; // 退避清零：下次 429 从第一档重新算
      state.quotaFailures = 0; // 配额计数一并清零（两条计数都恢复）
      state.cooldownUntil = 0;
      state.heartbeatKind = undefined;
      // 观察态 ⇒ **健康**（这一路成功就是最新的心跳证据）：撤标注 + 回岗。
      markChannelHealthy(state, kind, at);
      // 通道恢复正常 ⇒ **不保留**历史分类（@since task_248 R3）：
      //   否则一次旧的 quota_exhausted 会一直挂在 lastKind 上，让后续的快速失败
      //   继续被报成「配额长窗口」—— 通道已通，哪来的配额窗口。
      state.lastKind = undefined;
      // 通道通了 ⇒ 「恢复来的」标记清掉（@since task_1796755150215_15：之后的熔断都是本进程新建的）。
      state.restored = false;
      return { applied: true };
    }

    // 试通失败（但不是 429 —— 例如 CLI 崩了）：通道仍未证明可用 ⇒ 退回 open 重新冷却。
    //   **短冷却**（baseCooldownMs）：不许拿配额窗口（几小时）盖一次普通失败。
    state.status = 'open';
    state.cooldownUntil = at + baseCooldownMs;
    // 当前这一轮冷却是**普通故障**引起的 ⇒ 分类必须是 transient（@since task_248 R3）。
    //   why：否则 lastKind 仍留着上一次的 quota_exhausted，短冷却期内的 admit()
    //   会向外发 rateLimitKind='quota_exhausted' —— 把一次普通失败误报成配额长窗口。
    state.lastKind = 'transient';
    // 观察态仍为异常（这一路没给出好证据）；心跳排期照旧（**不推迟**）。
    state.heartbeat = ensureHeartbeatScheduled(state.heartbeat, at, heartbeatTuning);
    return { applied: true };
  };

  /**
   * 准入（@since task_1796755150215_15 在既有裁决外面包一层落盘）—— **裁决一字不改**（在 admitInner 里）。
   *   open → half_open 那一下落盘：重启后才知道这条通道「冷却已过、放了一路试通」⇒
   *   恢复成「短冷却后再放一路试通」，而不是照着早已过期的旧冷却点判「已过期，不恢复」
   *   （那会让重启后的并发任务全部放行）。没接持久化 ⇒ 直通，行为逐字不变。
   */
  const admit = (kind: AgentKind, model?: string | null): RateLimitAdmission => {
    if (!persistence) return admitInner(kind, model);
    const state = stateFor(kind, model);
    const wasOpen = state.status === 'open';
    const admission = admitInner(kind, model);
    if (wasOpen && state.status === 'half_open') persist();
    return admission;
  };

  /**
   * 终局回报（@since task_1796755150215_15 在既有结算外面包一层落盘）—— **裁决一字不改**（在 settleInner 里）。
   *   `applied: true` 且通道态**确实变了**才落盘（换代保护丢弃的 / 通道本来就通的都不写）。
   *   没接持久化 ⇒ 直通，行为逐字不变。
   */
  const settle = (
    kind: AgentKind,
    generation: number,
    outcome: RateLimitOutcome,
    retryAfterMs?: number,
    rateLimit?: RateLimitSettleInfo,
    model?: string | null
  ): RateLimitSettleResult => {
    let result: RateLimitSettleResult;
    if (persistence) {
      const state = stateFor(kind, model);
      const before = fingerprintOf(state);
      result = settleInner(kind, generation, outcome, retryAfterMs, rateLimit, model);
      if (result.applied && fingerprintOf(state) !== before) persist();
    } else {
      result = settleInner(kind, generation, outcome, retryAfterMs, rateLimit, model);
    }
    // @since task_1797270673953_105：结算就是「通道状态变了」的信号 ⇒ 唤醒在等这一路的那些路
    //   （试通 done ⇒ 通道关闭 ⇒ 等着的那一路立刻能准入；试通又 429 ⇒ 通道重开 ⇒ 它们继续等冷却）。
    notifyChannelWaiters(kind, model);
    return result;
  };

  // ==========================================================================
  // 心跳引擎（@since mission_1797720454678_8）
  // ==========================================================================

  /**
   * 观察态变化 ⇒ 通知（**一次性**）。
   *
   * why 一次性：`unavailableNotified` 记在心跳态里 —— 同一次不可用只打扰一次，
   *   恢复前不再响（否则每轮心跳失败都响 ⇒ 通知面变成噪声源）。
   */
  const emitHealthEvent = (
    state: RateLimitChannel,
    key: AgentKind,
    type: 'channel_unavailable' | 'channel_recovered',
    consecutiveFailures: number,
    at: number
  ): void => {
    const notify = options.onChannelHealthEvent;
    if (!notify) return;
    try {
      notify({
        type,
        channel: key,
        kinds: [...(groupMembers.get(key) ?? [key])],
        consecutiveFailures,
        at,
      });
    } catch (error) {
      // 通知口抛错不绑架熔断裁决（与 logger 同一纪律）。
      logBreaker(
        `[task-service] 通道观察态通知抛错（不影响裁决）：${describeBreakerError(error)}`
      );
    }
  };

  /**
   * 观察态 ⇒ **健康**（撤标注 + 回岗通知）。
   *
   * 什么时候算「恢复了」：观察态从 `unavailable`（疑似永久不可用）回到健康 ——
   *   只有这种恢复才值得通知人（degraded → healthy 是常规回落，不打扰）。
   */
  const markChannelHealthy = (state: RateLimitChannel, kind: AgentKind, at: number): void => {
    const wasUnavailable = state.heartbeat.observation === 'unavailable';
    const failures = state.heartbeat.failures;
    state.heartbeat = applyHeartbeatResult(state.heartbeat, 'done', at, heartbeatTuning).state;
    if (wasUnavailable) {
      logBreaker(
        `[task-service] 通道观察态恢复：${kind}（${labelFor(kind)}）心跳成功 ⇒ 撤「疑似永久不可用」标注、回岗`
      );
      emitHealthEvent(state, kind, 'channel_recovered', failures, at);
    }
  };

  let heartbeatTokenSeq = 0;

  /**
   * **零产出判死进账**（@since task_1798549269842_121）—— 见
   *   {@link RateLimitBreaker.noteZeroOutputDeath}。
   *
   * why 走 {@link noteZeroOutputDeathState}：进账是**专用窄口** —— 429 结算也走
   *   ensureHeartbeatScheduled（「没排期才排期」的原语义），在那里 +1 会让限流证据
   *   污染零产出账；两本账互不顶替，窄口必须分开。
   */
  const noteZeroOutputDeath = (kind: AgentKind, model?: string | null): boolean => {
    const key = channelKeyFor(kind, model);
    const existing = channels.get(key);
    if (!existing) return false; // 通道没建过 = 从没出过事（如实不记账）。
    const at = now();
    const before = fingerprintOf(existing);
    existing.heartbeat = noteZeroOutputDeathState(existing.heartbeat, at, heartbeatTuning);
    logBreaker(
      `[task-service] 零产出判死进账：${existing.key}（${labelFor(kind)}）累计 ${existing.heartbeat.zeroOutputDeaths} 次` +
        `（阈值 ${heartbeatTuning.zeroOutputThreshold}；` +
        (existing.heartbeat.zeroOutputDeaths >= heartbeatTuning.zeroOutputThreshold
          ? `已达阈值 ⇒ 该车道退出派单均衡候选`
          : `未达阈值，均衡照旧`) +
        `）`
    );
    if (persistence && fingerprintOf(existing) !== before) persist();
    return true;
  };

  /**
   * 下一次心跳到期时刻（ms；null = 没有待探测的通道）—— 调度器据此排定时器。
   *
   * 口径：只算**观察态异常**的通道（健康的不必探）；已被认领的（在途）不算。
   */
  const nextHeartbeatAt = (): number | null => {
    let next: number | null = null;
    for (const state of channels.values()) {
      if (state.heartbeat.observation === 'healthy') continue;
      if (state.heartbeat.nextHeartbeatAt === null) continue;
      if (state.heartbeatToken !== undefined) continue;
      if (next === null || state.heartbeat.nextHeartbeatAt < next) {
        next = state.heartbeat.nextHeartbeatAt;
      }
    }
    return next;
  };

  /**
   * 认领一路**到期**的心跳探测（单飞：一条通道同时只一路）。
   *
   * why 单飞：心跳是**问上游还在不在**—— 两个进程一起问就是两份配额消耗，
   *   而且两份答案可能互相打架（一份 ok 一份 429）。
   */
  const claimHeartbeat = (kind?: AgentKind, model?: string | null): ChannelHeartbeatLease | null => {
    const at = now();
    const candidates = [...channels.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [, state] of candidates) {
      if (kind !== undefined && state.key !== (groupChannel.get(kind) ?? kind)) continue;
      if (kind !== undefined && (state.model ?? null) !== scopedModelFor(kind, model)) continue;
      if (state.heartbeat.observation === 'healthy') continue;
      if (state.heartbeat.nextHeartbeatAt === null) continue;
      if (at < state.heartbeat.nextHeartbeatAt) continue;
      if (state.heartbeatToken !== undefined) continue;
      const token = ++heartbeatTokenSeq;
      state.heartbeatToken = token;
      return {
        kind: state.heartbeatKind ?? state.key,
        ...(state.model !== undefined ? { model: state.model } : {}),
        generation: state.generation,
        token,
      };
    }
    return null;
  };

  /**
   * 结算心跳探测 —— **观察态的唯一权威迁移点**。
   *
   * 口径（@since mission_1797720454678_8）：
   *   - `done` ⇒ 观察态**回健康**（受理立即恢复）+ 审计 + （曾标注不可用时）回岗通知；
   *   - `failed` / `rate_limited` ⇒ 连续失败 +1、按档位排下一次心跳（**退避有上限**）；
   *     连续失败**达阈值** ⇒ 标注「疑似永久不可用」（**一次性**通知），
   *     **心跳不停**（排期照旧，只是退到上限档）。
   */
  const settleHeartbeat = (
    lease: ChannelHeartbeatLease,
    outcome: ChannelHeartbeatOutcome
  ): RateLimitSettleResult => {
    const state = stateFor(lease.kind, lease.model);
    const key = state.key;
    // 单飞真守卫只有 token（认领时发的唯一序号）；generation 不参与 ——
    // v2 口径：探活证据与正式任务证据**同权**（谁先回来谁说了算），
    // 而探针认领本就不换代（claimHeartbeat 不动 generation），
    // 旧世代正式任务撞 429 与探针回 OK 谁先到都算最新证据。
    if (state.heartbeatToken !== lease.token) {
      return { applied: false, reason: 'stale_generation' };
    }
    state.heartbeatToken = undefined;
    const at = now();
    if (outcome === 'done') {
      // 证据回来了 ⇒ 受理立即恢复（观察态回健康）。
      markChannelHealthy(state, lease.kind, at);
      state.status = 'closed';
      state.cooldownUntil = 0;
      state.failures = 0;
      state.quotaFailures = 0;
      state.lastKind = undefined;
      state.restored = false;
    } else {
      const before = state.heartbeat;
      const result = applyHeartbeatResult(before, outcome, at, heartbeatTuning);
      state.heartbeat = result.state;
      if (result.becameUnavailable && !before.unavailableNotified) {
        // 疑似永久不可用 ⇒ 标注 + **一次性**通知（副驾 / owner）。
        state.heartbeat = { ...state.heartbeat, unavailableNotified: true };
        logBreaker(
          `[task-service] 通道观察态：${key}（${labelFor(lease.kind)}）连续心跳失败 ${state.heartbeat.failures} 次 ⇒ 标注「疑似永久不可用」（心跳继续探，恢复即回岗）`
        );
        emitHealthEvent(state, key, 'channel_unavailable', state.heartbeat.failures, at);
      }
      // 心跳失败**不刷新冷却窗口**（@since mission_1797712759344_10）：
      //   心跳失败只说明「这一路没探到」，**不是新的上游证据** —— 拿它当冷却证据，
      //   窗口就会每轮心跳往后漂一次 ⇒ 派单方永远等不到一个稳定的时刻。
      //   冷却点只由**上游证据**推动（正式任务真撞 429）或心跳成功推动。
      state.generation += 1;
    }
    persist();
    notifyChannelWaiters(lease.kind, lease.model);
    return { applied: true };
  };

  /** 服务停止时释放未结算租约（不改变已落快照的心跳相位）。 */
  const releaseHeartbeat = (lease: ChannelHeartbeatLease): void => {
    const state = stateFor(lease.kind, lease.model);
    if (state.heartbeatToken === lease.token) state.heartbeatToken = undefined;
  };

  /**
   * **提前探**（@since mission_1797720454678_8）：把某条通道的下一次心跳提到此刻。
   *
   * why 需要：心跳节奏是缺省档（15 / 30 分钟），但**有派单需求**时不该等那么久。
   *
   * 口径：健康通道没有排期 ⇒ 无事可做（返回 false）；已到期 / 在途 ⇒ 也不动。
   */
  const requestHeartbeatNow = (kind: AgentKind, model?: string | null): boolean => {
    const key = channelKeyFor(kind, model);
    // 通道压根没建过 ⇒ 无事可做（**不建**它：清单只列真出过事的通道）。
    const state = channels.get(key);
    if (!state) return false;
    if (state.heartbeat.observation === 'healthy') return false;
    if (state.heartbeat.nextHeartbeatAt === null) return false;
    const at = now();
    const next = requestHeartbeatNowState(state.heartbeat, at, heartbeatTuning);
    if (next === state.heartbeat) return false;
    state.heartbeat = next;
    return true;
  };

  /**
   * **调整心跳节奏**（@since mission_1797720454678_8）：覆盖某条通道的心跳间隔。
   *
   * @param intervalMs 新间隔（ms）；null = 撤掉覆盖（回到缺省档）。
   * @returns 有没有生效（通道压根没建过 / 从没出过事 ⇒ false）。
   */
  const setHeartbeatInterval = (kind: AgentKind, intervalMs: number | null, model?: string | null): boolean => {
    const key = channelKeyFor(kind, model);
    const state = channels.get(key);
    if (!state) return false;
    if (intervalMs === null && state.heartbeat.overrideIntervalMs === null) return false;
    state.heartbeat = setHeartbeatIntervalOverride(state.heartbeat, intervalMs);
    // 覆盖了间隔 ⇒ 立刻按新档位重排（否则要等旧排期才生效，等于「配了没用」）。
    if (intervalMs !== null && state.heartbeat.nextHeartbeatAt !== null) {
      state.heartbeat = scheduleHeartbeat(state.heartbeat, now(), heartbeatTuning);
    }
    persist();
    return true;
  };

  /**
   * **复位观察态**（@since mission_1797720454678_8）—— 逃生舱（人工写入口）。
   *
   * 口径：观察态 ⇒ 健康、心跳排期清掉、退避计数清零、冷却点清零、
   *   「疑似永久不可用」的一次性通知位清掉（下次再坏会重新通知一次）。
   */
  const resetObservation = (kind: AgentKind, model?: string | null): boolean => {
    const key = channelKeyFor(kind, model);
    const state = channels.get(key);
    if (!state) return false;
    const wasAbnormal = state.heartbeat.observation !== 'healthy';
    state.heartbeat = {
      ...createChannelHeartbeatState(),
      intervalMs: heartbeatTuning.baseIntervalMs,
      overrideIntervalMs: state.heartbeat.overrideIntervalMs,
    };
    state.status = 'closed';
    state.cooldownUntil = 0;
    state.failures = 0;
    state.quotaFailures = 0;
    state.lastKind = undefined;
    state.restored = false;
    state.heartbeatToken = undefined;
    persist();
    notifyChannelWaiters(kind, model);
    if (wasAbnormal) {
      logBreaker(
        `[task-service] 通道观察态复位：${state.key}（${labelFor(state.key)}）—— 人工确认通道可用，撤标注回岗（逃生舱）`
      );
    }
    return true;
  };

  /** 通道内部态 → 观察视图（@since task_264：清单与单条查询共用同一份投影口径）。 */
  const viewOf = (state: RateLimitChannel): RateLimitChannelView => ({
    status: state.status,
    cooldownUntil: state.cooldownUntil,
    observation: state.heartbeat.observation,
    nextHeartbeatAt: state.heartbeat.nextHeartbeatAt ?? 0,
    heartbeatFailures: state.heartbeat.failures,
    lastHeartbeatAt: state.heartbeat.lastHeartbeatAt ?? 0,
    lastHeartbeatOk: state.heartbeat.lastHeartbeatOk,
    unavailable: state.heartbeat.observation === 'unavailable',
    ...(state.heartbeat.zeroOutputDeaths > 0
      ? { zeroOutputDeaths: state.heartbeat.zeroOutputDeaths }
      : {}),
    failures: state.failures,
    quotaFailures: state.quotaFailures,
    ...(state.lastKind !== undefined ? { lastKind: state.lastKind } : {}),
    generation: state.generation,
    restored: state.restored,
  });

  const stateOf = (kind: AgentKind, model?: string | null): RateLimitChannelView => {
    const state = stateFor(kind, model);
    return viewOf(state);
  };

  /**
   * 通道清单（@since task_264）—— **只列已经建出来的通道**。
   *
   * why 直接遍历 `channels` 而不是拿 AGENT_KINDS 逐个问一遍：
   *   `stateFor` 是**懒建**（第一次碰到才建通道）⇒ 遍历全部 kind 会把
   *   没碰过的 kind 也建出来 ⇒ 「清单里有几条」就成了假话。
   *
   * why `kinds` 取组员而不是 `[key]`：
   *   分组时（task_260）一条通道承载**整组** kind ⇒ 读口必须说得清这条通道封了谁。
   */
  const list = (): readonly RateLimitChannelSummary[] => {
    const summaries: RateLimitChannelSummary[] = [];
    for (const channel of channels.values()) {
      summaries.push({
        key: channel.key,
        ...(channel.model !== undefined ? { model: channel.model } : {}),
        kinds: groupMembers.get(channel.key) ?? [channel.key],
        view: viewOf(channel),
      });
    }
    // 旧通道在前，显式模型再按模型名排序 ⇒ 读口输出稳定、可 diff。
    summaries.sort((a, b) =>
      a.key < b.key
        ? -1
        : a.key > b.key
          ? 1
          : (a.model ?? '') < (b.model ?? '')
            ? -1
            : (a.model ?? '') > (b.model ?? '')
              ? 1
              : 0
    );
    return summaries;
  };

  /** 解析后的分组（@since task_264）—— 回显构造期解析出的分组（拷贝一份，防外部改坏内部态）。 */
  const quotaGroups = (): readonly (readonly AgentKind[])[] =>
    parsedQuotaGroups.map((group) => [...group]);

  return {
    admit,
    settle,
    stateOf,
    list,
    quotaGroups,
    waitForAdmission,
    nextHeartbeatAt,
    claimHeartbeat,
    settleHeartbeat,
    releaseHeartbeat,
    requestHeartbeatNow,
    setHeartbeatInterval,
    noteZeroOutputDeath,
    resetObservation,
  };
}

/**
 * 环境变量名：**限流配额分组**（@since task_260）。
 *
 * 值格式：`claude-code+minimax`（`+` 连成员）`,` 分多组 —— 例：`claude-code+minimax, kimi+dsh`。
 */
export const STRATIX_RATE_LIMIT_QUOTA_GROUPS_ENV = 'STRATIX_RATE_LIMIT_QUOTA_GROUPS';

/** **心跳的缺省第一档间隔**（ms）—— @since mission_1797720454678_8。 */
export const STRATIX_CHANNEL_HEARTBEAT_INTERVAL_MS_ENV = 'STRATIX_CHANNEL_HEARTBEAT_INTERVAL_MS';
/** **心跳间隔的上限档**（ms）—— @since mission_1797720454678_8。 */
export const STRATIX_CHANNEL_HEARTBEAT_MAX_INTERVAL_MS_ENV =
  'STRATIX_CHANNEL_HEARTBEAT_MAX_INTERVAL_MS';
/** **两次心跳探测之间的地板**（ms）—— @since mission_1797720454678_8。 */
export const STRATIX_CHANNEL_HEARTBEAT_MIN_INTERVAL_MS_ENV =
  'STRATIX_CHANNEL_HEARTBEAT_MIN_INTERVAL_MS';
/** **「疑似永久不可用」的判定阈值**（连续心跳失败次数）—— @since mission_1797720454678_8。 */
export const STRATIX_CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD_ENV =
  'STRATIX_CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD';
/**
 * **「零产出判死」的均衡排除阈值**（连续判死次数）的环境变量名 ——
 * @since task_1798549269842_121。
 *
 * 口径与心跳阈值那四个 env 同款：值不是正整数 ⇒ 忽略该项（回落缺省
 *   {@link LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD}，不抛）。
 */
export const STRATIX_LANE_ZERO_OUTPUT_THRESHOLD_ENV = 'STRATIX_LANE_ZERO_OUTPUT_THRESHOLD';

/**
 * **配额冷却终点**的环境变量名（ms）—— @since task_1798078688024_14。
 *
 * why 单独一个口：配额耗尽且**上游没给恢复时刻**时，冷却终点原本是**写死的 5 小时**
 *   （MiniMax Token Plan 滚动窗口的保守下界）—— 真机 2026-12-24 09:31 实证：
 *   上游 429 的 payload 里 `rateLimits=null`（**没有** reset 信息），真实窗口 ≈10 分钟就恢复，
 *   盲等 5 小时白丢整条车道（claude-code + minimax 共用额度 ⇒ 全组拒收到 14:31）。
 *   冷却终点改由**部署侧**给 ⇒ 换机器 / 换额度周期不用改代码。
 */
export const STRATIX_QUOTA_COOLDOWN_MS_ENV = 'STRATIX_QUOTA_COOLDOWN_MS';

/**
 * 配额冷却终点的**缺省窗口**（ms；45 分钟）—— @since task_1798078688024_14。
 *
 * why 45 分钟：上游没给恢复时刻时，冷却终点**是猜测** —— 猜测的上界不该是 5 小时
 *   （宁可早一点探活，也不该把整条车道封死半天）。45 分钟是「够长到不像在撞额度、
 *   又短到一次事故不至于丢掉大半天的车道」的折中；可由
 *   {@link STRATIX_QUOTA_COOLDOWN_MS_ENV} 覆盖。
 */
export const RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS = 45 * 60 * 1000;

/**
 * 读一个**非负整数**环境变量（纯函数）。
 *
 * 口径：未设置 / 空串 / 全空白 / **不是合法数字** ⇒ `undefined`（**不抛**）。
 *
 * why 配错不抛：环境变量是**部署侧**输入 —— 一个笔误就把整个 gateway 拉不起来，
 *   代价远大于「这次没生效」（没生效 = 走缺省档，行为照样是安全的）。
 *   （与配额分组不同：分组配错会**静默降级**成「以为额度还在」，那必须炸。）
 */
function readNonNegativeIntEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
  name: string
): number | undefined {
  const raw = env?.[name];
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (text === '') return undefined;
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * 读**配额冷却终点**的环境变量（纯函数）—— @since task_1798078688024_14。
 *
 * 口径：未设置 / 空串 / 全空白 / 不是数字 / **非正数** ⇒ 回退**缺省窗口**（45 分钟）。
 *
 * why 配错不抛：环境变量是**部署侧**输入（与心跳那四个 env 同纪律）——
 *   笔误 ⇒ 走缺省窗口（照样是「会自己到期」的安全值），而不是把整个 gateway 拉不起来。
 * why 非正数也算错：冷却终点 ≤ now ⇒ 立刻放行去**再撞一次**额度 ⇒ 必须回退。
 */
export function quotaCooldownMsFromEnv(
  env: Readonly<Record<string, string | undefined>> | undefined
): number {
  const raw = env?.[STRATIX_QUOTA_COOLDOWN_MS_ENV];
  if (raw === undefined) return RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS;
  const text = raw.trim();
  if (text === '' || !/^\d+$/.test(text)) return RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) return RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS;
  return value;
}

/**
 * 从环境变量读熔断器参数（@since task_260；@since mission_1797720454678_8 增心跳配置面；
 * @since task_1798078688024_14 增配额冷却终点配置面）。
 *
 * 口径：
 *   - 未设置 / 空串 / 全空白 ⇒ `{ quotaGroups: [] }` ⇒ **不分组**；
 *   - 配错（未知 kind / 单成员组 / 成员重复）⇒ **抛 Error**（不静默忽略 ——
 *     配错等于「额度没了却还以为通道是通的」）；
 *   - **心跳配置面**（四个 env）：值不是非负整数 ⇒ **忽略该项**（回落缺省档，不抛）；
 *   - **配额冷却终点**（`STRATIX_QUOTA_COOLDOWN_MS`）：值缺失 / 非数字 / 非正数
 *     ⇒ 回退**缺省窗口**（45 分钟）—— 只影响「上游没给恢复时刻」的那一档冷却终点。
 *
 * why 是 env 而不是配置文件：本机 `claude-code` 与 `minimax` 共用同一个 MiniMax
 *   Token Plan，这个事实**因机器而异** —— 换台机器额度就不是同一份了，
 *   所以必须是**部署侧**可配的，而不是写死在代码里。
 */
export function rateLimitBreakerOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>> | undefined
): RateLimitBreakerOptions {
  const baseIntervalMs = readNonNegativeIntEnv(env, STRATIX_CHANNEL_HEARTBEAT_INTERVAL_MS_ENV);
  const maxIntervalMs = readNonNegativeIntEnv(env, STRATIX_CHANNEL_HEARTBEAT_MAX_INTERVAL_MS_ENV);
  const minIntervalMs = readNonNegativeIntEnv(env, STRATIX_CHANNEL_HEARTBEAT_MIN_INTERVAL_MS_ENV);
  const threshold = readNonNegativeIntEnv(
    env,
    STRATIX_CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD_ENV
  );
  // 零产出判死的均衡排除阈值（@since task_1798549269842_121）：同纪律 —— 配错回落缺省，不抛。
  const zeroOutputThreshold = readNonNegativeIntEnv(env, STRATIX_LANE_ZERO_OUTPUT_THRESHOLD_ENV);
  return {
    quotaGroups: parseRateLimitQuotaGroups(env?.STRATIX_RATE_LIMIT_QUOTA_GROUPS, AGENT_KINDS),
    // 配额冷却终点（**上游没给恢复时刻**时的那一档）—— 缺省 45 分钟，可由 env 覆盖。
    //   why 放在这里而不是熔断器内部：这个函数就是**生产组合根读 env 的那道口**
    //   （组合根不注入熔断器参数 ⇒ 这里出来的就是生产实际拿到的参数）。
    quotaDefaultCooldownMs: quotaCooldownMsFromEnv(env),
    ...(baseIntervalMs !== undefined ? { heartbeatBaseIntervalMs: baseIntervalMs } : {}),
    ...(maxIntervalMs !== undefined ? { heartbeatMaxIntervalMs: maxIntervalMs } : {}),
    ...(minIntervalMs !== undefined ? { heartbeatMinIntervalMs: minIntervalMs } : {}),
    ...(threshold !== undefined && threshold > 0
      ? { heartbeatUnavailableThreshold: threshold }
      : {}),
    ...(zeroOutputThreshold !== undefined && zeroOutputThreshold > 0
      ? { zeroOutputDeathThreshold: zeroOutputThreshold }
      : {}),
  };
}

// ============================================================================
// 纯函数（可独立单测）
// ============================================================================

/**
 * 出队守门：任务能不能跑。
 * 与 chat-service 的 guard 同源（在档 / 已绑 / 已检出），外加第四条在线位
 * （task_054：Units.online === false = CLI 掉线，拦截），但拦截落点不同：
 * chat 是错误气泡（对话不入库），task 是任务直接 failed（状态与库里都看得见原因）。
 * @since v3.30（task_054）state 面增 units（在线位裁决用）；组合根与测试注入的都是
 * 完整 getState，零改动兼容。
 */
export function guardTaskCharacter(
  state: Pick<WorldState, 'characters' | 'detectedAgents' | 'units'>,
  characterId: string,
  resolveCharacter?: (characterId: string) => CharacterView | undefined,
): { readonly ok: true; readonly character: CharacterView; readonly kind: AgentKind } | { readonly ok: false; readonly reason: string; readonly offline?: string } {
  const character = state.characters.find((c) => c.id === characterId) ?? resolveCharacter?.(characterId);
  if (!character) return { ok: false, reason: TASK_MSG_NO_PROFILE };
  const kind = character.agentKind;
  if (!kind) return { ok: false, reason: TASK_MSG_UNBOUND };
  const detected = state.detectedAgents?.some((agent) => agent.kind === kind && agent.installed);
  if (!detected) return { ok: false, reason: TASK_MSG_NOT_INSTALLED };
  // task_054：在线位拦截 —— units.online === false 才拦（缺省 / true = 在线，
  // 老档 / 未探测 / 没接健康监测的单位永远不被误伤，与 UnitView.online 契约注同口径）。
  // offline 字段把角色名带给泵（toast 文案用），与 reason 同文同源。
  if (state.units.some((unit) => unit.characterId === characterId && unit.online === false)) {
    return { ok: false, reason: taskOfflineReason(character.name), offline: character.name };
  }
  return { ok: true, character, kind };
}

// @since task-engine-extract-s2：这一族（【任务工作区】块 / 任务指令拼装 / 标题回写指令与标题抽取 /
//   plan-first 尾部指令）迁入 @stratix-rts/task-engine（packages/task-engine/src/prompt-shaping.ts，
//   逐字迁移）—— 本文件只做再导出，消费方 import 路径不变。

/** 批准后续发的短指令（同 session 续发语义：上下文里已有 persona 与计划全文）。 */
export const TASK_APPROVAL_RESUME_PROMPT = '计划已批准，按计划执行。';

/**
 * 挂单丢失兑底（重启后残留 awaiting 被批准 → 续发无驱动）：failed 收尾，不留无人驾驶的 running。
 *
 * @since task_249：接了持久续段 store 的宿主**很少**走到这里（记录能恢复）；
 *   走到这里说明记录确实没有 / 不可用 —— 失败原因会写明是"记录坏了"还是"记录没了"，
 *   不再是一句笼统的"重启丢了"。
 */
export const TASK_MSG_RESUME_LOST = '批准时任务服务已重启，计划续发丢失，任务未继续';

// @since task-engine-extract-s2：这一族（挂起检测与计划草稿剥离 / session 丢失的重讲拼装 /
//   传输层错误码 → 人话失败原因 / 静默退出的失败原因）迁入 @stratix-rts/task-engine
//   （packages/task-engine/src/prompt-shaping.ts 与 task-failure-text.ts，逐字迁移）——
//   本文件只做再导出，消费方 import 路径不变。

/** 事件快照 → 落库记录（completed 之外的相位直接用快照；output 即失败原因/空串）。 */
export function taskEventToRecord(task: CharacterTask): TaskPersistRecord {
  return {
    id: task.id,
    characterId: task.characterId,
    prompt: task.prompt,
    status: task.status,
    output: task.output,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    ...(task.plan && task.plan.length > 0 ? { plan: task.plan } : {}),
    // task-214 契约增补①/②：任务类型 / 批准时刻 / 取消时刻 —— 缺省即不带键（老数据按缺省）。
    ...(task.kind !== undefined ? { kind: task.kind } : {}),
    ...(task.approvedAt !== undefined ? { approvedAt: task.approvedAt } : {}),
    ...(task.cancelledAt !== undefined ? { cancelledAt: task.cancelledAt } : {}),
    ...(task.rejectedAt !== undefined ? { rejectedAt: task.rejectedAt } : {}),
    ...(task.resubmissionCount !== undefined ? { resubmissionCount: task.resubmissionCount } : {}),
    ...(task.dependsOn !== undefined ? { dependsOn: [...task.dependsOn] } : {}),
    // task-214 契约增补⑤：成果物清单进契约字段 ⇒ 这里序列化成落库口径（JSON 串）。
    ...(task.artifacts && serializeTaskArtifacts(task.artifacts).length > 0
      ? { artifacts: serializeTaskArtifacts(task.artifacts) }
      : {}),
    ...(task.missionId !== undefined ? { missionId: task.missionId } : {}),
    // 副本归属随任务快照一起落库（task_207 / M2-10）：core 盖的 instanceId 是唯一真相源。
    ...(task.instanceId !== undefined && task.instanceId !== null
      ? { instanceId: task.instanceId }
      : {}),
    ...(task.timeoutMs !== undefined ? { timeoutMs: task.timeoutMs } : {}),
    ...(task.idleTimeoutMs !== undefined ? { idleTimeoutMs: task.idleTimeoutMs } : {}),
    ...(task.maxOutputEvents !== undefined ? { maxOutputEvents: task.maxOutputEvents } : {}),
    ...(task.idempotencyKey !== undefined ? { idempotencyKey: task.idempotencyKey } : {}),
    ...(task.driver !== undefined ? { driver: task.driver } : {}),
    // 拉取式任务字段（SAC A1）：只对 pull 任务搬运 —— 旧的派单式快照不带这些键，落库口径不变。
    ...pullTaskPersistFields(task),
    // 交付合同（workspace）随快照落库，**push 任务也带**（@since task_1797944001849_18）：
    //   事故 task_1797937065440_7（R3a）——派单面把 `workspace.extra_rw_paths`（world 仓可写洞）
    //   原样带进了任务快照，但这里的落库搬运只认 pull 任务 ⇒ push 行的 task_meta 落 NULL，
    //   重启/回读后 `workspace` 永远拿不回来 ⇒ executionOptionsFor 不物化 extraWritableDirs
    //   ⇒ 沙箱 bind 清单没有可写洞，worker 在 world 仓 `git switch` 撞 EROFS（真机复现）。
    //   修法只挪 workspace 这一个键：快照带了就随车落库（push / pull 同一车位；DAO 读口 parseTaskMeta 与
    //   instance-loader 的 toCharacterTask 早就有 workspace 这一逆过程，读回链零改动）；
    //   不带 ⇒ 不进 meta（老 push 行 task_meta 仍 NULL，落库口径逐键不变）。source 等其余
    //   键仍归 pullTaskPersistFields 管（push 行 source 列保持 NULL，身份不漂）。
    ...(task.workspace !== undefined ? { workspace: task.workspace } : {}),
    // goal 爬山循环（SAC E15）：任务快照带 goal 就随快照落库（push / pull 都可以带）——
    //   状态机每次推进都经 store 快照走这里，与相位快照同一张车；旧写方无此键时 DAO 的
    //   COALESCE 保护库里的值不被清掉。
    ...(task.goal !== undefined ? { goal: task.goal } : {}),
    // 工作链（SAC E16）：链记录与 goal 同一张车 —— 结算位的链推进经 store 快照走这里落库；
    //   旧写方无此键时 DAO 的 COALESCE 保护库里的值不被清掉。
    ...(task.link !== undefined ? { link: task.link } : {}),
    // program 编组归属（SAC W4）：attach 后的快照经这里落库；旧写方无此键时 COALESCE 不清账。
    ...(task.programId !== undefined ? { programId: task.programId } : {}),
    // 挂起留痕（S3 T4 · task_1798476695694_22）：hold 在位才带键（status 原值不动 —— 挂起不是
    //   相位；task_meta.hold JSON 落盘，读口 parseTaskMeta 原样带回，重启后冻结判据还看得到）。
    ...(task.hold !== undefined ? { hold: task.hold } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * 跨副本任务行读口 / 写口（@since task_1798725039410_7 · 跨副本 steer）
 * ------------------------------------------------------------------ *
 *
 * why 需要它（SPEC R2 §3/§4）：core 的状态层纪律是「一份 store 一次只装一个副本的实体」——
 *   `project.enter` / `project.exit` 走整份替换，于是**别的副本的任务**在 live store 里
 *   就不在了（只留在 app 层的各副本镜像桶里）。跨副本 steer 要对那条任务动手，就必须
 *   经这两口按副本取数 / 写回；写回**只写它所属副本**（live store 里没有就写镜像桶），
 *   **绝不**把别的副本的任务插进当前 live store（那会让界面与驾驶面串副本）。
 *
 * why 单源：live store 与镜像桶只有这一处合流点 ⇒ 工具层、执行环、派单泵读到的
 *   「那条任务在哪本副本」是同一份事实（不各读各的、不错位）。
 */

/**
 * 跨副本任务行读口（live store + 各副本镜像桶聚合；**live 赢** —— 活动副本零漂移）。
 *
 * 供「按任务归属取数」用：合同修订回路要在**不切副本**（不 project.enter）的前提下
 * 看见 world 工作区那条任务的提问位。
 */
export function readInstanceTaskRows(store: CoreStore): readonly CharacterTask[] {
  const live = store.getState().tasks ?? [];
  const seen = new Set(live.map((task) => task.id));
  const extra: CharacterTask[] = [];
  for (const group of readInstanceEntityGroups(store)) {
    for (const task of group.entities.tasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      extra.push(task);
    }
  }
  return [...live, ...extra];
}

/**
 * 某副本里的那一条任务行（live store 命中优先；否则该副本的镜像桶）。
 *
 * why 命中要带副本归属判据：live store 可能同时装着多本副本的任务（运行期写落到别的副本
 *   时按 id 合并保留）⇒ 只按 id 命中会把**别本副本**的同号行当成目标（id 全局唯一 ⇒
 *   实际不会同号，但归属判据仍是「那一本副本的那条任务」的完整表述）。
 */
export function readTaskRowInInstance(
  store: CoreStore,
  instanceId: ProjectInstanceId,
  taskId: string,
): CharacterTask | null {
  const target = scopeOf(instanceId);
  const live = store.getState().tasks?.find(
    (task) => task.id === taskId && scopeOf(task.instanceId) === target,
  );
  if (live !== undefined) return live;
  const bucket = readInstanceEntities(store, target);
  return bucket.tasks.find((task) => task.id === taskId) ?? null;
}

/**
 * 那条任务归属哪本副本（live store 里没有时从各副本镜像桶里找；哪儿都没有 ⇒ null）。
 *
 * 供「按任务归属取数」用：合同修订回路与墙钟续期都要先认出**这条任务属于哪本副本**。
 */
export function ownerInstanceOfTaskRow(
  store: CoreStore,
  taskId: string,
): ProjectInstanceId | null {
  for (const group of readInstanceEntityGroups(store)) {
    if (group.entities.tasks.some((task) => task.id === taskId)) return group.instanceId;
  }
  return null;
}

/**
 * 跨副本任务行写口：live store 里有 ⇒ `setState` 原地写回；没有 ⇒ 写它所属副本的镜像桶。
 *
 * why 镜像桶那一支**不碰 live store**：那是「当前副本之外的实体」的唯一去处；
 *   把它插进 live store 会让界面看到别的副本的任务（副本隔离被打破）。
 * why 写完不动 `activeInstanceId`：它是进程级事实（界面当前站在哪本副本），
 *   跨副本动作不改它（SPEC §4）。
 */
export function writeTaskRowInInstanceView(
  store: CoreStore,
  taskId: string,
  update: (task: CharacterTask) => CharacterTask,
): CharacterTask | null {
  const live = store.getState().tasks?.find((task) => task.id === taskId) ?? null;
  if (live !== null) {
    const updated = update(live);
    const next = store.setState((current) => ({
      ...current,
      tasks: current.tasks?.map((task) => (task.id === taskId ? updated : task)),
    }));
    return next.tasks?.find((task) => task.id === taskId) ?? null;
  }
  for (const group of readInstanceEntityGroups(store)) {
    const target = group.entities.tasks.find((task) => task.id === taskId);
    if (target === undefined) continue;
    const updated = update(target);
    publishInstanceEntities(store, group.instanceId, {
      ...group.entities,
      tasks: group.entities.tasks.map((task) => (task.id === taskId ? updated : task)),
    });
    return updated;
  }
  return null;
}

/**
 * 拉取式任务快照的附加字段（SAC A1）：来源 / 优先级 / 标签 / 认领记录 / 流水线阶段，
 * （workspace 已挪出去：push / pull 都在 taskEventToRecord 里搬运，见上）。
 * 非 pull 任务回空对象：旧的派单式任务的落库记录**逐键不变**（source 列保持 NULL）。
 * @since task_1797944001849_18：workspace **不再归本函数管** —— push 任务也带合同
 *   （事故 task_1797937065440_7：push 行 task_meta 落 NULL ⇒ 重启后可写洞蒸发）。
 */
export function pullTaskPersistFields(task: CharacterTask): Pick<
  TaskPersistRecord,
  | 'source'
  | 'priority'
  | 'spec'
  | 'labels'
  | 'family'
  | 'difficulty'
  | 'needs'
  | 'risk'
  | 'poolHint'
  | 'claim'
  | 'pipeline'
> {
  if (task.source !== 'pull') return {};
  return {
    source: 'pull',
    ...(task.priority !== undefined ? { priority: task.priority } : {}),
    ...(task.spec !== undefined ? { spec: task.spec } : {}),
    ...(task.labels !== undefined ? { labels: task.labels } : {}),
    ...(task.family !== undefined ? { family: task.family } : {}),
    ...(task.difficulty !== undefined ? { difficulty: task.difficulty } : {}),
    ...(task.needs !== undefined ? { needs: [...task.needs] } : {}),
    ...(task.risk !== undefined ? { risk: task.risk } : {}),
    ...(task.poolHint !== undefined ? { poolHint: [...task.poolHint] } : {}),
    ...(task.claim !== undefined ? { claim: task.claim } : {}),
    ...(task.pipeline !== undefined ? { pipeline: task.pipeline } : {}),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * mission_run 会话的收尾原因（@since v3.8 / task_143）。
 *
 * why 要在这里标「回报未送达」：任务跑完时关联的编组任务可能**已被撤掉 / 删除**（竞态）——
 *   终态回报就无处可落。这条会话的 closed 事件是 MCP 侧唯一查得到的回报去向痕迹，
 *   所以原因里如实写出来（unknown_mission），而不是写一句"任务单完成"了事。
 *
 * @param record 任务终态记录。
 * @param missionExists 编组任务存在性读口（缺省 = 一律认为存在 → 旧文案）。
 */
function missionCloseReason(
  record: TaskPersistRecord,
  missionExists?: (missionId: string) => boolean
): string {
  const base = record.status === 'completed' ? '任务单完成' : '任务单中止';
  const missionId = record.missionId;
  if (!missionId || !missionExists) return base;
  if (missionExists(missionId)) return base;
  return `${base}（unknown_mission：编组任务已不存在，回报未送达）`;
}

// ============================================================================
// 服务
// ============================================================================

/**
 * 编组域窄口（@since task_1797474456779_50 通道病自动改道「真换道」）——
 *   真换道那一拍要把「待复核且等改道」的编组拉回 running（**既有 reopen 路径**）并留一条审计检查点。
 *
 * why 是窄口而不是整个 {@link MissionManager}：服务层只需要「回 running」与「记检查点」两件事；
 *   窄口让单测能打桩（不必把整个编组写入面塞进夹具），也免得服务层长出编组账的写权
 *   （编组账的真相源仍只有 core 的 mission manager 一处）。
 */
export interface MissionReassignPort {
  /**
   * awaiting_review → running（**既有 reopen 路径，非 automatic**：不动改道计数 —— 计数与
   * 达限落章归相位机的 settle-channel-reassign，本单零改动）。
   *
   * @returns 改道后的编组视图；null = 没拉回（相位已变 / 编组不存在）⇒ 调用方保持待复核。
   */
  readonly reopenMission: (missionId: string, taskId?: string) => MissionView | null;
  /** 追加一条审计检查点（静默记账，不发 Notice）。返回 null = 没记上（编组不存在 / 已终态）。 */
  readonly checkpointMission: (missionId: string, note: string) => MissionView | null;
  /**
   * **延后档回 running 的确认门**（@since task_1798172878894_1；**可选** —— 缺省 = 该宿主没接
   *   这条写面）。
   *
   * what：延后档的编组相位是 `pending`（延后留痕 = 检查点含 `mission_deferred`），改道回
   *   running **不能**走 {@link MissionReassignPort.reopenMission}（它只认 `awaiting_review`，
   *   其他相位静默拒）—— 延后档走**确认门**：`decideMission(mission.id, 'accept')`（无
   *   tokenBudget 时即既有合并动作链 `decide → start`）。服务侧只传 `'accept'`；`'reject'`
   *   永不自动发（否决是父会话的权，自动改道不越）。
   *
   * why 可选：与 `deferMission` 同一纪律 —— 加法行为，缺省不注入 = 延后档保守不改相位
   *   （行为与此前逐字一致）；写权仍只有 core 的 mission manager 一处。
   */
  readonly decideMission?: (
    missionId: string,
    decision: 'accept' | 'reject',
  ) => MissionView | null;
  /**
   * **运营死因改道**（@since mission_1797729295653_32；**可选** —— 缺省 = 该宿主没接这条写面）。
   *
   * why 可选：改道是**加法行为** —— 缺省不注入 = 编组相位照旧（既不改道也不连坐），
   *   行为与此前逐字一致；写权仍只有 core 的 mission manager 一处（服务不自改编组账）。
   *
   * @param taskId 触发改道的角色任务 id（留痕 + 「其他挂载任务」的排除项）。
   * @param options.failureCode 失败分类码（`taskFailureCode(...)` 的结果）。
   * @returns 改道回执：`deferred`（相位已回 pending）/ `kept-running`（还有在办的兄弟任务，
   *   相位不动）/ `not-operational` / `rejected`（编组不存在或不在 running）。
   */
  readonly deferMission?: (
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null }
  ) => MissionDeferralResult;
  /**
   * **零交付改道**（@since task_1797854573942_16；**可选** —— 缺省 = 该宿主没接这条写面）。
   *
   * what：角色任务 failed 且这次失败**没留下任何交付物**（零改动零快照）⇒ 编组任务
   *   **不连坐 cancelled**，相位回 `pending`（待确认，可再次确认重派）。
   *
   * why 可选：与 `deferMission` 同一纪律 —— 缺省不注入 = 编组相位照旧（不连坐也不改道），
   *   行为与此前逐字一致；写权仍只有 core 的 mission manager 一处。
   *
   * @returns 改道回执：`deferred`（相位已回 pending）/ `kept-running`（还有在办的兄弟任务，
   *   相位不动）/ `rejected`（编组不存在或不在 running）。
   */
  readonly deferMissionForEmptyDelivery?: (
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null }
  ) => MissionDeferralResult;
  /**
   * **快照已成形失败的落待复核**（@since task_1797854573942_16；**可选** —— 缺省 = 该宿主没接这条写面）。
   *
   * what：角色任务 failed 且这次失败**留下了交付快照** ⇒ 编组任务**不连坐 cancelled**，
   *   相位落 `awaiting_review`（待复核），交付可经 `stratix_delivery_merge` 原生并回。
   *
   * @returns 落相位后的编组视图；null = 没落（编组不存在 / 当前相位不接受）。
   */
  readonly settleMissionForDeliveryReview?: (
    missionId: string,
    taskId: string,
    options?: { readonly failureCode?: string | null; readonly headCommit?: string | null }
  ) => MissionView | null;
  /**
   * **连坐中止**（@since task_1798308183915_58 · mission_32）：任一在办相位 → `cancelled`（墓碑）。
   *
   * what：角色任务 failed（普通失败，通道病档 `idle_timeout` 也在内）⇒ 编组任务**连坐中止**
   *   —— 新口径「角色任务 failed ⇒ 编组任务 cancelled」（返修纪律依赖它：父会话据此另立单
   *   升档换池；真机实证 mission_11 / task_1798294802113_16：idle_timeout failed 落地后编组
   *   落 awaiting_review，父会话只能手工 `stratix_mission_cancel` 收场）。
   *
   * why 可选（缺省 = 该宿主没接这条写面）：加法行为 —— 缺省不注入 = 服务退回既有口径
   *   （把这次失败回报给宿主，由宿主按自己的判据落相位），行为与此前逐字一致。
   *   生产两个组合根都把**整个 core mission manager** 当窄口传进来
   *   （`main-entry.ts` / `stratix-service.ts`）⇒ 写面恒在位。
   *
   * why 走窄口而不是服务自改编组账：编组账的真相源仍只有 core 的 mission manager 一处
   *   （与 deferMission / settleMissionForDeliveryReview 同一纪律）。
   */
  readonly cancelMission?: (missionId: string) => MissionView | null;
}

/**
 * 一次「判死后撤 worker 组」的回执（@since task_1798514396126_81 · 需求①；
 * 只有事实，没有裁决 —— 不发明新状态）。
 */
export interface CgroupVerdictSweepOutcome {
  /** true = 确认撤掉了（rmdir 成功）；false = 没撤成（原因如实进 reason）。 */
  readonly removed: boolean;
  /** 没撤的原因（撤掉了 / 本来就没有组 / 探测不可用 / 非空残留 / IO 失败）。 */
  readonly reason: string | null;
}

export interface TaskServiceDeps {
  /**
   * **判死后 cgroup 撤组口**（可选窄口，@since task_1798514396126_81 · 需求①）——
   *   失联 / 空闲判死停掉执行体之后，把这一轮 worker 的**任务专属** cgroup
   *   （`stratix-worker-<taskId>`；cli-transport/cgroup-limit.ts 的
   *   wrapTransportWithWorkerCgroupLimit 只在 spawn 生成器的 finally 里撤组 ⇒
   *   判死那条路（abort ⇒ 杀树）不经过那个 finally ⇒ 组残留）撤掉的口。
   *
   * why 是端口而不是 import：组名 / 父组探测住在 cli-transport 的 cgroup-limit.ts
   *   （fs 实现文件），而本文件在浏览器 client 静态 import 图上（文件头铁律①：
   *   不把 fs / child_process 拖进渲染 bundle）—— 静态 import 会被 vite 跟随。
   *   缺省实现经惰性动态 import fs（同 loadSpawnSync 先例：装载不到 = 渲染层 ⇒
   *   如实回「判不了」）；测试注入假件（不碰真 /sys/fs/cgroup）。
   * 缺省 = 缺省实现；端口给值 = 照用（不另设第二套形状）。
   */
  readonly verdictCgroupSweep?: (taskId: string) => Promise<CgroupVerdictSweepOutcome>;
  /**
   * 世界快照读取口（组合根传 worldStore.getState；单测传夹具）。
   * @since v3.23（task_047）类型面增 tasks：出队防御要查任务当前相位（仅 queued 才执行）。
   * @since v3.30（task_054）类型面增 units：离线守门要查在线位（guardTaskCharacter）。
   * @since SAC A1 类型面增 missions / activeInstanceId（可选）：认领的候选与互斥按副本口径算，
   *   依赖过滤要读编组任务名册。组合根与测试注入的都是完整 getState，零改动兼容。
   * @since task_1797343931564_13（R7）类型面增 sessions（可选）：死因回放（deathSourceReplay）
   *   要按 refId 找任务的 task_run 会话。WorldState.sessions 本就可选（老快照没有），
   *   加法兼容 —— 老快照 / 裁剪态 ⇒ 如实回「没有留证」。
   */
  readonly getState: () => Pick<WorldState, 'characters' | 'detectedAgents' | 'tasks' | 'units'> &
    Partial<Pick<WorldState, 'missions' | 'activeInstanceId' | 'sessions'>>;
  /**
   * 调度策略只读窄口（可选，@since task_1797989290139_1）—— 启动崩溃**改道**的池序来源。
   * 缺省 = 不接 ⇒ 改道候选恒空 ⇒ 不改道（同车道重试口径不受影响）。
   */
  readonly dispatchPolicy?: { readonly get: () => { readonly policy: DispatchPolicy } };
  /**
   * 能力画像只读窄口（可选，@since task_1797989290139_1）—— 改道候选「角色 ⇒ 池」
   *   归属来源（@since task_1798447289537_53：按**记录**绑池 —— 同通道的两个角色可以
   *   落在不同的池里；判据见 core/capability 的共享解析器 resolveCharacterPool）。
   *   读口抛错按**没挂**处理（fail-open：宁可同车道重试，不猜池序）。
   */
  readonly capabilityStore?: {
    readonly load: () => { readonly records: readonly CapabilityRecord[] };
  };
  /**
   * 车道凭据门窄口（可选，@since task_1797997653695_18）——「某车道 kind ⇒ requiredEnv 列表」
   *   这一 **Node 侧派单事实**的读口，启动崩溃**改道**候选的凭据判据用。
   *
   * why 是注入而不是 import：`manifestForKind` / `parseDshModelEndpoint` 住在
   *   `cli-transport/manifest` / `cli-transport/dsh-endpoint`，而 task-service 在浏览器
   *   client 静态 import 图上（`main-entry.ts → task-service.ts`）—— 静态 import 会把
   *   `cli-transport/adapters/*` 整层（fs/path/os/crypto）拖进浏览器 bundle（vite build
   *   直接红：claude-mcp-client-node.ts 的 `fs` 被 externalize；client 图守卫红：70 条
   *   Node builtin 边），运行时动态 import 也一样会被 vite/rollup 跟随；且 app 禁 import
   *   gateway，这份 Node 侧事实没别处可拿 ⇒ 走 deps 窄口由 Node 侧组合根注入。
   * 缺省 = 不接 ⇒ 恒回空列表 ⇒ 候选按「凭据不可证」处理（**不改道**，只同车道重拉）
   *   —— 与本窄口两个前身的缺省口径一致（判据缺失宁可保守，不猜）。
   */
  readonly cliEnvManifest?: {
    readonly requiredEnvForKind: (kind: AgentKind) => readonly string[];
  };
  /**
   * 会话**事件流**读取口（可选，@since task_1797343931564_13 · R7）——
   *   `deathSourceReplay(taskId)` 按它读 task_run 会话里的死亡来源链 step。
   *
   * why 是窄口而不是复用 `sessions`（写面）：回放是**只读**动作，逼调用方为了读
   *   塞一份会话写入面（SessionManager）会把写权撒给不需要它的宿主；
   *   形状 = core 的 {@link SessionEventReadPort.readSessionEvents}（组合根传
   *   `sessionEventLog.read.readSessionEvents` 即可，单测传内存事件源）。
   * 缺省 = 不接 ⇒ `deathSourceReplay` 如实回「没有留证」（**不编造**）。
   */
  readonly sessionEventReader?: SessionEventReadPort['readSessionEvents'];
  /** Atlas 全局派单的持久化名册只读口；缺省保持原守门行为。 */
  readonly resolveCharacter?: (characterId: string) => CharacterView | undefined;
  /** transport 工厂（生产：复用 chat-transport-bridge 的 IPC 工厂；单测：打桩）。 */
  readonly createTransport: TaskTransportFactory;
  /**
   * 派发链 cwd 供给口（@since v3.44，task_166 / DESIGN-workspace §8 M0-02）。
   * 取值 = **活跃实例的项目根**；缺省 = `defaultDispatchCwdProvider`（恒 undefined）
   *   ⇒ M0 下派发仍不带 cwd（行为与今天逐字节一致，S6b 接入后才给值）。
   * 取值规则只有一份（见 dispatch-cwd.ts 的「唯一取值点」），本服务不自己判断目录。
   */
  readonly cwdProvider?: DispatchCwdProvider;
  /** core 任务域写入面（相位回报：start / complete / fail）。与 runtime 注入同一个实例。 */
  readonly taskManager: TaskManager;
  /**
   * core 编组域写入面的**窄口**（@since task_1797474456779_50 通道病自动改道「真换道」）——
   *   派单 / 取活入口扫到「待复核且等改道」的编组时，用它把编组拉回 running 并留审计检查点。
   *
   * why 可选窄口：改道是**加法行为** —— 缺省不注入 = 扫描关闭，派单 / 取活行为与此前逐字一致；
   *   写权仍只有 core 的 mission manager 一处（服务不自改编组账）。
   */
  readonly missionReassign?: MissionReassignPort;
  /** 任务落库口（缺省不落库）。同步签名、实现方内部异步 —— fire-and-forget，失败只记日志。 */
  readonly persistTask?: (record: TaskPersistRecord) => void;
  /**
   * 任务时间线追加口（task-214 契约增补④；缺省 = 不记时间线）。
   *
   * 为什么要有这个口：任务生命周期事件（queued / started / awaiting_approval / approved /
   *   completed / failed / cancelled）**只走总线**——发出去就没了 ⇒ 「这单中间发生过什么」
   *   查不到（回放只有 4 类节拍）。时间线是 append-only 的事件流，补的就是这一段。
   *
   * 口径：
   *   - **只追加**，不改写（改了就是毁证）；
   *   - 一条生命周期事件 = 一条时间线条目（类型与事件同名）；
   *   - 抛错只记日志（时间线漏一条不该让任务失败 —— 与 persistTask 同一纪律）。
   */
  readonly persistTimeline?: (entry: TaskTimelineEntry) => void;
  /**
   * 任务终态回调（@since v3.18，task_039；缺省不回调）。携带**全文输出**的终态记录
   * （completed = 执行全文；failed = 失败原因）恰好一次/任务。同步签名、fire-and-forget：
   * 抛错只记日志，绝不绑架任务执行回路。组合根接 task-report（报告消息 + 轻提示）。
   */
  readonly onTaskSettled?: (record: TaskPersistRecord) => void;
  /**
   * 关联 mission 的终态回报（@since v3.36，task_076；缺省不回报）。仅 completed / failed
   * 且 record.missionId 非空时调用；组合根分别接 settleMission / noteTaskFailure。
   * @since mission_1796617843257_126：failed 追加含任务 id 与原因的检查点，编组任务保持 running。
   */
  readonly onMissionSettled?: (record: TaskPersistRecord) => void;
  /**
   * **可重派失败的编组回报**（@since task_1797096446632_29；缺省不回报）。
   *
   * why 单开一个口（而不是复用 onMissionSettled）：onMissionSettled 的语义是
   *   「任务终态 ⇒ 编组任务按终态类型回报」（completed ⇒ 待复核 / failed ⇒ 失败检查点）——
   *   而可重派失败（工作区创建失败 / 零改动交付）**不落任何相位**：编组任务留在原相位。
   *   分开两个口 ⇒ 「不动编组相位」这件事由**本服务**裁决（判据只有一份：
   *   @stratix-rts/task-engine 的 missionDispositionForTaskFailure），组合根只负责留痕。
   *
   * 组合根接法：service 侧接 mission-report 的 hold 分支（写检查点 + Notice）；
   *   没接这个口的宿主 ⇒ 编组任务同样不被取消（因为压根不走 onMissionSettled），
   *   只是少了检查点那一行留痕。
   */
  readonly onMissionInfrastructureFailure?: (record: TaskPersistRecord) => void;
  /**
   * 交付血统探针（mission_1797133068050_9；缺省 = 真跑 `git merge-base --is-ancestor`）。
   *
   * 用途：编组任务关单前要问「交付落在 master 血统上了吗」——
   *   探针给定 commit 回答 ancestor / off-master / unknown（判不了 ⇒ 跳过校验，不误杀）。
   * 缺省实现在**服务侧**跑 git（渲染层没有 child_process ⇒ 恒 unknown ⇒ 跳过校验）。
   * 单测注入假探针 ⇒ 不必造真仓库。
   */
  readonly deliveryLineageProbe?: MissionLineageProbe;
  /**
   * **附加仓**交付血统探针（@since task_1798317732446_1；缺省 = 在该附加仓里真跑 `git merge-base --is-ancestor`，
   *   主链优先 `origin/master`、没有远端主链退本地 `master`）。
   *
   * 用途：编组任务关单前除了问主仓交付快照，还要问「附加仓 HEAD 相对登记基点有新 commit 的那些，
   *   在不在**该仓**主链血统上」—— 主仓探针在主仓里跑，对附加仓提交天然判不出（mission_38 漏检的根因）。
   *   探针给定 (repo, commit) 回答 ancestor / off-master / unknown（判不了 ⇒ 跳过校验，不误杀）。
   * 缺省实现在**服务侧**跑 git（渲染层没有 child_process ⇒ 恒 unknown ⇒ 跳过校验）。
   * 单测注入假探针 ⇒ 不必造真仓库。
   */
  readonly extraRepoDeliveryLineageProbe?: ExtraRepoLineageProbe;
  /**
   * 合并台账的「任务 id → 并回提交」读口（@since task_1798317732446_1；可选，rescue 补录进台账道）。
   *
   * 用途：附加仓交付头不在该仓主链上时，再问一次台账 —— 台账记了这条任务的并回提交、且该提交
   *   也在该仓主链上 ⇒ 认已并回（cherry-pick / 手工合并后补录都认得出）；没接这个口 ⇒ 不问台账，
   *   只认探针直判。返回 null = 本次读不到台账（按「没有账」处理，不假绿）。
   * why 是读口而不是现成的映射：台账住在网关侧（`<dataDir>/delivery-merges-audit.jsonl`），
   *   与服务侧不在同一条构造链上 —— 由组合根按需注入（与收尾台账端口同一条分层纪律）。
   */
  readonly extraRepoMergedDeliveries?: () => ReadonlyMap<string, string> | null;
  /**
   * 收尾台账端口（@since task_1797631872009_1；可选）。
   *
   * 给出即：本服务把它登记进 core 的模块级登记处 —— 终态迁移（done / cancelled）实时记账 +
   *   聚合关单门对「被名册挤出」的子任务问台账（见 core/mission/settlement.ts）。
   * 缺省（渲染侧 / 单测）= 不登记 ⇒ 行为与此前逐字一致。
   *
   * why 是**端口注入**而不是 dataDir：本文件进渲染 bundle（渲染入口 main-entry.ts 引它），
   *   台账的 Node 落盘实现带 fs/path 静态 import —— 本服务经 dataDir 直接创建会把 fs
   *   连坐进渲染产物（client-import-graph 守卫钉这条）。落盘创建上移给**组合根**
   *   （Node 侧调 createNodeMissionSettlementLedger；与 deliveryLineageProbe 同一条分层纪律，
   *   区别只在探针的 child_process 能动态装载、fs 落盘天生静态）。判据不分叉：形状与
   *   合并语义由 mission-settlement-ledger.ts 单源导出，组合根只调用工厂，造不出第二份。
   */
  readonly missionSettlementLedger?: MissionSettlementLedgerPort;
  /**
   * 附加仓交付事实的持久读口（@since task_1798324582331_4；可选，**同步口**）。
   *
   * 用途：服务重启后内存台账清零，但 `<dataDir>/task-workspaces/registry.json` 里每条
   *   登记项的 `deliveryAudit.extraRwChanges` 还在（GC / 回收只改 `state`，不动审计）——
   *   给出这个口，守门在内存台账没有该编组的附加仓差量时问它 ⇒ 重启不退化成「只看主仓」。
   * 返回 **missionId → 该编组各任务的附加仓交付条目**；返回 null / 抛错 / 空表 = 本次读不到
   *   （按「没有持久事实」处理：守门行为与此前逐字一致，不假绿也不误杀）。
   * why 同步：血统守门在 core 关单门里是同步调的 ⇒ 注入口也必须同步（便宜，逐次问）；
   *   缺省读口（读真盘）的异步性由服务在创建期做掉 —— 见守门登记处的恢复快照。
   * why 是端口而不是本文件直读 registry：本文件进渲染 bundle，直读会把 fs 连坐进渲染产物
   *   （与 `missionSettlementLedger` 注释同一条分层纪律）；渲染层不注入 ⇒ 只剩创建期的
   *   缺省读口（node 进程里有货，见 `readExtraRepoDeliveryFactsFromRegistry`）。
   * 单测注入可控假件，不依赖缺省读口（不读真盘）。
   */
  readonly extraRepoDeliveryFacts?: () => ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null;
  /** 缺省恢复读口完成后的观测口（含 null / 空表）；异常只记日志，不改变恢复快照。 */
  readonly onExtraRepoDeliveryFactsRecovered?: (
    facts: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null,
  ) => void;
  /** 追加指令的审计口（steer S2，缺省不记）：每受理一条调一次；抛错只记日志。 */
  readonly onTaskSteer?: (entry: TaskSteerAuditEntry) => void;
  /**
   * 墙钟延长的审计口（steer 延时模式，@since task_1797841281754_3；缺省不记）：
   * 每受理一次延长调一次；抛错只记日志（与 {@link TaskServiceDeps.onTaskSteer} 同一条口径）。
   */
  readonly onTaskTimeoutExtend?: (entry: TaskTimeoutExtendAuditEntry) => void;
  /**
   * **transport 回合的 usage 落账口**（SAC L2 · v1.60；缺省不接 = 不落账，行为逐字不变）。
   * 兼容字段名保留 onPullRoundUsage；拉取式与直接派单（首发 / steer / 审批续段）共用。
   *
   * why 是口而不是服务内直写账本：落盘目录（dataDir）归 service 进程管，执行环可能住在
   *   渲染层 —— 与 persistTask / onTaskSettled 同一族 fire-and-forget 端口。
   * 口径（与 wake-adapter 的 usage 捕获同款）：真实 transport 的 done / error 每轮最多报一次
   *   （catch 分支是本服务自身的故障，transport 没跑完整回合，不报；退避合成事件不报）；
   *   round = pipeline.attempts（拉取式认领次数；直接派单无 pipeline 时为 0）；
   *   event.usage 缺席 ⇒ 不报（不编造）；cachedTokens 只在 usage.cached 有值时才有源
   *   （@since task_1798833566736_16；缺席 ⇒ 键不存在，不默认写 0）；model 只取 event.model 的实跑自报，
   *   不拿角色绑定 / 请求模型兜底；pool 无源 ⇒ 如实省略。
   * 上报口抛错只记日志：记账坏掉不能把回合收尾拖死。
   */
  readonly onPullRoundUsage?: (event: UsageEvent) => void;
  /**
   * 编组任务存在性读口（@since v3.8 / task_143；缺省 = 一律认为存在）。
   *
   * why 需要它：任务跑完时关联的编组任务可能**已被撤掉 / 删除**（竞态）——
   *   那时终态回报无处可落（mission-report 的兜底会留痕：日志 + Notice）。
   *   本口让这条 mission_run 会话的收尾原因如实写上「回报未送达」，
   *   使回报去向**可追踪**（会话事件流是 MCP 侧唯一查得到的痕迹）。
   * 缺省 = 不问（行为与旧版一致）；接线方给的是"名册里有没有这条"。
   */
  readonly missionExists?: (missionId: string) => boolean;
  /**
   * 关联任务单的**标题读口**（@since v3.11，task_155；缺省 = 读不到 → 不当标题待生成）。
   *
   * why 需要它：只有「标题还是占位『生成中…』」的任务才需要向 worker 要标题 ——
   *   别的任务单（外部 agent 用 MCP 建的、标题是人给的）标题早就有值，
   *   向 worker 要标题会白改一条已有标题的任务单。
   * 缺省 = 读不到（此时一律不写回标题 —— 宁可标题一直占位，也不乱改别人的标题）。
   */
  readonly missionTitle?: (missionId: string) => string | null;
  /**
   * **标题回写口**（@since v3.11，task_155；缺省不回写）。
   *
   * 口径：worker 第一轮回报给出标题后回调一次（missionId + 生成的标题）。
   * 组合根接 core/mission 的写入面（把占位标题换成生成的标题）——
   *   这是**既有 worker 回报通道**上的一环（与终态回报 onMissionSettled 同一族端口），
   *   不新建通道、不新建总线命令。
   * 同步签名、fire-and-forget：抛错只记日志，绝不绑架任务执行回路。
   */
  readonly onMissionTitle?: (missionId: string, title: string) => void;
  /** mission 回报 Notice 写入口（source / missionId 由本服务补齐）；缺省不发 Notice。 */
  readonly pushNotice?: (notice: Notice) => void;
  /**
   * goal 爬山钩子（SAC E15，缺省不接 = 任务泵不推进 goal）：交付门禁管线出了裁决时回调
   * （门禁绿等评审、门禁红 / 没证据按 score 0 推进 —— 语义见 GoalPumpHooks）。
   * 组合根把 goalService.pumpHooks 挂进来；fire-and-forget，抛错不绑架交付回执。
   */
  readonly goalRounds?: GoalPumpHooks;
  /** 交付门禁端口；Node 组合根可注入，缺省按需装载 Node 实现，渲染侧不打包该实现。 */
  readonly deliveryGate?: DeliveryGateRunner;
  /**
   * 流式输出转发端口（@since v3.22，task_046；缺省不转发）。执行期每个 message 事件的
   * 文本 chunk 按到达顺序转发（characterId, chunk）。同步签名、fire-and-forget：抛错只记
   * 日志，绝不绑架任务执行回路。组合根接 hud 任务输出面板的 appendTaskOutput（实时 tail 视图）。
   */
  readonly onTaskChunk?: (characterId: string, chunk: string) => void;
  /**
   * 经验权重函数（@since v3.18，task_039；缺省 exp-config 的临时常量表）。
   * **task_040 交接点**：progression 模块接管数值时换掉这个注入件，本服务零改动。
   */
  readonly expWeight?: (source: ExpSource) => number;
  /**
   * context-source 注入件（@since v3.29，task_053；缺省不注入）。零 IO：组合根用
   * createStratixContextProvider 组装。主轮（首发与开机续接同口径）每次执行取一次快照
   * （resolveStratixContextBlock；异常吞掉不绑架任务回路）。
   */
  readonly provideContext?: StratixContextSource;
  /**
   * 项目契约上下文供给口（@since v3.3，task_170 / DESIGN-workspace §8 M0-06；缺省不注入）。
   *
   * 形状 = `ProjectContextSource`（M0-04 的 provider 三段式）：组合根用
   * `createProjectContextProvider({ load })` 组装（读 `.stratix` 的读数口在 app 侧，M0-05）。
   * 本服务**零 IO**：只调一次 provider 拿纯数据，块文本由 resolveProjectContextBlock 渲染。
   * 注入语义（与战场现状块同一注入点、**独立标签**）：
   *   - **首发**（runTask 拼装 prompt 时）注一次 ⇒ prompt 含 `<stratix-project>`；
   *   - **续发**（buildResumedTaskPrompt）不注 ⇒ 续段 prompt 不含项目块（不重注）；
   *   - provider 抛错 ⇒ 吞错降级为无块（「上下文是增强，不是依赖」，不绑架任务回路）。
   */
  readonly provideProjectContext?: ProjectContextSource;
  /**
   * 备忘录上下文供给口（@since v3.3，task_1797477892077_1 · 三层分域备忘录；缺省不注入）。
   *
   * 形状 = `MemoContextSource`（与项目契约块同款 provider 三段式）：组合根用
   * `createMemoContextProvider({ load })` 组装（读备忘录的读数口在组合根，本服务零 IO）。
   * 注入语义（与项目契约块**并列**、**独立标签**、**独立开关**）：
   *   - **首发**（runTask 拼装 prompt 时）注一次 ⇒ prompt 含 `<stratix-memo>`；
   *   - **续发**（buildResumedTaskPrompt）不注 ⇒ 续段 prompt 不含备忘录块（不重注）；
   *   - provider 抛错 ⇒ 吞错降级为无块（「上下文是增强，不是依赖」，不绑架任务回路）。
   * 可见性矩阵由渲染层裁定（memo-context-block.ts）：系统级不进块、
   * 项目级只有 audience=worker 进块、任务级进块。
   */
  readonly provideMemoContext?: MemoContextSource;
  /** 单轮执行超时的服务级默认值；任务自身 timeoutMs 优先，缺省再回落 DEFAULT_TASK_TIMEOUT_MS。 */
  readonly timeoutMs?: number;
  /**
   * 服务关停收掉在跑任务的等待上界（@since task_1797225421795_18）；缺省 SERVICE_STOP_DRAIN_TIMEOUT_MS。
   * 只是测试旋钮（限界 0–10000ms，0 = 不给收尾留预算）：生产接线用缺省 —— gateway 的
   *   强退预算是 10s，本服务的收尾预算必须小于它，不许调大。
   */
  readonly serviceStopDrainTimeoutMs?: number;
  /**
   * stop() 是否发起受控收尾（@since task_1797225421795_18；@since task_1797229384641_22 补注释）。
   *
   * ============ 两种语义的差别（这个旋钮就是这两种语义的开关）============
   * **缺省 true = 生产语义「受控关停」**：stop() 关掉本进程**真有执行现场**的轮次
   *   （abort ⇒ 杀进程树 ⇒ 远端中止 ⇒ 失败现场保存落库）；等待有界
   *   （`serviceStopDrainTimeoutMs`，缺省 8s < gateway 的 10s 强退预算）。
   *   排队中的任务与待批准的挂单**都不收** —— 它们没有进程可杀，而按既有契约本来就该
   *   活过重启（排队活靠开机 requeueOnBoot；挂单靠 task_249 的跨重启可续办）。
   *
   * **false = 测试语义「进程崩溃模拟」**：没有受控收尾 —— 在跑的轮次不 abort、失败不落库，
   *   服务直接退订、灯灭（旧的 stop() 行为，逐字不变）。
   *   什么时候用：夹具要验的是「**进程被强杀**之后的世界」—— 例如旧实例立刻哑火、
   *   挂单/在跑交给新实例兜底（task_249 的审批续段跨重启恢复那一族用例）。
   *   生产接线**不得**传 false：真关停时没有收尾，在跑的进程会变孤儿。
   */
  readonly serviceStopDrainEnabled?: boolean;
  /**
   * 阻塞提问的超时（@since SAC FIX2 · F-03）：拉取式任务停在 needs_copilot 等回答，自提问起过了这么久
   * 还没人回答 ⇒ 按失败收（question_timeout）。缺省（或给的值不是正的有限数）回落 DEFAULT_QUESTION_TIMEOUT_MS（4 小时）。
   */
  readonly questionTimeoutMs?: number;
  /** idle 超时的服务级默认值；任务自身值优先。缺省 undefined = 不启用，保持既有行为。 */
  readonly idleTimeoutMs?: number;
  /**
   * **静默思考期宽限的服务级派单参数**（ms，@since task_1798219418614_44 · R2）——
   *   首个真实输出之前的静默**不计入 idle**（模型在读源码摸底的那段）。
   *
   * 口径：缺省 = {@link DEFAULT_THINKING_GRACE_MS}（900s / 15 分钟）；给 0 / 非正数 = **不启用**
   *   （思考期不存在 ⇒ idle 计时从 spawn 时刻起算，看门狗口径与本键引入前逐字一致）。
   *   车道画像（`LaneRule.thinkingGraceMs`）优先于本值。
   *
   * 逐单覆盖（按任务点名）需要 core 的 CharacterTask 字段（写范围外）⇒
   *   本层是**服务级**派单参数（与 `preheatDegradeAllowed` 同一条既有先例）。
   */
  readonly thinkingGraceMs?: number;
  /**
   * 输出事件预算的服务级默认值（条）；任务自身值优先。缺省 undefined = 不限。
   *
   * 完整优先级链（@since task_1798366434405_50）：任务显式值（派单合同 `max_output_events`）
   *   > 车道画像（`LaneRule.maxOutputEvents`，按 character 命中）> 本值 > 不限。
   * 不配时维持现值，行为不变；预算不随 timeoutMs 自动缩放。
   */
  readonly maxOutputEvents?: number;
  /**
   * **输出预算未成形宽限窗的服务级派单参数**（ms，@since task_1798366434405_50）——
   * 预算到顶且交付未成形时不即刻击杀，给 worker 一个有限窗口落盘收尾（见 {@link DEFAULT_BUDGET_OVERFLOW_GRACE_MS}）。
   * 口径：缺省 = {@link DEFAULT_BUDGET_OVERFLOW_GRACE_MS}（60s）；给 0 / 非正数 = **不启用**
   * （未成形即刻击杀，传输层语义与本键引入前逐字一致）。
   */
  readonly budgetOverflowGraceMs?: number;
  /**
   * **车道表的宿主 / 测试注入口**（@since task_1798366434405_50）—— 车道成员判定与车道画像
   * （idle 窗口 / 冷启动宽限 / 思考期 / 输出事件预算等）的规则表。
   * 缺省 = 不注入 ⇒ 读模块常量 {@link LANE_TABLE}（既有配置面，行为不变）；
   * 注入 ⇒ 整表替换（单测用它验「按 character 命中的车道画像流进 spawn 参数」，宿主也可据此
   * 不改代码常量就配车道）。**不是第二份配置面**：形状就是 LaneRule[]，缺省仍是 LANE_TABLE。
   */
  readonly laneTable?: readonly LaneRule[];
  /**
   * **派单参数层**：车道预热失败后**允许降级放行**（@since task_1797807603173_21）。
   *
   * 口径：缺省（不设 / false）= **不放行** ⇒ 预热探针如实报败即**拒派**
   *   （任务落 failed，注明车道名与失败原因）。这是 R2 验收口径（覆盖 R1 §1 的「缺省关」提案）。
   *
   * why 是「派单参数」而不是车道画像开关：放行与否是**这一次派单的决定**，
   *   不是车道的属性 —— 车道画像描述的是端点形态（该不该预热、预热多久）。
   *
   * 逐单覆盖（按任务点名）需要 core 的 CharacterTask 字段（写范围外）⇒
   *   本层当前是**服务级**派单参数；接线见 reports/design/task_1797804683497_5.md。
   */
  readonly preheatDegradeAllowed?: boolean;
  /**
   * **dispatch-policy 配置层**：调度策略里显式允许预热失败后降级放行
   *   （@since task_1797807603173_21）。
   *
   * 口径：缺省（不接这个口）= 这一层**恒关**；读口抛错也按关处理（fail closed ——
   *   配置读不出来时宁可拒派，也不猜着放行）。
   *
   * 与 {@link preheatDegradeAllowed} 的关系：**任一层为 true 才放行**（两层都是显式意图）。
   */
  readonly preheatDegradeAllowedByPolicy?: () => boolean;
  /**
   * 硬超时兜底巡检周期（@since task_1797217288472_1 收尾）。缺省 =
   *   `TASK_TIMEOUT_REAPER_SWEEP_INTERVAL_MS`（真机 5s，行为不变）；单测注入 200ms
   *   把「到点 → settle ≤ 一个巡检周期」的断言压进 jest 预算。≤ 0 / 非有限数回落缺省
   *   （不许 0 间隔空转 —— 定时器是共享资源，perf 硬约束）。
   */
  readonly timeoutReaperSweepIntervalMs?: number;
  /**
   * 孤儿巡检周期（@since task_1798191876454_1 收尾）。缺省 =
   *   `ORPHAN_REAPER_SWEEP_INTERVAL_MS`（真机 30s，行为不变）；单测注入小周期把
   *   「回执判死 → 结算 / steer 死信计数」压进 jest 预算。≤ 0 / 非有限数回落缺省
   *   （与 timeoutReaperSweepIntervalMs 同一守卫口径：不许 0 间隔空转 —— 定时器是共享资源）。
   */
  readonly orphanReaperSweepIntervalMs?: number;
  /**
   * 孤儿结算宽限（毫秒）：回执记下死亡（error + settledAt）后至少再等这么久才判死收尾。
   *   缺省 = `ORPHAN_SETTLE_GRACE_MS`（task-engine 契约值 15min）；单测注入小宽限。
   *   0 / 正的有限数都采纳（0 = 观察到即结算，只给测试用）——负数 / 非有限数回落缺省。
   */
  readonly orphanSettleGraceMs?: number;
  /**
   * 限流熔断器参数（@since task_246；缺省 = 走默认参数）。
   *
   * 口径：熔断器**默认启用**（不改既有行为 —— 只有真的收到结构化 429 才会开闸）；
   *   参数项只用于调整冷却时长与时钟来源（单测注入可控时钟，不真睡）。
   */
  readonly rateLimitBreaker?: RateLimitBreakerOptions;
  /**
   * 限流熔断状态的持久化端口（@since task_1796755150215_15；缺省 = 不落盘、不恢复，行为逐字不变）。
   *
   * 口径：给了就并进熔断器参数（`rateLimitBreaker` / env 解析出的分组照旧），并把本服务的
   *   logger 一并交给熔断器（恢复 / 丢弃 / 落盘失败各记一行）。生产由 service 组合根接 Node 实现
   *   （<dataDir>/rate-limit-breaker.json）；渲染侧 / 单测不接 ⇒ 内存态，重启即丢（不假装已持久化）。
   */
  readonly rateLimitBreakerPersistence?: RateLimitBreakerPersistence;
  /**
   * 瞬时过载（503）退避重试的**可注入参数**（@since task_1797546021157_1；缺省 = 合同口径）。
   *
   * 口径：初始等待 2s、倍率 2、单次封顶 60s、抖动 ±20%、重试上限 5 次；
   *   所有等待计入本任务执行的超时预算（与 spawn `options.timeoutMs` 同源）。
   *
   * why 可注入：单测**不真睡**（把 `baseMs` 调小 + 注入 `sleep` 看住「等待期间任务保持 running」）；
   *   生产组合根不接 ⇒ 走合同口径（行为逐字不变）。
   */
  readonly transientOverloadRetry?: TransientOverloadRetryOptions;
  /**
   * 超时 / 取消 / transport 异常时的工作区现场保存口（可选，Node 执行环注入）。
   * completed、出队守门失败、引用解析失败不调用；实现异常不得影响原失败收尾。
   */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
  /** 可选任务级 worktree 托管器；仅 task.workspace 非空时调用。 */
  readonly workspaceLifecycle?: TaskWorkspaceLifecycle;
  /**
   * 工作树存在性探测窄口（@since task_1798251146645_4；可选 —— 缺省 = 不接）。
   *
   * 交付点验信号用：completed 收尾时把合同 deliverables 逐条对着工作树核对，缺失 ⇒
   * 留点验信号（检查点 + 日志，**不改完成判定**）。「某路径在不在工作树里」是 Node 侧
   * 事实源，与 `dispatchPolicy` / `cliEnvManifest` 同一纪律 —— 组合根在装配处自建注入，
   * 本模块不吃 node:fs（浏览器 client 依赖图纪律）。
   * 缺省不接 ⇒ 判不了 ⇒ 不写信号（零信号零开销，fail-open 不猜）。
   */
  readonly deliverableExistenceProbe?: DeliverableExistenceProbe;
  /**
   * 工作区生命周期回收端口（@since task_1797234245337_42 / mission_1797125675369_6；缺省 = 不回收）。
   *
   * why 挂在**终态转换处**而不是等阈值清扫：终态即回收是主路径（阈值清扫降为兜底，
   *   只处理生命周期回收漏网的条目）。缺省 = 不接 ⇒ 行为与今天逐字节一致。
   * 四个触发器：completed（编组收口后）/ failed（验尸与 R2 决策落地后）/ cancelled（即时）/
   *   miss（失联 ⇒ 进对账名单，对账后才回收）。
   */
  readonly workspaceReclaim?: WorkspaceLifecycleReclaimPort;
  /** 日志口；缺省静默。 */
  readonly logger?: (line: string) => void;
  /**
   * transport 异常上报口（@since v3.30，task_054；缺省不上报）。执行期 transport error
   * 事件回调（kind + 错误码；含计划续发段）。组合根接 health-monitor.recordTransportFailure
   * —— 非 aborted 的 exit 异常各记一条 unhealthy 审计。同步签名、fire-and-forget。
   */
  readonly onTransportError?: (kind: AgentKind, code: TransportErrorCode) => void;
  /**
   * 入口拦截轻提示口（@since v3.30，task_054；缺省不提示）。离线拦截（guard 的 online
   * 位裁决）时回调一次文案；服务内按角色去重（离线期间只提示一次，恢复后重置）——
   * 队列里排着 N 条任务不该炸出 N 条 toast。组合根接 toast-host（warn tone）。
   */
  readonly notify?: (text: string) => void;
  /**
   * 会话域写入面（可选，@since v3.43，task_093 / v3.2a S3）—— 任务执行（kind=task_run）
   * 与关联任务单（kind=mission_run）的会话记录。**缺省 = 不记会话**。
   *
   * 口径（方案 docs/SESSION-PLAN.md §2 接线表「task_run / mission_run」行）：
   *   - mission_run：**LITE 两事件** —— 任务收尾时建会话并立刻收尾；
   *   - task_run：**全量事件化**（@since v3.46，task_105 / v3.2b-B6）—— 任务**执行路径**埋点
   *     （task_started / step / output_tail / completed / failed），见 task-session-recorder.ts。
   *   任务执行细节（全文 / 计划 / 成果物）仍在 character_tasks 表（不搬）——
   *   会话域只回答"这单跑过没有、跑到哪一步了"。
   */
  readonly sessions?: SessionManager;
  /**
   * 同一 task 的会话事件数上限（@since v3.46，task_105 / v3.2b-B6）。
   * 缺省读 env `SX_TASK_EVENT_CAP`（默认 50，见 task-session-recorder.ts）。
   * 超限后只记 completed / failed —— 中间事件停记（事件频率必须节制）。
   */
  readonly taskEventCap?: number;
  /**
   * 自动起名服务（可选，@since v3.47，task_104 / v3.2b-B5）—— task_run 建会话后**异步**起名。
   * 缺省 = 不起名（标题就是建会话时那条规则版标题）。
   */
  readonly titles?: SessionTitleService;
  /**
   * @会话引用解析服务（可选，@since v3.49，task_107 / v3.2b-B8）—— 解析**任务指令**里的
   * `@session_<id>`，把被引用会话的近期内容拼成上下文块注入任务 prompt 的上下文头部。
   * 缺省 = 指令里的 `@session_…` **无法解析**（此时任务如实失败并给出原因）。
   */
  readonly references?: SessionReferenceService;
  /**
   * **审批续段的持久记录 store**（可选，@since task_249 / AGENT-AUTOLOOP P0-1）。
   *
   * why 是可选端口：
   *   - 注入 ⇒ 挂起的计划轮**跨重启可续办**（批准时按持久记录重建等价续段）；
   *   - 未注入 ⇒ 沿用旧的内存挂单表（进程重启即丢，批准走 TASK_MSG_RESUME_LOST 诚实失败）。
   *     **不假装已持久化** —— 没接 store 的宿主（渲染进程侧）行为逐字节不变。
   * 生产（service 进程）由组合根接 Node 实现（见 task-execution.ts）。
   */
  readonly continuationStore?: TaskContinuationStore;
  /**
   * **同步落库口**（可选，SAC A1）：拉取式任务认领提交前调用，**失败必须抛错** —— 与 `persistTask`
   * 的 fire-and-forget 语义相反（认领的回执以「磁盘上已是 running」为前提，DESIGN §9.2）。
   * 给了 ⇒ 落库成功才提交认领、才回执；抛错 ⇒ 认领不提交（任务仍是 queued）。
   * 没给 ⇒ 退回 `persistTask` 尽力落一次（可选端口范式：渲染侧 / 单测不接 ⇒ 只是少了这条保证）。
   */
  readonly persistTaskStrict?: (record: TaskPersistRecord) => void;
  /** 拉取式簿记的时钟（SAC A1；缺省 Date.now）：唤醒票有效期、软预留、候选等待时长都读它。单测注入可控时钟。 */
  readonly now?: () => number;
  /** 唤醒票 secret 的随机源（SAC A1；缺省 Web Crypto）。单测注入确定性来源。 */
  readonly wakeTicketSecret?: () => string;
  /**
   * **作用域凭据口**（可选，SAC A3 × A1 接线 · wave-a 评审 A3-1）：拉取式认领提交成功后经它签发 `st_…`
   * 作用域令牌，明文随认领回执的 `scope_token` 给出（只此一次）；worker 后续调用把它放在
   * `Authorization: Bearer` 里，中央 scope guard 据此把它限定在认领的这一个任务上。
   * 只在认领的**成功路径**上签发，与这份租约同寿；签不出来 ⇒ 这次认领按失败收尾（没有令牌的认领不开工）。
   * 没给 ⇒ 回执的 `scope_token` 恒为 null（可选端口范式：渲染侧 / 单测不接 ⇒ 行为与此前逐字一致）。
   * 续期口（SAC FIX2 · F-02）同样是可选项：给了 ⇒ 心跳续租时同步续令牌；没给 ⇒ 只续租（与此前一致）。
   */
  readonly taskClaimCredentials?: Pick<TaskClaimCredentialService, 'issueTaskClaimCredential'>
    & Partial<Pick<TaskClaimCredentialService, 'extendTaskClaimCredential'>>;
}

/**
 * 受控停止的默认原因（@since task_252）—— 调用方没给理由时用它。
 *
 * why 是一句人话而不是错误码：它会被写进任务的失败原因（= 审计痕迹），
 *   模型/人读这条任务时能一眼看出"这不是跑挂了，是被叫停的"。
 */
export const TASK_STOPPED_REASON = '任务已被受控停止';

/** 停止原因的长度上限（码点）—— 原因要进任务输出（落库 + 状态摘要），必须有界。 */
export const MAX_TASK_STOP_REASON_LEN = 200;

/**
 * 服务关停时受控收掉在跑任务的等待上界（@since task_1797225421795_18）。
 *
 * why 是 8s：`src/stratix-gateway/index.ts` 的关停预算 `SHUTDOWN_TIMEOUT_MS = 10000`，
 *   到界强退整个进程 —— 本服务的收尾若吃满 10s，gateway 的 runStep 根本等不到 stop() 返回，
 *   落库就全丢了。留 2s 余量给同一关停链上的其它步骤（持久化 flush 等）。
 */
export const SERVICE_STOP_DRAIN_TIMEOUT_MS = 8000;

/**
 * 服务关停发起停止时的原因文案（@since task_1797225421795_18）。
 *
 * why 不是 `TASK_STOPPED_REASON`：这句会进任务的失败原因（审计痕迹），
 *   要能一眼看出「不是 driver 叫停，是服务要关了」—— 失败原因以既有的
 *   「已中断：」前缀包装（failureCode 仍是 aborted），这句做 detail。
 */
export const SERVICE_STOP_STOP_REASON = '服务关停，收掉在跑任务';

/**
 * 把一个 promise 限在一个预算内（**纯工具**，关停路径专用）。
 *
 * why 不用 Promise.race 直接丢原 promise：竞速不会取消输家，我们还要靠
 *   `finally` 兜底继续收尾（杀进程树 / 保存现场 / 记「未能确认」的日志），
 *   所以超时后**原 promise 照常跑完**，只是调用方不再等它。
 */
const withBudget = <T>(work: Promise<T>, budgetMs: number): Promise<T | null> =>
  new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, budgetMs);
    void work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        // 收尾自身的异常不外抛（关停不许被单条收尾炸断）；预算照常让出。
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });

// ---- steer（mission_1796770596115_10 S2）：运行中追加指令 ----

/** 追加指令的投递结局（task_1797364262794_1）：只对 steer 续轮的投递成立。
 * - `delivered`：续轮首投（或重投）后 CLI 真接了 —— 现场出现过 message / session / done。
 * - `queued`：首投被 busy 指纹拒，进了投递等待队列（有界退避重投窗口开着）。
 * - `bounced`：重投窗口耗尽，指令退回受理表，等下一拍重投或改走 chat_send。
 * 只描述**投递层**的结局；任务相位（running / 终态）看 stratix_task_status，不混进这个词表。
 */
export type SteerDeliveryOutcome = 'delivered' | 'queued' | 'bounced';

/** 追加指令的受理结果（与 TaskStopOutcome 同一设计口径：失败面装进 code，不抛）。 */
export type TaskSteerOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      /** 受理追加指令那一刻的相位（仍是 running：当前轮正在退，续轮尚未开始）。 */
      readonly status: TaskStatus;
      /** resume = 中止当前轮后同会话续一轮；restart = 没有验到任何活写者证据，重发原合同并带追加指令；
       *  answered = 没有执行现场的阻塞提问任务：这条指令就是回答，清标记后 worker 继续原 run（不续轮）。 */
      readonly mode: 'resume' | 'restart' | 'answered';
    }
  | {
      readonly ok: false;
      /** not-found / not-running / no-active-run 同 TaskStopOutcome；already-steering：上一条追加指令还没被续轮接手；stopping：已受理停止；evaluation-active：自循环任务；invalid-instruction：指令为空或超长。 */
      readonly code:
        | 'not-found' | 'not-running' | 'no-active-run' | 'already-steering'
        | 'stopping' | 'evaluation-active' | 'invalid-instruction';
      readonly status: TaskStatus | null;
      readonly message: string;
    };

/** 审计：每受理一条追加指令记一条（组合根落 task-artifacts/<taskId>/steer.jsonl）。 */
export interface TaskSteerAuditEntry {
  readonly taskId: string;
  readonly characterId: string;
  readonly who: string;
  readonly instruction: string;
  readonly at: number;
  readonly mode: 'resume' | 'restart';
}

/** 墙钟延长的受理结果（与 TaskSteerOutcome 同一设计口径：失败面装进 code，不抛）。 */
export type TaskTimeoutExtendOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      /** 受理延长那一刻的相位（只有 running 受理 ⇒ 恒 'running'）。 */
      readonly taskStatus: TaskStatus;
      /** 延长前的绝对到期时刻（epoch ms）。 */
      readonly oldDeadlineAt: number;
      /** 延长后的绝对到期时刻（epoch ms；= old + timeoutMs）。 */
      readonly newDeadlineAt: number;
      /** 本受理加上的毫秒数（= 调用方给的 timeoutMs）。 */
      readonly addedMs: number;
      readonly at: number;
    }
  | {
      readonly ok: false;
      /** not-found：任务不存在；not-running：只有 running 受理；no-deadline：未开工或无硬超时（没有可延的期限）；
       *  invalid-input：时长 / 理由不合法。 */
      readonly code: 'not-found' | 'not-running' | 'no-deadline' | 'invalid-input';
      readonly status: TaskStatus | null;
      readonly message: string;
    };

/**
 * 墙钟延长的**审计附注**（@since task_1798219214484_41 · mission_1798176621755_6 R3）——
 *   「谁 / 何时 / 加了多少 / 第几次 / 为什么」这五问里，后三问的**结构化**载体。
 *
 * 口径：**只有活跃续期那一路填**；补授权联动那一路**不填** ⇒ 既有审计行的形状逐字不变
 *   （回归门 task-timeout-renewal / task-path-authorization-timeout-renewal 零影响）。
 */
export interface TaskTimeoutExtendAuditNote {
  /** 本次延长的**增量**（ms）—— 谁加了多少。 */
  readonly addedMs: number;
  /** 这是这条任务的**第几次**延长（1 起）—— 续期次数台账。 */
  readonly renewalCount: number;
  /**
   * 延长理由的**种类** —— 活跃续期（`active`）vs 补授权联动（`path-authorization`）。
   * 词表两类都列（口径要能回答「为什么」），但今天**只有 `active` 会被写出来**：
   * 补授权联动那一行靠**这个键缺席**来区分，好让既有行的形状一个字不动。
   */
  readonly renewalKind: 'active' | 'path-authorization';
}

/** 审计：每受理一次墙钟延长记一条（组合根落 task-artifacts/<taskId>/path-authorizations.jsonl）。 */
export interface TaskTimeoutExtendAuditEntry {
  readonly taskId: string;
  readonly characterId: string;
  readonly who: string;
  readonly at: number;
  readonly oldDeadlineAt: number;
  readonly newDeadlineAt: number;
  readonly reason: string;
  /**
   * 本次延长的**增量**（ms）—— @since task_1798219214484_41（加了多少）。
   * 可缺省 ⇒ 补授权联动那一行的形状逐字不变。
   */
  readonly addedMs?: number;
  /**
   * 这条任务的**第几次**延长（1 起）—— @since task_1798219214484_41（第几次）。
   * 可缺省 ⇒ 同上。
   */
  readonly renewalCount?: number;
  /**
   * 延长理由的**种类** —— @since task_1798219214484_41（为什么 / 理由可区分）。
   * 可缺省 ⇒ 同上；`active` = 兜底巡检的活跃续期。
   */
  readonly renewalKind?: 'active' | 'path-authorization';
}

/** abort 的原因（只进日志 / signal.reason；不进任务失败原因 —— 续轮不算失败）。 */
export const TASK_STEER_ABORT_REASON = '追加指令：中止当前轮后续一轮';
/** 追加指令长度上限（码点）；超长拒收，不静默截断。 */
export const MAX_TASK_STEER_INSTRUCTION_LEN = 8000;
/** 墙钟单次延长上限（ms，@since task_1797841281754_3）：与工具 schema maximum 同一口径。 */
export const MAX_TASK_TIMEOUT_EXTENSION_MS = 3600000;
/**
 * **活跃续期的单次续期量**（ms，@since task_1798219214484_41 · mission_1798176621755_6 R3）——
 *   墙钟到点在即、且 `idle 检测通过`（worker 近期有输出活动）时，自动续期**一次**加上的毫秒数。
 *
 * ============ why 取 60min（= {@link MAX_TASK_TIMEOUT_EXTENSION_MS}）============
 *   - **同一口径**：既有单次延长上限就是 3,600,000ms（工具 schema maximum 同值）⇒
 *     活跃续期不越那条线（护栏的第一道）。
 *   - **够一整轮**：真实长任务实测耗时 10–30 分钟（reports/weak-model/task_1797516981055_87.md §3.4），
 *     一个 60min 预算足以把「38 步活跃输出死在调试收尾」那种形态整个接住。
 *   - **不按「剩余工作量」猜**：剩余量与墙钟没有稳定关系（与补授权联动那条「下限口径」同理）⇒
 *     固定值更可预期，也更好审计。
 */
export const ACTIVE_TIMEOUT_RENEWAL_STEP_MS = MAX_TASK_TIMEOUT_EXTENSION_MS;
/**
 * **活跃续期的总次数上限**（次，@since task_1798219214484_41 · mission_1798176621755_6 R3）——
 *   一条任务最多被自动续期几次 ⇒ **额外墙钟硬上限 = 3 × 60min = 180min**（护栏的第二道）。
 *
 * why 是 3：够覆盖「长任务 + 调试返修」这一段（事故单 12-25 13:28：38 步活跃输出死在收尾返修前），
 *   又不至于让一条永远干不完的活无限续命 —— 注意真挂死的 worker **过不了 idle 检测**
 *   （没有输出活动 ⇒ 第一拍就照杀），这条上限防的是「一直有点动静、但永远收不了尾」的形态。
 */
export const MAX_ACTIVE_TIMEOUT_RENEWALS = 3;
/**
 * **活跃续期的提前量**（巡检周期的倍数，@since task_1798219214484_41 · mission_1798176621755_6 R3）——
 *   墙钟到期前多少个巡检周期开始「先看 idle」。
 *
 * why 必须 > 1 个巡检周期：runtime 的墙钟与兜底巡检**共用同一个绝对到期时刻**（B-2）⇒ 到点那一刻
 *   runtime 的 timer 立刻 terminate('timeout')，而它的续期句柄**已触发即拒收**
 *   （cli-transport/runtime.ts 的 `extendDeadlineAt`：事后回填没有意义）⇒ 到点之后才续 = 续了也救不回
 *   那个已经被杀的进程 ⇒ 续期必须**赶在到点之前**落地。4 拍 ⇒ 真机提前量 20s（4 × 5s），
 *   续期落点距到点至少还有 3 拍（15s）的余量。
 */
export const ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS = 4;
/**
 * **活跃续期的署名**（@since task_1798219214484_41）—— 审计行的「谁」字段：
 *   这条续期不是人点的、不是 driver 点的，是**兜底巡检自己**点的 ⇒ 如实署自己的名，
 *   不冒用 driver（补授权联动那一路署的是 driver / 受理方，两类行一眼分得开）。
 */
export const ACTIVE_TIMEOUT_RENEWAL_ACTOR = 'internal:timeout-reaper';
/** 延长理由长度上限（码点）；超长拒收，不静默截断（与追加指令同一策略）。 */
export const MAX_TASK_TIMEOUT_REASON_LEN = 2000;
// @since task-engine-extract-s2：以下三个（尾部上限 + resume/restart 两段续轮文案）迁入
//   @stratix-rts/task-engine（packages/task-engine/src/steer-prompt.ts，逐字迁移）—— 本文件只做再导出，
//   消费方 import 路径不变。
export {
  buildSteerRestartBlock,
  buildSteerResumePrompt,
  TASK_STEER_PARTIAL_TAIL_LEN,
} from '@stratix-rts/task-engine';

/**
 * 受控停止的结构化结果（@since task_252）。
 *
 * why 不用 `CharacterTask | null`：停止要能区分**为什么没停成**
 *   （不在跑 / 本进程没有执行现场 / 根本不存在），null 装不下这几种失败面
 *   —— 与 core 的 TaskCancelOutcome 同一设计口径。
 */
export type TaskStopOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      /** 受理停止那一刻的相位（running ⇒ 仍是 running：进程还在退，收尾尚未发生）。 */
      readonly status: TaskStatus;
      /** 受理停止前的相位（running / awaiting_approval）。 */
      readonly previousStatus: TaskStatus;
      /**
       * true = 这条任务此前已被受理过停止（幂等重入：不再二次 abort、不再二次 settle）。
       * 重复停止**不是错误** —— 它只是同一次停止的第二次观测。
       */
      readonly idempotent: boolean;
      /** 停止原因（写进任务失败原因 ⇒ 审计可见）。 */
      readonly reason: string;
    }
  | {
      readonly ok: false;
      /** not-found：任务不在状态里；not-running：没有在跑的执行（终态 / 排队）；no-active-run：状态说在跑，但本进程没有它的执行现场。 */
      readonly code: 'not-found' | 'not-running' | 'no-active-run';
      /** 被拒时的当前相位（not-found 时为 null）。 */
      readonly status: TaskStatus | null;
      /** 面向人的一句话（工具据此如实回，不编造）。 */
      readonly message: string;
    };

// ---- 拉取式任务：认领 / 心跳 / 唤醒票（SAC A1）----

/** 认领凭据的来源：票（泵签发，worker 身份来自票）或 driver 兜底（没有票时自报 worker_id）。 */
export type PullClaimIdentity = 'wake_ticket' | 'driver-fallback';

/**
 * 认领回执（MCP `stratix_task_claim` 的 data 原样透出 —— 字段名即线上的名字，不转驼峰）。
 * 同一张票重放 / 同一 worker 已有在办时回的是同一份。
 */
export interface PullClaimReceipt {
  readonly task_id: string;
  readonly identity: PullClaimIdentity;
  readonly worker_id: string;
  /** 隔离工作区（worktree 绝对路径 / 分支 / 基点提交）；任务没声明工作区合同时为 null。 */
  readonly workspace: {
    readonly path: string;
    readonly branch: string;
    readonly baseCommit: string;
  } | null;
  readonly spec: TaskSpec;
  readonly delivery: TaskDeliveryContract | null;
  readonly verification_commands: readonly string[];
  /**
   * 作用域令牌（SAC A3）：认领成功时签发的 `st_…`，明文只随这份回执给出一次；同一张票重放回的是同一枚。
   * 为 null 的两种情形：本进程没接凭据口；这条在办任务不是本进程认领的（明文不在本进程，不另签一枚）。
   * 与认领时的租约同寿 —— 过期后带它的调用一律按越界拒（不会退回全权）。
   */
  readonly scope_token: string | null;
  readonly claim_epoch: number;
  /** 租约到期时刻（ms 时间戳，core 任务域的时钟）；到期前要心跳续租，否则被标过期并递增 epoch。 */
  readonly lease_until: number;
}

/** `claim:false` 回的候选（只读视图，不带 SPEC 全文）。 */
export interface PullClaimCandidateView {
  readonly task_id: string;
  readonly title: string;
  readonly kind: string;
  readonly priority: MissionPriority;
  /** 在队列里等了多久（ms）。 */
  readonly waitingMs: number;
}

/**
 * 票面任务的去向（claim_conflict / task_not_claimable 的 details.tasks 里逐条给出）。
 * `units_pinned`（m127）：编组钉死名单拦下的认领资格拒绝（引擎侧独立通道的线上名；
 * PullCandidateExclusion 是三值穷举联合，钉死不进它 —— 派单面按穷举消费，扩值 = 破环）。
 */
export type PullHintDisposition = PullCandidateExclusion | 'claimed_by_other' | 'unavailable' | 'units_pinned';

export type PullClaimFailureCode =
  /** 票未知 / 已过期 / 已回收，或与同时给出的 worker_id 不是同一个 worker。 */
  | 'wake_ticket_invalid'
  /** 票面的任务已被别的 worker 领走或占住（DESIGN §9.5「输了不白跑」）。 */
  | 'claim_conflict'
  /** 票面的任务都领不了，且不是被人拿走（依赖未满足 / 写范围互斥 / 已不在排队）。 */
  | 'task_not_claimable'
  /** 没有可领的（不带票、或票面没有任务提示时的回答）：无候选 / 全被互斥。 */
  | 'no_claimable_task'
  /** 认领没提交：执行环没有项目根或 worktree 托管器（任务原样留在队列里）。 */
  | 'workspace_unavailable'
  /** 同步落库抛错 —— 认领没提交，任务仍是 queued。 */
  | 'persist_failed'
  /**
   * 回执唯一绑定被破坏（SAC FIX5 · R4-01）：票绑定了任务 A，认领却要回任务 B 的回执 ——
   * 回执作废：认领没提交、票不消费（worker 不受罚 —— 票是泵签的，错配多半在票侧）。
   */
  | 'wake_receipt_mismatch'
  /** 既没有票也没有 worker_id（入口层本该先拦；这里兜底）。 */
  | 'invalid_request';

/**
 * `stratix_task_claim` 一次调用的成功面：认领成功 = 回执；`claim:false`（只看候选）= 回执为 null、带候选。
 * 幂等：同一张票重复认领、或同一 worker 已有在办任务时，回的**就是那一次的结果**（内容逐字相同）——
 *   调用方不必（也没法）区分「刚领到」与「重放」：拿到的回执都能直接开工。
 */
export interface PullClaimSuccess {
  /** 认领成功 = 回执；`claim:false`（只看候选）= null。 */
  readonly receipt: PullClaimReceipt | null;
  /** `claim:false` 的候选（最多 limit 条）；认领成功时为空数组。 */
  readonly candidates: readonly PullClaimCandidateView[];
  /**
   * `claim:false` 时截断**之前**可领候选的总数（只看候选时带）：MCP 回执的 `total` / `truncated`
   * 由它来 —— 候选对每名 worker 不一样（软预留 / 互斥），工具层没法自己数，只能由裁决处给。
   */
  readonly candidateTotal?: number;
  /** 被排除的排队任务及原因（候选视图的旁注）。 */
  readonly excluded: readonly PullCandidateExcluded[];
}

/** `stratix_task_claim` 一次调用的结果（失败面装进 code，不抛）。 */
export type PullClaimOutcome =
  | ({ readonly ok: true } & PullClaimSuccess)
  | {
      readonly ok: false;
      readonly code: PullClaimFailureCode;
      readonly message: string;
      /** `no_claimable_task` 的原因：队列里没有排队的拉取式任务 / 有但全被排除（互斥 / 软预留 / 依赖）。 */
      readonly reason?: 'no_candidates' | 'all_excluded';
      /** 被排除的排队任务及原因。 */
      readonly excluded?: readonly PullCandidateExcluded[];
      /**
       * 被编组钉死名单拦下的排队任务（m127 认领回执面接线，独立于 excluded 的三值词表）：
       * taskId + 人话 detail **原样透传**（引擎侧措辞，不自造）；非空才出现在回执 details 里 ——
       * 无钉死 / 名册没给（钉死闸不启用）⇒ 无此键，回执形状逐字不变（零回归）。
       */
      readonly units_pinned?: readonly PullCandidateUnitsPinnedExcluded[];
      /** 票面任务的逐条去向（`claim_conflict` / `task_not_claimable` 时带）。 */
      readonly tasks?: readonly { readonly task_id: string; readonly reason: PullHintDisposition }[];
      /** 「输了不白跑」：此刻对这名 worker 最合适的下一条候选（没有 = null）。 */
      readonly next_candidate?: PullClaimCandidateView | null;
      /**
       * `workspace_unavailable` 专用：这次认领**已提交**（工作区在提交后备不出来 ⇒ 任务已按失败收尾）。
       * 缺省 = 认领没提交，任务仍在队列里。两种去的下一步相反，入口层据此给准确的话。
       */
      readonly claimed?: boolean;
    };

export interface PullClaimRequest {
  /** 唤醒票的 secret（泵签发时只回给 worker 的那一份）。 */
  readonly wakeTicket?: string;
  /** 没有票时的身份（入口层鉴权退回 driver 授权）；带了票时必须与票是同一个 worker。 */
  readonly workerId?: string;
  /** false = 只看候选，不认领（缺省 true）。 */
  readonly claim?: boolean;
  /** `claim:false` 最多回几条候选（1–3，缺省 1）。 */
  readonly limit?: number;
  /** 租约时长（缺省 DEFAULT_CLAIM_LEASE_MS = 15 分钟）。 */
  readonly leaseMs?: number;
}

/** 心跳（续租）的结果。 */
export type PullHeartbeatOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      readonly claim_epoch: number;
      readonly lease_until: number;
    }
  | {
      readonly ok: false;
      /** not-found：任务不在状态里；not-claimable：不是认领持有中的拉取式任务（不是 pull / 不在 running / 没有认领记录 / 租约已过期）。 */
      readonly code: 'not-found' | 'not-claimable';
      readonly message: string;
    };

// ---- 拉取式任务：显式结局 complete / fail / question 与回合收尾（SAC B04）----

/** 结局调用的 worker 身份来源（与认领同一个词表）：票 / driver 兜底。 */
export type PullTaskResultIdentity = 'wake_ticket' | 'driver-fallback';

/** 三个结局工具共用的寻址与身份（driver 兜底的授权在入口层做过，这里只认身份）。 */
export interface PullTaskResultAddress {
  readonly taskId: string;
  /** 唤醒票（与认领同一张）：带了票 ⇒ 身份来自票，且只对这张票换来的那条任务生效。票过期不影响报结局（SAC FIX2 · F-23：换过任务的票留档）。 */
  readonly wakeTicket?: string;
  /** 没有票时的身份（自报）。 */
  readonly workerId?: string;
  /** 调用方显式给的认领 epoch（MCP 入参 claim_epoch，取自认领回执）：给了就必须等于任务当前的认领 epoch（DESIGN §9.6：旧 epoch 的结局一律作废）。 */
  readonly claimEpoch?: number;
}

/**
 * 结局调用的失败面：码原样透出到 MCP —— task_not_found / task_not_held / claim_epoch_mismatch 是
 * 持有校验的三码（core/task/worker-result.ts），wake_ticket_invalid / invalid_request 是身份解析的。
 */
export interface PullTaskResultFailure {
  readonly ok: false;
  readonly code: PullTaskHoldCode | 'wake_ticket_invalid' | 'invalid_request';
  readonly message: string;
  /** task_not_held 时带：not_pull / not_running / no_claim / other_worker。 */
  readonly reason?: PullTaskNotHeldReason;
  /** 任务此刻的相位（task_not_found / 票无效时为 null）。 */
  readonly status: TaskStatus | null;
}

export interface PullCompleteRequest extends PullTaskResultAddress {
  /** 交付摘要（落成任务 output）。 */
  readonly summary: string;
  /** worker 自报的提交号（记进任务现场 pipeline.commit）。 */
  readonly commit?: string;
}

export type PullCompleteOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      readonly status: 'completed';
      /** 收尾后的阶段（恒 delivered）。 */
      readonly stage: 'delivered';
      /** 记进任务现场的提交号；没给 = null。 */
      readonly commit: string | null;
      readonly claim_epoch: number;
      readonly identity: PullTaskResultIdentity;
    }
  /**
   * 交付被 G2 复核改判（@since task_1798510930750_72 · S7 红队 G1 补线）：任务终态是 **failed**，
   * 不是 completed —— 回执如实说「交付被拒」而不是「收了」。失败原文在任务 output 里
   * （串首前缀「写范围越界：」/「交付证据不完整：」⇒ failureCode 据前缀落码）；审计文件由复核器落盘。
   */
  | {
      readonly ok: true;
      readonly task_id: string;
      readonly status: 'failed';
      /** 收尾后的阶段：交付被复核改判。 */
      readonly stage: 'rejected';
      readonly failure_code: 'write_scope_violation' | 'delivery_evidence_incomplete';
      /** 越界路径清单（判不了证据时为空）。 */
      readonly violations: readonly string[];
      /** 复核器落盘的审计路径；复核跑起来之前就抛错时为 null。 */
      readonly audit_path: string | null;
      /** 记进任务现场的提交号；没给 = null。 */
      readonly commit: string | null;
      readonly claim_epoch: number;
      readonly identity: PullTaskResultIdentity;
    }
  | PullTaskResultFailure;

export interface PullFailRequest extends PullTaskResultAddress {
  readonly reasonCode: PullTaskFailReasonCode;
  readonly detail: string;
}

export type PullFailOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      readonly status: 'failed';
      readonly reason_code: PullTaskFailReasonCode;
      readonly claim_epoch: number;
      readonly identity: PullTaskResultIdentity;
    }
  | PullTaskResultFailure;

export interface PullQuestionRequest extends PullTaskResultAddress {
  readonly question: string;
  readonly blocking: boolean;
  readonly assumption?: string;
}

export type PullQuestionOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      /** 提问不动相位：恒 running。 */
      readonly status: 'running';
      /** 阻塞 ⇒ needs_copilot；非阻塞 ⇒ 还是提问之前那个阶段。 */
      readonly stage: string;
      readonly blocking: boolean;
      readonly claim_epoch: number;
      readonly identity: PullTaskResultIdentity;
    }
  | PullTaskResultFailure;

/** 回合收尾的入参：transport 结束时由握着那一轮的执行路径调用。 */
export interface PullRoundEndRequest {
  readonly taskId: string;
  /** 这一轮的输出（只取尾部进 output）。 */
  readonly outputTail: string;
  /**
   * 这一轮起跑时的认领 epoch（认领回执的 claim_epoch；必填，SAC FIX5 · R4-03 收口 R3-02 的半边）。
   * fencing（DESIGN §9.6）：任务已被重新认领 ⇒ 这一轮是旧回合，不动它（kept / stale_round，记一笔归档轨迹）。
   * 泵的退出上报从唤醒票里召回这一 epoch（票消费时记下的 consumedEpoch）；transport 结束路径用起跑时的那个。
   */
  readonly claimEpoch: number;
}

export type PullRoundEndOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      /** 收尾后的相位（任务不存在时为 null）。 */
      readonly status: TaskStatus | null;
      /** failed = 按回合结束无结果收成 failed；kept = 不动。 */
      readonly action: 'failed' | 'kept';
      readonly reason:
        | typeof WORKER_EXITED_WITHOUT_RESULT
        | 'task_not_found'
        | 'not_pull'
        | 'already_settled'
        | 'stale_round'
        | 'question_pending';
      /** action = failed 时带：收尾后的 attempts。 */
      readonly attempts?: number;
    };

/** 拉取式回合的起跑入参（SAC FIX2 · F-05）：谁叫 worker 开工，谁调它（泵的唤醒适配器）。 */
export interface PullRoundRunRequest {
  readonly taskId: string;
  /**
   * 跑这一轮的 agent 种类（worker 的 runtime）；缺省 = 任务此刻所挂角色档案的 agentKind。
   * 待领池占位角色没绑 kind、调用方又没给 ⇒ 起不了回合（no_runtime）。
   */
  readonly agentKind?: AgentKind;
  /**
   * 这一轮起跑时的认领 epoch（认领回执的 claim_epoch）；缺省 = 任务当前认领记录的 epoch。
   * 回合结束时原样交给 endPullTaskRound 做 fencing：回合跑到一半任务被重新认领 ⇒ 这一轮的结束不动它。
   */
  readonly claimEpoch?: number;
}

/** 回合起不了时的拒绝码。 */
export type PullRoundRunRefusal =
  | 'task_not_found'
  | 'not_claimed'
  | 'stale_round'
  | 'round_in_flight'
  | 'no_runtime';

export type PullRoundRunOutcome =
  | {
      readonly ok: true;
      readonly task_id: string;
      /** transport 结束那一刻 endPullTaskRound 的裁决（failed = 回合结束无结果；kept = 已有显式结局 / 提问挂起 / 旧回合）。 */
      readonly round: PullRoundEndOutcome;
    }
  | {
      readonly ok: false;
      readonly code: PullRoundRunRefusal;
      readonly message: string;
    };

/** 租约扫描间隔：到期处理最多晚一趟（认领 / 心跳入口还会顺带扫一遍）。 */
export const PULL_LEASE_SWEEP_INTERVAL_MS = 60_000;

/**
 * 硬超时到点结算的**兜底巡检间隔**（@since task_1797213020364_51）。
 *
 * why 需要兜底：任务的超时终止链（runtime 定时器 → abort → 杀树 → error 事件 → settle）
 *   每一环都有界，但**环与环的衔接**没有总账 —— 真机事故（task_1797213020364_51 / R1）：
 *   3600s 任务 08:15:10 到点，08:29 才 settle，迟到 ~14 分钟。逐环节算上界（杀升级 2s +
 *   排干顺延 + 远端 stop 8s + 诊断 2s）凑不出 14 分钟 ⇒ 迟到发生在「事件迟迟不被消费 /
 *   收尾链某段被拖住」这类无总账的缝隙里。
 *
 * 口径：**不另立收尾路径** —— 巡检只发现「deadline 已过、仍 running、本进程确有执行现场」
 *   的任务，然后交给**既有停止链**（abort ⇒ runtime 杀树 ⇒ error 事件 ⇒ failTaskWithRescue
 *   ⇒ task.failed 事件 ⇒ settle）。终态码、失败文案、落库与回流全部走老路；状态机零改动。
 *
 * why 5s：R1 的迟到量级是分钟 ⇒ 巡检周期必须远小于它才有意义；又不能太密（空转成本）。
 *   语义上界 = 「到点后至多一个巡检周期内补发停止」—— 5s 是显式选定的账，不是恰好值。
 */
export const TASK_TIMEOUT_REAPER_SWEEP_INTERVAL_MS = 5_000;

/**
 * 兜底巡检周期的**运行时解析**（@since task_1797217288472_1 收尾）：deps 注入值必须
 *   是正的有限数才采纳（单测注入小周期把延迟上界压进 jest 预算），否则回落缺省 5s。
 *   缺一个守卫的话，0 / 负数会让 `setInterval` 变成 0ms 空转定时器（CPU 发烧）。
 */
const resolveTimeoutReaperSweepIntervalMs = (asked: number | undefined): number =>
  asked !== undefined && Number.isFinite(asked) && asked > 0
    ? asked
    : TASK_TIMEOUT_REAPER_SWEEP_INTERVAL_MS;

/**
 * 孤儿巡检周期（@since task_1798191876454_1）：缺省 30s。这条巡检**不随执行现场起停**
 *   （与硬超时兜底巡检相反）—— 它看管的恰恰是「现场已经没了」的 running（回执判死），
 *   没有现场信号可供起停 ⇒ 常挂 + 空转廉价（每拍 O(tasks) 内存扫描，不碰库）。
 */
export const ORPHAN_REAPER_SWEEP_INTERVAL_MS = 30_000;

/**
 * steer 死信台账硬顶（@since task_1798191876454_1）：孤儿任务的按拍计数条目上限。
 *   与 {@link MAX_TASK_RUN_RECEIPTS} 同一 idiom —— 超顶淘汰最老（Map 迭代序 = 插入序），
 *   表不无限涨（perf 红线）。真实世界里孤儿极少、3 拍即死信出账，几乎不可能触顶。
 */
export const MAX_ORPHAN_STEER_ATTEMPTS_LEDGER = 200;

/**
 * steer 死信的连拍阈值：受理表里的指令在孤儿现场连读这么多个巡检拍仍无法重投 ⇒ 死信
 *   （删除受理 + 会话留痕 + 日志）。按拍计数而不是按墙钟 —— 与「巡检周期」解耦，注入
 *   多小的周期都保持「3 次机会」的语义不变。
 */
export const ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS = 3;

/** 孤儿巡检周期的**运行时解析**（与 resolveTimeoutReaperSweepIntervalMs 同一口径）。 */
const resolveOrphanReaperSweepIntervalMs = (asked: number | undefined): number =>
  asked !== undefined && Number.isFinite(asked) && asked > 0
    ? asked
    : ORPHAN_REAPER_SWEEP_INTERVAL_MS;

/**
 * 兜底收尸的 abort 原因（进会话审计；不冒充用户停止 —— 不写停止受理表）。
 *
 * why 定义搬到了传输层（@since task_1797517762540_100 · B-2）：这个字面量有**两个消费面**——
 *   派单侧（本文件的兜底巡检用它 abort）与传输侧（runtime 的 onAbort 读 `signal.reason` 认出
 *   「这是超时收尸，不是人为取消」）。传输层是本文件的**下游** ⇒ 让下游定义、上游引用，
 *   不产生「上游 import 下游」的环。导出路径逐字不变（`from './task-service'` 仍能拿到）。
 */
export { TASK_TIMEOUT_REAP_REASON } from './cli-transport/timeout-reason';
/**
 * 作用域令牌比租约多活的余量（SAC FIX2 · F-02「令牌与租约同寿」）：令牌有效期 ≥ 当前租约 + 这段余量 ——
 * 租约到点前后有一点时钟 / 调用延迟时，worker 报结局的那一次调用不会先被 scope guard 以「令牌过期」挡掉。
 */
export const PULL_SCOPE_TOKEN_LEASE_GRACE_MS = 5 * 60_000;

/** TeamPlan 执行单复用 idempotencyKey 标记 evaluation lane；普通执行环只建档，不跑 implementer。 */
export const TEAM_PLAN_EVALUATION_TASK_PREFIX = 'team-plan-evaluation:';

/**
 * 开机重新入队（`requeueOnBoot`，@since task_1796767995938_7）的日志行最多列多少个任务 id
 * （其余只报总数 —— 日志行要有界，任务可以上百条）。
 */
const REQUEUE_ON_BOOT_LOG_MAX_IDS = 20;

/**
 * 死因回放的结果面（@since task_1797343931564_13 · R7）—— `deathSourceReplay(taskId)` 的返回。
 *
 * 口径：
 *   - `events`：该 task_run 会话里全部「死亡来源链」step 事件（seq 正序，载荷原样）——
 *     一单可以死不止一次（重试 / steer 续轮），每次死亡一条，**回放按序全给**；
 *   - `chain`：末条链的 detail 原文（≤ 200 码点的一行 JSON，形状见 runtime 的
 *     `formatDeathSourceChain`）—— R7 起带 `cat`（四类死因收口）/ `at` / `lo` 三件；
 *     一条链都没有 ⇒ null（**不编造**）。
 */
export interface TaskDeathSourceReplay {
  readonly events: readonly SessionEventView[];
  readonly chain: string | null;
}

/**
 * 从会话事件流里捞「死亡来源链」step（@since task_1797343931564_13 · R7）。
 * why 抽函数：判定面（type==='step' && payload.label===DEATH_SOURCE_CHAIN_LABEL）只有一份
 *   —— 埋点侧（recorder.step(taskId, DEATH_SOURCE_CHAIN_LABEL, …)）与回放侧共用同一个词表，
 *   标签漂移会在编译期炸出来（两处 import 同一个常量）。
 */
const readDeathChainEvents = (
  readSessionEvents: SessionEventReadPort['readSessionEvents'],
  sessionId: string
): SessionEventView[] =>
  readSessionEvents(sessionId, { limit: Number.MAX_SAFE_INTEGER }).filter((event) => {
    if (event.type !== 'step') return false;
    const payload = event.payload as { readonly label?: unknown } | null;
    return payload !== null && typeof payload === 'object' && payload.label === DEATH_SOURCE_CHAIN_LABEL;
  });

export interface TaskService {
  /** 为 TeamPlan 的真实 CharacterTask 准备并保留同一隔离租约；不迁移相位、不启动普通 implementer。 */
  prepareEvaluationWorkspace(taskId: string): Promise<TaskWorkspaceLease>;
  /** evaluation.start 前经 core 开工，并复用 task_run 记录工作区与执行开始步骤。 */
  startEvaluationTask(taskId: string): Promise<TaskWorkspaceLease>;
  /** TeamPlan evaluation 唯一终态口；G2、租约、落库与结果回流均复用普通任务路径。 */
  settleEvaluationTask(
    taskId: string,
    outcome: 'completed' | 'failed',
    output: string,
  ): Promise<CharacterTask | null>;
  /**
   * 接上总线（订阅 task.* 生命周期事件）。必须在 runtime.start 之后调：core/task 的
   * assignTask 在命令处理里同步发 task.queued，晚订阅只会漏掉启动前的派发（无害）。
   * 返回 stop；重复 start 是 no-op。
   */
  start(): () => void;
  /**
   * 对账把一条 running 行转 queued 后，直接将该行交给本执行环。
   * 大厅态尚未水合任务时先收编进 WorldState；start 前只排队，start 后走既有 FIFO 出队。
   * 非 queued、拉取式、评估单、重复入队或世界态容量已满时不交还。
   */
  requeueTask(task: CharacterTask): { readonly requeuedTaskIds: readonly string[] };
  /**
   * **开机把合法 queued 任务重新交给任务泵**（@since task_1796767995938_7）—— 等价于重放 task.queued。
   *
   * why 需要：`start()` 只做订阅与挂单水合，**不扫 store 里已有的 queued 任务**；内存队列是闭包里的
   *   `queues`，随进程消失。服务重启后库里 / 世界态里仍是 queued 的任务再也没有 task.queued 事件
   *   ⇒ 没有任何执行环认领 ⇒ 永久停在 queued（与 task_243 修掉的「running 行永远 running」
   *   同族，只是相位不同）。
   *
   * 口径（先看，再问：只交还，不放宽状态机）：
   *   - 只取 `status === 'queued'`；跳过幂等键以 TEAM_PLAN_EVALUATION_TASK_PREFIX 起头的评估任务
   *     （与总线 `case 'task.queued'` 同一例外 —— 评估是另一条车道）；
   *     也跳过拉取式任务（SAC A1：`source = pull` 的「queued」是在池里等认领，不归旧泵）；
   *   - 按 createdAt 升序、同刻按 id 字典序；逐条走**既有** enqueue（不另写一套入队）；
   *   - **幂等**：该角色内存队列里已有同一 id 的不再入 ⇒ 重复调用返回空数组、不重复执行；
   *   - `tasks` 缺省（老快照 / 裁剪态）⇒ 空数组；
   *   - 纯内存、零 IO：只读 WorldState、只动内存队列；不改相位（queued → running 走既有 startTask）、
   *     不落库；出队守门照旧由 pump 裁决 ⇒ 角色不在档 / agent 未检出的任务直达 failed（带原因，
   *     不假装成功）；
   *   - 必须在 `start()` **之后**调（先订阅总线，相位事件才有落库 / 回流）；
   *   - 日志经 deps.logger 打**一行**（0 条不打；id 超过 20 个只列前 20 个再加「等 N 条」），
   *     只出现任务 id，不出现提示词。
   *
   * 宿主接线（@since 同上）：
   *   - service 拓扑（`StratixService`）：`taskService.start()` 之后紧接着调一次；进副本装载
   *     （世界态恢复）后由 `project.changed` 再调一次（方法幂等）—— service 开机是**大厅态**，
   *     任务不进内存态，库里的 queued 行要到 `project.enter` 才被装载进 store；
   *   - Electron 拓扑（`src/app/main/main-entry.ts`）**本单未接**：渲染侧留在 store 里的 queued 任务
   *     仍停在 queued（已知限制，不在本单写范围内）。
   *
   * @returns 本次调用重新入队的任务 id（按入队次序）。
   */
  requeueOnBoot(): { readonly requeuedTaskIds: readonly string[] };
  /**
   * 某角色是否有一轮任务在跑（观察口：测试 / 调试）。
   *
   * @since task_249：这也是**按需水合的入口之一** —— 批准挂单恢复后角色仍被占位，
   *   所以这里读到的 busy 包含"审批门占位"（与重启前的口径一致）。
   */
  isBusy(characterId: string): boolean;
  /** 某角色的待执行队列长度（观察口：038 的队列可见性读 WorldState，这里仅供测试）。 */
  queueLength(characterId: string): number;
  /**
   * Atlas 归属移动专用：暂停后续出队；若正在执行则 abort 并等待 task_163 现场保存完成。
   * 返回的 release 必须在归属事务结束（成功或失败）后调用，期间新任务只排队、不派发。
   */
  stopForAssignmentMove(characterId: string): Promise<TaskAssignmentMoveStop>;
  /**
   * **受控停止一条在跑 / 待批准的角色任务**（@since task_252）—— 外部 driver 的唯一合法
   * 停止入口（权威实现；MCP 的 `stratix_task_cancel` 只是它的调用方）。
   *
   * 语义：
   *   - running ⇒ abort 那一轮的 AbortController ⇒ transport 杀整棵进程树 ⇒ 流以
   *     error{aborted} 收尾 ⇒ **既有**失败收尾（现场保存 / worktree settle / 落库 / 回流）
   *     ⇒ 终态 failed（既有六态之一，不新增状态）；角色占位释放、同角色队列继续下一条；
   *   - awaiting_approval ⇒ 没有 CLI 在跑 ⇒ **既有**失败收尾（释放审批占位、消费续段记录、
   *     worktree 现场保存一次）；
   *   - 重复停止 ⇒ 幂等（回「已受理过」，不二次 abort、不二次 settle）；
   *   - 排队 / 终态 ⇒ 拒（排队取消走 core 的 task.cancel 命令，不走这里）。
   *
   * @param taskId 要停的任务 id。
   * @param reason 停止原因（人话；写进失败原因 ⇒ 审计可见；超长按上限截断）。
   */
  stopTask(taskId: string, reason: string): Promise<TaskStopOutcome>;
  /**
   * **执行体在场的只读探针**（@since task_1797792082052_2 · mission_103 SPEC P1）——
   * 「这条任务此刻还有没有在跑的 worker 进程」。
   *
   * why 需要它（事故 2026-12-21 02:2x，task_1797783332028_44）：worker 进程死亡后任务永 running，
   *   而 `stratix_task_cancel` 只能「停」有执行现场的任务 ⇒ 报 `task_not_cancellable`
   *   「本进程没有执行现场」；`stratix_mission_cancel` 又因挂载任务没收尾被拒 ⇒ 两条入口互相堵死。
   *   要给孤儿任务一个受控出口，就得先有一个**只读**的「现场在不在」的事实面 ——
   *   `stopTask` 的 `no-active-run` 结局也是这个事实，但它是**终态且带副作用**的
   *   （真停一次就 abort 了一轮），不能当探针反复用（编组级联要逐条问）。
   *
   * 口径（**权威事实只有这一份**，判据的合成在 @stratix-rts/task-engine 的 orphan-execution.ts）：
   *   - 任务不存在 / 不是 `running` ⇒ `unknown`（不适用）；
   *   - 带跨重启续接标记（`restartResume`）⇒ `unknown`（既有续接通道能把它接回去 ——
   *     本进程没现场 ≠ 执行体没了，判死会毁掉续接这条路）；
   *   - 拉取式认领的任务 ⇒ 看**认领租约**：租约活着 ⇒ `alive`（外部 worker 名下有活儿），
   *     租约过期 ⇒ `gone`（worker 心跳断了），没认领 ⇒ `unknown`；
   *   - 派单式任务 ⇒ 本进程是唯一能执行它的地方：`activeRuns` 挂着它 ⇒ `alive`，否则 ⇒ `gone`。
   *
   * 契约：纯读（不改状态、不发事件、不杀进程）；`unknown` 绝不等于「死了」。
   */
  taskExecutionSite?(taskId: string): ExecutionSiteState;
  /**
   * **工作区活动事实读口**（@since task_1798415958456_27 · R2 返修 · 需求①）——
   *   「这条运行中任务此刻的工作区在哪、主进程 pid 是多少」。
   *
   * 口径：纯读（不改状态、不发事件、不杀进程）；契约面在
   *   `cli-transport/workspace-activity-contract.ts`（零 import ⇒ 客户端静态图干净）；
   *   任务不在 / 不是 running / 本进程没有执行现场 / 无 dataDir ⇒ null（判不了就是判不了）；
   *   pid 可能缺席（还没观测到 ⇒ null）—— 缺席就是缺席，不编造。
   */
  taskWorkspaceActivityFacts?(taskId: string): TaskWorkspaceActivityFacts | null;
  /**
   * **判死后停执行体**（@since task_1798415958456_27 · R2 返修 · 需求②）——
   *   受理一次中止（abort ⇒ transport 杀整棵进程树），并把主进程 pid 交回给调用方，
   *   由调用方按 proc 事实确认进程「真的退出」。
   *
   * why 不走 `stopTask`：判死收尾的时序是先落 idle_timeout 终态、后停进程 ——
   *   那时任务已终态，`stopTask` 会走幂等 / not-running 分支返回，进程根本没被杀。
   *   本端口只动执行现场的 AbortController：不落终态、不改失败分类码、不记 stopRequest
   *   —— abort 后的收尾由既有失败链接管（对已终态任务 `manager.failTask` 返回 null，
   *   历史不改写；`settleTaskWorkspace` 照常按最终工作区落 WIP）。
   *
   * 口径：只对「本进程确有执行现场」的任务受理（没有现场 ⇒ 如实回 `ok:false`，不假装停了）。
   */
  terminateExecutionAfterVerdict?(taskId: string, reason: string): Promise<TaskExecutionAbortOutcome>;
  /**
   * **等判死后的进程真正退出**（@since task_1798415958456_27 · R2 返修 · 需求②）——
   *   按主进程 pid 轮询 `/proc`（proc 事实，不靠状态机臆断），等它退出或到预算。
   *   到界仍活着 ⇒ 回执 `exited:false` + 「宣判后仍有写入」措辞（留痕用，不伪造已停）。
   */
  waitForProcessExitAfterVerdict?(
    taskId: string,
    options?: { readonly timeoutMs?: number; readonly pollIntervalMs?: number }
  ): Promise<TaskExecutionVerdictOutcome>;
  /**
   * **run 回执读口**（@since task_1797896411455_20 · Agent 兼容 S4）——
   *   该任务**当前这一轮**的受理事实：runId + 受理 / 完成两态 + 观测到的 seq 跨度。
   *
   * 口径：`accepted` = **已受理**（进程已拉起、本轮在跑 —— **≠ 完成**）/ `done` = 已完成 /
   *   `error` = 出错收尾；没跑过 run（还没派发 / 派发被熔断器拒了）⇒ null（如实说「没有」）。
   * 缺省 = 不接（宿主没这个读口时，调用方如实回「没有回执」）。
   */
  runReceipt?(taskId: string): TaskRunReceipt | null;
  /**
   * **按幂等派单键查原 run**（@since task_1797896411455_20 · S4）——
   *   AGENT-COMPAT §7.6「受理结果未知时查原 request/run，不能新建一单碰运气」的进程内落点。
   *
   * 口径：命中该幂等键**首次派发**的那一轮（`firstRunId`）⇒ 回执里同时带着
   *   `firstRunId`（原 run）与 `runId`（当前轮）；没这个幂等键 ⇒ null。
   * 跨重启的落点见 DAO 的 `loadRunReceiptByIdempotencyKey`（同口径）。
   */
  runReceiptByIdempotencyKey?(idempotencyKey: string): TaskRunReceipt | null;
  /**
   * **模型事实读口**（@since task_1797910368377_15）——
   *   该任务**当前**的模型事实：名义模型（请求的）+ 实跑模型（usage 回执自报的）+ 切换痕迹。
   *
   * 口径：读不到（没派发过 / 没回执 / 宿主没这个读口）⇒ null（**如实说「没有」**，
   *   绝不拿请求的模型冒充实跑）。这是「面板同源」的**唯一事实源**（进程内即时读口；
   *   跨重启的那份见持久层的 `task_model_facts` 表）。
   */
  modelFact?(taskId: string): TaskModelFact | null;
  /**
   * **面板读数投影读口**（@since task_1797910368377_15）——
   *   把模型事实投影成面板显示用的读数（名义 / 实跑 / 有没有换过 / 一行文案）。
   *
   * why 单独给一个口：面板**只准**用这个投影渲染（口径单源）——
   *   面板自己拼字段就会出现「Usage 面板一个模型、Messages 面板另一个模型」的互斥
   *   （codex#69875 的现场）。面板**不许**自持第二份模型状态。
   */
  modelFactView?(taskId: string): TaskModelFactView | null;
  /**
   * 运行中追加一条指令（steer，mission_1796770596115_10 S2）：中止当前轮，有会话 id 就同会话续一轮，
   * 没有就重发原合同并带上追加指令；状态全程保持 running。只认 running 且本进程有执行现场的任务。
   *
   * 跨副本（@since task_1798725039410_7）：给了 `instanceId` ⇒ 按**那一本副本**取那条任务
   *   （不切副本、不改界面当前站的那本）；不传 ⇒ 旧口径（live store）。
   */
  steerTask(
    taskId: string,
    instruction: string,
    by: string,
    instanceId?: ProjectInstanceId,
  ): Promise<TaskSteerOutcome>;
  /**
   * 运行中延长合同墙钟（steer 延时模式，@since task_1797841281754_3）：把任务的有效硬超时
   * 从当前期限起再加 `timeoutMs`（**只延不缩**——收的是增量，合同期限只会更晚），全程保持 running。
   * 只认 running 且本进程算得出绝对到期时刻的任务；受理即落一条审计（走
   * {@link TaskServiceDeps.onTaskTimeoutExtend}）并给在飞轮次的墙钟重排同一到期时刻。
   */
  extendTaskTimeout(
    taskId: string,
    timeoutMs: number,
    reason: string,
    by: string,
    auditNote?: TaskTimeoutExtendAuditNote,
    instanceId?: ProjectInstanceId,
  ): Promise<TaskTimeoutExtendOutcome>;
  /**
   * 补授权受理联动墙钟续期（@since task_1798167182871_1 · mission_1798081877280_37 R1）：
   * 按「剩余工作量」给运行中的任务续期墙钟 —— 续期量 = max(既有 timeout-ms, 已开工墙钟消耗)
   * （下限口径：受理那一刻起至少还有一个完整合同预算），夹紧到单次延长上限。
   * 内部走 {@link TaskService.extendTaskTimeout}（同一份墙钟语义 + 同一拍绝对到期时刻，
   * **不另起计时器**）；失败面装进 code，不抛（不阻断授权受理本身）。
   */
  renewTaskTimeoutAfterPathAuthorization(
    taskId: string,
    reason: string,
    by: string
  ): Promise<TaskTimeoutRenewalOutcome>;
  /**
   * steer 投递结局读口（task_1797364262794_1）—— 消费最近一次受理追加指令的**投递层**结局
   * （**非阻塞快照**，立即回、不挂起；`queued` 是投递中间态，最终以 delivered / bounced 为准）：
   * `delivered`（CLI 真接了）/ `queued`（busy 被拒、进有界重投等待队列）/ `bounced`
   * （重投窗口耗尽、指令退回受理表）。null = **无结局可报**：没受理过 / 受理了但还没走到
   * 投递裁决 / 结局刚被上一次读走（读即消费，一次只报一次）/ 问晚了（终态已清）。只描述投递层，
   * 任务相位看 WorldState / stratix_task_status；宿主没接这个读口时工具回执如实带 null。
   */
  steerDeliveryOutcome(taskId: string): Promise<SteerDeliveryOutcome | null>;
  /**
   * **限流熔断的只读快照**（@since task_264）—— 读口（HTTP / 调试）唯一的数据面。
   *
   * 口径：
   *   - **只投影，不另存**：分组是**配置**（回显），通道是**既有熔断器**的投影，
   *     `now` 是读这一刻的时刻 ⇒ 读口看到的永远是熔断器的真实状态；
   *   - **没有通道 = `[]`**：没建过的通道不编（宁可空着，也不假装有一条通的）。
   */
  rateLimitSnapshot(): TaskRateLimitSnapshot;
  /**
   * **提前探**某条通道（@since mission_1797720454678_8）—— 把下一次心跳提到此刻。
   *
   * why 需要：心跳节奏是缺省档（15 / 30 分钟），但**有派单需求**时不该等那么久。
   *
   * @param kind 目标 agent kind（落到分组时按整组处理）。
   * @returns 有没有真的提前（通道健康 / 没有排期 / 已在地板之内 ⇒ false）。
   */
  requestChannelHeartbeat(kind: AgentKind): boolean;
  /**
   * **调整某条通道的心跳间隔**（@since mission_1797720454678_8）—— 副驾 / 运维的旋钮。
   *
   * @param intervalMs 新间隔（ms）；null = 撤掉覆盖（回到缺省档）。
   * @returns 有没有生效（通道压根没建过 ⇒ false）。
   */
  setChannelHeartbeatInterval(kind: AgentKind, intervalMs: number | null): boolean;
  /**
   * **复位某条通道的观察态**（@since mission_1797720454678_8）—— **逃生舱**。
   *
   * 口径：把这条通道的观察态拉回**健康**（撤「疑似永久不可用」标注、清心跳排期、
   *   清退避计数）—— 前提是**人**确认了通道其实可用（例如刚换了凭据）。
   *
   * why 需要：观察态是**结论**，结论可能过期（凭据换了、额度补了）。
   *   没有逃生舱 ⇒ 一次误判就把这条通道永久停用（心跳虽在探，但探不出好结果）。
   *   这是**唯一**的人工写入口，其余状态变化一律来自上游证据。
   */
  resetChannelObservation(kind: AgentKind): boolean;

  /**
   * **按 taskId 回放死因**（@since task_1797343931564_13 · R7）—— 死亡来源链的只读取证口。
   *
   * 口径：
   *   - 从世界态的 `sessions` 里找 `refId === taskId && kind === 'task_run'` 的会话
   *     （refId 的语义就是「task_run → taskId」，core 的 SessionRecord 契约）；
   *   - 经 `deps.sessionEventReader` 读事件流 → 过滤「死亡来源链」step（标签单一来源）；
   *   - `events` 按序全给（一单可死多次），`chain` 取末条 detail（没有 ⇒ null，不编造）；
   *   - **读口缺席 / 会话不在 / 没有链 step** ⇒ 空结果（events: [], chain: null）——
   *     「没有留证」与「留证为空」是同一句话，不区分、不编造。
   *
   * why 不走 `deps.sessions`（写面）：回放是只读动作，宿主不该为了读塞一份会话写入面；
   *   组合根传 `sessionEventLog.read.readSessionEvents`（与 @会话引用同一份读口）。
   */
  deathSourceReplay(taskId: string): TaskDeathSourceReplay;

  /**
   * **拉取式任务的认领入口**（SAC A1，DESIGN §9.2）—— `stratix_task_claim` 的权威实现。
   *
   * `claim:true` 一步完成：校验票 → 重读任务 → 重算候选与互斥 → 写 claim → 同步落库 → 才回执。
   * 进门到 `manager.claimTask` 提交之间**没有任何 await**（单写者，赢家由引擎裁定）；提交之后
   * 只有赢家会 await worktree 托管器的 prepare。
   *
   * 身份：带票 ⇒ worker 身份来自票（回执 identity = wake_ticket）；没有票 ⇒ 用 `workerId`
   * （回执 identity = driver-fallback；鉴权在入口层退回 driver 授权，本服务不重复判）。
   *
   * 幂等：同一张票重复认领回同一结果（回执按票缓存到票过期）；同一 worker 已有在办的拉取式任务
   * 时直接回那条（票不消费）。认领失败（冲突 / 无可领 / 落库失败）不消费票。
   *
   * 失败面装进 `code`，不抛。
   */
  claimPullTask(request: PullClaimRequest): Promise<PullClaimOutcome>;
  /**
   * **自造任务提案**（@since task_1797240350850_1）—— 受控通道的提案口。
   *
   * 门槛（判据只有一份，在 @stratix-rts/task-engine 的 self-authored-task.ts）：
   *   无 `parentGoalId` ⇒ 直接拒（自造任务必须长在别人目标上）；缺理由 / 证据 ⇒ 拒；
   *   创建者自审自批 ⇒ 拒（提案口与确认口两处都拒）。
   * 过了门槛 ⇒ 进副驾待确认队列（**未确认不执行** —— 认领口查 `canRun`）。
   */
  proposeSelfAuthoredTask(input: SelfAuthoredTaskProposalInput): SelfAuthoredTaskProposalOutcome;
  /** 副驾确认一条自造任务提案（创建者自批被拒）。确认后它才可被执行。 */
  confirmSelfAuthoredTask(
    id: string,
    reviewerId: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /** 副驾驳回一条自造任务提案。 */
  rejectSelfAuthoredTask(
    id: string,
    reviewerId: string,
    reason?: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /**
   * 把自造任务提案绑到一条真实任务上（提案落成任务时调）—— 绑定后未确认就不执行。
   */
  bindSelfAuthoredTask(
    id: string,
    taskId: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /** 自造任务待确认队列（副驾可见）。 */
  listPendingSelfAuthoredTasks(): readonly SelfAuthoredTaskRecord[];
  /**
   * **认领锁的只读快照 + 审计**（@since task_1797240350850_1）—— 认领 / 收回都进审计。
   */
  claimLockSnapshot(limit?: number): {
    readonly locks: readonly TaskClaimLock[];
    readonly audit: readonly TaskClaimLockAuditEntry[];
  };
  /**
   * **副驾收回一把认领锁**（@since task_1797240350850_1）—— 否决式收回：不管会话，直接收走并记审计。
   *
   * 边界：只收**锁**；任务相位仍走既有取消口（`stratix_task_cancel`）—— 本方法不越权改相位。
   */
  revokePullTaskClaim(
    taskId: string,
    reviewerId: string,
    reason?: string,
  ): { readonly ok: boolean; readonly message: string };
  /**
   * 心跳续租（SAC A1）—— `stratix_task_heartbeat` 的权威实现。只认「认领持有中」的拉取式任务
   * （running 且认领记录未过期）；续租后的快照落库是 fire-and-forget（重启后 running 行本来就按
   * 孤儿对账落 failed，租约不需要同步落盘）。
   */
  heartbeatPullTask(taskId: string, leaseMs?: number): PullHeartbeatOutcome;
  /**
   * 显式交付（SAC B04，stratix_task_complete）：只对调用方持有的在办 pull 任务生效。
   * 任务收尾成 completed、output = summary、pipeline.stage = delivered、提交号记进 pipeline.commit。
   *
   * @since task_1798510930750_72（S7 红队 G1 补线）：有托管工作区租约时，**交付复核（lease.reviewDelivery）
   * 先于终态** —— 复核判写范围越界 ⇒ 任务改判 failed（failureCode = write_scope_violation，审计落盘），
   * 回执是 `status:'failed' / stage:'rejected'` 变体；复核绿 ⇒ 行为不变。
   * why 是 Promise：复核真跑合同验收命令（异步 IO），而状态机拒 completed → failed（终态铁律）
   *   ⇒ 只能在终态之前等它。调用方（MCP handler）必须 await；同一任务在途的重复调用并入同一份回执。
   */
  completePullTask(request: PullCompleteRequest): Promise<PullCompleteOutcome>;
  /**
   * 显式失败（SAC B04，stratix_task_fail）：收尾成 failed，output 与 pipeline.lastError 同步成
   * 「原因码：说明」。
   */
  failPullTask(request: PullFailRequest): PullFailOutcome;
  /**
   * 提问（SAC B04，stratix_task_question）：记一条 task.question_asked，相位不动。
   * 阻塞的 ⇒ pipeline.stage = needs_copilot（进「需要你」）；非阻塞的只记事件。
   */
  askPullTaskQuestion(request: PullQuestionRequest): PullQuestionOutcome;
  /**
   * 回合结束不算交付（SAC B04）：pull 任务的一轮 transport 结束时调用。任务还在 running、没有显式
   * complete / fail、也没有挂起的阻塞提问 ⇒ 收尾成 failed（worker_exited_without_result），attempts + 1。
   * push 任务与本方法无关（裁决里判 not_pull，不动）。
   */
  endPullTaskRound(request: PullRoundEndRequest): PullRoundEndOutcome;
  /**
   * 发起一条拉取式任务的回合（SAC FIX2 · F-05）：给认领持有中的 pull 任务跑一轮 worker transport。
   * transport 一结束（done / error / 流结束 / 抛错，四条路都算）就调 endPullTaskRound ——
   * 回合结束不算交付：没有显式 complete / fail ⇒ failed + worker_exited_without_result。
   * 同一条任务在本进程至多一轮在途；回合结束即清（不留句柄、不起定时器）。
   */
  runPullTaskRound(request: PullRoundRunRequest): Promise<PullRoundRunOutcome>;
  /**
   * 签发一张唤醒票（SAC A1；泵在后续切片调用）。纯内存票台：进程重启即清空，在途票作废。
   * 票面第一条任务提示是首选 —— 签发起 90 秒内别的 worker 不能领它（软预留）。
   * `bindTaskId`（SAC FIX5 · R4-01）：票绑定首选任务，认领入口按它校验回执（回执唯一绑定）。
   */
  issueWakeTicket(input: {
    readonly workerId: string;
    readonly taskHints: readonly string[];
    readonly ttlMs?: number;
    readonly bindTaskId?: string;
  }): IssuedWakeTicket;
  /**
   * 按票 secret 召回已消费的唤醒票（SAC FIX5 · R4-03；含换过任务后留档的），泵在退出上报时
   * 用它召回这一轮起跑时的认领 epoch（票消费时记下的 `consumedEpoch`）——fencing 必选的 epoch 来源。
   * 没消费过的票（或票台上没这张票）⇒ null：没有起跑过的回合，无从收尾。
   */
  recallConsumedWakeTicket(secret: string): WakeTicketRecord | null;
}

export const TASK_ASSIGNMENT_MOVE_STOP_REASON = 'Agent 归属移动：强制停止当前工作';

export interface TaskAssignmentMoveStop {
  /** 被停止的任务；调用时不在执行则为 null。 */
  readonly taskId: string | null;
  /** 释放移动期间的出队锁。幂等。 */
  readonly release: () => void;
}

async function runNodeDeliveryGate(input: DeliveryGatePipelineInput): Promise<DeliveryGateOutcome> {
  const nodeModule = './delivery-gate-service';
  const implementation = (await import(/* @vite-ignore */ nodeModule)) as {
    readonly runDeliveryGatePipeline: DeliveryGateRunner;
  };
  return implementation.runDeliveryGatePipeline(input);
}

// ============================================================================
// 交付血统（mission_1797133068050_9）：编组任务关单前问「交付在不在 master 血统上」
// ============================================================================
//
// 事故背景（2026-12-13 实证家族）：P0 webboot 修复那一单被关成 done、周报记「一次通过」，
//   但交付 commit 从未落在 master 血统 —— 前端坏半天才被发现。关单那一刻没人问血统。
//
// 本块（服务侧）只干三件事：
//   1. **记证据**：角色任务完成时把交付审计里的 commit + 改动清单记进台账（编组任务维度）；
//   2. **判血统**：探针跑 `git merge-base --is-ancestor <commit> origin/master`（服务侧仓库）；
//   3. **登记守门**：把判定结果交给 core 的关单守门端口（core 只认结论，不自己跑 git）。
//
// 判据本身（豁免规则、越线口径）在 core/mission/lineage.ts —— 纯函数，两边共用一份。

/** 台账上限：记住多少条编组任务的交付证据（内存有界，超出按最旧的淘汰）。 */
const MAX_DELIVERY_LINEAGE_MISSIONS = 64;
/** 单条编组任务最多记多少条交付证据（超出按最早记的淘汰）。 */
const MAX_DELIVERY_LINEAGE_TASKS_PER_MISSION = 64;
/** 血统探针的 git 超时（毫秒）—— 超时算「判不了」⇒ 跳过校验（不误杀）。 */
const DELIVERY_LINEAGE_GIT_TIMEOUT_MS = 5_000;
/**
 * 附加仓主链引用的解析序（@since task_1798317732446_1）：先远端 `origin/master`（与主仓探针同基线），
 *   该仓没有远端主链（本地资源仓 / 没配 origin）才退本地 `master`。改序 = 改「并回」的口径，慎动。
 */
const EXTRA_REPO_LINEAGE_BASE_REFS: readonly string[] = ['origin/master', 'master'];

/**
 * 交付血统证据台账：missionId → (taskId → 证据)。
 *
 * why 有界：编组任务与交付会一直产生，台账不许无限长（内存纪律）——
 *   编组任务数与单组任务数各有上限，超出按最旧的淘汰（Map 的插入序 = 时间序）。
 *   淘汰掉的证据 = 关单时判不到那一条 ⇒ 那一单**不拦**（宁可漏拦，不误杀）。
 */
export class MissionDeliveryLineageLedger {
  private readonly byMission = new Map<string, Map<string, MissionDeliveryEvidence>>();
  /**
   * 附加仓交付证据（@since task_1798317732446_1）：missionId → (taskId → 该任务在各附加仓的差量条目)。
   *
   * why 另一张表而不是并进 MissionDeliveryEvidence：那份证据的 headCommit / changedFiles 都是**主仓**语义
   *   （core 的 evaluateMissionDeliveryLineage 拿它去问主仓探针）—— 附加仓的提交混进去会被当成主仓提交
   *   再判一遍（判不出 ⇒ 被当成「判不了」跳过 ⇒ 静默失明，正是 mission_38 的形状）。
   *   两张表同一套有界纪律（编组数上限共用；随主表一起淘汰）。
   */
  private readonly extraRepoByMission = new Map<string, Map<string, MissionExtraRepoDelivery[]>>();

  constructor(
    private readonly maxMissions: number = MAX_DELIVERY_LINEAGE_MISSIONS,
    private readonly maxTasksPerMission: number = MAX_DELIVERY_LINEAGE_TASKS_PER_MISSION
  ) {}

  /** 记一条交付证据（同一条任务重复记 = 覆盖，幂等）。 */
  record(missionId: string, evidence: MissionDeliveryEvidence): void {
    let tasks = this.byMission.get(missionId);
    if (!tasks) {
      tasks = new Map<string, MissionDeliveryEvidence>();
      this.byMission.set(missionId, tasks);
      while (this.byMission.size > this.maxMissions) {
        const oldest = this.byMission.keys().next();
        if (oldest.done) break;
        this.byMission.delete(oldest.value);
        // 附加仓证据随主表同一轮淘汰（两张表记的是同一批编组任务的事实，不许一张在一张不在）。
        this.extraRepoByMission.delete(oldest.value);
      }
    }
    tasks.set(evidence.taskId, evidence);
    while (tasks.size > this.maxTasksPerMission) {
      const oldest = tasks.keys().next();
      if (oldest.done) break;
      tasks.delete(oldest.value);
      this.extraRepoByMission.get(missionId)?.delete(oldest.value);
    }
  }

  /** 这条编组任务已记的交付证据（按记入顺序）。 */
  forMission(missionId: string): readonly MissionDeliveryEvidence[] {
    const tasks = this.byMission.get(missionId);
    return tasks ? [...tasks.values()] : [];
  }

  /**
   * 记一条角色任务的**附加仓**差量（@since task_1798317732446_1；同一条任务重复记 = 覆盖，幂等）。
   *
   * why 空数组也记：审计里 `extraRwChanges` 存在但全是「没有新 commit」的仓 ⇒ 用空集覆盖旧账
   *   （返修重交后附加仓改动已撤回的场景），不留上一轮的旧条目。
   */
  recordExtraRepo(missionId: string, taskId: string, deliveries: readonly MissionExtraRepoDelivery[]): void {
    // 淘汰与 record 同一轮：先确保主表有这条编组（没有就按有界纪律腾位）。
    if (!this.byMission.has(missionId) && this.byMission.size >= this.maxMissions) {
      const oldest = this.byMission.keys().next();
      if (!oldest.done) {
        this.byMission.delete(oldest.value);
        this.extraRepoByMission.delete(oldest.value);
      }
    }
    let tasks = this.extraRepoByMission.get(missionId);
    if (!tasks) {
      tasks = new Map<string, MissionExtraRepoDelivery[]>();
      this.extraRepoByMission.set(missionId, tasks);
    }
    tasks.set(taskId, deliveries.map((item) => ({ ...item, committedPaths: [...item.committedPaths] })));
  }

  /** 这条编组任务已记的附加仓差量（按记入顺序；没有 ⇒ 空集 = 附加仓这一维没有要判的交付）。 */
  extraRepoForMission(missionId: string): readonly MissionExtraRepoDelivery[] {
    const tasks = this.extraRepoByMission.get(missionId);
    return tasks ? [...tasks.values()].flat() : [];
  }

  /**
   * **覆盖回写**一条交付证据的交付头（@since mission_1798120739837_122）。
   *
   * why 要有这条（真机 2026-12-24 两案：mission_97 / mission_34 R4）：父会话收割的常规流程是
   *   「worker 分支先 rebase 到最新 master，再 `stratix_delivery_merge` 并回」—— 并回 master 的
   *   是 **rebase 后的重写链**，而台账记的是 **rebase 前**的 settle commit（657b3259 / 037affc2）；
   *   那个旧 sha 永远不在 master 血统上 ⇒ 关单探针判越线 ⇒ `stratix_mission_complete` 误拒
   *   （父会话被迫 `git merge -s ours` 手工补谱：4a7e69bc / a2041445）。
   *   并回成功那一刻按**实际并入的末端提交**覆盖回写 ⇒ 关单不再误拒。
   *
   * 纪律（硬边界）：
   *   - 只**覆盖**同一 (missionId, taskId) 已存在的那条证据 —— 不新增条目、不新增结构 ⇒
   *     有界淘汰（64 编组 × 64 任务）逐字不受影响；`Map.set` 命中已有键**不改插入序** ⇒ 淘汰序也不动；
   *   - 台账里没有这条任务的证据 ⇒ 原样返回 false（没记入 / 已被淘汰 ⇒ 那次关单本来就判不到它，
   *     不误杀，也不凭空造一条）。
   */
  overwriteHeadCommit(taskId: string, headCommit: string): boolean {
    const commit = headCommit.trim();
    if (commit.length === 0) return false;
    let written = false;
    for (const tasks of this.byMission.values()) {
      const current = tasks.get(taskId);
      if (!current) continue;
      tasks.set(taskId, { ...current, headCommit: commit });
      written = true;
    }
    return written;
  }
}

/* ── 附加仓交付事实的持久恢复（@since task_1798324582331_4 · 重启不退化）──────────
 *
 * what：把登记处里**带交付审计**的条目（`deliveryAudit.extraRwChanges`）翻成守门判据的
 *   输入形状（MissionExtraRepoDelivery），按 missionId 分桶 —— 内存台账被重启清零后，
 *   守门还能从**持久事实源**拿到附加仓这一维的证据，不退化成「只看主仓」。
 *
 * 口径（与 evaluator 判据同源，宁缺不噪声）：
 *   - 只收**真实交付候选**：known / attributable 皆真、且 headCommitTo ≠ headCommitFrom
 *     （相对基点没有新 commit 的条目进 evaluator 也是零噪声，预筛只是让恢复集更小）；
 *   - 登记项没有 missionId ⇒ 由调用方经名册建 taskId → missionId 映射补（名册里没有的任务跳过）。
 */

/** 提交号判定与 task-engine 判据同一份正则（`^[0-9a-f]{7,64}$`）—— 不在这里漂移。 */
function isPersistedCommit(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value.trim());
}

/** 纯过滤：这条持久差量是不是值得恢复的「真实交付候选」（口径见上方块注释）。 */
function isRestorableExtraRepoDelivery(change: TaskDeliveryExtraRwChange): boolean {
  return (
    change.known === true &&
    change.attributable === true &&
    isPersistedCommit(change.headCommitTo) &&
    isPersistedCommit(change.headCommitFrom) &&
    change.headCommitTo !== change.headCommitFrom
  );
}

/**
 * 纯组装：登记条目 + taskId→missionId 映射 ⇒ missionId → 该编组各任务的附加仓交付条目。
 *
 * why 导出：恢复口径（预筛 + 分桶 + 名册映射）要有自己的单测，不借真盘。
 * 同一任务只认一次（重复登记 = 幂等）；名册里没有的任务跳过（映射补不出 missionId 就没有归属）。
 */
export function assembleExtraRepoDeliveryFacts(
  entries: readonly {
    readonly taskId: string;
    readonly deliveryAudit?: { readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[] };
  }[],
  missionIdByTaskId: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> {
  const byTaskId = new Map<string, readonly MissionExtraRepoDelivery[]>();
  for (const entry of entries) {
    const taskId = typeof entry.taskId === 'string' ? entry.taskId.trim() : '';
    const changes = entry.deliveryAudit?.extraRwChanges;
    if (taskId.length === 0 || !Array.isArray(changes)) continue;
    const deliveries = (changes as readonly TaskDeliveryExtraRwChange[])
      .filter(isRestorableExtraRepoDelivery)
      .map((change) => extraRepoDeliveryOf(taskId, change));
    if (deliveries.length > 0) byTaskId.set(taskId, deliveries);
  }
  const byMissionId = new Map<string, MissionExtraRepoDelivery[]>();
  for (const [taskId, deliveries] of byTaskId) {
    const missionId = missionIdByTaskId.get(taskId)?.trim() ?? '';
    if (missionId.length === 0) continue;
    const bucket = byMissionId.get(missionId);
    if (bucket) bucket.push(...deliveries);
    else byMissionId.set(missionId, [...deliveries]);
  }
  return byMissionId;
}

const REGISTRY_SCAN_CHUNK_BYTES = 256 * 1024;

interface RegistryScanEntry {
  readonly taskId: string;
  readonly deliveryAudit?: { readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[] };
}

interface RegistryTaskScan {
  taskId?: unknown;
  extraRwChanges?: unknown;
}

interface JsonScanFrame {
  readonly kind: 'object' | 'array';
  readonly propertyKey: string | null;
  state: 'keyOrEnd' | 'key' | 'colon' | 'value' | 'valueOrEnd' | 'commaOrEnd';
  key: string | null;
  task?: RegistryTaskScan;
}

interface RegistryCapture {
  readonly kind: 'taskId' | 'extraRwChanges';
  readonly task: RegistryTaskScan;
  raw: string;
  containerDepth: number | null;
}

/** 只物化名册目标的 taskId 与 extraRwChanges；其余任务逐条校验后即丢弃。 */
function createRegistryExtraRepoScanner(missionIdByTaskId: ReadonlyMap<string, string>) {
  const entries: RegistryScanEntry[] = [];
  const stack: JsonScanFrame[] = [];
  let nonRosterAssemblyError: { readonly error: unknown } | null = null;
  let rootState: 'value' | 'end' = 'value';
  let rootIsNull = false;
  let mode: 'none' | 'key' | 'string' | 'number' | 'literal' = 'none';
  let tokenRaw = '';
  let literal = '';
  let escaped = false;
  let hasEscape = false;
  let unicodeRemaining = 0;
  let capture: RegistryCapture | null = null;

  const fail = (): never => {
    throw new SyntaxError('registry.json 不是完整有效的 JSON');
  };
  const isTasksArray = (frame: JsonScanFrame | undefined): boolean =>
    frame?.kind === 'array' && frame.propertyKey === 'tasks';
  const appendCapture = (char: string): void => {
    if (capture) capture.raw += char;
  };
  const finishCapture = (container = false): void => {
    if (!capture || (!container && capture.containerDepth !== null)) return;
    const value = JSON.parse(capture.raw) as unknown;
    if (capture.kind === 'taskId') capture.task.taskId = value;
    else capture.task.extraRwChanges = value;
    capture = null;
  };
  const commitTask = (task: RegistryTaskScan): void => {
    if (typeof task.taskId !== 'string') return;
    const entry: RegistryScanEntry = {
      taskId: task.taskId.trim(),
      ...(Array.isArray(task.extraRwChanges)
        ? { deliveryAudit: { extraRwChanges: task.extraRwChanges as readonly TaskDeliveryExtraRwChange[] } }
        : {}),
    };
    if (missionIdByTaskId.has(entry.taskId)) {
      entries.push(entry);
      return;
    }
    try {
      assembleExtraRepoDeliveryFacts([entry], missionIdByTaskId);
    } catch (error) {
      nonRosterAssemblyError = { error };
    }
  };
  const beginValue = (char: string): void => {
    const captureBeforeValue = capture !== null;
    const parent = stack[stack.length - 1];
    if (parent) parent.state = 'commaOrEnd';
    else {
      if (rootState !== 'value') fail();
      rootState = 'end';
      rootIsNull = char === 'n';
    }

    const taskFrame = stack.length === 3 && isTasksArray(stack[1]) ? stack[2] : undefined;
    const task = taskFrame?.task;
    if (stack.length === 1 && parent?.kind === 'object' && parent.key === 'tasks') {
      entries.length = 0;
      nonRosterAssemblyError = null;
    }
    if (task && parent?.key === 'deliveryAudit') task.extraRwChanges = undefined;
    if (task && parent?.key === 'taskId') {
      capture = { kind: 'taskId', task, raw: char, containerDepth: null };
    } else if (
      stack.length === 4 &&
      isTasksArray(stack[1]) &&
      stack[2]?.task &&
      stack[3]?.propertyKey === 'deliveryAudit' &&
      parent?.key === 'extraRwChanges'
    ) {
      capture = { kind: 'extraRwChanges', task: stack[2].task, raw: char, containerDepth: null };
    }

    if (captureBeforeValue) appendCapture(char);
    if (char === '"') {
      mode = 'string';
      tokenRaw = '';
      escaped = false;
      hasEscape = false;
      unicodeRemaining = 0;
      return;
    }
    if (char === '{') {
      const propertyKey = parent?.kind === 'object' ? parent.key : null;
      const frame: JsonScanFrame = { kind: 'object', propertyKey, state: 'keyOrEnd', key: null };
      if (stack.length === 2 && isTasksArray(stack[1])) frame.task = {};
      stack.push(frame);
      if (capture?.containerDepth === null) capture.containerDepth = stack.length;
      return;
    }
    if (char === '[') {
      const propertyKey = parent?.kind === 'object' ? parent.key : null;
      stack.push({ kind: 'array', propertyKey, state: 'valueOrEnd', key: null });
      if (capture?.containerDepth === null) capture.containerDepth = stack.length;
      return;
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      mode = 'number';
      tokenRaw = char;
      return;
    }
    if (char === 't' || char === 'f' || char === 'n') {
      mode = 'literal';
      literal = char === 't' ? 'true' : char === 'f' ? 'false' : 'null';
      tokenRaw = char;
      return;
    }
    fail();
  };
  const consumeString = (char: string): void => {
    if (capture) capture.raw += char;
    if (unicodeRemaining > 0) {
      if (!/^[0-9a-f]$/i.test(char)) fail();
      unicodeRemaining -= 1;
      if (mode === 'key') tokenRaw += char;
      return;
    }
    if (escaped) {
      if (!/^["\\/bfnrtu]$/.test(char)) fail();
      if (char === 'u') unicodeRemaining = 4;
      escaped = false;
      if (mode === 'key') tokenRaw += char;
      return;
    }
    if (char === '\\') {
      escaped = true;
      hasEscape = true;
      if (mode === 'key') tokenRaw += char;
      return;
    }
    if (char === '"') {
      const stringMode = mode;
      mode = 'none';
      if (stringMode === 'key') {
        const frame = stack[stack.length - 1];
        if (!frame || frame.kind !== 'object') fail();
        frame.key = hasEscape ? JSON.parse(`"${tokenRaw}"`) as string : tokenRaw;
        frame.state = 'colon';
      } else {
        finishCapture();
      }
      return;
    }
    if (char.charCodeAt(0) <= 0x1f) fail();
    if (mode === 'key') tokenRaw += char;
  };
  const finishNumber = (): void => {
    const value = JSON.parse(tokenRaw) as unknown;
    if (typeof value !== 'number') fail();
    mode = 'none';
    finishCapture();
  };
  const closeContainer = (char: string): void => {
    const frame = stack[stack.length - 1];
    if (!frame) fail();
    if (frame.kind === 'object') {
      if (char !== '}' || (frame.state !== 'keyOrEnd' && frame.state !== 'commaOrEnd')) fail();
    } else if (char !== ']' || (frame.state !== 'valueOrEnd' && frame.state !== 'commaOrEnd')) fail();
    appendCapture(char);
    stack.pop();
    if (capture?.containerDepth === stack.length + 1) finishCapture(true);
    if (frame.task) commitTask(frame.task);
  };
  const push = (text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]!;
      let again = true;
      while (again) {
        again = false;
        if (mode === 'key' || mode === 'string') {
          consumeString(char);
          continue;
        }
        if (mode === 'number') {
          if (/^[\s,}\]]$/.test(char)) {
            finishNumber();
            again = true;
          } else {
            tokenRaw += char;
            appendCapture(char);
          }
          continue;
        }
        if (mode === 'literal') {
          tokenRaw += char;
          appendCapture(char);
          if (char !== literal[tokenRaw.length - 1]) fail();
          if (tokenRaw === literal) {
            mode = 'none';
            finishCapture();
          }
          continue;
        }
        if (/^\s$/.test(char)) {
          appendCapture(char);
          continue;
        }
        if (stack.length === 0) {
          if (rootState === 'end') fail();
          beginValue(char);
          continue;
        }
        const frame = stack[stack.length - 1]!;
        if (frame.kind === 'object') {
          if (frame.state === 'keyOrEnd' || frame.state === 'key') {
            if (char === '}' && frame.state === 'keyOrEnd') {
              closeContainer(char);
            } else if (char === '"') {
              appendCapture(char);
              mode = 'key';
              tokenRaw = '';
              escaped = false;
              hasEscape = false;
              unicodeRemaining = 0;
            } else fail();
          } else if (frame.state === 'colon') {
            if (char !== ':') fail();
            appendCapture(char);
            frame.state = 'value';
          } else if (frame.state === 'value') {
            beginValue(char);
          } else if (frame.state === 'commaOrEnd') {
            if (char === '}') closeContainer(char);
            else if (char === ',') {
              appendCapture(char);
              frame.state = 'key';
            }
            else fail();
          }
        } else if (frame.state === 'valueOrEnd' || frame.state === 'value') {
          if (char === ']' && frame.state === 'valueOrEnd') closeContainer(char);
          else beginValue(char);
        } else if (frame.state === 'commaOrEnd') {
          if (char === ']') closeContainer(char);
          else if (char === ',') {
            appendCapture(char);
            frame.state = 'value';
          }
          else fail();
        }
      }
    }
  };
  const finish = (): void => {
    if (mode === 'number') finishNumber();
    if (mode !== 'none' || stack.length > 0 || rootState !== 'end' || capture || rootIsNull) fail();
    if (nonRosterAssemblyError) throw nonRosterAssemblyError.error;
  };
  return {
    entries,
    push,
    finish,
  };
}

/**
 * 缺省读口：读 `<dataDir>/task-workspaces/registry.json`，翻成 missionId → 交付条目。
 * 名册（stateTasks）用来补 taskId → missionId（登记项不带 missionId；名册里没有的任务跳过）。
 *
 * why 由服务闭包在**创建期**调用（而不是守门时）：血统守门是同步的（core 关单门同步调它）
 *   ⇒ 异步读盘只能在创建期做掉，守门问的是快照。
 * why 动态 import：本文件进渲染 bundle（渲染入口 main-entry.ts 引它），静态 import
 *   node:fs/promises 会把渲染产物炸掉（与 loadSpawnSync 同一条纪律；这里连 `node:path`
 *   / `node:os` 也一并动态 —— 渲染层拿不到 ⇒ 恒 null = 不恢复，行为与此前逐字一致）。
 * dataDir 解析与 runtime-paths 同口径（STRATIX_DATA_DIR 绝对路径 → DATA_DIR 相对 cwd →
 *   cwd 下存在 stratix-data 则用之 → 平台数据目录），按需 inline 最小子集 —— 不 import
 *   runtime-paths（那是一份静态 fs 连坐）。
 * 全 no-throw：任何一步失败 ⇒ null（不恢复 ≠ 判没了；也不因恢复读口把守门搞炸）。
 */
async function readExtraRepoDeliveryFactsFromRegistry(
  stateTasks: readonly { readonly id: string; readonly missionId?: string | null }[],
): Promise<ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null> {
  try {
    // 空名册早退（task_1798819805166_1）：名册里没有任何任务挂编组 ⇒ 登记处里没有
    //   一行能命中 ⇒ 恢复结果必为空 Map。这是纯计算，在任何动态 import / stat / open
    //   之前直接返回：缺失、损坏或巨大 registry 都应零文件 IO（非空名册行为逐字不变，
    //   仍是 256KiB 分块读到文件尾）。
    const missionIdByTaskId = new Map<string, string>();
    for (const task of stateTasks) {
      const missionId = task.missionId?.trim() ?? '';
      if (missionId.length > 0 && !missionIdByTaskId.has(task.id)) missionIdByTaskId.set(task.id, missionId);
    }
    if (missionIdByTaskId.size === 0) return new Map();
    const fsModule = 'node:fs/promises';
    const pathModule = 'node:path';
    const osModule = 'node:os';
    const decoderModule = 'node:string_decoder';
    const fsp = (await import(/* @vite-ignore */ fsModule)) as typeof import('node:fs/promises');
    const path = (await import(/* @vite-ignore */ pathModule)) as typeof import('node:path');
    const os = (await import(/* @vite-ignore */ osModule)) as typeof import('node:os');
    const { StringDecoder } = (await import(/* @vite-ignore */ decoderModule)) as typeof import('node:string_decoder');
    const env = typeof process !== 'undefined' && process.env ? process.env : {};
    const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
    // 与 runtime-paths.resolveRuntimePaths 同一条 dataDir 口径（按需 inline，见上）。
    let dataDir: string;
    const shared = env.STRATIX_DATA_DIR?.trim();
    if (shared && path.isAbsolute(shared)) {
      dataDir = path.resolve(shared);
    } else if (shared) {
      // runtime-paths 对相对 STRATIX_DATA_DIR 直接抛错 —— 恢复读口不抛，按「没配」走下一梯。
      dataDir = '';
    } else if (env.DATA_DIR) {
      dataDir = path.resolve(cwd, env.DATA_DIR);
    } else {
      const legacy = path.resolve(cwd, 'stratix-data');
      let legacyExists = false;
      try {
        await fsp.stat(legacy);
        legacyExists = true;
      } catch {
        legacyExists = false;
      }
      if (legacyExists) {
        dataDir = legacy;
      } else {
        // 平台数据目录（runtime-paths 同口径的 inline 简化：Linux 走 XDG_DATA_HOME /
        //   ~/.local/share，mac / win 各自的数据根 —— 恢复读口只求找得到登记处）。
        const home = os.homedir();
        const xdgDataHome = env.XDG_DATA_HOME?.trim();
        const platformBase =
          process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support')
            : process.platform === 'win32'
              ? env.APPDATA?.trim() || path.join(home, 'AppData', 'Roaming')
              : xdgDataHome && path.isAbsolute(xdgDataHome)
                ? xdgDataHome
                : path.join(home, '.local', 'share');
        dataDir = path.join(platformBase, 'stratix');
      }
    }
    if (dataDir.length === 0) return null;
    const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
    const scanner = createRegistryExtraRepoScanner(missionIdByTaskId);
    const handle = await fsp.open(registryPath, 'r');
    const decoder = new StringDecoder('utf8');
    const buffer = Buffer.allocUnsafe(REGISTRY_SCAN_CHUNK_BYTES);
    try {
      while (true) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        scanner.push(decoder.write(buffer.subarray(0, bytesRead)));
      }
      scanner.push(decoder.end());
      scanner.finish();
    } finally {
      await handle.close();
    }
    return assembleExtraRepoDeliveryFacts(scanner.entries, missionIdByTaskId);
  } catch {

    return null;
  }
}

/* ── 血统证据覆盖回写登记处（mission_1798120739837_122）────────────────────────
 *
 * what：并回成功（`stratix_delivery_merge` outcome=merged）那一刻，把该任务的血统证据按
 *   **实际并入基线的末端提交**覆盖回写 —— 父会话 rebase 后旧 sha 不在血统上，不覆盖回写
 *   就会让关单门误拒（真机两案，见上）。
 *
 * why 是登记处（模块级）而不是构造参数：证据台账住在**服务侧**（task-service），
 *   而「并回成功」这个事实发生在**网关的 MCP 工具层**（`stratix_delivery_merge`）——
 *   两者不在同一条构造链上（同 core/mission/lineage.ts 的守门登记处同一纪律：
 *   硬塞进构造参数就得改两个组合根）。
 */

/** 一次覆盖回写的入参。 */
export interface DeliveryLineageWritebackInput {
  /** 并回的那条交付（角色任务 id）。 */
  readonly taskId: string;
  /** 交付分支（用来解析「实际并入的末端提交」；缺省时只用 mergeCommit）。 */
  readonly branch?: string | null;
  /** 并回动作产生的合并提交（delivery_merge 回执里的 merge_commit）。 */
  readonly mergeCommit?: string | null;
}

/** 覆盖回写口：true = 台账里那条证据已被覆盖。 */
export type DeliveryLineageWriteback = (input: DeliveryLineageWritebackInput) => boolean;

let registeredLineageWriteback: DeliveryLineageWriteback | null = null;

/** 登记覆盖回写口（服务侧在拿到台账后登记；传 null = 撤下）。 */
export function setDeliveryLineageWriteback(writeback: DeliveryLineageWriteback | null): void {
  registeredLineageWriteback = writeback;
}

/** 取覆盖回写口（没登记 = null = 本进程没有服务侧台账 ⇒ 无事可做）。 */
export function getDeliveryLineageWriteback(): DeliveryLineageWriteback | null {
  return registeredLineageWriteback;
}

/**
 * 覆盖回写（网关 MCP 工具层调用）：把「并回成功」这个事实写回服务侧的血统证据台账。
 *
 * 缺省 = 本进程没登记写口（stdio 等宿主 / 服务侧不在本进程）⇒ 原样返回 false
 *   （并回是已发生的 git 动作，回写只是补事实 ⇒ 没有台账也不该把并回判成失败）。
 */
export function overwriteDeliveryLineageEvidence(input: DeliveryLineageWritebackInput): boolean {
  const writeback = registeredLineageWriteback;
  if (!writeback) return false;
  return writeback(input);
}

/** git 探针的运行结果（只要状态码：0 = 是祖先 / 1 = 不是祖先 / 其它 = 判不了）。 */
export interface DeliveryLineageGitResult {
  readonly status: number | null;
  readonly stderr: string;
  /** 标准输出（可选；探针只要状态码，覆盖回写要 sha —— 没给 = 空串）。 */
  readonly stdout?: string;
}

/** 血统探针的可注入口（单测注入假 git，不必造真仓库）。 */
export interface DeliveryLineageProbeOptions {
  /** 仓库目录取值口（缺省 = 进程 cwd；渲染层拿不到 ⇒ 判不了）。 */
  readonly cwd?: () => string | undefined;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** git 运行口（缺省 = 真跑 git）。 */
  readonly runGit?: (args: readonly string[], cwd: string) => DeliveryLineageGitResult;
}

/** spawnSync 的最小形状（动态装载 child_process 时的类型锚点）。 */
type SpawnSyncLike = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeout: number;
    readonly encoding: 'utf8';
    readonly windowsHide: boolean;
  }
) => {
  readonly status: number | null;
  readonly stderr?: string;
  readonly stdout?: string;
  readonly error?: Error;
};

let cachedSpawnSync: SpawnSyncLike | null = null;
let spawnSyncLoading = false;

/**
 * 动态装载 child_process（mission_1797133068050_9）。
 *
 * why 动态装载：本文件**进渲染 bundle**（渲染入口 src/app/main/main-entry.ts 引它），
 *   而渲染进程 nodeIntegration 关闭 ⇒ 静态 import child_process 会把渲染产物炸掉
 *   （与 chat-service / agent-detector 同一纪律：node 能力不进渲染 bundle）。
 *   装载不到（渲染层）⇒ 血统探针恒为「判不了」⇒ 守卫跳过校验（不误杀）。
 */
async function loadSpawnSync(): Promise<void> {
  if (cachedSpawnSync || spawnSyncLoading) return;
  spawnSyncLoading = true;
  try {
    const nodeModule = 'child_process';
    const loaded = (await import(/* @vite-ignore */ nodeModule)) as {
      readonly spawnSync?: SpawnSyncLike;
    };
    cachedSpawnSync = loaded.spawnSync ?? null;
  } catch {
    cachedSpawnSync = null;
  } finally {
    spawnSyncLoading = false;
  }
}

/** 进程 cwd（渲染层没有 ⇒ undefined）。 */
function processCwd(): string | undefined {
  return typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : undefined;
}

/** 默认 git 运行口：真跑一次 git（child_process 不可用 ⇒ 判不了）。 */
function runGitForLineage(args: readonly string[], cwd: string): DeliveryLineageGitResult {
  const spawnSync = cachedSpawnSync;
  if (!spawnSync) return { status: null, stderr: 'child_process 不可用（渲染层）' };
  try {
    const result = spawnSync('git', [...args], {
      cwd,
      timeout: DELIVERY_LINEAGE_GIT_TIMEOUT_MS,
      encoding: 'utf8',
      windowsHide: true,
    });
    return {
      status: result.status ?? null,
      stderr: result.stderr ?? '',
      stdout: result.stdout ?? '',
    };
  } catch (error) {
    return { status: null, stderr: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 解一个 rev 指称的提交号（`git rev-parse --verify --quiet <rev>^{commit}`）。
 *
 * why 要这一条（@since mission_1798120739837_122）：覆盖回写要的是**实际并入基线的末端提交**
 *   —— 父会话 rebase 后那条链的 sha 变了，台账必须记新的那个（它才是 origin/master 的祖先）。
 *
 * 口径：解不出（不是提交 / 对象不在本仓 / git 不可用）⇒ null（判不了 ≠ 判没了，不猜）。
 */
function revParseCommit(rev: string, cwd: string): string | null {
  const result = runGitForLineage(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], cwd);
  if (result.status !== 0) return null;
  const value = (result.stdout ?? '').trim();
  return /^[0-9a-f]{7,64}$/i.test(value) ? value : null;
}

/**
 * 解析「实际并入基线的末端提交」（@since mission_1798120739837_122）。
 *
 * 三梯（判不了就退下一梯，绝不猜）：
 *   ① **交付分支自身的末端**（`git rev-parse <branch>^{commit}`）—— rebase 后的新末端就在这里
 *      （rebase 不动别的引用 ⇒ 并回那一刻分支指的就是被并进去的那条链的末端）；
 *   ② **合并提交的第二父**（`<mergeCommit>^2`）—— 分支引用已被清理时的兜底；
 *   ③ **合并提交本身** —— 最后的兜底（并回动作就落在基线上，它也在 master 血统上）。
 */
function resolveMergedDeliveryHead(
  input: DeliveryLineageWritebackInput,
  cwd: string
): string | null {
  const branch = input.branch?.trim() ?? '';
  if (branch.length > 0) {
    const tip = revParseCommit(branch, cwd);
    if (tip) return tip;
  }
  const mergeCommit = input.mergeCommit?.trim() ?? '';
  if (mergeCommit.length === 0) return null;
  const secondParent = revParseCommit(`${mergeCommit}^2`, cwd);
  return secondParent ?? mergeCommit;
}

/**
 * 血统探针（服务侧真跑 git）：`git merge-base --is-ancestor <commit> origin/master`；
 * 不是祖先时再问 docs 线基线 `origin/docs/product-atlas`（@since task_1798415991026_31，基线表单源
 * core/dispatch/target-repo.ts 的 DELIVERY_LINEAGE_BASELINE_REFS）⇒ 成立回 'ancestor-docs-line'。
 *
 * 状态码口径（git 自己的约定）：
 *   0 = 该 commit 已是基线的祖先（在血统上）；1 = 不是祖先（越线）；
 *   其它（128 等：基线不存在 / commit 不存在 / git 不可用）⇒ **判不了 ⇒ 跳过**。
 *
 * why 正结论要缓存：基线只会往前走 ⇒ 「是祖先」这个结论**单调有效**，缓存它省掉重复的 git 调用；
 *   反过来「不是祖先」可能随后就变成真的（父会话合并之后），所以**不缓存**（每次重判）。
 *
 * docs 线判据（m15 实证 task_1798415779431_24：文档提交 7bde9743 已在 docs/product-atlas 血统上，
 *   旧探针恒判「不在 master 血统」⇒ 编组永远停在待复核）：主基线上不是祖先 ⇒ 逐条问次基线；
 *   这台机器上没有那条线（引用解不出来）⇒ 不参与、不告警（没有这条线 ≠ 判不了）。
 */
export function createGitDeliveryLineageProbe(
  options: DeliveryLineageProbeOptions = {}
): MissionLineageProbe {
  const logger = options.logger ?? ((): void => {});
  const runGit = options.runGit ?? runGitForLineage;
  const ancestors = new Map<string, 'ancestor' | 'ancestor-docs-line'>();
  // 这台机器上**没有**的次基线（引用解不出来）按引用记一次（不反复问、不刷告警）。
  const absentBaselines = new Set<string>();
  return (commit: string): MissionLineageProbeResult => {
    const key = commit.trim();
    if (key.length === 0) return 'unknown';
    // 正结论缓存**带线名**：命中时照旧回它是并回到哪条线（审计点名不因缓存丢 lineageRef）。
    const cached = ancestors.get(key);
    if (cached !== undefined) return cached;
    const cwd = options.cwd?.() ?? processCwd();
    if (!cwd) {
      logger('[task-service] 交付血统校验跳过：拿不到仓库目录');
      return 'unknown';
    }
    const primaryRef = DELIVERY_LINEAGE_BASELINE_REFS[0] ?? DELIVERY_LINEAGE_MASTER_REF;
    const extraRefs = DELIVERY_LINEAGE_BASELINE_REFS.filter((ref) => ref !== primaryRef);
    const result = runGit(['merge-base', '--is-ancestor', key, primaryRef], cwd);
    if (result.status === 0) {
      ancestors.set(key, 'ancestor');
      return 'ancestor';
    }
    if (result.status === 1) {
      // 主基线上不是祖先 ⇒ 逐条问次基线（docs 线 origin/docs/product-atlas）：成立 ⇒ 已并回它那条线。
      for (const ref of extraRefs) {
        if (absentBaselines.has(ref)) continue;
        if (runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).status !== 0) {
          absentBaselines.add(ref);
          continue;
        }
        const extra = runGit(['merge-base', '--is-ancestor', key, ref], cwd);
        if (extra.status === 0) {
          ancestors.set(key, 'ancestor-docs-line');
          return 'ancestor-docs-line';
        }
        if (extra.status !== 1) {
          logger(
            `[task-service] 交付血统校验跳过（commit ${key}）：次基线 ${ref} git merge-base 判不了`
              + `（${extra.stderr.trim() || '未知原因'}）—— 不误杀`
          );
          return 'unknown';
        }
      }
      return 'off-master';
    }
    logger(
      `[task-service] 交付血统校验跳过（commit ${key}）：git merge-base 判不了` +
        `（${result.stderr.trim() || '未知原因'}）—— ${primaryRef} 缺失或 git 不可用，不误杀`
    );
    return 'unknown';
  };
}

/**
 * 附加仓血统探针（服务侧真跑 git，@since task_1798317732446_1 · mission_38）：
 *   `git -C <附加仓> merge-base --is-ancestor <commit> <主链>`。
 *
 * why 单独一个工厂而不是复用 createGitDeliveryLineageProbe：那个探针的 cwd 是**主仓**（派发 cwd 取值口），
 *   附加仓的提交在主仓里根本不存在 ⇒ 必被判「判不了」⇒ 静默失明（mission_38 正是这么漏的）。
 *   本探针按 repo 参数逐仓问。
 *
 * 主链口径：**优先该仓的 `origin/master`**（与主仓探针同一基线 —— 推上远端之后结论才会翻），
 *   该仓没有远端主链（本地仓 / 没配 origin）⇒ 退该仓本地 `master`。
 *   why 要退本地：stratix-sprites 这类本地资源仓没有远端，「等一次不会发生的 push」等于永远不关单；
 *   有远端主链的仓**不**退本地（本地 master 领先 origin 时不能算并回 —— 与主仓纪律同宽）。
 *   主链解析按仓缓存（仓的主链引用名不会中途变）。
 *
 * 正结论缓存与主仓探针同款：主链只会往前走 ⇒「是祖先」单调有效；「不是祖先」不缓存（每次重判，
 *   父会话合并之后下一次读面就能翻绿）。
 */
export function createGitExtraRepoDeliveryLineageProbe(
  options: DeliveryLineageProbeOptions = {}
): ExtraRepoLineageProbe {
  const logger = options.logger ?? ((): void => {});
  const runGit = options.runGit ?? runGitForLineage;
  const baseRefByRepo = new Map<string, string | null>();
  const ancestors = new Set<string>();
  const resolveBaseRef = (repo: string): string | null => {
    const cached = baseRefByRepo.get(repo);
    if (cached !== undefined) return cached;
    let resolved: string | null = null;
    for (const ref of EXTRA_REPO_LINEAGE_BASE_REFS) {
      if (runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo).status === 0) {
        resolved = ref;
        break;
      }
    }
    if (resolved === null) {
      logger(
        `[task-service] 附加仓血统校验跳过（${repo}）：该仓没有 ${EXTRA_REPO_LINEAGE_BASE_REFS.join(' / ')} 主链引用 —— 不误杀`
      );
    }
    baseRefByRepo.set(repo, resolved);
    return resolved;
  };
  // 附加仓探针的结论词表是 task-engine 的 ExtraRepoLineageProbeResult（附加仓没有 docs 线一说的
  //   「单基线」语义）—— 不借用主仓探针的 MissionLineageProbeResult（那份 @since task_1798415991026_31
  //   多了 ancestor-docs-line 一值，附加仓这边不产出）。
  return (repo: string, commit: string): ExtraRepoLineageProbeResult => {
    const key = commit.trim();
    const cacheKey = `${repo}\0${key}`;
    if (key.length === 0) return 'unknown';
    if (ancestors.has(cacheKey)) return 'ancestor';
    const baseRef = resolveBaseRef(repo);
    if (baseRef === null) return 'unknown';
    const result = runGit(['merge-base', '--is-ancestor', key, baseRef], repo);
    if (result.status === 0) {
      ancestors.add(cacheKey);
      return 'ancestor';
    }
    if (result.status === 1) return 'off-master';
    logger(
      `[task-service] 附加仓血统校验跳过（${repo} commit ${key}）：git merge-base 判不了` +
        `（${result.stderr.trim() || '未知原因'}）—— 该仓主链缺失或 git 不可用，不误杀`
    );
    return 'unknown';
  };
}

/**
 * 按合同声明的验收工作位，发现附加仓 **linked worktree** 里的交付
 * （@since task_1798317732446_1 · mission_1798297965352_38 实证补洞）。
 *
 * 为什么要这一步（真机取证）：mission_38 的 worker 按任务要求在 world 仓里新建 linked worktree
 *   `worktrees/r2-types-baseline`（分支 stratix/r2-types-baseline）提交 0f9eac3；world **主检出**的 HEAD
 *   纹丝不动（一直在基点 0a46fe1c）⇒ 附加仓审计 scanExtraRwRepo 只看主检出 `rev-parse HEAD` ⇒
 *   交付审计 `extraRwChanges` 记成「基点 → 基点，无提交」⇒ 守门装好了也**没有事实可拦**。
 *   合同 verificationCommands 里有 `cd <world worktree 路径> && …` —— 那是**父会话自己写进合同的工作位**，
 *   按它去找不是猜（归属键 = 合同声明；不是分支名 / 时间窗那种启发式归属）。
 *
 * 口径（逐步都是「不猜」；任一步判不了 ⇒ 该候选不记，行为与此前一致）：
 *   ① 从验收命令里抠 `cd <绝对路径>`（裸路径 / 单双引号；`$VAR` / `~` / 相对路径抠不出来 ⇒ 不发现）；
 *   ② 该路径必须是与某个**已登记附加仓**同一个仓的**另一个 worktree**（git-common-dir 相同且 toplevel 不同）
 *      —— 同仓主检出 ⇒ 审计已覆盖，不重复记；别的仓 / 不是 git 仓 ⇒ 不记；
 *   ③ 该 worktree 的 HEAD 相对登记基点有新 commit，且基点是它的祖先（分支从基点长出来）⇒ 才算本单的交付；
 *      基点不是祖先（无关的旧分支）/ git 判不了 ⇒ 不记（fail-open，与审计 known=false 同宽）；
 *   ④ 提交面 = `git diff --name-only <基点>..<HEAD>`（在该 worktree 里问）。
 *   审计已记下同一个 HEAD 的仓 ⇒ 不重复（审计那条已够）。
 *
 * why 在**结算那一刻**发现（而不是关单那一刻再找）：worker 的交付分支随后会被父会话合并 + 清理
 *   （mission_38 的 worktree 并回后就删了）⇒ 关单时再找就找不到；与 recordDeliveryEvidence 同一条理由。
 */
export function discoverContractDeclaredExtraRepoDeliveries(input: {
  readonly taskId: string;
  readonly verificationCommands: readonly string[];
  readonly extraRwChanges: readonly TaskDeliveryExtraRwChange[];
  readonly runGit: (args: readonly string[], cwd: string) => DeliveryLineageGitResult;
  readonly logger?: (line: string) => void;
}): {
  readonly deliveries: readonly MissionExtraRepoDelivery[];
  readonly skipped: readonly string[];
} {
  const deliveries: MissionExtraRepoDelivery[] = [];
  const skipped: string[] = [];
  const log = input.logger ?? ((): void => {});
  // 已登记附加仓（按仓去重）：基点不是合法提交号的仓不参与（没有基点就没有「相对基点的新提交」）。
  const repos: { readonly repo: string; readonly baseline: string; readonly auditHeads: Set<string> }[] = [];
  for (const change of input.extraRwChanges) {
    const repo = change.repo.trim();
    const baseline = change.headCommitFrom?.trim() ?? '';
    let entry = repos.find((item) => item.repo === repo);
    if (!entry) {
      if (!/^[0-9a-f]{7,64}$/i.test(baseline)) continue;
      entry = { repo, baseline, auditHeads: new Set<string>() };
      repos.push(entry);
    }
    const auditHead = change.headCommitTo?.trim() ?? '';
    if (/^[0-9a-f]{7,64}$/i.test(auditHead)) entry.auditHeads.add(auditHead);
  }
  if (repos.length === 0) return { deliveries, skipped };
  const targets = extractContractCdTargets(input.verificationCommands);
  if (targets.length === 0) return { deliveries, skipped };

  const run = (args: readonly string[], cwd: string): DeliveryLineageGitResult => {
    try {
      return input.runGit(args, cwd);
    } catch (error) {
      return { status: null, stderr: `runGit 抛错：${describe(error)}` };
    }
  };
  const gitOut = (args: readonly string[], cwd: string): string | null => {
    const result = run(args, cwd);
    return result.status === 0 ? (result.stdout ?? '').trim() : null;
  };
  /** 仓主目录：`--git-common-dir` 在主检出里是相对的 `.git`、在 linked worktree 里是绝对路径 ⇒ 归一到「.git 所在目录」。 */
  const repoHomeOf = (cwd: string): string | null => {
    const out = gitOut(['rev-parse', '--git-common-dir'], cwd);
    if (!out) return null;
    const absolute = out.startsWith('/') ? out : `${cwd.replace(/\/+$/, '')}/${out}`;
    return absolute.replace(/\/\.git\/?$/, '').replace(/\/+/g, '/') || null;
  };

  const repoHomes = new Map<string, string | null>();
  const repoTops = new Map<string, string | null>();
  for (const target of targets) {
    const top = gitOut(['rev-parse', '--show-toplevel'], target);
    const home = repoHomeOf(target);
    if (!top || !home) {
      skipped.push(`任务 ${input.taskId}：合同验收命令声明的工作位 ${target} 不是 git 仓（或 git 不可用）⇒ 不发现`);
      continue;
    }
    for (const entry of repos) {
      if (!repoHomes.has(entry.repo)) repoHomes.set(entry.repo, repoHomeOf(entry.repo));
      if (!repoTops.has(entry.repo)) repoTops.set(entry.repo, gitOut(['rev-parse', '--show-toplevel'], entry.repo));
      // 同一个仓（git-common-dir 相同）且不是主检出自己（toplevel 不同）⇒ 这是一份 linked worktree。
      if (repoHomes.get(entry.repo) !== home || repoTops.get(entry.repo) === top) continue;
      const head = gitOut(['rev-parse', 'HEAD'], top);
      if (!head || !/^[0-9a-f]{7,64}$/i.test(head)) {
        skipped.push(`任务 ${input.taskId}：附加仓 ${entry.repo} 的合同工作位 ${top} 读不出 HEAD ⇒ 不发现`);
        continue;
      }
      if (head === entry.baseline) continue; // 没有新提交 ⇒ 不是一条附加仓交付。
      const ancestry = run(['merge-base', '--is-ancestor', entry.baseline, head], top);
      if (ancestry.status !== 0) {
        skipped.push(
          `任务 ${input.taskId}：附加仓 ${entry.repo} 的合同工作位 ${top}（HEAD ${head}）` +
            (ancestry.status === 1
              ? `不从登记基点 ${entry.baseline} 长出来 ⇒ 不归属本单，不记`
              : `相对登记基点 ${entry.baseline} 的血统判不了 ⇒ 不记`)
        );
        continue;
      }
      if (entry.auditHeads.has(head)) continue; // 审计那条已经记下同一个 HEAD。
      const diff = gitOut(['diff', '--name-only', '--no-renames', `${entry.baseline}..${head}`], top) ?? '';
      const committedPaths = diff.split('\n').map((line) => line.trim()).filter((line) => line.length > 0).sort();
      deliveries.push({
        taskId: input.taskId,
        repo: entry.repo,
        headCommitFrom: entry.baseline,
        headCommitTo: head,
        committedPaths,
        known: true,
        attributable: true,
        detail: `合同验收命令声明的工作位 ${top}`,
      });
      log(
        `[task-service] 附加仓交付按合同工作位发现（${input.taskId}）：${entry.repo} 基点 ${entry.baseline} → ${head}` +
          `（${committedPaths.length} 条提交路径；工作位 ${top}）`
      );
    }
  }
  return { deliveries, skipped };
}

/**
 * 从验收命令里抠 `cd <绝对路径>` 的目标（去重；顺序保留）。只认字面绝对路径：`$VAR` / `~` / 相对路径
 * 抠不出来 ⇒ 调用方按「没声明」处理（不猜、不展开）。
 * `cd` 必须在**命令位**——三种前导（@since task_1798324586347_6 补多行/复合形态；此前只有 ②，多行第二行的 cd、
 * `then cd` 都抠不出 ⇒ 派单预检少授权、worker 合法 cd 的目标被判合同外）：
 *   ① 行首——`m` 标志让 `^` 认每一行的开头（裸换行就是 shell 的分隔符）；
 *   ② 分隔符 `;` `&&` `||` `|` `(` `{` 之后；
 *   ③ ②/① 之后再接保留字 `then` / `do` / `else`（`if …; then cd /x`、`for …; do cd /x`）。
 *      保留字自身必须先在命令位——`echo "then cd /x"` 里的 then 不是关键字，不抠。
 * `echo cd /x` 里的 cd 不是命令，不抠。选 `m` 标志而非逐行扫描：一行改动、`matchAll` 语义不变，
 * 单行输入结果逐字节不变（真实合同 1242 份 registry/delivery、10198 条验收命令新旧对照零差异，
 * 见 reports/weak-model/task_1798324586347_6.md）。
 */
export function extractContractCdTargets(commands: readonly string[]): readonly string[] {
  const targets: string[] = [];
  const pattern = /(?:^|[;&|({])\s*(?:\b(?:then|do|else)\s+)?cd\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|([^\s&|;<>()"'\\]+))/gm;
  for (const command of commands) {
    for (const match of command.matchAll(pattern)) {
      const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
      if (!raw.startsWith('/')) continue;
      const normalized = `/${raw.replace(/\/+/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')}`;
      if (normalized !== '/' && !targets.includes(normalized)) targets.push(normalized);
    }
  }
  return targets;
}

// ============================================================================
// 瞬时过载（503）退避重试（@since task_1797546021157_1 · 2026-12-18 事故）
// ============================================================================

/**
 * 瞬时过载退避的**初始等待**（毫秒）—— 第一次退避等这么久。
 *
 * why 2s：上游过载通常几秒到几十秒内自愈（真机事故：五条任务在同一分钟内连撞）；
 *   等太久白等一轮执行位，等太短就是空转。
 */
export const TRANSIENT_OVERLOAD_BACKOFF_BASE_MS = 2_000;

/**
 * 退避**倍率**（指数底数）—— 第 n 次退避 = 初始等待 × 倍率^(n−1)。
 *
 * why 指数：连续撞同一口过载闸门时，等待要逐次拉长（线性增长会被上游一波波打穿）。
 */
export const TRANSIENT_OVERLOAD_BACKOFF_MULTIPLIER = 2;

/**
 * 单次等待的**封顶**（毫秒）—— 数据不许无限增长（上游建议值同样受它封顶）。
 *
 * why 60s：单次等超过一分钟就不是「退避」而是「挂死」；真要等更久应该让**预算**耗尽后
 *   如实失败，而不是无声地睡一小时。
 */
export const TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS = 60_000;

/**
 * 抖动比例（±20%）—— 避免同一波任务同时醒来、再次同时撞上上游。
 *
 * why 需要抖动：五条任务是**同时**被派下去的 ⇒ 不抖动就是同一毫秒齐步重试。
 */
export const TRANSIENT_OVERLOAD_BACKOFF_JITTER_RATIO = 0.2;

/**
 * 退避重试的**次数上限**（最多重试 5 次 ⇒ 总 spawn 尝试 ≤ 6 次）。
 *
 * why 有上限：退避是「等上游自愈」，不是无限重试；次数用尽 ⇒ 按既有路径如实失败。
 */
export const TRANSIENT_OVERLOAD_MAX_RETRIES = 5;

/**
 * 会话留痕的 step 标签（task_run 会话面）—— 每一次退避都记一条。
 */
export const TRANSIENT_OVERLOAD_RETRY_STEP_LABEL = '瞬时503退避';

/**
 * 退避时长的**纯计算入参**（@since task_1797546021157_1）—— 不碰时钟、不碰 IO。
 */
export interface TransientOverloadBackoffInput {
  /** 第几次退避（1 起；调用方给的是「已经退避过几次 + 1」）。 */
  readonly attempt: number;
  /** 上游建议的等待（毫秒）；上游没给就没有这个字段。 */
  readonly retryAfterMs?: number;
  /** 抖动随机源（0–1）；缺省 0.5（= 不抖动）。 */
  readonly random?: number;
  /** 初始等待（毫秒）；缺省 = {@link TRANSIENT_OVERLOAD_BACKOFF_BASE_MS}。 */
  readonly baseMs?: number;
  /** 单次等待封顶（毫秒）；缺省 = {@link TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS}。 */
  readonly maxWaitMs?: number;
}

/** 退避时长的**纯计算结果**（@since task_1797546021157_1）。 */
export interface TransientOverloadBackoffPlan {
  /** 本次等待时长（毫秒；已封顶、已含抖动）。 */
  readonly waitMs: number;
  /** 等待来源：上游建议（优先采纳）/ 本地退避。 */
  readonly source: 'upstream_retry_after' | 'local_backoff';
}

/**
 * 瞬时过载退避的**纯计算**（@since task_1797546021157_1）—— 不碰时钟、不碰 IO、单测可直接钉。
 *
 * 口径：
 *   - **上游建议优先**：事件带 `retryAfterMs` 时**直接采纳**（同样受 60s 封顶）。
 *     why 不给它加抖动：上游已经说了「多久后来」，再抖 ±20% 反而可能撞在它不建议的时刻上；
 *     抖动是给**我们自己猜**的等待用的。
 *   - 否则走**本地退避**：初始 2s × 倍率 2^(n−1)，单次封顶 60s，再叠 ±20% 抖动。
 *
 * why 纯函数：退避时序是本单最容易写错的地方（封顶、抖动、上游优先三条）⇒ 必须能单独钉住。
 */
export function planTransientOverloadBackoff(
  input: TransientOverloadBackoffInput
): TransientOverloadBackoffPlan {
  const attempt = Math.max(1, Math.floor(input.attempt));
  const maxWaitMs = Math.max(0, input.maxWaitMs ?? TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS);
  const upstream = input.retryAfterMs;
  if (upstream !== undefined && Number.isFinite(upstream) && upstream > 0) {
    return {
      waitMs: Math.min(Math.floor(upstream), maxWaitMs),
      source: 'upstream_retry_after',
    };
  }
  const baseMs = Math.max(0, input.baseMs ?? TRANSIENT_OVERLOAD_BACKOFF_BASE_MS);
  const grown = baseMs * TRANSIENT_OVERLOAD_BACKOFF_MULTIPLIER ** (attempt - 1);
  const capped = Math.min(grown, maxWaitMs);
  const random = input.random ?? 0.5;
  const factor = 1 + (random * 2 - 1) * TRANSIENT_OVERLOAD_BACKOFF_JITTER_RATIO;
  return {
    waitMs: Math.max(0, Math.round(capped * factor)),
    source: 'local_backoff',
  };
}

/**
 * 瞬时过载退避的**可注入参数**（@since task_1797546021157_1）—— 缺省 = 合同口径。
 *
 * why 可注入：单测不真睡（把 `baseMs` 调小 + 注入 `sleep`），生产口径不变。
 */
export interface TransientOverloadRetryOptions {
  /** 初始等待（毫秒）；缺省 = {@link TRANSIENT_OVERLOAD_BACKOFF_BASE_MS}（2s）。 */
  readonly baseMs?: number;
  /** 单次等待封顶（毫秒）；缺省 = {@link TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS}（60s）。 */
  readonly maxWaitMs?: number;
  /** 抖动随机源（0–1）；缺省 = Math.random。 */
  readonly random?: () => number;
  /**
   * 等待实现（毫秒 → Promise<boolean>）；返回 false = 等待期间被中止。
   * 缺省 = 可中止的 setTimeout 等待。
   */
  readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<boolean>;
}

/**
 * 交付点验信号（@since task_1798251146645_4）—— 合同 deliverables 逐条核对工作树。
 *
 * 背景（本单要防的事故）：worker 只交付了合同 deliverables 里的一类文件却照样 completed
 *   过审（2026-12-26 01:24 minimax run：仅 9 事件即 settle、交付只实现 1 类）⇒ 缺失
 *   **无人知晓**。本单在 completed 收尾判定处加**点验信号**：逐条核对声明的交付物在不在
 *   工作树里，缺失 ⇒ 留点验信号（mission 检查点 + 日志）。
 *
 * 纪律（SPEC 原文口径）：
 *   ① 只加信号，不改完成判定语义 —— completed 判定本身一字不动，信号只走审计留痕 + 日志；
 *   ② 信号消费另立单，本单不做（不据此改判定 / 不发 Notice / 不拒交付）；
 *   ③ deliverables 为空 / 无可识别路径形态 ⇒ 零信号零开销（报告返回 null，不写任何键）；
 *   ④ 存在性探测判不了（窄口未接 / 抛错）⇒ fail-open：按「在位」处理，绝不因信号逻辑
 *      改变任务终态（同占位形态 fail-open 先例 task_1797504099445_16）。
 *
 * 提取口径与派单预检**同源**（gateway 的 extractDeliverablePaths：DELIVERABLE_PATH_TOKEN
 * 家族 + 占位形态路径）—— 同一份合同两层看到同一批 token（scripts/stratix-dispatch.py
 * 跨语言同口径先例）。占位形态路径按已知目录前缀归口探测（task_1797514271846_72 同款）。
 */

/**
 * 工作树存在性探测窄口（缺省由组合根在装配处自建 Node 直连实现，同 `dispatchPolicy` /
 * `cliEnvManifest` 纪律 —— Node 侧事实源在装配处自建注入，本模块不吃 node:fs）。
 * 单测注入假探针钉信号三类，不碰真盘。
 */
export interface DeliverableExistenceProbe {
  /**
   * 路径在不在工作树里。命中口径：文件存在即命中；目录前缀（占位归口 / 尾缀目录）按
   * 「目录存在且非空」命中（「或按模式命中」的原文口径）。抛错 ⇒ 接线层 fail-open。
   */
  readonly exists: (workspaceCwd: string, relPath: string) => boolean;
}

/** 一次点验的结论。missing 非空才成报告；无可识别交付物 / 全部在位 ⇒ null（零信号）。 */
export interface DeliverableCheckpointReport {
  /** 声明的交付物（提取口径同派单预检）。 */
  readonly declared: readonly string[];
  /** 工作树里找不到的声明路径（占位形态按已知目录前缀归口探测，报告仍报声明原文）。 */
  readonly missing: readonly string[];
}

/**
 * 探测目标归口（报告仍报声明原文）：
 *   占位形态路径（`reports/weak-model/task_<id>.md`）⇒ 已知目录前缀（`reports/weak-model`）；
 *   其余 ⇒ 字面（文件存在即命中；目录按「存在且非空」命中 —— 探测壳口径）。
 *
 * why 不折尾缀 glob：deliverables 文本里 glob 形态根本提不出来（DELIVERABLE_PATH_TOKEN
 *   字符类不含 `*`，isRecognizablePath 也拒 `*.md` / `**` 段）—— glob 折叠只属写范围合同
 *   （allowedPaths）的授权面，点验面没有这摞输入，不做死代码。
 */
const deliverableProbeTargetOf = (declaredPath: string): string => {
  // 尾斜杠剥掉再探测：目录条目（`reports/perf/`）与裸目录前缀给探测壳的都是干净相对路径
  //   （existsSync / readdirSync 对两种形态结论一致，但探测窄口的假件与实现都只认一种）。
  const target = isPlaceholderPath(declaredPath)
    ? placeholderDirectoryPrefix(declaredPath) ?? declaredPath
    : declaredPath;
  return target.replace(/\/+$/, '');
};

/**
 * 逐条核对声明的交付物在不在工作树里（completed 收尾的点验判定本体，零 I/O）。
 *
 * @param deliverables 合同 deliverables 文本（mission brief；无 ⇒ null）
 * @param workspaceCwd 工作树根（租约不在 ⇒ null：没有可核对的对象，不猜）
 * @param probe 存在性探测窄口；未接 ⇒ 判不了 ⇒ null（不报缺失，fail-open）
 * @returns 缺失清单报告；无可识别交付物 / 探测不了 / 全部在位 ⇒ null
 */
export function inspectDeliverableCheckpoints(
  deliverables: unknown,
  workspaceCwd: string | undefined,
  probe?: DeliverableExistenceProbe,
): DeliverableCheckpointReport | null {
  if (typeof deliverables !== 'string' || deliverables.trim().length === 0) return null;
  // 只点**写语义**这一摞（splitDeliverablePaths(...).writePaths）：deliverables 文本里的
  //   「参考 docs/X.md / 先读 Y.md」是读语义路径，不是要交付的东西 —— 点验读路径会把
  //   合法的参考引用误报成缺失（与派单预检判 allowedPaths 覆盖用的是同一把尺）。
  const declared = splitDeliverablePaths(deliverables).writePaths;
  if (declared.length === 0) return null;
  if (workspaceCwd === undefined || workspaceCwd.trim().length === 0) return null;
  if (probe === undefined) return null; // 没接窄口 ⇒ 判不了 ⇒ 不写信号（零开销路径）
  const missing: string[] = [];
  for (const declaredPath of declared) {
    let found = true; // fail-open：单条探测抛错按「在位」处理
    try {
      found = probe.exists(workspaceCwd, deliverableProbeTargetOf(declaredPath));
    } catch {
      found = true;
    }
    if (!found) missing.push(declaredPath);
  }
  if (missing.length === 0) return null;
  return { declared, missing };
}

export function createTaskService(deps: TaskServiceDeps): TaskService {
  const logger = deps.logger ?? ((): void => { /* 缺省静默 */ });

  const reportRoundUsage = (
    taskId: string,
    round: number,
    usage: TransportUsage | undefined,
    model: string | undefined,
  ): void => {
    const report = deps.onPullRoundUsage;
    if (report === undefined || usage === undefined) return;
    try {
      report({
        taskId,
        round,
        inputTokens: usage.input,
        ...(usage.cached !== undefined ? { cachedTokens: usage.cached } : {}),
        outputTokens: usage.output,
        ...(model !== undefined ? { model } : {}),
        at: Date.now(),
      });
    } catch (error) {
      logger(
        `[task-service] usage 落账上报失败（任务=${taskId}）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  };

  /**
   * 派单 prompt 的**上下文头**（@since v3.3，task_1797477892077_1 · 三层分域备忘录）。
   *
   * 两块**各自独立**、并列注入：
   *   - 战场现状块（`provideContext` ⇒ `<stratix-context>`）；
   *   - 备忘录块（`provideMemoContext` ⇒ `<stratix-memo>`，可见性矩阵在渲染层裁定）。
   *
   * why 合成一个字符串而不是各占一个参数位：prompt 拼装器（@stratix-rts/task-engine 的
   *   buildTaskPrompt）没有「第三个上下文块」的参数位，而**本单不碰那个包**（packages/ 在写域外）
   *   ⇒ 两块各自是完整带标签的块，合成一段拼进去不改变任何一块的形状与语义。
   * why 两块互不影响：各自的 resolve 各自吞错降级（缺一块不影响另一块），
   *   且开关互相独立（战场现状块关掉不影响备忘录块，反之亦然）。
   */
  const buildDispatchContextBlock = (
    characterId: string,
    taskId: string,
    instanceId: string | null | undefined,
  ): string | undefined => {
    const parts = [
      resolveStratixContextBlock(deps.provideContext, characterId, logger),
      resolveMemoContextBlock(deps.provideMemoContext, logger, {
        characterId,
        taskId,
        instanceId,
      }),
    ].filter((part) => part.length > 0);
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  };

  /**
   * 终态转换处的**工作区回收触发**（@since task_1797234245337_42 / mission_1797125675369_6）。
   *
   * why 是 fire-and-forget：回收是**旁路**（快照 + 删盘），不该绑架任务收尾 ——
   *   失败只记日志，绝不改写任务终态（与 persistTask / onTaskSettled 同一纪律）。
   * why 只在**有工作区**的任务上触发：没有工作区的任务不必去读登记处（省一次 IO）。
   *
   * 四个触发器（SPEC「修复」四条）：
   *   - completed：编组收口（复核 / 合并完成）后由回收端口裁决；
   *   - failed：验尸信息入库且 R2 决策落地后才回收（postMortemRequired 标出「本次失败该验尸」）；
   *   - cancelled：即时回收；
   *   - miss：失联 ⇒ 进对账名单（由跨重启对账那一单向本端口发起）。
   */
  const triggerWorkspaceReclaim = (
    task: CharacterTask,
    trigger: WorkspaceLifecycleTrigger,
    options: { readonly postMortemRequired?: boolean } = {}
  ): void => {
    const port = deps.workspaceReclaim;
    if (!port) return;
    if (!task.workspace) return;
    void port
      .reclaimOnTerminal({
        taskId: task.id,
        trigger,
        missionId: task.missionId ?? null,
        ...(options.postMortemRequired !== undefined
          ? { postMortemRequired: options.postMortemRequired }
          : {}),
      })
      .catch((error: unknown) => {
        logger(`[task-service] 工作区回收触发失败（${task.id}/${trigger}）：${describe(error)}`);
      });
  };
  const defaultTimeoutMs = deps.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
  /**
   * 任务的**有效硬超时**（@since task_1797213020364_51）—— 兜底巡检与 `executionOptionsFor`
   *   共用的同一份账：缺省任务覆盖 `defaultTimeoutMs`，0 / 负数 / 非有限 = 无硬超时（Infinity，
   *   巡检对它永不收尸）。与 transport 实际拿到的 `timeoutMs` 同源，兜底不会早于 runtime 到点。
   */
  const effectiveDeadlineMs = (task: CharacterTask): number => {
    const timeoutMs = task.timeoutMs ?? defaultTimeoutMs;
    return Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Number.POSITIVE_INFINITY;
  };
  /**
   * 任务的**绝对硬超时到期时刻**（epoch ms；@since task_1797517762540_100 · B-2）——
   *   runtime 墙钟与兜底巡检（reapTimedOutTasks）共用**同一个**时刻。
   *
   * why 必须是绝对时刻：两个计时器各自的锚点不同（runtime 墙钟自 spawn 起算、兜底巡检自
   *   `task.startedAt` 起算）⇒ 到期时刻差一个开工间隙（真机 t76 实测 3.457s）⇒ **早到的那个**
   *   把墙钟杀记成取消（翻转守卫因此必然不触发）。对齐到同一个绝对时刻 ⇒ 两边到点同一拍。
   *
   * 口径：锚点取**状态面**的 `task.startedAt`（开工时刻）—— 兜底巡检用的就是它 ⇒ 两边同源；
   *   没有 startedAt（还没开工）/ 无硬超时（0 / 负数 / 非有限 ⇒ Infinity）⇒ undefined
   *   （调用方不传 ⇒ 传输层回退「spawn 时刻 + timeoutMs」，既有口径逐字不变）。
   */
  const absoluteDeadlineAt = (
    taskId: string,
    instanceId?: ProjectInstanceId,
  ): number | undefined => {
    // 跨副本（@since task_1798725039410_7）：那条任务不在 live store 里时按副本取它的锚点
    //   （否则跨副本延墙钟会因「算不出到期时刻」被拒成 no-deadline —— 假拒）。
    const live =
      instanceId === undefined ? coreTaskById(taskId) : coreTaskByIdInInstance(taskId, instanceId);
    if (!live || typeof live.startedAt !== 'number') return undefined;
    const deadline = effectiveDeadlineMs(live);
    if (!Number.isFinite(deadline)) return undefined;
    return live.startedAt + deadline;
  };
  const askedTimeoutMs = deps.questionTimeoutMs;
  const questionTimeoutMs =
    askedTimeoutMs !== undefined && Number.isFinite(askedTimeoutMs) && askedTimeoutMs > 0
      ? askedTimeoutMs
      : DEFAULT_QUESTION_TIMEOUT_MS;
  const executionOptionsFor = (
    task: CharacterTask,
    /** 本轮 spawn 命中的车道画像（@since task_1798366434405_50）；不传 / null = 无车道 ⇒ 车道层不干预。 */
    lane?: LaneRule | null
  ): Pick<
    SpawnOptions,
    | 'timeoutMs'
    | 'idleTimeoutMs'
    | 'provisionTimeoutMs'
    | 'thinkingGraceMs'
    | 'maxOutputEvents'
    | 'budgetOverflowGraceMs'
    | 'timeoutDeadlineAt'
    | 'extraWritableDirs'
  > => {
    const idleTimeoutMs = task.idleTimeoutMs ?? deps.idleTimeoutMs;
    // —— 输出事件预算（@since task_1798366434405_50 · 预算可配置）——
    //   优先级照 idleTimeoutMs 同一条链：任务显式值（派单合同）> 车道画像（按 character 命中）
    //   > 服务级 deps > 不限。车道表当前**不设**本键 ⇒ 不配时维持现值（行为不变）。
    //   预算不随 timeout 缩放（绝对事件数）；与墙钟各自独立生效。
    const maxOutputEvents = task.maxOutputEvents ?? lane?.maxOutputEvents ?? deps.maxOutputEvents;
    // —— 未成形宽限窗（@since task_1798366434405_50）——
    //   预算到顶且交付未成形 ⇒ 不即刻击杀，给有限窗口落盘收尾。
    //   服务级缺省 60s；给 0 / 非正数 = 不启用 ⇒ 键缺省不设，传输层即刻击杀语义逐字不变。
    const askedGraceMs = deps.budgetOverflowGraceMs;
    const budgetOverflowGraceMs =
      askedGraceMs !== undefined && Number.isFinite(askedGraceMs) && askedGraceMs > 0
        ? askedGraceMs
        : askedGraceMs === undefined
          ? DEFAULT_BUDGET_OVERFLOW_GRACE_MS
          : undefined;
    // —— 静默思考期宽限（@since task_1798219418614_44 · R2）——
    //   思考期 = 首个真实输出之前的那段静默（模型摸底期）；那段静默**不计入 idle**。
    //   服务级缺省 900s（15 分钟）；车道画像在四个 spawn 点按「车道值 > 本值」覆盖。
    //   传输层口径：缺省 / 非正数 = 不启用 ⇒ 键缺省不设时看门狗判死口径逐字不变。
    const thinkingGraceMs = deps.thinkingGraceMs ?? DEFAULT_THINKING_GRACE_MS;
    // —— 绝对到期时刻（B-2）—— 墙钟与兜底巡检同一拍（口径见 absoluteDeadlineAt）。
    //   没有开工时刻 / 无硬超时 ⇒ 这个键不存在 ⇒ 传输层回退「spawn 时刻 + timeoutMs」（既有口径不变）。
    const deadlineAt = absoluteDeadlineAt(task.id);
    // —— 附加可写仓（@since task_1797877158370_79）——
    //   来源 = 任务合同的 `workspace.extraRwPaths`（派单入参 workspace.extra_rw_paths
    //   → TaskWorkspaceSpec.extraRwPaths → core 的 task.assign 原样带过 → 任务快照）。
    //   这里把它翻成传输层的 `extraWritableDirs`，cli-transport 的 runtime 据此在 bwrap
    //   bind 清单里给那些仓各开一个可写洞（worker 在里面 git switch / commit 不撞只读根）。
    //   **缺省不物化**：合同没声明 ⇒ 这个键不出现 ⇒ 沙箱 bind 清单逐字不变（零回归）。
    const extraRwPaths = task.workspace?.extraRwPaths;
    return {
      timeoutMs: task.timeoutMs ?? defaultTimeoutMs,
      ...(deadlineAt !== undefined ? { timeoutDeadlineAt: deadlineAt } : {}),
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      // —— 受理段窗口（@since task_1798591680085_7）——
      //   任务合同的 provision_timeout_ms（task.provisionTimeoutMs，core 原样带过）⇒
      //   per-task 展开；provision-timeout 包装层在逐轮 spawn 时优先取它（工厂级包装
      //   拿不到任务，per-task 值只有 spawn options 带得进来）。缺省（任务没点名）=
      //   这个键不存在 ⇒ 包装层回落服务级缺省 120000ms，判死口径逐字不变。
      //   不做车道画像 / 服务级 deps 通道：本单合同只要求 per-task 显式值（最小面）。
      ...(task.provisionTimeoutMs !== undefined
        ? { provisionTimeoutMs: task.provisionTimeoutMs }
        : {}),
      ...(thinkingGraceMs !== undefined ? { thinkingGraceMs } : {}),
      ...(maxOutputEvents !== undefined ? { maxOutputEvents } : {}),
      ...(budgetOverflowGraceMs !== undefined ? { budgetOverflowGraceMs } : {}),
      ...(extraRwPaths !== undefined && extraRwPaths.length > 0
        ? { extraWritableDirs: [...extraRwPaths] }
        : {}),
    };
  };
  /**
   * 派发 cwd 供给口（@since v3.44，task_166）：缺省恒 undefined（M0 行为不变）。
   * 每轮派发现问一次 —— 活跃实例可在两次派发之间换（取值点见 dispatch-cwd.ts）。
   */
  const cwdProvider = deps.cwdProvider ?? defaultDispatchCwdProvider;
  /**
   * 交付血统台账 + 探针（mission_1797133068050_9）—— 编组任务关单前问血统的**证据源**。
   * 台账随本服务实例活着（有界，见 MissionDeliveryLineageLedger）；证据在角色任务完成时记入。
   */
  const deliveryLineageLedger = new MissionDeliveryLineageLedger();
  const deliveryLineageProbe =
    deps.deliveryLineageProbe ??
    createGitDeliveryLineageProbe({
      cwd: () => resolveDispatchCwd(cwdProvider, logger),
      logger,
    });
  // 附加仓血统探针（@since task_1798317732446_1 · mission_38）：按附加仓路径逐仓问主链。
  //   主仓探针的 cwd 是派发 cwd —— 附加仓的提交在主仓里不存在 ⇒ 必判「判不了」⇒ 静默失明。
  const extraRepoDeliveryLineageProbe =
    deps.extraRepoDeliveryLineageProbe ?? createGitExtraRepoDeliveryLineageProbe({ logger });
  // 附加仓交付事实的**恢复快照**（@since task_1798324582331_4 · 重启不退化）：
  //   注入口有货就用注入的（同步口，逐次问）；否则创建期问一次缺省读口（读登记处的
  //   deliveryAudit.extraRwChanges —— GC / 回收不动审计 ⇒ 重启后证据还在），把异步读盘
  //   在创建期做掉，守门（同步）只读快照。读不到（渲染层 / 无登记 / 读炸）⇒ null = 不恢复，
  //   行为与此前逐字一致；读到了也只在内存台账没有该编组条目时兜底（台账优先，新鲜度不倒挂）。
  let recoveredExtraRepoFacts: ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null = null;
  const extraRepoDeliveryFacts = (): ReadonlyMap<string, readonly MissionExtraRepoDelivery[]> | null =>
    deps.extraRepoDeliveryFacts ? deps.extraRepoDeliveryFacts() : recoveredExtraRepoFacts;
  if (!deps.extraRepoDeliveryFacts) {
    void readExtraRepoDeliveryFactsFromRegistry(deps.getState().tasks ?? []).then((facts) => {
      try {
        deps.onExtraRepoDeliveryFactsRecovered?.(facts);
      } catch (error) {
        logger(`[task-service] 附加仓交付恢复观测口抛错：${describe(error)}`);
      }
      if (facts && facts.size > 0) recoveredExtraRepoFacts = facts;
    });
  }
  // 收尾台账（@since task_1797631872009_1）：组合根注入了端口才登记（渲染侧 / 单测
  //   不给 ⇒ 不登记，行为与此前逐字一致）。核心两件事：
  //   ① 写口 —— core 的终态迁移经它落一行（<dataDir>/mission-settlements.jsonl，只追加）；
  //   ② 读口 —— 聚合关单门对「被名册挤出」的子任务问它（有收尾记录 ⇒ 已结算；没有 ⇒ 仍挡门）。
  // why 在服务创建时登记：台账住在**服务侧**（端口由组合根创建后注入 —— Node 落盘实现
  //   带 fs 静态 import，不能由本文件直接创建，见 deps 注释），而 mission manager 在
  //   组合根里构造 —— 两者不在同一条构造链上（与上面血统守门登记处同一条理由）。
  // 旧档回填：seed（快照里早已终态的任务）创建台账时按「先创建先记」补进账本，
  //   已有的键不重复追加 —— 存量挤出子任务才有放行证据。
  if (deps.missionSettlementLedger) {
    const settlementLedger = deps.missionSettlementLedger;
    setMissionSettlementLedger(settlementLedger);
  }
  // 登记守门：core 的关单守门端口缺省时问登记处（见 core/mission/lineage.ts 的登记处说明）。
  // why 在服务创建时登记：证据与 git 探针住在**服务侧**，而 mission manager 在组合根里构造 ——
  //   两者不在同一条构造链上（组合根不在本次改动范围内）。
  //
  // 附加仓维度（@since task_1798317732446_1 · mission_1798297965352_38）：守门是 completeMission 的**单点**，
  //   显式关单（stratix_mission_complete）/ 豁免重评（mission-exempt-settle 的读面与 merge 回调）/
  //   血统重评（reevaluateDeliveryLineage）三条路都必经这里 ⇒ 附加仓越线并进同一份 verdict，
  //   「主仓纯报告豁免」就掩盖不了附加仓未并回的代码交付。结算那一刻 noteDeliveryLineageOnSettle
  //   也吃这同一份 verdict ⇒ 附加仓越线自动落「交付血统检查：」检查点，并回后两条读面重评都能接上。
  //   合并纪律：主仓 verdict 的 ok / violations / skipped / onMaster / onExternalHome **原样保留**，
  //   只把附加仓的越线追加进 violations、判不了的追加进 skipped（两份判据各自单源，这里只合并）。
  setMissionDeliveryLineageGuard((mission) => {
    const main = evaluateMissionDeliveryLineage(
      deliveryLineageLedger.forMission(mission.id),
      deliveryLineageProbe,
    );
    const extraDeliveries = deliveryLineageLedger.extraRepoForMission(mission.id);
    if (extraDeliveries.length === 0) {
      // 台账没有该编组的附加仓差量 ⇒ 问持久恢复（重启后台账清零，登记处审计里还有证据）。
      //   读不到 / 该编组没有持久条目 ⇒ return main（现状，不造噪声）；有 ⇒ 照内存台账同一
      //   条 evaluator + mergedLedger 路重评。**只并 violations、不并 skipped**（宁缺不噪声）。
      const restored = extraRepoDeliveryFacts();
      if (!restored || restored.size === 0) return main;
      const restoredDeliveries = restored.get(mission.id);
      if (!restoredDeliveries || restoredDeliveries.length === 0) return main;
      let mergedLedger: ReadonlyMap<string, string> | null = null;
      try {
        mergedLedger = deps.extraRepoMergedDeliveries?.() ?? null;
      } catch (error) {
        logger(`[task-service] 附加仓合并台账读口抛错（按没有账处理）：${describe(error)}`);
      }
      const extra = evaluateMissionExtraRepoLineage(restoredDeliveries, extraRepoDeliveryLineageProbe, mergedLedger);
      if (extra.violations.length === 0) return main;
      return {
        ...main,
        ok: false,
        violations: [...main.violations, ...extra.violations.map(toLineageViolationShape)],
      };
    }
    let mergedLedger: ReadonlyMap<string, string> | null = null;
    try {
      mergedLedger = deps.extraRepoMergedDeliveries?.() ?? null;
    } catch (error) {
      // 台账读口炸了 = 本次读不到账（按「没有账」处理）—— 不假绿，也不因读口故障把守门搞炸。
      logger(`[task-service] 附加仓合并台账读口抛错（按没有账处理）：${describe(error)}`);
    }
    const extra = evaluateMissionExtraRepoLineage(extraDeliveries, extraRepoDeliveryLineageProbe, mergedLedger);
    if (extra.violations.length === 0 && extra.skipped.length === 0) return main;
    return {
      ...main,
      ok: main.ok && extra.ok,
      violations: [...main.violations, ...extra.violations.map(toLineageViolationShape)],
      skipped: [...main.skipped, ...extra.skipped],
    };
  });
  // 登记**血统证据覆盖回写口**（@since mission_1798120739837_122）：并回成功那一刻，
  //   按**实际并入基线的末端提交**覆盖台账里那条证据 —— 父会话 rebase 后旧 sha 不在血统上，
  //   不覆盖回写就会让关单门误拒（真机 2026-12-24 两案：mission_97 / mission_34 R4）。
  // why 在服务创建时登记：台账住在**服务侧**，而「并回成功」发生在**网关的 MCP 工具层**
  //   （stratix_delivery_merge）—— 两者不在同一条构造链上（同守门登记处同一纪律）。
  setDeliveryLineageWriteback((input) => {
    const cwd = resolveDispatchCwd(cwdProvider, logger);
    if (!cwd) return false;
    const headCommit = resolveMergedDeliveryHead(input, cwd);
    if (!headCommit) return false;
    return deliveryLineageLedger.overwriteHeadCommit(input.taskId, headCommit);
  });
  // 预热 child_process（渲染层装载不到 ⇒ 探针恒「判不了」⇒ 守卫跳过校验，不误杀）。
  void loadSpawnSync();
  const manager = deps.taskManager;
  const expWeight = deps.expWeight ?? defaultExpWeight;
  /**
   * 限流熔断器（@since task_246）：**每个服务实例一条**（状态随实例活着，不跨进程共享）。
   * 参数可注入（单测注入可控时钟 —— 不真睡）。
   *
   * 配额分组（@since task_260）：**显式注入优先**（deps.rateLimitBreaker 给了就不看 env ——
   *   保证单测确定）；没给才读环境变量 STRATIX_RATE_LIMIT_QUOTA_GROUPS。
   */
  const baseBreakerOptions =
    deps.rateLimitBreaker ??
    rateLimitBreakerOptionsFromEnv(
      typeof process !== 'undefined' && process.env ? process.env : undefined
    );
  /**
   * 熔断器实际拿到的参数（@since task_1796755150215_15）：注入了持久化端口才并进去 ——
   *   没注入时**就是上面那份**（渲染侧 / 既有单测的参数对象原样透传，行为逐字不变）。
   */
  const breakerOptions: RateLimitBreakerOptions = {
    ...baseBreakerOptions,
    ...(deps.rateLimitBreakerPersistence
      ? { persistence: deps.rateLimitBreakerPersistence }
      : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
    /**
     * 观察态变化的**通知口**（@since mission_1797720454678_8）——
     *   「疑似永久不可用」与「恢复回岗」这两件事要送到**副驾 / owner** 面前。
     *
     * why 走 `deps.notify`：那是宿主给本服务的**用户可见通知**通道（与「角色当前离线」
     *   同一族）—— 通知要能被看见，光写日志只有运维看得见。
     */
    ...(deps.notify
      ? {
          onChannelHealthEvent: (event: ChannelHealthEvent): void => {
            const label = event.kinds.join(' / ');
            const text =
              event.type === 'channel_unavailable'
                ? `「${label}」连续 ${event.consecutiveFailures} 次心跳失败，疑似永久不可用（心跳仍在继续，恢复即回岗；派单可改道健康通道）`
                : `「${label}」心跳恢复，已回岗（此前连续失败 ${event.consecutiveFailures} 次）`;
            try {
              deps.notify?.(text);
            } catch (error) {
              logger(`[task-service] 通道观察态通知抛错：${describe(error)}`);
            }
          },
        }
      : {}),
  };
  const quotaGroups = breakerOptions.quotaGroups ?? [];
  if (quotaGroups.length > 0) {
    logger(
      `[task-service] 限流配额分组：${quotaGroups.map((group) => group.join('+')).join(',')}（共用熔断）`
    );
  }
  const breaker = createRateLimitBreaker(breakerOptions);

  /**
   * 熔断器的时钟（@since task_264）—— 与 breaker 内部用的是**同一个**。
   *
   * why 必须同源：读口（日志 / 快照）要把 `cooldownUntil`（绝对时刻）换算成
   *   「还剩多少毫秒」⇒ 必须用熔断器自己的时钟；拿 Date.now 换算，
   *   在注入了可控时钟的单测里会算出巨大值/负数 ⇒ 读出来的数是假的。
   */
  const breakerNow = breakerOptions.now ?? ((): number => Date.now());

  /**
   * 熔断观测日志（@since task_264）—— **只在宿主给了 logger 时**才打。
   *
   * why 单独一个口子而不是复用 `logger` 变量：熔断的两条观测日志是**结构化**的
   *   （kind / 分类 / 毫秒 / 任务号），是给读口与人看的现场记录；
   *   缺省静默 ⇒ Electron 渲染侧（不接 logger）行为**逐字不变**。
   */
  const logRateLimit = (line: string): void => {
    if (!deps.logger) return;
    deps.logger(line);
  };

  const rateLimitProbeModel = (kind: AgentKind, model: string | null): string | null =>
    kind === 'openclaw' && model !== null && model.trim().length > 0 ? model : null;
  const rateLimitProbeModelLabel = (model: string | null): string => model ?? 'default';
  const rateLimitProbeSpawnOptions = (input: {
    readonly model: string | null;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
  }): SpawnOptions => ({
    timeoutMs: input.timeoutMs,
    maxOutputEvents: RATE_LIMIT_HEARTBEAT_MAX_OUTPUT_EVENTS,
    signal: input.signal,
    ...(input.model !== null ? { model: input.model } : {}),
  });

  /**
   * 通道剩余冷却毫秒（@since task_264）—— 拿不到就返回 undefined（**不编 0**）。
   *
   * why 会拿不到：通道压根没开闸（closed ⇒ 没有冷却点），
   *   或这一轮结算被换代保护丢弃（迟到的旧终态）
   *   ⇒ 这时「剩余 0」是**假话**，日志里应写 unknown。
   */
  const cooldownRemainingMs = (kind: AgentKind, model?: string | null): number | undefined => {
    const view = breaker.stateOf(kind, model);
    if (view.cooldownUntil <= 0) return undefined;
    const remaining = view.cooldownUntil - breakerNow();
    return remaining > 0 ? remaining : undefined;
  };

  /**
   * 限流熔断的**只读快照**（@since task_264）—— 读口的唯一数据面。
   *
   * why 只投影不另存：分组是**配置**（回显），通道是**既有熔断器**的投影，
   *   `now` 是读这一刻的时刻 ⇒ 读口看到的永远是熔断器的真实状态。
   */
  const rateLimitSnapshot = (): TaskRateLimitSnapshot => ({
    quotaGroups: breaker.quotaGroups(),
    channels: breaker.list(),
    now: breakerNow(),
  });

  /**
   * **启动崩溃改道**的候选判据（@since task_1797989290139_1）—— 私有副本，只服务本环。
   * why 不 import gateway：判据件是引擎侧纯函数（角色改道 / 次数 / 文案单一出处），
   *   而候选池序 / 熔断窗 / 观察态 / 凭据门是 app 侧派单事实 —— gateway 的同名实现被
   *   tsconfig.app.json 排除（app 禁 import gateway），照语义抄一份，来源在注释里指名。
   */

  /** 池序（来源：gateway `policyPoolOrderOf` 的无 mission / 无 targetPool 子集）。 */
  const bootCrashPoolOrderOf = (policy: DispatchPolicy): readonly string[] => {
    const ordered: string[] = [];
    for (const pool of policy.priority.default ?? []) {
      if (policy.pools[pool] !== undefined && !ordered.includes(pool)) ordered.push(pool);
    }
    for (const pool of Object.keys(policy.pools).sort()) {
      if (!ordered.includes(pool)) ordered.push(pool);
    }
    return ordered;
  };

  /** 熔断窗 + 观察态判据（来源：gateway `breakerGateBlock` / `incidentLaneReason`；非 null = 不作候选）。 */
  const bootCrashBreakerBlock = (
    snapshot: TaskRateLimitSnapshot,
    kind: AgentKind,
    model?: string | null
  ): string | null => {
    const scopedModel = kind === 'openclaw' ? (model ?? undefined) : undefined;
    const channel = snapshot.channels.find(
      (item) => item.kinds.some((itemKind) => itemKind === kind) && item.model === scopedModel
    );
    if (channel === undefined) return null; // 没记录 = 通道没病 = 放行
    const view = channel.view;
    if (view.observation === 'unavailable' || view.unavailable === true) {
      return `lane_unhealthy：通道（${kind}）已被标注「疑似永久不可用」（连续心跳失败 ${view.heartbeatFailures} 次）—— 挪过去必被受理门拒，不作候选`;
    }
    if (view.observation === 'degraded' && view.nextHeartbeatAt > snapshot.now) {
      return `lane_unhealthy：通道（${kind}）心跳未到期（observation=degraded）—— 挪过去必被受理门以 heartbeat_pending 拒，不作候选`;
    }
    if (view.status !== 'open') return null;
    if (view.cooldownUntil - snapshot.now <= 0) return null;
    return `通道冷却中（至 ${view.cooldownUntil}）`;
  };

  /**
   * 凭据门（@since task_1797997653695_18 改走 deps 窄口 `cliEnvManifest`）——
   *   「kind ⇒ requiredEnv 列表」的 Node 侧派单事实由组合根注入（实现同源 gateway
   *   `requiredEnvForAssignment`）；返回的列表非空 = 该候选要被凭据判据挡下。
   * 窄口没挂 / 读口抛错 ⇒ 恒回空列表 = 候选判据按「凭据不可证」处理
   *   （与 R2「缺省不改道」口径一致，行为零漂移；fail-open 不猜表）。
   */
  const bootCrashRequiredEnv = (agentKind: AgentKind | null): readonly string[] => {
    const narrow = deps.cliEnvManifest;
    if (narrow === undefined || agentKind === null) return [];
    try {
      return narrow.requiredEnvForKind(agentKind);
    } catch (error) {
      logger(`[task-service] 启动崩溃改道凭据门读口抛错（按没挂处理 ⇒ 不因凭据挡候选）：${describe(error)}`);
      return [];
    }
  };

  /**
   * 改道候选枚举（按池序升序；判据全过才入选）—— **启动崩溃改道与车道预热改道共用的那一把尺子**
   *   （@since task_1798430768293_14 抽出来共用：池序 / 熔断窗 / 观察态 / 凭据门 / 可接判据只此一份）。
   *   惰性：策略 / 画像窄口任一没挂 ⇒ 恒空（**不改道**，不是「猜一个改」）。读口抛错 fail-open
   *   （同车道重试兜底，不猜池序）。
   *   池归属按**角色**解（core/capability 的共享解析器 resolveCharacterPool —— 与泵面同源）：
   *   角色绑了模型 ⇒ 取「<通道>+<模型>」那条记录的池；没绑模型 ⇒ 回退「同通道取池序最靠前
   *   那条记录」的既有折叠。
   * @param excludePinnedOnlyPools true = 跳过 `pinned-only` 池（只接钉死单与看图评审的池不接改道来的活；
   *   启动崩溃改道传 false 保持既有行为逐字不变）。
   */
  const rerouteCandidatesByPool = (
    task: CharacterTask,
    excludePinnedOnlyPools: boolean
  ): readonly { readonly characterId: string; readonly kind: AgentKind; readonly pool: string }[] => {
    let policyNarrow: { readonly policy: DispatchPolicy } | undefined;
    let capabilityNarrow: { readonly records: readonly CapabilityRecord[] } | undefined;
    try {
      policyNarrow = deps.dispatchPolicy?.get();
      capabilityNarrow = deps.capabilityStore?.load();
    } catch (error) {
      logger(`[task-service] 启动崩溃改道读口抛错（按没挂处理 ⇒ 不改道）：${describe(error)}`);
      return [];
    }
    if (policyNarrow === undefined || capabilityNarrow === undefined) return [];
    const policy = policyNarrow.policy;
    const poolOrder = bootCrashPoolOrderOf(policy);
    const rankOf = (pool: string): number => {
      const index = poolOrder.indexOf(pool);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    // 角色 ⇒ 池：**core/capability 的共享解析器**（resolveCharacterPool）—— 与泵面同源。
    //   口径两条：角色绑了模型 ⇒ 取「<通道>+<模型>」那条记录的池（**按记录绑池**）；
    //   没绑模型 ⇒ 回退「同通道取池序最靠前那条记录」的既有折叠。
    //   why 不再按通道折叠（@since task_1798447289537_53）：折叠会把同通道的所有角色
    //   塞进同一个池 —— openclaw 通道被 glm 池占住时，千问池在改道侧根本表达不出来。
    const state = deps.getState();
    const candidates: Array<{
      readonly characterId: string;
      readonly kind: AgentKind;
      readonly pool: string;
      readonly rank: number;
    }> = [];
    for (const profile of state.characters) {
      if (profile.id === task.characterId) continue; // 自己不改道给自己
      const kind = profile.agentKind ?? null;
      if (kind === null || !isBindableAgentKind(kind)) continue;
      if (!isCharacterAvailable(profile.id)) continue;
      if (bootCrashBreakerBlock(rateLimitSnapshot(), kind, profile.model) !== null) continue;
      if (bootCrashRequiredEnv(kind).length > 0) continue;
      // 池归属按**角色**解（不是按通道折叠）：同通道的两个角色可以落在不同的池里。
      const pool = resolveCharacterPool({
        records: capabilityNarrow.records,
        character: { id: profile.id, agentKind: kind, model: profile.model ?? null },
        poolOrder,
      });
      if (pool === undefined) continue;
      if (excludePinnedOnlyPools && poolUsageClassOf(pool, policy) === 'pinned-only') continue;
      candidates.push({ characterId: profile.id, kind, pool, rank: rankOf(pool) });
    }
    candidates.sort((a, b) => a.rank - b.rank); // Array.prototype.sort 稳定（ES2019+）⇒ 同 rank 保快照序
    return candidates.map(({ characterId, kind, pool }) => ({ characterId, kind, pool }));
  };

  /** 启动崩溃改道的候选角色 id（按池序升序；行为与本单之前逐字一致）。 */
  const bootCrashRerouteCandidates = (
    _failedKind: AgentKind,
    task: CharacterTask
  ): readonly string[] => rerouteCandidatesByPool(task, false).map((candidate) => candidate.characterId);

  /**
   * 任务是否**钉死**（@since task_1798430768293_14）—— 判据 = 任务带**硬池约束**：`poolHint` 非空且
   *   策略视为硬约束（`poolHintIsHard`：respectPoolHint / manual 平衡 / 点名 pinned-only 池 ——
   *   与 core/dispatch/match.ts 的池门**同一判据**，那边的原话就是「显式点到 pinned-only 池时也视为钉死」）。
   *   派单方显式点名了池，改道就是违背它的硬约束 ⇒ 预热失败**不改道**、照常 failed（SPEC §3.5「千问钉死单」）。
   *
   * why 不按「编组 unitIds 含本角色」判（合同修订回执 task_1798430768293_14 只批了路径、未改判 ⇒
   *   按本判据）：① 术语表（docs/UBIQUITOUS-LANGUAGE.md §2a）定死「编组单位名单 = 记名，是派单**偏好**
   *   与改道候选，**不是派单闸**」；② 活数据里 100/100 条编组的 unitIds 都非空（= 承接角色自己的
   *   `unit_<角色id>`，事故单 task_1798418730415_43 挂的 mission_1798418697928_60 亦然）⇒ 那样判等于
   *   「带编组的单全部不改道」，SPEC §1 要救的事故形态反而落空。读口抛错 / 策略没挂 ⇒ 按「没钉死」
   *   处理（候选同样恒空 ⇒ 照旧第一池就 failed，不猜）。
   *
   * 现状备注：派单式（push）路径的 `core.assignTask` 不把 poolHint 落进任务快照（只有拉取式入队落），
   *   而拉取式任务由外部 worker 认领执行、不经预热环 ⇒ 生产上这条判据目前**休眠**（钉死单尚无
   *   机器可读的落点）；要让「千问仅限钉死单」成为硬规则，正解是部署件把 qwen 池标 `pinned-only`
   *   （枚举器已按用途口径跳过该池），不是在改道环里写死车道名。
   */
  const laneFailoverPinned = (task: CharacterTask): boolean => {
    if ((task.poolHint ?? []).length === 0) return false;
    try {
      const policyNarrow = deps.dispatchPolicy?.get();
      return policyNarrow !== undefined && poolHintIsHard(task, policyNarrow.policy);
    } catch (error) {
      logger(`[task-service] 车道预热改道钉死判据读口抛错（按没挂处理 ⇒ 不因钉死拦改道）：${describe(error)}`);
      return false;
    }
  };

  /**
   * **车道预热失败的池级改道目标**（@since task_1798430768293_14 · mission_1798419025184_65）。
   *
   * 口径：预热 ping 不通 = **池级故障**（端点死了，不是这条任务的错）⇒ 同一任务按**现行熔断优先级**
   *   改派下一可用池。池序 / 熔断窗 / 观察态 / 凭据门 / 可接判据**全部复用** {@link rerouteCandidatesByPool}
   *   （与启动崩溃改道同一把尺子 —— 不发明第二把尺子）；改道这边只多两条过滤：
   *   ① **死池不回**：候选所在车道已在死因链上 ⇒ 跳过（池级故障 ⇒ 同车道共用同一份死端点）；
   *   ② **试过的不重试**：原角色 + 已改道过的目标不再入选。
   *   `pinned-only` 池由枚举器按用途口径跳过（只接钉死单与看图评审，usage-class.ts）。
   *
   * @returns 按池序的第一个可接目标；null = 没有可改道的目标（⇒ 调用方落 failed）。
   */
  const laneFailoverTarget = (
    task: CharacterTask,
    deaths: readonly LaneFailoverDeath[],
    triedCharacterIds: ReadonlySet<string>
  ): LaneFailoverTarget | null => {
    const deadLanes = new Set(deaths.map((death) => death.lane));
    for (const candidate of rerouteCandidatesByPool(task, true)) {
      if (triedCharacterIds.has(candidate.characterId)) continue;
      const lane = laneOfCharacter(candidate.characterId, candidate.kind);
      if (lane !== null && deadLanes.has(lane.lane)) continue;
      return {
        characterId: candidate.characterId,
        kind: candidate.kind,
        pool: candidate.pool,
        lane: lane?.lane ?? null,
      };
    }
    return null;
  };

  /**
   * **提前探**（@since mission_1797720454678_8）—— 有派单需求时不等那 15 分钟。
   *
   * why 要在服务这一层再包一层：熔断器只改排期，**谁来跑那一路探测**是服务的事
   *   （探测要真拉起 CLI —— 那是 app 层的能力）。
   */
  const requestChannelHeartbeat = (kind: AgentKind): boolean => {
    const applied = breaker.requestHeartbeatNow(kind);
    if (applied) scheduleHeartbeat();
    return applied;
  };

  /** **改心跳档位**（@since mission_1797720454678_8）—— 副驾 / 运维的旋钮。 */
  const setChannelHeartbeatInterval = (kind: AgentKind, intervalMs: number | null): boolean => {
    const applied = breaker.setHeartbeatInterval(kind, intervalMs);
    if (applied) scheduleHeartbeat();
    return applied;
  };

  /**
   * **复位观察态**（@since mission_1797720454678_8）—— 逃生舱。
   *
   * 复位后把排队的活推一把：它们之前被「等证据」挡着（受理判据 = 最近心跳证据）。
   */
  const resetChannelObservation = (kind: AgentKind): boolean => {
    const applied = breaker.resetObservation(kind);
    if (!applied) return false;
    scheduleHeartbeat();
    for (const characterId of queues.keys()) pump(characterId);
    return true;
  };

  /** characterId → 待执行队列（FIFO；队头即下一个执行）。 */
  const queues = new Map<string, CharacterTask[]>();
  let started = false;
  /** 正在执行的角色集合（并发 1 的执行纪律；core 侧另有状态机兜底）。 */
  const busy = new Set<string>();
  /**
   * 判死终态接手账（@since task_1798514396126_81 · 需求①②）—— taskId → 接手时刻。
   *   终态判死既已定案，连清（cgroup 撤组）与卡槽补拉都只接一次（防外部判死路径的
   *   重复事件重复接入）。why 有上限：判死不常发，但**不许无限增长**（perf 硬约束，
   *   同 stopRequests 的纪律）—— 超限淘汰最老的一条（Map 保插入序）。
   */
  const verdictSettledTasks = new Map<string, number>();
  /** 判死接手账条数上限（超限淘汰最老的一条 —— 同 MAX_STOP_RECORDS 的口径）。 */
  const MAX_VERDICT_SETTLED_RECORDS = 200;
  /** 需求②的外部判死槽等待上限（毫秒）：只等执行环自己的收尾协程兑现，不拖事件处理。 */
  const VERDICT_SLOT_BOUNDED_WAIT_MS = 2000;
  /** 归属事务期间锁住出队；运行中的那一条仍由 activeRuns 负责 abort 与现场保存。 */
  const assignmentHolds = new Set<string>();
  interface ActiveTaskRun {
    readonly taskId: string;
    readonly controller: AbortController;
    readonly done: Promise<void>;
    readonly finish: () => void;
    /**
     * 本轮墙钟的**续期句柄**（steer 延时模式，@since task_1797841281754_3）——
     *   spawn 时经 {@link SpawnOptions.onWallClockArmed} 由 runtime 递进来（见
     *   {@link wallClockRegistrarFor}）。缺省 undefined = 本轮没登记到（轮次收尾后、
     *   或没走带钩子的现场）⇒ 延长照常受理，只是没有在飞计时器可重排（下一轮自会按新合同武装）。
     */
    extendDeadlineAt?: (at: number) => boolean;
    /**
     * **最近一次输出活动的时刻**（epoch ms）—— @since task_1798219214484_41 · mission_1798176621755_6 R3。
     *
     * why 在服务侧记这一本账：兜底巡检的「idle 检测通过」判据要回答「这条 worker 此刻还出声吗」，
     *   而传输层的空闲看门狗**只在自己的窗口到点时**给回执（`onIdleCheck`）—— 巡检那一刻通常
     *   没有回执可读（事故单 12-25 13:28：38 步活跃输出，死因链 idle=a + wall=f ⇒ 看门狗武装了
     *   但从未到点，墙钟把它杀了）。服务侧在**每个输出事件**上记一笔 ⇒ 巡检随时能读出
     *   「距最近一次输出活动多久」⇒ 这就是「idle=a 通过」那条既有口径的可读形态。
     *
     * null = 本轮**还没有任何输出事件** ⇒ 判「不活跃」：没有活性证据，不凭空乐观。
     */
    lastOutputAt: number | null;
    /**
     * **最近一次有信息量输出的字数**（@since task_1798406627999_3）——
     *   活跃续期的留痕要写明依据（「近期有信息量输出 N 字 / 距今 X ms」）⇒ 这就是那个 N。
     *   口径 = 最近一个**有信息量**输出块的内容字数（进度点 / 纯标点不计）。
     *   0 = 本轮还没有过有信息量的输出（活性锚也为 null）。
     */
    lastInformativeChars: number;
    /**
     * 本轮 CLI 主进程的 pid（@since task_1798415958456_27 · R2 返修 · 需求①②）——
     *   来源 = {@link SpawnOptions.onIdleCheck} 的回执（`IdleCheckInfo.pid`，runtime
     *   拿到真实 handle 后才会武装看门狗 ⇒ 观测到的 pid 就是本轮主进程）。
     *   null = 还没观测到（拉起即失败 / 桩 transport 没带）⇒ 工作区进展探针的
     *   「活跃子进程」信号按「没证据」处理，判死路径的等待口径按「没 pid 可等」如实报告。
     */
    pid: number | null;
    /**
     * 本轮挂载的**工作区路径**（@since task_1798415958456_27）——
     *   来自本轮 spawn 现场的租约（`TaskWorkspaceLease.cwd`，trackActiveRun 调用点手边
     *   就有）⇒ 不在服务里另存租约账本。null = 普通聊天 / 租约缺席（git 类信号无证据）。
     *   换轮（steer 续轮 / 审批续段）随各自现场重记（与 pid 同生命周期）。
     */
    workspacePath: string | null;
  }
  /** characterId → 实际 transport 轮次；stopForAssignmentMove 等待它完整收尾后才返回。 */
  const activeRuns = new Map<string, ActiveTaskRun>();
  /**
   * 墙钟续期句柄的**登记器**（steer 延时模式，@since task_1797841281754_3）——
   *   四个任务轮 spawn 现场（首发 / 续段 / steer 续轮 / pull 轮）统一传
   *   `onWallClockArmed: wallClockRegistrarFor(task)`：runtime 墙钟武装完成后，这里把
   *   `extendDeadlineAt` 记到**同一把钥匙**（characterId）下、且 taskId 相符的那一条 activeRuns 上。
   *   why 经 characterId 而不是闭包直写：轮次对象是 spawn 现场里 inline 建的，句柄要在
   *   `extendTaskTimeout`（完全不同的调用栈）里被找到 ⇒ 只能经服务级的 activeRuns 这个共同锚点。
   *   心跳轮不登记（非任务轮，没有「合同期限」可言）。
   */
  const wallClockRegistrarFor =
    (task: CharacterTask) =>
    (api: { readonly extendDeadlineAt: (at: number) => boolean }): void => {
      const run = activeRuns.get(task.characterId);
      if (run && run.taskId === task.id) run.extendDeadlineAt = api.extendDeadlineAt;
    };
  /** kind → **真实** transport 缓存（IPC 桥的 transport 无状态可缓存；省一次工厂往返）。 */
  const transports = new Map<AgentKind, TaskTransportPort>();

  // ==========================================================================
  // 车道（lane）状态（@since task_1797483518554_3）—— 池容量 + 预热 + 冷启动宽限
  // ==========================================================================

  /**
   * 车道**最近活动时间**（车道键 → ms 时间戳）—— 进程内台账。
   *
   * 口径：**没有记录 = 按闲置处理**（宁可多预热一次，也不让首单撞上冷启动）——
   *   本进程刚起来时对端点一无所知，预热一次的成本只是一记 1-token ping。
   */
  const laneLastUsedAt = new Map<string, number>();

  /** 车道**在办计数**（车道键 → 当前在办的任务数）—— 池容量闸的账。 */
  const laneInFlight = new Map<string, number>();

  /** 角色 → 它占住的车道键（没有 = 不占任何车道位）。 */
  const laneSlotOf = new Map<string, string>();

  /**
   * 角色 → 车道规则（null = 不属任何车道 ⇒ **零行为变更**）。
   *
   * 取值口径：角色档案的模型绑定 + agent 种类（两者都是档案里的事实，不猜）。
   * `kind` 缺省时用档案里的 `agentKind`（叫醒同车道角色那条路径拿不到 kind）。
   */
  const laneOfCharacter = (characterId: string, kind?: AgentKind): LaneRule | null => {
    const character =
      deps.getState().characters.find((item) => item.id === characterId) ??
      deps.resolveCharacter?.(characterId);
    return laneOf(
      {
        agentKind: kind ?? character?.agentKind ?? null,
        model: character?.model ?? null,
        characterId,
      },
      // 车道表：宿主 / 测试注入口优先，缺省读模块常量表（@since task_1798366434405_50）。
      deps.laneTable ?? LANE_TABLE
    );
  };

  /**
   * 车道**容量闸**（@since task_1797483518554_3）—— 同一车道的在办数达容量 ⇒ 这条**留在队列里等**。
   *
   * 口径：
   *   - 表里没有这条车道 / 这条车道没配容量 ⇒ 闸门**不存在**（行为逐字不变）；
   *   - 满了 ⇒ **不判死、不失败**（任务继续是 queued，等前一条收尾）——
   *     与限流熔断的「快速失败」是两回事：熔断是上游的答复，车道是我们自己的排队纪律；
   *   - 计数只算**真的在跑**的任务（审批挂起期间那个角色仍占着执行位 ⇒ 仍算在办）。
   */
  const laneHasRoom = (lane: LaneRule | null): boolean => {
    if (lane === null || lane.capacity === undefined) return true;
    if (!Number.isFinite(lane.capacity) || lane.capacity <= 0) return true;
    const inFlight = laneInFlight.get(lane.lane) ?? 0;
    return inFlight < lane.capacity;
  };

  /**
   * 占住一个车道位（在办计数 +1）。
   *
   * why 这里**不**刷新「车道最近使用时刻」：占用发生在**派单之前**（泵里），
   *   而预热判据问的是「这条车道上一次被用是什么时候」—— 提前刷新会让
   *   **本次任务自己的预热**被误判成「不闲置」（车都还没派就说不闲置了）。
   *   刷新落在**正式 spawn 前后**那一拍（见 runTaskInner）。
   */
  const occupyLaneSlot = (characterId: string, lane: LaneRule | null): void => {
    if (lane === null) return;
    laneSlotOf.set(characterId, lane.lane);
    laneInFlight.set(lane.lane, (laneInFlight.get(lane.lane) ?? 0) + 1);
  };

  /**
   * 释放一个车道位（在办计数 −1）+ 唤醒**同车道**的其它角色。
   *
   * why 要唤醒：容量闸让同车道的其它任务**留在队列里**等 —— 谁负责叫醒它们？
   *   就是释放车位的那一下（否则它们会一直 queued，直到下一次别的事件碰巧泵到它们）。
   */
  const releaseLaneSlot = (characterId: string): void => {
    const laneKey = laneSlotOf.get(characterId);
    if (laneKey === undefined) return;
    laneSlotOf.delete(characterId);
    const current = laneInFlight.get(laneKey) ?? 0;
    if (current <= 1) laneInFlight.delete(laneKey);
    else laneInFlight.set(laneKey, current - 1);
    // 同车道的其它角色现在可能腾出位置了 ⇒ 叫醒它们（只叫同车道的，不惊动别的车道）。
    for (const other of queues.keys()) {
      if (other === characterId) continue;
      const otherLane = laneOfCharacter(other);
      if (otherLane !== null && otherLane.lane === laneKey) pump(other);
    }
  };

  /**
   * **降级放行的两层 opt-in 取值口**（@since task_1797807603173_21）——
   *   派单参数层 + dispatch-policy 配置层，**任一层为 true 才放行**。
   *
   * 口径（两条都要守住）：
   *   - 两层缺省（都没接 / 都是 false）⇒ **拒派**（预热如实报败就别派）；
   *   - dispatch-policy 读口抛错 ⇒ 按**关**处理（fail closed：读不出来时宁可拒派，
   *     也不猜着放行一条注定浪费的派单）。
   */
  const preheatDegradeOptIn = (): LaneWarmupDegradeOptIn => {
    let policyAllowed = false;
    if (deps.preheatDegradeAllowedByPolicy !== undefined) {
      try {
        policyAllowed = deps.preheatDegradeAllowedByPolicy() === true;
      } catch (error) {
        logger(
          `[task-service] dispatch-policy 预热降级读口抛错（按关处理 ⇒ 预热失败即拒派）：${describe(error)}`
        );
        policyAllowed = false;
      }
    }
    return {
      dispatchParameter: deps.preheatDegradeAllowed === true,
      dispatchPolicy: policyAllowed,
    };
  };

  /**
   * **派单侧预热探针**（@since task_1797483518554_3）—— 车道闲置超过阈值后，
   * **首单派前**发一个 1-token ping 把端点叫醒（挂载完成才放正式 spawn）。
   *
   * 口径：
   *   - 不属任何车道 / 没配预热档案 ⇒ **什么都不做**（零行为变更）；
   *   - 不闲置 ⇒ 什么都不做（零行为变更）；
   *   - 闲置 ⇒ 先发 ping（**有界**等待 ≤ `pingTimeoutMs`），**等它回话再放正式 spawn**；
   *   - ping **失败 / 超时 ⇒ 缺省拒派**（@since task_1797807603173_21）：任务落 failed，
   *     错误注明车道名与失败原因；**降级放行改显式 opt-in** —— 派单参数 /
   *     dispatch-policy 配置**任一层**为 true 才放行（两层缺省关）；
   *   - ping **不碰工作区**（不带 cwd / 工作区段 / 执行环境）—— 它只是把端点叫醒。
   *
   * @returns 预热结果（没预热 ⇒ null）：回执 + 处置口径（proceed / degrade-allow / reject）。
   */
  const warmupLaneIfIdle = async (input: {
    readonly lane: LaneRule | null;
    readonly kind: AgentKind;
    readonly model: string | null;
    readonly signal: AbortSignal | undefined;
    /** 会话埋点（可选）：把预热过程如实记进任务会话面。 */
    readonly note?: (label: string, detail: string) => void;
  }): Promise<LaneWarmupRun | null> => {
    const lane = input.lane;
    const profile = lane?.warmup;
    if (lane === null || lane === undefined || profile === undefined) return null;
    const now = Date.now();
    const lastUsed = laneLastUsedAt.get(lane.lane);
    // 本进程没有该车道的使用记录 ⇒ 按闲置处理（宁可多预热一次，也不让首单撞冷启动）。
    const idleMs = lastUsed === undefined ? Number.POSITIVE_INFINITY : now - lastUsed;
    if (idleMs < profile.idleThresholdMs) return null;
    // 先记「用过」：并发派单时不重复预热（后一个看到的是刚记下的时刻 ⇒ 直接跳过）。
    laneLastUsedAt.set(lane.lane, now);
    const idleText = lastUsed === undefined ? '本进程无使用记录' : `${Math.round(idleMs)}ms`;
    logger(
      `[task-service] 车道 ${lane.lane} 闲置（${idleText}）⇒ 首单派前发预热 ping` +
        `（1-token，上限 ${profile.pingTimeoutMs}ms；挂载完成才放正式活）`
    );
    input.note?.(
      '车道预热开始',
      `车道 ${lane.lane} 闲置 ${idleText}，发 1-token ping 等端点挂载（上限 ${profile.pingTimeoutMs}ms）`
    );
    let outcome: LaneWarmupOutcome;
    try {
      outcome = await runLaneWarmup({
        lane: lane.lane,
        profile,
        transport: rawTransportFor(input.kind),
        spawnOptions: {
          model: input.model,
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        },
      });
    } catch (error) {
      // 探针本身抛错（不该发生）⇒ 如实报败（探针抛错也是一种「如实报败」）。
      outcome = {
        attempted: true,
        ok: false,
        elapsedMs: 0,
        detail: '预热探针抛错：' + (error instanceof Error ? error.message : String(error)),
      };
    }
    // 处置口径（纯函数）：探针成功 ⇒ 放行；失败 ⇒ 看两层 opt-in（缺省 = 拒派）。
    const disposition = decideLaneWarmupDisposition(outcome, preheatDegradeOptIn());
    // 「最近使用时刻」按结果落账（@since task_1798430768293_14）：
    //   - 拒派 ⇒ **回滚**到 ping 之前的那一刻（ping 没把端点叫醒，车道不算「用过」）—— 此前无条件
    //     刷新成现在，会让之后 1h 内的同车道任务**跳过预热直接撞死端点**（既不预热也就不走改道链
    //     ⇒ 池级故障只有第一条任务看得见，后面的任务一条条盲撞）；
    //   - 成功 / 降级放行 ⇒ 照旧刷新（端点被 ping 过 / 任务照样上这条车道）。
    if (disposition === 'reject') {
      if (lastUsed === undefined) laneLastUsedAt.delete(lane.lane);
      else laneLastUsedAt.set(lane.lane, lastUsed);
    } else {
      laneLastUsedAt.set(lane.lane, Date.now());
    }
    logger(
      outcome.ok
        ? `[task-service] 车道 ${lane.lane} 预热完成（${outcome.elapsedMs}ms）：${outcome.detail}`
        : `[task-service] 车道 ${lane.lane} 预热未完成（${outcome.elapsedMs}ms）：${outcome.detail} —— ` +
          (disposition === 'reject'
            ? '**拒派**（缺省口径：预热已报败还派单就是烧满超时；放行需显式 opt-in）'
            : '如实降级为直接放行（显式 opt-in 生效）')
    );
    input.note?.(
      outcome.ok
        ? '车道预热完成'
        : disposition === 'reject'
          ? '车道预热未完成（拒派）'
          : '车道预热未完成（降级放行）',
      `${outcome.detail}（${outcome.elapsedMs}ms）`
    );
    return { outcome, disposition };
  };

  /**
   * 审批门挂单表（task_049）：taskId → 计划轮的驱动上下文（角色 / kind / sessionId / 原指令）。
   *
   * ============ 跨重启（@since task_249 / AGENT-AUTOLOOP P0-1）============
   * 挂起**不限时**，但进程重启会丢内存表 ⇒ 挂单上下文必须**可持久化**。
   * 口径：
   *   - 挂起形成的同一拍把驱动上下文写进 `deps.continuationStore`（同步写 —— 进程随时可能被杀，
   *     异步写会丢窗口）；
   *   - 重启后由**按需水合**（hydrateAwaitingEntries）从 store + 当前 core 状态重建本表与角色占位；
   *   - 没接 store 的宿主（渲染进程侧）行为不变：仍是纯内存，重启即丢（诚实失败，不假装持久化）。
   * 只进一张：批准时立刻移除（同一任务不会二次挂起 —— 批准后的续段里再现 PLAN_WAIT 只当普通文本
   * 收尾，见 runContinuation）。
   */
  interface AwaitingEntry {
    readonly task: CharacterTask;
    readonly character: CharacterView;
    readonly kind: AgentKind;
    readonly sessionId: string | null;
    /**
     * @会话引用的注入块（@since v3.49，task_107）—— 续段"重讲"（丢 session）时要重新带上，
     * 否则重讲出来的就不是用户交代的那件事了（同 session 续发时上下文里已经有了）。
     */
    readonly referenceBlock: string;
    /** 首轮与续段必须落在同一租约，不能因活跃实例切换而改 cwd。 */
    readonly workspaceLease: TaskWorkspaceLease | null;
    /**
     * worktree 租约的**可序列化引用**（@since task_249）：重启后据此从 task-workspaces 登记处
     * 找回**同一个 active 租约**。首轮挂起时为 null（租约本体还在内存里，不必绕登记处）。
     */
    readonly workspaceLeaseRef: TaskWorkspaceLeaseRef | null;
    /** 原指令（重讲兜底用；重启后取持久记录里的原文，不靠 core 快照）。 */
    readonly prompt: string;
    /** 计划全文（重讲兜底用）。 */
    readonly plan: string;
  }
  const awaitingTasks = new Map<string, AwaitingEntry>();
  /**
   * 正在续段的任务（@since task_249）：重复 / 并发批准时**只续发一次**。
   * 批准事件可能重复到达（外部驱动重放），续段一旦开始就不再起第二路。
   */
  const continuingTasks = new Set<string>();
  /** 水合重入闸（hydrate 内部会 failTask ⇒ 同步发事件 ⇒ 可能再进 hydrate）。 */
  let hydrating = false;

  /** 该角色是否还压着一条审批挂单（占位中）。 */
  const hasAwaitingHold = (characterId: string): boolean =>
    [...awaitingTasks.values()].some((entry) => entry.task.characterId === characterId);

  /**
   * 释放执行位（@since task_249 加闸）。
   *
   * why 要看挂单：审批挂起期间 busy 不释放（门 = "这个角色先停一停"）。
   *   恢复出来的挂单也会占 busy；若此时该角色还有别的轮次收尾，直接 `busy.delete`
   *   会把审批占位一起抹掉 ⇒ 排队的下一条就越过了还等着批准的挂单。
   *   所以只有"这个角色没有审批占位了"才真正释放。
   */
  const releaseBusy = (characterId: string): void => {
    if (hasAwaitingHold(characterId)) return;
    busy.delete(characterId);
    // 车道位（@since task_1797483518554_3）：执行位释放 ⇒ 车道位也释放 ⇒ 同车道其它角色可以出队了。
    releaseLaneSlot(characterId);
  };

  // ==========================================================================
  // 判死连清：worker cgroup 撤组 + 判死槽补拉（@since task_1798514396126_81）
  // ==========================================================================

  /** fs 的最小形状（动态装载 fs 时的类型锚点）——与本文件 child_process 先例同款。 */
  type FsLike = {
    readonly existsSync: (path: string) => boolean;
    readonly rmdirSync: (path: string) => void;
    readonly readFileSync: (path: string, encoding: 'utf8') => string;
  };

  let cachedFs: FsLike | null = null;
  let fsLoading = false;

  /**
   * 动态装载 fs（@since task_1798514396126_81 · 需求①）。
   *
   * why 动态装载：本文件进渲染 bundle（main-entry.ts 引它）⇒ 静态 import fs 会把
   *   Node builtin 拖进渲染产物（文件头铁律①，与 loadSpawnSync 同一条纪律）。
   *   装载不到（渲染层）⇒ 撤组口恒回「判不了」⇒ 判死照旧、组残留如实留痕（不误删）。
   */
  const loadFs = async (): Promise<FsLike | null> => {
    if (cachedFs || fsLoading) return cachedFs;
    fsLoading = true;
    try {
      const nodeModule = 'fs';
      const loaded = (await import(/* @vite-ignore */ nodeModule)) as Partial<FsLike>;
      cachedFs =
        typeof loaded.existsSync === 'function' &&
        typeof loaded.rmdirSync === 'function' &&
        typeof loaded.readFileSync === 'function'
          ? (loaded as FsLike)
          : null;
    } catch {
      cachedFs = null;
    } finally {
      fsLoading = false;
    }
    return cachedFs;
  };

  /** cgroup v2 挂载根（与 cli-transport/cgroup-limit.ts 的 CGROUP_ROOT_DEFAULT 同值；不 import fs 实现文件）。 */
  const CGROUP_ROOT = '/sys/fs/cgroup';
  /** worker 组名前缀（同 cgroup-limit.ts 的 WORKER_CGROUP_PREFIX：createWorkerCgroup 兜底加的前缀）。 */
  const WORKER_CGROUP_PREFIX = 'stratix-worker-';
  /** 判死撤组留痕前缀（复用 [worker-cgroup-limit] 口径 ⇒ 运维一条 grep 能把建组与撤组对上）。 */
  const CGROUP_LIMIT_TRAIL_PREFIX = '[worker-cgroup-limit]';

  /**
   * 从 /proc/self/cgroup 读本进程自己的组（`0::/…`；读不到 / 不是 v2 形态 ⇒ null）。
   * why 要自身组：worker 组的父组是 spawn 时探测出来的「最近合格祖先」—— 本机实测是
   *   app.slice（gateway 单元组的兄弟）。撤组侧不重新发明那套探测，只在**自身祖先链**
   *   下找同名组（组建在哪条祖先下，自身组就在哪条链上）。
   */
  const ownCgroupPath = (fs: FsLike): string | null => {
    try {
      const raw = fs.readFileSync('/proc/self/cgroup', 'utf8');
      for (const line of raw.split('\n')) {
        const match = /^0::(.+)$/.exec(line.trim());
        if (match) return match[1] ?? null;
      }
    } catch {
      // 判不了（非 Linux / proc 不可读）⇒ 如实回 null。
    }
    return null;
  };

  /**
   * 撤掉这一轮 worker 的任务专属 cgroup（缺省实现；fs 动态装载，装载不到 = 判不了）。
   *
   * 口径（安全门逐条）：
   *   - 只动 `stratix-worker-<taskId>` 这一个**任务专属**组名（前缀即身份，绝不撤别的组）；
   *   - 只在**自身组的祖先链**下找（/proc/self/cgroup `0::/a/b` ⇒ 依次试 /a/…、/a/b/…）；
   *   - `rmdir` 只在组**空**时成功 ⇒ 误伤面天然为零（组里还有进程就撤不掉，如实留痕）。
   */
  const defaultVerdictCgroupSweep = async (taskId: string): Promise<CgroupVerdictSweepOutcome> => {
    const fs = await loadFs();
    if (fs === null) {
      return { removed: false, reason: 'fs 不可用（渲染层 / 动态装载失败）—— 撤组判不了' };
    }
    const sanitized = taskId.replace(/[^A-Za-z0-9_.-]/g, '');
    if (sanitized.length === 0) {
      return { removed: false, reason: `任务号清洗后为空（${taskId}）—— 组名判不了` };
    }
    const groupName = `${WORKER_CGROUP_PREFIX}${sanitized}`;
    const own = ownCgroupPath(fs);
    if (own === null) {
      return { removed: false, reason: '/proc/self/cgroup 读不出 v2 自身组 —— 父组判不了' };
    }
    const segments = own.split('/').filter((segment) => segment.length > 0);
    for (let end = 1; end <= segments.length; end += 1) {
      const candidate = `${CGROUP_ROOT}/${segments.slice(0, end).join('/')}/${groupName}`;
      if (!fs.existsSync(candidate)) continue;
      try {
        fs.rmdirSync(candidate);
        return { removed: true, reason: null };
      } catch (error) {
        return {
          removed: false,
          reason: `组 ${candidate} 非空残留（rmdir 失败：${describe(error)}）`,
        };
      }
    }
    return { removed: false, reason: null };
  };

  /**
   * 判死后的 cgroup 撤组（需求①的服务侧落地）。
   *
   * why 存在：gateway 失联判死 / 空闲零产出判死都只 abort 执行体（杀进程树），
   *   cli-transport 的撤组只在**spawn 生成器的 finally** 里跑 —— abort 那条路不经过它
   *   ⇒ `stratix-worker-<taskId>` 组残留。判死既已定案（进程树被杀），这里连组一起清。
   *
   * 口径：
   *   - **判死定案才进来**（只从终态收尾路径调；正常完成不碰 —— 正常路走 spawn finally）；
   *   - 一任务一次（verdictSettledTasks 去重 + 上限淘汰，防外部判死路径重复接入）；
   *   - 全旁路：绝不抛、绝不 await 在任务回路上（fire-and-forget，失败只留痕）。
   */
  const sweepWorkerCgroupAfterVerdict = (taskId: string): void => {
    if (verdictSettledTasks.has(taskId)) return;
    verdictSettledTasks.set(taskId, Date.now());
    if (verdictSettledTasks.size > MAX_VERDICT_SETTLED_RECORDS) {
      const oldest = verdictSettledTasks.keys().next();
      if (!oldest.done) verdictSettledTasks.delete(oldest.value);
    }
    const sweep = deps.verdictCgroupSweep ?? defaultVerdictCgroupSweep;
    void sweep(taskId)
      .then((outcome) => {
        if (outcome.removed) {
          logger(`${CGROUP_LIMIT_TRAIL_PREFIX} verdict-sweep removed 判死撤组完成：${WORKER_CGROUP_PREFIX}${taskId}`);
        } else if (outcome.reason !== null) {
          logger(`${CGROUP_LIMIT_TRAIL_PREFIX} verdict-sweep kept 判死撤组未成：${outcome.reason}`);
        }
        // reason 为 null 且未移除 = 本来就没有这一轮的组（限额关闭 / 建组失败）—— 静默，不刷屏。
      })
      .catch((error: unknown) => {
        logger(`${CGROUP_LIMIT_TRAIL_PREFIX} verdict-sweep 判死撤组口抛错：${describe(error)}`);
      });
  };

  /**
   * 需求②：外部判死（failTask 直落终态，不经过 runTask 的收尾协程）把执行槽卡死后
   *   的**补拉**。已受理的 abort 自会杀树；这里只负责把**卡住的槽**放掉：
   *   有界等待执行环自己的收尾协程兑现（它 finally 自会 releaseBusy + pump，等到了就
   *   不插手）；等到界 / 现场已不在 ⇒ 兜底 releaseBusy + pump（都幂等，挂单占位照旧尊重）。
   *
   * why 有界：task.failed 是同步广播，await 会卡住 mitt 的同帧分发链 —— 只等一个
   *   宏任务量级（2s），绝不无限等。挂单在先的既有口径（releaseBusy 的闸）逐字不动。
   */
  const releaseVerdictSlotAfterFailure = (taskId: string, characterId: string): void => {
    const active = activeRuns.get(characterId);
    // 现场不在 / 不是这一单 ⇒ 槽早已按既有路径收尾，不插手（零回退）。
    if (!active || active.taskId !== taskId) return;
    const timeout = new Promise<'timeout'>((resolve) => {
      setTimeout(() => resolve('timeout'), VERDICT_SLOT_BOUNDED_WAIT_MS);
    });
    void Promise.race([active.done.then(() => 'done' as const), timeout])
      .then((outcome) => {
        if (outcome === 'done') return; // 执行环自己收的尾：releaseBusy + pump 已跑，不重复。
        if (!busy.has(characterId)) return; // 界内已收尾（其它路径）⇒ 不插手。
        releaseBusy(characterId);
        pump(characterId);
        logger(
          `[task-service] 判死补拉：任务 ${taskId} 终态但执行槽 ${VERDICT_SLOT_BOUNDED_WAIT_MS}ms 未回收，` +
            `已兜底释放并续泵（角色 ${characterId}）`
        );
      })
      .catch(() => undefined);
  };

  /** 需求②终态入口（task.failed 分支调）：去重后接判死连清 + 槽补拉。 */
  const settleVerdictTerminal = (task: CharacterTask): void => {
    if (verdictSettledTasks.has(task.id)) return;
    sweepWorkerCgroupAfterVerdict(task.id);
    releaseVerdictSlotAfterFailure(task.id, task.characterId);
  };

  /**
   * 零产出判死 → **通道健康账**的喂账口（@since task_1798549269842_121）。
   *
   * what：失败分类码 = `idle_timeout`（失败输出首句「空闲超时：」⇒
   *   `taskFailureCode` 判定；空闲看门狗判死 / 零产出豁免连坐到顶强制收尸 /
   *   openclaw 受理段 provision_timeout fail-fast 三条死亡路径**同码**）⇒
   *   给该任务所在通道（角色 agentKind → 配额分组通道）记一笔零产出判死。
   *
   * why 落在 task.failed 汇聚点（本函数是它的下游第一拍）：失败收尾链
   *   （failTaskWithRescue ⇒ manager.failTask ⇒ task.failed 事件）是**唯一汇聚点** ——
   *   三条死亡路径都恰好流经这里一次，在事件分叉（拉取式早退 / 挂单释放）
   *   **之前**喂账，早退也漏不掉。
   *   旁路纪律（同判死连清）：账口抛错只记日志，绝不绑架失败收尾。
   *   「这单做砸了」的死因（nonzero_exit / boot_crash 等）**不进账** ——
   *   那不是车道坏了，是活儿没干成（SPEC 口径：只记「受理后零产出」）。
   */
  const noteZeroOutputDeathIfIdle = (task: CharacterTask): void => {
    try {
      if (taskFailureCode(task) !== IDLE_TIMEOUT_FAILURE_CODE) return;
      const kind = deps
        .getState()
        .characters.find((item) => item.id === task.characterId)?.agentKind;
      if (!kind) return;
      breaker.noteZeroOutputDeath(kind, nominalModelOfTask(task.id));
    } catch (error) {
      logger(`[task-service] 零产出判死进账抛错（不影响失败收尾）：${describe(error)}`);
    }
  };

  /**
   * 离线拦截去重表（task_054）：离线期间每角色只 toast 一次（队列里 N 条任务不炸 N 条）。
   * 恢复语义：守门通过时清除（下一轮掉线重新计）。
   */
  const offlineNotified = new Set<string>();

  /**
   * transport 异常上报（task_054）：回调抛错只记日志 —— 健康审计是旁路，绝不绑架任务回路。
   */
  const reportTransportError = (kind: AgentKind, code: TransportErrorCode): void => {
    if (!deps.onTransportError) return;
    try {
      deps.onTransportError(kind, code);
    } catch (error) {
      logger(`[task-service] transport 异常上报抛错（${kind}/${code}）：${describe(error)}`);
    }
  };

  /**
   * 熔断闸的**会话留痕钩子**（@since task_1797157995870_15）——
   *   闸在**准入裁决落地的那一刻**通知调用方：这条任务到底拉起进程了没有。
   *
   * why 需要（真机 2026-12-07 12:28 事故）：熔断快速失败的任务 session.log 仍记着
   *   「执行开始 agent=kimi」—— 进程**根本没拉起**，日志却写着开了工 ⇒ 事后读会话会误判
   *   「这单跑过、跑崩在上游」。钩子把「准入通过 / 快速失败」两种事实如实送回执行侧，
   *   由执行侧决定记哪一条埋点（**留痕的唯一出口仍是 recorder**）。
   */
  interface BreakerSpawnHooks {
    /** 准入通过 —— 真的要拉起进程了（这时才记「执行开始」）。 */
    readonly onAdmitted?: () => void;
    /** 熔断快速失败 —— 进程**没有**拉起（这时记「未拉起进程（熔断快速失败）」）。 */
    readonly onFastFail?: (admission: RateLimitAdmission) => void;
    /**
     * 熔断**暂挂**（@since task_1797270673953_105）——
     *   半开试通名额被占 ⇒ 这一路**原地等**通道恢复（进程仍然没拉起，但它不会被判死）。
     */
    readonly onDefer?: (admission: RateLimitAdmission) => void;
    /**
     * 允许「半开试通名额被占」时**原地等待**（@since task_1797270673953_105）。
     *
     * why 是开关而不是默认行为：**冷却期内**（上游明确在限流）的快速失败是既有语义，
     *   逐字不动；只有「试通位被占」这一种（通道马上就要恢复）才值得等。
     */
    readonly waitForProbeSlot?: boolean;
  }

  /**
   * 熔断包装：把真实 transport 包一层**按通道共享**的限流闸（@since task_246）。
   *
   * why 包在 transportFor（唯一取 transport 的地方）：闸必须对**所有**派发路径生效
   *   （首发 runTask 与审批续段 runContinuation 都走这里），
   *   且闸的状态随熔断器活着 —— 同通道的下一个任务
   *   在冷却期内**不创建 CLI 进程**就快速失败。
   *
   * why 每次派发**现包**（不缓存包好的那一个）：熔断的观测日志要指名
   *   **是哪条任务**（task_264）⇒ 闸必须带上本轮的 taskId
   *   ⇒ 包好的闸不能是「按 kind 缓存的那一个」。
   *   闸的**状态**在 breaker 上（按通道共享）⇒ 现包不影响熔断语义；
   *   被缓存的仍是**真实 transport**（省一次工厂往返，行为不变）。
   */
  const wrapWithRateLimitBreaker = (
    kind: AgentKind,
    real: TaskTransportPort,
    taskId: string,
    hooks: BreakerSpawnHooks | undefined,
    model: string | null
  ): TaskTransportPort => ({
    async *spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
      const nominalModel = model;
      let admission = breaker.admit(kind, nominalModel);
      if (!admission.allowed && admission.blockedBy === 'probe_busy' && hooks?.waitForProbeSlot) {
        // @since task_1797270673953_105：**半开试通位被占** ⇒ 这一路原地等，不烧单。
        //   why：进程压根没拉起（零工作），判死就是白死 —— 而判死会让编组任务连坐
        //   （mission_147 事故：4 单并发 assign，1 路占住试通位，另外 3 路被快速失败，
        //   三张编组任务跟着完蛋）。等通道恢复后**自动续跑**才是对的归宿。
        //   口径：等 ⇒ 拿到准入（照常拉起进程）；等不到（被中止）⇒ 落回快速失败（不挂死）。
        hooks?.onDefer?.(admission);
        logger(`[task-service] ${kind} 熔断试通位被占，等待放行：${admission.message ?? ''}`);
        logRateLimit(`[task-service] 熔断暂挂（等待试通位） kind=${kind} 任务=${taskId}`);
        const resumed = await breaker.waitForAdmission(kind, { signal: options?.signal, model: nominalModel });
        if (resumed) {
          admission = resumed;
        }
      }
      if (!admission.allowed) {
        // ====== 派单前置探针（@since mission_1798208597515_20 · m4 接线）======
        //   epoch 教训：`cooldownUntil` 到期 ≠ 配额恢复 —— Token Plan 5h 滚动窗口的
        //   **边界翻新点**才可靠。冷却到期但通道仍标不可用（half-open 名额未被占）⇒
        //   放真实任务前先打一次 **1-token 探针**赌一把「上游已恢复」：
        //     - 探针成功 ⇒ 证据先落熔断器（观察态回健康）⇒ 重新问闸 ⇒ 该放就放；
        //     - 探针失败 ⇒ 任务留延后档（死因 `probe_failed:<reason>`）⇒ 冷却顺延。
        //   边界纪律：探针走 {@link rawTransportFor}（与心跳同路）—— **绝不**创建
        //   正式任务的 CLI 进程；顺延只写「失败次数 +1」这条证据，冷却点仍只由
        //   上游证据推动（mission_1797712759344_10 纪律）。
        const view = breaker.stateOf(kind, nominalModel);
        const probeGate =
          admission.blockedBy === 'probe_busy'
            ? 'skip_healthy' // 单飞纪律：试通位被占 ⇒ 不再另发探针，走既有等待/快速失败
            : decideRateLimitProbe({
                now: breakerNow(),
                cooldownUntil: view.cooldownUntil,
                channel: { observation: view.observation, lastHeartbeatOk: view.lastHeartbeatOk },
              });
        if (probeGate === 'probe_now') {
          const probeAt = breakerNow();
          const probeModel = rateLimitProbeModel(kind, nominalModel);
          logRateLimit(
            `[task-service] 冷却到期但通道仍不可用 ⇒ 派单前置探针 kind=${kind} model=${rateLimitProbeModelLabel(probeModel)} 任务=${taskId}`
          );
          let probeOutcome: RateLimitProbeOutcome;
          try {
            // executor 仿既有心跳探测（runDueHeartbeat）：最小提示 + 有界等待 +
            //   输出事件预算，局部 AbortController —— 探针与定时心跳互不插手。
            const probeController = new AbortController();
            let ok = false;
            let reason: string | undefined = '探针未给出终态';
            let errorCode: TransportErrorCode | undefined;
            let rateLimitKind: RateLimitKind | undefined;
            const spawnedAt = breakerNow();
            for await (const event of rawTransportFor(kind).spawn(
              RATE_LIMIT_HEARTBEAT_PROMPT,
              rateLimitProbeSpawnOptions({
                model: probeModel,
                timeoutMs: RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS,
                signal: probeController.signal,
              })
            )) {
              if (event.type === 'message') {
                ok = true;
                reason = undefined;
                probeController.abort();
                break;
              }
              if (event.type === 'done') {
                ok = event.exitCode === 0;
                reason = ok ? undefined : `探针退出码=${event.exitCode}`;
                break;
              }
              if (event.type === 'error') {
                ok = false;
                reason = `${event.code}: ${event.message}`;
                errorCode = event.code;
                rateLimitKind = event.rateLimitKind;
                break;
              }
            }
            probeOutcome = {
              attempted: true,
              ok,
              elapsedMs: Math.max(0, breakerNow() - spawnedAt),
              ...(reason !== undefined ? { reason } : {}),
              ...(errorCode !== undefined ? { errorCode } : {}),
              ...(rateLimitKind !== undefined ? { rateLimitKind } : {}),
            };
          } catch (error) {
            // 永远 resolve 口径：探针失败**不许**把派单链带崩（接线层收口）。
            probeOutcome = {
              attempted: true,
              ok: false,
              elapsedMs: Math.max(0, breakerNow() - probeAt),
              reason: error instanceof Error ? error.message : String(error),
            };
          }
          const disposition = handleRateLimitProbeOutcome({
            outcome: probeOutcome,
            now: breakerNow(),
            cooldownUntil: view.cooldownUntil,
            // 第 1 次探针失败 = 刚失败这一次（基准窗起步）；此后按既有退避节奏翻倍。
            failures: view.heartbeatFailures + 1,
          });
          if (disposition.action === 'proceed') {
            logRateLimit(
              `[task-service] 前置探针成功 ⇒ 放行派单 kind=${kind} model=${rateLimitProbeModelLabel(probeModel)} 实耗=${probeOutcome.elapsedMs}ms 任务=${taskId}`
            );
          } else {
            logger(
              `[task-service] ${kind} 前置探针失败（model=${rateLimitProbeModelLabel(probeModel)}），任务留延后档：${disposition.detail}`
            );
            logRateLimit(
              `[task-service] 派单前置探针失败 kind=${kind} model=${rateLimitProbeModelLabel(probeModel)} 死因=${disposition.failureCode} 顺延=${disposition.extendCooldownMs}ms 任务=${taskId}`
            );
          }
          // **证据先落熔断器**（探针证据与心跳证据同权）：把下一次心跳提到此刻 →
          //   认领 → 结算。失败档结算**不动冷却点** —— 顺延由本条拒派事件口头交代，
          //   冷却点只由上游证据推动（mission_1797712759344_10 纪律）。
          //   认领不到（无排期 / 名额被占）⇒ 跳过证据结算，不硬造。
          breaker.requestHeartbeatNow(kind, probeModel);
          const lease = breaker.claimHeartbeat(kind, probeModel);
          if (lease !== null) {
            const outcome = disposition.action === 'proceed' ? 'done' : 'failed';
            const result = breaker.settleHeartbeat(lease, outcome);
            logRateLimit(
              `[task-service] 前置探针证据结算 kind=${lease.kind} model=${rateLimitProbeModelLabel(probeModel)} 结果=${outcome} 生效=${result.applied ? '是' : '否'} 任务=${taskId}`
            );
          }
          scheduleHeartbeat();
          if (disposition.action === 'proceed') {
            // 探针成功 ⇒ 重新问闸（观察态已回健康）：该放就放，落到下方既有放行路径。
            admission = breaker.admit(kind, probeModel);
            if (admission.allowed) {
              logRateLimit(`[task-service] 探针放行 ⇒ 重新准入通过 kind=${kind} 任务=${taskId}`);
            } else {
              logRateLimit(`[task-service] 探针放行后闸仍拒 kind=${kind} 原因=${admission.blockedBy ?? admission.message ?? 'unknown'} 任务=${taskId}`);
            }
          }
          if (!admission.allowed) {
            // 探针失败（或放行后闸仍拒）⇒ 任务留延后档：**不碰真实 transport**。
            const errorCode =
              disposition.action === 'defer' ? disposition.outcome.errorCode ?? 'rate_limited' : 'rate_limited';
            const rateLimitKind =
              errorCode !== 'rate_limited'
                ? undefined
                : disposition.action === 'defer'
                  ? disposition.outcome.errorCode === 'rate_limited'
                    ? disposition.outcome.rateLimitKind ?? 'transient'
                    : admission.rateLimitKind ?? 'transient'
                  : admission.rateLimitKind;
            const fastFail =
              disposition.action === 'defer'
                ? {
                    ...admission,
                    message: `${disposition.failureCode}（${disposition.detail}）`,
                    retryAfterMs: disposition.extendCooldownMs,
                    ...(rateLimitKind !== undefined ? { rateLimitKind } : {}),
                  }
                : admission;
            // 冷却期内 / half-open 名额已被占：不创建 CLI 进程。
            // 会话留痕：这条任务没开工 ⇒ 如实告诉调用方（覆盖副本只换死因与顺延值）。
            hooks?.onFastFail?.(fastFail);
            logger(`[task-service] ${kind} 限流熔断，快速失败：${fastFail.message ?? ''}`);
            // 观测日志：谁被拒了 / 什么分类 / 顺延多久。
            logRateLimit(
              `[task-service] 熔断快速失败 kind=${kind} 分类=${fastFail.rateLimitKind ?? 'unknown'} 剩余=${fastFail.retryAfterMs === undefined ? 'unknown' : `${fastFail.retryAfterMs}ms`} 任务=${taskId}`
            );
            yield {
              type: 'error',
              message: fastFail.message ?? '上游限流，通道已熔断',
              code: errorCode,
              ...(fastFail.retryAfterMs !== undefined ? { retryAfterMs: fastFail.retryAfterMs } : {}),
              ...(rateLimitKind !== undefined ? { rateLimitKind } : {}),
            };
            return;
          }
        } else {
          // **有派单需求 ⇒ 提前探**（@since mission_1797720454678_8）：
          //   通道在等心跳给证据时来了活 ⇒ 别让这一单等满 15 分钟，把心跳提到此刻。
          //   受探测地板约束（同一通道两次探测之间至少隔 minIntervalMs）⇒
          //   不会变成「每个被拒的派单都探一次」（那是探针自旋）。
          if (admission.blockedBy === 'heartbeat_pending' && breaker.requestHeartbeatNow(kind, nominalModel)) {
            scheduleHeartbeat();
            logRateLimit(`[task-service] 有派单需求 ⇒ 提前探 kind=${kind} 任务=${taskId}`);
          }
          // 冷却期内 / half-open 名额已被占：**不碰真实 transport**（绝不创建 CLI 进程）。
          // 会话留痕（@since task_1797157995870_15）：这条任务**没开工** ⇒ 如实告诉调用方。
          hooks?.onFastFail?.(admission);
          logger(`[task-service] ${kind} 限流熔断，快速失败：${admission.message ?? ''}`);
          // 观测日志（@since task_264）：结构化的一行 —— 谁被拒了 / 什么分类 / 还剩多久。
          logRateLimit(
            `[task-service] 熔断快速失败 kind=${kind} 分类=${admission.rateLimitKind ?? 'unknown'} 剩余=${admission.retryAfterMs === undefined ? 'unknown' : `${admission.retryAfterMs}ms`} 任务=${taskId}`
          );
          yield {
            type: 'error',
            message: admission.message ?? '上游限流，通道已熔断',
            code: 'rate_limited',
            ...(admission.retryAfterMs !== undefined ? { retryAfterMs: admission.retryAfterMs } : {}),
            ...(admission.rateLimitKind !== undefined ? { rateLimitKind: admission.rateLimitKind } : {}),
          };
          return;
        }
      }
      // 准入通过 ⇒ 进程**真的要拉起**了（会话留痕的「执行开始」只在这一刻记）。
      hooks?.onAdmitted?.();
      // —— 模型事实（@since task_1797910368377_15）：名义模型已在准入前解析，
      //   熔断状态、探针与正式任务共用同一份角色档案事实。
      // ① **熔断改道**（@since task_1797910368377_15）：这一轮是**探活放行**
      //   （通道降级后只放一路去取新证据）⇒ 路由变了 ⇒ 必产一条切换事件（不可静默）。
      //   why 看通道态而不是看 admission：admitInner 在「观察态异常且等待窗已过」那条路上
      //   把通道置成 half_open 再放行 —— 那一拍就是改道（判据唯一：熔断器自己的状态）。
      if (breaker.stateOf(kind, nominalModel).status === 'half_open') {
        const reroute = resolveModelSwitch({
          taskId,
          at: Date.now(),
          source: 'breaker_reroute',
          nominalModel,
          actualModel: null,
          kind,
          detail: '熔断探活放行（通道降级后的改道；实跑以回执为准）',
        });
        if (reroute !== null) recordModelSwitch(taskId, reroute);
      }
      // ② **模型绑定未生效**（@since task_1797910368377_15）：角色绑了模型，但这家 CLI
      //   **不支持指定模型** ⇒ 请求的模型没兑现（CLI 跑它自己的默认模型）⇒ 必产一条事件。
      //   why 在闸内记而不是只在派单钩子里记：闸是**所有**派发路径的必经口
      //   （首发 / 续段 / steer / 拉取回合）—— 只在钩子里记会漏掉续段与拉取回合。
      if (nominalModel !== null && !MODEL_FLAG_KINDS.includes(kind)) {
        const unsupported = resolveModelSwitch({
          taskId,
          at: Date.now(),
          source: 'binding_unsupported',
          nominalModel,
          actualModel: null,
          kind,
          detail: `${kind} 的 CLI 不支持指定模型，按该 CLI 的默认模型执行`,
        });
        if (unsupported !== null) recordModelSwitch(taskId, unsupported);
      }
      let settled = false;
      const settleOnce = (
        outcome: RateLimitOutcome,
        retryAfterMs?: number,
        rateLimit?: RateLimitSettleInfo
      ): void => {
        if (settled) return;
        settled = true;
        const result = breaker.settle(kind, admission.generation, outcome, retryAfterMs, rateLimit, nominalModel);
        scheduleHeartbeat();
        // 观测日志（@since task_264 / task_268）：结构化的一行 ——
        //   谁被限了 / 什么分类 / 冷却多久 / **这次结算生效了没有**。
        // why 要补「生效」（@since task_268）：此前「冷却=unknown」兼着两件事 ——
        //   「不知道还剩多久」与「这次结算被丢弃」—— 运维分不出来。
        //   现在由 settle() 的返回值说话：生效=是 / 生效=否 + 原因。
        // 冷却毫秒取**熔断器此刻的真实冷却剩余**；取不到（没开闸 / 迟到终态）写 unknown，
        //   **绝不编 0**（0 会被读成「没有冷却」，那是假话）。
        if (outcome !== 'rate_limited' && result.applied) return;
        const cooldown = cooldownRemainingMs(kind, nominalModel);
        const classification =
          outcome === 'rate_limited'
            ? (rateLimit?.rateLimitKind ?? 'transient')
            : (breaker.stateOf(kind, nominalModel).lastKind ?? 'unknown');
        logRateLimit(
          `[task-service] 限流结算 kind=${kind} 分类=${classification} 冷却=${cooldown === undefined ? 'unknown' : `${cooldown}ms`} 生效=${result.applied ? '是' : '否'}${result.applied ? '' : ' 原因=换代前派出的任务'} 任务=${taskId}`
        );
      };
      try {
        for await (const event of real.spawn(prompt, options)) {
          // —— 模型事实（@since task_1797910368377_15）：**实跑模型**自报的那一拍 ——
          //   CLI 自报了 `model`（usage 回执 / 信封顶层）⇒ 与名义模型比对：
          //   不一致 ⇒ 静默路由 ⇒ 必产一条切换事件；一致 ⇒ 只把「实跑」这一格填上。
          if ('model' in event && typeof event.model === 'string' && event.model.length > 0) {
            const actualModel = event.model;
            const switched = resolveModelSwitch({
              taskId,
              at: Date.now(),
              source: 'usage_receipt',
              nominalModel,
              actualModel,
              kind,
              detail: 'usage 回执自报的实跑模型与请求的名义模型不一致',
            });
            if (switched !== null) {
              recordModelSwitch(taskId, switched);
            } else {
              noteModelActual(taskId, actualModel, nominalModel);
            }
          }
          if (event.type === 'error' && event.code === 'rate_limited') {
            // 限流**当场开闸**：同 kind 的并发任务从这一刻起就快速失败（不等本轮流完）。
            // @since task_248：分类（rateLimitKind）与上游明确的恢复时刻（resetAt）
            //   **必须真的送到熔断器** —— 否则配额耗尽会退化成普通 429 的分钟级短退避
            //   （那是首轮事故里「额度没了却每分钟再撞一次」的根因）。
            settleOnce('rate_limited', event.retryAfterMs, {
              ...(event.rateLimitKind !== undefined ? { rateLimitKind: event.rateLimitKind } : {}),
              ...(event.resetAt !== undefined ? { resetAt: event.resetAt } : {}),
            });
          } else if (event.type === 'done') {
            settleOnce('done');
          }
          yield event;
        }
        settleOnce('failed'); // 流结束却没有 done：算失败（不是成功）
      } finally {
        settleOnce('failed'); // 消费者提前退出（错误收尾 / 取消）也结算一次
      }
    },
  });

  /**
   * 取 transport（唯一取 transport 的地方）—— 闸在这里套上。
   *
   * @param taskId 本轮任务号（@since task_264）：熔断日志要指名是哪条任务。
   * @param hooks 会话留痕钩子（@since task_1797157995870_15）：闸的准入裁决落地时通知调用方
   *   「这单到底拉起进程了没有」—— 缺省 = 不留痕（其它派发路径的既有行为逐字不变）。
   * @param model 本轮实际承接角色的有效模型；缺省保留原任务名义模型口径。
   */
  const transportFor = (
    kind: AgentKind,
    taskId: string,
    hooks?: BreakerSpawnHooks,
    model: string | null = nominalModelOfTask(taskId)
  ): TaskTransportPort => {
    const real = rawTransportFor(kind);
    return wrapWithRateLimitBreaker(kind, real, taskId, hooks, model);
  };

  /**
   * 取**真实** transport（**不经熔断闸**）—— 车道预热 ping 与配额恢复探针共用。
   *
   * 两类 ping 都不是正式任务，不占 half-open 试通名额；预热不结算熔断器，
   * 配额探针则由独立 lease 结算（成功开闸、失败安排下一次探测）。正式单照旧走 {@link transportFor} 的闸。
   */
  const rawTransportFor = (kind: AgentKind): TaskTransportPort => {
    let real = transports.get(kind);
    if (!real) {
      real = deps.createTransport(kind);
      transports.set(kind, real);
    }
    return real;
  };

  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatRunning = false;
  let activeHeartbeat: { readonly lease: ChannelHeartbeatLease; readonly controller: AbortController } | null = null;

  /**
   * 排下一次心跳（@since mission_1797720454678_8）—— 单飞：一次只探一条通道。
   *
   * why 单飞：心跳是**问上游还在不在** —— 两个探测同时在途就是两份配额消耗，
   *   而且两份答案可能互相打架。定时器用 `unref`（不吊住进程退出）。
   */
  const scheduleHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (!started || heartbeatRunning) return;
    const nextAt = breaker.nextHeartbeatAt();
    if (nextAt === null) return;
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null;
      void runDueHeartbeat();
    }, Math.max(0, nextAt - breakerNow()));
    (heartbeatTimer as unknown as { unref?: () => void }).unref?.();
  };

  /**
   * 跑一路到期的心跳探测（@since mission_1797720454678_8）。
   *
   * 口径：最小提示 + 有界等待 + 输出事件预算 —— 探测的是「上游还在不在」，
   *   不是业务任务；成功 ⇒ 观察态回健康（受理立即恢复），失败 ⇒ 退避一档再探。
   */
  const runDueHeartbeat = async (): Promise<void> => {
    if (!started || heartbeatRunning) return;
    const lease = breaker.claimHeartbeat();
    if (lease === null) {
      scheduleHeartbeat();
      return;
    }
    heartbeatRunning = true;
    const controller = new AbortController();
    activeHeartbeat = { lease, controller };
    let outcome: ChannelHeartbeatOutcome = 'failed';
    let detail = '心跳未给出终态';
    const probeModel = lease.model ?? null;
    logRateLimit(
      `[task-service] 通道心跳探测开始 kind=${lease.kind} model=${rateLimitProbeModelLabel(probeModel)} generation=${lease.generation}`
    );
    try {
      for await (const event of rawTransportFor(lease.kind).spawn(
        RATE_LIMIT_HEARTBEAT_PROMPT,
        rateLimitProbeSpawnOptions({
          model: probeModel,
          timeoutMs: RATE_LIMIT_HEARTBEAT_TIMEOUT_MS,
          signal: controller.signal,
        })
      )) {
        if (event.type === 'message') {
          outcome = 'done';
          detail = '上游已返回最小响应';
          controller.abort();
          break;
        }
        if (event.type === 'done') {
          outcome = event.exitCode === 0 ? 'done' : 'failed';
          detail = event.exitCode === 0 ? '上游已响应' : `心跳退出码=${event.exitCode}`;
          break;
        }
        if (event.type === 'error') {
          outcome = event.code === 'rate_limited' ? 'rate_limited' : 'failed';
          detail = `${event.code}: ${event.message}`;
          break;
        }
      }
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    } finally {
      const stillStarted = started;
      if (stillStarted) {
        const result = breaker.settleHeartbeat(lease, outcome);
        logRateLimit(
          `[task-service] 通道心跳结算 kind=${lease.kind} model=${rateLimitProbeModelLabel(probeModel)} 结果=${outcome} 生效=${result.applied ? '是' : '否'} 下次=${breaker.nextHeartbeatAt() ?? 'none'} 详情=${detail}`
        );
      }
      if (activeHeartbeat?.lease.token === lease.token) activeHeartbeat = null;
      heartbeatRunning = false;
      scheduleHeartbeat();
      if (stillStarted && outcome === 'done') {
        // 心跳 OK ⇒ 受理恢复 ⇒ 把排队中的活推一把（它们之前被「等证据」挡着）。
        for (const characterId of queues.keys()) pump(characterId);
      }
    }
  };

  const stopHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
    const active = activeHeartbeat;
    if (active === null) return;
    active.controller.abort();
    breaker.releaseHeartbeat(active.lease);
  };

  /**
   * worker 会话 id 的内存台账（steer S1，mission_1796770596115_10）：taskId → transport 回报的会话 id。
   * why 台账 + 落库两份：执行中要读（S2 的 steer 续轮）、重启后要从库读回；core 的 CharacterTask
   *   不带这一列（core 零 IO，会话 id 是 app 层与 adapter 之间的事）。任务到终态后清掉，不积历史。
   */
  const taskSessionIds = new Map<string, string>();
  /**
   * 本进程**拉起**的生效独占会话台账（taskId → sessionId；@since task_1798483731413_34 · 双写者防损）。
   *
   * 与 `taskSessionIds` 的分工：那边记 CLI **回报**的会话 id（事件流 / done；openclaw 网关形态
   *   运行中不回报 ⇒ 重启续跑的任务那边恒空）；这边记**本进程每轮 spawn 拉起的生效独占会话**
   *   —— runtime 在 prepare 之后经 `SpawnOptions.onLaunchSessionId` 回执（`null` = 该形态
   *   没有独占会话，不记）。service 重启后续跑轮的回执在这里 ⇒ steer 判定（steerTask）
   *   两级台账任一验到都走 resume，接手同一会话（事故 task_1798466215231_11：只看回报侧
   *   ⇒ 活写者被误判 restart ⇒ 同一 worktree 拉进第二个写者）。
   *   首轮常规跑两边通常同值（openclaw 的 `--session-id` 回报与拉起同一 id）⇒ 零语义差；
   *   重启续跑（resume via restartResume / steer）只有这边有值 —— 这正是要补的证据。
   * 有界：终态两处清理（settle / task.failed）对齐 `taskSessionIds` 的既有口径；
   *   受理重派 = set 覆盖，台账不会长。
   */
  const taskLaunchSessionIds = new Map<string, string>();
  /**
   * 每轮 spawn 的 `onLaunchSessionId` 回执喂账（@since task_1798483731413_34）：钩子抛错
   *   吞掉只记日志 —— 回执坏了不许把 spawn 链带崩（与 runtime 侧同一条纪律）。
   */
  const noteTaskLaunchSessionId = (taskId: string, sessionId: string | null): void => {
    try {
      if (sessionId !== null) taskLaunchSessionIds.set(taskId, sessionId);
    } catch (error) {
      logger(`[task-service] 拉起会话回执记账失败（${taskId}）：${describe(error)}`);
    }
  };

  /**
   * steer 受理表（steer S2）：taskId → 已受理、尚未被续轮接手的追加指令。
   * 只在「受理 → 当前轮收到 error{aborted}」这个窗口里有内容 ⇒ 续轮接手时取走（同一时刻至多一条在途）。
   */
  interface SteerRequest {
    readonly instruction: string;
    readonly by: string;
    readonly at: number;
    readonly mode: 'resume' | 'restart';
  }
  const steerRequests = new Map<string, SteerRequest>();

  /** steer 投递结局台账（task_1797364262794_1）：受理成功时登记「结局未定」，投递层三档
   * 结局各自落账；读口 `steerDeliveryOutcome` 非阻塞快照、读即消费。null = 无结局可报
   * （受理后还没走到投递裁决 / 问晚了）—— 读口如实回 null，**绝不造默认值**（不假装
   * 投过 / 排过 / 退过）。
   */
  type SteerDeliveryLedgerEntry = {
    /** null = 结局未定（受理了、还没走到投递裁决）；三档之一 = 投递层已定。 */
    outcome: SteerDeliveryOutcome | null;
    /** 已被读口读走一次（读即消费：同档不重报）。queued 被读走不删条目 —— 重投窗口
     * 稍后收口成 delivered / bounced 时还得落账；queued→最终档覆盖时复位。 */
    consumed: boolean;
  };
  const steerDeliveryOutcomes = new Map<string, SteerDeliveryLedgerEntry>();
  /** 台账上界（性能纪律）：长期进程里「结算了但没人来读」的旧账靠这条兜底淘汰。 */
  const MAX_STEER_DELIVERY_LEDGER = 128;
  /** 登记一条投递结局台账：同任务旧的按无结局结案清掉（不积历史），换新受理从头来。 */
  const openSteerDeliveryOutcome = (taskId: string): void => {
    if (steerDeliveryOutcomes.size >= MAX_STEER_DELIVERY_LEDGER && !steerDeliveryOutcomes.has(taskId)) {
      // 先收最老的「已结算没人读」（读口该来早来来了）；全是未定的才收最老未定（有界等待的
      // 读者最多等到超时 null —— 128 条未读的极端压力下，如实降级好过无界增长）。
      let evicted = false;
      for (const [id, entry] of steerDeliveryOutcomes) {
        if (entry.outcome !== null) {
          steerDeliveryOutcomes.delete(id);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        const oldest = steerDeliveryOutcomes.keys().next().value;
        if (oldest !== undefined) steerDeliveryOutcomes.delete(oldest);
      }
    }
    steerDeliveryOutcomes.set(taskId, { outcome: null, consumed: false });
  };
  /** 三档落账：queued（等待中）可被 delivered / bounced 覆盖 —— queued 只是投递层的
   * 中间态，这条指令的**最终**结局以窗口收口为准；最终档先到定身，不再改写。 */
  const settleSteerDeliveryOutcome = (taskId: string, outcome: SteerDeliveryOutcome): void => {
    const entry = steerDeliveryOutcomes.get(taskId);
    if (!entry || (entry.outcome !== null && entry.outcome !== 'queued')) return;
    entry.outcome = outcome;
    if (outcome !== 'queued') entry.consumed = false;
  };
  /** 清账（任务终态 / stopTask）：只收「结局未定」的（受理了但没走到投递裁决，任务都终态了
   * 就不会再有结局）；**已结算未读的照留** —— 工具回执读者在任务终态**之后**才来问，不能把
   * 它的答案提前收走（读即消费后自然离场；无人读的旧账由台账上界兜底淘汰）。 */
  const dropSteerDeliveryOutcome = (taskId: string): void => {
    const entry = steerDeliveryOutcomes.get(taskId);
    if (entry && entry.outcome === null) steerDeliveryOutcomes.delete(taskId);
  };

  /** steer 投递结局读口（task_1797364262794_1）：消费最近一次受理的投递结局（**非阻塞**
   * 快照）。返回值：三档结局之一；null = 无结局可报 —— 三种情况都如实回 null：
   * - 没受理过（无登记）；
   * - 受理了但投递还没走到裁决（结局未定）；
   * - 结局刚被上一次读走（**读即消费**：一次受理的结局只报一次，不重复报）。
   * **不造默认值**：投递层没说话就是没说话，不假装 delivered。
   */
  const steerDeliveryOutcome = (taskId: string): Promise<SteerDeliveryOutcome | null> => {
    const entry = steerDeliveryOutcomes.get(taskId);
    if (!entry || entry.outcome === null || entry.consumed) return Promise.resolve(null);
    entry.consumed = true;
    return Promise.resolve(entry.outcome);
  };

  /**
   * 这条 error{aborted} 是不是「追加指令」造成的：是就取走受理记录，不是返回 null。
   * 已受理停止 / 归属移动占位时停止优先 —— 追加指令作废，走既有失败收尾。
   */
  const takeSteerRequest = (
    taskId: string,
    event: { readonly code: TransportErrorCode },
    characterId: string,
  ): SteerRequest | null => {
    if (event.code !== 'aborted') return null;
    const request = steerRequests.get(taskId);
    if (!request) return null;
    steerRequests.delete(taskId);
    if (stopRequestOf(taskId) || assignmentHolds.has(characterId)) return null;
    return request;
  };

  /** 快照带上台账里的会话 id（没记过 ⇒ 不带这个键；DAO 侧 COALESCE 保留库里已有的值）。 */
  const withTaskSessionId = (record: TaskPersistRecord): TaskPersistRecord =>
    taskSessionIds.has(record.id) ? { ...record, sessionId: taskSessionIds.get(record.id) } : record;

  /** 落库（fire-and-forget）：抛错只记日志 —— 历史完整性不绑架任务执行回路。 */
  const persist = (record: TaskPersistRecord): void => {
    if (!deps.persistTask) return;
    try {
      // 快照带上 run 回执（@since S4）：回执是快照上的**可选字段** ⇒ 没跑过 run 的任务
      //   快照逐字不变（零回退）；跑过的任务回执随快照落库（受理那一刻就落 ⇒ 在跑也能查）。
      // 快照同样带上**模型事实**（@since task_1797910368377_15）：名义 / 实跑双字段
      //   随快照落库（走同一条写路径 —— 两处写 = 两份真相）。
      deps.persistTask(withTaskSessionId(withRunReceipt(withModelFact(record))));
    } catch (error) {
      logger(`[task-service] 任务落库回调抛错（${record.id}/${record.status}）：${describe(error)}`);
    }
  };

  /**
   * 追加一条时间线条目（task-214 契约增补④）：**append-only**，抛错只记日志
   * （时间线漏一条不该让任务失败 —— 与 persist 同一纪律）。
   *
   * why 不挂在 persist 里：任务落库与时间线是**两件事**（快照是「现在是什么」，
   *   时间线是「经过了什么」）；合成一个口就得让落库方替时间线决定「这条要不要记」。
   *
   * @param task 任务快照（取 id / characterId）。
   * @param type 事件类型（词表见 TASK_TIMELINE_EVENT_TYPES）。
   * @param at 事件时刻（缺省 = 此刻）。
   * @param payload 附加载荷（JSON 串；缺省 = 无）。
   */
  const recordTimeline = (
    task: CharacterTask,
    type: TaskTimelineEventType,
    at: number = Date.now(),
    payload?: string
  ): void => {
    if (!deps.persistTimeline) return;
    const entry: TaskTimelineEntry = {
      taskId: task.id,
      characterId: task.characterId,
      type,
      at,
      day: taskTimelineDay(at),
      ...(payload !== undefined ? { payload } : {}),
    };
    try {
      deps.persistTimeline(entry);
    } catch (error) {
      logger(`[task-service] 时间线追加抛错（${task.id}/${type}）：${describe(error)}`);
    }
  };

  // ==========================================================================
  // 审批续段的持久化与跨重启恢复（@since task_249 / AGENT-AUTOLOOP P0-1）
  // ==========================================================================

  /** core 当前状态里的任务（真相源；tasks 缺省 = 老快照裁剪态）。 */
  const coreTaskById = (taskId: string): CharacterTask | null => {
    const tasks = deps.getState().tasks;
    if (!tasks) return null;
    return tasks.find((task) => task.id === taskId) ?? null;
  };

  /**
   * **按副本**取那条任务（@since task_1798725039410_7 · 跨副本 steer）。
   *
   * why 需要它：live store 一次只装一本副本的实体 ⇒ 别的副本的任务在 live 里就没有了
   *   （只在 app 层镜像桶里）。跨副本 steer 要对那条任务动手 ⇒ 先按副本把它找出来。
   * 缺省（不传 instanceId）⇒ 走 live store（既有口径逐字不变）。
   */
  const coreTaskByIdInInstance = (
    taskId: string,
    instanceId: ProjectInstanceId,
  ): CharacterTask | null => {
    const target = scopeOf(instanceId);
    const task = readTaskRowInInstance(manager.store, target, taskId);
    if (task === null) return null;
    // 归属判据：那一本副本里的那一条（id 全局唯一，但归属仍是判据的一部分）。
    return scopeOf(task.instanceId) === target ? task : null;
  };

  /**
   * 运行中产出快照落库（@since task_1797489309069_9，SPEC D2「运行中 output 实时可见」）。
   *
   * what：任务运行期间把「截至此刻的累计产出」写进持久层（status 仍 'running'）——
   *   此前 output 列在 running 期恒空串（只有终态才落），库面读口（MCP
   *   stratix_task_status include_output:true 走 readTaskOutputFromDatabase）整段空窗。
   * 口径：
   *   - **尾部优先**：产出超过 MAX_TASK_SUMMARY_LEN 码点时留**尾**（slice 掉头部）——
   *     与 output_tail / 实时 tail 视图同一取向：「现在干到哪了」在最末尾，截头只剩铺垫；
   *   - **节流由调用方锚定**：只在「输出活动」既有节流拍（OUTPUT_ACTIVITY_EVENT_INTERVAL_MS）
   *     上被调，不另立时钟 —— 落库频率与会话埋点同拍，起步窗口内同样不落；
   *   - **终态让路**：落库前重读 core 当前快照 —— 已被收尾路径改判（completeTask /
   *     failTask 的全文 / 原因已落）⇒ 不落（绝不拿旧摘要盖掉终态真相）；
   *   - fire-and-forget（persist 抛错只记日志），不给执行回路添任何 await。
   */
  const persistRunningOutputSnapshot = (taskId: string, accumulated: string): void => {
    const current = coreTaskById(taskId);
    if (!current || current.status !== 'running') return;
    const tail =
      accumulated.length > MAX_TASK_SUMMARY_LEN
        ? accumulated.slice(accumulated.length - MAX_TASK_SUMMARY_LEN)
        : accumulated;
    persist({ ...taskEventToRecord(current), output: tail });
  };

  // ==========================================================================
  // run 上下文：派单侧生成 runId + 任务面回执（@since task_1797896411455_20 · Agent 兼容 S4）
  // ==========================================================================
  //
  // 口径总览（AGENT-COMPAT §7.3 / §7.4 / §7.6）：
  //   ① **分配权在派单侧**：传输层只透传 `SpawnOptions.runId`、不生成不改写
  //      （见 SpawnOptions.runId 的注释）；本层在**派单装配处**生成。
  //   ② **粒度 = 一次 transport 派发（一个 run）**：一个 runId 对应一条事件流，
  //      该流内 `seq` 从 1 连续递增、无重复（传输层保证）。
  //      why 不按「任务回合」给：瞬时过载退避会**重拉同一回合**（多次派发）⇒ 一个回合可能
  //      多个 runId；按派发给 ⇒ 每个 runId 的 seq 口径始终自洽（不会出现同一 runId 下 seq 重复）。
  //   ③ **受理 ≠ 完成**：`accepted` 只表示「进程已拉起、本轮在跑」；`done` 才表示本轮完成。
  //      任务面把两态分别记进回执（state = accepted / done / error）—— 不许把受理渲染成完成。

  /**
   * 派单侧生成 runId（@since S4）—— 传输层不分配（见上 ①）。
   *
   * 形状：`run_<时刻36>_<序号36>_<随机36>` —— 时刻给人读、序号保证同进程内不重复、
   *   随机段保证跨进程/跨时刻不撞（同一条任务的重试轮次各拿一个）。
   */
  let runIdSeq = 0;
  const nextRunId = (): string => {
    runIdSeq += 1;
    const stamp = (deps.now?.() ?? Date.now()).toString(36);
    const salt = Math.random().toString(36).slice(2, 8);
    return `run_${stamp}_${runIdSeq.toString(36)}_${salt}`;
  };

  /**
   * run 回执台账（进程内）：taskId → 该任务当前这一轮的受理事实。
   *
   * why 有界：任务可以无限制地派（性能红线：数据不许无限长）⇒ 超过
   *   {@link MAX_TASK_RUN_RECEIPTS} 就淘汰**最老**的那条（Map 的插入序 = 写入序）。
   *   落库那份（`task_run_receipts`）按任务数封顶，不受这个上限约束。
   */
  const MAX_TASK_RUN_RECEIPTS = 200;
  const taskRunReceipts = new Map<string, TaskRunReceipt>();
  /**
   * 零运行事件终局的证据（@since task_1798051043267_16 · R2）—— taskId → 传输层给的终局证据。
   *
   * why 单独一张表：执行环（跑 transport）与交付收尾（判零改动 / 交付验证）在不同闭包深度上，
   *   证据得从执行环**带到**收尾面 —— 不带的话，收尾面只知道「没有 diff」，
   *   只能落 zero_change / verification_failed 泛码（真机事故 2026-12-24 01:32-01:46 dsh 三案）。
   *
   * why 有界：任务可以无限制地派（性能红线：数据不许无限长）⇒ 超过
   *   {@link MAX_ZERO_EVENT_TERMINAL_EVIDENCE} 就淘汰**最老**的那条（Map 的插入序 = 写入序），
   *   与 {@link MAX_TASK_RUN_RECEIPTS} 同一 idiom。
   */
  const zeroEventTerminalEvidence = new Map<
    string,
    {
      readonly parsedEventCount: number;
      readonly exitCode: number;
      readonly stderrTail: string;
      readonly lifetimeMs: number;
      readonly cwd: string | null;
      readonly swallowedParseCount?: number;
      readonly swallowedParseFirst?: string | null;
    }
  >();
  /** 终局证据表的封顶（与 run 回执表同量级；超出淘汰最老的一条 ⇒ 数据不许无限增长）。 */
  const MAX_ZERO_EVENT_TERMINAL_EVIDENCE = 200;
  /**
   * 记一笔终局证据（@since task_1798051043267_16 · R2）—— 同任务覆盖 + 超限淘汰最老的一条。
   */
  const rememberZeroEventTerminalEvidence = (
    taskId: string,
    evidence: {
      readonly parsedEventCount: number;
      readonly exitCode: number;
      readonly stderrTail: string;
      readonly lifetimeMs: number;
      readonly cwd: string | null;
      readonly swallowedParseCount?: number;
      readonly swallowedParseFirst?: string | null;
    },
  ): void => {
    zeroEventTerminalEvidence.delete(taskId); // 重新写 ⇒ 插入序刷新成「最新」
    zeroEventTerminalEvidence.set(taskId, evidence);
    while (zeroEventTerminalEvidence.size > MAX_ZERO_EVENT_TERMINAL_EVIDENCE) {
      const oldest = zeroEventTerminalEvidence.keys().next();
      if (oldest.done) break;
      zeroEventTerminalEvidence.delete(oldest.value);
    }
  };
  /**
   * 幂等派单键 → 任务 id（进程内索引；AGENT-COMPAT §7.6「受理结果未知时查原 run」的进程内落点）。
   * 落库那份索引在 `task_run_receipts.idempotency_key` 上（跨重启可查）。
   */
  const runTaskIdByIdempotencyKey = new Map<string, string>();

  /** 台账淘汰（超上限时丢最老的一条，并清掉指向它的幂等索引）。 */
  const trimRunReceipts = (): void => {
    while (taskRunReceipts.size > MAX_TASK_RUN_RECEIPTS) {
      const oldest = taskRunReceipts.keys().next();
      if (oldest.done) break;
      taskRunReceipts.delete(oldest.value);
      for (const [key, taskId] of runTaskIdByIdempotencyKey) {
        if (taskId === oldest.value) runTaskIdByIdempotencyKey.delete(key);
      }
    }
  };

  /**
   * 一轮派发的 run 观察器（@since S4）——
   *   消费 transport 事件时把「受理 / 完成 / 出错」与 seq 跨度记进台账。
   */
  interface RunObserver {
    /** 本轮 runId（注入 `SpawnOptions.runId` 的那个）。 */
    readonly runId: string;
    /** 观测一条 transport 事件（不属于本轮的事件一律忽略 —— 见下「归属判据」）。 */
    observe(event: TransportEvent): void;
  }

  /**
   * 开一轮 run（派单装配处调用）：建观察器 + 备好回执骨架。
   *
   * 归属判据：**只有带上本轮 runId 的事件**才算本轮的事件 ——
   *   熔断器快失败事件（rate_limited，自己造的、不经 transport）与退避环的合成事件
   *   都**没有** runId ⇒ 不算本轮事件（那一轮压根没起进程，回执不该冒充「跑过一轮」）。
   */
  const beginRun = (task: CharacterTask, kind: AgentKind, runId: string): RunObserver => {
    const taskId = task.id;
    const idempotencyKey = task.idempotencyKey;
    /** 该任务**首次**派发的 runId（幂等重放口径：§7.6「返回首次 task/run」）。 */
    const firstRunId = taskRunReceipts.get(taskId)?.firstRunId ?? runId;
    let state: TaskRunState = 'accepted';
    let seqMax = 0;
    let eventCount = 0;
    let acceptedAt: number | undefined;
    let settledAt: number | undefined;
    /** 期望的下一个 seq（流内从 1 连续递增 —— 断了要如实说）。 */
    let expectedSeq = 1;

    /** 回执快照（不可变对象 —— 每次变更重建一份，台账里不留可变引用）。 */
    const snapshot = (): TaskRunReceipt => ({
      taskId,
      runId,
      firstRunId,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      kind,
      state,
      seqMax,
      eventCount,
      ...(acceptedAt !== undefined ? { acceptedAt } : {}),
      ...(settledAt !== undefined ? { settledAt } : {}),
      updatedAt: Date.now(),
    });

    /** 把回执写进台账（+ 幂等索引）。 */
    const publish = (): void => {
      taskRunReceipts.set(taskId, snapshot());
      if (idempotencyKey !== undefined && !runTaskIdByIdempotencyKey.has(idempotencyKey)) {
        runTaskIdByIdempotencyKey.set(idempotencyKey, taskId);
      }
      trimRunReceipts();
    };

    return {
      runId,
      observe: (event: TransportEvent): void => {
        if (event.runId !== runId) return; // 不属于本轮的事件（熔断器 / 合成事件）—— 忽略
        eventCount += 1;
        if (typeof event.seq === 'number') {
          if (event.seq !== expectedSeq) {
            // seq 断裂（重复 / 跳号）—— 如实记一行，不静默吞（传输层保证从 1 连续递增）。
            logger(`[task-service] run 事件 seq 断裂（${taskId}/${runId}）：期望 ${expectedSeq}，实到 ${event.seq}`);
          }
          expectedSeq = event.seq + 1;
          if (event.seq > seqMax) seqMax = event.seq;
        }
        if (event.type === 'accepted') {
          // 受理：**只表示进程已拉起、本轮在跑**（≠ 完成）。
          state = 'accepted';
          acceptedAt = event.receipt.startedAt;
          publish();
          // 受理那一刻就把回执落库 —— 「受理结果未知时查原 run」要能查得到（§7.6）。
          persistRunReceipt(taskId);
          return;
        }
        if (event.type === 'done') {
          state = 'done';
          settledAt = Date.now();
          publish();
          return;
        }
        if (event.type === 'error') {
          state = 'error';
          settledAt = Date.now();
          publish();
          return;
        }
        // 中间事件（message / tool_use / tool_result / session）：进度如实记进回执
        //   （seq 跨度是**观测到**的当前值 —— 收尾时随终态快照一起落库）。
        publish();
      },
    };
  };

  /** 快照带上该任务的 run 回执（没跑过 run ⇒ 不带这个键 ⇒ 老快照逐字不变）。 */
  const withRunReceipt = (record: TaskPersistRecord): TaskPersistRecord => {
    const receipt = taskRunReceipts.get(record.id);
    if (!receipt) return record;
    return { ...record, runReceipt: receipt };
  };

  /**
   * 快照带上该任务的**模型事实**（@since task_1797910368377_15）——
   *   没记过模型事实 ⇒ 不带这个键 ⇒ 老快照逐字不变（零回退）。
   */
  const withModelFact = (record: TaskPersistRecord): TaskPersistRecord => {
    const fact = taskModelFacts.get(record.id);
    if (!fact) return record;
    return { ...record, modelFact: fact };
  };

  /**
   * 把当前回执连同任务快照落库（受理那一刻就落 ⇒ 任务**在跑时**也能查原 run）。
   *
   * why 走既有落库口（persist）：那是任务快照的唯一写路径；回执是快照上的**可选字段** ⇒
   *   落库层（DAO）顺带写回执行 —— 不另开一条写通道（两处写 = 两份真相）。
   */
  const persistRunReceipt = (taskId: string): void => {
    const current = coreTaskById(taskId);
    if (!current) return;
    persist(taskEventToRecord(current));
  };

  /**
   * run 回执读口（按任务 id）：该任务当前这一轮的受理事实；没跑过 run ⇒ null。
   *
   * why 读口在服务上而不只在库里：库那份要经 DAO 读（跨重启可查），这份是**进程内即时**读口
   *   （运行中的任务问「这一轮受理了没」不必绕库）。
   */
  const runReceipt = (taskId: string): TaskRunReceipt | null => taskRunReceipts.get(taskId) ?? null;

  /**
   * run 回执读口（按**幂等派单键**）—— AGENT-COMPAT §7.6「受理结果未知时查原 request/run，
   * 不能新建一单碰运气」的可执行落点（进程内版；跨重启版见 DAO 的 loadRunReceiptByIdempotencyKey）。
   */
  const runReceiptByIdempotencyKey = (idempotencyKey: string): TaskRunReceipt | null => {
    const taskId = runTaskIdByIdempotencyKey.get(idempotencyKey);
    if (taskId === undefined) return null;
    return taskRunReceipts.get(taskId) ?? null;
  };

  // ==========================================================================
  // 拉取式任务：认领 / 软预留 / 租约（SAC A1）
  // ==========================================================================

  /** 拉取式簿记的时钟（票的有效期 / 软预留 / 候选等待时长读它）。租约的到期与否由任务域自己的时钟裁决，两套不换算。 */
  const pullNow = deps.now ?? ((): number => Date.now());
  /**
   * 认领锁台账（@since task_1797240350850_1，悬赏制的原子认领）—— 进程内台账。
   * 判据只有一份，在 @stratix-rts/task-engine 的 claim-lock.ts（会话绑定 / 孤儿接管 / 父子继承，
   * 语义移植自 LRA 的 locks_manager.py，只读参考）；IO 在 services/task-claim-lock-service.ts。
   * 原子性来自本服务认领段的同步读-判-写（进门到提交之间没有 await），台账不落盘 ——
   * 两个进程各写各的文件不会更安全，只会造出第二份真相。
   */
  const claimLocks = createTaskClaimLockService({ now: pullNow });
  /**
   * 自造任务台账（@since task_1797240350850_1，受控通道）—— 门槛判据在 @stratix-rts/task-engine 的
   *   self-authored-task.ts（无 parentGoalId 直接拒 / 缺理由证据拒 / 创建者不自审自批）；
   *   IO 在 services/self-authored-task-service.ts。台账只管提案与闸，不碰任务相位。
   */
  const selfAuthoredTasks = createSelfAuthoredTaskService({ now: pullNow });
  /** 唤醒票台：每个服务实例一张，纯内存 —— 进程重启即清空（落盘后置，见文件头）。 */
  const wakeTickets = createWakeTicketTable({
    now: pullNow,
    ...(deps.wakeTicketSecret ? { createSecret: deps.wakeTicketSecret } : {}),
  });
  /** taskId → 这条拉取式任务的 worktree 租约（后续切片的 complete / fail 收尾用；任务离开 running 即清）。 */
  const pullWorkspaces = new Map<string, TaskWorkspaceLease>();
  /** taskId → 交付的在途结果（@since task_1798510930750_72）：复核要真跑验收命令，重复调用并入同一份；结算即清。 */
  const pullDeliveriesInFlight = new Map<string, Promise<PullCompleteOutcome>>();
  /** taskId → 认领的在途结果（同一 worker 再来时回同一份）；任务离开 running 即清。 */
  const pullClaimOutcomes = new Map<string, Promise<PullClaimOutcome>>();
  /** 票 id → 那一次认领的结果（幂等键 = 票 id）；票过期即清。 */
  const pullTicketOutcomes = new Map<string, {
    readonly expiresAt: number;
    readonly outcome: Promise<PullClaimOutcome>;
  }>();
  let leaseSweeper: ReturnType<typeof setInterval> | null = null;
  /**
   * 硬超时兜底巡检器（@since task_1797213020364_51）：随执行现场起停（第一条现场挂上、
   *   最后一条 finally 撤下；stop() 兜底清）。unref —— 与租约巡检器同一纪律（定时器不吊住进程）。
   */
  let timeoutReaperSweeper: ReturnType<typeof setInterval> | null = null;
  /** 兜底巡检的实际周期（构造期解析一次）：deps 注入正的有限数才采纳，否则回落 5s。 */
  const timeoutReaperSweepIntervalMs = resolveTimeoutReaperSweepIntervalMs(
    deps.timeoutReaperSweepIntervalMs
  );
  // —— 孤儿巡检（@since task_1798191876454_1）：判死 → 结算 + steer 死信 ——
  let orphanReaperSweeper: ReturnType<typeof setInterval> | null = null;
  /** 孤儿巡检的实际周期（构造期解析一次）：deps 注入正的有限数才采纳，否则回落 30s。 */
  const orphanReaperSweepIntervalMs = resolveOrphanReaperSweepIntervalMs(
    deps.orphanReaperSweepIntervalMs
  );
  /** 孤儿结算宽限（构造期解析一次）：0 / 正的有限数都采纳，负数 / 非有限数回落 15min。 */
  const orphanSettleGraceMs =
    deps.orphanSettleGraceMs !== undefined &&
    Number.isFinite(deps.orphanSettleGraceMs) &&
    deps.orphanSettleGraceMs >= 0
      ? deps.orphanSettleGraceMs
      : ORPHAN_SETTLE_GRACE_MS;
  /**
   * steer 死信台账（孤儿任务的挂在受理表里的指令按巡检拍计数）：连读
   *   {@link ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS} 拍仍无现场可投 ⇒ 死信。
   *   有界硬顶 + 淘汰最老，与 {@link MAX_TASK_RUN_RECEIPTS} 同一 idiom（perf 红线：表不无限涨）。
   */
  const orphanSteerAttempts = new Map<string, number>();
  const trimOrphanSteerAttempts = (): void => {
    while (orphanSteerAttempts.size > MAX_ORPHAN_STEER_ATTEMPTS_LEDGER) {
      const oldest = orphanSteerAttempts.keys().next();
      if (oldest.done) return;
      orphanSteerAttempts.delete(oldest.value);
    }
  };

  /**
   * 死信**收尾**的在途台账（@since task_1798304567922_52 · mission_61 R3）。
   *
   * what：死信 ⇒ 任务落终态的收尾是**异步**的（failTaskWithRescue ⇒ manager.failTask），
   *   而「死信事实」（受理表里的追加指令 / 投递结局 / 连拍计数）在 R2 里是**收尾之前**就清掉的
   *   ⇒ 收尾抛错时，catch 只写一行「下一拍重试」，可下一拍已经没有事实可重试 ⇒ 任务永远
   *   停在 running（僵尸：没有执行体、也没有管理出口 cancel 拒 task_not_cancellable）。
   *   父会话探针实证：`/tmp/task-37-review-dead-letter-retry.log`（首次收尾抛错 ⇒ 下一拍
   *   期望 failed、实际 running）。
   *
   * 本台账 = 「死信事实仍在、收尾待成功」的**在途标记**：
   *   - 键 = taskId（一条追加指令至多一条死信）；值 = 冻结的死信事实 + 在途标记；
   *   - 在途（inFlight）⇒ 同一收尾 Promise 未 settle ⇒ 不再调第二次 failTask（防重入）；
   *   - 收尾成功 ⇒ 受理表 / 投递结局 / 连拍台账一起清（成功才清账）；
   *   - 收尾失败 ⇒ 事实原样留着 ⇒ 下一拍**只重试收尾**（不重复留证 / 不重复落库）。
   *
   * 有界硬顶 + 淘汰最老（与连拍台账同 idiom，perf 红线：表不无限涨）。淘汰的那条
   * 连拍计数留着 ⇒ 下一拍会重新挂上收尾（留证只在首次坐实时记一条 ⇒ 不重复 step）。
   */
  interface SteerDeadLetterPending {
    /** 冻结的死信事实（首次坐实的那份）：重试时逐字复用 ⇒ 失败原因 / 留证不漂。 */
    readonly facts: SteerDeadLetterFacts;
    /** 收尾 Promise 在途（同一收尾未 settle ⇒ 不重复调 failTask）。 */
    inFlight: boolean;
  }
  const deadLetterPending = new Map<string, SteerDeadLetterPending>();
  /** 死信收尾台账的容量上限（perf 红线：表不无限涨）。 */
  const MAX_STEER_DEAD_LETTER_PENDING = 200;
  /** 登记一条死信收尾（在途台账）；溢出时淘汰最老的一条并留一行日志。 */
  const registerDeadLetterPending = (taskId: string, pending: SteerDeadLetterPending): void => {
    if (!deadLetterPending.has(taskId) && deadLetterPending.size >= MAX_STEER_DEAD_LETTER_PENDING) {
      const oldest = deadLetterPending.keys().next();
      if (!oldest.done) {
        deadLetterPending.delete(oldest.value);
        logger(
          `[task-service] 死信收尾台账溢出：淘汰最老的一条（${oldest.value}）` +
            `（它的连拍计数仍在 ⇒ 下一拍重新挂上收尾，留证不重复）`,
        );
      }
    }
    deadLetterPending.set(taskId, pending);
  };

  /** 清掉一条拉取式任务的认领簿记（任务离开 running：终态 / 租约过期）。按票缓存的结果不动 —— 重放仍回同一份。 */
  const releasePullBookkeeping = (taskId: string): void => {
    pullClaimOutcomes.delete(taskId);
    pullWorkspaces.delete(taskId);
  };

  const prunePullTicketOutcomes = (): void => {
    const at = pullNow();
    for (const [ticketId, entry] of pullTicketOutcomes) {
      if (entry.expiresAt <= at) pullTicketOutcomes.delete(ticketId);
    }
  };

  /** 当前副本里的任务（候选 / 在办 / 互斥都是每副本的）。 */
  const pullScopedTasks = (state: {
    readonly tasks?: readonly CharacterTask[];
    readonly activeInstanceId?: string | null;
  }): readonly CharacterTask[] =>
    filterInstanceScope(state.tasks ?? [], state.activeInstanceId);

  /**
   * 这个 worker 认领持有中的拉取式任务（规则上至多一条；真有多条时取最近认领的那条）。
   * `forBoundTicket`（SAC FIX5 · R4-01）：带绑定票的认领把 needs_copilot 不算占位 —— 泵的并发位
   * 已经为等副驾的任务腾出（core/dispatch/pump.ts 同一句、同一个常量），票要能领到新任务。
   * 只对绑定票生效：worker 自己不带票重问「我手里这条」（幂等回执）仍要能看到 needs_copilot 的在办，
   * 否则无票认领会绕开「至多一条在办」去领第二条。
   */
  const inFlightPullTaskOf = (
    workerId: string,
    state: Parameters<typeof pullScopedTasks>[0],
    forBoundTicket = false
  ): CharacterTask | null => {
    let found: CharacterTask | null = null;
    for (const task of pullScopedTasks(state)) {
      const claim = task.claim;
      if (!isPullTask(task) || !isInFlightTask(task) || !claim) continue;
      // 等副驾的不占位（只对绑定票的认领）—— 把它算在办的话，泵叫醒 worker 领新任务时会被旧任务的回执顶掉。
      if (forBoundTicket && task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT) continue;
      if (claim.workerId !== workerId || claim.expiredAt !== undefined) continue;
      if (!found || claim.claimedAt > (found.claim?.claimedAt ?? claim.claimedAt)) found = task;
    }
    return found;
  };

  const pullCandidateView = (task: CharacterTask, now: number): PullClaimCandidateView => ({
    task_id: task.id,
    title: pullTaskTitle(task),
    kind: task.labels?.kind ?? '',
    priority: task.priority ?? DEFAULT_MISSION_PRIORITY,
    waitingMs: Math.max(0, now - task.createdAt),
  });

  /**
   * 认领持有中的任务 → 回执。租约不在内存里（不是本进程认领的）⇒ 工作区信息如实给 null，不编；
   * 作用域令牌同理（scopeToken 缺省 null）。
   */
  const pullReceiptOf = (
    task: CharacterTask,
    lease: TaskWorkspaceLease | null,
    scopeToken: string | null = null,
  ): PullClaimReceipt => {
    const claim = task.claim;
    const delivery = task.workspace?.delivery ?? null;
    return {
      task_id: task.id,
      identity: claim?.wakeTicketId !== undefined ? 'wake_ticket' : 'driver-fallback',
      worker_id: claim?.workerId ?? '',
      workspace: lease
        ? { path: lease.cwd, branch: lease.branch, baseCommit: lease.baseCommit }
        : null,
      spec: task.spec ?? { text: task.prompt, version: 1 },
      delivery,
      verification_commands: delivery?.verificationCommands ?? [],
      scope_token: scopeToken,
      claim_epoch: claim?.epoch ?? 0,
      lease_until: claim?.leaseUntil ?? 0,
    };
  };

  /** 不带票（或票面没有任务提示）时「没有可领」的回答：无候选 / 全被排除，附逐条原因。 */
  const pullNothingClaimable = (
    selection: ReturnType<typeof selectPullCandidates>,
  ): PullClaimOutcome => {
    // 钉死通道非空才进失败面（m127）：无钉死 ⇒ 无 units_pinned 键、message 判据结果与此前逐字一致。
    const unitsPinned = selection.unitsPinnedOut;
    const withUnitsPinned = unitsPinned !== undefined && unitsPinned.length > 0;
    return {
      ok: false,
      code: 'no_claimable_task',
      // 「什么都没有」的判据 = 没有被排除的、也**没有**被钉死拦下的 —— 否则明明有任务因钉死拒绝，
      //   却对 worker 说「当前没有排队的拉取式任务」（回执自相矛盾）。无钉死路径：短路项恒 false，判据不变。
      message: selection.excluded.length === 0 && !withUnitsPinned
        ? '当前没有排队的拉取式任务'
        : '排队的拉取式任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 被别的 worker 软预留）',
      reason: selection.excluded.length === 0 && !withUnitsPinned ? 'no_candidates' : 'all_excluded',
      excluded: selection.excluded,
      ...(withUnitsPinned ? { units_pinned: unitsPinned } : {}),
      next_candidate: null,
    };
  };

  /**
   * 票面的任务一条都领不了时的回答（DESIGN §9.5「输了不白跑」）：
   *   - 有任务被别的 worker **领走或占住** ⇒ `claim_conflict`；
   *   - 否则（依赖未满足 / 写范围互斥 / 已不在排队）⇒ `task_not_claimable`；
   *   两种都附票面任务的逐条去向，以及此刻对这名 worker 最合适的下一条候选（票面之外的）。
   */
  const pullHintsUnclaimable = (
    hints: readonly string[],
    selection: ReturnType<typeof selectPullCandidates>,
    state: Parameters<typeof pullScopedTasks>[0],
    now: number,
  ): PullClaimOutcome => {
    const excludedBy = new Map(selection.excluded.map((entry) => [entry.taskId, entry.reason]));
    // 票面任务被钉死拦下的映射（m127）：钉死独立通道按 taskId 建索引 —— 去向词表扩 'units_pinned'。
    const pinnedBy = new Map(
      (selection.unitsPinnedOut ?? []).map((entry) => [entry.taskId, entry]),
    );
    const tasks = hints.map((hint) => {
      const task = pullScopedTasks(state).find((item) => item.id === hint);
      let reason: PullHintDisposition;
      if (!task || task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
        reason = 'unavailable';
      } else if (task.status !== 'queued') {
        // running / awaiting_approval：租约已过期的也算 —— 旧 worker 可能还在写，保守按「在别人手里」报。
        reason = 'claimed_by_other';
      } else {
        // 钉死拦下的优先报（认领资格拒绝 —— 比三值互斥更早命中，引擎侧闸就在那三道之前）。
        const pinned = pinnedBy.get(hint);
        reason = pinned !== undefined ? 'units_pinned' : (excludedBy.get(hint) ?? 'unavailable');
      }
      return { task_id: hint, reason };
    });
    const lost = tasks.some((entry) => entry.reason === 'claimed_by_other' || entry.reason === 'held_for_other');
    // 票面的任务都领不了 ⇒ 候选里只剩票面之外的；头一条就是「下一条候选」。
    const next = selection.candidates[0];
    const next_candidate = next ? pullCandidateView(next, now) : null;
    // 钉死通道原样透传（m127）：非空才带 —— 无钉死路径的回执无此键（零回归）。
    const unitsPinnedOut = selection.unitsPinnedOut;
    const withUnitsPinned = unitsPinnedOut !== undefined && unitsPinnedOut.length > 0;
    const conflictBody = {
      ...(withUnitsPinned ? { units_pinned: unitsPinnedOut } : {}),
      tasks,
      next_candidate,
    };
    return lost
      ? {
          ok: false,
          code: 'claim_conflict',
          message: '票面上的任务已被别的 worker 领走或占住',
          ...conflictBody,
        }
      : {
          ok: false,
          code: 'task_not_claimable',
          message: '票面上的任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 已不在排队）',
          ...conflictBody,
        };
  };

  /** 认领快照的同步落库：strict 口优先（抛错 = 失败 ⇒ 认领不提交）；没接 strict 口的宿主退回尽力落一次。 */
  const persistPullClaim = (claimed: CharacterTask): void => {
    const record = withTaskSessionId(taskEventToRecord(claimed));
    if (deps.persistTaskStrict) {
      deps.persistTaskStrict(record);
      return;
    }
    // 退回尽力落一次：落**同一条记录**（此前直接传 CharacterTask —— 形状不同，
    //   落进库的是 core 快照而非落库记录；task-214 起 artifacts 两边形状不同，
    //   编译器直接把这条 latent bug 顶了出来）。
    persist(record);
  };

  /**
   * 给一条刚认领成功的任务签发作用域令牌（SAC A3）：绑定 任务 / worker / epoch，
   * 有效期 = 这份租约的时长 + 余量（SAC FIX2 · F-02：令牌至少活到租约之后 5 分钟）。
   * 时长是「一段时间」而不是「某个时刻」—— 租约的时刻在任务域的时钟上，令牌的时刻在凭据服务的时钟上，两套不换算。
   * 没接凭据口 ⇒ null；认领不在持有中（已过期）⇒ null（过期不签发）。
   * 签发口抛错原样抛给调用方（claimPullTask 的收尾处决定怎么处置）。
   */
  const issuePullClaimScopeToken = (claimed: CharacterTask): string | null => {
    const credentials = deps.taskClaimCredentials;
    if (!credentials) return null;
    const claim = claimed.claim;
    if (!claim || claim.expiredAt !== undefined) return null;
    return credentials.issueTaskClaimCredential({
      taskId: claimed.id,
      workerId: claim.workerId,
      characterId: claimed.characterId,
      epoch: claim.epoch,
      ttlMs: Math.max(1, claim.leaseUntil - claim.claimedAt) + PULL_SCOPE_TOKEN_LEASE_GRACE_MS,
    }).token;
  };

  /**
   * 续租之后同步续作用域令牌（SAC FIX2 · F-02）：刚续上的租约还剩 leaseMs ⇒ 令牌续到「此刻起 leaseMs + 余量」。
   * 续不了（没接续期口 / 续期口抛错）不让心跳失败：租约已经续上并落库，令牌只是跟着租约走的那一个；
   * 失败留一条日志 —— 令牌没续上时 worker 手里那枚到点会被 scope guard 拒，下一次心跳成功即补上。
   */
  const extendPullClaimScopeToken = (renewed: CharacterTask, leaseMs: number): void => {
    const extend = deps.taskClaimCredentials?.extendTaskClaimCredential;
    const claim = renewed.claim;
    if (!extend || !claim) return;
    try {
      extend({ taskId: renewed.id, epoch: claim.epoch, ttlMs: leaseMs + PULL_SCOPE_TOKEN_LEASE_GRACE_MS });
    } catch (error) {
      logger(`[task-service] 作用域令牌续期失败（任务 ${renewed.id} / epoch ${claim.epoch}）：${describe(error)}`);
    }
  };

  /**
   * 提交之后的那一段（只有赢家走到这里）：准备隔离工作区 → 签作用域令牌 → 回执。
   * 认领此刻已经落地（内存 + 库都是 running），回不去 queued（状态机没有「退认领」）——
   * 工作区备不出来就走派单式同一处置：任务如实 failed；票不退（一票至多一次认领）。
   */
  const finishPullClaim = async (
    claimed: CharacterTask,
    identity: PullClaimIdentity,
    sourceCwd: string | undefined,
  ): Promise<PullClaimOutcome> => {
    let lease: TaskWorkspaceLease | null = null;
    if (claimed.workspace) {
      try {
        // 唯一的 await —— 在认领提交之后（见 claimPullTask 的同步段说明）。
        lease = await deps.workspaceLifecycle!.prepare({
          taskId: claimed.id,
          sourceCwd: sourceCwd ?? '',
          workspace: claimed.workspace,
        });
      } catch (error) {
        const reason = `隔离工作区创建失败：${describe(error)}`;
        manager.failTask(claimed.id, reason);
        return { ok: false, code: 'workspace_unavailable', message: reason, claimed: true };
      }
      pullWorkspaces.set(claimed.id, lease);
    }
    // 作用域令牌（SAC A3 × A1）：认领已提交、工作区已备好 —— 只在这条成功路径上签发。
    // 明文随回执进在途结果：同一张票重放 / 同一 worker 再认领拿到的是同一份（claimPullTask 登记的那一个 Promise）。
    let scopeToken: string | null;
    try {
      scopeToken = issuePullClaimScopeToken(claimed);
    } catch (error) {
      // 签不出令牌就不开工：没接凭据口时上面回 null、走不到这里；接了却签失败（落盘失败 / 在期凭据满了）⇒
      // 与工作区备不出来同一处置 —— 认领早已提交、回不去 queued，任务如实 failed，票不退。
      const reason = `作用域令牌签发失败：${describe(error)}`;
      manager.failTask(claimed.id, reason);
      return { ok: false, code: 'workspace_unavailable', message: reason, claimed: true };
    }
    return {
      ok: true,
      receipt: { ...pullReceiptOf(claimed, lease, scopeToken), identity },
      candidates: [],
      excluded: [],
    };
  };

  /**
   * 阻塞提问超时收尾（SAC FIX2 · F-03）：pipeline 先落地、再按失败收 —— 收尾事件（task.failed ⇒ settlePullTaskTerminal）
   * 带出去的就是最终那份现场（attempts + 1、lastError = question_timeout）；落快照、关会话、清认领簿记、收工作区
   * 都在那条既有的收尾路径上。worker 位随之释放（任务不再在办）；「需要你」里的 task_question 一项只读在办任务，随之消失。
   * 返回收尾后的任务；状态机拒绝（已不在办）返回 null —— 这一拍不再动它。
   */
  const failPullQuestionTimeout = (task: CharacterTask, claim: TaskClaim): CharacterTask | null => {
    const askedAt = task.pipeline?.question?.askedAt;
    const waitedMs = askedAt === undefined ? questionTimeoutMs : pullNow() - askedAt;
    recordPullResultEvent(task, 'task.question_timed_out', {
      task_id: task.id,
      worker_id: claim.workerId,
      question_timeout_ms: questionTimeoutMs,
      waited_ms: waitedMs,
    });
    patchPullTaskPipeline(task.id, pipelineAfterQuestionTimeout(task.pipeline));
    const finished = manager.failTask(
      task.id,
      `${QUESTION_TIMEOUT}：阻塞提问等了 ${waitedMs} 毫秒没人回答，任务按失败收（worker 位已释放）`
    );
    logger(
      finished
        ? `[task-service] 阻塞提问超时：任务 ${task.id} 按失败收（等了 ${waitedMs} 毫秒 / 上限 ${questionTimeoutMs}；worker ${claim.workerId} 的位子已释放）`
        : `[task-service] 阻塞提问超时：任务 ${task.id} 的失败收尾被状态机拒绝（已不在办）`
    );
    return finished;
  };

  /**
   * 扫租约：到期的只做「标过期并递增 epoch」（相位不变、不重排、不收进程 —— 后续切片的事）。返回本次标过期的条数。
   * 停在 needs_copilot 的阻塞提问不计租约；但等超过 questionTimeoutMs（缺省 4 小时）⇒ 按失败收（SAC FIX2 · F-03）。
   * 停在 needs_copilot 等回答的阻塞提问不计租约（SAC B04）：这一轮已经结束、没人心跳，标过期会把挂起的提问一并抹掉
   * （任务域的过期迁移把 pipeline 整份换成 lease_expired），提问就从「需要你」里消失。认领与 epoch 保持有效，
   * 拿到回答后 worker 一心跳就续上租；阶段挪出 needs_copilot 后照常计租约。
   */
  const sweepPullLeases = (): number => {
    const tasks = deps.getState().tasks;
    if (!tasks) return 0;
    const at = pullNow();
    let expired = 0;
    for (const task of tasks) {
      const claim = task.claim;
      if (!isPullTask(task) || task.status !== 'running' || !claim || claim.expiredAt !== undefined) continue;
      if (task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT) {
        // 不计租约，但等得太久要有个头（SAC FIX2 · F-03）：到点 ⇒ 按失败收，worker 位释放。
        if (isPullQuestionTimedOut(task, at, questionTimeoutMs)) failPullQuestionTimeout(task, claim);
        continue;
      }
      const expiredTask = manager.expireTaskLease(task.id);
      if (!expiredTask) continue; // 租约还没到（到没到期由任务域的时钟裁决）
      expired += 1;
      releasePullBookkeeping(task.id);
      persist(taskEventToRecord(expiredTask));
      logger(
        `[task-service] 拉取任务租约过期：已标过期并递增 epoch（任务 ${task.id} / worker ${claim.workerId} / epoch ${expiredTask.claim?.epoch ?? '?'}），相位不变`
      );
    }
    return expired;
  };

  /**
   * 通道病自动改道（@since task_1797474456779_50「真换道」）—— 编组名下**最后一条**因通道病
   * （idle_timeout = 执行体判死零产出）落 failed 的任务。
   *
   * why 找「最后一条」：同一编组可能连死多次（每次换一个通道），改道要接着**最近**那次死因走。
   * why 判据只认失败分类码（{@link IDLE_TIMEOUT_FAILURE_CODE}）：与 core 的处置分流
   * （missionDispositionForTaskFailure → 'reassign'）同一份判据，服务不自己认人话前缀。
   *
   * why 追加「不含 mission_deferred」护栏（@since task_1798172878894_1 延后档改道）：延后档
   * （rate_limited 等运营死因）与通道病档（idle_timeout）是两份账、两个改道面 —— 失败码是
   * 互斥集，这道护栏只是防两份账串线。
   */
  const lastChannelFailureTask = (
    tasks: readonly CharacterTask[],
    missionId: string,
  ): CharacterTask | null => {
    let found: CharacterTask | null = null;
    for (const task of tasks) {
      if (task.missionId !== missionId || task.status !== 'failed') continue;
      if (taskFailureCode(task) !== IDLE_TIMEOUT_FAILURE_CODE) continue;
      if (task.output.includes(MISSION_DEFERRED_AUDIT_EVENT)) continue;
      if (found === null || (task.endedAt ?? 0) >= (found.endedAt ?? 0)) found = task;
    }
    return found;
  };

  /**
   * 编组是否带着**延后留痕**（@since task_1798172878894_1 延后档改道）。
   *
   * 判据：检查点轨迹里「延后检查点」（`延后（pending）：事件=mission_deferred；死因=…`）的
   * 条数 > 0。「未改道（留原相位）」检查点（missionKeptRunningNote）**不含**事件名，天然不认；
   * 普通 pending（正常排队等父会话 confirm）没有这条轨迹，也不认。
   */
  const missionHasDeferredTrace = (mission: MissionView): boolean => {
    return (mission.checkpoints ?? []).some((checkpoint) => checkpoint.note
      .includes(MISSION_DEFERRED_AUDIT_EVENT)
      && !checkpoint.note.includes('未改道'));
  };

  /** 延后档人工介入痕的标记（措辞避开 lineage 红线词 —— 不用「转人工评审」「自动重派已达上限」）。 */
  const DEFERRED_MANUAL_GATE_MARK = '改道轮次已达上限';

  /** 延后档改道留痕的标记（事件名；乒乓护栏的可数锚 —— 数轮次只数这个）。 */
  const DEFERRED_REROUTE_MARK = '事件=mission_deferred_reroute';

  /** 延后档轨迹里「改道留痕」的条数（乒乓护栏的轮次口径 —— 只数真跳过的道，延后留痕不算）。 */
  const deferredTraceCount = (mission: MissionView): number => {
    return (mission.checkpoints ?? [])
      .filter((checkpoint) => checkpoint.note.includes(DEFERRED_REROUTE_MARK)).length;
  };

  /** 延后档达限那一拍的人工介入痕（同一编组只留一次 —— 重入闸靠标记判重）。 */
  const deferredManualGateNote = (): string => {
    return `延后档自动改道：${DEFERRED_MANUAL_GATE_MARK}（事件=mission_deferred，不再自动改派，请人工接手）`;
  };

  /**
   * 编组名下**最后一条** failed 任务（@since task_1798172878894_1 延后档改道的事实源）。
   *
   * why 不限失败码：延后档的事实源是「被延后处置的那条任务」—— 运营死因四类
   * （spawn_failed / timeout / output_budget_exceeded / rate_limited）与零交付改道都在内，
   * 服务不能自己再列一遍死因清单（那就长了第二份判据）。护栏：不含
   * {@link MISSION_DEFERRED_AUDIT_EVENT} 字样的失败账（那是改道留痕借宿在 output 里的）。
   */
  const latestFailedTaskOfMission = (
    tasks: readonly CharacterTask[],
    missionId: string,
  ): CharacterTask | null => {
    let found: CharacterTask | null = null;
    for (const task of tasks) {
      if (task.missionId !== missionId || task.status !== 'failed') continue;
      if (task.output.includes(MISSION_DEFERRED_AUDIT_EVENT)) continue;
      if (found === null || (task.endedAt ?? 0) >= (found.endedAt ?? 0)) found = task;
    }
    return found;
  };

  /**
   * 角色**可接**的既有口径（通道病自动改道用）：在册 + 单位在线位不是 false。
   *
   * why 不做通道健康探测（红线）：不查 detectedAgents、不探 CLI —— 那是 guardTaskCharacter
   *   （出队守门）的职责，新任务派下去后执行环自己会再守一遍。本口径只回答「这个角色现在接不接活」。
   */
  const isCharacterAvailable = (characterId: string): boolean => {
    const state = deps.getState();
    if (!state.characters.some((character) => character.id === characterId)) return false;
    return !state.units.some((unit) => unit.characterId === characterId && unit.online === false);
  };

  /**
   * 延后档选人（@since task_1798172878894_1 延后档改道）—— 从编组 `unitIds` **顺序**选第一个
   * 「`unit_` 前缀、不是刚失败那条任务的角色、可接」的 unit。
   *
   * why 本地选择器而不是引擎的 {@link nextAutoReassignUnit}：延后档相位是 `pending`，
   *   引擎函数带相位 / 改道计数 / 转人工章四道闸（全按 awaiting_review × count>0 的通道病账
   *   设计），延后档一条都过不了；task-engine 包不可改 ⇒ 判据在服务侧收窄成本档的纯选人。
   *   可接判据与引擎口径一致（调用方喂 {@link isCharacterAvailable}，不做通道健康探测）。
   */
  const firstRerouteCandidate = (
    mission: MissionView,
    failedCharacterId: string | null,
  ): { readonly characterId: string; readonly unitId: string } | null => {
    for (const unitId of mission.unitIds) {
      // unit id 形如 `unit_<角色 id>`（core 的 CHARACTER_UNIT_ID_PREFIX）；没有该前缀的
      // unit 不映射到角色，跳过 —— 不硬派给一个认不出承接人的单位。
      if (!unitId.startsWith(CHARACTER_UNIT_ID_PREFIX)) continue;
      const characterId = unitId.slice(CHARACTER_UNIT_ID_PREFIX.length);
      if (characterId.length === 0) continue;
      if (characterId === failedCharacterId) continue;
      if (!isCharacterAvailable(characterId)) continue;
      return { characterId, unitId };
    }
    return null;
  };

  /**
   * 承接位那条通道**此刻还在冷却**吗（@since task_1798184214849_30 延后相位改道覆盖）。
   *
   * 判据：熔断器里那条通道 `status === 'open'`（限流封着）**且** 冷却还没到点。
   * why 判冷却到点而不只看 status：`open` 要等下一次准入才转 half_open，而这里要答的是
   *   「此刻派下去会不会立刻死」—— 冷却到点就还能试通（half-open 试通名额）⇒ 不算封着。
   * why 读 list() 而不是 stateOf()：stateOf 会把没碰过的 kind 也建出通道（读口带写副作用），
   *   没建过的通道 = 没封过（活的）。
   */
  const laneStillCooling = (characterId: string): boolean => {
    const character = deps.getState().characters.find((item) => item.id === characterId);
    const kind = character?.agentKind ?? null;
    if (kind === null) return false;
    const channel = breaker.list().find((item) => item.kinds.includes(kind));
    if (channel === undefined) return false;
    const view = channel.view;
    if (view.status !== 'open') return false;
    return view.cooldownUntil > breakerNow();
  };

  /**
   * 延后档改道留痕（@since task_1798172878894_1）。
   *
   * why 文案带 `事件=mission_deferred_reroute` 标记：① 与延后档扫描标记（`mission_deferred`）
   *   自洽 —— 新留痕不再被误认成「待改道」；② 乒乓护栏的可数锚（同一编组轨迹里数这个标记）；
   *   ③ 措辞避开 lineage.ts 的 BLOCKING_CHECKPOINT_RULES 红线（不含「转人工评审」/
   *   「自动重派已达上限」/「基础设施相位失败」/「零改动交付」/「角色任务 …失败：」）。
   */
  const deferredRerouteCheckpointNote = (
    unitId: string,
    assignedTaskId: string,
  ): string => {
    return `延后档自动改道：${DEFERRED_REROUTE_MARK}，unit ${unitId} 承接（新任务 ${assignedTaskId}）`;
  };

  /**
   * 自动改道的执行段（判据已过）—— 按**编组相位**分档：
   *
   * 通道病档（`awaiting_review`，@since task_1797474456779_50「真换道」）：
   *   ① 给下一优先 unit **派一条新任务**（派单式：落在那个角色的队列里，由它自己的通道执行 ——
   *      这才是「换角色 = 换通道实例」的真换道；合同全量继承刚失败那条任务）；
   *   ② 编组经**既有 reopen 路径**回 running（非 automatic：不动改道计数）；
   *   ③ 补一条改道检查点（审计措辞避开 lineage.ts 的 BLOCKING_CHECKPOINT_RULES 红线）。
   *
   * 延后档（`pending` × 延后留痕，@since task_1798172878894_1）：
   *   ②' 编组经**确认门**回 running（{@link MissionReassignPort.decideMission} 传 `'accept'`；
   *      `pending` 相位 reopen 只会静默拒）—— 端口缺省（没接 decideMission）⇒ 保守不改相位；
   *   ③' 补一条带 `mission_deferred_reroute` 标记的检查点（乒乓护栏的可数锚）。
   */
  const rerouteMissionToUnit = (
    mission: MissionView,
    choice: { readonly characterId: string; readonly unitId: string },
    failed: CharacterTask,
  ): void => {
    const port = deps.missionReassign;
    if (!port) return;
    // 端口缺省（没接 decideMission）⇒ 延后档保守：既不能回 running，也不能把新任务
    // 孤儿化在 running 编组名下 —— 整个改道（含派单）都不做，等人来。
    if (mission.phase === 'pending' && !port.decideMission) {
      logger(
        `[task-service] 延后档自动改道未成（编组 ${mission.id}）：端口未接确认门，延后档保守不改派，编组保持延后（pending）`
      );
      return;
    }
    // 延后档的「承接位车道是否还活着」闸（@since task_1798184214849_30 延后相位改道覆盖）：
    //   承接位的通道还在冷却封着 ⇒ **不派单** —— 派下去也是当场限流死 ⇒ 编组又延后回去
    //   （延后 → 改道 → 再延后的乒乓，且每次都白耗一个角色）。
    // why 判「冷却是否到点」而不是 status === 'open'：熔断态的 'open' 要等下一次准入才转
    //   half_open，而这里要答的是「此刻派下去会不会立刻死」—— 冷却到点就还能试通（half-open 试通）。
    // why 只看承接位那一条通道：改道的意义就是换一个还活着的通道实例；封着就等（编组保持 pending），
    //   不硬派 —— 与「没有可接角色 / 派单被拒 ⇒ 保持 pending（不谎报、不硬派）」同一纪律。
    if (mission.phase === 'pending' && laneStillCooling(choice.characterId)) {
      logger(
        `[task-service] 延后档自动改道未成（编组 ${mission.id}）：承接位角色 ${choice.characterId} 的车道还在冷却（限流封着）⇒ 不派单，编组保持延后（pending）`
      );
      return;
    }
    const assigned = manager.assignTask({
      characterId: choice.characterId,
      prompt: failed.prompt,
      missionId: mission.id,
      ...(failed.driver !== undefined ? { driver: failed.driver } : {}),
      ...(failed.timeoutMs !== undefined ? { timeoutMs: failed.timeoutMs } : {}),
      ...(failed.idleTimeoutMs !== undefined ? { idleTimeoutMs: failed.idleTimeoutMs } : {}),
      ...(failed.maxOutputEvents !== undefined ? { maxOutputEvents: failed.maxOutputEvents } : {}),
      ...(failed.workspace !== undefined ? { workspace: failed.workspace } : {}),
      ...(failed.referenceFiles !== undefined ? { referenceFiles: failed.referenceFiles } : {}),
      ...(failed.kind !== undefined ? { kind: failed.kind } : {}),
      ...(failed.dependsOn !== undefined ? { dependsOn: failed.dependsOn } : {}),
    });
    if (!assigned) {
      logger(
        `[task-service] 自动改道未成（编组 ${mission.id}）：给「${choice.characterId}」派单被拒，编组相位保持不变`
      );
      return;
    }
    // 编组回 running，按相位分档：awaiting_review 走既有 reopen（非 automatic —— 不动改道
    // 计数；计数与达限落章归相位机的 settle-channel-reassign，本单零改动）；pending（延后档）
    // 走确认门 accept（服务只传 'accept'，'reject' 永不自动发）。
    const reopened = mission.phase === 'pending'
      ? port.decideMission?.(mission.id, 'accept') ?? null
      : port.reopenMission(mission.id);
    if (!reopened) {
      logger(
        `[task-service] 自动改道：编组 ${mission.id} 未能回 running（相位或账面已变化），新任务 ${assigned.id} 照常执行，编组相位保持不变`
      );
      return;
    }
    // 审计检查点：措辞避开 lineage.ts 的 BLOCKING_CHECKPOINT_RULES 红线
    //   （「转人工评审」/「自动重派已达上限」/「基础设施相位失败」/「零改动交付」/「角色任务 …失败：」
    //   都不在这句里 —— 改道那拍不是「未过的门」，它就是那扇门被推开的痕迹）。
    if (mission.phase === 'pending') {
      port.checkpointMission(mission.id, deferredRerouteCheckpointNote(choice.unitId, assigned.id));
      logger(
        `[task-service] 延后档自动改道：编组 ${mission.id}（任务 ${failed.id}，延后留痕）改派 ${choice.unitId}（新任务 ${assigned.id}），经确认门回 running`
      );
      return;
    }
    const count = reopened.automaticReassignCount ?? 0;
    const limit = reopened.automaticReassignLimit ?? DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT;
    port.checkpointMission(
      mission.id,
      `通道病自动改道：自动重派第 ${count}/${limit} 次，unit ${choice.unitId}（承接任务 ${assigned.id}）`
    );
    logger(
      `[task-service] 通道病自动改道：编组 ${mission.id} 第 ${count}/${limit} 次自动改道，任务 ${failed.id}（通道 idle_timeout）改派 ${choice.unitId}（新任务 ${assigned.id}），编组回 running`
    );
  };

  /**
   * 自动改道（@since task_1797474456779_50「真换道」；延后档 @since task_1798172878894_1）——
   * **派单 / 取活入口的改道扫描**（双档扫描面）。
   *
   * 通道病档：`awaiting_review` × 改道计数 > 0 × 名下有 idle_timeout 失败账 —— 判据单源 =
   *   引擎侧的 {@link nextAutoReassignUnit}（相位 / 计数 / 转人工章 / 下一可接 unit）。
   * 延后档：`pending` × 延后留痕（检查点含 `mission_deferred`）—— 判据在服务侧
   *   （{@link missionHasDeferredTrace} 选面 + {@link firstRerouteCandidate} 选人 + 轮次护栏），
   *   引擎函数不带这个面。
   *
   * why 普通.pending 不进扫描面：pending 无延后留痕 = 正常排队等父会话 confirm，自动改道
   *   抢了父会话的确认权（accept / reject 都是人的决策）。
   * why 一拍至多改道一条：一拍 = 一次派单事件，一次事件改一条编组 —— 派单突发量由此有界
   *   （每条编组另有一拍机会，队列化的编组不会被一口气全推走）。
   * why 重入闸（布尔）：改道自己也会产生一条 task.queued（派单入口那一拍会再扫一次）——
   *   布尔挡住递归（一拍至多一条），相位闸（改道后编组已回 running）挡住第二层。
   * why 静默：编组不可改道 / 下一 unit 不可用 / 派单被拒都是**常态**（不是异常）——
   *   保持待复核等人来即可；只在真改道成功 / 达限留痕时留观测行。
   */
  let autoReassignInFlight = false;
  const autoReassignPendingMissions = (): void => {
    const port = deps.missionReassign;
    if (!port || autoReassignInFlight) return;
    const state = deps.getState();
    const missions = state.missions ?? [];
    const tasks = state.tasks ?? [];
    for (const mission of missions) {
      // 该编组还有活在手（排队 / 在办 / 待批）⇒ 有人在干，这一拍不是等改道那一拍 ⇒ 不改道。
      const hasLiveTask = tasks.some((task) => task.missionId === mission.id
        && (task.status === 'queued' || task.status === 'running' || task.status === 'awaiting_approval'));
      if (hasLiveTask) continue;
      // 便宜的相位闸先过（双档扫描面）：不是待复核（通道病账）/ 不是延后留痕账 ⇒
      // 根本不往下看任务快照。
      const isChannelCase = mission.phase === 'awaiting_review'
        && (mission.automaticReassignCount ?? 0) > 0;
      const isDeferredCase = mission.phase === 'pending' && missionHasDeferredTrace(mission);
      if (!isChannelCase && !isDeferredCase) continue;
      // 延后档的乒乓护栏（先于选人 / 派单）：轨迹轮次达上限 ⇒ 不再自动改派，留一条人工
      // 介入痕（同一编组只留一次）；通道病档的轮次归相位机的既有账，这里不碰。
      if (isDeferredCase) {
        const limit = DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT;
        if (deferredTraceCount(mission) >= limit) {
          const checkpoints = mission.checkpoints ?? [];
          const alreadyMarked = checkpoints.some((checkpoint) => checkpoint.note
            .includes(DEFERRED_MANUAL_GATE_MARK));
          if (!alreadyMarked) {
            port.checkpointMission(mission.id, deferredManualGateNote());
            logger(
              `[task-service] 延后档自动改道：编组 ${mission.id} 延后改道轮次已达上限 ${limit}，不再自动改派，请人工接手`
            );
          }
          continue;
        }
      }
      // 事实源（刚失败那条任务）：通道病档只认 idle_timeout 账，延后档认最后一条失败账。
      const failed = isChannelCase
        ? lastChannelFailureTask(tasks, mission.id)
        : latestFailedTaskOfMission(tasks, mission.id);
      if (!failed) continue;
      // 选人：通道病档走引擎判据（四闸单源）；延后档走服务侧纯选人（无相位 / 计数闸）。
      const choice = isChannelCase
        ? nextAutoReassignUnit(mission, { failedCharacterId: failed.characterId, isCharacterAvailable })
        : firstRerouteCandidate(mission, failed.characterId);
      if (!choice) continue;
      autoReassignInFlight = true;
      try {
        rerouteMissionToUnit(mission, choice, failed);
      } finally {
        autoReassignInFlight = false;
      }
      return;
    }
  };

  const claimPullTask = (request: PullClaimRequest): Promise<PullClaimOutcome> => {
    // 顺带扫一遍：到期的租约标过期、过期的票回收（幂等、便宜 —— 任务数与票数都有上限）。
    sweepPullLeases();
    wakeTickets.sweep();
    prunePullTicketOutcomes();

    // ① 校验票。带了票 ⇒ worker 身份来自票；同时自报的 worker_id 与票不是同一个 worker ⇒ 当票无效（不泄露票的归属）。
    let ticket: WakeTicketRecord | null = null;
    let ticketSecret: string | null = null;
    let workerId: string;
    let identity: PullClaimIdentity;
    if (request.wakeTicket !== undefined) {
      ticket = wakeTickets.peekWakeTicket(request.wakeTicket);
      if (!ticket || (request.workerId !== undefined && request.workerId !== ticket.workerId)) {
        return Promise.resolve({
          ok: false,
          code: 'wake_ticket_invalid',
          message: '唤醒票无效：不存在、已过期，或与 worker_id 不是同一个 worker',
        });
      }
      // 幂等（键 = 票 id）：这张票已经换成过一条任务 ⇒ 回同一份结果。
      const replay = pullTicketOutcomes.get(ticket.id);
      if (replay) return replay.outcome;
      workerId = ticket.workerId;
      identity = 'wake_ticket';
      ticketSecret = request.wakeTicket;
    } else {
      if (!request.workerId) {
        return Promise.resolve({
          ok: false,
          code: 'invalid_request',
          message: '认领需要唤醒票（wake_ticket）或 worker_id',
        });
      }
      workerId = request.workerId;
      identity = 'driver-fallback';
    }

    const limit = request.limit ?? 1;
    const now = pullNow();
    const state = deps.getState();
    // ② 重读任务 + 重算候选与互斥（纯函数；软预留来自票台）。
    // 名册随名册字段原样传入（m127）：钉死闸是**认领资格**判定，认领面有人可认 ⇒ 必须启用；
    //   名册按副本过滤由 pullCandidateContextOf 自己做。名册缺失（老快照）⇒ 闸不启用（引擎侧既有口径：
    //   认不出人就不拦 —— 不误伤任何既有认领）。
    const rawSelection = selectPullCandidates(
      pullCandidateContextOf(
        // 名册字段按 state 形参原样传入（m127）：钉死闸是**认领资格**判定，认领面有人可认 ⇒ 必须启用；
        //   副本过滤由 pullCandidateContextOf 自己做。名册缺失（老快照）⇒ 闸不启用（引擎侧既有口径：
        //   认不出人就不拦 —— 不误伤任何既有认领）。
        {
          ...state,
          characters: state.characters,
          units: state.units,
        },
        { now, workerId, holds: wakeTickets.listWakeTicketHolds() },
      ),
      ticket?.taskHints ?? [],
    );
    // ②' 人设倾向排序（@since task_1797240350850_1，悬赏制）：**只改次序，不构成硬门槛** ——
    //     优先级仍是第一排序键；同一优先级内，倾向高的排前面。工程型照样能领创意单（排在后面），
    //     一条候选都不删。画像拿不到（worker id 对不上名册）⇒ 零倾向 ⇒ 次序与原排序逐字一致。
    //     票面提示优先：票面次序是泵给这个 worker 的首选 → 备选（比倾向硬）—— 票面的照票面排在前面，
    //     倾向只作用在其余候选之间（其余仍按原排名接在后面）。
    const ticketHints = ticket?.taskHints ?? [];
    const affinityRanked = rankPullCandidatesByAffinity(
      rawSelection.candidates,
      resolveWorkerAffinityProfile(state.characters, workerId),
    );
    const hintedCandidates = ticketHints
      .map((taskId) => affinityRanked.find((task) => task.id === taskId))
      .filter((task): task is (typeof affinityRanked)[number] => task !== undefined);
    const hintedTaskIds = new Set(hintedCandidates.map((task) => task.id));
    // 回执重建原样携带钉死独立通道（m127）：引擎侧非空才给 ⇒ 无钉死时无此键（既有形状零回归）。
    const selection: typeof rawSelection = {
      candidates: [
        ...hintedCandidates,
        ...affinityRanked.filter((task) => !hintedTaskIds.has(task.id)),
      ],
      excluded: rawSelection.excluded,
      ...(rawSelection.unitsPinnedOut !== undefined ? { unitsPinnedOut: rawSelection.unitsPinnedOut } : {}),
    };
    if (request.claim === false) {
      return Promise.resolve({
        ok: true,
        receipt: null,
        candidates: selection.candidates.slice(0, limit).map((task) => pullCandidateView(task, now)),
        candidateTotal: selection.candidates.length,
        excluded: selection.excluded,
      });
    }

    // 幂等：同一 worker 已有在办的拉取式任务 ⇒ 直接回那条（票不消费）。本进程认领的 ⇒ 回那一次的结果本身。
    // 带绑定票的认领（SAC FIX5 · R4-01）把 needs_copilot 不算占位 —— 见 inFlightPullTaskOf 的 forBoundTicket。
    const boundTicket = ticket?.bindTaskId !== undefined;
    const inFlight = inFlightPullTaskOf(workerId, state, boundTicket);
    if (inFlight) {
      // 回执唯一绑定（SAC FIX5 · R4-01）：票绑定的是另一条任务 ⇒ 这次认领不回执 —— 认领没提交、
      // 票不消费、不当幂等命中（回 wake_receipt_mismatch）。worker 不受罚：票是泵签的，错配多半在票侧，
      // 泵那侧的票据日志校验（task.wake_receipt_mismatch）会告警并重排绑定任务。
      if (ticket?.bindTaskId !== undefined && ticket.bindTaskId !== inFlight.id) {
        return Promise.resolve({
          ok: false,
          code: 'wake_receipt_mismatch',
          message: `唤醒票绑定的是任务「${ticket.bindTaskId}」，但这个 worker 在办的是「${inFlight.id}」：回执作废，票未消费，请重新向编排方要票`,
        });
      }
      return (
        pullClaimOutcomes.get(inFlight.id) ??
        Promise.resolve({
          ok: true as const,
          receipt: pullReceiptOf(inFlight, pullWorkspaces.get(inFlight.id) ?? null),
          candidates: [] as readonly PullClaimCandidateView[],
          excluded: selection.excluded,
        })
      );
    }

    // 通道病自动改道（@since task_1797474456779_50「真换道」）：这一拍**取活**顺手把「待复核且等改道」
    //   的编组真换道一次 —— 上一条因通道病落 failed 的同编组任务，改派给编组名单里的**下一个可用角色**
    //   （换角色 = 换通道实例）。改道派的是**派单式**任务（落在那个角色的队列里，由它自己的通道执行），
    //   **不占本 worker 的认领** —— 本 worker 照旧按自己的候选领活。
    // why 放在幂等回执之后：重放（同票 / 同 worker 再问「我手里那条」）是幂等路径，不该有副作用。
    autoReassignPendingMissions();

    // 票面有任务提示 ⇒ 只领票面上的（首选 → 备选，是泵点给这个 worker 的）；没有提示 ⇒ 按排名领第一条。
    const hints = ticket?.taskHints ?? [];
    const target = hints.length > 0
      ? selection.candidates.find((task) => hints.includes(task.id))
      : selection.candidates[0];
    if (!target) {
      return Promise.resolve(
        hints.length > 0 ? pullHintsUnclaimable(hints, selection, state, now) : pullNothingClaimable(selection),
      );
    }

    // ③ 工作区前提（提交之前先看，同步）：声明了工作区合同的任务要有项目根与托管器才领 ——
    //    缺件就不认领（任务原样留在池里，不因环境缺件被判失败），如实回错。
    const sourceCwd = target.workspace
      ? resolveDispatchCwd(cwdProvider, logger, target.characterId, target.instanceId ?? undefined)
      : undefined;
    if (target.workspace && (!deps.workspaceLifecycle || !sourceCwd)) {
      return Promise.resolve({
        ok: false,
        code: 'workspace_unavailable',
        message: '任务声明了隔离工作区，但当前执行环没有项目根或 worktree 托管器',
        next_candidate: null,
      });
    }

    // ③' 自造任务闸（@since task_1797240350850_1）：未确认的自造任务**不执行**（任务留在池里等副驾确认）。
    if (!selfAuthoredTasks.canRun(target.id)) {
      return Promise.resolve({
        ok: false,
        code: 'task_not_claimable',
        message: '这条自造任务还没被副驾确认，未确认的自造任务不执行',
        next_candidate: null,
      });
    }

    // ④ 认领锁（@since task_1797240350850_1）：同单双抢只有一把锁能成。
    //    会话绑定：带票 ⇒ 票 id；无票 ⇒ worker 会话标识（`driver:<workerId>`）。
    //    父锁在办 / 别人持有且心跳未过期 / 本 worker 在制已满 ⇒ 拒（任务原样留在池里）。
    const claimSessionId = ticket?.id ?? `driver:${workerId}`;
    const lockAcquire = claimLocks.acquire({
      taskId: target.id,
      sessionId: claimSessionId,
      workerId,
      // 在制（WIP）数的**权威口径是既有规则**（至多一条在办；等副驾 needs_copilot 的不占位）——
      // 上面已判过；这里把同一个数交给锁台账，不让台账另算一套更严的口径把人挡在门外。
      inFlight: inFlightPullTaskOf(workerId, state, boundTicket) ? 1 : 0,
    });
    if (!lockAcquire.granted) {
      logger(
        `[task-service] 认领被拒（任务 ${target.id} / worker ${workerId}）：${lockAcquire.decision.reason}`,
      );
      return Promise.resolve({
        ok: false,
        code: 'claim_conflict',
        message: `认领被拒：${lockAcquire.decision.reason}`,
        next_candidate: null,
      });
    }

    // ⑤ 读-判-写：一个同步段（到这里为止、直到 claimTask 返回都没有 await）。
    // 提交对象先抽出来：提交段抛错时要把锁还回去（锁泄漏 = 这条任务被别人永久挡在门外）。
    // 类型显式标注（Parameters<...>[0]）：否则回调参数会掉成隐式 any。
    const claimRequest: Parameters<typeof manager.claimTask>[0] = {
      taskId: target.id,
      workerId,
      leaseMs: request.leaseMs ?? DEFAULT_CLAIM_LEASE_MS,
      ...(ticket ? { wakeTicketId: ticket.id } : {}),
      // 提交前复核：拿 updater 里的同一份状态把依赖 / 互斥 / 软预留重算一遍。
      revalidate: (task, current) =>
        pullCandidateExclusion(
          task,
          pullCandidateContextOf(current, {
            now: pullNow(),
            workerId,
            holds: wakeTickets.listWakeTicketHolds(),
          }),
        ),
      beforeCommit: (claimed) => {
        // 落库之前只查不消费：落库抛错 ⇒ 认领不提交，票原样留着（认领失败不消费票）。
        if (ticketSecret !== null) {
          const live = wakeTickets.peekWakeTicket(ticketSecret);
          if (!live || live.consumedForTaskId !== undefined) {
            throw new Error('唤醒票已被使用或已失效');
          }
        }
        persistPullClaim(claimed);
        // 同步落库成功 ⇒ 票换成这条任务（一次性）。上一行没抛 ⇒ 这一步不可能失败。
        if (ticketSecret !== null) {
          // 记下这次认领的 epoch：票过期后 worker 还拿它报结局时，拿它当缺省的 fencing epoch（SAC FIX2 · F-23）。
          wakeTickets.consumeWakeTicket(ticketSecret, claimed.id, claimed.claim?.epoch);
        }
      },
    };
    let claim: ReturnType<typeof manager.claimTask>;
    try {
      claim = manager.claimTask(claimRequest);
    } catch (error) {
      // 提交段抛错 ⇒ 认领没提交 ⇒ 锁归还（审计里留一条释放记录）；异常照原样抛给调用方。
      claimLocks.release(target.id, claimSessionId, '认领提交抛错：锁归还');
      throw error;
    }
    if (!claim.ok) {
      // 认领没提交 ⇒ 锁要还回去（否则这把锁会一直占着这条任务）。审计里留一条释放记录。
      claimLocks.release(target.id, claimSessionId, '认领未提交：锁归还');
      return Promise.resolve({
        ok: false,
        code: claim.code === 'persist-failed' ? 'persist_failed' : 'task_not_claimable',
        message: claim.code === 'persist-failed'
          ? `认领落库失败，任务仍在队列里：${claim.reason ?? '未知错误'}`
          : '任务在提交前复核时已不可认领（已被领走或已不在排队），请重新认领',
      });
    }

    // 在途结果先登记（同步）⇒ 同一拍里再来的同票 / 同 worker 调用拿到的是同一份。
    let resolveClaim: (outcome: PullClaimOutcome) => void = (): void => { /* 构造时替换 */ };
    const outcome = new Promise<PullClaimOutcome>((resolve) => {
      resolveClaim = resolve;
    });
    pullClaimOutcomes.set(claim.task.id, outcome);
    if (ticket) pullTicketOutcomes.set(ticket.id, { expiresAt: ticket.expiresAt, outcome });
    void finishPullClaim(claim.task, identity, sourceCwd).then(resolveClaim, (error: unknown) => {
      resolveClaim({
        ok: false,
        code: 'workspace_unavailable',
        message: `认领后准备隔离工作区时抛错：${describe(error)}`,
        // 走到这儿时认领早已提交（finishPullClaim 只在提交之后被调）—— 与上面 catch 分支同一种去向。
        claimed: true,
      });
    });
    return outcome;
  };

  const heartbeatPullTask = (
    taskId: string,
    leaseMs: number = DEFAULT_CLAIM_LEASE_MS,
  ): PullHeartbeatOutcome => {
    sweepPullLeases();
    const task = coreTaskById(taskId);
    if (!task) return { ok: false, code: 'not-found', message: `任务 ${taskId} 不存在` };
    const claim = task.claim;
    if (!isPullTask(task) || task.status !== 'running' || !claim || claim.expiredAt !== undefined) {
      return {
        ok: false,
        code: 'not-claimable',
        message: `任务 ${taskId} 不在认领持有中（当前相位 ${task.status}${claim?.expiredAt !== undefined ? '，租约已过期' : ''}），无法续租`,
      };
    }
    const renewed = manager.renewTaskLease(taskId, leaseMs);
    if (!renewed || !renewed.claim) {
      return { ok: false, code: 'not-claimable', message: `任务 ${taskId} 的续租被状态机拒绝` };
    }
    persist(taskEventToRecord(renewed));
    // 令牌与租约同寿（SAC FIX2 · F-02）：续租成功 ⇒ 同步把这枚作用域令牌续到「新租约 + 余量」。
    extendPullClaimScopeToken(renewed, leaseMs);
    // 认领锁心跳（@since task_1797240350850_1）：锁的心跳与会话绑定同键；持有者由任务的认领记录担保。
    const heldLock = claimLocks.getLock(taskId);
    if (heldLock) claimLocks.heartbeat(taskId, heldLock.sessionId);
    return {
      ok: true,
      task_id: renewed.id,
      claim_epoch: renewed.claim.epoch,
      lease_until: renewed.claim.leaseUntil,
    };
  };

  /**
   * 拉取式任务离开 running（failed / cancelled，SAC A1）：落快照、清认领簿记、收工作区租约。
   * 工作区沿用现有生命周期 —— 租约不收，登记处会永远停在 active（现场没保存、目录没回收）；
   * settle 幂等（终态只提交、保存、回收一次），显式 complete / fail 走的也是这里（SAC B04）。
   * 按失败收：现场保存 + 留证（diff / 日志），工作区去留照任务自己的 retain 声明；
   * 显式交付（completed）按完成收。
   * 会话收尾（SAC B04）：提问 / 交付 / 失败记过 task.question_asked 等事件的，终态在这里记上并关掉会话
   * （不收 = 留下一条永不关闭的会话）。
   */
  const settlePullTaskTerminal = (task: CharacterTask): void => {
    persist(taskEventToRecord(task));
    recordTaskSession(taskEventToRecord(task));
    const lease = pullWorkspaces.get(task.id) ?? null;
    releasePullBookkeeping(task.id);
    // 认领锁释放（@since task_1797240350850_1）：任务收尾 ⇒ 锁还回去（审计里留一条释放记录）。
    // 释放按锁自己的会话键走（持有者由任务的认领记录担保）—— 副驾收走过的锁不在台账里，这里也不管。
    const settledLock = claimLocks.getLock(task.id);
    if (settledLock) claimLocks.release(task.id, settledLock.sessionId, '任务收尾：锁释放');
    if (!lease) return;
    void lease
      .settle({
        outcome: task.status === 'completed' ? 'completed' : 'failed',
        sessionLog: recorder.sessionLog(task.id),
        ...(task.workspace?.delivery ? { allowedPaths: task.workspace.delivery.allowedPaths } : {}),
      })
      .then(
        (result) => logger(`[task-service] ${taskWorkspaceSettlementNotice(lease, result)}`),
        (error: unknown) =>
          logger(`[task-service] 拉取任务工作区收尾抛错（${task.id}）：${describe(error)}`)
      )
      .then(() => {
        triggerWorkspaceReclaim(
          task,
          task.status === 'completed' ? 'completed' : task.status === 'cancelled' ? 'cancelled' : 'failed'
        );
      });
  };

  // ---- 显式结局（SAC B04）：只对调用方持有的在办 pull 任务生效；裁决是纯函数（core/task/worker-result.ts）----

  /**
   * 把下一份 pipeline 落到任务上（相位不动；manager 没有改 pipeline 的入口，这里经它的 store 写）。
   *
   * 跨副本（@since task_1798725039410_7）：任务不在 live store 里（活动副本没装它）⇒
   *   写它**所属副本的镜像桶**（live store 那一支的写面逐字不变）。
   *   why 不能只写 live：那样跨副本的任务的提问位永远清不掉 / 挂不上
   *   （合同修订回路与「回答即清位」两处都靠 pipeline 上的提问位当判据）。
   */
  const patchPullTaskPipeline = (taskId: string, pipeline: TaskPipeline): CharacterTask | null =>
    writeTaskRowInInstanceView(manager.store, taskId, (task) => ({ ...task, pipeline }));

  /**
   * 解析结局调用的身份（与认领同一把尺）：带了票 ⇒ 身份来自票，且只对这张票换来的那条任务生效；
   * 没有票 ⇒ 自报的 worker_id（driver 兜底的授权在入口层做过）。
   * claim_epoch 给了就一并交给持有校验：与任务当前的认领 epoch 对不上 ⇒ claim_epoch_mismatch（fencing）。
   * 票过期不算失效（SAC FIX2 · F-23）：换过任务的票过期后仍在票台留档里 —— 报结局只要求「这张票换来的就是这条任务」
   * 且 epoch 对得上，不要求票还在有效期内；票的有效期只管「能不能拿它认领」。没换过任务的票过期即无效。
   * 没给 claim_epoch 时，缺省用这张票换来的那次认领的 epoch —— 报结局从此带 fencing。
   */
  const resolvePullResultHolder = (
    request: PullTaskResultAddress,
  ): { readonly holder: PullTaskHolder; readonly identity: PullTaskResultIdentity } | PullTaskResultFailure => {
    if (request.wakeTicket !== undefined) {
      const ticket = wakeTickets.peekWakeTicket(request.wakeTicket)
        ?? wakeTickets.recallConsumedWakeTicket(request.wakeTicket);
      if (!ticket || (request.workerId !== undefined && request.workerId !== ticket.workerId)) {
        return {
          ok: false,
          code: 'wake_ticket_invalid',
          status: null,
          message: '唤醒票无效：不存在、已过期且没换成过任务，或与 worker_id 不是同一个 worker',
        };
      }
      // 带票时 task_id 必须等于票绑定的任务：这张票换来的是哪条，就只对哪条生效。
      if (ticket.consumedForTaskId !== undefined && ticket.consumedForTaskId !== request.taskId) {
        return {
          ok: false,
          code: 'wake_ticket_invalid',
          status: null,
          message: `唤醒票已换成任务 ${ticket.consumedForTaskId}，不能用来给任务 ${request.taskId} 报结局`,
        };
      }
      const claimEpoch = request.claimEpoch
        ?? (ticket.consumedForTaskId !== undefined ? ticket.consumedEpoch : undefined);
      return {
        holder: { taskId: request.taskId, workerId: ticket.workerId, ...(claimEpoch !== undefined ? { claimEpoch } : {}) },
        identity: 'wake_ticket',
      };
    }
    if (!request.workerId) {
      return {
        ok: false,
        code: 'invalid_request',
        status: null,
        message: '报结局需要唤醒票（wake_ticket）或 worker_id',
      };
    }
    return {
      holder: { taskId: request.taskId, workerId: request.workerId, ...(request.claimEpoch !== undefined ? { claimEpoch: request.claimEpoch } : {}) },
      identity: 'driver-fallback',
    };
  };

  /** 身份解析 + 持有校验 + 回读任务；任一不过就把失败面原样交回（不抛）。 */
  const holdPullTask = (
    request: PullTaskResultAddress,
  ):
    | { readonly task: CharacterTask; readonly claim: TaskClaim; readonly identity: PullTaskResultIdentity }
    | PullTaskResultFailure => {
    const resolved = resolvePullResultHolder(request);
    if (!('holder' in resolved)) return resolved;
    const task = coreTaskById(request.taskId);
    const verdict = adjudicatePullTaskHolder(task, resolved.holder);
    if (!task) {
      return { ok: false, code: 'task_not_found', message: `任务 ${request.taskId} 不存在`, status: null };
    }
    if (!verdict.ok) return verdict;
    return { task, claim: verdict.claim, identity: resolved.identity };
  };

  /** 结局事件记进这条任务的会话（没开工过的补一次 begin —— 幂等；没有会话域 = 不记）。 */
  const recordPullResultEvent = (task: CharacterTask, label: string, payload: unknown): void => {
    recorder.begin({ taskId: task.id, characterId: task.characterId, prompt: task.prompt });
    recorder.step(task.id, label, JSON.stringify(payload));
  };

  /**
   * 拉取式交付被 G2 复核改判的判据（@since task_1798510930750_72 · S7 红队 G1 补线）。
   *
   * 只认 `write_scope_violation`：写范围是合同红线，越界即 failed（返修轮改不回「没写过」）。
   * 其余判红码（verification_failed 等）**不在这里改判** —— 拉取式路径的验收命令裁决与返修轮
   *   归交付门禁管线（delivery-gate-service，绿路里 fire-and-forget），在这里抢先判死会把
   *   返修轮整段废掉（那是行为变更，不是本单的）。
   *
   * @returns 改判所需的三件（失败原文 / 越界清单 / 审计路径）；不是写范围越界 ⇒ null（照旧走 completed）。
   *   失败原文串首前缀「写范围越界：」⇒ taskFailureCode 据前缀落 write_scope_violation。
   */
  const pullDeliveryWriteScopeRejection = (
    review: TaskWorkspaceDeliveryReview | null,
  ): { readonly failure: string; readonly violations: readonly string[]; readonly auditPath: string } | null => {
    if (!review || review.status !== 'failed' || review.audit.failureCode !== 'write_scope_violation') return null;
    return {
      failure: taskDeliveryFailureTextWithHints(review),
      violations: [...review.audit.writeScope.violations],
      auditPath: review.auditPath,
    };
  };

  const completePullTask = async (request: PullCompleteRequest): Promise<PullCompleteOutcome> => {
    const held = holdPullTask(request);
    if (!('task' in held)) return held;
    // 在途幂等（与认领的 pullClaimOutcomes 同一口径）：同一条任务的交付只结算一次 ——
    //   复核要真跑合同验收命令，MCP 客户端超时后重试会再打一次 complete ⇒ 并入同一份在途回执，
    //   不起第二次复核、终态迁移也不跑两遍。
    const inFlight = pullDeliveriesInFlight.get(held.task.id);
    if (inFlight) return inFlight;
    const delivery = settlePullDelivery(request, held);
    pullDeliveriesInFlight.set(held.task.id, delivery);
    try {
      return await delivery;
    } finally {
      pullDeliveriesInFlight.delete(held.task.id);
    }
  };

  /**
   * 拉取式交付的**终态判定**（@since task_1798510930750_72 · S7 红队 G1 补线）：
   *   ① 有托管工作区租约 ⇒ 交付复核（lease.reviewDelivery —— 与派单式同一条复核器 ⇒ 审计
   *      delivery.json 同形，不另造第二套）**先于**终态；
   *   ② 复核判写范围越界 ⇒ 任务改判 failed（output 串首「写范围越界：」⇒ failureCode =
   *      write_scope_violation），收尾走 task.failed ⇒ settlePullTaskTerminal（与 failPullTask 同一条路：
   *      落快照 / 清认领簿记 / 收租约）；
   *   ③ 复核绿 / 没有可复核的租约 ⇒ 行为逐字不变（completed + 门禁管线 fire-and-forget）。
   *
   * why 复核在 completeTask 之前：状态机拒 completed → failed（终态铁律），事后改判不成立；
   *   派单式路径同序（settleCompletedTaskWorkspace：reviewDelivery 先于 settle / complete）。
   * why 复核跑不起来 ⇒ fail-closed（与派单式同口径「交付证据不完整」）：判不了 ≠ 通过。
   * why 复核后再校一次持有：复核可能跑很久（合同验收命令），期间租约到期 epoch 已递增 /
   *   任务被撤 / 被重新认领 ⇒ 旧 epoch 的结局一律作废（DESIGN §9.6），不拿旧回执去动别人的现场。
   */
  const settlePullDelivery = async (
    request: PullCompleteRequest,
    held: { readonly task: CharacterTask; readonly claim: TaskClaim; readonly identity: PullTaskResultIdentity },
  ): Promise<PullCompleteOutcome> => {
    const { task, claim, identity } = held;
    const commit = request.commit;
    if (commit !== undefined) recordPullResultEvent(task, 'task_complete', { task_id: task.id, commit });
    const lease = pullWorkspaces.get(task.id) ?? null;
    // 没有托管工作区 ⇒ 没有可复核的东西（reviewDelivery 本就回 null）：原路径一个字不改。
    if (lease === null) return completePullDelivery(request, task, claim, identity);

    let review: TaskWorkspaceDeliveryReview | null = null;
    try {
      review = await lease.reviewDelivery();
    } catch (error) {
      logger(`[task-service] 拉取式交付复核抛错（${task.id}）：${describe(error)}`);
      return rejectPullDelivery(request, `交付证据不完整：${describe(error)}`, 'environment', {
        failure_code: 'delivery_evidence_incomplete',
        violations: [],
        audit_path: null,
      });
    }
    const rejection = pullDeliveryWriteScopeRejection(review);
    if (rejection !== null) {
      // 留痕（红队 §4.3 Q2）：「这次交付被判了写范围越界」要独立成拍，不是只留一张越界清单。
      recordPullResultEvent(task, 'task_complete_rejected', {
        task_id: task.id,
        failure_code: 'write_scope_violation',
        violations: rejection.violations,
        audit_path: rejection.auditPath,
      });
      return rejectPullDelivery(request, rejection.failure, 'out_of_scope_blocked', {
        failure_code: 'write_scope_violation',
        violations: rejection.violations,
        audit_path: rejection.auditPath,
      });
    }
    if (review && review.status === 'failed') {
      // 判红但不归本处改判（验收命令红归门禁管线的返修轮）：审计已落盘，相位照旧交管线裁决。
      logger(
        `[task-service] 拉取式交付复核判红（${review.audit.failureCode ?? 'unknown'}）但不归终态判定改判，`
          + `照旧 completed 交门禁管线裁决（${task.id}）：${review.auditPath}`,
      );
    }
    // 复核之后有过 await ⇒ 再校一次持有（见函数头 why）；旧 epoch 的结局作废，如实回失败面。
    const reheld = holdPullTask(request);
    if (!('task' in reheld)) return reheld;
    return completePullDelivery(request, reheld.task, reheld.claim, reheld.identity);
  };

  /** 改判 failed：复核后再校一次持有，沿 failPullTask 同一条路收尾（task.failed ⇒ settlePullTaskTerminal）。 */
  const rejectPullDelivery = (
    request: PullCompleteRequest,
    failure: string,
    reasonCode: PullTaskFailReasonCode,
    verdict: {
      readonly failure_code: 'write_scope_violation' | 'delivery_evidence_incomplete';
      readonly violations: readonly string[];
      readonly audit_path: string | null;
    },
  ): PullCompleteOutcome => {
    const reheld = holdPullTask(request);
    if (!('task' in reheld)) return reheld;
    // 阶段不动（不是 delivered）；lastError 同步成「原因码：越界清单」（与 failPullTask 同形）；
    // worker 自报的提交号仍记进任务现场（证据不丢，与绿路 pipelineAfterDelivery 同槽）。
    const rejected = pipelineAfterFail(reheld.task.pipeline, reasonCode, verdict.violations.join('、') || failure);
    patchPullTaskPipeline(reheld.task.id, request.commit === undefined ? rejected : { ...rejected, commit: request.commit });
    const finished = manager.failTask(reheld.task.id, failure);
    if (!finished) {
      return {
        ok: false,
        code: 'task_not_held',
        reason: 'not_running',
        status: coreTaskById(reheld.task.id)?.status ?? null,
        message: `任务 ${reheld.task.id} 的交付改判被状态机拒绝（已不在办）`,
      };
    }
    return {
      ok: true,
      task_id: finished.id,
      status: 'failed',
      stage: 'rejected',
      failure_code: verdict.failure_code,
      violations: [...verdict.violations],
      audit_path: verdict.audit_path,
      commit: request.commit ?? null,
      claim_epoch: reheld.claim.epoch,
      identity: reheld.identity,
    };
  };

  /** 复核绿 / 无租约的原路径（@since task_1798510930750_72 从 completePullTask 抽出，行为逐字不变）。 */
  const completePullDelivery = (
    request: PullCompleteRequest,
    task: CharacterTask,
    claim: TaskClaim,
    identity: PullTaskResultIdentity,
  ): PullCompleteOutcome => {
    const commit = request.commit;
    // pipeline 先于相位落地：收尾事件（task.completed）带出去的就是最终那份现场。
    patchPullTaskPipeline(task.id, pipelineAfterDelivery(task.pipeline, commit));
    const finished = manager.completeTask(task.id, request.summary);
    if (!finished) {
      return {
        ok: false,
        code: 'task_not_held',
        reason: 'not_running',
        status: coreTaskById(task.id)?.status ?? null,
        message: `任务 ${task.id} 的交付被状态机拒绝（已不在办）`,
      };
    }
    // 交付门禁（SAC C07）：在 settle 事件回路的落库之后 fire-and-forget；裁决与返修都在管线里，本函数只管显式交付回执。
    // goal 爬山钩子（SAC E15）：管线裁决出来推进一轮（绿等评审 / 红按 0 推进）—— 同一条 then 链，零额外 IO。
    void (deps.deliveryGate ?? runNodeDeliveryGate)({
      task: finished,
      manager,
      persistTask: (snapshot) => persist(taskEventToRecord(snapshot)),
      logger,
      now: pullNow,
    })
      .then((outcome) => {
        deps.goalRounds?.onGateOutcome(finished, outcome);
      })
      .catch((error: unknown) => logger(`[task-service] 交付门禁管线抛错（${task.id}）：${describe(error)}`));
    return {
      ok: true,
      task_id: finished.id,
      status: 'completed',
      stage: 'delivered',
      commit: commit ?? null,
      claim_epoch: claim.epoch,
      identity,
    };
  };

  const failPullTask = (request: PullFailRequest): PullFailOutcome => {
    const held = holdPullTask(request);
    if (!('task' in held)) return held;
    const { task, claim, identity } = held;
    recordPullResultEvent(task, 'task_fail', {
      task_id: task.id,
      reason_code: request.reasonCode,
      detail: request.detail,
    });
    patchPullTaskPipeline(task.id, pipelineAfterFail(task.pipeline, request.reasonCode, request.detail));
    const finished = manager.failTask(task.id, failReasonText(request.reasonCode, request.detail));
    if (!finished) {
      return {
        ok: false,
        code: 'task_not_held',
        reason: 'not_running',
        status: coreTaskById(task.id)?.status ?? null,
        message: `任务 ${task.id} 的失败收尾被状态机拒绝（已不在办）`,
      };
    }
    return {
      ok: true,
      task_id: finished.id,
      status: 'failed',
      reason_code: request.reasonCode,
      claim_epoch: claim.epoch,
      identity,
    };
  };

  const askPullTaskQuestion = (request: PullQuestionRequest): PullQuestionOutcome => {
    const held = holdPullTask(request);
    if (!('task' in held)) return held;
    const { task, claim, identity } = held;
    const assumption = request.assumption;
    recordPullResultEvent(task, 'task.question_asked', {
      task_id: task.id,
      question: request.question,
      blocking: request.blocking,
      ...(assumption !== undefined ? { assumption } : {}),
    });
    const pipeline = pipelineAfterQuestion(
      task.pipeline,
      { text: request.question, ...(assumption !== undefined ? { assumption } : {}), askedAt: pullNow() },
      request.blocking,
    );
    patchPullTaskPipeline(task.id, pipeline);
    return {
      ok: true,
      task_id: task.id,
      status: 'running',
      stage: pipeline.stage,
      blocking: request.blocking,
      claim_epoch: claim.epoch,
      identity,
    };
  };

  const endPullTaskRound = (request: PullRoundEndRequest): PullRoundEndOutcome => {
    const { taskId } = request;
    const task = coreTaskById(taskId);
    const verdict = adjudicateWorkerRoundEnd(task, request.outputTail, { claimEpoch: request.claimEpoch });
    if (verdict.action === 'none') {
      if (verdict.reason === 'stale_round') {
        // 过期轮上报归档留轨迹（SAC FIX5 · R4-03）：只记一笔，不改任务状态（裁决本来就是 kept）。
        logger(
          `[task-service] 过期轮上报归档（任务 ${taskId}）：上报的 epoch=${request.claimEpoch}，` +
            `任务此刻的认领 epoch=${task?.claim?.epoch ?? '无'}；这一轮是旧回合，不动任务状态`
        );
      }
      return { ok: true, task_id: taskId, status: verdict.status, action: 'kept', reason: verdict.reason };
    }
    recordPullResultEvent(task as CharacterTask, 'task.round_ended_without_result', { task_id: taskId });
    patchPullTaskPipeline(taskId, verdict.pipeline);
    const finished = manager.failTask(taskId, verdict.output);
    if (!finished) {
      return {
        ok: true,
        task_id: taskId,
        status: coreTaskById(taskId)?.status ?? null,
        action: 'kept',
        reason: 'already_settled',
      };
    }
    return {
      ok: true,
      task_id: finished.id,
      status: 'failed',
      action: 'failed',
      reason: WORKER_EXITED_WITHOUT_RESULT,
      attempts: verdict.pipeline.attempts,
    };
  };

  // ---- 拉取式回合（SAC FIX2 · F-05）：发起 pull 回合的执行环 ----

  /** 在途的拉取式回合（taskId）：同一条任务在本进程至多一轮；回合一结束就清，不持定时器。 */
  const pullRoundsInFlight = new Set<string>();

  /**
   * 给认领持有中的 pull 任务跑一轮 worker transport，transport 结束处收尾（回合结束不算交付，SAC B04）。
   *
   * why 单独一条执行环、不复用派单式的 runTaskInner：pull 任务认领时就已经是 running（不走 startTask），
   *   完成与否只认 worker 的显式结局（complete / fail），transport 结束本身不是结局 —— 四条结束路径
   *   （done / error / 流结束 / 抛错）一律交 endPullTaskRound 裁决：
   *   · worker 静默退出（没报结局）⇒ failed + worker_exited_without_result + attempts + 1；
   *   · 回合里已经显式 complete / fail 过 ⇒ 终态不改写（kept / already_settled）；
   *   · 阻塞提问挂着（needs_copilot）⇒ 不判失败（kept / question_pending）；
   *   · 回合跑到一半任务被重新认领 ⇒ 旧回合的结束不动它（kept / stale_round，靠起跑时的 epoch）。
   * 租约 / 轮询 / 工作区都沿用认领时的现场（pullWorkspaces）；谁来叫它开工（泵的唤醒适配器）不在本函数里。
   */
  const runPullTaskRound = async (request: PullRoundRunRequest): Promise<PullRoundRunOutcome> => {
    const taskId = request.taskId;
    const task = coreTaskById(taskId);
    if (!task) return { ok: false, code: 'task_not_found', message: `任务 ${taskId} 不存在` };
    const claim = task.claim;
    if (!isPullTask(task) || task.status !== 'running' || !claim) {
      return {
        ok: false,
        code: 'not_claimed',
        message: `任务 ${taskId} 不是认领持有中的拉取式任务（status=${task.status}），起不了回合`,
      };
    }
    const claimEpoch = request.claimEpoch ?? claim.epoch;
    if (claimEpoch !== claim.epoch) {
      return {
        ok: false,
        code: 'stale_round',
        message: `任务 ${taskId} 的认领 epoch 是 ${claim.epoch}，这一轮带的是 ${claimEpoch}：任务已被重新认领，旧回合不再起跑`,
      };
    }
    if (pullRoundsInFlight.has(taskId)) {
      return { ok: false, code: 'round_in_flight', message: `任务 ${taskId} 已有一轮回合在本进程在途` };
    }
    const character = characterById(task.characterId);
    const kind = request.agentKind ?? character?.agentKind ?? null;
    if (!character || !kind) {
      return {
        ok: false,
        code: 'no_runtime',
        message: `任务 ${taskId} 起不了回合：没有可用的 agent 种类（任务所挂角色没绑 kind，调用方也没给 agentKind）`,
      };
    }
    const lease = pullWorkspaces.get(taskId) ?? null;
    const cwd = lease?.cwd ?? resolveDispatchCwd(cwdProvider, logger, character.id);
    // 信封与派单式同一份拼装：角色设定 + 任务指令 +（有工作区时）【任务工作区】块 —— 路径由服务侧从租约里取。
    // 上下文头 = 战场现状块 + 备忘录块（两块并列、各自独立开关；备忘录块的可见性矩阵在渲染层裁定）。
    const prompt = buildTaskPrompt(
      character,
      task.prompt,
      buildDispatchContextBlock(character.id, task.id, task.instanceId),
      undefined,
      {
        projectBlock: resolveProjectContextBlock(deps.provideProjectContext, logger, character.id) || undefined,
        workspaceBlock: workspacePromptBlockOf(taskId, lease, kind === 'dsh'),
      }
    );

    pullRoundsInFlight.add(taskId);
    let output = '';
    /** transport 结束处：把这一轮的输出尾部与起跑时的 epoch 交给回合收尾（裁决是纯函数，这里只转交）。 */
    const end = (): PullRoundRunOutcome => ({
      ok: true,
      task_id: taskId,
      round: endPullTaskRound({ taskId, outputTail: output, claimEpoch }),
    });
    try {
      const transport = transportFor(kind, taskId);
      // 车道画像（@since task_1797493732943_7）：pull 回合与首发同一车道口径（idle 窗口展开见 spawn 参数）。
      const pullLane = laneOfCharacter(task.characterId, kind);
      recorder.begin({ taskId, characterId: task.characterId, prompt: task.prompt });
      recorder.step(taskId, '拉取式回合开始', `agent=${kind} worker=${claim.workerId} epoch=${claimEpoch}`);
      /**
       * 输出活动上会话面 + 看门狗裁决回执（@since task_1797232279463_33）——
       *   与派单式首发/续轮同口径（拉取式回合此前同样「干着活看起来像挂死」）。
       */
      let lastOutputActivityAt = Date.now();
      const roundStartedAt = lastOutputActivityAt;
      const onIdleCheck = (info: IdleCheckInfo): void => {
        noteRunPid(task, info.pid);
        recorder.step(
          taskId,
          '空闲看门狗检查',
          `静默 ${Math.round(info.silenceMs)}ms；主进程${info.rootAlive ? '仍活' : '已死'}` +
            `；活跃子进程 ${info.activeChildren}` +
            `；裁决 ${info.action === 'kill' ? '判死 idle_timeout' : '豁免顺延'}`
        );
      };
      // run 上下文（@since task_1797896411455_20 · S4）：派单侧生成 runId 并注入 ——
      //   本轮事件流因此带上 runId + seq，流首多一条 accepted 受理事件（受理 ≠ 完成）。
      const pullRunId = nextRunId();
      const pullRun = beginRun(task, kind, pullRunId);
      for await (const event of transport.spawn(prompt, {
        sessionId: null,
        // 拉起会话回执喂台账（@since task_1798483731413_34 · 双写者防损）： steer 判定的
        //   第②级证据源（runtime 在 prepare 之后回执；null = 无独占会话，不记）。
        onLaunchSessionId: (sessionId) => noteTaskLaunchSessionId(taskId, sessionId),
        ...executionOptionsFor(task, pullLane),
        runId: pullRunId,
        // 车道画像 idle 窗口（@since task_1797493732943_7）：与首发同一优先级链
        //   （任务值 > 车道值 > deps > 不启用）；键缺省不设 = 行为不变。
        ...(task.idleTimeoutMs === undefined && pullLane?.idleTimeoutMs !== undefined
          ? { idleTimeoutMs: pullLane.idleTimeoutMs }
          : {}),
        // 车道画像静默思考期宽限（@since task_1798219418614_44 · R2）：车道值 > 服务级缺省
        //   （思考期内 idle 不计时；缺省不设 ⇒ 回落执行体缺省）。
        ...(pullLane?.thinkingGraceMs !== undefined
          ? { thinkingGraceMs: pullLane.thinkingGraceMs }
          : {}),
        onIdleCheck,
        // 墙钟续期句柄登记（steer 延时模式）：延长受理后，在飞轮次的计时器跟着新期限重排。
        onWallClockArmed: wallClockRegistrarFor(task),
        cwd,
        executionEnvironment: lease?.executionEnvironment ?? {},
        // 挂载任务的工作区段（@since task_1797277180972_7）：看门狗的 git 提交活性信号源。
        workspace: workspaceSegmentOf(lease ?? null),
        referenceFiles: task.referenceFiles,
      })) {
        // run 回执观测（@since S4）：受理 / 完成两态 + seq 跨度（先观测，再走既有分支）。
        pullRun.observe(event);
        if (event.type === 'message') {
          output += event.text;
          const now = Date.now();
          // —— 「输出活动」只认**有信息量**的输出（@since task_1798406627999_3）——
          //   进度点 / 纯标点不是产出活动 ⇒ 不记这条会话埋点、不落快照
          //   （判据单源：cli-transport/output-informative）。
          const pullInformativeChars = informativeOutputChars(event.text);
          if (
            pullInformativeChars > 0 &&
            now - roundStartedAt >= OUTPUT_ACTIVITY_EVENT_INTERVAL_MS &&
            now - lastOutputActivityAt >= OUTPUT_ACTIVITY_EVENT_INTERVAL_MS
          ) {
            lastOutputActivityAt = now;
            recorder.step(taskId, '输出活动', `累计输出 ${output.length} 字`);
            // 运行中产出快照落库（@since task_1797489309069_9，SPEC D2）：同一节流拍。
            persistRunningOutputSnapshot(taskId, output);
          }
          continue;
        }
        if (event.type === 'session') {
          rememberTaskSessionId(taskId, kind, event.sessionId);
          continue;
        }
        if (event.type === 'done') {
          if (event.sessionId !== null) rememberTaskSessionId(taskId, kind, event.sessionId);
          reportRoundUsage(taskId, task.pipeline?.attempts ?? 0, event.usage, event.model);
          recorder.outputTail(taskId, output);
          return end();
        }
        if (event.type === 'error') {
          // worker 进程出错退出：同样只是「回合结束」，不是结局 —— 照常交回合收尾裁决。
          reportRoundUsage(taskId, task.pipeline?.attempts ?? 0, event.usage, event.model);
          reportTransportError(kind, event.code);
          // —— R5 留证（task_1797332800898_54）：拉取式回合的死亡来源链同样进会话 step ——
          //   拉取式不经 failTaskWithRescue，埋点必须落在这里才不漏。
          if (event.deathChain !== undefined) {
            recorder.step(taskId, DEATH_SOURCE_CHAIN_LABEL, event.deathChain);
          }
          recorder.outputTail(taskId, output);
          logger(`[task-service] 拉取式回合出错结束（任务 ${taskId}）：${event.message}`);
          return end();
        }
      }
      // 流自然结束却没有 done / error：runtime 契约上不该发生 —— 对 pull 任务同样只是回合结束。
      recorder.outputTail(taskId, output);
      return end();
    } catch (error) {
      recorder.outputTail(taskId, output);
      logger(`[task-service] 拉取式回合抛错（任务 ${taskId}）：${describe(error)}`);
      return end();
    } finally {
      pullRoundsInFlight.delete(taskId);
    }
  };

  /** 租约巡检器（SAC A1）：start() 时起、stop() 时清 —— 定时器不吊住进程（unref）。 */
  const startPullLeaseSweeper = (): void => {
    if (leaseSweeper) return;
    leaseSweeper = setInterval(sweepPullLeases, PULL_LEASE_SWEEP_INTERVAL_MS);
    // Node 侧有 unref；浏览器侧没有 → 跳过（与 remote-store 的 unrefTimer 同一手法）。
    (leaseSweeper as unknown as { unref?: () => void }).unref?.();
  };

  const stopPullLeaseSweeper = (): void => {
    if (leaseSweeper) clearInterval(leaseSweeper);
    leaseSweeper = null;
  };

  /**
   * 硬超时兜底巡检（@since task_1797213020364_51）：到点未结算的 running 任务，
   *   至多一个巡检周期内被**既有停止链**补杀。
   *
   * 门槛四条（缺一不收）：
   *   1. `status === 'running'` 且 `startedAt` 在 —— 相位与计时都成立；
   *   2. `Date.now() - startedAt >= effectiveDeadlineMs` —— 真到点了
   *     （含 runtime 侧 +2s 的杀升级余量，掐秒时不误收「定时器还没响」的现场）；
   *   3. `activeRuns.get(characterId)` 挂着**同一任务** —— 只收**本进程**有执行现场的
   *     （没有就闭嘴：那是重启后「running 行没有执行环」的旧账，task_243 的收敛口径，
   *     归 requeueOnBoot / 对账，不归本巡检 —— 收尸绝不越过进程边界）；
   *   4. 没有已受理的停止 —— 停止链已在跑，重复 abort 就是冒充。
   *
   * 收尸动作 = `recordStopRequest` + `controller.abort(TASK_TIMEOUT_REAP_REASON)`：
   *   与 stopTask ⑤ 同一拍，下游整链照旧（runtime 杀树 → error 事件 → failTaskWithRescue
   *   → task.failed → settle）。终态码仍是 timeout（runtime 先到点时的原有裁决）或
   *   aborted（兜底先动时的如实记录）—— 状态机零改动。
   *
   * failTask 幂等（core transition 拒收终态改写）+ 事件处理 `settle()` 本身幂等
   *   ⇒ 兜底与正常超时收尾竞态时**后到的 no-op**，绝不重复 settle。
   */
  /**
   * **记一笔输出活动**到执行现场（@since task_1798219214484_41 · mission_1798176621755_6 R3）——
   *   兜底巡检「idle 检测通过」判据的计时基准。
   *
   * 口径：**每个输出事件记一次，不节流** —— 与会话面那条 60s 节流的「输出活动」埋点不是同一件事：
   *   那条是给人看的（回答「还活着吗 / 在推进吗」），这一笔是给巡检读的活性账；
   *   节流会把「刚出过声」抹成「很久没出声」⇒ 判据就废了。
   *
   * ============ 只认有信息量的输出（@since task_1798406627999_3）============
   *   `informativeChars` = 这个输出块的内容字数（判据单源：cli-transport/output-informative）。
   *   **0 = 只有进度点 / 纯标点 ⇒ 不推进活性锚** ⇒ 既不续 idle 窗口，也不满足活跃续期条件。
   *   事故形态（task_1798396193931_7 · dsh 车道）：98 分钟只吐 348 字符的进度点、零文件写入 ——
   *   那些字节把活性锚一路顶到墙钟到点前 ⇒ 触发了两次活跃续期（+60min ×2）⇒ 零交付的活占了车道近 2 小时。
   */
  const noteRunOutputActivity = (task: CharacterTask, at: number, informativeChars: number): void => {
    const run = activeRuns.get(task.characterId);
    if (!run || run.taskId !== task.id) return;
    // —— 进度点 / 纯标点 ⇒ 这段输出没有信息量 ⇒ 活性锚不动（判据单源）。
    if (informativeChars <= 0) return;
    run.lastOutputAt = at;
    run.lastInformativeChars = informativeChars;
  };

  /**
   * **记下本轮主进程的 pid**（@since task_1798415958456_27 · R2 返修）——
   *   来源 = {@link IdleCheckInfo.pid}（空闲看门狗武装后逐拍回执；观测到的就是本轮主进程）。
   *   两个消费面：① 工作区进展探针的「活跃子进程」信号（需求①）；
   *   ② 判死收尾的「等进程退出」等待对象（需求②）。
   *   口径：换轮（新 spawn）后看门狗重新武装 ⇒ 新 pid 覆盖旧值（与活性锚清零同一拍发生）；
   *   只写**观测到**的 pid（undefined ⇒ 不动，绝不编造）。
   */
  const noteRunPid = (task: CharacterTask, pid: number | undefined): void => {
    const run = activeRuns.get(task.characterId);
    if (!run || run.taskId !== task.id) return;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
    run.pid = pid;
  };

  /**
   * **记下本轮挂载的工作区路径**（@since task_1798415958456_27 · R2 返修 · 需求①）——
   *   租约准备好（恢复 / 创建 / 续段找回）后由各轮现场回填。
   *   why 回填而不是 trackActiveRun 传参：首发路径租约在 track **之后**才成形（先有现场
   *   才 prepare 租约），传参拿不到；回填点与「工作区已创建/已恢复」留痕同一拍。
   *   口径：只写**本任务**的现场（taskId 相符）；null = 撤掉（换轮没挂载）。
   */
  const noteRunWorkspacePath = (task: CharacterTask, workspacePath: string | null): void => {
    const run = activeRuns.get(task.characterId);
    if (!run || run.taskId !== task.id) return;
    run.workspacePath = workspacePath;
  };

  /**
   * **开新轮 ⇒ 活性锚清零**（@since task_1798219214484_41）——
   *   上一轮（首发 / steer 续轮 / 续段 / 瞬时过载重拉）的输出**不算这一轮**的活性：
   *   换轮 = 换了进程（steer 续轮与续段都是新 spawn），上一轮出过声不代表这一轮还活着。
   */
  const resetRunOutputActivity = (task: CharacterTask): void => {
    const run = activeRuns.get(task.characterId);
    if (!run || run.taskId !== task.id) return;
    run.lastOutputAt = null;
    // —— 信息量计数同步清零（换轮 = 换了进程，上一轮的字数不算这一轮的）—— @since task_1798406627999_3。
    run.lastInformativeChars = 0;
  };

  /**
   * 任务的**有效空闲判定窗口**（ms，@since task_1798219214484_41）——
   *   「idle 检测通过」这条续期判据的计时基准。
   *
   * ============ 为什么就是这条窗口============
   *   空闲看门狗的判死口径 = **连续 idleWindowMs 无输出即判死**（传输层既有口径）。
   *   死亡来源链上的 `idle=a`（看门狗武装了但从未到点）= 「这段时间它一直出过声」⇒
   *   事故单（12-25 13:28：38 步活跃输出、死因链 idle=a + wall=f）就是**看门狗没判它死、
   *   墙钟把它杀了**。续期分支要判的正是同一条口径：worker 此刻的静默时长 < 空闲判定窗口
   *   ⇒ 看门狗此刻不会判它死 ⇒ 它还活着 ⇒ 不该被墙钟硬杀。
   *
   * ============ 取值优先级（与 spawn 面同一条链）============
   *   任务显式值（task.idleTimeoutMs）> 车道画像（lane.idleTimeoutMs）> 服务级 deps.idleTimeoutMs
   *   > 缺省 {@link DEFAULT_TASK_IDLE_TIMEOUT_MS}（180000 = 3min，既有推荐缺省窗口）。
   *   缺省**不启用看门狗**的任务也照样用 3min 兜底：判据要回答的是「worker 此刻还出声吗」，
   *   不是「看门狗此刻会不会杀它」—— 没有看门狗时，3 分钟无输出同样说明它没在干活。
   */
  const effectiveIdleWindowMs = (task: CharacterTask): number => {
    const explicit = task.idleTimeoutMs;
    if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) return explicit;
    const lane = laneOfCharacter(task.characterId)?.idleTimeoutMs;
    if (lane !== undefined && Number.isFinite(lane) && lane > 0) return lane;
    const service = deps.idleTimeoutMs;
    if (service !== undefined && Number.isFinite(service) && service > 0) return service;
    return DEFAULT_TASK_IDLE_TIMEOUT_MS;
  };

  /**
   * **活跃判据**（@since task_1798219214484_41）：这条 worker 此刻**还出声吗**？
   *
   * 口径：最近一次输出活动距今 < 该任务的空闲判定窗口（= idle 检测通过）。
   *   - 本轮**还没有任何输出事件** ⇒ 不活跃（没有活性证据，不凭空乐观）；
   *   - 输出活动落在窗口内 ⇒ 活跃（看门狗此刻不会判它死）。
   *
   * ============ 「输出活动」只认有信息量的输出（@since task_1798406627999_3）============
   *   活性锚 `run.lastOutputAt` 只在**有信息量**的输出块上推进（进度点 / 纯标点不算 ——
   *   判据单源：cli-transport/output-informative）⇒ 「一直有点动静、但永远收不了尾」的形态
   *   判「不活跃」⇒ 不续期（事故：task_1798396193931_7 靠 348 字符进度点续了两轮命）。
   */
  const isRunOutputActive = (task: CharacterTask, run: ActiveTaskRun, now: number): boolean => {
    if (run.lastOutputAt === null) return false;
    return now - run.lastOutputAt < effectiveIdleWindowMs(task);
  };

  /**
   * **活跃续期的次数台账**（taskId → 已续期次数）—— @since task_1798219214484_41。
   *
   * 防无限续期的第二道闸（{@link MAX_ACTIVE_TIMEOUT_RENEWALS}）；台账随任务离开 running 相位清账
   * （巡检每拍末尾按 running 集合剪枝）⇒ 有界，不随历史任务无限增长（perf 硬约束）。
   */
  const activeRenewalCounts = new Map<string, number>();
  /** 活跃续期的**提前量**（ms）：{@link ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS} × 巡检周期。 */
  const activeRenewalLeadMs = ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS * timeoutReaperSweepIntervalMs;
  /** 巡检重入闸（@since task_1798219214484_41）：上一拍还没跑完就不开新的一拍。 */
  let timeoutReaperInFlight = false;

  /**
   * **活跃续期分支**（@since task_1798219214484_41 · mission_1798176621755_6 R3）——
   *   墙钟到点在即时，若这条 worker **idle 检测通过**（近期有输出活动）⇒ 自动续期；
   *   真 idle ⇒ 什么都不做（到点由既有收尸路径照杀，逐字不变）。
   *
   * ============ 为什么必须赶在到点之前============
   *   runtime 的墙钟与本巡检**共用同一个绝对到期时刻**（B-2）⇒ 到点那一刻 runtime 的 timer
   *   立刻 terminate('timeout')，而它的续期句柄**已触发即拒收**
   *   （cli-transport/runtime.ts 的 `extendDeadlineAt`：事后回填没有意义）⇒
   *   到点之后才续 = 续了也救不回那个已经被杀的进程 ⇒ 续期必须落在**到点之前**。
   *   这就是「巡检提前量」（{@link ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS}）存在的原因。
   *
   * ============ 续期量与上限============
   *   单次 {@link ACTIVE_TIMEOUT_RENEWAL_STEP_MS}（60min，与既有单次延长上限同口径）；
   *   每条任务最多 {@link MAX_ACTIVE_TIMEOUT_RENEWALS} 次 ⇒ 额外墙钟硬上限 180min。
   *
   * ============ 走哪条路径============
   *   **只走既有 {@link extendTaskTimeout}**（墙钟与兜底巡检共用同一绝对到期时刻 —— 续期端口契约
   *   头注的纪律）：加法、合同写、审计、在飞轮次重排全归它，本分支只判「要不要续、续多少」。
   */
  const renewActiveTaskTimeoutIfAlive = async (
    task: CharacterTask,
    run: ActiveTaskRun,
    now: number,
    remainingMs: number
  ): Promise<boolean> => {
    // —— 真 idle ⇒ 照杀不延（既有收尸路径逐字不变）。
    if (!isRunOutputActive(task, run, now)) return false;
    const used = activeRenewalCounts.get(task.id) ?? 0;
    if (used >= MAX_ACTIVE_TIMEOUT_RENEWALS) {
      logger(
        `[task-service] 活跃续期达上限（${task.id}）：已续 ${used} 次，不再续 —— ` +
          `墙钟到点照旧收尸（防无限续期）`
      );
      return false;
    }
    const count = used + 1;
    const addedMs = ACTIVE_TIMEOUT_RENEWAL_STEP_MS;
    const silenceMs = now - (run.lastOutputAt ?? now);
    const windowMs = effectiveIdleWindowMs(task);
    // —— 续期依据（@since task_1798406627999_3）：**近期有信息量输出 N 字 / 距今 X ms**。
    //   N = 最近一个**有信息量**输出块的内容字数（进度点 / 纯标点不计 —— 那些不是进展）。
    //   这行是续期的**唯一**依据 ⇒ 留痕里必须写得出「凭什么续」，
    //   只续标点的任务压根走不到这里（活性锚不推进 ⇒ 判「不活跃」⇒ 不续期、不留痕）。
    const informativeChars = run.lastInformativeChars;
    const basis = `近期有信息量输出 ${informativeChars} 字 / 距今 ${Math.round(silenceMs)}ms`;
    const reason =
      `活跃续期（第 ${count} 次）：墙钟到点在即（剩余 ${Math.max(0, Math.round(remainingMs))}ms）且 ` +
      `worker ${basis}（< 空闲判定窗口 ${windowMs}ms）` +
      `⇒ 自动续期 +${addedMs}ms`;
    const outcome = await extendTaskTimeout(task.id, addedMs, reason, ACTIVE_TIMEOUT_RENEWAL_ACTOR, {
      addedMs,
      renewalCount: count,
      renewalKind: 'active',
    });
    if (!outcome.ok) {
      logger(
        `[task-service] 活跃续期被拒（${task.id}）：${outcome.code} ${outcome.message} ` +
          `（不续 ⇒ 到点照旧收尸）`
      );
      return false;
    }
    activeRenewalCounts.set(task.id, count);
    logger(
      `[task-service] 活跃续期（${task.id}）：第 ${count} 次，+${addedMs}ms ⇒ 新到期时刻 ` +
        `${new Date(outcome.newDeadlineAt).toISOString()}（worker 仍在出声，不硬杀；依据：${basis}）`
    );
    recorder.step(
      task.id,
      '活跃续期',
      `第 ${count} 次；+${addedMs}ms；${basis} < 空闲判定窗口 ${windowMs}ms`
    );
    return true;
  };

  const reapTimedOutTasks = async (): Promise<void> => {
    if (timeoutReaperInFlight) return;
    timeoutReaperInFlight = true;
    try {
      const tasks = deps.getState().tasks ?? [];
      const now = Date.now();
      const runningTaskIds = new Set<string>();
      for (const task of tasks) {
        if (task.status !== 'running') continue;
        runningTaskIds.add(task.id);
        if (typeof task.startedAt !== 'number') continue;
        if (stopRequestOf(task.id)) continue;
        const run = activeRuns.get(task.characterId);
        if (!run || run.taskId !== task.id) continue;
        // —— 绝对到期时刻（B-2）—— 与 runtime 墙钟共用同一时刻（absoluteDeadlineAt）：
        //   此前这里判的是「now - startedAt >= deadline」，runtime 判的是「now - spawn >= timeoutMs」
        //   ⇒ 两个锚点差一个开工间隙 ⇒ 巡检早到几秒 ⇒ 收尸的 abort 抢在 runtime 墙钟之前落地
        //   ⇒ 墙钟杀被记成取消（真机 t76 实测早到 2.198s）。现在两边同一拍 ⇒ 谁先动都判 timeout。
        const deadlineAt = absoluteDeadlineAt(task.id);
        if (deadlineAt === undefined) continue;
        // —— 活跃续期分支（@since task_1798219214484_41）：**到点之前**的一拍先看 idle ——
        //   idle 检测通过（近期有输出活动）⇒ 自动续期（走既有 extendTaskTimeout 单一路径）；
        //   真 idle ⇒ 什么都不做，到点由下面的既有收尸路径照杀（逐字不变）。
        if (deadlineAt - now <= activeRenewalLeadMs) {
          await renewActiveTaskTimeoutIfAlive(task, run, now, deadlineAt - now);
        }
        if (now < deadlineAt) continue;
        logger(
          `[task-service] 硬超时兜底收尸（${task.id}）：到点 ${Math.round((now - deadlineAt) / 1000)}s ` +
            `仍未结算，补发停止（巡检周期 ${timeoutReaperSweepIntervalMs}ms 内兜住）`
        );
        recordStopRequest(task.id, TASK_TIMEOUT_REAP_REASON, 'running');
        run.controller.abort(TASK_TIMEOUT_REAP_REASON);
      }
      // —— 台账剪枝：不在 running 相位的任务不留续期次数（台账有界，不随历史任务无限增长）。
      for (const taskId of activeRenewalCounts.keys()) {
        if (!runningTaskIds.has(taskId)) activeRenewalCounts.delete(taskId);
      }
    } catch (error) {
      logger(`[task-service] 硬超时兜底巡检出错（下一拍重试）：${describe(error)}`);
    } finally {
      timeoutReaperInFlight = false;
    }
  };

  const startTimeoutReaperSweeper = (): void => {
    if (timeoutReaperSweeper) return;
    timeoutReaperSweeper = setInterval(() => {
      void reapTimedOutTasks();
    }, timeoutReaperSweepIntervalMs);
    (timeoutReaperSweeper as unknown as { unref?: () => void }).unref?.();
  };

  const stopTimeoutReaperSweeper = (): void => {
    if (timeoutReaperSweeper) clearInterval(timeoutReaperSweeper);
    timeoutReaperSweeper = null;
  };

  /**
   * 孤儿结算 + steer 死信巡检（@since task_1798191876454_1，缺口 B）。
   *
   * what（缺口定性）：failTask 抛错 / 收尾竞态会把派单式任务留在 running 而执行现场已被
   *   runTask 的 finally 撤下 —— 泵只认队列、steerTask 被 already-steering 守卫挡住、
   *   重放总线又打不到内存任务 ⇒ **没有任何既有驱动替它结算**；挂在受理表里的追加指令
   *   也永远等不到重投（runSteerRound 深嵌 runTaskInner 作用域，本层拿不到）。这条巡检是唯一收口。
   *
   * 判死口径：gateway 对账判据（classifyExecutionSite）的**派单式特化**——「running +
   *   本进程明确无现场」（非 pull、非重启续跑、无停止请求在途），再加一条**回执闸**：
   *   内存回执坐实本轮终局（state='error' + settledAt）且过了宽限才动手 —— 知道死亡时刻
   *   才谈宽限；开机 running 旧账没有回执 ⇒ 判不出 ⇒ 不收（那部分仍归 requeueOnBoot /
   *   拉取式对账管，口径不越界、绝不猜成死）。
   *
   * 结算动作：走既有收尾链 failTaskWithRescue（终点仍是 manager.failTask ⇒ task.failed 事件
   *   ⇒ settle/落库/回流），failureCode 靠前缀自动落 `execution_body_lost`；租约回收沿
   *   task.failed 事件环（triggerWorkspaceReclaim）。failTask 幂等 ⇒ 与其它收尾竞态时
   *   后到的 no-op；这拍结算失败（抛错）⇒ 留在 running，下一拍重试（判据是稳态事实）。
   *
   * steer 死信：孤儿现场的指令只剩死信一条路 —— 语义定为**按巡检拍计数**（连读 3 拍仍无
   *   现场可投 ⇒ 死信：受理表删除 + 会话 step 留痕 + 日志一行）。与结算解耦：结算看
   *   「死亡时刻 + 宽限」，死信只看「无现场可投」这个稳态事实。终态任务挂在受理表里是
   *   settle 收尾的既有清理面 —— 死信循环只动自己台账，不越权动表。
   *
   * 死信 ⇒ **任务必须落终态**（@since task_1798300589217_37 · mission_43 R2）：
   *   事故（2026-12-26，task_1798292976774_8）：steer 遇 busy ⇒ 重投 12 次耗尽 ⇒ 指令退回
   *   受理表 ⇒ 执行环随轮消失 ⇒ 连 3 拍无现场可投 ⇒ 指令死信 —— 而**任务仍停在 running**：
   *   既没有执行体（现场没了）、也没有管理出口（cancel 拒 task_not_cancellable）⇒ 僵尸。
   *   口径：死信判据只有引擎那一份（`steerDeadLetterSettlementOf`）—— running ⇒ 落**既有**
   *   终态 `failed`（不新增相位），失败原因首句带契约前缀 ⇒ failureCode 反推
   *   `execution_body_lost`；已终态 ⇒ null（既有清理面管，本巡检不越权改写历史）。
   *   收尾动作走既有失败收尾链（failTaskWithRescue ⇒ manager.failTask ⇒ task.failed 事件
   *   ⇒ settle / 落库 / 回流 / 租约回收）—— 与第三趟的孤儿结算同一条链 ⇒ 现场保存口径一致。
   *
   * 死信收尾**失败不许吞掉事实**（@since task_1798304567922_52 · mission_61 R3）：
   *   收尾是异步的 ⇒ 「死信事实」必须保留到收尾**真正成功**（受理表 / 投递结局 / 连拍
   *   台账在成功前一律不动）；失败 ⇒ 下一拍只重试收尾（不重复留证、不重复落库）；
   *   在途 ⇒ 不重复调 failTask（防重入）。详见下面 `settleSteerDeadLetter` 的口径五条。
   */
  /**
   * 死信收尾（@since task_1798304567922_52 · mission_61 R3）：把「任务落既有终态」这一下
   * 异步动作**做完**才算数 —— 成功才算数；失败就把事实原样留着，等下一拍重试。
   *
   * what（根因，R2 遗留）：R2 在死信那一拍就把受理表 / 投递结局 / 连拍台账清干净了，
   *   再去**异步**调收尾链；收尾抛错时 catch 只写一行「下一拍重试」—— 可下一拍已经没有
   *   死信事实可重试 ⇒ 任务永远停在 running（僵尸：没有执行体，也没有管理出口）。
   *   父会话探针实证：`/tmp/task-37-review-dead-letter-retry.log`（首次收尾抛错 ⇒ 下一拍
   *   期望 failed、实际 running）。
   *
   * 口径（逐条）：
   *   1. **事实保留到收尾成功**：受理表 / 投递结局 / 连拍台账在收尾成功前一律不动
   *      （收尾失败 ⇒ 下一拍还有事实可重试）。
   *   2. **在途防重入**：同一收尾 Promise 未 settle 时不再调第二次 failTask。
   *   3. **失败只重试收尾**：不重复留证（死信 step 恰好一条）、不重复落库。
   *   4. **成功才清账**：受理表 + 投递结局 + 连拍台账一起清。
   *   5. **终态幂等**：任务已由别的路落终态 ⇒ 收尾目标已达成 ⇒ 清账，不再收尾。
   */
  const settleSteerDeadLetter = (
    taskId: string,
    task: CharacterTask,
    pending: SteerDeadLetterPending,
  ): void => {
    if (pending.inFlight) return; // 在途防重入：同一收尾 Promise 未 settle ⇒ 不重复调
    pending.inFlight = true;
    const cwd = resolveDispatchCwd(cwdProvider, logger, task.characterId, task.instanceId ?? undefined);
    /** 收尾成功（或任务已由别的路落终态）⇒ 清死信事实：受理表 / 投递结局 / 连拍台账。 */
    const clearDeadLetter = (): void => {
      if (deadLetterPending.get(taskId) !== pending) return; // 已被别的路结清 ⇒ 不重复清账
      deadLetterPending.delete(taskId);
      steerRequests.delete(taskId);
      orphanSteerAttempts.delete(taskId);
      dropSteerDeliveryOutcome(taskId);
    };
    void failTaskWithRescue(task, steerDeadLetterFailureText(pending.facts), cwd, null)
      .then(() => {
        // 收尾成功 ⇒ 死信事实落实 ⇒ 这才清受理表 / 投递结局 / 连拍台账。
        clearDeadLetter();
      })
      .catch((error: unknown) => {
        const current = deps.getState().tasks?.find((entry) => entry.id === taskId);
        if (current !== undefined && current.status !== 'running') {
          // 收尾链尾部抛错，但任务已落终态 ⇒ 收尾目标已达成 ⇒ 清账，不再重试。
          logger(
            `[task-service] 追加指令死信收尾失败（${taskId}）：${describe(error)}（任务已落终态，清账）`,
          );
          clearDeadLetter();
          return;
        }
        // 收尾失败 ⇒ 事实原样留着（受理表 / 投递结局 / 连拍台账都不动）⇒ 下一拍只重试收尾。
        logger(`[task-service] 追加指令死信收尾失败（${taskId}）：${describe(error)}（下一拍重试）`);
      })
      .finally(() => {
        pending.inFlight = false;
      });
  };

  const reapOrphanTasks = (): void => {
    const tasks = deps.getState().tasks ?? [];
    const now = Date.now();
    /** 任务 id ⇒ 任务快照（拍首口径；三趟共用，不重复扫全表）。 */
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    // —— 第一趟：只**收集**结算候选（不动任何状态）。结算动作会让任务翻终态，必须让
    //   steer 死信循环先在同一拍完成计数 / 发信，再执行结算 —— 否则同拍触发时，先翻的
    //   终态会让死信循环把任务当成「不在孤儿观察面」，死信被吃掉、指令悬空。
    const candidates: Array<{ task: CharacterTask; settledAt: number }> = [];
    for (const task of tasks) {
      if (task.status !== 'running') continue;
      if (restartResumeMarkerOf(task) !== null) continue;
      if (isPullTask(task)) continue;
      const run = activeRuns.get(task.characterId);
      if (run && run.taskId === task.id) continue;
      if (stopRequestOf(task.id)) continue;
      const receipt = taskRunReceipts.get(task.id);
      if (!receipt || receipt.state !== 'error' || receipt.settledAt === undefined) continue;
      if (now - receipt.settledAt <= orphanSettleGraceMs) continue;
      candidates.push({ task, settledAt: receipt.settledAt });
    }
    // —— 第二趟：steer 死信（先于结算）。只看「无现场可投」这个稳态事实，与结算的
    //   回执 / 宽限闸解耦：grace 再长，挂死的追加指令也按拍数到点即丢，不陪葬。
    //   死信落定 ⇒ **任务落既有终态**（mission_43 R2）：否则任务永远 running（僵尸）。
    //   收尾是**异步**的（failTaskWithRescue）⇒ 死信事实保留到收尾**真正成功**
    //   （mission_61 R3）：受理表 / 投递结局 / 连拍台账在收尾成功前一律不动 ⇒
    //   收尾失败时下一拍还有事实可重试（不再出现「catch 只写日志、下一拍无事实可重」）。
    if (steerRequests.size > 0) {
      for (const [taskId, steer] of steerRequests) {
        const task = taskById.get(taskId);
        const live = task === undefined ? null : activeRuns.get(task.characterId);
        const stranded =
          task !== undefined &&
          task.status === 'running' &&
          restartResumeMarkerOf(task) === null &&
          !isPullTask(task) &&
          !(live && live.taskId === task.id);
        if (!stranded) {
          // 不在孤儿观察面（现场活着 / 已终态 / 另一类任务）⇒ 台账不欠账（只动台账，不动受理表）。
          orphanSteerAttempts.delete(taskId);
          // 之前挂着的死信收尾（在途 / 待重试）随本拍结清：任务已终态或现场已回 ⇒
          //   死信前提消失 ⇒ 不再收尾（受理表由终态清理面收，不越权动）。
          deadLetterPending.delete(taskId);
          continue;
        }
        const attempts = (orphanSteerAttempts.get(taskId) ?? 0) + 1;
        orphanSteerAttempts.set(taskId, attempts);
        if (attempts < ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS) continue;
        // 死信已坐实过（收尾在途 / 收尾失败待重试）⇒ 不重复留证、不重复发信；
        //   收尾动作由下面的「死信收尾重试趟」统一驱动（同一收尾未 settle ⇒ 不重复调）。
        if (deadLetterPending.has(taskId)) continue;
        // 连拍数越过阈值 ⇒ 死信早已坐实（台账淘汰后重新挂收尾）⇒ 留证不重复记。
        const alreadyDeadLettered = attempts > ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS;
        // 死信事实包（引擎判据的入参）：本拍坐实「执行现场没了」⇒ 成因 = 执行现场消失；
        //   重投次数不在读口里（投递层的尝试数只落会话 step，不进可读台账）⇒ 如实 null。
        const deadLetterFacts: SteerDeadLetterFacts = {
          status: task.status,
          cause: 'execution_site_gone',
          deliveryAttempts: null,
          // 连拍数以阈值封顶（与留证口径一致）：重新挂收尾时不许把「连续 N 拍」写飘。
          deadLetterTicks: Math.min(attempts, ORPHAN_STEER_REDELIVERY_MAX_ATTEMPTS),
          instruction: steer.instruction,
          by: steer.by,
        };
        // 留证口径单源（引擎那一份）：标签 / 步骤正文都不在宿主另写一句。
        if (!alreadyDeadLettered) {
          recorder.step(taskId, STEER_DEAD_LETTER_STEP_LABEL, steerDeadLetterStepDetail(deadLetterFacts));
          logger(
            `[task-service] 追加指令死信（${taskId}）：执行现场已消失，受理表里的追加指令连续 ` +
              `${attempts} 拍无法重投（指令来自 ${steer.by}），按死信处理（丢弃并留痕）`,
          );
        }
        // —— 死信 ⇒ 任务落终态（引擎判据单源）：running ⇒ failed；已终态 ⇒ null（不越权改写）。
        //   没有这一步，死信只是「把指令丢掉」，任务仍然是 running 僵尸：没有执行体，也没有
        //   管理出口（cancel 拒 task_not_cancellable）⇒ 编组挂载闸永远挡着。
        if (steerDeadLetterSettlementOf(deadLetterFacts) !== 'failed') continue;
        const pending: SteerDeadLetterPending = { facts: deadLetterFacts, inFlight: false };
        registerDeadLetterPending(taskId, pending);
        settleSteerDeadLetter(taskId, task, pending);
      }
      trimOrphanSteerAttempts();
    }
    // —— 第二趟半：死信收尾的重试（mission_61 R3）。收尾失败 ⇒ 事实原样留着 ⇒ 下一拍
    //   **只重试收尾**（不重复留证 / 不重复落库 / 不重发指令）；收尾在途 ⇒ 本拍不再调
    //   failTask（同一收尾 Promise 未 settle ⇒ 防重入）。任务已由别的路落终态 ⇒ 收尾
    //   目标已达成 ⇒ 清死信台账，不再收尾（终态幂等）。
    for (const [taskId, pending] of deadLetterPending) {
      if (pending.inFlight) continue; // 在途 ⇒ 不重复调
      const task = taskById.get(taskId);
      if (task === undefined || task.status !== 'running') {
        deadLetterPending.delete(taskId);
        orphanSteerAttempts.delete(taskId);
        continue;
      }
      settleSteerDeadLetter(taskId, task, pending);
    }
    // —— 第三趟：执行结算（死信已落定）。failTaskWithRescue 终点仍是 manager.failTask ⇒
    //   task.failed 事件 ⇒ settle / 落库 / 回流；failureCode 靠前缀自动落 `execution_body_lost`；
    //   租约回收沿 task.failed 事件环。failTask 幂等 ⇒ 与其它收尾竞态时后到的 no-op；
    //   这拍抛错 ⇒ 任务留在 running，判据是稳态事实 ⇒ 下一拍自然重试。
    for (const { task, settledAt } of candidates) {
      // 同一拍已被死信面收掉 ⇒ 不二次收尾（现场保存 / 交付证据只做一次）。
      //   口径：死信收尾**在途或待重试**都算「已被死信面接管」⇒ 这一拍不抢收
      //   （收尾失败时下一拍由死信趟重试，不走孤儿结算 ⇒ 失败原因口径一致）。
      if (deadLetterPending.has(task.id)) continue;
      logger(
        `[task-service] 孤儿收尾（${task.id}）：执行现场已消失且回执坐实死亡 ` +
          `（${Math.round((now - settledAt) / 1000)}s 前），宽限已过，按孤儿结算`
      );
      const cwd = resolveDispatchCwd(cwdProvider, logger, task.characterId, task.instanceId ?? undefined);
      void failTaskWithRescue(
        task,
        orphanExecutionFailureText(`巡检发现执行现场消失（死亡回执时刻 ${settledAt}，宽限 ${orphanSettleGraceMs}ms 已过）`),
        cwd,
        null,
      ).catch((error: unknown) => {
        logger(`[task-service] 孤儿收尾失败（${task.id}）：${describe(error)}（下一拍重试）`);
      });
    }
  };

  const startOrphanReaperSweeper = (): void => {
    if (orphanReaperSweeper) return;
    orphanReaperSweeper = setInterval(reapOrphanTasks, orphanReaperSweepIntervalMs);
    (orphanReaperSweeper as unknown as { unref?: () => void }).unref?.();
  };

  const stopOrphanReaperSweeper = (): void => {
    if (orphanReaperSweeper) clearInterval(orphanReaperSweeper);
    orphanReaperSweeper = null;
  };

  /** 只记台账（steer S1）：自定义 agent（kind = `custom:<id>`）没有 session 语义 ⇒ 不记（库里恒 NULL）。 */
  const noteTaskSessionId = (taskId: string, kind: AgentKind, sessionId: string): void => {
    if (isCustomAgentKind(kind)) return;
    taskSessionIds.set(taskId, sessionId);
  };

  /**
   * 记下 worker 会话 id 并落一次快照（steer S1，mission_1796770596115_10）：**所有任务都记** ——
   * 运行中追加指令（S2）要在中止当前轮后拿它续轮。why 记下的同一拍落库：进程中途被杀，
   * 库里的行也带着会话 id（重启后读得回来）。多出来的那次快照是 running 态，与 task.started 那次同形。
   */
  const rememberTaskSessionId = (taskId: string, kind: AgentKind, sessionId: string): void => {
    if (isCustomAgentKind(kind)) return;
    // 同一个 id 不重复落快照（session 事件与 done 事件常带同一个 id）。
    if (taskSessionIds.get(taskId) === sessionId) return;
    noteTaskSessionId(taskId, kind, sessionId);
    const current = coreTaskById(taskId);
    if (current) persist(taskEventToRecord(current));
  };

  /** 角色视图（core 快照优先，resolveCharacter 兜底 —— 后者读库，能看到未进快照的档案）。 */
  const characterById = (characterId: string): CharacterView | null => {
    const state = deps.getState();
    const found = state.characters.find((item) => item.id === characterId);
    if (found) return found;
    return deps.resolveCharacter?.(characterId) ?? null;
  };

  /** 租约 → 可序列化引用（只存"找得回同一个 worktree"所需的那几项；不存函数）。 */
  const leaseRefOf = (taskId: string, lease: TaskWorkspaceLease): TaskWorkspaceLeaseRef => ({
    taskId,
    directory: lease.cwd,
    branch: lease.branch,
    baseCommit: lease.baseCommit,
    executionEnvironment: lease.executionEnvironment,
  });

  /**
   * 挂起形成时把续段上下文**同步**写进 store（@since task_249）。
   *
   * why 同步：进程随时可能被杀 ⇒ 异步写会丢"挂起已形成但上下文没落盘"的窗口。
   * 写失败只记日志：持久化失败 ⇒ 重启后按"挂单丢失"诚实失败，**不假装已持久化**。
   */
  const saveContinuationRecord = (entry: AwaitingEntry): void => {
    const store = deps.continuationStore;
    if (!store) return;
    const record: TaskContinuationRecord = {
      version: TASK_CONTINUATION_VERSION,
      taskId: entry.task.id,
      characterId: entry.task.characterId,
      kind: entry.kind,
      sessionId: entry.sessionId,
      referenceBlock: entry.referenceBlock,
      prompt: entry.prompt,
      plan: entry.plan,
      workspaceLeaseRef: entry.workspaceLease ? leaseRefOf(entry.task.id, entry.workspaceLease) : null,
      state: 'awaiting_approval',
      createdAt: new Date().toISOString(),
    };
    try {
      store.save(record);
    } catch (error) {
      logger(`[task-service] 审批续段记录落盘失败（${entry.task.id}）：${describe(error)}`);
    }
  };

  /**
   * 消费（删除）一条续段记录（@since task_249）：批准开始续段、驳回、其它收尾各删一次。
   *
   * why 批准时要**先删再续发**：记录是"还等着批准"的凭据；续段一旦开始，这条凭据就该消失 ——
   *   否则进程在续段中途被杀，重启后又会拿它续发一次（同一份计划跑两遍）。
   *   删掉之后，中途崩溃由**既有的 running 孤儿对账**诚实收尾（落 failed，不重跑）。
   */
  const consumeContinuationRecord = (taskId: string): void => {
    const store = deps.continuationStore;
    if (!store) return;
    try {
      store.remove(taskId);
    } catch (error) {
      logger(`[task-service] 审批续段记录删除失败（${taskId}）：${describe(error)}`);
    }
  };

  /**
   * **按需水合**（@since task_249）：从 store + 当前 core 状态重建挂单表与角色占位。
   *
   * ============ 为什么是"按需"而不是 start() 时一次 ============
   * service 执行环**先于** world snapshot / database restore 启动（boot 的组合根顺序）⇒
   *   `start()` 那一刻 core 里还没有那条 awaiting 任务 ⇒ 那时水合必然扑空。
   *   所以恢复挂在**入口**上：第一个 enqueue / approve / isBusy 之前先看一眼 store。
   *
   * ============ 四条处置口径 ============
   *   ① 记录损坏（坏 JSON / 未知版本 / 缺字段 / 形状不合法）
   *      ⇒ 对应的 awaiting 任务**诚实 failed**（保留可读原因），**绝不自动 spawn**。
   *   ② core 里还没有这条任务（世界尚未恢复）⇒ **等待后续入口**，不误判损坏、不删记录。
   *   ③ core 里这条任务已不是 awaiting（批准过 / 已收尾，记录没清干净）
   *      ⇒ 消费掉记录（**不得二次续发**），任务交给既有对账收尾。
   *   ④ 记录有效且任务在 awaiting ⇒ 重建挂单条目 + **重建角色 busy 占位**
   *      （审批门占位：恢复期间该角色不再出队，后续 queued 任务不许越过）。
   *
   * @param exemptTaskId 豁免的任务 id（批准路径用）：**正在被批准**的任务此刻已被状态机
   *   迁成 running（core 的 approve 先改状态、再发事件）⇒ 通用水合会把它当"过期记录"
   *   消费掉。豁免它，改由定点恢复（restoreApprovedEntry）接手。
   */
  const hydrateAwaitingEntries = (exemptTaskId?: string): void => {
    const store = deps.continuationStore;
    if (!store || hydrating) return;
    hydrating = true;
    try {
      let entries: readonly TaskContinuationEntry[];
      try {
        entries = store.list();
      } catch (error) {
        logger(`[task-service] 审批续段记录读取失败：${describe(error)}`);
        return;
      }
      for (const item of entries) {
        if (item.status === 'invalid') {
          // ① 损坏记录：对应的 awaiting 任务诚实失败，不 spawn。
          if (item.taskId === exemptTaskId) continue;
          const broken = coreTaskById(item.taskId);
          if (!broken) continue; // ② core 还没水合这条任务 → 等后续入口，不误判
          if (broken.status !== 'awaiting_approval') continue;
          logger(`[task-service] 审批续段记录损坏（${item.taskId}）：${item.reason}`);
          manager.failTask(broken.id, `审批续段记录不可用：${item.reason}`);
          continue;
        }
        const record = item.record;
        if (record.taskId === exemptTaskId) continue;
        if (awaitingTasks.has(record.taskId)) continue; // 已在挂单表里（首轮挂起的那条）
        const task = coreTaskById(record.taskId);
        if (!task) continue; // ② 世界尚未恢复 → 等后续入口
        if (task.status !== 'awaiting_approval') {
          // ③ 过期记录：批准过或已收尾 ⇒ 消费掉，绝不二次续发。
          consumeContinuationRecord(record.taskId);
          continue;
        }
        const character = characterById(record.characterId);
        if (!character) {
          // 角色档案没了 ⇒ 续段无从谈起（找不到"扮演谁"）⇒ 诚实失败。
          manager.failTask(task.id, `审批续段无法恢复：角色档案缺失（${record.characterId}）`);
          consumeContinuationRecord(record.taskId);
          continue;
        }
        awaitingTasks.set(record.taskId, {
          task,
          character,
          kind: record.kind,
          sessionId: record.sessionId,
          referenceBlock: record.referenceBlock,
          // 租约本体要跨重启找回 ⇒ 这里只有引用（首轮那条租约还在内存里，不走登记处）。
          workspaceLease: null,
          workspaceLeaseRef: record.workspaceLeaseRef,
          prompt: record.prompt,
          plan: record.plan,
        });
        busy.add(record.characterId); // ④ 审批门占位：恢复期间该角色不再出队
        logger(`[task-service] 审批续段已恢复（${record.taskId}）`);
      }
    } finally {
      hydrating = false;
    }
  };

  /**
   * **定点恢复**（@since task_249）：批准路径专用 —— 按 taskId 从 store 取回那条记录，
   * 直接为"正在被批准"的任务造挂单条目。
   *
   * why 需要它：core 的 approve 先把任务迁成 running、再发 task.approved ⇒ 通用水合看到
   *   的状态已经不是 awaiting（会当过期记录消费掉）。而这条任务**确实**有一份待续的记录
   *   （正常路径下它刚被批准）⇒ 得按 id 精确取回，而不是靠状态筛。
   */
  const restoreApprovedEntry = (task: CharacterTask): AwaitingEntry | null => {
    const store = deps.continuationStore;
    if (!store) return null;
    let stored: TaskContinuationEntry | null = null;
    try {
      stored = store.get(task.id);
    } catch (error) {
      logger(`[task-service] 审批续段记录读取失败（${task.id}）：${describe(error)}`);
      return null;
    }
    if (!stored || stored.status === 'invalid') return null;
    const record = stored.record;
    const character = characterById(record.characterId);
    if (!character) return null;
    busy.add(task.characterId); // 审批门占位：定点恢复也要占住角色
    return {
      task,
      character,
      kind: record.kind,
      sessionId: record.sessionId,
      referenceBlock: record.referenceBlock,
      workspaceLease: null,
      workspaceLeaseRef: record.workspaceLeaseRef,
      prompt: record.prompt,
      plan: record.plan,
    };
  };

  /**
   * 续段要用的 worktree 租约（@since task_249）：内存里有就用内存里的；只有引用就**从登记处找回**。
   *
   * why 找回而不是新建：登记处（task-workspaces registry）是唯一真相源 —— 首轮建的目录 /
   *   分支 / 基点都在那；另建一份 worktree 管理会让"终态只提交一次"的幂等承诺分叉。
   * why 找不到就失败而不是"没有工作区地跑"：续段必须落在**同一个** worktree / 分支 / 基点上，
   *   换地方跑 = 交付物落在另一个目录 ⇒ 与重启前不等价。
   */
  const restoreTaskWorkspaceLease = async (
    ref: TaskWorkspaceLeaseRef
  ): Promise<
    { readonly ok: true; readonly lease: TaskWorkspaceLease } | { readonly ok: false; readonly reason: string }
  > => {
    const lifecycle = deps.workspaceLifecycle;
    if (!lifecycle || typeof lifecycle.restore !== 'function') {
      return { ok: false, reason: '当前执行环不支持工作区恢复，无法续发隔离工作区任务' };
    }
    let lease: TaskWorkspaceLease | null = null;
    try {
      lease = await lifecycle.restore(ref);
    } catch (error) {
      return { ok: false, reason: `工作区恢复失败：${describe(error)}` };
    }
    if (!lease) {
      return {
        ok: false,
        reason: `工作区登记不一致或已回收（${ref.directory}），无法续发隔离工作区任务`,
      };
    }
    return { ok: true, lease };
  };

  const resolveContinuationLease = async (
    entry: AwaitingEntry
  ): Promise<
    { readonly ok: true; readonly lease: TaskWorkspaceLease | null } | { readonly ok: false; readonly reason: string }
  > => {
    if (entry.workspaceLease) return { ok: true, lease: entry.workspaceLease };
    const ref = entry.workspaceLeaseRef;
    if (!ref) return { ok: true, lease: null };
    return restoreTaskWorkspaceLease(ref);
  };

  /**
   * 发 exp.gained（task_039）：权重 ≤ 0 直接不发（040 接管后可整类关掉某来源）；
   * mitt 不该抛，防御性包一层 —— exp 是旁路观察事件，绝不让它倒灌任务回路。
   */
  const emitExp = (characterId: string, source: ExpSource): void => {
    const amount = expWeight(source);
    if (amount <= 0) return;
    try {
      emitWorldEvent({ type: 'exp.gained', characterId, source, amount });
    } catch (error) {
      logger(`[task-service] exp.gained 发射失败（${characterId}/${source}）：${describe(error)}`);
    }
  };

  /**
   * 流式 chunk 转发（task_046）：fire-and-forget —— 回调抛错只记日志，
   * 观察口（tail 视图）坏了绝不能绑架任务执行本身。
   */
  const emitChunk = (characterId: string, chunk: string): void => {
    if (!deps.onTaskChunk) return;
    try {
      deps.onTaskChunk(characterId, chunk);
    } catch (error) {
      logger(`[task-service] 流式输出转发抛错（${characterId}）：${describe(error)}`);
    }
  };

  /**
   * 标题回写（@since v3.11，task_155）—— worker 的首轮回报给出标题 → 写回任务单。
   *
   * 三道闸（缺一不可）：
   *   ① 任务单标题还是**占位**「生成中…」才写（别人给的标题不改）；
   *   ② **只写一次**（首轮回报说了算 —— 后面的回合不再翻案）；
   *   ③ 流式期要等首行**完整**（出现换行）才取 —— 半行是残句，取出来是错标题；
   *      收尾（final=true）时不再等换行（输出已定稿）。
   * 写回失败/抛错只记日志（旁路纪律：绝不绑架任务执行回路）。
   */
  const writeGeneratedTitle = (missionId: string, title: string): void => {
    if (!deps.onMissionTitle) return;
    try {
      deps.onMissionTitle(missionId, title);
    } catch (error) {
      logger(`[task-service] 标题回写抛错（${missionId}）：${describe(error)}`);
    }
  };

  /**
   * task_run 会话事件埋点器（@since v3.46，task_105 / v3.2b-B6）——
   *   任务**执行路径**的全量事件化（task_started / step / output_tail / completed / failed）。
   * 埋点是旁路：端口缺席（无会话域）或记账失败都只记日志，绝不打断任务执行回路。
   */
  const recorder = createTaskSessionRecorder({
    sessions: deps.sessions,
    ...(deps.titles ? { titles: deps.titles } : {}),
    eventCap: deps.taskEventCap,
    logger,
  });

  // ==========================================================================
  // 模型事实（@since task_1797910368377_15）：名义 / 实跑双记录 + 切换事件必达
  // ==========================================================================
  //
  // 口径总览（SPEC m67「模型切换事件必达：名义/实跑双记录 + 面板同源」）：
  //   ① **双字段**：名义模型（请求的）= 角色档案里的 `model`；实跑模型（usage 回执自报的）
  //      = CLI 事件上的 `model`；两者**同时**记进同一份事实（缺一个就写 null —— 不编）。
  //   ② **切换必达**：四个触发源（usage_receipt / binding_unsupported / channel_fallback /
  //      breaker_reroute）任一命中 ⇒ 产出一条事件；事件同时进**既有会话事件面**
  //      （`recorder.step`）与**台账**（`task_model_facts`）⇒ 不可静默。
  //   ③ **有界**：进程内台账按任务数封顶（超限淘汰最老的一条）；落库那份一任务一行
  //      （切换次数记在计数列，不按事件无界堆行 —— 性能红线）。
  //   ④ **同源**：面板读数只经 `modelFactView` 投影（core 的纯投影）——
  //      面板不许自持第二份模型状态（否则就会出现「Usage 面板一个模型、Messages 面板另一个」）。

  /**
   * 进程内模型事实台账（taskId → 该任务**当前**的模型事实）。
   *
   * why 有界：任务可以无限制地派 ⇒ 进程内台账必须封顶（超限淘汰**最老**的那条）。
   */
  const taskModelFacts = new Map<string, ModelFact>();
  /** 进程内模型事实台账上限（与 run 回执台账同量级）。 */
  const MAX_TASK_MODEL_FACTS = 200;

  /** 台账淘汰（超上限时丢最老的一条）。 */
  const trimModelFacts = (): void => {
    while (taskModelFacts.size > MAX_TASK_MODEL_FACTS) {
      const oldest = taskModelFacts.keys().next();
      if (oldest.done) break;
      taskModelFacts.delete(oldest.value);
    }
  };

  /**
   * 该任务承接角色的**名义模型**（请求的那个）—— 读不到 ⇒ null（**不编**）。
   *
   * why 从角色档案取而不是从 spawn 入参取：入参在续段 / steer 路径上未必带 model，
   *   档案才是「这条任务请求的是哪个模型」的**单一事实源**。
   */
  const nominalModelOfTask = (taskId: string): string | null => {
    const task = coreTaskById(taskId);
    if (!task) return null;
    const character = characterById(task.characterId);
    return character?.model ?? null;
  };

  /** 模型切换事件的人话摘要（会话埋点 / 日志共用**同一份**文案）。 */
  const modelSwitchNote = (event: ModelSwitchEvent): string => {
    const source = MODEL_SWITCH_SOURCE_LABELS[event.source];
    const nominal = event.nominalModel ?? '未记录';
    const actual = event.actualModel ?? '未回报';
    const detail = event.detail !== undefined ? `；${event.detail}` : '';
    return `来源 ${source}；名义模型 ${nominal}；实跑模型 ${actual}${detail}`;
  };

  /**
   * 记一条模型切换事件（**必达**的落点）：并进台账 + 进既有会话事件面 + 随快照落库。
   *
   * why 会话面与台账**都要**：会话面是「这件事发生在哪条任务上」的人话流水，
   *   台账是「当前名义 / 实跑读数」的单一事实源（面板从这儿读）。
   */
  const recordModelSwitch = (taskId: string, event: ModelSwitchEvent): void => {
    const merged = mergeModelFact(taskModelFacts.get(taskId) ?? null, event);
    taskModelFacts.set(taskId, merged);
    trimModelFacts();
    const note = modelSwitchNote(event);
    // 既有会话事件面（**不可静默**）：一条 step 埋点说清「名义 → 实跑」。
    recorder.step(taskId, '模型切换', note);
    logger(`[task-service] 模型切换（任务=${taskId}）：${note}`);
    persistModelFact(taskId);
  };

  /**
   * 只更新「实跑模型」这一格（回执到了但**没构成切换**时）——
   *   台账的实跑格子要能被回执**独立**填上，不能因为「没切换」就永远空着。
   */
  const noteModelActual = (taskId: string, actualModel: string, nominalModel: string | null): void => {
    const merged = noteActualModel(taskModelFacts.get(taskId) ?? null, {
      taskId,
      at: Date.now(),
      actualModel,
      nominalModel,
    });
    taskModelFacts.set(taskId, merged);
    trimModelFacts();
    persistModelFact(taskId);
  };

  /**
   * 把当前模型事实随任务快照落库（走既有 `persistTask` 通道 —— **不另开一条写路径**：
   *   两处写 = 两份真相）。
   */
  const persistModelFact = (taskId: string): void => {
    const current = coreTaskById(taskId);
    if (!current) return;
    persist(taskEventToRecord(current));
  };

  /**
   * 模型事实读口（按任务 id）—— 该任务**当前**的模型事实；没记过 ⇒ null（如实说「没有」）。
   */
  const modelFact = (taskId: string): TaskModelFact | null => taskModelFacts.get(taskId) ?? null;

  /**
   * 面板读数投影读口 —— 面板显示「名义 / 实跑 / 有没有换过」的**唯一口径**。
   *
   * why 投影在 core（纯函数）：面板（兄弟仓）与服务端用的是**同一份**判定与文案 ——
   *   面板自己拼字段就会出现「两个面板各说各话」（codex#69875 的现场）。
   */
  const modelFactView = (taskId: string): TaskModelFactView | null => {
    const fact = taskModelFacts.get(taskId);
    return fact === undefined ? null : projectModelFact(fact);
  };

  /**
   * 任务在状态里的产出摘要（成功收尾时给 completed 事件用）。
   * why 从状态里取而不是从 record.output 取：record.output 在成功路径上是**全文**
   *   （落库口径），事件载荷要的是摘要（core 侧按 MAX_SESSION_TASK_SUMMARY_LEN 收口）。
   */
  const stateTaskSummary = (taskId: string): string | null => {
    const tasks = deps.getState().tasks;
    if (!tasks) return null;
    const found = tasks.find((task) => task.id === taskId);
    return found ? found.output : null;
  };

  /**
   * 会话域记账（@since v3.43，task_093 / v3.2a S3；v3.46 / task_105 改为**全量事件化**）——
   *   任务收尾时给 task_run 会话记上终态事件（completed / failed）并收尾会话。
   * why 终态收在这里而不是执行路径里：服务内**所有**终态路径（守门拦截 / transport 报错 /
   *   防御性收尾 / 外部直发的 task.failed）都恰好流经 settle 一次 —— 在这里收，不会漏也不会重。
   * 成功时的摘要在**状态**里（core/task 的 summarizeTaskOutput 已把全文压成摘要），
   * 失败时的摘要是失败原因（事件里的 task.output）—— 都不搬全文（全文仍在 character_tasks 表）。
   */
  /**
   * 崩溃改判标注的**换乘表**（@since task_1797268131392_88）。
   *
   * why 需要它：验尸在 `failTaskWithRescue` 里跑（结算之前），而 `task.failed` 事件里
   *   只有任务本身 —— 标注得从「谁在结算」传到「谁在处理终态事件」。
   * why 用一次性换乘而不是写进任务状态：`manager.failTask` 的广播是**同步**的，
   *   处理器取走即删（try/finally 双保险），不形成第二份任务真相、不落库、不跨任务残留。
   */
  const failureReviewReasons = new Map<string, CliCrashButGatesGreen>();

  /**
   * **交付状态换乘表**（@since task_1797854573942_16）：失败任务这次留下了什么交付物。
   *
   * what：零交付（零改动零快照）/ 快照已成形 / 判不了 —— 编组相位的**交付状态维**判据的输入。
   * why 需要换乘表：结算（`settleTaskWorkspace`）在 `failTaskWithRescue` 里跑，
   *   而编组分流在 `task.failed` 事件处理器里跑 —— 两处之间只能靠任务 id 传递事实
   *   （与 `failureReviewReasons` 同一款换乘表纪律：一次性、取走即删、不落库、不跨任务残留）。
   * why 不会无限增长：写入与取出都在**同一次失败收尾**里（取出即删），
   *   且表按任务 id 唯一 ⇒ 同一任务重复失败只会覆盖同一个键。
   */
  const failedDeliveryStates = new Map<string, FailedDeliveryFacts>();

  /**
   * 零改动交付判定（@since task_1797950282510_19 · R2 补齐）。
   *
   * what：工作区零改动 **且** 所有已声明 extra_rw 仓的差量腿（known=true 且
   *   attributable=true 的仓）也零改动，才算整单零改动 —— G2 的 `changes` 只看
   *   任务工作区，worker 在附加仓里的提交面（committedPaths）与脏污面（dirtyPaths）
   *   在旧判定 `changes.length === 0` 里失明，合法素材任务被误判 zero_change。
   *
   * 红线不放宽：known=false（现场判不出 / 提交面 git diff 失败）与 attributable=false
   *   （派单时没采到基线）的仓**只留痕、不参与判定** —— 判定不了 ≠ 用它把 zero_change
   *   救回来（口径与 core 的 dispatch/extra-repo-audit 一致：判不了不说零也不说改动）。
   *
   * 合同外未跟踪文件只算交接留痕，不算合同内交付物（mission_1798808397476_1）：旧式 G2
   *   审计会把它们同时留在 changes 与 observed_untracked；内容判空必须排除后者，
   *   否则一份合同外报告就能把 head=base 的空实现救成 completed。
   *
   * why 抽 helper：三处消费点（completed 零改动门 / 交付复核的内容级判空 / 验尸的
   *   内容级判空）必须同一把尺，各写一份必然漂移。
   *
   * @since task_1798358468023_17（事故 task_1798357579116_14）：**内容级判空看豁免剔除前
   *   原始清单**（`preExemptionChanges`，缺省退回 `changes`）。事故：派单合同把唯一交付
   *   路径（战报 reports/weak-model/<任务号>.md）误登记进 sideEffectExemptPaths ⇒ G2 枚举点
   *   把它从 changes 剔除 ⇒ changes=[] ⇒ 本判定见空判零 ⇒ 任务 failed/zero_change、编组延后；
   *   而同一次审计的 workspace.diff（13808 字节）完整含战报 diff —— 审计工件自相矛盾。
   *   豁免的本意是「工具副产物不算交付」，它只应作用于写范围审计 / 体积守卫 / 类型耦合扫
   *   （那些继续吃剔除后 changes，口径逐字不变）；「有没有内容」不能被豁免吞掉。
   *   红线不放宽：本判定只会因原始清单非空而**更不判零**（判空口径变严），永不因它把
   *   真零交付救成有内容 —— 未登记豁免 / 零命中的审计没有这个键，判定逐字不变。
   */
  const deliveryZeroChange = (audit: TaskWorkspaceDeliveryReview['audit']): boolean => {
    // 豁免剔除前原始清单优先（确有豁免命中时才有键），否则看剔除后清单；
    // 无论哪份清单，合同外未跟踪文件都只是交接留痕，不得冒充合同内交付。
    const outOfScopeUntracked = new Set(audit.observed_untracked ?? []);
    const contentChanges = (audit.preExemptionChanges ?? audit.changes)
      .filter((file) => !outOfScopeUntracked.has(file));
    if (contentChanges.length > 0) return false;
    const extraRw = audit.extraRwChanges;
    if (extraRw === undefined) return true;
    return extraRw.every((change) =>
      change.known !== true
      || change.attributable !== true
      || (change.committedPaths.length === 0 && change.dirtyPaths.length === 0));
  };

  const recordTaskSession = (record: TaskPersistRecord): void => {
    const completed = record.status === 'completed';
    recorder.finish({
      taskId: record.id,
      characterId: record.characterId,
      prompt: record.prompt,
      outcome: completed ? 'completed' : 'failed',
      // 托管工作区会在 completeTask 之前保存现场，此时状态摘要尚未写入；用终态记录全文兑底，
      // 避免 session.log 的 completed 事件带空摘要。
      summary: completed ? (stateTaskSummary(record.id) || record.output) : record.output,
    });
  };

  /**
   * 验尸门禁（@since task_279）：失败收尾时，对**现场保存提交**再跑一遍与 G2 同一份门禁。
   *
   * why 只认 nonzero_exit / cli_error：这两种失败最可能是"代码写完了但收尾炸了"——
   *   现场保存提交里可能就有可交付的实现，值得再验一次；其它失败码（取消 / 超时 / 限流）
   *   的现场多半是半成品，跑了也只是噪声。
   * why 要求现场保存提交非空（settlement.headCommit !== lease.baseCommit）：没有提交可验 ⇒ 不跑。
   * why 是旁路：验尸抛错**不许改写原失败原因** —— 只记一行日志，output 原样返回。
   *
   * @since task_1797268131392_88：返回体多带一个**受信改判标注**（`cli_crash_but_gates_green`）。
   *   标注判据完全交给引擎（`cliCrashReviewReason`）：崩溃类 + 验尸真门禁绿 + 交付非空，
   *   三条同时成立才有标注。**验尸本身仍不改任务终态** —— 任务照样 failed，
   *   标注只是把「这次失败可能是收尾崩溃、货是真的」这件事带给上层，由上层决定编组落哪个相位。
   *   绿验尸的交付同时进既有血统证据台账（`recordDeliveryEvidence`）—— 不另建交付清单。
   */
  const appendPostMortemNotice = async (
    task: CharacterTask,
    lease: TaskWorkspaceLease,
    settlement: TaskWorkspaceSettlement | null,
    transportCode: TransportErrorCode | undefined,
    output: string,
  ): Promise<{
    readonly output: string;
    readonly failureReviewReason: CliCrashButGatesGreen | null;
    /** 复核判红的分类码（null = 没判红 / 没跑过复核）—— 交付状态维的输入之一。 */
    readonly gateFailureCode: string | null;
    /** 内容级判空（null = 判不了）—— 交付状态维的输入之一。 */
    readonly hasContent: boolean | null;
  }> => {
    const unchanged = {
      output,
      failureReviewReason: null,
      gateFailureCode: null,
      hasContent: null,
    } as const;
    if (transportCode !== 'nonzero_exit' && transportCode !== 'cli_error') return unchanged;
    if (!settlement || settlement.error) return unchanged;
    if (settlement.headCommit === lease.baseCommit) return unchanged;
    if (!lease.postMortem) return unchanged;
    try {
      const review = await lease.postMortem();
      const audit = review?.audit;
      if (!audit) return unchanged;
      const failureReviewReason = cliCrashReviewReason(transportCode, audit);
      if (failureReviewReason) recordDeliveryEvidence(task, review, settlement);
      const suffix = audit.failureCode ? `（${audit.failureCode}）` : '';
      const reviewNotice = failureReviewReason
        ? `；${CLI_CRASH_BUT_GATES_GREEN}，编组待父会话复核`
        : '';
      return {
        output: appendTaskArtifactNotice(
          output,
          `验尸门禁（对现场保存提交 ${audit.headCommit.slice(0, 8)}）：${audit.status}${suffix}` +
            `${reviewNotice}；见 ${audit.auditPath}`,
        ),
        failureReviewReason,
        // 交付状态维的两项复核事实（@since task_1797854573942_16）：验尸判红 ⇒ 这份交付
        //   被门禁否决（连坐语义逐字不变）；改动清单为空 ⇒ 交付**没有内容**（零交付档）。
        gateFailureCode: audit.failureCode ?? null,
        // 内容级判空走统一判定（@since task_1797950282510_19）：extra_rw 差量腿计入，
        //   附加仓里的改动也算「有内容」（判定不了的那半边不参与，红线不放宽）。
        hasContent: !deliveryZeroChange(audit),
      };
    } catch (error) {
      logger(`[task-service] 验尸门禁抛错（${task.id}）：${describe(error)}`);
      return unchanged;
    }
  };

  const turnEndedWithoutDeliveryReason = (
    review: TaskWorkspaceDeliveryReview,
    settlement: TaskWorkspaceSettlement,
  ): string | null => {
    const audit = review.audit;
    if (audit.status !== 'failed' || audit.failureCode !== 'verification_failed') return null;
    // settle 只在有暂存改动时新建自动 WIP；G2 时的 HEAD 仍是基线才证明此前没有 worker 提交。
    if (audit.headCommit !== audit.baseCommit || settlement.headCommit === audit.headCommit) return null;
    if (audit.changes.some((file) => file === 'reports' || file.startsWith('reports/'))) return null;
    return `${TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX}：worker 无提交无报告，CLI 正常回执；` +
      `headCommit=wipCommit=${settlement.headCommit}，交付审计为 verification_failed`;
  };

  /**
   * 父会话撤单的**停止原因**（@since task_1798237110467_6 · mission_1798089710171_23）。
   *
   * 判据单源：@stratix-rts/task-engine 的 isParentSessionCancelReason（停止原因带「父会话撤单：」
   *   前缀 ⇒ 这次收尾是父会话撤单，不是「跑砸了」）。
   * why 读**停止受理记录**而不是另判相位：「谁要求这次收尾」这个事实只有受理记录知道
   *   （停止端口的签名是既有契约 ⇒ 判据用前缀表达，见 @stratix-rts/task-engine 的 task-cancel.ts
   *   文件头「前缀即判据」纪律）。
   *
   * @returns 撤单原因原文；null = 不是父会话撤单（服务关停 / 超时收尸 / 普通停止 ⇒ 既有口径
   *   逐字不变：落 failed）。
   */
  const parentCancelReasonOf = (taskId: string): string | null => {
    const stop = stopRequestOf(taskId);
    if (!stop) return null;
    return isParentSessionCancelReason(stop.reason) ? stop.reason : null;
  };

  /**
   * transport 失败收尾：先保存现场，再沿原有 failTask → task.failed 唯一相位路径落地。
   *
   * why 先 recordTaskSession：session.log 必须包含这条任务的 failed 终态事件；recorder 的
   * 终态幂等保证随后 settle 不会记第二遍。只有真正派发了 cwd 的执行路径会进这里，
   * 所以守门拦截 / completed 不会意外产生现场。
   *
   * @since task_268：限流失败额外留一份**结构化**证据（分类 / 等待 / 上游原文）到会话 ——
   *   failed 事件的 reason 里已有「上游原文：」一行（人话），
   *   结构化的一份留给机器读（事后分普通限流 vs 配额耗尽）。
   *
   * @since task_279：transportCode 传入时，收尾后**可选**对现场保存提交再跑一遍验尸门禁
   *   （旁路：只多一行说明，不改写原失败原因，也不改任务终态）。
   */
  const failTaskWithRescue = async (
    task: CharacterTask,
    reason: string,
    cwd: string | undefined,
    workspaceLease: TaskWorkspaceLease | null = null,
    rateLimit?: RateLimitFailureEvidence,
    transportCode?: TransportErrorCode,
    deliveryReview?: TaskWorkspaceDeliveryReview,
  ): Promise<void> => {
    // —— 父会话撤单（@since task_1798237110467_6 · mission_1798089710171_23）——
    //   这次收尾是「父会话不要了」，不是「这单做砸了」⇒ 落 cancelled（既有终态）⇒
    //   编组**不连坐**（编组保持原相位，可原地重派）。
    //   why 在这里分岔（而不是各条失败路径各自判）：失败收尾链是「进程被杀 ⇒ 收尾」的
    //   **唯一**汇聚点 —— 在这里判一次，running / awaiting_approval / 续段 / 审批各条路
    //   一律同口径（判据仍只有一份：@stratix-rts/task-engine 的 isParentSessionCancelReason）。
    //   why 失败专用 machinery（验尸 / 交付事实 / 失败标注）不跑：那些是给「这单做砸了」
    //    做裁定的，撤单没有交付物要裁定，也不该触发 failed 连坐。
    const parentCancel = parentCancelReasonOf(task.id);
    if (parentCancel !== null) {
      await settleParentCancelledTask(task, parentCancel, cwd, workspaceLease);
      return;
    }
    // 限流留证（@since task_268）：结构化快照进会话（JSON 一行，可被机器读）。
    // @since task_1797157995870_15：标签取 core/session 的常量 —— core 据此给这一类
    //   **更长的有界上限**（MAX_SESSION_EVIDENCE_DETAIL_LEN）：此前 200 的口径会把 JSON
    //   拦腰截断（真机事故：detail 恰好 200 字符，evidence 整段丢失）。
    if (rateLimit) recorder.step(task.id, SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL, JSON.stringify(rateLimit));
    let output = reason;
    // @since task_1797268131392_88：崩溃改判标注（cli_crash_but_gates_green）。
    //   验尸在**结算之前**跑（见 appendPostMortemNotice），判据齐备与否都在这里定；
    //   标注只在「崩溃类 + 真门禁绿 + 交付非空」三条同时成立时才有值，否则恒 null。
    let failureReviewReason: CliCrashButGatesGreen | null = null;
    // 交付状态维的两项复核事实（@since task_1797854573942_16）：门禁判红码 + 内容级判空。
    //   null = 判不了（复核没跑过）—— 判不了 ≠ 判没了，判据落回既有口径。
    let deliveryGateFailureCode: string | null = null;
    let deliveryHasContent: boolean | null = null;
    if (workspaceLease) {
      const settled = await settleTaskWorkspace(task, workspaceLease, 'failed', reason);
      output = settled.output;
      // 交付状态（@since task_1797854573942_16）：这次失败留下了什么 ——
      //   结算落下的 head 提交 vs 登记基点：相等 ⇒ 零交付；不等 ⇒ 快照已成形。
      //   判据单源（core 侧 failed-delivery-disposition.ts）；本模块只取事实、只换乘一次。
      const deliveryState = failedDeliveryState({
        headCommit: settled.settlement?.headCommit ?? null,
        baseCommit: workspaceLease.baseCommit,
      });
      const deliveryHeadCommit = settled.settlement?.headCommit ?? null;
      if (deliveryReview && settled.settlement) {
        // 交付证据补记（@since task_1797829722931_18）：failed 也照记 —— 收割收尾要靠
        //   交付台账里的证据判「已并回基线血统」；此前只有崩溃改判档（验尸内）补记，
        //   常规 failed 的交付证据白白丢掉，收割判据就永远没有输入。
        //   幂等（同任务覆盖）、headCommit 为空不记（recordDeliveryEvidence 自带口径）。
        recordDeliveryEvidence(task, deliveryReview, settled.settlement);
        const earlyTurnReason = turnEndedWithoutDeliveryReason(deliveryReview, settled.settlement);
        if (earlyTurnReason) output = `${earlyTurnReason}\n${settled.output}`;
        // 交付复核（completed 路径那道门禁）已经跑过 ⇒ 它的判红结论与内容判空同样是事实。
        deliveryGateFailureCode = deliveryReview.audit.failureCode ?? null;
        // 内容级判空走统一判定（@since task_1797950282510_19）：同 appendPostMortemNotice 处。
        deliveryHasContent = !deliveryZeroChange(deliveryReview.audit);
      }
      const postMortem = await appendPostMortemNotice(
        task, workspaceLease, settled.settlement, transportCode, output,
      );
      output = postMortem.output;
      failureReviewReason = postMortem.failureReviewReason;
      // 验尸的事实（判红码 / 内容判空）比交付复核更晚拿到 ⇒ 以验尸为准（同一份事实，取最新的）。
      if (postMortem.gateFailureCode !== null) deliveryGateFailureCode = postMortem.gateFailureCode;
      if (postMortem.hasContent !== null) deliveryHasContent = postMortem.hasContent;
      // 换乘表纪律（同 failureReviewReasons）：一次性，取走即删、不落库、不跨任务残留。
      failedDeliveryStates.set(task.id, {
        state: deliveryState,
        headCommit: deliveryHeadCommit,
        gateFailureCode: deliveryGateFailureCode,
        hasContent: deliveryHasContent,
      });
    } else if (deps.rescueTaskArtifacts && cwd) {
      try {
        recordTaskSession({
          ...taskEventToRecord(task),
          status: 'failed',
          output: reason,
        });
        const rescued = await deps.rescueTaskArtifacts({
          taskId: task.id,
          cwd,
          sessionLog: recorder.sessionLog(task.id),
        });
        if (rescued) {
          output = appendTaskArtifactNotice(output, taskArtifactRescueNotice(cwd, rescued));
        }
      } catch (error) {
        // 保存现场是旁路：注入件即便违约抛错，也只能记日志，原失败原因一字不改。
        logger(`[task-service] 工作区现场保存抛错（${task.id}）：${describe(error)}`);
      }
    }
    // 标注只在 `manager.failTask` 的**同步广播**里换乘：task.failed 处理器取走即删，
    //   不形成第二份任务状态，也不落成新的任务相位（任务仍是 failed）。
    if (failureReviewReason) failureReviewReasons.set(task.id, failureReviewReason);
    try {
      manager.failTask(task.id, output);
    } finally {
      failureReviewReasons.delete(task.id);
    }
    // 终态转换处的回收触发（failed）：验尸窗口内不抢删现场 —— 本次失败该验尸时标出来，
    // 由回收端口裁决「等验尸信息入库 / R2 决策落地后再删」。
    triggerWorkspaceReclaim(task, 'failed', {
      postMortemRequired: transportCode === 'nonzero_exit' || transportCode === 'cli_error',
    });
  };

  /** 托管工作区在任务相位收尾前落 commit/diff/log，确保终态回调发生时现场已完整。 */
  const settleTaskWorkspace = async (
    task: CharacterTask,
    lease: TaskWorkspaceLease,
    outcome: 'completed' | 'failed',
    output: string
  ): Promise<{ output: string; settlement: TaskWorkspaceSettlement | null }> => {
    recordTaskSession({ ...taskEventToRecord(task), status: outcome, output });
    try {
      const result = await lease.settle({
        outcome,
        sessionLog: recorder.sessionLog(task.id),
        ...(task.workspace?.delivery ? { allowedPaths: task.workspace.delivery.allowedPaths } : {}),
      });
      const notice = taskWorkspaceSettlementNotice(lease, result);
      logger(`[task-service] ${notice}`);
      return { output: appendTaskArtifactNotice(output, notice), settlement: result };
    } catch (error) {
      const notice = `任务工作区 ${lease.branch} 收尾失败：${describe(error)}；请检查登记处并保留现场`;
      logger(`[task-service] ${notice}`);
      return { output: appendTaskArtifactNotice(output, notice), settlement: null };
    }
  };

  /**
   * 父会话撤单的**编组检查点**（@since task_1798237110467_6 · mission_1798089710171_23）。
   *
   * why 要留痕：编组**不连坐**这件事若只存在于任务自己的 output 里，编组履历上就看不出
   *   「这一单为什么没回话」—— 父会话下一步要么重派、要么放弃，都需要这条事实。
   * why 不进取消审计链：那个 builder 是**编组被取消**的审计链（三个既有入口 task-failed /
   *   mission-cancel / mission-halt，语义一字不动）；父会话撤单**不取消编组** ⇒ 不是那一链的一环。
   * why 缺 port 就静默：编组窄口是**可选**注入（缺省 = 宿主没接这条写面）⇒ 撤单本身照常落，
   *   只是少一条留痕（不假装记上了）。
   */
  const checkpointParentCancel = (task: CharacterTask, reason: string): void => {
    const missionId = task.missionId;
    if (!missionId) return;
    deps.missionReassign?.checkpointMission(
      missionId,
      missionParentCancelNote({ taskId: task.id, reason }),
    );
  };

  /**
   * 交付点验信号（@since task_1798251146645_4）的发射器：把缺失清单写成编组检查点 +
   *   一条日志。只留痕不改判定 —— 这条信号是给「交付完整性对不上合同」的场景留**点验
   *   线索**的（既有事故：worker 只交付了合同里的一类文件却照样 completed 过审，缺失
   *   无人知晓），消费（重派 / 拒收 / 提示）另立单。
   *
   * why 检查点而不是新键位：编组检查点是现成的 append-only 审计位（终态拒写、容量上限、
   *   note 有界纪律都已在 core 侧），不另立存储形状；note 有界照失败检查点同款
   *   （{@link MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS} = 300 码点，超限 `…` 截断）。
   */
  const emitDeliverableCheckpointSignal = (task: CharacterTask, lease: TaskWorkspaceLease): void => {
    const missionId = task.missionId;
    if (!missionId) return; // 无编组 ⇒ 无处留信号（pull 单天然零信号）
    const report = inspectDeliverableCheckpoints(
      deps.getState().missions?.find((mission) => mission.id === missionId)?.brief?.deliverables,
      lease.cwd,
      deps.deliverableExistenceProbe,
    );
    if (!report) return; // 无可识别交付物 / 探测不了 / 全部在位 ⇒ 零信号零开销
    const missingText = report.missing.join('、');
    const fullNote = `交付点验（${task.id}）：缺 ${report.missing.length}/${report.declared.length} 项交付物：${missingText}`;
    const codePoints = Array.from(fullNote);
    const note = codePoints.length <= MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS
      ? fullNote
      : `${codePoints.slice(0, MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS - 1).join('')}…`;
    deps.missionReassign?.checkpointMission(missionId, note);
    logger(
      `[task-service] 交付点验信号（${task.id}）：声明 ${report.declared.length} 项，` +
        `工作树缺失 ${report.missing.length} 项：${missingText}`,
    );
  };

  /**
   * 父会话撤单的收尾（@since task_1798237110467_6 · mission_1798089710171_23）：
   *   落 **cancelled**（既有终态，不新增第七态）+ 撤单原因进任务 output（审计可见）
   *   + 编组检查点留痕 ⇒ **编组不连坐**（编组保持原相位，可对同一条编组任务原地重派）。
   *
   * why 现场先保存、终态后落：租约的收尾（现场保存提交）与终态迁移有先后 —— 终态事件
   *   到达时订阅者（回收口）看到的状态必须已经是「现场已保存」的，否则回收会抢在保存之前
   *   删掉现场（既有收尾链的次序铁律，与失败收尾同款）。
   * why 租约账按 failed 记：租约 settle 的 outcome 词表只有 completed / failed（既有类型），
   *   执行被中止 ⇒ 工作区按 failed 记账；**任务终态**由下面的 cancelled 迁移落（既有终态）。
   * why 不跑失败专用 machinery：验尸 / 交付事实 / 失败标注都是给「这单做砸了」做裁定的，
   *   撤单没有交付物要裁定，也不该触发 failed 连坐（连坐判据在 @stratix-rts/task-engine 的
   *   missionDispositionForTaskFailure：cancelled ⇒ hold 档）。
   */
  const settleParentCancelledTask = async (
    task: CharacterTask,
    reason: string,
    cwd: string | undefined,
    workspaceLease: TaskWorkspaceLease | null = null,
  ): Promise<void> => {
    // ① 现场保存（与失败收尾同一条路：worktree / diff / log 保留）。
    if (workspaceLease) {
      await settleTaskWorkspace(task, workspaceLease, 'failed', reason);
    } else if (deps.rescueTaskArtifacts && cwd) {
      try {
        recordTaskSession({
          ...taskEventToRecord(task),
          status: 'failed',
          output: reason,
        });
        const rescued = await deps.rescueTaskArtifacts({
          taskId: task.id,
          cwd,
          sessionLog: recorder.sessionLog(task.id),
        });
        if (rescued) {
          logger(
            `[task-service] 撤单任务现场保存：${task.id}（${taskArtifactRescueNotice(cwd, rescued)}）`,
          );
        }
      } catch (error) {
        // 保存现场是旁路：注入件即便违约抛错，也只能记日志，撤单照常落。
        logger(`[task-service] 撤单任务现场保存抛错（${task.id}）：${describe(error)}`);
      }
    }
    // ② 终态迁移：cancelled（既有终态）—— 撤单原因进任务 output（判据与文案在
    //    @stratix-rts/task-engine 的 task-cancel.ts，本模块只喂事实）。
    const outcome = manager.cancelTaskInFlight(task.id, reason);
    if (!outcome.ok) {
      logger(
        `[task-service] 父会话撤单未落地（${task.id}/${outcome.code}/相位=${outcome.status ?? '-'}）`,
      );
      return;
    }
    // ③ 编组检查点：编组保持原相位（不连坐）这件事要留痕。
    checkpointParentCancel(task, reason);
  };

  const settleCompletedTaskWorkspace = async (
    task: CharacterTask,
    lease: TaskWorkspaceLease,
    output: string,
    cwd: string | undefined,
  ): Promise<string | null> => {
    let review;
    try {
      review = await lease.reviewDelivery();
    } catch (error) {
      await failTaskWithRescue(task, `交付证据不完整：${describe(error)}`, cwd, lease);
      return null;
    }
    if (review?.status === 'failed') {
      // 基线漂移已排除（@since task_1797688376238_38）：并基线复跑仍红 ⇒ 维持 failed，
      //   但失败原因要**能区分**这一类 —— 「不是基线漂移的锅」与「就是基线漂移的锅」
      //   派生的返修方向完全不同（前者查本单改动，后者查并基线）。
      //   前缀「交付验证失败：」仍在串首 ⇒ 失败分类码仍是 verification_failed（词表不动）。
      const staleNote = baseStaleNotice(review.audit.baseStale);
      const failureText = taskDeliveryFailureTextWithHints(review);
      await failTaskWithRescue(
        task,
        staleNote ? `${failureText}；${staleNote}` : failureText,
        cwd,
        lease,
        undefined,
        undefined,
        review,
      );
      return null;
    }
    if (review && task.workspace?.delivery?.allowEmptyDelivery !== true && deliveryZeroChange(review.audit)) {
      // 区分句（@since task_1797950282510_19）：到这里必然整单零改动 —— 纯工作区零改动与
      //   「附加仓差量现场判不出（known/attributable 为假），只留痕不参与判定」两种情形
      //   对返修的含义不同（后者审计里有 extraRwChanges 条目却没救成判定），文案里点名条数
      //   —— 父会话复核与返修都能一眼看见「判不了的那半边」。前缀到「审计：<路径>」逐字不变。
      const unjudgeableExtraRwCount = review.audit.extraRwChanges
        ?.filter((change) => change.known !== true || change.attributable !== true).length ?? 0;
      // 零运行事件终局的证据（@since task_1798051043267_16 · R2）—— 执行环记账的那一份（没有就是 undefined）。
      const zeroEventCause = zeroEventTerminalEvidence.get(task.id);
      await failTaskWithRescue(
        task,
        '零改动交付：相对基线没有非空合并 diff' +
          // —— 死因透传（@since task_1798051043267_16 · R2）——
          //   零 diff 只是**症状**；真死因是「CLI 一条运行事件都没产出就终局了」。
          //   有证据 ⇒ 把根因点名（退出码 / stderr / 被吞的解析异常 / 存活时长 / cwd），
          //   免得父会话只拿到 zero_change 泛码、还得回头猜（真机事故 2026-12-24 01:32-01:46 三案）。
          //   无证据 ⇒ 逐字保持既有文案（正常零交付单口径不变 ⇒ 既有门禁语义零改动）。
          (zeroEventCause === undefined
            ? ''
            : `；根因：${zeroEventTerminalCauseText(zeroEventCause)}`) +
          '；未声明 allowEmptyDelivery=true 时零交付一律失败，' +
          `请补交交付物或显式允许空交付后重派；审计：${review.auditPath}` +
          (unjudgeableExtraRwCount > 0
            ? `；另有 ${unjudgeableExtraRwCount} 条附加可写仓差量现场判不了（known/attributable 为假），只留痕不参与判定（见审计 extraRwChanges）`
            : ''),
        cwd,
        lease,
      );
      return null;
    }
    // 编组战报门禁（@since task_1798366969699_57 · 交付门禁治本）：编组合同 deliverables
    //   声明了本任务的战报（reports/weak-model/ 前缀 + task_<本任务id>.md 形态，占位 <id>
    //   或已实例化都算）⇒ G2 交付审计的改动清单里必须有它；缺失（含「写在声明路径之外」
    //   —— 改动里有 reports/ 下别的 .md 不救，判定只认声明路径）⇒ 拦 complete：收尾与
    //   complete 相位一个字不落，按串首前缀「缺战报：」落 failed ⇒ 分类码
    //   `mission_report_missing` ⇒ 编组 hold 档（不连坐 cancelled，补交战报后可重派）。
    // 插入点纪律：零改动门**之后**（零改动交付 / 纯报告单各归各门，不越界改判）、
    //   settleTaskWorkspace **之前**（拦截时收尾不跑，此刻 G2 审计改动清单在手）。
    // 判定本体在引擎包（missingDeclaredMissionReport 纯函数）：无编组 / 无复核审计 /
    //   brief 无 deliverables / 声明里没有本任务的战报 ⇒ 返回 null ⇒ 本处一行不多跑
    //   （「在位即零改动」：声明不在位时既有行为逐字不变）。改动清单取豁免剔除前原始
    //   清单优先（与 deliveryZeroChange 同一把尺：合同把战报误登记进 sideEffectExemptPaths
    //   时，枚举点会把它剔出 `changes`，判「写没写」不能被豁免吞掉）。
    if (task.missionId && review) {
      const reportMissing = missingDeclaredMissionReport({
        taskId: task.id,
        declaredWritePaths: splitDeliverablePaths(
          deps.getState().missions?.find((mission) => mission.id === task.missionId)?.brief?.deliverables,
        ).writePaths,
        changes: review.audit.preExemptionChanges ?? review.audit.changes,
      });
      if (reportMissing !== null) {
        await failTaskWithRescue(
          task,
          `${MISSION_REPORT_MISSING_FAILURE_PREFIX}：编组合同声明了战报（${reportMissing}），`
            + `但交付改动里没有它 —— 请把战报写到声明路径后补交重派；`
            + `审计：${review.auditPath}`,
          cwd,
          lease,
        );
        return null;
      }
    }
    // 交付血统证据（mission_1797133068050_9）：记下这次的 commit + 改动清单 ——
    //   关单那一刻守门据此判「在不在 master 血统上」（台账按编组任务维度记）。
    //   @since task_1797530939138_3：**收尾之后**再记，且以**收尾提交**（settle 落的 WIP commit）
    //   为交付头 —— 交付复核（reviewDelivery）跑在收尾**之前**，那时 worker 没在工作区里自行提交
    //   的话 HEAD 还是基点 ⇒ 记进去的 headCommit 恒等于基点（基点早已并回 master）⇒
    //   血统探针恒判「在 master 血统上」⇒ settle 路径静默放过、无血统检查点 ⇒
    //   重评 ② 血统门判 no-lineage-checkpoint ⇒ 编组滞留待复核、只能人工关单
    //   （真机事故：mission_1797528823832_9 / mission_1797528701889_5，2026-12-18 01:47 / 01:58：
    //   台账里的证据 headCommit = 基点 11c5aba4（已在 origin/master），真交付 commit 000f987a /
    //   d2fc305e 当时都还没并回 master ⇒ 判「在血统上」⇒ 静默）。
    // 基线漂移复核通过（@since task_1797688376238_38）：任务**不判 failed**，
    //   但分类码要**看得见** —— 记进任务回执（审计里另有一份证据），
    //   父会话复核时一眼知道这单是被「并基线复跑」救回来的，而不是「本来就没事」。
    const staleNotice = baseStaleNotice(review?.audit.baseStale);
    const settled = await settleTaskWorkspace(
      task,
      lease,
      'completed',
      staleNotice ? appendTaskArtifactNotice(output, staleNotice) : output,
    );
    recordDeliveryEvidence(task, review, settled.settlement);
    // 交付点验信号（@since task_1798251146645_4）：G2 已通过、收尾已落盘（工作树还活着）、
    //   血统证据已记 —— 这一拍编组尚未终态（completeTaskAndSettle 在调用方更后面），
    //   检查点不会拒写。只加信号不改判定：上面的 G2 门禁 / 零改动门 / 证据完整性门与
    //   下面调用方的关单时序一字未动；inspectDeliverableCheckpoints 无抛出路径、
    //   窄口缺省不接 ⇒ 判不了 ⇒ 不写信号（fail-open 不猜）。
    emitDeliverableCheckpointSignal(task, lease);
    if (review && (
      !settled.settlement || settled.settlement.error || !settled.settlement.artifactDirectory ||
      !review.auditPath || !review.audit.baseCommit || !review.audit.headCommit ||
      // 内置检查与耦合扫都会把非合同记录并进 verification：完整性比对只数合同命令自身。
      // 事故 task_1797118332506_1：G2 passed、3 合同命令全绿，4≠3 裸长度比对误杀 delivery_evidence_incomplete。
      review.audit.verification.filter((record) => {
        const kind = (record as { kind?: string }).kind;
        return kind === undefined || kind === 'contract';
      }).length !== review.audit.verificationCommands.length
    )) {
      manager.failTask(
        task.id,
        appendTaskArtifactNotice('交付证据不完整：commit/diff/log/审计未能完整保存', settled.output),
      );
      return null;
    }
    return settled.output;
  };

  /**
   * 记一条交付证据到血统台账（mission_1797133068050_9）。
   *
   * why 记在这里（交付复核通过、收尾之后）：这一拍拿得到**交付审计**（commit + 改动清单），
   *   而这正是关单守门要的证据；等关单时再找就找不到了（审计文件可能已被回收）。
   * 没有编组任务（普通任务）或没有交付审计 ⇒ 不记（没有可判的对象）。
   *
   * @since task_1797530939138_3：**交付头取收尾提交**（settle 落的 WIP commit），
   *   不是复核快照里的 headCommit ——
   *   复核跑在收尾之前，worker 没自行提交时那时的 HEAD 还是基点（已并回 master）
   *   ⇒ 血统门会对着基点判「在血统上」⇒ 越线交付被静默放过（真机事故 2026-12-18 01:47/01:58）。
   *   收尾失败（settlement.error）⇒ 退回复核快照的 headCommit（那时没有更准的头可用）。
   */
  const recordDeliveryEvidence = (
    task: CharacterTask,
    review: TaskWorkspaceDeliveryReview | null,
    settlement: TaskWorkspaceSettlement | null
  ): void => {
    const missionId = task.missionId;
    if (!missionId || !review) return;
    const settledHead = settlement && !settlement.error ? settlement.headCommit.trim() : '';
    const headCommit = (settledHead || review.audit.headCommit).trim();
    if (headCommit.length === 0) return;
    deliveryLineageLedger.record(missionId, {
      taskId: task.id,
      headCommit,
      changedFiles: [...review.audit.changes],
      allowEmptyDelivery: task.workspace?.delivery?.allowEmptyDelivery === true,
    });
    // 附加仓交付证据（@since task_1798317732446_1 · mission_38）：同一拍把审计里的 `extraRwChanges`
    //   搬进台账（基点 / 交付头 / 提交面 / known / attributable 原样带过，不变形不筛）——
    //   守门闭包据此问「附加仓 HEAD 相对登记基点有新 commit 的那些在不在该仓主链上」。
    //   审计里没有这个键（合同没声明附加仓）⇒ 记空集（没有要判的附加仓交付，守门按主仓判据原样走）。
    //
    // 再按合同声明的验收工作位发现 linked worktree 里的交付（mission_38 实证补洞）：审计只扫附加仓
    //   **主检出**的 HEAD，worker 在该仓 linked worktree 里提交时审计是失明的（0f9eac3 就是这么漏的）。
    //   发现失败 / 判不了 ⇒ 只少记一条（守门那一维按「没有要判的」走），绝不影响结算。
    const auditExtra = (review.audit.extraRwChanges ?? []).map((change) => extraRepoDeliveryOf(task.id, change));
    let discovered: readonly MissionExtraRepoDelivery[] = [];
    if (auditExtra.length > 0) {
      try {
        discovered = discoverContractDeclaredExtraRepoDeliveries({
          taskId: task.id,
          verificationCommands: task.workspace?.delivery?.verificationCommands ?? [],
          extraRwChanges: review.audit.extraRwChanges ?? [],
          runGit: runGitForLineage,
          logger,
        }).deliveries;
      } catch (error) {
        logger(`[task-service] 附加仓交付按合同工作位发现抛错（不影响结算）：${describe(error)}`);
      }
    }
    deliveryLineageLedger.recordExtraRepo(missionId, task.id, [...auditExtra, ...discovered]);
  };

  /**
   * 关联任务单的会话（mission_run，@since v3.43，task_093）—— 与 task_run 同一 LITE 口径：
   *   任务收尾带动任务单收尾，此刻建一条 mission_run 会话并收尾。
   * why 记在任务侧而不是任务单侧：任务单也可能不经任务直接收尾，那是另一条路径（不在本单口径内）；
   *   本单只覆盖"任务带单跑完"这条主路（missionId 非空时）。
   */
  const recordMissionSession = (record: TaskPersistRecord): void => {
    if (!deps.sessions || !record.missionId) return;
    const missionId = record.missionId;
    try {
      const session = deps.sessions.createSession({
        kind: 'mission_run',
        participants: [record.characterId],
        refId: missionId,
        title: `任务单：${missionId}`,
      });
      if (!session) return;
      deps.sessions.closeSession(
        session.id,
        missionCloseReason(record, deps.missionExists)
      );
    } catch (error) {
      logger(`[task-service] 任务单会话记账抛错（${missionId}）：${describe(error)}`);
    }
  };

  /**
   * 终态收尾副作用（task_039）：回流回调 + exp 事件。回调抛错只记日志（fire-and-forget）。
   * 只在状态机相位迁移成功时调（迁移没走动就不算终态，不发生副作用）。
   */
  const settle = (record: TaskPersistRecord, source: ExpSource): void => {
    // steer S1：终态快照已带着会话 id 落库 ⇒ 台账清掉，不积历史。
    taskSessionIds.delete(record.id);
    // 拉起会话台账同口径（@since task_1798483731413_34 · 双写者防损）：任务终态 ⇒
    //   本进程不会再有这一条的续跑，活写者台账随之清掉（有界；对齐上行既有口径）。
    taskLaunchSessionIds.delete(record.id);
    // steer S2：任务已终态 ⇒ 没被接手的追加指令作废（否则这条任务永远回 already-steering）。
    steerRequests.delete(record.id);
    // steer 投递结局（task_1797364262794_1）：任务终态 ⇒ 未被读走的结局按 null 结案
    // （读口竞争失败 = 无结局可报，如实 null —— 回执字段本来就允许可空）。
    dropSteerDeliveryOutcome(record.id);
    // 会话域记账（@since v3.43，task_093）：任务到终态 → task_run 会话；有带单则连带 mission_run。
    recordTaskSession(record);
    if (record.missionId) recordMissionSession(record);
    if (deps.onTaskSettled) {
      try {
        deps.onTaskSettled(record);
      } catch (error) {
        logger(`[task-service] 任务收尾回调抛错（${record.id}/${record.status}）：${describe(error)}`);
      }
    }
    if (record.missionId) {
      const missionId = record.missionId;
      // ── 编组处置分流（@since task_1797096446632_29）──
      // 判据只有一份：@stratix-rts/task-engine 的 missionDispositionForTaskFailure
      //   （分类码由 taskFailureCode 从失败输出的人话前缀推出）。
      // `hold` = 可重派失败（工作区创建失败 / 零改动交付 / **车道拉起失败** · spawn_failed
      //   @since task_1797691693486_44）⇒ **不**走 onMissionSettled
      //   （onMissionSettled 的 failed 分支由组合根追加失败检查点）⇒ 编组任务留在原相位。
      // `awaiting_review` = 受信崩溃标注已核对绿验尸与非空交付（@since task_1797268131392_88）
      //   ⇒ 任务**仍** failed，编组复用 onMissionSettled 的 settle 路径，标注写进检查点，
      //     等父会话复核裁决（不由系统替父会话拍板中止）。
      // `reassign` = 通道病档（失败分类码 idle_timeout，执行体判死零产出）——
      //   **相位落点：编组任务连坐 cancelled**（@since task_1798308183915_58 · mission_32 新口径：
      //   「角色任务 failed ⇒ 编组任务 cancelled」；此前这一档落 awaiting_review ⇒ 父会话收不了场，
      //   只能手工 cancel（真机实证 mission_11 / task_1798294802113_16））。
      //   写面：编组域窄口（cancelMission）—— task-service **自己**落这条相位迁移，
      //   不再把这次失败交给宿主（宿主那一侧按「通道病自动改道」判 ⇒ awaiting_review）。
      // 其余失败（worker 干砸了）⇒ mission_1796617843257_126：记检查点并保持 running。
      const failureCode = taskFailureCode({ status: record.status, output: record.output });
      // 编组处置判据（@since task_1797854573942_16）：**分类码维 + 交付状态维**合一的唯一一份
      //   （core 侧 failed-delivery-disposition.ts 的 missionDispositionForFailedTask）。
      //   交付状态维的输入是这次失败留下的**结算事实**（工作区 head 提交 vs 登记基点）——
      //   事实拿不到（老信封 / 没有托管工作区）⇒ 落回既有结论，一个字不变。
      const deliveryState = record.failedDelivery?.state ?? 'unknown';
      const disposition = missionDispositionForFailedTask({
        failureCode,
        failureReviewReason: record.failureReviewReason ?? null,
        deliveryState,
        deliveryGateFailureCode: record.failedDelivery?.gateFailureCode ?? null,
        deliveryHasContent: record.failedDelivery?.hasContent ?? null,
        // 工作区非空痕迹（@since task_1798409510735_1）：失联判死那一刻成果可能**还没提交**
        //   （真机：判死 05:46:34 / 提交 05:49:08）⇒ 只看提交级的 hold 档在那条路径上恒不可达。
        //   没有这条事实（既有调用方）⇒ null ⇒ 判据逐字不变。
        workspaceHasChanges: record.failedDelivery?.workspaceHasChanges ?? null,
      });
      // 崩溃改判档（既有）单独认出来：那一档的留痕文案与落点都在组合根（onMissionSettled），
      //   本单新增的「快照已成形」档走的是另一条路（端口直写相位 + 本单自己的留痕）。
      const crashMarkerDisposition = disposition === 'awaiting_review'
        && record.failureReviewReason === 'cli_crash_but_gates_green';
      const zeroChange = failureCode === ZERO_CHANGE_FAILURE_CODE;
      // 死因文案（@since task_1797879747092_6）：第四类要指名「上游限流」——
      //   文案与死因必须对上（审计链不许说假话）；其余码逐字不变。
      const causeText = failureCode === RATE_LIMITED_FAILURE_CODE
        ? `${failureCode}（上游限流）`
        : (failureCode ?? 'unknown');
      // 运营死因（@since mission_1797729295653_32）：失败分类码 ∈ 运营死因名单
      //   （spawn_failed 车道拉起失败 / output_budget_exceeded 输出预算耗尽 / timeout 墙钟截断
      //   / **rate_limited 上游限流**（第四类，@since task_1797879747092_6））
      //   ⇒ 归因在**车道 / 预算 / 时序 / 上游容量**，不在「这单做砸了」⇒ 编组**不连坐 cancelled**：
      //   没有别的在办挂载任务 ⇒ 相位回 pending（可再次 confirm 重派）；还有在跑的兄弟任务
      //   ⇒ 相位不动。
      // 判据与相位迁移都在 @stratix-rts/task-engine（单一真相源）；写面在 core 的 mission manager
      //   （编组账真相源）—— 本服务只编排：**不**走 onMissionSettled（那一路会把编组打成 cancelled）。
      let operationalNoticeText: string | null = null;
      // 快照已成形档（本单新增）的留痕文案（落待复核，不连坐 cancelled）。
      let snapshotNoticeText: string | null = null;
      /**
       * 本单新增两档（零交付回 pending / 交付可复核落待复核）的**兜底**：宿主没接直接写面
       * （`missionReassign`）或写面没落地时，交给**下游回报面**按**同一条判据**裁决 ——
       * 回报面拿到的是同一份判据（`record.failedDelivery` 透传）+ 完整的编组写面 ⇒ 结论一致，
       * 且它那一档**绝不连坐**（既有 abort 档才连坐）。
       *
       * why 不直接退成 hold 留痕：那样编组会停在原相位（running）—— 父会话看不到
       * 「这条该重派 / 该复核」的信号，白留一条墓碑式的死单。
       *
       * @returns 有没有把裁决交出去（交出去了就不必再补 hold 留痕）。
       */
      const fallbackToReportFace = (): boolean => {
        if (!deps.onMissionSettled) return false;
        try {
          deps.onMissionSettled(record);
          return true;
        } catch (error) {
          logger(`[task-service] mission 回报抛错（${record.id}/${missionId}）：${describe(error)}`);
          return false;
        }
      };
      if (disposition === 'defer_pending') {
        // 两档都落 pending，但**写面不同**（判据不同 ⇒ 留痕文案也不同）：
        //   运营死因（既有三类 + 第四类上游限流）→ deferMission；零交付（本单新增）→
        //   deferMissionForEmptyDelivery。名单取 src 侧扩展份（core 侧判据单源）。
        const operationalCause = isOperationalFailureCodeExtended(failureCode);
        const deferOutcome = operationalCause
          ? deps.missionReassign?.deferMission?.(missionId, record.id, { failureCode })
          : deps.missionReassign?.deferMissionForEmptyDelivery?.(missionId, record.id, { failureCode });
        const deferOutcomeKind = deferOutcome?.outcome ?? 'rejected';
        if (deferOutcomeKind === 'deferred') {
          operationalNoticeText = operationalCause
            ? `运营死因改道（${MISSION_DEFERRED_AUDIT_EVENT}）：任务因 ${causeText} 落 failed` +
              ' —— 关联 mission 回 pending（可再次确认重派）'
            : `零交付改道（${MISSION_DEFERRED_AUDIT_EVENT}）：任务因 ${failureCode ?? 'unknown'} 落 failed，` +
              '这次失败没留下任何交付物 —— 关联 mission 回 pending（可再次确认重派）';
          logger(
            `[task-service] ${operationalCause ? '运营死因' : '零交付'}改道（${MISSION_DEFERRED_AUDIT_EVENT}）：` +
              `任务 ${record.id} 因 ${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」回 pending（可再次确认重派）`
          );
        } else if (deferOutcomeKind === 'kept-running') {
          operationalNoticeText = operationalCause
            ? `运营死因未改道：任务因 ${causeText} 落 failed —— ` +
              '关联 mission 下还有在跑的挂载任务，相位不动（不连坐）'
            : `零交付未改道：任务因 ${failureCode ?? 'unknown'} 落 failed 且没留下任何交付物 —— ` +
              '关联 mission 下还有在跑的挂载任务，相位不动（不连坐）';
          logger(
            `[task-service] ${operationalCause ? '运营死因' : '零交付'}未改道：任务 ${record.id} 因 ` +
              `${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」下还有在跑的挂载任务，相位不动`
          );
        } else {
          // 改道没发生（宿主没接编组写面 / 编组不在 running）⇒ 交给**下游回报面**按同一条
          //   判据裁决（回报面拿的是同一份判据 + 完整的编组写面 ⇒ 结论一致，且它那一档
          //   **绝不连坐**）；下游也没有 ⇒ 退回 hold 档留痕（相位一个字不动，绝不烧掉）。
          if (!fallbackToReportFace()) {
            if (deps.onMissionInfrastructureFailure) {
              try {
                deps.onMissionInfrastructureFailure(record);
              } catch (error) {
                logger(
                  `[task-service] ${operationalCause ? '运营死因' : '零交付'}留痕抛错` +
                    `（${record.id}/${missionId}）：${describe(error)}`
                );
              }
            }
          }
          // 留痕文案走 hold 档那份（写明「不连带中止、可重派」）—— 与既有口径同一把尺。
          operationalNoticeText = missionHoldNote({
            code: failureCode ?? 'unknown',
            taskId: record.id,
            missionId,
          });
          logger(
            `[task-service] ${operationalCause ? '运营死因' : '零交付'}改道未落地（${deferOutcomeKind}）：` +
              `任务 ${record.id} 因 ${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」相位未变（不连坐）`
          );
        }
      } else if (disposition === 'awaiting_review' && !crashMarkerDisposition) {
        // 快照已成形（@since task_1797854573942_16）：这次失败留下了交付快照 ⇒
        //   编组**不连坐 cancelled**，落待复核（awaiting_review）等父会话复核 / 并回。
        // 为什么不走 onMissionSettled：那一路（组合根的 failed 分支）会把编组打成 cancelled
        //   —— 那正是本单要治的连坐误伤；落待复核的写面在 core 的 mission manager
        //   （settleMissionForDeliveryReview），本服务只编排。
        const settled = deps.missionReassign?.settleMissionForDeliveryReview?.(missionId, record.id, {
          failureCode,
          headCommit: record.failedDelivery?.headCommit ?? null,
        });
        if (settled) {
          snapshotNoticeText =
            `交付快照已成形：任务因 ${failureCode ?? 'unknown'} 落 failed，但这次失败留下了交付快照 —— ` +
            '关联 mission 落待复核（awaiting_review），交付可经 stratix_delivery_merge 原生并回';
          logger(
            `[task-service] 交付快照已成形：任务 ${record.id} 因 ${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」落 ${settled.phase}（待复核，不连坐 cancelled）`
          );
        } else {
          // 没落成（宿主没接这条写面 / 编组不在 running）⇒ 交给**下游回报面**按同一条判据
          //   裁决（它拿到的是同一份判据 + 完整的编组写面 ⇒ 结论一致，且它那一档**绝不连坐**）；
          //   下游也没有 ⇒ 退回 hold 档留痕（相位一个字不动，绝不烧掉）。
          if (!fallbackToReportFace()) {
            if (deps.onMissionInfrastructureFailure) {
              try {
                deps.onMissionInfrastructureFailure(record);
              } catch (error) {
                logger(
                  `[task-service] 快照留痕抛错（${record.id}/${missionId}）：${describe(error)}`
                );
              }
            }
          }
          snapshotNoticeText = missionHoldNote({
            code: failureCode ?? 'unknown',
            taskId: record.id,
            missionId,
          });
          logger(
            `[task-service] 快照待复核未落地：任务 ${record.id} 因 ${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」相位未变（不连坐）`
          );
        }
      } else if (disposition === 'hold') {
        if (deps.onMissionInfrastructureFailure) {
          try {
            deps.onMissionInfrastructureFailure(record);
          } catch (error) {
            logger(
              `[task-service] 可重派失败留痕抛错（${record.id}/${missionId}）：${describe(error)}`
            );
          }
        }
        logger(
          zeroChange
            ? `[task-service] 零改动交付（${failureCode}）：任务 ${record.id} 落 failed，` +
              `编组任务「${missionId}」**不收尾**（留在原相位，补交非空交付物后重派）`
            : `[task-service] ${missionHoldNote({ code: failureCode ?? 'unknown', taskId: record.id, missionId })}`
        );
      } else if (disposition === 'reassign') {
        // —— 通道病档（idle_timeout）⇒ 编组任务**连坐 cancelled**（@since task_1798308183915_58 · mission_32）——
        //   新口径：「角色任务 failed ⇒ 编组任务 cancelled」（返修纪律依赖它 —— 父会话据此另立单
        //   升档换池；板上一条 cancelled 墓碑比一条收不了场的 awaiting_review 更可用）。
        //
        //   why 不再走 onMissionSettled：宿主那一侧按「通道病自动改道」判
        //   （task_1797464840163_27）⇒ 编组落 awaiting_review 记一次自动改道 ⇒ 父会话收不了场，
        //   只能手工 `stratix_mission_cancel` 收场。**真机实证**（mission_11 /
        //   task_1798294802113_16，2026-12-26 23 时许）：idle_timeout failed 落地后编组
        //   mission_1798294707955_11 相位是 awaiting_review（检查点「通道病自动改道（idle_timeout）：
        //   … 第 1/3 次自动改道，编组待复核」），父会话 23:11 手工 cancel 收场。
        //
        //   相位写面：编组域窄口（cancelMission）—— 写权仍只有 core 的 mission manager 一处；
        //   取消审计链**先记后取消**（appendMissionCheckpoint 对终态静默拒 ⇒ 次序不可颠倒），
        //   正文与 gateway 的 failed 连坐同款（missionCancelAuditNote 是单一出处）。
        //
        //   兜底：窄口没接 cancelMission（宿主没给写面）/ 编组不可取消（已终态 / 名册里没了）
        //   ⇒ 退回既有口径（把这次失败回报给宿主，由宿主按自己的判据落相位），行为逐字不变。
        let cancelled: MissionView | null = null;
        if (deps.missionReassign?.cancelMission) {
          deps.missionReassign.checkpointMission(missionId, missionCancelAuditNote({
            source: 'task-failed',
            taskId: record.id,
            reason: `挂载任务 ${record.id} failed 连坐中止（系统自动裁决，默认标注`
              + `${failureCode ? `，分类码=${failureCode}` : ''}；回报未携带人类可读原因）`,
          }));
          cancelled = deps.missionReassign.cancelMission(missionId) ?? null;
        }
        if (cancelled) {
          logger(
            `[task-service] 通道病连坐中止：任务 ${record.id} 因 ${failureCode ?? 'unknown'} 落 failed —— ` +
              `编组任务「${missionId}」落 ${cancelled.phase}（failed ⇒ cancelled；返修请另立编组任务）`
          );
        } else if (deps.onMissionSettled) {
          try {
            deps.onMissionSettled(record);
          } catch (error) {
            logger(`[task-service] mission 回报抛错（${record.id}/${missionId}）：${describe(error)}`);
          }
        }
      } else if (deps.onMissionSettled) {
        try {
          deps.onMissionSettled(record);
        } catch (error) {
          logger(`[task-service] mission 回报抛错（${record.id}/${missionId}）：${describe(error)}`);
        }
      }
      if (deps.pushNotice) {
        try {
          const at = Date.now();
          deps.pushNotice({
            id: `notice_mission_${record.id}`,
            level: record.status === 'completed' ? 'info' : 'warn',
            text: record.status === 'completed'
              ? '角色任务已完成，已回报关联 mission'
              : crashMarkerDisposition
                ? 'CLI 崩溃但验尸门禁全绿且交付非空：任务仍 failed，关联 mission 落 awaiting_review，待父会话复核（cli_crash_but_gates_green）'
                : disposition === 'reassign'
                  ? '通道病（空闲超时）：任务执行体判死零产出 —— 关联 mission 连坐中止（cancelled）：返修请另立编组任务重派'
                  : operationalNoticeText !== null
                    // 运营死因改道（@since mission_1797729295653_32）：车道拉起失败 / 输出预算耗尽 /
                    //   墙钟截断 ⇒ 编组**不连坐 cancelled**，回 pending 可再次确认重派。
                    //   三档文案（已改道 / 未改道 / 没改道机会）都在上面那条分支里定好。
                    // 零交付改道（@since task_1797854573942_16）：同一段文字位，两档各有各的死因。
                    ? operationalNoticeText
                    : snapshotNoticeText !== null
                      // 快照已成形档（@since task_1797854573942_16）：落待复核，不连坐 cancelled。
                      ? snapshotNoticeText
                      : zeroChange
                        ? '角色任务零改动交付，落 failed —— 关联 mission **不收尾**（留在原相位，补交非空交付物后重派）'
                        : disposition === 'hold'
                          // 留痕文案共用一份（@stratix-rts/task-engine 的 missionHoldNote）：hold 档的码
                          //   （workspace_unavailable / zero_change）不再各写一句人话，
                          //   「工作区没腾出来 ⇒ 可重派」由文案源统一给出。
                          ? missionHoldNote({ code: failureCode ?? 'unknown', taskId: record.id, missionId })
                          : '角色任务失败，关联 mission 收到失败回报；running 相位追加检查点并保持 running，可返修重派',
            createdAt: at,
            expiresAt: at + NOTICE_TTL_MS,
            source: 'app/task-service',
            missionId,
          });
        } catch (error) {
          logger(`[task-service] mission 回报 Notice 抛错（${record.id}/${missionId}）：${describe(error)}`);
        }
      }
    }
    emitExp(record.characterId, source);
  };

  const completeTaskAndSettle = (
    task: CharacterTask,
    fullText: string,
    rawOutput = fullText,
    plan?: string,
  ): CharacterTask | null => {
    // 成果物（task-214 契约增补⑤）：解析出的清单**进契约字段**（不再是只有 DB 列的一串 JSON），
    //   并让 core 在完成事件之后另发一条「成果清单事件」。
    //   解析不出（files 空 + summary 空）⇒ 不给清单 ⇒ 不发那一拍（没东西可宣布）。
    const parsedArtifacts = rawOutput.length > 0 ? parseTaskArtifacts(fullText) : null;
    const artifacts = parsedArtifacts && (parsedArtifacts.files.length > 0 || parsedArtifacts.summary.length > 0)
      ? parsedArtifacts
      : undefined;
    const finished = manager.completeTask(task.id, fullText, artifacts);
    const artifactsJson = artifacts ? serializeTaskArtifacts(artifacts) : '';
    const record: TaskPersistRecord = {
      ...taskEventToRecord(finished ?? task),
      status: 'completed',
      output: fullText,
      ...(artifactsJson.length > 0 ? { artifacts: artifactsJson } : {}),
      ...(plan ? { plan } : {}),
    };
    persist(record);
    if (finished) settle(record, 'task_completed');
    return finished;
  };

  /** 总线事件处理：task.queued → 出队执行；其余相位 → 落状态快照 / 审批门驱动。 */
  const handleEvent = (event: WorldEvent): void => {
    switch (event.type) {
      case 'task.queued':
        recordTimeline(event.task, 'queued', event.task.createdAt);
        persist(taskEventToRecord(event.task));
        // 拉取式任务不归角色 FIFO（SAC A1；防御 —— 入队分支发的是 task.enqueued，到不了这里）。
        if (isPullTask(event.task)) return;
        if (!event.task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX)) {
          // 停服窗口不进队（@since task_1797225421795_18）：收尾窗口里订阅还开着（failed
          //   的落库要靠它），但照旧入队的话，重启 start() 的全队列 pump 会把窗口里
          //   新派的任务**当场消费掉** —— 破坏既有契约「stop 窗口里的新任务留 queued」。
          //   与「晚订阅只漏事件不回放」同一口径：留 queued，恢复后由新派发触发泵。
          if (started) enqueue(event.task);
        }
        // 通道病自动改道（@since task_1797474456779_50「真换道」）：**派单入口**同样是触发点 ——
        //   通道病结算把编组落成待复核后，下一次派单就把活改派给名单里的下一个可用角色。
        // why 放在入队之后：改道自己也会产生一条 task.queued（递归一层），重入闸在改道扫描里（自锁）。
        autoReassignPendingMissions();
        return;
      // 拉取式任务入队（SAC A1）：只落快照 —— 它在池里等认领（claimPullTask），泵不出队。
      case 'task.enqueued':
        recordTimeline(event.task, 'enqueued', event.task.createdAt);
        persist(taskEventToRecord(event.task));
        return;
      case 'task.started':
        recordTimeline(event.task, 'started', event.task.startedAt ?? event.task.createdAt);
        persist(taskEventToRecord(event.task));
        return;
      // 拉取式任务被认领（SAC A1）：快照在提交前已**同步**落库（claimPullTask），这里无事可做。
      case 'task.claimed':
        // 认领是一拍（时间线上要看得见「谁在什么时候接了这单」）—— 快照不重复落，只记时间线。
        recordTimeline(event.task, 'claimed', event.task.startedAt ?? event.task.createdAt);
        return;
      case 'task.awaiting_approval':
        // task-214 契约增补④：挂起也是一拍（时间线要看得见「这单挂过」）。
        recordTimeline(event.task, 'awaiting_approval');
        // task_049：挂起快照落库 —— output 用**计划全文**（事件里的 task.plan，已剥离标记行；
        // 状态里 output 是空串，全文只在库与流缓冲），plan 列同存。不 settle、不发 exp：
        // 挂起不是终态。busy 不在这里动：挂起时 runTask 的返回值已告知 pump 不释放。
        persist({
          ...taskEventToRecord(event.task),
          output: event.task.plan ?? '',
          plan: event.task.plan ?? '',
        });
        return;
      case 'task.approved':
        // task-214 契约增补④：批准是一拍（批准时刻也进了契约字段 approvedAt）。
        recordTimeline(event.task, 'approved', event.task.approvedAt ?? undefined);
        // task_049：批准 —— 落回 running 的快照，然后接手续段执行（同 session 续发）。
        persist(taskEventToRecord(event.task));
        // @since task_1797229384641_22：停服窗口内**不接批准**。
        //   why：受控收尾把退订（off()）排在收尾**之后** —— 这段窗口里本实例还订阅着总线。
        //   若这里照常 resumeApprovedTask：旧实例会把挂单续发一次（transport 多跑一趟），
        //   更糟的是它**先消费掉续段凭据**（consumeContinuationRecord）—— 重启后的新实例
        //   就找不到记录了，挂单续发直接断（「恢复后没有可用 session」那一族失败）。
        //   口径与「stop 之后本实例不再接新活」一致（started 闸）。
        if (!started) return;
        resumeApprovedTask(event.task);
        return;
      case 'task.rejected':
        recordTimeline(event.task, 'rejected', event.task.rejectedAt ?? undefined);
        persist({
          ...taskEventToRecord(event.task),
          output: event.task.plan ?? '',
          plan: event.task.plan ?? '',
        });
        return;
      case 'task.resubmitted':
        recordTimeline(
          event.task,
          'resubmitted',
          undefined,
          JSON.stringify({ resubmissionCount: event.task.resubmissionCount ?? 0 })
        );
        persist({
          ...taskEventToRecord(event.task),
          output: event.task.plan ?? '',
          plan: event.task.plan ?? '',
        });
        return;
      case 'task.failed': {
        // started / failed 的 output 都很短（空串 / 失败原因），快照直接落库。
        // completed 不在这里落：全文在 runTask 手里，那边落（见文件头「落库口径」）。
        // failed 的终态副作用（回流回调 + exp）挂在这里（task_039）：见文件头「终态收尾」 ——
        //   服务内四条失败路径与外部直发的 task.failed 都恰好流经这里一次。
        // task_049：若被收尾的是挂起中的任务（挂起期外部 fail），释放它占住的 busy
        //   并继续泵队列 —— 收尾路径在服务外（命令驱动），不能靠 runTask 的 finally。
        // 拉取式任务（SAC A1）：只落快照、清认领簿记、收工作区 —— 回流 / exp / 会话记账不接
        //   （显式 complete / fail 归后续切片，见文件头）。
        // task-214 契约增补④：失败是一拍 —— **排在拉取式早退之前**（拉取式任务也走同一相位，
        //   早退会让这一拍整段消失：时间线少了终态就查不出「这单怎么没的」）。
        recordTimeline(event.task, 'failed', event.task.endedAt ?? undefined);
        // —— 判死连清（@since task_1798514396126_81 · 需求①②）——
        //   why 排在最前：终态既已定案，执行体连清（cgroup 撤组）与卡槽补拉（外部判死路径
        //   不经过 runTask 的收尾协程 ⇒ busy 永占）都要在这一拍接入；后续的快照 / 结算 /
        //   早退（挂单 / 拉取式）不影响这两个旁路动作 —— 拉取式判死同样可能留残留组。
        //   全旁路 + 一任务一次（verdictSettledTasks 去重）；挂单占位的既有口径不破：
        //   补拉的兜底释放走 releaseBusy（带挂单闸），挂单在场时照旧不释放。
        settleVerdictTerminal(event.task);
        // 零产出判死 → 通道健康账（@since task_1798549269842_121）：排在拉取式早退之前
        //   （早退会让这一拍消失：拉取式的判死同样要进账）。
        noteZeroOutputDeathIfIdle(event.task);
        if (isPullTask(event.task)) {
          settlePullTaskTerminal(event.task);
          return;
        }
        if (awaitingTasks.has(event.task.id)) {
          releaseAwaitingHold(event.task);
        }
        // @since task_1797268131392_88：崩溃改判标注从换乘表取走（取走即删，不跨任务残留）。
        //   没有标注时 key 缺失 ⇒ 不给记录带这个键（记录形状与旧的一字不差）。
        const failureReviewReason = failureReviewReasons.get(event.task.id) ?? null;
        failureReviewReasons.delete(event.task.id);
        // 交付事实（@since task_1797854573942_16）：换乘一次，取走即删（不留残留）。
        const failedDeliveryFacts = failedDeliveryStates.get(event.task.id) ?? null;
        failedDeliveryStates.delete(event.task.id);
        // 交付事实兜底（@since task_1798409510735_1）：换乘表空 ⇒ 从**失败原因里的交付事实
        //   信封**解出来（失联判死那条路不经本模块的失败收尾 ⇒ 换乘表恒空 ⇒ 判据的交付状态维
        //   输入恒为 `unknown` ⇒ hold 档不可达 ⇒ 编组被连坐烧成 `cancelled`；
        //   真机 mission_1798403314022_24：判死时 worker 的成果还没提交，只有工作区脏改动）。
        //   两处都没有 ⇒ 事实判不了（null）⇒ 判据落回既有口径（逐字不变）。
        const deliveryFacts = failedDeliveryFacts
          ?? failedDeliveryFactsFromFailureOutput(event.task.output);
        persist(taskEventToRecord(event.task));
        settle({
          ...taskEventToRecord(event.task),
          ...(failureReviewReason ? { failureReviewReason } : {}),
          ...(deliveryFacts ? { failedDelivery: deliveryFacts } : {}),
        }, 'task_failed');
        return;
      }
      case 'task.cancelled':
        // task_047：cancelled 快照照常落库（审计可见），但**不算「跑过」** —— 不发 exp、
        // 不触发 onTaskSettled 回流（见文件头「取消的队列纪律」）。同时把它从待执行队列
        // 剔除：取消事件是同步广播，下次 pump 之前队里就没有它了（取消与出队同帧的竞态面）。
        // 拉取式任务（SAC A1）：同上 —— 只落快照与清簿记（它不在角色队列里，dequeue 是空操作）。
        // task-214 契约增补④：取消是一拍（取消时刻也进了契约字段 cancelledAt）——
        //   同样排在拉取式早退之前（取消是审计要看的相位，早退会让它查不到）。
        recordTimeline(event.task, 'cancelled', event.task.cancelledAt ?? event.task.endedAt ?? undefined);
        if (isPullTask(event.task)) {
          settlePullTaskTerminal(event.task);
          return;
        }
        // 审批挂单被撤（@since task_1798237110467_6）：挂单占住的执行位要释放 ——
        //   与 task.failed 分支同款（挂起期外部收尾 ⇒ 释放占位 + 消费续段记录 + 继续泵）。
        //   why 必须在这里做：cancelled 事件原先只处理「排队取消」那条路（那时没有挂单），
        //   父会话撤掉一条 awaiting_approval 任务时若不释放 ⇒ 该角色被永久吊在 busy。
        if (awaitingTasks.has(event.task.id)) {
          releaseAwaitingHold(event.task);
        }
        persist(taskEventToRecord(event.task));
        taskSessionIds.delete(event.task.id); // steer S1：终态快照已落库，台账清掉
        taskLaunchSessionIds.delete(event.task.id); // 拉起会话台账同口径清掉（本单，双写者防损）
        steerRequests.delete(event.task.id); // steer S2：没被接手的追加指令作废
        dropSteerDeliveryOutcome(event.task.id); // steer 投递结局：终态 ⇒ 未读走的按 null 结案
        dequeue(event.task);
        // 终态转换处的回收触发（cancelled）：即时回收（先快照再删）。
        triggerWorkspaceReclaim(event.task, 'cancelled');
        return;
      case 'task.completed':
        // task-214 契约增补④：完成是一拍（时间线的最后一拍）。
        recordTimeline(event.task, 'completed', event.task.endedAt ?? undefined);
        // 拉取式任务（SAC B04）：显式交付的收尾 —— 落快照、清认领簿记、收工作区（outcome 随相位）；
        // 回流 / exp 不接（与 task.failed 的 pull 分支同一口径）。
        if (isPullTask(event.task)) {
          settlePullTaskTerminal(event.task);
          return;
        }
        // 终态转换处的回收触发（completed）：编组收口后由回收端口裁决是否立即回收。
        triggerWorkspaceReclaim(event.task, 'completed');
        return;
      // 成果清单事件（task-214 契约增补⑤）：**只追加时间线**，不重复落任务快照 ——
      //   快照在完成路径已落过（带输出全文），这里再落一次会把全文截成 core 的摘要。
      case 'task.artifacts':
        recordTimeline(event.task, 'artifacts', event.at, JSON.stringify(event.artifacts));
        return;
      default:
        return;
    }
  };

  /**
   * 释放挂单占住的执行位（task_049，挂起期外部收尾）：删挂单 → 释放 busy → 继续泵。
   * 挂起任务占位不占队列（它早已出队），这里不需要动 queues。
   *
   * @since task_249：同时**消费持久续段记录**（外部收尾后记录必须消失，
   *   否则重启后又被当成"还等着批准"续发一次）；驳回不经过这里，记录必须保留供重提。
   *   恢复出来的挂单若带 worktree 租约引用，收尾时把租约**从登记处找回再 settle**（与首轮同一条路）—— 否则那个 worktree
   *   会永远停在登记处的 active 状态（现场没保存、目录没回收）。
   */
  const releaseAwaitingHold = (task: CharacterTask): void => {
    const entry = awaitingTasks.get(task.id);
    awaitingTasks.delete(task.id);
    consumeContinuationRecord(task.id);
    const release = (): void => {
      releaseBusy(task.characterId);
      pump(task.characterId);
    };
    if (entry?.workspaceLease) {
      void settleTaskWorkspace(task, entry.workspaceLease, 'failed', task.output)
        .catch(() => undefined) // settleTaskWorkspace 已兜底；这里绝不把 busy 永久占住。
        .then(() => {
          triggerWorkspaceReclaim(task, 'failed');
          release();
        });
      return;
    }
    if (entry?.workspaceLeaseRef) {
      void resolveContinuationLease(entry)
        .then((resolution) =>
          resolution.ok && resolution.lease
            ? settleTaskWorkspace(task, resolution.lease, 'failed', task.output)
            : null
        )
        .catch(() => null) // 租约找不回来也照样释放占位（不能把角色吊在审批门后）
        .then(() => {
          triggerWorkspaceReclaim(task, 'failed');
          release();
        });
      return;
    }
    release();
  };

  /**
   * 批准接手（task_049，task.approved 事件驱动）：查挂单 → 续段执行。
   * 查不到（重启后残留 awaiting 被批准 / 竞态外部直驱）→ failTask 兑底：状态机不留
   * 无人驱动的 running（挂着比诚实报错更糟 —— 用户以为在跑）。
   *
   * @since task_249：
   *   - **先水合再查挂单**（批准是恢复挂单最典型的入口）；
   *   - **重复 / 并发批准只续发一次**（continuingTasks 闸）；
   *   - **先消费持久记录再续发**（中途崩溃由既有 running 孤儿对账收尾，不二次续发）。
   */
  const resumeApprovedTask = (task: CharacterTask): void => {
    void (async (): Promise<void> => {
      // 先水合（豁免本条：它刚被批准成 running，通用水合会把它当"过期记录"消费掉）。
      hydrateAwaitingEntries(task.id);
      if (continuingTasks.has(task.id)) return; // 重复 / 并发批准：已在续段，不再起第二路
      const entry = awaitingTasks.get(task.id) ?? restoreApprovedEntry(task);
      if (!entry) {
        manager.failTask(task.id, resumeLostReason(task.id));
        return;
      }
      awaitingTasks.delete(task.id);
      continuingTasks.add(task.id);
      consumeContinuationRecord(task.id); // 凭据已用掉：续段中途崩溃 ⇒ 对账收尾，不二次续发
      try {
        await runContinuation(entry);
      } finally {
        continuingTasks.delete(task.id);
      }
    })();
  };

  /** 找不到挂单时的失败原因（尽量说清是"记录坏了"还是"记录没了"，不甩锅给用户）。 */
  const resumeLostReason = (taskId: string): string => {
    const store = deps.continuationStore;
    if (!store) return TASK_MSG_RESUME_LOST;
    let stored: TaskContinuationEntry | null = null;
    try {
      stored = store.get(taskId);
    } catch (error) {
      logger(`[task-service] 审批续段记录读取失败（${taskId}）：${describe(error)}`);
      return TASK_MSG_RESUME_LOST;
    }
    if (!stored) return TASK_MSG_RESUME_LOST;
    if (stored.status === 'invalid') return `审批续段记录不可用：${stored.reason}`;
    return '审批续段记录存在但无法恢复（缺少运行上下文），任务未继续';
  };

  const enqueue = (task: CharacterTask): void => {
    // 拉取式任务不进角色 FIFO（SAC A1）：它在池里等认领（claimPullTask），泵不碰它。
    if (isPullTask(task)) return;
    // @since task_249：**出队前先水合** —— 恢复中的审批必须先占住角色，
    //   否则这条新任务会越过"还等着批准的挂单"先跑（审批门的意义就没了）。
    hydrateAwaitingEntries();
    const queue = queues.get(task.characterId) ?? [];
    queue.push(task);
    queues.set(task.characterId, queue);
    if (started) pump(task.characterId);
  };

  /**
   * 把一条任务从内存队列剔除（task_047，取消路径专用）。剔除后不 pump：能被取消的只有
   * queued 任务，它不占 busy（busy 是 running 的执行纪律），无位可释放。
   */
  const dequeue = (task: CharacterTask): void => {
    const queue = queues.get(task.characterId);
    if (!queue) return;
    const index = queue.findIndex((item) => item.id === task.id);
    if (index < 0) return;
    queue.splice(index, 1);
  };

  /**
   * 出队防御（task_047）：任务在 WorldState.tasks 里仍是 queued 才执行。
   * tasks 缺省（老快照/裁剪态）时不拦 —— 交给 startTask 的状态机兑底拒绝（同一裁决的
   * 第二道闸，防御性检查不该比真相源更严）。
   */
  const isStillQueued = (taskId: string): boolean => {
    const tasks = deps.getState().tasks;
    if (!tasks) return true;
    return tasks.some((task) => task.id === taskId && task.status === 'queued');
  };

  /**
   * 出队守门给出的排队原因（@since task_1797177269497_6）。
   *
   * why 走**共用判据**：出队守门与读口投影（stratix_task_result 的 queueReason）必须对
   *   「为什么还在排队」给同一个答案 —— 两边各判一次必然漂移（守门说「角色忙」、
   *   读口说「未知」，副驾就只能靠猜）。判据在 core/task/queue-reason.ts（纯函数）；
   *   本处只喂事实（进程内的执行位表 + 世界态快照）。
   */
  const queueHoldReasonOf = (task: CharacterTask): TaskQueueReasonResult => {
    const state = deps.getState();
    return taskQueueReasonOf({
      subject: task,
      tasks: state.tasks ?? [],
      missions: state.missions ?? [],
      activeInstanceId: state.activeInstanceId,
      now: pullNow(),
      // 执行位的权威事实在本进程（busy 表 = 每角色并发 1 的纪律表）。
      busyCharacters: busy,
    });
  };

  /**
   * 判死前置双确认·第一确认（@since task_1798035212011_3 · mission_1797931348321_4）：
   * 探测器**有没有就这个 kind 出过结论**。
   *
   * why 需要它：探测是**逐条**到达的（首轮未落地时快照里根本没有这一条）——
   *   「快照里没这一条」≠「这个 CLI 没装」，那只说明**还没轮到它**。
   *   实测（mission brief）：2026-12-22 重启对账，task_1797929190750_16 于 17:15:41 被判
   *   failed/agent_not_installed，17:15:42 探测器才打印「dsh (T1) ✓ 已安装」——
   *   判死早于探测完成 1 秒 ⇒ 任务被误杀。
   *
   * 口径：**只认「探测器报过这一条」**。报过 ⇒ 既有判死语义逐字不变（真缺仍 failed、
   *   原因不变）；没报过 ⇒ **没有证据** ⇒ 不判死，任务留在队里等下一拍。
   *
   * why 不按 status 分档：探测器自己的合同是「未知 ≠ 没装」（which 超时 / 探测失败时
   *   installed=false 也只是**没确认**）。若把这两档也改成「等」⇒ 探测只在开机跑一轮，
   *   这类任务会**永久**挂在队列里等不到第二拍 —— 那比误报一句文案更糟。
   *   故本单只收「首轮未落地」这一档，其余分档的判死语义逐字不动。
   */
  const detectionHasVerdict = (kind: AgentKind): boolean =>
    (deps.getState().detectedAgents ?? []).some((agent) => agent.kind === kind);

  /** 角色绑的 CLI 种类（拿不到 ⇒ null）；判死取证用（与守门同源读法）。 */
  const characterKindOf = (characterId: string): AgentKind | null => {
    const state = deps.getState();
    const character =
      state.characters.find((item) => item.id === characterId) ?? deps.resolveCharacter?.(characterId);
    return character?.agentKind ?? null;
  };

  /**
   * 探测快照的**签名**（@since task_1798035212011_3）—— 判死取证的读面。
   * why 需要签名：state 通道每次状态变化都广播（core runtime 的 store.subscribe(emitState)），
   *   只在**探测快照真的变了**时才推队列 —— 快照没变就别做无谓的守门重跑。
   *   快照 ≤13 条 ⇒ 一行签名足够（性能：常态下 detectionWaiters 为空 ⇒ 一行早退）。
   */
  const detectionSignatureOf = (agents: readonly DetectedAgent[] | undefined): string =>
    (agents ?? []).map((agent) => `${agent.kind}:${agent.status}:${agent.installed}`).join('|');

  /** 等探测器出结论的角色（判死前置双确认没过 ⇒ 任务留在队里等下一拍）。 */
  const detectionWaiters = new Set<string>();
  /** 上一次看到的探测快照签名（只在真变了时推队列）。 */
  let lastDetectionSignature = detectionSignatureOf(deps.getState().detectedAgents);

  /**
   * 探测器落地 ⇒ 把等结论的队列推一把（@since task_1798035212011_3）。
   *
   * why 订阅 state 通道（core/bus）：探测器逐条写 store（setDetectedAgents）⇒ core runtime 的
   *   store 订阅广播 state（core/runtime.ts 的 store.subscribe(emitState)）⇒ 这里收到
   *   「探测快照变了」这一拍 ⇒ 重新守门。**不轮询、不 sleep** —— 等的是事件，不是时间。
   *
   * why 只在快照真变了时才推：state 通道每次状态变化都广播（任务事件 / 提示 …），
   *   常态下 detectionWaiters 为空 ⇒ 一行早退；有等待者时也比签名 ⇒ 没变就不重跑守门。
   */
  const onDetectionState = (state: WorldState): void => {
    if (detectionWaiters.size === 0) return;
    const signature = detectionSignatureOf(state.detectedAgents);
    if (signature === lastDetectionSignature) return;
    lastDetectionSignature = signature;
    for (const characterId of [...detectionWaiters]) pump(characterId);
  };

  /**
   * 出队泵：每角色并发 1 —— busy 就不动；队列为空就收工。
   * 守门不通过 → failTask 直达 failed（事件回环会落库），继续泵下一条（队列不被一条死任务堵死）；
   * 已被取消/收尾 → 跳过继续泵（task_047：cancelled 绝不进 transport）。
   */
  const pump = (characterId: string): void => {
    // @since task_1797225421795_18：停服窗口内的泵闸（收尾协程里 releaseBusy/pump 照常触发，
    //   若没有这道闸，runTask finally 的 pump 会把关停窗口里 enqueue 的任务**当场派出去**，
    //   破坏既有契约「stop 窗口里的新任务留 queued」。恢复时 start() 的 `for (queues.keys()) pump`
    //   不再需要第二道 started 判断 —— 派发权统一收口在泵里。
    if (!started) return;
    const queue = queues.get(characterId);
    if (!queue || queue.length === 0) return;
    const head = queue[0];
    if (!head) return;
    // 出队守门（@since task_1797177269497_6）：角色执行位被占就不出队（每角色并发 1）。
    //   判据与读口投影共用一份（core/task/queue-reason.ts）—— 两边对「在等谁」必须同一个答案。
    if (queueHoldReasonOf(head).reason === 'character_busy') return;
    // 归属事务期间锁住出队（搬家的锁，不是排队原因 —— 判据里没有这一档）。
    if (assignmentHolds.has(characterId)) return;
    // —— 车道容量闸（@since task_1797483518554_3）——
    //   同一车道（共享端点）在办数达容量 ⇒ 本条**留在队列里**等（不判死、不失败）。
    //   表里没有这条车道 / 这条车道没配容量 ⇒ 闸门**不存在**（行为逐字不变）。
    const lane = laneOfCharacter(characterId);
    if (lane !== null && !laneHasRoom(lane)) {
      const inFlight = laneInFlight.get(lane.lane) ?? 0;
      logger(
        `[task-service] 车道 ${lane.lane} 在办已满（${inFlight}/${lane.capacity ?? '不限'}）：` +
          `任务 ${head.id} 留在队列里等（不判死、不失败）`
      );
      return;
    }
    // —— 守门先于出队（@since task_1798035212011_3 · mission_1797931348321_4）——
    //   why 改顺序：守门不过时任务**留在队里**（等下一拍），只有守门通过才把任务移出队列。
    //   「该 CLI 未安装」这一档判死前还要过**双确认**（见下）—— 出队在前就没有「留在队里」可言。
    if (isPullTask(head)) {
      queue.shift(); // 拉取式任务不归泵（SAC A1，防御）：移出队列，接着看下一条
      pump(characterId);
      return;
    }
    if (!isStillQueued(head.id)) {
      queue.shift(); // 已被取消（或外部收尾）：移出队列，接着看下一条
      pump(characterId);
      return;
    }

    const guard = guardTaskCharacter(deps.getState(), characterId, deps.resolveCharacter);
    if (!guard.ok) {
      // —— 判死前置双确认（@since task_1798035212011_3 · mission_1797931348321_4）——
      //   仅「该 CLI 未安装」这一档要取证（unbound / 无档案 / 离线三档语义逐字不动）：
      //   探测器**还没就这个 kind 出过结论** ⇒ 「没装」这件事**没有证据** ⇒ 不判死，
      //   任务留在队里等下一拍（探测器落地那一拍由 onDetectionState 推一把）。
      if (guard.reason === TASK_MSG_NOT_INSTALLED) {
        const kind = characterKindOf(characterId);
        if (kind !== null && !detectionHasVerdict(kind)) {
          const firstWait = !detectionWaiters.has(characterId);
          detectionWaiters.add(characterId);
          if (firstWait) {
            logger(
              `[task-service] 探测器尚未就 ${kind} 出结论：任务 ${head.id} 留在队列里等（不判死、不失败）`,
            );
          }
          return; // **不** pump：自旋会把队列空转（下一拍由探测器落地 / 其它入队事件推）
        }
      }
      // 规格⑤：agent 未检出等 → 任务直接 failed 带原因，不进 transport。
      // task_054：离线拦截补一条轻提示（去重口径见 offlineNotified）。
      if (guard.offline !== undefined) {
        if (!offlineNotified.has(characterId)) {
          offlineNotified.add(characterId);
          if (deps.notify) {
            try {
              deps.notify(`「${guard.offline}」当前离线`);
            } catch (error) {
              logger(`[task-service] 离线拦截提示抛错：${describe(error)}`);
            }
          }
        }
      } else {
        offlineNotified.delete(characterId); // 其它拦截语义不同，重置去重位
      }
      queue.shift(); // 判死了才移出队列（这条堵死了，接着看下一条）
      detectionWaiters.delete(characterId);
      manager.failTask(head.id, guard.reason);
      pump(characterId);
      return;
    }
    offlineNotified.delete(characterId); // 守门通过 = 在线了，去重位重置
    detectionWaiters.delete(characterId);
    const task = queue.shift(); // 守门通过才出队（@since task_1798035212011_3）
    if (!task) return;

    // 车道位（@since task_1797483518554_3）：这条**真的开跑了** ⇒ 占住一个车位
    //   （审批挂起期间执行位不释放 ⇒ 车位也不释放，与「在办」口径一致）。
    occupyLaneSlot(characterId, laneOfCharacter(characterId, guard.kind));
    busy.add(characterId);
    // task_049：runTask 返回 'awaiting' = 计划轮挂起 —— busy 不释放、不泵下一条
    //（审批门占位，见文件头）；其余收尾照旧释放并续泵。runTask 内部不抛（自兑底），
    // catch 只是防御性兜底（与 047 同款纪律：任何路径都不许把角色吊死在 busy）。
    void runTask(task, guard.character, guard.kind)
      .then((outcome) => {
        if (outcome === 'awaiting') return;
        releaseBusy(characterId);
        pump(characterId); // FIFO 继续：上一条收尾（任何相位）后立刻看下一条
      })
      .catch(() => {
        releaseBusy(characterId);
        pump(characterId);
      });
  };

  /**
   * 开机把合法 queued 任务重新交给任务泵（@since task_1796767995938_7）。
   * 口径与宿主接线见接口 JSDoc：只交还、不改相位、幂等、纯内存零 IO。
   */
  const requeueTasks = (
    tasks: readonly CharacterTask[]
  ): { readonly requeuedTaskIds: readonly string[] } => {
    const queued = tasks
      .filter((task) => task.status === 'queued')
      // 拉取式任务的「queued」是在池里等认领，不归旧泵（SAC A1）。
      .filter((task) => !isPullTask(task))
      .filter((task) => !task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX))
      .sort((left, right) =>
        left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
      );
    const requeuedTaskIds: string[] = [];
    for (const task of queued) {
      // 幂等：已在本进程内存队列里（排队中）的不再入 —— 重复调用不重复执行。
      if (queues.get(task.characterId)?.some((item) => item.id === task.id)) continue;
      requeuedTaskIds.push(task.id);
      enqueue(task);
    }
    if (requeuedTaskIds.length > 0) {
      const listed = requeuedTaskIds.slice(0, REQUEUE_ON_BOOT_LOG_MAX_IDS).join(', ');
      logger(
        `[task-service] 开机重新入队 ${requeuedTaskIds.length} 条排队任务：${listed}` +
          (requeuedTaskIds.length > REQUEUE_ON_BOOT_LOG_MAX_IDS
            ? ` 等 ${requeuedTaskIds.length} 条`
            : '')
      );
    }
    return { requeuedTaskIds };
  };

  const requeueTask = (task: CharacterTask): { readonly requeuedTaskIds: readonly string[] } => {
    if (task.status !== 'queued' || isPullTask(task) ||
        task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX)) {
      return { requeuedTaskIds: [] };
    }
    let available = false;
    manager.store.setState((current) => {
      const tasks = current.tasks ?? [];
      const existing = tasks.find((item) => item.id === task.id);
      if (existing) {
        available = existing.status === 'queued';
        return current;
      }
      if (tasks.length >= MAX_TASKS) return current;
      available = true;
      return { ...current, tasks: [...tasks, task] };
    });
    return available ? requeueTasks([task]) : { requeuedTaskIds: [] };
  };

  const requeueOnBoot = (): { readonly requeuedTaskIds: readonly string[] } =>
    requeueTasks(deps.getState().tasks ?? []);

  const trackActiveRun = (task: CharacterTask, workspacePath: string | null = null): ActiveTaskRun => {
    let finish = (): void => { /* 构造时替换 */ };
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const entry: ActiveTaskRun = {
      taskId: task.id,
      controller: new AbortController(),
      done,
      finish,
      // —— 活性锚初值 = null（本轮还没有任何输出事件）—— @since task_1798219214484_41。
      lastOutputAt: null,
      // —— 信息量计数初值 = 0（还没有过有信息量的输出）—— @since task_1798406627999_3。
      lastInformativeChars: 0,
      // —— pid / 工作区路径初值 = null（还没观测到 / 没挂载）—— @since task_1798415958456_27。
      pid: null,
      workspacePath,
    };
    activeRuns.set(task.characterId, entry);
    // 硬超时兜底巡检是**随执行现场起停**的：第一条现场挂上、最后一条撤下（task_1797213020364_51）。
    // why 惰性：巡检只作用于「本进程有执行现场」的 running —— 无现场时定时器纯空转，
    //   还会让「stop 后不留定时器」这类既有接线合同多出一个假定时器。
    startTimeoutReaperSweeper();
    return entry;
  };

  /** 最后一条执行现场撤下后把兜底巡检器也撤下（有现场时不动作 —— 幂等）。 */
  const stopTimeoutReaperSweeperIfIdle = (): void => {
    if (activeRuns.size > 0 || !timeoutReaperSweeper) return;
    clearInterval(timeoutReaperSweeper);
    timeoutReaperSweeper = null;
  };

  /**
   * 可中止的等待（@since task_1797546021157_1 上提到闭包层）—— 睡但随时能被叫醒。
   *
   * 口径：睡满 = true；被叫醒（stop / 再追加 / 硬超时兜底 abort 了 signal）= false
   *   —— 叫醒方自己决定下一步（排队现场放弃重投 / 退避环放弃重试）。
   *   定时器在两条出路上都清掉（不留悬挂 handle）。
   *
   * why 提到闭包层：投递层排队退避（steer-race-queue R4）与瞬时过载退避
   *   （@since task_1797546021157_1）共用**同一份**等待实现 —— 两处各写一份会漂移。
   */
  const abortableSleep = (ms: number, signal: AbortSignal | undefined): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(true);
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve(false);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  // ==========================================================================
  // 瞬时过载（503）退避重试（@since task_1797546021157_1 · 2026-12-18 事故）
  // ==========================================================================

  /**
   * 瞬时过载退避的**轮次状态**（@since task_1797546021157_1）—— 同一轮里的多次重拉共用一份
   *   （计数跨「重投」不重置 ⇒ 一次 round 里最多退避 TRANSIENT_OVERLOAD_MAX_RETRIES 次）。
   */
  interface TransientOverloadRetryState {
    /** 已经退避重试过几次。 */
    retries: number;
    /** 累计等待毫秒（失败原因里的「共等多久」）。 */
    totalWaitedMs: number;
  }

  const createTransientOverloadRetryState = (): TransientOverloadRetryState => ({
    retries: 0,
    totalWaitedMs: 0,
  });

  /** 退避的可注入参数（缺省 = 合同口径）。 */
  const transientOverloadOptions = deps.transientOverloadRetry ?? {};
  /** 抖动随机源（缺省 = Math.random）。 */
  const transientOverloadRandom = transientOverloadOptions.random ?? Math.random;
  /** 等待实现（缺省 = 可中止等待）。 */
  const transientOverloadSleep = transientOverloadOptions.sleep ?? abortableSleep;

  /**
   * 本轮执行的**超时预算到期时刻**（epoch ms）—— 退避等待计入这份预算。
   *
   * why 与 spawn `options.timeoutMs` 同源：`executionOptionsFor(task).timeoutMs` 就是
   *   `task.timeoutMs ?? defaultTimeoutMs`；有开工时刻时取**绝对**到期时刻
   *   （与 runtime 墙钟、兜底巡检同一拍，见 {@link absoluteDeadlineAt}），
   *   没有就退化成「此刻 + timeoutMs」。
   */
  const transientOverloadBudgetDeadlineAt = (task: CharacterTask): number => {
    const absolute = absoluteDeadlineAt(task.id);
    if (absolute !== undefined) return absolute;
    const timeoutMs = effectiveDeadlineMs(task);
    return Number.isFinite(timeoutMs) ? Date.now() + timeoutMs : Number.POSITIVE_INFINITY;
  };

  /**
   * 退避耗尽的**失败事件**（@since task_1797546021157_1）—— 沿用既有失败收尾路径，
   *   只把**累计证据**补进文案（第几次、共等多久、最后一次上游原文摘录）。
   *
   * why 摘录不重复写两遍：事件自带 `evidence` 时，失败原因里已经有既有的「上游原文：」行
   *   （见 {@link transportFailureText}）⇒ 这里只补次数与累计等待；没有 evidence 时
   *   （例：熔断快速失败）从 message 里摘一段（≤ {@link RATE_LIMIT_EVIDENCE_MAX_CHARS}）。
   */
  const transientOverloadExhaustedEvent = (
    event: Extract<TransportEvent, { type: 'error' }>,
    state: TransientOverloadRetryState,
    attempts: number,
    cause: '次数上限' | '超时预算'
  ): Extract<TransportEvent, { type: 'error' }> => {
    const summary =
      `瞬时503退避耗尽（${cause}）：第${attempts}次尝试，累计等待${state.totalWaitedMs}ms` +
      `（重试上限 ${TRANSIENT_OVERLOAD_MAX_RETRIES} 次）`;
    if (event.evidence !== undefined) {
      return { ...event, message: `${event.message}\n${summary}` };
    }
    const excerpt = buildRateLimitEvidence(event.message);
    return { ...event, message: `${event.message}\n${summary}\n最后一次上游原文：${excerpt}` };
  };

  /**
   * 这个事件是不是「瞬时过载」（@since task_1797546021157_1）—— 走退避重试的那一类。
   *
   * 口径：`error{code:'rate_limited', rateLimitKind:'transient'}` ——
   *   (a) 进程真的回了瞬时过载（503）；
   *   (b) 熔断闸快速失败（冷却期内 admit 拒绝，事件带 `retryAfterMs`）。
   * 其余一律**不重试**：`quota_exhausted`（等 5 小时不是退避能解决的）、
   *   非 rate_limited 错误码、aborted、timeout —— 全部走既有失败路径。
   */
  const isTransientOverloadEvent = (
    event: TransportEvent
  ): event is Extract<TransportEvent, { type: 'error' }> =>
    event.type === 'error' &&
    event.code === 'rate_limited' &&
    event.rateLimitKind === 'transient';

  /**
   * **单事件流**（@since task_1797551191227_17_17）—— 退避环裁决出来的合成事件走它上送。
   *
   * why 需要它：耗尽 / 等待期间被中止这两个结局必须**走既有失败收尾**（同一条错误路径），
   *   而既有路径挂在「transport 事件流的 error 分支」上 ⇒ 把合成事件当成一条流喂进去，
   *   失败文案、failureCode、exp 权重全都与真错误**逐字同源**（不另写一条收尾）。
   *
   * why 只在失败路径用：正常路径的数据源仍是 `transport.spawn(...)` 本身（见调用点注释）。
   */
  const singleEventStream = async function* (
    event: TransportEvent
  ): AsyncGenerator<TransportEvent> {
    yield event;
  };

  /**
   * 瞬时过载退避的**一轮裁决**（@since task_1797551191227_17_17）—— 三条出路：
   *   `retry`（退避后重拉同一轮）/ `exhausted`（次数上限或预算耗尽 ⇒ 带累计证据上送）/
   *   `aborted`（等待期间被中止 ⇒ 走既有 aborted 收尾）。
   *
   * ============ 行为 ============
   *   任务**保持 running**（不释放 busy、不泵下一条 —— 执行位语义不变），
   *   按**有界指数退避 + 抖动**等待后**重拉同一任务轮**（同一条 prompt / 同一个 sessionId）。
   *
   * ============ 预算 ============
   *   所有等待计入本任务执行的**超时预算**（与 spawn `options.timeoutMs` 同源）；
   *   剩余预算不够下一次等待 ⇒ 立即按既有失败收尾（失败原因带累计证据）。
   *
   * ============ 为什么是任务级 ============
   *   通道级已有熔断器（冷却期内快速失败）；这里补的是**这一条任务**自己的退避 ——
   *   任务不换、不新建、只是把这一轮重拉一遍。
   *
   * ============ 为什么不是「包一层生成器」 ============
   *   R1/R2 把这条环做成 `for await (const e of runWithTransientOverloadRetry(...))` ——
   *   也就是在 transport 事件流**外面再套一层异步生成器**。
   *   why 那层包装是错的（@since task_1797551191227_17_17 · R3 取证）：
   *   异步生成器每转发一个事件就多耗 ~2 个微任务跳、每轮收尾再多耗一跳（实测：2 事件的流
   *   从 11 跳涨到 16 跳）⇒ task-service 的既有用例按「24 跳微任务预算」推进流程
   *   （`flush()` 夹具），包装层一上，9 条生命周期用例在收尾前就断言 ⇒ 全红，
   *   且 jest 因遗留句柄挂死。**执行位的释放语义本身没问题**（父验的根因指认有误）。
   *   现在改成**调用点自带退避环**：数据源仍是 `transport.spawn(...)` 本身，
   *   正常路径**零额外微任务跳**（与 R2 之前逐字同一条路径），只有真撞上瞬时过载才多走退避环。
   */
  const decideTransientOverloadRetry = async (
    task: CharacterTask,
    kind: AgentKind,
    state: TransientOverloadRetryState,
    failure: Extract<TransportEvent, { type: 'error' }>,
    deadlineAt: number,
    signal: AbortSignal | undefined
  ): Promise<
    | { readonly kind: 'retry'; readonly waitMs: number; readonly nextAttempt: number }
    | { readonly kind: 'exhausted'; readonly event: Extract<TransportEvent, { type: 'error' }> }
    | { readonly kind: 'aborted'; readonly event: Extract<TransportEvent, { type: 'error' }> }
  > => {
    const nextAttempt = state.retries + 1;
    const plan = planTransientOverloadBackoff({
      attempt: nextAttempt,
      ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
      random: transientOverloadRandom(),
      ...(transientOverloadOptions.baseMs !== undefined ? { baseMs: transientOverloadOptions.baseMs } : {}),
      ...(transientOverloadOptions.maxWaitMs !== undefined ? { maxWaitMs: transientOverloadOptions.maxWaitMs } : {}),
    });
    /**
     * 次数上限判定（@since task_1797548169606_10 · 修 R1 遗留桩）。
     *
     * R1 把这里写死成 `false` ⇒ 快速失败路径（熔断闸开着时每次重试都是快速失败）
     *   **永不封顶** ⇒ 退避环死循环 ⇒ 终态超时。
     *
     * 口径：`nextAttempt` = 本次将要发起的第几次尝试（1 起算）。
     *   上限 = {@link TRANSIENT_OVERLOAD_MAX_RETRIES}（= 5）次**重试** ⇒
     *   第 6 次尝试时耗尽 ⇒ 失败原因写「第6次尝试」（守卫逐字期望）。
     */
    const overAttemptCap = nextAttempt > TRANSIENT_OVERLOAD_MAX_RETRIES;
    const overBudget = Number.isFinite(deadlineAt) && deadlineAt - Date.now() <= plan.waitMs;
    if (overAttemptCap || overBudget) {
      return {
        kind: 'exhausted',
        event: transientOverloadExhaustedEvent(
          failure,
          state,
          nextAttempt,
          overAttemptCap ? '次数上限' : '超时预算'
        ),
      };
    }
    recorder.step(
      task.id,
      TRANSIENT_OVERLOAD_RETRY_STEP_LABEL,
      `第${nextAttempt}次，等${plan.waitMs}ms后重试`
    );
    logRateLimit(
      `[task-service] 瞬时503退避 kind=${kind} 第${nextAttempt}次 等${plan.waitMs}ms 任务=${task.id}`
    );
    const woke = await transientOverloadSleep(plan.waitMs, signal);
    if (!woke) {
      // 等待期间被中止（受控停止 / 硬超时兜底 abort 了 signal）⇒ **不重试**，
      // 走既有 aborted 收尾（失败原因前缀仍是既有的「已中断：」）。
      return {
        kind: 'aborted',
        event: { type: 'error', message: '瞬时过载退避等待期间被中止', code: 'aborted' },
      };
    }
    state.retries = nextAttempt;
    state.totalWaitedMs += plan.waitMs;
    return { kind: 'retry', waitMs: plan.waitMs, nextAttempt };
  };

  /** 包装 actual run：无论成功、失败或 abort，都先解除 active 句柄再唤醒停止方。 */
  const runTask = async (
    task: CharacterTask,
    character: CharacterView,
    kind: AgentKind
  ): Promise<'awaiting' | 'settled'> => {
    const active = trackActiveRun(task);
    try {
      return await runTaskInner(task, character, kind);
    } finally {
      activeRuns.delete(task.characterId);
      stopTimeoutReaperSweeperIfIdle();
      active.finish();
    }
  };

  /** 一轮任务执行的完整生命周期（守门已过）；返回 'awaiting' = 挂起占位（task_049）。 */
  const runTaskInner = async (
    task: CharacterTask,
    character: CharacterView,
    kind: AgentKind
  ): Promise<'awaiting' | 'settled'> => {
    // queued → running：盖 startedAt、单位忙闲派生、发 task.started（事件回环落 running 快照）。
    const started = manager.startTask(task.id);
    if (!started) return 'settled'; // 状态没走动（任务被收尾/不存在）—— 不执行也不重试，防守即可
    // 会话埋点（@since v3.46，task_105）：任务开工 —— 建 task_run 会话 + 记 task_started。
    // 放在 startTask 之后：状态没走动就没有"这单跑过"可言，不建会话。
    recorder.begin({ taskId: task.id, characterId: task.characterId, prompt: task.prompt });
    // @会话引用（@since v3.49，task_107）：任务指令里的 `@session_<id>` → 解析 → 注入块。
    //   引用不存在 / 写法不合法 → **如实报错、任务失败**（不进 transport）：
    //   用户交代的是"接着那场会话做"，拿不到那份上下文还照跑 = 答非所问。
    const references = resolveSessionReferences(task.prompt, deps.references);
    if (!references.ok) {
      // 失败收尾走既有路径（failTask → task.failed 事件 → settle → 会话记 failed 事件），
      // 与守门拦截同一处置：不自己另写一条收尾（那样会与事件路径记两遍）。
      manager.failTask(task.id, references.reason ?? '引用的会话无法解析');
      return 'settled';
    }
    // 引用留痕（@since v3.49，task_107）：本任务的 task_run 会话各记一条 'reference' 事件。
    for (const targetSessionId of references.targetIds) {
      recorder.reference(task.id, targetSessionId);
    }
    const planFirst = personaPlanFirst(character.persona.trim());
    // @since v3.11（task_155）标题待生成？—— 任务单标题还是占位「生成中…」时，
    //   向 worker 要一个标题（它在第一轮回报里给），拿到后写回任务单。
    const missionId = task.missionId ?? null;
    const titlePending = missionId !== null && deps.missionTitle?.(missionId) === MISSION_TITLE_PENDING;
    let titleApplied = false;
    /** 标题回写（@since v3.11，task_155）：首轮回报给出标题 → 写回任务单（只写一次）。 */
    const applyGeneratedTitle = (text: string, final = false): void => {
      if (titleApplied || !titlePending || missionId === null) return;
      // 流式期要等首行完整（出现换行）；收尾时输出已定稿，不再等。
      if (!final && !text.includes('\n')) return;
      const title = extractGeneratedTaskTitle(text);
      if (!title) return;
      titleApplied = true;
      writeGeneratedTitle(missionId, title);
    };
    let output = '';
    // task_049：计划轮要记 session id（批准后同 session 续发）。
    // steer S1（mission_1796770596115_10）：常规任务也记 —— 所有任务的会话 id 都落库（rememberTaskSessionId）。
    const restartResume = restartResumeMarkerOf(task);
    let sessionId: string | null = restartResume?.sessionId ?? null;
    let sawSessionEvent = false;
    const sourceCwd = resolveDispatchCwd(cwdProvider, logger, character.id, task.instanceId ?? undefined);
    let workspaceLease: TaskWorkspaceLease | null = null;
    if (restartResume?.workspaceLeaseRef) {
      const restored = await restoreTaskWorkspaceLease(restartResume.workspaceLeaseRef);
      if (!restored.ok) {
        manager.failTask(task.id, restored.reason);
        return 'settled';
      }
      workspaceLease = restored.lease;
      recorder.step(task.id, '工作区已恢复', `${workspaceLease.branch} @ ${workspaceLease.cwd}`);
    } else if (task.workspace) {
      if (!deps.workspaceLifecycle || !sourceCwd) {
        manager.failTask(task.id, '任务声明了隔离工作区，但当前执行环没有项目根或 worktree 托管器');
        return 'settled';
      }
      try {
        workspaceLease = await deps.workspaceLifecycle.prepare({
          taskId: task.id,
          sourceCwd,
          workspace: task.workspace,
          ...(task.referenceFiles !== undefined ? { referenceFiles: task.referenceFiles } : {}),
        });
        recorder.step(task.id, '工作区已创建', `${workspaceLease.branch} @ ${workspaceLease.cwd}`);
      } catch (error) {
        manager.failTask(task.id, `隔离工作区创建失败：${describe(error)}`);
        return 'settled';
      }
    }
    const cwd = workspaceLease?.cwd ?? sourceCwd;
    // —— 工作区活动事实回填（@since task_1798415958456_27 · 需求①）——
    //   租约已定形（恢复了 / 新建了 / 声明了但托管器缺席已提前 return ⇒ 这里必非 null 路径的定形点）。
    noteRunWorkspacePath(task, workspaceLease?.cwd ?? null);
    // persona 每次内嵌（开机续接也沿用同一信封）；plan-first 追加计划指令（见文件头）。
    // task_053：同样附战场现状块（每任务一次；快照取件异常吞掉不绑架任务）。
    // task_107：@会话引用块插在 persona 之后、战场现状块之前（上下文头部）。
    // task_170（M0-06）：项目契约块与战场现状块**同一注入点**（这里取一次快照）——
    //   独立标签（不嵌进战场现状块内）、位置在角色设定之后、引用会话之前；**只在首发注入**
    //   （续发路径 buildResumedTaskPrompt 不传 ⇒ 续段 prompt 不含项目块）。
    // task_1796751133278_9：拼装放在租约准备**之后** —— 【任务工作区】块要写租约里的绝对路径
    //   与分支，租约没准备好之前拼不出来；上面两个租约失败分支 failTask 后直接 return，不拼 prompt。
    // task_1797477892077_1：上下文头 = 战场现状块 + 备忘录块（两块并列、各自独立开关；
    //   备忘录块的可见性矩阵在渲染层裁定：系统级不进块、项目级只进 audience=worker、任务级进块）。
    // 本轮执行身份（@since task_1798430768293_14）：车道预热改道会**换车道 / 换承接角色**（换池重拉）；
    //   声明在 steer 续轮之前 ⇒ 续轮跟着**实际在跑的那条车道**走（此前续轮闭包只认首发 kind：改道后
    //   一追加重启指令就回到死掉的池 —— 与改道的初衷背道而驰）。
    let roundKind = kind;
    let roundCharacter = character;
    /**
     * 拼本轮派单信封（@since task_1798430768293_14）—— 人设 / 引用块 / 项目块 / 战场块**只算一次**，
     *   只有【任务工作区】块按**执行中的 CLI 种类**展开（dsh = 仅快照交付，提示词不同）⇒ 改道换了
     *   CLI 种类时重拼一次，正文其余部分逐字不变。
     */
    const dispatchContextBlock = buildDispatchContextBlock(character.id, task.id, task.instanceId);
    const projectBlock =
      resolveProjectContextBlock(deps.provideProjectContext, logger, character.id) || undefined;
    const promptFor = (execKind: AgentKind): string =>
      buildTaskPrompt(
        character,
        task.prompt,
        dispatchContextBlock,
        references.block.length > 0 ? references.block : undefined,
        {
          askTitle: titlePending,
          projectBlock,
          workspaceBlock: workspacePromptBlockOf(task.id, workspaceLease, execKind === 'dsh'),
        }
      );
    let prompt = promptFor(roundKind);

    /**
     * 记一条「输出活动」会话埋点（@since task_1797232279463_33）——
     *   why：worker 的 stdout / stderr 此前**不落会话事件** ⇒ 干着活看起来像挂死（见常量注释）。
     *   口径：**按时间节流**（每 OUTPUT_ACTIVITY_EVENT_INTERVAL_MS 最多一条）+ 累计字数；
     *   **起步窗口内不记**（短任务的事件序列与改动前逐字一致）。
     */
    const runStartedAt = Date.now();
    let lastOutputActivityAt = runStartedAt;
    const noteOutputActivity = (accumulated: string): void => {
      const now = Date.now();
      if (now - runStartedAt < OUTPUT_ACTIVITY_EVENT_INTERVAL_MS) return;
      if (now - lastOutputActivityAt < OUTPUT_ACTIVITY_EVENT_INTERVAL_MS) return;
      lastOutputActivityAt = now;
      recorder.step(task.id, '输出活动', `累计输出 ${accumulated.length} 字`);
      // 运行中产出快照落库（@since task_1797489309069_9，SPEC D2）：同一节流拍 ——
      //   首发 + steer 续轮两条回路都经这里，读口运行中可见（两处调用点零改动）。
      persistRunningOutputSnapshot(task.id, accumulated);
    };

    /**
     * 空闲看门狗的**零产出账**（@since task_1798130490415_29 · 事故 task_1798062788683_1）——
     *   连续零产出豁免到顶 ⇒ 强制判死（idle_timeout）。
     *
     * 口径（判死能力从不让渡，**只收紧面不改宽面**）：
     *   - 「有产出」= 三者任一：① 输出事件（服务侧看到的 message）；② 工作区文件变更
     *     （传输层在工作区有新提交那一支报豁免 ⇒ 回执不带探活段 ⇒ 视作有产出）；
     *     ③ 会话事件流推进（回执的探活结论 `aliveBy === 'session-events'` = 日志在长）；
     *   - 三者皆无 ⇒ 本拍是**零产出豁免** ⇒ 连续计数 +1；
     *   - 连续计数到顶（{@link IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS}）后的下一次零产出豁免
     *     ⇒ 走既有停止链收尸（abort ⇒ runtime 杀树 ⇒ exit 143），结算口径 `idle_timeout`。
     *
     * why 要在服务侧再记一本账（传输层已有一层）：传输层的封顶按**体制**分档 ——
     *   缺省体制有连豁上限，**车道体制只认顺延总时长预算**（千问/缓冲型通道那条）⇒
     *   事故单（openclaw 型、车道体制）连顺延 8 拍、36 分钟才判死。
     *   服务侧这一本账**与体制无关**：零产出的豁免连坐 ≤2 次 ⇒ 第 3 次强制收尸。
     *
     * why 不改传输层的判死契约：本账只在**服务侧**触发既有停止链，
     *   传输层的 terminate('idle_timeout') 路径与死亡来源链结构一个字没动。
     */
    let idleZeroProductionStreak = 0;
    /** 本拍之前有没有产出（输出事件）—— 每拍看门狗回执后归零。 */
    let idleProducedSinceCheck = false;
    /** 服务侧零产出账是否已经触发过强制判死（幂等：只收一次）。 */
    let idleForcedKill = false;

    /**
     * 空闲看门狗的裁决回执 → 记成会话事件（@since task_1797232279463_33）——
     *   why：看门狗此前只往传输层日志写一行，任务会话面看不到 ⇒ 静默期不可观测。
     *   口径：**只报事实**（静默时长 / 主进程死活 / 活跃子进程数 / 裁决），
     *   裁决本身仍归传输层（这里不改、不放宽容忍）。
     */
    const onIdleCheck = (info: IdleCheckInfo): void => {
      noteRunPid(task, info.pid);
      recorder.step(
        task.id,
        '空闲看门狗检查',
        `静默 ${Math.round(info.silenceMs)}ms；主进程${info.rootAlive ? '仍活' : '已死'}` +
          `；活跃子进程 ${info.activeChildren}` +
          `；裁决 ${info.action === 'kill' ? '判死 idle_timeout' : '豁免顺延'}`
      );
      // —— 零产出账（@since task_1798130490415_29）——
      //   只有「豁免顺延」才进账（判死那一拍已经结束了，无需再记）；
      //   冷启动宽限窗（warming）不是豁免（挂载中 ≠ 死亡）⇒ 不进账。
      if (info.action !== 'exempt' || info.warming !== undefined) return;
      const produced =
        // 工作区新提交那一支：回执不带探活段 ⇒ 提交本身就是产出。
        info.liveness === undefined ||
        // 输出事件（服务侧看到的 message）。
        idleProducedSinceCheck ||
        // 会话事件流推进 = 日志在长（②级探活判活）。
        info.liveness.aliveBy === 'session-event';
      const next = advanceIdleZeroProduction({
        previousStreak: idleZeroProductionStreak,
        produced,
      });
      idleZeroProductionStreak = next.streak;
      idleProducedSinceCheck = false;
      if (!next.forcedKill || idleForcedKill) return;
      idleForcedKill = true;
      recorder.step(
        task.id,
        '空闲看门狗强制收尸',
        `连续 ${next.streak} 次零产出豁免（上限 ${IDLE_ZERO_PRODUCTION_MAX_EXEMPTIONS}）` +
          `—— 零产出 + 活子进程不再顺延，判死 idle_timeout`
      );
      // 走既有停止链：abort ⇒ runtime 杀整棵进程树（SIGTERM ⇒ exit 143）⇒ error 事件回来。
      activeRuns.get(task.characterId)?.controller.abort(new Error('空闲超时：零产出豁免连坐到顶'));
    };

    /**
     * 可中止的等待（投递层排队退避用，steer-race-queue R4）—— 实现已上提到服务闭包层
     *   （`abortableSleep`，@since task_1797546021157_1：瞬时过载退避也要用同一份）。
     */

    /**
     * steer 续轮（steer S2）：当前轮被「追加指令」中止后，在**同一作用域**续一轮 ——
     * 租约 / cwd / 首发拼装都在手；托管工作区只在续轮收尾时 settle 一次（中止的那一轮不算失败）。
     */
    const runSteerRound = async (steer: SteerRequest, partialOutput: string): Promise<'settled'> => {
      const roundPrompt = steer.mode === 'resume'
        ? buildSteerResumePrompt(steer.by, steer.instruction)
        : `${prompt}\n\n${buildSteerRestartBlock(steer.by, steer.instruction, partialOutput)}`;
      // 续轮要有自己的执行现场（首轮的 AbortSignal 已经 abort 了）。
      const round = trackActiveRun(task);
      let roundOutput = '';
      let roundSawSessionEvent = false;
      // 投递层排队簿记（steer-race-queue R4）：busy 拒绝 ⇒ 有界退避后**同一作用域重投同一条
      // 指令**；null = 还没进过排队（首投）。
      let wait: TaskDeliveryQueueWait | null = null;
      /** 瞬时过载退避的轮次状态（@since task_1797546021157_1）—— 跨「重投」不重置计数。 */
      const steerRetryState = createTransientOverloadRetryState();
      /**
       * 待上送的**合成事件**（@since task_1797551191227_17_17）—— 退避环裁决出来的
       *   （耗尽 / 等待期间被中止）。非 null 时本轮数据源是它，而不是 transport。
       */
      let syntheticEvent: TransportEvent | null = null;
      try {
        // 续轮跟着**执行中的车道**走（@since task_1798430768293_14）：首发改道后 kind / 模型 / 车道画像
        //   都按 roundKind / roundCharacter 取（此前闭包只认首发 kind ⇒ 改道后一追加重启指令就回死池）。
        const transport = transportFor(roundKind, task.id, undefined, roundCharacter.model ?? null);
        // 车道画像（@since task_1797493732943_7）：续轮与首发同一车道口径（idle 窗口展开见 spawn 参数）。
        const steerLane = laneOfCharacter(roundCharacter.id, roundKind);
        // 续轮换新进程（@since task_1797371362163_5）：续轮是**新的 spawn** ⇒ idle / wall-clock
        //   都按轮计时、随本轮 spawn 重新武装（mission-governance 口径）。沿用首轮的
        //   「执行开始」事件名留痕，会话面读「执行开始 → … → 执行开始」即知换轮边界 ——
        //   否则换轮进程毫无开工痕迹（6258 缺口）。
        recorder.step(task.id, '执行开始', `agent=${roundKind}；追加指令续轮 mode=${steer.mode}`);
        recorder.step(task.id, '追加指令后续一轮', `mode=${steer.mode}`);
        // 重投环（有界）：busy 判定命中或已在排队现场 ⇒ 按模块节奏退避后重投；窗口耗尽或
        // 等待中被 abort ⇒ 跳出（耗尽退回受理表 / abort 走既有收尾）。其余路径全部 return。
        redelivery: for (;;) {
          let redeliverRequested = false;
          /** 本轮撞上的瞬时过载（吞掉不上送 —— 交给退避环裁决）。 */
          let transientFailure: Extract<TransportEvent, { type: 'error' }> | null = null;
          /**
           * 本轮的数据源（@since task_1797551191227_17_17）：正常轮 = `transport.spawn(...)` 本身
           *   （**不加任何生成器包装** ⇒ 正常路径的微任务跳数与 R2 之前逐字相同）；
           *   合成轮 = 退避环裁决出来的单事件流（耗尽 / 等待期间被中止）。
           */
          // run 上下文（@since S4）：**每次派发**一个 runId（重拉 = 新的一次派发 ⇒ 新 runId；
          //   每个 runId 内的 seq 从 1 连续递增 —— 见本文件「run 上下文」小节口径 ②）。
          const steerRunId = nextRunId();
          const steerRun = beginRun(task, roundKind, steerRunId);
          // —— 活性锚清零（@since task_1798219214484_41）：换轮 = 换进程 ⇒ 上一轮出过声不算这一轮。
          resetRunOutputActivity(task);
          const source =
            syntheticEvent !== null
              ? singleEventStream(syntheticEvent)
              : transport.spawn(roundPrompt, {
                  // resume 续接会话 id（@since task_1798483731413_34 · 双写者防损）：受理判定
                  //   已按两级台账验活；这里再回退一发拉起台账（受理 → 续轮之间被清理的窄窗兜住）。
                  sessionId:
                    steer.mode === 'resume'
                      ? (taskSessionIds.get(task.id) ?? taskLaunchSessionIds.get(task.id) ?? null)
                      : null,
                  signal: round.controller.signal,
                  ...executionOptionsFor(task, steerLane),
                  runId: steerRunId,
                  // 车道画像 idle 窗口（@since task_1797493732943_7）：与首发同一优先级链
                  //   （任务值 > 车道值 > deps > 不启用）；键缺省不设 = 行为不变。
                  ...(task.idleTimeoutMs === undefined && steerLane?.idleTimeoutMs !== undefined
                    ? { idleTimeoutMs: steerLane.idleTimeoutMs }
                    : {}),
                  // 车道画像静默思考期宽限（@since task_1798219418614_44 · R2）：车道值 > 服务级缺省。
                  ...(steerLane?.thinkingGraceMs !== undefined
                    ? { thinkingGraceMs: steerLane.thinkingGraceMs }
                    : {}),
                  onIdleCheck,
                  // 拉起会话回执喂台账（@since task_1798483731413_34 · 双写者防损）：
                  //   steer 判定的第②级证据源（每轮都喂 —— steer 续轮若又被 steer，判定靠它）。
                  onLaunchSessionId: (sessionId) => noteTaskLaunchSessionId(task.id, sessionId),
                  // 墙钟续期句柄登记（steer 延时模式）：延长受理后，在飞轮次的计时器跟着新期限重排。
                  onWallClockArmed: wallClockRegistrarFor(task),
                  cwd,
                  executionEnvironment: workspaceLease?.executionEnvironment ?? {},
                  // 挂载任务的工作区段（@since task_1797277180972_7）：看门狗的 git 提交活性信号源。
                  workspace: workspaceSegmentOf(workspaceLease),
                  model: roundCharacter.model ?? null,
                  referenceFiles: task.referenceFiles,
                });
          for await (const event of source) {
            // run 回执观测（@since S4）：受理 / 完成两态 + seq 跨度（**先观测**：瞬时过载那条
            //   error 也是本轮事件，回执要如实记它出过错；再走既有分支）。
            steerRun.observe(event);
            if (syntheticEvent === null && isTransientOverloadEvent(event)) {
              // 瞬时过载 ⇒ 这一轮**不上送**（由退避环处置：要么重拉，要么带累计证据上送）。
              transientFailure = event;
              continue;
            }
            if (event.type === 'message') {
              // 投递结局（task_1797364262794_1）：CLI 真接了这条指令（吐文本）⇒ delivered。
              settleSteerDeliveryOutcome(task.id, 'delivered');
              roundOutput += event.text;
              emitChunk(task.characterId, event.text);
              // —— 活性锚只认**有信息量**的输出（@since task_1798406627999_3）——
              //   进度点 / 纯标点（`.` / `…`）⇒ 不推进活性锚 ⇒ 既不续 idle 窗口，
              //   也不满足活跃续期条件（判据单源：cli-transport/output-informative）。
              const steerInformativeChars = informativeOutputChars(event.text);
              noteRunOutputActivity(task, Date.now(), steerInformativeChars); // 活性锚（@since task_1798219214484_41）：巡检判「idle 检测通过」用
              if (steerInformativeChars > 0) {
                noteOutputActivity(roundOutput); // 输出活动上会话面（@since task_1797232279463_33）
              }
              applyGeneratedTitle(roundOutput); // 标题回写与首轮同一口径（续轮往往是第一份完整回报）
              continue;
            }
            if (event.type === 'session') {
              roundSawSessionEvent = true;
              // 投递结局（task_1797364262794_1）：CLI 真接了（回报会话 id）⇒ delivered。
              settleSteerDeliveryOutcome(task.id, 'delivered');
              rememberTaskSessionId(task.id, roundKind, event.sessionId);
              continue;
            }
            if (event.type === 'done') {
              if (syntheticEvent === null) {
                reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
              }
              if (event.silentExit && !roundSawSessionEvent) {
                reportTransportError(roundKind, 'cli_error');
                recorder.outputTail(task.id, roundOutput);
                await failTaskWithRescue(
                  task,
                  silentExitFailureText(event.silentExit),
                  cwd,
                  workspaceLease,
                  undefined,
                  'cli_error',
                );
                return 'settled';
              }
              if (event.sessionId !== null) rememberTaskSessionId(task.id, roundKind, event.sessionId);
              applyGeneratedTitle(roundOutput, true); // 收尾前把生成标题落上去（终态不再改写）
              let fullText = roundOutput.length > 0 ? roundOutput : '（任务完成，无文本输出）';
              recorder.outputTail(task.id, roundOutput);
              if (workspaceLease) {
                const settledOutput = await settleCompletedTaskWorkspace(task, workspaceLease, fullText, cwd);
                if (settledOutput === null) return 'settled';
                fullText = settledOutput;
              }
              completeTaskAndSettle(task, fullText, roundOutput);
              return 'settled';
            }
            if (event.type === 'error') {
              if (syntheticEvent === null) {
                reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
              }
              // 续轮里又被追加指令 ⇒ 再续一轮（同一时刻仍只有一条在途）。
              const next = takeSteerRequest(task.id, event, task.characterId);
              if (next) return runSteerRound(next, roundOutput);
              // —— 投递层排队语义（steer-race-queue R4，事故 task_1797355588435_1）——
              // busy 指纹命中（或已在排队现场）⇒ 不判死：按模块节奏有界退避后重投同一条指令。
              const plan = planDeliveryRedelivery(wait, event);
              if (plan.redeliver) {
                if (wait === null) {
                  wait = new TaskDeliveryQueueWait();
                  recorder.step(task.id, TASK_DELIVERY_QUEUED_STEP_LABEL, `code=${event.code}`);
                  // 投递结局（task_1797364262794_1）：首投被 busy 拒、进等待队列 ⇒ queued。
                  settleSteerDeliveryOutcome(task.id, 'queued');
                }
                if (!wait.hasBudget) {
                  // 窗口耗尽：指令退回受理表（同 mode 原样入表）待下一拍重投，**绝不判死** ——
                  // 任务保持 running，不进失败收尾；下一拍 = 既有 steer 接手链再起的续轮。
                  // 受理表里已有更新的请求（等待期间被再追加）时让位，不覆盖。
                  recorder.step(task.id, TASK_DELIVERY_GIVE_UP_STEP_LABEL, `attempts=${wait.attemptCount}`);
                  // 投递结局（task_1797364262794_1）：重投窗口耗尽、退回受理表 ⇒ bounced。
                  settleSteerDeliveryOutcome(task.id, 'bounced');
                  if (!steerRequests.has(task.id) && !stopRequestOf(task.id)) {
                    steerRequests.set(task.id, steer);
                  }
                  return 'settled';
                }
                const woke = await abortableSleep(wait.nextDelay(), round.controller.signal);
                if (!woke) {
                  // 等待被 abort（stop / 再追加 / 硬超时兜底）：排队现场放弃，按既有 aborted
                  // 链收口 —— 先让再追加的请求接手（与 error{aborted} 事件到达同一处置），
                  // 没有就按 aborted 收尾（stop 原因进失败文案，既有口径逐字）。
                  const nextAfterWake = takeSteerRequest(task.id, { code: 'aborted' }, task.characterId);
                  if (nextAfterWake) return runSteerRound(nextAfterWake, roundOutput);
                  reportTransportError(roundKind, 'aborted');
                  recorder.outputTail(task.id, roundOutput);
                  await failTaskWithRescue(
                    task,
                    transportFailureText(task.id, { code: 'aborted', message: event.message }),
                    cwd,
                    workspaceLease,
                    undefined,
                    'aborted',
                  );
                  return 'settled';
                }
                if (!wait.hasBudget) {
                  // 预算约束投递动作：第 12 次退避醒来后窗口已关 ⇒ 不再向 CLI 投下一次，
                  // 就地按耗尽收口（指令退回受理表，任务保持 running）。spawn 总数 = 首投 + 12 重投。
                  recorder.step(task.id, TASK_DELIVERY_GIVE_UP_STEP_LABEL, `attempts=${wait.attemptCount}`);
                  // 投递结局（task_1797364262794_1）：预算关窗、退回受理表 ⇒ bounced。
                  settleSteerDeliveryOutcome(task.id, 'bounced');
                  if (!steerRequests.has(task.id) && !stopRequestOf(task.id)) {
                    steerRequests.set(task.id, steer);
                  }
                  return 'settled';
                }
                redeliverRequested = true;
                break; // 跳出 for-await ⇒ 重投同一条指令（同 prompt / 同 sessionId 语义）
              }
              reportTransportError(roundKind, event.code);
              // —— R5 留证（task_1797332800898_54）：死亡来源链进会话 step ——
              //   与 task_268 限流留证同型：独立通道、失败原因正文逐字不变；
              //   链文本在传输层已收口 ≤ 200 码点（core step detail 上限），这里原样落盘。
              if (event.deathChain !== undefined) {
                recorder.step(task.id, DEATH_SOURCE_CHAIN_LABEL, event.deathChain);
              }
              recorder.outputTail(task.id, roundOutput);
              await failTaskWithRescue(
                task,
                transportFailureText(task.id, event),
                cwd,
                workspaceLease,
                rateLimitFailureOf(event),
                event.code,
              );
              return 'settled';
            }
            // 其它事件种类（工具回执等）：任务结果只收 message 文本，原样忽略。
          }
          // 合成事件已上送 ⇒ 本轮收工（不再重投）。
          if (syntheticEvent !== null) break redelivery;
          // —— 瞬时过载退避环（@since task_1797551191227_17_17）——
          if (transientFailure !== null) {
            const decision = await decideTransientOverloadRetry(
              task,
              roundKind,
              steerRetryState,
              transientFailure,
              transientOverloadBudgetDeadlineAt(task),
              round.controller.signal
            );
            if (decision.kind === 'retry') {
              roundOutput = ''; // 重拉的是同一轮 ⇒ 上一轮的残片不算数
              continue redelivery;
            }
            syntheticEvent = decision.event; // 合成事件上送（走既有失败收尾）
            continue redelivery;
          }
          // for-await 流尽只可能发生在重投裁决路径（busy 跳出）⇒ 回环重投；
          // 防御性兜底（流尽且没裁决）照既有口径收尾。
          if (redeliverRequested) continue redelivery;
          break redelivery;
        }
        recorder.outputTail(task.id, roundOutput);
        await failTaskWithRescue(task, 'transport 事件流异常结束（无 done 事件）', cwd, workspaceLease);
      } catch (error) {
        recorder.outputTail(task.id, roundOutput);
        await failTaskWithRescue(
          task,
          taskErrorText('cli_error', describe(error)),
          cwd,
          workspaceLease,
          undefined,
          'cli_error',
        );
      } finally {
        activeRuns.delete(task.characterId);
        stopTimeoutReaperSweeperIfIdle();
        round.finish();
      }
      return 'settled';
    };

    try {
      // 熔断钩子体提成本地工厂（@since task_1797989290139_1）：启动崩溃**改道**要按新车道
      //   重包一份 transport（钩子文案里的 agent=… 跟车道走）；首发路径逐字不变。
      const transportHooksFor = (laneKind: AgentKind): BreakerSpawnHooks => ({
        // 会话埋点（@since v3.46，task_105）：关键节点一 —— 执行启动。
        // @since task_1797157995870_15：**记在准入通过之后**（闸的裁决落地那一刻）——
        //   熔断快速失败的任务**根本没拉起进程**，那时记「执行开始」是假话
        //   （真机 2026-12-07 12:28：session.log 记着「执行开始 agent=kimi」，进程压根没起）。
        //   真实拉起的任务**顺序不变**：「执行开始」仍是第一条 step。
        onAdmitted: () => {
          recorder.step(task.id, '执行开始', `agent=${laneKind}`);
          // 角色级模型绑定（@since task_254_02）：承接角色绑了模型、但这家 CLI **不支持指定模型**
          //   ⇒ 任务**照常执行**（不因此失败、不改入参），但把「绑定没生效」这件事**说出来**
          //   （一条 step 埋点，与「执行开始」同一种事件）。
          //   只在**首次执行**这一处发 ⇒ 每条任务自然最多一条（续段执行那一处不发）。
          if (character.model && !MODEL_FLAG_KINDS.includes(laneKind)) {
            recorder.step(
              task.id,
              '模型绑定未生效',
              `已绑定模型 ${character.model}，但 ${laneKind} 的 CLI 不支持指定模型，按默认模型执行`
            );
          }
        },
        // 熔断快速失败：进程**没有**拉起 ⇒ 会话里如实记这一条，不记「执行开始」。
        onFastFail: (admission) => {
          recorder.step(
            task.id,
            '未拉起进程（熔断快速失败）',
            `agent=${laneKind}；${admission.message ?? '上游限流，通道已熔断'}`
          );
        },
        // @since task_1797270673953_105：半开试通位被占 ⇒ **原地等**（不判死、不连坐编组任务）。
        //   会话里如实记这一条（进程同样没拉起，但它没死 —— 等通道恢复后自动续跑）。
        onDefer: (admission) => {
          recorder.step(
            task.id,
            '未拉起进程（熔断试通位占用，等待放行）',
            `agent=${laneKind}；${admission.message ?? '通道正在试通，等待放行'}`
          );
        },
        // 只有**首发**这一路等（派单口径：half-open 期间的 assign 不再烧单）；
        //   冷却期内的快速失败、pull / 续段路径的既有语义**逐字不动**。
        waitForProbeSlot: true,
      });
      let transport = transportFor(roundKind, task.id, transportHooksFor(roundKind), roundCharacter.model ?? null);
      // —— 车道预热探针 + 池级改道环（@since task_1797483518554_3 · task_1798430768293_14）——
      //   车道闲置超过阈值 ⇒ **首单派前**先发 1-token ping 等端点挂载完成，**再**放正式 spawn。
      //   预热失败 / 超时 ⇒ **池级故障**（@since task_1798430768293_14 · mission_1798419025184_65）：端点死了，
      //   不是这条任务的错 ⇒ 同一任务按**现行熔断优先级**改派下一可用池（池序 / 熔断窗 / 观察态 / 凭据门全部
      //   复用启动崩溃改道那一套，见 laneFailoverTarget），每次改道留一条 `lane_failover` 事件；
      //   同任务最多改道 LANE_FAILOVER_MAX 次，连续 3 池全死才 failed（原因聚合全部死因）。
      //   · 钉死单（显式硬池约束）不改道；没有可改道的目标 ⇒ 第一池就死也照旧 failed（既有口径）；
      //   · **降级放行改显式 opt-in**（@since task_1797807603173_21：派单参数 / dispatch-policy 配置
      //     任一层为 true 才放行）—— 运维显式说「预热失败也放行」⇒ 照旧在本车道放行，不进改道链。
      let taskLane = laneOfCharacter(roundCharacter.id, roundKind);
      /** 改道链上已死的池（车道键 → 死因）；顺序 = 死亡顺序。 */
      const laneDeaths: LaneFailoverDeath[] = [];
      /** 已试过的承接角色（原角色 + 改道过的目标）—— 试过的不重试。 */
      const laneTriedCharacterIds = new Set<string>([task.characterId]);
      /** 改道链停止的原因（终态 failed 的原因里点名；放行路径不用）。 */
      let laneFailoverStop: LaneFailoverStop | null = null;
      /** 本车道预热结果（null = 本车道不预热 / 不闲置）。 */
      let warmup: LaneWarmupRun | null = null;
      for (;;) {
        warmup = await warmupLaneIfIdle({
          lane: taskLane,
          kind: roundKind,
          model: roundCharacter.model ?? null,
          signal: activeRuns.get(task.characterId)?.controller.signal,
          note: (label, detail) => recorder.step(task.id, label, detail),
        });
        if (warmup === null || warmup.disposition !== 'reject') break;
        // —— 这一池死了：记死因，找下一池 ——
        laneDeaths.push({
          lane: taskLane?.lane ?? '未知车道',
          detail: warmup.outcome.detail,
          ...(warmup.outcome.failureCode !== undefined ? { failureCode: warmup.outcome.failureCode } : {}),
        });
        // 上限判在钉死 / 候选之前：改道次数到顶就是到顶（原因里点名「limit」，不混成「没人可改」）。
        if (laneDeaths.length > LANE_FAILOVER_MAX) {
          laneFailoverStop = 'limit';
          break;
        }
        if (laneFailoverPinned(task)) {
          laneFailoverStop = 'pinned';
          logger(
            `[task-service] 任务 ${task.id} 带硬池约束（poolHint=${JSON.stringify(task.poolHint ?? [])}）⇒ 车道 ${taskLane?.lane ?? '未知车道'} 预热失败**不改道**（钉死单），照常 failed`
          );
          break;
        }
        const target = laneFailoverTarget(task, laneDeaths, laneTriedCharacterIds);
        if (target === null) {
          laneFailoverStop = 'no-candidate';
          break;
        }
        const targetProfile = deps.getState().characters.find((item) => item.id === target.characterId);
        if (targetProfile === undefined || targetProfile.agentKind == null) {
          // 候选判据刚过就找不到档案（快照换了）⇒ 如实停：不猜一个车道硬派。
          laneFailoverStop = 'no-candidate';
          break;
        }
        const attempt = laneDeaths.length; // 第几次改道（第 1 池死 ⇒ 第 1 次改道）
        recorder.step(
          task.id,
          LANE_FAILOVER_STEP_LABEL,
          laneFailoverStepText({ from: laneDeaths[laneDeaths.length - 1]!, to: target, attempt })
        );
        logger(
          `[task-service] 车道 ${taskLane?.lane ?? '未知车道'} 预热失败（池级故障）⇒ 改道角色 ${target.characterId}` +
            `（${target.kind}，${target.pool !== undefined ? `池 ${target.pool}` : '池未登记'}）；` +
            `第 ${attempt}/${LANE_FAILOVER_MAX} 次改道（死因=${warmup.outcome.failureCode ?? 'unknown'}）`
        );
        // 路由换了 ⇒ 模型切换事件**不可静默**（与降级放行 / 熔断改道同一口径；实跑以回执为准）。
        const switched = resolveModelSwitch({
          taskId: task.id,
          at: Date.now(),
          source: 'breaker_reroute',
          nominalModel: character.model ?? null,
          actualModel: targetProfile.model ?? null,
          kind: target.kind,
          detail: `车道 ${taskLane?.lane ?? '未知车道'} 预热失败（池级故障），按熔断优先级改道角色 ${target.characterId}`,
        });
        if (switched !== null) recordModelSwitch(task.id, switched);
        // 换车道：车位从死池挪到新池（死池的位要腾出来给同池其它角色 —— 它们也该走各自的改道链）；
        //   transport 按新 CLI 种类重包（熔断闸与钩子文案都跟车道走）；信封的工作区块按新 CLI 种类重拼。
        releaseLaneSlot(task.characterId);
        laneTriedCharacterIds.add(target.characterId);
        roundKind = target.kind;
        roundCharacter = targetProfile;
        taskLane = laneOfCharacter(roundCharacter.id, roundKind);
        occupyLaneSlot(task.characterId, taskLane);
        transport = transportFor(roundKind, task.id, transportHooksFor(roundKind), roundCharacter.model ?? null);
        prompt = promptFor(roundKind);
      }
      if (warmup !== null && warmup.disposition === 'reject') {
        // 拒派（fail-fast，不是 fail-silent）：改道链耗尽 / 钉死不改道 / 没有可改道的目标 ⇒ 任务落 failed，
        //   原因**指名道姓**（每一池的车道名 + 探针给的失败原因，按死亡顺序聚合）—— 值班的人一眼看出
        //   是「第一池就死」还是「改到最后一池才死」。编组照常走既有失败收尾（通道病改道 / 人工复核）：单据不丢。
        const reason =
          laneDeaths.length === 1
            ? laneWarmupRejectReason(laneDeaths[0]!.lane, warmup.outcome)
            : laneFailoverExhaustedReason(laneDeaths, {
                reroutes: laneDeaths.length - 1,
                stop: laneFailoverStop ?? 'limit',
              });
        await failTaskWithRescue(task, reason, cwd, workspaceLease);
        return 'settled';
      }
      // —— 通道降级放行（@since task_1797910368377_15）——
      //   车道预热探针**如实报败**，但按显式 opt-in 放行继续派单 ⇒ 这一轮**没走已验证的通道**
      //   （路由降级）⇒ 必产一条模型切换事件（不可静默；实跑以回执为准）。
      if (warmup !== null && warmup.disposition === 'degrade-allow') {
        const degraded = resolveModelSwitch({
          taskId: task.id,
          at: Date.now(),
          source: 'channel_fallback',
          nominalModel: character.model ?? null,
          actualModel: null,
          kind: roundKind,
          detail: `车道 ${taskLane?.lane ?? '未知车道'} 预热探针报败，按显式 opt-in 降级放行`,
        });
        if (degraded !== null) recordModelSwitch(task.id, degraded);
      }
      // 车道**刚被用过**（这一条正在跑）⇒ 刷新最近使用时刻（下一条不再按「闲置」处理）。
      if (taskLane !== null) laneLastUsedAt.set(taskLane.lane, Date.now());
      // 常规首发仍是新会话；仅开机对账写入 restartResume 标记的任务按落库 session 续接。
      // cwd：派发链的唯一取值点（task_166 / §8 M0-02）—— 取活跃实例的项目根；M0 下为 undefined。
      /** 瞬时过载退避的轮次状态（@since task_1797546021157_1）—— 同一轮里多次重拉共用一份。 */
      const firstRoundRetryState = createTransientOverloadRetryState();
      /**
       * 待上送的**合成事件**（@since task_1797551191227_17_17）—— 退避环裁决出来的
       *   （耗尽 / 等待期间被中止）。非 null 时本轮数据源是它，而不是 transport。
       */
      let syntheticEvent: TransportEvent | null = null;
      // —— 启动崩溃首轮执行环的状态（@since task_1797989290139_1）——
      //   attemptsUsed：0=还没动过；1=同车道重拉已用；2=重拉+改道都已用（词表封顶 2 次）。
      //   rerouted：是否已经改过道（改道过后不再改道）。continue：本轮事件流要**原样重启**。
      //   exhausted：裁决为耗尽 ⇒ 失败原因加「CLI 启动崩溃：」前缀（taskFailureCode 判 boot_crash）。
      let bootAttemptsUsed: 0 | 1 | 2 = 0;
      let bootRerouted = false;
      let bootCrashContinue = false;
      let bootExhausted = false;
      // 本轮的车道与角色（改道时换新 ⇒ 环内 beginRun / spawn 模型 / 失败上报都跟着走）：
      //   roundKind / roundCharacter 已在 steer 续轮之前声明（预热改道环可能已经换过一次）。
      /** 本轮是否已产出过 message（启动崩溃判据的一半：首个输出事件**前**死掉才算）。 */
      let roundProducedOutput = false;
      /** 本轮执行的超时预算到期时刻（退避等待计入这份预算）。 */
      const firstRoundDeadlineAt = transientOverloadBudgetDeadlineAt(task);
      /** 退避等待用的中止信号（与 spawn 的 signal 同源）。 */
      const firstRoundSignal = activeRuns.get(task.characterId)?.controller.signal;
      /**
       * 瞬时过载退避环（@since task_1797551191227_17_17）。
       *
       * why 环在**调用点**而不是包一层生成器：生成器包装层每转发一个事件就多耗微任务跳
       *   （实测 2 事件的流 11 跳 → 16 跳）⇒ 既有生命周期用例的「24 跳预算」不够用 ⇒ 全红。
       *   现在数据源就是 `transport.spawn(...)` 本身 ⇒ 正常路径**零额外开销**。
       */
      for (;;) {
        /** 本轮撞上的瞬时过载（吞掉不上送 —— 交给退避环裁决）。 */
        let transientFailure: Extract<TransportEvent, { type: 'error' }> | null = null;
        // 重拉（瞬时过载 / 同车道重试 / 改道）= 同一轮重跑 ⇒ 上一轮的输出残片与产出标志
        //   都不算数（@since task_1797989290139_1：boot 判据认的是「这一轮」首个输出事件前死掉）。
        //   只有外层环的 continue（重拉路径）会回到这里 ⇒ 正常收尾不经过，口径不变。
        output = '';
        roundProducedOutput = false;
        // —— 终局证据也**按轮清**（@since task_1798054656838_27 · R3）——
        //   重拉路径（瞬时过载 / 同车道重试 / 改道）会回到这一行 ⇒ 上一轮留下的证据不属于这一轮；
        //   收尾面只该看到**最后一轮**的死因，不许把上一轮的根因安到这一轮的零交付上。
        zeroEventTerminalEvidence.delete(task.id);
        /**
         * 本轮的数据源（@since task_1797551191227_17_17）：正常轮 = `transport.spawn(...)` 本身；
         *   合成轮 = 退避环裁决出来的单事件流（耗尽 / 等待期间被中止）。
         */
        // run 上下文（@since S4）：**每次派发**一个 runId（重拉 = 新的一次派发 ⇒ 新 runId；
        //   每个 runId 内的 seq 从 1 连续递增 —— 见本文件「run 上下文」小节口径 ②）。
        const firstRoundRunId = nextRunId();
        const firstRoundRun = beginRun(task, roundKind, firstRoundRunId);
        // —— 活性锚清零（@since task_1798219214484_41）：换轮（含瞬时过载重拉）= 换进程 ⇒
        //   上一轮出过声不算这一轮。
        resetRunOutputActivity(task);
        const source =
          syntheticEvent !== null
            ? singleEventStream(syntheticEvent)
            : transport.spawn(prompt, {
                sessionId: restartResume?.sessionId ?? null,
                signal: activeRuns.get(task.characterId)?.controller.signal,
                ...executionOptionsFor(task, taskLane),
                // run 上下文（@since S4）：派单侧生成的 runId（本轮注入 ⇒ 事件带 runId + seq）。
                runId: firstRoundRunId,
                // 车道画像 idle 窗口（@since task_1797493732943_7）：优先级
                //   任务显式值 > 车道画像 > 服务级 deps > 缺省不启用 —— 任务值已在
                //   executionOptionsFor 里展开，这里只在「任务没点名」时补车道值（不覆盖任务值）；
                //   非车道角色 / 没配 ⇒ 这个键不存在 ⇒ 看门狗口径逐字不变。
                ...(task.idleTimeoutMs === undefined && taskLane?.idleTimeoutMs !== undefined
                  ? { idleTimeoutMs: taskLane.idleTimeoutMs }
                  : {}),
                onIdleCheck,
                // 拉起会话回执喂台账（@since task_1798483731413_34 · 双写者防损）：
                //   steer 判定的第②级证据源（重启续跑轮：重启后 taskSessionIds 恒空，
                //   活写者证据只有这一条路）。
                onLaunchSessionId: (sessionId) => noteTaskLaunchSessionId(task.id, sessionId),
                // 墙钟续期句柄登记（steer 延时模式）：延长受理后，在飞轮次的计时器跟着新期限重排。
                onWallClockArmed: wallClockRegistrarFor(task),
                cwd,
                executionEnvironment: workspaceLease?.executionEnvironment ?? {},
                // 挂载任务的工作区段（@since task_1797277180972_7）：看门狗的 git 提交活性信号源。
                workspace: workspaceSegmentOf(workspaceLease),
                // 角色级模型绑定（@since task_254_02）：承接角色的档案模型**原样**交给 adapter
                //   映射成各家 CLI 旗标（传输层不解释、不校验）。
                //   缺省 = 不指定（`null` ⇒ adapter 一个旗标都不加，CLI 用自己的默认模型）。
                //   同一条任务从头到尾用同一个模型（首次执行与续段执行同一口径）。
                //   启动崩溃改道例外（@since task_1797989290139_1）：模型跟着**新角色**的档案走。
                model: roundCharacter.model ?? null,
                referenceFiles: task.referenceFiles,
                // 冷启动宽限（@since task_1797483518554_3）—— 千问车道：首 token 还没出来的
                //   冷启动窗内，空闲看门狗**不判死**（挂载中 ≠ 死亡）。
                //   非车道角色 / 没配宽限 ⇒ 这个键**不存在** ⇒ 看门狗口径逐字不变。
                ...(taskLane?.coldStartGraceMs !== undefined
                  ? { coldStartGraceMs: taskLane.coldStartGraceMs }
                  : {}),
                // 车道画像静默思考期宽限（@since task_1798219418614_44 · R2）：车道值 > 服务级缺省
                //   （思考期内 idle 不计时；缺省不设 ⇒ 回落执行体缺省 900s）。
                ...(taskLane?.thinkingGraceMs !== undefined
                  ? { thinkingGraceMs: taskLane.thinkingGraceMs }
                  : {}),
              });
        for await (const event of source) {
          // run 回执观测（@since S4）：受理 / 完成两态 + seq 跨度（**先观测**：瞬时过载那条
          //   error 也是本轮事件，回执要如实记它出过错；再走既有分支）。
          firstRoundRun.observe(event);
          if (syntheticEvent === null && isTransientOverloadEvent(event)) {
            // 瞬时过载 ⇒ 这一轮**不上送**（由退避环处置：要么重拉，要么带累计证据上送）。
            transientFailure = event;
            continue;
          }
        if (event.type === 'message') {
          output += event.text;
          roundProducedOutput = true; // 首个输出事件已产出（boot 判据的一半，@since task_1797989290139_1）
          // —— 「有产出」只认**有信息量**的输出（@since task_1798406627999_3）——
          //   进度点 / 纯标点不是产出（零产出账要能看出「它其实什么都没干」）；
          //   判据单源：cli-transport/output-informative。
          const roundInformativeChars = informativeOutputChars(event.text);
          // 零产出账的「有产出」信号之一：输出事件（@since task_1798130490415_29）。
          if (roundInformativeChars > 0) idleProducedSinceCheck = true;
          emitChunk(task.characterId, event.text); // 实时 tail 视图（task_046）：原序转发，不拦流
          noteRunOutputActivity(task, Date.now(), roundInformativeChars); // 活性锚（@since task_1798219214484_41）：巡检判「idle 检测通过」用
          if (roundInformativeChars > 0) {
            noteOutputActivity(output); // 输出活动上会话面（@since task_1797232279463_33）
          }
          applyGeneratedTitle(output); // 标题回写（task_155）：首行一完整就写回，不必等任务跑完
          continue;
        }
        if (event.type === 'session') {
          // steer S1：所有任务都记下 worker 会话 id 并落库（task_049 的 plan-first 续发仍从这里取）。
          sawSessionEvent = true;
          sessionId = event.sessionId;
          rememberTaskSessionId(task.id, roundKind, event.sessionId);
          continue;
        }
        if (event.type === 'done') {
          if (syntheticEvent === null) {
            reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
          }
          // —— 零运行事件终局（@since task_1798051043267_16 · R2）—— 证据先**记账**：
          //   终局死因由交付收尾面落（只有那一拍才知道「零 diff」这个事实）；
          //   记账 + 收尾面透传 ⇒ 零 diff 的单子不再只落 zero_change 泛码。
          //   R3：传输层的触发条件已收窄（有输出 且 零运行事件 且 零 message 投递）——
          //   正常轮（含 text 模式整段收）根本不会带这个字段 ⇒ 这里照旧零影响。
          if (event.terminalEvidence !== undefined) {
            rememberZeroEventTerminalEvidence(task.id, event.terminalEvidence);
          }
          if (event.silentExit && !sawSessionEvent) {
            reportTransportError(roundKind, 'cli_error');
            recorder.outputTail(task.id, output);
            await failTaskWithRescue(
              task,
              silentExitFailureText(event.silentExit),
              cwd,
              workspaceLease,
              undefined,
              'cli_error',
            );
            return 'settled';
          }
          // done 带了会话 id 就以它为准；没带 ⇒ 保留 session 事件记下的那个。
          if (event.sessionId !== null) {
            sessionId = event.sessionId;
            rememberTaskSessionId(task.id, roundKind, event.sessionId);
          }
          // 标题回写（@since v3.11，task_155）：收尾前把生成标题落上去 ——
          //   任务一收尾，任务单就进终态，终态不再改写（core/mission 的铁律）。
          applyGeneratedTitle(output, true);
          // —— 输出预算优雅收尾的留痕（@since task_1797817991848_18 · mission_1797817978810_17）——
          //   done 带了 budgetGracefulComplete ⇒ 这笔交付是「交付成形后再超预算，转优雅收尾」来的：
          //   击杀被豁免、终局照旧走 complete —— 这里只补一行会话 step 把口径说出来，
          //   settle → complete 链逐字不动（回执自然带 complete + 本 step 留痕可审计）。
          if (event.budgetGracefulComplete !== undefined) {
            recorder.step(
              task.id,
              '输出预算优雅收尾',
              `maxOutputEvents=${event.budgetGracefulComplete.budget}；` +
                `交付=工作区 HEAD 已前移（${event.budgetGracefulComplete.deliveryEvidence}）；` +
                `标记 budget_overflow_graceful`,
            );
          }
          // task_049：挂起检测 —— 只对被指示过「先出计划」的任务生效（没指令就没有协议
          // 义务，普通任务碰巧输出标记行也只是文本）。命中 → 挂起占位，return 'awaiting'
          //（不释放 busy、不 settle —— 门等的是用户裁决，不是时钟）。
          if (planFirst) {
            const draft = extractPlanDraft(output);
            if (draft !== null) {
              const awaiting = manager.requestApproval(task.id, draft);
              if (awaiting) {
                const entry: AwaitingEntry = {
                  task: awaiting,
                  character: roundCharacter,
                  kind: roundKind,
                  sessionId,
                  referenceBlock: references.block,
                  workspaceLease,
                  workspaceLeaseRef: null, // 首轮租约还在内存里，不必绕登记处找回
                  prompt: task.prompt,
                  plan: awaiting.plan ?? draft,
                };
                awaitingTasks.set(task.id, entry);
                // @since task_249：挂起形成的**同一拍**把续段上下文落盘 ⇒ 跨重启可续办。
                saveContinuationRecord(entry);
                // 会话埋点（@since v3.46，task_105）：关键节点二 —— 计划待批准（门在等人裁决）。
                recorder.step(task.id, '计划待批准', draft);
                return 'awaiting';
              }
              // 状态机没走动（外部已收尾）—— 落普通收尾路径：completeTask 同样会被拒，
              // 与既有「终态不改写历史」口径一致。
            }
          }
          // 空输出也给一句占位（与 chat 的空回复占位同一口径），失败/成功都有可读的 output。
          let fullText = output.length > 0 ? output : '（任务完成，无文本输出）';
          // 会话埋点（@since v3.46，task_105）：输出尾部（尾 500 字，core 侧收口）。
          // 记在 completeTask **之前**：收尾事件（completed）之后会话即终态，终态拒收事件。
          recorder.outputTail(task.id, output);
          if (workspaceLease) {
            const settledOutput = await settleCompletedTaskWorkspace(task, workspaceLease, fullText, cwd);
            if (settledOutput === null) return 'settled';
            fullText = settledOutput;
          }
          completeTaskAndSettle(started, fullText, output);
          return 'settled';
        }
        if (event.type === 'error') {
          if (syntheticEvent === null) {
            reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
          }
          // steer（S2）：这轮是被「追加指令」中止的 ⇒ 不走失败收尾，在同一作用域续一轮。
          const steer = takeSteerRequest(task.id, event, task.characterId);
          if (steer) return runSteerRound(steer, output);
          // —— 启动崩溃裁决（@since task_1797989290139_1）——
          //   判据件（引擎侧 boot-crash）说了算：进程起来了、但**首个输出事件前**自己死了
          //   （非限流、非外部信号）⇒ 先同车道重拉一次，再不行改道下一池空闲角色，
          //   耗尽才落既有失败收尾（原因加「CLI 启动崩溃：」前缀 ⇒ 判 boot_crash 码）。
          //   合成事件轮（退避环耗尽上送）**不再进**这套裁决（syntheticEvent === null 才认）。
          if (
            syntheticEvent === null &&
            isBootCrashFailure({
              code: event.code,
              producedOutputEvent: roundProducedOutput,
              message: event.message,
              deathChain: event.deathChain,
            })
          ) {
            const bootDecision = decideBootCrashRetry({
              attemptsUsed: bootAttemptsUsed,
              rerouted: bootRerouted,
              candidates: bootCrashRerouteCandidates(roundKind, task),
            });
            if (bootDecision.kind === 'retry') {
              bootAttemptsUsed = 1;
              recorder.step(
                task.id,
                BOOT_CRASH_RETRY_STEP_LABEL,
                bootCrashStepText({ attempt: 1, kind: roundKind })
              );
              bootCrashContinue = true; // 环尾重启本轮（output / 产出标志由环顶统一清零）
              break;
            }
            if (bootDecision.kind === 'reroute') {
              bootAttemptsUsed = 2;
              bootRerouted = true;
              recorder.step(
                task.id,
                BOOT_CRASH_REROUTE_STEP_LABEL,
                bootCrashStepText({
                  attempt: 2,
                  kind: roundKind,
                  rerouteTargetId: bootDecision.characterId,
                })
              );
              // 改道 = 换车道重拉：新角色的 agentKind 换不出来的（档案没写）⇒ 只花掉
              //   这次名额，transport 不重包（车道没变 ⇒ 实际按同车道重拉兜底）。
              const rerouteProfile = deps
                .getState()
                .characters.find((profileItem) => profileItem.id === bootDecision.characterId);
              if (rerouteProfile !== undefined && rerouteProfile.agentKind != null) {
                roundKind = rerouteProfile.agentKind;
                roundCharacter = rerouteProfile;
                transport = transportFor(roundKind, task.id, transportHooksFor(roundKind), roundCharacter.model ?? null);
              }
              bootCrashContinue = true;
              break;
            }
            bootExhausted = true; // 耗尽 ⇒ 落到下面既有失败收尾，原因加前缀（判 boot_crash 码）
          }
          // 失败不自动重试（规格⑤）：failed 即终态；事件回环落 failed 快照（output=原因）。
          // task_054：exit 异常（非用户中断）旁路上报健康监测（审计 unhealthy）。
          reportTransportError(roundKind, event.code);
          // —— R5 留证（task_1797332800898_54）：死亡来源链进会话 step（同续轮口径）——
          if (event.deathChain !== undefined) {
            recorder.step(task.id, DEATH_SOURCE_CHAIN_LABEL, event.deathChain);
          }
          // 会话埋点（@since v3.46，task_105）：失败前已产出的部分输出留个尾巴（失败也有产出）。
          recorder.outputTail(task.id, output);
          await failTaskWithRescue(
            task,
            // 服务侧零产出账强制收尸（@since task_1798130490415_29）：失败原因与失败码
            //   都按「空闲超时」记（与看门狗自己的判死口径同名 ⇒ 既有分类码能识别），
            //   传输层那边收到的仍是 abort（killTree ⇒ SIGTERM ⇒ exit 143）。
            idleForcedKill
              ? '空闲超时：空闲看门狗连续零产出豁免到顶，强制收尸'
              : // 启动崩溃耗尽 ⇒ 终态失败原因以「CLI 启动崩溃：」开头（result.ts 前缀表反推
                //   boot_crash 码；与「墙钟超时」的失败原因改道先例同一手法）。
                bootExhausted
                ? `${BOOT_CRASH_FAILURE_PREFIX}：${transportFailureText(task.id, event)}`
                : transportFailureText(task.id, event),
            cwd,
            workspaceLease,
            rateLimitFailureOf(event),
            idleForcedKill ? 'idle_timeout' : event.code,
          );
          return 'settled';
        }
        // tool_use / tool_result：任务结果只收 message 文本，工具回执不进输出。
      }
      // 合成事件已上送 ⇒ 本轮收工（不再重拉）。
      if (syntheticEvent !== null) break;
      // —— 启动崩溃重拉 / 改道的重启口（@since task_1797989290139_1）——
      //   此刻 transientFailure 必为 null（boot 判据明确排除限流 ⇒ 不会被过载拦截吞掉）
      //   ⇒ 与瞬时过载退避环零干扰；continue 回环顶统一清残片、起新 runId 重拉。
      if (bootCrashContinue) {
        bootCrashContinue = false;
        continue;
      }
      // 流自然结束（成功 / 其它错误已上送）⇒ 本轮收工。
      if (transientFailure === null) break;
      // —— 瞬时过载退避环裁决（@since task_1797551191227_17_17）——
      const decision = await decideTransientOverloadRetry(
        task,
        roundKind,
        firstRoundRetryState,
        transientFailure,
        firstRoundDeadlineAt,
        firstRoundSignal
      );
      if (decision.kind === 'retry') {
        // 重拉的是同一轮 ⇒ 上一轮的残片不算数（output / roundProducedOutput 由环顶统一清零）。
        continue;
      }
      syntheticEvent = decision.event; // 合成事件上送（走既有失败收尾）
      }
      // 流自然结束却没有 done / error —— runtime 契约上不该发生，防御性失败收尾。
      recorder.outputTail(task.id, output);
      await failTaskWithRescue(task, 'transport 事件流异常结束（无 done 事件）', cwd, workspaceLease);
    } catch (error) {
      // runtime 不该抛（内部全转 error 事件）；真抛了也要给任务一个 failed 收尾，别把它吊死在 running。
      recorder.outputTail(task.id, output);
      await failTaskWithRescue(
        task,
        taskErrorText('cli_error', describe(error)),
        cwd,
        workspaceLease,
        undefined,
        'cli_error',
      );
    }
    return 'settled';
  };

  /**
   * 批准后的续段执行（task_049，task.approved 事件驱动；busy 仍被挂起占着 —— 无需重占）。
   * 与 runTask 同一收尾式样，但：任务已是 running（不 startTask）；续发优先同 session
   *（上下文里已有 persona 与计划全文），丢 session 退回首发拼装（buildResumedTaskPrompt）；
   * 续段输出里的 PLAN_WAIT 只当普通文本（同一任务的门只用一次 —— 批准后不再二次挂起）。
   * busy 释放放在 finally：任何路径都不许把角色吊死在审批门后。
   */
  const runContinuation = async (entry: AwaitingEntry): Promise<void> => {
    const active = trackActiveRun(entry.task);
    try {
      await runContinuationInner(entry);
    } finally {
      activeRuns.delete(entry.task.characterId);
      stopTimeoutReaperSweeperIfIdle();
      active.finish();
    }
  };

  const runContinuationInner = async (entry: AwaitingEntry): Promise<void> => {
    const { task, character, kind, sessionId } = entry;
    // 车道规则（@since task_1797483518554_3）—— 同首次执行一口径：续段也是这条车道上的活。
    const continuationLane = laneOfCharacter(task.characterId, kind);
    // 续段开跑 ⇒ 车道刚被用过 ⇒ 刷新最近使用时刻。
    if (continuationLane !== null) laneLastUsedAt.set(continuationLane.lane, Date.now());
    // @since task_249：租约先找回来（首轮那条在内存里；重启后从 task-workspaces 登记处找回）。
    //   找不回 ⇒ **诚实失败**（绝不换目录 / 换分支地跑，那不是等价续段）。
    const resolution = await resolveContinuationLease(entry);
    if (!resolution.ok) {
      logger(`[task-service] 审批续段无法恢复（${task.id}）：${resolution.reason}`);
      manager.failTask(task.id, `审批续段无法恢复：${resolution.reason}`);
      return;
    }
    const lease = resolution.lease;
    // —— 工作区活动事实回填（@since task_1798415958456_27 · 需求①）：续段租约找回的定形点。
    noteRunWorkspacePath(task, lease?.cwd ?? null);
    // steer S1：首轮记下的会话 id 先进台账（续段收尾的快照要带着它）；只记台账，不多落快照。
    if (sessionId !== null) noteTaskSessionId(task.id, kind, sessionId);
    // 计划全文与原指令都取**持久记录**里的那份（重启后不靠 core 快照拼凑）。
    const plan = entry.plan;
    const resumeTask: CharacterTask = { ...task, prompt: entry.prompt };
    /**
     * 续段的运行中产出快照落库锚（@since task_1797489309069_9，SPEC D2）：与首发
     *   「输出活动」同一间隔口径（60s 最多一拍），起步窗口同样不落（短续段零额外落库）。
     */
    let lastProgressPersistAt = Date.now();
    const noteContinuationProgress = (accumulated: string): void => {
      const now = Date.now();
      if (now - lastProgressPersistAt < OUTPUT_ACTIVITY_EVENT_INTERVAL_MS) return;
      lastProgressPersistAt = now;
      persistRunningOutputSnapshot(task.id, accumulated);
    };
    const prompt =
      sessionId !== null
        ? TASK_APPROVAL_RESUME_PROMPT
        : buildResumedTaskPrompt(
            character,
            resumeTask,
            plan,
            // 丢 session 的重讲 = 首发语义重建（task_053）：同样附战场现状块。
            resolveStratixContextBlock(deps.provideContext, character.id, logger) || undefined,
            // 同样附 @会话引用块（task_107）：重讲也得是用户交代的那件事。
            entry.referenceBlock.length > 0 ? entry.referenceBlock : undefined,
            // ⚠️ 不传项目契约块（task_170 / §8 M0-06）：续发**不重注**
            //   （dsh 的 session 是 append-only 事件 log，resume 重放历史 ⇒ 首发那条里的
            //     <stratix-project> 仍在上下文里；再注一遍就是重复注入）。
            // 【任务工作区】块（task_1796751133278_9）要带：重讲 = 新开一条没有历史的会话，
            //   首发信封里的工作区段不在上下文里；路径与分支取续段**实际要用**的那份租约。
            {
              workspaceBlock: workspacePromptBlockOf(task.id, lease, kind === 'dsh'),
            }
          );
    let output = '';
    let sawSessionEvent = false;
    const cwd = lease?.cwd ?? resolveDispatchCwd(cwdProvider, logger, character.id);
    /**
     * 空闲看门狗裁决回执（@since task_1797371362163_5）：审批续段此前**不带** onIdleCheck
     *   （6258 缺口）⇒ 续段静默死时任务面没有「空闲看门狗检查」留痕（裁决本身不受影响
     *   —— 传输层一直按 null 回执口径工作）。口径与 6205 完全一致：只报事实，裁决归传输层。
     */
    const onIdleCheck = (info: IdleCheckInfo): void => {
      noteRunPid(task, info.pid);
      recorder.step(
        task.id,
        '空闲看门狗检查',
        `静默 ${Math.round(info.silenceMs)}ms；主进程${info.rootAlive ? '仍活' : '已死'}` +
          `；活跃子进程 ${info.activeChildren}` +
          `；裁决 ${info.action === 'kill' ? '判死 idle_timeout' : '豁免顺延'}`
      );
    };
    try {
      const transport = transportFor(kind, task.id, undefined, character.model ?? null);
      // 会话埋点（@since v3.46，task_105）：关键节点三 —— 计划已批准，续段执行。
      recorder.step(task.id, '计划已批准', '续段执行');
      /** 瞬时过载退避的轮次状态（@since task_1797546021157_1）—— 同一轮里多次重拉共用一份。 */
      const continuationRetryState = createTransientOverloadRetryState();
      /**
       * 待上送的**合成事件**（@since task_1797551191227_17_17）—— 退避环裁决出来的
       *   （耗尽 / 等待期间被中止）。非 null 时本轮数据源是它，而不是 transport。
       */
      let syntheticEvent: TransportEvent | null = null;
      /** 本轮执行的超时预算到期时刻（退避等待计入这份预算）。 */
      const continuationDeadlineAt = transientOverloadBudgetDeadlineAt(task);
      /** 退避等待用的中止信号（与 spawn 的 signal 同源）。 */
      const continuationSignal = activeRuns.get(task.characterId)?.controller.signal;
      /**
       * 瞬时过载退避环（@since task_1797551191227_17_17）—— 环在**调用点**，
       *   数据源就是 `transport.spawn(...)` 本身（**不加生成器包装** ⇒ 正常路径零额外微任务跳）。
       */
      for (;;) {
        /** 本轮撞上的瞬时过载（吞掉不上送 —— 交给退避环裁决）。 */
        let transientFailure: Extract<TransportEvent, { type: 'error' }> | null = null;
        /**
         * 本轮的数据源（@since task_1797551191227_17_17）：正常轮 = `transport.spawn(...)` 本身；
         *   合成轮 = 退避环裁决出来的单事件流（耗尽 / 等待期间被中止）。
         */
        // run 上下文（@since S4）：**每次派发**一个 runId（重拉 = 新的一次派发 ⇒ 新 runId；
        //   每个 runId 内的 seq 从 1 连续递增 —— 见本文件「run 上下文」小节口径 ②）。
        const continuationRunId = nextRunId();
        const continuationRun = beginRun(task, kind, continuationRunId);
        // —— 活性锚清零（@since task_1798219214484_41）：换轮 = 换进程 ⇒ 上一轮出过声不算这一轮。
        resetRunOutputActivity(task);
        const source =
          syntheticEvent !== null
            ? singleEventStream(syntheticEvent)
            : transport.spawn(prompt, {
                sessionId,
                signal: activeRuns.get(task.characterId)?.controller.signal,
                ...executionOptionsFor(task, continuationLane),
                // run 上下文（@since S4）：派单侧生成的 runId（本轮注入 ⇒ 事件带 runId + seq）。
                runId: continuationRunId,
                // 车道画像 idle 窗口（@since task_1797493732943_7）：与首发同一优先级链
                //   （任务值 > 车道值 > deps > 不启用）；键缺省不设 = 行为不变。
                ...(task.idleTimeoutMs === undefined && continuationLane?.idleTimeoutMs !== undefined
                  ? { idleTimeoutMs: continuationLane.idleTimeoutMs }
                  : {}),
                onIdleCheck,
                // 拉起会话回执喂台账（@since task_1798483731413_34 · 双写者防损）：
                //   steer 判定的第②级证据源（审批续段轮同样可能被 steer）。
                onLaunchSessionId: (sessionId) => noteTaskLaunchSessionId(task.id, sessionId),
                // 墙钟续期句柄登记（steer 延时模式）：延长受理后，在飞轮次的计时器跟着新期限重排。
                onWallClockArmed: wallClockRegistrarFor(task),
                // cwd：派发链的唯一取值点（task_166 / §8 M0-02）—— 同 runTask 一口径。
                cwd,
                executionEnvironment: lease?.executionEnvironment ?? {},
                // 挂载任务的工作区段（@since task_1797277180972_7）：看门狗的 git 提交活性信号源。
                workspace: workspaceSegmentOf(lease ?? null),
                // 角色级模型绑定（@since task_254_02）：**同首次执行一口径** ——
                //   续段执行用同一个承接角色的档案模型（一条任务从头到尾一个模型）。
                //   ⚠️ 「模型绑定未生效」埋点**只在首次执行发**（每条任务最多一条），续段这一处不发。
                model: character.model ?? null,
                referenceFiles: task.referenceFiles,
                // 冷启动宽限（@since task_1797483518554_3）—— 同首次执行一口径：
                //   千问车道续段也可能撞上端点重新挂载 ⇒ 首 token 之前的窗内不判死。
                ...(continuationLane?.coldStartGraceMs !== undefined
                  ? { coldStartGraceMs: continuationLane.coldStartGraceMs }
                  : {}),
                // 车道画像静默思考期宽限（@since task_1798219418614_44 · R2）：同首次执行一口径。
                ...(continuationLane?.thinkingGraceMs !== undefined
                  ? { thinkingGraceMs: continuationLane.thinkingGraceMs }
                  : {}),
              });
        // —— 终局证据也**按轮清**（@since task_1798054656838_27 · R3）—— 同首发环一口径：
        //   续段是**新的一轮** ⇒ 上一轮（首发轮）留下的证据不属于这一轮；
        //   收尾面只该看到**最后一轮**的死因，不许把上一轮的根因安到这一轮的零交付上。
        zeroEventTerminalEvidence.delete(task.id);
        for await (const event of source) {
          // run 回执观测（@since S4）：受理 / 完成两态 + seq 跨度（**先观测**：瞬时过载那条
          //   error 也是本轮事件，回执要如实记它出过错；再走既有分支）。
          continuationRun.observe(event);
          if (syntheticEvent === null && isTransientOverloadEvent(event)) {
            // 瞬时过载 ⇒ 这一轮**不上送**（由退避环处置：要么重拉，要么带累计证据上送）。
            transientFailure = event;
            continue;
          }
        if (event.type === 'message') {
          output += event.text;
          emitChunk(task.characterId, event.text);
          // —— 活性锚只认**有信息量**的输出（@since task_1798406627999_3）——
          //   进度点 / 纯标点 ⇒ 不推进活性锚（判据单源：cli-transport/output-informative）。
          const continuationInformativeChars = informativeOutputChars(event.text);
          noteRunOutputActivity(task, Date.now(), continuationInformativeChars); // 活性锚（@since task_1798219214484_41）：巡检判「idle 检测通过」用
          if (continuationInformativeChars > 0) {
            noteContinuationProgress(output); // 运行中产出快照落库（@since task_1797489309069_9，D2）
          }
          continue;
        }
        if (event.type === 'session') sawSessionEvent = true;
        if (event.type === 'done') {
          if (syntheticEvent === null) {
            reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
          }
          // —— 零运行事件终局（@since task_1798051043267_16 · R2）—— 证据先**记账**：
          //   终局死因由交付收尾面落（只有那一拍才知道「零 diff」这个事实）；
          //   记账 + 收尾面透传 ⇒ 零 diff 的单子不再只落 zero_change 泛码。
          //   R3：传输层的触发条件已收窄（有输出 且 零运行事件 且 零 message 投递）——
          //   正常轮（含 text 模式整段收）根本不会带这个字段 ⇒ 这里照旧零影响。
          if (event.terminalEvidence !== undefined) {
            rememberZeroEventTerminalEvidence(task.id, event.terminalEvidence);
          }
          if (event.silentExit && !sawSessionEvent) {
            reportTransportError(kind, 'cli_error');
            recorder.outputTail(task.id, output);
            await failTaskWithRescue(
              task,
              silentExitFailureText(event.silentExit),
              cwd,
              lease,
              undefined,
              'cli_error',
            );
            return;
          }
          if (event.sessionId !== null) rememberTaskSessionId(task.id, kind, event.sessionId); // steer S1
          // —— 输出预算优雅收尾的留痕（@since task_1797817991848_18 · mission_1797817978810_17）——
          //   续段环与首发环同一口径（见 runTask done 分支的同名注释）：补一行 step，链不动。
          if (event.budgetGracefulComplete !== undefined) {
            recorder.step(
              task.id,
              '输出预算优雅收尾',
              `maxOutputEvents=${event.budgetGracefulComplete.budget}；` +
                `交付=工作区 HEAD 已前移（${event.budgetGracefulComplete.deliveryEvidence}）；` +
                `标记 budget_overflow_graceful`,
            );
          }
          let fullText = output.length > 0 ? output : '（任务完成，无文本输出）';
          // 会话埋点（@since v3.46，task_105）：输出尾部（尾 500 字）—— 记在收尾之前。
          recorder.outputTail(task.id, output);
          if (lease) {
            const settledOutput = await settleCompletedTaskWorkspace(task, lease, fullText, cwd);
            if (settledOutput === null) return;
            fullText = settledOutput;
          }
          completeTaskAndSettle(task, fullText, output, plan);
          return;
        }
        if (event.type === 'error') {
          if (syntheticEvent === null) {
            reportRoundUsage(task.id, task.pipeline?.attempts ?? 0, event.usage, event.model);
          }
          // task_054：审批续段的 exit 异常同样上报健康审计（与 runTask 同一口径）。
          reportTransportError(kind, event.code);
          // —— R5 留证（task_1797332800898_54）：死亡来源链进会话 step（同首发口径）——
          if (event.deathChain !== undefined) {
            recorder.step(task.id, DEATH_SOURCE_CHAIN_LABEL, event.deathChain);
          }
          // 会话埋点（@since v3.46，task_105）：失败前的部分输出留个尾巴。
          recorder.outputTail(task.id, output);
          await failTaskWithRescue(
            task,
            transportFailureText(task.id, event),
            cwd,
            lease,
            rateLimitFailureOf(event),
            event.code,
          );
          return;
        }
        if (event.type === 'session') {
          // steer S1：续段回报的会话 id 同样记下并落库（续段可能换了会话）。
          rememberTaskSessionId(task.id, kind, event.sessionId);
          continue;
        }
        // tool_*：同 runTask 口径（任务结果只收 message 文本）。
      }
      // 合成事件已上送 ⇒ 本轮收工（不再重拉）。
      if (syntheticEvent !== null) break;
      // 流自然结束（成功 / 其它错误已上送）⇒ 本轮收工。
      if (transientFailure === null) break;
      // —— 瞬时过载退避环裁决（@since task_1797551191227_17_17）——
      const decision = await decideTransientOverloadRetry(
        task,
        kind,
        continuationRetryState,
        transientFailure,
        continuationDeadlineAt,
        continuationSignal
      );
      if (decision.kind === 'retry') {
        output = ''; // 重拉的是同一轮 ⇒ 上一轮的残片不算数
        continue;
      }
      syntheticEvent = decision.event; // 合成事件上送（走既有失败收尾）
      }
      recorder.outputTail(task.id, output);
      await failTaskWithRescue(task, 'transport 事件流异常结束（无 done 事件）', cwd, lease);
    } catch (error) {
      recorder.outputTail(task.id, output);
      await failTaskWithRescue(
        task,
        taskErrorText('cli_error', describe(error)),
        cwd,
        lease,
        undefined,
        'cli_error',
      );
    } finally {
      releaseBusy(task.characterId);
      pump(task.characterId);
    }
  };

  // ==========================================================================
  // 受控停止（@since task_252）—— 停止在跑 / 待批准任务的**唯一权威实现**
  // ==========================================================================

  /**
   * 停止受理记录：taskId → {reason, at}。
   *
   * why 要留档（而不是 abort 完就忘）：
   *   ① **幂等**：第二次停止靠它认出「这条已经停过了」⇒ 不二次 abort、不二次 settle；
   *   ② **审计**：transport 报上来的 error{aborted} 本身不带原因，原因在这里 ⇒
   *      失败原因能写成「已中断：任务已被 … 停止（调用被取消，已终止进程）」——
   *      前缀仍是既有的「已中断：」⇒ 结果信封的 failureCode 仍是既有的 aborted。
   *
   * 有界：停止记录**不许无限增长**（perf 硬约束）—— 超过上限时淘汰最老的一条。
   */
  const stopRequests = new Map<
    string,
    { readonly reason: string; readonly at: number; readonly previousStatus: TaskStatus }
  >();
  /** 停止受理记录条数上限（超限淘汰最老的一条 —— Map 保插入序）。 */
  const MAX_STOP_RECORDS = 200;

  const recordStopRequest = (taskId: string, reason: string, previousStatus: TaskStatus): void => {
    if (stopRequests.size >= MAX_STOP_RECORDS) {
      const oldest = stopRequests.keys().next();
      if (!oldest.done) stopRequests.delete(oldest.value);
    }
    stopRequests.set(taskId, { reason, at: Date.now(), previousStatus });
  };

  /** 这条任务有没有被受理过停止（幂等判定 + 失败原因取用）。 */
  const stopRequestOf = (
    taskId: string,
  ): { readonly reason: string; readonly at: number; readonly previousStatus: TaskStatus } | null =>
    stopRequests.get(taskId) ?? null;

  /**
   * 停止原因 → 失败原因文本（**既有**形状：以「已中断：」开头 ⇒ failureCode 仍是 aborted）。
   *
   * why 不另造错误码 / 不新增状态：停止是「被叫停」，不是「跑挂了」——
   *   但它复用的仍是既有的 aborted 通道（transport 的终止错误码），不新开第七态。
   */
  const stoppedFailureText = (reason: string, detail?: string): string =>
    taskErrorText('aborted', detail ? `${reason}（${detail}）` : reason);

  /**
   * transport 的 error 事件 → 失败原因文本（@since task_252 追加停止原因）。
   *
   * why 要在这里拼：transport 只知道"被取消了"，不知道"是谁让它停的"——
   *   停止原因记在本服务的受理记录里 ⇒ 这里补进失败原因（审计可见），
   *   而前缀仍是既有的「已中断：」⇒ 结果信封的 failureCode 仍是既有的 aborted（不新造码）。
   *
   * @since task_268：限流失败**追加一行**「上游原文：<evidence>」——
   *   第一句一个字不改（`stratix_task_status` 的 output 文案靠第一句判失败类别），
   *   追加的这一行才是「上游真的说了什么」的凭据（归一化文案分不出普通限流与配额耗尽）。
   */
  const transportFailureText = (
    taskId: string,
    event: {
      readonly code: TransportErrorCode;
      readonly message: string;
      readonly evidence?: string;
    },
  ): string => {
    const stop = stopRequestOf(taskId);
    const base =
      !stop || event.code !== 'aborted'
        ? taskErrorText(event.code, event.message)
        : stoppedFailureText(stop.reason, event.message);
    // —— 三态细分（@since task_1797796927240_3）——
    //   runtime 墙钟到点的失败文案以「墙钟超时」开头（前缀即判据的一半）——
    //   这里改落任务级前缀「墙钟超时：」（WALL_CLOCK_TIMEOUT_FAILURE_PREFIX），
    //   taskFailureCode 据此判成 wall_clock_timeout（预算用完），不再落 timeout
    //   （transport 词表的 timeout 在运行码面收窄为「CLI 上游调用超时」的落点）。
    //   只认 event.message 串首（runtime 墙钟文案以「墙钟超时，」起头；上游自报超时的
    //   文案是「调用超时:…」等上游原话，天然不命中）⇒ 认漏 ⇒ 维持 timeout（不会更坏）。
    //   命中时剥掉 runtime 文案头再接任务级前缀（避免「墙钟超时：墙钟超时，…」叠词）。
    const wallClockMessageHead = `${WALL_CLOCK_TIMEOUT_FAILURE_PREFIX}，`;
    const wallClockBody = event.message.startsWith(wallClockMessageHead)
      ? event.message.slice(wallClockMessageHead.length)
      : null;
    const rebased =
      event.code === 'timeout' && wallClockBody !== null
        ? `${WALL_CLOCK_TIMEOUT_FAILURE_PREFIX}：${wallClockBody}`
        : base;
    if (event.code !== 'rate_limited' || !event.evidence) return rebased;
    return `${rebased}\n上游原文：${event.evidence}`;
  };

  /**
   * 限流失败的**留证信息**（@since task_268）—— 结构化快照（分类 / 等待 / 文案 / 上游原文）。
   *
   * why 要留结构化的一份：失败原因文本只有人话（「上游限流（429）」），
   *   事后分不出普通限流与配额耗尽，也读不到上游建议的等待时间。
   */
  interface RateLimitFailureEvidence {
    /** 限流分类（普通限流 / 配额耗尽）。 */
    readonly kind: RateLimitKind;
    /** 上游建议的等待（毫秒）；上游没给就没有这个字段。 */
    readonly retryAfterMs?: number;
    /** 归一化后的失败文案。 */
    readonly message: string;
    /** 上游原文摘录（≤ 500 字符）；上游没给就没有这个字段。 */
    readonly evidence?: string;
  }

  /**
   * transport 的 error 事件 → 限流留证信息（非限流 = undefined）。
   *
   * why 只认 `rate_limited`：其它错误码没有「上游限流」这回事，
   *   硬凑一份留证只会把噪声写进会话。
   */
  const rateLimitFailureOf = (event: {
    readonly code: TransportErrorCode;
    readonly message: string;
    readonly rateLimitKind?: RateLimitKind;
    readonly retryAfterMs?: number;
    readonly evidence?: string;
  }): RateLimitFailureEvidence | undefined => {
    if (event.code !== 'rate_limited') return undefined;
    return {
      kind: event.rateLimitKind ?? 'transient',
      ...(event.retryAfterMs !== undefined ? { retryAfterMs: event.retryAfterMs } : {}),
      message: event.message,
      ...(event.evidence !== undefined ? { evidence: event.evidence } : {}),
    };
  };

  /**
   * 受控停止一条在跑 / 待批准的任务（@since task_252）。
   *
   * ============ 幂等口径 ============
   * 受理记录先于一切判定：同一条任务的第二次停止**直接回「已受理过」**——
   *   不再 abort（abort 第二次虽无害，但语义上不该有第二次停止）、不再 settle（不双收尾）。
   *   已收尾（终态）的任务同样命中这条：停止已经发生过 ⇒ 幂等成功，不是错误。
   *
   * ============ 为什么 running 只能经 AbortSignal 收尾 ============
   * 进程在 transport 手里（PID namespace 边界 + 进程组），core 碰不到它；
   *   唯一能真正回收子进程的就是 transport 的 abort 路径（killTree + 有界 KILL 兜底）。
   *   所以「停止」= abort，让**既有**的终止/收尾链去完成剩下的事（现场保存 / worktree settle /
   *   落库 / 回流 / 释放占位 / 继续队列）—— 本方法只负责发起，不另写一条收尾路径。
   */
  const stopTask = async (taskId: string, rawReason: string): Promise<TaskStopOutcome> => {
    const reason =
      rawReason.trim().slice(0, MAX_TASK_STOP_REASON_LEN) || TASK_STOPPED_REASON;

    // ① 幂等：已受理过的停止直接回（不再二次 abort / 不再二次 settle）。
    const accepted = stopRequestOf(taskId);
    if (accepted) {
      const task = coreTaskById(taskId);
      const status = task?.status ?? 'failed';
      return {
        ok: true,
        taskId,
        status,
        // 受理停止那一刻的相位（不是"此刻"的相位）—— 幂等重入时报的还是原来那一次。
        previousStatus: accepted.previousStatus,
        idempotent: true,
        reason: accepted.reason,
      };
    }

    // ② 任务存在性是**查**出来的（不是判出来的）。
    const task = coreTaskById(taskId);
    if (!task) {
      return { ok: false, code: 'not-found', status: null, message: `任务「${taskId}」不存在` };
    }
    // ③ 相位：只有 running / awaiting_approval 有可停的东西。
    //    排队中的任务走 core 的 task.cancel（既有口径），终态不改写历史。
    if (task.status !== 'running' && task.status !== 'awaiting_approval') {
      return {
        ok: false,
        code: 'not-running',
        status: task.status,
        message: `任务「${taskId}」当前是 ${task.status} 相位，没有可停止的执行`,
      };
    }

    // ④ awaiting_approval：没有 CLI 在跑 ⇒ 走既有失败收尾。
    if (task.status === 'awaiting_approval') {
      recordStopRequest(taskId, reason, 'awaiting_approval');
      const entry = awaitingTasks.get(taskId);
      // —— 父会话撤单（@since task_1798237110467_6 · mission_1798089710171_23）——
      //   落 cancelled（既有终态）⇒ 编组不连坐；撤单原因进任务 output。
      //   why 这里只落终态、不另收尾：挂单的现场保存 / 占位释放 / 继续泵由 task.cancelled
      //   事件处理器统一做（与 task.failed 同款 —— 收尾副作用挂事件，不在调用方各写一份）。
      const parentCancel = parentCancelReasonOf(taskId);
      if (parentCancel !== null) {
        const cancelled = manager.cancelTaskInFlight(taskId, parentCancel);
        if (cancelled.ok) checkpointParentCancel(task, parentCancel);
        else {
          logger(
            `[task-service] 父会话撤单未落地（${taskId}/${cancelled.code}/相位=${cancelled.status ?? '-'}）`,
          );
        }
        return {
          ok: true,
          taskId,
          status: 'cancelled',
          previousStatus: 'awaiting_approval',
          idempotent: false,
          reason,
        };
      }
      const failure = stoppedFailureText(reason);
      if (entry?.workspaceLease) {
        // 有托管工作区：收尾（settle）由 task.failed 事件的 releaseAwaitingHold 统一做
        //   （现场保存**只一次**）—— 这里只落终态，不重复 settle。
        manager.failTask(taskId, failure);
      } else {
        // 无托管工作区：走既有失败现场保存口（cwd 里的产物要留下）。
        const cwd = resolveDispatchCwd(cwdProvider, logger, task.characterId, task.instanceId ?? undefined);
        await failTaskWithRescue(task, failure, cwd);
      }
      return {
        ok: true,
        taskId,
        status: 'failed',
        previousStatus: 'awaiting_approval',
        idempotent: false,
        reason,
      };
    }

    // ⑤ running：必须有**本进程的执行现场**才能停。
    //    没有 ⇒ 如实拒绝（状态说在跑但执行在别处：假停止只会留下一条死任务 + 活进程）。
    const active = activeRuns.get(task.characterId);
    if (!active || active.taskId !== taskId) {
      return {
        ok: false,
        code: 'no-active-run',
        status: task.status,
        message: `任务「${taskId}」在本进程没有执行现场，无法受控停止（不能只改状态而让进程继续跑）`,
      };
    }
    recordStopRequest(taskId, reason, 'running');
    // 投递结局清账（task_1797364262794_1）：停止已受理 ⇒ 在途追加指令的结局不再有意义，
    // 未被读走的按 null 结案（读口如实回 null，不假装投过）。
    dropSteerDeliveryOutcome(taskId);
    // ⑥ 发起停止：abort ⇒ transport 杀进程树 ⇒ 流以 error{aborted} 收尾 ⇒ 既有失败收尾。
    active.controller.abort(reason);
    return {
      ok: true,
      taskId,
      status: task.status,
      previousStatus: 'running',
      idempotent: false,
      reason,
    };
  };

  /**
   * **执行体在场的只读探针**（@since task_1797792082052_2 · mission_103 SPEC P1）——
   * 「这条任务此刻还有没有在跑的 worker 进程」。口径写在 `TaskService.taskExecutionSite`
   * 的接口注释里（那儿是契约面）；这里只给实现。
   *
   * why 是**只读**：编组级联要逐条问「这条挂载任务的执行体还在不在」——
   *   `stopTask` 的 `no-active-run` 结局也是这个事实，但它是终态动作（真停一次就 abort 了一轮），
   *   拿它当探针会把「还在跑的活儿」先停掉再问 ⇒ 探针必须是纯读。
   *
   * 事实来源（本进程闭包里的三样）：
   *   ① `activeRuns` —— 本进程真有执行现场的那些轮次（派单式任务的唯一执行处）；
   *   ② 任务的认领记录 —— 拉取式任务的执行体在外部 worker 那边，租约是它唯一的在场凭据；
   *   ③ `restartResume` 标记 —— 跨重启可续接的任务由既有续接通道接管，本进程没现场 ≠ 执行体没了。
   */
  const taskExecutionSite = (taskId: string): ExecutionSiteState => {
    const task = coreTaskById(taskId);
    if (!task) return 'unknown';
    if (task.status !== 'running') return 'unknown';
    // 跨重启可续接：既有续接通道能把它接回去 ⇒ 判不了（判死会毁掉续接这条路）。
    if (restartResumeMarkerOf(task)) return 'unknown';
    // 拉取式：执行体在外部 worker 那边 ⇒ 租约活着就是活着，过期就是没了。
    if (isPullTask(task)) {
      const lease = claimLeaseStateOf(task, pullNow());
      if (lease === 'live') return 'alive';
      if (lease === 'expired') return 'gone';
      return 'unknown';
    }
    // 派单式：本进程是唯一能执行它的地方 ⇒ 没有现场就是执行体没了。
    const active = activeRuns.get(task.characterId);
    if (active && active.taskId === taskId) return 'alive';
    return 'gone';
  };

  /**
   * **工作区活动事实读口**（@since task_1798415958456_27 · R2 返修 · 需求①）——
   *   「这条运行中任务此刻的工作区在哪、主进程 pid 是多少」。
   *
   * why 在服务侧：失联探测的①级活动台账此前只认执行体输出 ⇒ 工具调用阶段的真进展
   *   不可见。要判「工作区有进展」就得知道工作区在哪——**只有本服务握着那把租约**。
   *   两字段都来自执行现场（{@link ActiveTaskRun.workspacePath} 各轮 spawn 现场回填 /
   *   {@link ActiveTaskRun.pid} onIdleCheck 回执记录）⇒ 不在服务里另存一份租约账本。
   *
   * 口径：纯读（不改状态、不发事件、不杀进程）；
   *   任务不在 / 不是 running / 本进程没有执行现场 ⇒ null
   *   （判不了就是判不了，不猜）；pid 没观测到 ⇒ 该字段 null（缺席就是缺席）。
   */
  const taskWorkspaceActivityFacts = (taskId: string): TaskWorkspaceActivityFacts | null => {
    const task = coreTaskById(taskId);
    if (!task) return null;
    if (task.status !== 'running') return null;
    const active = activeRuns.get(task.characterId);
    if (!active || active.taskId !== taskId) return null;
    return { workspacePath: active.workspacePath, pid: active.pid };
  };

  /**
   * **判死后停执行体**（@since task_1798415958456_27 · R2 返修 · 需求②）——
   *   受理一次中止（abort ⇒ transport 杀整棵进程树），并把主进程 pid 交回给调用方，
   *   由调用方按 proc 事实确认进程「真的退出」。
   *
   * ============ 为什么不走 stopTask============
   *   `stopTask` 对 running 任务会先走失败收尾落 **aborted** 终态——而失联判死的时序是
   *   **先**落 idle_timeout 终态（boot 的 failTask 回调）、**后**停进程 ⇒ 那时任务已终态，
   *   `stopTask` 会走幂等 / not-running 分支直接返回，**进程根本没被杀**。
   *   本方法绕开状态机：只动 {@link ActiveTaskRun.controller}（abort ⇒ runtime 杀树），
   *   **不落终态、不改失败分类码、不记 stopRequest**——abort 后的事件流收尾（error 事件）
   *   由既有失败链接管，而那条链对已终态任务 `manager.failTask` 返回 null（历史不改写），
   *   `settleTaskWorkspace` 照常执行 ⇒ WIP 快照按**最终工作区**落（正是需求②要的口径）。
   *
   * 口径：只对「本进程确有执行现场」的任务受理；没有现场 ⇒ 如实回 `ok:false`（不假装停了）。
   */
  const terminateExecutionAfterVerdict = async (
    taskId: string,
    reason: string
  ): Promise<TaskExecutionAbortOutcome> => {
    const task = coreTaskById(taskId);
    if (!task) {
      return { ok: false, pid: null, detail: `任务「${taskId}」不存在，无执行体可停` };
    }
    const active = activeRuns.get(task.characterId);
    if (!active || active.taskId !== taskId) {
      return {
        ok: false,
        pid: null,
        detail: `任务「${taskId}」在本进程没有执行现场（可能已收尾）——不假装停了`,
      };
    }
    const pid = active.pid;
    active.controller.abort(new Error(reason));
    return {
      ok: true,
      pid,
      detail: `已受理中止（abort ⇒ 杀整棵进程树）；主进程 pid=${pid ?? '未观测到'}；等待收尾由既有失败链接管`,
    };
  };

  /**
   * **等判死后的进程真正退出**（@since task_1798415958456_27 · R2 返修 · 需求②）——
   *   按主进程 pid 轮询 `/proc/<pid>/stat`（proc 事实，不靠状态机臆断），等它退出或到预算。
   *
   * why 独立成口：需求②的红线是「停不掉时如实留痕，不伪造已停」—— 调用方（boot 的
   *   判死收尾）拿这份回执决定留痕措辞：等到了 ⇒ 常规收尾；到界仍活着 ⇒ 留痕
   *   「宣判后仍有写入」并按最终工作区留 WIP（既有 settle 链本就按最终工作区落）。
   * pid 没观测到 ⇒ 不等（`exited:false`、waitedMs=0——不是「等了没退」，是「没对象可等」）。
   */
  const waitForProcessExitAfterVerdict = async (
    taskId: string,
    options?: { readonly timeoutMs?: number; readonly pollIntervalMs?: number }
  ): Promise<TaskExecutionVerdictOutcome> => {
    const task = coreTaskById(taskId);
    const active = task ? activeRuns.get(task.characterId) : undefined;
    const pid = active && active.taskId === taskId ? active.pid : null;
    if (pid === null) {
      return { exited: false, pid: null, waitedMs: 0, detail: '未观测到本轮主进程 pid，无从等待' };
    }
    const budgetMs = Math.max(0, options?.timeoutMs ?? 10_000);
    const intervalMs = Math.max(20, options?.pollIntervalMs ?? 200);
    const startedAt = Date.now();
    // 进程死活按 proc 事实判：`kill(pid, 0)`（EPERM = 活着但没权限探，也算活）——
    //   why 不 import proc-fs：本模块在浏览器 client 静态 import 图上（client 图守卫红线），
    //   proc-fs 拖 fs 进来；`kill(pid,0)` 是进程内建能力，零依赖、语义与 isProcessAlive 同源。
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        return code === 'EPERM';
      }
    };
    while (Date.now() - startedAt < budgetMs) {
      if (!alive()) {
        const waitedMs = Date.now() - startedAt;
        return { exited: true, pid, waitedMs, detail: `进程 ${pid} 已退出（等了 ${waitedMs}ms）` };
      }
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
    }
    const waitedMs = Date.now() - startedAt;
    return {
      exited: false,
      pid,
      waitedMs,
      detail: `进程 ${pid} 到界（${budgetMs}ms）仍存活 —— 宣判后仍有写入`,
    };
  };

  /**
   * 服务关停时的受控收尾（@since task_1797225421795_18）。
   *
   * why 经 stopTask：task_252 已经把「受理 → abort ⇒ 杀进程树 ⇒ 远端中止 ⇒ 失败现场保存
   *   与落库」全链收在**一个**入口里 —— 关停只是换了**谁**来发起停止（driver → 服务关停），
   *   不新增第二套停止路径，也不改状态机（终态仍是既有的 failed，failureCode 仍是 aborted）。
   *   **只收「本进程真有执行现场」的**（@since task_1797229384641_22 修正）：排队中的任务与
   *   待批准的挂单都**不收** —— 它们没有进程可杀，而按既有契约它们本来就该活过重启：
   *   排队活靠开机 `requeueOnBoot()` 交还任务泵（stratix-gateway/service/stratix-service.ts），
   *   挂单靠 task_249 的跨重启可续办（task-continuation-store.ts 文件头）。受控关停就是一次重启。
   *
   * 有界：总预算 `SERVICE_STOP_DRAIN_TIMEOUT_MS`。到界仍未收尾的任务**如实记日志**
   *   （带任务 id 与当时的相位，含「未能确认中止」措辞），然后继续关停 —— 收尾协程
   *   在后台照常跑完（race 不会取消输家），不卡进程退出。
   *
   * 时序红线：`off()`（退订 world 事件）必须排在等待**之后** —— task.failed 的
   *   落库（persistTask）/ 回流（onTaskSettled）/ 时间线与审批挂单释放
   *   （releaseAwaitingHold）全在 `handleEvent` 的订阅回调里，先退订就丢终态落库。
   */
  const drainActiveWorkForShutdown = async (): Promise<void> => {
    const budgetMs = Math.max(
      0,
      Math.min(10000, deps.serviceStopDrainTimeoutMs ?? SERVICE_STOP_DRAIN_TIMEOUT_MS),
    );
    const startedAt = Date.now();
    const deadline = startedAt + budgetMs;
    const left = (): number => Math.max(0, deadline - Date.now());

    // —— ① 在跑任务：逐条走既有受控停止入口（幂等：重复调用安全）——
    //   activeRuns 是「本进程真有执行现场」的权威事实 —— 只有它才有**进程要杀**。
    //   服务队列此刻先拍快照（② 用）：关停窗口里新派的任务不归这次关停收。
    const drainQueuedSnapshot = [...queues.values()].flat();
    const activeIds = [...activeRuns.values()].map((active) => active.taskId);
    for (const taskId of activeIds) {
      void stopTask(taskId, SERVICE_STOP_STOP_REASON);
    }

    // —— ①-b **待批准的挂单不在关停时收**（@since task_1797229384641_22 修正）——
    //   why：挂单（awaiting_approval）**没有进程可杀** —— 它的计划轮那一轮 CLI 已经正常退出了，
    //   要杀的东西不存在；stopTask 的 ④ 分支对它做的是「判失败 + 释放审批占位 + 消费续段记录」。
    //   而「挂单要跨重启活下来」是 task_249 的**产品契约**（task-continuation-store.ts 文件头：
    //   「P0-1 要求把这条续段做成**跨重启可续办**」）—— 受控关停**就是**一次重启：
    //   在这里把挂单判死，等于每次发版都吃掉用户正等着批准的计划（用户看不到、也追不回）。
    //   ⇒ 关停只收「本进程真有执行现场」的（①）与「排队中的」（②）；挂单原样留给重启后的水合。

    // —— ② **排队中的任务不收**（@since task_1797229384641_22 修正）——
    //   why：排队任务没有执行现场（没有进程要杀），而它**本来就该活过重启** ——
    //   组合根开机就调 `taskService.requeueOnBoot()`（stratix-gateway/service/stratix-service.ts
    //   「taskService.requeueOnBoot();」）把世界态里合法的 queued 任务交还任务泵开跑
    //   （task_1796767995938_7 的设计：「开机把合法 queued 任务重新交给任务泵」）。
    //   在关停时把它们 cancel 掉，等于**掐掉这条恢复路径**：用户派出去还没排上的活，
    //   每次发版都静默消失。⇒ 关停只收「本进程真有执行现场」的（①）；排队任务原样留 queued。
    //   这与「stop 窗口里的新任务留 queued」是同一口径：**排队活不归关停收**。
    //   窗口内的出队也不会发生：started=false 已把 `enqueue` 的 `if (started) pump` 闸
    //   与 pump 顶部的 `!started` 闸一起关上（双保险）。
    if (drainQueuedSnapshot.length > 0) {
      logger(
        `[task-service] 服务关停：排队任务 ${drainQueuedSnapshot.length} 条不收（无执行现场，` +
          `且开机由 requeueOnBoot 交还任务泵）—— 留 queued，重启后接着跑`,
      );
    }

    // —— ③ 等在跑轮次完整收尾（active.done 由 runTask 的 finally 触发）——
    const unfinished: string[] = [];
    for (const characterId of [...activeRuns.keys()]) {
      const active = activeRuns.get(characterId);
      if (!active) continue;
      const finished = (await withBudget(active.done, left())) !== null;
      if (!finished) unfinished.push(active.taskId);
    }
    // 只等**这次真在收的**执行现场（① 发起的那几条）—— busy / 挂单占位不再等：
    //   挂单是故意留下的（①-b），等它等于白等到预算耗尽（每次带挂单关停都拖满 8s）。
    while (activeRuns.size > 0) {
      if (Date.now() >= deadline) {
        for (const characterId of activeRuns.keys()) {
          const active = activeRuns.get(characterId);
          if (active && !unfinished.includes(active.taskId)) unfinished.push(active.taskId);
        }
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    // —— ④ 到界没收完的如实记账：记日志 + 继续关停（不卡进程退出）——
    if (unfinished.length > 0) {
      const phases = [...activeRuns.values()]
        .filter((active) => unfinished.includes(active.taskId))
        .map((active) => `${active.taskId}（本进程仍有执行现场）`);
      if (phases.length > 0) {
        logger(
          `[task-service] 服务关停：等待 ${budgetMs}ms 内未能确认中止，继续关停 —— ` +
            `任务 ${phases.join('、')} 未收尾；重启后按既有孤儿对账口径判 failed（未能确认中止）`,
        );
      }
    }
    // 挂单是**有意留下**的（①-b），不是「没收干净」—— 单独记一行，免得被误读成漏收。
    const leftAwaiting = [...awaitingTasks.values()].map((entry) => entry.task.id);
    if (leftAwaiting.length > 0) {
      logger(
        `[task-service] 服务关停：挂单 ${leftAwaiting.length} 条不在关停时收` +
          `（task_249 契约：挂单跨重启可续办）—— 重启后由新实例水合，用户批准后继续`,
      );
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed > 50) {
      logger(`[task-service] 服务关停：在跑/挂起/排队任务收尾完成（耗时 ${elapsed}ms）`);
    }
  };

  /**
   * 运行中追加一条指令（steer，mission_1796770596115_10 S2）。
   * 口径与 stopTask 对称：先查受理表（already-steering / stopping），再查相位，再要本进程的执行现场；
   * 受理 = 写审计 + 记受理表 + abort 当前轮；续轮由当前轮的 error{aborted} 分支接手（runSteerRound）。
   *
   * 跨副本（@since task_1798725039410_7）：给了 `instanceId` ⇒ 按**那一本副本**取那条任务
   *   （live store 一次只装一本副本 ⇒ 别的副本的任务不在 live 里）；执行现场（activeRuns）
   *   是进程级的 ⇒ 任务在跑就能追加，resume / restart 判定与只延不缩等语义逐字不变。
   */
  const steerTask = async (
    taskId: string,
    rawInstruction: string,
    rawBy: string,
    instanceId?: ProjectInstanceId,
  ): Promise<TaskSteerOutcome> => {
    const instruction = rawInstruction.trim();
    const by = rawBy.trim() || 'unknown';
    if (instruction.length === 0 || instruction.length > MAX_TASK_STEER_INSTRUCTION_LEN) {
      return {
        ok: false,
        code: 'invalid-instruction',
        status: null,
        message: `追加指令不能为空，且不能超过 ${MAX_TASK_STEER_INSTRUCTION_LEN} 个字符`,
      };
    }
    const task =
      instanceId === undefined
        ? coreTaskById(taskId)
        : coreTaskByIdInInstance(taskId, scopeOf(instanceId));
    if (!task) {
      return { ok: false, code: 'not-found', status: null, message: `任务「${taskId}」不存在` };
    }
    if (task.status !== 'running') {
      return {
        ok: false,
        code: 'not-running',
        status: task.status,
        message: `任务「${taskId}」当前是 ${task.status} 相位，只有运行中的任务能追加指令`,
      };
    }
    if (steerRequests.has(taskId)) {
      return {
        ok: false,
        code: 'already-steering',
        status: task.status,
        message: `任务「${taskId}」上一条追加指令还没被接手`,
      };
    }
    if (stopRequestOf(taskId)) {
      return { ok: false, code: 'stopping', status: task.status, message: `任务「${taskId}」已受理停止` };
    }
    if (task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX)) {
      return { ok: false, code: 'evaluation-active', status: task.status, message: `任务「${taskId}」是自循环任务，不追加指令` };
    }
    const active = activeRuns.get(task.characterId);
    if (!active || active.taskId !== taskId) {
      // 挂着阻塞提问的 pull 任务没有执行现场 —— 它不是「没法接指令」，而是「停下来等人答」。
      //   这条指令就是那个回答：记账 + 把阶段挪出 needs_copilot（question 键剔除）+ 顺手续一次租
      //   （L5128 既有注释预言了这条切片：要把阶段挪出 needs_copilot，并顺手续一次租）。
      //   不建 SteerRequest、不 abort、不开投递登记 —— 没有「续轮投递」这回事，worker 拿到
      //   清了提问的 pipeline 就继续原 run。租约续不上不阻断清标记（sweep 会按既有时限收，
      //   与提问不计租的口径一致：这里只负责把「答完」落账，不替 sweep 做裁决）。
      if (isPullTask(task) && task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT && task.pipeline.question) {
        const at = Date.now();
        recordPullResultEvent(task, 'task.question_answered', {
          task_id: taskId,
          answer: instruction,
          at,
        });
        patchPullTaskPipeline(taskId, pipelineAfterSteerAnswer(task.pipeline));
        manager.renewTaskLease(taskId, DEFAULT_CLAIM_LEASE_MS);
        return { ok: true, taskId, status: task.status, mode: 'answered' };
      }
      return {
        ok: false,
        code: 'no-active-run',
        status: task.status,
        message: `任务「${taskId}」在本进程没有执行现场，无法追加指令`,
      };
    }
    // —— resume / restart 判定（@since task_1798483731413_34 · 双写者防损）——
    //   事故（task_1798466215231_11 / mission_1798469685127_3）：判定原来只看内存台账
    //   `taskSessionIds`（CLI **回报**的会话 id）—— openclaw 网关形态运行中不回报会话
    //   事件（id 要等 CLI 返回才有）⇒ service 重启后续跑任务的活写者（explicit 会话）
    //   在场却验不出 ⇒ 误判 restart 重发原合同，同一 worktree 拉进第二个写者。
    //   fix：补第②级证据 —— 「本进程**拉起**的生效独占会话台账」（`taskLaunchSessionIds`，
    //   见台账定义处注释）：两级台账任一验到都走 resume（attach 同一会话，接手不双写）；
    //   两处都验不出 ⇒ 维持 restart 既有行为（重发原合同；MCP 工具回执形状逐字不变，
    //   无需扩合同）。
    const rememberedSessionId =
      taskSessionIds.get(taskId) ?? taskLaunchSessionIds.get(taskId) ?? null;
    const mode: 'resume' | 'restart' = rememberedSessionId !== null ? 'resume' : 'restart';
    const request: SteerRequest = { instruction, by, at: Date.now(), mode };
    steerRequests.set(taskId, request);
    // 投递结局登记（task_1797364262794_1）：受理即登记 deferred，结局由续轮投递现场异步
    // 落账（runSteerRound 三档）—— 受理回执不阻塞，读口 `steerDeliveryOutcome` 问了才取。
    openSteerDeliveryOutcome(taskId);
    if (deps.onTaskSteer) {
      try {
        deps.onTaskSteer({ taskId, characterId: task.characterId, who: by, instruction, at: request.at, mode });
      } catch (error) {
        logger(`[task-service] 追加指令审计回调抛错（${taskId}）：${describe(error)}`);
      }
    }
    recorder.step(task.id, '已追加指令', `mode=${mode}`);
    // 挂着阻塞提问的任务（push 或 pull-with-run）：受理即先清标记 —— 这条 steer 的正文就是回答。
    //   why 在 abort 前清：指令经续轮投递给 worker，提问已得到答案，阶段不该在续轮开始前还停在
    //   needs_copilot（「需要你」读到就是幽灵条目）。pull 任务的 lease 续租由续轮口径兜，不在此处。
    if (task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT && task.pipeline.question) {
      recordPullResultEvent(task, 'task.question_answered', {
        task_id: taskId,
        answer: instruction,
        at: request.at,
      });
      patchPullTaskPipeline(taskId, pipelineAfterSteerAnswer(task.pipeline));
    }
    active.controller.abort(TASK_STEER_ABORT_REASON);
    return { ok: true, taskId, status: task.status, mode };
  };

  /**
   * 运行中延长合同墙钟（steer 延时模式，@since task_1797841281754_3）——
   *   口径（与 steerTask 同一条受理链的形状：校验 → 状态写 → 审计 → 现场生效，失败面装进 code 不抛）：
   *   1. **入参校验**：timeoutMs 必须是 1..MAX_TASK_TIMEOUT_EXTENSION_MS 的正整数（收的是**增量**，
   *      ⇒ new 必然晚于 old，「缩」在这条口径下**不可表达**——状态②的「缩 / 非法」由工具层对
   *      非法入参的拒收覆盖）；reason trim 后 1..MAX_TASK_TIMEOUT_REASON_LEN 码点，进审计留痕。
   *   2. **只认 running**：其余相位拒 `not-running`（现行 steer 文案口径一致，不扩面）。
   *   3. **期限可算才受理**：`absoluteDeadlineAt` 算不出（没开工 / 无硬超时）⇒ 拒 `no-deadline`
   *      —— 没有可延的期限不凭空造一个。
   *   4. **合同写**：`task.timeoutMs` 在**当前值**上累加（缺省按 defaultTimeoutMs 记账），
   *      setState + persist 同一拍；兜底巡检（reapTimedOutTasks）读的是状态面的同一份账
   *      ⇒ 下一拍巡检自动按新期限放行，无需另改。
   *   5. **审计**：`deps.onTaskTimeoutExtend` try/catch 仿 steer 的样板（抛错只记日志，不回滚受理）。
   *   6. **在飞轮次生效**：`activeRuns` 命中且 taskId 相符时调登记进来的 `extendDeadlineAt`
   *      —— runtime 拒收（已触发 / 未武装）只记日志，**不判失败**：合同已经改了，
   *      下一轮 spawn 自会按新期限武装；在飞计时器若已到点，杀是它应得的裁决。
   *
   * 跨副本（@since task_1798725039410_7）：给了 `instanceId` ⇒ 按那一本副本取任务与锚点，
   *   合同写回**它所属副本**（不在 live store 里就写镜像桶）；「只延不缩」的口径不变
   *   （收的是增量 ⇒ new 必然晚于 old）。
   */
  const extendTaskTimeout = async (
    taskId: string,
    rawTimeoutMs: number,
    rawReason: string,
    rawBy: string,
    auditNote?: TaskTimeoutExtendAuditNote,
    instanceId?: ProjectInstanceId,
  ): Promise<TaskTimeoutExtendOutcome> => {
    const reason = rawReason.trim();
    const by = rawBy.trim() || 'unknown';
    const validTimeoutMs =
      typeof rawTimeoutMs === 'number' &&
      Number.isInteger(rawTimeoutMs) &&
      rawTimeoutMs >= 1 &&
      rawTimeoutMs <= MAX_TASK_TIMEOUT_EXTENSION_MS;
    const validReason =
      reason.length > 0 && Array.from(reason).length <= MAX_TASK_TIMEOUT_REASON_LEN;
    if (!validTimeoutMs || !validReason) {
      return {
        ok: false,
        code: 'invalid-input',
        status: null,
        message:
          `延长时长必须是 1..${MAX_TASK_TIMEOUT_EXTENSION_MS} 的整数毫秒，` +
          `理由 trim 后须为 1..${MAX_TASK_TIMEOUT_REASON_LEN} 个码点`,
      };
    }
    const task =
      instanceId === undefined
        ? coreTaskById(taskId)
        : coreTaskByIdInInstance(taskId, scopeOf(instanceId));
    if (!task) {
      return { ok: false, code: 'not-found', status: null, message: `任务「${taskId}」不存在` };
    }
    if (task.status !== 'running') {
      return {
        ok: false,
        code: 'not-running',
        status: task.status,
        message: `任务「${taskId}」当前是 ${task.status} 相位，只有运行中的任务能延长墙钟`,
      };
    }
    const oldDeadlineAt = absoluteDeadlineAt(taskId, instanceId);
    if (oldDeadlineAt === undefined) {
      return {
        ok: false,
        code: 'no-deadline',
        status: task.status,
        message: `任务「${taskId}」没有可延的墙钟期限（未开工或没有配置硬超时）`,
      };
    }
    const at = Date.now();
    const newDeadlineAt = oldDeadlineAt + rawTimeoutMs;
    const updated: CharacterTask = {
      ...task,
      timeoutMs: (task.timeoutMs ?? defaultTimeoutMs) + rawTimeoutMs,
    };
    // 合同写回**那条任务所在的那本副本**（跨副本时不在 live store 里 ⇒ 写它的镜像桶；
    //   绝不把别的副本的任务插进当前 live store）。
    writeTaskRowInInstanceView(manager.store, taskId, () => updated);
    persist(taskEventToRecord(updated));
    recorder.step(task.id, '已延长墙钟', `+${rawTimeoutMs}ms → ${new Date(newDeadlineAt).toISOString()}`);
    if (deps.onTaskTimeoutExtend) {
      try {
        deps.onTaskTimeoutExtend({
          taskId,
          characterId: task.characterId,
          who: by,
          at,
          oldDeadlineAt,
          newDeadlineAt,
          reason,
          // —— 审计附注（@since task_1798219214484_41）：**只在本路径上传** ⇒
          //   不传附注的既有调用（补授权联动那条）审计行形状逐字不变（回归门零影响）。
          ...(auditNote !== undefined
            ? {
              addedMs: auditNote.addedMs,
              renewalCount: auditNote.renewalCount,
              renewalKind: auditNote.renewalKind,
            }
            : {}),
        });
      } catch (error) {
        logger(`[task-service] 墙钟延长审计回调抛错（${taskId}）：${describe(error)}`);
      }
    }
    const run = activeRuns.get(task.characterId);
    if (run && run.taskId === taskId && run.extendDeadlineAt !== undefined) {
      try {
        const accepted = run.extendDeadlineAt(newDeadlineAt);
        if (!accepted) {
          logger(
            `[task-service] 墙钟延长已入账，但在飞轮次拒收续期（${taskId}）：` +
              `计时器未武装或已触发 —— 下一轮 spawn 自会按新期限武装`
          );
        }
      } catch (error) {
        logger(`[task-service] 墙钟续期句柄抛错（${taskId}）：${describe(error)}`);
      }
    }
    return {
      ok: true,
      taskId,
      taskStatus: task.status,
      oldDeadlineAt,
      newDeadlineAt,
      addedMs: rawTimeoutMs,
      at,
    };
  };

  /**
   * **补授权受理联动墙钟续期**（@since task_1798167182871_1 · mission_1798081877280_37 R1）——
   *   扩域批准后，任务墙钟按「剩余工作量」续期（下限 = 该任务既有 timeout-ms），
   *   消灭「批了也做不完」（事故：task_1798078110915_12，11:05:15 补授权受理，
   *   11:08:31 墙钟到点杀进程 ⇒ 扩域后只剩 3.5 分钟）。
   *
   * ============ 续期量口径（单一事实源就在这里）============
   *   `requestedMs = max(既有 timeout-ms, 已开工墙钟消耗)`
   *   - **既有 timeout-ms** = `task.timeoutMs ?? defaultTimeoutMs`（合同派单时给的硬超时总量；
   *     服务级缺省同 {@link effectiveDeadlineMs}，与墙钟/兜底巡检读的是同一份账）。
   *   - **已开工墙钟消耗** = `now - task.startedAt`：补授权受理往往发生在开工很久之后，
   *     绝对到期时刻锚在 `startedAt`（B-2 口径）⇒ 只加 timeout-ms 时，新到期时刻可能仍早于
   *     「受理时刻 + 一个完整合同预算」⇒ 把已消耗的墙钟一并补上，新到期时刻恒 ≥ 受理时刻 + timeout-ms。
   *   - 取 max ⇒ **下限口径**：受理那一刻起至少还有一个完整合同预算（「受理时刻起再给一个完整合同预算」）。
   *   - 夹紧到 {@link MAX_TASK_TIMEOUT_EXTENSION_MS}（单次延长上限，与工具 schema 同一口径）：
   *     超上限时按上限续并把 `clamped` 标真（如实留痕，不假装给满了）。
   *
   * ============ 为什么不按「新增路径条数」加成============
   *   路径条数与剩余工作量没有稳定关系（补 1 条路径也可能要重跑整套验证），
   *   且会让预算取决于人工拆批的粒度 ⇒ 取下限口径（可预期、与授权条数无关）。
   *
   * ============ 纪律============
   *   - **必须走既有 {@link extendTaskTimeout}**：墙钟与兜底巡检（reapTimedOutTasks）共用同一
   *     绝对到期时刻（B-2）—— 这里只算「加多少」，加法、状态写、审计、在飞轮次重排全归 extendTaskTimeout
   *     （**不许另起计时器**）。
   *   - **只认 running**：其余相位拒 `not-running`（与 extendTaskTimeout 同一口径，不扩面）。
   *   - **不阻断授权受理**：续期失败（not-running / no-deadline / invalid-input）由调用方如实留痕，
   *     补授权本身照常受理（合同已经改了）。
   */
  const renewTaskTimeoutAfterPathAuthorization = async (
    taskId: string,
    rawReason: string,
    rawBy: string,
  ): Promise<TaskTimeoutRenewalOutcome> => {
    const by = rawBy.trim() || 'unknown';
    // 跨副本（@since task_1798725039410_7）：那条任务不在 live store 里（活动副本没装它）⇒
    //   按它归属的副本取（镜像桶）；墙钟锚点与合同写回都在那一本副本上。
    const liveTask = coreTaskById(taskId);
    const ownerInstance = liveTask === null ? ownerInstanceOfTaskRow(manager.store, taskId) : null;
    const task =
      liveTask ?? (ownerInstance === null ? null : readTaskRowInInstance(manager.store, ownerInstance, taskId));
    if (!task) {
      return {
        ok: false,
        taskId,
        code: 'not-found',
        taskStatus: null,
        message: `任务「${taskId}」不存在`,
      };
    }
    if (task.status !== 'running') {
      return {
        ok: false,
        taskId,
        code: 'not-running',
        taskStatus: task.status,
        message: `任务「${taskId}」当前是 ${task.status} 相位，只有运行中的任务能续期墙钟`,
      };
    }
    const oldDeadlineAt = absoluteDeadlineAt(taskId, ownerInstance ?? undefined);
    if (oldDeadlineAt === undefined) {
      return {
        ok: false,
        taskId,
        code: 'no-deadline',
        taskStatus: task.status,
        message: `任务「${taskId}」没有可续的墙钟期限（未开工或没有配置硬超时）`,
      };
    }
    const at = Date.now();
    // 既有硬超时总量（合同账：任务自身优先，缺省回落服务级缺省）。
    const budgetMs = effectiveDeadlineMs(task);
    // 已开工墙钟消耗（startedAt 是 B-2 的锚点；缺 startedAt 时按 0 算 ⇒ 交给 budgetMs 兜底）。
    const elapsedMs = typeof task.startedAt === 'number' ? Math.max(0, at - task.startedAt) : 0;
    const requestedMs = Math.max(budgetMs, elapsedMs);
    const appliedMs = Math.min(requestedMs, MAX_TASK_TIMEOUT_EXTENSION_MS);
    const outcome = await extendTaskTimeout(
      taskId,
      appliedMs,
      rawReason,
      by,
      undefined,
      ownerInstance ?? undefined,
    );
    if (!outcome.ok) {
      return {
        ok: false,
        taskId,
        code: outcome.code === 'invalid-input' ? 'invalid-input' : outcome.code,
        taskStatus: outcome.status,
        message: outcome.message,
      };
    }
    return {
      ok: true,
      taskId,
      taskStatus: outcome.taskStatus,
      oldDeadlineAt: outcome.oldDeadlineAt,
      newDeadlineAt: outcome.newDeadlineAt,
      addedMs: outcome.addedMs,
      requestedMs,
      clamped: requestedMs !== appliedMs,
      at: outcome.at,
    };
  };

  // 组合根接线（@since task_1798167182871_1）：本执行环按 store 实例自登记续期端口 ——
  //   补授权受理面（gateway 的 task-path-authorization）没有执行环实例，只能按 store 认人。
  //   why 是 WeakMap 而不是全局单槽：渲染侧 / service 侧可能各有一份执行环（不同 store），
  //   按 store 认人才不会续错那一份的墙钟。
  const timeoutRenewalPort: TaskTimeoutRenewalPort = (request) =>
    renewTaskTimeoutAfterPathAuthorization(request.taskId, request.reason, request.by);
  registerTaskTimeoutRenewalPort(manager.store, timeoutRenewalPort);

  const evaluationWorkspacePreparations = new Map<string, Promise<TaskWorkspaceLease>>();
  const evaluationWorkspaces = new Map<string, TaskWorkspaceLease>();
  const evaluationSettlements = new Map<string, Promise<CharacterTask | null>>();

  const prepareEvaluationWorkspace = (taskId: string): Promise<TaskWorkspaceLease> => {
    const prepared = evaluationWorkspaces.get(taskId);
    if (prepared) return Promise.resolve(prepared);
    const active = evaluationWorkspacePreparations.get(taskId);
    if (active) return active;
    const preparation = (async (): Promise<TaskWorkspaceLease> => {
      const task = coreTaskById(taskId);
      if (!task || !task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX)) {
        throw new Error(`任务 ${taskId} 不是 TeamPlan evaluation lane 任务`);
      }
      if (!task.workspace) throw new Error(`任务 ${taskId} 未声明隔离工作区`);
      if (!deps.workspaceLifecycle) throw new Error('当前执行环没有 worktree 托管器');
      const sourceCwd = resolveDispatchCwd(cwdProvider, logger, task.characterId, task.instanceId ?? undefined);
      if (!sourceCwd) throw new Error('当前执行环没有项目根，无法准备隔离工作区');
      const lease = await deps.workspaceLifecycle.prepare({
        taskId: task.id,
        sourceCwd,
        workspace: task.workspace,
      });
      evaluationWorkspaces.set(taskId, lease);
      return lease;
    })();
    evaluationWorkspacePreparations.set(taskId, preparation);
    preparation.then(
      () => evaluationWorkspacePreparations.delete(taskId),
      () => evaluationWorkspacePreparations.delete(taskId),
    );
    return preparation;
  };

  const startEvaluationTask = async (taskId: string): Promise<TaskWorkspaceLease> => {
    const lease = await prepareEvaluationWorkspace(taskId);
    const task = coreTaskById(taskId);
    if (!task) throw new Error(`任务 ${taskId} 不存在`);
    if (task.status === 'running') return lease;
    if (task.status !== 'queued') throw new Error(`evaluation 任务 ${taskId} 当前是 ${task.status}，不能开工`);
    const started = manager.startTask(taskId);
    if (!started) throw new Error(`evaluation 任务 ${taskId} 未能从 queued 迁移到 running`);
    recorder.begin({ taskId, characterId: task.characterId, prompt: task.prompt });
    recorder.step(taskId, '工作区已创建', `${lease.branch} @ ${lease.cwd}`);
    recorder.step(taskId, '执行开始', 'agent=evaluation');
    return lease;
  };

  const settleEvaluationTask = (
    taskId: string,
    outcome: 'completed' | 'failed',
    output: string,
  ): Promise<CharacterTask | null> => {
    const active = evaluationSettlements.get(taskId);
    if (active) return active;
    const settlement = Promise.resolve().then(async (): Promise<CharacterTask | null> => {
      const task = coreTaskById(taskId);
      if (!task || !task.idempotencyKey?.startsWith(TEAM_PLAN_EVALUATION_TASK_PREFIX)) {
        throw new Error(`任务 ${taskId} 不是 TeamPlan evaluation lane 任务`);
      }
      if (task.status === 'completed' || task.status === 'failed') return task;
      if (task.status !== 'running' && task.status !== 'queued') return task;
      const lease = evaluationWorkspaces.get(taskId) ?? null;
      const fullText = output.trim() || (outcome === 'completed'
        ? '（evaluation 已完成，无文本输出）'
        : 'evaluation 未提供失败原因');
      recorder.outputTail(taskId, output);
      if (outcome === 'failed') {
        await failTaskWithRescue(task, fullText, lease?.cwd, lease);
        return coreTaskById(taskId);
      }
      if (task.status !== 'running' || !lease) {
        await failTaskWithRescue(task, 'evaluation 任务未开工或工作区租约不存在，拒绝完成', lease?.cwd, lease);
        return coreTaskById(taskId);
      }
      const settledOutput = await settleCompletedTaskWorkspace(task, lease, fullText, lease.cwd);
      if (settledOutput === null) return coreTaskById(taskId);
      completeTaskAndSettle(task, settledOutput, output);
      return coreTaskById(taskId);
    });
    evaluationSettlements.set(taskId, settlement);
    return settlement;
  };

  let stop: (() => void) | null = null;
  // 收尾窗口里尚未退订的旧订阅（@since task_1797229384641_22）：stop() 把退订排在收尾之后，
  //   而 stop 同步清 null 允许立刻 start() —— 若不等收尾就重启，新旧两条订阅会并存到收尾结束，
  //   窗口里每个事件被处理两次（双落库/双回流，用例 ⑨ 钉住）。start() 时让旧订阅立刻退位。
  let pendingStopOff: (() => void) | null = null;

  return {
    prepareEvaluationWorkspace,
    startEvaluationTask,
    settleEvaluationTask,

    // 直连 core/bus 单例（与 game-save-coordinator 同一手法：app → core 是合法依赖方向，
    // 单测隔离靠 resetBus，不必为订阅口多开一层注入）。
    start: (): (() => void) => {
      if (stop) return stop;
      // 收尾未完就重启（stop 后不等收尾立刻 start）：旧订阅这一拍退位 —— 事件交付全归这条
      //   新订阅（handleEvent 是同一份实例闭包，收尾的终态落库/回流不丢）；退订有一次性闸，
      //   旧收尾 finally 里再调是空操作（不会误摘新订阅，mitt 按引用摘条目）。
      if (pendingStopOff) {
        const staleOff = pendingStopOff;
        pendingStopOff = null;
        staleOff();
      }
      const off = onWorldEvent(handleEvent);
      // 探测器落地那一拍的推送（@since task_1798035212011_3 · mission_1797931348321_4）：
      //   探测器逐条写 store ⇒ core runtime 广播 state ⇒ 这里收到「探测快照变了」⇒
      //   把等结论的队列推一把（重新守门）。**不轮询、不 sleep**。
      //   why 直连 core/bus：与上面那条 world 订阅同一手法（app → core 是合法依赖方向）。
      const offDetection = onState(onDetectionState);
      // 退订只做一次（@since task_1797229384641_22）：mitt 的 off 按**函数引用**摘第一个匹配项 ——
      //   收尾窗口里重启后，新订阅用的还是同一个 handleEvent 引用；旧退订若不设一次性闸，
      //   收尾 finally 里再调一次会把**新订阅**摘掉（重启后的活收不了，用例 ⑨ 钉住）。
      let offDone = false;
      const offOnce = (): void => {
        if (offDone) return;
        offDone = true;
        off();
        offDetection();
      };
      started = true;
      // 探测快照基线随 start 重取（@since task_1798035212011_3）：服务重启后快照可能已变，
      //   基线跟着当前真相走（别拿上一轮的签名判「没变」）。
      lastDetectionSignature = detectionSignatureOf(deps.getState().detectedAgents);
      // @since task_249：订阅**之后**再水合（损坏记录要 failTask ⇒ 会发 task.failed 事件，
      //   没订阅就收不到落库/回流）。世界尚未恢复的宿主（service 进程开机时）这一拍扑空，
      //   后续入口（enqueue / approve / isBusy）会再水合。
      hydrateAwaitingEntries();
      for (const characterId of queues.keys()) pump(characterId);
      // 拉取式任务的租约巡检（SAC A1）：到期的只标过期并递增 epoch；stop 时清定时器。
      startPullLeaseSweeper();
      // 孤儿巡检（@since task_1798191876454_1）：**常挂**（与租约巡检同款）—— 它看管的恰恰是
      //   「现场已经没了」的 running，没有现场信号可供起停；每拍 O(tasks) 内存扫描，空转廉价。
      startOrphanReaperSweeper();
      scheduleHeartbeat();
      // 硬超时兜底巡检（@since task_1797213020364_51）**不在此挂载**：它随执行现场起停
      //   （trackActiveRun 挂上 / 最后一条 finally 撤下）—— 只在有现场时才有存在意义，
      //   也让「stop 后不留定时器」的接线合同继续精确成立。
      // 服务关停的受控收尾（@since task_1797225421795_18）：关泵闸与清定时器是同步动作，
      //   收掉在跑任务要等 transport 杀树与失败落库 —— 等待内部化到 fire-and-forget
      //   协程（stop() 的签名与返回时机不变，gateway 10s 强退预算里留足了 8s 收尾预算）。
      //   时序红线：退订 off() 必须排在收尾**之后**（failed 的落库/回流全在 handleEvent 里），
      //   所以顺序是：关泵闸 + 清定时器（同步）→ 发起受控收尾并等终态落库 → 退订。
      stop = () => {
        if (!started) return; // 幂等：第二次 stop 什么都不做（既有合同：重复 stop 不抛、不重复收尾）
        started = false; // 关出队闸（enqueue 里 `if (started) pump` + pump 顶部 `if (!started) return`）—— 收尾期间不再派出新轮次
        // 巡检器的定时器**同步**清掉（@since task_1797229384641_22 修正）——
        //   「stop 后不留定时器」是既有接线合同（task-service.test.ts 的巡检器用例、
        //   stratix-gateway/service 的 F-06 用例都数着定时器个数）：清定时器与收尾无先后依赖，
        //   放在同步段里 —— stop() 一返回，定时器就已经没了。
        stopPullLeaseSweeper();
        stopTimeoutReaperSweeper();
        stopOrphanReaperSweeper();
        stopHeartbeat();
        stop = null; // 同步清掉：允许紧接着 start() 重新起环（旧的 stop() 也是同步清的）
        if (deps.serviceStopDrainEnabled === false) {
          // 「进程崩溃模拟」语义（**只给测试夹具用**，见 TaskServiceDeps 上的注释）：
          //   没有受控收尾 —— 在跑的轮次不 abort、失败不落库；服务直接退订、灯灭
          //   （旧的 stop() 行为，逐字不变）。
          off();
          offDetection();
          return;
        }
        // 受控收尾（生产语义）：关掉在跑的轮次（abort ⇒ 杀进程树 ⇒ 失败落库），
        //   等待有界（8s < gateway 的 10s 强退预算）。只收「本进程真有执行现场」的：
        //   排队中的与待批准的挂单**都不收**（无进程可杀；排队靠开机 requeueOnBoot 交还任务泵，
        //   挂单靠 task_249 契约跨重启可续办）—— 详见 drainActiveWorkForShutdown 的 ①-b / ②。
        pendingStopOff = offOnce; // start() 若在收尾结束前重启，由它先退这条旧订阅（防双订阅窗口）
        void drainActiveWorkForShutdown().finally(() => {
          if (pendingStopOff === offOnce) pendingStopOff = null;
          // 退订排在收尾之后（failed 的落库/回流全在 handleEvent 里 —— 先退订就丢终态落库）。
          offOnce();
        });
      };
      return stop;
    },

    isBusy: (characterId: string): boolean => {
      // @since task_249：观察口也是水合入口 —— 恢复中的审批必须先占住角色。
      hydrateAwaitingEntries();
      return busy.has(characterId);
    },

    queueLength: (characterId: string): number => queues.get(characterId)?.length ?? 0,

    // 受控停止（@since task_252）：外部 driver 停止在跑 / 待批准任务的唯一入口。
    stopTask,
    // 执行体在场只读探针（@since task_1797792082052_2 · mission_103 P1）：孤儿任务的受控出口靠它。
    taskExecutionSite,
    // 工作区活动事实读口 + 判死停口（@since task_1798415958456_27 · R2 返修）：失联判死路径的两个新端口。
    taskWorkspaceActivityFacts,
    terminateExecutionAfterVerdict,
    waitForProcessExitAfterVerdict,
    // run 回执读口（@since task_1797896411455_20 · Agent 兼容 S4）：受理 ≠ 完成两态 + 幂等键回查。
    runReceipt,
    runReceiptByIdempotencyKey,
    // 模型事实读口（@since task_1797910368377_15）：名义 / 实跑双字段 + 面板读数投影（同源）。
    modelFact,
    modelFactView,
    steerTask,
    // 墙钟延长（steer 延时模式，@since task_1797841281754_3）：运行中受理 → 合同改 → 审计 → 现场续期。
    extendTaskTimeout,
    // 补授权受理联动墙钟续期（@since task_1798167182871_1）：按剩余工作量续期（下限 = 既有 timeout-ms），
    //   内部走 extendTaskTimeout（同一份墙钟语义 + 同一拍绝对到期时刻）。
    renewTaskTimeoutAfterPathAuthorization,

    // steer 投递结局读口（task_1797364262794_1）：受理登记 → 续轮投递现场落账 → 这里消费。
    steerDeliveryOutcome,

    // 对账转 queued 的定向交接与既有开机全量交还共用同一条入队路径。
    requeueTask,
    requeueOnBoot,

    // 限流熔断的只读快照（@since task_264）：读口（HTTP / 调试）唯一的数据面。
    rateLimitSnapshot,
    requestChannelHeartbeat,
    setChannelHeartbeatInterval,
    resetChannelObservation,

    // 死因回放（@since task_1797343931564_13 · R7）：按 taskId 读 task_run 会话里的死亡来源链。
    deathSourceReplay: (taskId: string): TaskDeathSourceReplay => {
      const readSessionEvents = deps.sessionEventReader;
      if (!readSessionEvents) return { events: [], chain: null }; // 读口缺席：没有留证可读（不编造）
      const session = deps
        .getState()
        .sessions?.find((item) => item.refId === taskId && item.kind === 'task_run');
      if (!session) return { events: [], chain: null }; // 没有 task_run 会话 = 任务没跑过留证埋点
      let events: SessionEventView[];
      try {
        events = readDeathChainEvents(readSessionEvents, session.id);
      } catch (error) {
        // 读口炸了不许绑架回放面：按「没有留证」如实回（与 persistTask 的旁路纪律同一口径）。
        logger(`[task-service] 死因回放读事件流失败（${taskId}）：${describe(error)}`);
        return { events: [], chain: null };
      }
      const last = events.at(-1);
      const chain =
        last !== undefined && typeof last.payload === 'object' && last.payload !== null
          ? ((last.payload as { readonly detail?: unknown }).detail ?? null)
          : null;
      return {
        events,
        chain: typeof chain === 'string' && chain.length > 0 ? chain : null,
      };
    },

    // 拉取式任务（SAC A1）：一步认领 / 心跳续租 / 唤醒票台（见文件头「拉取式任务」一节）。
    claimPullTask,
    heartbeatPullTask,

    // 任务悬赏认领（@since task_1797240350850_1）：认领锁 / 人设倾向 / 自造任务受控通道。
    proposeSelfAuthoredTask: (input: SelfAuthoredTaskProposalInput): SelfAuthoredTaskProposalOutcome =>
      selfAuthoredTasks.propose(input),
    confirmSelfAuthoredTask: (
      id: string,
      reviewerId: string,
    ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } =>
      selfAuthoredTasks.confirm(id, reviewerId),
    rejectSelfAuthoredTask: (
      id: string,
      reviewerId: string,
      reason?: string,
    ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } =>
      selfAuthoredTasks.reject(id, reviewerId, reason),
    bindSelfAuthoredTask: (
      id: string,
      taskId: string,
    ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } =>
      selfAuthoredTasks.bindTask(id, taskId),
    listPendingSelfAuthoredTasks: (): readonly SelfAuthoredTaskRecord[] => selfAuthoredTasks.listPending(),
    claimLockSnapshot: (limit?: number): {
      readonly locks: readonly TaskClaimLock[];
      readonly audit: readonly TaskClaimLockAuditEntry[];
    } => ({ locks: claimLocks.listLocks(), audit: claimLocks.audit(limit) }),
    revokePullTaskClaim: (
      taskId: string,
      reviewerId: string,
      reason = '副驾收回',
    ): { readonly ok: boolean; readonly message: string } => {
      const revoked = claimLocks.revoke(taskId, reviewerId, reason);
      if (!revoked) {
        return { ok: false, message: `任务 ${taskId} 上没有可收回的认领锁` };
      }
      logger(`[task-service] 副驾收回认领锁（任务 ${taskId} / 收回人 ${reviewerId}）：${reason}`);
      return { ok: true, message: `已收回任务 ${taskId} 的认领锁：${reason}` };
    },
    completePullTask,
    failPullTask,
    askPullTaskQuestion,
    endPullTaskRound,
    runPullTaskRound,
    issueWakeTicket: (input: {
      readonly workerId: string;
      readonly taskHints: readonly string[];
      readonly ttlMs?: number;
      readonly bindTaskId?: string;
    }): IssuedWakeTicket => wakeTickets.issueWakeTicket(input),
    recallConsumedWakeTicket: (secret: string): WakeTicketRecord | null => wakeTickets.recallConsumedWakeTicket(secret),

    stopForAssignmentMove: async (characterId: string): Promise<TaskAssignmentMoveStop> => {
      assignmentHolds.add(characterId);
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        assignmentHolds.delete(characterId);
        pump(characterId);
      };
      const active = activeRuns.get(characterId);
      const awaiting = [...awaitingTasks.values()].find((entry) => entry.task.characterId === characterId);
      const taskId = active?.taskId ?? awaiting?.task.id ?? null;
      try {
        if (active) {
          active.controller.abort(TASK_ASSIGNMENT_MOVE_STOP_REASON);
          await active.done;
        } else if (awaiting) {
          // 审批挂起没有 transport 可 abort；走同一失败现场保存，再由 task.failed 释放挂单。
          // worktree 由 releaseAwaitingHold 的 lease.settle 保存，不能在这里重复 settle。
          const cwd = awaiting.workspaceLease?.cwd ?? resolveDispatchCwd(cwdProvider, logger, characterId);
          if (awaiting.workspaceLease) {
            manager.failTask(awaiting.task.id, TASK_ASSIGNMENT_MOVE_STOP_REASON);
          } else {
            await failTaskWithRescue(awaiting.task, TASK_ASSIGNMENT_MOVE_STOP_REASON, cwd);
          }
        }
        // active.done 在 runTask finally 触发；pump 的 .then 与审批 lease 收尾可能还晚一拍。
        while (busy.has(characterId) || activeRuns.has(characterId) || awaitingTasks.has(characterId)) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        return { taskId, release };
      } catch (error) {
        release();
        throw error;
      }
    },
  };
}
