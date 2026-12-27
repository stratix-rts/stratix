/**
 * 文件职责：**人设倾向排序**（app 层接线）—— 把 @stratix-rts/task-engine 的倾向判据接到认领候选上：
 *   角色人设 / 标签 → 任务类型标签（开发 / 测试 / 创意 / 设计 / 音视频 / 调研）的**倾向排序**。
 * 输入：认领者的 worker id + 当前世界态（角色名册）、候选任务列表。
 * 输出：重排后的候选列表（**只改次序，不删任何一条**）。
 * 禁止事项：
 *   1. 把倾向当硬门槛 —— 倾向只改次序；工程型照样能领创意单（排在后面）；
 *   2. 自己造判据 —— 判据只有一份，在 @stratix-rts/task-engine 的 persona-affinity.ts；
 *   3. 猜人设 —— 拿不到角色人设就零倾向（候选次序不变），不替角色编人设；
 *   4. 改优先级语义 —— 优先级仍是第一排序键，倾向只在**同优先级内**改次序。
 *
 * 术语按 docs/UBIQUITOUS-LANGUAGE.md；治理依据 docs/MISSION-GOVERNANCE.md（认领 = 悬赏制 + 人设倾向）。
 *
 * @since task_1797240350850_1（任务悬赏认领：原子锁 + 人设倾向 + 自造任务受控通道）
 */

import {
  DEFAULT_MISSION_PRIORITY,
  EMPTY_AFFINITY_PROFILE,
  rankByPersonaAffinity,
  type AffinityProfile,
  type PersonaAffinable,
} from '@stratix-rts/task-engine';

/** 优先级的排序位（小的在前）：P0 > P1 > P2 > P3。 */
export const MISSION_PRIORITY_RANK: Readonly<Record<string, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

/** 缺省优先级（缺省即 P2，与 task-engine 的 DEFAULT_MISSION_PRIORITY 同源）。 */
const DEFAULT_PRIORITY_RANK = MISSION_PRIORITY_RANK[DEFAULT_MISSION_PRIORITY] ?? 2;

/** 优先级 → 排序位（认不出来的按缺省优先级算 —— 不猜高优先级）。 */
export function missionPriorityRank(priority: string | null | undefined): number {
  if (!priority) return DEFAULT_PRIORITY_RANK;
  const rank = MISSION_PRIORITY_RANK[priority];
  return rank === undefined ? DEFAULT_PRIORITY_RANK : rank;
}

/** 名册里认领者可能的形状（只取用得到的字段 —— 认不出人设就零倾向）。 */
export interface AffinityCharacterLike {
  readonly id: string;
  readonly name?: string | null;
  /** 人设提示词（CharacterView.persona）。 */
  readonly persona?: string | null;
  /** 外部会话 id（worker 以会话身份自报时可能拿它对上角色）。 */
  readonly externalSessionId?: string | null;
}

/**
 * 认领者的人设画像。
 *
 * 口径：worker id 能对上名册里的角色（id / 名字 / 外部会话 id 三种认法）⇒ 取该角色的人设文本；
 * 对不上 ⇒ 空画像（零倾向）。**不猜人设、不按任务类型反推角色**。
 */
export function resolveWorkerAffinityProfile(
  characters: readonly AffinityCharacterLike[] | null | undefined,
  workerId: string,
): AffinityProfile {
  const roster = characters ?? [];
  const matched =
    roster.find((character) => character.id === workerId) ??
    roster.find((character) => character.name === workerId) ??
    roster.find((character) => character.externalSessionId === workerId);
  if (!matched) return EMPTY_AFFINITY_PROFILE;
  return { personaText: matched.persona ?? '', tags: [] };
}

/** 候选的形状（CharacterTask 满足它：labels.kind 是字符串，requires / excludes 是字符串数组）。 */
export interface AffinityCandidateLike extends PersonaAffinable {
  readonly priority?: string | null;
}

/**
 * 按人设倾向重排候选：**只改次序，不排除任何一条**。
 *
 * 排序键：优先级（第一键，不变）→ 倾向分（高者在前）→ 创建时刻 → id。
 * 画像为空（拿不到人设）⇒ 倾向分全为 0 ⇒ 次序与给定次序一致（逐字不变）。
 */
export function rankPullCandidatesByAffinity<T extends AffinityCandidateLike>(
  candidates: readonly T[],
  profile: AffinityProfile,
): T[] {
  return rankByPersonaAffinity(candidates, profile, {
    primaryRankOf: (candidate) => missionPriorityRank(candidate.priority),
  });
}
