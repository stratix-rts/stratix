/**
 * 文件职责：**LOD 大地图 spike 的调色盘读面**（不进生产路径）。
 *
 * 做的是哪一段：把「语义名」映射到**主盘 32 色**的具体色值，供像素绘制函数取用。
 *
 * 纪律（像素宪法条款八 / 条款九 / 画风五纪律之一）：
 *   1. **色值真相只在 core 一处** —— 本文件不写任何 `#rrggbb` 字面量，
 *      一律从 `src/core/theme/pixel-palette.ts` 的主盘查表派生（同一份对象引用）；
 *   2. **画面上只有主盘那 32 色** —— 建筑/地面/植被/角色的取色全部落在主盘键上，
 *      且建筑色只从**建筑子盘**（SCENE_SUB_PALETTES.building）里取；
 *   3. **不引入第二份色表** —— 改主盘一处，本文件跟着变。
 *
 * 禁止事项：就地写十六进制色值（那是第二真相源）；从主盘之外取色。
 */

import {
  GBA_MASTER_PALETTE_BY_KEY,
  SCENE_SUB_PALETTES,
  type MasterColorKey,
} from '../../../../core/theme/pixel-palette';

/** 主盘键 → 十六进制色值（派生查表；色值本身仍在 core 一处）。 */
export function lodHex(key: MasterColorKey): string {
  return GBA_MASTER_PALETTE_BY_KEY[key].hex;
}

/** 建筑子盘的键集合（建筑色只允许取自这里 —— 条款九 + 子盘 ⊆ 主盘）。 */
const BUILDING_KEYS: ReadonlySet<string> = new Set<string>(SCENE_SUB_PALETTES.building);

/** 断言某键在建筑子盘内（配色写错时立刻炸，不让违宪色悄悄进画面）。 */
export function buildingColor(key: MasterColorKey): string {
  if (!BUILDING_KEYS.has(key)) {
    throw new Error(`[lod-palette] ${key} 不在建筑子盘内（条款九）`);
  }
  return lodHex(key);
}

/** 地面/植被子盘的键集合。 */
const GROUND_KEYS: ReadonlySet<string> = new Set<string>(SCENE_SUB_PALETTES.ground);

/** 地面色（地面子盘内取值）。 */
export function groundColor(key: MasterColorKey): string {
  if (!GROUND_KEYS.has(key)) {
    throw new Error(`[lod-palette] ${key} 不在地面子盘内（条款九）`);
  }
  return lodHex(key);
}

/**
 * 角色（worker）用色取**建筑子盘**。
 *
 * why 不另开「角色子盘」：主盘纪律的硬约束是「画面上只有主盘那 32 色」，
 *   子盘是「按画面域再收一道」的纪律；仓内现有三张子盘（建筑/植被/地面），
 *   角色衣着若另立一张就会变成第四份色表（正是条款八要治的病）。
 *   角色身上的衣/发/肤与建筑陈设同域，故取建筑子盘 —— 不引入主盘外的色。
 */

/**
 * 建筑配色变体（4 档 —— §三十 的「色彩变体 3-4 档」）。
 *
 * 每档给「墙面 / 墙面暗部 / 屋顶 / 屋顶暗部」四个色，全部取自建筑子盘；
 * 暗部不是「同色乘系数」（那会造出主盘外的颜色），而是**主盘里另一枚**已定色的暗色。
 */
export interface BuildingColorVariant {
  readonly key: string;
  readonly wall: MasterColorKey;
  readonly wallShade: MasterColorKey;
  readonly roof: MasterColorKey;
  readonly roofShade: MasterColorKey;
}

/** 4 档建筑配色（键名用主盘色名，中文名在报告里对照）。 */
export const LOD_COLOR_VARIANTS: readonly BuildingColorVariant[] = Object.freeze([
  Object.freeze({
    key: '陶土墙·陶红顶',
    wall: 'clay',
    wallShade: 'copper',
    roof: 'brick',
    roofShade: 'deepIndigo',
  }),
  Object.freeze({
    key: '杏橙墙·珊瑚顶',
    wall: 'apricot',
    wallShade: 'amber',
    roof: 'coral',
    roofShade: 'brick',
  }),
  Object.freeze({
    key: '暮紫墙·夜岩顶',
    wall: 'duskViolet',
    wallShade: 'deepIndigo',
    roof: 'nightSlate',
    roofShade: 'voidBlack',
  }),
  Object.freeze({
    key: '雪白墙·宝蓝顶',
    wall: 'snow',
    wallShade: 'clay',
    roof: 'sapphire',
    roofShade: 'deepIndigo',
  }),
]);

/** 角色（worker）衣着配色：上衣/头发/皮肤/裤 —— 全部主盘色。 */
export interface WorkerColorSet {
  readonly shirt: MasterColorKey;
  readonly hair: MasterColorKey;
  readonly skin: MasterColorKey;
  readonly legs: MasterColorKey;
}

/** 4 套角色配色（远景是「小点」，近景是 16px 高的剪影 —— 两者用同一套配色表）。 */
export const LOD_WORKER_COLORS: readonly WorkerColorSet[] = Object.freeze([
  Object.freeze({ shirt: 'sunGold', hair: 'copper', skin: 'apricot', legs: 'deepIndigo' }),
  Object.freeze({ shirt: 'sapphire', hair: 'voidBlack', skin: 'clay', legs: 'nightSlate' }),
  Object.freeze({ shirt: 'coral', hair: 'sunGold', skin: 'apricot', legs: 'deepIndigo' }),
  Object.freeze({ shirt: 'brick', hair: 'copper', skin: 'clay', legs: 'nightSlate' }),
]);

/** 角色配色套数（供其它模块引用，避免各处各写一个魔数）。 */
export const LOD_WORKER_COLOR_COUNT = LOD_WORKER_COLORS.length;
