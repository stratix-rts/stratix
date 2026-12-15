/**
 * 文件职责：**项目维度的聚合视图**（@since task_1797345040499_19 · project-register-r1）——
 *   把「按实例分组」的跨副本聚合读口，按**项目**重新分组。
 *
 * ============ 为什么需要这一层 ============
 *   既有聚合读口（`stratix_task_list` 的 `view=aggregate`）按**实例 id** 分组 ——
 *   而实例 id 是迁移期的内部兼容别名（`wsp_sandbox` / `wsp_xxxxxxxx`），
 *   对副驾来说「分不清是哪本项目」正是 owner 要消灭的那类歧义
 *   （完成标准⑤：给两个项目同时派活，副驾分辨不清的情况为零）。
 *   本模块把实例分组**按项目 id 归并**：一个项目 = 一个分组，
 *   组内列出它名下的实例别名（兼容期可能不止一个）与合并后的计数。
 *
 * ============ 口径 ============
 *   - 归并键 = `canonicalProjectId(instanceId)`（旧 wsp 前缀映射表见 project-data-paths.ts）；
 *   - 计数相加（同一项目的多个实例 ⇒ 计数之和，不是取其一）；
 *   - 任务摘要**按项目内去重**（同一 task id 在两个实例桶里各出现一次只算一条 ——
 *     口径不一致会让「在办 5 条」显示成 6 条，副驾会以为数错了）；
 *   - 摘要条数**有界**（每项目至多 `MAX_TASKS_PER_PROJECT` 条，多的按 createdAt 升序截断）——
 *     回执体积有界是硬约束（性能纪律）。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import { canonicalProjectId } from './project-data-paths';

/** 单个任务摘要（聚合视图用；与既有聚合读口同形状）。 */
export interface ProjectAggregateTaskSummary {
  readonly taskId: string;
  readonly characterId: string;
  readonly status: string;
  readonly missionId: string | null;
  readonly title: string | null;
  /** 建行时刻（epoch ms；读不到 = null）。 */
  readonly createdAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

/** 单个实例桶（聚合视图的输入形状，与 task-result.ts 的条目同构）。 */
export interface InstanceAggregateEntryLike {
  readonly instanceId: string;
  readonly title: string | null;
  readonly inFlight: number;
  readonly ready: number;
  readonly terminal: number;
  readonly tasks: readonly ProjectAggregateTaskSummary[];
}

/** 单个项目分组。 */
export interface ProjectAggregateEntry {
  /** 规范项目 id。 */
  readonly projectId: string;
  /** 该项目名下的实例别名（迁移期兼容层；新项目 = 一个实例 id = 项目 id）。 */
  readonly instanceIds: readonly string[];
  /** 在办（running / awaiting_approval）。 */
  readonly inFlight: number;
  /** 就绪（queued）。 */
  readonly ready: number;
  /** 终态（completed / failed / cancelled）。 */
  readonly terminal: number;
  /** 该项目的在办 / 就绪任务摘要（有界）。 */
  readonly tasks: readonly ProjectAggregateTaskSummary[];
}

/** 每个项目分组最多回几条任务摘要（回执体积有界）。 */
export const MAX_TASKS_PER_PROJECT = 5;

/**
 * 按项目归并实例分组。
 *
 * @param entries 按实例分组的聚合条目。
 * @returns 按项目 id 升序排列的项目分组。
 */
export function aggregateByProject(
  entries: readonly InstanceAggregateEntryLike[],
): readonly ProjectAggregateEntry[] {
  const grouped = new Map<string, {
    instanceIds: string[];
    inFlight: number;
    ready: number;
    terminal: number;
    tasks: Map<string, ProjectAggregateTaskSummary>;
  }>();

  for (const entry of entries) {
    const projectId = canonicalProjectId(entry.instanceId);
    let bucket = grouped.get(projectId);
    if (!bucket) {
      bucket = { instanceIds: [], inFlight: 0, ready: 0, terminal: 0, tasks: new Map() };
      grouped.set(projectId, bucket);
    }
    bucket.instanceIds.push(entry.instanceId);
    bucket.inFlight += entry.inFlight;
    bucket.ready += entry.ready;
    bucket.terminal += entry.terminal;
    for (const task of entry.tasks) {
      if (!bucket.tasks.has(task.taskId)) bucket.tasks.set(task.taskId, task);
    }
  }

  return [...grouped.entries()]
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([projectId, bucket]) => {
      const tasks = [...bucket.tasks.values()].sort((left, right) => {
        // createdAt 可空（读不到 = null）：null 排在最后（不是「最早」）。
        const a = left.createdAt ?? Number.MAX_SAFE_INTEGER;
        const b = right.createdAt ?? Number.MAX_SAFE_INTEGER;
        return a < b ? -1 : a > b ? 1 : 0;
      });
      return {
        projectId,
        instanceIds: [...bucket.instanceIds].sort(),
        inFlight: bucket.inFlight,
        ready: bucket.ready,
        terminal: bucket.terminal,
        tasks: tasks.slice(0, MAX_TASKS_PER_PROJECT),
      };
    });
}
