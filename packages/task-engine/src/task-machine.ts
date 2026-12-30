import { normalizeDependsOn } from './mission-machine';
import { parentCancelTaskOutput } from './task-cancel';
import {
  MAX_TASK_PLAN_LEN,
  MAX_TASK_REOPEN_HISTORY,
  MAX_TASK_SUMMARY_LEN,
  type CharacterTask,
  type MissionPriority,
  type ProjectInstanceId,
  type TaskHoldRecord,
  type TaskArtifacts,
  type TaskDifficulty,
  type TaskFamily,
  type TaskLabels,
  type TaskPipeline,
  type TaskReviewOf,
  type TaskReopenRecord,
  type TaskRisk,
  type TaskSource,
  type TaskSpec,
  type TaskStatus,
  type TaskWorkspaceSpec,
} from './types';

export type TaskErrorCode = 'illegal-transition';

export interface TaskTransition {
  readonly next: CharacterTask;
  readonly changed: boolean;
  readonly error?: TaskErrorCode;
}

export type TaskAction =
  | { type: 'start'; at: number }
  | { type: 'complete'; at: number; output: string; artifacts?: TaskArtifacts }
  | { type: 'fail'; at: number; reason: string }
  /**
   * 取消（**两个口径**，判据见 task-cancel.ts）：
   *
   * - 排队取消（**既有口径，逐字不变**）：只认 queued ⇒ cancelled，output 恒为
   *   「任务在排队时被取消」。既有调用方（core 的 `task.cancel` 命令）不带 `inFlight`
   *   ⇒ 行为一个字不变。
   * - 在办撤单（`inFlight: true`，@since task_1798237110467_6 · mission_1798089710171_23）：
   *   父会话经 `stratix_task_cancel` 显式撤掉**在办**任务（running / awaiting_approval）
   *   ⇒ 落 cancelled（**既有终态，不新增第七态**），撤单原因进 output（审计可见）
   *   ⇒ 编组**不连坐**（判据：mission-machine.ts 的 `missionDispositionForTaskFailure`）。
   *
   * why 同一相位两个口径：撤单与失败是两件事 —— 撤单是「这单不要了」，失败是「这单砸了」。
   *   两者终态都取既有词表里的字，但归因不同 ⇒ 下游分流（编组连坐与否）必须不同。
   */
  | {
      type: 'cancel';
      at: number;
      /**
       * 在办撤单标记：给了才认 running / awaiting_approval；缺省 = 排队取消（既有口径逐字不变）。
       *
       * why 做成显式标记而不是「running 就准撤」：排队取消的既有调用方（core 的
       *   `task.cancel` 命令）不知道有没有执行现场 —— 让它能撤掉 running 任务，
       *   就会在 CLI 进程还活着时把单子标成 cancelled（进程随即成孤儿）。
       */
      inFlight?: boolean;
      /** 撤单原因（在办撤单带；缺省 ⇒ 落「未提供原因」默认标注，不拒绝撤单）。 */
      reason?: string;
    }
  | { type: 'requestApproval'; at: number; plan: string }
  | { type: 'approve'; at: number }
  /**
   * 计划驳回（task-214 契约增补⑦）。@since task_1797772843838_10 拒收路径落地：可选 `by`
   *   = 拒收方标识 —— 活跃 driver 驳回计划时不带（老口径逐字不变，不写 rejectedBy）。
   */
  | { type: 'reject'; at: number; by?: string }
  /**
   * 代位拒收（@since task_1797772843838_10 · 拒收路径落地，方案 A 定稿）—— 状态机的
   * **唯一受控终态开口**：completed → failed。
   *
   * why 需要它：状态机原本「终态一律 reject」，而代位拒收的落点恰恰是「已 completed 的交付
   *   照实落 failed」—— 没有这个口，网关只能眼睁睁看着裁决面缺座。开口边界：
   *   - **只认 completed**：其余相位（含其它终态）照旧 reject —— 计划驳回（reject）对
   *     awaiting_approval 一字不松；failed/cancelled 历史不改写。
   *   - **只进 failed，不回活态**：「终态不可迁出」的既有安全论证（task-result-node.ts 的
   *     终态保真裁决依赖它）说的是终态不回到 queued/running —— 本动作终态→终态，不破坏。
   *   - **只由 manager 的 proxyRejectTask 一条路进入**（带 task.failed 事件 + warn Notice，
   *     走统一 transition 管道）—— 工具面不直接派此动作。
   * `reason` = 失败原因原文（网关给的是 proxyRejectionOutput：前缀「父会话拒收」⇒
   *   分类码 proxy_rejected）；`by` = 拒收方标识（必带 —— 审计面要「谁拒的」）。
   *   语义判定（completed 可代拒、waiting 不可代拒）唯一出处是
   *   {@link isProxyRejectionExempted}（worker-result.ts 纯函数）；状态机只管动作形状。
   */
  | { type: 'proxyReject'; at: number; reason: string; by: string }
  /**
   * 重开（@since task_1798458602204_9 · S3 T1 组 3，设计 §2.1 注记**选项 C**）—— 状态机的
   * **第二道受控终态开口**：failed / cancelled → queued 原位复活（同一个任务号 / 指令 / 工作区合同）。
   *
   * why 需要它：设计 §6 必含清单要求 task.reopen（含 cancelled），而终态铁律「终态一律 reject」
   *   让死任务只能另起新单（血缘承接 = 冒充复活，S3a 被否）。边界（写法对齐 proxyReject）：
   *   - **只认 failed / cancelled**：completed 不可逆（done 唯一不可逆终态），其余相位照旧拒；
   *   - **原终态记录不动**：复活前的相位 / 收尾时刻 / 收尾文本进 reopenHistory（只追加、封顶
   *     MAX_TASK_REOPEN_HISTORY 环）—— 「历史不改写」的安全论证（task-result-node.ts 的终态
   *     保真裁决）说的是终态记录本身，它仍在链上可查；任务本体回到全新 queued 的生命周期字段；
   *   - **只由 manager 的 reopenTask 一条路进入**（按任务类型分流发 task.queued / task.enqueued，
   *     回到首次入队那条派发路径）—— 工具面不直接派此动作。
   * `reason` = 重开理由（调用方守卫保证非空）；`by` = 重开方标识（审计面要「谁开的」）。
   */
  | { type: 'reopen'; at: number; reason: string; by: string }
  | { type: 'resubmit'; at: number; plan: string }
  /**
   * 拉取式认领（SAC A1）：queued → running，并在**同一次迁移**里写入认领记录（claim）、
   * 流水线阶段（pipeline）与承接角色（带了才改写 characterId）。
   */
  | {
      type: 'claim';
      at: number;
      workerId: string;
      characterId?: string;
      /** 租约时长（毫秒）；到期时刻 = at + leaseMs。 */
      leaseMs: number;
      wakeTicketId?: string;
    }
  /** 续租（SAC A1）：只对「running 且持有效认领」的任务生效，到期时刻改写为 at + leaseMs。 */
  | { type: 'renewLease'; at: number; leaseMs: number }
  /**
   * 租约过期（SAC A1）：**相位不变**（仍 running），只标过期（claim.expiredAt）并递增 epoch ——
   * 旧 epoch 的后续调用据此被拒（fencing）。只对「running、持认领、未标过期、租约已到 at」生效。
   */
  | { type: 'expireLease'; at: number }
  /**
   * `hold` —— 任务**挂起**（@since task_1798476695694_22 · S3 T4 §6 组 7）：queued / running /
   *   awaiting_approval → **status 原值不动** + `hold` 留痕（§2.1 的 held 是编排词，非相位词）。
   *
   * why 不加第七态：TaskStatus 六值联合是冻结契约（src/core 取值域测试钉它、持久层 CHECK 与
   *   镜像库 DDL 同构），相位机不为编排词加字 —— 挂起是「冻结在原相位 + 一份可清的账」，
   *   `hold-resume` 清账即回原态。终态（completed → hold 是任务正文点名的 illegal_transition）、
   *   已挂起（重复挂起）一律拒；awaiting_approval 也在挂起面内（§6 连坐表「在跑 task」含
   *   人审挂起 —— 冻结口径按任务正文，与计划挂起两笔账并存：hold 只在 hold 字段，不碰 plan）。
   */
  | { type: 'hold'; at: number; reason?: string }
  /**
   * `hold-resume` —— 挂起恢复（hold 配对）：只认 `hold` 在位的任务，status 按
   *   {@link TaskHoldRecord.previousStatus} 原样回退（本来就是原值）并清掉 hold 账。
   */
  | { type: 'hold-resume'; at: number };

const TERMINAL_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'];

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function isActiveTaskStatus(status: TaskStatus): boolean {
  return !isTerminalTaskStatus(status);
}

/**
 * 挂起冻结判据（@since task_1798476695694_22 · S3 T4 §6 组 7）—— 挂起中的任务对派发/认领面
 * 是**冻结**的（§2.1/§6：halt → 在跑 task 冻结；resume 解冻回原态）。
 *
 * why 是判据单源：挂起不是相位（status 原值不动），派发泵 / 认领闸 / 等待面没法用相位判
 * 「这条被父会话叫停了没」⇒ 每个消费点都从这份函数拿同一个答案，不各写一份 `hold !== undefined`。
 */
export function taskHoldFrozen(task: Pick<CharacterTask, 'hold'>): boolean {
  return task.hold !== undefined;
}

function reject(current: CharacterTask): TaskTransition {
  return { next: current, changed: false, error: 'illegal-transition' };
}

/**
 * 复活时剥掉的**上一轮审批门痕迹**（approvedAt / rejectedAt / rejectedBy / resubmissionCount / plan）
 * 与取消时刻（cancelledAt）：这些是「某一轮执行」的事实，不随任务跨轮 —— 留着会让下一轮
 * awaiting_approval 误判「已驳回过、可 resubmit」（resubmit 的门是 rejectedAt != null）。
 * 导出给测试钉一致性（stripPriorRoundGate 的解构清单必须与本表逐字相同）。
 *
 * @since task_1798458602204_9（S3 T1 组 3 · 设计 §2.1 注记选项 C）。
 */
export const PRIOR_ROUND_GATE_KEYS = [
  'approvedAt', 'rejectedAt', 'rejectedBy', 'resubmissionCount', 'plan', 'cancelledAt',
] as const;

function stripPriorRoundGate(task: CharacterTask): CharacterTask {
  const { approvedAt, rejectedAt, rejectedBy, resubmissionCount, plan, cancelledAt, ...rest } = task;
  // 六个剥掉的键只用于解构（它们不进返回值）；列表与 PRIOR_ROUND_GATE_KEYS 的一致性由测试钉死。
  void [approvedAt, rejectedAt, rejectedBy, resubmissionCount, plan, cancelledAt];
  return rest;
}

function move(
  current: CharacterTask,
  status: TaskStatus,
  patch: Partial<CharacterTask> = {},
): TaskTransition {
  return { next: { ...current, ...patch, status }, changed: true };
}

export function createQueuedTask(input: {
  readonly id: string;
  readonly characterId: string;
  readonly prompt: string;
  readonly createdAt: number;
  readonly missionId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  /**
   * openclaw 型执行体的**受理段（provision）快速失败窗口**（ms，可选，
   * @since task_1798591680085_7）：派单合同 provision_timeout_ms 随任务快照带过，
   * core 只原样带过不校验（校验在派单面）；缺省 = 不带这个键（老调用方逐字不变）。
   */
  readonly provisionTimeoutMs?: number;
  readonly maxOutputEvents?: number;
  readonly idempotencyKey?: string;
  readonly driver?: string;
  readonly workspace?: TaskWorkspaceSpec;
  /**
   * 参考图（派单时给的本地图片路径）。
   *
   * @since mission_1796617749404_46（S1）：可选字段 —— 缺省 = 不带参考图（行为与旧版逐字不变）。
   * 形状与 `workspace` 同型（可选 + 缺省即缺省）：core 与本包都只**原样带过**，不解释、不校验 ——
   *   校验在派单**前**做（MCP 工具层 + 宿主端口，见 src/app/services/task-reference-files-node.ts），
   *   派单前不合法一律零副作用拒收。
   */
  readonly referenceFiles?: readonly string[];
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
  readonly reviewOf?: TaskReviewOf;
  /**
   * 任务类型（task-214 契约增补①）：**原样带过**（词表由项目类型包定义，core 不校验）。
   * 缺省 = 不带这个键（老数据 / 老调用方逐字不变；读口按 resolveTaskKind 归一）。
   */
  readonly kind?: string;
  /** 前置角色任务 id（task-214 契约增补⑧）；归一去重、去自依赖，不推断顺序。 */
  readonly dependsOn?: readonly string[];
}): CharacterTask {
  const dependsOn = normalizeDependsOn(input.dependsOn, input.id);
  return {
    id: input.id,
    characterId: input.characterId,
    prompt: input.prompt,
    status: 'queued',
    createdAt: input.createdAt,
    startedAt: null,
    endedAt: null,
    output: '',
    ...(input.missionId !== undefined ? { missionId: input.missionId } : {}),
    ...(input.instanceId !== undefined && input.instanceId !== null
      ? { instanceId: input.instanceId }
      : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
    // 受理段窗口（@since task_1798591680085_7）：给了才带这个键（缺省 = 无键，回执/快照逐字不变）。
    ...(input.provisionTimeoutMs !== undefined
      ? { provisionTimeoutMs: input.provisionTimeoutMs }
      : {}),
    ...(input.maxOutputEvents !== undefined ? { maxOutputEvents: input.maxOutputEvents } : {}),
    ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(input.driver !== undefined ? { driver: input.driver } : {}),
    ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
    ...(input.referenceFiles !== undefined ? { referenceFiles: input.referenceFiles } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...(input.spec !== undefined ? { spec: input.spec } : {}),
    ...(input.labels !== undefined ? { labels: input.labels } : {}),
    ...(input.family !== undefined ? { family: input.family } : {}),
    ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
    ...(input.needs !== undefined ? { needs: input.needs } : {}),
    ...(input.risk !== undefined ? { risk: input.risk } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.poolHint !== undefined ? { poolHint: input.poolHint } : {}),
    ...(input.pipeline !== undefined ? { pipeline: input.pipeline } : {}),
    ...(input.reviewOf !== undefined ? { reviewOf: input.reviewOf } : {}),
    // 任务类型（task-214 契约增补①）：给了才带这个键（缺省 = 无键，与其余可空字段同款）。
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
  };
}

export function applyTaskAction(current: CharacterTask, action: TaskAction): TaskTransition {
  // 终态总闸（历史不改写的既有契约）—— 两道受控终态开口例外：`proxyReject`（代位拒收，
  //   completed → failed）与 `reopen`（重开，failed / cancelled → queued 原位复活）：
  //   各自只认自己的源相位、不回写原终态记录（重开把它记进 reopenHistory），
  //   其余动作在终态上照旧一律拒。
  if (isTerminalTaskStatus(current.status) && action.type !== 'proxyReject' && action.type !== 'reopen') {
    return reject(current);
  }

  switch (action.type) {
    case 'start': {
      if (current.status !== 'queued') return reject(current);
      return move(current, 'running', { startedAt: action.at });
    }
    case 'complete': {
      if (current.status !== 'running') return reject(current);
      return move(current, 'completed', {
        endedAt: action.at,
        output: summarizeTaskOutput(action.output),
        // 成果物清单（task-214 契约增补⑤）：给了就写进契约字段（正式契约，不再只是 DB 列）。
        ...(action.artifacts !== undefined ? { artifacts: action.artifacts } : {}),
      });
    }
    case 'fail': {
      return move(current, 'failed', {
        endedAt: action.at,
        output: action.reason.length > 0 ? action.reason : '任务失败（未提供原因）',
      });
    }
    case 'requestApproval': {
      if (current.status !== 'running') return reject(current);
      return move(current, 'awaiting_approval', { plan: capTaskPlan(action.plan) });
    }
    case 'approve': {
      if (current.status !== 'awaiting_approval') return reject(current);
      // 批准时刻（task-214 契约增补②）：批准是**一次事件**，时刻要落在契约里（此前只有
      // 「回 running」这个相位变化，批准发生过没有查不到）。
      return move(current, 'running', { approvedAt: action.at });
    }
    case 'reject': {
      if (current.status !== 'awaiting_approval') return reject(current);
      return move(current, 'awaiting_approval', {
        rejectedAt: action.at,
        // 代位拒收方（@since task_1797772843838_10）：给了才带这个键 —— 审计面只记
        //   「谁真的拒的」；缺省无键 = 老数据 / 老口径逐字不变。
        ...(action.by !== undefined ? { rejectedBy: action.by } : {}),
      });
    }
    case 'proxyReject': {
      // 代位拒收（@since task_1797772843838_10，方案 A）：状态机的第一道受控终态开口
      //   （completed → failed）。why 不套 isTerminalTaskStatus 的总闸：总闸在 switch 之前
      //   已经 return reject(current) —— 本 case 是**唯一**从终态迁出的动作，边界（只认
      //   completed、只进 failed、不回活态）见 TaskAction 联合类型里的 doc。
      if (current.status !== 'completed') return reject(current);
      return move(current, 'failed', {
        endedAt: action.at,
        output: action.reason.length > 0 ? action.reason : '任务失败（未提供原因）',
        // 拒收方必带（网关守卫已保证非空）—— rejectedBy 落契约，审计面「谁拒的」有据可查。
        rejectedBy: action.by,
      });
    }
    case 'reopen': {
      // 重开（@since task_1798458602204_9 · S3 T1 组 3，设计 §2.1 注记选项 C）：第二道受控终态开口
      //   （failed / cancelled → queued 原位复活）。只认这两个源相位：completed 唯一不可逆，
      //   其余相位本就是活态、不需要重开（照旧拒）。
      if (current.status !== 'failed' && current.status !== 'cancelled') return reject(current);
      // 上一轮终态记录原封进链（只追加；每环收尾文本按摘要上限截，防无限增长），任务本体回到全新 queued。
      const record: TaskReopenRecord = {
        fromStatus: current.status,
        endedAt: current.endedAt,
        output: current.output.length > MAX_TASK_SUMMARY_LEN
          ? `${current.output.slice(0, MAX_TASK_SUMMARY_LEN)}…`
          : current.output,
        reopenedAt: action.at,
        reason: action.reason,
        by: action.by,
      };
      return move(stripPriorRoundGate(current), 'queued', {
        startedAt: null,
        endedAt: null,
        output: '',
        reopenedAt: action.at,
        reopenCount: (current.reopenCount ?? 0) + 1,
        reopenReason: action.reason,
        reopenHistory: [...(current.reopenHistory ?? []), record].slice(-MAX_TASK_REOPEN_HISTORY),
      });
    }
    case 'resubmit': {
      if (current.status !== 'awaiting_approval' || current.rejectedAt == null) return reject(current);
      return move(current, 'awaiting_approval', {
        plan: capTaskPlan(action.plan),
        resubmissionCount: (current.resubmissionCount ?? 0) + 1,
      });
    }
    // —— 任务挂起 / 恢复（@since task_1798476695694_22 · S3 T4 §6 组 7）——
    //   挂起是编排词（held），不是第六/第七态：status 原值不动，账记在 `hold` 可选字段；
    //   派发泵 / 认领面读 hold 在位与否裁决冻结（判据单一出处 = taskHoldFrozen）。
    case 'hold': {
      // 终态总闸已挡 completed/failed/cancelled（fail-closed：completed → hold 拒收，
      //   走这条 return 与既有非法迁移同一出口）—— 这里再挡「重复挂起」（hold 已在位 ⇒ 无处可挂）。
      if (isTerminalTaskStatus(current.status)) return reject(current);
      if (current.hold !== undefined) return reject(current);
      const reason = action.reason?.trim();
      const record: TaskHoldRecord = {
        heldAt: action.at,
        // 终态闸在前 ⇒ current.status ∈ {queued, running, awaiting_approval}（窄化给 TS）。
        previousStatus: current.status === 'queued' || current.status === 'running'
          ? current.status
          : 'awaiting_approval',
        ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
      };
      return move(current, current.status, { hold: record });
    }
    case 'hold-resume': {
      if (current.hold === undefined) return reject(current);
      return move(current, current.hold.previousStatus, { hold: undefined });
    }
    case 'cancel': {
      // —— 在办撤单（父会话撤单 · @since task_1798237110467_6 · mission_1798089710171_23）——
      // 只认 running / awaiting_approval；落**既有**终态 cancelled（不新增状态）。
      // why 单开一条口：排队取消是「还没开工，撤掉」；在办撤单是「已经开工，父会话不要了」
      //   —— 两者都落 cancelled，但归因不同（前者与编组无关；后者**绝不能**触发 failed 连坐，
      //   否则编组被烧成墓碑、父会话带 missionId 重派被 mission_terminal 拒）。
      if (action.inFlight) {
        if (current.status !== 'running' && current.status !== 'awaiting_approval') {
          return reject(current);
        }
        return move(current, 'cancelled', {
          endedAt: action.at,
          // 取消时刻（task-214 契约增补②）：与 failed 的 endedAt 分开 —— 「什么时候取消的」
          // 与「什么时候收尾的」是两个问题（排队取消与在办撤单都落这个字段）。
          cancelledAt: action.at,
          output: parentCancelTaskOutput(action.reason ?? ''),
        });
      }
      // —— 排队取消（既有口径，逐字不变）——
      if (current.status !== 'queued') return reject(current);
      return move(current, 'cancelled', {
        endedAt: action.at,
        cancelledAt: action.at,
        output: '任务在排队时被取消',
      });
    }
    case 'claim': {
      // 终态在最上面已拒；这里再守一道「只有 queued 可认领」（running 的不是没人要的任务）。
      if (current.status !== 'queued') return reject(current);
      return move(current, 'running', {
        startedAt: action.at,
        ...(action.characterId !== undefined ? { characterId: action.characterId } : {}),
        claim: {
          workerId: action.workerId,
          ...(action.characterId !== undefined ? { characterId: action.characterId } : {}),
          // epoch 每次认领递增：首次 = 1，再次认领（过期后重排）接着上一轮的数往上加。
          epoch: (current.claim?.epoch ?? 0) + 1,
          claimedAt: action.at,
          leaseUntil: action.at + action.leaseMs,
          ...(action.wakeTicketId !== undefined ? { wakeTicketId: action.wakeTicketId } : {}),
        },
        pipeline: {
          stage: 'implementing',
          attempts: (current.pipeline?.attempts ?? 0) + 1,
        },
      });
    }
    case 'renewLease': {
      if (current.status !== 'running' || !current.claim || current.claim.expiredAt !== undefined) {
        return reject(current);
      }
      return move(current, 'running', {
        claim: { ...current.claim, leaseUntil: action.at + action.leaseMs },
      });
    }
    case 'expireLease': {
      if (
        current.status !== 'running' ||
        !current.claim ||
        current.claim.expiredAt !== undefined ||
        current.claim.leaseUntil > action.at
      ) {
        return reject(current);
      }
      return move(current, 'running', {
        claim: {
          ...current.claim,
          // epoch 每次过期递增：旧 worker 手里的 epoch 从此失效。
          epoch: current.claim.epoch + 1,
          expiredAt: action.at,
        },
        pipeline: {
          stage: 'lease_expired',
          attempts: current.pipeline?.attempts ?? 1,
          lastError: `租约于 ${action.at} 到期，未收到心跳`,
        },
      });
    }
  }
}

export function summarizeTaskOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return '（任务完成，无文本输出）';
  if (trimmed.length <= MAX_TASK_SUMMARY_LEN) return trimmed;
  return `${trimmed.slice(0, MAX_TASK_SUMMARY_LEN)}…`;
}

export function capTaskPlan(plan: string): string {
  if (plan.length <= MAX_TASK_PLAN_LEN) return plan;
  return `${plan.slice(0, MAX_TASK_PLAN_LEN)}…`;
}

export function dropSettledTasks(tasks: readonly CharacterTask[], keep: number): CharacterTask[] {
  const drop = new Set<number>();
  let remaining = tasks.length;
  for (let i = 0; i < tasks.length && remaining > keep; i += 1) {
    if (isTerminalTaskStatus(tasks[i].status)) {
      drop.add(i);
      remaining -= 1;
    }
  }
  return drop.size === 0 ? tasks.slice() : tasks.filter((_, i) => !drop.has(i));
}
