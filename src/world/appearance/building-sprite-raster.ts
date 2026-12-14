/**
 * 文件职责：**建筑精灵的像素光栅器** —— 把合成器的绘制指令（BuildingDrawOp[]）落成
 *   RGBA8 像素缓冲（D8 程序化渲染管线的最后一跳）。
 *   方案来源：mission_98 任务书「①管线：配方 → 逐层取部件 → 程序化绘制 → sprite 产物」。
 * 输入：一层（或多层）的绘制指令（纯数据，来自 building-part-registry 的部件 draw()）。
 * 输出：RGBA8 像素缓冲（行优先）+ 画布尺寸（整数像素）。
 * 禁止事项：
 *   1. 缩放 / 重采样 —— 光栅器只做 1:1 落笔（像素宪法 §2：烘焙期完成尺寸变换，
 *      运行期不再变换；本光栅器是烘焙期，故画布原生尺寸即世界像素尺寸）；
 *   2. 引入 phaser / DOM —— world 层零渲染引擎依赖（渲染层另有落笔实现）；
 *   3. 自己定画布尺寸 —— 画布边长由**像素宪法的源格边长**推导（见下），不另立一份常量；
 *   4. 在本文件写色值 —— 色值只从绘制指令里来（指令的颜色由 token 决定）。
 *
 * ★ 为什么画布边长 = 源格边长 × 整数倍（像素宪法约束）：
 *   像素宪法（src/core/theme/pixel-constitution.ts）规定「1 世界像素 = 1 源像素」，
 *   源格边长 = 64px（WORLD_PIXEL_GRID.sourceCellPx）。建筑 sprite 的画布必须
 *   **对齐世界像素网格**，否则同一栋楼在 1:1 与 2:1 两档缩放下会落在不同网格上
 *   （宪法要消灭的正是「三层网格各走各的」那个病根）。
 *   取 2 格（128px）：塔楼形制的最高点是灯（y = -54，半径 3 ⇒ -57），
 *   最低点是地块下沿（y = +24）⇒ 单格（64px，半高 32px）装不下 ⇒ 用 2 格并把原点放在画布正中。
 *
 * ★ 为什么原点放在画布正中（整数坐标）：
 *   宪法 §1「显示位置取整（对象不落在半像素上 ⇒ 换帧不抖）」——
 *   画布尺寸 128 ⇒ 正中偏移 64（整数）；所有绘制指令的坐标本身也是整数
 *   （部件表里画的就是整数格），故落笔**永远落在整数像素上**，无半像素。
 */

import { WORLD_PIXEL_GRID } from '../pixel-constitution';

import type { BuildingDrawOp } from './building-part-registry';

/* ------------------------------------------------------------------ *
 * 画布常量（从像素宪法推导，不另立一份真相）
 * ------------------------------------------------------------------ */

/** 源格边长（px）—— 引用像素宪法的同一份常量（不是抄来的数值）。 */
export const BUILDING_SPRITE_CELL_PX = WORLD_PIXEL_GRID.sourceCellPx;

/** 画布占几格（整数倍 ⇒ 画布与世界像素网格对齐）。 */
export const BUILDING_SPRITE_CELL_COUNT = 2;

/** 画布边长（px）= 源格 × 整数倍。 */
export const BUILDING_SPRITE_SIZE = BUILDING_SPRITE_CELL_PX * BUILDING_SPRITE_CELL_COUNT;

/** 画布原点（建筑局部坐标 (0,0) 落在画布的哪个像素上）。 */
export const BUILDING_SPRITE_ORIGIN = Object.freeze({
  x: BUILDING_SPRITE_SIZE / 2,
  y: BUILDING_SPRITE_SIZE / 2,
});

/* ------------------------------------------------------------------ *
 * 光栅
 * ------------------------------------------------------------------ */

/** 一张像素画布。 */
export interface BuildingRasterCanvas {
  /** 宽（px）。 */
  readonly width: number;
  /** 高（px）。 */
  readonly height: number;
  /** RGBA8 像素（行优先，长度 = width × height × 4）。 */
  readonly pixels: Uint8Array;
}

/**
 * 造一张空画布（全透明）。
 *
 * @param width 宽（px）。
 * @param height 高（px）。
 */
export function createBuildingRasterCanvas(
  width: number = BUILDING_SPRITE_SIZE,
  height: number = BUILDING_SPRITE_SIZE
): BuildingRasterCanvas {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`[building-raster] 画布尺寸非法：${width}×${height}`);
  }
  return { width, height, pixels: new Uint8Array(width * height * 4) };
}

/**
 * 把绘制指令落成像素（就地写进画布）。
 *
 * why 逐像素混合而不是缩略：像素宪法要求「1 世界像素 = 1 源像素」，
 *   半透明叠加也只发生在**同一格内**（不跨格插值），所以不违反最近邻采样口径。
 *
 * @param canvas 目标画布。
 * @param ops 绘制指令（按层序给：先给的在底下）。
 * @param origin 建筑局部坐标 (0,0) 对应的画布像素位置。
 */
export function drawBuildingOps(
  canvas: BuildingRasterCanvas,
  ops: readonly BuildingDrawOp[],
  origin: { readonly x: number; readonly y: number } = BUILDING_SPRITE_ORIGIN
): void {
  for (const op of ops) {
    switch (op.kind) {
      case 'fillRect':
        fillRect(canvas, op.x + origin.x, op.y + origin.y, op.width, op.height, op.color, op.alpha);
        break;
      case 'strokeRect':
        strokeRect(
          canvas,
          op.x + origin.x,
          op.y + origin.y,
          op.width,
          op.height,
          op.color,
          op.alpha,
          op.lineWidth
        );
        break;
      case 'fillCircle':
        fillCircle(
          canvas,
          op.x + origin.x,
          op.y + origin.y,
          op.radius,
          op.color,
          op.alpha
        );
        break;
      case 'line':
        drawLine(
          canvas,
          op.x1 + origin.x,
          op.y1 + origin.y,
          op.x2 + origin.x,
          op.y2 + origin.y,
          op.color,
          op.alpha,
          op.lineWidth
        );
        break;
    }
  }
}

/**
 * 光栅化一串绘制指令（造新画布）。
 *
 * @param ops 绘制指令。
 * @param width 画布宽（缺省 = 宪法推导的边长）。
 * @param height 画布高（缺省 = 宪法推导的边长）。
 */
export function rasterizeBuildingOps(
  ops: readonly BuildingDrawOp[],
  width: number = BUILDING_SPRITE_SIZE,
  height: number = BUILDING_SPRITE_SIZE
): BuildingRasterCanvas {
  const canvas = createBuildingRasterCanvas(width, height);
  drawBuildingOps(canvas, ops);
  return canvas;
}

/* ------------------------------------------------------------------ *
 * 内部
 * ------------------------------------------------------------------ */

/** 写一个像素（source-over 混合）。 */
function blend(canvas: BuildingRasterCanvas, x: number, y: number, color: number, alpha: number): void {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const offset = (y * canvas.width + x) * 4;
  const source = Math.max(0, Math.min(1, alpha));
  const inverse = 1 - source;
  const pixels = canvas.pixels;
  pixels[offset] = Math.round(((color >> 16) & 0xff) * source + pixels[offset] * inverse);
  pixels[offset + 1] = Math.round(((color >> 8) & 0xff) * source + pixels[offset + 1] * inverse);
  pixels[offset + 2] = Math.round((color & 0xff) * source + pixels[offset + 2] * inverse);
  pixels[offset + 3] = Math.round(255 * source + pixels[offset + 3] * inverse);
}

/** 实心矩形（边界按 floor/ceil 取整 ⇒ 落在整数像素上）。 */
function fillRect(
  canvas: BuildingRasterCanvas,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
  alpha: number
): void {
  for (let py = Math.floor(y); py < Math.ceil(y + height); py += 1) {
    for (let px = Math.floor(x); px < Math.ceil(x + width); px += 1) {
      blend(canvas, px, py, color, alpha);
    }
  }
}

/** 描边矩形（四条边 = 四个实心矩形；线宽向上取整，最小 1px）。 */
function strokeRect(
  canvas: BuildingRasterCanvas,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
  alpha: number,
  lineWidth: number
): void {
  const thickness = Math.max(1, Math.round(lineWidth));
  fillRect(canvas, x, y, width, thickness, color, alpha);
  fillRect(canvas, x, y + height - thickness, width, thickness, color, alpha);
  fillRect(canvas, x, y, thickness, height, color, alpha);
  fillRect(canvas, x + width - thickness, y, thickness, height, color, alpha);
}

/** 实心圆。 */
function fillCircle(
  canvas: BuildingRasterCanvas,
  cx: number,
  cy: number,
  radius: number,
  color: number,
  alpha: number
): void {
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
        blend(canvas, x, y, color, alpha);
      }
    }
  }
}

/** 线段（沿最长轴取整步进 ⇒ 落点全是整数像素）。 */
function drawLine(
  canvas: BuildingRasterCanvas,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: number,
  alpha: number,
  lineWidth: number
): void {
  const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1), 1);
  const thickness = Math.max(1, Math.round(lineWidth));
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const x = Math.round(x1 + (x2 - x1) * t);
    const y = Math.round(y1 + (y2 - y1) * t);
    if (thickness <= 1) {
      blend(canvas, x, y, color, alpha);
      continue;
    }
    const half = Math.floor(thickness / 2);
    for (let oy = -half; oy <= half; oy += 1) {
      for (let ox = -half; ox <= half; ox += 1) {
        blend(canvas, x + ox, y + oy, color, alpha);
      }
    }
  }
}
