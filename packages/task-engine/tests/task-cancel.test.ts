/**
 * 文件职责：**父会话撤单与编组解耦**的判据钉子（@since task_1798237110467_6 ·
 *   mission_1798089710171_23 SPEC「task_cancel 与编组解耦：父会话撤单落 cancelled 不连坐」）。
 *
 * 钉四件事（SPEC 验收判据，逐条对应下面的 describe）：
 *   ① 运行中撤单 → 任务终态 cancelled ⇒ **无连坐**（编组保持 running）；
 *   ② 排队撤单口径**原样**（既有 core `task.cancel` 命令逐字不变）；
 *   ③ worker 真失败的连坐语义**不回归**（仍 abort ⇒ 编组 cancelled 墓碑）；
 *   ④ 撤单后编组保持 running ⇒ 可**原地重派**（终态挂载闸不挡）。
 *
 * 实证背景（2026-12-24 13:17，task_1798088667236_1 → mission_1798087352066_16）：
 *   父会话撤一条在跑任务 ⇒ 进程被杀 ⇒ 死亡按既有失败分类落 failed（前缀「已中断：」）
 *   ⇒ 编组机读成 worker 失败 ⇒ 连坐 cancelled ⇒ 带 missionId 重派被 mission_terminal 拒。
 *
 * 禁止事项：
 *   1. 不构造 src/** 的运行时（app / gateway 的接线面不在本包）—— 本包只钉**域内判据**：
 *      相位转移 / 分类码 / 编组处置 / 检查点正文 / 终态挂载闸；
 *   2. 不断言时间戳进正文（检查点本体的 `{at, note}` 由 core 盖章）。
 */

import {
  MAX_TASK_SUMMARY_LEN,
  PARENT_CANCEL_REASON_PREFIX,
  PARENT_CANCEL_TASK_OUTPUT_PREFIX,
  appendMissionCheckpoint,
  applyMissionAction,
  applyTaskAction,
  cancelOriginOfReason,
  createMission,
  isParentSessionCancel,
  isParentSessionCancelReason,
  missionDispositionForTaskFailure,
  missionParentCancelNote,
  missionTerminalMountRejection,
  parentCancelTaskOutput,
  taskCancelSettlementOf,
  taskFailureCode,
  type CharacterTask,
  type MissionView,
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

/** 一条**已确认开工**（running）的编组任务 —— 父会话撤单后它必须原样保持 running。 */
function runningMission(): MissionView {
  const created = createMission({
    id: 'mission_1',
    title: '编组任务',
    unitIds: ['unit_1'],
    createdAt: 1,
  });
  const confirmed = applyMissionAction(created, { type: 'decide', decision: 'accept' });
  expect(confirmed.changed).toBe(true);
  const running = applyMissionAction(confirmed.next, { type: 'start' });
  expect(running.changed).toBe(true);
  expect(running.next.phase).toBe('running');
  return running.next;
}

describe('父会话撤单 · 运行中撤单落 cancelled 且不连坐', () => {
  it('运行中的任务被父会话撤单 ⇒ 终态 cancelled（既有终态，不新增状态），原因进 output', () => {
    const step = applyTaskAction(taskAt('running'), {
      type: 'cancel', at: 100, inFlight: true, reason: '派错了单',
    });
    expect(step.changed).toBe(true);
    expect(step.error).toBeUndefined();
    expect(step.next).toMatchObject({
      status: 'cancelled',
      endedAt: 100,
      cancelledAt: 100,
      output: '父会话撤单：派错了单',
    });
  });

  it('待批准（awaiting_approval）的任务同样能被撤 ⇒ cancelled（父会话撤单覆盖两种在办相位）', () => {
    const step = applyTaskAction(taskAt('awaiting_approval'), {
      type: 'cancel', at: 100, inFlight: true, reason: '计划不再需要',
    });
    expect(step.changed).toBe(true);
    expect(step.next).toMatchObject({ status: 'cancelled', output: '父会话撤单：计划不再需要' });
  });

  it('撤单后的分类码是 cancelled（不是 aborted / task_failed）⇒ 回报面不触发 failed 连坐链', () => {
    const cancelled = applyTaskAction(taskAt('running'), {
      type: 'cancel', at: 100, inFlight: true, reason: '派错了单',
    }).next;
    expect(taskFailureCode({ status: 'cancelled', output: cancelled.output })).toBe('cancelled');
    // 编组处置：cancelled ⇒ hold（编组不动）—— 绝不 abort（abort = 连坐 cancelled 墓碑）。
    expect(missionDispositionForTaskFailure('cancelled')).toBe('hold');
    expect(missionDispositionForTaskFailure('cancelled')).not.toBe('abort');
  });

  it('取消原因进编组检查点，且编组相位保持 running（不连坐、不改相位）', () => {
    const mission = runningMission();
    const note = missionParentCancelNote({ taskId: 'task_1', reason: '派错了单' });
    expect(note).toContain('父会话撤单');
    expect(note).toContain('原因=派错了单');
    expect(note).toContain('任务=task_1');
    const stepped = appendMissionCheckpoint(mission, note, 100);
    expect(stepped.changed).toBe(true);
    expect(stepped.next.phase).toBe('running');
    expect(stepped.next.checkpoints).toHaveLength(1);
    expect(stepped.next.checkpoints?.[0].note).toBe(note);
  });
});

describe('父会话撤单 · 撤单后编组保持 running，可原地重派', () => {
  it('编组保持 running ⇒ 终态挂载闸不挡原地重派（终态编组才挡）', () => {
    expect(missionTerminalMountRejection('running')).toBeNull();
    expect(missionTerminalMountRejection('cancelled')).not.toBeNull();
    expect(missionTerminalMountRejection('done')).not.toBeNull();
  });

  it('撤单不动编组相位：只有检查点进账（相位机那条 cancel 转移不被触发）', () => {
    const mission = runningMission();
    const note = missionParentCancelNote({ taskId: 'task_1' });
    const stepped = appendMissionCheckpoint(mission, note, 100);
    expect(stepped.next.phase).toBe(mission.phase);
    expect(stepped.next).not.toHaveProperty('phase', 'cancelled');
  });
});

describe('父会话撤单 · 排队撤单口径原样（既有 core task.cancel 命令逐字不变）', () => {
  it('排队取消：output 恒为「任务在排队时被取消」', () => {
    const step = applyTaskAction(taskAt('queued'), { type: 'cancel', at: 2 });
    expect(step.changed).toBe(true);
    expect(step.next).toMatchObject({
      status: 'cancelled',
      output: '任务在排队时被取消',
      endedAt: 2,
      cancelledAt: 2,
    });
  });

  it('不带 inFlight 的 cancel 仍只认 queued（既有调用方撤不掉在跑任务 —— 行为逐字不变）', () => {
    for (const status of ['running', 'awaiting_approval'] as const) {
      const current = taskAt(status);
      const step = applyTaskAction(current, { type: 'cancel', at: 2 });
      expect(step.changed).toBe(false);
      expect(step.error).toBe('illegal-transition');
      expect(step.next).toBe(current);
    }
  });

  it('inFlight 撤单只认在办相位（排队单仍走排队口径）', () => {
    const current = taskAt('queued');
    const step = applyTaskAction(current, { type: 'cancel', at: 2, inFlight: true, reason: '撤了' });
    expect(step.changed).toBe(false);
    expect(step.error).toBe('illegal-transition');
    expect(step.next).toBe(current);
  });
});

describe('父会话撤单 · worker 真失败的连坐语义不回归', () => {
  it('真失败码仍 abort ⇒ 编组连坐 cancelled（逐字不动）', () => {
    for (const code of [
      'nonzero_exit',
      'cli_error',
      'verification_failed',
      'write_scope_violation',
      'delivery_evidence_incomplete',
      'timeout',
      'rate_limited',
      'aborted',
      'task_failed',
    ]) {
      expect(missionDispositionForTaskFailure(code)).toBe('abort');
    }
  });

  it('既有例外档逐字不动（hold / reassign 两档）', () => {
    for (const code of ['spawn_failed', 'workspace_unavailable', 'zero_change']) {
      expect(missionDispositionForTaskFailure(code)).toBe('hold');
    }
    expect(missionDispositionForTaskFailure('idle_timeout')).toBe('reassign');
  });

  it('失败分类码判据仍靠人话前缀（「已中断：」⇒ aborted，连坐口径不变）', () => {
    expect(taskFailureCode({ status: 'failed', output: '已中断：任务已被 driver「x」请求停止' }))
      .toBe('aborted');
    expect(missionDispositionForTaskFailure('aborted')).toBe('abort');
  });
});

describe('父会话撤单 · 来源 → 收尾相位判据（判据单源）', () => {
  it('只有父会话撤单落 cancelled；服务关停 / 超时收尸 / 其它来源仍落 failed', () => {
    expect(taskCancelSettlementOf('parent-session')).toBe('cancelled');
    expect(taskCancelSettlementOf('service-shutdown')).toBe('failed');
    expect(taskCancelSettlementOf('timeout-reap')).toBe('failed');
    expect(taskCancelSettlementOf('other')).toBe('failed');
  });

  it('isParentSessionCancel 与收尾相位判据同源', () => {
    expect(isParentSessionCancel('parent-session')).toBe(true);
    expect(isParentSessionCancel('service-shutdown')).toBe(false);
    expect(isParentSessionCancel('timeout-reap')).toBe(false);
    expect(isParentSessionCancel('other')).toBe(false);
  });

  it('撤单原因文案：前缀 + 原因；缺原因落默认标注（不拒绝撤单）', () => {
    expect(parentCancelTaskOutput('派错了单')).toBe(`${PARENT_CANCEL_TASK_OUTPUT_PREFIX}：派错了单`);
    expect(parentCancelTaskOutput('   ')).toBe(`${PARENT_CANCEL_TASK_OUTPUT_PREFIX}（未提供原因）`);
  });

  it('撤单原因文案幂等：原因里已带撤单前缀时不再套一层', () => {
    expect(parentCancelTaskOutput(`${PARENT_CANCEL_REASON_PREFIX}派错了单`))
      .toBe(`${PARENT_CANCEL_REASON_PREFIX}派错了单`);
  });

  it('停止原因 → 撤单来源（判据单源：前缀即判据）', () => {
    expect(isParentSessionCancelReason(`${PARENT_CANCEL_REASON_PREFIX}任务已被 driver「x」请求停止`)).toBe(true);
    expect(isParentSessionCancelReason('任务已被 driver「x」请求停止')).toBe(false);
    expect(cancelOriginOfReason(`${PARENT_CANCEL_REASON_PREFIX}撤了`)).toBe('parent-session');
    expect(cancelOriginOfReason('服务关停，收掉在跑任务')).toBe('other');
    expect(cancelOriginOfReason('任务已被 driver「x」请求停止')).toBe('other');
  });

  it('撤单原因有上限（output 随任务进世界态广播 + 落库，不得无界）', () => {
    const output = parentCancelTaskOutput('x'.repeat(MAX_TASK_SUMMARY_LEN * 2));
    expect(output.length).toBeLessThanOrEqual(MAX_TASK_SUMMARY_LEN + 1);
    expect(output.endsWith('…')).toBe(true);
  });

  it('缺省原因的检查点标注与取消审计链同款（不拒绝 —— 撤单是父会话的明确意图）', () => {
    const note = missionParentCancelNote({ taskId: 'task_1' });
    expect(note).toContain('原因=未提供原因（默认标注：调用方未携带）');
    expect(note).toContain('任务=task_1');
    expect(note).toContain('不连坐');
  });
});
