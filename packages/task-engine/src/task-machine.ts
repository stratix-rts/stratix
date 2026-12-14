import { normalizeDependsOn } from './mission-machine';
import {
  MAX_TASK_PLAN_LEN,
  MAX_TASK_SUMMARY_LEN,
  type CharacterTask,
  type MissionPriority,
  type ProjectInstanceId,
  type TaskArtifacts,
  type TaskDifficulty,
  type TaskFamily,
  type TaskLabels,
  type TaskPipeline,
  type TaskReviewOf,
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
  | { type: 'cancel'; at: number }
  | { type: 'requestApproval'; at: number; plan: string }
  | { type: 'approve'; at: number }
  | { type: 'reject'; at: number }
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
  | { type: 'expireLease'; at: number };

const TERMINAL_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'];

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function isActiveTaskStatus(status: TaskStatus): boolean {
  return !isTerminalTaskStatus(status);
}

function reject(current: CharacterTask): TaskTransition {
  return { next: current, changed: false, error: 'illegal-transition' };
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
  if (isTerminalTaskStatus(current.status)) return reject(current);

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
      return move(current, 'awaiting_approval', { rejectedAt: action.at });
    }
    case 'resubmit': {
      if (current.status !== 'awaiting_approval' || current.rejectedAt == null) return reject(current);
      return move(current, 'awaiting_approval', {
        plan: capTaskPlan(action.plan),
        resubmissionCount: (current.resubmissionCount ?? 0) + 1,
      });
    }
    case 'cancel': {
      if (current.status !== 'queued') return reject(current);
      return move(current, 'cancelled', {
        endedAt: action.at,
        // 取消时刻（task-214 契约增补②）：与 failed 的 endedAt 分开 —— 「什么时候取消的」
        // 与「什么时候收尾的」是两个问题（取消只发生在排队期）。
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
