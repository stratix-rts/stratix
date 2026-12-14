/**
 * 像素宪法 world 侧门面的守卫测试（@since task_1797262065908_56，docs/PIXEL-CONSTITUTION.md）。
 *
 * 覆盖四件事：
 *   ① 整数缩放档合法性 —— 白名单五档全合规、非整数比（0.8）被拒且降级到最近整数比；
 *   ② 窗光昼/夜两套齐全 —— D7 权威口径「昼夜随系统 token 切换」，day/night 都在，
 *      未点亮玻璃底色各自跟随 DAY_NIGHT_TOKENS；
 *   ③ 四态窗光语义键齐全 —— progress/success/danger/cancelled 一个不许少；
 *   ④ 色值与 core token **同源** —— 断言的是「引用同一份」（toBe 引用同一性），
 *      而不是「值碰巧相等」：world 门面若哪天改成就地抄一份色值/白名单，这里必红。
 *
 * why 要钉引用同一性：宪法要消灭的病根就是「三层网格各走各的」「两份色值真相」。
 *   值相等可能是抄的（改 core 不改 world 照样绿），引用同一才是真的同源。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DAY_NIGHT_TOKENS,
  NEUTRAL_GRAY,
  PIXEL_CONSTITUTION,
  PIXEL_SCALE_ALLOWED,
  PIXEL_SCALE_TABLE,
  VISUAL_PALETTE,
  WINDOW_LIGHT_COLORS,
  WORLD_PALETTE,
  WORLD_PIXEL_GRID,
  WORLD_WINDOW_LIGHT_COLORS,
  WORLD_WINDOW_LIGHT_SPEC,
  WINDOW_LIGHT_STATES,
  isAllowedPixelScale,
  resolvePixelScale,
  validatePixelScale,
  worldWindowLightHex,
} from '../pixel-constitution';

describe('像素宪法 world 门面 · 整数缩放档', () => {
  test('白名单五档全部合规，且与 core 是同一份引用（不是抄的副本）', () => {
    expect(WORLD_PIXEL_GRID.scaleTable).toBe(PIXEL_SCALE_TABLE);
    expect(WORLD_PIXEL_GRID.allowedScales).toBe(PIXEL_SCALE_ALLOWED);
    expect(WORLD_PIXEL_GRID.scaleTable.map((entry) => entry.ratio)).toEqual([
      '1:3',
      '1:2',
      '1:1',
      '2:1',
      '3:1',
    ]);
    for (const scale of WORLD_PIXEL_GRID.allowedScales) {
      expect(isAllowedPixelScale(scale)).toBe(true);
    }
  });

  test('采样开关与源格边长引用 core 同一份取值', () => {
    expect(WORLD_PIXEL_GRID.version).toBe(PIXEL_CONSTITUTION.version);
    expect(WORLD_PIXEL_GRID.sourceCellPx).toBe(PIXEL_CONSTITUTION.sourceCellSize);
    expect(WORLD_PIXEL_GRID.pixelArt).toBe(PIXEL_CONSTITUTION.pixelArt);
    expect(WORLD_PIXEL_GRID.roundPixels).toBe(PIXEL_CONSTITUTION.roundPixels);
    expect(WORLD_PIXEL_GRID.degradation).toBe(PIXEL_CONSTITUTION.degradation);
    expect(WORLD_PIXEL_GRID.pixelArt).toBe(true);
    expect(WORLD_PIXEL_GRID.roundPixels).toBe(true);
  });

  test('非整数比（0.8 = 4:5）被拒绝并降级到最近的整数比 1:1', () => {
    expect(isAllowedPixelScale(0.8)).toBe(false);
    const verdict = validatePixelScale(0.8);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('0.8 不该被判为合规');
    expect(verdict.requested).toBe(0.8);
    expect(verdict.scale).toBe(1);
    expect(verdict.ratio).toBe('1:1');
    expect(resolvePixelScale(0.8)).toBe(1);
  });

  test('再导出的校验函数与 core 是同一个函数引用（门面只转发，不另写一份）', async () => {
    const core = await import('../../core/theme/pixel-constitution');
    const facade = await import('../pixel-constitution');
    expect(facade.isAllowedPixelScale).toBe(core.isAllowedPixelScale);
    expect(facade.validatePixelScale).toBe(core.validatePixelScale);
    expect(facade.resolvePixelScale).toBe(core.resolvePixelScale);
    expect(facade.pixelScaleRatioLabel).toBe(core.pixelScaleRatioLabel);
  });
});

describe('像素宪法 world 门面 · 窗光昼/夜两套', () => {
  test('昼/夜两套齐全（D7：昼夜随系统 token 切换，不许只落一套）', () => {
    expect(Object.keys(WORLD_WINDOW_LIGHT_SPEC).sort()).toEqual(['day', 'night']);
    for (const mode of ['day', 'night'] as const) {
      const spec = WORLD_WINDOW_LIGHT_SPEC[mode];
      expect(spec.unlitGlass).toBeTruthy();
      // 未点亮玻璃底色跟随 core 的昼夜 token（同值即同源 —— 值是字符串，引用同一性无意义）。
      expect(spec.unlitGlass).toBe(DAY_NIGHT_TOKENS[mode].windowLight);
    }
    // 昼 ≠ 夜（两套真的不同，不是同一份抄两遍）。
    expect(WORLD_WINDOW_LIGHT_SPEC.day.unlitGlass).not.toBe(
      WORLD_WINDOW_LIGHT_SPEC.night.unlitGlass
    );
  });

  test('四态窗光语义键齐全，且点亮态昼/夜共用 core 同一份对象', () => {
    expect([...WINDOW_LIGHT_STATES].sort()).toEqual([
      'cancelled',
      'danger',
      'progress',
      'success',
    ]);
    for (const mode of ['day', 'night'] as const) {
      const lit = WORLD_WINDOW_LIGHT_SPEC[mode].lit;
      // 引用同一性：lit 就是 core 的 WINDOW_LIGHT_COLORS 本体，不是本地副本。
      expect(lit).toBe(WINDOW_LIGHT_COLORS);
      expect(Object.keys(lit).sort()).toEqual([...WINDOW_LIGHT_STATES].sort());
    }
    // 语义锚点：琥珀=推进、翠绿=完成、绯红=失败、灰=取消（灰 = NEUTRAL_GRAY 唯一事实源）。
    expect(WINDOW_LIGHT_COLORS.progress).toBe(VISUAL_PALETTE.progress);
    expect(WINDOW_LIGHT_COLORS.success).toBe(VISUAL_PALETTE.success);
    expect(WINDOW_LIGHT_COLORS.danger).toBe(VISUAL_PALETTE.danger);
    expect(WINDOW_LIGHT_COLORS.cancelled).toBe(NEUTRAL_GRAY);
  });

  test('worldWindowLightHex：未点亮取玻璃底色，点亮取四态语义色（全部与 core 同值）', () => {
    expect(worldWindowLightHex('day')).toBe(DAY_NIGHT_TOKENS.day.windowLight);
    expect(worldWindowLightHex('night')).toBe(DAY_NIGHT_TOKENS.night.windowLight);
    expect(worldWindowLightHex('day', 'progress')).toBe(WINDOW_LIGHT_COLORS.progress);
    expect(worldWindowLightHex('night', 'cancelled')).toBe(
      WORLD_WINDOW_LIGHT_SPEC.night.lit.cancelled
    );
    expect(worldWindowLightHex('night', 'danger')).toBe(WINDOW_LIGHT_COLORS.danger);
  });

  test('非法模式 / 非法状态抛错，不静默兜底', () => {
    expect(() => worldWindowLightHex('dusk' as never)).toThrow(/unknown time mode/);
    expect(() => worldWindowLightHex('day', 'failed' as never)).toThrow(
      /unknown window light state/
    );
  });
});

describe('像素宪法 world 门面 · 色值同源纪律', () => {
  test('数字色门面与 core token 同源（WORLD_PALETTE / WORLD_WINDOW_LIGHT_COLORS 引用换算自 core）', () => {
    // 数字色 = hexToNumber(core token)：值必须对得上唯一事实源。
    expect(WORLD_PALETTE.progress).toBe(
      Number.parseInt(VISUAL_PALETTE.progress.replace('#', ''), 16)
    );
    expect(WORLD_WINDOW_LIGHT_COLORS.cancelled).toBe(
      Number.parseInt(NEUTRAL_GRAY.replace('#', ''), 16)
    );
    expect(WORLD_WINDOW_LIGHT_COLORS.progress).toBe(
      Number.parseInt(WINDOW_LIGHT_COLORS.progress.replace('#', ''), 16)
    );
  });

  test('门面源码零色值字面量、零 phaser/hud import（宪法条款八 + world 铁律）', () => {
    const source = readFileSync(
      join(__dirname, '..', 'pixel-constitution.ts'),
      'utf8'
    );
    // 色值字面量（'#rrggbb' 形态的十六进制）一个都不许有 —— 色值真相只在 core。
    expect(source).not.toMatch(/['"`]#[0-9a-fA-F]{6}['"`]/);
    // import 来源不许出现 phaser / hud（world 只认识 core 与 world 内部门面）。
    const importLines = source
      .split('\n')
      .filter((line) => line.startsWith('import ') || line.includes("} from '"));
    for (const line of importLines) {
      expect(line).not.toMatch(/phaser/i);
      expect(line).not.toMatch(/\/hud\b|from '\.\.\/hud|\.\.\/\.\.\/hud/);
    }
  });
});
