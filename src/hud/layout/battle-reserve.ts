/**
 * 文件职责：**窄屏战场预留带（预留区）的刻度与公式**（mission_1797235389754_46 · R2 返修）。
 *
 * 为什么单独成模块：预留带高度必须是一条**能被测试复算的公式**，不是拍出来的魔数 ——
 *   公式每一项都有事实源：
 *     · 视口中点 = 容器高（视口高）的 50%（相机把跟随单位放在视口中点，见
 *       src/world/scenes/BattlefieldScene.ts:2254 的 followUnitId 分支：镜头中心 = 单位位置）；
 *     · 单位精灵半高 = 单帧边长 × 缩放 ÷ 2 × 相机最大缩放
 *       （单帧边长取 core 的像素宪法；缩放取像素宪法的整数比裁决结果；
 *        最大缩放取 core 的 CAMERA_METRICS.zoomMax）；
 *     · 顶栏实高 = 顶栏自己的实高（core 的 TOPBAR_METRICS.heightPx 是**下限**，
 *       窄屏换行时实高更大 —— 预留带是从顶栏**下沿**起算的，故顶栏那一份自然被计入）。
 *   公式与刻度收在这里；样式表（src/hud/screens/main-screen-style.ts）只负责把它写进 CSS，
 *   测试（src/hud/__tests__/battle-reserve-band.test.ts）按同一公式复算。
 *
 * ★ 通信铁律（src/core/types.ts:13-14）：hud 不得直接 import world。
 *   所以「单帧边长」取 **core 的像素宪法**（PIXEL_CONSTITUTION.sourceCellSize），
 *   「战场请求的缩放」取 core 的整数比裁决规则（resolvePixelScale）+ 战场侧请求值的镜像常量
 *   —— 镜像值不是抄一份就完事：src/hud/__tests__/battle-reserve-band.test.ts 会回查
 *   src/world/objects/unit-sprite-sheet.ts 的 UNIT_SPRITE_SCALE_DESIRED 把它钉死。
 */

import { PIXEL_CONSTITUTION, resolvePixelScale } from '../../core/theme/pixel-constitution';
import { CAMERA_METRICS, TOPBAR_METRICS } from '../../core/theme/visual-spec';

/**
 * 战场侧请求的单位精灵缩放（**镜像** src/world/objects/unit-sprite-sheet.ts 的
 * UNIT_SPRITE_SCALE_DESIRED = 0.8）。
 *
 * why 镜像而不是 import：通信铁律禁止 hud → world 直接依赖（src/core/types.ts:13-14）。
 * why 镜像不会漂：判定规则（整数比白名单 + 取最近整数比）来自 core 的
 * resolvePixelScale，本常量只是**输入**；输入是否仍是 0.8 由
 * src/hud/__tests__/battle-reserve-band.test.ts 回查 world 源文件断言。
 */
const WORLD_UNIT_SPRITE_SCALE_DESIRED = 0.8;

/**
 * 单位形象精灵的显示缩放（像素宪法裁决后的实际取值）。
 * why 不是手抄的 1：0.8 不是整数比，宪法的降级口径是「取最近的整数比」⇒ 1:1（= 1）。
 */
export const BATTLE_UNIT_SPRITE_SCALE = resolvePixelScale(WORLD_UNIT_SPRITE_SCALE_DESIRED);

/**
 * 单位形象精灵的单帧边长（世界 px）—— 事实源：core 的像素宪法 §2（LPC 一格 64px）。
 * 出处：src/core/theme/pixel-constitution.ts 的 PIXEL_CONSTITUTION.sourceCellSize。
 */
export const BATTLE_UNIT_FRAME_SIZE_PX = PIXEL_CONSTITUTION.sourceCellSize;

/**
 * 单位精灵在屏幕上的**半高**（px）—— 预留带公式里的第三项。
 *
 * = 单帧边长 × 缩放 ÷ 2 × 相机最大缩放 = 64 × 1 ÷ 2 × 1.6 = **51.2px**。
 *
 * why 取「相机最大缩放」而不是 1x：用户滚轮可以放到 1.6x（core 的 CAMERA_METRICS.zoomMax），
 *   那时单位在屏幕上最大；按 1x 算 ⇒ 最坏档漏算 ⇒ 面板顶缘又会压到单位身上。
 * why 用「整帧」而不是「角色可见像素」：帧是精灵贴图的真实占位（帧内角色只占一部分），
 *   按帧算 ⇒ 预留带对任何素材/任何体型都成立。
 * why 是半高：预留带要盖住的是「相机中心单位**本体**」这一段 —— 相机把跟随单位放在
 *   视口中点，单位本体从中点上下各展开半高（见 src/world/objects/unit-layer.ts:
 *   sprite.setOrigin(0.5, 0.75) + 帧 64px），面板顶缘必须落在本体**下沿**之下。
 */
export const BATTLE_UNIT_SPRITE_HALF_H_PX =
  (BATTLE_UNIT_FRAME_SIZE_PX * BATTLE_UNIT_SPRITE_SCALE * CAMERA_METRICS.zoomMax) / 2;

/**
 * 预留带里「视口中点」那一项的占比（0.5 = 容器高的 50%）。
 *
 * why 是 50%：相机把跟随单位放在**视口中点**（src/world/scenes/BattlefieldScene.ts:2254），
 *   而相机不认 HUD 让位（world 侧没有 HUD 偏移口）⇒ HUD 侧必须自己把「中点那一段」留空。
 */
export const BATTLE_RESERVE_VIEWPORT_FRACTION = 0.5;

/**
 * 预留带高度（px）= 视口中点 + 单位精灵半高。
 *
 * @param viewportHeightPx 容器高（= 视口高，cqh 的基准，见 main-screen-style.ts 的 container-type: size）。
 */
export function battleReserveBandPx(viewportHeightPx: number): number {
  return viewportHeightPx * BATTLE_RESERVE_VIEWPORT_FRACTION + BATTLE_UNIT_SPRITE_HALF_H_PX;
}

/**
 * 预留区总高（px）= 顶栏实高 + 预留带 —— 「从视口顶到面板顶缘」这一段被占住的高度。
 *
 * why 顶栏单独加：预留带是**顶栏下沿之下**的那一段（窄屏顶栏在流里，面板跟在它后面），
 *   面板顶缘 = 顶栏实高 + 预留带；派单口径是「预留带公式 ≥ 顶栏 + 50% 视口高 + 单位半高」，
 *   也就是**这一段总高**要盖住「顶栏 + 视口中点 + 单位本体」。
 *
 * @param viewportHeightPx 容器高（= 视口高）。
 * @param topbarHeightPx 顶栏实高（px）—— 窄屏会换行，实高 ≥ TOPBAR_METRICS.heightPx。
 */
export function battleReservedHeightPx(viewportHeightPx: number, topbarHeightPx: number): number {
  return topbarHeightPx + battleReserveBandPx(viewportHeightPx);
}

/**
 * 顶栏高度下限（px）—— core 的 TOPBAR_METRICS.heightPx（CSS 变量 --hud-topbar-h 就是它）。
 * why 要它：窄屏顶栏是 min-height，顶栏实高 ≥ 这个下限 ⇒ 用它算预留区是**保守**的。
 */
export const BATTLE_TOPBAR_MIN_H_PX = TOPBAR_METRICS.heightPx;
