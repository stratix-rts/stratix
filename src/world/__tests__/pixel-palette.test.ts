/**
 * GBA 画风调色盘 world 侧门面的守卫测试（@since task_1797423991219_21）。
 *
 * 钉三件事：
 *   ① **引用同一性** —— world 门面转发的是 core 事实源的**同一份对象**（toBe），
 *      不是「值碰巧相等」的副本：改 core 不改 world（或反之）这里必红；
 *   ② 数字色换算正确（0xRRGGBB = hexToNumber(core 十六进制)），色值真相仍只有 core 一处；
 *   ③ 门面源码零色值字面量、零 phaser/hud import（同 world 门面既有纪律的写法）。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  FRAME_SPEC,
  GBA_MASTER_PALETTE,
  GBA_MASTER_PALETTE_BY_KEY,
  SCENE_SUB_PALETTES,
  SCENE_SUB_PALETTE_HEX,
  TILE_SPEC,
  hexToNumber,
} from '../../core/theme/visual-spec';
import {
  WORLD_GBA_MASTER_PALETTE,
  WORLD_GBA_STYLE_SPEC,
  WORLD_SCENE_SUB_PALETTES,
} from '../pixel-constitution';

describe('GBA 调色盘 world 门面 · 引用同一性', () => {
  test('转发的是 core 事实源的同一份对象（不是本地副本）', async () => {
    const core = await import('../../core/theme/visual-spec');
    const facade = await import('../pixel-constitution');
    expect(facade.GBA_MASTER_PALETTE).toBe(core.GBA_MASTER_PALETTE);
    expect(facade.GBA_MASTER_PALETTE_BY_KEY).toBe(core.GBA_MASTER_PALETTE_BY_KEY);
    expect(facade.SCENE_SUB_PALETTES).toBe(core.SCENE_SUB_PALETTES);
    expect(facade.SCENE_SUB_PALETTE_HEX).toBe(core.SCENE_SUB_PALETTE_HEX);
    expect(facade.TILE_SPEC).toBe(core.TILE_SPEC);
    expect(facade.FRAME_SPEC).toBe(core.FRAME_SPEC);
  });

  test('画风规格总表指向同一份图块 / 帧规格对象', () => {
    expect(WORLD_GBA_STYLE_SPEC.tile).toBe(TILE_SPEC);
    expect(WORLD_GBA_STYLE_SPEC.frames).toBe(FRAME_SPEC);
    expect(WORLD_GBA_STYLE_SPEC.master).toBe(WORLD_GBA_MASTER_PALETTE);
    expect(WORLD_GBA_STYLE_SPEC.subPalettes).toBe(WORLD_SCENE_SUB_PALETTES);
  });
});

describe('GBA 调色盘 world 门面 · 数字色换算', () => {
  test('主盘数字色逐条等于 core 十六进制换算（色值真相只有 core 一处）', () => {
    expect(Object.keys(WORLD_GBA_MASTER_PALETTE)).toHaveLength(
      GBA_MASTER_PALETTE.length
    );
    for (const swatch of GBA_MASTER_PALETTE) {
      expect(WORLD_GBA_MASTER_PALETTE[swatch.key]).toBe(hexToNumber(swatch.hex));
    }
  });

  test('子盘数字色 ⊆ 主盘数字色（场景里不许出现主盘之外的色）', () => {
    const masterNumbers = new Set(Object.values(WORLD_GBA_MASTER_PALETTE));
    for (const paletteKey of Object.keys(WORLD_SCENE_SUB_PALETTES) as (keyof typeof WORLD_SCENE_SUB_PALETTES)[]) {
      const numbers = WORLD_SCENE_SUB_PALETTES[paletteKey];
      expect(numbers).toHaveLength(SCENE_SUB_PALETTES[paletteKey].length);
      for (const colorNumber of numbers) {
        expect(masterNumbers.has(colorNumber)).toBe(true);
      }
    }
  });

  test('主盘与子盘的色键顺序稳定（渲染侧按序取色，顺序变了画面就变了）', () => {
    expect(GBA_MASTER_PALETTE.map((swatch) => swatch.key)).toEqual(
      Object.keys(GBA_MASTER_PALETTE_BY_KEY)
    );
    for (const paletteKey of Object.keys(SCENE_SUB_PALETTES) as (keyof typeof SCENE_SUB_PALETTES)[]) {
      expect(SCENE_SUB_PALETTE_HEX[paletteKey]).toEqual(
        SCENE_SUB_PALETTES[paletteKey].map(
          (colorKey) => GBA_MASTER_PALETTE_BY_KEY[colorKey].hex
        )
      );
    }
  });
});

describe('GBA 调色盘 world 门面 · 色值纪律（源码级）', () => {
  test('门面源码零色值字面量、零 phaser/hud import', () => {
    const source = readFileSync(
      join(__dirname, '..', 'pixel-constitution.ts'),
      'utf8'
    );
    // 色值字面量（'#rrggbb' 形态）一个都不许有 —— 色值真相只在 core。
    expect(source).not.toMatch(/['"`]#[0-9a-fA-F]{6}['"`]/);
    const importLines = source
      .split('\n')
      .filter((line) => line.startsWith('import ') || line.includes("} from '"));
    for (const line of importLines) {
      expect(line).not.toMatch(/phaser/i);
      expect(line).not.toMatch(/\/hud\b|from '\.\.\/hud|\.\.\/\.\.\/hud/);
    }
  });
});
