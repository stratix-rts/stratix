/**
 * 文件职责：**演示场景的纯逻辑** —— ① 从真实世界状态里挑「可回放的终态任务」；
 *   ② 从真实结果信封与会话事件里组装「演示队伍」与「示例任务流」。
 * 输入：WorldState（core 契约，只读）/ DemoTaskReplayData（只读信封 + 会话事件）。
 * 输出：DemoScenarioCandidate / DemoTeamMember / 四段流程文案。
 * 禁止事项：
 *   1. import app / world —— 铁律：hud 只认识 core；
 *   2. 造数据 —— 没有真实终态任务就返回空（不预置假队伍、不编 task id）；
 *   3. 改状态 —— 全部只读。
 *
 * ============ 为什么「演示队伍」来自真实会话事件 ============
 *   DEMO-MODE.md §1「真实即戏剧」+ §5「不做伪造演示数据或假任务剧本」——
 *   队伍不是摆出来的角色表，而是**真正参与了这条真实任务的角色**
 *   （会话事件里的 characterId ∪ 结果信封的 characterId）。
 *   没有真实任务 ⇒ 没有队伍 ⇒ 面板如实说「本实例没有可回放的终态任务」。
 *
 * @since task_1797429806506_3（M0 第一刀：一键演示态 + 零残留退出）。
 */

import type { ProjectInstanceId, TaskStatus, WorldState } from '../../../core/types';

import {
  DEMO_REPLAY_STAGE_LABELS,
  isTerminalDemoStatus,
  type DemoReplayStep,
  type DemoTaskReplayData,
} from './demo-task-replay';

/** 一条可回放的候选（全部字段都来自真实状态）。 */
export interface DemoScenarioCandidate {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly characterId: string;
  readonly instanceId: ProjectInstanceId | null;
  /** 终态时刻（毫秒）—— 排序用「最近完成优先」。 */
  readonly finishedAt: number;
}

/** 演示队伍的一名成员（真实参与了该任务的角色）。 */
export interface DemoTeamMember {
  readonly characterId: string;
  /** 角色显示名（查不到就是 null —— 不编名字）。 */
  readonly name: string | null;
}

/** 终态档位序：completed 最优先（演示给观众看成功路径），再 failed，再 cancelled。 */
const STATUS_RANK: Readonly<Record<string, number>> = Object.freeze({
  completed: 0,
  failed: 1,
  cancelled: 2,
});

/**
 * 从真实世界状态里收集可回放的终态任务。
 * why 只取终态：回放一条还在跑的任务 = 干扰在办任务（DEMO-MODE.md §3「不影响正在运行的任务」）。
 */
export function collectDemoScenarioCandidates(state: WorldState | null): DemoScenarioCandidate[] {
  const tasks = state?.tasks ?? [];
  return tasks
    .filter((task) => isTerminalDemoStatus(task.status))
    .map((task) => ({
      taskId: task.id,
      status: task.status,
      characterId: task.characterId,
      instanceId: task.instanceId ?? null,
      finishedAt: task.endedAt ?? task.startedAt ?? task.createdAt,
    }));
}

/**
 * 挑一条当演示任务：completed > failed > cancelled；同档取**最近终态**的；
 * 再按 task id 字典序兜底（同一时刻的多条 ⇒ 结果稳定，不随数组顺序漂）。
 */
export function pickDemoScenarioCandidate(
  candidates: readonly DemoScenarioCandidate[],
): DemoScenarioCandidate | null {
  let best: DemoScenarioCandidate | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const rank = STATUS_RANK[candidate.status] ?? 99;
    if (best === null) {
      best = candidate;
      bestRank = rank;
      continue;
    }
    if (rank < bestRank) {
      best = candidate;
      bestRank = rank;
      continue;
    }
    if (rank > bestRank) continue;
    if (candidate.finishedAt > best.finishedAt) {
      best = candidate;
      continue;
    }
    if (candidate.finishedAt < best.finishedAt) continue;
    if (candidate.taskId < best.taskId) best = candidate;
  }
  return best;
}

/**
 * 组装演示队伍：真正参与了这条任务的角色（会话事件里的 characterId ∪ 信封里的 characterId）。
 * why 顺序按「首次出现」：接单的人排第一 —— 剧本从接单开始。
 */
export function buildDemoTeam(
  data: DemoTaskReplayData,
  nameOf: (characterId: string) => string | null,
): DemoTeamMember[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (characterId: string | null | undefined): void => {
    if (!characterId) return;
    if (seen.has(characterId)) return;
    seen.add(characterId);
    ordered.push(characterId);
  };
  push(data.result.characterId);
  for (const entry of data.entries) push(entry.characterId);
  return ordered.map((characterId) => ({
    characterId,
    name: nameOf(characterId),
  }));
}

/**
 * 示例任务流文案：按剧本实际出现的阶段去重排序（接单 → 施工 → 验证 → 完工/失败）。
 * why 去重：过程拍可能有 24 拍，但阶段只有四段 —— 观众看到的是「四段剧本」，不是 24 行日志。
 */
export function describeDemoFlow(steps: readonly DemoReplayStep[]): string {
  const labels: string[] = [];
  for (const step of steps) {
    const label = DEMO_REPLAY_STAGE_LABELS[step.stage];
    if (!label || labels.includes(label)) continue;
    labels.push(label);
  }
  return labels.join(' → ');
}

/** 空剧本时的流程文案（结构说明，不是数据）。 */
export const DEMO_FLOW_PLACEHOLDER = '接单 → 施工 → 验证 → 完工 / 失败';

/** 队伍成员的一行文案（名字缺失就只显示 id —— 不编名字）。 */
export function describeDemoTeam(team: readonly DemoTeamMember[]): string {
  if (team.length === 0) return '未载入（不预置假队伍）';
  return team
    .map((member) => (member.name ? `${member.name}（${member.characterId}）` : member.characterId))
    .join('、');
}
