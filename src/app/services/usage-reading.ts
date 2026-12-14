/**
 * 文件职责：usage 账目的三维聚合读口（SAC L2 · usage 域）—— 纯函数聚合 + 生产读口构造。
 *
 * 分层（与 token-only 前哨一致，SAC 红线）：
 * - 聚合是**纯函数**（summarizeUsageByDimensions）：事件 + 任务索引进，三维分组报告出 —— 零 IO，
 *   `stratix_usage_list` 工具层（`src/stratix-gateway/mcp/tools/usage.ts`）直接复用它做按天聚合。
 * - 生产读口（createUsageLedgerReader）：账目走既有 L2 薄封装（`usage-ledger-node` 的
 *   createUsageLedger(...).readAll()），任务索引走任务结果服务（TaskResultService）的 list 翻页 ——
 *   三维 join 的数据面从结果信封（自带 taskId / characterId / instanceId）直接拿全，不必再回查任务本体。
 * - **只读**：本文件没有任何写路径 —— 账目由任务收尾链路（task-service / wake-adapter 的 usage 捕获）
 *   落账，本读口只消费。token-only（不碰 costUsd）。
 */

import {
  cachedRatioOf,
  USAGE_UNGROUPED_KEY,
  type UsageEvent,
} from '../../core/usage/usage-extract';
import type { ProjectInstanceId } from '../../core/types';
import { createUsageLedger } from './usage-ledger-node';

// ============================================================================
// 任务索引（三维 join 的数据面 —— 从任务结果信封拿，缺维如实归 '(unknown)'）
// ============================================================================

/** 任务索引条目（信封三维：taskId → character / instance 的 join 键）。 */
export interface UsageTaskIndexEntry {
  readonly characterId: string | null;
  readonly instanceId: ProjectInstanceId | null;
}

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

/**
 * 生产任务索引：任务结果信封翻页（done / failed 两视图）→ taskId → (character, instance) 映射。
 * 翻页条数封顶（MAX_INDEX_TASKS）；信封缺维（null）原样收 —— 聚合侧归 '(unknown)'，不编造。
 */
export async function buildUsageTaskIndexFromResults(
  taskResults: UsageTaskResultsPort,
): Promise<UsageTaskIndex> {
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
        index.set(result.taskId, {
          characterId: result.characterId ?? null,
          instanceId: result.instanceId ?? null,
        });
      }
      if (!page.nextCursor || page.tasks.length === 0) break;
      cursor = page.nextCursor;
    }
  }
  return index;
}

// ============================================================================
// 三维聚合（纯函数）
// ============================================================================

/** 分组维词表（usage 工具面的三维 —— 与 core 聚合的 model/day/pool 是两套口径，见工具 description）。 */
export type UsageDimensionKind = 'instance' | 'character' | 'task';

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
  const entry = index.get(event.taskId);
  if (kind === 'character') return entry?.characterId ?? USAGE_UNGROUPED_KEY;
  return entry?.instanceId ?? USAGE_UNGROUPED_KEY;
}

/**
 * 三维聚合（纯函数）：事件 + 任务索引进，总计 + instance / character / task 三维分组出。
 * 组间按组键码位序稳定排（快照确定 —— 与 core 聚合的「键名升序」同纪律）；
 * cachedRatio 复用 core 的唯一定义（cachedRatioOf：命中 /（未命中输入 + 命中），零除 ⇒ 0）。
 */
export function summarizeUsageByDimensions(
  events: readonly UsageEvent[],
  index: UsageTaskIndex = new Map(),
): UsageDimensionReport {
  const scoped = events.map((event) => ({
    event,
    instanceId: index.get(event.taskId)?.instanceId ?? null,
  }));
  const totalInput = scoped.reduce((sum, entry) => sum + entry.event.inputTokens, 0);
  const totalCached = scoped.reduce((sum, entry) => sum + (entry.event.cachedTokens ?? 0), 0);
  const totalOutput = scoped.reduce((sum, entry) => sum + entry.event.outputTokens, 0);

  const kinds: readonly UsageDimensionKind[] = ['instance', 'character', 'task'];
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
// 生产读口构造（组合根接线点 —— context.ts 缺省装配，与 missionTokenHistory 同款）
// ============================================================================

/** createUsageLedgerReader 的入参（账目目录必给；任务结果端口可选 —— 不给则 join 不上）。 */
export interface UsageLedgerReaderOptions {
  readonly dataDir: string;
  readonly taskResults?: UsageTaskResultsPort;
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
      const index =
        options.taskResults !== undefined
          ? await buildUsageTaskIndexFromResults(options.taskResults)
          : new Map<string, UsageTaskIndexEntry>();
      return { events, taskIndex: index };
    },
  };
}
