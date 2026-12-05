import {
  MAX_TASK_PLAN_LEN,
  MAX_TASK_SUMMARY_LEN,
  type CharacterTask,
  type ProjectInstanceId,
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
  | { type: 'complete'; at: number; output: string }
  | { type: 'fail'; at: number; reason: string }
  | { type: 'cancel'; at: number }
  | { type: 'requestApproval'; at: number; plan: string }
  | { type: 'approve'; at: number }
  | { type: 'reject'; at: number };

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
}): CharacterTask {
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
      return move(current, 'running');
    }
    case 'reject': {
      if (current.status !== 'awaiting_approval') return reject(current);
      return move(current, 'failed', { endedAt: action.at, output: '计划被驳回' });
    }
    case 'cancel': {
      if (current.status !== 'queued') return reject(current);
      return move(current, 'cancelled', {
        endedAt: action.at,
        output: '任务在排队时被取消',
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
