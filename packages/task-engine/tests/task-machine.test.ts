import {
  MAX_TASK_PLAN_LEN,
  MAX_TASK_SUMMARY_LEN,
  applyTaskAction,
  capTaskPlan,
  createQueuedTask,
  dropSettledTasks,
  isActiveTaskStatus,
  isTerminalTaskStatus,
  summarizeTaskOutput,
  type CharacterTask,
  type TaskAction,
  type TaskStatus,
} from '@stratix/task-engine';

function taskAt(status: TaskStatus, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'character_1',
    prompt: 'implement',
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    ...patch,
  };
}

describe('task machine', () => {
  it('creates the legacy queued shape and preserves optional dispatch fields', () => {
    expect(createQueuedTask({ id: 't', characterId: 'c', prompt: 'p', createdAt: 1 })).toEqual({
      id: 't', characterId: 'c', prompt: 'p', status: 'queued', createdAt: 1,
      startedAt: null, endedAt: null, output: '',
    });
    expect(createQueuedTask({
      id: 't', characterId: 'c', prompt: 'p', createdAt: 1,
      missionId: 'm', instanceId: 'wsp_a', timeoutMs: 10, driver: 'test',
    })).toMatchObject({ missionId: 'm', instanceId: 'wsp_a', timeoutMs: 10, driver: 'test' });
  });

  it('runs queued -> running -> completed and summarizes output', () => {
    const started = applyTaskAction(taskAt('queued'), { type: 'start', at: 2 });
    expect(started.next).toMatchObject({ status: 'running', startedAt: 2 });
    const completed = applyTaskAction(started.next, { type: 'complete', at: 3, output: ' done ' });
    expect(completed.next).toMatchObject({ status: 'completed', endedAt: 3, output: 'done' });
  });

  it('rejects illegal start and complete transitions without changing the reference', () => {
    for (const [current, action] of [
      [taskAt('running'), { type: 'start', at: 2 } as TaskAction],
      [taskAt('queued'), { type: 'complete', at: 2, output: 'x' } as TaskAction],
    ] as const) {
      expect(applyTaskAction(current, action)).toEqual({
        next: current, changed: false, error: 'illegal-transition',
      });
    }
  });

  it('allows fail from queued, running and awaiting approval, with a non-empty fallback', () => {
    for (const status of ['queued', 'running', 'awaiting_approval'] as const) {
      expect(applyTaskAction(taskAt(status), { type: 'fail', at: 2, reason: '' }).next)
        .toMatchObject({ status: 'failed', output: '任务失败（未提供原因）' });
    }
  });

  it('only cancels queued work and never active work', () => {
    expect(applyTaskAction(taskAt('queued'), { type: 'cancel', at: 2 }).next)
      .toMatchObject({ status: 'cancelled', output: '任务在排队时被取消' });
    for (const status of ['running', 'awaiting_approval'] as const) {
      expect(applyTaskAction(taskAt(status), { type: 'cancel', at: 2 }).changed).toBe(false);
    }
  });

  it('supports the existing approval loop and rejection archive', () => {
    const awaiting = applyTaskAction(taskAt('running'), {
      type: 'requestApproval', at: 2, plan: 'plan',
    }).next;
    expect(awaiting).toMatchObject({ status: 'awaiting_approval', plan: 'plan', endedAt: null });
    const approved = applyTaskAction(awaiting, { type: 'approve', at: 3 });
    expect(approved.next).toMatchObject({ status: 'running', plan: 'plan' });
    const rejected = applyTaskAction(awaiting, { type: 'reject', at: 4 });
    expect(rejected.next).toMatchObject({ status: 'failed', output: '计划被驳回', plan: 'plan' });
  });

  it('rejects every action on all terminal states', () => {
    const actions: readonly TaskAction[] = [
      { type: 'start', at: 2 }, { type: 'complete', at: 2, output: 'x' },
      { type: 'fail', at: 2, reason: 'x' }, { type: 'cancel', at: 2 },
      { type: 'requestApproval', at: 2, plan: 'x' }, { type: 'approve', at: 2 },
      { type: 'reject', at: 2 },
    ];
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const current = taskAt(status);
      for (const action of actions) {
        expect(applyTaskAction(current, action).next).toBe(current);
        expect(applyTaskAction(current, action).error).toBe('illegal-transition');
      }
      expect(isTerminalTaskStatus(status)).toBe(true);
      expect(isActiveTaskStatus(status)).toBe(false);
    }
  });

  it('keeps summary and plan caps unchanged', () => {
    expect(summarizeTaskOutput('  ')).toBe('（任务完成，无文本输出）');
    expect(summarizeTaskOutput('x'.repeat(MAX_TASK_SUMMARY_LEN + 1)))
      .toBe(`${'x'.repeat(MAX_TASK_SUMMARY_LEN)}…`);
    expect(capTaskPlan('x'.repeat(MAX_TASK_PLAN_LEN + 1)))
      .toBe(`${'x'.repeat(MAX_TASK_PLAN_LEN)}…`);
  });

  it('drops only settled history when making room', () => {
    const tasks = [taskAt('completed', { id: 'a' }), taskAt('running', { id: 'b' }),
      taskAt('cancelled', { id: 'c' }), taskAt('queued', { id: 'd' })];
    expect(dropSettledTasks(tasks, 2).map((task) => task.id)).toEqual(['b', 'd']);
    expect(dropSettledTasks(tasks.slice(1, 2).concat(tasks[3]), 1)).toHaveLength(2);
  });
});
