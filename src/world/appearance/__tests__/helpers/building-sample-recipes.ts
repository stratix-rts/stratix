/**
 * 样例配方（D8 渲染管线的**样例证据**输入）。
 *
 * why 单独一份：样例配方是「证据数据」，不是生产真相（生产配方由项目类型包下发）。
 *   放在测试辅助目录里 ⇒ 不会混进产品代码，也不会被当成第二份配方事实源。
 *
 * ★ 路径口径（与管线一致）：`<层>/<部件>.png` —— 只当**层/部件清单**读，
 *   管线不读这些文件（程序化生成，零外部素材）。
 */

import type { BuildingRecipeData } from '../../building-recipe-schema';

/** 样例配方清单（4 条：三种形制 + 一条改版本的地标）。 */
export const BUILDING_SAMPLE_RECIPES: readonly BuildingRecipeData[] = Object.freeze([
  {
    id: 'sample-library-tower',
    version: '1.0.0',
    variant: 'tower',
    kind: 'library',
    assets: [
      { path: 'base/base.plot.png' },
      { path: 'wall/wall.shell.png' },
      { path: 'openings/openings.grid.png' },
      { path: 'roof/roof.cap.png' },
      { path: 'roof/roof.antenna.png' },
    ],
  },
  {
    id: 'sample-workshop-hall',
    version: '1.0.0',
    variant: 'hall',
    kind: 'workshop',
    assets: [
      { path: 'base/base.plot.png' },
      { path: 'base/base.fence.png' },
      { path: 'wall/wall.shell.png' },
      { path: 'openings/openings.grid.png' },
      { path: 'roof/roof.cap.png' },
      { path: 'accessory/accessory.scaffold.png' },
    ],
  },
  {
    id: 'sample-laboratory-annex',
    version: '1.0.0',
    variant: 'annex',
    kind: 'laboratory',
    assets: [
      { path: 'base/base.plot.png' },
      { path: 'wall/wall.shell.png' },
      { path: 'openings/openings.grid.png' },
      { path: 'roof/roof.cap.png' },
    ],
  },
  {
    id: 'sample-studio-landmark',
    version: '1.1.0',
    variant: 'tower',
    kind: 'studio',
    assets: [
      { path: 'base/base.plot.png' },
      { path: 'base/base.fence.png' },
      { path: 'wall/wall.shell.png' },
      { path: 'openings/openings.grid.png' },
      { path: 'roof/roof.cap.png' },
      { path: 'roof/roof.antenna.png' },
      { path: 'accessory/accessory.scaffold.png' },
    ],
  },
]);
