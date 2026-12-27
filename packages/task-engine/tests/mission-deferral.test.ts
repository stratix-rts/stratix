/**
 * 文件职责：**运营死因改道**（@since mission_1797729295653_32）的引擎侧单测。
 *
 * 覆盖合同五条：
 *   ① 白名单死因 + 无其他在跑 ⇒ 相位回 `pending`（保留 brief / units / labels）；
 *   ② 白名单死因 + 编组下还有在跑任务 ⇒ 相位不动；
 *   ③ 非白名单死因 ⇒ 仍是既有连坐（`abort` ⇒ cancelled）语义，一个字不改；
 *   ④ 第四类（上游限流 `rate_limited`）⇒ **包内判据原生认** ⇒ 回 `pending` 可重派；
 *   ⑤ `pending` 后可再次 confirm 并接受新挂载任务。
 *
 * 纯函数层（不碰 store、不碰 IO）：判据与相位迁移都在 @stratix-rts/task-engine。
 */

import {
  DEFERRAL_BLOCKING_TASK_STATUSES,
  MISSION_DEFERRED_AUDIT_EVENT,
  OPERATIONAL_FAILURE_CODES,
  RATE_LIMITED_FAILURE_CODE,
  applyMissionAction,
  applyMissionDeferral,
  isOperationalFailureCode,
  missionBlocksTaskMount,
  missionDeferNote,
  missionDeferralDecision,
  missionDispositionForTaskFailure,
  missionKeptRunningNote,
  WALL_CLOCK_TIMEOUT_FAILURE_CODE,
  type MissionPhase,
  type MissionView,
} from '@stratix-rts/task-engine';

function missionAt(phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '编组任务',
    unitIds: ['unit_1'],
    createdAt: 1,
    phase,
    brief: { requirements: '需求', acceptance: '验收', deliverables: '交付物', constraints: '约束' },
    labels: ['lang:zh'],
    ...patch,
  };
}

describe('运营死因改道（mission_1797729295653_32）', () => {
  it('白名单就是五码：车道拉起失败 / 输出预算耗尽 / 上游调用超时 / 合同墙钟到点 / 上游限流（idle_timeout 不在内）', () => {
    expect([...OPERATIONAL_FAILURE_CODES].sort()).toEqual([
      'output_budget_exceeded',
      'rate_limited',
      'spawn_failed',
      'timeout',
      'wall_clock_timeout',
    ]);
    // idle_timeout 有专属改道语义（通道病自动改道 + 达限转人工），不进本名单。
    expect(OPERATIONAL_FAILURE_CODES.has('idle_timeout')).toBe(false);
    // 第四类（上游限流）收编进**包内**名单（@since task_1797882798390_22）：单一出处回到包内，
    // src 侧那份扩展名单退役为别名 / 转发。
    expect(OPERATIONAL_FAILURE_CODES.has(RATE_LIMITED_FAILURE_CODE)).toBe(true);
  });

  it('① 白名单死因 + 无其他在跑 ⇒ 相位回 pending（brief / units / labels 原样保留）', () => {
    expect(OPERATIONAL_FAILURE_CODES.has(WALL_CLOCK_TIMEOUT_FAILURE_CODE)).toBe(true);
    for (const code of OPERATIONAL_FAILURE_CODES) {
      const decision = missionDeferralDecision({ failureCode: code, otherMountedTaskStatuses: [] });
      expect(decision).toBe('deferred');

      const applied = applyMissionDeferral(missionAt('running'), {
        failureCode: code,
        otherMountedTaskStatuses: [],
      });
      expect(applied.outcome).toBe('deferred');
      expect(applied.changed).toBe(true);
      expect(applied.next.phase).toBe('pending');
      // 保留 brief / units / labels —— 退回待确认后同一份需求、同一批人。
      expect(applied.next.brief).toEqual({
        requirements: '需求',
        acceptance: '验收',
        deliverables: '交付物',
        constraints: '约束',
      });
      expect(applied.next.unitIds).toEqual(['unit_1']);
      expect(applied.next.labels).toEqual(['lang:zh']);
      // 处置档（编组回报面的**兜底**口径）逐字不变：spawn_failed 本来就落 hold（不连坐）；
      //   timeout / output_budget_exceeded 在兜底档仍是 abort ——
      //   但生产路径上它们**先被改道判据拦下**（app 编排点先问 isOperationalFailureCode），
      //   压根到不了连坐那一路 ⇒ 「不连坐」由改道档保证，不靠改处置词表。
      //   why 不改处置词表：处置档的取值被编组回报面（gateway 那条路）逐字消费，
      //   动它就得动别的域；本单只加一层「先拦后判」的改道语义。
      expect(missionDispositionForTaskFailure(code)).toBe(
        code === 'spawn_failed' ? 'hold' : 'abort',
      );
    }
  });

  it('② 白名单死因 + 编组下还有在跑任务 ⇒ 相位不动（kept-running）', () => {
    const applied = applyMissionDeferral(missionAt('running'), {
      failureCode: 'timeout',
      otherMountedTaskStatuses: ['running'],
    });
    expect(applied.outcome).toBe('kept-running');
    expect(applied.changed).toBe(false);
    expect(applied.next.phase).toBe('running');
    // 在办 = running / awaiting_approval（等一个人批也算还在办）。
    expect([...DEFERRAL_BLOCKING_TASK_STATUSES].sort()).toEqual(['awaiting_approval', 'running']);
    const waiting = applyMissionDeferral(missionAt('running'), {
      failureCode: 'spawn_failed',
      otherMountedTaskStatuses: ['awaiting_approval'],
    });
    expect(waiting.outcome).toBe('kept-running');
    expect(waiting.next.phase).toBe('running');
    // 已结算的兄弟任务（completed / failed / cancelled）不挡改道。
    const settledSiblings = applyMissionDeferral(missionAt('running'), {
      failureCode: 'spawn_failed',
      otherMountedTaskStatuses: ['completed', 'failed', 'cancelled'],
    });
    expect(settledSiblings.outcome).toBe('deferred');
    expect(settledSiblings.next.phase).toBe('pending');
  });

  it('③ 非白名单死因 ⇒ 仍是既有连坐（abort）语义，一个字不改', () => {
    // why 不含 `rate_limited`：它已于 task_1797882798390_22 收编进运营死因名单（第四类）
    //   ⇒ 它不再走「非白名单 ⇒ 连坐」这一列，改由 ④ 那条判据接管。
    for (const code of ['verification_failed', 'write_scope_violation', 'zero_change']) {
      expect(missionDeferralDecision({ failureCode: code, otherMountedTaskStatuses: [] }))
        .toBe('not-operational');
      const applied = applyMissionDeferral(missionAt('running'), {
        failureCode: code,
        otherMountedTaskStatuses: [],
      });
      expect(applied.outcome).toBe('not-operational');
      expect(applied.changed).toBe(false);
      expect(applied.next.phase).toBe('running');
    }
    // abort 档的既有口径：处置 = abort（上层据此连坐 cancelled）。
    expect(missionDispositionForTaskFailure('verification_failed')).toBe('abort');
    expect(missionDispositionForTaskFailure('write_scope_violation')).toBe('abort');
    // 零改动 / 工作区没腾出来仍是 hold（留在原相位，可重派）—— 本单一个字不改。
    expect(missionDispositionForTaskFailure('zero_change')).toBe('hold');
    expect(missionDispositionForTaskFailure('workspace_unavailable')).toBe('hold');
    // 没有失败分类码 ⇒ abort（既有口径）。
    expect(missionDispositionForTaskFailure(null)).toBe('abort');
  });

  it('④ 第四类（上游限流）：包内判据原生认 ⇒ 回 pending 可重派（@since task_1797882798390_22）', () => {
    expect(isOperationalFailureCode(RATE_LIMITED_FAILURE_CODE)).toBe(true);
    expect(missionDeferralDecision({ failureCode: RATE_LIMITED_FAILURE_CODE, otherMountedTaskStatuses: [] }))
      .toBe('deferred');
    // 同编组下还有在跑的兄弟任务 ⇒ 相位不动（只留痕）—— 与既有三类同一把尺。
    expect(missionDeferralDecision({ failureCode: RATE_LIMITED_FAILURE_CODE, otherMountedTaskStatuses: ['running'] }))
      .toBe('kept-running');
    const applied = applyMissionDeferral(missionAt('running'), {
      failureCode: RATE_LIMITED_FAILURE_CODE,
      otherMountedTaskStatuses: [],
    });
    expect(applied.outcome).toBe('deferred');
    expect(applied.changed).toBe(true);
    expect(applied.next.phase).toBe('pending');
    // 处置词表四值不变：分类码维仍是 abort —— 运营死因由**上层的改道判据先拦**（既有纪律），
    //   改处置词表就得动别的域（gateway 编组回报面逐字消费它）。
    expect(missionDispositionForTaskFailure(RATE_LIMITED_FAILURE_CODE)).toBe('abort');
  });

  it('⑤ pending 后可再次 confirm 并接受新挂载任务', () => {
    const deferred = applyMissionDeferral(missionAt('running'), {
      failureCode: 'output_budget_exceeded',
      otherMountedTaskStatuses: [],
    }).next;
    expect(deferred.phase).toBe('pending');
    // pending 相位不可挂 mission_id 角色（既有挂载闸）—— 先确认再派。
    expect(missionBlocksTaskMount(deferred.phase)).toBe(true);

    const confirmed = applyMissionAction(deferred, { type: 'decide', decision: 'accept' });
    expect(confirmed.next.phase).toBe('confirmed');
    const started = applyMissionAction(confirmed.next, { type: 'start' });
    expect(started.next.phase).toBe('running');
    // 回到 running ⇒ 可以再挂带 mission_id 的角色任务。
    expect(missionBlocksTaskMount(started.next.phase)).toBe(false);
    // brief / units / labels 跟着走完这一圈（没被改道抹掉）。
    expect(started.next.brief?.requirements).toBe('需求');
    expect(started.next.unitIds).toEqual(['unit_1']);
    expect(started.next.labels).toEqual(['lang:zh']);
  });

  it('留痕：改道记 mission_deferred 事件名；未改道也留痕（绝不静默）', () => {
    const note = missionDeferNote({ code: 'spawn_failed', taskId: 'task_1', missionId: 'mission_1' });
    expect(note).toContain(MISSION_DEFERRED_AUDIT_EVENT);
    expect(note).toContain('spawn_failed');
    expect(note).toContain('task_1');
    expect(note).toContain('mission_1');

    const kept = missionKeptRunningNote({
      code: 'timeout',
      taskId: 'task_1',
      missionId: 'mission_1',
      blockingTaskIds: ['task_2'],
    });
    expect(kept).toContain('timeout');
    expect(kept).toContain('task_2');
    // 未改道那一档**不**写 mission_deferred 事件名（那一拍事件没发生）。
    expect(kept).not.toContain(MISSION_DEFERRED_AUDIT_EVENT);
  });

  it('defer 只认 running：其它相位非法迁移（不静默改相位）', () => {
    for (const phase of ['draft', 'pending', 'confirmed', 'awaiting_review'] as const) {
      const applied = applyMissionDeferral(missionAt(phase), {
        failureCode: 'spawn_failed',
        otherMountedTaskStatuses: [],
      });
      expect(applied.outcome).toBe('rejected');
      expect(applied.changed).toBe(false);
      expect(applied.next.phase).toBe(phase);
    }
  });
});
