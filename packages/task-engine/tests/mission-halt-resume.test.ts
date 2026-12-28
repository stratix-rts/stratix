/**
 * 文件职责：S3 T4（task_1798476695694_22 · §6 组 5）—— 编组**可逆挂起**（suspend → halted）与
 *   恢复（resume）的相位机契约钉：
 *   ① suspend：confirmed / running / awaiting_review → halted（haltedAt / haltPolicy / haltedFrom 记账）；
 *      draft / pending / 终态拒（没有「现场」可保 / 不可逆面不收）。
 *   ② resume：只认 halted → haltedFrom 原相位；非 halted 拒（窄边）。
 *   ③ 超时裁决 missionHaltTimeoutDecision：没挂策略 / 没到点 / onTimeout!=='resume' ⇒ 'wait'；
 *      到点 ⇒ 'resume'（纯函数，写面不在这里）。
 *   ④ 审计正文 missionHaltedAuditNote 与 cancel 版逐字同构仅词差（「取消（cancelled）」→「叫停（halted）」）。
 *   ⑤ halted 不是终态（isTerminalPhase 不认 ⇒ 检查点可写、检查点先记后迁成立）。
 *
 * why 钉这些：挂起是本单新增的**可逆**编排面（与既有 halt 的 cancelled 墓碑分开），回执形状、
 *   恢复窄边与超时口径都是提示词缓存与消费方依赖的契约 —— 漂移要在包内先红。
 */

import { describe, expect, it } from '@jest/globals';

import {
  MISSION_PHASES,
  appendMissionCheckpoint,
  applyMissionAction,
  isTerminalPhase,
  missionCancelAuditNote,
  missionHaltedAuditNote,
  missionHaltTimeoutDecision,
  type MissionAction,
  type MissionPhase,
  type MissionView,
} from '@stratix-rts/task-engine';

function missionAt(phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1', title: 'mission', unitIds: ['unit_1'], createdAt: 1, phase, ...patch,
  };
}

describe('编组可逆挂起（suspend → halted）与恢复（resume）· S3 T4', () => {
  it('① suspend：三个可挂相位 → halted，haltedAt / haltPolicy / haltedFrom 记账', () => {
    for (const from of ['confirmed', 'running', 'awaiting_review'] as const) {
      const step = applyMissionAction(
        missionAt(from, { ...(from === 'confirmed' ? { unitIds: [] } : {}) }),
        { type: 'suspend', at: 100, reason: '等父会话回来', haltPolicy: { maxWaitSec: 30, onTimeout: 'resume' } },
      );
      expect(step.error).toBeUndefined();
      expect(step.changed).toBe(true);
      expect(step.next.phase).toBe('halted');
      expect(step.next.haltedAt).toBe(100);
      expect(step.next.haltPolicy).toEqual({ maxWaitSec: 30, onTimeout: 'resume' });
      expect(step.next.haltedFrom).toBe(from);
    }
  });

  it('①b suspend：draft / pending / 终态拒（非法迁移，零副作用）', () => {
    for (const from of ['draft', 'pending', 'done', 'cancelled', 'halted'] as const) {
      const current = missionAt(from, { ...(from === 'draft' ? { unitIds: [] } : {}) });
      const step = applyMissionAction(current, { type: 'suspend', at: 100 });
      expect(step.error).toBe('illegal-transition');
      expect(step.changed).toBe(false);
      expect(step.next).toBe(current);
    }
  });

  it('② resume：halted → haltedFrom 原相位；非 halted 一律拒', () => {
    const suspended = applyMissionAction(
      missionAt('running'),
      { type: 'suspend', at: 100, reason: '挂起' },
    ).next;
    const resumed = applyMissionAction(suspended, { type: 'resume', at: 200 });
    expect(resumed.error).toBeUndefined();
    expect(resumed.next.phase).toBe('running');
    // 配对清账：恢复后挂起三键不残留（旧账不泄给下一次挂起）。
    expect(resumed.next.haltedAt).toBeUndefined();
    expect(resumed.next.haltPolicy).toBeUndefined();
    expect(resumed.next.haltedFrom).toBeUndefined();

    for (const from of ['draft', 'pending', 'confirmed', 'running', 'awaiting_review', 'done', 'cancelled'] as const) {
      const step = applyMissionAction(missionAt(from, { ...(from === 'draft' ? { unitIds: [] } : {}) }), { type: 'resume', at: 1 });
      expect(step.error).toBe('illegal-transition');
      expect(step.changed).toBe(false);
    }
  });

  it('③ missionHaltTimeoutDecision：没挂策略 / 没到点 / 非 resume 策略 ⇒ wait；到点 ⇒ resume', () => {
    // halted 但没挂策略 ⇒ 只等人。
    expect(missionHaltTimeoutDecision(missionAt('halted', { haltedAt: 1_000 }), 999_999_999)).toBe('wait');
    // 挂了策略还没到点 ⇒ wait。
    const policy = { maxWaitSec: 30, onTimeout: 'resume' } as const;
    expect(missionHaltTimeoutDecision(missionAt('halted', { haltedAt: 1_000, haltPolicy: policy }), 1_000 + 29_999)).toBe('wait');
    // 到点（>= maxWaitSec * 1000）⇒ resume。
    expect(missionHaltTimeoutDecision(missionAt('halted', { haltedAt: 1_000, haltPolicy: policy }), 1_000 + 30_000)).toBe('resume');
    // onTimeout: 'cancel' 本批不裁决（如实 wait，不假装自动取消过）。
    expect(missionHaltTimeoutDecision(
      missionAt('halted', { haltedAt: 1_000, haltPolicy: { maxWaitSec: 30, onTimeout: 'cancel' } }),
      999_999_999,
    )).toBe('wait');
    // 非 halted / 缺 haltedAt ⇒ wait（裁决不越相位）。
    expect(missionHaltTimeoutDecision(missionAt('running', { haltPolicy: policy }), 999_999_999)).toBe('wait');
    expect(missionHaltTimeoutDecision(missionAt('halted', { haltPolicy: policy }), 999_999_999)).toBe('wait');
  });

  it('④ 挂起审计正文与取消版逐字同构，词差只在「取消（cancelled）」↔「叫停（halted）」与各自的来源词表', () => {
    const input = { source: 'session-interrupt' as const, reason: ' 等复核 ', taskId: 'task_9' };
    const halted = missionHaltedAuditNote(input);
    const cancelled = missionCancelAuditNote({ ...input, source: 'mission-cancel' });
    expect(halted).toBe('叫停（halted）：来源=session-interrupt；原因=等复核；任务=task_9；操作者=driver');
    // 同构性判定：相位词前缀去掉后，来源词各自归位（挂起链 mission-cancel ↔ 取消链 mission-cancel
    //   是两个词表：挂起链缺省 = mission-suspend，取消链的 mission-halt 属取消链词表）—— 模板四段同序同标点。
    expect(halted.replace('叫停（halted）：来源=session-interrupt；', '')).toBe(
      cancelled.replace('取消（cancelled）：来源=mission-cancel；', ''),
    );
    // 缺省标注同款：空白原因 / 无任务 id 落默认文案。
    expect(missionHaltedAuditNote({ source: 'session-interrupt' }))
      .toBe('叫停（halted）：来源=session-interrupt；原因=未提供原因（默认标注：调用方未携带）；任务=-；操作者=driver');
    // 挂起链缺省来源词（task_1798491435656_7 换代）：mission-suspend。
    expect(missionHaltedAuditNote({ source: 'mission-suspend', reason: '先挂', taskId: 'task_2' }))
      .toBe('叫停（halted）：来源=mission-suspend；原因=先挂；任务=task_2；操作者=driver');
  });

  it('⑤ halted 非终态：检查点照常可追加（先记后迁的前提）；MISSION_PHASES 八相含 halted', () => {
    expect(isTerminalPhase('halted')).toBe(false);
    const suspended = applyMissionAction(missionAt('running'), { type: 'suspend', at: 100 }).next;
    const checkpoint = appendMissionCheckpoint(suspended, '叫停（halted）：来源=session-interrupt；操作者=driver', 120);
    expect(checkpoint.error).toBeUndefined();
    expect(checkpoint.changed).toBe(true);
    expect(checkpoint.next.checkpoints?.at(-1)?.note).toContain('叫停（halted）');
    // 词表钉死：八相（本单只加 halted，插在 running 之后；别的不动）。
    expect(MISSION_PHASES).toEqual([
      'draft', 'pending', 'confirmed', 'running', 'halted', 'awaiting_review', 'done', 'cancelled',
    ]);
  });

  it('⑥ 挂起三键可空通过：suspend 不带 reason / haltPolicy 时缺省即无键（给了才带）', () => {
    const step: ReturnType<typeof applyMissionAction> = applyMissionAction(
      missionAt('confirmed', { unitIds: [] }),
      { type: 'suspend', at: 5 } satisfies MissionAction,
    );
    expect(step.next.phase).toBe('halted');
    expect(step.next.haltedAt).toBe(5);
    expect('reason' in step.next).toBe(false);
    expect('haltPolicy' in step.next).toBe(false);
  });
});
