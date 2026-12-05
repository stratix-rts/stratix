/**
 * 单测：**node 侧画布替身**必须与浏览器 2D 画布同口径（@since task_213 R2）。
 *
 * ★ 为什么这条单测存在（task_213 R2 修的真问题）：
 *   替身是「真素材 × 真合成器」的验证底座。它一旦与浏览器口径不一致，
 *   验证就会**造出假证据**：
 *     · `drawImage` 的源取不到像素时静默返回 ⇒ 合成器的取帧/缩略图路径
 *       画出的是**一张全透明的图**，而调用方拿到的是「成功」；
 *     · `drawImage` 的 8 参重载（源矩形）被忽略 ⇒ 拷的是**错的区域**；
 *     · `drawImage` 的 4 参重载（目标尺寸）被忽略 ⇒ 不缩放；
 *     · `toDataURL` 返回空壳 data URL ⇒ 存盘就是坏文件。
 *   这几条都不影响「整层 1:1 绘制」那条主路（探针走的就是它），
 *   但**正是它们**会让后续任何基于替身的验证悄悄失真 ⇒ 必须钉死。
 *
 * 本单测**不需要真素材**：自己造一张 PNG 写进临时目录，走真实的
 * 「URL → 磁盘文件 → 解码 → 合成 → 编码」全程。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { CharacterComposer } from '../character-composer';
import { ANIMATION_OFFSETS, FRAME_SIZE, SHEET_WIDTH } from '../constants';
import type { PartRegistry } from '../part-registry';

import {
  createNodeCanvas,
  createNodeImageFactory,
} from '../../../../scripts/lib/lpc-node-canvas';
import { decodePngRgba } from '../../../../scripts/lib/png-decode';
import { encodePngRgba } from '../../../../scripts/lib/png-encode';

const BASE_PATH = '/spritesheets';

/** 造一张 4×4 的测试图（每个像素的颜色都不同，便于定位裁剪偏移）。 */
function buildTestPixels(): Uint8Array {
  const size = 4 * 4 * 4;
  const data = new Uint8Array(size);
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const offset = (y * 4 + x) * 4;
      data[offset] = x * 60 + 10; // R：10 / 70 / 130 / 190
      data[offset + 1] = y * 60 + 10; // G
      data[offset + 2] = 7; // B
      data[offset + 3] = 255; // A：不透明
    }
  }
  return data;
}

describe('node 侧画布替身 · 与浏览器 2D 画布同口径', () => {
  let assetsRoot: string;
  let cleanup: () => void;

  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'lpc-node-canvas-'));
    const spritesheets = join(root, 'assets', 'spritesheets');
    // 工厂的映射规则：URL `/spritesheets/**` ⇒ `<assetsRoot>/spritesheets/**`。
    const file = join(spritesheets, 'test', 'tile.png');
    mkdirSync(join(spritesheets, 'test'), { recursive: true });
    writeFileSync(file, encodePngRgba(4, 4, buildTestPixels()));
    assetsRoot = join(root, 'assets');
    cleanup = () => rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    cleanup();
  });

  /** 造一张已解码好的图片替身（走真实的磁盘 → 解码路径）。 */
  async function loadTile(): Promise<HTMLImageElement> {
    const factory = createNodeImageFactory({ assetsRoot, basePath: BASE_PATH });
    const image = factory.createImage();
    const ready = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('图片加载失败'));
    });
    image.src = `${BASE_PATH}/test/tile.png`;
    await ready;
    return image;
  }

  test('整层绘制（1:1）：目标位置拿到源像素，别处保持透明', async () => {
    const image = await loadTile();
    const canvas = createNodeCanvas();
    canvas.canvas.width = 8;
    canvas.canvas.height = 8;

    canvas.canvas.getContext('2d')!.drawImage(image, 2, 1);

    const pixels = canvas.pixels;
    // (2,1) 应当是源图 (0,0)
    const at = (x: number, y: number): number[] => {
      const offset = (y * 8 + x) * 4;
      return [pixels[offset] ?? 0, pixels[offset + 1] ?? 0, pixels[offset + 3] ?? 0];
    };
    expect(at(2, 1)).toEqual([10, 10, 255]);
    expect(at(5, 4)).toEqual([190, 190, 255]);
    // 没画到的位置必须还是透明（不许拿占位色糊弄）。
    expect(at(0, 0)).toEqual([0, 0, 0]);
    expect(at(6, 6)).toEqual([0, 0, 0]);
  });

  test('8 参重载：源矩形真的裁剪（拷的是指定区域，不是左上角）', async () => {
    const image = await loadTile();
    const canvas = createNodeCanvas();
    canvas.canvas.width = 8;
    canvas.canvas.height = 8;

    // 源 (1,1)-(2,2) ⇒ 目标 (0,0)-(1,1)
    canvas.canvas.getContext('2d')!.drawImage(image, 1, 1, 2, 2, 0, 0, 2, 2);

    const pixels = canvas.pixels;
    const at = (x: number, y: number): number => pixels[(y * 8 + x) * 4] ?? 0;
    expect(at(0, 0)).toBe(70); // 源 (1,1) 的 R
    expect(at(1, 0)).toBe(130); // 源 (2,1) 的 R
    expect(at(0, 1)).toBe(70); // 源 (1,2) 的 R
    expect(at(1, 1)).toBe(130); // 源 (2,2) 的 R
    // 目标区之外必须没被画到（若源矩形被忽略，源 (0,0) 的 R=10 会漏进来）。
    expect(at(2, 0)).toBe(0);
    expect(at(0, 2)).toBe(0);
  });

  test('4 参重载：目标尺寸真的生效（缩放）', async () => {
    const image = await loadTile();
    const canvas = createNodeCanvas();
    canvas.canvas.width = 8;
    canvas.canvas.height = 8;

    // 4×4 放大到 8×8（最近邻，与 imageSmoothingEnabled=false 同口径）。
    canvas.canvas.getContext('2d')!.drawImage(image, 0, 0, 8, 8);

    const pixels = canvas.pixels;
    const at = (x: number, y: number): number => pixels[(y * 8 + x) * 4] ?? 0;
    expect(at(0, 0)).toBe(10); // 源 (0,0)
    expect(at(1, 0)).toBe(10); // 最近邻 ⇒ 同一源像素铺两格
    expect(at(2, 0)).toBe(70); // 源 (1,0)
    expect(at(7, 7)).toBe(190); // 源 (3,3)
  });

  test('画布也能当源（合成器的取帧/缩略图路径靠它）', async () => {
    const image = await loadTile();
    const source = createNodeCanvas();
    source.canvas.width = 4;
    source.canvas.height = 4;
    source.canvas.getContext('2d')!.drawImage(image, 0, 0);

    const target = createNodeCanvas();
    target.canvas.width = 4;
    target.canvas.height = 4;
    target.canvas.getContext('2d')!.drawImage(source.canvas, 0, 0, 4, 4, 0, 0, 4, 4);

    const pixels = target.pixels;
    expect(pixels[(0 * 4 + 0) * 4] ?? 0).toBe(10);
    expect(pixels[(3 * 4 + 3) * 4] ?? 0).toBe(190);
  });

  test('源没有像素时**报错**，不静默画空白', async () => {
    const canvas = createNodeCanvas();
    canvas.canvas.width = 4;
    canvas.canvas.height = 4;

    // 一个没有 __pixels 的对象（不是图片、也不是本画布）。
    const bogus = { width: 4, height: 4 } as unknown as HTMLImageElement;
    expect(() => canvas.canvas.getContext('2d')!.drawImage(bogus, 0, 0)).toThrow(
      /drawImage/,
    );
  });

  test('toDataURL 编的是**真 PNG**（能解回来、像素一致）', async () => {
    const image = await loadTile();
    const canvas = createNodeCanvas();
    canvas.canvas.width = 4;
    canvas.canvas.height = 4;
    canvas.canvas.getContext('2d')!.drawImage(image, 0, 0);

    const dataUrl = canvas.canvas.toDataURL('image/png');
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    // 不是空壳：base64 载荷必须真的有内容。
    const base64 = dataUrl.slice('data:image/png;base64,'.length);
    expect(base64.length).toBeGreaterThan(64);

    const decoded = decodePngRgba(Buffer.from(base64, 'base64'));
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(4);
    expect(Array.from(decoded.data)).toEqual(Array.from(buildTestPixels()));
  });

  test('合成器的取帧路径在替身上真的取到帧（R2 修的就是这条）', async () => {
    // 造一张带可辨识图案的精灵表。
    const sheet = createNodeCanvas();
    sheet.canvas.width = SHEET_WIDTH;
    sheet.canvas.height = ANIMATION_OFFSETS.walk! + FRAME_SIZE * 4;
    const pixels = sheet.pixels;
    for (let y = 0; y < sheet.canvas.height; y += 1) {
      for (let x = 0; x < SHEET_WIDTH; x += 1) {
        const offset = (y * SHEET_WIDTH + x) * 4;
        pixels[offset] = (x % 251) + 1;
        pixels[offset + 1] = (y % 241) + 1;
        pixels[offset + 2] = 9;
        pixels[offset + 3] = 255;
      }
    }

    // 合成器只需要 createCanvas / createImage（取帧不碰注册表）。
    const composer = new CharacterComposer({
      registry: {} as PartRegistry,
      createCanvas: () => {
        const canvas = createNodeCanvas();
        return canvas.canvas;
      },
      createImage: () => {
        throw new Error('取帧路径不该取图');
      },
    });

    const frame = composer.extractSingleFrame(sheet.canvas, 'walk', 1, 2);
    expect(frame).not.toBeNull();

    // 期望 = 从精灵表上按同一规则裁下来的那一块。
    const sourceX = 1 * FRAME_SIZE;
    const sourceY = ANIMATION_OFFSETS.walk! + 2 * FRAME_SIZE;
    const frameCanvas = createNodeCanvas();
    frameCanvas.canvas.width = FRAME_SIZE;
    frameCanvas.canvas.height = FRAME_SIZE;
    frameCanvas.canvas.getContext('2d')!.drawImage(
      sheet.canvas,
      sourceX,
      sourceY,
      FRAME_SIZE,
      FRAME_SIZE,
      0,
      0,
      FRAME_SIZE,
      FRAME_SIZE,
    );

    const actual = frame!.getContext('2d')!.getImageData(0, 0, FRAME_SIZE, FRAME_SIZE).data;
    expect(Array.from(actual)).toEqual(Array.from(frameCanvas.pixels));
    // 真的取到了内容（不是全透明）。
    expect(Array.from(actual).filter((_, index) => index % 4 === 3).some((a) => a > 0)).toBe(true);
  });
});
