/**
 * 集成测试：单位形象精灵源（app/services/unit-sprite-source.ts）。
 * 覆盖：合成 → 裁出**五组行**（walk / idle / emote / hurt / sit）、逐组判空、
 *   合成失败降级返 null、并发请求串行化（共用画布不互踩）。
 *
 * 边界说明：这里只测"服务这一侧"的编排逻辑 —— 合成器与注册表都是**假实现**，
 *   真素材（1.3G LPC）的画面效果归 task_029 的实机手测。
 *
 * @since mission_1796651148231_6：精灵带从 8 行（walk + idle）扩到 17 行（五组），
 *   并如实报出**哪些组真的有帧**（素材缺某个动画时那一组是空的）。
 */

import { createFakeCanvas } from '../../world/appearance/__tests__/helpers/fakes';
import type { CharacterComposer } from '../../world/appearance/character-composer';
import { ANIMATION_OFFSETS, FRAME_SIZE } from '../../world/appearance/constants';
import type { PartRegistry } from '../../world/appearance/part-registry';
import {
  UNIT_BAND_LAYOUT,
  UNIT_FRAME_GROUPS,
  UNIT_SHEET_COLUMNS,
  UNIT_SHEET_ROWS,
} from '../../world/objects/unit-sprite-sheet';
import { createUnitSpriteSource } from '../services/unit-sprite-source';

/** 假注册表：记录调用，返回固定的默认部位与解析结果。 */
function createFakeRegistry(): PartRegistry & {
  loadMetadata: jest.Mock;
  getDefaultSelections: jest.Mock;
  resolveSelections: jest.Mock;
} {
  const loadMetadata = jest.fn(async () => undefined);
  const getDefaultSelections = jest.fn(() => ({
    shadow: { itemId: 'shadow', variant: 'shadow' },
    body: { itemId: 'body', variant: 'light' },
  }));
  const resolveSelections = jest.fn(() => ({
    hair: { itemId: 'hair', variant: 'black' },
  }));
  return { loadMetadata, getDefaultSelections, resolveSelections } as unknown as PartRegistry & {
    loadMetadata: jest.Mock;
    getDefaultSelections: jest.Mock;
    resolveSelections: jest.Mock;
  };
}

/** 假合成器：返回一张假精灵表；可注入失败与并发观测。 */
function createFakeComposer(options: {
  fail?: boolean;
  /** 并发观测：合成期间同时在跑几个。 */
  track?: { current: number; max: number };
} = {}): CharacterComposer & { composeCharacter: jest.Mock } {
  const fake = createFakeCanvas();
  const composeCharacter = jest.fn(async () => {
    if (options.track) {
      options.track.current += 1;
      options.track.max = Math.max(options.track.max, options.track.current);
    }
    // 让出一次事件循环：真的在异步画图（并发观测才有意义）。
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (options.track) options.track.current -= 1;
    if (options.fail) throw new Error('合成炸了');
    return { canvas: fake.canvas, parts: [], credits: [] };
  });
  return { composeCharacter } as unknown as CharacterComposer & { composeCharacter: jest.Mock };
}

const APPEARANCE = { bodyType: 'male' as const, parts: { hair: 'black' } };

/**
 * 造一批**能读像素**的假画布（普通假画布没有 getImageData，判不了空白）。
 * why 需要：判"某一组行是不是全空"是这次的关键分支（素材缺某个动画）。
 *
 * @param options.blankGroups 那几组行全透明；不填 = 全都有内容。
 */
function createPixelCanvasFactory(options: { blankGroups?: readonly string[] } = {}): {
  createCanvas: () => HTMLCanvasElement;
  canvases: HTMLCanvasElement[];
} {
  const canvases: HTMLCanvasElement[] = [];
  const content = new Uint8ClampedArray([0, 0, 0, 255]);
  const blank = new Uint8ClampedArray([0, 0, 0, 0]);
  const blankRows = new Set<number>();
  for (const slot of UNIT_BAND_LAYOUT) {
    if (!options.blankGroups?.includes(slot.group.key)) continue;
    for (let row = 0; row < slot.rows; row += 1) blankRows.add(slot.startRow + row);
  }
  const createCanvas = (): HTMLCanvasElement => {
    const ctx = {
      drawImage: jest.fn(),
      clearRect: jest.fn(),
      imageSmoothingEnabled: true,
      // 按读取区域判空白：命中"空组"的行返回透明数据。
      getImageData: jest.fn((_x: number, y: number) => ({
        data: blankRows.has(Math.floor(y / FRAME_SIZE)) ? blank : content,
      })),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: jest.fn(() => ctx),
      toDataURL: jest.fn(() => 'data:image/png;base64,STUB'),
    } as unknown as HTMLCanvasElement;
    canvases.push(canvas);
    return canvas;
  };
  return { createCanvas, canvases };
}

describe('单位形象精灵源（app 层实现）', () => {
  test('合成后裁出五组行（宽度 = 精灵带列数 × 64，高 = 17 × 64）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const band = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);

    expect(result).not.toBeNull();
    expect(result?.canvas.width).toBe(UNIT_SHEET_COLUMNS * FRAME_SIZE);
    expect(result?.canvas.height).toBe(UNIT_SHEET_ROWS * FRAME_SIZE);
    // 五组行都裁到了（每组从它在整精灵表里的行偏移起裁，落到带里的自己的行段）。
    for (const slot of UNIT_BAND_LAYOUT) {
      const sourceWidth = slot.columns * FRAME_SIZE;
      const sourceHeight = slot.rows * FRAME_SIZE;
      expect(band.drawImage).toHaveBeenCalledWith(
        expect.anything(),
        0,
        ANIMATION_OFFSETS[slot.group.animation],
        sourceWidth,
        sourceHeight,
        0,
        slot.startRow * FRAME_SIZE,
        sourceWidth,
        sourceHeight
      );
    }
    // 合成时五组动画都要合成（一次合成完 —— 分批等于把取图开销乘一遍）。
    expect(composer.composeCharacter).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        animations: UNIT_FRAME_GROUPS.map((group) => group.animation),
      })
    );
  });

  test('五组都有内容 ⇒ 报出的可用分组就是五组（渲染层据此注册五组帧）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const { createCanvas } = createPixelCanvasFactory();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);

    expect(result).not.toBeNull();
    expect(result?.groups).toEqual(['walk', 'idle', 'emote', 'hurt', 'sit']);
    expect(result?.canvas.height).toBe(UNIT_SHEET_ROWS * FRAME_SIZE);
  });

  test('素材缺某组动画（那一组全空）⇒ 如实报出缺哪组，其余照常用', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    // 老缓存带的典型形态：只有走路与 idle（emote / hurt / sit 是空的）。
    const { createCanvas } = createPixelCanvasFactory({ blankGroups: ['emote', 'hurt', 'sit'] });

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);

    expect(result).not.toBeNull();
    expect(result?.groups).toEqual(['walk', 'idle']);
  });

  test('连走路行都空 ⇒ 返 null（回落占位形象，不贴一张看不见的图）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const { createCanvas } = createPixelCanvasFactory({
      blankGroups: UNIT_FRAME_GROUPS.map((group) => group.key),
    });

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);
    expect(result).toBeNull();
  });

  test('合成前先等素材元数据就绪（没有元数据就没有部位可选）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const band = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
    });

    await source.loadWalkBand('character_1', APPEARANCE);

    expect(registry.loadMetadata).toHaveBeenCalled();
    expect(registry.getDefaultSelections).toHaveBeenCalledWith('male');
    expect(registry.resolveSelections).toHaveBeenCalledWith(APPEARANCE);
    expect(composer.composeCharacter).toHaveBeenCalledTimes(1);
  });

  test('合成失败 → 返 null（渲染侧回落到占位形体，不炸战场）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer({ fail: true });
    const band = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);
    expect(result).toBeNull();
  });

  test('运行时优先读烘焙缓存图（有缓存就不合成 —— task_195 / CP-01）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const band = createFakeCanvas();
    const cachedSheet = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
      loadCachedSheet: async () => cachedSheet.canvas,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);

    expect(result).not.toBeNull();
    // 缓存整图被裁成精灵带，**没有**再走一遍合成。
    expect(composer.composeCharacter).not.toHaveBeenCalled();
    const walkSlot = UNIT_BAND_LAYOUT.find((slot) => slot.group.key === 'walk');
    expect(walkSlot).toBeDefined();
    expect(band.drawImage).toHaveBeenCalledWith(
      cachedSheet.canvas,
      0,
      ANIMATION_OFFSETS.walk,
      (walkSlot?.columns ?? 0) * FRAME_SIZE,
      (walkSlot?.rows ?? 0) * FRAME_SIZE,
      0,
      0,
      (walkSlot?.columns ?? 0) * FRAME_SIZE,
      (walkSlot?.rows ?? 0) * FRAME_SIZE
    );
  });

  test('没有缓存图 ⇒ 落回现状的直合成（静默降级，用户无感知）', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const band = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
      loadCachedSheet: async () => null,
    });

    const result = await source.loadWalkBand('character_1', APPEARANCE);

    expect(result).not.toBeNull();
    expect(composer.composeCharacter).toHaveBeenCalledTimes(1);
  });

  test('并发请求串行执行（合成共用一张画布，同时跑会互踩画面）', async () => {
    const registry = createFakeRegistry();
    const track = { current: 0, max: 0 };
    const composer = createFakeComposer({ track });
    const band = createFakeCanvas();

    const source = createUnitSpriteSource({
      registry,
      composer,
      createCanvas: () => band.canvas,
    });

    await Promise.all([
      source.loadWalkBand('character_1', APPEARANCE),
      source.loadWalkBand('character_2', APPEARANCE),
    ]);

    expect(track.max).toBe(1);
    expect(composer.composeCharacter).toHaveBeenCalledTimes(2);
  });
});
