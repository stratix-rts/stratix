/**
 * 文件职责：**建筑配方**（LOD 大地图 spike；不进生产路径）。
 *
 * 做的是哪一段：按 §三十「建筑差异化：建筑不做模板复制 —— 配方参数化（体型/屋顶形状/
 *   色彩变体/材质），每栋有辨识度」的定案，为**每一栋**建筑生成一份配方。
 *
 * 配方维度（本 spike 取的档位）：
 *   - 体型 3 档（small / medium / large）—— 轮廓宽高不同，占地同档（见下方说明）；
 *   - 屋顶形状 3 档（gable / hip / flat）；
 *   - 色彩变体 4 档（主盘内 4 组墙/顶配色，见 lod-palette.ts）；
 *   - 窗样 4 档 + 烟囱/招牌两个布尔装饰位（打破「模板复制感」的第二层来源）。
 *
 * 组合空间 = 3×3×4×4×2×2 = 576 组 —— 本 spike 在 N≤1000 的规模下**逐栋取不同组合**，
 *   并额外用确定性抖动（窗位置、招牌位置）让同一组合的两栋也不完全一样。
 *
 * 禁止事项：
 *   1. 把配方维度写死成「一个模板 + 换色」（那就是 §三十 明确不做的模板复制感）；
 *   2. 在本模块里画像素（画法在 lod-pixels.ts，配方只管参数）。
 */

import {
  LOD_COLOR_VARIANTS,
  LOD_WORKER_COLOR_COUNT,
  type BuildingColorVariant,
} from './lod-palette';
import { chance, pick, rangeInt } from './lod-rng';

/** 体型档（3 档）。 */
export type BodyTier = 'small' | 'medium' | 'large';

/** 屋顶形状档（3 档）。 */
export type RoofShape = 'gable' | 'hip' | 'flat';

/** 窗样档（4 档）。 */
export type WindowPattern = 0 | 1 | 2 | 3;

/** 一栋建筑的配方（纯数据，无绘制逻辑）。 */
export interface LodBuildingRecipe {
  /** 建筑序号（= 数组下标，便于图集帧名与调试）。 */
  readonly id: number;
  readonly bodyTier: BodyTier;
  readonly roofShape: RoofShape;
  readonly colorVariant: BuildingColorVariant;
  readonly windowPattern: WindowPattern;
  readonly hasChimney: boolean;
  readonly hasSign: boolean;
  /** 屋里的 worker 数（0 = 屋里没人 ⇒ 远景不挂圆圈聚合标识）。 */
  readonly workerCount: number;
  /** 角色配色序号（远景小点与近景剪影共用）。 */
  readonly workerColorIndex: number;
  /** 体型 ⇒ 精灵盒尺寸（源像素；1 世界像素 = 1 源像素，条款一）。 */
  readonly boxW: number;
  readonly boxH: number;
  /** 墙体高度（不含屋顶）。 */
  readonly bodyH: number;
  /** 屋顶高度。 */
  readonly roofH: number;
  /** 确定性抖动：墙高 ±2px（让同体型档的两栋剪影也不同）。 */
  readonly heightJitter: number;
  /** 确定性抖动：窗的水平偏移（0..2），让同组合的两栋不完全一样。 */
  readonly windowJitter: number;
  /** 确定性抖动：招牌/烟囱的横向偏移（0..2）。 */
  readonly ornamentJitter: number;
}

/** 体型档 ⇒ 盒尺寸（源像素）。 */
const TIER_GEOMETRY: Readonly<Record<BodyTier, { boxW: number; bodyH: number; roofH: number }>> =
  Object.freeze({
    small: Object.freeze({ boxW: 20, bodyH: 12, roofH: 9 }),
    medium: Object.freeze({ boxW: 24, bodyH: 15, roofH: 11 }),
    large: Object.freeze({ boxW: 28, bodyH: 18, roofH: 12 }),
  });

/** 精灵盒高度上限（含 1px 描边 ⇒ 实际占 31px，落在 32px 图集格内）。 */
const MAX_BOX_H = 30;

const TIERS: readonly BodyTier[] = Object.freeze(['small', 'medium', 'large']);
const ROOFS: readonly RoofShape[] = Object.freeze(['gable', 'hip', 'flat']);

/** 造型配方（确定性：同一 rng 序列 ⇒ 同一配方）。 */
export function makeRecipe(id: number, rng: () => number): LodBuildingRecipe {
  const bodyTier = pick(rng, TIERS);
  const roofShape = pick(rng, ROOFS);
  const colorVariant = pick(rng, LOD_COLOR_VARIANTS);
  const geometry = TIER_GEOMETRY[bodyTier];
  // 屋里有人 ≈ 三成半（远景靠圆圈聚合标识读「活不活跃」——密度不能太高也不能全空）。
  const workerCount = chance(rng, 0.35) ? rangeInt(rng, 1, 3) : 0;
  // 墙高抖动：同一体型档内也允许 ±2px（剪影优先：轮廓要能互相区分）。
  const heightJitter = rangeInt(rng, 0, 2);
  const bodyH = Math.min(geometry.bodyH + heightJitter, MAX_BOX_H - geometry.roofH);
  return {
    id,
    bodyTier,
    roofShape,
    colorVariant,
    windowPattern: rangeInt(rng, 0, 3) as WindowPattern,
    hasChimney: chance(rng, 0.45),
    hasSign: chance(rng, 0.3),
    workerCount,
    workerColorIndex: rangeInt(rng, 0, LOD_WORKER_COLOR_COUNT - 1),
    boxW: geometry.boxW,
    boxH: bodyH + geometry.roofH,
    bodyH,
    roofH: geometry.roofH,
    heightJitter,
    windowJitter: rangeInt(rng, 0, 2),
    ornamentJitter: rangeInt(rng, 0, 2),
  };
}
