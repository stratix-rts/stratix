/**
 * 测试：**项目维度的聚合读口**（@since task_1797345040499_19 · project-register-r1）。
 *
 * 覆盖：实例分组按项目归并（旧 wsp 别名归到项目）、计数相加、任务按项目内去重、
 *  摘要条数有界、排序稳定。
 */

import {
  MAX_TASKS_PER_PROJECT,
  aggregateByProject,
  type InstanceAggregateEntryLike,
  type ProjectAggregateTaskSummary,
} from '../project-aggregate';

function task(
  taskId: string,
  overrides: Partial<ProjectAggregateTaskSummary> = {},
): ProjectAggregateTaskSummary {
  return {
    taskId,
    characterId: 'worker',
    status: 'running',
    missionId: null,
    title: null,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    ...overrides,
  };
}

function entry(
  instanceId: string,
  overrides: Partial<InstanceAggregateEntryLike> = {},
): InstanceAggregateEntryLike {
  return {
    instanceId,
    title: null,
    inFlight: 0,
    ready: 0,
    terminal: 0,
    tasks: [],
    ...overrides,
  };
}

describe('项目维度聚合', () => {
  it('按规范项目 id 归并（旧实例别名并进同名项目）', () => {
    const grouped = aggregateByProject([
      entry('wsp_sandbox', { inFlight: 1 }),
      entry('lra', { inFlight: 2 }),
    ]);
    expect(grouped.map((item) => item.projectId)).toEqual(['lra', 'stratix']);
    expect(grouped.find((item) => item.projectId === 'stratix')?.inFlight).toBe(1);
    expect(grouped.find((item) => item.projectId === 'lra')?.inFlight).toBe(2);
  });

  it('同一项目的多个实例别名 ⇒ 计数相加，实例别名都列出来', () => {
    const grouped = aggregateByProject([
      entry('wsp_sandbox', { inFlight: 1, ready: 2, terminal: 3 }),
      entry('wsp_9f3a2b', { inFlight: 4, ready: 5, terminal: 6 }),
    ]);
    expect(grouped).toHaveLength(1);
    const only = grouped[0];
    expect(only.projectId).toBe('stratix');
    expect(only.instanceIds).toEqual(['wsp_9f3a2b', 'wsp_sandbox']);
    expect(only.inFlight).toBe(5);
    expect(only.ready).toBe(7);
    expect(only.terminal).toBe(9);
  });

  it('同一任务 id 在两个实例桶里各出现一次 ⇒ 只算一条（不重复计数）', () => {
    const grouped = aggregateByProject([
      entry('wsp_sandbox', { tasks: [task('t-1')] }),
      entry('wsp_9f3a2b', { tasks: [task('t-1'), task('t-2')] }),
    ]);
    expect(grouped[0].tasks.map((item) => item.taskId)).toEqual(['t-1', 't-2']);
  });

  it('摘要条数有界（每项目至多 MAX_TASKS_PER_PROJECT 条）', () => {
    const tasks = Array.from({ length: MAX_TASKS_PER_PROJECT + 7 }, (_, index) =>
      task(`t-${index}`, { createdAt: index }),
    );
    const grouped = aggregateByProject([entry('lra', { tasks })]);
    expect(grouped[0].tasks).toHaveLength(MAX_TASKS_PER_PROJECT);
    // 按 createdAt 升序取最早的那几条。
    expect(grouped[0].tasks.map((item) => item.taskId)).toEqual(
      tasks.slice(0, MAX_TASKS_PER_PROJECT).map((item) => item.taskId),
    );
  });

  it('createdAt 读不到（null）的摘要排在最后', () => {
    const grouped = aggregateByProject([
      entry('lra', { tasks: [task('t-null', { createdAt: null }), task('t-1', { createdAt: 5 })] }),
    ]);
    expect(grouped[0].tasks.map((item) => item.taskId)).toEqual(['t-1', 't-null']);
  });

  it('空输入 ⇒ 空分组（不编造项目）', () => {
    expect(aggregateByProject([])).toEqual([]);
  });

  it('项目 id 升序稳定排列', () => {
    const grouped = aggregateByProject([entry('zeta'), entry('alpha'), entry('mid')]);
    expect(grouped.map((item) => item.projectId)).toEqual(['alpha', 'mid', 'zeta']);
  });
});
