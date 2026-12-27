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
} from '@stratix-rts/task-engine';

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

  it('supports approval, rejection and resubmission without a terminal rejection state', () => {
    const awaiting = applyTaskAction(taskAt('running'), {
      type: 'requestApproval', at: 2, plan: 'plan',
    }).next;
    expect(awaiting).toMatchObject({ status: 'awaiting_approval', plan: 'plan', endedAt: null });
    const approved = applyTaskAction(awaiting, { type: 'approve', at: 3 });
    expect(approved.next).toMatchObject({ status: 'running', plan: 'plan' });
    const rejected = applyTaskAction(awaiting, { type: 'reject', at: 4 });
    expect(rejected.next).toMatchObject({
      status: 'awaiting_approval', rejectedAt: 4, output: '', plan: 'plan',
    });
    const resubmitted = applyTaskAction(rejected.next, { type: 'resubmit', at: 5, plan: 'plan-v2' });
    expect(resubmitted.next).toMatchObject({
      status: 'awaiting_approval', plan: 'plan-v2', rejectedAt: 4, resubmissionCount: 1,
    });
  });

  it('rejects every action on all terminal states', () => {
    const actions: readonly TaskAction[] = [
      { type: 'start', at: 2 }, { type: 'complete', at: 2, output: 'x' },
      { type: 'fail', at: 2, reason: 'x' }, { type: 'cancel', at: 2 },
      { type: 'requestApproval', at: 2, plan: 'x' }, { type: 'approve', at: 2 },
      { type: 'reject', at: 2 }, { type: 'resubmit', at: 2, plan: 'x' },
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

/**
 * 拉取式认领（SAC A1）：claim / renewLease / expireLease 三个动作与 pull 任务字段。
 * 口径：认领只认 queued；epoch 每次认领与每次过期都递增；过期只标过期、相位不变。
 */
describe('task machine · pull claim (SAC A1)', () => {
  const queued = taskAt('queued', { source: 'pull' });

  it('createQueuedTask carries the pull fields only when given (legacy shape stays byte-identical)', () => {
    expect(createQueuedTask({ id: 't', characterId: 'c', prompt: 'p', createdAt: 1 })).not.toHaveProperty('source');
    expect(createQueuedTask({
      id: 't', characterId: 'c', prompt: 'p', createdAt: 1,
      source: 'pull',
      spec: { text: 'p', version: 1 },
      labels: { kind: 'tests', requires: ['lang:ts'] },
      family: 'code', difficulty: 'medium', needs: ['vision'], risk: 'low',
      priority: 'P0', poolHint: ['local'],
      pipeline: { stage: 'queued', attempts: 0 },
    })).toMatchObject({
      source: 'pull',
      spec: { text: 'p', version: 1 },
      labels: { kind: 'tests', requires: ['lang:ts'] },
      family: 'code', difficulty: 'medium', needs: ['vision'], risk: 'low',
      priority: 'P0', poolHint: ['local'],
      pipeline: { stage: 'queued', attempts: 0 },
    });
  });

  it('claim: queued → running, writes claim + pipeline + characterId in one transition', () => {
    const step = applyTaskAction(queued, {
      type: 'claim', at: 100, workerId: 'w1', characterId: 'ch-worker', leaseMs: 1000, wakeTicketId: 'wake_1',
    });
    expect(step.changed).toBe(true);
    expect(step.next).toMatchObject({
      status: 'running',
      startedAt: 100,
      characterId: 'ch-worker',
      claim: {
        workerId: 'w1', characterId: 'ch-worker', epoch: 1,
        claimedAt: 100, leaseUntil: 1100, wakeTicketId: 'wake_1',
      },
      pipeline: { stage: 'implementing', attempts: 1 },
    });
  });

  it('claim without characterId keeps the placeholder characterId and omits claim.characterId', () => {
    const step = applyTaskAction(queued, { type: 'claim', at: 100, workerId: 'w1', leaseMs: 1000 });
    expect(step.next.characterId).toBe('character_1');
    expect(step.next.claim).toEqual({ workerId: 'w1', epoch: 1, claimedAt: 100, leaseUntil: 1100 });
  });

  it('claim is rejected unless queued (running / awaiting are someone else\'s)', () => {
    for (const status of ['running', 'awaiting_approval'] as const) {
      const current = taskAt(status);
      const step = applyTaskAction(current, { type: 'claim', at: 1, workerId: 'w1', leaseMs: 10 });
      expect(step.changed).toBe(false);
      expect(step.error).toBe('illegal-transition');
      expect(step.next).toBe(current);
    }
  });

  it('renewLease extends leaseUntil and keeps everything else', () => {
    const claimed = applyTaskAction(queued, { type: 'claim', at: 100, workerId: 'w1', leaseMs: 1000 }).next;
    const renewed = applyTaskAction(claimed, { type: 'renewLease', at: 900, leaseMs: 1000 });
    expect(renewed.changed).toBe(true);
    expect(renewed.next.claim).toEqual({ workerId: 'w1', epoch: 1, claimedAt: 100, leaseUntil: 1900 });
    expect(renewed.next.status).toBe('running');
    expect(renewed.next.pipeline).toEqual({ stage: 'implementing', attempts: 1 });
  });

  it('renewLease is rejected without a claim and after expiry', () => {
    const runningNoClaim = taskAt('running');
    expect(applyTaskAction(runningNoClaim, { type: 'renewLease', at: 1, leaseMs: 10 }).changed).toBe(false);
    const claimed = applyTaskAction(queued, { type: 'claim', at: 100, workerId: 'w1', leaseMs: 1000 }).next;
    const expired = applyTaskAction(claimed, { type: 'expireLease', at: 1100 }).next;
    expect(applyTaskAction(expired, { type: 'renewLease', at: 1200, leaseMs: 1000 }).changed).toBe(false);
  });

  it('expireLease: phase stays running, marks expiredAt and bumps epoch; not before the deadline', () => {
    const claimed = applyTaskAction(queued, { type: 'claim', at: 100, workerId: 'w1', leaseMs: 1000 }).next;
    expect(applyTaskAction(claimed, { type: 'expireLease', at: 1100 - 1 }).changed).toBe(false);
    const step = applyTaskAction(claimed, { type: 'expireLease', at: 1100 });
    expect(step.changed).toBe(true);
    expect(step.next.status).toBe('running');
    expect(step.next.claim).toEqual({
      workerId: 'w1', epoch: 2, claimedAt: 100, leaseUntil: 1100, expiredAt: 1100,
    });
    expect(step.next.pipeline).toMatchObject({ stage: 'lease_expired', attempts: 1 });
    // 幂等：已标过期的不再迁一次。
    expect(applyTaskAction(step.next, { type: 'expireLease', at: 5000 }).changed).toBe(false);
  });

  it('re-claim after an expired round keeps counting epoch and attempts upward', () => {
    const first = applyTaskAction(queued, { type: 'claim', at: 100, workerId: 'w1', leaseMs: 1000 }).next;
    const expired = applyTaskAction(first, { type: 'expireLease', at: 1100 }).next;
    const requeued = { ...expired, status: 'queued' as const, startedAt: null };
    const second = applyTaskAction(requeued, { type: 'claim', at: 2000, workerId: 'w2', leaseMs: 1000 }).next;
    expect(second.claim).toEqual({ workerId: 'w2', epoch: 3, claimedAt: 2000, leaseUntil: 3000 });
    expect(second.pipeline).toEqual({ stage: 'implementing', attempts: 2 });
  });
});
