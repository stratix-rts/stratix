/**
 * 主屏顶栏的纯展示口径；不依赖 DOM，便于独立测试。
 */
import type { CharacterTask } from '../../core/types';
import { ONGOING_TASK_STATUSES } from '../panels/task-board-catalog';

/**
 * **world-sync 视图存活性**（@since task_237）—— 客户端侧「现在能不能信这块画布」的四态。
 *
 * why 是四态而不是「连上 / 没连」二值（task_127 的同款教训：二值模型会把互相矛盾的
 *   画面说成一个答案）：本单的事故正是**二值模型伪装出来的假空世界** ——
 *   「尚未收到可信快照」被当成「战场确实是空的」⇒ 画布空、角色没、小地图空，
 *   而界面还端着「战场待命中」的脸。
 *
 *   connecting —— **尚未收到任何可信快照**（正在连 / 等首帧）：没有真相，别装成空世界；
 *   live      —— 已收到快照且连接可信：画布上看到的就是真相（空就是真空）；
 *   stale     —— 收到过快照但当前连接不可信（断线重连中）：画面是**最后一份**快照，
 *                不是此刻的真相；
 *   unavailable —— service 明确报错（状态面未附着 / 协议不兼容）：那是**故障**，不是「等一等」。
 *
 * 词表与契约放在 HUD 这一层（与 gateway-link-port.ts 同一纪律：契约与文案一处，
 *   app 层只实现、不另写一份）—— app/services/remote-store 按类型引用本 union。
 */
export type WorldSyncStatus = 'connecting' | 'live' | 'stale' | 'unavailable';

/** 存活性文案（横幅与状态行共用同一份 —— 不各写一套）。 */
export interface WorldSyncStatusText {
  /** 短标签（横幅上的那一句）。 */
  readonly label: string;
  /** 说明句：说清「现在能不能信这块画布」。 */
  readonly detail: string;
}

/** 四态词表（唯一事实源）。 */
export const WORLD_SYNC_STATUS_TEXT: Readonly<Record<WorldSyncStatus, WorldSyncStatusText>> = {
  connecting: {
    label: '正在连接战场服务',
    detail: '还没收到第一份战场快照 —— 画布暂时不代表真实状态',
  },
  live: {
    label: '战场服务已连接',
    detail: '画布显示的是实时战场',
  },
  stale: {
    label: '战场连接已断开',
    detail: '正在重连 —— 画布暂时是最后一份快照',
  },
  unavailable: {
    label: '战场服务不可用',
    detail: '服务没有提供战场状态（状态面未附着或协议不兼容）',
  },
};

/** 取某一态的文案（未知态按最保守的「不可用」说 —— 绝不假装正常）。 */
export function worldSyncStatusText(status: WorldSyncStatus): WorldSyncStatusText {
  return WORLD_SYNC_STATUS_TEXT[status] ?? WORLD_SYNC_STATUS_TEXT.unavailable;
}

/**
 * world-sync 视图存活性端口（@since task_237）—— **契约在 HUD 一处，app 层实现**，
 * 与 gateway-link-port.ts 同一纪律（各写各的判定 ⇒ 迟早给出两个矛盾的答案）。
 *
 * why 需要它：客户端必须能把「**尚未收到可信快照**」与「**真实空快照**」分开说 ——
 *   前者是故障（画布空不代表战场空），后者是事实（画布空就是战场空）。
 *   不区分就会出现 task_237 的事故观感：刷新后画布空、角色没、小地图空，
 *   而界面还端着「战场待命中」的脸 —— 用户完全看不出这是坏了。
 */
export interface WorldSyncStatusPort {
  /** 当前存活性四态（同步读 —— 首帧渲染要用）。 */
  readonly status: WorldSyncStatus;
  /** 订阅存活性变化（注册后立刻推一次当前值）；返回退订闭包。 */
  subscribe(handler: (status: WorldSyncStatus) => void): () => void;
}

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
