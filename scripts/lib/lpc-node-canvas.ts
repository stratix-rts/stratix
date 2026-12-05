/**
 * 工具：**node 侧的画布/图片替身** —— 用**磁盘上的真 LPC PNG** 跑真合成器。
 *
 * ★ 为什么需要它（task_213）：
 *   浏览器里的合成器要 DOM（canvas + Image），jest 是 node 环境 —— 想在 CI 里
 *   证明「真素材 + 真合成器 = 真角色」，就得有一份 node 侧的 DOM 替身。
 *   替身不是"假数据"：图片是**真 PNG 文件**（逐像素解码），画布是**真 alpha 合成**
 *   （source-over 混合），所以合出来的图就是运行时那张图。
 *
 * ★ 边界（说清楚，免得被当成浏览器验证）：
 *   1. 这里验证的是**素材供给链与合成逻辑**（路径拼得对不对、图读得到吗、层序对吗、
 *      walk 动画有没有内容），不是浏览器渲染管线（GPU/色彩管理不在此列）；
 *   2. URL → 文件的映射规则 = 运行时静态服务规则（`/spritesheets/**` ⇒
 *      `assets/spritesheets/**`），与 vite `publicDir: 'assets'` 挂站点根同构；
 *   3. 素材缺失时**如实报错**（onerror），不静默补一张占位图。
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import { decodePngRgba } from './png-decode';

/** 解出来的图片（RGBA8）。 */
interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** node 侧图片工厂的构造选项。 */
export interface NodeImageFactoryOptions {
  /** 素材根目录（磁盘路径，如 `<repo>/assets`）。 */
  readonly assetsRoot: string;
  /** 素材根 URL 前缀（运行时是 '/spritesheets'）。 */
  readonly basePath: string;
}

/** node 侧图片工厂。 */
export interface NodeImageFactory {
  readonly createImage: () => HTMLImageElement;
  /** 被请求过的 URL（按请求顺序）。 */
  readonly requested: string[];
  /** 成功读到的 URL。 */
  readonly loaded: string[];
  /** 读不到的 URL。 */
  readonly failed: string[];
}

/**
 * 造一个 node 侧图片工厂：`img.src = url` ⇒ 按静态服务规则找到磁盘文件 ⇒ 解码 PNG ⇒ onload。
 */
export function createNodeImageFactory(options: NodeImageFactoryOptions): NodeImageFactory {
  const requested: string[] = [];
  const loaded: string[] = [];
  const failed: string[] = [];

  const createImage = (): HTMLImageElement => {
    let currentSrc = '';
    let pixels: DecodedImage | null = null;

    const image = {
      width: 0,
      height: 0,
      onload: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };

    Object.defineProperty(image, 'src', {
      get() {
        return currentSrc;
      },
      set(value: string) {
        currentSrc = value;
        requested.push(value);
        // 运行时静态服务规则：`/spritesheets/**` ⇒ `assets/spritesheets/**`。
        const prefix = `${options.basePath}/`;
        const relative = value.startsWith(prefix) ? value.slice(prefix.length) : '';
        const filePath = relative ? join(options.assetsRoot, 'spritesheets', relative) : '';

        setTimeout(() => {
          try {
            if (!filePath || !existsSync(filePath)) {
              failed.push(value);
              image.onerror?.();
              return;
            }
            const decoded = decodePngRgba(readFileSync(filePath));
            pixels = { width: decoded.width, height: decoded.height, data: decoded.data };
            image.width = decoded.width;
            image.height = decoded.height;
            loaded.push(value);
            image.onload?.();
          } catch (error) {
            failed.push(value);
            console.warn(`[node-canvas] 解码失败：${value}`, error);
            image.onerror?.();
          }
        }, 0);
      },
    });

    // 让画布能拿到像素（合成时用）。
    Object.defineProperty(image, '__pixels', {
      get(): DecodedImage | null {
        return pixels;
      },
    });

    return image as unknown as HTMLImageElement;
  };

  return { createImage, requested, loaded, failed };
}

/** node 侧画布（真 alpha 合成）。 */
export interface NodeCanvas {
  readonly canvas: HTMLCanvasElement;
  /** 当前像素缓冲（RGBA8，行优先）。 */
  readonly pixels: Uint8ClampedArray;
  /** 取某块的像素（RGBA8）。 */
  readPixels(x: number, y: number, width: number, height: number): Uint8ClampedArray;
}

/** 造一张 node 侧画布（clearRect / drawImage / getImageData 都有真语义）。 */
export function createNodeCanvas(): NodeCanvas {
  let width = 0;
  let height = 0;
  let pixels = new Uint8ClampedArray(0);

  const resize = (): void => {
    pixels = new Uint8ClampedArray(width * height * 4);
  };

  const ctx = {
    imageSmoothingEnabled: false,
    clearRect: (x: number, y: number, w: number, h: number): void => {
      for (let py = Math.max(0, y); py < Math.min(height, y + h); py += 1) {
        for (let px = Math.max(0, x); px < Math.min(width, x + w); px += 1) {
          const offset = (py * width + px) * 4;
          pixels[offset] = 0;
          pixels[offset + 1] = 0;
          pixels[offset + 2] = 0;
          pixels[offset + 3] = 0;
        }
      }
    },
    drawImage: (image: HTMLImageElement, ...args: number[]): void => {
      const source = (image as unknown as { __pixels?: DecodedImage | null }).__pixels;
      if (!source) return;

      let destX = 0;
      let destY = 0;
      let destWidth = source.width;
      let destHeight = source.height;

      if (args.length >= 8) {
        destX = args[4];
        destY = args[5];
        destWidth = args[6];
        destHeight = args[7];
      } else if (args.length >= 2) {
        destX = args[0];
        destY = args[1];
      }

      // 合成器只画 1:1 的整层（不缩放）；缩放形态不做支持（真到那一步再补）。
      const scaleX = destWidth / source.width;
      const scaleY = destHeight / source.height;

      for (let sy = 0; sy < source.height; sy += 1) {
        const targetY = destY + Math.floor(sy * scaleY);
        if (targetY < 0 || targetY >= height) continue;
        for (let sx = 0; sx < source.width; sx += 1) {
          const targetX = destX + Math.floor(sx * scaleX);
          if (targetX < 0 || targetX >= width) continue;
          const srcOffset = (sy * source.width + sx) * 4;
          const srcAlpha = source.data[srcOffset + 3] ?? 0;
          if (srcAlpha === 0) continue;
          const dstOffset = (targetY * width + targetX) * 4;
          // source-over 混合（与浏览器 2D 画布同口径的非预乘公式）。
          const srcA = srcAlpha / 255;
          const dstA = (pixels[dstOffset + 3] ?? 0) / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 0) {
            pixels[dstOffset] =
              ((source.data[srcOffset] ?? 0) * srcA +
                (pixels[dstOffset] ?? 0) * dstA * (1 - srcA)) /
              outA;
            pixels[dstOffset + 1] =
              ((source.data[srcOffset + 1] ?? 0) * srcA +
                (pixels[dstOffset + 1] ?? 0) * dstA * (1 - srcA)) /
              outA;
            pixels[dstOffset + 2] =
              ((source.data[srcOffset + 2] ?? 0) * srcA +
                (pixels[dstOffset + 2] ?? 0) * dstA * (1 - srcA)) /
              outA;
          }
          pixels[dstOffset + 3] = outA * 255;
        }
      }
    },
    getImageData: (
      x: number,
      y: number,
      w: number,
      h: number
    ): { data: Uint8ClampedArray } => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row += 1) {
        for (let col = 0; col < w; col += 1) {
          const sourceX = x + col;
          const sourceY = y + row;
          if (sourceX < 0 || sourceX >= width || sourceY < 0 || sourceY >= height) continue;
          const from = (sourceY * width + sourceX) * 4;
          const to = (row * w + col) * 4;
          data[to] = pixels[from];
          data[to + 1] = pixels[from + 1];
          data[to + 2] = pixels[from + 2];
          data[to + 3] = pixels[from + 3];
        }
      }
      return { data };
    },
  };

  const canvas = {
    get width(): number {
      return width;
    },
    set width(value: number) {
      width = value;
      resize();
    },
    get height(): number {
      return height;
    },
    set height(value: number) {
      height = value;
      resize();
    },
    getContext: () => ctx,
    toDataURL: (): string => 'data:image/png;base64,',
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    get pixels(): Uint8ClampedArray {
      return pixels;
    },
    readPixels: (x, y, w, h) => ctx.getImageData(x, y, w, h).data,
  };
}

/**
 * 把磁盘上的一个精灵图 URL 映射回**磁盘路径**（静态服务规则的镜像）。
 *
 * why 需要它：合成器产出的是 URL（'/spritesheets/xxx.png'），
 *   要证明「这个 URL 对应的文件真的在素材目录里」，就得按同一规则映射回文件。
 */
export function spriteUrlToFile(assetsRoot: string, basePath: string, url: string): string {
  const prefix = `${basePath}/`;
  const relative = url.startsWith(prefix) ? url.slice(prefix.length) : '';
  return join(assetsRoot, 'spritesheets', relative);
}
