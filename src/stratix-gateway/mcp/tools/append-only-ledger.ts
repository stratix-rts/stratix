/**
 * 文件职责：S3 T2（task_1798466215231_11 · docs/design/mcp-surface-final-spec.md §6 必含清单组 4–7）的
 *   **append-only jsonl 台账底座** —— 本批三份编排面留痕台账（重试承接 / worker 进度 / goal↔编组绑定）
 *   共用同一套读写纪律；口径与 S3 T1 的 task-checkpoint-ledger / task-reopen-ledger 逐字同款。
 * 输入：宿主 dataDir + 台账文件名 + 事实行（都带 `kind` 与至少一个实体键）。
 * 输出：`readLedgerRecords`（按 kind 过滤、按文件序 = 追加序）/ `appendLedgerRecord`（整档滚动 + tmp+rename）。
 * 禁止事项：
 *   1. 改写历史 —— 只追加、整档滚动重写（tmp + rename 原子落盘）；旧行被 500 行上限挤出是唯一的「消失」方式；
 *   2. 无限增长 —— 单份台账 ≤ LEDGER_MAX_LINES（与 ORCHESTRATION_AUDIT_MAX_LINES 同一口径的值）；
 *   3. 静默吞写失败 —— 落盘失败如实抛（调用方转 internal_error），绝不「动作照做、账没记」；
 *   4. 拿空账本盖坏数据 —— 读到坏行（非 JSON 对象）抛错，不返回「空」。
 *
 * why 不复用 T1 的两份台账文件：它们各自把「行形状 + 文件名 + 读回投影」写死在一起（读回即投影），
 *   本批三份台账行形状各异、投影各异，只有读写纪律相同 ⇒ 把纪律抽成这一个底座，行形状留在各自文件。
 *
 * @since task_1798466215231_11（S3 T2）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 台账滚动上限（与 orchestration.ts 的 ORCHESTRATION_AUDIT_MAX_LINES 同一口径的值；跨文件 import 会把 orchestration 的私有面拖进公共依赖，这里抄常量值并注明来源）。 */
export const LEDGER_MAX_LINES = 500;

type JsonRecord = Record<string, unknown>;

/** 读整份台账（全部行；缺文件 = 空；坏行抛错）。 */
async function readLedgerLines(dataDir: string, fileName: string): Promise<JsonRecord[]> {
  let existing = '';
  try {
    existing = await fs.readFile(path.join(dataDir, fileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
  const lines: JsonRecord[] = [];
  for (const line of existing.split('\n')) {
    if (line.trim().length === 0) continue;
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fileName} 里有一行不是 JSON 对象`);
    }
    lines.push(parsed as JsonRecord);
  }
  return lines;
}

/**
 * 读台账里某一类事实行（按 `kind` 过滤；再按 `match` 过滤实体键），保持文件序（= 追加序）。
 * 坏行抛错 —— 不拿空账本盖坏数据。
 */
export async function readLedgerRecords<T extends { readonly kind: string }>(
  dataDir: string,
  fileName: string,
  kind: T['kind'],
  match: (record: T) => boolean = () => true,
): Promise<T[]> {
  const lines = await readLedgerLines(dataDir, fileName);
  return lines
    .filter((line): line is JsonRecord & T => line['kind'] === kind)
    .filter((line) => match(line as T));
}

/** 追加一行（先读后写整档滚动 —— 与 orchestration 的升级台账同一条纪律）。 */
export async function appendLedgerRecord(
  dataDir: string,
  fileName: string,
  record: JsonRecord,
): Promise<void> {
  const target = path.join(dataDir, fileName);
  const lines = await readLedgerLines(dataDir, fileName);
  const kept = [...lines, record].slice(-LEDGER_MAX_LINES);
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${kept.map((line) => JSON.stringify(line)).join('\n')}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  });
  await fs.rename(temporary, target);
}
