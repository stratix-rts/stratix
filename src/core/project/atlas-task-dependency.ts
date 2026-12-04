/**
 * Atlas 有序任务段的唯一依赖判定与结构化交接格式（task_181）。
 *
 * 普通多段派单与 task_176 三段式联调共用 completed/wait/blocked 语义；
 * 交接只包含前段任务的 bounded summary 与定位字段，不包含提示词、persona、会话或项目快照。
 */

import type { CharacterTask, ProjectInstanceId, TaskStatus } from '../types';

export type AtlasTaskDependencyDecision =
  | { readonly kind: 'ready'; readonly task: CharacterTask }
  | { readonly kind: 'wait'; readonly status: TaskStatus | 'missing'; readonly summary: string }
  | { readonly kind: 'blocked'; readonly status: 'failed' | 'cancelled'; readonly summary: string };

export interface AtlasTaskDependencyHandoff {
  readonly sourceTaskId: string;
  readonly sourceInstanceId: ProjectInstanceId;
  readonly sourceStatus: 'completed';
  /** CharacterTask.output 已经是 core 限长的结果摘要，不是执行全文。 */
  readonly summary: string;
}

export function evaluateAtlasTaskDependency(
  task: CharacterTask | null | undefined,
): AtlasTaskDependencyDecision {
  if (!task) {
    return { kind: 'wait', status: 'missing', summary: '前序任务状态暂不可读，继续等待' };
  }
  if (task.status === 'completed') return { kind: 'ready', task };
  if (task.status === 'failed' || task.status === 'cancelled') {
    const label = task.status === 'failed' ? '失败' : '已取消';
    return {
      kind: 'blocked',
      status: task.status,
      summary: `前序任务 ${task.id} ${label}，后续段阻断且不派单`,
    };
  }
  return {
    kind: 'wait',
    status: task.status,
    summary: `等待前序任务 ${task.id} 到 completed；当前=${task.status}`,
  };
}

export function atlasTaskDependencyHandoff(
  task: CharacterTask,
  sourceInstanceId: ProjectInstanceId,
): AtlasTaskDependencyHandoff {
  if (task.status !== 'completed') {
    throw new Error(`只有 completed 前序任务可以交接，实际=${task.status}`);
  }
  return {
    sourceTaskId: task.id,
    sourceInstanceId,
    sourceStatus: 'completed',
    summary: task.output,
  };
}

/** 结构化 JSON 是唯一的跨段结果载荷；本段工作指令保持在信封之外。 */
export function renderAtlasTaskDependencyPrompt(
  handoff: AtlasTaskDependencyHandoff,
  prompt: string,
): string {
  return [
    '[ATLAS_DEPENDENCY_HANDOFF]',
    JSON.stringify({
      source_task_id: handoff.sourceTaskId,
      source_instance_id: handoff.sourceInstanceId,
      source_status: handoff.sourceStatus,
      summary: handoff.summary,
    }),
    '[/ATLAS_DEPENDENCY_HANDOFF]',
    '',
    prompt.trim(),
  ].join('\n');
}
