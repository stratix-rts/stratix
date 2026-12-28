/**
 * 文件职责：`task.checkpoint` 的**落盘台账**（task_1798458602204_9 · S3 T1 组 3）—— 编排者在任务上
 *   记下的进度检查点，一行一条写进 `<dataDir>/task-checkpoints.jsonl`（append-only，500 行滚动）；
 *   `task.get` 从同一份台账读回 `checkpoints`。
 * 输入：宿主 dataDir + 检查点事实行（任务号 / 备注 / 记录人 / 当时相位）。
 * 输出：读 / 追加 helper。
 * 禁止事项：
 *   1. 改写历史 —— 只追加、整档滚动重写（tmp + rename 原子落盘，与 orchestration.ts 的台账同款纪律）；
 *   2. 无限增长 —— 单份台账 ≤ 500 行（ORCHESTRATION_AUDIT_MAX_LINES 同一口径的值；跨文件 import 会把
 *      orchestration 的私有面拖进公共依赖，这里抄常量值并注明来源）；
 *   3. 静默吞写失败 —— 落盘失败如实抛（调用方转 internal_error），绝不「动作照做、账没记」。
 *
 * why 台账而不是任务契约字段：检查点是编排面的留痕（谁在何时记了什么），不是 core 的相位事实 ——
 *   core 的 CharacterTask 不为它开字段；台账读回时按任务号过滤，任务全文（task.get）一并带出。
 *
 * @since task_1798458602204_9（S3 T1）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 台账滚动上限（与 orchestration.ts 的 ORCHESTRATION_AUDIT_MAX_LINES 同一口径的值）。 */
export const TASK_CHECKPOINT_LEDGER_MAX_LINES = 500;

/** 检查点台账文件名（`<dataDir>/` 下）。 */
export const TASK_CHECKPOINT_LEDGER_FILE_NAME = 'task-checkpoints.jsonl';

/** 单条检查点备注上限（码点）。 */
export const MAX_TASK_CHECKPOINT_NOTE_CODE_POINTS = 2_000;

/** 一条检查点（台账行；也是 task.get 读回 `checkpoints[]` 的元素形状）。 */
export interface TaskCheckpointRecord {
  readonly kind: 'task_checkpoint';
  /** 检查点 id（`checkpoint_<at>_<seq>` 形态由调用方定，这里只存）。 */
  readonly checkpoint_id: string;
  readonly task_id: string;
  /** 记录时刻（epoch ms）。 */
  readonly at: number;
  /** 备注原文（≤ MAX_TASK_CHECKPOINT_NOTE_CODE_POINTS 码点）。 */
  readonly note: string;
  /** 记录人（driver 身份）。 */
  readonly by: string;
  /** 记录那一刻的任务相位（读回时可对照「这条检查点是在哪个相位记的」）。 */
  readonly task_status: string;
}

type JsonRecord = Record<string, unknown>;

/** 读台账里某条任务的全部检查点（按记录时刻升序；缺文件 = 空；坏行抛错 —— 不拿空账本盖坏数据）。 */
export async function readTaskCheckpoints(dataDir: string, taskId: string): Promise<TaskCheckpointRecord[]> {
  let existing = '';
  try {
    existing = await fs.readFile(path.join(dataDir, TASK_CHECKPOINT_LEDGER_FILE_NAME), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  const rows: TaskCheckpointRecord[] = [];
  for (const line of existing.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${TASK_CHECKPOINT_LEDGER_FILE_NAME} 里有一行不是 JSON 对象`);
    }
    const record = parsed as JsonRecord;
    if (record['kind'] === 'task_checkpoint' && record['task_id'] === taskId) {
      rows.push(record as unknown as TaskCheckpointRecord);
    }
  }
  return rows;
}

/** 追加一条检查点（先读后写整档滚动 —— 与 orchestration 的升级台账同一条纪律）。 */
export async function appendTaskCheckpoint(dataDir: string, record: TaskCheckpointRecord): Promise<void> {
  const target = path.join(dataDir, TASK_CHECKPOINT_LEDGER_FILE_NAME);
  let lines: JsonRecord[] = [];
  try {
    const existing = await fs.readFile(target, 'utf8');
    lines = existing.split('\n').filter((item) => item.trim().length > 0).map((line) => JSON.parse(line) as JsonRecord);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const kept = [...lines, record as unknown as JsonRecord].slice(-TASK_CHECKPOINT_LEDGER_MAX_LINES);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${kept.map((line) => JSON.stringify(line)).join('\n')}\n`, { encoding: 'utf8', flag: 'wx' });
  await fs.rename(temporary, target);
}
