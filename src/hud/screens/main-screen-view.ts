/**
 * 主屏顶栏的纯展示口径；不依赖 DOM，便于独立测试。
 */
import type { MissionView } from '../../core/types';

/**
 * 音量档位（@since v3.6，task_116）：点顶栏音量计 = 循环切到下一档。
 * why 有档位而不是连续调：20×6px 的小条上连续调无从下手，循环档位是能被「点出来」的交互。
 */
export const VOLUME_PRESETS: readonly number[] = [0, 30, 70, 100];

/** 下一档音量：找严格大于当前值的档位；没有则回到静音档。 */
export function nextVolumePreset(current: number): number {
  for (const preset of VOLUME_PRESETS) {
    if (preset > current) return preset;
  }
  return VOLUME_PRESETS[0] ?? 0;
}

/** 音量的文字标签：0 → 「静音」，其余 → 「N%」。 */
export function volumeLabel(volume: number): string {
  return volume <= 0 ? '静音' : `${Math.round(volume)}%`;
}

/** 顶栏当前任务：最近创建且未终结的一条；没有在跑任务时显示明确空态。 */
export function currentTaskLine(missions: readonly MissionView[]): string {
  const TERMINAL: readonly MissionView['phase'][] = ['done', 'cancelled'];
  let active: MissionView | null = null;
  for (const mission of missions) {
    if (TERMINAL.includes(mission.phase)) continue;
    if (!active || mission.createdAt >= active.createdAt) active = mission;
  }
  return active ? active.title : '暂无进行中的任务';
}
