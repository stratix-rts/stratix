/**
 * 文件职责：**六个任务相位的单位表现规格**。
 *
 * 六个相位只翻译为角色侧 LPC 行与头顶叠加件。依据
 * OWNER-REVIEW-2026-12-14.md §二十三的 D1 裁决，建筑是设施静态表现，
 * 不在这张表里承接任务状态。
 *
 * 禁止事项：
 *   1. import phaser —— 纯数据（node 单测直接引）；
 *   2. 判定相位真相 —— 相位真相在 core（WorldState.tasks），本表只把相位翻译成单位表现；
 *   3. import hud / app / vue —— world 只认识 core。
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

export const TASK_PHASE_KEYS: readonly TaskPhaseKey[] = Object.freeze([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);

/** 角色侧的 LPC 动画行（= 精灵带里的行分组）。 */
export type PhaseLpcRow = 'idle' | 'emote' | 'hurt' | 'sit';

/** 角色侧叠加件；画法由渲染层兑现。 */
export type PhaseOverlayKind = 'none' | 'pending' | 'question' | 'cancelled';

/** 一个相位的单位表现规格。 */
export interface PhaseSpec {
  readonly key: TaskPhaseKey;
  readonly label: string;
  readonly lpcRow: PhaseLpcRow;
  readonly overlay: PhaseOverlayKind;
}

/** 六相位的单位表现规格表（唯一事实源）。 */
export const PHASE_SPECS: Readonly<Record<TaskPhaseKey, PhaseSpec>> = Object.freeze({
  queued: Object.freeze({ key: 'queued', label: '排队中', lpcRow: 'idle', overlay: 'pending' }),
  running: Object.freeze({ key: 'running', label: '推进中', lpcRow: 'idle', overlay: 'none' }),
  awaiting_approval: Object.freeze({
    key: 'awaiting_approval',
    label: '待裁决',
    lpcRow: 'emote',
    overlay: 'question',
  }),
  completed: Object.freeze({ key: 'completed', label: '已完成', lpcRow: 'idle', overlay: 'none' }),
  failed: Object.freeze({ key: 'failed', label: '失败', lpcRow: 'hurt', overlay: 'none' }),
  cancelled: Object.freeze({
    key: 'cancelled',
    label: '已取消',
    lpcRow: 'sit',
    overlay: 'cancelled',
  }),
});

/** core 的任务状态 → 相位 key。 */
export function phaseKeyForTaskStatus(status: TaskStatus): TaskPhaseKey {
  switch (status) {
    case 'queued':
    case 'running':
    case 'awaiting_approval':
    case 'completed':
    case 'failed':
    case 'cancelled':
      return status;
    default:
      return 'queued';
  }
}

/** 取某个相位的单位表现规格（纯查表）。 */
export function phaseSpec(key: TaskPhaseKey): PhaseSpec {
  return PHASE_SPECS[key];
}
