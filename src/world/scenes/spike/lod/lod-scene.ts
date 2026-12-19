/**
 * 文件职责：**LOD 大地图 spike 的 Phaser 场景（WebGL 档）**（不进生产路径）。
 *
 * 做的是哪一段：把「程序化生镇」的数据变成 Phaser 3.90 场景里的真实显示对象，
 *   并实现**两级 LOD 切换**：
 *   - 远景（far）：roofClosed 整镇 + 角色小点 + 圆圈聚合标识，相机 zoom=1（1:1，零重采样）；
 *   - 近景（near）：相机 zoom=3（整数比，条款四白名单），聚焦一栋的 roofOpen 室内，
 *     其余建筑按视口裁剪（只留看得见的）。
 *
 * 纪律：
 *   1. **不进 scene-switch 注册表** —— 本场景只由 demo 页自己 new 出来；
 *   2. **相机缩放只用整数比**（1 与 3，都在 PIXEL_SCALE_ALLOWED 白名单里）；
 *   3. **远景全量渲染**（不裁剪）—— 「整镇渲染」就是「N 栋同帧同屏」；
 *      近景才做视口裁剪（这也正是两级 LOD 的性能分野）；
 *   4. **档位语义与 canvas2d 档共用 lod-view.ts** —— 两档口径必须逐字一致，
 *      否则「canvas2d vs WebGL」的比较就是假的。
 */

import Phaser from 'phaser';

import { packAtlas, type AtlasEntry } from './lod-atlas';
import {
  drawAggregateRing,
  drawCharacterDot,
  drawClosedBuilding,
  drawGroundTile,
  drawOpenBuilding,
  PixelCanvas,
} from './lod-pixels';
import { buildingColor } from './lod-palette';
import {
  buildingInView,
  computeLodView,
  LOD_RING_SIZES,
  lodRingTier,
  type LodLevel,
} from './lod-view';
import type { TownData } from './lod-town';

/** 场景键（demo 页专用，不进 scene-switch）。 */
export const LOD_SCENE_KEY = 'lod-spike-scene';

/** 纹理键。 */
export const LOD_CLOSED_TEXTURE = 'lod-closed';
/** 纹理键。 */
export const LOD_OPEN_TEXTURE = 'lod-open';
/** 纹理键。 */
export const LOD_GROUND_TEXTURE = 'lod-ground';
/** 纹理键。 */
export const LOD_RING_TEXTURE = 'lod-ring';
/** 纹理键。 */
export const LOD_DOT_TEXTURE = 'lod-dot';

/** 场景启动数据。 */
export interface LodSceneData {
  readonly town: TownData;
  /** 画布尺寸（世界像素 = 源像素；相机 zoom=1 时 1 画布像素 = 1 世界像素）。 */
  readonly viewW: number;
  readonly viewH: number;
  /** 切到近景的触发帧号（-1 = 不自动切换，由页面侧 API 触发）。 */
  readonly switchAtFrame: number;
}

export class LodScene extends Phaser.Scene {
  private town!: TownData;
  private viewW = 0;
  private viewH = 0;
  private switchAtFrame = -1;
  private frameCount = 0;

  /** 当前档位（页面侧读它判断「切换发生在哪一帧」）。 */
  level: LodLevel = 'far';

  /** 切档发生的时刻（performance.now）；页面侧用它算「切换帧总耗时」。 */
  switchStartMs = 0;
  /** 切档操作本身的耗时（不含随后那帧的渲染）。 */
  switchOpMs = 0;

  /** 建筑精灵（远景 roofClosed / 近景部分 roofOpen）。 */
  readonly buildingSprites: Phaser.GameObjects.Image[] = [];
  /** 圆圈聚合标识精灵（远景信号）。 */
  readonly ringSprites: Phaser.GameObjects.Image[] = [];
  /** 角色小点精灵（远景信号）。 */
  readonly dotSprites: Phaser.GameObjects.Image[] = [];

  constructor() {
    super(LOD_SCENE_KEY);
  }

  init(data: LodSceneData): void {
    this.town = data.town;
    this.viewW = data.viewW;
    this.viewH = data.viewH;
    this.switchAtFrame = data.switchAtFrame;
  }

  create(): void {
    const town = this.town;

    // —— 地面（单张图块贴图，1 个 draw call）——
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
    this.textures.addCanvas(LOD_GROUND_TEXTURE, groundCanvas);
    const ground = this.add.tileSprite(0, 0, this.viewW, this.viewH, LOD_GROUND_TEXTURE);
    ground.setOrigin(0, 0);
    ground.setDepth(-100);

    // —— 建筑图集（roofClosed：N 帧，1 张纹理）——
    const closedAtlas = packAtlas(
      town.buildings.map((building) => ({
        frame: `b${building.id}`,
        draw: (pc: PixelCanvas) => drawClosedBuilding(pc, 0, 0, building.recipe),
      })),
    );
    this.registerAtlas(LOD_CLOSED_TEXTURE, closedAtlas.entries, closedAtlas.canvas);

    // —— 室内图集（roofOpen：只有「屋里有人」的建筑才需要）——
    const openAtlas = packAtlas(
      town.buildings
        .filter((building) => building.recipe.workerCount > 0)
        .map((building) => ({
          frame: `o${building.id}`,
          draw: (pc: PixelCanvas) => drawOpenBuilding(pc, 0, 0, building.recipe),
        })),
    );
    this.registerAtlas(LOD_OPEN_TEXTURE, openAtlas.entries, openAtlas.canvas);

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
    this.registerAtlas(LOD_RING_TEXTURE, ringEntries, ringCanvas);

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
    this.textures.addCanvas(LOD_DOT_TEXTURE, dotCanvas);

    // —— 显示对象 ——
    for (const building of town.buildings) {
      const sprite = this.add.image(building.x, building.y, LOD_CLOSED_TEXTURE, `b${building.id}`);
      sprite.setOrigin(0, 0);
      sprite.setDepth(building.baseY);
      this.buildingSprites.push(sprite);
    }
    for (const building of town.buildings) {
      if (building.recipe.workerCount <= 0) continue;
      const tier = lodRingTier(building.recipe.bodyTier);
      const ring = this.add.image(building.baseX, building.baseY, LOD_RING_TEXTURE, `r${tier}`);
      // 圆心 = 建筑底座中心（图集格是正方形 ⇒ 原点取中心）。
      ring.setOrigin(0.5, 0.5);
      // 圈画在建筑**前面**：远景里要一眼看见「这栋被圈住了」⇒ 圈不能被楼挡住。
      ring.setDepth(building.baseY + 1);
      this.ringSprites.push(ring);
    }
    for (const dot of town.dots) {
      const sprite = this.add.image(dot.x + 1, dot.y + 1, LOD_DOT_TEXTURE);
      sprite.setDepth(dot.y + 2);
      this.dotSprites.push(sprite);
    }

    this.applyFar();
  }

  /** 登记一张图集纹理（画布 + 帧表）。 */
  private registerAtlas(key: string, entries: readonly AtlasEntry[], canvas: HTMLCanvasElement): void {
    const texture = this.textures.addCanvas(key, canvas);
    if (!texture) throw new Error(`[lod] 纹理注册失败：${key}`);
    for (const entry of entries) {
      texture.add(entry.frame, 0, entry.x, entry.y, entry.w, entry.h);
    }
  }

  /** 远景：roofClosed 整镇 + 相机 zoom=1（整镇一屏可见）。 */
  private applyFar(): void {
    const view = computeLodView('far', this.town, this.viewW, this.viewH);
    this.level = 'far';
    const cam = this.cameras.main;
    cam.setZoom(view.zoom);
    cam.centerOn(view.centerX, view.centerY);
    for (let i = 0; i < this.buildingSprites.length; i += 1) {
      const sprite = this.buildingSprites[i];
      sprite.setTexture(LOD_CLOSED_TEXTURE, `b${this.town.buildings[i].id}`);
      sprite.setVisible(true);
    }
    for (const ring of this.ringSprites) ring.setVisible(true);
    for (const dot of this.dotSprites) dot.setVisible(true);
  }

  /** 切到近景（roofOpen + 视口裁剪）。 */
  setNear(): void {
    const started = performance.now();
    const town = this.town;
    const view = computeLodView('near', town, this.viewW, this.viewH);
    this.level = 'near';

    const cam = this.cameras.main;
    cam.setZoom(view.zoom);
    // ★ 用 centerOn 对焦（Phaser 自己算 scroll ⇒ 不会踩「scroll 与 zoom 关系」的坑）。
    cam.centerOn(view.centerX, view.centerY);

    for (let i = 0; i < this.buildingSprites.length; i += 1) {
      const sprite = this.buildingSprites[i];
      const building = town.buildings[i];
      const visible = buildingInView(building, view, 64);
      sprite.setVisible(visible);
      if (visible && building.id === town.focusBuildingId && building.recipe.workerCount > 0) {
        // 聚焦的那栋掀顶（roofOpen）：换纹理到室内图集。
        sprite.setTexture(LOD_OPEN_TEXTURE, `o${building.id}`);
      }
    }
    // 远景信号在近景收起（圆圈聚合标识是远景语言；近景改读屋内细节）。
    for (const ring of this.ringSprites) ring.setVisible(false);
    for (const dot of this.dotSprites) dot.setVisible(false);

    this.switchStartMs = started;
    this.switchOpMs = performance.now() - started;
  }

  /** 切回远景（roofClosed 整镇）。 */
  setFar(): void {
    const started = performance.now();
    this.applyFar();
    this.switchStartMs = started;
    this.switchOpMs = performance.now() - started;
  }

  /** 每帧推进：switch 模式到点自动切档（切换发生在**帧内**，便于测「切换瞬间帧耗时」）。 */
  override update(): void {
    this.frameCount += 1;
    if (this.switchAtFrame >= 0 && this.frameCount === this.switchAtFrame && this.level === 'far') {
      this.setNear();
    }
  }

  /** 场景统计（供报告引用）。 */
  stats(): {
    buildings: number;
    rings: number;
    dots: number;
    displayObjects: number;
    textures: number;
    level: LodLevel;
    zoom: number;
    focusBuildingId: number;
    switchOpMs: number;
  } {
    return {
      buildings: this.buildingSprites.length,
      rings: this.ringSprites.length,
      dots: this.dotSprites.length,
      displayObjects: this.children.list.length,
      textures: this.textures.getTextureKeys().length,
      level: this.level,
      zoom: this.cameras.main.zoom,
      focusBuildingId: this.town.focusBuildingId,
      switchOpMs: this.switchOpMs,
    };
  }
}

/** 圆圈标识颜色（供报告/调试用；色值仍来自主盘）。 */
export const LOD_RING_COLOR = buildingColor('sunGold');
