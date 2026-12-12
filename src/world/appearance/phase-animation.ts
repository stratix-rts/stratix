/**
 * 文件职责：**六个任务相位的表现规格**（@since mission_1796651148231_6，task_214 线 §4.2）——
 *   一张纯数据表：**相位 →（角色侧 LPC 行 / 角色侧叠加件 / 建筑侧三态 / 窗光 / 冒烟与否）**。
 *
 * ============ 为什么要有这张表 ============
 *   六个相位（core 的 TaskStatus 六个取值）此前只落了三个：
 *   running / completed / failed 有相位板与动画基态，
 *   queued / awaiting_approval / cancelled 一律塌成「没有相位」（= 静息）——
 *   于是「等裁决」与「被取消」在画面上完全看不出来。
 *   这张表是**唯一**的相位→表现映射：角色侧（unit-layer）与建筑侧（building-layer）
 *   都从这里取，绝不各写一份 switch（两份 switch 必漂）。
 *
 * ============ 口径 ============
 *   - **LPC 动画行**：素材里天然有的动作优先（LPC 的 idle / emote / hurt / sit）。
 *     没有天然动作的相位（排队 / 完成 / 取消）用**叠加件**补（工具挂件的画法，
 *     同 objects/sprite-fx-layer.ts 的叠加件风格）。
 *   - **建筑三态**：地基 / 施工 / 完工（见 objects/task-building.ts 的 BuildingState）——
 *     相位先落到三态，再由三态决定画法；**待批**与**取消**另有各自的记号，
 *     否则「推进中」与「等裁决」、「失败」与「取消」在画面上分不开。
 *   - **冒烟**：只有**失败**冒烟（停工工地冒烟 = 出了问题）；
 *     **取消**不冒烟（不做了 ≠ 出问题）—— 这是本单修掉的真实歧义。
 *
 * 禁止事项：
 *   1. import phaser —— 纯数据（node 单测直接引）；
 *   2. 判定相位真相 —— 相位真相在 core（WorldState.tasks），本表只把相位翻译成表现；
 *   3. import hud / app / vue —— 铁律：world 只认识 core。
 *
 * @since mission_1796651148231_6。
 */

import type { TaskStatus } from '../../core/types';

/** 六个任务相位（= core 的 TaskStatus 六个取值，词表冻结）。 */
export type TaskPhaseKey =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** 六相位词表（顺序 = 任务生命周期的自然顺序）。 */
export const TASK_PHASE_KEYS: readonly TaskPhaseKey[] = Object.freeze([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);

/**
 * 角色侧的 LPC 动画行（= 精灵带里的行分组，见 objects/unit-sprite-sheet.ts）。
 *
 * why 只有这四行：素材里真正带得动的相位动作就这四个 ——
 *   idle（站着干活 / 排队等着）、emote（等裁决时开口问）、hurt（搞砸了挨一下）、
 *   sit（被取消 ⇒ 坐下不干了）。其余相位靠叠加件补。
 */
export type PhaseLpcRow = 'idle' | 'emote' | 'hurt' | 'sit';

/**
 * 角色侧叠加件（工具挂件的语义 kind —— 画法由渲染层兑现，本表只定「挂什么」）。
 *
 * - 'none'      = 不挂（相位靠姿态 / 庆祝演出表达）
 * - 'pending'   = 排队等活（琥珀色待办牌）
 * - 'question'  = 等裁决（琥珀色问号）
 * - 'cancelled' = 被取消（灰色斜杠）
 */
export type PhaseOverlayKind = 'none' | 'pending' | 'question' | 'cancelled';

/** 建筑侧三态（与 objects/task-building.ts 的 BuildingState 同名同义）。 */
export type PhaseBuildingState = 'foundation' | 'building' | 'done';

/** 一个相位的完整表现规格。 */
export interface PhaseSpec {
  /** 相位 key。 */
  readonly key: TaskPhaseKey;
  /** 中文标签（dev 验收页与报告用）。 */
  readonly label: string;
  /** 角色侧 LPC 动画行。 */
  readonly lpcRow: PhaseLpcRow;
  /** 角色侧叠加件。 */
  readonly overlay: PhaseOverlayKind;
  /** 建筑侧三态。 */
  readonly building: PhaseBuildingState;
  /** 建筑侧是否冒失败烟（只有失败冒）。 */
  readonly smoke: boolean;
  /**
   * 建筑侧记号（画在工地上的可辨记号）。
   * - 'none'      = 不画记号
   * - 'cross'     = 十字叉（失败：出了问题）
   * - 'slash'     = 斜杠（取消：不做了）
   * - 'pending'   = 待批牌（等裁决：工程暂停）
   */
  readonly buildingMark: 'none' | 'cross' | 'slash' | 'pending';
}

/**
 * 六相位的表现规格表（**唯一事实源**）。
 *
 * why queued 落在「地基 + 暗窗」：还没动工 —— 建筑上什么也看不出来，
 *   角色上挂一块「待办」牌等人来干。
 * why cancelled 不冒烟且画斜杠（不是叉）：叉读作「出了事」，
 *   斜杠读作「不做了」—— 两种结局在画面上必须分得开（此前两者都是叉 + 烟）。
 */
export const PHASE_SPECS: Readonly<Record<TaskPhaseKey, PhaseSpec>> = Object.freeze({
  queued: Object.freeze({
    key: 'queued',
    label: '排队中',
    lpcRow: 'idle',
    overlay: 'pending',
    building: 'foundation',
    smoke: false,
    buildingMark: 'none',
  }),
  running: Object.freeze({
    key: 'running',
    label: '推进中',
    lpcRow: 'idle',
    overlay: 'none',
    building: 'building',
    smoke: false,
    buildingMark: 'none',
  }),
  awaiting_approval: Object.freeze({
    key: 'awaiting_approval',
    label: '待裁决',
    lpcRow: 'emote',
    overlay: 'question',
    building: 'building',
    smoke: false,
    buildingMark: 'pending',
  }),
  completed: Object.freeze({
    key: 'completed',
    label: '已完成',
    lpcRow: 'idle',
    overlay: 'none',
    building: 'done',
    smoke: false,
    buildingMark: 'none',
  }),
  failed: Object.freeze({
    key: 'failed',
    label: '失败',
    lpcRow: 'hurt',
    overlay: 'none',
    building: 'foundation',
    smoke: true,
    buildingMark: 'cross',
  }),
  cancelled: Object.freeze({
    key: 'cancelled',
    label: '已取消',
    lpcRow: 'sit',
    overlay: 'cancelled',
    building: 'foundation',
    smoke: false,
    buildingMark: 'slash',
  }),
});

/**
 * core 的任务状态 → 相位 key。
 *
 * why 单独一个函数（而不是各处直接用 status 当相位）：
 *   词表要对齐 —— core 的 TaskStatus 是契约冻结的六值，
 *   表现层的相位也是六值，两边**一一对应且同名**（免得每次都要翻译表）。
 *
 * @param status core 的任务状态。
 */
export function phaseKeyForTaskStatus(status: TaskStatus): TaskPhaseKey {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'awaiting_approval':
      return 'awaiting_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'queued';
  }
}

/**
 * 取某个相位的表现规格（纯查表）。
 * @param key 相位 key。
 */
export function phaseSpec(key: TaskPhaseKey): PhaseSpec {
  return PHASE_SPECS[key];
}
