/**
 * 文件职责：`stratix_usage_list`（SAC L2 · v1.60）—— usage 域的工具组：外部 agent 由此读
 *   **token 用量台账**（谁 / 哪个实例 / 哪个项目 / 哪条任务花了多少 token），定位烧 token 的热点。
 * 输入：day? / limit? / instance_id? / group_by? / series? / days?（全可选）。
 * 输出：总计 + 维度分组（instance / character / task / project）+（series=true 时）逐日序列 ——
 *   **只回聚合**，不回事件级明细（明细在账目文件里，事件行带 taskId/round/tokens，对模型没有再读的价值）。
 * 禁止事项：
 *   1. 回事件级明细 —— 聚合是唯一出口（limit 只作用于组条目 / 序列桶，token-only 红线）；
 *   2. 碰 costUsd —— 账目只记 token（成本换算不是本工具的职责）；
 *   3. 自己开文件读账本 —— 账目落盘在 service 进程（`<dataDir>/usage/`），读面只经
 *      `host.readUsageLedger` 端口（与 readSessions 同款纪律）；
 *   4. 编造缺维 —— join 不上任务索引（stdio 等宿主 / 索引缺维）就如实归 `'(unknown)'`；
 *   5. 金额层 —— 只统计 token（owner 指令：Never 做费用/金额层、不校准价格）。
 *
 * @since task_1797270333466_103 R2：group_by 加 `project` 维（逻辑项目；两跳 join，
 *   join 不上归 '(unknown)'）+ 新增逐日序列输出（series=true / days 显式点桶）。
 * @since task_1797381363436_13：group_by 加 `pool` 维（worker 池）—— 键就是账目事件上的 `pool` 字段
 *   （零 join，与 core 聚合的 byPool 同一把尺；事件没带池 ⇒ 归 '(unknown)'）。
 *   既有四维的**缺省行为与回执形状逐字不变**：pool 组**只在显式点名 group_by=pool 时出现**。
 */

import {
  isUsageDayKey,
  summarizeUsageByDay,
  summarizeUsageByDimensions,
  summarizeUsageEstimates,
  type UsageLedgerPortEvents,
} from '../../../app/services/usage-reading';
import { scopeOf } from '../../../core/project/entity-scope';
import {
  USAGE_UNGROUPED_KEY,
  usageDayKey,
  type UsageEvent,
} from '../../../core/usage/usage-extract';
import { optionalBoolean, optionalEnum, optionalInteger, optionalString, optionalStringArray } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

/** 组条目数上限（与 session_list 同款：默认 20、上限 100 —— 组再多也是截断，不无限吐）。 */
const DEFAULT_GROUP_LIMIT = 20;
const MAX_GROUP_LIMIT = 100;

/** group_by 词表（五维 —— @since R2 加 project；@since task_1797381363436_13 加 pool）。 */
const GROUP_BY_KINDS = ['instance', 'character', 'task', 'project', 'pool'] as const;
type GroupByKind = (typeof GROUP_BY_KINDS)[number];

/** day 参数的形状校验（YYYY-MM-DD；不是日期就 invalid_arguments —— 不悄悄当「没传」）。 */
function requireDayKey(args: Readonly<Record<string, unknown>>): string | null {
  const day = optionalString(args, 'day');
  if (day === undefined) return null;
  if (!isUsageDayKey(day)) {
    throw new McpToolError('invalid_arguments', `day 不是合法的日期键：${day}`, {
      hint: 'day 用本地日期 YYYY-MM-DD（如 2026-12-14）；不传 = 聚合全部天',
    });
  }
  return day;
}

/**
 * days 参数（@since R2）：显式点的桶（日期键列表）。
 *
 * why 不再要求「必须配 series=true」（mcp-interface-layering-r1 的 day/series 形状归一）：
 *   `days` 本身就是「要逐日序列」的意思 —— 给了桶清单却因为没配 series 被拒，
 *   等于让调用方把同一个意思说两遍；说两遍就有一遍说错的时候（参数给了却被忽略是查不出错的一类坑）。
 *   归一后的口径：**日期只有两种形状** —— `day`（单日过滤，字符串）与 `days`（桶清单，数组），
 *   两者都归到同一个日键词表（YYYY-MM-DD）；`days` 自带逐日序列语义。
 * 非法日期键 ⇒ invalid_arguments（不悄悄当「没传」）。
 */
function explicitSeriesDays(
  args: Readonly<Record<string, unknown>>,
): string[] | undefined {
  const days = optionalStringArray(args, 'days');
  if (days === undefined) return undefined;
  for (const day of days) {
    if (!isUsageDayKey(day)) {
      throw new McpToolError('invalid_arguments', `days 里不是合法的日期键：${day}`, {
        hint: 'days 每一项都是本地日期 YYYY-MM-DD（如 2026-12-14）',
      });
    }
  }
  return days;
}

/** instance 维过滤（缺省 = 全部实例；给了就双边归一后比对 —— 复用 core 的 COALESCE 口径）。 */
function filterByInstance(
  entries: ReadonlyArray<{ readonly event: UsageEvent; readonly instanceId: string | null }>,
  instanceId: string | null,
): Array<{ readonly event: UsageEvent; readonly instanceId: string | null }> {
  if (instanceId === null) return [...entries];
  return entries.filter(
    (entry) => scopeOf(entry.instanceId) === scopeOf(instanceId)
  );
}

/** 工具返回里的一条组（kind / key + 计数与 token 合计）。 */
function groupItem(group: {
  readonly kind: string;
  readonly key: string;
  readonly count: number;
  readonly totalInput: number;
  readonly totalCached: number;
  readonly totalOutput: number;
  readonly cachedRatio: number;
}): Record<string, unknown> {
  return {
    kind: group.kind,
    key: group.key,
    count: group.count,
    total_input: group.totalInput,
    total_cached: group.totalCached,
    total_output: group.totalOutput,
    cached_ratio: group.cachedRatio,
  };
}

export const usageListTool: ToolSpec = {
  name: 'stratix_usage_list',
  domain: 'usage',
  verb: 'list',
  // 清单位次（§2 的条目号只作文档锚点，见 docs/MCP-SPEC.md §2.0）：usage 域新开 ——
  //   插在 copilot_status（10.2）与 registry（11）之间，既有工具之间的相对次序不变。
  order: 10.3,
  description: [
    '读取 token 用量台账（聚合）：总计 + 按实例 / 角色 / 任务 / 项目 / 池的维度分组，定位烧 token 的热点。',
    '何时用：想知道「这几天 token 花在哪儿」—— 哪个实例 / 哪个角色 / 哪个项目 / 哪个池 / 哪条任务用量最大、缓存命中怎么样；',
    '想看逐日曲线（哪天开始烧的）就加 series=true；接了 mission token 预算之后想核对实际消耗。',
    '何时不用：看编组任务的预估余额 —— 用 stratix_copilot_status（mission token 预算段）；',
    '看单条任务的结果与产出 —— 用 stratix_task_result / stratix_task_status。',
    '边界：只读聚合，不回事件级明细；只记 token（不涉成本，不做金额换算）；day 是本地日期 YYYY-MM-DD（不传 = 全部天），',
    'instance_id 缺省按沙盒归一（wsp_sandbox），group_by 选定分组维（默认 instance），组条目默认 20、上限 100，',
    '超额按组键码位序截断并带 truncated；join 不上任务索引的维度如实归 (unknown)。',
    'group_by=pool 按 worker 池分组（键 = 账目事件上的池名，与 stratix_dispatch_policy_get 里的池名同一套写法）；',
    '没带池的旧账目事件如实归 (unknown) —— 不按角色 / 实例反推池。',
    'series=true 时多给一段逐日序列（每桶 = 一天的合计 + 该天按 group_by 维拆分；桶数同样受 limit 约束，超限保留最近的桶并带 truncated）；',
    'days 可显式点桶（日期键列表）—— 给了它就等于要逐日序列，不必再配 series=true（day/series 形状归一）；点到的没数据的天也给空桶（合计 0），不编造也不静默吞掉。',
    'estimates 段（@since task_1797908333930_10）：扇出前成本预估与后续实耗的对照 —— 受理面在派单前估的那份（两档单价 × 扇出条数）与这条任务后来真烧的 token 并排给出来（delta_tokens = 实耗 − 预估，正数 = 超出预估）。预估与实耗落同一本账、同一个 taskId（同一事实源）；本段零命中时不带这个键。',
    '错误：invalid_arguments（day 不是 YYYY-MM-DD / days 不是 YYYY-MM-DD / limit 越界 / group_by 词表外）/ internal_error（本进程没有账目读口 —— 未接 readUsageLedger 端口，或账目读不出来）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      day: {
        type: 'string',
        description:
          '只聚这一天的账目（本地日期 YYYY-MM-DD，与账目文件名同键）；缺省 = 聚合全部天。',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_GROUP_LIMIT,
        default: DEFAULT_GROUP_LIMIT,
        description:
          '每组最多返回几条组（默认 20，上限 100；超出截断并带 truncated）；series 模式下也是序列桶数上限。',
      },
      instance_id: {
        type: 'string',
        description:
          '只看这个项目实例的用量（缺省 / null 归 wsp_sandbox 口径）；不传 = 全部实例。',
      },
      group_by: {
        type: 'string',
        enum: [...GROUP_BY_KINDS],
        default: 'instance',
        description:
          '分组维：instance（默认）/ character（角色）/ task（任务单）/ project（逻辑项目）/ pool（worker 池）。',
      },
      series: {
        type: 'boolean',
        default: false,
        description:
          '要不要多给一段逐日序列（每桶 = 一天的合计 + 该天按 group_by 维拆分）；缺省 = 只要总聚合。',
      },
      days: {
        type: 'array',
        items: { type: 'string' },
        description:
          '逐日序列的桶清单（本地日期 YYYY-MM-DD 列表）；给了它就等于要逐日序列（不必再带 series=true）。点到的没数据的天也给空桶。',
      },
    },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: async (args, host) => {
    const day = requireDayKey(args);
    const limit =
      optionalInteger(args, 'limit', { min: 1, max: MAX_GROUP_LIMIT }) ?? DEFAULT_GROUP_LIMIT;
    const instanceId = optionalString(args, 'instance_id');
    const groupBy = (optionalEnum(args, 'group_by', GROUP_BY_KINDS) ?? 'instance') as GroupByKind;
    const days = explicitSeriesDays(args);
    // days 自带逐日序列语义（day/series 形状归一）：给了桶清单就等于要序列，不必再配 series=true。
    const series = optionalBoolean(args, 'series', false) || days !== undefined;

    const readUsageLedger = host.readUsageLedger;
    if (!readUsageLedger) {
      throw new McpToolError(
        'internal_error',
        '本进程没有 usage 账目读口（未接 readUsageLedger 端口）',
        {
          hint: '账目读口由 service 侧提供（<dataDir>/usage/ + 任务结果索引）；请确认 Stratix service 已在本进程启动',
        },
      );
    }

    // 读口抛错（账目读不出 / 索引翻页失败）⇒ internal_error，如实报、不回空报告。
    let joined: UsageLedgerPortEvents;
    try {
      joined = await readUsageLedger();
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `usage 账目读不出来：${error instanceof Error ? error.message : String(error)}`,
        { hint: '账目文件或任务结果服务异常；确认 service 进程正常后再试' },
      );
    }

    // 过滤 → 聚合（纯函数）：day 过滤按事件的本地日（与落账归天同键），instance 过滤双边归一。
    //   实例过滤**先于**天过滤做两份：一份带天过滤（本次要出的聚合口径），一份不带
    //   （预估 vs 实耗的实耗侧 —— 跨天的活：预估在 D 日落账、实耗在 D+1 日落账，
    //   只按天过滤会把实耗侧切掉，对照就成了「只有预估、没有实耗」）。
    const instanceScopedAll = filterByInstance(
      joined.events.map((event) => ({
        event,
        instanceId: joined.taskIndex.get(event.taskId)?.instanceId ?? null,
      })),
      instanceId ?? null,
    );
    const allScopedEvents = instanceScopedAll.map((entry) => entry.event);
    const events =
      day === null
        ? allScopedEvents
        : allScopedEvents.filter((event) => usageDayKeyOf(event) === day);
    // 扇出预估对照（纯函数）：预估与实耗同账同 taskId，两面并排给出来。
    //   实耗侧用**不按天过滤**的那一份（跨天的活：预估 D 日落账、实耗 D+1 日落账）。
    const estimateReport = summarizeUsageEstimates(events, {
      maxItems: limit,
      actualEvents: allScopedEvents,
    });
    // 只出被选中的那一维（既有三维逐字不变：缺省 group_by=instance 时结果与旧版一致）。
    const report = summarizeUsageByDimensions(events, joined.taskIndex, { kinds: [groupBy] });
    const total = {
      count: report.count,
      total_input: report.totalInput,
      total_cached: report.totalCached,
      total_output: report.totalOutput,
      cached_ratio: report.cachedRatio,
    };
    const groups = report.groups.filter((group) => group.kind === groupBy);
    const truncated = groups.length > limit;

    // 逐日序列（@since R2）：桶 = 一天；桶内按同一 group_by 维拆分；桶数受 limit 约束。
    const seriesReport = series
      ? summarizeUsageByDay(events, joined.taskIndex, {
          kinds: [groupBy],
          ...(days !== undefined ? { days } : {}),
          maxBuckets: limit,
        })
      : null;

    return toToolResult({
      ok: true,
      data: {
        day: day ?? null,
        instance_id: instanceId === undefined ? null : instanceId,
        group_by: groupBy,
        total,
        groups: {
          returned: Math.min(groups.length, limit),
          total: groups.length,
          truncated,
          unknown_key: USAGE_UNGROUPED_KEY,
          items: groups.slice(0, limit).map(groupItem),
        },
        // 逐日序列（只在 series=true 时给；桶 = 一天，没数据的天是空桶，不编造）。
        ...(seriesReport === null
          ? {}
          : {
              series: {
                returned: seriesReport.buckets.length,
                total: seriesReport.totalBuckets,
                truncated: seriesReport.truncated,
                unknown_key: USAGE_UNGROUPED_KEY,
                items: seriesReport.buckets.map((bucket) => {
                  const bucketGroups = bucket.groups.filter((group) => group.kind === groupBy);
                  return {
                    day: bucket.day,
                    count: bucket.count,
                    total_input: bucket.totalInput,
                    total_cached: bucket.totalCached,
                    total_output: bucket.totalOutput,
                    cached_ratio: bucket.cachedRatio,
                    groups: {
                      returned: Math.min(bucketGroups.length, limit),
                      total: bucketGroups.length,
                      truncated: bucketGroups.length > limit,
                      items: bucketGroups.slice(0, limit).map(groupItem),
                    },
                  };
                }),
              },
            }),
        // 扇出预估对照段（@since task_1797908333930_10）：「当时预估 vs 后续实耗」——
        //   预估与实耗落同一本账、同一 taskId，这里把两面并排给出来。
        //   零命中时**连键都不带**（回执形状与旧版逐字不变）。
        ...(estimateReport.total > 0
          ? {
              estimates: {
                returned: estimateReport.items.length,
                total: estimateReport.total,
                truncated: estimateReport.truncated,
                items: estimateReport.items.map((item) => ({
                  task_id: item.taskId,
                  day: item.day,
                  subagent_count: item.subagentCount,
                  count_source: item.countSource,
                  unit_prices: {
                    cached_hit_tokens: item.cachedHitUnitTokens,
                    cache_miss_tokens: item.cacheMissUnitTokens,
                  },
                  estimated_cached_hit_tokens: item.estimatedCachedHitTokens,
                  estimated_cache_miss_tokens: item.estimatedCacheMissTokens,
                  estimated_total_tokens: item.estimatedTotalTokens,
                  actual_total_tokens: item.actualTotalTokens,
                  actual_found: item.actualFound,
                  delta_tokens: item.deltaTokens,
                })),
              },
            }
          : {}),
        // 查法引导：换维再看（组键码位序截断 —— 顶部组就是用量最大的组）。
        next:
          groups.length > 0
            ? {
                tool: 'stratix_usage_list',
                args: {
                  group_by: nextGroupBy(groupBy),
                  ...(day !== null ? { day } : {}),
                  ...(series ? { series: true } : {}),
                },
                hint: '换一个分组维看同一份账目（instance → character → task → project → pool）；截断时前几条就是用量最大的组',
              }
            : {
                tool: 'stratix_usage_list',
                args: {},
                hint: '这个过滤条件下没有账目事件 —— 去掉 day / instance_id 再试，或先跑几条任务',
              },
      },
    });
  },
};

/** 下一轮该看哪一维（instance → character → task → project → pool 轮转 —— 换维查法引导）。 */
function nextGroupBy(current: GroupByKind): GroupByKind {
  switch (current) {
    case 'instance':
      return 'character';
    case 'character':
      return 'task';
    case 'task':
      return 'project';
    case 'project':
      return 'pool';
    default:
      return 'instance';
  }
}

/** 事件 → 本地日键（账目落账的归天口径 —— usageDayKey 同一份逻辑，本地时区 YYYY-MM-DD）。 */
const usageDayKeyOf = (event: UsageEvent): string => usageDayKey(event.at);
