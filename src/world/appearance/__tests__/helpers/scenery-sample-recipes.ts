/**
 * 样例配方（植被与地面 tile 生成器的**样例证据**输入）。
 *
 * why 单独一份：样例配方是「证据数据」，不是生产真相（生产配方由项目类型包下发）；
 *   放在测试辅助目录里 ⇒ 不会混进产品代码，也不会被当成第二份配方事实源。
 *
 * ★ 路径口径（与管线一致）：`<层>/<部件>.png` —— 只当**层/部件清单**读，
 *   管线不读这些文件（程序化生成，零外部素材）。
 * ★ 形态口径：这些配方**只挑地面与植被部件**（无墙 / 无窗 / 无屋顶）——
 *   正是「建筑合成器配方体系不再只有建筑」的落点。
 */

import type { BuildingRecipeData } from '../../building-recipe-schema';

/** 样例配方清单（5 条：园地 / 草甸 / 石板路 / 土路 / 水岸）。 */
export const SCENERY_SAMPLE_RECIPES: readonly BuildingRecipeData[] = Object.freeze([
  {
    id: 'sample-scenery-park',
    version: '1.0.0',
    variant: 'tower',
    kind: 'library',
    assets: [
      { path: 'base/base.turf.grass.png' },
      { path: 'accessory/accessory.tree.rounded.png' },
    ],
  },
  {
    id: 'sample-scenery-meadow',
    version: '1.0.0',
    variant: 'annex',
    kind: 'studio',
    assets: [
      { path: 'base/base.turf.grass.png' },
      { path: 'accessory/accessory.grass.cluster.png' },
    ],
  },
  {
    id: 'sample-scenery-stone-lane',
    version: '1.0.0',
    variant: 'hall',
    kind: 'workshop',
    assets: [{ path: 'base/base.turf.stone.png' }],
  },
  {
    id: 'sample-scenery-dirt-path',
    version: '1.0.0',
    variant: 'hall',
    kind: 'workshop',
    assets: [{ path: 'base/base.turf.dirt.png' }],
  },
  {
    id: 'sample-scenery-shore',
    version: '1.0.0',
    variant: 'tower',
    kind: 'studio',
    // why 水岸样例**不带植被**：水岸 tile 的下 1/3 是水面，植被锚点落在地块右下角
    //   ⇒ 树 / 草簇会踩在水面上（读作「水里长草」）。水岸这块样例只验地貌本身。
    assets: [{ path: 'base/base.turf.waterside.png' }],
  },
]);
