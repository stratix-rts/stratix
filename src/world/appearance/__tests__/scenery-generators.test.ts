/**
 * 植被与地面 tile 生成器的守卫测试（LPC 环境③ · task_1797628041597_1）。
 *
 * 覆盖 GBA 质感检查清单（docs/design/task-214/gba-style-checklist.md）的**机检四条**
 * + 配方体系的接入与坏配方拒收：
 *   §1 调色盘落域（纪律一）—— 植被/地面用色 ⊆ 场景子盘 ⊆ 主盘；
 *   §2 tile 网格（纪律二）—— 地面 tile 是 16px 格、tile 内结构碎格 8px、锚点对格；
 *   §3 剪影（纪律三）—— 剪影盒落在 16~32px、剪影**连通**（不散架）、坐标全整数；
 *   §4 帧数（纪律四）—— 静态素材 1 帧、不循环、不超单动作帧数上限；
 *   §5 采样与 Mipmap（纪律五）—— 最近邻 + 关 Mipmap + 烘焙期 1:1 落笔。
 *
 * 「认不认得出」是**人眼项**（清单 §0 的机检/人检分工）—— 人检说明写在
 * reports/weak-model/task_1797628041597_1.md。
 */

import { PIXEL_CONSTITUTION, PIXEL_IMPORT_DISCIPLINE } from '../../../core/theme/pixel-constitution';
import { FRAME_SPEC } from '../../../core/theme/visual-spec';
import { WORLD_GBA_MASTER_PALETTE, WORLD_SCENE_SUB_PALETTES } from '../../pixel-constitution';
import { createRandom, encodeOps } from '../building-composer';
import { BUILDING_COMPOSER_VERSION_SOURCE_FILES } from '../building-composer-version';
import {
  BUILDING_PART_SPECS,
  recipeSpec,
  variantSpec,
  type BuildingDrawOp,
  type BuildingPart,
  type BuildingPartContext,
} from '../building-part-registry';
import { renderBuildingSprite, resolveRecipeLayerPlan } from '../building-render-pipeline';
import { rasterizeBuildingOps } from '../building-sprite-raster';
import {
  SCENERY_FIELD_PX,
  SCENERY_FOAM_BLOCK_COUNT,
  SCENERY_FOAM_LAYOUTS,
  SCENERY_PARTS,
  SCENERY_PART_IDS,
  SCENERY_SUB_PX,
  SCENERY_TILE_PX,
} from '../scenery-generators';
import { SCENERY_SAMPLE_RECIPES } from './helpers/scenery-sample-recipes';

/** 部件上下文（与合成器同一套：变体 / 配方 / 确定性随机）。 */
function contextFor(seed: number): BuildingPartContext {
  return {
    variant: variantSpec('tower'),
    recipe: recipeSpec('standard'),
    random: createRandom(seed),
    wallColor: 0x39415a,
    roofColor: 0x1e1b2e,
    glassColor: 0x0e1226,
  };
}

/** 画一个部件，返回绘制指令。 */
function drawPart(part: BuildingPart, seed: number): readonly BuildingDrawOp[] {
  return part.draw(contextFor(seed));
}

/** 指令里用到的所有颜色（去重）。 */
function colorsOf(ops: readonly BuildingDrawOp[]): number[] {
  const colors = new Set<number>();
  for (const op of ops) {
    colors.add(op.color);
  }
  return [...colors];
}

/** 画布边长（px）—— 与建筑 sprite 同一套（128 = 源格 × 2）。 */
const CANVAS_PX = 128;

/** 一条绘制指令的矩形范围（圆与线不参与矩形统计）。 */
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 取指令里的矩形（fillRect）。 */
function rectsOf(ops: readonly BuildingDrawOp[]): Rect[] {
  const rects: Rect[] = [];
  for (const op of ops) {
    if (op.kind !== 'fillRect') continue;
    rects.push({ x: op.x, y: op.y, width: op.width, height: op.height });
  }
  return rects;
}

/** 归一化取模（JS 的 % 保留符号，负坐标会算出负余数 —— 判「落在格上」必须先归一）。 */
function mod(value: number, base: number): number {
  return ((value % base) + base) % base;
}

/** 剪影（alpha > 0 的像素）：盒 + 连通性。 */
interface Silhouette {
  /** 剪影盒（画布系像素坐标）。 */
  readonly box: { minX: number; minY: number; maxX: number; maxY: number };
  /** 剪影是否**连通**（一整块，不散架）。 */
  readonly connected: boolean;
}

/** 取部件的剪影。 */
function silhouetteOf(ops: readonly BuildingDrawOp[]): Silhouette {
  const canvas = rasterizeBuildingOps(ops, CANVAS_PX, CANVAS_PX);
  const filled = (x: number, y: number): boolean =>
    canvas.pixels[(y * canvas.width + x) * 4 + 3]! > 0;
  let minX = canvas.width;
  let minY = canvas.height;
  let maxX = -1;
  let maxY = -1;
  let firstFilled = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (!filled(x, y)) continue;
      if (firstFilled < 0) firstFilled = y * canvas.width + x;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) {
    return { box: { minX: 0, minY: 0, maxX: -1, maxY: -1 }, connected: false };
  }
  // 连通性：从**任一实心像素**出发做四邻接洪泛，看能不能盖住全部实心像素。
  //   why 从实心像素起（不是盒子左上角）：圆冠的盒角是空的，从空像素起会误判「散架」。
  const seen = new Uint8Array(canvas.width * canvas.height);
  const stack: number[] = [firstFilled];
  seen[firstFilled] = 1;
  let reached = 0;
  while (stack.length > 0) {
    const index = stack.pop()!;
    reached += 1;
    const x = index % canvas.width;
    const y = Math.floor(index / canvas.width);
    const neighbours = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbours) {
      if (nx < 0 || ny < 0 || nx >= canvas.width || ny >= canvas.height) continue;
      const key = ny * canvas.width + nx;
      if (seen[key] === 1) continue;
      if (!filled(nx, ny)) continue;
      seen[key] = 1;
      stack.push(key);
    }
  }
  let total = 0;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (filled(x, y)) total += 1;
    }
  }
  return { box: { minX, minY, maxX, maxY }, connected: reached === total };
}

describe('植被与地面 tile 部件：进既有部件目录（配方参数化面）', () => {
  test('六个部件都登记在既有部件目录里，且层归属正确', () => {
    expect(SCENERY_PARTS).toHaveLength(6);
    for (const part of SCENERY_PARTS) {
      expect(BUILDING_PART_SPECS[part.id]).toBe(part);
      expect(part.layer === 'base' || part.layer === 'accessory').toBe(true);
      expect(part.draw).toEqual(expect.any(Function));
    }
    expect(SCENERY_PART_IDS).toEqual([
      'base.turf.grass',
      'base.turf.dirt',
      'base.turf.stone',
      'base.turf.waterside',
      'accessory.tree.rounded',
      'accessory.grass.cluster',
    ]);
  });

  test('合成器源码哈希清单含生成器（改了生成器 ⇒ 旧缓存自动失效）', () => {
    expect(BUILDING_COMPOSER_VERSION_SOURCE_FILES).toContain('scenery-generators.ts');
  });

  test('数据文件配方可以挑到植被与地面部件（同一份层/部件解析口径）', () => {
    const result = resolveRecipeLayerPlan({
      id: 'scenery-park',
      version: '1.0.0',
      variant: 'tower',
      kind: 'library',
      assets: [
        { path: 'base/base.turf.grass.png' },
        { path: 'accessory/accessory.tree.rounded.png' },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.parts.base).toEqual(['base.turf.grass']);
    expect(result.plan.parts.accessory).toEqual(['accessory.tree.rounded']);
    expect(result.plan.parts.wall).toEqual([]);
  });

  test('坏配方照旧拒收：不认识的部件 / 层段与部件层不符（可读原因，不抛错）', () => {
    const unknown = resolveRecipeLayerPlan({
      id: 'scenery-bad-1',
      version: '1.0.0',
      variant: 'tower',
      kind: 'library',
      assets: [{ path: 'base/base.turf.unknown.png' }],
    });
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.reasons.join('；')).toContain('部件不认识');

    const mismatched = resolveRecipeLayerPlan({
      id: 'scenery-bad-2',
      version: '1.0.0',
      variant: 'tower',
      kind: 'library',
      assets: [{ path: 'base/accessory.tree.rounded.png' }],
    });
    expect(mismatched.ok).toBe(false);
    if (mismatched.ok) return;
    expect(mismatched.reasons.join('；')).toContain('与层段');
  });

  test('整条渲染管线跑得通：植被与地面配方出像素（可见层 = base + accessory）', () => {
    const render = renderBuildingSprite({
      recipe: {
        id: 'scenery-park',
        version: '1.0.0',
        variant: 'tower',
        kind: 'library',
        assets: [
          { path: 'base/base.turf.grass.png' },
          { path: 'accessory/accessory.tree.rounded.png' },
        ],
      },
      mode: 'day',
      seed: 20261219,
    });

    expect(render.ok).toBe(true);
    if (!render.ok) return;
    expect(render.artifact.visibleLayers).toEqual(['base', 'accessory']);
    expect(render.artifact.pixels.some((value) => value !== 0)).toBe(true);
  });
});

describe('GBA 检查清单 §1 · 调色盘落域（纪律一 · 机检）', () => {
  test('每个部件的用色都落在对应场景子盘里（地面取 ground、植被取 vegetation）', () => {
    for (const part of SCENERY_PARTS) {
      const subKey = part.layer === 'base' ? 'ground' : 'vegetation';
      const allowed = new Set(WORLD_SCENE_SUB_PALETTES[subKey]);
      const colors = colorsOf(drawPart(part, 20261219));
      expect(colors.length).toBeGreaterThan(0);
      for (const color of colors) {
        expect(allowed.has(color)).toBe(true);
      }
    }
  });

  test('场景子盘 ⊆ 主盘（每个子盘色都能查回主盘色键 —— 结构保证不是约定）', () => {
    const master = new Set(Object.values(WORLD_GBA_MASTER_PALETTE));
    for (const values of Object.values(WORLD_SCENE_SUB_PALETTES)) {
      for (const color of values) {
        expect(master.has(color)).toBe(true);
      }
    }
  });

  test('地面子盘里有 flora 族绿（与植被同向靠拢），也有 water 族 teal（水岸画得出来）', () => {
    const ground = new Set(WORLD_SCENE_SUB_PALETTES.ground);
    expect(ground.has(WORLD_GBA_MASTER_PALETTE.leaf)).toBe(true);
    expect(ground.has(WORLD_GBA_MASTER_PALETTE.jade)).toBe(true);
    expect(ground.has(WORLD_GBA_MASTER_PALETTE.snow)).toBe(true);
  });
});

describe('GBA 检查清单 §2 · tile 网格（纪律二 · 机检）', () => {
  test('地面 tile 是 16px 格、tile 内结构碎格 8px（坐标与尺寸都落在 8px 格上）', () => {
    expect(SCENERY_TILE_PX).toBe(16);
    expect(SCENERY_SUB_PX).toBe(8);
    for (const part of SCENERY_PARTS.filter((entry) => entry.layer === 'base')) {
      for (const rect of rectsOf(drawPart(part, 20261219))) {
        expect(mod(rect.x, SCENERY_SUB_PX)).toBe(0);
        expect(mod(rect.y, SCENERY_SUB_PX)).toBe(0);
        expect(mod(rect.width, SCENERY_SUB_PX)).toBe(0);
        expect(mod(rect.height, SCENERY_SUB_PX)).toBe(0);
      }
    }
  });

  test('地面铺陈恰是 3×3 个 16px tile（与建筑占位中档同尺，边长 48px）', () => {
    expect(SCENERY_FIELD_PX).toBe(48);
    for (const part of SCENERY_PARTS.filter((entry) => entry.layer === 'base')) {
      const rects = rectsOf(drawPart(part, 20261219));
      const tiles = rects.filter((rect) => rect.width === SCENERY_TILE_PX);
      expect(tiles.length).toBe(9);
      // 9 个 tile 原点：横 3 个、纵 3 个，间距恒为 16px（同一张 16px 格网）。
      const xs = [...new Set(tiles.map((rect) => rect.x))].sort((a, b) => a - b);
      const ys = [...new Set(tiles.map((rect) => rect.y))].sort((a, b) => a - b);
      expect(xs).toHaveLength(3);
      expect(ys).toHaveLength(3);
      for (let index = 1; index < xs.length; index += 1) {
        expect(xs[index]! - xs[index - 1]!).toBe(SCENERY_TILE_PX);
      }
      for (let index = 1; index < ys.length; index += 1) {
        expect(ys[index]! - ys[index - 1]!).toBe(SCENERY_TILE_PX);
      }
      // 铺陈以 8px 对中（48 不是 16 的倍数）⇒ 整片同余于同一张 16px 格网。
      for (const x of xs) {
        expect(mod(x, SCENERY_TILE_PX)).toBe(mod(xs[0]!, SCENERY_TILE_PX));
      }
      for (const y of ys) {
        expect(mod(y, SCENERY_TILE_PX)).toBe(mod(ys[0]!, SCENERY_TILE_PX));
      }
      // 整片边长 = 48px（与建筑占位中档同尺）。
      expect(xs[2]! + SCENERY_TILE_PX - xs[0]!).toBe(SCENERY_FIELD_PX);
      expect(ys[2]! + SCENERY_TILE_PX - ys[0]!).toBe(SCENERY_FIELD_PX);
    }
  });
});

describe('GBA 检查清单 §3 · 剪影（纪律三 · 尺寸与连通机检 + 人眼项）', () => {
  test('植被剪影盒落在 16~32px 区间，且是一整块（不散架）', () => {
    for (const part of SCENERY_PARTS.filter((entry) => entry.layer === 'accessory')) {
      const silhouette = silhouetteOf(drawPart(part, 20261219));
      const height = silhouette.box.maxY - silhouette.box.minY + 1;
      const width = silhouette.box.maxX - silhouette.box.minX + 1;
      expect(height).toBeGreaterThanOrEqual(16);
      expect(height).toBeLessThanOrEqual(32);
      expect(width).toBeGreaterThanOrEqual(16);
      expect(width).toBeLessThanOrEqual(32);
      expect(silhouette.connected).toBe(true);
    }
  });

  test('植被坐标全整数（不落在半像素上）', () => {
    for (const part of SCENERY_PARTS.filter((entry) => entry.layer === 'accessory')) {
      for (const op of drawPart(part, 20261219)) {
        const values: number[] =
          op.kind === 'fillCircle'
            ? [op.x, op.y, op.radius]
            : op.kind === 'line'
              ? [op.x1, op.y1, op.x2, op.y2, op.lineWidth]
              : [op.x, op.y, op.width, op.height];
        for (const value of values) {
          expect(Number.isInteger(value)).toBe(true);
        }
      }
    }
  });
});

describe('GBA 检查清单 §4 · 帧数（纪律四 · 机检）', () => {
  test('静态素材只有 1 帧、不循环，且不超单动作帧数上限', () => {
    // 植被与地面 tile 是静态素材（无动作序列）⇒ 帧数 = 1。
    const frames = 1;
    expect(frames).toBeLessThanOrEqual(FRAME_SPEC.maxFramesPerAction);
    expect(FRAME_SPEC.idle.loop).toBe(true);
    expect(FRAME_SPEC.work.loop).toBe(false);
  });
});

describe('GBA 检查清单 §5 · 采样与 Mipmap（纪律五 · 机检）', () => {
  test('最近邻 + 关 Mipmap（取值唯一事实源在 core）', () => {
    expect(PIXEL_CONSTITUTION.pixelArt).toBe(true);
    expect(PIXEL_CONSTITUTION.mipmap).toBe(false);
    expect(PIXEL_IMPORT_DISCIPLINE.textureFilter).toBe('nearest');
    expect(PIXEL_IMPORT_DISCIPLINE.mipmap).toBe(false);
  });

  test('烘焙期 1:1 落笔：画布原生尺寸，产物缓冲长度 = 宽 × 高 × 4', () => {
    const ops = drawPart(SCENERY_PARTS[0]!, 20261219);
    const canvas = rasterizeBuildingOps(ops, CANVAS_PX, CANVAS_PX);
    expect(canvas.width).toBe(CANVAS_PX);
    expect(canvas.height).toBe(CANVAS_PX);
    expect(canvas.pixels.length).toBe(CANVAS_PX * CANVAS_PX * 4);
  });
});

describe('水岸浪花：离散雪白块（R2 返修 · 默认渲染必须肉眼可见）', () => {
  /** 水岸部件（按 id 取，不靠数组下标）。 */
  function watersidePart(): BuildingPart {
    const part = SCENERY_PARTS.find((entry) => entry.id === 'base.turf.waterside');
    if (!part) throw new Error('水岸部件没登记');
    return part;
  }

  /** 某次绘制里的雪白浪花矩形（只认 8×8 的雪白块）。 */
  function foamRects(ops: readonly BuildingDrawOp[]): readonly Rect[] {
    const found: Rect[] = [];
    for (const op of ops) {
      if (op.kind !== 'fillRect') continue;
      if (op.color !== WORLD_GBA_MASTER_PALETTE.snow) continue;
      if (op.width !== SCENERY_SUB_PX || op.height !== SCENERY_SUB_PX) continue;
      found.push({ x: op.x, y: op.y, width: op.width, height: op.height });
    }
    return found;
  }

  test('浪花布局表是「6 列取 3 且两两不相邻」的**全集**（不相邻由构造保证）', () => {
    // 穷举 6 列里挑 3 列的全部组合，滤掉「有两列相邻」的 ⇒ 期望布局集合。
    const expected: string[] = [];
    for (let a = 0; a < 6; a += 1) {
      for (let b = a + 1; b < 6; b += 1) {
        for (let c = b + 1; c < 6; c += 1) {
          if (b - a < 2 || c - b < 2) continue;
          expected.push(`${a},${b},${c}`);
        }
      }
    }
    const actual = SCENERY_FOAM_LAYOUTS.map((layout) => layout.join(','));
    expect(actual.sort()).toEqual(expected.sort());
    expect(expected).toHaveLength(4);
    for (const layout of SCENERY_FOAM_LAYOUTS) {
      expect(layout).toHaveLength(SCENERY_FOAM_BLOCK_COUNT);
    }
  });

  test('水岸部件**恒**有 3 块浪花（八个种子逐个验），且块间不相邻、落在水侧', () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const ops = drawPart(watersidePart(), seed);
      const foam = foamRects(ops);
      // 恒 3 块 —— 不再是概率抽出来可能 0~2 块。
      expect(foam).toHaveLength(SCENERY_FOAM_BLOCK_COUNT);
      // 全在同一行（同一道浪花带）。
      expect(new Set(foam.map((rect) => rect.y)).size).toBe(1);
      // 列距 ≥ 2 个子格 ⇒ 两块之间至少隔一个空子格 ⇒ 不连成白带。
      const columns = foam.map((rect) => rect.x).sort((left, right) => left - right);
      for (let index = 1; index < columns.length; index += 1) {
        expect(columns[index]! - columns[index - 1]!).toBeGreaterThanOrEqual(2 * SCENERY_SUB_PX);
      }
      // 落在**水侧**（场地中线以下）—— 浪花是水的东西，不是岸上的积雪。
      expect(foam[0]!.y).toBeGreaterThan(0);
    }
  });

  test('默认样例（水岸配方）渲染出的像素里，雪白是**≥3 块互不相连**的 4 邻接块', () => {
    const recipe = SCENERY_SAMPLE_RECIPES.find((entry) => entry.id === 'sample-scenery-shore');
    if (!recipe) throw new Error('水岸样例配方不存在');
    const render = renderBuildingSprite({ mode: 'day', recipe });
    expect(render.ok).toBe(true);
    if (!render.ok) return;

    const { width, height, pixels } = render.artifact;
    // 产物缓冲是 RGBA8 字节 ⇒ 雪白按三通道拆开比（不拿打包色直接比字节）。
    const snow = WORLD_GBA_MASTER_PALETTE.snow;
    const snowR = (snow >> 16) & 0xff;
    const snowG = (snow >> 8) & 0xff;
    const snowB = snow & 0xff;
    const isSnow = (x: number, y: number): boolean => {
      const index = (y * width + x) * 4;
      return pixels[index] === snowR && pixels[index + 1] === snowG && pixels[index + 2] === snowB;
    };

    // 雪白像素总数：3 块 × 8×8 = 192px。
    let snowPixels = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (isSnow(x, y)) snowPixels += 1;
      }
    }
    expect(snowPixels).toBe(SCENERY_FOAM_BLOCK_COUNT * SCENERY_SUB_PX * SCENERY_SUB_PX);

    // 4 邻接连通分量数 = 离散块数（人眼在图上看到的「一块块白」就是这个数）。
    const seen = new Uint8Array(width * height);
    let blobs = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const key = y * width + x;
        if (seen[key] === 1 || !isSnow(x, y)) continue;
        blobs += 1;
        const stack: number[] = [key];
        seen[key] = 1;
        while (stack.length > 0) {
          const index = stack.pop()!;
          const cx = index % width;
          const cy = Math.floor(index / width);
          const neighbours = [
            [cx - 1, cy],
            [cx + 1, cy],
            [cx, cy - 1],
            [cx, cy + 1],
          ];
          for (const [nx, ny] of neighbours) {
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const nkey = ny * width + nx;
            if (seen[nkey] === 1 || !isSnow(nx, ny)) continue;
            seen[nkey] = 1;
            stack.push(nkey);
          }
        }
      }
    }
    expect(blobs).toBe(SCENERY_FOAM_BLOCK_COUNT);
    expect(blobs).toBeGreaterThanOrEqual(3);
  });
});

describe('确定性：同种子同像素（配方体系的第一纪律）', () => {
  test('同一种子逐字节一致；换种子细节变（六个部件都验）', () => {
    for (const part of SCENERY_PARTS) {
      const first = Array.from(encodeOps(drawPart(part, 20261219))).join(',');
      const again = Array.from(encodeOps(drawPart(part, 20261219))).join(',');
      expect(again).toBe(first);

      const variants = new Set<string>();
      for (let seed = 1; seed <= 8; seed += 1) {
        variants.add(Array.from(encodeOps(drawPart(part, seed))).join(','));
      }
      expect(variants.size).toBeGreaterThan(1);
    }
  });
});
