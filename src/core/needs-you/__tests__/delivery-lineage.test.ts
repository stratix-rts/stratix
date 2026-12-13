/**
 * 文件职责：`core/needs-you/delivery-lineage`（交付血统判定纯函数）的用例（task_1797175679268_3）。
 * 覆盖：资格三门槛（completed / 双提交可用 / head≠base）、三路结论
 *   （merged / unmerged / unknown）、探针抛错与 null ⇒ unknown、`"null"` 字面量按缺提交处理。
 * 纯函数用例：不碰 git、不碰文件系统，探针全部用内联替身。
 */

import {
  hasDeliveryLineageSubject,
  probeDeliveryLineage,
  type DeliveryLineageProbe,
  type DeliveryLineageSubject,
} from '../delivery-lineage';

/** 探针替身：按记录直接给结论；不在记录里的提交对抛错（模拟 git 摸不到）。 */
function fakeProbe(verdicts: Record<string, boolean>): DeliveryLineageProbe {
  return (head: string, base: string): boolean | null => {
    const key = `${head}→${base}`;
    if (key in verdicts) return verdicts[key];
    throw new Error(`git not available for ${key}`);
  };
}

describe('hasDeliveryLineageSubject：资格三门槛', () => {
  const base = { status: 'completed', headCommit: 'h1', baseCommit: 'b1' } as const;

  test('completed + 双提交可用 + head≠base ⇒ 有资格', () => {
    expect(hasDeliveryLineageSubject(base)).toBe(true);
  });

  test('未完成（running / failed / cancelled / queued）⇒ 没资格，不判', () => {
    for (const status of ['running', 'failed', 'cancelled', 'queued', 'awaiting_approval']) {
      expect(hasDeliveryLineageSubject({ ...base, status })).toBe(false);
    }
  });

  test('信封没记提交（null / 空白 / 字面量 "null"）⇒ 没资格；"null" 大小写不敏感', () => {
    expect(hasDeliveryLineageSubject({ ...base, headCommit: null })).toBe(false);
    expect(hasDeliveryLineageSubject({ ...base, baseCommit: null })).toBe(false);
    expect(hasDeliveryLineageSubject({ ...base, headCommit: '   ' })).toBe(false);
    expect(hasDeliveryLineageSubject({ ...base, baseCommit: '' })).toBe(false);
    expect(hasDeliveryLineageSubject({ ...base, headCommit: 'null' })).toBe(false);
    expect(hasDeliveryLineageSubject({ ...base, headCommit: 'NULL' })).toBe(false);
  });

  test('head 与 base 相同 ⇒ 没资格（没有可判的血统差）', () => {
    expect(hasDeliveryLineageSubject({ ...base, headCommit: 'same', baseCommit: 'same' })).toBe(false);
  });
});

describe('probeDeliveryLineage：三路结论', () => {
  const subject: DeliveryLineageSubject = { status: 'completed', headCommit: 'h1', baseCommit: 'b1' };

  test('探针 true（head 是 base 的祖先）⇒ merged', () => {
    expect(probeDeliveryLineage(subject, fakeProbe({ 'h1→b1': true }))).toBe('merged');
  });

  test('探针 false（head 不是祖先）⇒ unmerged', () => {
    expect(probeDeliveryLineage(subject, fakeProbe({ 'h1→b1': false }))).toBe('unmerged');
  });

  test('探针 null（git 不可用 / 基线不可达 / 超时）⇒ unknown，不猜', () => {
    expect(probeDeliveryLineage(subject, () => null)).toBe('unknown');
  });

  test('探针抛错 ⇒ unknown（不把故障冒充成结论）', () => {
    expect(probeDeliveryLineage(subject, () => { throw new Error('spawn git ENOENT'); })).toBe('unknown');
  });

  test('无资格（缺提交）⇒ 恒 unknown，探针一次都不被调', () => {
    let calls = 0;
    const counting: DeliveryLineageProbe = () => { calls += 1; return false; };
    expect(probeDeliveryLineage({ status: 'completed', headCommit: null, baseCommit: 'b1' }, counting)).toBe('unknown');
    expect(calls).toBe(0);
  });

  test('非 completed 相位 ⇒ 恒 unknown，探针一次都不被调', () => {
    let calls = 0;
    const counting: DeliveryLineageProbe = () => { calls += 1; return true; };
    expect(probeDeliveryLineage({ status: 'running', headCommit: 'h1', baseCommit: 'b1' }, counting)).toBe('unknown');
    expect(calls).toBe(0);
  });
});
