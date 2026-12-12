/**
 * 文件职责：**单位精灵的「这一拍播哪一帧」**（纯逻辑，零 Phaser —— 可直接单测）。
 *   任务：mission_1796651148231_6（像素宪法与相位补全 §4.2）。
 *
 * ============ 为什么要把它从 unit-layer 里抽出来 ============
 *   两条硬要求撞在一起：
 *     ① 「站着不迈步」（原地踏步修复）—— 静止单位播 idle 行，只有位移才播走路帧；
 *     ② 「六相位各有可辨的 LPC 表现」—— 相位决定播哪一行（idle / emote / hurt / sit）。
 *   这两条都在 unit-layer 的 advanceFrames 里（Phaser 私有方法），**没法单测**。
 *   故把「挑哪一组 + 帧序走到哪一步」抽成纯函数（这里），
 *   unit-layer 只负责把结果写进显示对象（setFrame）。
 *
 * ============ 口径 ============
 *   - **位移优先**：正在移动 ⇒ 走路行（相位让位）—— 走着的人不该播坐着的手势。
 *   - **离线 ⇒ 坐**：离线单位播 sit 行（LPC 的坐姿）且**不推进**（静止灰显）。
 *   - **相位 ⇒ 行**：其余情况按相位规格表（appearance/phase-animation.ts）挑行；
 *     素材里没有那一行（旧缓存带 / 素材缺该动画）⇒ 回落到 idle 行。
 *   - **节拍**：走路 8fps 每拍一帧；idle 1fps（每 8 拍换一次姿势）；
 *     emote 每拍一帧（循环）；hurt 每拍一帧但**放完停在最后一帧**；sit 不推进。
 *
 * 禁止事项：
 *   1. import phaser —— 纯函数（node 单测直接引）；
 *   2. 在这里读时钟 —— 拍子由调用方推进（本模块只管「推进一拍后是什么」）；
 *   3. 自己抄一份帧序 —— 帧序取自 unit-sprite-sheet.ts（唯一事实源）。
 */

import type { TaskPhaseKey } from '../appearance/phase-animation';
import { phaseSpec } from '../appearance/phase-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';

import {
  UNIT_BAND_LAYOUT,
  UNIT_FRAME_GROUPS,
  UNIT_IDLE_ADVANCE_EVERY,
  unitGroupFrameName,
  type UnitFrameGroup,
} from './unit-sprite-sheet';

/** 每单位的帧序进度（**可变的运行态**，但本模块只做纯变换：进 → 出）。 */
export interface UnitFrameState {
  /** 每组当前停在帧序的哪一步。 */
  readonly index: Record<UnitFrameGroup, number>;
  /** idle 拍子（0..UNIT_IDLE_ADVANCE_EVERY-1）：走满一圈才换一次 idle 姿势。 */
  readonly idleTick: number;
  /** hurt 是否已放完（放完就停在最后一帧 —— 受击动作不循环）。 */
  readonly hurtDone: boolean;
}

/** 初始帧序进度（新建单位 / 换角色时用）。 */
export function initialUnitFrameState(): UnitFrameState {
  return {
    index: {
      walk: 0,
      idle: 0,
      emote: 0,
      hurt: 0,
      sit: 0,
    },
    idleTick: 0,
    hurtDone: false,
  };
}

/** 某分组在精灵带里的帧序（列号序列）。 */
function cycleOf(group: UnitFrameGroup): readonly number[] {
  const spec = UNIT_FRAME_GROUPS.find((item) => item.key === group);
  return spec ? spec.cycle : [];
}

/**
 * 这一拍该播哪一组（**纯判定**）。
 *
 * @param input.phase 当前任务相位（'none' = 无相位信息）。
 * @param input.online 是否在线（离线 ⇒ 坐姿）。
 * @param input.moving 是否正在位移（位移 ⇒ 走路帧，相位让位）。
 * @param input.available 精灵带里**真的有帧**的分组（旧缓存带只有 walk + idle）。
 */
export function frameGroupFor(input: {
  readonly phase: UnitTaskPhase;
  readonly online: boolean;
  readonly moving: boolean;
  readonly available: readonly UnitFrameGroup[];
}): UnitFrameGroup {
  // 位移优先：走着的人播走路帧（站着的手势让位）。
  if (input.moving) return 'walk';
  // 离线 ⇒ 坐（sit 行是 LPC 的「不动了」；离线单位另外灰显）。
  if (!input.online) return hasGroup(input.available, 'sit') ? 'sit' : 'idle';
  const row = phaseRowFor(input.phase);
  if (row !== null && hasGroup(input.available, row)) return row;
  return hasGroup(input.available, 'idle') ? 'idle' : 'walk';
}

/** 相位 → 该相位的 LPC 行（'none' 没有专属行 ⇒ null = 用 idle）。 */
export function phaseRowFor(phase: UnitTaskPhase): UnitFrameGroup | null {
  if (phase === 'none') return null;
  const key = phase as TaskPhaseKey;
  return phaseSpec(key).lpcRow;
}

/** 分组在不在可用集合里。 */
function hasGroup(available: readonly UnitFrameGroup[], group: UnitFrameGroup): boolean {
  return available.includes(group);
}

/**
 * 推进一拍（**纯函数**：进一份状态，出新状态）。
 *
 * @param state 当前帧序进度。
 * @param group 这一拍播的分组（由 frameGroupFor 决定）。
 */
export function advanceUnitFrames(state: UnitFrameState, group: UnitFrameGroup): UnitFrameState {
  const cycle = cycleOf(group);
  if (cycle.length === 0) return state;

  switch (group) {
    case 'walk': {
      // 走路：每拍一帧，循环；顺手把 idle 拍子归零（动起来就不再攒 idle 姿势）。
      return {
        index: { ...state.index, walk: (state.index.walk + 1) % cycle.length },
        idleTick: 0,
        hurtDone: state.hurtDone,
      };
    }
    case 'idle': {
      // idle：1fps（每 8 拍换一次姿势），圈走满才换。
      const tick = (state.idleTick + 1) % UNIT_IDLE_ADVANCE_EVERY;
      const index = tick === 0 ? (state.index.idle + 1) % cycle.length : state.index.idle;
      return { index: { ...state.index, idle: index }, idleTick: tick, hurtDone: state.hurtDone };
    }
    case 'emote': {
      // emote：每拍一帧，循环（LPC 的 emote 帧序本身就是「每个姿势停 5 拍」）。
      return {
        index: { ...state.index, emote: (state.index.emote + 1) % cycle.length },
        idleTick: state.idleTick,
        hurtDone: state.hurtDone,
      };
    }
    case 'hurt': {
      // hurt：每拍一帧，**放完停在最后一帧**（受击不该循环重播）。
      if (state.hurtDone) return state;
      const next = state.index.hurt + 1;
      const done = next >= cycle.length;
      return {
        index: { ...state.index, hurt: done ? cycle.length - 1 : next },
        idleTick: state.idleTick,
        hurtDone: done,
      };
    }
    case 'sit':
    default: {
      // sit：静态（一个姿势），不推进。
      return state;
    }
  }
}

/**
 * 这一帧的帧名（纯函数：状态 + 分组 + 方向 → Phaser 纹理帧名）。
 *
 * @param state 帧序进度。
 * @param group 分组。
 * @param direction 方向行号（hurt 不分方向 ⇒ 忽略）。
 */
export function unitFrameNameFor(
  state: UnitFrameState,
  group: UnitFrameGroup,
  direction: number,
): string {
  const cycle = cycleOf(group);
  if (cycle.length === 0) return unitGroupFrameName(group, direction, 0);
  const step = state.index[group] ?? 0;
  const column = cycle[Math.min(step, cycle.length - 1)] ?? 0;
  return unitGroupFrameName(group, direction, column);
}

/**
 * 这个分组在精灵带里的落位（行偏移 / 列数）—— 渲染层注册帧时用。
 * @param group 分组。
 */
export function bandSlotFor(group: UnitFrameGroup): {
  readonly startRow: number;
  readonly rows: number;
  readonly columns: number;
} | null {
  const slot = UNIT_BAND_LAYOUT.find((item) => item.group.key === group);
  if (!slot) return null;
  return { startRow: slot.startRow, rows: slot.rows, columns: slot.columns };
}
