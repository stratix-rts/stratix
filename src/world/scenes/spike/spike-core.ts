/**
 * 文件职责：**ply2d core 渲染器的封装**（task_1797584415990_20 spike；不进生产路径）。
 *
 * 做的是哪一段：把切片条 PNG 解回来的体素体交给 ply2d **core 渲染器**
 *   （`createSpriteStack` → `drawProjectedShadow` → `drawVolumeInverse` → `applyOutlines`）
 *   渲染进一张独立 canvas，作为 A/B 的 **B 侧**。
 *
 * ★ 为什么要 core 侧单独一张 canvas（而不是同一张 Phaser 画布）：
 *   SELECTION.md §1.2 记录的「描边只在 core 渲染器里，官方 Phaser 适配器没有 outline」
 *   这条结论，只有让两条渲染路径**在同一帧、同一像素尺度、同一物体**上各自出图，
 *   才能变成「看得见的 A/B」而不是「文档里的一句话」。B 侧刻意不走 Phaser ——
 *   走 Phaser 就会把适配器的「无描边」和「Phaser 的渲染差异」混在一起，变量不纯。
 *
 * 口径：
 *   - `paused: true` + 手动 `render()`：只出一帧静态图，不起 rAF 循环（spike 不需要动画）；
 *   - `interactive: false`：不挂指针/键盘监听（headless 下没有输入，挂了也只是噪声）；
 *   - `scale`：整数倍放大，与适配器侧的像素放大倍数一致（两边同尺度才可比）。
 */

import {
  createSpriteStack,
  type SpriteStackController,
  type Volume,
} from '../../../../spike/vendor/ply2d/package/dist/index';

/** core 渲染的一次性出图参数。 */
export interface CoreRenderOptions {
  /** 偏航角（弧度）。§三十七.1 的 45° 轴测 = Math.PI / 4。 */
  readonly yaw: number;
  /** 俯仰角（弧度）。0 = 正俯视；§三十七 的斜投影用 ≈0.6。 */
  readonly pitch: number;
  /** 整数放大倍数（core 在 1× 美术像素上渲染，最后整数倍 blit）。 */
  readonly scale: number;
  /** 垂直正交俯仰压缩（core 与适配器同口径，默认 0.68）。 */
  readonly squash: number;
  /** 每层垂直间距（美术像素）。 */
  readonly spacing: number;
  /** 是否开描边（A/B 的 B 侧变量）。 */
  readonly outline: boolean;
  /** 是否开投影阴影。 */
  readonly shadow: boolean;
}

/** 用 core 渲染器把体素体画进 canvas，返回该 controller（便于调用方读回尺寸）。 */
export function renderCoreToCanvas(
  volume: Volume,
  canvas: HTMLCanvasElement,
  options: CoreRenderOptions,
): SpriteStackController {
  const controller = createSpriteStack(canvas, {
    volume,
    scale: options.scale,
    yaw: options.yaw,
    pitch: options.pitch,
    roll: 0,
    squash: options.squash,
    spacing: options.spacing,
    outline: options.outline,
    shadow: options.shadow,
    background: 'transparent',
    interactive: false,
    autoSpin: false,
    paused: true,
  });
  controller.render();
  return controller;
}

/** 把 canvas 的透明区裁掉，返回内容包围盒（像素坐标，供拼图与采样用）。 */
export function contentBounds(canvas: HTMLCanvasElement): {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
} {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { x0: 0, y0: 0, x1: canvas.width - 1, y1: canvas.height - 1, width: canvas.width, height: canvas.height };
  }
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let x0 = canvas.width;
  let y0 = canvas.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (data[(y * canvas.width + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) {
    return { x0: 0, y0: 0, x1: canvas.width - 1, y1: canvas.height - 1, width: canvas.width, height: canvas.height };
  }
  return { x0, y0, x1, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
