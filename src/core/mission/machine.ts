import {
  appendMissionCheckpoint,
  evaluateParentMissionCompletion as evaluateParentMissionCompletionFromPackage,
  isTerminalPhase,
  type MissionTransition,
  type ParentMissionCompletionDecision,
} from '@stratix/task-engine';

import type { MissionView } from '../types';

import {
  getMissionSettlementLedger,
  readSettlementRecordSafe,
  type MissionSettlementLedgerPort,
} from './settlement';

/**
 * 子任务「已结算」判据（唯一出处：`@stratix/task-engine` 的 isTerminalPhase）。
 *
 * why 经 machine.ts 转一手而不是各处直接 import：聚合验收门要认「已结算」，双轨合成前提
 * 也要认「已结算」（dualtrack.ts 的终态判定）—— 两处必须吃**同一份**口径，这里就是那份口径。
 */
const isSettledPhase = (phase: MissionView['phase'] | undefined): boolean =>
  phase !== undefined && isTerminalPhase(phase);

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

/**
 * 父任务聚合验收门（core 的统一口径）。
 *
 * @since task_1797194520324_7 **已结算口径统一**：子任务「已结算」= 进终态（done / **cancelled**），
 *   判据只有一份 —— `@stratix/task-engine` 的 `isTerminalPhase`（与 §2.57 双轨合成前提同一份）。
 *   cancelled 是合法终态（叫停 ≠ 还在办）：此前「只剩 cancelled 挡父门」会让双轨父任务在
 *   `stratix_dualtrack_synthesize` 已成功合成之后**永远卡在 running**（无法落 awaiting_review 收尾）。
 *
 * **为什么是裁决层不是换函数**（规则没有第二份）：
 *   - 门函数本体在 `@stratix/task-engine`（packages/ 不在本单允许清单）—— 只能包，不能改；
 *   - `aggregation` 审计读回（`stratix_mission_status`）要**如实**列出全部未 done 的子任务
 *     （含 cancelled）：调用方要看见「是谁挡的」才能去复核 / 返修 —— 证据列表口径不动；
 *   - 所以这里：包函数先跑（拿到它的完整证据列表）→ 在 core 侧做「已结算裁决」——
 *     列表里只剩已结算（终态）子任务时放行；**审计记录声明但 missions 里缺失的 child 仍挡门**
 *     （不"看不见就放行"，v1.14 起的既有铁律不变）。
 *
 * 消费方：`src/core/mission/manager.ts` 的关单守门（completeMission）；
 * 证据口径（不过裁决层）的消费方：`src/stratix-gateway/mcp/tools/mission.ts` 的 aggregation 读回 ——
 * gateway 读回与 core 关单吃的都是本文件的导出，读回与放行**同源**（不会有第三份口径）。
 *
 * @since task_1797631872009_1 **挤出子任务读持久收尾台账**：名册每副本只留 MAX_MISSIONS=100 条，
 *   超限丢最早收尾的终态条（dropSettledMissions）——被挤出的子任务在 missions 里彻底消失，
 *   上面的「缺失仍挡门」铁律会把父任务**永远**卡在关单门上（实证 mission_1796617743715_1）。
 *   现在对 missions 里找不到的 child 补一步证据：**持久收尾台账**上有它的收尾记录
 *   （done / cancelled + 收尾时刻）⇒ 计入已结算；台账也没有（或没接台账）⇒ **仍拒绝并点名**。
 *   missing 还是不当 done —— 只是「挤出去」不再等于「没出生」：有收尾台账就是收了尾。
 *   台账读口经第三参注入（单测 / 嵌入显式给），缺省问模块级登记处（服务侧注册，见 settlement.ts）；
 *   两处都没有 / 读口抛错 ⇒ 一律按「没有台账」处理（fail closed：照常挡门，绝不放行）。
 */
export function evaluateParentMissionCompletionWithSettlementRuling(
  parent: MissionView,
  missions: readonly MissionView[],
  settlementLedger?: MissionSettlementLedgerPort | null
): ParentMissionCompletionDecision {
  const decision = evaluateParentMissionCompletionFromPackage(parent, missions);
  if (decision.allowed) return decision;
  const ledger = settlementLedger ?? getMissionSettlementLedger();
  const unsettled = decision.incompleteChildIds.filter((childId) => {
    if (isSettledPhase(missions.find((mission) => mission.id === childId)?.phase)) return false;
    // 名册里找不到（被挤出）⇒ 问持久收尾台账：有收尾记录 = 已结算。
    // 台账缺席 / 台账上没有 / 读口抛错 ⇒ 保持挡门（missing 不当 done）。
    if (missions.some((mission) => mission.id === childId)) return true;
    if (!ledger) return true;
    return readSettlementRecordSafe(ledger.read, childId) === null;
  });
  if (unsettled.length === 0) {
    return { allowed: true, reason: 'ok', incompleteChildIds: [] };
  }
  return { allowed: false, reason: 'children-incomplete', incompleteChildIds: unsettled };
}

export {
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  collectNewlyUnlocked,
  createMission,
  dropSettledMissions,
  // 注意：这里保持**原样包函数**（证据口径 —— aggregation 读回要如实列出全部未 done 的
  // 子任务，含 cancelled）；manager 的关单守门吃上面那份已结算裁决版。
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
