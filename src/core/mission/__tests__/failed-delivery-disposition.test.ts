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
  failedWipSnapshotNonEmpty,
  isOperationalFailureCodeExtended,
  missionDispositionForFailedTask,
  OPERATIONAL_FAILURE_CODES_EXTENDED,
  operationalFailureDeferralDecision,
  RATE_LIMITED_FAILURE_CODE,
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
/**
 * **运营死因四类归路契约**（@since task_1797879747092_6）。
 *
 * what：把「运营死因名单」逐类钉死 —— 既有三类（车道拉起失败 / 输出预算耗尽 / 墙钟截断）
 *   与**第四类（上游限流 rate_limited）**各自归哪条路，钉成机器可验的契约：
 *   - **零交付 / 事实拿不到** ⇒ 回 `pending`（可重派），**无一连坐 `cancelled`**；
 *   - **交付快照已成形** ⇒ 落 `awaiting_review`（待复核，不连坐）—— 四类同一把尺。
 *
 * why 这条钉子重要：2026-12-21 夜 CC 计划级 429（`rate_limited`）把 6 条编组任务
 *   全部连坐烧成 `cancelled` 墓碑（父会话只能手工 cancel 释放名额再重建 —— m50 实证）。
 *   根因就是第四类当时不在名单里 ⇒ 落 `abort` ⇒ 连坐。
 */
describe('运营死因四类归路契约（第四类 = 上游限流 rate_limited）', () => {
  const dispositionOf = (failureCode: string | null, deliveryState: FailedDeliveryState) =>
    missionDispositionForFailedTask({ failureCode, deliveryState });

  /** 运营死因名单的五个成员：既有三类 + 合同墙钟到点（第三类的细分）+ 第四类上游限流。 */
  const OPERATIONAL_CAUSES: readonly { readonly code: string; readonly label: string }[] = [
    { code: 'spawn_failed', label: '既有第一类：车道拉起失败' },
    { code: 'output_budget_exceeded', label: '既有第二类：输出预算耗尽' },
    { code: 'timeout', label: '既有第三类：墙钟截断' },
    { code: 'wall_clock_timeout', label: '既有第三类的细分：合同墙钟到点' },
    { code: 'rate_limited', label: '第四类（新增）：上游限流' },
  ];

  it('名单只有一份：src 侧那份 = 包内名单（含第四类 rate_limited）', () => {
    // 第四类已于 task_1797882798390_22 收编进**包内**名单（packages/task-engine/src/mission-deferral.ts）
    //   ⇒ 单一出处回到包内；src 侧那份降级为**别名**（同一个 Set 对象，结构上不可能再漂）。
    //   「两份名单逐项相等」由 src/core/mission/__tests__/operational-failure-codes-contract.test.ts 钉。
    for (const cause of OPERATIONAL_CAUSES) {
      expect(OPERATIONAL_FAILURE_CODES_EXTENDED.has(cause.code)).toBe(true);
      expect(isOperationalFailureCodeExtended(cause.code)).toBe(true);
    }
    expect(isOperationalFailureCodeExtended(RATE_LIMITED_FAILURE_CODE)).toBe(true);
    expect(isOperationalFailureCodeExtended('nonzero_exit')).toBe(false);
    expect(isOperationalFailureCodeExtended(null)).toBe(false);
  });

  it('四类归路一致：零交付 ⇒ 回 pending（可重派），无一连坐 cancelled', () => {
    for (const cause of OPERATIONAL_CAUSES) {
      expect(dispositionOf(cause.code, 'none')).toBe('defer_pending');
    }
  });

  it('第四类（rate_limited）事实拿不到 ⇒ 回 pending（不是 abort / cancelled）', () => {
    // 真机形态：429 限流失败的任务**没有托管工作区** ⇒ 没有交付事实 ⇒ 判不了（unknown）。
    //   旧口径落 abort ⇒ 取消审计链「来源=task-failed；…分类码=rate_limited」⇒ 编组成墓碑。
    expect(dispositionOf('rate_limited', 'unknown')).toBe('defer_pending');
    // 与其余三类同一把尺（既有三类逐字不变）。
    expect(dispositionOf('rate_limited', 'unknown')).toBe(dispositionOf('spawn_failed', 'unknown'));
    expect(dispositionOf('rate_limited', 'unknown')).toBe(dispositionOf('timeout', 'unknown'));
    expect(dispositionOf('rate_limited', 'unknown')).toBe(dispositionOf('output_budget_exceeded', 'unknown'));
  });

  it('四类归路一致：交付快照已成形 ⇒ 落待复核（awaiting_review，不连坐 cancelled）', () => {
    // 有交付物就**不是**「这单没干活」⇒ 重派是重复劳动 ⇒ 父会话先裁决（并回 / 废弃）。
    for (const cause of OPERATIONAL_CAUSES) {
      expect(dispositionOf(cause.code, 'formed')).toBe('awaiting_review');
    }
  });

  it('第四类不进 abort 豁免名单（门禁红 / 人为否决那一档逐字不变）', () => {
    expect(FAILED_ABORT_EXEMPT_FAILURE_CODES.has(RATE_LIMITED_FAILURE_CODE)).toBe(false);
  });

  it('改道裁决：第四类回 pending（deferred）；有在办兄弟任务 ⇒ 相位不动（kept-running）', () => {
    expect(operationalFailureDeferralDecision({
      failureCode: RATE_LIMITED_FAILURE_CODE,
      otherMountedTaskStatuses: [],
    })).toBe('deferred');
    // 同编组下还有在跑的兄弟任务 ⇒ 那批活儿还得干完 ⇒ 相位不动（只留痕）。
    expect(operationalFailureDeferralDecision({
      failureCode: RATE_LIMITED_FAILURE_CODE,
      otherMountedTaskStatuses: ['running'],
    })).toBe('kept-running');
    // 非运营死因 ⇒ 走既有处置（一个字不改）。
    expect(operationalFailureDeferralDecision({
      failureCode: 'nonzero_exit',
      otherMountedTaskStatuses: [],
    })).toBe('not-operational');
  });

  it('改道裁决：既有三类逐字不变（仍是同一把尺）', () => {
    for (const code of ['spawn_failed', 'output_budget_exceeded', 'timeout', 'wall_clock_timeout']) {
      expect(operationalFailureDeferralDecision({
        failureCode: code,
        otherMountedTaskStatuses: [],
      })).toBe('deferred');
      expect(operationalFailureDeferralDecision({
        failureCode: code,
        otherMountedTaskStatuses: ['awaiting_approval'],
      })).toBe('kept-running');
    }
  });
});

/**
 * **失联探测 timeout 判死纳入可重派失败名单（hold 档）**（@since task_1798398900664_22）。
 *
 * what：钉住本单补的那一档 ——
 *   ① 失联探测 timeout 判死（失败分类码 `idle_timeout`，人话前缀「空闲超时：」⇒ 包内
 *      `taskFailureCode` 反推）**且** 登记处该任务有**非空 WIP 快照** ⇒ `hold`（可重派失败）：
 *      任务如实落 failed，编组**不连坐 `cancelled`**（留在原相位，可对同一编组任务重派）；
 *   ② timeout + **零 WIP** ⇒ 行为**不变**（既有通道病改道 `reassign`）；
 *   ③ **其它分类码** ⇒ 行为**不变**（新档只对 `idle_timeout` 生效）。
 *
 * 真机依据：task_1798397072645_9（openclaw 断流误杀，WIP 628 行完整）failed 后，
 *   编组 mission_1798370385200_16 被连坐打成 cancelled（终态不可 reopen）⇒ 父会话只能
 *   新建 R2 编组任务 + 手工补 WIP 提交兜底 —— 代价不该由调用方承担。
 *
 * 禁止事项：不在本文件另写一份判据表 —— 判据只有实现里那一份
 *   （`../failed-delivery-disposition.ts`），本文件是它的外部观测。
 */
describe('失联探测 timeout 判死 + 登记处非空 WIP 快照 ⇒ hold（可重派失败）', () => {
  it('① timeout + 非空 WIP 快照 ⇒ hold：任务如实落 failed，编组不连坐 cancel', () => {
    // 登记处有 WIP 快照（head ≠ base）且复核说内容非空 ⇒ hold（编组留在原相位，可重派）。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'formed',
      deliveryHasContent: true,
    })).toBe('hold');
    // 内容级判不了（复核没跑过）也算**非空** —— 判不了 ≠ 判没了（文件既有纪律）。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'formed',
      deliveryHasContent: null,
    })).toBe('hold');
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'formed',
    })).toBe('hold');
  });

  it('② timeout + 零 WIP ⇒ 行为不变（既有通道病改道 reassign，连坐口径逐字不变）', () => {
    // 零交付（登记处没有 WIP 快照）⇒ 沿用既有 `reassign`。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'none',
    })).toBe('reassign');
    // 快照成形但**空提交**（复核说改动清单是空的）⇒ 零 WIP ⇒ 行为不变。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'formed',
      deliveryHasContent: false,
    })).toBe('reassign');
    // 判不了（老信封 / 没有托管工作区）⇒ 行为不变。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'unknown',
    })).toBe('reassign');
  });

  it('③ 其它分类码 ⇒ 行为不变（新档只对 idle_timeout 生效）', () => {
    // 不变量：除 idle_timeout 外，**有没有非空 WIP 快照不改变结论**（新档不外溢）。
    for (const code of [
      'nonzero_exit',
      'cli_error',
      'timeout',
      'wall_clock_timeout',
      'rate_limited',
      'spawn_failed',
      'output_budget_exceeded',
      'workspace_unavailable',
      'execution_body_lost',
      'verification_failed',
      'write_scope_violation',
      'zero_change',
    ]) {
      const withWip = missionDispositionForFailedTask({
        failureCode: code,
        deliveryState: 'formed',
        deliveryHasContent: true,
      });
      const withoutWip = missionDispositionForFailedTask({
        failureCode: code,
        deliveryState: 'formed',
        deliveryHasContent: null,
      });
      expect(withWip).toBe(withoutWip);
    }
    // 既有结论逐字不变（抽查几档）：交付可复核 ⇒ 待复核；零交付 ⇒ 回 pending；门禁红 ⇒ 连坐。
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'formed',
      deliveryHasContent: true,
    })).toBe('awaiting_review');
    expect(missionDispositionForFailedTask({
      failureCode: 'nonzero_exit',
      deliveryState: 'none',
    })).toBe('defer_pending');
    expect(missionDispositionForFailedTask({
      failureCode: 'verification_failed',
      deliveryState: 'formed',
      deliveryHasContent: true,
    })).toBe('abort');
    expect(missionDispositionForFailedTask({
      failureCode: 'workspace_unavailable',
      deliveryState: 'formed',
      deliveryHasContent: true,
    })).toBe('hold');
  });

  it('WIP 快照判据本身：成形 + 非空 ⇒ 非空；零交付 / 判不了 / 空提交 ⇒ 不算', () => {
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'formed', deliveryHasContent: true })).toBe(true);
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'formed', deliveryHasContent: null })).toBe(true);
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'formed' })).toBe(true);
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'formed', deliveryHasContent: false })).toBe(false);
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'none' })).toBe(false);
    expect(failedWipSnapshotNonEmpty({ deliveryState: 'unknown' })).toBe(false);
  });
});

/**
 * **工作区非空痕迹**这一维（@since task_1798409510735_1）。
 *
 * why 这一维单独钉：失联探测判死那一刻，worker 的成果**可能还没提交** ——
 *   真机 task_1798406627999_3：判死 05:46:34 / 完整单提交 05:49:08 ⇒ 提交级判据
 *   （head ≠ base）恒假 ⇒ 只看提交的 ②-b 档在失联判死路径上**恒不可达**
 *   ⇒ 编组被连坐烧成 `cancelled`（真机 mission_1798403314022_24）。
 *
 * 禁止事项：不在本文件另写一份判据表 —— 判据只有实现里那一份
 *   （`../failed-delivery-disposition.ts`），本文件是它的外部观测。
 */
describe('工作区非空痕迹（判死那一刻成果还没提交）', () => {
  it('① 成果在工作区里（还没提交）⇒ 仍落 hold（失联判死路径上 hold 判据可达）', () => {
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'none',
      workspaceHasChanges: true,
    })).toBe('hold');
    // 提交级判不了（基点拿不到）+ 工作区有未提交改动 ⇒ 同样 hold（有成果就是有成果）。
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'unknown',
      workspaceHasChanges: true,
    })).toBe('hold');
  });

  it('② 零 WIP（工作区干净 + 分支没长过提交）⇒ 行为不变（既有 reassign 连坐）', () => {
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'none',
      workspaceHasChanges: false,
    })).toBe('reassign');
  });

  it('③ 没有这条事实（既有调用方）⇒ 逐字不变', () => {
    expect(missionDispositionForFailedTask({ failureCode: 'idle_timeout', deliveryState: 'formed' })).toBe('hold');
    expect(missionDispositionForFailedTask({ failureCode: 'idle_timeout', deliveryState: 'none' })).toBe('reassign');
    expect(missionDispositionForFailedTask({ failureCode: 'idle_timeout', deliveryState: 'unknown' })).toBe('reassign');
  });

  it('④ 内容级判空（复核说改动清单是空的）⇒ 不许把工作区痕迹当成交付物', () => {
    expect(missionDispositionForFailedTask({
      failureCode: 'idle_timeout',
      deliveryState: 'none',
      workspaceHasChanges: true,
      deliveryHasContent: false,
    })).toBe('reassign');
  });

  it('⑤ 新档不外溢：其它分类码的结论不因这条事实改变', () => {
    for (const code of [
      'nonzero_exit',
      'cli_error',
      'timeout',
      'rate_limited',
      'execution_body_lost',
      'workspace_unavailable',
      'verification_failed',
    ]) {
      const withChanges = missionDispositionForFailedTask({
        failureCode: code,
        deliveryState: 'none',
        workspaceHasChanges: true,
      });
      const withoutChanges = missionDispositionForFailedTask({
        failureCode: code,
        deliveryState: 'none',
      });
      expect(withChanges).toBe(withoutChanges);
    }
  });
});
