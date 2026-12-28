/**
 * 文件职责：`task.retry` 的**承接留痕台账**（task_1798466215231_11 · S3 T2 组 7）—— 一次重试承接
 *   （旧任务号 → 新任务号、带没带 WIP、追加了什么要求、谁在何时发起）一行一条写进
 *   `<dataDir>/task-retries.jsonl`；`task.get` / `task.log` 从同一份台账读回 `retry_of` / `retried_as`。
 * 输入：宿主 dataDir + 承接事实行。
 * 输出：读 / 追加 helper。
 * 禁止事项：见 append-only-ledger.ts（只追加 / 500 行滚动 / 写失败如实抛）。
 *
 * why 台账而不是任务契约字段：core 的 CharacterTask 没有 retry 链字段（`supersededBy` 是只读的遗留键，
 *   core 从不写它），重试承接是编排面的血缘留痕 —— 与 T1 的重开台账同一纪律（落盘、重启后仍读得到）。
 *
 * @since task_1798466215231_11（S3 T2）。
 */

import { appendLedgerRecord, readLedgerRecords } from './append-only-ledger';

/** 重试承接台账文件名（`<dataDir>/` 下）。 */
export const TASK_RETRY_LEDGER_FILE_NAME = 'task-retries.jsonl';

/** 一条重试承接事实（台账行；也是 task.get / task.log 读回的元素形状）。 */
export interface TaskRetryRecord {
  readonly kind: 'task_retry';
  /** 旧任务号（被承接的那一条）。 */
  readonly from_task_id: string;
  /** 新任务号（承接 WIP 续做的那一条）。 */
  readonly task_id: string;
  /** 承接那一刻旧任务的相位（failed / cancelled）。 */
  readonly from_status: string;
  /** 带没带 WIP（carryWip=true ⇒ 新任务基点 = 旧任务登记处的 WIP 快照提交）。 */
  readonly carry_wip: boolean;
  /** 追加要求原文（没给 = 空串）。 */
  readonly extra_brief: string;
  /** 发起方（driver 身份）。 */
  readonly by: string;
  /** 承接时刻（epoch ms）。 */
  readonly at: number;
}

/** 读某条任务作为**旧单**被承接的记录（文件序 = 追加序）。 */
export function readTaskRetriesFrom(dataDir: string, fromTaskId: string): Promise<TaskRetryRecord[]> {
  return readLedgerRecords<TaskRetryRecord>(dataDir, TASK_RETRY_LEDGER_FILE_NAME, 'task_retry', (record) => record.from_task_id === fromTaskId);
}

/** 读某条任务作为**新单**的承接记录（通常 0 或 1 条）。 */
export function readTaskRetriesTo(dataDir: string, taskId: string): Promise<TaskRetryRecord[]> {
  return readLedgerRecords<TaskRetryRecord>(dataDir, TASK_RETRY_LEDGER_FILE_NAME, 'task_retry', (record) => record.task_id === taskId);
}

/** 追加一条重试承接事实。 */
export function appendTaskRetry(dataDir: string, record: TaskRetryRecord): Promise<void> {
  return appendLedgerRecord(dataDir, TASK_RETRY_LEDGER_FILE_NAME, { ...record });
}
