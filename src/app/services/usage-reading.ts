/**
 * 文件职责：usage 账目的多维聚合读口（SAC L2 · usage 域）—— 纯函数聚合 + 生产读口构造。
 *
 * 分层（与 token-only 前哨一致，SAC 红线）：
 * - 聚合是**纯函数**（summarizeUsageByDimensions / summarizeUsageByDay）：事件 + 任务索引进，
 *   维度分组报告出 —— 零 IO，`stratix_usage_list` 工具层（`src/stratix-gateway/mcp/tools/usage.ts`）
 *   直接复用它做按天聚合与逐日序列。
 * - 生产读口（createUsageLedgerReader）：账目走既有 L2 薄封装（`usage-ledger-node` 的
 *   createUsageLedger(...).readAll()），任务索引走任务结果服务（TaskResultService）的 list 翻页 ——
 *   join 的数据面从结果信封（自带 taskId / characterId / instanceId）直接拿全，不必再回查任务本体。
 * - **只读**：本文件没有任何写路径 —— 账目由任务收尾链路（task-service / wake-adapter 的 usage 捕获）
 *   落账，本读口只消费。token-only（不碰 costUsd）。
 *
 * 维度（@since task_1797270333466_103 R2）：
 *   - instance / character / task：既有三维（行为逐字不变 —— 缺省 kinds 就是这三维）。
 *   - **project**（新增）：逻辑项目维 —— 两跳 join：任务信封的 instanceId → 实例注册表
 *     （`<dataDir>/workspaces.json`）条目的 projectId；任一跳缺 ⇒ 归 '(unknown)'（不猜）。
 *     why 不复用 scopeOf：scopeOf（`src/core/project/entity-scope.ts`）管的是**物理副本**的
 *     COALESCE 归属（instanceId ?? DEFAULT_INSTANCE_ID），不是逻辑项目 id
 *     （后者住 `ProjectInstanceView.projectId`，`src/core/types.ts:1386`）—— 两套口径不混用。
 *   - **pool**（新增，@since task_1797381363436_13）：worker 池维 —— 事件自带 `pool` 字段
 *     （挂接点从 `plan.worker.pool` 补给；旧账目行没有 ⇒ 归 '(unknown)'）。**零 join**：池名就在事件上，
 *     不回查任务索引，也不回查登记表 —— 与 core 聚合的 `byPool` 同一把尺（同一个 USAGE_UNGROUPED_KEY）。
 *   - **逐日序列**（新增）：summarizeUsageByDay 按天逐桶聚合（每桶 total + 按维拆分），
 *     桶数上限沿用 limit 纪律（默认 20 / 上限 100），超限截断；无数据日给**空桶**（count 0 / 合计 0），
 *     不编造、不静默吞掉断档日。
 */

import path from 'path';

import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../core/types';
import {
  cachedRatioOf,
  usageDayKey,
  USAGE_UNGROUPED_KEY,
  type UsageEstimate,
  type UsageEvent,
} from '../../core/usage/usage-extract';

import { createNodeAtlasWorkspaceStore } from './persistence/atlas-workspace-node';
import { DEFAULT_SANDBOX_PROJECT_ID } from './persistence/default-sandbox';
import { createUsageLedger } from './usage-ledger-node';

// ============================================================================
// 任务索引（三维 join 的数据面 —— 从任务结果信封拿，缺维如实归 '(unknown)'）
// ============================================================================

/**
 * 任务索引条目（信封维度：taskId → character / instance / project 的 join 键）。
 *
 * `projectId`（@since task_1797270333466_103 R2）：逻辑项目 id —— **可选**：
 * 实例注册表里查得到该实例才有（查不到 = 该键整体缺席 ⇒ 聚合侧归 '(unknown)'，不编造）。
 * why 可选而不是 `string | null`：既有索引条目（无 projectId）与「查得到但为空」要分得开 ——
 * 前者是「没这条事实」，后者是「事实是空」；缺席键让 join 不上这件事在数据面上就看得见。
 */
export interface UsageTaskIndexEntry {
  readonly characterId: string | null;
  readonly instanceId: ProjectInstanceId | null;
  /** 逻辑项目 id（实例注册表查得着才有；缺席 ⇒ project 维归 '(unknown)'）。 */
  readonly projectId?: string | null;
}

/** 实例 → 逻辑项目 的映射（instanceId → projectId；注册表读口）。 */
export type UsageInstanceProjectIndex = ReadonlyMap<string, string>;

export type UsageTaskIndex = ReadonlyMap<string, UsageTaskIndexEntry>;

/** 任务结果服务 list 的返回页形状（信封字段按名读 —— 结构化子集，便于测试桩）。 */
export interface UsageTaskResultPageLike {
  readonly tasks: ReadonlyArray<{
    readonly taskId: string;
    readonly characterId: string | null;
    readonly instanceId: string | null;
  }>;
  readonly nextCursor?: string | null;
}

/** 任务结果服务 list 的入参形状（只读视图过滤）。 */
export interface UsageTaskResultsListArgsLike {
  readonly view: 'done' | 'failed';
  readonly limit: number;
  readonly cursor?: string;
}

/**
 * 任务结果端口（信封翻页口）：只要求 `list` 一个成员 —— 结构化类型够用，不绑死具体 service 类型，
 * 便于测试桩与懒装配（调用点不传 ⇒ 不建索引，聚合的 character / instance 维全归 '(unknown)'，零硬失败）。
 */
export interface UsageTaskResultsPort {
  readonly list: (
    args: UsageTaskResultsListArgsLike,
  ) => Promise<UsageTaskResultPageLike>;
}

/** 翻页上限（与 token history 读口同量级：索引条数有界，账目再大也不放大内存）。 */
const MAX_INDEX_TASKS = 500;

/** 建索引的选项（@since R2：实例 → 项目 的映射可选给 —— 不给则 project 维全归 '(unknown)'）。 */
export interface UsageTaskIndexOptions {
  /** 实例注册表读出来的 instanceId → projectId 映射；不给 / 查不到 ⇒ project 维归 '(unknown)'。 */
  readonly instanceProjects?: UsageInstanceProjectIndex;
}

/**
 * 生产任务索引：任务结果信封翻页（done / failed 两视图）→ taskId → (character, instance[, project]) 映射。
 * 翻页条数封顶（MAX_INDEX_TASKS）；信封缺维（null）原样收 —— 聚合侧归 '(unknown)'，不编造。
 * project 维是**第二跳**（信封只给 instanceId）：注册表里查得到该实例才带上 projectId 键。
 */
export async function buildUsageTaskIndexFromResults(
  taskResults: UsageTaskResultsPort,
  options: UsageTaskIndexOptions = {},
): Promise<UsageTaskIndex> {
  const instanceProjects = options.instanceProjects;
  const index = new Map<string, UsageTaskIndexEntry>();
  for (const view of ['done', 'failed'] as const) {
    let cursor: string | undefined;
    while (index.size < MAX_INDEX_TASKS) {
      const page = await taskResults.list({
        view,
        limit: Math.min(100, MAX_INDEX_TASKS - index.size),
        ...(cursor !== undefined ? { cursor } : {}),
      });
      for (const result of page.tasks) {
        const instanceId = result.instanceId ?? null;
        const projectId = instanceId === null ? undefined : instanceProjects?.get(instanceId);
        index.set(result.taskId, {
          characterId: result.characterId ?? null,
          instanceId,
          // 只在**查得到**时带这个键（查不到 = 没有这条事实，不是「事实是空」）。
          ...(projectId !== undefined ? { projectId } : {}),
        });
      }
      if (!page.nextCursor || page.tasks.length === 0) break;
      cursor = page.nextCursor;
    }
  }
  return index;
}

/**
 * 读实例注册表 → instanceId → projectId 映射（project 维的第二跳数据面）。
 *
 * 数据面 = `<dataDir>/workspaces.json`（实例注册表落盘处，见
 * `src/app/services/persistence/atlas-workspace-node.ts`）—— 同一份注册表，大厅卡片与本读口同源。
 * 默认沙盒（`wsp_sandbox`）**不在** workspaces.json 里（落盘时过滤掉了，见 atlas-instance-service 的 persist），
 * 但它的项目 id 是注册表恒定事实（`DEFAULT_SANDBOX_PROJECT_ID`）—— 按事实补齐，不是编造。
 * 注册表文件缺失 / 坏 ⇒ 只有默认沙盒那条（其余实例 join 不上 ⇒ project 维归 '(unknown)'）。
 */
export function loadUsageInstanceProjects(dataDir: string): UsageInstanceProjectIndex {
  const index = new Map<string, string>();
  const store = createNodeAtlasWorkspaceStore(path.join(dataDir, 'workspaces.json'));
  for (const view of store.load()) {
    index.set(view.instanceId, view.projectId);
  }
  index.set(DEFAULT_INSTANCE_ID, DEFAULT_SANDBOX_PROJECT_ID);
  return index;
}

// ============================================================================
// 三维聚合（纯函数）
// ============================================================================

/**
 * 分组维词表（usage 工具面）。
 *
 * `project`（@since task_1797270333466_103 R2）：逻辑项目维（两跳 join，见文件头）。
 * `pool`（@since task_1797381363436_13）：worker 池维 —— 键就是事件上的 `pool` 字段
 *   （**零 join**：池名随事件落账；缺 ⇒ '(unknown)'）。与 core 聚合的 `byPool` 同一把尺
 *   （同一个 USAGE_UNGROUPED_KEY、同一个键值）；core 的 model / day 两维仍是另一套口径，工具面没有这两维。
 * 既有三维的**行为不变**：缺省 kinds 就是这三维，project / pool 组**不会**顺带出现在既有输出里
 * （生产语义零变更 —— 要 project / pool 组必须显式点名）。
 */
export type UsageDimensionKind = 'instance' | 'character' | 'task' | 'project' | 'pool';

/** 既有三维（缺省分组维 —— 逐字不变的那组）。 */
export const USAGE_DEFAULT_DIMENSION_KINDS: readonly UsageDimensionKind[] = [
  'instance',
  'character',
  'task',
];

/** 单组聚合（与 core 的 UsageSummaryGroup 同构 —— kind 换成 usage 工具面的三维词表）。 */
export interface UsageDimensionGroup {
  readonly kind: UsageDimensionKind;
  readonly key: string;
  /** 该组的事件条数（≈ 收尾轮次数）。 */
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
}

/** 聚合报告：总计 + 分组明细（cachedRatio 零事件时定义为 0，不产 NaN —— 与 core 聚合同口径）。 */
export interface UsageDimensionReport {
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
  readonly groups: readonly UsageDimensionGroup[];
}

/** 维分组键（join 不上 ⇒ '(unknown)'，如实缺维 —— 不编造）。 */
function groupKeyOf(
  kind: UsageDimensionKind,
  event: UsageEvent,
  index: UsageTaskIndex,
): string {
  if (kind === 'task') return event.taskId;
  // pool 维零 join：池名就在事件上（没写 ⇒ '(unknown)'，与 core 的 byPool 同一把尺）。
  if (kind === 'pool') return event.pool ?? USAGE_UNGROUPED_KEY;
  const entry = index.get(event.taskId);
  if (kind === 'character') return entry?.characterId ?? USAGE_UNGROUPED_KEY;
  if (kind === 'project') return entry?.projectId ?? USAGE_UNGROUPED_KEY;
  return entry?.instanceId ?? USAGE_UNGROUPED_KEY;
}

/** 聚合选项（@since R2：要出哪些维；缺省 = 既有三维，行为逐字不变）。 */
export interface UsageDimensionOptions {
  /** 要出的分组维（按给定次序出组）；缺省 = instance / character / task。 */
  readonly kinds?: readonly UsageDimensionKind[];
}

/**
 * 多维聚合（纯函数）：事件 + 任务索引进，总计 + 按维分组出。
 * 组间按组键码位序稳定排（快照确定 —— 与 core 聚合的「键名升序」同纪律）；
 * cachedRatio 复用 core 的唯一定义（cachedRatioOf：命中 /（未命中输入 + 命中），零除 ⇒ 0）。
 * 缺省 kinds = 既有三维 ⇒ **既有输出逐字不变**（production 语义零变更）。
 */
export function summarizeUsageByDimensions(
  events: readonly UsageEvent[],
  index: UsageTaskIndex = new Map(),
  options: UsageDimensionOptions = {},
): UsageDimensionReport {
  const scoped = events
    // 预估记录不是消耗（@since task_1797908333930_10）：带 estimate 键的事件跳过 ——
    //   否则「事件条数」会被预估撑大（那条数是班次数，不是派单次数）。
    .filter((event) => event.estimate === undefined)
    .map((event) => ({
      event,
      instanceId: index.get(event.taskId)?.instanceId ?? null,
    }));
  const totalInput = scoped.reduce((sum, entry) => sum + entry.event.inputTokens, 0);
  const totalCached = scoped.reduce((sum, entry) => sum + (entry.event.cachedTokens ?? 0), 0);
  const totalOutput = scoped.reduce((sum, entry) => sum + entry.event.outputTokens, 0);

  const kinds: readonly UsageDimensionKind[] = options.kinds ?? USAGE_DEFAULT_DIMENSION_KINDS;
  const groups: UsageDimensionGroup[] = [];
  for (const kind of kinds) {
    const buckets = new Map<string, { count: number; input: number; cached: number; output: number }>();
    for (const entry of scoped) {
      const key = groupKeyOf(kind, entry.event, index);
      const bucket = buckets.get(key) ?? { count: 0, input: 0, cached: 0, output: 0 };
      bucket.count += 1;
      bucket.input += entry.event.inputTokens;
      bucket.cached += entry.event.cachedTokens ?? 0;
      bucket.output += entry.event.outputTokens;
      buckets.set(key, bucket);
    }
    for (const key of [...buckets.keys()].sort()) {
      const bucket = buckets.get(key);
      if (bucket === undefined) continue;
      groups.push({
        kind,
        key,
        count: bucket.count,
        totalInput: bucket.input,
        totalCached: bucket.cached,
        totalOutput: bucket.output,
        cachedRatio: cachedRatioOf(bucket.input, bucket.cached),
      });
    }
  }
  return {
    count: scoped.length,
    totalInput,
    totalCached,
    totalOutput,
    cachedRatio: cachedRatioOf(totalInput, totalCached),
    groups,
  };
}

// ============================================================================
// 扇出预估 vs 实耗（纯函数 —— @since task_1797908333930_10）
// ============================================================================

/**
 * 一条预估记录（受理面在派单前落的那份）与其后续实耗的对照。
 *
 * why 放同一份报告里：读口要回答的是**同一个问题**的两面 ——
 *   「当时估了多少」与「后来实际花了多少」，中间隔着执行面（那段时间里烧了多少）。
 * 关联靠 taskId（预估与实耗落同一族行，同一 taskId）—— 不引第二本账、不做时间轴对齐。
 */
export interface UsageEstimateItem {
  /** 预估所属的任务号（与实耗同一 taskId）。 */
  readonly taskId: string;
  /** 预估落账那天的日键（与账目文件同名键）。 */
  readonly day: string;
  /** 预计扇出的子 agent 条数。 */
  readonly subagentCount: number;
  /** 条数来源（explicit / prompt_scan / default）。 */
  readonly countSource: UsageEstimate['countSource'];
  readonly cachedHitUnitTokens: number;
  readonly cacheMissUnitTokens: number;
  readonly estimatedCachedHitTokens: number;
  readonly estimatedCacheMissTokens: number;
  /** 保守口径的预估总量（= 未命中档合计）。 */
  readonly estimatedTotalTokens: number;
  /** 该任务的实耗合计（input + cached + output）；还没落账时为 0。 */
  readonly actualTotalTokens: number;
  /** 实耗是否已落账（false = 只看得到预估，还没看到实耗 —— 不拿 0 冒充「实耗是 0」）。 */
  readonly actualFound: boolean;
  /** 实耗 − 预估（正数 = 超出预估）。 */
  readonly deltaTokens: number;
}

/** 预估对照报告（条目 + 总数 + 截断标记）。 */
export interface UsageEstimateReport {
  readonly items: readonly UsageEstimateItem[];
  /** 命中到的预估记录总数（截断前）。 */
  readonly total: number;
  readonly truncated: boolean;
}

/**
 * 预估 vs 实耗对照（**纯函数**）：事件列表 → 逐条预估记录 + 它的实耗。
 *
 * 口径：
 *   - 预估记录 = 带 estimate 键的事件；实耗 = 同一 taskId 的**不带** estimate 键的事件；
 *   - 实耗合计 = inputTokens + cachedTokens + outputTokens（token-only，不折算金额）；
 *   - 排序 = 落账日键升序、同日按 taskId 升序（稳定、可复现）；
 *   - 截断 = 保留**最近**的 N 条（曲线看当下）+ truncated 标记（同逐日序列的纪律）。
 */
export function summarizeUsageEstimates(
  events: readonly UsageEvent[],
  options: {
    readonly maxItems?: number;
    /** 实耗事件的来源集合（缺省 = 与 events 同集；跨天的对照要传「不按天过滤」的那一份）。 */
    readonly actualEvents?: readonly UsageEvent[];
  } = {},
): UsageEstimateReport {
  const maxItems = Math.max(1, options.maxItems ?? DEFAULT_USAGE_SERIES_BUCKETS);
  const actualEvents = options.actualEvents ?? events;
  const actualByTask = new Map<string, number>();
  for (const event of actualEvents) {
    if (event.estimate !== undefined) continue;
    const total = event.inputTokens + (event.cachedTokens ?? 0) + event.outputTokens;
    actualByTask.set(event.taskId, (actualByTask.get(event.taskId) ?? 0) + total);
  }
  const items: UsageEstimateItem[] = [];
  for (const event of events) {
    const estimate = event.estimate;
    if (estimate === undefined) continue;
    const actualTotalTokens = actualByTask.get(event.taskId) ?? 0;
    const actualFound = actualByTask.has(event.taskId);
    items.push({
      taskId: event.taskId,
      day: usageDayKey(event.at),
      subagentCount: estimate.subagentCount,
      countSource: estimate.countSource,
      cachedHitUnitTokens: estimate.cachedHitUnitTokens,
      cacheMissUnitTokens: estimate.cacheMissUnitTokens,
      estimatedCachedHitTokens: estimate.estimatedCachedHitTokens,
      estimatedCacheMissTokens: estimate.estimatedCacheMissTokens,
      estimatedTotalTokens: estimate.estimatedTotalTokens,
      actualTotalTokens,
      actualFound,
      deltaTokens: actualFound ? actualTotalTokens - estimate.estimatedTotalTokens : 0,
    });
  }
  items.sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? -1 : 1;
    return a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0;
  });
  const truncated = items.length > maxItems;
  const kept = truncated ? items.slice(items.length - maxItems) : items;
  return { items: kept, total: items.length, truncated };
}

// ============================================================================
// 逐日序列（纯函数 —— @since task_1797270333466_103 R2）
// ============================================================================

/** 逐日序列的一桶：一天的合计 + 该天按维拆分的组。 */
export interface UsageSeriesBucket {
  /** 本地日期键（YYYY-MM-DD —— 与账目文件名同键，同一把尺）。 */
  readonly day: string;
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
  /** 该天的分组明细（按 options.kinds 拆；无数据日 = 空数组，不编组）。 */
  readonly groups: readonly UsageDimensionGroup[];
}

/** 逐日序列报告（桶按日期升序；truncated 如实报截断）。 */
export interface UsageSeriesReport {
  readonly buckets: readonly UsageSeriesBucket[];
  /** 截断前的桶总数（returned 才是实际给出去的条数）。 */
  readonly totalBuckets: number;
  readonly truncated: boolean;
}

/** 序列选项。 */
export interface UsageSeriesOptions extends UsageDimensionOptions {
  /** 显式要的桶（日期键列表）—— 给了就**只**按它出桶（没数据的天给空桶）。 */
  readonly days?: readonly string[];
  /** 桶数上限（超限截断：保留最近的 N 桶 —— 曲线看当下，不看远古）。 */
  readonly maxBuckets?: number;
}

/** 序列桶数缺省上限（与工具面的 limit 缺省同值：默认 20）。 */
export const DEFAULT_USAGE_SERIES_BUCKETS = 20;

/** 日期键形状（与账目文件名同键）。 */
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 日期键合法？ */
export function isUsageDayKey(value: string): boolean {
  return DAY_KEY_RE.test(value);
}

/** 日期键 + 天数偏移（本地时区算术 —— 与 usageDayKey 的本地日口径一致）。 */
function shiftDayKey(dayKey: string, delta: number): string {
  const [year, month, day] = dayKey.split('-').map((part) => Number.parseInt(part, 10));
  const date = new Date(year, month - 1, day + delta);
  const monthText = String(date.getMonth() + 1).padStart(2, '0');
  const dayText = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${monthText}-${dayText}`;
}

/** 闭区间日期序列（升序；两端都是合法日期键才给）。 */
function dayKeyRange(from: string, to: string): string[] {
  const days: string[] = [];
  let cursor = from;
  // 防御：最多 4000 天（~11 年）—— 区间再大也没有意义，且不让死循环吃掉 CPU。
  for (let guard = 0; guard < 4000 && cursor <= to; guard += 1) {
    days.push(cursor);
    cursor = shiftDayKey(cursor, 1);
  }
  return days;
}

/**
 * 序列的桶清单：
 *   - 显式给了 days ⇒ 就按它（去重升序；**没数据的天也给空桶** —— 如实说那天没账，不静默吞掉）；
 *   - 没给 ⇒ 从事件里取最早/最晚两天，**中间的断档日补成空桶**（曲线不断崖式跳空）。
 *     没有事件 ⇒ 一桶都不给（没有日子可谈，不编造空桶充数）。
 */
function resolveSeriesDays(
  eventsByDay: ReadonlyMap<string, readonly UsageEvent[]>,
  requested: readonly string[] | undefined,
): string[] {
  if (requested !== undefined && requested.length > 0) {
    return [...new Set(requested.filter((day) => isUsageDayKey(day)))].sort();
  }
  const present = [...eventsByDay.keys()].sort();
  if (present.length === 0) return [];
  const from = present[0] as string;
  const to = present[present.length - 1] as string;
  return dayKeyRange(from, to);
}

/**
 * 逐日序列聚合（**纯函数**）：事件 + 任务索引进 → 按天逐桶（每桶 total + 按维拆分）。
 *
 * 口径：
 *   - 归天只有一把尺：core 的 usageDayKey（本地时区 YYYY-MM-DD，与落账同键）；
 *   - 无数据日 = **空桶**（count 0 / 合计 0 / cachedRatio 0 / groups 空）—— 如实，不编造；
 *   - 桶数超限 ⇒ 截断（保留最近 N 桶）+ truncated=true（不无限吐）；
 *   - 只回聚合，不回事件级明细（既有红线不变）。
 */
export function summarizeUsageByDay(
  events: readonly UsageEvent[],
  index: UsageTaskIndex = new Map(),
  options: UsageSeriesOptions = {},
): UsageSeriesReport {
  const kinds = options.kinds ?? USAGE_DEFAULT_DIMENSION_KINDS;
  const maxBuckets = Math.max(1, options.maxBuckets ?? DEFAULT_USAGE_SERIES_BUCKETS);
  const eventsByDay = new Map<string, UsageEvent[]>();
  for (const event of events) {
    const day = usageDayKey(event.at);
    const bucket = eventsByDay.get(day);
    if (bucket === undefined) eventsByDay.set(day, [event]);
    else bucket.push(event);
  }
  const days = resolveSeriesDays(eventsByDay, options.days);
  const buckets: UsageSeriesBucket[] = days.map((day) => {
    const report = summarizeUsageByDimensions(eventsByDay.get(day) ?? [], index, { kinds });
    return {
      day,
      count: report.count,
      totalInput: report.totalInput,
      totalCached: report.totalCached,
      totalOutput: report.totalOutput,
      cachedRatio: report.cachedRatio,
      groups: report.groups,
    };
  });
  const truncated = buckets.length > maxBuckets;
  // 截断保留**最近**的 N 桶（曲线看当下）；前面的老桶不返回，但 totalBuckets 如实报总数。
  const kept = truncated ? buckets.slice(buckets.length - maxBuckets) : buckets;
  return { buckets: kept, totalBuckets: buckets.length, truncated };
}

// ============================================================================
// 生产读口构造（组合根接线点 —— context.ts 缺省装配，与 missionTokenHistory 同款）
// ============================================================================

/** createUsageLedgerReader 的入参（账目目录必给；任务结果端口可选 —— 不给则 join 不上）。 */
export interface UsageLedgerReaderOptions {
  readonly dataDir: string;
  readonly taskResults?: UsageTaskResultsPort;
  /**
   * 实例 → 项目 映射（@since R2）；缺省 = 从 `<dataDir>/workspaces.json` 读注册表
   * （默认沙盒按注册表恒定事实补齐）。给了就以给的为准（测试 / 宿主自带注册表时用）。
   */
  readonly instanceProjects?: UsageInstanceProjectIndex;
}

/** 生产读口：账目读全量（tolerant）→ 任务索引翻页 → 交 join 过的事件 + 索引（聚合在工具层）。 */
export interface UsageLedgerReader {
  /**
   * 读全部天的账目事件并 join 任务索引（索引构造失败 ⇒ internal_error，由工具层映射）。
   * 返回 join 过的事件 + 任务索引 —— day / instance 过滤与三维聚合在工具层做（summarizeUsageByDimensions
   * 是纯函数，按入参天的账目再聚一次即可），与 session_list「读口交事件、工具层过滤」同款。
   */
  readonly readUsageLedger: () => Promise<UsageLedgerPortEvents>;
}

/** 读口的返回：join 过的账目事件（带任务索引 join 上的三维）——只读投影，非真相源。 */
export interface UsageLedgerPortEvents {
  readonly events: readonly UsageEvent[];
  readonly taskIndex: UsageTaskIndex;
}

export function createUsageLedgerReader(
  options: UsageLedgerReaderOptions,
): UsageLedgerReader {
  return {
    readUsageLedger: async () => {
      const events = createUsageLedger({ dataDir: options.dataDir }).readAll();
      // project 维的第二跳数据面：实例注册表（读一次即可 —— 注册表是慢变事实）。
      const instanceProjects =
        options.instanceProjects ?? loadUsageInstanceProjects(options.dataDir);
      const index =
        options.taskResults !== undefined
          ? await buildUsageTaskIndexFromResults(options.taskResults, { instanceProjects })
          : new Map<string, UsageTaskIndexEntry>();
      return { events, taskIndex: index };
    },
  };
}
