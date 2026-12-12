import {
  appendMissionCheckpoint,
  type MissionTransition,
} from '@stratix/task-engine';
import type { MissionView } from '../types';

export function noteMissionTaskFailure(
  current: MissionView,
  taskId: string,
  reason: string,
  at: number,
): MissionTransition {
  if (current.phase !== 'running') {
    return { next: current, changed: false, error: 'illegal-transition' };
  }
  const note = `角色任务 ${taskId.trim()} 失败：${reason.trim() || '未提供失败原因'}；编组任务保持 running，可返修重派`;
  return appendMissionCheckpoint(current, note, at);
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
