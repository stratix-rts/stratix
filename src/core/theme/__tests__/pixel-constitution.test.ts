/**
 * 像素宪法的单测（@since mission_1796651148231_6，task_214 线 §4.1）。
 *
 * 覆盖三件事：
 *   ① 整数比白名单只认那五档（1:3 / 1:2 / 1:1 / 2:1 / 3:1）；
 *   ② 非整数比（0.8 = 4:5）**被拒绝**且给出**明确的降级结果**（最近的整数比 1:1）；
 *   ③ 宪法常量本身（pixelArt / roundPixels / 源格边长 / 降级口径）是冻结的唯一事实源。
 *
 * why 这些要钉死：缩放档位一旦被谁悄悄改成 0.8 之类，画面就从「1 世界像素 = 1 源像素」
 *   退化成三种网格并存（糊 + 换帧跳）—— 那正是本宪法要治的病。
 */

import {
  PIXEL_CONSTITUTION,
  PIXEL_CONSTITUTION_VERSION,
  PIXEL_SCALE_ALLOWED,
  PIXEL_SCALE_TABLE,
  isAllowedPixelScale,
  pixelScaleRatioLabel,
  resolvePixelScale,
  validatePixelScale,
} from '../pixel-constitution';

describe('像素宪法', () => {
  test('整数比白名单就是那五档，且顺序固定', () => {
    expect(PIXEL_SCALE_TABLE.map((entry) => entry.ratio)).toEqual([
      '1:3',
      '1:2',
      '1:1',
      '2:1',
      '3:1',
    ]);
    expect(PIXEL_SCALE_ALLOWED).toEqual([1 / 3, 1 / 2, 1, 2, 3]);
  });

  test('合规缩放：整数比原样放行（ok=true，比例写法可读）', () => {
    for (const scale of PIXEL_SCALE_ALLOWED) {
      expect(isAllowedPixelScale(scale)).toBe(true);
      const verdict = validatePixelScale(scale);
      expect(verdict.ok).toBe(true);
      if (!verdict.ok) throw new Error(`${scale} 不该被判为不合规`);
      expect(verdict.scale).toBe(scale);
      expect(verdict.ratio).toBe(pixelScaleRatioLabel(scale));
    }
  });

  test('不合规缩放：0.8（4:5）被拒绝并降级到最近的整数比 1:1', () => {
    expect(isAllowedPixelScale(0.8)).toBe(false);
    const verdict = validatePixelScale(0.8);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('0.8 不该被判为合规');
    // 请求值原样带回（报告里说清「本来想要多少」）。
    expect(verdict.requested).toBe(0.8);
    // 最近的整数比是 1:1（0.8 离 1 差 0.2，比离 1/2 差 0.3 近）。
    expect(verdict.scale).toBe(1);
    expect(verdict.ratio).toBe('1:1');
    // 降级理由要含「整数比」三个字（人能读懂）。
    expect(verdict.reason).toContain('整数比');
    // 取实际值：降级值。
    expect(resolvePixelScale(0.8)).toBe(1);
  });

  test('降级取「最近」而不是「一律向下」：1.6 → 2:1（不是 1:1）', () => {
    const verdict = validatePixelScale(1.6);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('1.6 不该被判为合规');
    expect(verdict.scale).toBe(2);
    expect(verdict.ratio).toBe('2:1');
  });

  test('非法输入（0 / 负数 / NaN / Infinity）一律降级到 1:1，不抛异常', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isAllowedPixelScale(bad)).toBe(false);
      const verdict = validatePixelScale(bad);
      expect(verdict.ok).toBe(false);
      if (verdict.ok) throw new Error(`${bad} 不该被判为合规`);
      expect(verdict.scale).toBe(1);
      expect(verdict.ratio).toBe('1:1');
      expect(resolvePixelScale(bad)).toBe(1);
    }
  });

  test('宪法常量：采样开关开启、源格 64px、降级口径写死', () => {
    expect(PIXEL_CONSTITUTION.version).toBe(PIXEL_CONSTITUTION_VERSION);
    expect(PIXEL_CONSTITUTION.pixelArt).toBe(true);
    expect(PIXEL_CONSTITUTION.roundPixels).toBe(true);
    expect(PIXEL_CONSTITUTION.sourceCellSize).toBe(64);
    expect(PIXEL_CONSTITUTION.allowedScales).toBe(PIXEL_SCALE_ALLOWED);
    expect(PIXEL_CONSTITUTION.degradation).toBe('nearest-allowed-ratio');
  });

  test('宪法常量与白名单是冻结的（运行时改不动）', () => {
    expect(Object.isFrozen(PIXEL_CONSTITUTION)).toBe(true);
    expect(Object.isFrozen(PIXEL_SCALE_TABLE)).toBe(true);
    expect(Object.isFrozen(PIXEL_SCALE_ALLOWED)).toBe(true);
  });
});
