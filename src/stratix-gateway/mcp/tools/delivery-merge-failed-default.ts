/**
 * 文件职责：**failed 留交付的正门默认档小件**（@since task_1797989670548_3；task_1797998950996_21
 *   重建 —— 上轮 worker 跑全量 jest 见环境性红基线，用 git stash 对照时把本文件误移进 /tmp
 *   跨调用不持久，文件丢失；本文件按 orchestration.ts 调用点 + 守卫测试断言原样重建）——
 *   把直调默认档的回执来源键、台账终态附加键、快照未成形的可读拒收文案、并回成功的
 *   checkpoint 自动留痕集中一处，orchestration 主流程不膨胀。
 *
 * @since task_1797998950996_21
 */

import type { McpHost } from '../types';

/** 直调默认档并回回执的来源键：回执 `source`（与显式裁决 `failed_merged` 区分开）。 */
export const DELIVERED_FROM_FAILED_SOURCE = 'delivered-from-failed';

/** 台账行的终态附加键名：台账行带 `deliveredFromFailed: true`（「不再永远挂 failed」的可机读标记）。 */
export const LEDGER_DELIVERED_FROM_FAILED_KEY = 'deliveredFromFailed';

/** checkpoint 留痕检查点数上限：留痕是记账动作，失控重试不放大。 */
const MAX_FAILED_MERGE_CHECKPOINTS_PER_CALL = 1;

/**
 * checkpoint 自动留痕并回 commit（SPEC ②）：查任务归属编组，查到 ⇒ 经 manager
 *   `checkpointMission` 留痕；查不到归属 ⇒ **静默跳过（零放大）**；`mergeCommit` 为 null
 *   （already_merged / dirty_tree）⇒ 不留痕 —— 留痕只记「真的并上了」的事实。
 *
 * 留痕走 `host.dispatchCommand({ type: 'mission.checkpoint' })` —— 与
 *   `stratix_mission_checkpoint` 同一条命令通路，core 相位机在 runtime 转译后再跑一遍。
 *   note 行首**不用** `交付血统检查：` / `血统重评自动关单`（防撞既有血统检查点行首标记，
 *   不然既有重评路会把这条检查点误认成「卡在血统上」的血统检查点 —— 读侧判据见
 *   core/mission/lineage.ts 的 `isMissionLineageCheckpointNote`）。
 */
export function noteFailedMergeCheckpoint(host: McpHost, taskId: string, mergeCommit: string | null): void {
  // already_merged / dirty_tree（status ≠ merged）⇒ 不留痕、如实跳过。
  if (mergeCommit === null) return;
  const tasks = host.getWorldState().tasks;
  if (!tasks || tasks.length === 0) return;
  // 单条模式只看被点名的（零放大）；镜像里查不到归属（有界快照挤掉了旧任务）⇒ 静默跳过。
  const hits = tasks.filter((task) => task.id === taskId);
  if (hits.length === 0) return;
  if (hits.length > MAX_FAILED_MERGE_CHECKPOINTS_PER_CALL) return;
  const missionId = hits[0].missionId ?? null;
  if (!missionId) return;
  host.dispatchCommand({
    type: 'mission.checkpoint',
    missionId,
    note: `delivered-from-failed 直调默认档并回：任务=${taskId} 并回提交=${mergeCommit}；` +
      '交付已并回基线，任务保持 failed（failed_is_truth），等人工复核关单',
  });
}

/**
 * 快照未成形的拒收文案：failed 任务**没留下交付快照**（无 headCommit / head == base /
 *   指称不可用）⇒ 压根没有交付可谈（不是「判不了」—— 判不了的是血统，压根没交付是另一回事）。
 * 必须同时写明「没留下交付快照」与「没有可并回的交付」两段（守卫测试②逐段断言）。
 */
export function quoteUnformedDeliveryRejection(taskId: string): string {
  return `任务 ${taskId} 这次失败没留下交付快照 —— 没有可并回的交付`;
}

/**
 * 同路径 hint：指路既有出口 —— 废弃用 stratix_task_discard_delivery；
 *   编组回 pending 重派用 stratix_mission_withdraw（仅确认态；其它相位走既有相位出口）。
 */
export function quoteUnformedDeliveryHint(): string {
  return '这次失败没留下交付快照，压根没有交付可谈 —— 宣告作废走 stratix_task_discard_delivery；' +
    '编组在确认态可用 stratix_mission_withdraw 回 pending 重派';
}
