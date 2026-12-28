import {
  MAX_TASK_PLAN_LEN,
  MAX_TASK_REOPEN_HISTORY,
  MAX_TASK_SUMMARY_LEN,
  PRIOR_ROUND_GATE_KEYS,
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

/**
 * 重开（S3 T1 · task_1798458602204_9 · 设计 §2.1 注记选项 C）：状态机的第二道受控终态开口。
 * 口径：只认 failed / cancelled → queued 原位复活；completed 唯一不可逆；原终态记录进 reopenHistory
 * （只追加、封顶）；任务本体回到全新 queued 的生命周期字段；claim / pipeline 原样保留（epoch 接着数）。
 */
describe('task machine · reopen（S3 T1 受控终态开口）', () => {
  const reopen = { type: 'reopen' as const, at: 50, reason: '通道 429 已恢复', by: 'external:zhaoye' };

  it('failed → queued：原终态记录进 reopenHistory，生命周期字段回到全新 queued', () => {
    const failed = taskAt('failed', { startedAt: 10, endedAt: 20, output: '通道 429：额度耗尽' });
    const step = applyTaskAction(failed, reopen);
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    expect(step.next).toEqual({
      id: 'task_1',
      characterId: 'character_1',
      prompt: 'implement',
      status: 'queued',
      createdAt: 1,
      startedAt: null,
      endedAt: null,
      output: '',
      reopenedAt: 50,
      reopenCount: 1,
      reopenReason: '通道 429 已恢复',
      reopenHistory: [{
        fromStatus: 'failed', endedAt: 20, output: '通道 429：额度耗尽', reopenedAt: 50, reason: '通道 429 已恢复', by: 'external:zhaoye',
      }],
    });
  });

  it('cancelled → queued 也可 reopen（含在办撤单）；取消时刻不随任务跨轮，但进链可查', () => {
    const cancelled = applyTaskAction(
      taskAt('running', { startedAt: 10 }),
      { type: 'cancel', at: 20, inFlight: true, reason: '父会话不要了' },
    ).next;
    expect(cancelled.status).toBe('cancelled');
    const step = applyTaskAction(cancelled, reopen);
    expect(step.changed).toBe(true);
    expect(step.next.status).toBe('queued');
    expect(step.next).not.toHaveProperty('cancelledAt');
    expect(step.next.reopenHistory?.[0]).toMatchObject({ fromStatus: 'cancelled', endedAt: 20 });
    expect(step.next.reopenHistory?.[0]?.output).toContain('父会话不要了');
  });

  it('completed 唯一不可逆：reopen 与其它动作一样被拒，引用不变', () => {
    const done = taskAt('completed', { endedAt: 20, output: 'ok' });
    const step = applyTaskAction(done, reopen);
    expect(step.next).toBe(done);
    expect(step.changed).toBe(false);
    expect(step.error).toBe('illegal-transition');
  });

  it('其余相位（queued / running / awaiting_approval）不是终态，reopen 照拒', () => {
    for (const status of ['queued', 'running', 'awaiting_approval'] as const) {
      const current = taskAt(status);
      const step = applyTaskAction(current, reopen);
      expect(step.next).toBe(current);
      expect(step.error).toBe('illegal-transition');
    }
  });

  it('上一轮的审批门痕迹剥掉（不留 undefined 键）：stale rejectedAt 不会解锁下一轮的 resubmit', () => {
    const rejected = applyTaskAction(
      applyTaskAction(taskAt('running'), { type: 'requestApproval', at: 5, plan: 'plan-v1' }).next,
      { type: 'reject', at: 6 },
    ).next;
    expect(rejected).toMatchObject({ status: 'awaiting_approval', plan: 'plan-v1', rejectedAt: 6 });
    const failed = applyTaskAction(rejected, { type: 'fail', at: 7, reason: 'x' }).next;
    const reopened = applyTaskAction(failed, reopen).next;
    // 解构清单与导出表逐字同源（表漂移 = 这条红）。
    expect(PRIOR_ROUND_GATE_KEYS).toEqual([
      'approvedAt', 'rejectedAt', 'rejectedBy', 'resubmissionCount', 'plan', 'cancelledAt',
    ]);
    for (const key of PRIOR_ROUND_GATE_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(reopened, key)).toBe(false);
    }
    // 复活后重走到挂起相位：没有本轮回购的 reject，resubmit 必须照旧被拒。
    const hungAgain = applyTaskAction(
      applyTaskAction(reopened, { type: 'start', at: 60 }).next,
      { type: 'requestApproval', at: 61, plan: 'plan-v2' },
    ).next;
    expect(applyTaskAction(hungAgain, { type: 'resubmit', at: 62, plan: 'plan-v3' }).error).toBe('illegal-transition');
  });

  it('从未重开的任务键集逐字不变（老数据按缺省，不炸）', () => {
    expect(Object.keys(taskAt('failed'))).toEqual([
      'id', 'characterId', 'prompt', 'status', 'createdAt', 'startedAt', 'endedAt', 'output',
    ]);
    expect(taskAt('queued').reopenedAt).toBeUndefined();
    expect(taskAt('queued').reopenCount).toBeUndefined();
    expect(taskAt('queued').reopenReason).toBeUndefined();
    expect(taskAt('queued').reopenHistory).toBeUndefined();
  });

  it('多次重开：计数累加、链只追加并封顶 MAX_TASK_REOPEN_HISTORY（最旧的环被挤出）', () => {
    let task = taskAt('failed', { output: 'round-0' });
    for (let round = 1; round <= MAX_TASK_REOPEN_HISTORY + 2; round += 1) {
      task = applyTaskAction(task, { ...reopen, at: 50 + round, reason: `round-${round}` }).next;
      // 下一轮：重新跑死，再重开。
      task = applyTaskAction(task, { type: 'start', at: 100 + round }).next;
      task = applyTaskAction(task, { type: 'fail', at: 200 + round, reason: `died-${round}` }).next;
    }
    const step = applyTaskAction(task, { ...reopen, at: 999, reason: 'final' }).next;
    expect(step.reopenCount).toBe(MAX_TASK_REOPEN_HISTORY + 3);
    expect(step.reopenHistory).toHaveLength(MAX_TASK_REOPEN_HISTORY);
    // 链尾是最近一环（复活前那一轮的收尾文本），链头是第 4 轮（前 3 环被挤出）。
    const history = step.reopenHistory ?? [];
    expect(history[history.length - 1]?.output).toBe(`died-${MAX_TASK_REOPEN_HISTORY + 2}`);
    expect(history[history.length - 1]?.reason).toBe('final');
    expect(history[0]?.reason).toBe('round-4');
  });

  it('链环里的收尾文本按摘要上限截断（每环有界，任务本体不会无限增长）', () => {
    const long = 'x'.repeat(MAX_TASK_SUMMARY_LEN + 500);
    const step = applyTaskAction(taskAt('failed', { output: long }), reopen).next;
    const record = step.reopenHistory?.[0];
    expect(record?.output).toBe(`${'x'.repeat(MAX_TASK_SUMMARY_LEN)}…`);
    expect(step.output).toBe('');
  });

  it('claim / pipeline 原样保留：复活后再认领，epoch 与 attempts 接着上一轮往上数（ fencing 不断档）', () => {
    const claimed = applyTaskAction(queuedPull(), { type: 'claim', at: 10, workerId: 'w1', leaseMs: 1000 }).next;
    const failed = applyTaskAction(claimed, { type: 'fail', at: 20, reason: 'died' }).next;
    const reopened = applyTaskAction(failed, reopen).next;
    expect(reopened.claim).toBe(failed.claim);
    expect(reopened.pipeline).toBe(failed.pipeline);
    const reclaimed = applyTaskAction(reopened, { type: 'claim', at: 60, workerId: 'w2', leaseMs: 1000 }).next;
    expect(reclaimed.claim).toMatchObject({ workerId: 'w2', epoch: 2, claimedAt: 60, leaseUntil: 1060 });
    expect(reclaimed.pipeline).toMatchObject({ stage: 'implementing', attempts: 2 });
  });

  /** 拉取式任务的最小形态（claim 只认 queued，与 pull 判据无关；这里只为带上 pipeline 起点）。 */
  function queuedPull(): CharacterTask {
    return taskAt('queued', { pipeline: { stage: 'queued', attempts: 0 } });
  }
});
