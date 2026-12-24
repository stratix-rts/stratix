/**
 * 文件职责：**拉取式任务的结局裁决**（SAC B04，DESIGN §7 / §8.2）—— 纯函数：只回答两件事 ——
 *   ① 「这个调用方此刻是不是持有这条在办的 pull 任务」（complete / fail / question 三件工具共用的持有校验）；
 *   ② 「worker 的回合结束了，这条任务该怎么收」（回合结束不算交付）。
 *   另外给出三件工具落 pipeline 时的下一份 pipeline（阶段 / lastError / 提问 / 提交号）。
 * 输入：任务快照（只读）、调用方的身份（worker id / 认领 epoch）、回合的输出尾部、时钟。
 * 输出：裁决结果（成功面带认领记录；失败面带码与原因）与下一份 pipeline。
 * 禁止事项：
 *   1. 写状态 / 发事件 / IO / 时钟 —— 读-判-写的「写」只有 app 层 task-service 一处（core 零 IO）；
 *   2. 新增任务相位 —— 相位仍只有现有六个；「等副驾回答」只落 pipeline.stage = needs_copilot；
 *   3. 在这里判「交付好不好」—— 评审 / 门禁不在本切片（stratix_task_complete 说交付就是交付）；
 *   4. 把回合结束当交付 —— 没有显式 complete / fail 的回合一律按失败收（阻塞提问挂起时除外，见下）。
 *
 * ============ 持有校验（按先后报第一个命中的）============
 *   - task_not_found：任务不在状态里；
 *   - task_not_held：不是 pull 任务 / 不在 running / 没有认领记录 / 认领在别的 worker 名下；
 *   - claim_epoch_mismatch：租约已过期（epoch 已被递增，调用方手里的必然是旧的）、调用**没带** epoch，或给的 epoch 对不上
 *     （DESIGN §9.6：旧 epoch 的 complete / fail / 令牌一律拒）。fencing 是必选项（SAC FIX2 · F-04）：
 *     认领记录上有 epoch，调用就必须带一个对的 —— 不带的调用无从证明自己不是旧回合。
 *
 * ============ 回合结束不算交付（只管 source = pull）============
 *   回合结束时任务还在 running 且没有挂起的阻塞提问 ⇒ 没收到显式 complete / fail ⇒ 按失败收，
 *   原因 worker_exited_without_result，attempts + 1。
 *   例外（阻塞提问挂起，pipeline.stage = needs_copilot）：worker 问了阻塞问题后在等回答，回合结束是
 *   正常的 —— 这时判失败等于「一提问就自杀」，与「需要你」的用途矛盾，所以不动。
 *   fencing（调用方给了这一轮的认领 epoch 时，DESIGN §9.6）：任务已经被重新认领 ⇒ 这一轮是旧回合，不动它 ——
 *   否则旧 worker 的进程晚一步退出，会把新 worker 手里的在办任务按失败收。
 *   push 任务（source 不是 pull）本模块一律判「不归我管」，行为不变。
 *
 * @since SAC B04（worker 协议：显式 complete / fail / question）。
 * @since task-engine-extract-s1 自 core/task/worker-result.ts 原样迁入本包（裁决逐字不变：
 *   拉取式判据用本包 `./pull-task` 的 `isPullTask`）。
 */

import { isPullTask } from './pull-task';
import {
  MAX_TASK_SUMMARY_LEN,
  type CharacterTask,
  type TaskClaim,
  type TaskPipeline,
  type TaskPipelineQuestion,
  type TaskRisk,
  type TaskStatus,
} from './types';

/** stratix_task_fail 的原因枚举（SPEC 点名的五个）。 */
export const PULL_TASK_FAIL_REASON_CODES = Object.freeze([
  'spec_unclear',
  'cannot_reproduce',
  'out_of_scope_blocked',
  'environment',
  'other',
] as const);

export type PullTaskFailReasonCode = (typeof PULL_TASK_FAIL_REASON_CODES)[number];

export function isPullTaskFailReasonCode(value: unknown): value is PullTaskFailReasonCode {
  return (PULL_TASK_FAIL_REASON_CODES as readonly unknown[]).includes(value);
}

/** 回合结束却没有显式结局时的失败原因（pipeline.lastError 与 output 开头都是它）。 */
export const WORKER_EXITED_WITHOUT_RESULT = 'worker_exited_without_result';

/**
 * 回合结束收尾时 output 的码点预算。SPEC 写「输出尾部 2000 字」；core 的任务摘要上限也是 2000
 * （MAX_TASK_SUMMARY_LEN，超了截尾巴）—— 说明行 + 尾部一起控制在这个数以内，尾部才不会被摘要截掉。
 */
export const WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS = MAX_TASK_SUMMARY_LEN;

/** 阶段词（开放词表里的两个新值，DESIGN §8.3）：交付 / 等副驾。 */
export const PIPELINE_STAGE_DELIVERED = 'delivered';
export const PIPELINE_STAGE_NEEDS_COPILOT = 'needs_copilot';

/** 持有校验的失败码（MCP 侧原样透出：task_not_found 是既有码，其余两个是本切片加的）。 */
export type PullTaskHoldCode = 'task_not_found' | 'task_not_held' | 'claim_epoch_mismatch';

/** task_not_held 的具体原因（回执 details.reason）。 */
export type PullTaskNotHeldReason = 'not_pull' | 'not_running' | 'no_claim' | 'other_worker';

export type PullTaskHoldVerdict =
  | { readonly ok: true; readonly claim: TaskClaim }
  | {
      readonly ok: false;
      readonly code: PullTaskHoldCode;
      readonly message: string;
      /** task_not_held 时必有。 */
      readonly reason?: PullTaskNotHeldReason;
      /** 任务此刻的相位（task_not_found 时为 null）。 */
      readonly status: TaskStatus | null;
    };

/**
 * 调用方的身份：worker id 必给；epoch 由作用域令牌 / 唤醒票 / 显式 claim_epoch 带来。
 * 认领记录上有 epoch 而这里没给 ⇒ 同样按 claim_epoch_mismatch 拒（SAC FIX2 · F-04）。
 */
export interface PullTaskHolder {
  readonly taskId: string;
  readonly workerId: string;
  readonly claimEpoch?: number;
}

/**
 * 这条在办的 pull 任务是不是这个调用方持有的。
 * 与 claim 的归属同一把尺：`claim.workerId` 相等、租约没过期；认领记录上有 epoch，调用就必须带同一个
 * （没带 ⇒ 拒；SAC FIX2 · F-04 —— 只比 worker_id 挡不住「同一个 worker 的旧回合晚到的结局」）。
 */
export function adjudicatePullTaskHolder(
  task: Pick<CharacterTask, 'id' | 'status' | 'source' | 'claim'> | null,
  holder: PullTaskHolder,
): PullTaskHoldVerdict {
  const { taskId } = holder;
  if (!task) {
    return { ok: false, code: 'task_not_found', message: `任务 ${taskId} 不存在`, status: null };
  }
  if (!isPullTask(task)) {
    return {
      ok: false,
      code: 'task_not_held',
      reason: 'not_pull',
      status: task.status,
      message: `任务 ${taskId} 不是拉取式任务：结局只能由 worker 显式声明（stratix_task_complete / stratix_task_fail），且只对 pull 任务生效`,
    };
  }
  if (task.status !== 'running') {
    return {
      ok: false,
      code: 'task_not_held',
      reason: 'not_running',
      status: task.status,
      message: `任务 ${taskId} 不在办（当前相位 ${task.status}）：终态不改写历史，排队中的任务还没人持有`,
    };
  }
  const claim = task.claim;
  if (!claim) {
    return {
      ok: false,
      code: 'task_not_held',
      reason: 'no_claim',
      status: task.status,
      message: `任务 ${taskId} 没有认领记录`,
    };
  }
  if (claim.expiredAt !== undefined) {
    return {
      ok: false,
      code: 'claim_epoch_mismatch',
      status: task.status,
      message: `任务 ${taskId} 的租约已过期，认领 epoch 已递增：旧 epoch 的 complete / fail / question 一律作废`,
    };
  }
  if (holder.claimEpoch === undefined && claim.epoch !== undefined) {
    return {
      ok: false,
      code: 'claim_epoch_mismatch',
      status: task.status,
      message: `任务 ${taskId} 的认领 epoch 是 ${claim.epoch}，调用没带 claim_epoch：不带认领 epoch 的结局一律作废（带上认领回执里的 claim_epoch，或认领时用的那张唤醒票 / 作用域令牌）`,
    };
  }
  if (holder.claimEpoch !== claim.epoch) {
    return {
      ok: false,
      code: 'claim_epoch_mismatch',
      status: task.status,
      message: `任务 ${taskId} 的认领 epoch 是 ${claim.epoch}，调用给的是 ${holder.claimEpoch}：旧 epoch 的调用一律作废`,
    };
  }
  if (claim.workerId !== holder.workerId) {
    // 不说持有者是谁（自报的 worker id 之间不互相泄露归属）。
    return {
      ok: false,
      code: 'task_not_held',
      reason: 'other_worker',
      status: task.status,
      message: `任务 ${taskId} 不在调用方名下：只对调用方持有的在办任务生效`,
    };
  }
  return { ok: true, claim };
}

/* ------------------------------------------------------------------ *
 * 下一份 pipeline
 * ------------------------------------------------------------------ */

function baseOf(pipeline: TaskPipeline | undefined): Pick<TaskPipeline, 'stage' | 'attempts'> {
  return { stage: pipeline?.stage ?? 'queued', attempts: pipeline?.attempts ?? 0 };
}

/** 显式交付：阶段 delivered，带上 worker 自报的提交号；上一次的 lastError 一并清掉。 */
export function pipelineAfterDelivery(
  pipeline: TaskPipeline | undefined,
  commit: string | undefined,
): TaskPipeline {
  return {
    ...baseOf(pipeline),
    stage: PIPELINE_STAGE_DELIVERED,
    ...(commit !== undefined ? { commit } : {}),
  };
}

/** 显式失败：阶段不动，lastError 同步成 `<reason_code>：<detail>`。 */
export function pipelineAfterFail(
  pipeline: TaskPipeline | undefined,
  reasonCode: PullTaskFailReasonCode,
  detail: string,
): TaskPipeline {
  return { ...pipeline, ...baseOf(pipeline), lastError: failReasonText(reasonCode, detail) };
}

/** 提问：阻塞的 ⇒ 阶段 needs_copilot + 挂起的提问；非阻塞的 ⇒ 只追加提问记录，阶段不动。 */
export function pipelineAfterQuestion(
  pipeline: TaskPipeline | undefined,
  question: { readonly text: string; readonly assumption?: string; readonly askedAt: number },
  blocking: boolean,
): TaskPipeline {
  return {
    ...pipeline,
    ...baseOf(pipeline),
    ...(blocking ? { stage: PIPELINE_STAGE_NEEDS_COPILOT } : {}),
    question,
  };
}

/** 阻塞提问的缺省超时：4 小时（SAC FIX2 · F-03；服务级可配 `questionTimeoutMs`）。 */
export const DEFAULT_QUESTION_TIMEOUT_MS = 4 * 60 * 60 * 1000;
/** 阻塞提问超时按失败收的原因码（系统收尾用的词，不是 worker 自报的 reason_code）。 */
export const QUESTION_TIMEOUT = 'question_timeout';

/**
 * 阻塞提问到点了没（SAC FIX2 · F-03）：在办 pull 任务、停在 needs_copilot、带挂起的提问，
 * 自提问时刻起过了 `timeoutMs`。别的一律不算（push 任务、不在办、阶段已挪出去、没挂起的提问）。
 */
export function isPullQuestionTimedOut(
  task: Pick<CharacterTask, 'source' | 'status' | 'pipeline'>,
  now: number,
  timeoutMs: number,
): boolean {
  if (!isPullTask(task) || task.status !== 'running') return false;
  const question = task.pipeline?.question;
  if (task.pipeline?.stage !== PIPELINE_STAGE_NEEDS_COPILOT || !question) return false;
  return now - question.askedAt >= timeoutMs;
}

/** 阻塞提问超时：attempts + 1，lastError 同步成 question_timeout（阶段不动 —— 任务随后按失败收）。 */
export function pipelineAfterQuestionTimeout(pipeline: TaskPipeline | undefined): TaskPipeline {
  const base = baseOf(pipeline);
  return {
    ...pipeline,
    stage: base.stage,
    attempts: base.attempts + 1,
    lastError: QUESTION_TIMEOUT,
  };
}

/* ------------------------------------------------------------------ *
 * 任务侧阻塞提问状态位（@since task_1798143989943_23 · 合同提问可见性）
 * ------------------------------------------------------------------ */

/**
 * 「这条任务此刻挂着阻塞提问」的**状态位**（mission_1798043221356_38 · 判据单源）：
 *   任务在办（running）+ pipeline.stage 停在 needs_copilot + 挂着一段非空正文的问题。
 *
 * why 是「读面的派生位」而不是一份新的持久字段：`pipelineAfterQuestion`（置位）与
 *   `pipelineAfterSteerAnswer`（清位）已经维护着 `needs_copilot` + `question` 这对事实，
 *   本判据只是把「它等价于 blocked」这层口径**收敛成一份** —— 读口（status / 需要你 / 列表）
 *   都从这里拿，抄一份必然漂（治理文档「判据单源」纪律：纯判据归 core / 本包零 IO）。
 * why 不新增相位：任务相位仍是既有六个（DESIGN §8.3），「等副驾回答」只落 pipeline.stage。
 *
 * 返回：阻塞提问在场 ⇒ 那段提问（正文 / 假设 / 时刻，读口直接投影）；不在场 ⇒ null。
 *   词表外 / 待批准 / 终态任务一律不算（不在办就没有「等人回答」这回事）。
 */
export function pendingBlockingQuestionOfTask(
  task: Pick<CharacterTask, 'status' | 'pipeline'> | undefined,
): TaskPipelineQuestion | null {
  if (task === undefined || task.status !== 'running') return null;
  const pipeline = task.pipeline;
  if (pipeline === undefined || pipeline.stage !== PIPELINE_STAGE_NEEDS_COPILOT) return null;
  const question = pipeline.question;
  if (question === undefined || question.text.trim().length === 0) return null;
  return question;
}

/* ------------------------------------------------------------------ *
 * 代位拒收（@since task_1797772843838_10 · 拒收路径落地）
 * ------------------------------------------------------------------ */

/**
 * 代位拒收的失败前缀（= 失败分类码的钥匙）。
 *
 * why 走既有前缀表：`result.ts` 的 {@link taskFailureCode} 靠 output 串首前缀判码 ——
 *   「门禁与验证跑过、但父会话说不行」不在既有词表里，本单给它一个专属码
 *   `proxy_rejected`，词表互不为前缀（新增安全）；空网关验证失败走既有
 *   verification_failed（词表逐字不动）。
 */
export const PROXY_REJECTED_FAILURE_PREFIX = '父会话拒收';
export const PROXY_REJECTED_FAILURE_CODE = 'proxy_rejected';

/**
 * 代位拒收是否对**这个任务**身份豁免（方案 A 的语义判定，唯一出处）。
 *
 * 实证（2026-12-20，task_1797768477783_30 / mission_1797769995279_15）：交付网关验证失败
 * 但任务落 completed；父会话经 stratix-mcp.py 调 stratix_task_reject 被 driver_not_active 拒
 * （活跃 driver 是派单脚本身份 external:xunji，父会话的 MCP 身份不是 driver）——
 * 编组任务只能弃置（墓碑），复核意见里多一句「工具面拒不了」。
 *
 * 身份豁免的边界（全有才豁免）：
 *   1. 任务已 completed（终态交付的裁决面，不是计划面）；
 *   2. 调用方身份**不是**本项目的活跃 driver（名册之内照旧走普通计划驳回的守门，
 *      禁改一字 —— 名册身份的裁决面本来就在）；
 *   3. 项目有活跃 driver **在册**（调用方转译：名册里**显式接管过**的 driver 才算 ——
 *      `updatedAt` 为空的缺省占位（从未 stratix_driver_claim）传 `null` ⇒ 豁免**不成立**。
 *      那情形没有「可代位的人」—— 调用方自己 claim 之后以自身身份拒收即可，
 *      全审计路径本来就在；代位只对「有明确活跃者、只是不在调用现场」开口）。
 *
 * why 驳回保持 awaiting_approval 的计划**永远不豁免**：那是给执行者的可修订机会
 *   （改计划重提再干），身份纪律一字不松；这里只对「活已经干完」的交付裁决开口。
 */
export function isProxyRejectionExempted(input: {
  readonly status: TaskStatus;
  /** 名册里显式接管过的活跃 driver（updatedAt 非 null）；缺省占位传 null。 */
  readonly activeDriver: string | null;
  readonly callerDriver: string;
}): boolean {
  return (
    input.status === 'completed' &&
    input.activeDriver !== null &&
    input.callerDriver !== input.activeDriver
  );
}

/**
 * 代位拒收的 output 正文（= 失败原因原文，人话可读、机器可辨）。
 *
 * 形状：`父会话拒收：<reason>；拒收方=<callerDriver>；活跃 driver=<activeDriver>`。
 * why 尾注两个身份：分类码只说「这是代位拒收」，审计面要的「谁拒的、彼时活跃者是谁」
 *   就落在原文里 —— 任务本体与 DB 落库各有一份，终态不改写历史。
 */
export function proxyRejectionOutput(reason: string, callerDriver: string, activeDriver: string): string {
  const trimmed = reason.trim();
  const body = trimmed.length > 0 ? trimmed : '未提供原因（默认标注：调用方未携带）';
  return `${PROXY_REJECTED_FAILURE_PREFIX}：${body}；拒收方=${callerDriver}；活跃 driver=${activeDriver}`;
}

/** 回合结束没有结局：attempts + 1，lastError 同步（阶段不动）。 */
export function pipelineAfterRoundEnd(pipeline: TaskPipeline | undefined): TaskPipeline {
  const base = baseOf(pipeline);
  return {
    ...pipeline,
    stage: base.stage,
    attempts: base.attempts + 1,
    lastError: WORKER_EXITED_WITHOUT_RESULT,
  };
}

/** 失败原因的一行文本（output 与 lastError 同一份）。 */
export function failReasonText(reasonCode: PullTaskFailReasonCode, detail: string): string {
  const trimmed = detail.trim();
  return trimmed.length > 0 ? `${reasonCode}：${trimmed}` : reasonCode;
}

/** 按码点取尾部（不切坏代理对）；budget 是整段 output 的预算。 */
export function workerRoundEndOutput(outputTail: string, budget: number = WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS): string {
  const header = `${WORKER_EXITED_WITHOUT_RESULT}：worker 回合已结束，但没有显式交付（没调 stratix_task_complete / stratix_task_fail），不算交付。输出尾部：\n`;
  const room = Math.max(0, budget - header.length);
  if (room === 0) return header;
  // 每个码点至多 2 个 UTF-16 单元 ⇒ 要的那段尾部一定落在最后 room×2 个单元里：
  // 调用方把整段输出（可能上百万字）交进来，也只按码点拆末尾这一小截，不整段展开。
  // why 局部变量改了名（原名取自「浏览器窗口」的英文单词）：包内的架构边界守卫
  // （src/architecture/__tests__/task-engine-boundary.test.ts）按**源码文本**禁止浏览器层词汇
  // —— 包内不许出现那些词，注释与局部变量名都算在内。只是改名，行为逐字不变。
  const segment = outputTail.length > room * 2 ? outputTail.slice(-(room * 2)) : outputTail;
  const tail = Array.from(segment).slice(-room).join('');
  return `${header}${tail}`;
}

/* ------------------------------------------------------------------ *
 * 回合结束的裁决
 * ------------------------------------------------------------------ */

/** 回合结束裁决要读的任务字段（认领记录：做 fencing 时看，任务快照上可能没有）。 */
export type PullRoundTask = Pick<CharacterTask, 'id' | 'status' | 'source' | 'pipeline'> & {
  readonly claim?: TaskClaim;
};

export type WorkerRoundEndVerdict =
  | {
      readonly action: 'fail';
      readonly output: string;
      readonly pipeline: TaskPipeline;
    }
  | {
      readonly action: 'none';
      readonly reason: 'task_not_found' | 'not_pull' | 'already_settled' | 'stale_round' | 'question_pending';
      /** 任务此刻的相位（task_not_found / not_pull 时为 null）。 */
      readonly status: TaskStatus | null;
    };

/**
 * 这一轮是哪个认领发起的：起跑时手里的认领 epoch（认领回执的 claim_epoch）。
 * 给了就做 fencing（DESIGN §9.6）；不给 = 不做（字面规则：在办就按失败收），由调用方决定。
 */
export interface PullRoundIdentity {
  readonly claimEpoch: number;
}

/**
 * 这一轮的认领还是不是任务当前的那条认领链（epoch 每次认领、每次过期都递增）：
 *   - 相等 ⇒ 是（这一轮的租约还在）；
 *   - 恰好大 1 且已标过期 ⇒ 也是（这一轮的租约到了、还没人重新认领 —— 没交出结果就该由这一轮收尾，
 *     不留一条永远 running 的死任务）；
 *   - 其它 ⇒ 不是：已被重新认领（过期后回队列再领 ⇒ epoch ≥ 这一轮 + 2；没过期就回队列再领 ⇒ 大 1 但没标过期）。
 */
export function isPullRoundCurrent(
  claim: Pick<TaskClaim, 'epoch' | 'expiredAt'> | undefined,
  round: PullRoundIdentity,
): boolean {
  if (claim === undefined) return false;
  if (claim.epoch === round.claimEpoch) return true;
  return claim.epoch === round.claimEpoch + 1 && claim.expiredAt !== undefined;
}

/**
 * worker 的回合结束了：这条任务怎么收。
 *   - 不是 pull 任务 / 已不在 running（显式 complete / fail 已收尾）/ 这一轮已被重新认领顶掉 / 有挂起的阻塞提问 ⇒ 不动；
 *   - 否则 ⇒ 按失败收（worker_exited_without_result），output 带输出尾部。
 */
export function adjudicateWorkerRoundEnd(
  task: PullRoundTask | null,
  outputTail: string,
  round?: PullRoundIdentity,
): WorkerRoundEndVerdict {
  if (!task) return { action: 'none', reason: 'task_not_found', status: null };
  if (!isPullTask(task)) return { action: 'none', reason: 'not_pull', status: task.status };
  if (task.status !== 'running') return { action: 'none', reason: 'already_settled', status: task.status };
  if (round !== undefined && !isPullRoundCurrent(task.claim, round)) {
    return { action: 'none', reason: 'stale_round', status: task.status };
  }
  if (task.pipeline?.stage === PIPELINE_STAGE_NEEDS_COPILOT) {
    return { action: 'none', reason: 'question_pending', status: task.status };
  }
  return {
    action: 'fail',
    output: workerRoundEndOutput(outputTail),
    pipeline: pipelineAfterRoundEnd(task.pipeline),
  };
}

/* ------------------------------------------------------------------ *
 * 交付门禁的下一份 pipeline（SAC C07，DESIGN §8.2 G1：required 全过放行，
 * 失败开返修轮最多 2 轮，超限转副驾）。裁决是纯函数；「写」只有 app 层 delivery-gate-service。
 * ------------------------------------------------------------------ */

/** 门禁全过的阶段词（G1 放行；DESIGN §8.3 的 pending_test ↔ completed 中间站）。 */
export const PIPELINE_STAGE_GATES_PASSED = 'gates_passed';
/** 门禁返修后回到排队。 */
export const PIPELINE_STAGE_QUEUED = 'queued';

/**
 * 返修轮上限（SPEC：`pipeline.attempts + 1 ≤ 2` 才开返修；DESIGN §8.4「返修收紧到 2 轮」）。
 * attempts 由状态机在**每次认领**时 +1，所以「轮」= 认领并交付的一轮：第一次交付（attempts=1）
 * 失败 ⇒ 开第 2 轮；第 2 轮再失败 ⇒ attempts + 1 = 3 > 2 ⇒ 转副驾。想改成「两次返修」
 * 只需把这个常量调到 3。
 */
export const MAX_GATE_ROUNDS = 2;

/** 门禁裁决要带在 pipeline 上的增量（lastGateRun 必有；保护路径升档时带 risk / riskEscalated）。 */
export interface GatePipelineExtras {
  readonly lastGateRun: string;
  readonly risk?: TaskRisk;
  readonly riskEscalated?: boolean;
}

/** 门禁全过：阶段 gates_passed，带上证据路径与（命中保护路径时的）风险升档。 */
export function pipelineAfterGatesPassed(
  pipeline: TaskPipeline | undefined,
  extras: GatePipelineExtras,
): TaskPipeline {
  return {
    ...pipeline,
    ...baseOf(pipeline),
    stage: PIPELINE_STAGE_GATES_PASSED,
    lastGateRun: extras.lastGateRun,
    ...(extras.risk !== undefined ? { risk: extras.risk } : {}),
    ...(extras.riskEscalated !== undefined ? { riskEscalated: extras.riskEscalated } : {}),
  };
}

/** 返修的裁决（SPEC 公式字面落地）：这一轮失败后还开得起新一轮吗。 */
export function gateReworkVerdict(pipeline: TaskPipeline | undefined): {
  readonly action: 'rework' | 'needs_copilot';
} {
  const attempts = pipeline?.attempts ?? 1;
  return { action: attempts + 1 <= MAX_GATE_ROUNDS ? 'rework' : 'needs_copilot' };
}

/** 返修：任务重置回排队（相位改写在 app 层），阶段 queued，lastError 带失败摘要。 */
export function pipelineAfterGateRework(pipeline: TaskPipeline | undefined, failure: string): TaskPipeline {
  return {
    ...pipeline,
    ...baseOf(pipeline),
    stage: PIPELINE_STAGE_QUEUED,
    lastError: failure,
  };
}

/**
 * 返修轮用尽：阶段 needs_copilot + 挂起条目（复用 B04 阻塞提问的落点 —— running + needs_copilot +
 * question，进「需要你」的 task_question 类别；正文是门禁失败摘要，不是 worker 的提问）。
 */
export function pipelineAfterGatesExhausted(
  pipeline: TaskPipeline | undefined,
  failure: string,
  question: { readonly text: string; readonly askedAt: number },
): TaskPipeline {
  return {
    ...pipeline,
    ...baseOf(pipeline),
    stage: PIPELINE_STAGE_NEEDS_COPILOT,
    lastError: failure,
    question: { text: question.text, askedAt: question.askedAt },
  };
}

/**
 * 阻塞提问得到回答：把阶段挪出 needs_copilot、**剔除**挂起的 question 键。
 *
 * why 解构剔除而不是 spread 覆盖：`{ ...pipeline, question: undefined }` 只是把值置空，
 *   键还挂在 pipeline 上 —— `pipeline?.question` 仍命中，questionDrafts 会把这条任务当成
 *   还挂着一条空提问。要的是把键整个拿掉。
 *
 * 口径（与 {@link isPullQuestionTimedOut} 同源判据的清除面）：
 *   - 阶段回 implementing（worker 继续原 run，不是重开一轮 ⇒ attempts 用 baseOf 原值，不加）；
 *   - question 键整体剔除；其余字段（lastError / commit / risk …）原样保留；
 *   - 入参不在办（stage 不是 needs_copilot 或没有 question）时结果与原值等价 —— 幂等，调用方
 *     不必自己再判一遍。
 *
 * 与 {@link pipelineAfterGatesExhausted} 的边界：两者共用 question 这个槽位（门禁返修用尽时
 *   挂的是门禁失败摘要，不是 worker 的提问）。本函数只做「挪阶段 + 剔键」，不区分挂的是谁 ——
 *   清除面两者语义一致（父会话给了裁决/答复，就该继续干活），needs-you 读面自行区分正文。
 */
export function pipelineAfterSteerAnswer(pipeline: TaskPipeline | undefined): TaskPipeline {
  if (pipeline?.stage !== PIPELINE_STAGE_NEEDS_COPILOT || !pipeline.question) return pipeline ?? baseOf(pipeline);
  const { question: _question, ...rest } = pipeline;
  return { ...rest, attempts: rest.attempts, stage: 'implementing' };
}
