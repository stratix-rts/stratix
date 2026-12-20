/**
 * 文件职责：**程序化生镇**（LOD 大地图 spike；不进生产路径）。
 *
 * 做的是哪一段：给定 (seed, N) 生成一座**可复算**的镇 —— 地块网格、建筑落位、
 *   角色小点、以及「屋里有人」的圆圈聚合标识挂点。
 *
 * 布局口径（本 spike 的简化，与成文规格的差异在报告里如实记账）：
 *   - 地块格 48×48 源像素 = 3×3 个 16px 格（条款十：一切按 16px 格拼）；
 *   - 网格 42 列 × 24 行 = 1008 块 —— **N ≤ 1000 时整镇一屏可见**（远景 zoom=1），
 *     这是「整镇渲染」在本单里的可判口径：所有 N 栋同帧同屏，不靠分块滚动；
 *   - 建筑轮廓尺寸由体型档决定（20/24/28 宽），都装得进 48px 地块；
 *   - 建筑底座落在地块内「街道带」之上（地块底部 8px 留给街道与小点）。
 *
 * 禁止事项：写死坐标表（那就不是程序化生镇了）；用 `Math.random()`。
 */

import { makeRecipe, type LodBuildingRecipe } from './lod-recipe';
import { mulberry32, rangeInt, shuffle } from './lod-rng';

/** 地块边长（源像素；= 3 个 16px 格）。 */
export const LOD_LOT_SIZE = 48;
/** 地块网格列数。 */
export const LOD_LOT_COLS = 42;
/** 地块网格行数。 */
export const LOD_LOT_ROWS = 24;
/** 城镇世界尺寸（源像素）。 */
export const LOD_WORLD_W = LOD_LOT_COLS * LOD_LOT_SIZE;
/** 城镇世界高度（源像素）。 */
export const LOD_WORLD_H = LOD_LOT_ROWS * LOD_LOT_SIZE;

/** 一栋建筑在镇上的落位。 */
export interface TownBuilding {
  readonly id: number;
  readonly recipe: LodBuildingRecipe;
  readonly lotCol: number;
  readonly lotRow: number;
  /** 精灵左上角（世界像素，源像素 = 世界像素）。 */
  readonly x: number;
  readonly y: number;
  readonly boxW: number;
  readonly boxH: number;
  /** 底座中心（圆圈聚合标识的圆心）。 */
  readonly baseX: number;
  readonly baseY: number;
}

/** 远景的角色小点（§三十：远景角色缩略为小点）。 */
export interface TownDot {
  readonly x: number;
  readonly y: number;
}

/** 一座镇的全量数据。 */
export interface TownData {
  readonly seed: number;
  readonly n: number;
  readonly cols: number;
  readonly rows: number;
  readonly lotSize: number;
  readonly worldW: number;
  readonly worldH: number;
  readonly buildings: readonly TownBuilding[];
  readonly dots: readonly TownDot[];
  /** 挂圆圈聚合标识的建筑下标（「屋里有人」）。 */
  readonly markedBuildingIds: readonly number[];
  /** 近景聚焦的建筑下标（屋里人最多的那栋；并列时取下标最小者 ⇒ 可复算）。 */
  readonly focusBuildingId: number;
}

/** 生一座镇（确定性）。 */
export function buildTown(n: number, seed: number): TownData {
  const rng = mulberry32(seed);
  const lotCount = LOD_LOT_COLS * LOD_LOT_ROWS;
  const capped = Math.max(0, Math.min(n, lotCount));

  // 占哪几块地：把地块编号洗牌后取前 capped 个（散布而非成片 ⇒ 镇子不呆板）。
  const lots = shuffle(rng, Array.from({ length: lotCount }, (_, i) => i)).slice(0, capped);

  const buildings: TownBuilding[] = [];
  const dots: TownDot[] = [];
  const markedBuildingIds: number[] = [];
  let focusId = 0;
  let focusWorkers = -1;

  for (let i = 0; i < capped; i += 1) {
    const lot = lots[i];
    const col = lot % LOD_LOT_COLS;
    const row = Math.floor(lot / LOD_LOT_COLS);
    const recipe = makeRecipe(i, rng);
    const lotX = col * LOD_LOT_SIZE;
    const lotY = row * LOD_LOT_SIZE;
    // 底座落在地块内街道带之上；水平居中（对齐到 2px 网格）。
    const baseY = lotY + LOD_LOT_SIZE - 8;
    const x = lotX + Math.round((LOD_LOT_SIZE - recipe.boxW) / 4) * 2;
    const y = baseY - recipe.boxH;
    const baseX = x + Math.floor(recipe.boxW / 2);
    buildings.push({
      id: i,
      recipe,
      lotCol: col,
      lotRow: row,
      x,
      y,
      boxW: recipe.boxW,
      boxH: recipe.boxH,
      baseX,
      baseY,
    });

    if (recipe.workerCount > 0) {
      markedBuildingIds.push(i);
      // 屋外小点：走在建筑前的街道带上（横向抖动，避免一排对齐的呆点）。
      const dotCount = rangeInt(rng, 1, 2);
      for (let d = 0; d < dotCount; d += 1) {
        dots.push({
          x: lotX + 4 + rangeInt(rng, 0, LOD_LOT_SIZE - 8),
          y: baseY + 2 + rangeInt(rng, 0, 2),
        });
      }
    }
    if (recipe.workerCount > focusWorkers) {
      focusWorkers = recipe.workerCount;
      focusId = i;
    }
  }

  return {
    seed,
    n: capped,
    cols: LOD_LOT_COLS,
    rows: LOD_LOT_ROWS,
    lotSize: LOD_LOT_SIZE,
    worldW: LOD_WORLD_W,
    worldH: LOD_WORLD_H,
    buildings,
    dots,
    markedBuildingIds,
    focusBuildingId: capped > 0 ? focusId : -1,
  };
}
