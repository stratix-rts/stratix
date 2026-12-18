/**
 * 文件职责：**植被与地面 tile 生成器**（LPC 环境③ · task_1797628041597_1）——
 *   把「树木（丰缘式圆润树冠）/ 草丛花簇 / 地面 tile（草地·土路·石板·水岸）」
 *   落成**程序化部件**，接进既有建筑合成器的**配方参数化面**。
 *
 * ============ 为什么不另起一套合成器 ============
 *   owner 2026-12-15 §二十九·配色补充·范围扩展的落地位置写得很死：
 *   「建筑合成器配方体系扩展植被与地面 tile 生成器（不再只有建筑）」。
 *   ⇒ 本单的生成器**就是配方体系里的部件**（部件 = 配方每层挑的那几样东西），
 *   走的还是同一套：部件 id 命名（`<层>.<部件>`）、部件 draw(context) 签名、
 *   确定性随机（context.random）、版本键（合成器源码哈希）、坏配方拒收
 *   （数据文件配方的素材引用清单 → 层/部件解析）。
 *   **不新增第二份状态源**：没有第二份调色盘、没有第二份随机源、没有第二份缓存键规则。
 *
 * ============ 画风纪律的落点（机检四条 + 人检一条） ============
 *   纪律一（调色盘）：用色**只从场景子盘取** —— 地面部件取 `ground` 子盘，
 *     植被部件取 `vegetation` 子盘；子盘 ⊆ 主盘是 core 的结构保证（见 pixel-palette.ts）。
 *   纪律二（图块化）：地面 tile = **16px 格**（引 TILE_SPEC.baseTilePx），
 *     tile 内结构碎格 = **8px**（引 TILE_SPEC.subTilePx），tile 原点落在 16px 格上。
 *   纪律三（剪影）：植被是**精灵**（不是 tile）—— 锚点落在 8px 格、坐标全整数、
 *     剪影盒高落在 16~32px；「认不认得出」是人眼项（报告里写人检说明）。
 *   纪律四（帧数）：静态素材 —— **1 帧、不循环**（帧数上限见 FRAME_SPEC.maxFramesPerAction）。
 *   纪律五（导入铁律）：烘焙期 1:1 落笔（不缩放）、最近邻采样、Mipmap 关
 *     （取值唯一事实源 core/theme/pixel-constitution.ts）。
 *
 * 禁止事项：
 *   1. 在本文件写色值字面量 —— 颜色**只从调色盘子盘取**（色值真相在 core）；
 *   2. 用 Math.random —— 随机一律走 context.random（同种子必须逐字节复现）；
 *   3. 在本文件判任务相位 —— 植被与地面**不认任务状态**（只认配方与种子）；
 *   4. 存素材路径 —— 全部**程序化生成**（零外部素材、零素材 IO）。
 */

import { TILE_SPEC, WORLD_GBA_MASTER_PALETTE } from '../pixel-constitution';

import type { BuildingDrawOp, BuildingPart, BuildingPartContext } from './building-part-registry';

/* ------------------------------------------------------------------ *
 * 规格常量（全部引自既有事实源，不另立一份数）
 * ------------------------------------------------------------------ */

/** 构图格边长（px）—— 引调色盘的图块规格（core/theme/pixel-palette.ts 是唯一出处）。 */
export const SCENERY_TILE_PX = TILE_SPEC.baseTilePx;

/** 细节子格边长（px）—— tile 内的最小结构碎格（引同一份规格）。 */
export const SCENERY_SUB_PX = TILE_SPEC.subTilePx;

/** 地面铺陈的格数（3×3 = 48px —— 与建筑占位中档同尺，见 TILE_SPEC.buildingFootprintTiles）。 */
export const SCENERY_FIELD_TILES = 3;

/** 地面铺陈边长（px）= 格数 × 构图格。 */
export const SCENERY_FIELD_PX = SCENERY_FIELD_TILES * SCENERY_TILE_PX;

/** 地面铺陈原点（建筑局部坐标：地块台面左上角 —— 台面恒为 48×48 见 base.plot）。 */
const FIELD_X = -SCENERY_FIELD_PX / 2;
const FIELD_Y = -SCENERY_FIELD_PX / 2;

/** tile 内的子格数（边长 2 = 2×2 个 8px 子格）。 */
const SUB_CELLS = SCENERY_TILE_PX / SCENERY_SUB_PX;

/** 铺陈的 8px 子行数（3×3 tile = 6 个子行）。 */
const FIELD_SUB_ROWS = SCENERY_FIELD_TILES * SUB_CELLS;

/** 铺陈的 8px 子列数（3×3 tile = 6 个子列）。 */
const FIELD_SUB_COLS = SCENERY_FIELD_TILES * SUB_CELLS;

/** 主盘数字色（战场侧读面）—— 色值真相在 core，这里只按**色键**取。 */
const MASTER = WORLD_GBA_MASTER_PALETTE;

/* ------------------------------------------------------------------ *
 * 调色（只从场景子盘取；子盘 ⊆ 主盘由 core 保证）
 * ------------------------------------------------------------------ */

/** 一套地面色的三档（底 / 斑 / 深斑）与两档出现率。 */
interface GroundTones {
  /** 底色（铺满 tile）。 */
  readonly base: number;
  /** 斑块色（8px 子格）。 */
  readonly patch: number;
  /** 深斑色（8px 子格）；缺省 = 该地形不画深斑。 */
  readonly deep?: number;
  /** 深斑出现率（0~1）。 */
  readonly deepChance: number;
  /** 斑块出现率（0~1，深斑之外）。 */
  readonly patchChance: number;
}

/**
 * 草地：饱和绿打底（flora 族），只压**地衣**亮斑。
 *
 * why 草地不画深斑：主盘里的暗绿（暗苔 #1c5659 / 松青 #2a8379）压在叶绿上，
 *   8px 一块的对比太强 ⇒ 读作「草地上的水洼 / 坑」，不是草地本身；
 *   地衣（#b0d07e）是同族高明度绿 ⇒ 读作「受光的草」，底色仍是主读面。
 * why 斑块率压到 14%：草地是**大面积底色**，斑一多就成棋盘格（读作铺砖，不读作草）。
 */
const GRASS_TONES: GroundTones = Object.freeze({
  base: MASTER.leaf,
  patch: MASTER.lichen,
  deepChance: 0,
  patchChance: 0.14,
});

/** 土路：琥珀打底（timber 族），陶土色碎石与赤铜车辙压在上面。 */
const DIRT_TONES: GroundTones = Object.freeze({
  base: MASTER.amber,
  patch: MASTER.clay,
  deep: MASTER.copper,
  deepChance: 0.1,
  patchChance: 0.12,
});

/** 石板：陶土打底（stone 族），暮紫缝与夜岩暗角压在石缝里。 */
const STONE_TONES: GroundTones = Object.freeze({
  base: MASTER.clay,
  patch: MASTER.duskViolet,
  deep: MASTER.nightSlate,
  deepChance: 0.06,
  patchChance: 0.14,
});

/** 水面：翡翠打底（water 族的 teal），深蓝压出深浅。 */
const WATER_TONES: GroundTones = Object.freeze({
  base: MASTER.jade,
  patch: MASTER.abyssBlue,
  deep: MASTER.abyssBlue,
  deepChance: 0.16,
  patchChance: 0.16,
});

/* ------------------------------------------------------------------ *
 * 地面 tile 生成器
 * ------------------------------------------------------------------ */

/**
 * 铺一片地面（3×3 个 16px tile）。
 *
 * why 每格铺满再压斑块：GBA 的地面读感靠「底色铺满 + 少量异色块」，
 *   而不是靠碎笔画 —— 碎笔画在小尺寸下会糊成脏色。
 * why 斑块是 8px 子格：纪律二的细节子格（引 TILE_SPEC.subTilePx）；
 *   子格整块换色 ⇒ 不产生 8px 以下的碎格。
 *
 * @param random 确定性随机源（context.random）。
 * @param tones 三档色。
 */
function groundFieldOps(random: () => number, tones: GroundTones): BuildingDrawOp[] {
  const ops: BuildingDrawOp[] = [];
  for (let row = 0; row < SCENERY_FIELD_TILES; row += 1) {
    // 底色铺满（先铺底，后压斑块 —— 斑块在同一片底上）。
    for (let col = 0; col < SCENERY_FIELD_TILES; col += 1) {
      ops.push({
        kind: 'fillRect',
        x: FIELD_X + col * SCENERY_TILE_PX,
        y: FIELD_Y + row * SCENERY_TILE_PX,
        width: SCENERY_TILE_PX,
        height: SCENERY_TILE_PX,
        color: tones.base,
        alpha: 1,
      });
    }
  }
  // 斑块铺在底色之上（整场按 8px 子格铺 ⇒ 连色判定可跨 tile、跨子行）。
  ops.push(...patchOps(random, tones, 0, FIELD_SUB_ROWS));
  return ops;
}

/**
 * 铺 8px 子格斑块（**四邻不连色**）。
 *
 * why 四邻不连色：相邻子格同色会并成大色块 ⇒ 地面读作「拼贴板 / 棋盘格」而不是地貌。
 *   与左邻或上邻同色时该格回落底色 ⇒ 斑块永远是孤立的 8px 方块，
 *   底色仍是主读面（GBA 的地面靠底色读，不靠斑块读）。
 *
 * @param random 确定性随机源。
 * @param tones 三档色。
 * @param fromRow 起始子行号（含）。
 * @param toRow 结束子行号（不含）。
 */
function patchOps(
  random: () => number,
  tones: GroundTones,
  fromRow: number,
  toRow: number
): BuildingDrawOp[] {
  const ops: BuildingDrawOp[] = [];
  const grid: (number | null)[][] = [];
  for (let subRow = fromRow; subRow < toRow; subRow += 1) {
    const row: (number | null)[] = [];
    for (let subCol = 0; subCol < FIELD_SUB_COLS; subCol += 1) {
      row.push(toneFor(random, tones));
    }
    grid.push(row);
  }
  // 就地改成「生效色」：与左邻 / 上邻同色的格子回落底色（null = 不画）。
  for (let r = 0; r < grid.length; r += 1) {
    const row = grid[r]!;
    for (let c = 0; c < row.length; c += 1) {
      const color = row[c];
      if (color === null) continue;
      const left = c > 0 ? row[c - 1]! : null;
      const above = r > 0 ? grid[r - 1]![c]! : null;
      if (color === left || color === above) row[c] = null;
    }
  }
  for (let r = 0; r < grid.length; r += 1) {
    const row = grid[r]!;
    for (let c = 0; c < row.length; c += 1) {
      const color = row[c];
      if (color === null) continue;
      ops.push({
        kind: 'fillRect',
        x: FIELD_X + c * SCENERY_SUB_PX,
        y: FIELD_Y + (fromRow + r) * SCENERY_SUB_PX,
        width: SCENERY_SUB_PX,
        height: SCENERY_SUB_PX,
        color,
        alpha: 1,
      });
    }
  }
  return ops;
}

/**
 * 抽一档色（null = 留底色）。
 *
 * @param random 确定性随机源。
 * @param tones 三档色与两档出现率。
 */
function toneFor(random: () => number, tones: GroundTones): number | null {
  const roll = random();
  if (tones.deep !== undefined && roll < tones.deepChance) return tones.deep;
  if (roll < tones.deepChance + tones.patchChance) return tones.patch;
  return null;
}

/**
 * 浪花块数（**恒定 3**，不是概率抽出来的）。
 *
 * why 恒定而不是 `random() < p`：铺陈宽 48px = **6 个 8px 子列**，
 *   而「两块不许相邻」把同一行里的浪花上限压到 **3 块**（6 列里挑互不相邻的 3 列
 *   只有 4 种排法）。⇒ 概率抽的结果在 0~3 块之间飘，默认种子常常只落 2 块
 *   （R1 首次渲染就是这样），父验看图判「零白色像素」。
 *   改**按布局表挑**（4 种排法里挑一种）⇒ 恒 3 块、恒不相邻、恒可见。
 */
export const SCENERY_FOAM_BLOCK_COUNT = 3;

/**
 * 浪花列布局表（6 个子列里挑 3 个，且两两**不相邻**）。
 *
 * why 穷举成表而不是运行时搜索：6 列取 3 且互不相邻的解**恰好 4 种**
 *   —— 表就是全集，写死它 ⇒ 「不相邻」这条纪律由**构造**保证，
 *   不靠抽签运气（守卫测试逐条验：块数 = 3、任意两块列距 ≥ 2）。
 */
export const SCENERY_FOAM_LAYOUTS: readonly (readonly number[])[] = Object.freeze([
  Object.freeze([0, 2, 4]),
  Object.freeze([0, 2, 5]),
  Object.freeze([0, 3, 5]),
  Object.freeze([1, 3, 5]),
]);

/**
 * 铺一片水岸（上两行陆地 + 下行水面，水面上缘一道碎浪花带）。
 *
 * why 浪花是**碎块**不是整条：整条 8px 白带太粗，压过水面；
 *   碎成 8px 的块（种子决定落在哪几格）读起来才是「水边的白线」。
 * why 水面在最后一行：水岸是俯视场景的**下缘**（近处是水），陆在上、水在下。
 * why 浪花落在**水面的第一行子格**（不是陆地的最后一行）：浪花是**水的东西**，
 *   压在水岸线上 ⇒ 读作「陆 → 浪花 → 水」的三段过渡；
 *   压在草地上那行会读作「岸边积雪」。
 *
 * @param random 确定性随机源。
 */
function watersideFieldOps(random: () => number): BuildingDrawOp[] {
  const ops: BuildingDrawOp[] = [];
  const waterSubRow = (SCENERY_FIELD_TILES - 1) * SUB_CELLS;

  // 底色铺满：上 4 个子行是草地、下 2 个子行是水面。
  for (let row = 0; row < SCENERY_FIELD_TILES; row += 1) {
    const tones = row * SUB_CELLS >= waterSubRow ? WATER_TONES : GRASS_TONES;
    for (let col = 0; col < SCENERY_FIELD_TILES; col += 1) {
      ops.push({
        kind: 'fillRect',
        x: FIELD_X + col * SCENERY_TILE_PX,
        y: FIELD_Y + row * SCENERY_TILE_PX,
        width: SCENERY_TILE_PX,
        height: SCENERY_TILE_PX,
        color: tones.base,
        alpha: 1,
      });
    }
  }

  // 8px 子格斑块（四邻不连色，与地面 tile 同一口径；陆 / 水各铺一段）。
  ops.push(...patchOps(random, GRASS_TONES, 0, waterSubRow));
  ops.push(...patchOps(random, WATER_TONES, waterSubRow, FIELD_SUB_ROWS));

  // 浪花带：落在**水面的第一行子格**上（紧贴水岸线），恒 3 块离散雪白。
  //   why 不许相邻两块白：连成一条白带就压过水面 ⇒ 读作「雪原」不读作「水边的白线」。
  //   why 恒 3 块（布局表挑一种）：概率抽会飘到 0~2 块 ⇒ 样例可能一块白都没有。
  const foamLayout = SCENERY_FOAM_LAYOUTS[Math.floor(random() * SCENERY_FOAM_LAYOUTS.length)]!;
  for (const subCol of foamLayout) {
    ops.push({
      kind: 'fillRect',
      x: FIELD_X + subCol * SCENERY_SUB_PX,
      y: FIELD_Y + waterSubRow * SCENERY_SUB_PX,
      width: SCENERY_SUB_PX,
      height: SCENERY_SUB_PX,
      color: MASTER.snow,
      alpha: 1,
    });
  }
  return ops;
}

/* ------------------------------------------------------------------ *
 * 植被生成器（精灵，不是 tile）
 * ------------------------------------------------------------------ */

/**
 * 树冠高光位（4px 格上的候选点）—— 种子挑一个，让同形的树不完全一样。
 *
 * why 三个候选都落在树冠的**受光区**（松青那一半）内且整块不出冠缘：
 *   高光块若骑在冠缘上 ⇒ 读作「冠上长了个方块」而不是「受光面」。
 */
const CANOPY_HIGHLIGHTS: readonly Readonly<{ x: number; y: number }>[] = Object.freeze([
  Object.freeze({ x: -15, y: -7 }),
  Object.freeze({ x: -16, y: -3 }),
  Object.freeze({ x: -11, y: -7 }),
]);

/**
 * 画一株**丰缘式圆润树冠**的乔木。
 *
 * why 圆润树冠用叠圆而不是方块：方块树冠在俯视里读作「箱子」，
 *   叠圆的轮廓是圆的 —— 这正是「剪影优先」在植被上的落点（先定轮廓，再填色）。
 * why 树冠**不用叶绿**：地面就是叶绿打底，树冠再用叶绿 ⇒ 冠与地同色，剪影消失
 *   （树读不出来 = 纪律三的活儿就废了）。树冠取**松青为主 + 暗苔压下半球**：
 *   上半受光（松青）、下半背光（暗苔）⇒ 圆冠读作一个**有体积的球**，不是一块斑。
 * why 高光是 **4×4 方块**不是小圆：小圆（r=3）在这尺寸下光栅化成不规则碎形 ⇒ 读作噪点；
 *   4×4 方块读作「受光面」。（花用方块同因，见下面那簇草。）
 * why 树干**赤铜打底 + 紫檀压根**：树干是木（timber 族），紫檀当主色读作「紫棍子」；
 *   赤铜当主色、紫檀只压最下面 4px 的根脚（背光）⇒ 读作一根木桩，且不出现彩条。
 * why 树干 4px 宽：24px 高的树上，8px 树干会读作「蘑菇」；4px 是这条剪影的最小碎格。
 *   （纪律二的 8px 碎格约束管的是 **tile 构图**；植被是精灵，碎格下限见上面的纪律三段。）
 *
 * @param context 部件上下文（取随机源）。
 */
function drawRoundedTree(context: BuildingPartContext): readonly BuildingDrawOp[] {
  const highlight = CANOPY_HIGHLIGHTS[Math.floor(context.random() * CANOPY_HIGHLIGHTS.length)]!;
  return [
    // 树冠：松青整球 → 暗苔压下半球（背光）→ 地衣方块高光（受光面）。
    { kind: 'fillCircle', x: -12, y: 0, radius: 8, color: MASTER.pine, alpha: 1 },
    { kind: 'fillCircle', x: -12, y: 3, radius: 6, color: MASTER.mossDark, alpha: 1 },
    { kind: 'fillRect', x: highlight.x, y: highlight.y, width: 4, height: 4, color: MASTER.lichen, alpha: 1 },
    // 树干：赤铜（timber 族的木色），根脚 4px 见方压在紫檀（背光的根）。
    { kind: 'fillRect', x: -14, y: 6, width: 4, height: 10, color: MASTER.copper, alpha: 1 },
    { kind: 'fillRect', x: -14, y: 12, width: 4, height: 4, color: MASTER.violetWood, alpha: 1 },
  ];
}

/**
 * 画一簇**草丛花簇**（草叶 + 花）。
 *
 * why 花是 4px 方块不是圆：4px 是这条剪影的最小碎格；俯视小图里 4px 的色块
 *   读作「一朵花」，比 2px 的碎点更稳（2px 在 1/4 缩放下就没了）。
 * why 花与叶都**挂在草叶顶上**：俯视里散落的色块读作「噪点」，
 *   挂在叶尖上才读作「开了花的草」（剪影连通 —— 纪律三）。
 * why 三根叶**高低错落**：齐高的一排读作「栅栏」，高低错落才读作「一丛草」。
 * why 簇落在地块**右半**（x 0~16、y 4~20）：树冠占着左半（x -20~-4），
 *   两族植被各占一侧 ⇒ 同一张配方里同时挑树与草簇时不会叠在一起。
 *
 * @param context 部件上下文（取随机源）。
 */
function drawGrassCluster(context: BuildingPartContext): readonly BuildingDrawOp[] {
  const flowerRoll = context.random();
  const flowerColor =
    flowerRoll < 0.34 ? MASTER.sakura : flowerRoll < 0.67 ? MASTER.rose : MASTER.orchid;
  return [
    // 三根草叶：中间高、两侧矮（松青 / 暗苔），根脚都落在 y = 20。
    { kind: 'fillRect', x: 4, y: 8, width: 4, height: 12, color: MASTER.mossDark, alpha: 1 },
    { kind: 'fillRect', x: 0, y: 14, width: 4, height: 6, color: MASTER.pine, alpha: 1 },
    { kind: 'fillRect', x: 8, y: 12, width: 4, height: 8, color: MASTER.pine, alpha: 1 },
    { kind: 'fillRect', x: 12, y: 16, width: 4, height: 4, color: MASTER.pine, alpha: 1 },
    // 花与叶：各挂在一根叶的顶上（四邻连通 ⇒ 剪影是一整块）。
    { kind: 'fillRect', x: 4, y: 4, width: 4, height: 4, color: flowerColor, alpha: 1 },
    { kind: 'fillRect', x: 0, y: 10, width: 4, height: 4, color: MASTER.rose, alpha: 1 },
    { kind: 'fillRect', x: 8, y: 8, width: 4, height: 4, color: MASTER.lichen, alpha: 1 },
  ];
}

/* ------------------------------------------------------------------ *
 * 部件登记
 * ------------------------------------------------------------------ */

/**
 * 植被与地面 tile 部件（进既有部件目录 —— 配方体系里的「每层挑哪些部件」）。
 *
 * why 地面部件挂在 `base`（基座 = 地块台面）、植被挂在 `accessory`（附属物）：
 *   地面本来就是基座那一层的东西；植被压在基座之上、墙体之上（俯视里树在前），
 *   正好落在既有六层的叠放次序里 —— **不新增层**（六层是既有契约，见 BUILDING_LAYERS）。
 */
export const SCENERY_PARTS: readonly BuildingPart[] = Object.freeze([
  {
    id: 'base.turf.grass',
    layer: 'base',
    label: '草地地面',
    draw: (context) => groundFieldOps(context.random, GRASS_TONES),
  },
  {
    id: 'base.turf.dirt',
    layer: 'base',
    label: '土路地面',
    draw: (context) => groundFieldOps(context.random, DIRT_TONES),
  },
  {
    id: 'base.turf.stone',
    layer: 'base',
    label: '石板地面',
    draw: (context) => groundFieldOps(context.random, STONE_TONES),
  },
  {
    id: 'base.turf.waterside',
    layer: 'base',
    label: '水岸地面',
    draw: (context) => watersideFieldOps(context.random),
  },
  {
    id: 'accessory.tree.rounded',
    layer: 'accessory',
    label: '圆润树冠乔木',
    draw: drawRoundedTree,
  },
  {
    id: 'accessory.grass.cluster',
    layer: 'accessory',
    label: '草丛花簇',
    draw: drawGrassCluster,
  },
]);

/** 植被/地面部件 id 清单（守卫测试与样例渲染按这份清单取，不靠字符串前缀猜）。 */
export const SCENERY_PART_IDS: readonly string[] = Object.freeze(
  SCENERY_PARTS.map((part) => part.id)
);

/**
 * 判断一个部件 id 是不是植被/地面部件。
 *
 * @param partId 部件 id。
 */
export function isSceneryPart(partId: string): boolean {
  return SCENERY_PART_IDS.includes(partId);
}
