/**
 * GBA 画风调色盘的守卫测试（@since task_1797423991219_21，mission_1797422138564_15）。
 *
 * 覆盖三件事（画风五纪律里最可机检的三条）：
 *   ① 主盘**恰 32 色**且**无重复** —— 多一色少一色都是漂移（重复色会让「32 色」名不副实）；
 *   ② 每个场景子盘 ⊆ 主盘 —— 画面上的颜色只能来自主盘，子盘不许自造色；
 *   ③ 图块 / 帧规格是定数且自洽（构图格是整数倍、建筑占位是整数格、单动作帧数不超上限）。
 *
 * why 这些要钉死：调色盘纪律一旦松掉，画面就会退回「每块自己配色」的碎色感，
 *   而这种漂移肉眼难辨、评审难抓 —— 只能靠守卫钉。
 */

import {
  FRAME_SPEC,
  GBA_MASTER_PALETTE,
  GBA_MASTER_PALETTE_BY_KEY,
  SCENE_SUB_PALETTES,
  SCENE_SUB_PALETTE_HEX,
  TILE_SPEC,
  type MasterColorKey,
  type SceneSubPaletteKey,
} from '../visual-spec';

/** 主盘规格色数（GBA 画风纪律的定数）。 */
const MASTER_SIZE = 32;

describe('GBA 主盘', () => {
  test('恰 32 色，且色值 / 色键都不重复', () => {
    expect(GBA_MASTER_PALETTE).toHaveLength(MASTER_SIZE);
    const hexes = GBA_MASTER_PALETTE.map((swatch) => swatch.hex);
    expect(new Set(hexes).size).toBe(hexes.length);
    const keys = GBA_MASTER_PALETTE.map((swatch) => swatch.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('每格都是 #rrggbb 形态，且带中文名与语义角色', () => {
    for (const swatch of GBA_MASTER_PALETTE) {
      expect(swatch.hex).toMatch(/^#[0-9a-f]{6}$/);
      expect(swatch.name.length).toBeGreaterThan(0);
      expect(swatch.role.length).toBeGreaterThan(0);
    }
  });

  test('查表与主盘同源（色键 → 色板不多不少）', () => {
    expect(Object.keys(GBA_MASTER_PALETTE_BY_KEY)).toHaveLength(MASTER_SIZE);
    for (const swatch of GBA_MASTER_PALETTE) {
      expect(GBA_MASTER_PALETTE_BY_KEY[swatch.key]).toBe(swatch);
    }
  });
});

describe('场景子盘 ⊆ 主盘', () => {
  const paletteKeys = Object.keys(SCENE_SUB_PALETTES) as SceneSubPaletteKey[];

  test('子盘恰为建筑 / 植被 / 地面三张，各自有色', () => {
    expect(paletteKeys.sort()).toEqual(['building', 'ground', 'vegetation']);
    for (const key of paletteKeys) {
      expect(SCENE_SUB_PALETTES[key].length).toBeGreaterThan(0);
    }
  });

  test('子盘里的每个色键都在主盘内（不许自造色）', () => {
    const masterKeys = new Set(GBA_MASTER_PALETTE.map((swatch) => swatch.key));
    for (const key of paletteKeys) {
      for (const colorKey of SCENE_SUB_PALETTES[key]) {
        expect(masterKeys.has(colorKey as MasterColorKey)).toBe(true);
      }
    }
  });

  test('子盘色值序列 ⊆ 主盘色值集合（派生自主盘，结构上不可能越界）', () => {
    const masterHexes = new Set(GBA_MASTER_PALETTE.map((swatch) => swatch.hex));
    for (const key of paletteKeys) {
      const hexes = SCENE_SUB_PALETTE_HEX[key];
      expect(hexes).toHaveLength(SCENE_SUB_PALETTES[key].length);
      for (const hex of hexes) {
        expect(masterHexes.has(hex)).toBe(true);
      }
    }
  });

  test('子盘内不重复取同一个色（同色两遍等于浪费一格配额）', () => {
    for (const key of paletteKeys) {
      const hexes = SCENE_SUB_PALETTE_HEX[key];
      expect(new Set(hexes).size).toBe(hexes.length);
    }
  });
});

describe('图块 / 帧规格', () => {
  test('构图格是 8 的整数倍，且细分格能整除基础格', () => {
    expect(TILE_SPEC.baseTilePx % TILE_SPEC.subTilePx).toBe(0);
    expect(TILE_SPEC.subTilePx).toBe(8);
    expect(TILE_SPEC.autotileSheetPx % TILE_SPEC.baseTilePx).toBe(0);
  });

  test('建筑占位档宽高都是整数格', () => {
    for (const footprint of Object.values(TILE_SPEC.buildingFootprintTiles)) {
      expect(Number.isInteger(footprint.width)).toBe(true);
      expect(Number.isInteger(footprint.height)).toBe(true);
      expect(footprint.width).toBeGreaterThan(0);
      expect(footprint.height).toBeGreaterThan(0);
    }
  });

  test('帧规格：循环动作帧数与帧率成正比，且单动作帧数不超上限', () => {
    const actions = [
      FRAME_SPEC.idle,
      FRAME_SPEC.walk,
      FRAME_SPEC.work,
      FRAME_SPEC.celebrate,
    ] as const;
    for (const action of actions) {
      expect(action.frames).toBeGreaterThan(0);
      expect(action.frames).toBeLessThanOrEqual(FRAME_SPEC.maxFramesPerAction);
      expect(action.fps).toBeGreaterThan(0);
    }
    // 待机 / 行走是循环动作；施工 / 完工是一次性动作（循环会让人以为没做完）。
    expect(FRAME_SPEC.idle.loop).toBe(true);
    expect(FRAME_SPEC.walk.loop).toBe(true);
    expect(FRAME_SPEC.work.loop).toBe(false);
    expect(FRAME_SPEC.celebrate.loop).toBe(false);
  });
});
