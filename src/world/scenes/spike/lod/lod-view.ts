/**
 * 文件职责：**LOD 档位与视口的共享口径**（LOD 大地图 spike；不进生产路径）。
 *
 * 做的是哪一段：把「远景 ⇄ 近景」这两个档位的**公共语义**抽成一处 ——
 *   档位名、缩放倍率、可见世界矩形、圆圈聚合标识的尺寸档 ——
 *   供 **canvas2d 直渲档**（lod-canvas2d.ts）与 **WebGL 档**（lod-scene.ts）共用。
 *
 * why 必须共用：本单的结论是「canvas2d 直渲 / A-1 WebGL 切口 / B 升 v4」三选一，
 *   而三选一的前提是**两档在同一口径下可比** —— 同一块画布、同一座镇、同一缩放倍率、
 *   同一可见世界矩形、同一圈尺寸档。任何一边偷偷改了口径，比较就是假的。
 *
 * 术语（按 docs/UBIQUITOUS-LANGUAGE.md 与 owner §三十）：
 *   - 远景 far  = roofClosed 整镇 + 角色小点 + 圆圈聚合标识；
 *   - 近景 near = roofOpen 揭顶室内（工位 / worker 位点），其余建筑按视口裁剪。
 */

import type { TownBuilding, TownData } from './lod-town';

/** LOD 档位。 */
export type LodLevel = 'far' | 'near';

/** 远景相机缩放（1:1，零重采样）。 */
export const LOD_FAR_ZOOM = 1;

/** 近景相机缩放（整数比 3:1；像素宪法条款四白名单内）。 */
export const LOD_NEAR_ZOOM = 3;

/**
 * 圆圈聚合标识的直径（按体型档三档）。
 *
 * 直径 = 建筑宽 + 10（左右各留 5px 缝）；圆心落在建筑**底座中心**（地面上），
 * 像一圈「地里画出来的选中环」—— why 是正圆不是压扁的椭圆：远景里「圈住一栋楼」
 * 这个动作必须一眼读出来，压扁的椭圆会读成「地上的一道弧线」。
 */
export const LOD_RING_SIZES: readonly number[] = Object.freeze([30, 34, 38]);

/** 体型档 → 圆圈尺寸档下标。 */
export function lodRingTier(bodyTier: string): number {
  if (bodyTier === 'medium') return 1;
  if (bodyTier === 'large') return 2;
  return 0;
}

/** 可见世界矩形（世界像素）+ 相机中心。 */
export interface LodView {
  readonly level: LodLevel;
  /** 缩放倍率（整数比）。 */
  readonly zoom: number;
  /** 相机中心（世界像素）。 */
  readonly centerX: number;
  readonly centerY: number;
  /** 可见世界矩形左上角 + 尺寸（世界像素）。 */
  readonly worldX: number;
  readonly worldY: number;
  readonly worldW: number;
  readonly worldH: number;
}

/**
 * 算某一档位的可见世界矩形。
 *
 * 远景：zoom=1，可见矩形 = 画布矩形（0,0,viewW,viewH）——整镇一屏可见，不靠分块滚动。
 * 近景：zoom=3，相机中心 = 聚焦建筑的底座中心，可见矩形 = 中心 ± (画布/2)/zoom。
 */
export function computeLodView(
  level: LodLevel,
  town: TownData,
  viewW: number,
  viewH: number,
): LodView {
  if (level === 'far') {
    return {
      level,
      zoom: LOD_FAR_ZOOM,
      centerX: viewW / 2,
      centerY: viewH / 2,
      worldX: 0,
      worldY: 0,
      worldW: viewW,
      worldH: viewH,
    };
  }
  const focus = town.buildings[town.focusBuildingId];
  const centerX = focus ? focus.baseX : viewW / 2;
  const centerY = focus ? focus.baseY : viewH / 2;
  const worldW = viewW / LOD_NEAR_ZOOM;
  const worldH = viewH / LOD_NEAR_ZOOM;
  return {
    level,
    zoom: LOD_NEAR_ZOOM,
    centerX,
    centerY,
    worldX: centerX - worldW / 2,
    worldY: centerY - worldH / 2,
    worldW,
    worldH,
  };
}

/** 建筑是否落在可见世界矩形内（留 margin 像素余量，避免边缘建筑被切一半）。 */
export function buildingInView(
  building: TownBuilding,
  view: LodView,
  margin: number,
): boolean {
  return (
    building.x + building.boxW >= view.worldX - margin &&
    building.x <= view.worldX + view.worldW + margin &&
    building.y + building.boxH >= view.worldY - margin &&
    building.y <= view.worldY + view.worldH + margin
  );
}
