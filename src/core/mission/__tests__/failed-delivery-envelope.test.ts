/**
 * 文件职责：**交付事实信封**（`../failed-delivery-envelope.ts`）的契约测试
 *   （@since task_1798409510735_1）。
 *
 * what：钉住三件事 ——
 *   ① 编码 → 解码**往返不丢事实**（提交级状态 / head / 基点 / 未提交改动数）；
 *   ② 失败原因里**没有**信封 ⇒ 解出 null（判不了 ≠ 判没了）；
 *   ③ 信封 → 交付事实的还原形状（判据的输入：状态 + 工作区痕迹）。
 *
 * 输入：纯函数入参（事实信封 / 失败原因文本）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不在本文件断言相位结论 —— 那是 `../failed-delivery-disposition.ts` 的事；
 *   2. 不另写一份信封格式 —— 格式只有实现里那一份，本文件是它的外部观测。
 */

import {
  decodeFailedDeliveryEnvelope,
  encodeFailedDeliveryEnvelope,
  failedDeliveryFactsFromEnvelope,
  failedDeliveryFactsFromFailureOutput,
  FAILED_DELIVERY_ENVELOPE_MARKER,
} from '../failed-delivery-envelope';

describe('交付事实信封：失败原因 ⇄ 事实', () => {
  it('① 往返不丢事实（提交级状态 / head / 基点 / 未提交改动数）', () => {
    const envelope = {
      state: 'none' as const,
      headCommit: '2222222222222222222222222222222222222222',
      baseCommit: '1111111111111111111111111111111111111111',
      dirtyPaths: 3,
    };
    const encoded = encodeFailedDeliveryEnvelope(envelope);
    expect(encoded.startsWith(FAILED_DELIVERY_ENVELOPE_MARKER)).toBe(true);
    expect(decodeFailedDeliveryEnvelope(encoded)).toEqual(envelope);
  });

  it('② 失败原因里没有信封 ⇒ 解出 null（判不了，不是「零交付」）', () => {
    expect(decodeFailedDeliveryEnvelope('空闲超时：失联探测判定 timeout（最后活动=1）')).toBeNull();
    expect(decodeFailedDeliveryEnvelope('')).toBeNull();
    expect(decodeFailedDeliveryEnvelope(null)).toBeNull();
    expect(decodeFailedDeliveryEnvelope(undefined)).toBeNull();
  });

  it('③ 信封乱写（状态值不认识）⇒ 解出 null（不猜）', () => {
    expect(decodeFailedDeliveryEnvelope(`${FAILED_DELIVERY_ENVELOPE_MARKER} state=weird;base=a;head=b;dirty=1`))
      .toBeNull();
  });

  it('④ 人话尾巴跟在信封后面 ⇒ 只取信封那一段（后面的人话不被吞进事实）', () => {
    const encoded = encodeFailedDeliveryEnvelope({
      state: 'formed',
      headCommit: 'aaaa',
      baseCommit: 'bbbb',
      dirtyPaths: 0,
    });
    const decoded = decodeFailedDeliveryEnvelope(`${encoded}；处置策略=reassign：由既有空闲超时改道链承接`);
    expect(decoded).not.toBeNull();
    expect(decoded?.state).toBe('formed');
    expect(decoded?.headCommit).toBe('aaaa');
    expect(decoded?.baseCommit).toBe('bbbb');
    expect(decoded?.dirtyPaths).toBe(0);
  });

  it('⑤ 信封 → 交付事实：工作区有未提交改动 ⇒ 痕迹维为 true、内容维非空', () => {
    const facts = failedDeliveryFactsFromEnvelope({
      state: 'none',
      headCommit: 'aaaa',
      baseCommit: 'aaaa',
      dirtyPaths: 2,
    });
    expect(facts.state).toBe('none');
    expect(facts.workspaceHasChanges).toBe(true);
    expect(facts.hasContent).toBe(true);
    expect(facts.gateFailureCode).toBeNull();
  });

  it('⑥ 信封 → 交付事实：工作区干净 ⇒ 痕迹维为 false、内容维判不了（不假装有内容）', () => {
    const facts = failedDeliveryFactsFromEnvelope({
      state: 'none',
      headCommit: 'aaaa',
      baseCommit: 'aaaa',
      dirtyPaths: 0,
    });
    expect(facts.workspaceHasChanges).toBe(false);
    expect(facts.hasContent).toBeNull();
  });

  it('⑦ 失败原因 → 交付事实（便捷口）：没信封 ⇒ null；有信封 ⇒ 事实形状对得上', () => {
    expect(failedDeliveryFactsFromFailureOutput('空闲超时：没有信封')).toBeNull();
    const reason = `空闲超时：失联探测判定 timeout（最后活动=1，判定时刻=2，任务=t1）；${encodeFailedDeliveryEnvelope({
      state: 'none',
      headCommit: 'aaaa',
      baseCommit: 'aaaa',
      dirtyPaths: 5,
    })}`;
    const facts = failedDeliveryFactsFromFailureOutput(reason);
    expect(facts?.state).toBe('none');
    expect(facts?.workspaceHasChanges).toBe(true);
  });
});
