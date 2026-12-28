/**
 * 文件职责：`task.reopen` 的**落盘台账**（task_1798458602204_9 · S3 T1 组 3）—— 任务原位复活
 *   （failed / cancelled → queued）那一刻，把**上一轮终态记录**与复活事实（谁 / 何时 / 为什么）
 *   一行一条写进 `<dataDir>/task-reopens.jsonl`（append-only，500 行滚动）；`task.get` 在任务
 *   **不在世界态**时（服务重启后的大厅态 / 已被清出的终态）从这份台账读回 `reopen_history`。
 * 输入：宿主 dataDir + 一条重开事实（与 task-engine 的 `TaskReopenRecord` 同构：fromStatus /
 *   endedAt / output / reopenedAt / reason / by，外加 task_id）。
 * 输出：读 / 追加 helper。
 * 禁止事项：
 *   1. 改写历史 —— 只追加、整档滚动重写（tmp + rename 原子落盘，与 task-checkpoint-ledger /
 *      orchestration.ts 的台账同款纪律）；
 *   2. 无限增长 —— 单份台账 ≤ 500 行（ORCHESTRATION_AUDIT_MAX_LINES 同一口径的值）；
 *   3. 静默吞写失败 —— 落盘失败如实抛（调用方转 internal_error 并说明世界态已变），绝不
 *      「任务复活了、账没记」还不吭声。
 *
 * why 要这份台账（上一轮只把记录链放在 CharacterTask.reopenHistory 里）：记录链只活在**世界态**里，
 *   而任务落库快照（task-service 的 TaskPersistRecord）没有 reopen 字段 —— 服务重启后世界态是
 *   大厅态（任务不进内存态），「原终态记录」就此读不到。设计 §9.1 把「服务侧真相全在盘、无
 *   内存-only 状态」列为「真相唯一」铁律的自然推论 ⇒ 复活这条**受控迁移边**的记录必须在盘上。
 *   台账是世界态记录链的**持久投影**，不是第二个真相源：任务在世界态里时 `task.get` 仍以
 *   CharacterTask.reopenHistory 为准（同一批事实、同一形状），只在库行腿回落到台账。
 *
 * @since task_1798458602204_9（S3 T1）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 台账滚动上限（与 task-checkpoint-ledger / orchestration.ts 的审计台账同一口径的值）。 */
export const TASK_REOPEN_LEDGER_MAX_LINES = 500;

/** 重开台账文件名（`<dataDir>/` 下）。 */
export const TASK_REOPEN_LEDGER_FILE_NAME = 'task-reopens.jsonl';

/**
 * 一条重开事实（台账行；也是 `task.get` 库行腿读回 `reopen_history[]` 的元素形状 ——
 * 键名与 task-engine 的 `TaskReopenRecord` 逐字同构，外加定位用的 `task_id` 与 `kind`）。
 */
export interface TaskReopenLedgerRecord {
  readonly kind: 'task_reopen';
  readonly task_id: string;
  /** 复活前的相位（只有 failed / cancelled 可复活）。 */
  readonly fromStatus: string;
  /** 复活前的收尾时刻（endedAt；无 = null）。 */
  readonly endedAt: number | null;
  /** 复活前的收尾文本（output 摘要，≤ MAX_TASK_SUMMARY_LEN 码点）。 */
  readonly output: string;
  /** 复活时刻（毫秒时间戳）。 */
  readonly reopenedAt: number;
  /** 重开理由。 */
  readonly reason: string;
  /** 重开方标识（活跃 driver）。 */
  readonly by: string;
}

type JsonRecord = Record<string, unknown>;

function isReopenRecord(value: unknown): value is TaskReopenLedgerRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as JsonRecord;
  return record['kind'] === 'task_reopen' && typeof record['task_id'] === 'string';
}

/**
 * 读台账里某条任务的全部重开事实（按记录时刻升序；缺文件 = 空；坏行抛错 —— 不拿空账本盖坏数据）。
 * 别的任务的行与无法识别的行跳过（台账是全体任务共用一份滚动文件）。
 */
export async function readTaskReopenRecords(dataDir: string, taskId: string): Promise<TaskReopenLedgerRecord[]> {
  let existing = '';
  try {
    existing = await fs.readFile(path.join(dataDir, TASK_REOPEN_LEDGER_FILE_NAME), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  const rows: TaskReopenLedgerRecord[] = [];
  for (const line of existing.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${TASK_REOPEN_LEDGER_FILE_NAME} 里有一行不是 JSON 对象`);
    }
    const record = parsed as JsonRecord;
    if (isReopenRecord(record) && record.task_id === taskId) rows.push(record);
  }
  // 台账只追加 ⇒ 文件序即时间序；仍按 reopenedAt 稳定排一次（同一毫秒多条时保持书写序）。
  return rows.sort((left, right) => left.reopenedAt - right.reopenedAt);
}

/** 追加一条重开事实（先读后写整档滚动 —— 与检查点台账同一条纪律）。 */
export async function appendTaskReopenRecord(dataDir: string, record: TaskReopenLedgerRecord): Promise<void> {
  const target = path.join(dataDir, TASK_REOPEN_LEDGER_FILE_NAME);
  const lines: JsonRecord[] = [];
  try {
    const existing = await fs.readFile(target, 'utf8');
    for (const line of existing.split('\n')) {
      if (line.trim().length === 0) continue;
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${TASK_REOPEN_LEDGER_FILE_NAME} 里有一行不是 JSON 对象`);
      }
      lines.push(parsed as JsonRecord);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const kept = [...lines, record as unknown as JsonRecord].slice(-TASK_REOPEN_LEDGER_MAX_LINES);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${kept.map((line) => JSON.stringify(line)).join('\n')}\n`, { encoding: 'utf8', flag: 'wx' });
  await fs.rename(temporary, target);
}
