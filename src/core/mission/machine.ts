import {
  appendMissionCheckpoint,
  evaluateParentMissionCompletion as evaluateParentMissionCompletionFromPackage,
  isTerminalPhase,
  type MissionTransition,
  type ParentMissionCompletionDecision,
} from '@stratix-rts/task-engine';

import type { MissionView } from '../types';

import {
  getMissionSettlementLedger,
  readSettlementRecordSafe,
  type MissionSettlementLedgerPort,
} from './settlement';

/**
 * 子任务「已结算」判据（唯一出处：`@stratix-rts/task-engine` 的 isTerminalPhase）。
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
 * @since task_1797194520324_7 已结算口径统一：子任务「已结算」= 进终态（done / cancelled），
 *   判据只有一份 —— `@stratix-rts/task-engine` 的 `isTerminalPhase`（与 §2.57 双轨合成前提同一份）。
 *   cancelled 是合法终态（叫停 ≠ 还在办）：此前「只剩 cancelled 挡父门」会让双轨父任务在
 *   `stratix_dualtrack_synthesize` 已成功合成之后**永远卡在 running**（无法落 awaiting_review 收尾）。
 *
 * @since task_1797631872009_1 **挤出子任务读持久收尾台账**：名册每副本只留 MAX_MISSIONS=100 条，
 *   超限丢最早收尾的终态条（dropSettledMissions）——被挤出的子任务在 missions 里彻底消失，
 *   「缺失仍挡门」铁律会把父任务**永远**卡在关单门上（实证 mission_1796617743715_1）。
 *   对 missions 里找不到的 child 补一步证据：**持久收尾台账**上有它的收尾记录
 *   （done / cancelled + 收尾时刻）⇒ 计入已结算；台账也没有（或没接台账）⇒ **仍拒绝并点名**。
 *   missing 还是不当 done —— 只是「挤出去」不再等于「没出生」：有收尾台账就是收了尾。
 *   台账读口经第三参注入（单测 / 嵌入显式给），缺省问模块级登记处（服务侧注册，见 settlement.ts）；
 *   两处都没有 / 读口抛错 ⇒ 一律按「没有台账」处理（fail closed：照常挡门，绝不放行）。
 *
 * @since task_1797652285353_5 **收敛语义下沉回包函数，core 降级为台账兜底层**：cancelled
 *   视为已结算、`supersededBy` 回挂按替代单链收敛 —— 这两份规则现在只活在
 *   `@stratix-rts/task-engine` 的 {@link evaluateParentMissionCompletion} 里（本函数第一步
 *   就吃它），core 不再维护第二份相位口径（旧注释承诺的「不会有第三份口径」重新成立）。
 *   本函数只剩两件事：
 *   1. **挤出兜底**（不变）：包函数点名挡门的 missing child，逐个问持久收尾台账 ——
 *      有收尾记录 = 已结算，台账缺席 / 无记录 / 读口抛错 ⇒ 仍挡门（missing 不当 done）；
 *   2. **结算吸收**（本单新增）：包函数已结算但非 done 的 cancelled 子单
 *      （`cancelledChildIds`）不进入拒绝理由；台账兜底后若只剩它们 ⇒ 放行并把表带回
 *      读回面（`aggregation.cancelled_child_ids` 审计可见）。
 *
 * 消费方：`src/core/mission/manager.ts` 的关单守门（completeMission）；
 * `src/stratix-gateway/mcp/tools/mission.ts` 的 aggregation 读回 —— 读回与关单**同源**
 * （都吃本函数），杜绝「读回说挡门、关单却放行」的机器死角。
 */
export function evaluateParentMissionCompletionWithSettlementRuling(
  parent: MissionView,
  missions: readonly MissionView[],
  settlementLedger?: MissionSettlementLedgerPort | null
): ParentMissionCompletionDecision {
  const decision = evaluateParentMissionCompletionFromPackage(parent, missions);
  if (decision.allowed) return decision;
  // cancelled 子单已按新语义结算（包函数不挡它们），无需台账兜底；台账只服务 missing。
  if (decision.incompleteChildIds.length === 0) {
    return { ...decision, allowed: true, reason: 'ok', incompleteChildIds: [] };
  }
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
    return {
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      // cancelled 已按新语义结算：结算分账原样带回读回面（aggregation.cancelled_child_ids）。
      cancelledChildIds: decision.cancelledChildIds,
    };
  }
  return {
    allowed: false,
    reason: 'children-incomplete',
    incompleteChildIds: unsettled,
    cancelledChildIds: decision.cancelledChildIds,
  };
}

export {
  appendMissionCheckpoint,
  applyMissionAction,
  canRemoveMission,
  collectNewlyUnlocked,
  createMission,
  dropSettledMissions,
  // @since task_1797652285353_5：包函数收敛语义已统一（cancelled 结算 + supersededBy 回挂，
  // cancelledChildIds 显式分账），原样转发；manager 的关单守门与 gateway 读回吃上面的
  // 台账兜底版（同源，读回与放行不再分岔）。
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
  // @since mission_1797729295653_32：运营死因改道的判据与留痕文案（原样转发，判据仍只有一份）。
  DEFERRAL_BLOCKING_TASK_STATUSES,
  MISSION_DEFERRED_AUDIT_EVENT,
  OPERATIONAL_FAILURE_CODES,
  applyMissionDeferral,
  isOperationalFailureCode,
  missionDeferNote,
  missionDeferralDecision,
  missionKeptRunningNote,
  // @since task_1797796910300_1：确认撤回的判据单源（manager 只喂挂载计数，不另写相位规则）。
  missionWithdrawDecision,
  // @since task_1798373071742_3：撤回的**落点**单源（判据 + 落点合成一份，core 侧派生留痕吃同一份）。
  missionWithdrawLanding,
  // @since mission_1798134155778_25：进待复核的凭据判据单源 + 凭据留痕文案
  //   （manager 只喂事实，不另写口径）。
  missionSettleDecision,
  missionSettleEvidenceNote,
  // @since task_1797829722931_18：收割收尾的判据单源（manager 只喂并回计数，不另写相位规则）。
  missionHarvestDecision,
} from '@stratix-rts/task-engine';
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
  // @since mission_1797729295653_32：运营死因改道的裁决类型。
  MissionDeferralDecisionInput,
  MissionDeferralOutcome,
  MissionDeferralResult,
  MissionDeferralResultOutcome,
  // @since task_1798373071742_3：撤回的落点相位类型（判据 + 落点单源）。
  MissionWithdrawLanding,
} from '@stratix-rts/task-engine';
