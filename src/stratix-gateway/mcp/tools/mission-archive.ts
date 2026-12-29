/**
 * 文件职责：`stratix_mission_archive` —— 编组任务**归档查询面**（只读旁路）。
 *   查「名册之外」的那条编组任务：被名册挤掉之后，`stratix_mission_status` 回 mission_not_found，
 *   但它的**终态事实**（收尾台账）、**名册条目**（归档档）、**名下交付**（生产库 character_tasks）
 *   都还在 —— 本工具把这三面拼成一条回执。
 *
 * 三源（各读各的，不静默合并）：
 *   ① 收尾台账 `<dataDir>/mission-settlements.jsonl` —— 终态相位 + 收尾时刻
 *      （core 读口现成：`core/mission/settlement.ts` 的 `MissionSettlementLedgerPort.read`；
 *        登记处没登记时走同一份文件的只读读口兜底 —— 同一份文件、同一份格式）；
 *   ② 名册条目归档 `<dataDir>/mission-archive.jsonl` —— title / brief 建单值 / unitIds /
 *      dependsOn / parentId / createdAt（B 段在终态迁移那一拍追加；**缺失时优雅降级**）；
 *   ③ 生产库 `character_tasks`（`mission_id` 列）—— 名下角色任务（角色 / 状态 / 产出摘要）。
 *
 * 双源口径（写死，不许含糊）：**名册为准、归档只补历史**。
 *   还在名册里的那条 ⇒ 字段取名册（source=roster）；已经被挤掉的 ⇒ 字段取归档（source=archive）；
 *   只有终态事实、连归档条目都没有的（归档面上线前的历史）⇒ source=settlement，标题等字段为空。
 *   同一 id 两处都有 ⇒ **以名册为准**，不把归档字段悄悄合进来（不静默合并）。
 *
 * 铁律：**纯只读，绝不参与任何关单裁决**。关单守门读的是收尾台账
 *   （`core/mission/machine.ts` 的 `evaluateParentMissionCompletionWithSettlementRuling`）——
 *   读回与关单**不同源**，这件事在 docs/DATA-RETENTION.md 里正面写死。本工具不发任何命令、
 *   不改相位、不写任何文件、不碰生产库（只读打开）。
 *
 * @since task_1798562255951_13（mission_1798562221891_15 · 名册归档查询面 A+B）
 */

import { optionalInteger, optionalString, optionalStringOrNull } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { getMissionSettlementLedger } from '../../../core/mission/settlement';
import { readMissionArchiveFile } from '../../../app/services/persistence/mission-archive-node';
import type { MissionArchiveEntry } from '../../../core/mission/archive';
import {
  readMissionCharacterTasks,
  type MissionCharacterTaskFact,
} from '../../../app/services/persistence/mission-character-tasks';
import { createNodeMissionSettlementLedger } from '../../../app/services/persistence/mission-settlement-ledger-node';

/** 列模式缺省条数（与既有 mission status 的列模式同量级）。 */
const DEFAULT_LIMIT = 20;
/** 列模式上限（广播体积纪律）。 */
const MAX_LIMIT = 100;

/** 一条回执里的编组任务条目。 */
interface MissionArchiveEntryView {
  readonly mission_id: string;
  /** 来源：roster = 还在名册里；archive = 名册条目归档；settlement = 只有终态事实。 */
  readonly source: 'roster' | 'archive' | 'settlement';
  readonly phase: string | null;
  readonly settled_at: number | null;
  readonly instance_id: string | null;
  readonly title: string | null;
  readonly brief: Readonly<Record<string, string>> | null;
  readonly unit_ids: readonly string[];
  readonly created_at: number | null;
  readonly depends_on: readonly string[];
  readonly parent_id: string | null;
  readonly tasks: readonly MissionCharacterTaskFact[];
}

/** 宿主的数据目录（读面用窄接口 —— 只认 dataDir 一个键）。 */
function readDataDir(host: unknown): string | undefined {
  if (typeof host !== 'object' || host === null) return undefined;
  const value = (host as { readonly dataDir?: unknown }).dataDir;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 收尾事实（相位 + 收尾时刻）。 */
interface SettlementFact {
  readonly phase: 'done' | 'cancelled';
  readonly settledAt: number;
}

/** 名册条目的最小投影（本工具只取它需要的几个字段）。 */
interface RosterFact {
  readonly phase: string;
  readonly instanceId: string | null;
  readonly title: string;
  readonly brief: Readonly<Record<string, string>> | null;
  readonly unitIds: readonly string[];
  readonly createdAt: number;
  readonly dependsOn: readonly string[];
  readonly parentId: string | null;
}

/** 名册条目 → 本工具要的几个字段（**不碰 effective 元数据** —— 归档面不掺元数据账本的覆盖）。 */
function rosterFactOf(mission: {
  readonly id: string;
  readonly title: string;
  readonly phase: string;
  readonly unitIds?: readonly string[];
  readonly createdAt?: number;
  readonly brief?: unknown;
  readonly dependsOn?: readonly string[];
  readonly instanceId?: string | null;
  readonly parentId?: string | null;
}): RosterFact {
  const brief: Record<string, string> = {};
  if (mission.brief && typeof mission.brief === 'object' && !Array.isArray(mission.brief)) {
    for (const [field, value] of Object.entries(mission.brief as Record<string, unknown>)) {
      if (typeof value === 'string') brief[field] = value;
    }
  }
  return {
    phase: mission.phase,
    instanceId: mission.instanceId ?? null,
    title: mission.title,
    brief: Object.keys(brief).length > 0 ? brief : null,
    unitIds: mission.unitIds ? [...mission.unitIds] : [],
    createdAt: typeof mission.createdAt === 'number' ? mission.createdAt : 0,
    dependsOn: mission.dependsOn ? [...mission.dependsOn] : [],
    parentId: mission.parentId ?? null,
  };
}

/** 归档条目 → 本工具要的几个字段。 */
function archiveFactOf(entry: MissionArchiveEntry): RosterFact {
  const brief: Record<string, string> = {};
  if (entry.brief && typeof entry.brief === 'object' && !Array.isArray(entry.brief)) {
    for (const [field, value] of Object.entries(entry.brief as Record<string, unknown>)) {
      if (typeof value === 'string') brief[field] = value;
    }
  }
  return {
    phase: entry.phase,
    instanceId: entry.instanceId ?? null,
    title: entry.title ?? '',
    brief: Object.keys(brief).length > 0 ? brief : null,
    unitIds: entry.unitIds ? [...entry.unitIds] : [],
    createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
    dependsOn: entry.dependsOn ? [...entry.dependsOn] : [],
    parentId: entry.parentId ?? null,
  };
}

/**
 * 收尾事实的来源（core 读口优先，登记处缺席时走同一份文件的只读读口）。
 *
 * why 两条路都指同一份文件：core 登记处（`MissionSettlementLedgerPort`）是收尾台账的**读口**，
 *   而登记处缺席的宿主（stdio / 单测夹具）直接读那份文件 —— 同一份数据、同一份格式，
 *   不会造出「两处说法不一致」的第二真相。
 */
function readSettlementFacts(dataDir: string): {
  readonly facts: ReadonlyMap<string, SettlementFact>;
  readonly state: 'ok' | 'absent';
} {
  const registered = getMissionSettlementLedger();
  if (registered) {
    const records = registered.readAll
      ? registered.readAll()
      : createNodeMissionSettlementLedger({ dataDir }).readAll();
    const facts = new Map<string, SettlementFact>();
    for (const record of records) {
      const existing = facts.get(record.missionId);
      // 同一 id 多条（重开再收尾的合法履历）：取最早的一条 —— 收尾时刻是事实。
      if (!existing || record.settledAt < existing.settledAt) {
        facts.set(record.missionId, { phase: record.phase, settledAt: record.settledAt });
      }
    }
    return { facts, state: 'ok' };
  }
  const records = createNodeMissionSettlementLedger({ dataDir }).readAll();
  const facts = new Map<string, SettlementFact>();
  for (const record of records) {
    const existing = facts.get(record.missionId);
    if (!existing || record.settledAt < existing.settledAt) {
      facts.set(record.missionId, { phase: record.phase, settledAt: record.settledAt });
    }
  }
  return { facts, state: 'absent' };
}

export const missionArchiveTool: ToolSpec = {
  name: 'stratix_mission_archive',
  domain: 'mission',
  verb: 'archive',
  // 排序位插在 mission 域末段（29.9 挂起面之后）—— 既有工具之间的相对次序不变。
  order: 29.93,
  description: [
    '编组任务**归档查询面**（只读旁路）：查名册之外的那条编组任务 —— 被名册挤掉之后，stratix_mission_status 回 mission_not_found，',
    '但它的终态事实（收尾台账）、名册条目（归档档）、名下交付（生产库 character_tasks）都还在，本工具把这三面拼成一条回执。',
    '何时用：stratix_mission_status 回 mission_not_found 之后，想知道那条单当时是什么标题、brief 写了什么、底下跑过哪些交付、什么时候收的尾。',
    '何时不用：查还在名册里的那条 —— 用 stratix_mission_status（名册为准，它更全）；查单个角色任务 —— 用 stratix_task_status。',
    '入参：mission_id（带 = 查单条；不带 = 列最近的归档条目）；limit（列模式条数，缺省 20、上限 100）；instance_id（按副本过滤，只对带副本信息的条目生效）。',
    '三源：① 收尾台账（终态相位 + 收尾时刻）；② 名册条目归档（title / brief 建单值 / 名册单位 / 依赖 / 父单 / 建单时刻）；③ 生产库 character_tasks（名下角色任务：角色 / 状态 / 产出摘要）。',
    '双源口径：名册为准、归档只补历史 —— 还在名册里的字段取名册（source=roster），被挤掉的取归档（source=archive），只有终态事实的 source=settlement；不静默合并。',
    '保留期：归档档每副本 512 条（按收尾时刻淘汰最旧并留淘汰水位）；收尾台账与归档档都会老化 ⇒ **可查深度有界**，不是永久档案；回执里的 sources 段如实带出各源的状态与水位。',
    '边界：纯只读 —— 不发命令、不改相位、不写任何文件、不碰生产库（只读打开）；**绝不参与任何关单裁决**（关单读的是收尾台账，读回与关单不同源，见 docs/DATA-RETENTION.md）。',
    '错误：internal_error（本进程没有数据目录）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: ['string', 'null'],
        description: '缺省 = 列出最近的归档条目（按收尾时刻倒序）。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        default: DEFAULT_LIMIT,
        description: '列模式最多返回几条（按收尾时刻倒序）。',
      },
      instance_id: {
        type: 'string',
        minLength: 1,
        description: '按副本过滤（只对带副本信息的条目生效；没有副本信息的条目照常返回）。',
      },
    },
    additionalProperties: false,
  },
  errors: ['internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const missionId = optionalStringOrNull(args, 'mission_id') ?? null;
    const limit = optionalInteger(args, 'limit', { min: 1, max: MAX_LIMIT }) ?? DEFAULT_LIMIT;
    const instanceId = optionalString(args, 'instance_id');

    const dataDir = readDataDir(host);
    if (!dataDir) {
      throw new McpToolError('internal_error', '本进程没有数据目录（dataDir），归档面无处可查', {
        hint: '改走与 service 同进程的 HTTP /mcp 端点（那里有 dataDir）',
      });
    }

    // —— ① 收尾台账（core 读口优先）——
    const settlement = readSettlementFacts(dataDir);
    // —— ② 名册条目归档（缺失 = 优雅降级，不是错误）——
    const archive = readMissionArchiveFile(dataDir);
    // —— 名册（还在名册里的那条以名册为准）——
    const roster = new Map<string, RosterFact>();
    for (const mission of host.getWorldState().missions ?? []) {
      roster.set(mission.id, rosterFactOf(mission));
    }
    const archiveById = new Map<string, MissionArchiveEntry>();
    for (const entry of archive.entries) {
      const existing = archiveById.get(entry.missionId);
      if (!existing || entry.settledAt < existing.settledAt) archiveById.set(entry.missionId, entry);
    }

    // 条目全集 = 收尾台账的 id ∪ 归档档的 id（名册里的在办单不进归档面 —— 它不是历史）。
    const ids = new Set<string>([...settlement.facts.keys(), ...archiveById.keys()]);
    const wantedIds = missionId ? ids.has(missionId) ? [missionId] : [] : [...ids];

    // 组装（名册为准 → 归档 → 只有终态事实）。
    const assembled: Array<{
      readonly id: string;
      readonly fact: RosterFact | null;
      readonly source: 'roster' | 'archive' | 'settlement';
    }> = [];
    for (const id of wantedIds) {
      const inRoster = roster.get(id);
      const inArchive = archiveById.get(id);
      if (inRoster) {
        assembled.push({ id, fact: inRoster, source: 'roster' });
      } else if (inArchive) {
        assembled.push({ id, fact: archiveFactOf(inArchive), source: 'archive' });
      } else {
        assembled.push({ id, fact: null, source: 'settlement' });
      }
    }

    // 副本过滤：只对**带副本信息**的条目生效；没有副本信息的（收尾台账的行没有副本字段）
    //   照常返回 —— 判不了 ≠ 判没了（读面 fail-open 口径）。
    const scoped = instanceId
      ? assembled.filter((item) => item.fact === null || item.fact.instanceId === null || item.fact.instanceId === instanceId)
      : assembled;

    // 排序：收尾时刻倒序（新的在前）；没有收尾时刻的排最后，同刻按 id 稳定排序。
    const sorted = [...scoped].sort((a, b) => {
      const settledA = settlement.facts.get(a.id)?.settledAt ?? archiveById.get(a.id)?.settledAt ?? 0;
      const settledB = settlement.facts.get(b.id)?.settledAt ?? archiveById.get(b.id)?.settledAt ?? 0;
      if (settledA !== settledB) return settledB - settledA;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const page = sorted.slice(0, limit);

    // —— ③ 名下交付（生产库 character_tasks，按 mission_id 列）——
    const tasksView = await readMissionCharacterTasks(dataDir, page.map((item) => item.id));
    // 角色任务按**归属的编组任务**归组（character_tasks.mission_id 列）。
    const tasksByMission = new Map<string, MissionCharacterTaskFact[]>();
    for (const row of tasksView.rows) {
      if (!row.missionId) continue;
      const list = tasksByMission.get(row.missionId);
      if (list) list.push(row);
      else tasksByMission.set(row.missionId, [row]);
    }

    const entries: MissionArchiveEntryView[] = page.map((item) => {
      const fact = item.fact;
      const settlementFact = settlement.facts.get(item.id);
      const archiveEntry = archiveById.get(item.id);
      const settledAt = settlementFact?.settledAt ?? archiveEntry?.settledAt ?? null;
      const phase = fact?.phase ?? settlementFact?.phase ?? archiveEntry?.phase ?? null;
      const tasks = (tasksByMission.get(item.id) ?? []).filter(
        (row) => !instanceId || row.instanceId === null || row.instanceId === instanceId
      );
      return {
        mission_id: item.id,
        source: item.source,
        phase,
        settled_at: settledAt,
        instance_id: fact?.instanceId ?? null,
        title: fact?.title ? fact.title : null,
        brief: fact?.brief ?? null,
        unit_ids: fact?.unitIds ?? [],
        created_at: fact && fact.createdAt > 0 ? fact.createdAt : null,
        depends_on: fact?.dependsOn ?? [],
        parent_id: fact?.parentId ?? null,
        tasks,
      };
    });

    return toToolResult({
      ok: true,
      data: {
        query: { mission_id: missionId, limit, instance_id: instanceId ?? null },
        sources: {
          roster: { state: 'ok', missions: roster.size },
          settlement_ledger: {
            state: settlement.state,
            records: settlement.facts.size,
            note: settlement.state === 'absent'
              ? '本进程没有登记收尾台账 —— 已改读同一份文件（mission-settlements.jsonl）的只读读口'
              : null,
          },
          archive: {
            state: archive.state,
            entries: archive.entries.length,
            evicted: archive.evicted,
            evicted_before: archive.evictedBefore,
            ignored_lines: archive.ignoredLines,
            note: archive.state === 'missing'
              ? '还没有归档档（mission-archive.jsonl）—— 归档面从终态迁移那一拍才开始记；历史只剩终态事实'
              : archive.state === 'degraded'
                ? '归档档读不动（整档坏）—— 按没有归档条目处理，不冒充「没归档过」'
                : null,
          },
          character_tasks: {
            state: tasksView.state,
            rows: tasksView.rows.length,
            note: tasksView.note,
          },
        },
        found: entries.length > 0,
        total: scoped.length,
        truncated: scoped.length > page.length,
        entries,
        note:
          (missionId && entries.length === 0
            ? `「${missionId}」不在归档面（名册、收尾台账、归档档都没有它的记录）—— ` +
              '在办的名册条目用 stratix_mission_status 查；'
            : '') +
          '只读旁路：归档面不参与任何关单裁决 —— 关单守门读的是收尾台账（读回与关单不同源）；' +
          '归档档每副本 512 条、按收尾时刻淘汰最旧并留水位 ⇒ 可查深度有界。',
      },
    });
  },
};


/**
 * 本域新增工具的装配清单（组合根自装同款形状 —— 照 PIPELINE_MCP_TOOLS / EXECUTOR_ONBOARD_MCP_TOOLS）。
 *
 * why 不进 DEFAULT_MCP_TOOLS：那份清单住在 mcp/server.ts，**不在本单写范围内** ——
 *   按仓库既有先例（管线三件 / 执行体上架两件）在组合根（src/stratix-gateway/index.ts）自装。
 */
export const MISSION_ARCHIVE_MCP_TOOLS: readonly ToolSpec[] = [missionArchiveTool];
