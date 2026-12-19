/**
 * 文件职责：**GBA 画风调色盘**（@since task_1797423991219_21，mission_1797422138564_15）——
 *   主盘 32 色（宝石系自然色）+ 场景子盘（建筑 / 植被 / 地面）+ 图块规格 + 帧规格。
 *
 * ============ 为什么要它 ============
 *   宪法旧版只管「怎么采样、怎么缩放」（条款一~六），不管「用什么颜色、按什么块拼」。
 *   画风五纪律（调色盘纪律 / 图块化构成 / 剪影优先 / 帧数纪律 / Nearest 过滤）要成文，
 *   就得先有**可引用的数**：主盘恰 32 色、场景子盘是主盘的子集、图块与帧的规格是定数。
 *   文档说「用宝石系自然色」而代码里没有这 32 个色值 ⇒ 那句话无法验收、无法复算。
 *
 * ============ 色值来源（借鉴，不是搬运素材） ============
 *   主盘色值取自 AxulArt 的 32 色 GBA 系社区盘（https://lospec.com/palette-list/axulart-32-color-palette，
 *   作者 AxulArt，itch.io 页标注 CC BY 4.0），并按「宝石系自然色」语义重新命名与定角色；
 *   工业标准的 DawnBringer DB16 / DB32（https://lospec.com/palette-list/dawnbringer-16 ·
 *   https://lospec.com/palette-list/dawnbringer-32）作结构对照（色相偏移的 ramp 排布）。
 *   ★ 只搬**色值**，不搬任何受版权保护的图块素材；宝可梦仅作「宝石系自然色」的色彩语义参照，
 *   仓内不存任何宝可梦素材。完整借鉴清单见 docs/PIXEL-PALETTE.md。
 *
 * 禁止事项：
 *   1. 在别处另抄一份这 32 个色值 —— 色值真相只此一份（宪法条款八同一条纪律）；
 *   2. import phaser / DOM / fs —— 本模块是叶子常量（node 环境直接单测）；
 *   3. 改既有 token（VISUAL_PALETTE / DAY_NIGHT_TOKENS）—— 既有色值语义不动，本单只增新；
 *   4. 把子盘写成主盘之外的颜色 —— 子盘 ⊆ 主盘是纪律，守卫测试钉住。
 */

/**
 * 主盘 32 色的原始表（键 / 色值 / 中文名 / 语义角色）。
 *
 * why 用元组表而不是对象表：对象表的键名会被 TypeScript 当成「就一个字符串」，
 *   派生不出**字面量联合**的键类型；元组表 + `as const` 能让
 *   `MasterColorKey` 直接从数据推导出来 —— 改数据即改类型，不存在两处对不上。
 */
const MASTER_ENTRIES = [
  // —— 中性骨架（6）：任何画面都先有这一组，其余色都在它上面搭 ——
  ['voidBlack', '#000000', '墨影', 'shadow'],
  ['nightSlate', '#1b1d34', '夜岩', 'shadow'],
  ['deepIndigo', '#292f65', '深靛', 'shadow'],
  ['duskViolet', '#635d96', '暮紫', 'stone'],
  ['clay', '#cdbbab', '陶土', 'stone'],
  ['snow', '#fcfcfc', '雪白', 'highlight'],
  // —— 紫蓝族（8）：宝石系的主色区（紫晶 / 宝蓝 / 晴蓝） ——
  ['morningMist', '#c4c7ee', '晨雾', 'highlight'],
  ['amethyst', '#9a8fe0', '紫晶', 'accent'],
  ['violetGem', '#8056d4', '紫宝', 'accent'],
  ['violetWood', '#5a3b96', '紫檀', 'timber'],
  ['sapphire', '#5069e4', '宝蓝', 'water'],
  ['abyssBlue', '#2e44ae', '深蓝', 'water'],
  ['skyBlue', '#589ffc', '晴蓝', 'sky'],
  ['shallows', '#7be1f6', '浅滩', 'sky'],
  // —— 红粉族（8） ——
  ['wine', '#964968', '酒红', 'accent'],
  ['rose', '#cf5d8b', '蔷薇', 'accent'],
  ['mauve', '#a759b9', '藕紫', 'accent'],
  ['dustyRose', '#a6858f', '灰玫', 'stone'],
  ['brick', '#b2696f', '陶红', 'stone'],
  ['coral', '#dd867d', '珊瑚', 'stone'],
  ['sakura', '#ffbae1', '樱粉', 'accent'],
  ['orchid', '#e687c5', '兰紫', 'flora'],
  // —— 琥珀族（5） ——
  ['honey', '#ffe3ae', '蜜光', 'highlight'],
  ['sunGold', '#f6c65e', '日金', 'metal'],
  ['amber', '#e49057', '琥珀', 'timber'],
  ['copper', '#c46833', '赤铜', 'timber'],
  ['apricot', '#ffb482', '杏橙', 'stone'],
  // —— 绿青族（5） ——
  ['lichen', '#b0d07e', '地衣', 'flora'],
  ['leaf', '#66aa5d', '叶绿', 'flora'],
  ['jade', '#52b5ab', '翡翠', 'water'],
  ['pine', '#2a8379', '松青', 'flora'],
  ['mossDark', '#1c5659', '暗苔', 'flora'],
] as const;

/** 主盘色键（字面量联合，从原始表推导）。 */
export type MasterColorKey = (typeof MASTER_ENTRIES)[number][0];

/** 语义角色 —— 一个色在画面里承担什么职责（不是「好看不好看」）。 */
export type PaletteRole =
  | 'shadow'
  | 'stone'
  | 'timber'
  | 'flora'
  | 'water'
  | 'sky'
  | 'metal'
  | 'accent'
  | 'highlight';

/** 一枚色板（主盘的一格）。 */
export interface PaletteSwatch {
  /** 色键（主盘内唯一）。 */
  readonly key: MasterColorKey;
  /** 十六进制色值（`#rrggbb`）。 */
  readonly hex: string;
  /** 中文名（宝石系自然色语义；报告与色卡上用这个名字）。 */
  readonly name: string;
  /** 语义角色。 */
  readonly role: PaletteRole;
}

/**
 * GBA 画风主盘（**恰 32 色**）。
 *
 * why 是 32：GBA 硬件色深下，32 色足够撑起「同一材质的多级明暗 + 三组场景主色」，
 *   又少到能被一次记住 —— 超过 32 色，画面就会退回「每块自己配色」的碎色感。
 * why 逐条带名字与角色：色卡图、报告、评审都按**名字**指认颜色（说「暮紫」比说
 *   「#635d96」更像美术语言），角色则用来判「这个色该出现在哪类子盘里」。
 */
export const GBA_MASTER_PALETTE: readonly PaletteSwatch[] = Object.freeze(
  MASTER_ENTRIES.map(([key, hex, name, role]) => Object.freeze({ key, hex, name, role }))
);

/** 主盘色键 → 色板（派生查表；色值仍只有 MASTER_ENTRIES 一处）。 */
export const GBA_MASTER_PALETTE_BY_KEY: Readonly<Record<MasterColorKey, PaletteSwatch>> =
  Object.freeze(
    Object.fromEntries(
      GBA_MASTER_PALETTE.map((swatch) => [swatch.key, swatch])
    ) as Record<MasterColorKey, PaletteSwatch>
  );

/**
 * 场景子盘（建筑 / 植被 / 地面）—— 每张子盘**列主盘色键**，不许自造色。
 *
 * why 列键而不是列色值：列键 ⇒ 子盘的颜色**结构上**就取自主盘（色值从主盘查表派生），
 *   不存在「子盘里手抄一份 #635d96，改了主盘子盘不跟着变」的第二真相源。
 * why 只有三张：场景只分「立起来的」（建筑）、「长着的」（植被）、「躺着的」（地面）；
 *   再细分就是换皮，不是画风。
 */
export const SCENE_SUB_PALETTES = Object.freeze({
  /** 建筑子盘（墙面 / 屋顶 / 窗框 / 阴影）。 */
  building: Object.freeze([
    'voidBlack',
    'nightSlate',
    'deepIndigo',
    'duskViolet',
    'clay',
    'brick',
    'coral',
    'apricot',
    'copper',
    'amber',
    'sunGold',
    'sapphire',
    'snow',
  ] as const),
  /**
   * 植被子盘（树干 / 树冠 / 草 / 花）。
   *
   * @since task_1797628041597_1（LPC 环境③）扩了两枚**树干色**（violetWood / copper，
   *   皆 timber 族）：植被生成器的树干原本无色可用 —— 树冠可从 flora 族取，
   *   树干却是木（timber），不在原十色里 ⇒ 不扩就得拿 flora 族硬凑（绿树干 = 画风破口）。
   *   扩后仍是主盘子集（timber 族在主盘内）⇒ 子盘 ⊆ 主盘的结构保证不受影响。
   */
  vegetation: Object.freeze([
    // 树干（timber 族：紫檀阴面 / 赤铜阳面）。
    'violetWood',
    'copper',
    // 树冠与草（flora 族：暗苔 → 松青 → 叶绿 → 地衣）。
    'mossDark',
    'pine',
    'leaf',
    'lichen',
    // 花与点缀（accent / flora / metal / highlight）。
    'sunGold',
    'sakura',
    'orchid',
    'rose',
    'morningMist',
    // 浅水（water 族 teal：草木之间的水点）。
    'jade',
  ] as const),
  /**
   * 地面子盘（影 / 土 / 石 / 苔 / 水岸）。
   *
   * @since task_1797628041597_1（LPC 环境③）扩了三枚**水岸色**（jade / abyssBlue / snow，
   *   皆 water / highlight 族）：地面 tile 生成器要画「水岸」—— 水面得是 water 族
   *   （teal，见 GBA 检查清单 §1「水面落在 water 族」），浪花高光得是 highlight 族；
   *   原十色无水色 ⇒ 不扩就没法画水岸。同为子集，⊆ 主盘不受影响。
   */
  ground: Object.freeze([
    // 影与底（shadow / stone 族）。
    'voidBlack',
    'nightSlate',
    'deepIndigo',
    'duskViolet',
    'clay',
    // 土路（timber / stone 暖色）。
    'amber',
    'copper',
    // 苔与草（flora 族：与植被子盘同向靠拢）。
    'mossDark',
    'leaf',
    'lichen',
    // 水岸（water 族 teal + 高光）。
    'jade',
    'abyssBlue',
    'snow',
  ] as const),
});

/** 场景子盘的键。 */
export type SceneSubPaletteKey = keyof typeof SCENE_SUB_PALETTES;

/** 场景子盘 → 色值序列（从主盘查表派生；子盘 ⊆ 主盘是结构保证，不是约定）。 */
export const SCENE_SUB_PALETTE_HEX: Readonly<
  Record<SceneSubPaletteKey, readonly string[]>
> = Object.freeze(
  Object.fromEntries(
    (Object.keys(SCENE_SUB_PALETTES) as SceneSubPaletteKey[]).map((paletteKey) => [
      paletteKey,
      Object.freeze(
        SCENE_SUB_PALETTES[paletteKey].map(
          (colorKey) => GBA_MASTER_PALETTE_BY_KEY[colorKey].hex
        )
      ),
    ])
  ) as Record<SceneSubPaletteKey, readonly string[]>
);

/**
 * 图块规格（TILE）—— 「图块化构成」纪律的定数。
 *
 * why 16px：16 是 8 的整数倍、也是 GBA 常见图块边长的两倍 —— 细节能到 8px 级
 *   （窗、门、铆钉），构图却按 16px 起排，两者互不打架。
 * why 占位档是整数格：建筑占地按 2×2 / 3×3 / 4×4 格排 ⇒ 建筑之间天然对齐，
 *   不靠像素手调（那正是「图块化构成」要治的病）。
 */
export const TILE_SPEC = Object.freeze({
  /** 构图基础格边长（px）—— 一切可复用元素按此网格拼装。 */
  baseTilePx: 16,
  /** 细节子格边长（px）—— 8px 级的窗 / 门 / 铆钉细节。 */
  subTilePx: 8,
  /** 地面自动拼接（autotile）图集边长（px）—— 3×3 变体 = 48px。 */
  autotileSheetPx: 48,
  /** 建筑占位档（格）—— 小 / 中 / 大三档，每档宽高都是整数格。 */
  buildingFootprintTiles: Object.freeze({
    small: Object.freeze({ width: 2, height: 2 }),
    medium: Object.freeze({ width: 3, height: 3 }),
    large: Object.freeze({ width: 4, height: 4 }),
  }),
  /** 地表边缘留白（格）—— 地块与地块之间的最小间隔（留白也是构图的一部分）。 */
  edgeMarginTiles: 1,
});

/**
 * 帧规格（FRAME）—— 「帧数纪律」纪律的定数。
 *
 * why 帧数是定数而不是「看着办」：帧数一多，骨骼与图层的对齐成本就指数级涨
 *   （每帧一套偏移），而且 GBA 系的观感靠「少帧 + 整块位移」成立，不靠帧多。
 * why 一次性动作不循环：完成 / 施工这类动作循环播放会让人以为没做完。
 */
export const FRAME_SPEC = Object.freeze({
  /** 待机：4 帧循环，8fps（0.5s 一轮）—— 呼吸感来自整块起伏，不来自多帧。 */
  idle: Object.freeze({ frames: 4, fps: 8, loop: true }),
  /** 行走：6 帧循环，12fps（0.5s 一轮）—— 步幅是 2 格位移，不做逐像素滑动。 */
  walk: Object.freeze({ frames: 6, fps: 12, loop: true }),
  /** 施工：4 帧一次性，10fps —— 动作播完停在末帧，不循环。 */
  work: Object.freeze({ frames: 4, fps: 10, loop: false }),
  /** 完工：6 帧一次性，12fps —— 庆祝动效同样不许循环。 */
  celebrate: Object.freeze({ frames: 6, fps: 12, loop: false }),
  /** 单个动作的帧数上限（帧）—— 超过就是「一段动画塞了两件事」，拆成两段。 */
  maxFramesPerAction: 8,
});
