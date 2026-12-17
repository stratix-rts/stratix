/**
 * 像素宪法 world 侧门面的守卫测试（@since task_1797262065908_56，docs/PIXEL-CONSTITUTION.md；
 *   @since task_1797470972526_41，**v2**：补「GBA 画风纪律五条」的 world 读面）。
 *
 * 覆盖五块：
 *   ① 整数缩放档合法性 —— 白名单五档全合规、非整数比（0.8）被拒且降级到最近整数比；
 *   ② 窗光昼/夜两套齐全 —— D7 权威口径「昼夜随系统 token 切换」，day/night 都在，
 *      未点亮玻璃底色各自跟随 DAY_NIGHT_TOKENS；
 *   ③ 四态窗光语义键齐全 —— progress/success/danger/cancelled 一个不许少；
 *   ④ 色值与 core token **同源** —— 断言的是「引用同一份」（toBe 引用同一性），
 *      而不是「值碰巧相等」：world 门面若哪天改成就地抄一份色值/白名单，这里必红。
 *   ⑤ 画风五纪律的 world 读面 —— 纪律常量与 core **同一份引用**，且战场侧的
 *      图块 / 帧规格确实落在纪律档位内（依据：纪律二 / 纪律四）。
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
  PIXEL_CONSTITUTION_RESOLUTIONS,
  PIXEL_DISCIPLINE_TABLE,
  PIXEL_SCALE_ALLOWED,
  PIXEL_SCALE_TABLE,
  PIXEL_STYLE_DISCIPLINES,
  VISUAL_PALETTE,
  WINDOW_LIGHT_COLORS,
  WORLD_GBA_MASTER_PALETTE,
  WORLD_GBA_STYLE_SPEC,
  WORLD_PALETTE,
  WORLD_PIXEL_GRID,
  WORLD_SCENE_SUB_PALETTES,
  WORLD_WINDOW_LIGHT_COLORS,
  WORLD_WINDOW_LIGHT_SPEC,
  WINDOW_LIGHT_STATES,
  isAllowedPixelScale,
  isFrameCountWithinDiscipline,
  isSilhouetteSizeCompliant,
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

  test('Mipmap 开关也引用 core 同一份取值（纪律五：导入铁律 —— 关 Mipmap）', () => {
    // 依据：纪律五（导入铁律）—— Nearest/Point 采样、关 Mipmap。
    expect(WORLD_PIXEL_GRID.mipmap).toBe(PIXEL_CONSTITUTION.mipmap);
    expect(WORLD_PIXEL_GRID.mipmap).toBe(false);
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
    // 依据：纪律一（调色盘）管的是**画风主盘**（场景色）；窗光走的是**语义色层**
    //   （task-214 硬约束「任务类型不占色相」），两层不混 —— 详见下一条偏差记账。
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

describe('像素宪法 world 门面 · 画风五纪律的战场读面', () => {
  test('纪律常量与 core 是同一份引用（world 侧只转发，不另写一份纪律）', async () => {
    const core = await import('../../core/theme/pixel-constitution');
    const facade = await import('../pixel-constitution');
    // 依据：纪律一~五 —— world 侧拿到的纪律表、纪律常量与判定函数都必须是 core 本体。
    expect(facade.PIXEL_DISCIPLINE_TABLE).toBe(core.PIXEL_DISCIPLINE_TABLE);
    expect(facade.PIXEL_STYLE_DISCIPLINES).toBe(core.PIXEL_STYLE_DISCIPLINES);
    expect(facade.PIXEL_CONSTITUTION_RESOLUTIONS).toBe(
      core.PIXEL_CONSTITUTION_RESOLUTIONS
    );
    expect(facade.isSilhouetteSizeCompliant).toBe(core.isSilhouetteSizeCompliant);
    expect(facade.isFrameCountWithinDiscipline).toBe(core.isFrameCountWithinDiscipline);
    // 门面读面挂在像素网格规范上（同一份对象引用）。
    expect(WORLD_PIXEL_GRID.disciplines).toBe(PIXEL_STYLE_DISCIPLINES);
  });

  test('纪律条目表在 world 侧仍是五条、编号 1~5', () => {
    expect(PIXEL_DISCIPLINE_TABLE).toHaveLength(5);
    expect(PIXEL_DISCIPLINE_TABLE.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5]);
  });

  test('纪律二 · 图块化：战场读面的构图格恰 16px，建筑占位是整数格', () => {
    // 依据：纪律二（图块化）—— 16×16 tile 构成。
    expect(WORLD_GBA_STYLE_SPEC.tile.baseTilePx).toBe(16);
    expect(WORLD_GBA_STYLE_SPEC.tile.baseTilePx % WORLD_GBA_STYLE_SPEC.tile.subTilePx).toBe(0);
    for (const footprint of Object.values(WORLD_GBA_STYLE_SPEC.tile.buildingFootprintTiles)) {
      expect(Number.isInteger(footprint.width)).toBe(true);
      expect(Number.isInteger(footprint.height)).toBe(true);
    }
  });

  test('纪律四 · 帧数：战场读面的 walk / idle 选档落在纪律档位内', () => {
    // 依据：纪律四（帧数）—— walk 4-6 帧 / idle 2-4 帧。
    expect(isFrameCountWithinDiscipline('walk', WORLD_GBA_STYLE_SPEC.frames.walk.frames)).toBe(
      true
    );
    expect(isFrameCountWithinDiscipline('idle', WORLD_GBA_STYLE_SPEC.frames.idle.frames)).toBe(
      true
    );
    // 循环 / 一次性语义不变（循环会让人以为动作没做完）。
    expect(WORLD_GBA_STYLE_SPEC.frames.idle.loop).toBe(true);
    expect(WORLD_GBA_STYLE_SPEC.frames.walk.loop).toBe(true);
    expect(WORLD_GBA_STYLE_SPEC.frames.work.loop).toBe(false);
    expect(WORLD_GBA_STYLE_SPEC.frames.celebrate.loop).toBe(false);
  });

  test('纪律三 · 剪影优先：16~32px 可读判定在 world 侧可用', () => {
    // 依据：纪律三（剪影优先）—— 角色 16~32px 轮廓可读。
    expect(isSilhouetteSizeCompliant(16)).toBe(true);
    expect(isSilhouetteSizeCompliant(32)).toBe(true);
    expect(isSilhouetteSizeCompliant(15)).toBe(false);
    expect(isSilhouetteSizeCompliant(33)).toBe(false);
  });

  test('纪律一 · 调色盘：战场数字色主盘 32 色，子盘 ⊆ 主盘（数字色层面）', () => {
    // 依据：纪律一（调色盘）—— 画面上只有主盘那 32 色，场景子盘不得自造色。
    const masterValues = Object.values(WORLD_GBA_MASTER_PALETTE);
    expect(masterValues).toHaveLength(32);
    const masterSet = new Set(masterValues);
    for (const [subPaletteKey, values] of Object.entries(WORLD_SCENE_SUB_PALETTES)) {
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) {
        expect(masterSet.has(value)).toBe(true);
      }
      expect(subPaletteKey.length).toBeGreaterThan(0);
    }
  });

  test('240×160 锚定作废的记账也随门面透出（world 侧不留分辨率锚定）', () => {
    // 依据：owner 2026-12-15 更正 —— 240×160 分辨率锚定条作废，web 画布分辨率维持现状。
    const retired = PIXEL_CONSTITUTION_RESOLUTIONS.find(
      (entry) => entry.id === 'resolution-anchor-240x160',
    );
    expect(retired?.status).toBe('retired');
    // 门面里同样不许出现画布分辨率字段。
    for (const key of Object.keys(WORLD_PIXEL_GRID)) {
      expect(key).not.toMatch(/width|height|resolution|canvas/i);
    }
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
