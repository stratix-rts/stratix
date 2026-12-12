/**
 * 单测：**昼夜模式**的判定与切换计划（world/time-mode.ts）。
 *   任务：mission_1796651148230_5「昼夜随系统 token 切换」。
 * 覆盖：
 *   ① 时间 → 模式（昼 6-19 / 夜其余，跨天）；
 *   ② 用户偏好覆盖（'day' / 'night' 压过时间；'auto' 才看时间）；
 *   ③ registry 读口（模式值 / 探针 / 没有值时按时间兜底）；
 *   ④ reduced-motion ⇒ 直切（不播过渡动画）；
 *   ⑤ 两套 token 的插值（t=0 / 0.5 / 1）。
 *
 * @jest-environment node
 */
import { DAY_NIGHT_TOKENS } from '../../core/theme/visual-spec';

import {
  DAY_NIGHT_MODE_KEY,
  interpolateTimeTokens,
  isDayHour,
  planTimeModeSwitch,
  readTimeMode,
  resolveTimeMode,
} from '../time-mode';

/** 造一个只读的 registry（Phaser DataManager 同形）。 */
function storeOf(value: unknown): { get(key: string): unknown } {
  return { get: (key: string) => (key === DAY_NIGHT_MODE_KEY ? value : undefined) };
}

describe('时间 → 模式：昼 6:00-19:00，夜其余（跨天）', () => {
  test('白天整点判白天', () => {
    for (const hour of [6, 9, 12, 18]) {
      expect(isDayHour(hour)).toBe(true);
      expect(resolveTimeMode('auto', hour)).toBe('day');
    }
  });

  test('夜里整点判夜（含跨天的 0-5 点与 19-23 点）', () => {
    for (const hour of [0, 3, 5, 19, 22, 23]) {
      expect(isDayHour(hour)).toBe(false);
      expect(resolveTimeMode('auto', hour)).toBe('night');
    }
  });

  test('非法小时不崩，按夜里处理（保守：宁可少一次换色，不许整屏错色）', () => {
    expect(isDayHour(Number.NaN)).toBe(false);
    expect(resolveTimeMode('auto', Number.NaN)).toBe('night');
  });
});

describe('用户偏好覆盖时间', () => {
  test("'day' / 'night' 压过本地时间", () => {
    expect(resolveTimeMode('day', 23)).toBe('day');
    expect(resolveTimeMode('night', 6)).toBe('night');
  });

  test("'auto' 才看本地时间", () => {
    expect(resolveTimeMode('auto', 10)).toBe('day');
    expect(resolveTimeMode('auto', 20)).toBe('night');
  });
});

describe('registry 读口：模式值 / 探针 / 缺省兜底', () => {
  test('registry 里是模式字符串 ⇒ 直接采用', () => {
    expect(readTimeMode(storeOf('day'), 23)).toBe('day');
    expect(readTimeMode(storeOf('night'), 10)).toBe('night');
  });

  test('registry 里是探针 ⇒ 现取（偏好随时可改，缓存必然过期）', () => {
    let mode: 'day' | 'night' = 'day';
    const store = storeOf(() => mode);
    expect(readTimeMode(store, 10)).toBe('day');
    mode = 'night';
    expect(readTimeMode(store, 10)).toBe('night');
  });

  test('registry 里没有值 / 值不认识 ⇒ 按本地时间兜底（缺省行为必须自洽）', () => {
    expect(readTimeMode(storeOf(undefined), 10)).toBe('day');
    expect(readTimeMode(storeOf(undefined), 22)).toBe('night');
    expect(readTimeMode(storeOf('whatever'), 10)).toBe('day');
    expect(readTimeMode(null, 10)).toBe('day');
  });
});

describe('切换计划：reduced-motion 直切', () => {
  test('模式没变 ⇒ 不演动画', () => {
    expect(planTimeModeSwitch('day', 'day', false)).toEqual({ mode: 'day', durationMs: 0, changed: false });
  });

  test('reduced-motion ⇒ durationMs = 0（直接切，不播过渡）', () => {
    const plan = planTimeModeSwitch('night', 'day', true);
    expect(plan.changed).toBe(true);
    expect(plan.mode).toBe('night');
    expect(plan.durationMs).toBe(0);
  });

  test('非 reduced-motion ⇒ 走过渡动画（时长来自 core 的度量）', () => {
    const plan = planTimeModeSwitch('night', 'day', false);
    expect(plan.changed).toBe(true);
    expect(plan.durationMs).toBeGreaterThan(0);
  });
});

describe('两套 token 的插值（过渡动画的中间帧）', () => {
  test('t=0 出原色，t=1 出目标色', () => {
    const from = DAY_NIGHT_TOKENS.day;
    const to = DAY_NIGHT_TOKENS.night;
    expect(interpolateTimeTokens(from, to, 0)).toEqual(from);
    expect(interpolateTimeTokens(from, to, 1)).toEqual(to);
  });

  test('中间帧落在两端之间（不是端点色，也不是乱七八糟的色）', () => {
    const from = DAY_NIGHT_TOKENS.day;
    const to = DAY_NIGHT_TOKENS.night;
    const mid = interpolateTimeTokens(from, to, 0.5);
    expect(mid.sky).not.toBe(from.sky);
    expect(mid.sky).not.toBe(to.sky);
    expect(mid.sky).toMatch(/^#[0-9a-f]{6}$/);
  });

  test('越界的 t 被钳住（不越界就是坏色值 —— 画面会画出说不清来源的颜色）', () => {
    const from = DAY_NIGHT_TOKENS.day;
    const to = DAY_NIGHT_TOKENS.night;
    expect(interpolateTimeTokens(from, to, -1)).toEqual(from);
    expect(interpolateTimeTokens(from, to, 5)).toEqual(to);
  });
});
