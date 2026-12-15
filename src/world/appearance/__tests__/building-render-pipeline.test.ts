import { WORLD_TIME_TOKENS } from '../../theme';
import { WORLD_PIXEL_GRID } from '../../pixel-constitution';
import {
  renderBuildingSprite,
  resolveRecipeLayerPlan,
  type BuildingSpriteRequest,
} from '../building-render-pipeline';
import { BUILDING_SAMPLE_RECIPES } from './helpers/building-sample-recipes';
import {
  BUILDING_SPRITE_ORIGIN,
  BUILDING_SPRITE_SIZE,
} from '../building-sprite-raster';
import { encodeBuildingSpritePng } from '../building-sprite-png';
import { isAllowedPixelScale } from '../../../core/theme/pixel-constitution';

const LIBRARY = BUILDING_SAMPLE_RECIPES[0]!;

function request(over: Partial<BuildingSpriteRequest> = {}): BuildingSpriteRequest {
  return {
    recipe: LIBRARY,
    mode: 'day',
    ...over,
  };
}

function renderOk(over: Partial<BuildingSpriteRequest> = {}) {
  const result = renderBuildingSprite(request(over));
  if (!result.ok) {
    throw new Error(`渲染被拒：${result.reasons.join('；')}`);
  }
  return result.artifact;
}

function pixelAt(artifact: { width: number; pixels: Uint8Array }, x: number, y: number): number[] {
  const offset = (y * artifact.width + x) * 4;
  return [
    artifact.pixels[offset]!,
    artifact.pixels[offset + 1]!,
    artifact.pixels[offset + 2]!,
    artifact.pixels[offset + 3]!,
  ];
}

function rgb(color: number): [number, number, number] {
  return [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];
}

describe('建筑渲染管线：配方 → 部件 → 像素 → 产物', () => {
  test('合法配方渲染出产物，画布与层产物齐全', () => {
    const artifact = renderOk();

    expect(artifact.width).toBe(BUILDING_SPRITE_SIZE);
    expect(artifact.height).toBe(BUILDING_SPRITE_SIZE);
    expect(artifact.layers).toHaveLength(6);
    expect(artifact.visibleLayers).toEqual(['base', 'wall', 'openings', 'roof']);
    expect(artifact.pixels.length).toBe(
      artifact.width * artifact.height * 4
    );
    // 真的有像素画出来（不是空画布）。
    let opaque = 0;
    for (let index = 3; index < artifact.pixels.length; index += 4) {
      if (artifact.pixels[index]! > 0) opaque += 1;
    }
    expect(opaque).toBeGreaterThan(100);
  });

  test('逐层取部件：素材引用清单 = 层/部件清单', () => {
    const artifact = renderOk();
    const ids = artifact.layers.map((entry) => entry.layer);
    expect(ids).toEqual(['base', 'wall', 'openings', 'roof', 'accessory', 'status']);

    const plan = resolveRecipeLayerPlan(LIBRARY);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.plan.parts.base).toEqual(['base.plot']);
    expect(plan.plan.parts.wall).toEqual(['wall.shell']);
    expect(plan.plan.parts.openings).toEqual(['openings.grid']);
    expect(plan.plan.parts.roof).toEqual(['roof.cap', 'roof.antenna']);
    expect(plan.plan.parts.accessory).toEqual([]);
  });

  test('窗阵使用统一环境色，不承载四种任务状态', () => {
    const artifact = renderOk();
    const positions: Array<[number, number]> = [
      [-14, -30], [6, -30], [-14, -14], [6, -14], [-14, 2], [6, 2],
    ];
    for (const [x, y] of positions) {
      const [r, g, b] = pixelAt(
        artifact,
        x + BUILDING_SPRITE_ORIGIN.x + 2,
        y + BUILDING_SPRITE_ORIGIN.y + 2
      );
      expect([r, g, b]).toEqual(rgb(WORLD_TIME_TOKENS.day.windowLight));
    }
    const night = renderOk({ mode: 'night' });
    const [r, g, b] = pixelAt(
      night,
      -14 + BUILDING_SPRITE_ORIGIN.x + 2,
      -30 + BUILDING_SPRITE_ORIGIN.y + 2
    );
    expect([r, g, b]).not.toEqual(rgb(WORLD_TIME_TOKENS.day.windowLight));
  });
});

describe('建筑渲染管线：确定性', () => {
  test('同配方 + 同版本 ⇒ 逐字节一致的产物（两次渲染、两个请求）', () => {
    const left = renderOk();
    const right = renderBuildingSprite(request());
    expect(right.ok).toBe(true);
    if (!right.ok) return;

    expect(right.artifact.bytes).toEqual(left.bytes);
    expect(right.artifact.key).toBe(left.key);
    for (let index = 0; index < left.layers.length; index += 1) {
      expect(right.artifact.layers[index]!.bytes).toEqual(left.layers[index]!.bytes);
    }
  });

  test('PNG 编码同像素 ⇒ 同字节（文件态也是确定的）', () => {
    const artifact = renderOk();
    const first = encodeBuildingSpritePng(artifact.width, artifact.height, artifact.pixels);
    const second = encodeBuildingSpritePng(artifact.width, artifact.height, artifact.pixels);
    expect(second).toEqual(first);
    // PNG 签名 + IHDR/IDAT/IEND 段齐全。
    expect(Array.from(first.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(Buffer.from(first).includes(Buffer.from('IHDR'))).toBe(true);
    expect(Buffer.from(first).includes(Buffer.from('IDAT'))).toBe(true);
    expect(Buffer.from(first).includes(Buffer.from('IEND'))).toBe(true);
  });

  test('换种子 ⇒ 像素变（程序化细节是种子决定的）', () => {
    const left = renderOk({ seed: 1 });
    const right = renderOk({ seed: 2 });
    expect(right.bytes).not.toEqual(left.bytes);
  });
});

describe('建筑渲染管线：配方版本参与产物键', () => {
  test('版本变 ⇒ 产物键变（⇒ 旧产物自动作废重算）', () => {
    const base = renderOk({ recipe: { ...LIBRARY, version: '1.0.0' } });
    const bumped = renderOk({ recipe: { ...LIBRARY, version: '1.0.1' } });

    expect(bumped.key).not.toBe(base.key);
    expect(bumped.key).toContain('1.0.1');
    expect(base.key).toContain('1.0.0');
    // 版本只管「要不要重算」，不凭空改长相：像素一致是正常的（重算结果相同）。
    expect(bumped.bytes).toEqual(base.bytes);
  });

  test('配方 id / 版本不同 ⇒ 键不同；同一份输入 ⇒ 键稳定', () => {
    const one = renderOk();
    const two = renderOk();
    expect(two.key).toBe(one.key);
    expect(one.key.split('__')).toHaveLength(3);
  });
});

describe('建筑渲染管线：坏配方拒收', () => {
  test.each([
    ['缺版本号', { ...LIBRARY, version: undefined }, 'version'],
    ['版本不是 semver', { ...LIBRARY, version: '1.0' }, 'version'],
    ['kind 超词表', { ...LIBRARY, kind: 'general' }, 'kind'],
    ['变体不认识', { ...LIBRARY, variant: 'castle' }, 'variant'],
    ['素材清单为空', { ...LIBRARY, assets: [] }, 'assets'],
    ['路径不是 <层>/<部件>.png', { ...LIBRARY, assets: [{ path: 'a/b/c.png' }] }, '层'],
    ['层段不认识', { ...LIBRARY, assets: [{ path: 'roofx/roof.cap.png' }] }, '层段不认识'],
    ['部件不认识', { ...LIBRARY, assets: [{ path: 'roof/roof.unknown.png' }] }, '部件不认识'],
    ['部件层不符', { ...LIBRARY, assets: [{ path: 'roof/base.plot.png' }] }, '不符'],
    ['引用重复', { ...LIBRARY, assets: [{ path: 'roof/roof.cap.png' }, { path: 'roof/roof.cap.png' }] }, '重复'],
    ['非对象', 42, '必须是对象'],
  ] as const)('坏配方：%s ⇒ 拒收（不抛错，给可读原因）', (_label, recipe, expected) => {
    const result = renderBuildingSprite(request({ recipe }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.reasons.join('；')).toContain(expected);
  });

  test('坏配方不产出任何像素（不落半成品）', () => {
    const result = renderBuildingSprite(request({ recipe: { ...LIBRARY, version: 'x' } }));
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('artifact');
  });
});

describe('建筑渲染管线：像素宪法常量约束', () => {
  test('画布边长对齐世界像素网格（源格边长的整数倍）', () => {
    expect(BUILDING_SPRITE_SIZE % WORLD_PIXEL_GRID.sourceCellPx).toBe(0);
    expect(BUILDING_SPRITE_SIZE).toBe(WORLD_PIXEL_GRID.sourceCellPx * 2);
  });

  test('渲染倍率 1:1 且在整数比白名单内（不缩放、不重采样）', () => {
    expect(isAllowedPixelScale(1)).toBe(true);
    expect(WORLD_PIXEL_GRID.pixelArt).toBe(true);
  });

  test('原点与全部绘制位置都落在整数像素上（roundPixels）', () => {
    expect(Number.isInteger(BUILDING_SPRITE_ORIGIN.x)).toBe(true);
    expect(Number.isInteger(BUILDING_SPRITE_ORIGIN.y)).toBe(true);

    const artifact = renderOk();
    for (const layer of artifact.layers) {
      for (const op of layer.ops) {
        const positions: number[] =
          op.kind === 'fillRect' || op.kind === 'strokeRect'
            ? [op.x, op.y]
            : op.kind === 'fillCircle'
              ? [op.x, op.y]
              : [op.x1, op.y1, op.x2, op.y2];
        for (const position of positions) {
          expect(Number.isInteger(position)).toBe(true);
        }
      }
    }
  });

  test('像素只落在画布内（光栅器裁剪，不越界）', () => {
    const artifact = renderOk();
    expect(artifact.pixels.length).toBe(artifact.width * artifact.height * 4);
    // 建筑局部坐标 [-24, 24] × [-24, 24] 的地块完全在画布内。
    expect(BUILDING_SPRITE_ORIGIN.x - 24).toBeGreaterThanOrEqual(0);
    expect(BUILDING_SPRITE_ORIGIN.x + 24).toBeLessThanOrEqual(artifact.width);
  });
});

describe('建筑渲染管线：可见层只由配方决定', () => {
  test('配方只含地块、窗与脚手架时，不画楼身与屋顶', () => {
    const artifact = renderOk({
      recipe: {
        ...LIBRARY,
        assets: [
          { path: 'base/base.plot.png' },
          { path: 'openings/openings.grid.png' },
          { path: 'accessory/accessory.scaffold.png' },
        ],
      },
    });

    expect(artifact.visibleLayers).toEqual(['base', 'openings', 'accessory']);
    expect(artifact.layers.find((entry) => entry.layer === 'wall')!.ops).toEqual([]);
    expect(artifact.layers.find((entry) => entry.layer === 'roof')!.ops).toEqual([]);
    const roofRow = BUILDING_SPRITE_ORIGIN.y - 48;
    const [r, g, b, a] = pixelAt(artifact, BUILDING_SPRITE_ORIGIN.x, roofRow);
    expect(a).toBe(0);
    expect([r, g, b]).toEqual([0, 0, 0]);
  });

  test('请求没有隐藏态或任务相位入口，同配方始终产出同一可见层', () => {
    const first = renderOk();
    const second = renderOk();
    expect(request()).not.toHaveProperty('state');
    expect(request()).not.toHaveProperty('windowLights');
    expect(second.visibleLayers).toEqual(first.visibleLayers);
    expect(second.bytes).toEqual(first.bytes);
  });
});
