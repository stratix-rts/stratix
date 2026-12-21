/**
 * 文件职责：failed 任务的编组相位判据（**分类码维 + 交付状态维**）的契约测试
 *   （@since task_1797854573942_16）。
 *
 * what：钉住「这次失败留下了什么」这一维怎么判、怎么分流 ——
 *   - 交付状态三态（零交付 / 快照已成形 / 判不了）；
 *   - 三例同族死各自的结论：R1（nonzero_exit + 零快照 ⇒ 回 pending 可重派）、
 *     m35（nonzero_exit + 快照已成形 ⇒ 落待复核，不连坐 cancelled）、
 *     既有档位（idle_timeout / 运营死因 / hold 名单 / 崩溃改判）逐字不变。
 *
 * 输入：纯函数入参（失败分类码 + 交付状态）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不在这里断言相位**怎么落**（那是 core 的 mission manager 与 gateway 回报面的事，
 *      各有各的测试）；本文件只钉**判据**；
 *   2. 不在测试里另写一份判据表 —— 判据只有实现里那一份
 *      （`../failed-delivery-disposition.ts`），本文件是它的外部观测。
 */

import {
  FAILED_ABORT_EXEMPT_FAILURE_CODES,
  failedDeliveryState,
  missionDispositionForFailedTask,
  type FailedDeliveryState,
} from '../failed-delivery-disposition';

describe('交付状态维：这次失败留下了什么', () => {
  it('head ≠ base ⇒ 快照已成形（分支长出过提交）', () => {
    expect(failedDeliveryState({ headCommit: 'aaa111', baseCommit: 'bbb222' })).toBe('formed');
  });

  it('head === base ⇒ 零交付（分叉点起没长过任何提交）', () => {
    expect(failedDeliveryState({ headCommit: 'aaa111', baseCommit: 'aaa111' })).toBe('none');
  });

  it('提交指称不可用（缺 / null / 字面量 "null" / 空白）⇒ 判不了（判不了 ≠ 判没了）', () => {
    expect(failedDeliveryState({ headCommit: null, baseCommit: 'bbb222' })).toBe('unknown');
    expect(failedDeliveryState({ headCommit: 'aaa111', baseCommit: null })).toBe('unknown');
    expect(failedDeliveryState({ headCommit: 'null', baseCommit: 'bbb222' })).toBe('unknown');
    expect(failedDeliveryState({ headCommit: '   ', baseCommit: 'bbb222' })).toBe('unknown');
    expect(failedDeliveryState({})).toBe('unknown');
  });
});

describe('编组处置判据（分类码维 + 交付状态维）', () => {
  const dispositionOf = (failureCode: string | null, deliveryState: FailedDeliveryState) =>
    missionDispositionForFailedTask({ failureCode, deliveryState });

  it('R1 的形状（nonzero_exit + 零交付）⇒ defer_pending：回 pending 可重派，不连坐 cancelled', () => {
    // 真机 R1（task_1797853659237_7）：dsh 车道凭据缺失 ⇒ CLI nonzero_exit、零改动零快照 ⇒
    //   旧口径落 abort ⇒ 编组被连坐烧成 cancelled 墓碑（判据与 m33-R2 的结论矛盾）。
    expect(dispositionOf('nonzero_exit', 'none')).toBe('defer_pending');
  });

  it('m35 的形状（nonzero_exit + 快照已成形）⇒ awaiting_review：不连坐 cancelled，等父会话并回', () => {
    expect(dispositionOf('nonzero_exit', 'formed')).toBe('awaiting_review');
  });

  it('判不了 ⇒ 既有兜底（abort）：判不了 ≠ 判没了', () => {
    expect(dispositionOf('nonzero_exit', 'unknown')).toBe('abort');
    expect(dispositionOf(null, 'unknown')).toBe('abort');
  });

  it('门禁红 / 人为否决 ⇒ abort（交付被否定不许从「连坐中止」里捞回来）', () => {
    for (const code of FAILED_ABORT_EXEMPT_FAILURE_CODES) {
      expect(dispositionOf(code, 'formed')).toBe('abort');
      expect(dispositionOf(code, 'none')).toBe('abort');
    }
  });

  it('零改动交付：事实拿得到 ⇒ defer_pending（回 pending 可重派）；事实判不了 ⇒ 既有 hold', () => {
    expect(dispositionOf('zero_change', 'none')).toBe('defer_pending');
    // 内容判空比提交数权威：worker 落一个**空提交**（head ≠ base）但交付没有内容 ⇒ 仍是零交付。
    expect(dispositionOf('zero_change', 'formed')).toBe('defer_pending');
    expect(dispositionOf('zero_change', 'unknown')).toBe('hold');
  });

  it('既有档位逐字不变：idle_timeout ⇒ reassign；运营死因 ⇒ defer_pending；hold 名单 ⇒ hold', () => {
    expect(dispositionOf('idle_timeout', 'unknown')).toBe('reassign');
    expect(dispositionOf('wall_clock_timeout', 'unknown')).toBe('defer_pending');
    expect(dispositionOf('timeout', 'unknown')).toBe('defer_pending');
    expect(dispositionOf('output_budget_exceeded', 'unknown')).toBe('defer_pending');
    expect(dispositionOf('spawn_failed', 'unknown')).toBe('defer_pending');
    expect(dispositionOf('workspace_unavailable', 'unknown')).toBe('hold');
    expect(dispositionOf('execution_body_lost', 'unknown')).toBe('hold');
  });

  it('运营死因 × 快照有无（m5-R1 / m35 两态）：零交付 ⇒ 回 pending；快照成形 ⇒ 落待复核', () => {
    // m5-R1（task_1797822442958_5）：墙钟判死、**零交付** ⇒ 重派不亏 ⇒ 回 pending 可重派
    //   （既有运营死因改道口径逐字不变）。
    expect(dispositionOf('wall_clock_timeout', 'none')).toBe('defer_pending');
    expect(dispositionOf('timeout', 'none')).toBe('defer_pending');
    expect(dispositionOf('spawn_failed', 'none')).toBe('defer_pending');
    // m35（task_1797849834803_21）：门禁全绿后死在「写交付报告」步、**快照已成形** ⇒
    //   重派就是重复劳动 ⇒ 落待复核（不连坐 cancelled），交付可经 stratix_delivery_merge 并回。
    expect(dispositionOf('wall_clock_timeout', 'formed')).toBe('awaiting_review');
    expect(dispositionOf('timeout', 'formed')).toBe('awaiting_review');
    expect(dispositionOf('output_budget_exceeded', 'formed')).toBe('awaiting_review');
  });

  it('崩溃改判（受信标注 + 崩溃类分类码）⇒ awaiting_review，既有口径逐字不变', () => {
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      failureReviewReason: 'cli_crash_but_gates_green',
      deliveryState: 'unknown',
    })).toBe('awaiting_review');
    expect(missionDispositionForFailedTask({
      failureCode: 'cli_error',
      failureReviewReason: 'cli_crash_but_gates_green',
      deliveryState: 'formed',
    })).toBe('awaiting_review');
  });

  it('交付级门禁红（复核把这份交付判死）⇒ abort：被否定的交付不从连坐中止里捞回来', () => {
    // 任务级分类码看不出门禁红（分类码是 nonzero_exit），但**交付复核**判它门禁红
    //   ⇒ 这份交付被明确否决 ⇒ 编组照旧连坐中止（不落待复核，也不回 pending 重派）。
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'formed',
      deliveryGateFailureCode: 'verification_failed',
    })).toBe('abort');
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'none',
      deliveryGateFailureCode: 'write_scope_violation',
    })).toBe('abort');
  });

  it('内容级判空（复核说改动清单是空的）⇒ 零交付 ⇒ 回 pending 可重派（空提交也不算交付物）', () => {
    // worker 落了一个**空提交**（head ≠ base ⇒ 提交级看是「成形」），但复核说没有内容
    //   ⇒ 按内容判才是准的 ⇒ 没有可复核的东西 ⇒ 回 pending 可重派。
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'formed',
      deliveryHasContent: false,
    })).toBe('defer_pending');
    expect(missionDispositionForFailedTask({
      failureCode: 'wall_clock_timeout',
      deliveryState: 'formed',
      deliveryHasContent: false,
    })).toBe('defer_pending');
  });

  it('内容级判非空 + 快照成形 ⇒ 可复核 ⇒ 落待复核（不连坐 cancelled）', () => {
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'formed',
      deliveryHasContent: true,
    })).toBe('awaiting_review');
  });
});
