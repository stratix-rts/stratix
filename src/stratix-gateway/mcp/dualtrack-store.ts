/**
 * 文件职责：**方案双轨的合成记录落盘件**（文件 IO 的一处真相）——
 *   `<dataDir>/dualtrack/<missionId>/synthesis.json`（当前合成记录，覆盖写）
 *   `<dataDir>/dualtrack/<missionId>/audit.jsonl`（append-only 审计账本，每次调用追加一行）。
 *
 * 为什么落盘在 MCP 层：core 零 IO（core/mission 的铁律），而 dataDir 是 gateway / service 进程的地盘。
 * 为什么单独成文件而不是塞进 tools/mission.ts：落盘件有自己的口径（版本递增、sha256、append-only），
 *   这些口径要有**一处**实现 —— 派生工具与合成工具都要读它。
 *
 * 口径（三条，缺一不可）：
 *   1. **覆盖写 + 版本递增**：synthesis.json 只留当前版本，但 `version` 每次调用递增
 *      —— 事后能说清「这是第几稿合成」。
 *   2. **append-only 审计**：audit.jsonl 每次调用追加一行（入参摘要 + 落盘文件的 sha256），
 *      既有行**永不修改**（可回放：谁在什么时候合成了什么、那一稿文件的哈希是多少）。
 *   3. **sha256 对得上**：审计行里记的哈希 = 落盘那一刻 synthesis.json 的字节哈希 ——
 *      事后核对「审计里那一行对应的是哪一稿文件」有据可查。
 *
 * 禁止事项：
 *   1. 在这里做语义合成 —— 这里只存已经裁好的结论；
 *   2. 改写既有审计行 —— 审计账本是 append-only；
 *   3. 用 missionId 拼路径却不校验 —— missionId 是调用方给的，拼路径前必须过白名单校验
 *      （防目录穿越：../../ 之类）。
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** 双轨落盘目录名（相对 dataDir）。 */
export const DUALTRACK_DIR_NAME = 'dualtrack';
/** 合成记录文件名。 */
export const DUALTRACK_SYNTHESIS_FILE = 'synthesis.json';
/** 审计账本文件名。 */
export const DUALTRACK_AUDIT_FILE = 'audit.jsonl';

/** missionId 的形状白名单（拼路径前必过 —— 防目录穿越）。 */
export const DUALTRACK_MISSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** 一条合成结论（采纳了谁 / 没采纳谁 / 为什么）。 */
export interface DualTrackSynthesisSection {
  /** 议题（这一条在比什么）。 */
  readonly topic: string;
  /** true = 采纳了这一侧的做法；false = 两侧都没采纳。 */
  readonly adopted: boolean;
  /** 采纳自哪条轨道（adopted=false 时为 null）。 */
  readonly sourceTrack: string | null;
  /** 为什么（人话；审计账本里的依据）。 */
  readonly reason: string;
}

/** 合成记录里的一条轨道（含交付的分支 / 基线）。 */
export interface DualTrackSynthesisTrack {
  readonly label: string;
  readonly characterId: string;
  readonly agentKind: string;
  /** 这条轨道的子任务 id。 */
  readonly taskId: string;
  /** 交付分支名（读不到交付信封时为 null —— 不编造）。 */
  readonly branch: string | null;
  /** 交付基线 commit（同上）。 */
  readonly baseCommit: string | null;
  /** 交付末端 commit（同上）。 */
  readonly headCommit: string | null;
}

/** 合成记录本体（synthesis.json 的内容）。 */
export interface DualTrackSynthesisRecord {
  /** 版本号（每次调用递增；第一稿 = 1）。 */
  readonly version: number;
  readonly missionId: string;
  readonly tracks: readonly DualTrackSynthesisTrack[];
  readonly sections: readonly DualTrackSynthesisSection[];
  /** 总裁决（采纳了谁的总说法）。 */
  readonly decision: string;
  /** 双方异议（没被采纳的那一方的意见；没有就空串）。 */
  readonly dissent: string;
  /** 谁做的合成（调用方给的署名；没给 = 'unspecified'，不编造）。 */
  readonly madeBy: string;
  /** 合成时刻（毫秒时间戳）。 */
  readonly madeAt: number;
  /** 合成时刻（ISO 8601，UTC）。 */
  readonly madeAtIso: string;
}

/** 审计账本的一行（append-only）。 */
export interface DualTrackAuditEntry {
  /** 追加时刻（ISO 8601，UTC）。 */
  readonly at: string;
  /** 这次调用写出的合成记录版本。 */
  readonly version: number;
  readonly missionId: string;
  /** 入参摘要（逐条议题 + 总裁决 + 署名；不含全文以外的臆测）。 */
  readonly inputSummary: {
    readonly sections: number;
    readonly adopted: number;
    readonly rejected: number;
    readonly decision: string;
    readonly dissent: string;
    readonly madeBy: string;
  };
  /** 落盘那一刻 synthesis.json 的字节 sha256。 */
  readonly synthesisSha256: string;
}

/** 落盘结果（路径 + 哈希 + 版本）。 */
export interface DualTrackSynthesisWriteResult {
  readonly path: string;
  readonly sha256: string;
  readonly version: number;
  readonly bytes: number;
}

/** 审计追加结果（路径 + 追加后的行数）。 */
export interface DualTrackAuditAppendResult {
  readonly path: string;
  /** 追加后账本的总行数。 */
  readonly entries: number;
}

/**
 * missionId 形状校验（拼路径前的唯一入口）。
 *
 * @returns null = 合法；否则给一句面向人的话。
 */
export function checkDualTrackMissionId(missionId: string): string | null {
  if (missionId.length === 0) return 'mission_id 不能为空';
  if (!DUALTRACK_MISSION_ID_PATTERN.test(missionId)) {
    return 'mission_id 只能是字母、数字、点、下划线与连字符（≤128 字符，且以字母或数字开头）';
  }
  if (missionId.includes('..')) return 'mission_id 不能包含 ".."';
  return null;
}

/** 双轨落盘目录（`<dataDir>/dualtrack/<missionId>`）。 */
export function dualTrackMissionDir(dataDir: string, missionId: string): string {
  const invalid = checkDualTrackMissionId(missionId);
  if (invalid !== null) throw new Error(invalid);
  return path.join(dataDir, DUALTRACK_DIR_NAME, missionId);
}

/** 文本的 sha256（十六进制）——审计行与落盘文件对账的同一把尺子。 */
export function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 读当前合成记录（没有 = 还没合成过）。 */
export function readDualTrackSynthesis(
  dataDir: string,
  missionId: string
): DualTrackSynthesisRecord | null {
  const file = path.join(dualTrackMissionDir(dataDir, missionId), DUALTRACK_SYNTHESIS_FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // 还没写过 —— 如实报「没有」，不编造
  }
  try {
    return JSON.parse(raw) as DualTrackSynthesisRecord;
  } catch {
    return null; // 文件坏了：当作「读不到」，由调用方如实报内部失败
  }
}

/**
 * 写合成记录（覆盖写；版本 = 既有版本 + 1）。
 *
 * @returns 落盘路径、字节哈希、版本与字节数（审计行要用哈希）。
 */
export function writeDualTrackSynthesis(
  dataDir: string,
  missionId: string,
  record: Omit<DualTrackSynthesisRecord, 'version'>
): DualTrackSynthesisWriteResult {
  const dir = dualTrackMissionDir(dataDir, missionId);
  const file = path.join(dir, DUALTRACK_SYNTHESIS_FILE);
  const existing = readDualTrackSynthesis(dataDir, missionId);
  const version = (existing?.version ?? 0) + 1;
  const full: DualTrackSynthesisRecord = { ...record, version };
  const text = `${JSON.stringify(full, null, 2)}\n`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return { path: file, sha256: sha256Of(text), version, bytes: Buffer.byteLength(text, 'utf8') };
}

/**
 * 追加一行审计（append-only —— 既有行永不修改）。
 *
 * @returns 账本路径与追加后的总行数。
 */
export function appendDualTrackAudit(
  dataDir: string,
  missionId: string,
  entry: DualTrackAuditEntry
): DualTrackAuditAppendResult {
  const dir = dualTrackMissionDir(dataDir, missionId);
  const file = path.join(dir, DUALTRACK_AUDIT_FILE);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  return { path: file, entries: countAuditEntries(file) };
}

/** 审计账本的行数（读不到 = 0 —— 如实报「还没有账」，不编造行数）。 */
export function countAuditEntries(file: string): number {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return raw.split('\n').filter((line) => line.trim().length > 0).length;
  } catch {
    return 0;
  }
}
