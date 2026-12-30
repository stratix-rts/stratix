/**
 * 文件职责：**角色任务域的写入面**（task_037）—— 把 HudCommand（task.assign）与程序化调用
 *   （app 层 task-service 的 start/complete/fail）翻译成状态机动作，并把结果**投影进 store**
 *   （WorldState.tasks + units 的忙闲派生）。相位裁决全在 machine.ts（纯函数），
 *   本文件只做三件事：找对象 → 跑动作 → 写库 + 上报 + 发生命周期事件。
 * 输入：core/store 的 CoreStore；task.assign 的参数；task-service 回报的动作。
 * 输出：WorldState.tasks 与 units[].status（busy 派生）的写入；task.* 总线事件；失败时的 Notice。
 * 禁止事项：
 *   1. 自己订阅命令总线 —— 与 core/mission 同一口径：任务域无 IO、无长驻资源，
 *      由 core/runtime.ts 直接调用本模块（四行 case），少一层"这条命令归谁"的判定；
 *   2. 自己 emitState —— 状态广播的唯一出口仍是 core/runtime.ts 的 store 订阅
 *      （否则一次变更广播两遍，两侧白重渲染一次）；
 *   3. 在命令里抛异常 —— 命令总线是同步的，抛异常会打断整轮广播；一切失败都转成 Notice；
 *   4. 做 IO / 认识 transport —— **transport 执行全在 app 层 task-service**（core 零 IO 铁律），
 *      本模块只认「状态迁移」这一件事；
 *   5. 在这里判定 prompt 合法性以外的守门（agent 是否检出等）—— 那是 app 层的职责，
 *      不满足时由 task-service 调 failTask 直达终态（状态里看得见原因）。
 *
 * ============ 为什么本模块会发 task.* 总线事件（与 mission 不发事件的差别）============
 * task_037 规格指定：任务生命周期在总线上广播（task.queued / task.started / task.completed /
 * task.failed，挂在 WorldEvent 通道上，runtime 显式接地不进 onUnhandled —— 同 unit.position
 * 的先例）。消费者都在 app 层：
 *   - task-service：靠 task.queued 出队执行（core 不认识 transport，执行必须由 app 层驱动）；
 *   - 任务落库订阅者：tasks 表的写入时机（全文输出由 task-service 落，摘要随事件走）。
 * @since v3.23（task_047）增 task.cancelled：消费者同上（task-service 据此从待执行队列剔除，
 * 防「取消与出队同帧」的竞态；落库订阅者落 cancelled 快照）。取消不发 exp、不回流报告 ——
 * 取消的任务没跑过，没有可回的结果。
 * why 不让 app 层各自轮询 store diff：diff 要比整份数组且说不清"哪条是这次变的"，
 * 事件是现成的、携带迁移后快照的、单向的通知面。
 *
 * ============ 单位忙闲派生（规格①）============
 * 某角色有 running 任务 → 对应战场单位 status='busy'（UnitView 词表里没有 'working'，
 * 'busy' 就是契约冻结的"忙"——渲染侧已认识它，038 的战场表现零改动即可读到）。
 * 收尾时**只回收 busy**：error / offline 是别处的真相（如 agent-link 的远端状态），不碰；
 * 且该角色还有**其他** running 任务时不回收（并发 1 是 app 层的执行纪律，core 不假设）。
 *
 * @since task_1798237110467_6（mission_1798089710171_23 SPEC「task_cancel 与编组解耦」）：
 *   追加 cancelTaskInFlight（**在办撤单**入口）—— 父会话显式撤掉在办任务 ⇒ 落 cancelled
 *   （既有终态）⇒ 编组不连坐；排队取消口径（cancelTask）逐字不动。
 * @since task_1798458602204_9（S3 T1 组 3 · docs/design/mcp-surface-final-spec.md §6「task.reopen」/ §2.1 注记选项 C）：
 *   追加 reopenTask（**重开**入口）—— failed / cancelled 任务原位复活回 queued（同一个任务号 /
 *   指令 / 工作区合同），上一轮终态记录进 reopenHistory；终态铁律不破（completed 仍不可逆）。
 * @since v3.16（task_037）；v3.23（task_047）追加 cancelTask（排队取消）与 TaskCancelOutcome；
 *   v3.25（task_049）追加审批门三口：requestApproval / approveTask / rejectTask；
 *   v3.26（task_050）assignTask 增可选 targetCharacterId（指定承接人直达其队列，不在档 →
 *   error Notice 拒绝）。
 * @since v3.3（task_204 / M2-07）**按副本裁剪**：tasks 的上限是**每副本**的
 *   （design §1.4 B4a「副本配额不互相挤」）—— 裁剪只吃**当前副本**的任务；
 *   归属口径（缺省 ⇒ 默认沙盒）见 core/project/entity-scope.ts（唯一出处）。
 * @since SAC A1（任务字段 + stratix_task_enqueue + 原子认领）拉取式任务三口：
 *   assignTask 带 `source: 'pull'` = 入队分支（发 task.enqueued，不进角色队列的泵）；
 *   claimTask = 原子认领（重读 + 重算 + 写认领记录 + 同步落库，全在一次 setState 里）；
 *   renewTaskLease / expireTaskLease = 租约续租与过期（app 层 task-service 的心跳与巡检调）。
 * @since task-engine-extract-s2：本模块是任务域的**写入面 / 组合根**（绑 core/store、
 *   core/bus、Notice 投影与 id 生成）⇒ 整体**留在主仓**；其中不碰 store / 总线的**纯判定件**
 *   （码点长度口径、幂等命中查找）已下沉到 @stratix-rts/task-engine（task-guard.ts）。
 *   未迁项与原因见 reports/ops/task-engine-extract-s2.md（syncUnitWorkingStatus 的目标类型
 *   UnitView 声明在上层契约包 @stratix/contracts ⇒ 反向依赖即环，故留在本层）。
 */

// @since task-engine-extract-s2：码点长度口径与幂等命中查找是**不碰 store / 总线**的纯判定件，
//   已随任务域纯逻辑下沉到 @stratix-rts/task-engine（packages/task-engine/src/task-guard.ts）；
//   本模块只留装配面（写 store、发事件、上报 Notice）。
import { codePointLength, findTaskByIdempotencyKey } from '@stratix-rts/task-engine';

import { emitWorldEvent } from '../bus';
import type { CommandRejectionPort } from '../command-rejection';
import { fanoutTreeFacts, checkFanout, type FanoutLimits } from '../dispatch/fanout-gate';
import { filterInstanceScope, mergeScopedTrim, scopeOf } from '../project/entity-scope';
import { worldStore, type CoreStore } from '../store';
import {
  MAX_TASK_PROMPT_LEN,
  MAX_TASKS,
  NOTICE_TTL_MS,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type CharacterView,
  type MissionPriority,
  type TaskArtifacts,
  type NoticeLevel,
  type TaskDifficulty,
  type TaskFamily,
  type TaskLabels,
  type TaskPipeline,
  type TaskRisk,
  type TaskSource,
  type TaskSpec,
  type TaskStatus,
  type UnitView,
  type WorldState,
} from '../types';

import { isPullTask, pullTaskTitle } from './claim';
import { DEFAULT_TASK_DRIVER, normalizeTaskDriver } from './driver';
import {
  applyTaskAction,
  createQueuedTask,
  dropSettledTasks,
  type TaskAction,
} from './machine';

/** 由 app 层注入的项目级驱动者裁决；返回字符串表示拒绝原因，null 表示允许。 */
export type TaskDriverAuthorizer = (instanceId: string, driver: string) => string | null;

/**
 * 扇出闸的生效上限口（SAC W1）：按这条任务的池提示给一组上限（调度策略逐池覆盖后的结论，
 * 上限值唯一出处是 core/dispatch/fanout-gate）。由组合根注入（生产 = 读调度策略）；
 * 缺省 = 不注 —— 任务域不设扇出闸（上限值不能在 core 里另抄一份缺省，谁组合谁给值）。
 */
export type TaskFanoutLimitsProvider = (poolHint: readonly string[] | undefined) => FanoutLimits;

/** 命令/调用被拒的机器可读原因。 */
export type TaskRejectionCode =
  | 'not-found' // 任务不在状态里（或角色不在档）
  | 'empty-prompt'
  | 'prompt-too-long'
  | 'limit-exceeded'
  | 'fanout-blocked' // 任务树扇出超上限（SAC W1）：深度或每层并发到顶，入队被拒
  | 'illegal-transition';

/**
 * task.cancel 的结构化结果（@since v3.23，task_047）—— 与 start/complete/fail 返回
 * `CharacterTask | null` 不同，取消要能区分**为什么没取消成**（UI 据 code 提示「先停止」
 * 或「已收尾」），null 语义装不下三种失败面。
 */
export type TaskCancelOutcome =
  | { readonly ok: true; readonly task: CharacterTask }
  | {
      readonly ok: false;
      /** not-found：任务不在状态里；not-queued：相位不允许（running / 终态）。 */
      readonly code: 'not-found' | 'not-queued';
      /** 被拒时的任务当前相位（not-found 时为 null）—— 调用方据此分流提示文案。 */
      readonly status: TaskStatus | null;
    };

/**
 * 拉取式认领的结构化结果（@since SAC A1）—— 与取消同一理由：失败面要能区分
 * 「任务不在了 / 已被别人领走 / 此刻不可领（互斥、软预留）/ 同步落库失败」。
 */
export type TaskClaimOutcome =
  | { readonly ok: true; readonly task: CharacterTask }
  | {
      readonly ok: false;
      /** not-found：任务不在状态里；illegal-transition：这条任务不接受认领（相位不是 queued —— 已被领走 /
       *  已终态，或不是拉取式任务）；not-claimable：提交前复核不通过（互斥 / 软预留 / 依赖）；
       *  persist-failed：同步落库抛错。 */
      readonly code: 'not-found' | 'illegal-transition' | 'not-claimable' | 'persist-failed';
      /** 被拒时的任务当前相位（not-found 时为 null）。 */
      readonly status: TaskStatus | null;
      /** not-claimable 的排除原因 / persist-failed 的落库错误（回执 details 用）。 */
      readonly reason?: string;
    };

/**
 * 在办撤单的结构化结果（@since task_1798237110467_6 · mission_1798089710171_23）——
 * 与排队取消的 {@link TaskCancelOutcome} 同一理由：失败面要能区分「为什么没撤成」。
 *
 * - `not-found`：任务不在状态里；
 * - `not-inflight`：相位不允许（queued 走排队取消那条既有口径 / 终态不改写历史）。
 */
export type TaskInflightCancelOutcome =
  | { readonly ok: true; readonly task: CharacterTask }
  | {
      readonly ok: false;
      readonly code: 'not-found' | 'not-inflight';
      /** 被拒时的任务当前相位（not-found 时为 null）—— 调用方据此分流提示文案。 */
      readonly status: TaskStatus | null;
    };

export interface TaskManagerOptions {
  /** 状态持有者；默认 worldStore 单例。单测用 createStore() 隔离。 */
  readonly store?: CoreStore;
  readonly now?: () => number;
  readonly createId?: (prefix: string) => string;
  /** 任务条数上限；默认契约常量 MAX_TASKS。 */
  readonly maxTasks?: number;
  /**
   * 拒绝上报端口（mission_1796653799589_22 K3）：命令被 core 拒绝时发一条结构化事实（零 IO，落盘由组合根决定）。
   * 缺省 = 不上报。
   */
  readonly onRejection?: CommandRejectionPort;
  /**
   * Atlas 全局派单的名册只读口（task_174）。仅当角色不在当前 WorldState 时调用；
   * 由 service 组合根注入持久化名册，core 本身仍零 IO。缺省保持原有“只在当前状态找”行为。
   */
  readonly resolveCharacter?: (characterId: string) => CharacterView | undefined;
  /** 单活跃驱动者守门；缺省用于无外部编排器的独立 core/单测，保持旧行为。 */
  readonly authorizeDriver?: TaskDriverAuthorizer;
  /**
   * 扇出闸的生效上限口（SAC W1）：给出即入队分支对**带 parent（missionId）的任务**设闸 ——
   * 任务树深度或每层活跃并发超上限时拒收（fanout-blocked）。生产组合根注入读调度策略的实现；
   * 缺省 = 不注（不设闸，行为与此前逐字一致 —— 单测与旧嵌入式装配零负担）。
   */
  readonly fanoutLimitsFor?: TaskFanoutLimitsProvider;
}

export interface TaskManager {
  readonly store: CoreStore;
  /**
   * 派发一条任务（task.assign 的落点）：守门（角色在档 / prompt 非空限长）→ 建 queued 任务
   * → 写库 → 发 task.queued。失败返回 null 并上报 Notice（agent 是否检出**不在**这里判 ——
   * 那是 app 层出队守门的事，不满足时走 failTask 直达 failed）。
   * @since v3.26（task_050）可选 targetCharacterId：指定承接人 —— 给出时校验在档（不在 →
   *   error Notice 拒绝，不是静默回落：发命令的 UI 已列过名单，指定的人凭空消失是异常态），
   *   任务建在**目标角色**名下（直达其 FIFO 队列）；缺省 = characterId（037 现行为）。
   * @since v3.36（task_076）可选 missionId 随任务快照保留，供 app 层终态回报；core 不裁决关联关系。
   * @since v3.50（task-timeout）可选 timeoutMs 随任务快照保留，供 app 层首轮与续段执行使用。
   * @since SAC A1 `source: 'pull'` 走**入队分支**：不找承接人（characterId 只是占位），任务落进
   *   当前副本的待领池，发 task.enqueued 而不是 task.queued —— 泵不出队，等 worker 来认领（claimTask）。
   */
  assignTask(input: {
    readonly characterId: string;
    readonly prompt: string;
    readonly targetCharacterId?: string;
    readonly missionId?: string | null;
    readonly timeoutMs?: number;
    readonly idleTimeoutMs?: number;
    /**
     * openclaw 受理段快速失败窗口（ms，可选，@since task_1798591680085_7）：
     * 派单合同 provision_timeout_ms 原样带过（进任务快照），缺省无键（老调用方逐字不变）。
     */
    readonly provisionTimeoutMs?: number;
    readonly maxOutputEvents?: number;
    readonly idempotencyKey?: string;
    readonly driver?: string;
    readonly workspace?: import('../types').TaskWorkspaceSpec;
    /**
     * 可选参考图（本地图片路径数组；派单**前**已校验：不合法零副作用拒收）。
     *
     * @since mission_1796617749404_46（S1）：core 只**原样带过**（落进任务快照），不解释、不校验 ——
     *   校验在宿主端口那一侧做（core 零文件系统 IO，LAW-2）。缺省 = 不带参考图（旧调用方逐字不变）。
     */
    readonly referenceFiles?: readonly string[];
    /**
     * @since SAC A1 拉取式入队（stratix_task_enqueue）：`source: 'pull'` = 任务不派给角色，进待领池
     * （承接人 = 占位 PULL_TASK_UNASSIGNED_CHARACTER_ID，认领时才定）；其余为任务字段，原样落快照。
     */
    readonly source?: TaskSource;
    readonly spec?: TaskSpec;
    readonly labels?: TaskLabels;
    readonly family?: TaskFamily;
    readonly difficulty?: TaskDifficulty;
    readonly needs?: readonly string[];
    readonly risk?: TaskRisk;
    readonly priority?: MissionPriority;
    readonly poolHint?: readonly string[];
    readonly pipeline?: TaskPipeline;
    /**
     * 任务类型（task-214 契约增补①）：**原样带过**（词表由项目类型包定义，core 不校验）。
     * 缺省 = 不带这个键（老调用方逐字不变；读口按 resolveTaskKind 归一）。
     */
    readonly kind?: string;
    /** 前置角色任务 id（task-214 契约增补⑧）；只声明真实依赖，不承接包预置顺序。 */
    readonly dependsOn?: readonly string[];
  }): CharacterTask | null;
  /** queued → running：开工（app 层 task-service 出队后调用）。 */
  startTask(taskId: string): CharacterTask | null;
  /**
   * running → completed：收尾，output 收全文、状态里只存摘要（machine.summarizeTaskOutput）。
   *
   * @since task-214 契约增补⑤：可选带成果物清单 —— 带了就写进契约字段（`artifacts`），
   *   并另发一条 `task.artifacts` 成果清单事件。缺省 = 无成果物（老调用方逐字不变）。
   */
  completeTask(taskId: string, output: string, artifacts?: TaskArtifacts): CharacterTask | null;
  /** queued | running → failed：失败收尾（含守门拦截的直达路径）。**不自动重试**（规格）。 */
  failTask(taskId: string, reason: string): CharacterTask | null;
  /**
   * 代位拒收（@since task_1797772843838_10 · 拒收路径落地，方案 A 定稿）：completed 交付
   * 照实落 failed —— 状态机唯一的受控终态开口（task-engine 的 `proxyReject` 动作）。
   *
   * why 不复用 {@link failTask}：failTask 走 `fail` 动作，终态一律被状态机拒（历史不改写
   *   的既有契约）；代位拒收恰恰要在 completed 上开口 —— 单开一条动作，边界（只认
   *   completed、只进 failed、不回活态）由状态机裁决，manager 只管管道（task.failed 事件
   *   + warn Notice + 单位忙闲回收，与其它收尾同一条 transition 管道）。
   * `reason` = 失败原因原文（网关给的是 proxyRejectionOutput：前缀「父会话拒收」⇒ 分类码
   *   proxy_rejected，正文带拒收方与彼时活跃 driver）；`by` = 拒收方标识（落 rejectedBy）。
   * 返回 null = 任务不存在 / 非 completed（含已终态）⇒ 调用方（网关）报 internal_error。
   */
  proxyRejectTask(taskId: string, options: { readonly reason: string; readonly by: string }): CharacterTask | null;
  /**
   * 重开（@since task_1798458602204_9 · S3 T1 组 3）：failed / cancelled → queued **原位复活**
   *   （同一个任务号 / 指令 / 工作区合同）—— 状态机的第二道受控终态开口（task-engine 的 `reopen` 动作）。
   *
   * why 不复用 {@link failTask} / {@link cancelTask}：终态铁律下它们都进不了 queued；血缘承接新单
   *   （continueFromTaskId）是另一条单，不是复活（S3a 被否的「冒充」）。相位裁决交给状态机
   *   （只认 failed / cancelled），本方法只做管道：写库 + 按任务类型分流事件 + Notice。
   * `reason` = 重开理由（进 reopenHistory）；`by` = 重开方标识（进 reopenHistory 的 by）。
   * 返回 null = 任务不存在 / 非 failed·cancelled（含 completed 不可逆）⇒ 调用方按当下实况回话。
   */
  reopenTask(taskId: string, options: { readonly reason: string; readonly by: string }): CharacterTask | null;
  /**
   * queued → cancelled：排队取消（@since v3.23，task_047）。结构化结果（见 TaskCancelOutcome）：
   * running 拒（不强杀，Notice 提示「先停止」）；终态拒（幂等拒绝，不改写历史）。
   * 成功后发 task.cancelled（消费者：task-service 剔除队列 + 落库）。
   */
  cancelTask(taskId: string): TaskCancelOutcome;
  /**
   * 在办撤单（@since task_1798237110467_6 · mission_1798089710171_23）：running / awaiting_approval
   * → **cancelled**（既有终态，不新增第七态），撤单原因进任务 output（审计可见）⇒
   * **编组不连坐**（判据：@stratix-rts/task-engine 的 missionDispositionForTaskFailure 的
   * cancelled ⇒ hold 档 —— 编组保持原相位，可原地重派）。
   *
   * why 单开一条口而不是复用 {@link cancelTask}：排队取消的既有口径（只认 queued、output 恒为
   * 「任务在排队时被取消」）**逐字不动** —— 它不知道有没有执行现场；本口**只**认在办相位
   * （相位裁决在状态机：cancel 动作的 inFlight 分支）。
   *
   * 结构化结果见 {@link TaskInflightCancelOutcome}；成功后发 task.cancelled
   * （消费者：task-service 落库 + 队列剔除 + 工作区回收）。
   */
  cancelTaskInFlight(taskId: string, reason: string): TaskInflightCancelOutcome;
  /**
   * running → awaiting_approval：计划挂起（@since v3.25，task_049，由 task-service 检出
   * 标记行后调用）。成功后发 task.awaiting_approval（快照 plan 字段携计划全文）并回收
   * 单位 busy（挂起不算忙 —— 头顶?浮标是它的表现）。返 null = 相位不允许 / 不存在。
   */
  requestApproval(taskId: string, plan: string): CharacterTask | null;
  /**
   * awaiting_approval → running：计划批准（@since v3.25，task_049，task.approve 命令的
   * 落点）。成功后发 task.approved（消费者：task-service 接手续执行 —— 同 session 续发）
   * 并把单位置回 busy。返 null = 相位不允许 / 不存在。
   */
  approveTask(taskId: string): CharacterTask | null;
  /**
   * awaiting_approval → awaiting_approval：计划驳回（task-214 契约增补⑦）。
   * 写 rejectedAt 并发 task.rejected；不进入 failed、不释放审批挂单，可修订后重提。
   */
  rejectTask(taskId: string): CharacterTask | null;
  /**
   * 计划驳回（task-214 契约增补⑦）—— @since task_1797772843838_10 拒收路径落地：
   *   可选 `options.by` = 拒收方标识（代位拒收必带，落任务契约 `rejectedBy`；
   *   活跃 driver 的普通计划驳回缺省不带，老口径逐字不变）。
   *   语义判定（completed 可代拒、waiting 不可代拒）在 @stratix-rts/task-engine 的
   *   {@link isProxyRejectionExempted}（调用方在网关工具层）—— manager 只落契约字段。
   */
  rejectTask(taskId: string, options?: { readonly by?: string }): CharacterTask | null;
  /** 驳回后的计划重提：更新计划、递增 resubmissionCount，并发 task.resubmitted。 */
  resubmitTask(taskId: string, plan: string): CharacterTask | null;
  /**
   * 拉取式认领（@since SAC A1，DESIGN §9.2）：queued + source=pull → running，同一次迁移写入
   * 认领记录 claim{ workerId, epoch, leaseUntil, wakeTicketId }。**读-判-写在一次 setState 里**：
   *   1. 重读 —— updater 里拿到的才是此刻的状态（并发认领时后来者读到的相位已不是 queued）；
   *   2. `revalidate(task, state)` 复核此刻仍可领（互斥 / 软预留 / 依赖），回非 null 字符串 = 拒；
   *   3. `beforeCommit(claimed)` = 同步落库：抛错 = 没落上，整次写入作废（状态原引用返回）；
   *   4. 写入成功之后才发 task.claimed（订阅者读到的状态一定已经落库）。
   * 全程同步、无 await —— 同一事件循环里并发认领同一任务恰好一个成功。
   * 不碰单位忙闲（占位角色没有单位）；不发 Notice、不上报拒绝（认领输给别的 worker 是常态，
   * 回执就是反馈）；结构化结果见 TaskClaimOutcome。
   */
  claimTask(input: {
    readonly taskId: string;
    readonly workerId: string;
    /** 承接角色（给了才把占位改写成它；A1 的认领入口不给）。 */
    readonly characterId?: string;
    readonly leaseMs: number;
    readonly wakeTicketId?: string;
    readonly revalidate?: (task: CharacterTask, state: WorldState) => string | null;
    readonly beforeCommit?: (claimed: CharacterTask) => void;
  }): TaskClaimOutcome;
  /** 续租（@since SAC A1）：running 且持未过期的认领 ⇒ leaseUntil = now + leaseMs；其余拒（null）。 */
  renewTaskLease(taskId: string, leaseMs: number): CharacterTask | null;
  /**
   * 租约过期（@since SAC A1）：running、持认领、未标过期、租约已到 ⇒ 标过期并递增 epoch（相位不变，
   * 旧 worker 的 epoch 从此作废）；其余拒（null）。不发事件（没有新的生命周期相位，落库由调用方负责）。
   */
  expireTaskLease(taskId: string): CharacterTask | null;
}

/**
 * 把角色的忙闲派生到战场单位（纯函数，导出供单测）。
 * - working=true：该角色的单位 status → 'busy'（已在 busy 则原引用返回，不广播）；
 * - working=false：只把 'busy' 回收成 'idle' —— error / offline 是别处的真相，绝不碰。
 * 按 unit.characterId 匹配（角色单位投影时带上了它）；没有对应单位（理论上有角色就有单位，
 * 恢复/建档同批写入）时是 no-op。
 */
export function syncUnitWorkingStatus(
  units: readonly UnitView[],
  characterId: string,
  working: boolean
): UnitView[] {
  let changed = false;
  const next = units.map((unit) => {
    if (unit.characterId !== characterId) return unit;
    if (working) {
      if (unit.status === 'busy') return unit;
      changed = true;
      return { ...unit, status: 'busy' as const };
    }
    if (unit.status !== 'busy') return unit;
    changed = true;
    return { ...unit, status: 'idle' as const };
  });
  return changed ? next : (units as UnitView[]);
}

class Manager implements TaskManager {
  readonly store: CoreStore;

  private readonly now: () => number;
  private readonly createId: (prefix: string) => string;
  private readonly maxTasks: number;
  private readonly resolveCharacter?: (characterId: string) => CharacterView | undefined;
  private readonly authorizeDriver?: TaskDriverAuthorizer;
  private readonly fanoutLimitsFor?: TaskFanoutLimitsProvider;
  private readonly onRejection?: CommandRejectionPort;
  private seq = 0;

  constructor(options: TaskManagerOptions = {}) {
    this.store = options.store ?? worldStore;
    this.now = options.now ?? ((): number => Date.now());
    this.createId = options.createId ?? ((prefix: string): string => `${prefix}_${this.now()}_${++this.seq}`);
    this.maxTasks = options.maxTasks ?? MAX_TASKS;
    this.onRejection = options.onRejection;
    this.resolveCharacter = options.resolveCharacter;
    this.authorizeDriver = options.authorizeDriver;
    this.fanoutLimitsFor = options.fanoutLimitsFor;
  }

  private character(characterId: string, state: WorldState): CharacterView | undefined {
    return state.characters.find((item) => item.id === characterId) ?? this.resolveCharacter?.(characterId);
  }

  assignTask(input: {
    readonly characterId: string;
    readonly prompt: string;
    readonly targetCharacterId?: string;
    readonly missionId?: string | null;
    readonly timeoutMs?: number;
    readonly idleTimeoutMs?: number;
    /**
     * openclaw 受理段快速失败窗口（ms，可选，@since task_1798591680085_7）：
     * 派单合同 provision_timeout_ms 原样带过（进任务快照），缺省无键（老调用方逐字不变）。
     */
    readonly provisionTimeoutMs?: number;
    readonly maxOutputEvents?: number;
    readonly idempotencyKey?: string;
    readonly driver?: string;
    readonly workspace?: import('../types').TaskWorkspaceSpec;
    /**
     * 可选参考图（本地图片路径数组；派单**前**已校验：不合法零副作用拒收）。
     *
     * @since mission_1796617749404_46（S1）：core 只**原样带过**（落进任务快照），不解释、不校验 ——
     *   校验在宿主端口那一侧做（core 零文件系统 IO，LAW-2）。缺省 = 不带参考图（旧调用方逐字不变）。
     */
    readonly referenceFiles?: readonly string[];
    /**
     * @since SAC A1 拉取式入队（stratix_task_enqueue）：`source: 'pull'` = 任务不派给角色，进待领池
     * （承接人 = 占位 PULL_TASK_UNASSIGNED_CHARACTER_ID，认领时才定）；其余为任务字段，原样落快照。
     */
    readonly source?: TaskSource;
    readonly spec?: TaskSpec;
    readonly labels?: TaskLabels;
    readonly family?: TaskFamily;
    readonly difficulty?: TaskDifficulty;
    readonly needs?: readonly string[];
    readonly risk?: TaskRisk;
    readonly priority?: MissionPriority;
    readonly poolHint?: readonly string[];
    readonly pipeline?: TaskPipeline;
    /**
     * 任务类型（task-214 契约增补①）：**原样带过**（词表由项目类型包定义，core 不校验）。
     * 缺省 = 不带这个键（老调用方逐字不变；读口按 resolveTaskKind 归一）。
     */
    readonly kind?: string;
    /** 前置角色任务 id（task-214 契约增补⑧）；只声明真实依赖，不承接包预置顺序。 */
    readonly dependsOn?: readonly string[];
  }): CharacterTask | null {
    const prompt = input.prompt.trim();
    const driver = normalizeTaskDriver(input.driver ?? DEFAULT_TASK_DRIVER);
    const state = this.store.getState();
    if (!driver) {
      this.reportRejection('task.assign', 'invalid-driver', null);
      this.notify('warn', 'driver 标识不能为空、不能含空白或控制字符，且最长 100 字');
      return null;
    }
    // 幂等先于其它守门：重复提交是在取首次回执，不是重新校验并执行一遍。
    // 直接返回且不发 task.queued，执行环因此不会再次启动同一任务。
    if (input.idempotencyKey !== undefined) {
      const existing = findTaskByIdempotencyKey(state.tasks ?? [], input.idempotencyKey);
      if (existing) return existing;
    }
    // @since SAC A1：拉取式入队在幂等守门之后分岔 —— 不找承接人、发 task.enqueued（泵不认领）。
    if (input.source === 'pull') return this.enqueuePullTask(input, prompt, driver, state);
    const character = this.character(input.characterId, state);
    if (!character) {
      this.reportRejection('task.assign', 'not-found', input.characterId);
      this.notify('warn', '未找到该角色的档案，任务未派发');
      return null;
    }
    // @since v3.26（task_050）：指定承接人 —— 与表单角色分开校验。error 级（不是 warn）：
    // 指定目标不存在是「名单外的输入」，比「档案丢了」亚异常态更硬，拒绝要显眼。
    const targetId = input.targetCharacterId ?? input.characterId;
    const target = targetId === input.characterId ? character : this.character(targetId, state);
    if (!target) {
      this.reportRejection('task.assign', 'not-found', targetId);
      this.notify('error', `指定的承接人「${targetId}」不在档案里，任务未派发`);
      return null;
    }
    const driverRejection = this.authorizeDriver?.(target.instanceId ?? scopeOf(state.activeInstanceId), driver);
    if (driverRejection) {
      this.reportRejection('task.assign', 'driver-rejected', input.characterId);
      this.notify('warn', driverRejection);
      return null;
    }
    if (prompt.length === 0) {
      this.reportRejection('task.assign', 'empty-prompt', input.characterId);
      this.notify('warn', '任务指令不能为空');
      return null;
    }
    // 长度上限按**码点**判（@since task_272），与 MCP 工具的 countCodePoints、schema 的
    //   maxLength 同一把尺子（MAX_TASK_PROMPT_LEN 的单位就是码点）。
    // why 改口径：此前这里按 UTF-16 code unit 判（prompt.length）—— 一个星平面字符
    //   （emoji 等）占 2 个单元，于是「19999 个 emoji」在工具侧（按码点）放行、在 core
    //   （按单元）拒收，同一批输入两侧结论相反，且工具把 core 的拒收误报成
    //   「本进程没有 core 运行时接管这条命令」（排查方向被带偏，task_267_02 R2 观察）。
    if (codePointLength(prompt) > MAX_TASK_PROMPT_LEN) {
      this.reportRejection('task.assign', 'prompt-too-long', input.characterId);
      this.notify('warn', `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`);
      return null;
    }

    const outcome: { task?: CharacterTask } = {};
    this.store.setState((state) => {
      // 副本口径（@since v3.3，task_204 / M2-07）：上限是**每副本**的 —— 裁剪只吃当前副本的任务
      //   （design §1.4 B4a）；别的副本的任务不占本副本的位子，也不被本副本的裁剪丢掉。
      const scope = scopeOf(state.activeInstanceId);
      const scoped = filterInstanceScope(state.tasks ?? [], scope);
      // 先腾位子：新任务占 1 格，裁到 max-1 且**只丢终态历史**（dropSettledTasks 的保证）；
      // 全是在办任务时腾不出位置 → 拒绝新派并回 Notice，绝不静默挤掉谁。
      const kept = dropSettledTasks(scoped, this.maxTasks - 1);
      if (kept.length >= this.maxTasks) return state;
      const task = createQueuedTask({
        id: this.createId('task'),
        characterId: targetId,
        prompt,
        createdAt: this.now(),
        missionId: input.missionId,
        timeoutMs: input.timeoutMs,
        idleTimeoutMs: input.idleTimeoutMs,
        // 受理段窗口（@since task_1798591680085_7）：给了才带这个键（缺省 = 无键）。
        provisionTimeoutMs: input.provisionTimeoutMs,
        maxOutputEvents: input.maxOutputEvents,
        idempotencyKey: input.idempotencyKey,
        driver,
        workspace: input.workspace,
        referenceFiles: input.referenceFiles,
        // 新任务跟随承接角色的当前归属（Atlas 移动后可能不等于活跃实例）；
        // 旧任务从不回写。未标归属的老角色保持原来的活跃实例口径。
        instanceId: target.instanceId !== undefined ? target.instanceId : scope,
        // 任务类型（task-214 契约增补①）：原样带过（给了才带这个键）。
        kind: input.kind,
        dependsOn: input.dependsOn,
      });
      outcome.task = task;
      const tasks = [...mergeScopedTrim(state.tasks ?? [], scoped, kept), task];
      return { ...state, tasks };
    });

    const task = outcome.task;
    if (!task) {
      this.reportRejection('task.assign', 'limit-exceeded', input.characterId);
      this.notify('warn', `任务数已达上限（${this.maxTasks}），请先收尾再派新任务`);
      return null;
    }
    // 事件在写库**之后**发：订阅者（task-service）拿到事件去读状态时，状态必须已经是新的。
    emitWorldEvent({ type: 'task.queued', task });
    this.notify(
      'info',
      target.id === character.id
        ? `已给「${target.name}」派发任务，排入队列`
        : `已把任务转派给「${target.name}」，排入其队列`
    );
    return task;
  }

  /**
   * 拉取式入队分支（@since SAC A1，stratix_task_enqueue 的落点）：守门次序与派单分支对齐
   * （幂等 → 驱动者 → prompt → 容量），差别只有三处 —— 不找承接人（任务挂在待领池名下，
   * 承接人 = 占位 PULL_TASK_UNASSIGNED_CHARACTER_ID，认领时才定）、任务落进**当前副本**
   * （没有角色可跟随归属）、发 task.enqueued 而不是 task.queued（泵不认领）。
   * pull 任务一定带 spec（调用方没给 = 拿 prompt 当合同全文，版本 1）与流水线（queued / 0 次）——
   * 认领回执要原样回这两样，不留给下游补空值分支。
   */
  private enqueuePullTask(
    input: Parameters<TaskManager['assignTask']>[0],
    prompt: string,
    driver: string,
    state: WorldState
  ): CharacterTask | null {
    const scope = scopeOf(state.activeInstanceId);
    const driverRejection = this.authorizeDriver?.(scope, driver);
    if (driverRejection) {
      this.reportRejection('task.assign', 'driver-rejected', null);
      this.notify('warn', driverRejection);
      return null;
    }
    if (prompt.length === 0) {
      this.reportRejection('task.assign', 'empty-prompt', null);
      this.notify('warn', '任务指令不能为空');
      return null;
    }
    if (codePointLength(prompt) > MAX_TASK_PROMPT_LEN) {
      this.reportRejection('task.assign', 'prompt-too-long', null);
      this.notify('warn', `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`);
      return null;
    }

    // 扇出闸（SAC W1）：带 parent（missionId）的任务，树深或每层活跃并发超上限就拒收 ——
    // 无限扇出会烧钱失控。上限由组合根注入（读调度策略，逐池覆盖）；没注 = 不设闸。
    // 树事实从**当下**的状态数（missions 的父子链 + 名下活跃任务），判定结论只有一份
    // （core/dispatch/fanout-gate）—— MCP 入队口的先拒与这里是同一套算法。
    if (input.missionId && this.fanoutLimitsFor) {
      const facts = fanoutTreeFacts(state.missions ?? [], state.tasks ?? [], input.missionId);
      const decision = facts === null ? null : checkFanout(facts, this.fanoutLimitsFor(input.poolHint));
      if (decision?.action === 'block') {
        this.reportRejection('task.assign', 'fanout-blocked', null);
        this.notify(
          'warn',
          decision.reason === 'depth'
            ? `扇出闸拦截：任务树深度已到上限 ${decision.limit} 层，这条任务挂上去会到第 ${decision.limit + 1} 层`
            : `扇出闸拦截：父任务下的活跃子任务已达上限 ${decision.limit} 条`
        );
        return null;
      }
    }

    const outcome: { task?: CharacterTask } = {};
    this.store.setState((current) => {
      // 容量与派单同一口径：上限是每副本的，只丢终态历史腾位子，腾不出就拒（不静默挤掉谁）。
      const activeScope = scopeOf(current.activeInstanceId);
      const scoped = filterInstanceScope(current.tasks ?? [], activeScope);
      const kept = dropSettledTasks(scoped, this.maxTasks - 1);
      if (kept.length >= this.maxTasks) return current;
      const task = createQueuedTask({
        id: this.createId('task'),
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt,
        createdAt: this.now(),
        missionId: input.missionId,
        timeoutMs: input.timeoutMs,
        idleTimeoutMs: input.idleTimeoutMs,
        // 受理段窗口（@since task_1798591680085_7）：给了才带这个键（缺省 = 无键）。
        provisionTimeoutMs: input.provisionTimeoutMs,
        maxOutputEvents: input.maxOutputEvents,
        idempotencyKey: input.idempotencyKey,
        driver,
        workspace: input.workspace,
        referenceFiles: input.referenceFiles,
        instanceId: activeScope,
        source: 'pull',
        spec: input.spec ?? { text: prompt, version: 1 },
        labels: input.labels,
        family: input.family,
        difficulty: input.difficulty,
        needs: input.needs,
        risk: input.risk,
        priority: input.priority,
        poolHint: input.poolHint,
        pipeline: input.pipeline ?? { stage: 'queued', attempts: 0 },
        // 任务类型（task-214 契约增补①）：原样带过（给了才带这个键）。
        kind: input.kind,
        dependsOn: input.dependsOn,
      });
      outcome.task = task;
      const tasks = [...mergeScopedTrim(current.tasks ?? [], scoped, kept), task];
      return { ...current, tasks };
    });

    const task = outcome.task;
    if (!task) {
      this.reportRejection('task.assign', 'limit-exceeded', null);
      this.notify('warn', `任务数已达上限（${this.maxTasks}），请先收尾再入队`);
      return null;
    }
    // 事件在写入之后发：订阅者（task-service 落库）拿到事件去读状态时，状态必须已经是新的。
    emitWorldEvent({ type: 'task.enqueued', task });
    this.notify('info', `任务已入队，等待认领：${pullTaskTitle(task)}`);
    return task;
  }

  startTask(taskId: string): CharacterTask | null {
    return this.transition(taskId, { type: 'start', at: this.now() }, {
      event: 'task.started',
      syncWorking: true,
    });
  }

  /**
   * 收尾（running → completed）：output 收全文、状态里只存摘要（machine.summarizeTaskOutput）。
   *
   * @since task-214 契约增补⑤：可选带成果物清单 —— 带了就写进契约字段（`artifacts`），
   *   并在完成事件之后**另发一条 `task.artifacts` 成果清单事件**（结构化产出与文本输出分开走）。
   *   不带 = 无成果物（老调用方逐字不变；事件也不发 —— 没有清单就别造一拍）。
   */
  completeTask(taskId: string, output: string, artifacts?: TaskArtifacts): CharacterTask | null {
    const at = this.now();
    const task = this.transition(taskId, { type: 'complete', at, output, artifacts }, {
      event: 'task.completed',
      syncWorking: false,
      notice: (task2, character) =>
        this.notify('info', `「${character?.name ?? task2.characterId}」任务完成：${firstLine(task2.output)}`),
    });
    // 成果清单事件在完成事件**之后**发：先「完成」再「产出了什么」—— 读侧按时间序接。
    if (task && artifacts) {
      emitWorldEvent({ type: 'task.artifacts', task, artifacts, at });
    }
    return task;
  }

  failTask(taskId: string, reason: string): CharacterTask | null {
    return this.transition(taskId, { type: 'fail', at: this.now(), reason }, {
      event: 'task.failed',
      syncWorking: false,
      notice: (task, character) =>
        this.notify('warn', `「${character?.name ?? task.characterId}」任务失败：${firstLine(task.output)}`),
    });
  }

  proxyRejectTask(
    taskId: string,
    options: { readonly reason: string; readonly by: string }
  ): CharacterTask | null {
    return this.transition(taskId, {
      type: 'proxyReject', at: this.now(), reason: options.reason, by: options.by,
    }, {
      event: 'task.failed',
      syncWorking: false,
      notice: (task, character) =>
        this.notify('warn', `「${character?.name ?? task.characterId}」交付被父会话拒收：${firstLine(task.output)}`),
    });
  }

  /**
   * 重开（@since task_1798458602204_9 · S3 T1 组 3）：failed / cancelled → queued 原位复活。
   *
   * why 不走通用 transition 管道：它的 event 联合里没有 task.queued / task.enqueued，而复活后必须
   *   **回到首次入队的那条派发路径** —— 拉取式（source=pull）发 task.enqueued（task-service 只落
   *   快照、等认领，泵不出队）；派单式发 task.queued（task-service 落快照 + 进角色 FIFO）。
   *   发错一边 = 要么拉取式任务被泵当派单任务直接跑掉、要么派单式任务永远躺在池里没人认领。
   * why 不碰单位忙闲：复活前的终态已经回收过忙闲，queued 从不让单位 busy（与 cancelTask 同一论证）。
   * 裁决与写入在同一次 setState 里完成（与 cancelTaskInFlight 同款）；事件与 Notice 在写库之后发。
   */
  reopenTask(
    taskId: string,
    options: { readonly reason: string; readonly by: string }
  ): CharacterTask | null {
    const outcome: { task?: CharacterTask; previousStatus?: TaskStatus; rejectedCode?: 'not-found' | 'illegal-transition'; status?: TaskStatus } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index < 0) {
        outcome.rejectedCode = 'not-found';
        return state;
      }
      const current = tasks[index];
      const step = applyTaskAction(current, {
        type: 'reopen',
        at: this.now(),
        reason: options.reason,
        by: options.by,
      });
      if (step.error || !step.changed) {
        outcome.rejectedCode = 'illegal-transition';
        outcome.status = current.status;
        return state;
      }
      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      outcome.task = step.next;
      outcome.previousStatus = current.status;
      return { ...state, tasks: nextTasks };
    });

    const task = outcome.task;
    if (!task) {
      const notFound = outcome.rejectedCode === 'not-found';
      this.reportRejection('task.reopen', notFound ? 'not-found' : 'illegal-transition', taskId);
      this.notify(
        'warn',
        notFound
          ? '任务不存在，无法重开'
          : `任务当前是 ${outcome.status ?? '未知'} 相位，只有 failed / cancelled 可重开（completed 不可逆）`,
      );
      return null;
    }
    // 事件在写库之后发：订阅者（task-service 落库 / 入队）读到的状态一定是新的。
    //   分流与两条首次入队路径一一对应（enqueuePullTask 发 task.enqueued / assignTask 发 task.queued）。
    emitWorldEvent(isPullTask(task) ? { type: 'task.enqueued', task } : { type: 'task.queued', task });
    this.notify(
      'info',
      `任务「${task.id}」已重开回队列（上一轮 ${outcome.previousStatus}；第 ${task.reopenCount} 次重开）`,
    );
    return task;
  }

  /**
   * 取消不走通用 transition 管道：它的失败面要区分 not-found / running / 终态三种文案
   * （transition 的 null 装不下），且成功时**不碰单位忙闲**（busy 只由 running 派生，
   * queued 从未让单位 busy，取消自然无需回收）。裁决与写入在同一次 setState 里完成，
   * 与 assignTask 同款：事件与 Notice 在写库之后发（订阅者读到的状态必须是新的）。
   */
  cancelTask(taskId: string): TaskCancelOutcome {
    const outcome: { result?: TaskCancelOutcome } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index < 0) {
        outcome.result = { ok: false, code: 'not-found', status: null };
        return state;
      }
      const current = tasks[index];
      const step = applyTaskAction(current, { type: 'cancel', at: this.now() });
      if (!step.changed) {
        outcome.result = { ok: false, code: 'not-queued', status: current.status };
        return state;
      }
      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      outcome.result = { ok: true, task: step.next };
      return { ...state, tasks: nextTasks };
    });

    const result = outcome.result!; // setState 同步执行，updater 必然写入
    if (!result.ok) this.reportRejection('task.cancel', result.code, taskId);
    if (result.ok) {
      emitWorldEvent({ type: 'task.cancelled', task: result.task });
      this.notify('info', '已取消排队任务');
    } else if (result.code === 'not-found') {
      this.notify('warn', '任务不存在，无法取消');
    } else if (result.status === 'running') {
      this.notify('warn', '任务正在执行，不能排队取消；如需中止请先停止该任务');
    } else {
      this.notify('warn', '任务已收尾，无需取消');
    }
    return result;
  }

  /**
   * 在办撤单（@since task_1798237110467_6 · mission_1798089710171_23）：父会话经
   * `stratix_task_cancel` 显式撤掉**在办**任务 ⇒ 落 cancelled（既有终态，不新增第七态），
   * 撤单原因进 output（审计可见）⇒ 编组**不连坐**（判据在 @stratix-rts/task-engine 的
   * `missionDispositionForTaskFailure`：cancelled ⇒ hold 档，编组保持原相位、可原地重派）。
   *
   * why 不复用 {@link cancelTask}：排队取消是「还没开工，撤掉」，在办撤单是「已经开工，
   *   父会话不要了」—— 两者都落 cancelled，但归因不同（前者与编组无关；后者绝不能触发
   *   failed 连坐，否则编组被烧成墓碑、父会话带 missionId 重派被 mission_terminal 拒）。
   *   相位裁决交给状态机（cancel 动作的 inFlight 分支只认 running / awaiting_approval），
   *   本方法只做管道：写库 + 发 task.cancelled + 回收单位忙闲。
   */
  cancelTaskInFlight(taskId: string, reason: string): TaskInflightCancelOutcome {
    const outcome: { result?: TaskInflightCancelOutcome } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index < 0) {
        outcome.result = { ok: false, code: 'not-found', status: null };
        return state;
      }
      const current = tasks[index];
      const step = applyTaskAction(current, {
        type: 'cancel',
        at: this.now(),
        inFlight: true,
        reason,
      });
      if (step.error || !step.changed) {
        outcome.result = { ok: false, code: 'not-inflight', status: current.status };
        return state;
      }
      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      // 单位忙闲回收：running → cancelled ⇒ 角色不再忙（与其它收尾同一分支：
      //   该角色还有别的 running 任务时不回收 —— 并发纪律是 app 层的，core 不假设）。
      const stillWorking = nextTasks.some(
        (task) => task.characterId === current.characterId && task.status === 'running',
      );
      const units = syncUnitWorkingStatus(state.units, current.characterId, stillWorking);
      outcome.result = { ok: true, task: step.next };
      return { ...state, tasks: nextTasks, units };
    });

    const result = outcome.result!; // setState 同步执行，updater 必然写入
    if (!result.ok) {
      this.reportRejection(
        'task.cancel',
        result.code === 'not-found' ? 'not-found' : 'illegal-transition',
        taskId,
      );
      this.notify(
        'warn',
        result.code === 'not-found'
          ? '任务不存在，无法撤单'
          : `任务当前是 ${result.status ?? '未知'} 相位，不在办，无法撤单`,
      );
      return result;
    }
    // 事件在写库之后发：订阅者（task-service 落库 / 回收）读到的状态一定是新的。
    emitWorldEvent({ type: 'task.cancelled', task: result.task });
    this.notify('info', '父会话已撤单这条任务');
    return result;
  }

  /**
   * 拉取式认领（@since SAC A1）：读-判-写全在**一次 setState** 里 —— updater 同步执行，
   * 期间没有任何 await，所以并发认领同一任务时后来者重读到的相位已经不是 queued。
   * 次序照 DESIGN §9.2：重读 → 状态机裁相位（queued 才行）→ revalidate 复核互斥 / 软预留 / 依赖 →
   * beforeCommit 同步落库（抛错 = 没落上，状态原引用返回，等于这次认领没发生过）→ 写入。
   * 不碰单位忙闲（占位角色没有单位）、不上报拒绝（认领输给别的 worker 是常态，不是异常）。
   */
  claimTask(input: {
    readonly taskId: string;
    readonly workerId: string;
    readonly characterId?: string;
    readonly leaseMs: number;
    readonly wakeTicketId?: string;
    readonly revalidate?: (task: CharacterTask, state: WorldState) => string | null;
    readonly beforeCommit?: (claimed: CharacterTask) => void;
  }): TaskClaimOutcome {
    const outcome: { result?: TaskClaimOutcome } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === input.taskId);
      if (index < 0) {
        outcome.result = { ok: false, code: 'not-found', status: null };
        return state;
      }
      const current = tasks[index];
      // 只有拉取式任务可认领：派单式任务的 queued 意思是「在角色的 FIFO 里等泵」，认领会绕开泵。
      if (!isPullTask(current)) {
        outcome.result = { ok: false, code: 'illegal-transition', status: current.status };
        return state;
      }
      const step = applyTaskAction(current, {
        type: 'claim',
        at: this.now(),
        workerId: input.workerId,
        leaseMs: input.leaseMs,
        ...(input.characterId !== undefined ? { characterId: input.characterId } : {}),
        ...(input.wakeTicketId !== undefined ? { wakeTicketId: input.wakeTicketId } : {}),
      });
      if (step.error || !step.changed) {
        outcome.result = { ok: false, code: 'illegal-transition', status: current.status };
        return state;
      }
      const reason = input.revalidate?.(current, state);
      if (reason) {
        outcome.result = { ok: false, code: 'not-claimable', status: current.status, reason };
        return state;
      }
      try {
        input.beforeCommit?.(step.next);
      } catch (error) {
        outcome.result = {
          ok: false,
          code: 'persist-failed',
          status: current.status,
          reason: error instanceof Error ? error.message : String(error),
        };
        return state;
      }
      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      outcome.result = { ok: true, task: step.next };
      return { ...state, tasks: nextTasks };
    });

    const result = outcome.result!; // setState 同步执行，updater 必然写入
    // 事件在落库与写入**之后**发：订阅者（task-service 备好隔离工作区）读到的一定是已落库的认领。
    if (result.ok) emitWorldEvent({ type: 'task.claimed', task: result.task });
    return result;
  }

  renewTaskLease(taskId: string, leaseMs: number): CharacterTask | null {
    return this.claimTransition(taskId, { type: 'renewLease', at: this.now(), leaseMs });
  }

  expireTaskLease(taskId: string): CharacterTask | null {
    return this.claimTransition(taskId, { type: 'expireLease', at: this.now() });
  }

  /**
   * 租约两步（续租 / 过期）共用的迁移：一次 setState 只改这一条任务。不走通用 transition ——
   * 那条管道会派生单位忙闲、失败时发「这一步不可执行」的 Notice；租约到期不是异常态
   * （心跳迟到很常见），回执已经说明了原因，不该再弹提示。
   */
  private claimTransition(taskId: string, action: TaskAction): CharacterTask | null {
    const outcome: { task?: CharacterTask } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index < 0) return state;
      const step = applyTaskAction(tasks[index], action);
      if (step.error || !step.changed) return state;
      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      outcome.task = step.next;
      return { ...state, tasks: nextTasks };
    });
    return outcome.task ?? null;
  }

  /**
   * 计划挂起（@since v3.25，task_049）：running → awaiting_approval。忙闲回收与
   * complete 同一分支（syncWorking=false + stillWorking 复核），但**不发收尾回流**
   * —— 挂起不是终态，发的是 task.awaiting_approval。Notice 用 info：等批准不是异常。
   */
  requestApproval(taskId: string, plan: string): CharacterTask | null {
    return this.transition(taskId, { type: 'requestApproval', at: this.now(), plan }, {
      event: 'task.awaiting_approval',
      syncWorking: false,
      notice: (task, character) =>
        this.notify('info', `「${character?.name ?? task.characterId}」已提交执行计划，等待批准`),
    });
  }

  /**
   * 计划批准（@since v3.25，task_049）：awaiting → running（续段执行，startedAt 保留）。
   * 忙闲置回 busy 与 startTask 同一分支（syncWorking=true）；事件 task.approved 由
   * task-service 听见后接手续执行。Notice 不发：批准动作本身已有 UI 反馈（toast），
   * 续段执行的收尾另有事件面。
   */
  approveTask(taskId: string): CharacterTask | null {
    const task = this.transition(taskId, { type: 'approve', at: this.now() }, {
      event: 'task.approved',
      syncWorking: true,
    });
    if (!task) this.reportRejection('task.approve', this.taskTransitionRejectionCode(taskId), taskId);
    return task;
  }

  /**
   * 计划驳回（task-214 契约增补⑦）：保持 awaiting_approval，记录 rejectedAt。
   * 驳回不是任务失败，不发 task.failed，也不触发终态回流。
   *
   * @since task_1797772843838_10 拒收路径落地：`options.by` 给了就透传给动作
   *   （代位拒收 ⇒ 契约落 `rejectedBy`；不给 ⇒ 动作不带 by，既有口径逐字不变）。
   */
  rejectTask(taskId: string, options?: { readonly by?: string }): CharacterTask | null {
    const task = this.transition(taskId, {
      type: 'reject',
      at: this.now(),
      ...(options?.by !== undefined ? { by: options.by } : {}),
    }, {
      event: 'task.rejected',
      syncWorking: false,
      notice: (task, character) =>
        this.notify('warn', `「${character?.name ?? task.characterId}」的计划被驳回，可修订后重提`),
    });
    if (!task) this.reportRejection('task.reject', this.taskTransitionRejectionCode(taskId), taskId);
    return task;
  }

  resubmitTask(taskId: string, plan: string): CharacterTask | null {
    const task = this.transition(taskId, { type: 'resubmit', at: this.now(), plan }, {
      event: 'task.resubmitted',
      syncWorking: false,
      notice: (task, character) =>
        this.notify('info', `「${character?.name ?? task.characterId}」已重提执行计划，等待批准`),
    });
    if (!task) this.reportRejection('task.resubmit', this.taskTransitionRejectionCode(taskId), taskId);
    return task;
  }

  /**
   * 统一的状态迁移管道：一次 setState 里完成「任务相位 + 单位忙闲」两份投影的合并写入
   * （perf：一次用户动作只广播一次），成功后再发事件 + Notice。
   * syncWorking=true：开工 → busy；false：收尾 → 仅当该角色没有其他 running 任务时回收 idle。
   */
  private transition(
    taskId: string,
    action: TaskAction,
    plan: {
      readonly event:
        | 'task.started'
        | 'task.completed'
        | 'task.failed'
        | 'task.awaiting_approval'
        | 'task.approved'
        | 'task.rejected'
        | 'task.resubmitted';
      readonly syncWorking: boolean;
      readonly notice?: (task: CharacterTask, character: CharacterView | undefined) => void;
    }
  ): CharacterTask | null {
    const outcome: { task?: CharacterTask; character?: CharacterView } = {};
    this.store.setState((state) => {
      const tasks = state.tasks ?? [];
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index < 0) return state;
      const current = tasks[index];
      const step = applyTaskAction(current, action);
      if (step.error || !step.changed) return state;

      const nextTasks = tasks.slice();
      nextTasks[index] = step.next;
      // 收尾回收前先看：该角色是否还有别的 running 任务（app 层并发 1，但 core 不假设）。
      const stillWorking =
        !plan.syncWorking &&
        nextTasks.some((task) => task.characterId === current.characterId && task.status === 'running');
      const units = syncUnitWorkingStatus(
        state.units,
        current.characterId,
        plan.syncWorking ? true : stillWorking
      );
      outcome.task = step.next;
      outcome.character = state.characters.find((c) => c.id === current.characterId);
      return units === state.units && nextTasks === tasks
        ? state
        : { ...state, tasks: nextTasks, units };
    });

    const task = outcome.task;
    if (!task) {
      this.notify('warn', '任务不存在或当前状态下这一步不可执行');
      return null;
    }
    emitWorldEvent({ type: plan.event, task });
    plan.notice?.(task, outcome.character);
    return task;
  }

  /**
   * 拒绝上报（mission_1796653799589_22 K3）：只发结构化事实（命令 / 码 / 目标 id / 活跃实例），不发正文；
   * 没注端口 = 不上报。对人的 Notice 照旧走 notify。
   */
  private reportRejection(command: string, code: string, targetId: string | null): void {
    this.onRejection?.({
      command,
      code,
      targetId,
      instanceId: this.store.getState().activeInstanceId ?? null,
    });
  }

  /** 任务不在状态里 ⇒ not-found；在但不允许这一步 ⇒ illegal-transition。 */
  private taskTransitionRejectionCode(taskId: string): 'not-found' | 'illegal-transition' {
    const exists = (this.store.getState().tasks ?? []).some((task) => task.id === taskId);
    return exists ? 'illegal-transition' : 'not-found';
  }

  private notify(level: NoticeLevel, text: string): void {
    const at = this.now();
    this.store.pushNotice({
      id: this.createId('notice'),
      level,
      text,
      createdAt: at,
      expiresAt: at + NOTICE_TTL_MS,
      source: 'core/task',
    });
  }
}

/**
 * 码点长度（不是 UTF-16 code unit）—— 与 MCP 侧 args.ts 的 countCodePoints 同一把尺子。
 * @since task-engine-extract-s2：实现已下沉到 @stratix-rts/task-engine
 *   （packages/task-engine/src/task-guard.ts）—— 本文件只 import，不再私留一份。
 */

/** 摘要的首行（Notice 里放整段摘要会刷屏；全文在状态与库里，不在通知里）。 */
function firstLine(text: string): string {
  const line = text.split('\n', 1)[0] ?? '';
  return line.length > 0 ? line : text;
}

export function createTaskManager(options: TaskManagerOptions = {}): TaskManager {
  return new Manager(options);
}
