/**
 * 文件职责：**LOD 大地图 spike 的像素绘制层**（不进生产路径）。
 *
 * 做的是哪一段：把「配方 + 几何」画成**源像素**（1 世界像素 = 1 源像素，条款一）——
 *   roofClosed 建筑（远景）、roofOpen 室内（近景）、角色剪影（近景）、
 *   角色小点（远景）、圆圈聚合标识、地面图块。
 *
 * 三条纪律：
 *   1. **直接写像素缓冲**，不用 Canvas2D 的矢量绘制（fillRect 抗锯齿/半像素会毁掉像素法）；
 *   2. **只允许主盘 32 色**（色值全部来自 lod-palette.ts 的查表，本文件不写字面量色值）；
 *   3. **1px 描边**：建筑剪影外圈补一圈 `voidBlack`（GBA 画风的可读性底线）。
 *
 * 禁止事项：
 *   1. 在本文件里写 `#rrggbb`（第二真相源）；
 *   2. 画非整数边长/非整数坐标的像素（亚像素 = 违宪）。
 */

import {
  buildingColor,
  groundColor,
  lodHex,
  LOD_WORKER_COLORS,
} from './lod-palette';
import type { LodBuildingRecipe } from './lod-recipe';

/** 十六进制色值 → RGBA（带解析缓存；同一帧里同一色会被画上千次）。 */
const colorCache = new Map<string, [number, number, number, number]>();

function parseHex(hex: string): [number, number, number, number] {
  const cached = colorCache.get(hex);
  if (cached) return cached;
  const value = Number.parseInt(hex.slice(1), 16);
  const rgba: [number, number, number, number] = [
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
    255,
  ];
  colorCache.set(hex, rgba);
  return rgba;
}

/**
 * 像素缓冲（RGBA8888，非预乘）。
 *
 * why 自己写而不用 Canvas2D：本 spike 的全部画面都是**像素艺术**，
 *   Canvas2D 的路径抗锯齿会在斜边（屋顶斜面）上造出半透明边 ⇒ 直接写像素才是像素法。
 */
export class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }

  /** 写一个像素（越界静默忽略）。 */
  set(x: number, y: number, hex: string): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const [r, g, b, a] = parseHex(hex);
    const i = (y * this.width + x) * 4;
    this.data[i] = r;
    this.data[i + 1] = g;
    this.data[i + 2] = b;
    this.data[i + 3] = a;
  }

  /** 该点是否已画过（alpha > 0）。 */
  isSet(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    return this.data[(y * this.width + x) * 4 + 3] > 0;
  }

  /** 实心矩形（x/y/w/h 均为整数像素）。 */
  fillRect(x: number, y: number, w: number, h: number, hex: string): void {
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        this.set(x + dx, y + dy, hex);
      }
    }
  }

  /** 1px 边框矩形。 */
  strokeRect(x: number, y: number, w: number, h: number, hex: string): void {
    this.fillRect(x, y, w, 1, hex);
    this.fillRect(x, y + h - 1, w, 1, hex);
    this.fillRect(x, y, 1, h, hex);
    this.fillRect(x + w - 1, y, 1, h, hex);
  }

  /**
   * 给「不透明像素」的外轮廓补 1px 描边（只描外圈，内部结构不描）。
   *
   * why 用「透明像素与不透明像素相邻」来描边：这是像素法里唯一能保证
   *   「描边宽度恒为 1 源像素」的做法（按颜色差找边会在同色区断线）。
   */
  applySilhouetteOutline(x: number, y: number, w: number, h: number, hex: string): void {
    const edges: [number, number][] = [];
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        if (this.isSet(px, py)) continue;
        if (
          this.isSet(px - 1, py) ||
          this.isSet(px + 1, py) ||
          this.isSet(px, py - 1) ||
          this.isSet(px, py + 1)
        ) {
          edges.push([px, py]);
        }
      }
    }
    for (const [px, py] of edges) this.set(px, py, hex);
  }

  /** 把本缓冲拷进目标 ImageData 的 (dx, dy) 处（逐像素拷贝，保留 alpha）。 */
  blitTo(target: ImageData, dx: number, dy: number): void {
    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const i = (y * this.width + x) * 4;
        if (this.data[i + 3] === 0) continue;
        const t = ((dy + y) * target.width + (dx + x)) * 4;
        target.data[t] = this.data[i];
        target.data[t + 1] = this.data[i + 1];
        target.data[t + 2] = this.data[i + 2];
        target.data[t + 3] = this.data[i + 3];
      }
    }
  }
}

/** 窗玻璃色（建筑子盘内）。 */
const WINDOW_GLASS = buildingColor('sapphire');
/** 窗框/窗底暗部。 */
const WINDOW_FRAME = buildingColor('nightSlate');
/** 门板色。 */
const DOOR = buildingColor('copper');
/** 描边色（墨影）。 */
const OUTLINE = lodHex('voidBlack');

/**
 * roofClosed 建筑（远景世界的样子）。
 *
 * 画法：**正立面 + 3px 侧墙**的简化小人屋 —— 不做 45° 轴测（§三十七 的轴测是近景
 *   与最终画面的方向；本 spike 要验的是「远景能不能在一屏里放下 N 栋」，
 *   投影一致性不在本单射程内，此处如实标注为简化）。
 */
export function drawClosedBuilding(pc: PixelCanvas, ox: number, oy: number, recipe: LodBuildingRecipe): void {
  const { boxW, boxH, bodyH, roofH } = recipe;
  const wall = buildingColor(recipe.colorVariant.wall);
  const wallShade = buildingColor(recipe.colorVariant.wallShade);
  const roof = buildingColor(recipe.colorVariant.roof);
  const roofShade = buildingColor(recipe.colorVariant.roofShade);

  // 侧墙（右侧 3px）：给正立面一点体积感（远景读「这是一栋房子」而不是一块色板）。
  pc.fillRect(ox + boxW - 3, oy + roofH, 3, bodyH, wallShade);
  // 正面墙。
  pc.fillRect(ox, oy + roofH, boxW - 3, bodyH, wall);

  // 屋顶：三档形状。
  drawRoof(pc, ox, oy, boxW, roofH, recipe.roofShape, roof, roofShade);

  // 窗（4 档窗样）。
  drawWindows(pc, ox, oy + roofH, boxW - 3, bodyH, recipe);

  // 门（正面墙底部居中）。
  const doorW = 4;
  const doorH = Math.min(6, bodyH - 2);
  const doorX = ox + Math.floor((boxW - 3 - doorW) / 2);
  const doorY = oy + roofH + bodyH - doorH;
  pc.fillRect(doorX, doorY, doorW, doorH, DOOR);
  pc.fillRect(doorX, doorY + doorH - 1, doorW, 1, OUTLINE);

  // 烟囱 / 招牌：两个装饰位，打破「同组合=同脸」。
  if (recipe.hasChimney) {
    const cx = ox + Math.floor(boxW / 2) - 1 + recipe.ornamentJitter;
    const surface = roofSurfaceY(oy, boxW, roofH, recipe.roofShape, cx - ox);
    pc.fillRect(cx, surface - 4, 2, 4, wallShade);
    pc.fillRect(cx, surface - 4, 2, 1, roofShade);
  }
  if (recipe.hasSign) {
    const sx = ox + 1 + recipe.ornamentJitter;
    pc.fillRect(sx, oy + roofH + 2, 3, 2, buildingColor('sunGold'));
  }

  pc.applySilhouetteOutline(ox, oy, boxW, boxH + 1, OUTLINE);
}

/**
 * 屋顶一列的高度（源像素）。
 *
 * why 用「每列独立高度」而不是画多边形：像素法里斜面就是**阶梯**，
 *   45° 双坡 ⇒ 每往外一列降 1px（roofH 决定坡有多陡）。
 */
function roofColumnHeight(
  shape: LodBuildingRecipe['roofShape'],
  boxW: number,
  roofH: number,
  dx: number,
): number {
  const center = (boxW - 1) / 2;
  if (center <= 0) return roofH;
  if (shape === 'gable') {
    // 双坡：正中最高，两侧 45° 收到 0（屋顶尖、檐口齐墙头）。
    return Math.max(0, roofH - Math.round((dx / center) * roofH));
  }
  if (shape === 'hip') {
    // 四坡：中间 1/3 平顶，两侧 45° 斜收。
    const plateau = Math.max(1, Math.floor(boxW / 3) / 2);
    const over = Math.max(0, dx - plateau);
    return Math.max(0, roofH - Math.round((over / center) * roofH));
  }
  // 平顶：等高女儿墙。
  return roofH;
}

/** 屋顶形状三档。 */
function drawRoof(
  pc: PixelCanvas,
  ox: number,
  oy: number,
  boxW: number,
  roofH: number,
  shape: LodBuildingRecipe['roofShape'],
  roof: string,
  roofShade: string,
): void {
  const center = (boxW - 1) / 2;
  for (let x = 0; x < boxW; x += 1) {
    const h = roofColumnHeight(shape, boxW, roofH, Math.abs(x - center));
    if (h <= 0) continue;
    const top = oy + roofH - h;
    pc.fillRect(ox + x, top, 1, h, roof);
    // 屋脊/压顶 1px 暗色。
    pc.set(ox + x, top, roofShade);
    // 檐口 1px 暗色（逐列画 ⇒ 斜坡的檐口跟着阶梯走）。
    pc.set(ox + x, oy + roofH - 1, roofShade);
  }
}

/** 屋顶表面 y（供烟囱落位）。 */
function roofSurfaceY(
  oy: number,
  boxW: number,
  roofH: number,
  shape: LodBuildingRecipe['roofShape'],
  x: number,
): number {
  const center = (boxW - 1) / 2;
  const h = roofColumnHeight(shape, boxW, roofH, Math.abs(x - center));
  return oy + roofH - Math.max(0, h);
}

/** 窗样四档。 */
function drawWindows(
  pc: PixelCanvas,
  ox: number,
  oy: number,
  frontW: number,
  bodyH: number,
  recipe: LodBuildingRecipe,
): void {
  const baseY = oy + bodyH - 5;
  const jitter = recipe.windowJitter;
  const put = (x: number, y: number, w: number, h: number): void => {
    if (x < ox + 1 || x + w > ox + frontW - 1) return;
    if (y < oy + 1 || y + h > oy + bodyH - 1) return;
    pc.fillRect(x, y, w, h, WINDOW_GLASS);
    pc.fillRect(x, y + h - 1, w, 1, WINDOW_FRAME);
  };
  switch (recipe.windowPattern) {
    case 0:
      put(ox + 2 + jitter, baseY, 3, 3);
      put(ox + frontW - 5 - jitter, baseY, 3, 3);
      break;
    case 1:
      put(ox + 2 + jitter, baseY, 2, 2);
      put(ox + Math.floor(frontW / 2), baseY, 2, 2);
      put(ox + frontW - 4 - jitter, baseY, 2, 2);
      break;
    case 2:
      put(ox + 2 + jitter, baseY, 4, 3);
      put(ox + frontW - 4 - jitter, baseY - 1, 2, 2);
      break;
    default: {
      const top = baseY - 3;
      put(ox + 2 + jitter, top, 2, 2);
      put(ox + frontW - 4 - jitter, top, 2, 2);
      put(ox + 2 + jitter, baseY, 2, 2);
      put(ox + frontW - 4 - jitter, baseY, 2, 2);
      break;
    }
  }
}

/**
 * roofOpen 室内（近景世界的样子）：掀顶，露出屋内工位与 worker。
 *
 * 结构：背墙（墙面色）+ 地面（陶土/琥珀格）+ 若干工位（桌面 + 16px 高的 worker 剪影
 *   + 头顶 2px 任务标识）。
 */
export function drawOpenBuilding(pc: PixelCanvas, ox: number, oy: number, recipe: LodBuildingRecipe): void {
  const { boxW, boxH } = recipe;
  const wall = buildingColor(recipe.colorVariant.wall);
  const wallShade = buildingColor(recipe.colorVariant.wallShade);
  const floor = groundColor('clay');
  const floorAlt = groundColor('amber');

  const floorH = Math.max(6, Math.round(boxH * 0.32));
  const floorY = oy + boxH - floorH;
  // 背墙（室内进深用色块分层表达：上半墙 + 下半墙）。
  pc.fillRect(ox + 1, oy + 1, boxW - 2, boxH - floorH - 1, wall);
  pc.fillRect(ox + 1, oy + 1, boxW - 2, 2, wallShade);
  // 地面 + 4px 琥珀格（避免整块死色）。
  pc.fillRect(ox + 1, floorY, boxW - 2, floorH, floor);
  for (let ty = floorY; ty < oy + boxH - 1; ty += 4) {
    for (let tx = ox + 1; tx < ox + boxW - 1; tx += 4) {
      if ((tx + ty) % 8 === 0) pc.fillRect(tx, ty, 2, 2, floorAlt);
    }
  }
  // 左右墙（1px 暗边，读得出「这是一间屋」）。
  pc.fillRect(ox, oy, 1, boxH, wallShade);
  pc.fillRect(ox + boxW - 1, oy, 1, boxH, wallShade);

  // 工位：每个 worker 一张桌 + 一个 16px 高剪影 + 头顶任务标识。
  const workers = Math.max(1, recipe.workerCount);
  for (let i = 0; i < workers; i += 1) {
    const slotW = Math.floor((boxW - 4) / workers);
    const deskX = ox + 2 + i * slotW;
    const deskY = floorY + 1;
    const deskW = Math.max(4, Math.min(6, slotW - 1));
    const workerX = deskX + Math.max(0, Math.floor((deskW - 4) / 2));
    const workerBottom = deskY + 2;
    drawWorker(pc, workerX, workerBottom - 16, i % 4);
    // 桌面（画在 worker 之前 ⇒ worker 在桌后）。
    pc.fillRect(deskX, deskY, deskW, 2, buildingColor('copper'));
    pc.fillRect(deskX, deskY + 2, deskW, 1, OUTLINE);
    // 头顶任务标识（D1：近景任务标识在 agent 头顶）。
    pc.fillRect(workerX + 1, workerBottom - 18, 2, 2, buildingColor('sunGold'));
  }

  pc.applySilhouetteOutline(ox, oy, boxW, boxH + 1, OUTLINE);
}

/** 角色剪影（近景）：6×16 源像素。 */
export function drawWorker(pc: PixelCanvas, ox: number, oy: number, colorIndex: number): void {
  const colors = WORKER_COLOR_SETS[colorIndex % WORKER_COLOR_SETS.length];
  pc.fillRect(ox + 1, oy, 4, 2, buildingColor(colors.hair));
  pc.fillRect(ox + 1, oy + 2, 4, 4, buildingColor(colors.skin));
  pc.fillRect(ox + 1, oy + 6, 4, 7, buildingColor(colors.shirt));
  pc.fillRect(ox + 1, oy + 13, 2, 3, buildingColor(colors.legs));
  pc.fillRect(ox + 3, oy + 13, 2, 3, buildingColor(colors.legs));
}

/** 角色配色（**引用** lod-palette 的同一张表，不复制一份）。 */
const WORKER_COLOR_SETS = LOD_WORKER_COLORS;

/** 角色小点（远景）：3×3 —— 中间亮、四周暗，在草地上读得出「这里有人」。 */
export function drawCharacterDot(pc: PixelCanvas, ox: number, oy: number): void {
  pc.fillRect(ox, oy, 3, 3, buildingColor('nightSlate'));
  pc.set(ox + 1, oy + 1, buildingColor('sunGold'));
}

/** 圆圈聚合标识（「屋里有人」的远景信号）：1px 椭圆环，包住建筑底座。 */
export function drawAggregateRing(pc: PixelCanvas, cx: number, cy: number, w: number, h: number): void {
  const a = w / 2;
  const b = h / 2;
  const color = buildingColor('sunGold');
  for (let y = Math.floor(cy - b); y <= Math.ceil(cy + b); y += 1) {
    for (let x = Math.floor(cx - a); x <= Math.ceil(cx + a); x += 1) {
      const dx = (x - cx) / a;
      const dy = (y - cy) / b;
      const v = dx * dx + dy * dy;
      if (v >= 0.82 && v <= 1.18) pc.set(x, y, color);
    }
  }
}

/**
 * 地面图块（256×256 = 16×16 个 16px 格 —— 条款十「一切按 16px 格拼」）。
 *
 * why 256 而不是 16：单格重复 128 次会看出规律；256px 图块在 2048px 宽的镇子上
 *   只重复 8 次，视觉噪声低得多。
 * why 用「逐像素哈希」而不是「整块 16px 变体」：整块变体会排成规则的网格点阵
 *   （实测第一版就是这样 —— 远景一眼看出网格，像棋盘不像草地）；逐像素哈希把噪声
 *   打散，才像草地。
 */
export function drawGroundTile(pc: PixelCanvas): void {
  const grass = groundColor('leaf');
  const grassLight = groundColor('lichen');
  const grassDark = groundColor('mossDark');
  const dirt = groundColor('clay');
  for (let y = 0; y < pc.height; y += 1) {
    for (let x = 0; x < pc.width; x += 1) {
      const h = Math.abs((x * 73856093) ^ (y * 19349663) ^ ((x * y) << 7));
      const bucket = h % 100;
      let color = grass;
      if (bucket < 6) color = grassLight;
      else if (bucket < 11) color = grassDark;
      else if (bucket < 13) color = dirt;
      pc.set(x, y, color);
    }
  }
}
