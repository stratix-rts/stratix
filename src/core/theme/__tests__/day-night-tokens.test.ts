/**
 * 单测：**昼夜调色 token**（core/theme/visual-spec.ts）—— 两套齐全 / 语义色不改 / 对比度读数 / 色值只此一份。
 *   任务：mission_1796651148230_5「昼夜随系统 token 切换」。
 * 依赖：纯常量 + fs 扫源码（不需要浏览器）。
 *
 * @jest-environment node
 */
import * as fs from 'fs';
import * as path from 'path';

import {
  DAY_NIGHT_METRICS,
  DAY_NIGHT_TOKENS,
  NEUTRAL_GRAY,
  VISUAL_PALETTE,
  WINDOW_LIGHT_COLORS,
  contrastRatio,
  type TimeMode,
  type TimeTokenKey,
} from '../visual-spec';

/** 昼夜 token 的六个键（缺一个都算漂移）。 */
const TOKEN_KEYS: readonly TimeTokenKey[] = ['sky', 'ground', 'grid', 'wall', 'roof', 'windowLight'];
/** 两种模式。 */
const MODES: readonly TimeMode[] = ['day', 'night'];
/** 仓库根目录（本文件在 src/core/theme/__tests__/ 下）。 */
const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');
/** 非文本对比度的验收档（WCAG 1.4.11：3:1）。 */
const MIN_CONTRAST = 3;

describe('昼夜 token：两套齐全', () => {
  test('昼 / 夜各一组，六个键一个不少、值都是 #rrggbb', () => {
    for (const mode of MODES) {
      const set = DAY_NIGHT_TOKENS[mode];
      expect(Object.keys(set).sort()).toEqual([...TOKEN_KEYS].sort());
      for (const key of TOKEN_KEYS) {
        expect(set[key]).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  test('昼与夜是**两套不同的色**（同键不同值 —— 否则「切换」是空动作）', () => {
    for (const key of TOKEN_KEYS) {
      expect(DAY_NIGHT_TOKENS.day[key]).not.toBe(DAY_NIGHT_TOKENS.night[key]);
    }
  });

  test('度量：昼 6-19 / 夜其余；过渡时长为正；偏好键冻结在 core', () => {
    expect(DAY_NIGHT_METRICS.dayStartHour).toBe(6);
    expect(DAY_NIGHT_METRICS.dayEndHour).toBe(19);
    expect(DAY_NIGHT_METRICS.transitionMs).toBeGreaterThan(0);
    expect(DAY_NIGHT_METRICS.preferenceStorageKey).toBe('stratix.day-night-mode');
  });
});

describe('七个语义状态色：一字不改', () => {
  test('语义七色逐字未动（昼夜只是换灯光，不是换语义色）', () => {
    expect(VISUAL_PALETTE).toEqual({
      background: '#0d1126',
      grid: '#1a2140',
      unit: '#4fc3f7',
      progress: '#f0a020',
      success: '#2ecc71',
      danger: '#ff5470',
      accent: '#8a6bff',
    });
  });

  test('窗光四态复用语义色（不另立色相）+ 取消态用仓内既有中性灰', () => {
    expect(WINDOW_LIGHT_COLORS.progress).toBe(VISUAL_PALETTE.progress);
    expect(WINDOW_LIGHT_COLORS.success).toBe(VISUAL_PALETTE.success);
    expect(WINDOW_LIGHT_COLORS.danger).toBe(VISUAL_PALETTE.danger);
    expect(WINDOW_LIGHT_COLORS.cancelled).toBe(NEUTRAL_GRAY);
  });
});

describe('对比度读数：两套模式下各自背景上都读得出来', () => {
  test('五个状态前景色 vs 地面：昼 / 夜均 ≥ 3:1（accent 在白天是约束项）', () => {
    const foreground = ['unit', 'progress', 'success', 'danger', 'accent'] as const;
    const readings: Record<string, Record<string, number>> = { day: {}, night: {} };
    for (const mode of MODES) {
      const ground = DAY_NIGHT_TOKENS[mode].ground;
      for (const key of foreground) {
        const ratio = Number(contrastRatio(VISUAL_PALETTE[key], ground).toFixed(2));
        readings[mode][key] = ratio;
      }
      // 低于档位的逐条列出来（失败时一眼看到是哪一色不达标）。
      const below = Object.entries(readings[mode]).filter(([, ratio]) => ratio < MIN_CONTRAST);
      expect(below).toEqual([]);
    }
    // 读数钉死（交付报告里给的就是这一份）：色值一改，这里必红。
    expect(readings).toEqual({
      day: { unit: 6.33, progress: 5.89, success: 6.03, danger: 4.08, accent: 3.4 },
      night: { unit: 9.01, progress: 8.39, success: 8.59, danger: 5.81, accent: 4.84 },
    });
  });

  test('窗光四态 vs 各自真正的底：塔身窗在墙上、工地窗在地面上', () => {
    const readings: Record<string, Record<string, number>> = { day: {}, night: {} };
    for (const mode of MODES) {
      const tokens = DAY_NIGHT_TOKENS[mode];
      // 完工塔身的窗（翠绿）画在墙面上。
      readings[mode].successOnWall = Number(contrastRatio(WINDOW_LIGHT_COLORS.success, tokens.wall).toFixed(2));
      // 在建工地的窗（琥珀）画在地面上。
      readings[mode].progressOnGround = Number(contrastRatio(WINDOW_LIGHT_COLORS.progress, tokens.ground).toFixed(2));
      // 停工 / 撤回工地的窗与叉画在地面上。
      readings[mode].dangerOnGround = Number(contrastRatio(WINDOW_LIGHT_COLORS.danger, tokens.ground).toFixed(2));
      readings[mode].cancelledOnGround = Number(contrastRatio(WINDOW_LIGHT_COLORS.cancelled, tokens.ground).toFixed(2));
      const below = Object.entries(readings[mode]).filter(([, ratio]) => ratio < MIN_CONTRAST);
      expect(below).toEqual([]);
    }
    expect(readings).toEqual({
      day: { successOnWall: 3.18, progressOnGround: 5.89, dangerOnGround: 4.08, cancelledOnGround: 4.94 },
      night: { successOnWall: 4.81, progressOnGround: 8.39, dangerOnGround: 5.81, cancelledOnGround: 7.04 },
    });
  });

  test('白天的窗玻璃 vs 墙面 ≥ 3:1（浅色玻璃要能从墙面上分出来）', () => {
    expect(contrastRatio(DAY_NIGHT_TOKENS.day.windowLight, DAY_NIGHT_TOKENS.day.wall)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});

describe('纪律：色值只此一份（world / hud 不得另抄）', () => {
  test('world 与 hud 的源码里没有昼夜 token 的字面色值', () => {
    const roots = ['src/world', 'src/hud'];
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__') continue;
          walk(full);
          continue;
        }
        if (full.endsWith('.ts') || full.endsWith('.css')) files.push(full);
      }
    };
    for (const root of roots) walk(path.join(REPO_ROOT, root));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8').toLowerCase();
      for (const mode of MODES) {
        for (const key of TOKEN_KEYS) {
          const hex = DAY_NIGHT_TOKENS[mode][key].slice(1).toLowerCase();
          if (source.includes(hex)) offenders.push(`${path.relative(REPO_ROOT, file)}:${hex}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
