/**
 * 文件职责：编组任务（mission）**标签与优先级**的持久化账本 —— `stratix_mission_update`
 *   （改 priority / labels，支持批量）与 `stratix_mission_create`（建单带 labels）共用的**唯一**落点。
 * 落点：`<dataDir>/mission-metadata.json`（与 `label-vocabulary.json` 同级的平铺文件）。
 *
 * why 单独成文件而不是塞进 tools/mission.ts：账本有自己的口径（原子写、条数上限、按 updatedAt
 *   淘汰最旧），读面（status / 就绪队列）与写面（update / create）都要用它 —— 口径要有**一处**实现。
 *
 * why 落盘在 MCP 层：core 零 IO（core/mission 的铁律），dataDir 是 gateway / service 进程的地盘。
 *   编组任务的**相位**仍在 core 世界态里（真相唯一）；本账本只管两个**非相位**字段
 *   （priority / labels）—— 与 §2.29 的标签词表、§2.57 的双轨合成记录同一类文件面。
 *
 * why 需要账本而不是直接改世界态：`HudCommand` 的契约文件（`src/core/types.ts`）与 core 的
 *   任务域写入面（`src/core/mission/**`）都不在本单写范围内 —— 编组任务的 priority / labels
 *   没有 core 侧通道可走。在工具层另开一条**文件面**是既有的做法（词表 / 能力登记表 / 双轨记录
 *   都是这么落的），相位一个字都不动。
 *
 * 禁止事项：
 *   1. 在这里判相位 —— 相位裁决只在 core；本账本只存「任务 id → 元数据」；
 *   2. 假装世界态里的 priority 是最新的 —— 更新后的**有效优先级**以本账本为准（读面一律先合账本）；
 *   3. 无界增长 —— 条数超上限时按 updatedAt 淘汰最旧的（状态广播体积纪律，见 docs/PERFORMANCE_GUIDELINES.md）。
 */

import * as fs from 'fs';
import * as path from 'path';

import type { MissionPriority, MissionView } from '@stratix/task-engine';

import { McpToolError } from '../envelope';

/** 账本文件名（相对 dataDir）。 */
export const MISSION_METADATA_FILENAME = 'mission-metadata.json';

/** 账本条数上限（每副本名册 100 条 + 历史 —— 有界；超了按 updatedAt 淘汰最旧的）。 */
export const MAX_MISSION_METADATA_ENTRIES = 512;

/** 一条编组任务的元数据（只两个字段 —— 都是非相位字段）。 */
export interface MissionMetadataEntry {
  /** 有效优先级（缺省 = 沿用世界态里建单时的值）。 */
  readonly priority?: MissionPriority;
  /** 有效标签清单（空数组 = 明确清空；缺省 = 没挂标签）。 */
  readonly labels?: readonly string[];
  /** 最后一次写入时刻（毫秒时间戳）—— 淘汰最旧的按它排。 */
  readonly updatedAt: number;
}

/** 账本本体（文件内容）。 */
export interface MissionMetadataLedger {
  readonly version: number;
  readonly savedAt: number;
  readonly missions: Readonly<Record<string, MissionMetadataEntry>>;
}

/** 空账本（文件不存在时用 —— 缺省即没挂过任何元数据，不是「读到了空账本」的假象）。 */
export function emptyMissionMetadataLedger(): MissionMetadataLedger {
  return { version: 1, savedAt: 0, missions: {} };
}

/** 账本路径（拼路径前 missionId 不参与 —— 键是 JSON 对象的键，不进路径）。 */
export function missionMetadataPath(dataDir: string): string {
  return path.join(dataDir, MISSION_METADATA_FILENAME);
}

/**
 * 读账本。文件不存在 = 空账本（缺省，不是错误）。
 * 坏文件 = 抛错（不降级成空账本：降级会把已改过的优先级与标签**静默丢掉**，调用方还以为改过了）。
 */
export function loadMissionMetadataLedger(dataDir: string): MissionMetadataLedger {
  const file = missionMetadataPath(dataDir);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return emptyMissionMetadataLedger();
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`账本文件不是合法 JSON：${file}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`账本文件结构不对（要对象）：${file}`);
  }
  const record = parsed as { missions?: unknown; version?: unknown; savedAt?: unknown };
  if (typeof record.missions !== 'object' || record.missions === null || Array.isArray(record.missions)) {
    throw new Error(`账本文件缺 missions 段：${file}`);
  }
  const missions: Record<string, MissionMetadataEntry> = {};
  for (const [missionId, value] of Object.entries(record.missions as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue;
    const entry = value as { priority?: unknown; labels?: unknown; updatedAt?: unknown };
    const labels = Array.isArray(entry.labels)
      ? entry.labels.filter((item): item is string => typeof item === 'string')
      : undefined;
    missions[missionId] = {
      ...(typeof entry.priority === 'string' ? { priority: entry.priority as MissionPriority } : {}),
      ...(labels ? { labels } : {}),
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
    };
  }
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
    missions,
  };
}

/**
 * 写账本（原子替换：同目录临时文件 + rename —— 与标签词表同一款口径）。
 * why 原子：读-算-写之间没有 await，半写坏文件会让整份账本读不出来。
 */
export function saveMissionMetadataLedger(dataDir: string, ledger: MissionMetadataLedger): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = missionMetadataPath(dataDir);
  const tmp = `${file}.tmp`;
  const payload = {
    version: ledger.version,
    savedAt: ledger.savedAt,
    missions: ledger.missions,
  };
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 写一批元数据（整批要么全成要么全不成 —— 读-算-写之间没有 await，单进程里这段是原子的）。
 * 超过条数上限时按 updatedAt 淘汰最旧的（在办编组任务的那几条总是最新写过的，不会先被淘汰）。
 */
export function writeMissionMetadata(
  dataDir: string,
  updates: Readonly<Record<string, Omit<MissionMetadataEntry, 'updatedAt'> & { readonly updatedAt?: number }>>,
  now: number = Date.now(),
): MissionMetadataLedger {
  const current = loadMissionMetadataLedger(dataDir);
  const merged: Record<string, MissionMetadataEntry> = { ...current.missions };
  for (const [missionId, entry] of Object.entries(updates)) {
    merged[missionId] = { ...entry, updatedAt: entry.updatedAt ?? now };
  }
  const ids = Object.keys(merged);
  let kept = merged;
  if (ids.length > MAX_MISSION_METADATA_ENTRIES) {
    const ordered = ids.sort((a, b) => (merged[b].updatedAt - merged[a].updatedAt));
    const survivors = new Set(ordered.slice(0, MAX_MISSION_METADATA_ENTRIES));
    kept = Object.fromEntries(Object.entries(merged).filter(([id]) => survivors.has(id)));
  }
  const ledger: MissionMetadataLedger = { version: 1, savedAt: now, missions: kept };
  saveMissionMetadataLedger(dataDir, ledger);
  return ledger;
}

/**
 * 读元数据账本（只读面用）—— 没接 dataDir = 本进程没有账本 ⇒ 空账本（缺省，不是「读到了空账本」的假象）；
 * 账本坏了 = 如实报 internal_error（不降级成空账本：降级会把已改过的优先级与标签**静默丢掉**）。
 */
export function readMissionMetadataLedger(host: unknown): MissionMetadataLedger {
  const dataDir = readDataDir(host);
  if (!dataDir) return emptyMissionMetadataLedger();
  try {
    return loadMissionMetadataLedger(dataDir);
  } catch (error) {
    throw new McpToolError(
      'internal_error',
      `编组任务元数据账本读不出来：${error instanceof Error ? error.message : String(error)}`,
      { hint: '查 dataDir 下的 mission-metadata.json；本次调用没有改动任何元数据' }
    );
  }
}

/** 要写账本时的数据目录（没有 = 无处落盘 ⇒ 如实报错，绝不假装改过了）。 */
export function requireDataDir(host: unknown): string {
  const dataDir = readDataDir(host);
  if (!dataDir) {
    throw new McpToolError(
      'internal_error',
      '本进程没有数据目录（dataDir），编组任务标签与优先级账本无处落盘',
      { hint: '改走与 service 同进程的 HTTP /mcp 端点；这不是「账本是空的」' }
    );
  }
  return dataDir;
}

/**
 * 宿主的数据目录（读面用窄接口 —— 只认 dataDir 一个键）。
 * why 收窄到 unknown：账本读口既被 McpHost 用、也被只读宿主（NeedsYouReadHost）用 ——
 *   后者根本没有 dataDir 这个键，收窄成 { dataDir?: string } 会被 TS 的弱类型检查拒掉。
 */
function readDataDir(host: unknown): string | undefined {
  if (typeof host !== 'object' || host === null) return undefined;
  const value = (host as { readonly dataDir?: unknown }).dataDir;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 取一条编组任务的有效元数据（账本里没有 = 缺省）。 */
export function missionMetadataOf(
  ledger: MissionMetadataLedger,
  missionId: string,
): MissionMetadataEntry | undefined {
  return ledger.missions[missionId];
}

/**
 * 把账本合到世界态的编组任务上 —— **有效值**的读面口径只有这一处。
 *
 * why 要合：世界态里的 priority 是**建单时**的值（core 的 mission.create 命令只带 priority），
 *   改过的优先级与挂上的标签在账本里 ⇒ 读面一律先合账本再回给调用方，
 *   否则 status 会把改过的优先级报成旧值（调用方据此判断就绪顺序会被带偏）。
 *
 * 合成规则：priority = 账本的值 ?? 世界态的值；labels = 账本的值 ?? 世界态的值 ?? 空数组。
 */
export function mergeMissionMetadata(
  missions: readonly MissionView[],
  ledger: MissionMetadataLedger,
): MissionView[] {
  return missions.map((mission) => {
    const entry = ledger.missions[mission.id];
    if (!entry) {
      return mission.labels ? { ...mission, labels: [...mission.labels] } : mission;
    }
    const priority = entry.priority ?? mission.priority;
    const labels = entry.labels ?? mission.labels ?? [];
    return {
      ...mission,
      ...(priority !== undefined ? { priority } : {}),
      labels: [...labels],
    };
  });
}
