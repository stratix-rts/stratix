/**
 * 文件职责：编组任务**收尾台账**的纯逻辑 —— 一条收尾记录（missionId + phase + settledAt）的
 *   校验 / 归一、JSONL 行序列化与宽容解析、跨实例合并去重。
 *
 * 背景（task_1797631872009_1 / 实证 mission_1796617743715_1）：名册每副本只留 100 条，被挤出的
 *   终态子任务在 missions 里彻底消失 ⇒ 父任务聚合关单门把它永远当「缺失 ⇒ 未收尾」。
 *   本台账是挤出后的**持久收尾证据**：聚合门对名册里找不到的 child 问它（core 零 IO，
 *   经 src/core/mission/settlement.ts 的登记处注入）。
 *
 * 输入：调用方给的收尾事实（id / 相位 / 收尾时刻）；落盘后读回的 JSONL 行。
 * 输出：归一后的记录；序列化行；解析结果（含逐行丢弃数）。
 *
 * 禁止事项：
 *   1. 碰 fs —— 落盘在 persistence/mission-settlement-ledger-node.ts；
 *   2. 让坏行拖垮整档 —— 宽容解析：解析不了 / 形状不对的行**只丢那一行**并计数
 *      （收尾台账是「多一条证据」的旁路，读不出的行不产生假放行，fail closed 方向安全）；
 *   3. 记正文 —— 只记 id / 相位 / 时刻三个字段，没有可脱敏的东西。
 *
 * @since task_1797631872009_1
 */

import type {
  MissionSettlementPhase,
  MissionSettlementRecord,
} from '../../core/mission/settlement';

/** 台账文件名（<dataDir>/mission-settlements.jsonl，一行一条，只追加）。 */
export const MISSION_SETTLEMENT_FILE_NAME = 'mission-settlements.jsonl';

/** 单个 missionId 在台账里的记录数上限（超限丢最旧的 —— 台账自身也有界，广播体积铁律的延伸）。 */
export const MAX_MISSION_SETTLEMENT_RECORDS = 100_000;

const SETTLEMENT_PHASES: readonly MissionSettlementPhase[] = ['done', 'cancelled'];

/** 收尾事实（未归一 —— settledAt 缺省由调用方补）。 */
export interface MissionSettlementInput {
  readonly missionId: string;
  readonly phase: MissionSettlementPhase;
  readonly settledAt?: number;
}

/** 台账文件的读回事实：可用记录 + 被丢弃的行数（坏行如实计数，不静默）。 */
export interface MissionSettlementParseResult {
  readonly records: readonly MissionSettlementRecord[];
  /** 解析不了 / 形状不对而被丢弃的行数。 */
  readonly droppedLines: number;
}

/**
 * 归一一条收尾事实：trim id、非空、相位在词表内、时刻是有限数（缺省 0 兜底）。
 * 不合法 ⇒ null（调用方丢弃；不抛 —— 记账是旁路，坏事实不值得打断主流程）。
 */
export function normalizeMissionSettlement(
  input: MissionSettlementInput
): MissionSettlementRecord | null {
  const missionId = input.missionId.trim();
  if (missionId.length === 0) return null;
  if (!SETTLEMENT_PHASES.includes(input.phase)) return null;
  const settledAt = Number.isFinite(input.settledAt) ? Number(input.settledAt) : 0;
  return { missionId, phase: input.phase, settledAt: settledAt > 0 ? settledAt : 0 };
}

/** 记录 → JSONL 行（一行一条，换行结尾）。 */
export function serializeMissionSettlement(record: MissionSettlementRecord): string {
  return `${JSON.stringify({
    v: 1,
    missionId: record.missionId,
    phase: record.phase,
    settledAt: record.settledAt,
  })}\n`;
}

/** 解析单行（脏 → null）。宽容：字段缺失 / 形状不对都不抛。 */
function parseSettlementLine(line: string): MissionSettlementRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const missionId = typeof obj.missionId === 'string' ? obj.missionId : '';
  const phase = SETTLEMENT_PHASES.includes(obj.phase as MissionSettlementPhase)
    ? (obj.phase as MissionSettlementPhase)
    : null;
  if (!missionId || !phase) return null;
  const settledAt = typeof obj.settledAt === 'number' && Number.isFinite(obj.settledAt)
    ? obj.settledAt
    : 0;
  return { missionId, phase, settledAt: settledAt > 0 ? settledAt : 0 };
}

/**
 * 解析台账全文（宽容）：坏行跳过并计数；空行忽略；尾行缺换行也吃（进程被硬杀时的半行不拖垮台账）。
 *
 * why 尾行不计坏行：split('\n') 对「……300」结尾（没有终止换行）的最后一段**不会**产生空串，
 *   半行原文直接落进迭代 —— 而半行 JSON.parse 必然失败。半行 = 进程被硬杀留下的**没写完的行**，
 *   不是坏行：补上 '}' 重试一次（能救回就救回；救不回才真算坏行 —— 内容截断连 JSON 语法都凑不齐）。
 */
export function parseMissionSettlementText(text: string): MissionSettlementParseResult {
  const records: MissionSettlementRecord[] = [];
  let droppedLines = 0;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trim();
    if (trimmed.length === 0) continue;
    // 只有**最后一段**才可能是半行（写一半进程就没了）：补齐闭合再试一次；中间的残缺行照旧丢弃。
    const repaired =
      index === lines.length - 1 && !trimmed.endsWith('}') ? `${trimmed}}` : trimmed;
    const record = parseSettlementLine(repaired);
    if (record) records.push(record);
    else droppedLines += 1;
  }
  return { records, droppedLines };
}

/**
 * 跨实例合并：同一 (missionId, phase) 的多条（重放 / 旧档回填与实时记账撞车）取**最早**的
 * settledAt —— 收尾时刻是事实，取最早发生的那次；不同 phase 共存时都保留（叫停后重开再关单
 * 的合法履历，聚合门只看「有没有记录」，多态不碍事）。超上限丢最旧。
 */
export function mergeMissionSettlements(
  existing: readonly MissionSettlementRecord[],
  incoming: readonly MissionSettlementRecord[]
): readonly MissionSettlementRecord[] {
  const byKey = new Map<string, MissionSettlementRecord>();
  const keepEarliest = (record: MissionSettlementRecord): void => {
    const key = `${record.missionId}\u0000${record.phase}`;
    const current = byKey.get(key);
    if (!current || record.settledAt < current.settledAt) byKey.set(key, record);
  };
  for (const record of existing) keepEarliest(record);
  for (const record of incoming) keepEarliest(record);
  const merged = [...byKey.values()].sort((a, b) =>
    a.settledAt !== b.settledAt ? a.settledAt - b.settledAt : a.missionId.localeCompare(b.missionId)
  );
  return merged.length > MAX_MISSION_SETTLEMENT_RECORDS
    ? merged.slice(merged.length - MAX_MISSION_SETTLEMENT_RECORDS)
    : merged;
}

/** 台账对外的只读面：问一条 + 全量读回（旧档回填 / 诊断用）。 */
export interface MissionSettlementLedgerView {
  /** 问「这条编组任务的收尾记录」；没有 ⇒ null。 */
  read(missionId: string): MissionSettlementRecord | null;
  /** 全量（按 settledAt 升序；同一时刻按 id 稳定排序）。 */
  readAll(): readonly MissionSettlementRecord[];
}
