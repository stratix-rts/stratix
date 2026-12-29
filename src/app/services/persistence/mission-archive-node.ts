/**
 * 文件职责：编组任务**归档条目**的 Node 落盘 —— <dataDir>/mission-archive.jsonl，
 *   一行一条归档条目（只追加）；超上限时按 settledAt 淘汰最旧并**留水位**。
 *
 * 输入：dataDir 与纯逻辑（core/mission/archive.ts 的端口形状）。
 * 输出：core 端口（read / record）+ 只读全量面（查询面用）。
 *
 * why 需要这个文件（reports/design/mission-roster-archive-probe.md 实证）：名册每副本只留
 *   MAX_MISSIONS=100 条，终态条按「收尾先后」排队 ⇒ 最早收尾的那条被挤出 ⇒ 它的
 *   title / brief 建单值 / unitIds / dependsOn / parentId **无处留存**（收尾台账只留
 *   id + 相位 + 收尾时刻）。本文件把「丢的那半」逐条追加下来 —— 补历史，不改名册语义。
 *
 * 形状（照探查报告 §3.2-B2，append-only 一行一条）：
 *   {"kind":"mission_archive","at":1798257521805,"missionId":"mission_…","instanceId":"wsp_sandbox",
 *    "phase":"done","settledAt":1798257521805,"title":"…","unitIds":[…],"createdAt":…,
 *    "brief":{…},"dependsOn":[…],"parentId":null}
 *
 * 上限（照 mission-metadata.json 同款口径）：条数上限 512，超了按 settledAt 淘汰最旧的。
 *   why 必有上限：写入速率 = 收尾速率，不随名册容量增长 ⇒ 不设上限就是无界增长
 *   （违反 docs/PERFORMANCE_GUIDELINES.md 的「数据不会无限增长」硬约束）。
 *   why 留水位：淘汰是**不可见**的 —— 不留痕的话，查询面会把「查不到」说成「不存在」。
 *   水位单独一行（kind=mission_archive_watermark），记累计淘汰条数与淘汰边界时刻。
 *
 * 禁止事项：
 *   1. 改写 / 截断条目 —— 常态路径只追加（appendFileSync flag:'a'）；滚动时才整档重写保尾
 *      （照 delivery-merges-audit.jsonl 的 500 行滚动同款：没触发滚动 = O(1) 追加）；
 *   2. 让写失败打断终态迁移 —— record 不向外抛（core 侧还有一层兜底 try/catch），
 *      失败留 lastWriteError 给日志；
 *   3. 在这里做「归档算不算数」的裁决 —— 归档面纯只读，绝不进关单裁决路径。
 *
 * @since task_1798562255951_13（mission_1798562221891_15 · 名册归档查询面 A+B）
 */

import fs from 'fs';
import path from 'path';

import type {
  MissionArchiveEntry,
  MissionArchivePhase,
  MissionArchivePort,
} from '../../../core/mission/archive';

/** 归档文件名（相对 dataDir）。 */
export const MISSION_ARCHIVE_FILE_NAME = 'mission-archive.jsonl';

/**
 * 归档条数上限（每副本名册 100 条 + 历史 —— 有界；超了按 settledAt 淘汰最旧的）。
 *
 * why 512（照 mission-metadata.json 的 MAX_MISSION_METADATA_ENTRIES 同款口径）：名册 100 条之上
 *   留四倍余量，够覆盖「名册里还热着的终态条 + 刚被挤出的那批」；再早就去别的面查（收尾台账）。
 */
export const MAX_MISSION_ARCHIVE_ENTRIES = 512;

/** 归档条目行的 kind 标记（读侧靠它认「哪一行是归档条目」）。 */
export const MISSION_ARCHIVE_LINE_KIND = 'mission_archive';

/** 水位行的 kind 标记（淘汰留痕；读侧靠它认「哪一行是水位」）。 */
export const MISSION_ARCHIVE_WATERMARK_KIND = 'mission_archive_watermark';

const ARCHIVE_PHASES: readonly MissionArchivePhase[] = ['done', 'cancelled'];

/** 归档文件路径（dataDir 归宿主管，本模块只拼路径）。 */
export function missionArchivePath(dataDir: string): string {
  return path.join(dataDir, MISSION_ARCHIVE_FILE_NAME);
}

/** 一条归档条目 → JSONL 行（字段顺序固定，便于人眼对账）。 */
export function serializeMissionArchiveEntry(entry: MissionArchiveEntry, at: number): string {
  return `${JSON.stringify({
    kind: MISSION_ARCHIVE_LINE_KIND,
    at,
    missionId: entry.missionId,
    instanceId: entry.instanceId ?? null,
    phase: entry.phase,
    settledAt: entry.settledAt,
    title: entry.title ?? null,
    unitIds: entry.unitIds ? [...entry.unitIds] : [],
    createdAt: entry.createdAt ?? null,
    brief: entry.brief ?? null,
    dependsOn: entry.dependsOn ? [...entry.dependsOn] : [],
    parentId: entry.parentId ?? null,
  })}\n`;
}

/** 水位行 → JSONL 行（淘汰留痕：累计淘汰条数 + 淘汰边界时刻）。 */
export function serializeMissionArchiveWatermark(
  evicted: number,
  evictedBefore: number | null,
  at: number
): string {
  return `${JSON.stringify({
    kind: MISSION_ARCHIVE_WATERMARK_KIND,
    at,
    evicted,
    evictedBefore,
  })}\n`;
}

/** 一行 JSON → 归档条目（脏 ⇒ null；调用方跳过计数，不掀翻整档）。 */
function toArchiveEntry(parsed: unknown): MissionArchiveEntry | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as {
    readonly kind?: unknown;
    readonly missionId?: unknown;
    readonly phase?: unknown;
    readonly settledAt?: unknown;
    readonly instanceId?: unknown;
    readonly title?: unknown;
    readonly unitIds?: unknown;
    readonly createdAt?: unknown;
    readonly brief?: unknown;
    readonly dependsOn?: unknown;
    readonly parentId?: unknown;
  };
  // kind 缺省按归档条目认（写侧只往这个文件写这一种）；带了别的 kind ⇒ 不是本档的行。
  if (record.kind !== undefined && record.kind !== MISSION_ARCHIVE_LINE_KIND) return null;
  if (typeof record.missionId !== 'string' || record.missionId.trim().length === 0) return null;
  if (!ARCHIVE_PHASES.includes(record.phase as MissionArchivePhase)) return null;
  const settledAt = typeof record.settledAt === 'number' && Number.isFinite(record.settledAt)
    ? record.settledAt
    : 0;
  const unitIds = Array.isArray(record.unitIds)
    ? record.unitIds.filter((item): item is string => typeof item === 'string')
    : [];
  const dependsOn = Array.isArray(record.dependsOn)
    ? record.dependsOn.filter((item): item is string => typeof item === 'string')
    : [];
  const brief = parseBrief(record.brief);
  return {
    missionId: record.missionId.trim(),
    phase: record.phase as MissionArchivePhase,
    settledAt: settledAt > 0 ? settledAt : 0,
    instanceId: typeof record.instanceId === 'string' ? record.instanceId : null,
    title: typeof record.title === 'string' ? record.title : undefined,
    unitIds,
    createdAt: typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
      ? record.createdAt
      : undefined,
    ...(brief ? { brief } : {}),
    dependsOn,
    parentId: typeof record.parentId === 'string' ? record.parentId : null,
  };
}

/** brief 四段（只认字符串值；坏值当没这段 —— 不让一条坏行拖垮整档）。 */
function parseBrief(raw: unknown): MissionArchiveEntry['brief'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  const brief: Record<string, string> = {};
  for (const field of ['requirements', 'acceptance', 'deliverables', 'constraints']) {
    const value = source[field];
    if (typeof value === 'string') brief[field] = value;
  }
  return Object.keys(brief).length > 0 ? (brief as MissionArchiveEntry['brief']) : undefined;
}

/** 一行 JSON → 水位（不是水位行 ⇒ null）。 */
function toWatermark(parsed: unknown): { readonly evicted: number; readonly evictedBefore: number | null } | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as { readonly kind?: unknown; readonly evicted?: unknown; readonly evictedBefore?: unknown };
  if (record.kind !== MISSION_ARCHIVE_WATERMARK_KIND) return null;
  const evicted = typeof record.evicted === 'number' && Number.isFinite(record.evicted) ? record.evicted : 0;
  const evictedBefore =
    typeof record.evictedBefore === 'number' && Number.isFinite(record.evictedBefore)
      ? record.evictedBefore
      : null;
  return { evicted, evictedBefore };
}

/** 归档档的只读解析结果（坏行跳过并计数）。 */
export interface MissionArchiveParseResult {
  readonly entries: readonly MissionArchiveEntry[];
  /** 累计淘汰条数（来自水位行；没有水位行 = 0）。 */
  readonly evicted: number;
  /** 淘汰边界时刻（settledAt ≤ 该值的条目已被淘汰；null = 没淘汰过）。 */
  readonly evictedBefore: number | null;
  /** 解析不了 / 形状不对而被跳过的行数。 */
  readonly ignoredLines: number;
}

/**
 * 解析归档档全文（宽容）：坏行跳过并计数；水位行单独认；空行忽略。
 *
 * why 宽容：归档是「多一条证据」的旁路 —— 读不出的行不产生假事实（fail closed 方向安全）。
 */
export function parseMissionArchiveText(text: string): MissionArchiveParseResult {
  const entries: MissionArchiveEntry[] = [];
  let ignoredLines = 0;
  let evicted = 0;
  let evictedBefore: number | null = null;
  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      ignoredLines += 1;
      continue;
    }
    const watermark = toWatermark(parsed);
    if (watermark) {
      evicted = watermark.evicted;
      evictedBefore = watermark.evictedBefore;
      continue;
    }
    const entry = toArchiveEntry(parsed);
    if (entry) entries.push(entry);
    else ignoredLines += 1;
  }
  return { entries, evicted, evictedBefore, ignoredLines };
}

/** 归档档的只读查询面（查询面用；缺文件 = 还没归档过，坏档 = degraded）。 */
export interface MissionArchiveFileView {
  readonly state: 'ok' | 'missing' | 'degraded';
  readonly entries: readonly MissionArchiveEntry[];
  readonly evicted: number;
  readonly evictedBefore: number | null;
  readonly ignoredLines: number;
}

/**
 * 读归档档（**只读**）：查询面用它拼装历史条目。
 *
 * 三态：ok = 读到了；missing = 还没归档过（B 段上线前的历史就是这种 —— 优雅降级）；
 *   degraded = 读不动 / 整档坏（不拿空账冒充「没归档过」）。
 */
export function readMissionArchiveFile(dataDir: string): MissionArchiveFileView {
  let text: string;
  try {
    text = fs.readFileSync(missionArchivePath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'missing', entries: [], evicted: 0, evictedBefore: null, ignoredLines: 0 };
    }
    return { state: 'degraded', entries: [], evicted: 0, evictedBefore: null, ignoredLines: 0 };
  }
  const parsed = parseMissionArchiveText(text);
  if (parsed.entries.length === 0 && parsed.ignoredLines > 0) {
    return {
      state: 'degraded',
      entries: [],
      evicted: parsed.evicted,
      evictedBefore: parsed.evictedBefore,
      ignoredLines: parsed.ignoredLines,
    };
  }
  return {
    state: 'ok',
    entries: parsed.entries,
    evicted: parsed.evicted,
    evictedBefore: parsed.evictedBefore,
    ignoredLines: parsed.ignoredLines,
  };
}

export interface NodeMissionArchiveOptions {
  readonly dataDir: string;
  /** 时钟（缺省 Date.now）；单测注入可控时刻。 */
  readonly now?: () => number;
  /** 写失败时的告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
}

/** Node 归档端口的完整形状（core 端口 + 只读全量面 + 诊断口）。 */
export interface NodeMissionArchive extends MissionArchivePort {
  /** 全量条目（按 settledAt 升序；同一时刻按 id 稳定排序）。 */
  readAll(): readonly MissionArchiveEntry[];
  /** 最近一次写失败的原因（成功后清空）。 */
  lastWriteError(): string | null;
  /** 累计淘汰条数（进程内计数 + 档里的水位行）。 */
  evictedCount(): number;
  /** 淘汰边界时刻（null = 没淘汰过）。 */
  evictedBefore(): number | null;
}

/**
 * 造归档端口：读旧档 → 内存视图；返回 core 端口形状（read / record）+ 只读全量面。
 *
 * 写入纪律：常态路径**只追加一行**（O(1)）；条数超上限才整档重写保尾（滚动）
 *   —— 与 delivery-merges-audit.jsonl 的 500 行滚动同款口径。
 */
export function createNodeMissionArchive(options: NodeMissionArchiveOptions): NodeMissionArchive {
  const now = options.now ?? ((): number => Date.now());
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[mission-archive] ${message}`);
  });
  const filePath = missionArchivePath(options.dataDir);

  // —— 读旧档：文件不存在 = 还没归档过（这是事实，不是错误）——
  let text = '';
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`读归档档失败，按空档起步（${filePath}）：${describe(error)}`);
    }
  }
  const parsed = parseMissionArchiveText(text);
  if (parsed.ignoredLines > 0) {
    warn(`归档档有 ${parsed.ignoredLines} 行坏行被丢弃（${filePath}）`);
  }
  let entries: readonly MissionArchiveEntry[] = [...parsed.entries];
  let evicted = parsed.evicted;
  let evictedBefore = parsed.evictedBefore;
  let lastWriteError: string | null = null;

  /** 排序键：settledAt 升序，同一时刻按 id 码位序（稳定、可复算）。 */
  const bySettledAt = (a: MissionArchiveEntry, b: MissionArchiveEntry): number =>
    a.settledAt !== b.settledAt ? a.settledAt - b.settledAt : a.missionId < b.missionId ? -1 : 1;

  /** 写失败只告警不抛（旁路留痕不许打断终态迁移）。 */
  const append = (line: string): boolean => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, line, { encoding: 'utf8', flag: 'a' });
      lastWriteError = null;
      return true;
    } catch (error) {
      lastWriteError = `写归档档失败（${filePath}）：${describe(error)}`;
      warn(lastWriteError);
      return false;
    }
  };

  /** 滚动：超上限时整档重写保尾（新est 512 条）+ 水位行（淘汰留痕）。 */
  const compactIfNeeded = (): void => {
    if (entries.length <= MAX_MISSION_ARCHIVE_ENTRIES) return;
    const ordered = [...entries].sort(bySettledAt);
    const dropped = ordered.slice(0, ordered.length - MAX_MISSION_ARCHIVE_ENTRIES);
    const kept = ordered.slice(ordered.length - MAX_MISSION_ARCHIVE_ENTRIES);
    evicted += dropped.length;
    // 淘汰边界 = 被淘汰里**最新**的一条的 settledAt（早于（含等于）它的一律已被淘汰）。
    const boundary = dropped[dropped.length - 1]?.settledAt ?? null;
    evictedBefore = boundary;
    const lines = [
      serializeMissionArchiveWatermark(evicted, evictedBefore, now()).trimEnd(),
      ...kept.map((entry) => serializeMissionArchiveEntry(entry, entry.settledAt).trimEnd()),
    ];
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      // 同目录临时文件 + rename（避免半截文件 —— 照既有台账的整档重写口径）。
      const temporary = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      fs.writeFileSync(temporary, `${lines.join('\n')}\n`, 'utf8');
      fs.renameSync(temporary, filePath);
      entries = kept;
      warn(
        `归档档超上限（${MAX_MISSION_ARCHIVE_ENTRIES} 条）⇒ 淘汰最旧 ${dropped.length} 条；` +
          `淘汰水位 settledAt ≤ ${String(boundary)}`
      );
    } catch (error) {
      // 重写失败：内存视图按已淘汰裁剪（不谎报还留着），文件保持原样（下次启动重读时再裁）。
      entries = kept;
      lastWriteError = `归档档滚动重写失败（${filePath}）：${describe(error)}`;
      warn(lastWriteError);
    }
  };

  return {
    // —— core 读口：内存视图查询 ——
    read(missionId: string): MissionArchiveEntry | null {
      const wanted = missionId.trim();
      if (wanted.length === 0) return null;
      let found: MissionArchiveEntry | null = null;
      for (const entry of entries) {
        if (entry.missionId !== wanted) continue;
        // 同 id 多行（重开再收尾等合法履历）：取 settledAt 最早的一条 —— 收尾时刻是事实。
        if (!found || entry.settledAt < found.settledAt) found = entry;
      }
      return found;
    },
    readAll(): readonly MissionArchiveEntry[] {
      return [...entries].sort(bySettledAt);
    },
    // —— core 写口：归一 → 内存视图更新 → 追加落盘（写失败只告警，不抛）——
    record(entry: MissionArchiveEntry): void {
      const missionId = entry.missionId.trim();
      if (missionId.length === 0) {
        warn('归档收到不合法的记账事实（missionId 为空）—— 丢弃');
        return;
      }
      if (!ARCHIVE_PHASES.includes(entry.phase)) {
        warn(`归档收到不合法的相位（${String(entry.phase)}）—— 丢弃`);
        return;
      }
      const normalized: MissionArchiveEntry = {
        ...entry,
        missionId,
        settledAt: Number.isFinite(entry.settledAt) ? entry.settledAt : now(),
      };
      entries = [...entries, normalized].sort(bySettledAt);
      append(serializeMissionArchiveEntry(normalized, normalized.settledAt));
      compactIfNeeded();
    },
    lastWriteError(): string | null {
      return lastWriteError;
    },
    evictedCount(): number {
      return evicted;
    },
    evictedBefore(): number | null {
      return evictedBefore;
    },
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
