/**
 * 文件职责：**像素宪法**的 world 侧常量门面 —— 把 core 的像素宪法与视觉 token
 *   编排成战场侧可直接引用的规格常量（像素网格规范 / 窗光昼夜规范 / 调色板导出）。
 *   成文法：docs/PIXEL-CONSTITUTION.md（条款与违宪示例）；
 *   事实源：src/core/theme/pixel-constitution.ts（采样/整数比）+
 *   src/core/theme/visual-spec.ts（色值 token，唯一事实源）。
 * 输入：无（纯常量 + 纯函数派生；零 IO、零 DOM、零渲染引擎）。
 * 输出：WORLD_PIXEL_GRID（像素网格规范常量，全部引用 core 同一份）
 *      / WORLD_WINDOW_LIGHT_SPEC（窗光昼/夜两套规范，D7 口径：昼夜随系统 token 切换）
 *      / worldWindowLightHex（窗光取色纯函数：未点亮=玻璃底色，点亮=四态语义色）
 *      / WORLD_GBA_MASTER_PALETTE + WORLD_SCENE_SUB_PALETTES + WORLD_GBA_STYLE_SPEC
 *        （GBA 画风调色盘的战场读面：主盘 32 色数字色 / 场景子盘 / 图块与帧规格）
 *      / 调色板与校验函数的再导出（引用复用，不另立一份）。
 * 禁止事项：
 *   1. import phaser / hud —— world 只认识 core（总线铁律）；本模块是纯常量门面；
 *   2. 就地复制色值 —— 一切色值 import 自 core/theme/visual-spec.ts（唯一事实源），
 *      本模块只做**规格编排**（把昼/夜两套窗光拼成一张表），不写任何色值字面量；
 *   3. 另写一份像素宪法常量 —— 采样开关 / 整数比白名单 / 源格边长只有
 *      core/theme/pixel-constitution.ts 一处，本模块**引用同一份对象**（守卫测试用
 *      引用同一性钉住：WORLD_PIXEL_GRID.scaleTable 必须与 PIXEL_SCALE_TABLE 同引用）；
 *   4. 只落夜间一套窗光 —— D7 权威口径是「昼夜随系统 token 切换」
 *      （reports/design/task-214/concepts/SYNTHESIS.md:71，owner 2026-12-07 拍板，
 *      取代早期「固定夜」提案），昼/夜两套必须齐全；
 *   5. 依赖运行时状态 —— 常量必须是常量（模式判定在 time-mode.ts 的读口，不在这里）。
 */

import {
  PIXEL_CONSTITUTION,
  PIXEL_SCALE_ALLOWED,
  PIXEL_SCALE_TABLE,
  PIXEL_STYLE_DISCIPLINES,
} from '../core/theme/pixel-constitution';
import {
  DAY_NIGHT_TOKENS,
  GBA_MASTER_PALETTE,
  SCENE_SUB_PALETTES,
  TILE_SPEC,
  FRAME_SPEC,
  WINDOW_LIGHT_COLORS,
  hexToNumber,
  type MasterColorKey,
  type SceneSubPaletteKey,
  type TimeMode,
  type WindowLightState,
} from '../core/theme/visual-spec';

// ---------------------------------------------------------------------------
// 再导出：world 侧消费者只认本门面；下列全部是**引用**（同一份对象/同一批函数），
// 不是副本 —— 改事实源一处，这里跟着变（守卫测试钉住引用同一性）。
// ---------------------------------------------------------------------------

export {
  // 色值 token（十六进制；唯一事实源在 core，这里只转发）。
  DAY_NIGHT_TOKENS,
  NEUTRAL_GRAY,
  VISUAL_PALETTE,
  WINDOW_LIGHT_COLORS,
  type TimeMode,
  type TimeTokenKey,
  type TimeTokenSet,
  type WindowLightState,
} from '../core/theme/visual-spec';
export {
  // 战场数字色门面（world/visual-spec.ts 由 core token 换算而来，不另立色表）。
  WORLD_PALETTE,
  WORLD_TIME_TOKENS,
  WORLD_WINDOW_LIGHT_COLORS,
  toWorldTimeTokens,
  type WorldTimeTokens,
} from './visual-spec';
export {
  // 像素宪法原语（core 唯一事实源的转发；校验/降级逻辑不在 world 另写一份）。
  PIXEL_CONSTITUTION,
  PIXEL_CONSTITUTION_VERSION,
  PIXEL_SCALE_TABLE,
  PIXEL_SCALE_ALLOWED,
  isAllowedPixelScale,
  pixelScaleRatioLabel,
  resolvePixelScale,
  validatePixelScale,
  type PixelScaleVerdict,
  // 画风五纪律（@since task_1797470972526_41）：纪律常量与校验函数同样只此一份，
  //   world 侧只转发（改 core 一处，战场侧跟着变 —— 守卫测试用 toBe 钉引用同一性）。
  PIXEL_CONSTITUTION_RESOLUTIONS,
  PIXEL_DISCIPLINE_TABLE,
  PIXEL_STYLE_DISCIPLINES,
  PIXEL_PALETTE_DISCIPLINE,
  PIXEL_TILE_DISCIPLINE,
  PIXEL_SILHOUETTE_DISCIPLINE,
  PIXEL_FRAME_DISCIPLINE,
  PIXEL_IMPORT_DISCIPLINE,
  isSilhouetteSizeCompliant,
  isFrameCountWithinDiscipline,
  type PixelStyleDiscipline,
  type PixelStyleDisciplineId,
  type PixelResolutionRecord,
  type PixelResolutionStatus,
} from '../core/theme/pixel-constitution';
export {
  // GBA 画风调色盘（主盘 32 色 + 场景子盘 + 图块/帧规格）—— 与色值 token 同一条出口
  // （core/theme/visual-spec.ts）；world 侧只转发与换算，不另抄一份色值。
  FRAME_SPEC,
  GBA_MASTER_PALETTE,
  GBA_MASTER_PALETTE_BY_KEY,
  SCENE_SUB_PALETTES,
  SCENE_SUB_PALETTE_HEX,
  TILE_SPEC,
  type MasterColorKey,
  type PaletteRole,
  type PaletteSwatch,
  type SceneSubPaletteKey,
} from '../core/theme/visual-spec';

// ---------------------------------------------------------------------------
// 像素网格规范常量（条款一/二/四/五的 world 侧读面）
// ---------------------------------------------------------------------------

/**
 * 像素网格规范（docs/PIXEL-CONSTITUTION.md 条款一/二/四/五）。
 *
 * why 每个字段都**引用** core 的同一份对象而不是抄值：
 *   宪法要消灭的病根就是「三层网格各走各的」—— 若 world 侧再抄一份白名单或采样开关，
 *   改 core 不改 world（或反之）就又长出第二套网格。引用同一份 ⇒ 只有一套。
 */
export const WORLD_PIXEL_GRID = Object.freeze({
  /** 宪法版本（口径变了 core 会 +1，这里跟随同一份）。 */
  version: PIXEL_CONSTITUTION.version,
  /** 条款一：源素材一格边长（世界像素网格 = 此网格；LPC 一格 64px）。 */
  sourceCellPx: PIXEL_CONSTITUTION.sourceCellSize,
  /** 条款二：纹理最近邻（像素素材不被线性插值糊掉）。 */
  pixelArt: PIXEL_CONSTITUTION.pixelArt,
  /** 条款二：显示位置取整（对象不落在半像素上 ⇒ 换帧不抖）。 */
  roundPixels: PIXEL_CONSTITUTION.roundPixels,
  /** 条款三：降级口径（非整数比取**最近的**整数比，不是一律向下取）。 */
  degradation: PIXEL_CONSTITUTION.degradation,
  /** 纪律五（导入铁律）：Mipmap 关（与 core 同一份取值）。 */
  mipmap: PIXEL_CONSTITUTION.mipmap,
  /** 条款四：整数比白名单档位表（与 core 同一份数组引用）。 */
  scaleTable: PIXEL_SCALE_TABLE,
  /** 条款四：允许的缩放倍率（与 core 同一份数组引用）。 */
  allowedScales: PIXEL_SCALE_ALLOWED,
  /** 画风五纪律（world 侧读面：整表与 core 同一份对象引用）。 */
  disciplines: PIXEL_STYLE_DISCIPLINES,
});

// ---------------------------------------------------------------------------
// 窗光规范常量（条款七：昼/夜两套，随 DAY_NIGHT_TOKENS 切换）
// ---------------------------------------------------------------------------

/** 一套模式下的窗光规范（未点亮玻璃底色 + 点亮四态语义色）。 */
export interface WorldWindowLightSpec {
  /**
   * 未点亮窗的玻璃底色（十六进制）—— 直接引用 DAY_NIGHT_TOKENS[mode].windowLight：
   * 昼=映天光的浅色玻璃，夜=未点亮的暗窗。
   */
  readonly unlitGlass: string;
  /**
   * 点亮窗的四态语义色（十六进制）—— 直接引用 WINDOW_LIGHT_COLORS 同一份对象：
   * 琥珀=推进/待批，翠绿=完成，绯红=失败，灰=取消。昼/夜点亮态同一套
   * （任务状态不随昼夜变色；变的只是「未点亮时长什么样」）。
   */
  readonly lit: Readonly<Record<WindowLightState, string>>;
}

/**
 * 窗光规范（昼/夜两套齐全 —— D7 权威口径，见文件头禁止事项第 4 条）。
 *
 * why 拼成一张表而不是让渲染侧自己拼：渲染侧（building-composer 的窗层）拿到的
 *   应该是「当前模式下的完整窗光规范」，拼表逻辑只此一份；表里的每个色值都是
 *   对 core token 的**引用**（lit 与 WINDOW_LIGHT_COLORS 同一对象引用，
 *   守卫测试用 toBe 钉住）。
 */
export const WORLD_WINDOW_LIGHT_SPEC: Readonly<
  Record<TimeMode, WorldWindowLightSpec>
> = Object.freeze({
  day: Object.freeze({
    unlitGlass: DAY_NIGHT_TOKENS.day.windowLight,
    lit: WINDOW_LIGHT_COLORS,
  }),
  night: Object.freeze({
    unlitGlass: DAY_NIGHT_TOKENS.night.windowLight,
    lit: WINDOW_LIGHT_COLORS,
  }),
});

/** 窗光四态的键（守卫测试按这张表断言齐全；值与 core 的 WindowLightState 联合一致）。 */
export const WINDOW_LIGHT_STATES: readonly WindowLightState[] = Object.freeze([
  'progress',
  'success',
  'danger',
  'cancelled',
]);

/**
 * 窗光取色（纯函数）：当前模式下，某窗该画什么颜色（十六进制）。
 *
 * why 收口成一个函数：渲染侧不该自己判断「点亮没有 → 取玻璃色还是语义色」——
 *   这条裁决只有本函数一份，昼/夜差异被 spec 表吸收。
 *
 * @param mode 当前昼夜模式（由 time-mode.ts 的读口判定后递进来）。
 * @param state 任务状态；缺省（undefined）= 未点亮，取玻璃底色。
 * @returns 十六进制色值（`#rrggbb`）；state 非法时抛错（不静默兜底 ——
 *   说不清来源的颜色比报错难查得多，同 core hexToNumber 的纪律）。
 */
export function worldWindowLightHex(
  mode: TimeMode,
  state?: WindowLightState
): string {
  const spec = WORLD_WINDOW_LIGHT_SPEC[mode];
  if (!spec) {
    throw new Error(`[pixel-constitution] unknown time mode: ${String(mode)}`);
  }
  if (state === undefined) return spec.unlitGlass;
  const color = spec.lit[state];
  if (!color) {
    throw new Error(
      `[pixel-constitution] unknown window light state: ${String(state)}`
    );
  }
  return color;
}

// ---------------------------------------------------------------------------
// GBA 画风调色盘的 world 侧编排（画风五纪律的读面；成文法见 docs/PIXEL-CONSTITUTION.md）
// ---------------------------------------------------------------------------

/**
 * GBA 主盘的战场数字色（0xRRGGBB）—— 由 core 的十六进制色值换算而来，**不另立色表**。
 *
 * why 要数字色形态：战场渲染（Phaser）只吃数字色，而色值真相必须在 core 的十六进制一处；
 *   于是 world 侧只做「换算 + 编排」，换算走 core 的 hexToNumber（同 WORLD_PALETTE 口径）。
 */
export const WORLD_GBA_MASTER_PALETTE: Readonly<Record<MasterColorKey, number>> =
  Object.freeze(
    Object.fromEntries(
      GBA_MASTER_PALETTE.map((swatch) => [swatch.key, hexToNumber(swatch.hex)])
    ) as Record<MasterColorKey, number>
  );

/**
 * 场景子盘的战场数字色（建筑 / 植被 / 地面）—— 从主盘数字色派生，**子盘 ⊆ 主盘**。
 *
 * why 派生而不是各写一串：子盘色若单独维护，早晚会漂成主盘之外的颜色 ——
 *   纪律「画面上只有主盘那 32 色」就破了。派生则结构上不可能破。
 */
export const WORLD_SCENE_SUB_PALETTES: Readonly<
  Record<SceneSubPaletteKey, readonly number[]>
> = Object.freeze(
  Object.fromEntries(
    (Object.keys(SCENE_SUB_PALETTES) as SceneSubPaletteKey[]).map((paletteKey) => [
      paletteKey,
      Object.freeze(
        SCENE_SUB_PALETTES[paletteKey].map(
          (colorKey) => WORLD_GBA_MASTER_PALETTE[colorKey]
        )
      ),
    ])
  ) as Record<SceneSubPaletteKey, readonly number[]>
);

/**
 * 画风规格总表（主盘 + 子盘 + 图块 + 帧）—— 战场侧读画风常量的**单一入口**。
 *
 * why 汇总成一张表：渲染侧要的是「这套画风的全部数」，逐个 import 四张表容易漏；
 *   汇总表的每个字段都是**同一份对象引用**（不是副本），守卫测试用 toBe 钉住。
 */
export const WORLD_GBA_STYLE_SPEC = Object.freeze({
  /** 主盘数字色。 */
  master: WORLD_GBA_MASTER_PALETTE,
  /** 场景子盘数字色（建筑 / 植被 / 地面）。 */
  subPalettes: WORLD_SCENE_SUB_PALETTES,
  /** 图块规格（构图格、autotile 图集、建筑占位档）。 */
  tile: TILE_SPEC,
  /** 帧规格（待机 / 行走 / 施工 / 完工的帧数与帧率）。 */
  frames: FRAME_SPEC,
});
