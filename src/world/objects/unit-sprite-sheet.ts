/**
 * 文件职责：单位形象精灵表的**几何与命名**（纯函数，零 DOM、零 Phaser —— 可直接单测）。
 *   任务：.long-run-agent/tasks/task_029.md。
 * 输入：角色 id / 方向行号 / 帧列号。
 * 输出：纹理 key、帧名、精灵带尺寸、动画参数。
 * 禁止事项：
 *   1. import phaser —— 本文件只算数字与字符串（渲染在 unit-layer.ts）；
 *   2. 自己写一份走路帧序列 —— 帧序的事实源是 world/appearance/constants 的 ANIMATION_CONFIGS；
 *   3. 硬编码 64 / 13 这类几何 —— 同样取自 constants（FRAME_SIZE 等）。
 *
 * ★ 帧序为什么沿用 LPC 的 cycle 表：
 *   LPC 的走路动画是"8 帧但每帧停留时间不同"的固定序列（ANIMATION_CONFIGS.walk.cycle），
 *   照抄它脚步节奏才对；自己另编一套序列会让同一份素材在预览与战场长得不一样。
 */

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

/** 精灵带里用到的列数（cycle 里最大列号 + 1 —— 不用整张表的 13 列，省显存）。 */
export const UNIT_SHEET_COLUMNS = Math.max(...UNIT_WALK_CYCLE) + 1;

/** idle 用到的列数（idle 帧序里最大列号 + 1）。 */
export const UNIT_IDLE_COLUMNS = Math.max(...UNIT_IDLE_CYCLE) + 1;

/** 精灵带单帧边长（LPC 一格 64×64）。 */
export const UNIT_FRAME_SIZE = FRAME_SIZE;

/** 精灵带里走路那几行（上下左右 4 行）。 */
export const UNIT_BAND_WALK_ROWS = 4;

/** 精灵带里 idle 那几行（上下左右 4 行）。 */
export const UNIT_BAND_IDLE_ROWS = 4;

/**
 * 精灵带总行数（走路 4 行 + idle 4 行 = 8 行）。
 * why 8 行：站着干活的人不该迈步 —— 精灵带把走路行与 idle 行一起裁出来，
 *   渲染层按「有没有在移动」选行（见 unit-layer.ts 的 applyFrame）。
 */
export const UNIT_SHEET_ROWS = UNIT_BAND_WALK_ROWS + UNIT_BAND_IDLE_ROWS;

/** 走路动画播放帧率（每秒帧数）。 */
export const UNIT_WALK_FPS = 8;

/**
 * idle 每多少个走路拍才前进一帧。
 * why 8：走路是 8fps（UNIT_WALK_FPS），idle 一拍 = 1 秒 → idle 1fps，
 *   LPC 的 idle 帧序 [0, 0, 1] 一圈 3 秒（不慌不忙，符合"站着待机"）。
 */
export const UNIT_IDLE_ADVANCE_EVERY = 8;

/**
 * 精灵缩放（LPC 单帧 64×64 太大，单位视觉直径约 32px）。
 * why 0.8：64 × 0.8 = 51px 的画框里角色本体约 40px，与占位圆（直径 32px）同一量级。
 */
export const UNIT_SPRITE_SCALE = 0.8;

/**
 * 精灵带的**缓存张数上限**（perf 硬约束：纹理不许无限增长）。
 * 每张 9 列 × 8 行 × 64px = 576×512，按 4 字节/像素算约 1.1MB；上限仍是 24 张 ⇒ 约 27MB —— 有界且够用。
 * 超过上限时淘汰最久未用的一张（该角色的单位回落到占位形体，直到下一次广播重试）。
 */
export const MAX_UNIT_SHEET_TEXTURES = 24;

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
 * 一条精灵带（画布）里有多少行帧（纯几何：高度 ÷ 单帧边长）。
 * @param bandHeight 精灵带画布高度（像素）。
 */
export function unitBandRowCount(bandHeight: number): number {
  return Math.floor(bandHeight / UNIT_FRAME_SIZE);
}

/**
 * 这条精灵带里有没有 idle 行（行数 ≥ 走路 4 行 + idle 4 行）。
 * why 要判：旧烘焙缓存裁出来的带只有 4 行 —— 那条带没有 idle 帧，
 *   渲染层必须逐字沿用今天的行为（推进走路帧），不许切到不存在的帧上。
 * @param bandHeight 精灵带画布高度（像素）。
 */
export function unitBandHasIdleRows(bandHeight: number): boolean {
  return unitBandRowCount(bandHeight) >= UNIT_SHEET_ROWS;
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
