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

import type { CharacterTask, TaskReviewOf } from '@stratix/task-engine';

import type { CapabilityRecord } from '../../core/capability';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import {
  buildReviewTaskPrompt,
  existingReviewTaskOf,
  implementerCluesOf,
  REVIEW_SKILL_LABEL,
  REVIEW_TASK_KIND,
} from '../../core/review';
import { isPullTask, type TaskManager } from '../../core/task';
import { PIPELINE_STAGE_GATES_PASSED } from '../../core/task/worker-result';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../core/types';

import { createDispatchPolicyService } from './dispatch-policy-service';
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
