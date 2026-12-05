/**
 * 主屏顶栏的纯展示口径；不依赖 DOM，便于独立测试。
 */
import type { CharacterTask } from '../../core/types';
import { ONGOING_TASK_STATUSES } from '../panels/task-board-catalog';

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

/**
 * 顶栏当前任务：角色任务投影（WorldState.tasks）里「进行中」的那一条。
 *
 * @since task_236：口径与任务看板「进行中」列同源 —— 只认 running / awaiting_approval；
 *   queued 属「待完成」，completed / failed / cancelled 是终态，顶栏一律不显示。
 *   任务真源是 core 的角色任务投影 CharacterTask；MissionView 是战场编组（另一领域），
 *   回答不了"哪条角色任务正在执行"，所以这里不再读 missions。
 */
export function currentTaskLine(tasks: readonly CharacterTask[] | undefined): string {
  const ongoing = (tasks ?? []).filter((task) => ONGOING_TASK_STATUSES.includes(task.status));
  const chosen = pickOngoing(ongoing);
  if (!chosen) return '暂无进行中的任务';
  // 标题取任务原文（prompt），不编摘要；prompt 为空时退回任务 id，不虚构。
  const prompt = chosen.prompt.trim();
  return prompt || chosen.id;
}

/** 多条进行中时的确定性选择：startedAt 最近者优先，再比 createdAt，最后按 id 字典序升序。 */
function pickOngoing(tasks: readonly CharacterTask[]): CharacterTask | null {
  let best: CharacterTask | null = null;
  for (const task of tasks) {
    if (best === null || isMoreRecent(task, best)) best = task;
  }
  return best;
}

/** startedAt 缺省视为最旧（尚未启动的在办任务不该压过已启动的）。 */
function startedAtOf(task: CharacterTask): number {
  return task.startedAt ?? -1;
}

function isMoreRecent(candidate: CharacterTask, current: CharacterTask): boolean {
  const candidateStarted = startedAtOf(candidate);
  const currentStarted = startedAtOf(current);
  if (candidateStarted !== currentStarted) return candidateStarted > currentStarted;
  if (candidate.createdAt !== current.createdAt) return candidate.createdAt > current.createdAt;
  return candidate.id < current.id;
}
