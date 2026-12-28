/**
 * 文件职责：`goal.link` 的**绑定留痕台账**（task_1798466215231_11 · S3 T2 组 6 · 设计 §2.2「close+link（Q9 联动闭环）」）
 *   —— 任务上的 goal 与编组任务的显式绑定，一行一条写进 `<dataDir>/goal-links.jsonl`；
 *   `stratix_goal get` 从同一份台账读回 `linked_mission_ids[]` / `linked_missions[]`。
 * 输入：宿主 dataDir + 绑定事实行。
 * 输出：读 / 追加 helper。
 * 禁止事项：见 append-only-ledger.ts（只追加 / 500 行滚动 / 写失败如实抛）。
 *
 * why 台账：goal 挂在任务上（core 的 `task.goal`，GoalService 以任务为键），MissionView 没有 goal 引用字段、
 *   WorldState 契约在 packages/contracts（本单合同外）⇒ 绑定事实落编排面台账（落盘、重启后仍读得到），
 *   不给 core 开字段。一个任务一份 goal、一份 goal 可绑多条编组（设计 §4.3）⇒ 同一 (taskId, missionId)
 *   只记一行（幂等），不同 missionId 各记一行。
 *
 * @since task_1798466215231_11（S3 T2）。
 */

import { appendLedgerRecord, readLedgerRecords } from './append-only-ledger';

/** 绑定台账文件名（`<dataDir>/` 下）。 */
export const GOAL_LINKS_LEDGER_FILE_NAME = 'goal-links.jsonl';

/** 一条绑定事实（台账行；也是 goal.get 读回的元素形状，去掉 kind 后原样投影）。 */
export interface GoalLinkRecord {
  readonly kind: 'goal_link';
  /** 挂着 goal 的任务号。 */
  readonly task_id: string;
  /** 被绑定的编组任务 id。 */
  readonly mission_id: string;
  /** 绑定时刻（epoch ms）。 */
  readonly at: number;
  /** 发起方（driver 身份）。 */
  readonly by: string;
}

/** 读某条任务（的 goal）绑定的全部编组（文件序 = 绑定序）。 */
export function readGoalLinksOfTask(dataDir: string, taskId: string): Promise<GoalLinkRecord[]> {
  return readLedgerRecords<GoalLinkRecord>(dataDir, GOAL_LINKS_LEDGER_FILE_NAME, 'goal_link', (record) => record.task_id === taskId);
}

/** 读绑定了某个 goal 任务的全部记录（按任务号；同一 (task, mission) 多行时取最早一行）。 */
export function readGoalLinksOfMission(dataDir: string, missionId: string): Promise<GoalLinkRecord[]> {
  return readLedgerRecords<GoalLinkRecord>(dataDir, GOAL_LINKS_LEDGER_FILE_NAME, 'goal_link', (record) => record.mission_id === missionId);
}

/** 追加一条绑定事实。 */
export function appendGoalLink(dataDir: string, record: GoalLinkRecord): Promise<void> {
  return appendLedgerRecord(dataDir, GOAL_LINKS_LEDGER_FILE_NAME, { ...record });
}
