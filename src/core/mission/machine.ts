import {
  appendMissionCheckpoint,
  type MissionTransition,
} from '@stratix/task-engine';

import type { MissionView } from '../types';

/** WorldState.missions 全量广播的体积硬约束：失败检查点 note 最多 300 个 Unicode 码点。 */
export const MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS = 300;

export function noteMissionTaskFailure(
  current: MissionView,
  taskId: string,
  reason: string,
  at: number,
): MissionTransition {
  if (current.phase !== 'running') {
    return { next: current, changed: false, error: 'illegal-transition' };
  }
  const summary = reason.trim().split(/\r\n?|\n/, 1)[0] || '未提供失败原因';
  const note = `角色任务 ${taskId.trim()} 失败：${summary}；编组任务保持 running，可返修重派`;
  const codePoints = Array.from(note);
  const boundedNote = codePoints.length <= MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS
    ? note
    : `${codePoints.slice(0, MAX_MISSION_FAILURE_CHECKPOINT_NOTE_CODE_POINTS - 1).join('')}…`;
  return appendMissionCheckpoint(current, boundedNote, at);
}

export {
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  collectNewlyUnlocked,
  createMission,
  dropSettledMissions,
  evaluateParentMissionCompletion,
  findMissingDependencies,
  isActivePhase,
  isDependencyStatusSatisfied,
  isMissionUnlocked,
  isTerminalPhase,
  materializeMissionDecomposition,
  normalizeBrief,
  normalizeDependsOn,
  renameMission,
  resolveMissionDependencies,
  shortMissionId,
  validateMissionDecomposition,
} from '@stratix/task-engine';
export type {
  MissionAction,
  MissionDependencyStatus,
  MissionErrorCode,
  MissionTransition,
  MissionDecompositionChild,
  MissionDecompositionChildRecord,
  MissionDecompositionIssue,
  MissionDecompositionIssueCode,
  MissionDecompositionMaterialization,
  MissionDecompositionPlan,
  MissionDecompositionRecord,
  MissionDecompositionSpec,
  MissionDecompositionValidation,
  ParentMissionCompletionDecision,
} from '@stratix/task-engine';
