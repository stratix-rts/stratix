/**
 * 文件职责：**运营死因名单的单一出处契约**（@since task_1797882798390_22）。
 *
 * what：钉住「什么算运营死因」只有**一份**出处 —— 包内 `@stratix-rts/task-engine` 的
 *   `OPERATIONAL_FAILURE_CODES`；src 侧那份 `OPERATIONAL_FAILURE_CODES_EXTENDED` 只是它的
 *   **别名**（消费面 import 面一个字不改）。
 *
 * why 需要这份钉子：第四类 `rate_limited`（上游限流）原先只落在 src 侧的扩展名单
 *   （包内名单 + `rate_limited`），于是「什么算运营死因」出现**两个出处** —— 包内
 *   `missionDeferralDecision` 认不了第四类，src 侧先请包内判、`not-operational` 时再补判
 *   （能跑，但两处各写一份必然漂）。第四类收编回包内后，本文件把「两份名单逐项相等」
 *   钉成机器可验的契约 ⇒ 再次漂移即红。
 *
 * 输入 / 输出：纯函数（名单与裁决都是纯函数），零 IO。
 * 禁止事项：
 *   1. 不在测试里另写一份名单 —— 成员集以**包内那份**为准，本文件只比对；
 *   2. 不在这里断言相位怎么落（那是 core 的 mission manager 与 gateway 回报面的事）。
 */

import {
  OPERATIONAL_FAILURE_CODES,
  RATE_LIMITED_FAILURE_CODE,
  isOperationalFailureCode,
  missionDeferralDecision,
} from '@stratix-rts/task-engine';
import {
  isOperationalFailureCodeExtended,
  missionDispositionForFailedTask,
  OPERATIONAL_FAILURE_CODES_EXTENDED,
  operationalFailureDeferralDecision,
  RATE_LIMITED_FAILURE_CODE as SRC_RATE_LIMITED_FAILURE_CODE,
} from '../failed-delivery-disposition';

describe('运营死因名单的单一出处（src 侧 ≡ 包内）', () => {
  it('src 侧名单 ≡ 包内名单：逐项相等（多一项 / 少一项 / 改一项都红）', () => {
    expect([...OPERATIONAL_FAILURE_CODES_EXTENDED].sort())
      .toEqual([...OPERATIONAL_FAILURE_CODES].sort());
    expect(OPERATIONAL_FAILURE_CODES_EXTENDED.size).toBe(OPERATIONAL_FAILURE_CODES.size);
  });

  it('src 侧名单**就是**包内那份名单（同一个对象 ⇒ 结构上不可能再漂）', () => {
    // why 钉身份而不只是逐项相等：逐项相等靠自觉，同一个对象靠结构 ——
    //   src 侧那份再想「多写一份」也没有第二份可写了。
    expect(OPERATIONAL_FAILURE_CODES_EXTENDED).toBe(OPERATIONAL_FAILURE_CODES);
  });

  it('第四类（上游限流 rate_limited）在**包内**名单里（单一出处回到包内）', () => {
    expect(OPERATIONAL_FAILURE_CODES.has(RATE_LIMITED_FAILURE_CODE)).toBe(true);
    expect(OPERATIONAL_FAILURE_CODES_EXTENDED.has(RATE_LIMITED_FAILURE_CODE)).toBe(true);
    expect(SRC_RATE_LIMITED_FAILURE_CODE).toBe(RATE_LIMITED_FAILURE_CODE);
  });

  it('判据转发：isOperationalFailureCodeExtended ≡ 包内 isOperationalFailureCode', () => {
    for (const code of [...OPERATIONAL_FAILURE_CODES, 'nonzero_exit', 'verification_failed', null]) {
      expect(isOperationalFailureCodeExtended(code)).toBe(isOperationalFailureCode(code));
    }
  });

  it('裁决转发：operationalFailureDeferralDecision ≡ 包内 missionDeferralDecision', () => {
    const statusSets: readonly string[][] = [
      [],
      ['running'],
      ['awaiting_approval'],
      ['completed', 'failed', 'cancelled'],
    ];
    for (const code of [...OPERATIONAL_FAILURE_CODES, 'nonzero_exit', 'zero_change', null]) {
      for (const statuses of statusSets) {
        expect(operationalFailureDeferralDecision({
          failureCode: code,
          otherMountedTaskStatuses: statuses,
        })).toBe(missionDeferralDecision({
          failureCode: code,
          otherMountedTaskStatuses: statuses,
        }));
      }
    }
  });

  it('第四类在 src 侧仍落 defer_pending（回 pending 可重派，不连坐 cancelled）', () => {
    // 零交付 / 事实判不到（老信封没有托管工作区）⇒ 两种形态都回 pending。
    expect(missionDispositionForFailedTask({
      failureCode: RATE_LIMITED_FAILURE_CODE,
      deliveryState: 'none',
    })).toBe('defer_pending');
    expect(missionDispositionForFailedTask({
      failureCode: RATE_LIMITED_FAILURE_CODE,
      deliveryState: 'unknown',
    })).toBe('defer_pending');
  });
});
