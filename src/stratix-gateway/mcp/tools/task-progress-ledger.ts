/**
 * 文件职责：`task.log` 的**进度台账**（task_1798466215231_11 · S3 T2 组 7 · 设计 §2.3「worker 进度不可见（G9）」）
 *   —— worker 侧的进度行（心跳 + 一句话进度 + 可选 WIP 提交 / 百分比 / 是否卡住）一行一条写进
 *   `<dataDir>/task-progress.jsonl`；`stratix_task log` 从同一份台账读回。
 * 输入：宿主 dataDir + 进度事实行。
 * 输出：读 / 追加 helper。
 * 禁止事项：见 append-only-ledger.ts（只追加 / 500 行滚动 / 写失败如实抛）。
 *
 * 写入方（具名消费者）：worker 自举层的 `stratix progress <text>`（设计 §3 / §4.1）——
 *   worker 永不接触 MCP（§3 铁律），所以写入不经工具面；`service/work-routes.ts` 的
 *   `/api/work/progress` 复用 heartbeat handler 后调 `appendTaskProgress`，`task.log` 从同一份台账读回。
 *
 * @since task_1798466215231_11（S3 T2）。
 */

import { appendLedgerRecord, readLedgerRecords } from './append-only-ledger';

/** 进度台账文件名（`<dataDir>/` 下）。 */
export const TASK_PROGRESS_LEDGER_FILE_NAME = 'task-progress.jsonl';

/** 一条进度备注上限（码点；与 task.checkpoint 的备注同一口径）。 */
export const MAX_TASK_PROGRESS_TEXT_CODE_POINTS = 2_000;

/** 一条 worker 进度（台账行；也是 task.log 读回 `entries[]` 里 kind=progress 的元素形状）。 */
export interface TaskProgressRecord {
  readonly kind: 'task_progress';
  /** 进度 id（`progress_<at>_<seq>`，由写入方定，这里只存）。 */
  readonly progress_id: string;
  readonly task_id: string;
  /** 写入时刻（epoch ms）。 */
  readonly at: number;
  /** 进度原文（≤ MAX_TASK_PROGRESS_TEXT_CODE_POINTS 码点）。 */
  readonly text: string;
  /** 当前 WIP 提交（可选；承接时的基点候选，仍以终态快照为准）。 */
  readonly wip_commit?: string;
  /** 百分比（可选、不校验）。 */
  readonly percent?: number;
  /** 是否卡住（可选；true 等价一次不进 needs_you 的占位提问）。 */
  readonly blocked?: boolean;
}

/** 读某条任务的全部进度行（文件序 = 追加序；缺文件 = 空）。 */
export function readTaskProgress(dataDir: string, taskId: string): Promise<TaskProgressRecord[]> {
  return readLedgerRecords<TaskProgressRecord>(dataDir, TASK_PROGRESS_LEDGER_FILE_NAME, 'task_progress', (record) => record.task_id === taskId);
}

/** 追加一条进度（S4 的 `stratix progress` 走这里；每任务条数由整档 500 行滚动兜底）。 */
export function appendTaskProgress(dataDir: string, record: TaskProgressRecord): Promise<void> {
  return appendLedgerRecord(dataDir, TASK_PROGRESS_LEDGER_FILE_NAME, { ...record });
}
