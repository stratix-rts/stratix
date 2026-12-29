/**
 * 文件职责：**合并台账（delivery-merges-audit.jsonl）的只读读口**（@since mission_1797805713196_13）——
 *   stratix_delivery_merge 每并回一笔就在 `<dataDir>/delivery-merges-audit.jsonl` 追加一行
 *   （写侧见 ./orchestration.ts 的 appendAuditLine / recordMergeAudit：append-only、500 行滚动）。
 *   读侧把「outcome=merged / already_merged 且 mergeCommit 非空」的行翻成 taskId → mergeCommit
 *   的台账：stratix_unmerged_deliveries 判「未并回」时拿它当**第二类第一等排除事实**
 *   （第一类是 discard 账本）—— cherry-pick 并回的交付信封 head 永远不在基线血统上
 *   （git merge-base --is-ancestor 恒判「未并回」），但台账记下了真正的并回提交；
 *   台账 mergeCommit 自己经同一探针判「在当前基线血统上」⇒ 这份交付其实已落基线，不进清单。
 *
 * 纪律（与 readDeliveryDiscards 同款 fail-open）：
 *   - 缺文件 = missing（没并过账 = 不排除谁）；读不动 = degraded（空集降级，照旧按分支实况报
 *     —— 判不了 ≠ 判没了）；
 *   - 坏行（不是 JSON 对象 / 字段不对 / outcome 是 failed / dirty_tree / mergeCommit 空）跳过不认，
 *     条数在 ignoredLines 如实带出；**整档没有一行有效** ⇒ degraded（个别行坏是跳着走，
 *     整档坏是账本坏了，要人来看 —— 不拿一本空账冒充「没并过」）；
 *   - 台账是滚动的（500 行）⇒ **有记录才认**：掉了行的旧交付照旧按血统判，不假装记得。
 */

import { promises as fs } from 'fs';
import path from 'path';

import { toMissionReviewOverrideReceipt, type MissionReviewOverrideReceipt } from '../../../core/mission/merge-receipts';

import { DELIVERY_MERGES_AUDIT_FILE_NAME } from './orchestration';

/** 台账里对「已并回」判定有效的一条（taskId → 最近一笔有效并回账）。 */
export interface DeliveryMergeLedgerEntry {
  readonly taskId: string;
  /** 这笔并回账的记账时刻（同任务多行取 at 最新的一条 —— 台账只往前走）。 */
  readonly at: number;
  /** 真正落到基线上的并回提交（stratix_delivery_merge 记下的 mergeCommit）。 */
  readonly mergeCommit: string;
  readonly outcome: 'merged' | 'already_merged';
  /**
   * **假红裁决收编**的留痕（@since task_1798573317412_3）：写侧 orchestration.ts 的
   * `reviewOverrideLedgerKeys` 在 review_override 真的开了门时给台账行多写的附加键。
   * 读侧原样暴露给 core 的收编证据桶（reevaluation.ts 的 decideAdoptionEvidence）；
   * **形状不合格的半截留痕按「没有这个键」处理**（账行本身仍是有效并回账，不被一个坏附加键掀翻）。
   */
  readonly reviewOverride?: MissionReviewOverrideReceipt;
}

/** 台账读口三态：ok = 读到了；missing = 还没有账本（没并过账）；degraded = 读不动 / 整档坏。 */
export type DeliveryMergeLedgerState = 'ok' | 'missing' | 'degraded';

/** 合并台账的一次只读视图。 */
export interface DeliveryMergeLedgerView {
  readonly state: DeliveryMergeLedgerState;
  readonly records: ReadonlyMap<string, DeliveryMergeLedgerEntry>;
  /** 跳过的坏行数（不是 JSON 对象 / 字段不对 / outcome 或 mergeCommit 不合格的行）。 */
  readonly ignoredLines: number;
}

/** 合并台账的绝对路径（dataDir 归宿主管，本模块只拼路径）。 */
export function deliveryMergesAuditPath(dataDir: string): string {
  return path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
}

/** 一行审计 → 有效台账条目；不合格 ⇒ null（调用方跳过计数，不掀翻整个读口）。 */
function toLedgerEntry(parsed: unknown): DeliveryMergeLedgerEntry | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as {
    readonly kind?: unknown;
    readonly taskId?: unknown;
    readonly at?: unknown;
    readonly outcome?: unknown;
    readonly mergeCommit?: unknown;
    readonly reviewOverride?: unknown;
  };
  // kind 缺省按 delivery_merge 认（写侧只往这个文件写这一种）；带了别的 kind ⇒ 不是本账的行。
  if (record.kind !== undefined && record.kind !== 'delivery_merge') return null;
  if (typeof record.taskId !== 'string' || record.taskId.length === 0) return null;
  // 只认「并成了」的账：failed / dirty_tree 是没并成的现场，不是排除事实。
  if (record.outcome !== 'merged' && record.outcome !== 'already_merged') return null;
  if (typeof record.mergeCommit !== 'string' || record.mergeCommit.trim().length === 0) return null;
  if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return null;
  const reviewOverride = toMissionReviewOverrideReceipt(record.reviewOverride);
  return {
    taskId: record.taskId,
    at: record.at,
    mergeCommit: record.mergeCommit.trim(),
    outcome: record.outcome,
    ...(reviewOverride ? { reviewOverride } : {}),
  };
}

/**
 * 读合并台账（**只读**）：jsonl 逐行翻账，taskId → 最近一笔有效并回账。
 * 坏行跳过计数；一行有效都没有（且有行存在）⇒ degraded 空集 —— 不拿空账冒充「没并过」。
 */
export async function readDeliveryMergeLedger(dataDir: string): Promise<DeliveryMergeLedgerView> {
  let raw: string;
  try {
    raw = await fs.readFile(deliveryMergesAuditPath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', records: new Map(), ignoredLines: 0 };
    }
    // 读不动（权限 / 目录坏）⇒ degraded：按空集继续，不冒充「读到了空账本」。
    return { state: 'degraded', records: new Map(), ignoredLines: 0 };
  }
  const records = new Map<string, DeliveryMergeLedgerEntry>();
  let ignoredLines = 0;
  for (const line of raw.split('\n')) {
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      ignoredLines += 1;
      continue;
    }
    const entry = toLedgerEntry(parsed);
    if (!entry) {
      ignoredLines += 1;
      continue;
    }
    const previous = records.get(entry.taskId);
    // 同任务多行（重复并回 / 幂等 already_merged）：取 at 最新的一条；at 并列时后写的行赢。
    if (!previous || previous.at <= entry.at) records.set(entry.taskId, entry);
  }
  if (records.size === 0 && ignoredLines > 0) {
    return { state: 'degraded', records: new Map(), ignoredLines };
  }
  return { state: 'ok', records, ignoredLines };
}
