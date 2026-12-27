/**
 * 文件职责：`stratix_world_snapshot` —— 战场现状快照（只读投影）。
 * 输入：filters（要哪几段 / 看哪些单位 / 什么相位 / limit）+ 只读的数据面端口。
 * 输出：计数与精简条目（每段最多 limit 条），被截断时带 truncated 标记。
 * 禁止事项：
 *   1. 在这里改状态 —— 本工具只读，不落任何命令；
 *   2. 回灌全文 —— 角色人设全文、任务输出全文一律不回（默认摘要，展开用 stratix_task_status）；
 *   3. 自己维护一份战场副本 —— 快照是 WorldState 的即时投影，每次调用现读现算；
 *   4. 按对象的插入序返回 —— 各段顺序沿用 WorldState 的既有顺序（稳定、可预期）。
 *
 * 池（pool）投影（@since task_1797381363436_13）：characters 段补一个 pool 字段 ——
 *   池的事实只在**worker 画像**（能力登记表）的 `pool` 标注上（A2-4 的口径：池归属由画像的
 *   `pool` 标注逐字决定，策略里的 pools 键名是池的唯一权威）。角色引用某个模型就继承那份画像
 *   （core/capability/types.ts 的 CapabilityRecord 说明）⇒ 画像键 = `<通道>+<模型>`。
 *   **纯投影**：不新增状态源、不回写、不缓存；登记表没挂 / 读不出来 / 没有对应画像 / 画像没标池 ⇒
 *   如实 null（不按策略、模型族或角色名反推一个池出来）。
 */

import { MISSION_PHASES } from '@stratix-rts/task-engine';

import { missionPriorityOf } from '../../../core/mission';
import type {
  CharacterTask,
  MissionPhase,
  TaskStatus,
  UnitStatus,
  WorldState,
} from '../../../core/types';
import {
  optionalInteger,
  optionalObject,
  optionalStringArray,
  truncateText,
} from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

import { characterOnline, readWorldState } from './common';

/** 快照可返回的全部段（与 spec §2.1 的 filters.domains 词表一致；schema 枚举同步自这张表）。 */
const DOMAINS = ['units', 'missions', 'tasks', 'characters', 'notices'] as const;
type Domain = (typeof DOMAINS)[number];
/**
 * 缺省段：沿用既有四段。notices 不进缺省 ——
 * why：WS 推流面（world-sync）已带 notices 实时流，HUD 是它的真实消费面；
 *   MCP 面补齐观测不对称靠「显式要 notices 段」即可，不改既有调用方的缺省载荷形状。
 * @since task_1797178408926_16
 */
const DEFAULT_DOMAINS: readonly Domain[] = ['units', 'missions', 'tasks', 'characters'];

const UNIT_STATUSES: readonly UnitStatus[] = ['idle', 'busy', 'offline', 'error'];
// 编组任务相位词表取自 @stratix-rts/task-engine 的唯一出处（@since task_1797009318241_10
// 增 awaiting_review）—— 快照筛选与 schema 枚举跟相位机同一份词表，不在网关另抄一份。
const TASK_STATUSES: readonly TaskStatus[] = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
];

/** 单段最多返回的条数上限（schema 同此值；此处是代码侧的兜底）。 */
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;
/** 任务列表里的摘要长度上限（码点）—— 列表项是"扫一眼"用的，不是拿来读的。 */
const TASK_SUMMARY_MAX = 120;

interface SnapshotFilters {
  readonly domains: readonly Domain[];
  readonly unitIds: readonly string[] | undefined;
  readonly unitStatus: readonly UnitStatus[] | undefined;
  readonly missionPhase: readonly MissionPhase[] | undefined;
  readonly taskStatus: readonly TaskStatus[] | undefined;
  readonly characterIds: readonly string[] | undefined;
  readonly limit: number;
}

interface Section<T> {
  readonly returned: number;
  readonly total: number;
  readonly truncated: boolean;
  readonly items: readonly T[];
}

/** 读 filters（非法取值 → invalid_arguments）。 */
function readFilters(args: Readonly<Record<string, unknown>>): SnapshotFilters {
  const raw = optionalObject(args, 'filters');
  if (!raw) {
    return {
      domains: DEFAULT_DOMAINS,
      unitIds: undefined,
      unitStatus: undefined,
      missionPhase: undefined,
      taskStatus: undefined,
      characterIds: undefined,
      limit: DEFAULT_LIMIT,
    };
  }

  const domainsRaw = optionalStringArray(raw, 'domains');
  if (domainsRaw) {
    for (const domain of domainsRaw) {
      if (!DOMAINS.includes(domain as Domain)) {
        throw new McpToolError(
          'invalid_arguments',
          `filters.domains 含未知取值「${domain}」`,
          { hint: `domains 只能是：${DOMAINS.join(' / ')}` }
        );
      }
    }
  }

  const unitStatusRaw = optionalStringArray(raw, 'unit_status');
  for (const status of unitStatusRaw ?? []) {
    if (!UNIT_STATUSES.includes(status as UnitStatus)) {
      throw new McpToolError('invalid_arguments', `filters.unit_status 含未知取值「${status}」`, {
        hint: `unit_status 只能是：${UNIT_STATUSES.join(' / ')}`,
      });
    }
  }

  const missionPhaseRaw = optionalStringArray(raw, 'mission_phase');
  for (const phase of missionPhaseRaw ?? []) {
    if (!MISSION_PHASES.includes(phase as MissionPhase)) {
      throw new McpToolError('invalid_arguments', `filters.mission_phase 含未知取值「${phase}」`, {
        hint: `mission_phase 只能是：${MISSION_PHASES.join(' / ')}`,
      });
    }
  }

  const taskStatusRaw = optionalStringArray(raw, 'task_status');
  for (const status of taskStatusRaw ?? []) {
    if (!TASK_STATUSES.includes(status as TaskStatus)) {
      throw new McpToolError('invalid_arguments', `filters.task_status 含未知取值「${status}」`, {
        hint: `task_status 只能是：${TASK_STATUSES.join(' / ')}`,
      });
    }
  }

  const limit = optionalInteger(raw, 'limit', { min: 1, max: MAX_LIMIT }) ?? DEFAULT_LIMIT;

  return {
    domains: (domainsRaw as Domain[] | undefined) ?? DEFAULT_DOMAINS,
    unitIds: optionalStringArray(raw, 'unit_ids'),
    unitStatus: unitStatusRaw as UnitStatus[] | undefined,
    missionPhase: missionPhaseRaw as MissionPhase[] | undefined,
    taskStatus: taskStatusRaw as TaskStatus[] | undefined,
    characterIds: optionalStringArray(raw, 'character_ids'),
    limit,
  };
}

/** 截断一段（保序、保前 limit 条）。 */
function section<T>(items: readonly T[], limit: number): Section<T> {
  const total = items.length;
  const returned = Math.min(total, limit);
  return {
    returned,
    total,
    truncated: total > returned,
    items: items.slice(0, returned),
  };
}

function matchesUnit(filters: SnapshotFilters, unit: WorldState['units'][number]): boolean {
  if (filters.unitIds && !filters.unitIds.includes(unit.id)) return false;
  if (filters.unitStatus && !filters.unitStatus.includes(unit.status)) return false;
  return true;
}

function matchesMission(filters: SnapshotFilters, mission: WorldState['missions'][number]): boolean {
  if (filters.missionPhase && !filters.missionPhase.includes(mission.phase)) return false;
  return true;
}

function matchesTask(filters: SnapshotFilters, task: CharacterTask): boolean {
  if (filters.taskStatus && !filters.taskStatus.includes(task.status)) return false;
  return true;
}

function matchesCharacter(
  filters: SnapshotFilters,
  character: WorldState['characters'][number]
): boolean {
  if (filters.characterIds && !filters.characterIds.includes(character.id)) return false;
  return true;
}

/**
 * 画像表 → 池名 的索引（画像键 → 它标注的池；没标池的记录不进索引）。
 *
 * why 现读现算、不缓存：登记表是慢变事实，但缓存要管失效（多处写入口）—— 快照是只读投影，
 * 一次读一份就够（表有条数上限，见 core/capability 的 MAX_CAPABILITY_RECORDS）。
 * why 读不出来不抛错：这张表是**附加**投影，不是快照的必需数据面 —— 读不出来时池一律 null，
 * 快照的其余各段照常（读口自身已降级为空表，这里再兜一层，防止宿主给的桩抛错）。
 */
function poolIndexOf(host: McpHost): ReadonlyMap<string, string> {
  const store = host.capabilityStore;
  if (!store) return new Map();
  let records: readonly { readonly key: string; readonly pool?: string }[];
  try {
    records = store.load().records;
  } catch {
    return new Map();
  }
  const index = new Map<string, string>();
  for (const record of records) {
    if (record.pool !== undefined && record.pool.length > 0) index.set(record.key, record.pool);
  }
  return index;
}

/**
 * 角色的池：画像键 `<通道>+<模型>`（角色引用某个模型就继承那份画像）→ 池名。
 *
 * why 要通道 + 模型两段：画像键就是这两段拼的（core/capability 的记录形状），只有模型时
 * 同模型可能挂在不同通道的画像上（池不同）—— 按模型单键反查会挑错一条，故不那样猜。
 * 任一段缺（角色没绑 CLI / 没绑模型）⇒ null（角色确实不继承任何画像）。
 */
function poolOfCharacter(
  character: WorldState['characters'][number],
  pools: ReadonlyMap<string, string>,
): string | null {
  const agentKind = character.agentKind;
  const model = character.model;
  if (agentKind === undefined || agentKind === null || agentKind.length === 0) return null;
  if (model === undefined || model === null || model.length === 0) return null;
  return pools.get(`${agentKind}+${model}`) ?? null;
}

/** 角色的在线位：看它的战场单位（缺省即在线；没有单位则 null —— 不编造）。 */

export const worldSnapshotTool: ToolSpec = {
  name: 'stratix_world_snapshot',
  domain: 'world',
  verb: 'snapshot',
  order: 1,
  description: [
    '读取战场现状快照：当前在场的单位（agent）、在办与历史任务、角色名册。',
    '何时用：派单前确认"谁现在空闲"、判断某任务的进展、汇报当前战况。',
    '何时不用：只想看一条任务的细节 —— 用 stratix_task_status；只想看某条编组任务 —— 用 stratix_mission_status。',
    '边界：只读，不改变任何状态。默认只回计数与精简条目（每段最多 limit 条，默认 20、上限 100）；',
    '被截断时 truncated=true 且 returned < total。characters 条目带 model（角色级模型绑定；null = 未绑定）',
    '与 pool（角色继承的 worker 画像所标注的池；null = 没绑模型 / 没有对应画像 / 画像没标池 —— 如实 null，不反推）。',
    '宿主挂了版本发现口时回执带 server 段（@since task_1797448002857_5）：build = 构建指纹'
      + '（部署注入优先，缺省 git 推断；拿不到 = unknown）、started_at = 进程启动时刻（epoch ms）、'
      + 'tool_count = 注册表件数；没挂这个口 ⇒ 回执不发 server 键。',
    'filters.domains 含 notices 时返回拒因/事件通知投影（level/text/source/created_at/expires_at），',
    '只含未过期项（expiresAt 已过期的自动滤除，source 缺省回 null）；notices 不在缺省四段里，要显式指定。',
    '不返回角色人设全文与任务输出全文。错误：invalid_arguments（过滤器取值非法）。',
    '读的是**驾驶面那本副本**（缺省默认沙盒 wsp_sandbox）的现状：界面切副本 / 退大厅不再改这份快照（notices 段是进程级通知，不分副本）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      filters: {
        type: 'object',
        description: '要哪几段、看哪些对象、每段最多几条。缺省 = 全部四段、每段 20 条。',
        properties: {
          domains: {
            type: 'array',
            items: { type: 'string', enum: [...DOMAINS] },
            description:
              '要哪几段。缺省 = 既有四段（units/missions/tasks/characters）；' +
              'notices（拒因/事件通知，只含未过期项）要显式指定。',
          },
          unit_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '只看这些单位。',
          },
          unit_status: {
            type: 'array',
            items: { type: 'string', enum: [...UNIT_STATUSES] },
            description: '只看这些忙闲状态的单位。',
          },
          mission_phase: {
            type: 'array',
            items: { type: 'string', enum: [...MISSION_PHASES] },
            description: '只看这些相位的编组任务。',
          },
          task_status: {
            type: 'array',
            items: { type: 'string', enum: [...TASK_STATUSES] },
            description: '只看这些相位的角色任务。',
          },
          character_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '只看这些角色。',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_LIMIT,
            default: DEFAULT_LIMIT,
            description: '每段最多返回几条。',
          },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments'],
  readOnly: true,
  handler: (args, host) => {
    const filters = readFilters(args);
    const state = readWorldState(host);

    const data: Record<string, unknown> = { taken_at: Date.now() };
    const totals: Record<string, number> = {};

    // 服务端版本段（@since task_1797448002857_5）：宿主挂了 serverIdentity 端口才发 ——
    //   外部 agent 由此一次看清「哪个构建 / 何时起 / 几件工具」，不必翻日志猜版本。
    //   纯投影：端口缺席 ⇒ 不发 server 键（回执形状与此前逐字一致）；三字段全部非 null 兜底
    //   （build 拿不到 ⇒ 'unknown'，与 /api/health 的 version 同口径）—— compact 投影丢 null
    //   值键，挂了端口却丢字段等于版本面时有时无。不进 totals（totals 只记被请求的段）。
    const identity = host.serverIdentity?.();
    if (identity) {
      data.server = {
        build: identity.buildId ?? 'unknown',
        started_at: identity.startedAt,
        tool_count: identity.toolCount,
      };
    }

    if (filters.domains.includes('units')) {
      const units = state.units.filter((unit) => matchesUnit(filters, unit));
      const built = section(units, filters.limit);
      totals.units = built.total;
      data.units = {
        returned: built.returned,
        total: built.total,
        truncated: built.truncated,
        items: built.items.map((unit) => ({
          id: unit.id,
          name: unit.name,
          status: unit.status,
          online: unit.online !== false,
          character_id: unit.characterId ?? null,
          mission_id: unit.missionId ?? null,
        })),
      };
    }

    if (filters.domains.includes('missions')) {
      const missions = state.missions.filter((mission) => matchesMission(filters, mission));
      const built = section(missions, filters.limit);
      totals.missions = built.total;
      data.missions = {
        returned: built.returned,
        total: built.total,
        truncated: built.truncated,
        items: built.items.map((mission) => ({
          id: mission.id,
          title: mission.title,
          phase: mission.phase,
          priority: missionPriorityOf(mission),
          unit_count: mission.unitIds.length,
        })),
      };
    }

    if (filters.domains.includes('tasks')) {
      const tasks = (state.tasks ?? []).filter((task) => matchesTask(filters, task));
      const built = section(tasks, filters.limit);
      totals.tasks = built.total;
      data.tasks = {
        returned: built.returned,
        total: built.total,
        truncated: built.truncated,
        items: built.items.map((task) => ({
          id: task.id,
          character_id: task.characterId,
          status: task.status,
          created_at: task.createdAt,
          summary: truncateText(task.output.trim() || task.prompt.trim(), TASK_SUMMARY_MAX),
        })),
      };
    }

    if (filters.domains.includes('characters')) {
      const characters = state.characters.filter((character) => matchesCharacter(filters, character));
      const built = section(characters, filters.limit);
      const pools = poolIndexOf(host);
      totals.characters = built.total;
      data.characters = {
        returned: built.returned,
        total: built.total,
        truncated: built.truncated,
        items: built.items.map((character) => ({
          id: character.id,
          name: character.name,
          agent_kind: character.agentKind ?? null,
          model: character.model ?? null,
          // 池：worker 画像上的标注（纯投影，没标 / 查不到 ⇒ null）。
          pool: poolOfCharacter(character, pools),
          level: character.level,
          online: characterOnline(state, character.id),
        })),
      };
    }

    // notices 投影（@since task_1797178408926_16）：拒因对外可见 —— WS 推流面已有 notices，
    //   MCP 面此前不投影，外部 driver/自动化看不到拒因 Notice，观测面对称性缺口在此补齐。
    //   只读现算：过期项按 expiresAt 当场滤除（core 只在写入时剪枝，读取时刻可能仍有未剪的过期项），
    //   不新增第二套 notice 存储；顺序沿用 WorldState.notices 既有顺序（新在前，core 前置插入）。
    if (filters.domains.includes('notices')) {
      const now = Date.now();
      const alive = (state.notices ?? []).filter((notice) => notice.expiresAt > now);
      const built = section(alive, filters.limit);
      totals.notices = built.total;
      data.notices = {
        returned: built.returned,
        total: built.total,
        truncated: built.truncated,
        items: built.items.map((notice) => ({
          level: notice.level,
          text: notice.text,
          // source 可选（core 未标注来源时不编造）—— 与 units.character_id 同口径回 null。
          source: notice.source ?? null,
          created_at: notice.createdAt,
          expires_at: notice.expiresAt,
        })),
      };
    }

    // totals 只含被请求的段（没要的那段连计数都不给 —— 少给即少占上下文）。
    data.totals = totals;

    return toToolResult({ ok: true, data });
  },
};
