import { filterInstanceScope, scopeOf } from '../project/entity-scope';
import {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  MISSION_PRIORITIES,
  type MissionView,
  type ProjectInstanceId,
} from '../types';

import { resolveMissionDependencies, type MissionDependencyStatus } from './machine';

export interface MissionBlockage {
  readonly mission: MissionView;
  readonly dependencies: readonly MissionDependencyStatus[];
}

export interface MissionQueue {
  readonly instanceId: ProjectInstanceId;
  readonly inProgress: number;
  readonly limit: number;
  readonly ready: readonly MissionView[];
  readonly blocked: readonly MissionBlockage[];
}

export function missionPriorityOf(mission: MissionView) {
  return mission.priority ?? DEFAULT_MISSION_PRIORITY;
}

export function compareMissionReadiness(a: MissionView, b: MissionView): number {
  const priority = MISSION_PRIORITIES.indexOf(missionPriorityOf(a))
    - MISSION_PRIORITIES.indexOf(missionPriorityOf(b));
  if (priority !== 0) return priority;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 只读投影；依赖是否满足完全沿用既有 mission 判定。 */
export function buildMissionQueue(
  missions: readonly MissionView[],
  instanceId?: ProjectInstanceId | null,
  limit = DEFAULT_MISSION_WIP_LIMIT,
): MissionQueue {
  const scoped = filterInstanceScope(missions, scopeOf(instanceId));
  const inProgress = scoped.filter((mission) =>
    mission.phase === 'confirmed' || mission.phase === 'running').length;
  const ready: MissionView[] = [];
  const blocked: MissionBlockage[] = [];
  for (const mission of scoped) {
    if (mission.phase !== 'pending') continue;
    const dependencies = resolveMissionDependencies(mission, scoped)
      .filter((dependency) => !dependency.satisfied);
    if (dependencies.length > 0) blocked.push({ mission, dependencies });
    else ready.push(mission);
  }
  ready.sort(compareMissionReadiness);
  blocked.sort((a, b) => compareMissionReadiness(a.mission, b.mission));
  return {
    instanceId: scopeOf(instanceId),
    inProgress,
    limit,
    ready: inProgress >= limit ? [] : ready,
    blocked,
  };
}
