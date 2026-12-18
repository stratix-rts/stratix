/**
 * 文件职责：**图集打包**（LOD 大地图 spike；不进生产路径）。
 *
 * 做的是哪一段：把程序化画出来的源像素**打包成一张图集纹理**（Phaser CanvasTexture），
 *   并登记每一帧的位置 —— 于是 N 栋建筑 = 1 张纹理 = 1 个批次（远景 draw call 的关键）。
 *
 * 打包口径：
 *   - 单元格固定 32×32 源像素（够装下最大体型的 28×31 轮廓）；
 *   - 图集宽 ≤ 2048、高 ≤ 2048（WebGL 最小纹理尺寸保证；SwiftShader 上限 8192+）；
 *   - 帧名 = 建筑序号（`b12` / `o12`）⇒ 运行时换帧是 O(1) 查表，不用猜索引。
 *
 * 禁止事项：为每栋建筑单独开一张纹理（那会让 draw call 随 N 线性爆炸 —— 本 spike 要量
 *   的正是「图集批处理 vs 逐栋纹理」的差别，所以图集是**被测对象的一部分**，不是优化）。
 */

import { PixelCanvas } from './lod-pixels';

/** 一帧的绘制任务。 */
export interface AtlasDrawer {
  /** 帧名（= 建筑序号）。 */
  readonly frame: string;
  /** 在 32×32 单元格里的绘制函数。 */
  readonly draw: (pc: PixelCanvas) => void;
}

/** 图集里一帧的位置。 */
export interface AtlasEntry {
  readonly frame: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** 打包好的图集（画布 + 帧表）。 */
export interface BuiltAtlas {
  readonly canvas: HTMLCanvasElement;
  readonly entries: readonly AtlasEntry[];
}

/** 单元格边长（源像素）。 */
export const LOD_ATLAS_CELL = 32;
/** 图集最大边长（源像素）。 */
const MAX_ATLAS_EDGE = 2048;

/**
 * 把若干帧打包成一张图集。
 *
 * @param drawers 帧绘制任务（顺序即打包顺序）。
 * @returns 画布 + 帧位置表（帧名 → 矩形）。
 */
export function packAtlas(drawers: readonly AtlasDrawer[]): BuiltAtlas {
  if (drawers.length === 0) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    return { canvas, entries: [] };
  }

  const cols = Math.max(1, Math.min(drawers.length, Math.floor(MAX_ATLAS_EDGE / LOD_ATLAS_CELL)));
  const rows = Math.ceil(drawers.length / cols);
  if (rows * LOD_ATLAS_CELL > MAX_ATLAS_EDGE) {
    throw new Error(
      `[lod-atlas] ${drawers.length} 帧超出图集上限（${cols}×${rows} 格 > ${MAX_ATLAS_EDGE}px）`,
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = cols * LOD_ATLAS_CELL;
  canvas.height = rows * LOD_ATLAS_CELL;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[lod-atlas] canvas 2d context unavailable');
  const image = ctx.createImageData(canvas.width, canvas.height);

  const entries: AtlasEntry[] = [];
  drawers.forEach((drawer, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const dx = col * LOD_ATLAS_CELL;
    const dy = row * LOD_ATLAS_CELL;
    const cell = new PixelCanvas(LOD_ATLAS_CELL, LOD_ATLAS_CELL);
    drawer.draw(cell);
    cell.blitTo(image, dx, dy);
    entries.push({ frame: drawer.frame, x: dx, y: dy, w: LOD_ATLAS_CELL, h: LOD_ATLAS_CELL });
  });

  ctx.putImageData(image, 0, 0);
  return { canvas, entries };
}
