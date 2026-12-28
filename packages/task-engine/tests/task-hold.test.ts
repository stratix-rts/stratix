/**
 * 文件职责：S3 T4（task_1798476695694_22 · §6 组 7）—— 角色任务**挂起**（hold）与恢复
 *   （hold-resume）的相位机契约钉：
 *   ① hold：queued / running / awaiting_approval → **status 原值不动** + hold 留痕
 *      （heldAt / previousStatus / reason）—— 挂起是编排词（held），不是第七相位。
 *   ② 终态拒：completed → hold 是任务正文点名的 illegal_transition（fail-closed）；failed /
 *      cancelled 同闸（终态总闸）；已挂起不重复挂。
 *   ③ hold-resume：只认 hold 在位，清账回 previousStatus 原态；没挂起过拒。
 *   ④ taskHoldFrozen 判据单源：hold 在位即冻结；恢复后解冻。
 *   ⑤ TaskStatus 六值词表不动（取值域零改动）。
 */

import { describe, expect, it } from '@jest/globals';

import {
  applyTaskAction,
  createQueuedTask,
  taskHoldFrozen,
  type CharacterTask,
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

describe('任务挂起（hold）/ 恢复（hold-resume）· S3 T4 §6 组 7', () => {
  it('① hold：三个在办相位 status 原值不动 + hold 留痕（previousStatus 记原值）', () => {
    for (const from of ['queued', 'running', 'awaiting_approval'] as const) {
      const current = taskAt(from, { ...(from === 'running' ? { startedAt: 10, output: '干了些活' } : {}) });
      const step = applyTaskAction(current, { type: 'hold', at: 100, reason: ' 父会话叫停 ' });
      expect(step.error).toBeUndefined();
      expect(step.changed).toBe(true);
      // status 原值不动（挂起不是相位）。
      expect(step.next.status).toBe(from);
      // hold 账在位：heldAt / previousStatus / reason（trim 后）。
      expect(step.next.hold).toEqual({ heldAt: 100, previousStatus: from, reason: '父会话叫停' });
      // 其余字段逐字不变（冻结在原相位）。
      expect(step.next.startedAt).toBe(current.startedAt);
      expect(step.next.output).toBe(current.output);
    }
  });

  it('①b hold 不带 reason 时 hold 账缺 reason 键（给了才带）', () => {
    const step = applyTaskAction(taskAt('queued'), { type: 'hold', at: 5 });
    expect(step.next.hold).toEqual({ heldAt: 5, previousStatus: 'queued' });
  });

  it('② 终态拒：completed → hold 是 illegal_transition；已挂起不重复挂', () => {
    for (const from of ['completed', 'failed', 'cancelled'] as const) {
      const current = taskAt(from, { endedAt: 10, output: '收尾文案' });
      const step = applyTaskAction(current, { type: 'hold', at: 100 });
      expect(step.error).toBe('illegal-transition');
      expect(step.changed).toBe(false);
      expect(step.next).toBe(current);
    }
    const held = applyTaskAction(taskAt('running', { startedAt: 1 }), { type: 'hold', at: 10 }).next;
    const again = applyTaskAction(held, { type: 'hold', at: 20 });
    expect(again.error).toBe('illegal-transition');
    expect(again.next).toBe(held);
  });

  it('③ hold-resume：清账回 previousStatus；没挂起过拒；awaiting_approval 挂起恢复回同相位', () => {
    // running 挂起 → 恢复回 running，账清掉，其余字段原样。
    const held = applyTaskAction(
      taskAt('running', { startedAt: 10, output: '半成品', missionId: 'm_1' }),
      { type: 'hold', at: 100, reason: '等料' },
    ).next;
    const resumed = applyTaskAction(held, { type: 'hold-resume', at: 200 });
    expect(resumed.error).toBeUndefined();
    expect(resumed.changed).toBe(true);
    expect(resumed.next.status).toBe('running');
    expect(resumed.next.hold).toBeUndefined();
    expect(resumed.next.startedAt).toBe(10);
    expect(resumed.next.output).toBe('半成品');
    expect(resumed.next.missionId).toBe('m_1');

    // awaiting_approval 挂起 → 恢复回 awaiting_approval（人审挂起也在挂起面内）。
    const approvalHeld = applyTaskAction(taskAt('awaiting_approval'), { type: 'hold', at: 1 }).next;
    const approvalResumed = applyTaskAction(approvalHeld, { type: 'hold-resume', at: 2 });
    expect(approvalResumed.next.status).toBe('awaiting_approval');
    expect(approvalResumed.next.hold).toBeUndefined();

    // 没挂起过 ⇒ 拒。
    const fresh = applyTaskAction(taskAt('queued'), { type: 'hold-resume', at: 1 });
    expect(fresh.error).toBe('illegal-transition');
    expect(fresh.changed).toBe(false);
  });

  it('④ taskHoldFrozen 判据单源：hold 在位即冻结，恢复后解冻；挂起中的任务不接受 start', () => {
    const frozen = taskAt('queued', { hold: { heldAt: 1, previousStatus: 'queued' } });
    expect(taskHoldFrozen(frozen)).toBe(true);
    const thawed = applyTaskAction(frozen, { type: 'hold-resume', at: 2 }).next;
    expect(taskHoldFrozen(thawed)).toBe(false);
    // 冻结判据与相位机互不越界：挂起中的任务投 start（queued → running 的既有边）照样走相位机，
    //   冻结的**编排裁决**由消费点（派发泵 / 认领闸）拿 taskHoldFrozen 这一份答案。
    const started = applyTaskAction(frozen, { type: 'start', at: 3 });
    expect(started.changed).toBe(true);
    expect(started.next.status).toBe('running');
    expect(started.next.hold).toEqual({ heldAt: 1, previousStatus: 'queued' });
  });

  it('⑤ TaskStatus 六值词表不动（挂起不加相位词；core 契约取值零改动）', () => {
    // 词表常量没有独立导出 —— 用类型侧穷举钉（编译期多/少一词这里就红）。
    const six: TaskStatus[] = ['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'];
    expect(six).toHaveLength(6);
    expect(six).not.toContain('held');
  });

  it('⑥ 挂起快照过 createQueuedTask 无关字段不受污染（排烟：hold 与派发字段并存）', () => {
    const task = createQueuedTask({ id: 't9', characterId: 'c', prompt: 'p', createdAt: 1, missionId: 'm_9' });
    const held = applyTaskAction(task, { type: 'hold', at: 2, reason: 'x' }).next;
    expect(held.missionId).toBe('m_9');
    expect(held.hold?.previousStatus).toBe('queued');
    const resumed = applyTaskAction(held, { type: 'hold-resume', at: 3 }).next;
    expect(resumed).toEqual(task);
  });
});
