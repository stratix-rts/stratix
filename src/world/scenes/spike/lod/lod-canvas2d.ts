/**
 * 文件职责：**LOD 大地图 spike 的 canvas2d 直渲档**（A 档候选；不进生产路径）。
 *
 * 做的是哪一段：同一份程序化小镇（lod-town.ts）用**纯 Canvas2D** 直接画出来 ——
 *   图集（lod-atlas.ts）里的 N 栋 roofClosed 建筑每帧 drawImage 一次，
 *   外加角色小点与圆圈聚合标识；近景（roofOpen + 视口裁剪）同理。
 *
 * why 要这一档：本单要给「canvas2d 直渲可行 / 需 A-1 WebGL 切口 / 需 B 升 v4」三选一结论，
 *   光有 WebGL（Phaser）一档的数字没法比较 ⇒ 必须把 **A 档（canvas2d）** 与
 *   **WebGL 档**放在同一台机器、同一块画布、同一座镇、同一套口径下各测一遍。
 *
 * 口径与 WebGL 档严格对齐（改任何一处都要同步改 lod-scene.ts）：
 *   - 画布 2048×1152（世界像素 = 源像素，1:1）；
 *   - 远景 zoom=1（零重采样）；近景 zoom=3（整数比，白名单内）；
 *   - 每帧「绘制 + 强制同步」耗时：canvas2d 的强制同步 = `ctx.getImageData(0,0,1,1)`
 *     （触发光栅化；与仓内 spike/bench 的口径同源，见 spike/bench/pages/scenarios/common.js）；
 *   - 「渲染调用数」= 每帧 drawImage / fillRect 次数 —— canvas2d 没有 GL draw call，
 *     它的等价物就是**绘制调用**数（WebGL 档那边数的是真实 gl.drawArrays/drawElements）。
 *
 * 禁止事项：
 *   1. 写死坐标表（那就不是程序化生镇了）；
 *   2. 用 `Math.random()`（破坏可复算性 —— 数字必须能被别人重跑出来）。
 */

import { packAtlas, type AtlasEntry, type BuiltAtlas } from './lod-atlas';
import {
  drawAggregateRing,
  drawCharacterDot,
  drawClosedBuilding,
  drawGroundTile,
  drawOpenBuilding,
  PixelCanvas,
} from './lod-pixels';
import {
  buildingInView,
  computeLodView,
  LOD_RING_SIZES,
  lodRingTier,
  type LodLevel,
  type LodView,
} from './lod-view';
import type { TownBuilding, TownData, TownDot } from './lod-town';

/** 绘制项（按深度排序后逐项绘制；与 Phaser 档的 depth 口径一一对应）。 */
type DrawItem =
  | { readonly kind: 'building'; readonly depth: number; readonly building: TownBuilding }
  | { readonly kind: 'ring'; readonly depth: number; readonly building: TownBuilding; readonly tier: number }
  | { readonly kind: 'dot'; readonly depth: number; readonly dot: TownDot };

/** canvas2d 直渲器。 */
export type Canvas2dContextMode = 'omit' | 'explicit-false' | 'cpu';

export interface Canvas2dOptions {
  /**
   * 画布上下文的创建方式（三档受控 A/B）。
   *
   * why 分三档：R4 两轮实测里，canvas2d 档的帧耗时出现了 6 倍量级的跨轮差异
   *   （同机同格 n=200：118.5ms vs 19.8ms），而**两轮之间 canvas2d 路径只改了
   *   getContext 的 options 字面量**（R3 原样 `{ alpha: false }` vs 本轮 `{ alpha: false,
   *   willReadFrequently: false }`）⇒ 必须把「省略该键 / 显式 false / 显式 true」
   *   三种写法在同一浏览器会话里背靠背各测一遍，才能定位到底是画布后端差异
   *   还是跨轮环境差异（SPIKE-LOD-MAP.md §3.3）。
   */
  readonly contextMode?: Canvas2dContextMode;
}
export class Canvas2dRenderer {
  private readonly town: TownData;
  private readonly viewW: number;
  private readonly viewH: number;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly closedAtlas: BuiltAtlas;
  private readonly openAtlas: BuiltAtlas;
  private readonly ringAtlas: BuiltAtlas;
  private readonly dotCanvas: HTMLCanvasElement;
  private readonly closedRects: Map<string, AtlasEntry>;
  private readonly openRects: Map<string, AtlasEntry>;
  private readonly ringRects: Map<string, AtlasEntry>;
  private readonly groundPattern: CanvasPattern | null;
  private readonly items: DrawItem[];
  private view: LodView;
  private calls = 0;

  /** 当前档位（页面侧读它判断「切换发生在哪一帧」）。 */
  level: LodLevel = 'far';

  constructor(
    town: TownData,
    viewW: number,
    viewH: number,
    options: Canvas2dOptions = {},
  ) {
    this.town = town;
    this.viewW = viewW;
    this.viewH = viewH;
    this.view = computeLodView('far', town, viewW, viewH);

    this.canvas = document.createElement('canvas');
    this.canvas.width = viewW;
    this.canvas.height = viewH;
    // 画布上下文三档（见 Canvas2dOptions）：
    //   'omit'         —— R3 原样：{ alpha: false }，**不出现** willReadFrequently 键；
    //   'explicit-false'—— { alpha: false, willReadFrequently: false }（键显式给 false）；
    //   'cpu'          —— { alpha: false, willReadFrequently: true }（强制 CPU 侧画布）。
    const mode: Canvas2dContextMode = options.contextMode ?? 'omit';
    const ctx =
      mode === 'omit'
        ? this.canvas.getContext('2d', { alpha: false })
        : this.canvas.getContext('2d', {
            alpha: false,
            willReadFrequently: mode === 'cpu',
          });
    if (!ctx) throw new Error('[lod] canvas 2d context unavailable');
    this.ctx = ctx;
    ctx.imageSmoothingEnabled = false;

    // —— 地面图块（256×256 贴图；canvas2d 用 createPattern 平铺）——
    const groundCanvas = document.createElement('canvas');
    groundCanvas.width = 256;
    groundCanvas.height = 256;
    const groundCtx = groundCanvas.getContext('2d');
    if (!groundCtx) throw new Error('[lod] canvas 2d context unavailable');
    const groundImage = groundCtx.createImageData(256, 256);
    const groundPixels = new PixelCanvas(256, 256);
    drawGroundTile(groundPixels);
    groundPixels.blitTo(groundImage, 0, 0);
    groundCtx.putImageData(groundImage, 0, 0);
    this.groundPattern = ctx.createPattern(groundCanvas, 'repeat');

    // —— 建筑图集（roofClosed：N 帧，1 张纹理）——
    this.closedAtlas = packAtlas(
      town.buildings.map((building) => ({
        frame: `b${building.id}`,
        draw: (pc: PixelCanvas) => drawClosedBuilding(pc, 0, 0, building.recipe),
      })),
    );
    this.closedRects = this.rectMap(this.closedAtlas);

    // —— 室内图集（roofOpen：只有「屋里有人」的建筑才需要）——
    this.openAtlas = packAtlas(
      town.buildings
        .filter((building) => building.recipe.workerCount > 0)
        .map((building) => ({
          frame: `o${building.id}`,
          draw: (pc: PixelCanvas) => drawOpenBuilding(pc, 0, 0, building.recipe),
        })),
    );
    this.openRects = this.rectMap(this.openAtlas);

    // —— 圆圈聚合标识图集（三档尺寸，1 张纹理）——
    const ringStride = LOD_RING_SIZES[LOD_RING_SIZES.length - 1] + 2;
    const ringCanvas = document.createElement('canvas');
    ringCanvas.width = ringStride * LOD_RING_SIZES.length;
    ringCanvas.height = ringStride;
    const ringCtx = ringCanvas.getContext('2d');
    if (!ringCtx) throw new Error('[lod] canvas 2d context unavailable');
    const ringImage = ringCtx.createImageData(ringCanvas.width, ringCanvas.height);
    const ringEntries: AtlasEntry[] = [];
    LOD_RING_SIZES.forEach((size, index) => {
      const cell = new PixelCanvas(ringStride, ringStride);
      drawAggregateRing(cell, ringStride / 2, ringStride / 2, size, size);
      cell.blitTo(ringImage, index * ringStride, 0);
      ringEntries.push({
        frame: `r${index}`,
        x: index * ringStride,
        y: 0,
        w: ringStride,
        h: ringStride,
      });
    });
    ringCtx.putImageData(ringImage, 0, 0);
    this.ringAtlas = { canvas: ringCanvas, entries: ringEntries };
    this.ringRects = this.rectMap(this.ringAtlas);

    // —— 角色小点纹理（3×3）——
    const dotCanvas = document.createElement('canvas');
    dotCanvas.width = 3;
    dotCanvas.height = 3;
    const dotCtx = dotCanvas.getContext('2d');
    if (!dotCtx) throw new Error('[lod] canvas 2d context unavailable');
    const dotImage = dotCtx.createImageData(3, 3);
    const dotPixels = new PixelCanvas(3, 3);
    drawCharacterDot(dotPixels, 0, 0);
    dotPixels.blitTo(dotImage, 0, 0);
    dotCtx.putImageData(dotImage, 0, 0);
    this.dotCanvas = dotCanvas;

    // —— 绘制表（按深度排序；插入序与 Phaser 档的 display list 插入序一致）——
    const items: DrawItem[] = [];
    for (const building of town.buildings) {
      items.push({ kind: 'building', depth: building.baseY, building });
    }
    for (const building of town.buildings) {
      if (building.recipe.workerCount <= 0) continue;
      items.push({
        kind: 'ring',
        depth: building.baseY + 1,
        building,
        tier: lodRingTier(building.recipe.bodyTier),
      });
    }
    for (const dot of town.dots) {
      items.push({ kind: 'dot', depth: dot.y + 2, dot });
    }
    items.sort((a, b) => a.depth - b.depth);
    this.items = items;
  }

  /** 帧表 → 源矩形表。 */
  private rectMap(atlas: BuiltAtlas): Map<string, AtlasEntry> {
    const map = new Map<string, AtlasEntry>();
    for (const entry of atlas.entries) map.set(entry.frame, entry);
    return map;
  }

  /** 挂到页面（canvas2d 档没有 Phaser 壳，需要自己进 DOM）。 */
  mount(host: HTMLElement): void {
    host.appendChild(this.canvas);
  }

  /** 切到近景（roofOpen + 视口裁剪）。 */
  setNear(): void {
    this.level = 'near';
    this.view = computeLodView('near', this.town, this.viewW, this.viewH);
  }

  /** 切回远景（roofClosed 整镇）。 */
  setFar(): void {
    this.level = 'far';
    this.view = computeLodView('far', this.town, this.viewW, this.viewH);
  }

  /** 当前可见世界矩形。 */
  currentView(): LodView {
    return this.view;
  }

  /**
   * 画一帧（远景整镇 / 近景裁剪 + 掀顶）。
   *
   * @returns 本帧的绘制调用数（canvas2d 的「渲染调用数」）。
   */
  draw(): number {
    const ctx = this.ctx;
    const view = this.view;
    this.calls = 0;

    // 相机：整数缩放 + 整数偏移 ⇒ 像素对齐（无亚像素）。
    const zoom = view.zoom;
    const offsetX = this.viewW / 2 - view.centerX * zoom;
    const offsetY = this.viewH / 2 - view.centerY * zoom;
    ctx.setTransform(zoom, 0, 0, zoom, offsetX, offsetY);
    ctx.imageSmoothingEnabled = false;

    // 地面（1 次填充）。
    if (this.groundPattern) {
      ctx.fillStyle = this.groundPattern;
      ctx.fillRect(view.worldX - 1, view.worldY - 1, view.worldW + 2, view.worldH + 2);
      this.calls += 1;
    }

    const near = view.level === 'near';
    const margin = near ? 64 : 0;
    const focusId = this.town.focusBuildingId;

    for (const item of this.items) {
      if (item.kind === 'building') {
        const building = item.building;
        if (near && !buildingInView(building, view, margin)) continue;
        const useOpen = near && building.id === focusId && building.recipe.workerCount > 0;
        const rect = useOpen ? this.openRects.get(`o${building.id}`) : undefined;
        if (useOpen && rect) {
          this.blit(this.openAtlas.canvas, rect, building.x, building.y);
          continue;
        }
        const closed = this.closedRects.get(`b${building.id}`);
        if (closed) this.blit(this.closedAtlas.canvas, closed, building.x, building.y);
        continue;
      }
      if (item.kind === 'ring') {
        // 圆圈聚合标识是**远景语言**：近景改读屋内细节，远景信号在近景收起。
        if (near) continue;
        const rect = this.ringRects.get(`r${item.tier}`);
        if (!rect) continue;
        // 圆心 = 建筑底座中心；源图集格是正方形（stride×stride）⇒ 画在中心点。
        this.blit(
          this.ringAtlas.canvas,
          rect,
          item.building.baseX - rect.w / 2,
          item.building.baseY - rect.h / 2,
        );
        continue;
      }
      // 角色小点（远景信号）。
      if (near) continue;
      this.blit(this.dotCanvas, { frame: 'dot', x: 0, y: 0, w: 3, h: 3 }, item.dot.x + 1, item.dot.y + 1);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return this.calls;
  }

  /** 一次 drawImage（计数 +1）。 */
  private blit(src: HTMLCanvasElement, rect: AtlasEntry, dx: number, dy: number): void {
    this.ctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, dx, dy, rect.w, rect.h);
    this.calls += 1;
  }

  /** 强制同步（触发 canvas2d 光栅化；与 WebGL 档的 readPixels 对齐）。 */
  sync(): void {
    this.ctx.getImageData(0, 0, 1, 1);
  }

  /**
   * 当前帧原图（**拷贝**一份 —— 原画布下一帧会被改写，直接返回会拿到"后来那帧"）。
   */
  snapshot(): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('[lod] canvas 2d context unavailable');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, 0, 0);
    return out;
  }

  /** 场景统计（供报告引用）。 */
  stats(): {
    buildings: number;
    rings: number;
    dots: number;
    drawItems: number;
    level: LodLevel;
    zoom: number;
    focusBuildingId: number;
  } {
    return {
      buildings: this.town.buildings.length,
      rings: this.town.markedBuildingIds.length,
      dots: this.town.dots.length,
      drawItems: this.items.length,
      level: this.level,
      zoom: this.view.zoom,
      focusBuildingId: this.town.focusBuildingId,
    };
  }
}
