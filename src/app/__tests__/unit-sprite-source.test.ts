/**
 * 集成测试：单位形象精灵源（app/services/unit-sprite-source.ts）。
 * 覆盖：合成 → 裁出走路 4 行、合成失败降级返 null、并发请求串行化（共用画布不互踩）。
 *
 * 边界说明：这里只测"服务这一侧"的编排逻辑 —— 合成器与注册表都是**假实现**，
 *   真素材（1.3G LPC）的画面效果归 task_029 的实机手测。
 */

import { createFakeCanvas } from '../../world/appearance/__tests__/helpers/fakes';
import type { CharacterComposer } from '../../world/appearance/character-composer';
import { ANIMATION_OFFSETS, DEFAULT_ANIMATION, FRAME_SIZE } from '../../world/appearance/constants';
import type { PartRegistry } from '../../world/appearance/part-registry';
import { UNIT_BAND_WALK_ROWS, UNIT_SHEET_COLUMNS, UNIT_SHEET_ROWS } from '../../world/objects/unit-sprite-sheet';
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

/** 精灵带里走路那几行的高度（像素）。 */
const WALK_ROWS_HEIGHT = UNIT_BAND_WALK_ROWS * FRAME_SIZE;

/**
 * 造一批**能读像素**的假画布（普通假画布没有 getImageData，判不了空白）。
 * why 需要：判"idle 那几行是不是全空"是这次的关键分支（旧缓存回落）。
 *
 * @param options.blankIdle true = idle 那几行全透明；false = 全都有内容。
 */
function createPixelCanvasFactory(options: { blankIdle?: boolean } = {}): {
  createCanvas: () => HTMLCanvasElement;
  canvases: HTMLCanvasElement[];
} {
  const canvases: HTMLCanvasElement[] = [];
  const content = new Uint8ClampedArray([0, 0, 0, 255]);
  const blank = new Uint8ClampedArray([0, 0, 0, 0]);
  const createCanvas = (): HTMLCanvasElement => {
    const ctx = {
      drawImage: jest.fn(),
      clearRect: jest.fn(),
      imageSmoothingEnabled: true,
      // 按读取区域判空白：idle 那几行（y ≥ 走路行高度）可单独为空。
      getImageData: jest.fn((_x: number, y: number) => ({
        data: options.blankIdle && y >= WALK_ROWS_HEIGHT ? blank : content,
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
  test('合成后裁出走路 4 行 + idle 4 行（宽度 = 走路列数 × 64，高 = 8 × 64）', async () => {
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
    expect(result?.width).toBe(UNIT_SHEET_COLUMNS * FRAME_SIZE);
    expect(result?.height).toBe(UNIT_SHEET_ROWS * FRAME_SIZE);
    // 裁剪的源区域从走路动画的行偏移开始（不是从精灵表顶部）。
    expect(band.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      ANIMATION_OFFSETS[DEFAULT_ANIMATION],
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      WALK_ROWS_HEIGHT,
      0,
      0,
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      WALK_ROWS_HEIGHT
    );
    // 下半 4 行从 idle 动画的行偏移起裁（站着不迈步时播的就是这几行）。
    expect(band.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      ANIMATION_OFFSETS.idle,
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      WALK_ROWS_HEIGHT,
      0,
      WALK_ROWS_HEIGHT,
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      WALK_ROWS_HEIGHT
    );
    // 合成时走路与 idle 两个动画都要合成。
    expect(composer.composeCharacter).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ animations: [DEFAULT_ANIMATION, 'idle'] })
    );
  });

  test('裁出的带高 8 行 ⇒ 带里含 idle 帧（渲染层据此注册 idle 帧名）', async () => {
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
    // 8 行 = 走路 4 行 + idle 4 行 ⇒ 渲染层能给第 4–7 行注册 idle 帧。
    expect(result?.height).toBe(UNIT_SHEET_ROWS * FRAME_SIZE);
    expect(result?.height).toBeGreaterThan(WALK_ROWS_HEIGHT);
  });

  test('缓存整图下半空白（旧缓存没有 idle 行）⇒ 只交出走路 4 行', async () => {
    const registry = createFakeRegistry();
    const composer = createFakeComposer();
    const { createCanvas } = createPixelCanvasFactory({ blankIdle: true });
    const cachedSheet = createFakeCanvas();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const source = createUnitSpriteSource({
        registry,
        composer,
        createCanvas,
        loadCachedSheet: async () => cachedSheet.canvas,
      });

      const result = await source.loadWalkBand('character_1', APPEARANCE);

      // 交出的画布只有走路 4 行（= 今天的行为）—— 不交出下半空白的 8 行。
      expect(result?.height).toBe(WALK_ROWS_HEIGHT);
      expect(result?.height).toBe(4 * FRAME_SIZE);
      // 走的是缓存路径，没重新合成。
      expect(composer.composeCharacter).not.toHaveBeenCalled();
      // 并且有一行说明为什么回落。
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('缓存整图没有 idle 行')
      );
    } finally {
      warn.mockRestore();
    }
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
    // 缓存整图被裁成走路带，**没有**再走一遍合成。
    expect(composer.composeCharacter).not.toHaveBeenCalled();
    expect(band.drawImage).toHaveBeenCalledWith(
      cachedSheet.canvas,
      0,
      ANIMATION_OFFSETS[DEFAULT_ANIMATION],
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      4 * FRAME_SIZE,
      0,
      0,
      UNIT_SHEET_COLUMNS * FRAME_SIZE,
      4 * FRAME_SIZE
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

  test('并发请求串行执行（合成共用一张画布，同时跑会互踩画面）', async () => {    const registry = createFakeRegistry();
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
