/**
 * 文件职责：**评审任务的生命周期**（SAC C08，DESIGN §8.2 流水线的 review 站）——
 *   把「交付过门禁后自动派评审、评审裁决驱动被评审任务」这两段接成环：
 *   ① enqueueReviewTask：被评审任务过交付门禁（gates_passed）后，往待领池排一条 kind=review 的
 *      评审任务 —— requires 带 skill:review（只有声明了的 worker 认领得到），reviewOf 带
 *      实现者的池 / 模型族线索（调度层用它排除同族 worker —— 跨模型硬规则）与被评审任务 id
 *      （裁决回读与幂等扫描的链路）。幂等：同目标已有未结评审任务就不再排第二条；
 *   ② （切片三）createReviewService：收下 stratix_review_submit 提交的裁决（持有校验后暂存），
 *      订阅总线 task.completed / task.failed —— 评审任务完结时读回裁决
 *      （结构化提交优先，回落到解析其交付摘要），驱动被评审任务：
 *      approve ⇒ review_passed；request_changes ⇒ 返修（findings 并进 SPEC 附注，
 *      attempts+1 ≤ 2 开新一轮，超限转副驾）；裁决读不出 / 评审任务失败 ⇒ 如实转副驾。
 * 输入：core 写面（store / assignTask）、落库口、能力登记表与调度策略的读口（缺省按 dataDir 落盘件）、
 *   工作区登记处（retained 条目给 diff 范围）、门禁证据文件、总线。
 * 输出：评审任务（enqueued / already_pending / skipped）与裁决回读后的被评审任务改写。
 * 禁止事项：
 *   1. 改 core —— 写状态一律 store.setState 直写（与 C07 delivery-gate 的 writeTask 同一先例）；
 *      认领与族排除走既有 pump → match 链，这里不另写一套调度；
 *   2. 评代码 —— 结论只来自 worker 的显式提交或其输出里的结构化裁决（core/review），不猜文本；
 *   3. 无界增长 —— 暂存的裁决表按条数封顶、consume 即清；评审任务没有工作区（不开 worktree，
 *      门禁管线对它如实 skip 'no_workspace'）；指令文本钉在 MAX_TASK_PROMPT_LEN 内；
 *   4. 挡交付 —— 门禁 hook 里评审入队 fire-and-forget：入队失败只记日志，不影响交付回执。
 *
 * @since SAC C08（评审任务类型 + 跨模型规则 + 裁决 schema）。
 */

import { promises as fs } from 'fs';

import type { CharacterTask, TaskReviewOf } from '@stratix-rts/task-engine';

import { onWorldEvent } from '../../core/bus';
import type { CapabilityRecord } from '../../core/capability';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import {
  buildReviewTaskPrompt,
  existingReviewTaskOf,
  implementerCluesOf,
  MAX_REVIEW_NOTE,
  nextStageOnVerdict,
  parseVerdictOutput,
  pipelineAfterReviewApproved,
  REVIEW_SKILL_LABEL,
  REVIEW_TASK_KIND,
  reviewFindingNote,
  reviewVerdictSummary,
  type ReviewDecision,
  type ReviewVerdictFinding,
  type ReviewVerdict,
} from '../../core/review';
import { isPullTask, type TaskManager } from '../../core/task';
import {
  adjudicatePullTaskHolder,
  PIPELINE_STAGE_GATES_PASSED,
  pipelineAfterGatesExhausted,
  pipelineAfterGateRework,
} from '../../core/task/worker-result';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type TaskStatus } from '../../core/types';

import { execGateGit, archiveReworkWorkspace, type GateGitRunner } from './delivery-gate-service';
import { createDispatchPolicyService } from './dispatch-policy-service';
import type { GoalPumpHooks } from './goal-service';
import { createNodeCapabilityStore } from './persistence/capability-store';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';

/* ------------------------------------------------------------------ *
 * 评审任务的自动入队（gates_passed 之后的一次调用）
 * ------------------------------------------------------------------ */

export type ReviewEnqueueOutcome =
  | { readonly action: 'enqueued'; readonly taskId: string; readonly reviewOf: TaskReviewOf }
  | { readonly action: 'already_pending'; readonly taskId: string }
  | {
      readonly action: 'skipped';
      readonly reason:
        | 'not_pull'
        | 'review_task'
        | 'stage_not_gates_passed'
        | 'assign_rejected'
        | 'empty_prompt';
    };

export interface ReviewEnqueueInput {
  /** 刚过门禁的被评审任务快照（gates_passed 分支 writeTask 之后的 `updated`）。 */
  readonly reviewedTask: CharacterTask;
  /** core 写面：store（幂等扫描 / reviewOf 补丁）+ assignTask（入队分支，发 task.enqueued 自动落库）。 */
  readonly manager: Pick<TaskManager, 'store' | 'assignTask'>;
  /** 按任务快照落库口（reviewOf 补丁要跟着落一次 —— task.enqueued 事件落的是补丁前的快照）。 */
  readonly persistTask: (task: CharacterTask) => void;
  /** 门禁证据文件（gates.json）：评审指令里引用它，评审 worker 读证据不重跑门禁。 */
  readonly gatesEvidencePath: string;
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
  /** 调度策略读口（缺省 = dataDir 落盘件，坏文件降级缺省 —— 与泵同一口径）。 */
  readonly readPolicy?: () => DispatchPolicy;
  /** 能力登记表读口（缺省 = dataDir 落盘件）。 */
  readonly readRegistry?: () => readonly CapabilityRecord[];
}

/**
 * 门禁证据的摘要（评审指令用）：只挑逐条门禁的结论四件，不搬全文 —— 全文在证据文件里。
 * 读不到 / 形状不对 → null（指令里如实写「证据缺席」，不编一份假的）。
 */
interface GatesEvidenceSummary {
  readonly score: number;
  readonly gates: readonly {
    readonly name: string;
    readonly exit: number | null;
    readonly required: boolean;
    readonly timedOut: boolean;
  }[];
}

async function readGatesEvidence(evidencePath: string, logger: (line: string) => void): Promise<GatesEvidenceSummary | null> {
  let raw: string;
  try {
    raw = await fs.readFile(evidencePath, 'utf8');
  } catch (error) {
    logger(`[review] 门禁证据读不到（${evidencePath}）：${describe(error)}`);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as {
      score?: unknown;
      gates?: ReadonlyArray<{ name?: unknown; exit?: unknown; required?: unknown; timedOut?: unknown }>;
    };
    if (typeof parsed.score !== 'number' || !Array.isArray(parsed.gates)) return null;
    return {
      score: parsed.score,
      gates: parsed.gates.flatMap((gate) =>
        typeof gate.name === 'string'
          ? [{
              name: gate.name,
              exit: typeof gate.exit === 'number' ? gate.exit : null,
              required: gate.required === true,
              timedOut: gate.timedOut === true,
            }]
          : []
      ),
    };
  } catch (error) {
    logger(`[review] 门禁证据不是合法 JSON（${evidencePath}）：${describe(error)}`);
    return null;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 给被评审任务排一条评审任务（gates_passed 之后调用；fire-and-forget，不挡交付回执）。
 *
 * 步骤：守卫（pull / 非 review / 阶段 gates_passed）→ 幂等扫描（同目标未结评审任务在就跳）
 * → 实现者线索（登记表 + 策略 → reviewOf）→ 工作区登记（retained 条目给 diff 范围）
 * → 门禁证据摘要 → 指令文本 → assignTask 入队分支（发 task.enqueued，自动落库）
 * → reviewOf 补丁（assignTask 不收这个字段 —— setState 直写 + 再落一次，C07 writeTask 同一先例）。
 *
 * why 评审任务不带工作区 / 不带门禁表 kind：它自己不开 worktree（读证据与被评审任务的工作区路径），
 * 也没有自己的交付门禁 —— C07 门禁管线对它如实 skip 'no_workspace'，零干扰。
 */
export async function enqueueReviewTask(input: ReviewEnqueueInput): Promise<ReviewEnqueueOutcome> {
  const logger = input.logger ?? ((): void => undefined);
  const { reviewedTask } = input;
  if (!isPullTask(reviewedTask)) return { action: 'skipped', reason: 'not_pull' };
  if (reviewedTask.labels?.kind === REVIEW_TASK_KIND) return { action: 'skipped', reason: 'review_task' };
  if (reviewedTask.pipeline?.stage !== PIPELINE_STAGE_GATES_PASSED) {
    return { action: 'skipped', reason: 'stage_not_gates_passed' };
  }

  const pending = existingReviewTaskOf(input.manager.store.getState().tasks ?? [], reviewedTask.id);
  if (pending) return { action: 'already_pending', taskId: pending.id };

  // 实现者线索的两个读口：显式注入优先（单测）；缺省读 dataDir 落盘件（与泵同一口径 ——
  // 每次入队都读现值，不缓存；坏文件降级缺省策略 + 告警，登记表读不到就当空表 = 不做族排除）。
  const policyService = input.readPolicy === undefined
    ? createDispatchPolicyService({ dataDir: input.dataDir, warn: logger })
    : null;
  const capabilityStore = input.readRegistry === undefined
    ? createNodeCapabilityStore({ dataDir: input.dataDir, logger })
    : null;
  const policy = input.readPolicy?.() ?? policyService?.get().policy ?? defaultPolicy();
  const registry = input.readRegistry?.() ?? capabilityStore?.load().records ?? [];
  const reviewOf = implementerCluesOf(reviewedTask, registry, policy);
  // 工作区登记读失败（登记文件损坏等）只丢 diff 范围信息：指令里如实写「没有登记在案的工作区」，
  // 评审照常可做（还有门禁证据与 SPEC），不因登记处的问题把整个入队打掉。
  let workspaceEntry: TaskWorkspaceRegistryEntry | null = null;
  try {
    workspaceEntry
      = (await readTaskWorkspaceRegistry(input.dataDir)).find(
          (entry) => entry.taskId === reviewedTask.id && entry.state === 'retained'
        ) ?? null;
  } catch (error) {
    logger(`[review] 工作区登记处读取失败，评审指令里不写 diff 范围：${describe(error)}`);
  }
  const gatesEvidence = await readGatesEvidence(input.gatesEvidencePath, logger);

  const prompt = buildReviewTaskPrompt({
    reviewedTask,
    reviewOf,
    ...(reviewedTask.claim?.workerId !== undefined ? { implementerWorkerId: reviewedTask.claim.workerId } : {}),
    ...(workspaceEntry
      ? {
          workspace: {
            directory: workspaceEntry.directory,
            branch: workspaceEntry.branch,
            baseCommit: workspaceEntry.baseCommit,
          },
        }
      : {}),
    ...(reviewedTask.pipeline?.commit !== undefined ? { commit: reviewedTask.pipeline.commit } : {}),
    ...(gatesEvidence ? { gates: { evidencePath: input.gatesEvidencePath, ...gatesEvidence } } : {}),
  });
  if (prompt.trim().length === 0) return { action: 'skipped', reason: 'empty_prompt' };

  const created = input.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt,
    source: 'pull',
    // driver 继承被评审任务的项目语境（assignTask 自己会对缺省做归一）。
    ...(reviewedTask.driver !== undefined ? { driver: reviewedTask.driver } : {}),
    labels: { kind: REVIEW_TASK_KIND, requires: [REVIEW_SKILL_LABEL] },
    ...(reviewedTask.priority !== undefined ? { priority: reviewedTask.priority } : {}),
  });
  if (!created) {
    logger(`[review] ${reviewedTask.id} 的评审任务入队被拒（容量 / 指令超长）—— 被评审任务停在 gates_passed`);
    return { action: 'skipped', reason: 'assign_rejected' };
  }

  // reviewOf 补丁：assignTask 的入参没有这个字段（core/task 不在本切片写范围），
  // 入队后 setState 直写补上，并再落一次库（task.enqueued 事件落的是补丁前的快照）。
  const next = input.manager.store.setState((state) => ({
    ...state,
    tasks: state.tasks
      ? state.tasks.map((item) => (item.id === created.id ? { ...item, reviewOf } : item))
      : state.tasks,
  }));
  const patched = next.tasks?.find((item) => item.id === created.id) ?? null;
  if (patched) {
    try {
      input.persistTask(patched);
    } catch (error) {
      logger(`[review] 评审任务落库回调抛错（${created.id}）：${describe(error)}`);
    }
  }
  logger(
    `[review] 评审任务已入队：${created.id}（评审 ${reviewedTask.id}，实现者池 ${reviewOf.pool ?? '未判出'}`
      + `${reviewOf.family !== undefined ? ` / 族 ${reviewOf.family}` : ''}）`
  );
  return { action: 'enqueued', taskId: created.id, reviewOf };
}

/* ------------------------------------------------------------------ *
 * 评审服务（裁决的收下与回读）—— 组合根创建一份，挂到 MCP host + 总线上
 * ------------------------------------------------------------------ */

/** worker 经 stratix_review_submit 提交的裁决（持有校验通过才收下）。 */
export interface ReviewSubmitRequest {
  readonly taskId: string;
  readonly workerId: string;
  readonly claimEpoch?: number;
  readonly decision: ReviewDecision;
  readonly findings: readonly ReviewVerdictFinding[];
  readonly note?: string;
}

/** 收下的结果：失败面与 B04 结局三件同码（工具层一一映射成 MCP 错误），另加 not_review_task。 */
export type ReviewSubmitOutcome =
  | { readonly ok: true; readonly verdict: ReviewVerdict }
  | {
      readonly ok: false;
      readonly code: 'task_not_found' | 'task_not_held' | 'claim_epoch_mismatch' | 'not_review_task';
      readonly message: string;
      /** task_not_held 时的细分（与 B04 的 details.reason 同一份）。 */
      readonly reason?: string;
      /** 任务此刻的相位（task_not_found 时为 null）。 */
      readonly status: TaskStatus | null;
    };

/** 裁决回读的结果（驱动被评审任务；测试与日志用）。 */
export type ReviewConsumeOutcome =
  | { readonly action: 'approved'; readonly taskId: string }
  | { readonly action: 'rework'; readonly taskId: string; readonly round: number }
  | {
      readonly action: 'needs_copilot';
      readonly taskId: string;
      readonly why: 'verdict' | 'unparseable' | 'review_failed';
    }
  | {
      readonly action: 'skipped';
      readonly reason: 'no_target' | 'target_missing' | 'target_not_gates_passed' | 'review_target';
    };

export interface ReviewService {
  /** 收下裁决：只对调用方持有的在办 kind=review 任务生效（与 B04 结局三件同一把持有校验）。 */
  submitVerdict(request: ReviewSubmitRequest): ReviewSubmitOutcome;
  /** 评审任务完结（task.completed）：读回裁决并驱动被评审任务。总线订阅与单测都走它。 */
  consumeReviewTaskCompleted(reviewTask: CharacterTask): Promise<ReviewConsumeOutcome>;
  /** 评审任务失败（task.failed）：被评审任务无法自动继续，如实转副驾。 */
  consumeReviewTaskFailed(reviewTask: CharacterTask): Promise<ReviewConsumeOutcome>;
  /** 当前暂存而未消费的裁决条数（有界；诊断用）。 */
  pendingVerdictCount(): number;
  /** 退订总线（进程收尾用）。 */
  stop(): void;
}

export interface ReviewServiceDeps {
  /** core 写面（裁决驱动被评审任务只写 store）。 */
  readonly manager: Pick<TaskManager, 'store'>;
  readonly persistTask: (task: CharacterTask) => void;
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
  readonly now?: () => number;
  /** git 执行口（返修回收被评审任务的工作区；缺省与 C07 同一把 execGateGit）。 */
  readonly runGit?: GateGitRunner;
  /** 暂存裁决的条数上限（consume 即清；超限丢最旧）。 */
  readonly maxStoredVerdicts?: number;
  /**
   * goal 爬山钩子（SAC E15，缺省不接 = 评审驱动不推进 goal）：裁决应用到被评审任务时
   * 回调 onVerdictApplied（approve / request_changes 都算 —— 裁决进分数）；被评审任务的
   * 一轮在无可用裁决下收场（评审失败 / 裁决读不出转副驾）时回调 onRoundWithoutVerdict。
   * 组合根把 goalService.pumpHooks 挂进来；fire-and-forget，不改变本服务的回执。
   */
  readonly goalRounds?: Pick<GoalPumpHooks, 'onVerdictApplied' | 'onRoundWithoutVerdict'>;
}

/** 暂存裁决的缺省上限：正常在办评审任务一只手数得过来，64 条是纯防御值（有界，不随任务数增长）。 */
const MAX_STORED_VERDICTS = 64;

/**
 * 评审服务：收下裁决（submitVerdict）+ 回读驱动（consume*）。
 *
 * 裁决的两个来源（结构化优先，回落解析）：
 *   1. worker 经 stratix_review_submit 显式提交 → 暂存在进程内（按 taskId；consume 即清；
 *      超上限丢最旧）。进程重启丢了不要紧 —— 回落到来源 2；
 *   2. 评审任务完结事件的 output 里的结构化 JSON（core/review 的 parseVerdictOutput）。
 *   两个都读不出 ⇒ 被评审任务如实转副驾 —— 没有人从散文里猜结论（铁律：绝不假装评审通过）。
 *
 * 驱动被评审任务（core/review 的裁决函数）：
 *   - approve ⇒ pipeline.stage = review_passed；
 *   - request_changes ⇒ 返修：findings 并进 SPEC 附注（version + 1）、任务重置 queued、
 *     旧租约作废（claim.epoch + 1 + expiredAt）、工作区回收（C07 同一份 archiveReworkWorkspace，
 *     attempt 同一口径）+ workspace 合同改写（新分支 + 上一轮 HEAD，R4-02 —— 下一轮认领不撞旧分支）；
 *     attempts + 1 > 2 ⇒ 转副驾（needs_copilot + 挂起提问，进「需要你」）。
 * 阶段守卫幂等：被评审任务不在 gates_passed 就不再动（两份裁决晚到 / 重放都无害）。
 */
export function createReviewService(deps: ReviewServiceDeps): ReviewService {
  const logger = deps.logger ?? ((): void => undefined);
  const now = deps.now ?? ((): number => Date.now());
  const runGit = deps.runGit ?? execGateGit;
  const maxStored = deps.maxStoredVerdicts ?? MAX_STORED_VERDICTS;
  /** 暂存的裁决（taskId → verdict）：进程内的手递手，consume 即清。 */
  const verdicts = new Map<string, ReviewVerdict>();

  const findTask = (taskId: string): CharacterTask | null =>
    deps.manager.store.getState().tasks?.find((item) => item.id === taskId) ?? null;

  const writeTarget = (taskId: string, mutate: (current: CharacterTask) => CharacterTask): CharacterTask | null => {
    const next = deps.manager.store.setState((state) => ({
      ...state,
      tasks: state.tasks ? state.tasks.map((item) => (item.id === taskId ? mutate(item) : item)) : state.tasks,
    }));
    const updated = next.tasks?.find((item) => item.id === taskId) ?? null;
    if (updated) {
      try {
        deps.persistTask(updated);
      } catch (error) {
        logger(`[review] ${taskId} 落库回调抛错：${describe(error)}`);
      }
    }
    return updated;
  };

  /** 目标任务可被驱动的前提：存在、不是评审任务、还停在 gates_passed（阶段守卫幂等）。 */
  const drivableTargetOf = (reviewTask: CharacterTask): { target: CharacterTask } | { skip: ReviewConsumeOutcome } => {
    const targetId = reviewTask.reviewOf?.taskId;
    if (targetId === undefined || targetId.length === 0) {
      return { skip: { action: 'skipped', reason: 'no_target' } };
    }
    const target = findTask(targetId);
    if (!target) return { skip: { action: 'skipped', reason: 'target_missing' } };
    if (target.labels?.kind === REVIEW_TASK_KIND) {
      return { skip: { action: 'skipped', reason: 'review_target' } };
    }
    if (target.pipeline?.stage !== PIPELINE_STAGE_GATES_PASSED) {
      return { skip: { action: 'skipped', reason: 'target_not_gates_passed' } };
    }
    return { target };
  };

  /** 转副驾的落点（与 C07 门禁轮次用尽同款：running + needs_copilot + 挂起提问 →「需要你」）。 */
  const escalateToCopilot = (
    target: CharacterTask,
    summary: string,
    why: 'verdict' | 'unparseable'
  ): ReviewConsumeOutcome => {
    const pipeline = pipelineAfterGatesExhausted(target.pipeline, summary, { text: summary, askedAt: now() });
    writeTarget(target.id, (current) => ({
      ...current,
      status: 'running',
      endedAt: null,
      pipeline,
    }));
    // goal 爬山（SAC E15）：这轮在没有可用裁决下收场（评审读不出 / 超限）—— 照实推进（基座分）。
    deps.goalRounds?.onRoundWithoutVerdict(target);
    logger(`[review] ${target.id} 评审无法自动推进，转副驾（needs_copilot）：${clamp(summary, 120)}`);
    return { action: 'needs_copilot', taskId: target.id, why };
  };

  const consumeReviewVerdict = async (reviewTask: CharacterTask): Promise<ReviewConsumeOutcome> => {
    const where = drivableTargetOf(reviewTask);
    if ('skip' in where) return where.skip;
    const { target } = where;

    // 裁决来源 1：显式提交的暂存（consume 即清 —— 两份裁决晚到时只有第一份生效）。
    const stored = verdicts.get(reviewTask.id);
    verdicts.delete(reviewTask.id);
    // 裁决来源 2：交付摘要结尾的结构化 JSON。
    const parsed = stored === undefined ? parseVerdictOutput(reviewTask.output ?? '') : null;
    if (stored === undefined && parsed !== null && !parsed.ok) {
      return escalateToCopilot(
        target,
        `评审任务 ${reviewTask.id} 的裁决读不出：${parsed.reason}`,
        'unparseable'
      );
    }
    const verdict = stored
      ?? (parsed !== null && parsed.ok
        ? { ...parsed.input, reviewedAt: now(), reviewer: reviewTask.claim?.workerId ?? 'unknown-worker' }
        : undefined);
    if (verdict === undefined) {
      // 理论到不了（parsed 不 ok 已转副驾；parsed ok 必有 input）—— 防御性收敛。
      return escalateToCopilot(target, `评审任务 ${reviewTask.id} 没有给出裁决`, 'unparseable');
    }

    const summary = reviewVerdictSummary(verdict);
    const verdictStage = nextStageOnVerdict(verdict, target.pipeline?.attempts ?? 0);
    if (verdictStage.action === 'approve') {
      writeTarget(target.id, (current) => ({ ...current, pipeline: pipelineAfterReviewApproved(current.pipeline) }));
      // goal 爬山（SAC E15）：裁决应用即推进一轮（approve = 满分 ⇒ 收敛）。
      deps.goalRounds?.onVerdictApplied(target, verdict);
      logger(`[review] ${target.id} 评审通过（${verdict.reviewer}）→ review_passed`);
      return { action: 'approved', taskId: target.id };
    }
    if (verdictStage.action === 'needs_copilot') {
      return escalateToCopilot(target, summary, 'verdict');
    }

    // 返修：findings 并进 SPEC 附注（总体意见在前，每条发现一行），version + 1；
    // 任务重置 queued + 旧租约作废 + 工作区回收 —— 与 C07 门禁返修同一份落点。
    const addedNotes: string[] = [];
    if (verdict.note !== undefined && verdict.note.trim().length > 0) {
      addedNotes.push(clamp(`评审意见：${verdict.note}`, MAX_REVIEW_NOTE));
    }
    for (const finding of verdict.findings) addedNotes.push(reviewFindingNote(finding));
    const attempt = target.pipeline?.attempts ?? 1;
    const recycle = await recycleRetainedWorkspace(target);
    const { archived, entry: retained, problems: recycleProblems } = recycle;
    // 上一轮交付的去向进附注（R3-07 / R4-02：新 worker 要找得到上一轮做了什么）—— 与门禁侧同一句式。
    const roundOneHead = retained?.headCommit ?? retained?.baseCommit;
    if (archived && roundOneHead !== undefined && retained !== null) {
      addedNotes.push(
        clamp(
          `上一轮交付已保留：分支 ${retained.branch}（HEAD ${roundOneHead.slice(0, 12)}、目录 ${archived.directory}），下一轮在同一工作区路径从该提交接着改`,
          MAX_REVIEW_NOTE
        )
      );
    } else if (retained !== null) {
      addedNotes.push(clamp(`上一轮工作区未归档成功（见服务日志），下一轮认领可能失败`, MAX_REVIEW_NOTE));
    }
    const round = attempt + 1;
    writeTarget(target.id, (current) => {
      const spec = current.spec
        ? { ...current.spec, version: current.spec.version + 1, notes: [...(current.spec.notes ?? []), ...addedNotes] }
        : { text: current.prompt, version: 1, notes: addedNotes };
      return {
        ...current,
        spec,
        status: 'queued',
        startedAt: null,
        endedAt: null,
        ...(current.claim ? { claim: { ...current.claim, epoch: current.claim.epoch + 1, expiredAt: now() } } : {}),
        // workspace 合同改写（R4-02）：下一轮 prepare 用新分支名 + 上一轮 HEAD 当基点，
        // 在原路径重建 worktree ⇒ 新 worker 从上一轮的落点接着干（与门禁侧 :636-638 同一改写）。
        ...(archived && current.workspace && roundOneHead !== undefined
          ? { workspace: { ...current.workspace, baseRef: roundOneHead, branch: archived.branch } }
          : {}),
        pipeline: pipelineAfterGateRework(current.pipeline, summary),
      };
    });
    logger(
      `[review] ${target.id} 评审返修（第 ${round} 轮，${addedNotes.length} 条附注）`
        + (recycleProblems.length > 0 ? `；工作区回收有残留：${recycleProblems.join('；')}` : '')
    );
    // goal 爬山（SAC E15）：request_changes 的裁决同样应用（负分计负 —— 采纳与否状态机说了算）。
    deps.goalRounds?.onVerdictApplied(target, verdict);
    return { action: 'rework', taskId: target.id, round };
  };

  const consumeReviewFailed = async (reviewTask: CharacterTask): Promise<ReviewConsumeOutcome> => {
    const where = drivableTargetOf(reviewTask);
    if ('skip' in where) return where.skip;
    const { target } = where;
    const summary = clamp(
      `评审任务 ${reviewTask.id} 失败：${reviewTask.pipeline?.lastError ?? reviewTask.output ?? '原因未记录'}`,
      600
    );
    const pipeline = pipelineAfterGatesExhausted(target.pipeline, summary, { text: summary, askedAt: now() });
    writeTarget(target.id, (current) => ({ ...current, status: 'running', endedAt: null, pipeline }));
    // goal 爬山（SAC E15）：评审任务失败 = 这轮没有裁决 —— 照实推进（基座分）。
    deps.goalRounds?.onRoundWithoutVerdict(target);
    logger(`[review] ${target.id} 的评审任务失败，转副驾（needs_copilot）`);
    return { action: 'needs_copilot', taskId: target.id, why: 'review_failed' };
  };

  /**
   * 被评审任务 retained 工作区的回收（SAC FIX5 · R4-02）：归档走 C07 同一份 archiveReworkWorkspace，
   * attempt 与门禁侧同一口径（`target.pipeline?.attempts ?? 1`）。返回归档结果与登记条目 —— 返修落点
   * 据此改写任务的工作区合同（新分支 + 上一轮 HEAD），problems 如实上报（「回收有残留」日志由此可达）。
   */
  const recycleRetainedWorkspace = async (
    target: CharacterTask
  ): Promise<{
    readonly archived: { readonly directory: string; readonly branch: string } | null;
    readonly entry: TaskWorkspaceRegistryEntry | null;
    readonly problems: readonly string[];
  }> => {
    let entry: TaskWorkspaceRegistryEntry | null = null;
    try {
      entry = (await readTaskWorkspaceRegistry(deps.dataDir)).find(
        (item) => item.taskId === target.id && item.state === 'retained'
      ) ?? null;
    } catch (error) {
      logger(`[review] ${target.id} 工作区登记处读取失败，跳过回收（下一次认领可能撞目录）：${describe(error)}`);
      return { archived: null, entry: null, problems: [`工作区登记处读取失败：${describe(error)}`] };
    }
    if (!entry) return { archived: null, entry: null, problems: [] };
    // 归档（R3-07 语义：不销毁）。attempt 与门禁侧同口径：上一轮跑到第几次，归档目录就叫 -r 几。
    // 挪不动（git 太老 / 目录被占）只记问题：返修照常裁决，下一轮认领失败是可诊断的普通失败。
    const archived = await archiveReworkWorkspace(deps.dataDir, entry, target.pipeline?.attempts ?? 1, runGit, now, logger);
    if (!archived) {
      const problem = `工作区归档未成功（${entry.directory} 留在原位）`;
      logger(`[review] ${target.id} ${problem}，返修按策略继续`);
      return { archived: null, entry, problems: [problem] };
    }
    return { archived, entry, problems: [] };
  };

  // —— 总线订阅（评审任务完结 → 读回裁决）——评审任务的 completed / failed 都驱动被评审任务。
  // 先订阅再返回；退订口给进程收尾。消费是 fire-and-forget：失败只记日志，不回灌总线。
  const unsubscribe = onWorldEvent((event) => {
    if (event.type !== 'task.completed' && event.type !== 'task.failed') return;
    const reviewTask = event.task;
    if (reviewTask.labels?.kind !== REVIEW_TASK_KIND) return;
    const consume =
      event.type === 'task.completed' ? consumeReviewVerdict : consumeReviewFailed;
    void consume(reviewTask).catch((error: unknown) =>
      logger(`[review] 评审任务 ${reviewTask.id} 的裁决回读失败：${describe(error)}`)
    );
  });

  return {
    submitVerdict: (request) => {
      const task = findTask(request.taskId);
      const holder = adjudicatePullTaskHolder(task, {
        taskId: request.taskId,
        workerId: request.workerId,
        ...(request.claimEpoch !== undefined ? { claimEpoch: request.claimEpoch } : {}),
      });
      if (!holder.ok) {
        return {
          ok: false,
          code: holder.code,
          message: holder.message,
          ...(holder.reason !== undefined ? { reason: holder.reason } : {}),
          status: holder.status,
        };
      }
      if (task === null || task.labels?.kind !== REVIEW_TASK_KIND) {
        return {
          ok: false,
          code: 'not_review_task',
          status: task?.status ?? null,
          message: `任务 ${request.taskId} 不是评审任务（kind=review）：裁决只对评审任务提交`,
        };
      }
      const verdict: ReviewVerdict = {
        decision: request.decision,
        findings: request.findings,
        ...(request.note !== undefined ? { note: request.note } : {}),
        reviewedAt: now(),
        reviewer: request.workerId,
      };
      verdicts.delete(request.taskId);
      verdicts.set(request.taskId, verdict);
      while (verdicts.size > maxStored) {
        const oldest = verdicts.keys().next().value;
        if (oldest === undefined) break;
        verdicts.delete(oldest);
      }
      return { ok: true, verdict };
    },
    consumeReviewTaskCompleted: (reviewTask) => consumeReviewVerdict(reviewTask),
    consumeReviewTaskFailed: (reviewTask) => consumeReviewFailed(reviewTask),
    pendingVerdictCount: () => verdicts.size,
    stop: () => {
      unsubscribe();
    },
  };
}

/** 按码点截尾（提示进 logger / 提问正文的短摘录用）。 */
function clamp(text: string, budget: number): string {
  const points = Array.from(text);
  return points.length <= budget ? text : points.slice(0, budget).join('');
}
