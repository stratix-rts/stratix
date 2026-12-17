/**
 * 文件职责：**像素宪法**（@since mission_1796651148231_6，task-214 线表现层基建 §4.1；
 *   @since task_1797470972526_41，**v2**：按 owner 2026-12-15 拍板的「GBA 画风纪律五条」收敛）——
 *   战场像素渲染的**唯一事实源**：采样模式（pixelArt / roundPixels / mipmap）、
 *   资产缩放档位（整数比白名单）、缩放校验与**明确的降级路径**，
 *   外加**画风五条纪律**的机器可执行形态。
 *
 * ============ 为什么要有宪法 ============
 * 「三种像素网格并存」是战场画面「特效不细腻」与「换帧撕裂」的共同根因：
 *   素材是 64px 的 LPC 像素格，渲染器却用线性插值放大它（糊），
 *   场景画布又按设备像素比缩放（非整数），单位精灵再乘一个 0.8（非整数比）——
 *   三层网格各走各的，换一帧就跳。
 *   宪法把这三层收成一条：**1 世界像素 = 1 源像素**，
 *   运行期只允许**整数比**缩放，其余一律拒绝并走降级路径。
 *
 * ============ 两条线：技术层与画风层 ============
 *   技术层（三条规矩）：采样 / 烘焙 / 整数比缩放 —— 管「画面**怎么**被采样与缩放」；
 *   画风层（五条纪律）：调色盘 / 图块化 / 剪影优先 / 帧数 / 导入铁律 —— 管「画面**长成**什么样」。
 *   两条线互不替代：像素不糊 ≠ 像素好看。技术层保证不错位，画风层保证同一口气。
 *
 * ============ 画风五纪律（owner 2026-12-15 拍板，逐条落进常量）============
 *   纪律一 **调色盘**：参照宝可梦红/蓝/绿宝石系自然色 —— 丰缘系（草木饱和绿、水系 teal、
 *           高明度白日感）；宝石系 accent（屋顶陶红、红蓝绿徽记原色）。
 *   纪律二 **图块化**：16×16 tile 构成。
 *   纪律三 **剪影优先**：角色 16~32px 轮廓可读。
 *   纪律四 **帧数**：walk 4-6 帧 / idle 2-4 帧。
 *   纪律五 **导入铁律**：Nearest/Point 采样、关 Mipmap。
 *
 *   宝可梦只作**色彩语义参照**（自然色分区 + 宝石色点缀的观感来源）——
 *   仓内不存、不引用任何宝可梦素材；色值真相仍只有 core/theme/visual-spec.ts 一处。
 *
 * ============ 已知豁免（如实记账，不假装没有） ============
 *   - **表演缩放**（rig 的 squash-stretch / hover 放大）：那是**演出**不是摆位，
 *     作用在整具骨架（含矢量形体）上，量级 ≤ 5%，不属「资产缩放」；
 *     但它会让像素精灵短暂地非整数缩放 —— 这是**已知违例**，不是本文件认可的常态。
 *   - **相机取景放大**：相机放大的是**整个世界**，不改变「素材像素 ↔ 世界坐标」的对应关系；
 *     但它确实让采样倍率非整数 —— 像素模式下靠最近邻 + roundPixels 保持稳定
 *     （静止时是恒定映射 ⇒ 不闪；只在缩放动画过程中有采样抖动）。
 *
 * ============ 已作废 / 只记方向（owner 2026-12-15 更正）============
 *   - **240×160 分辨率锚定条：作废** —— web 画布分辨率维持现状，宪法**不锚定**分辨率；
 *     旧宪法若有此锚定条已删除，作废原因记在 PIXEL_CONSTITUTION_RESOLUTIONS 里（不假装没有）。
 *   - **伪 3D sprite stacking：只记方向** —— 纳入「配方技法」方向，本轮**不做实现**。
 *
 * 禁止事项：
 *   1. 在别处另写一份 pixelArt / roundPixels / mipmap 取值 —— 取值只有本文件一处；
 *   2. 把「整数比」写成「整数」—— 1:2（0.5）也是整数比（比例的两端都是整数）；
 *   3. 在本文件 import phaser / DOM —— 纯常量 + 纯函数（node 环境直接单测）；
 *   4. 在本文件写色值字面量 —— 色值真相在 core/theme/visual-spec.ts（单一出口）；
 *   5. 在本文件写画布分辨率 —— 分辨率维持现状（见 PIXEL_CONSTITUTION_RESOLUTIONS 的作废记账）。
 */

import {
  FRAME_SPEC,
  GBA_MASTER_PALETTE,
  TILE_SPEC,
  type PaletteRole,
} from './visual-spec';

/** 像素宪法的版本号（口径变了就 +1，报告与文档据此对照）。 */
export const PIXEL_CONSTITUTION_VERSION = 2;

/**
 * 整数比白名单（档位 + 可读写法）。
 *
 * why 是这些而不是任意有理数：
 *   整数比 = 源与目标的像素边长之比是整数 ⇒ 采样是「整块取整」的，
 *   不会出现半个像素、不会出现某些行被丢掉一半。
 *   1:1 是基准（1 世界像素 = 1 源像素）；1:2 / 1:3 是原生素材偏大时的整比缩小；
 *   2:1 / 3:1 是原生素材偏小时的整比放大（不产生半像素）。
 */
export const PIXEL_SCALE_TABLE: readonly { readonly scale: number; readonly ratio: string }[] =
  Object.freeze([
    Object.freeze({ scale: 1 / 3, ratio: '1:3' }),
    Object.freeze({ scale: 1 / 2, ratio: '1:2' }),
    Object.freeze({ scale: 1, ratio: '1:1' }),
    Object.freeze({ scale: 2, ratio: '2:1' }),
    Object.freeze({ scale: 3, ratio: '3:1' }),
  ]);

/** 运行期允许的资产缩放档位（**整数比白名单**，只含倍率）。 */
export const PIXEL_SCALE_ALLOWED: readonly number[] = Object.freeze(
  PIXEL_SCALE_TABLE.map((entry) => entry.scale),
);

/** 缩放档位 → 比例写法（报告 / 文档 / 日志里的可读口径，如 '1:2'）。 */
export function pixelScaleRatioLabel(scale: number): string {
  for (const entry of PIXEL_SCALE_TABLE) {
    if (Math.abs(entry.scale - scale) < 1e-9) return entry.ratio;
  }
  return `${scale}:1`;
}

/**
 * 像素宪法（常量块）。
 *
 * why 常量在 core：战场（world）与形象预览（app）都要用同一份开关 ——
 *   两处各写一个 true，早晚漂成两个不同的采样模式（那正是本宪法要消灭的病根）。
 */
export const PIXEL_CONSTITUTION = Object.freeze({
  /** 宪法版本（改了口径就 +1；v2 = 画风五纪律收敛）。 */
  version: PIXEL_CONSTITUTION_VERSION,
  /** §1 采样：纹理最近邻（像素素材不被线性插值糊掉）。 */
  pixelArt: true,
  /** §1 采样：显示位置取整（对象不落在半像素上 ⇒ 换帧不抖）。 */
  roundPixels: true,
  /**
   * 纪律五（导入铁律）：**Mipmap 关**。
   *
   * why 归在纪律五而不是技术层 §1：§1 的两个开关管「渲染器采样」，
   *   而 mipmap 管的是**素材导入与纹理生成**这一侧 —— 同一件事故（小尺寸像素图被糊掉）
   *   的另一半，owner 2026-12-15 把它并进「导入铁律」：Nearest/Point 采样、关 Mipmap。
   */
  mipmap: false,
  /** §2 烘焙：源素材一格边长（LPC 一格 64px —— 世界像素网格即此网格）。 */
  sourceCellSize: 64,
  /** §3 缩放：整数比白名单（见 PIXEL_SCALE_ALLOWED）。 */
  allowedScales: PIXEL_SCALE_ALLOWED,
  /** §3 降级口径：取**最近的**整数比（不是一律向下取 —— 向下取会把单位缩得过小）。 */
  degradation: 'nearest-allowed-ratio',
});

// ---------------------------------------------------------------------------
// 画风层 · 五条纪律（owner 2026-12-15 拍板）
// ---------------------------------------------------------------------------

/**
 * 纪律一 · **调色盘** —— 丰缘系自然色 + 宝石系 accent。
 *
 * why 用**语义角色**落域而不是列具体色键：宪法是**纪律**，
 *   色值是**现状取值**（唯一事实源在 core/theme/visual-spec.ts → pixel-palette.ts）。
 *   若宪法直接列色键，两处各维护一份色名 —— 那正是宪法要治的病（两份真相源）。
 *   故宪法只规定「哪些角色可以出现在哪类画面里」，具体色键由守卫测试双向钉住。
 *
 * 落域口径（owner 拍板原文 → 角色）：
 *   丰缘系 —— 草木饱和绿（flora）、水系 teal（water）、高明度白日感（highlight / sky）；
 *   宝石系 accent —— 屋顶陶红（stone / timber / metal）、红蓝绿徽记原色（accent / water / flora）。
 */
export const PIXEL_PALETTE_DISCIPLINE = Object.freeze({
  /** 画面上的颜色上限：主盘那 32 色（派生自主盘 —— 主盘变了纪律跟着变，杜绝第二份真相）。 */
  masterColorLimit: GBA_MASTER_PALETTE.length,
  /** 丰缘系 · 草木饱和绿（植被与地面同向靠拢这族）。 */
  foliageRoles: Object.freeze(['flora'] as const satisfies readonly PaletteRole[]),
  /** 丰缘系 · 水系 teal。 */
  waterRoles: Object.freeze(['water'] as const satisfies readonly PaletteRole[]),
  /** 丰缘系 · 高明度白日感（雪白 / 晨雾 / 浅滩那一层高光）。 */
  daylightRoles: Object.freeze(
    ['highlight', 'sky'] as const satisfies readonly PaletteRole[],
  ),
  /** 宝石系 accent · 屋顶陶红（建筑子盘的暖色族）。 */
  roofTerracottaRoles: Object.freeze(
    ['stone', 'timber', 'metal'] as const satisfies readonly PaletteRole[],
  ),
  /**
   * 宝石系 accent · 红 / 蓝 / 绿徽记原色（各取一族的主色）。
   *
   * why 是「角色」而不是色值：主盘是 GBA 32 色盘，**没有**纯 #ff0000 / #0000ff / #00ff00
   *   这类纯原色（那是屏幕原色，不是宝石系主盘色）。故纪律落成「徽记红取 accent 族主色、
   *   徽记蓝取 water 族、徽记绿取 flora 族」，并把「无纯原色」记成现状偏差（见交付报告），
   *   不在宪法里假装主盘里有。
   */
  emblemPrimaryRoles: Object.freeze({
    red: 'accent',
    blue: 'water',
    green: 'flora',
  } as const satisfies Readonly<Record<'red' | 'blue' | 'green', PaletteRole>>),
  /**
   * 子盘必须含有的色族（纪律一的「落域」最低要求）：
   *   建筑 —— 屋顶陶红（stone / timber）；植被 —— 草木饱和绿（flora）；
   *   地面 —— 也必须有 flora（owner「植被与地面同向靠拢宝石系调色盘」的可机检形态）。
   */
  requiredSubPaletteRoles: Object.freeze({
    building: Object.freeze(['stone', 'timber'] as const),
    vegetation: Object.freeze(['flora'] as const),
    ground: Object.freeze(['flora'] as const),
  }),
});

/**
 * 纪律二 · **图块化** —— 16×16 tile 构成。
 *
 * why 数值从 TILE_SPEC **派生**而不是在这里手写 16：手写就是第二份真相源
 *   （改图块规格忘了改宪法，纪律与现状就对不上）。派生则「改一处即两处一起变」。
 */
export const PIXEL_TILE_DISCIPLINE = Object.freeze({
  /** 构图格边长（px）—— 一切可复用元素按 16×16 tile 构成（纪律二）。 */
  tilePx: TILE_SPEC.baseTilePx,
  /** 细节下探粒度（px）—— tile 内部允许 8px 级细节（窗 / 门 / 铆钉）。 */
  detailPx: TILE_SPEC.subTilePx,
  /** 建筑占位档（格）—— 宽高都是整数格，不靠手工像素微调。 */
  footprintTiles: TILE_SPEC.buildingFootprintTiles,
});

/**
 * 纪律三 · **剪影优先** —— 角色 16~32px 轮廓可读。
 *
 * why 是区间而不是单一尺寸：角色有高矮胖瘦，16px 是下限（再小轮廓就糊成一团），
 *   32px 是上限（再大就该靠格子缩放而不是继续堆细节）。剪影认不出时，
 *   添多少像素都没用 —— 细节只是噪声。
 */
export const PIXEL_SILHOUETTE_DISCIPLINE = Object.freeze({
  /** 剪影可读的尺寸下限（px）。 */
  minPx: 16,
  /** 剪影可读的尺寸上限（px）。 */
  maxPx: 32,
  /** 缩到 1/4 仍须认得出（既有成文法条款十一口径，与新纪律不冲突，保留）。 */
  readableAtQuarterScale: true,
});

/**
 * 纪律四 · **帧数** —— walk 4-6 帧 / idle 2-4 帧。
 *
 * why 是区间：区间是**档位**（一个动作允许几帧），定值是**选档**（本仓选了 6 / 4）。
 *   两者分工不同，各归一处：档位在宪法，选档在 FRAME_SPEC，由守卫测试钉住选档落在档位内。
 */
export const PIXEL_FRAME_DISCIPLINE = Object.freeze({
  /** 行走帧数档位（纪律四）：4-6 帧。 */
  walk: Object.freeze({ min: 4, max: 6 }),
  /** 待机帧数档位（纪律四）：2-4 帧。 */
  idle: Object.freeze({ min: 2, max: 4 }),
  /** 单动作帧数上限（帧）—— 既有口径（FRAME_SPEC.maxFramesPerAction），与新纪律不冲突，保留。 */
  maxFramesPerAction: FRAME_SPEC.maxFramesPerAction,
});

/**
 * 纪律五 · **导入铁律** —— Nearest/Point 采样、关 Mipmap。
 *
 * why 与 §1 的两个开关不是同一件事：§1 的 pixelArt / roundPixels 管**渲染器采样**，
 *   本纪律管**素材导入与纹理生成**这一侧 —— 代码逐像素画出来的纹理不显式设最近邻、
 *   或给小尺寸像素图开了 mipmap，缩放时照样被糊掉（成文法条款十三的病灶）。
 */
export const PIXEL_IMPORT_DISCIPLINE = Object.freeze({
  /** 纹理过滤（导入侧）—— Nearest / Point（渲染器侧对应 Phaser 的 NEAREST）。 */
  textureFilter: 'nearest',
  /** Mipmap —— 关（小尺寸像素图生成 mipmap 会糊掉硬边缘）。 */
  mipmap: false,
  /** 渲染器采样开关 —— 与技术层 §1 同一份取值，不另写一份。 */
  pixelArt: PIXEL_CONSTITUTION.pixelArt,
  /** 显示位置取整 —— 与技术层 §1 同一份取值，不另写一份。 */
  roundPixels: PIXEL_CONSTITUTION.roundPixels,
});

/** 画风纪律的编号（1~5，与 owner 拍板的五条一一对应）。 */
export type PixelStyleDisciplineId = 1 | 2 | 3 | 4 | 5;

/** 一条画风纪律的成文条目（编号 / 标题 / 一句话口径 / 常量锚点）。 */
export interface PixelStyleDiscipline {
  /** 纪律编号（1~5）。 */
  readonly id: PixelStyleDisciplineId;
  /** 纪律标题。 */
  readonly title: string;
  /** 一句话口径（owner 拍板口径的转述）。 */
  readonly rule: string;
  /** 该纪律的机器可执行常量锚点（导出名）。 */
  readonly anchor: string;
}

/**
 * 画风五纪律的条目表 —— 报告、检查清单、评审都按这张表走（不各自复述口径）。
 */
export const PIXEL_DISCIPLINE_TABLE: readonly PixelStyleDiscipline[] = Object.freeze([
  Object.freeze({
    id: 1,
    title: '调色盘',
    rule: '丰缘系自然色（草木饱和绿 / 水系 teal / 高明度白日感）+ 宝石系 accent（屋顶陶红 / 红蓝绿徽记原色）',
    anchor: 'PIXEL_PALETTE_DISCIPLINE',
  }),
  Object.freeze({
    id: 2,
    title: '图块化',
    rule: '16×16 tile 构成',
    anchor: 'PIXEL_TILE_DISCIPLINE',
  }),
  Object.freeze({
    id: 3,
    title: '剪影优先',
    rule: '角色 16~32px 轮廓可读',
    anchor: 'PIXEL_SILHOUETTE_DISCIPLINE',
  }),
  Object.freeze({
    id: 4,
    title: '帧数',
    rule: 'walk 4-6 帧 / idle 2-4 帧',
    anchor: 'PIXEL_FRAME_DISCIPLINE',
  }),
  Object.freeze({
    id: 5,
    title: '导入铁律',
    rule: 'Nearest/Point 采样、关 Mipmap',
    anchor: 'PIXEL_IMPORT_DISCIPLINE',
  }),
]);

/** 画风五纪律的聚合入口（一处拿到五条，渲染侧与评审侧不用各 import 五份）。 */
export const PIXEL_STYLE_DISCIPLINES = Object.freeze({
  /** 纪律一：调色盘。 */
  palette: PIXEL_PALETTE_DISCIPLINE,
  /** 纪律二：图块化。 */
  tiling: PIXEL_TILE_DISCIPLINE,
  /** 纪律三：剪影优先。 */
  silhouette: PIXEL_SILHOUETTE_DISCIPLINE,
  /** 纪律四：帧数。 */
  frames: PIXEL_FRAME_DISCIPLINE,
  /** 纪律五：导入铁律。 */
  import: PIXEL_IMPORT_DISCIPLINE,
});

/**
 * 剪影尺寸是否落在纪律三的可读区间（16~32px）。
 *
 * @param sizePx 角色在世界里的像素高度（或剪影盒边长）。
 */
export function isSilhouetteSizeCompliant(sizePx: number): boolean {
  if (!Number.isFinite(sizePx)) return false;
  return (
    sizePx >= PIXEL_SILHOUETTE_DISCIPLINE.minPx &&
    sizePx <= PIXEL_SILHOUETTE_DISCIPLINE.maxPx
  );
}

/**
 * 帧数是否落在纪律四的档位内（walk 4-6 / idle 2-4）。
 *
 * @param action 动作（只对 walk / idle 定档；施工与完工沿用单动作上限口径）。
 * @param frames 该动作的帧数。
 */
export function isFrameCountWithinDiscipline(
  action: 'walk' | 'idle',
  frames: number,
): boolean {
  const range =
    action === 'walk' ? PIXEL_FRAME_DISCIPLINE.walk : PIXEL_FRAME_DISCIPLINE.idle;
  return Number.isInteger(frames) && frames >= range.min && frames <= range.max;
}

/** 一条「作废 / 只记方向」的决议状态。 */
export type PixelResolutionStatus = 'retired' | 'direction-only';

/** 一条「作废 / 只记方向」的决议记录。 */
export interface PixelResolutionRecord {
  /** 决议 id。 */
  readonly id: string;
  /** 决议标题。 */
  readonly title: string;
  /** 状态：retired = 已作废；direction-only = 只记方向、不做实现。 */
  readonly status: PixelResolutionStatus;
  /** 理由 / 作废原因 / 方向说明（不写「见别处」——理由必须落在本条里）。 */
  readonly reason: string;
}

/**
 * 已作废 / 只记方向的决议（owner 2026-12-15 更正，@since task_1797470972526_41）。
 *
 * why 单独一张表而不是一句注释：作废的事也要**留痕** —— 宪法里没有这一条，
 *   下一个人会重新把 240×160 锚定写回来；写进来并注明原因，才算真正作废。
 */
export const PIXEL_CONSTITUTION_RESOLUTIONS: readonly PixelResolutionRecord[] =
  Object.freeze([
    Object.freeze({
      id: 'resolution-anchor-240x160',
      title: '240×160 分辨率锚定条',
      status: 'retired',
      reason:
        '作废原因：web 画布分辨率维持现状 —— 本仓是桌面 Web/Electron 战场，画布按窗口自适应；' +
        '把 GBA 原生 240×160 写成宪法锚定，等于给一个并不存在的产品形态套分辨率枷锁' +
        '（且会让「整数比缩放」的档位被一个假想分辨率反推）。旧宪法若有此锚定条，已删除；' +
        '宪法里不再有任何画布分辨率字段（守卫测试断言 PIXEL_CONSTITUTION 不含分辨率键）。',
    }),
    Object.freeze({
      id: 'sprite-stacking',
      title: '伪 3D sprite stacking',
      status: 'direction-only',
      reason:
        '方向记录：纳入「配方技法」方向 —— 用多层图块按配方叠出伪 3D 体量（底座 / 墙体 / 屋顶分层立起），' +
        '与现有建筑合成器的六层模型同构。本轮只记录方向、不做实现：实现会牵动建筑合成器、烘焙管线与' +
        '素材入库流程，属于另立单的改动范围（owner 2026-12-15：记录方向即可）。',
    }),
  ]);

// ---------------------------------------------------------------------------
// 技术层 · 缩放校验（整数比白名单 + 明确的降级路径）
// ---------------------------------------------------------------------------

/** 缩放校验的结论。 */
export type PixelScaleVerdict =
  | {
      /** 合规（就是整数比白名单里的某一档）。 */
      readonly ok: true;
      /** 实际采用的缩放（= 请求值）。 */
      readonly scale: number;
      /** 比例写法（'1:1' 等）。 */
      readonly ratio: string;
    }
  | {
      /** 不合规（非整数比）。 */
      readonly ok: false;
      /** 请求的缩放（原样带回，便于报告里说清「本来想要多少」）。 */
      readonly requested: number;
      /** 降级后实际采用的缩放（最近的整数比）。 */
      readonly scale: number;
      /** 比例写法。 */
      readonly ratio: string;
      /** 降级理由（人话，进日志与报告）。 */
      readonly reason: string;
    };

/**
 * 这个缩放是不是整数比白名单里的某一档。
 * @param scale 缩放倍率（> 0）。
 */
export function isAllowedPixelScale(scale: number): boolean {
  if (!Number.isFinite(scale) || scale <= 0) return false;
  return PIXEL_SCALE_ALLOWED.some((allowed) => Math.abs(allowed - scale) < 1e-9);
}

/**
 * 缩放校验（纯函数）：合规就放行，不合规就给出**明确的降级结果**。
 *
 * why 不抛异常：渲染层要在运行期拿到一个能用的倍率（抛异常等于整个战场起不来）；
 *   但也**不静默** —— 不合规的返回值带 ok=false + 降级后的值 + 理由，
 *   调用方（unit-layer）会把它打进控制台，测试也会把它钉死。
 *
 * @param scale 期望的缩放倍率。
 */
export function validatePixelScale(scale: number): PixelScaleVerdict {
  if (!Number.isFinite(scale) || scale <= 0) {
    const fallback = 1;
    return {
      ok: false,
      requested: scale,
      scale: fallback,
      ratio: pixelScaleRatioLabel(fallback),
      reason: `缩放 ${scale} 不是正数 —— 降级到 1:1`,
    };
  }
  if (isAllowedPixelScale(scale)) {
    return { ok: true, scale, ratio: pixelScaleRatioLabel(scale) };
  }
  // 最近整数比：按倍率差比（0.8 离 1（差 0.2）比离 0.5（差 0.3）近 ⇒ 选 1:1）。
  let best = PIXEL_SCALE_ALLOWED[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const allowed of PIXEL_SCALE_ALLOWED) {
    const distance = Math.abs(allowed - scale);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = allowed;
    }
  }
  return {
    ok: false,
    requested: scale,
    scale: best,
    ratio: pixelScaleRatioLabel(best),
    reason: `缩放 ${scale} 不是整数比（1:1 / 1:2 / 1:3 / 2:1 / 3:1）—— 降级到 ${pixelScaleRatioLabel(best)}`,
  };
}

/**
 * 取实际采用的缩放（合规原样，不合规取降级值）。
 * @param scale 期望的缩放倍率。
 */
export function resolvePixelScale(scale: number): number {
  return validatePixelScale(scale).scale;
}
