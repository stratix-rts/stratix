/**
 * 文件职责：单位形象精灵表的**几何与命名**（纯函数，零 DOM、零 Phaser —— 可直接单测）。
 *   任务：.long-run-agent/tasks/task_029.md。
 * 输入：角色 id / 方向行号 / 帧列号 / 行分组。
 * 输出：纹理 key、帧名、精灵带尺寸、动画参数。
 * 禁止事项：
 *   1. import phaser —— 本文件只算数字与字符串（渲染在 unit-layer.ts）；
 *   2. 自己写一份走路帧序列 —— 帧序的事实源是 world/appearance/constants 的 ANIMATION_CONFIGS；
 *   3. 硬编码 64 / 13 这类几何 —— 同样取自 constants（FRAME_SIZE 等）。
 *
 * ★ 帧序为什么沿用 LPC 的 cycle 表：
 *   LPC 的走路动画是"8 帧但每帧停留时间不同"的固定序列（ANIMATION_CONFIGS.walk.cycle），
 *   照抄它脚步节奏才对；自己另编一套序列会让同一份素材在预览与战场长得不一样。
 *
 * ★ 行分组（@since mission_1796651148231_6，相位补全）：
 *   精灵带不再只有「走路 4 行 + idle 4 行」，而是**五组行**：
 *     walk（4 行）/ idle（4 行）/ emote（4 行）/ hurt（1 行）/ sit（4 行）。
 *   五个分组对应**六相位**在角色身上的 LPC 表现（规格见 appearance/phase-animation.ts）：
 *     running → idle 循环 · awaiting_approval → emote · failed → hurt · cancelled/offline → sit
 *     queued → idle（挂「待办」牌）· completed → idle（庆祝演出是正交瞬态）。
 *   why hurt 只有 1 行：LPC 的 hurt 素材本身就是**一行**（不分方向）—— 事实源说了算。
 */

import { resolvePixelScale, validatePixelScale } from '../../core/theme/pixel-constitution';
import { ANIMATION_CONFIGS, FRAME_SIZE } from '../appearance/constants';

/** 纹理 key 前缀（角色 id 拼在后面 —— 纹理缓存按角色 id 走，见 unit-layer.ts）。 */
export const UNIT_SHEET_TEXTURE_PREFIX = 'strat-unit-sheet:';

/**
 * 单位形象精灵表的纹理 key。
 * @param characterId 角色 id。
 */
export function unitSheetTextureKey(characterId: string): string {
  return `${UNIT_SHEET_TEXTURE_PREFIX}${characterId}`;
}

/** 单位朝向（行号）：0=上 1=左 2=下 3=右。单位尚未移动，先固定朝下。 */
export const UNIT_WALK_DIRECTION = 2;

/**
 * 精灵带的行分组（= 角色身上能播的 LPC 动画行）。
 *
 * why 分组而不是一堆散常量：帧名 / 行偏移 / 列数 / 帧序**必须**成套对齐
 *   （裁带、注册帧、挑帧三处都要用同一份），散着写迟早对不上。
 */
export type UnitFrameGroup = 'walk' | 'idle' | 'emote' | 'hurt' | 'sit';

/** 一个行分组的规格（素材侧与渲染侧共用的唯一事实源）。 */
export interface UnitBandGroup {
  /** 分组 key。 */
  readonly key: UnitFrameGroup;
  /** LPC 动画名（= 素材里的目录名，也是 ANIMATION_CONFIGS 的 key）。 */
  readonly animation: string;
  /** 该组在精灵带里占几行（LPC 的 hurt 只有 1 行）。 */
  readonly rows: number;
  /** 该组的帧序（列号序列；取自 ANIMATION_CONFIGS 的 cycle）。 */
  readonly cycle: readonly number[];
  /** 帧名前缀（walk 是历史口径 —— 无前缀，逐字不改）。 */
  readonly prefix: string;
  /**
   * 该组是否分方向。
   * why 只有 hurt 不分：LPC 的 hurt 素材只有一行（不分上下左右）——
   *   帧名里就没有方向段。
   */
  readonly directional: boolean;
}

/**
 * 行分组表（**唯一事实源**：裁带 / 注册帧 / 挑帧三处都从这里取）。
 *
 * why 顺序固定：精灵带里每组的**行偏移**由前面积累得出（见 UNIT_BAND_LAYOUT），
 *   顺序变了 ⇒ 老缓存的带全部对不上（老带按 walk+idle 的顺序裁的）。
 */
export const UNIT_FRAME_GROUPS: readonly UnitBandGroup[] = Object.freeze([
  Object.freeze({
    key: 'walk',
    animation: 'walk',
    rows: 4,
    cycle: Object.freeze([...ANIMATION_CONFIGS.walk.cycle]),
    prefix: '',
    directional: true,
  }),
  Object.freeze({
    key: 'idle',
    animation: 'idle',
    rows: 4,
    cycle: Object.freeze([...ANIMATION_CONFIGS.idle.cycle]),
    prefix: 'i',
    directional: true,
  }),
  Object.freeze({
    key: 'emote',
    animation: 'emote',
    rows: 4,
    cycle: Object.freeze([...ANIMATION_CONFIGS.emote.cycle]),
    prefix: 'e',
    directional: true,
  }),
  Object.freeze({
    key: 'hurt',
    animation: 'hurt',
    rows: 1,
    cycle: Object.freeze([...ANIMATION_CONFIGS.hurt.cycle]),
    prefix: 'h',
    directional: false,
  }),
  Object.freeze({
    key: 'sit',
    animation: 'sit',
    rows: 4,
    cycle: Object.freeze([...ANIMATION_CONFIGS.sit.cycle]),
    prefix: 's',
    directional: true,
  }),
]);

/** 一组在精灵带里的落位（行偏移 / 列数）。 */
export interface UnitBandSlot {
  readonly group: UnitBandGroup;
  /** 该组在精灵带里的起始行（0 起）。 */
  readonly startRow: number;
  /** 该组占的行数。 */
  readonly rows: number;
  /** 该组用到的列数（= 帧序里最大列号 + 1）。 */
  readonly columns: number;
  /** 该组在精灵带里的像素宽度。 */
  readonly widthPx: number;
}

/** 按 UNIT_FRAME_GROUPS 的顺序累算出每组的行偏移（纯几何，可单测）。 */
export const UNIT_BAND_LAYOUT: readonly UnitBandSlot[] = Object.freeze(
  UNIT_FRAME_GROUPS.map((group, index) => {
    const startRow = UNIT_FRAME_GROUPS.slice(0, index).reduce((sum, item) => sum + item.rows, 0);
    const columns = Math.max(...group.cycle) + 1;
    return Object.freeze({
      group,
      startRow,
      rows: group.rows,
      columns,
      widthPx: columns * FRAME_SIZE,
    });
  }),
);

/** 走路帧列序（取自 LPC 的 cycle 表，见文件头说明）。 */
export const UNIT_WALK_CYCLE: readonly number[] = Object.freeze([
  ...ANIMATION_CONFIGS.walk.cycle,
]);

/**
 * idle 帧列序（同样取自 LPC 的 cycle 表 —— 与走路帧序同源，事实源只有一份）。
 * why 需要：站着不动的单位不该迈步（见 unit-layer.ts 的 applyFrame），
 *   静止时播 LPC 的 idle 行；idle 的 cycle 是 [0, 0, 1]（两个姿势交替）。
 */
export const UNIT_IDLE_CYCLE: readonly number[] = Object.freeze([
  ...ANIMATION_CONFIGS.idle.cycle,
]);

/** 精灵带里用到的列数（各组列数的最大值 —— 不用整张表的 13 列，省显存）。 */
export const UNIT_SHEET_COLUMNS = Math.max(...UNIT_BAND_LAYOUT.map((slot) => slot.columns));

/** idle 用到的列数（idle 帧序里最大列号 + 1）。 */
export const UNIT_IDLE_COLUMNS = Math.max(...UNIT_IDLE_CYCLE) + 1;

/** 精灵带单帧边长（LPC 一格 64×64）。 */
export const UNIT_FRAME_SIZE = FRAME_SIZE;

/** 精灵带里走路那几行（上下左右 4 行）。 */
export const UNIT_BAND_WALK_ROWS = 4;

/** 精灵带里 idle 那几行（上下左右 4 行）。 */
export const UNIT_BAND_IDLE_ROWS = 4;

/**
 * 精灵带总行数（walk 4 + idle 4 + emote 4 + hurt 1 + sit 4 = 17 行）。
 * why 17：六个相位要各有可辨的 LPC 表现（规格见 appearance/phase-animation.ts），
 *   相位动作各占一段行；hurt 只 1 行（LPC 素材本身不分方向）。
 */
export const UNIT_SHEET_ROWS = UNIT_BAND_LAYOUT.reduce((sum, slot) => sum + slot.rows, 0);

/** 走路动画播放帧率（每秒帧数）。 */
export const UNIT_WALK_FPS = 8;

/**
 * idle 每多少个走路拍才前进一帧。
 * why 8：走路是 8fps（UNIT_WALK_FPS），idle 一拍 = 1 秒 → idle 1fps，
 *   LPC 的 idle 帧序 [0, 0, 1] 一圈 3 秒（不慌不忙，符合"站着待机"）。
 */
export const UNIT_IDLE_ADVANCE_EVERY = 8;

/**
 * 精灵缩放的**期望值**（设计意图：LPC 单帧 64×64 太大，单位视觉直径约 32px）。
 * why 0.8：64 × 0.8 = 51px 的画框里角色本体约 40px，与占位圆（直径 32px）同一量级。
 *
 * ★ 但 0.8 **不是整数比**（4:5）—— 按像素宪法（core/theme/pixel-constitution.ts），
 *   运行期只允许整数比缩放（1:1 / 1:2 / 1:3 / 2:1 / 3:1）。
 *   故实际取值走 resolvePixelScale（最近的整数比 = 1:1 ⇒ 1 世界像素 = 1 源像素）。
 */
export const UNIT_SPRITE_SCALE_DESIRED = 0.8;

/**
 * 精灵缩放（**宪法裁决后的实际取值**）。
 *
 * why 用宪法裁决而不是就地写死一个数：
 *   ① 像素宪法只有一个事实源（core/theme/pixel-constitution.ts）——
 *      渲染层引用它，缩放档位与采样模式同源，不会各说各话；
 *   ② 降级路径是**明写**的（非整数比 → 最近的整数比），不是悄悄改一个魔数。
 */
export const UNIT_SPRITE_SCALE = resolvePixelScale(UNIT_SPRITE_SCALE_DESIRED);

/**
 * 精灵缩放的校验结论（自检用：把「本来想要多少 / 实际用多少」留在代码里可查）。
 */
export const UNIT_SPRITE_SCALE_VERDICT = validatePixelScale(UNIT_SPRITE_SCALE_DESIRED);

/**
 * 精灵带的**缓存张数上限**（perf 硬约束：纹理不许无限增长）。
 * 每张 9 列 × 17 行 × 64px = 576×1088，按 4 字节/像素算约 2.5MB；
 * 上限 12 张 ⇒ 约 30MB —— 有界且够用（同一角色的多个单位共用一张）。
 * 超过上限时淘汰最久未用的一张（该角色的单位回落到占位形体，直到下一次广播重试）。
 */
export const MAX_UNIT_SHEET_TEXTURES = 12;

/**
 * 帧名（Phaser 纹理帧的键）：`方向-列号`，如 '2-3'。
 * @param direction 方向行号（0=上 1=左 2=下 3=右）。
 * @param column 帧列号（LPC 精灵表里的列）。
 */
export function unitFrameName(direction: number, column: number): string {
  return `${direction}-${column}`;
}

/**
 * idle 帧名（Phaser 纹理帧的键）：`i方向-列号`，如 'i2-1'。
 * why 加前缀：idle 帧与走路帧**同在一条精灵带里**（上下两半），
 *   帧名必须能一眼分清是哪一行（`2-1` = 走路第 2 行第 1 列，`i2-1` = idle 第 2 行第 1 列）。
 * @param direction 方向行号（0=上 1=左 2=下 3=右）。
 * @param column 帧列号（LPC 精灵表里的列）。
 */
export function unitIdleFrameName(direction: number, column: number): string {
  return `i${direction}-${column}`;
}

/**
 * 分组帧名（Phaser 纹理帧的键）。
 *
 * why 统一在这里算：五个分组的帧名规则各不相同
 *   （walk 无前缀 / idle 'i' / emote 'e' / hurt 'h' 且**没有方向段** / sit 's'），
 *   注册帧与挑帧两处必须逐字一致 —— 散着写必然对不上。
 *
 * @param group 行分组。
 * @param direction 方向行号（hurt 不分方向 ⇒ 忽略）。
 * @param column 帧列号（LPC 精灵表里的列）。
 */
export function unitGroupFrameName(
  group: UnitFrameGroup,
  direction: number,
  column: number,
): string {
  const spec = UNIT_FRAME_GROUPS.find((item) => item.key === group);
  if (!spec) return unitFrameName(direction, column);
  if (!spec.directional) return `${spec.prefix}${column}`;
  return `${spec.prefix}${direction}-${column}`;
}

/**
 * 一条精灵带（画布）里有多少行帧（纯几何：高度 ÷ 单帧边长）。
 * @param bandHeight 精灵带画布高度（像素）。
 */
export function unitBandRowCount(bandHeight: number): number {
  return Math.floor(bandHeight / UNIT_FRAME_SIZE);
}

/**
 * 这条精灵带里有没有某个分组的行。
 *
 * why 要判：旧烘焙缓存裁出来的带只有 8 行（walk + idle）——
 *   那条带没有 emote / hurt / sit 的帧，渲染层必须回落到 idle 行，
 *   不许切到一张空图（单位看着像"消失了"）。
 *
 * @param bandHeight 精灵带画布高度（像素）。
 * @param group 行分组。
 */
export function unitBandHasGroup(bandHeight: number, group: UnitFrameGroup): boolean {
  const slot = UNIT_BAND_LAYOUT.find((item) => item.group.key === group);
  if (!slot) return false;
  return unitBandRowCount(bandHeight) >= slot.startRow + slot.rows;
}

/**
 * 这条精灵带里有没有 idle 行（行数 ≥ 走路 4 行 + idle 4 行）。
 * @param bandHeight 精灵带画布高度（像素）。
 */
export function unitBandHasIdleRows(bandHeight: number): boolean {
  return unitBandHasGroup(bandHeight, 'idle');
}

/**
 * idle 拍子前进一拍（纯函数：拍子 +1 后对 UNIT_IDLE_ADVANCE_EVERY 取模）。
 * why 取模：拍子只用来判"是不是又该换 idle 姿势了"（归零 = 走满一圈）。
 * @param tick 当前拍子（0..UNIT_IDLE_ADVANCE_EVERY-1）。
 */
export function advanceIdleTick(tick: number): number {
  return (tick + 1) % UNIT_IDLE_ADVANCE_EVERY;
}

/**
 * 单位要不要形象精灵 —— **纯判定**（渲染层据此决定"贴精灵"还是"留占位圆"）。
 *
 * @since v3.8（task_140）**只认角色 id**：角色的长相由形象源按 agent 种类裁决
 *   （品牌预设 / 随机合成，见 world/appearance/character-look.ts）——
 *   world 层不判断"这个角色有没有脸"，只判断"这个单位是不是角色单位（能贴形象）"。
 *   非角色单位（无 characterId）没有形象可言 → 占位形体。
 *
 * @param characterId 单位关联的角色 id（没有 → null）。
 * @returns 纹理 key；null = 该单位走占位形体。
 */
export function resolveUnitSheetKey(
  characterId: string | null | undefined
): string | null {
  if (!characterId) return null;
  return unitSheetTextureKey(characterId);
}
