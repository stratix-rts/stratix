/**
 * 文件职责：`stratix_usage_list`（SAC L2 · v1.60）—— usage 域的工具组：外部 agent 由此读
 *   **token 用量台账**（谁 / 哪个实例 / 哪条任务花了多少 token），定位烧 token 的热点。
 * 输入：day? / limit? / instance_id? / group_by?（全可选）。
 * 输出：总计 + 三维分组（instance / character / task）—— **只回聚合**，不回事件级明细
 *   （明细在账目文件里，事件行带 taskId/round/tokens，对模型没有再读的价值）。
 * 禁止事项：
 *   1. 回事件级明细 —— 聚合是唯一出口（limit 只作用于组条目，token-only 红线）；
 *   2. 碰 costUsd —— 账目只记 token（成本换算不是本工具的职责）；
 *   3. 自己开文件读账本 —— 账目落盘在 service 进程（`<dataDir>/usage/`），读面只经
 *      `host.readUsageLedger` 端口（与 readSessions 同款纪律）；
 *   4. 编造缺维 —— join 不上任务索引（stdio 等宿主 / 索引缺维）就如实归 `'(unknown)'`。
 */

import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';
import { optionalEnum, optionalInteger, optionalString } from '../args';
import {
  USAGE_UNGROUPED_KEY,
  usageDayKey,
  type UsageEvent,
} from '../../../core/usage/usage-extract';
import {
  summarizeUsageByDimensions,
  type UsageLedgerPortEvents,
} from '../../../app/services/usage-reading';
import { scopeOf } from '../../../core/project/entity-scope';

/** 组条目数上限（与 session_list 同款：默认 20、上限 100 —— 组再多也是截断，不无限吐）。 */
const DEFAULT_GROUP_LIMIT = 20;
const MAX_GROUP_LIMIT = 100;

/** group_by 词表（三维）。 */
const GROUP_BY_KINDS = ['instance', 'character', 'task'] as const;
type GroupByKind = (typeof GROUP_BY_KINDS)[number];

/** day 参数的形状校验（YYYY-MM-DD；不是日期就 invalid_arguments —— 不悄悄当「没传」）。 */
function requireDayKey(args: Readonly<Record<string, unknown>>): string | null {
  const day = optionalString(args, 'day');
  if (day === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new McpToolError('invalid_arguments', `day 不是合法的日期键：${day}`, {
      hint: 'day 用本地日期 YYYY-MM-DD（如 2026-12-14）；不传 = 聚合全部天',
    });
  }
  return day;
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
    '读取 token 用量台账（聚合）：总计 + 按实例 / 角色 / 任务的三维分组，定位烧 token 的热点。',
    '何时用：想知道「这几天 token 花在哪儿」—— 哪个实例 / 哪个角色 / 哪条任务用量最大、缓存命中怎么样；',
    '接了 mission token 预算之后想核对实际消耗。',
    '何时不用：看编组任务的预估余额 —— 用 stratix_copilot_status（mission token 预算段）；',
    '看单条任务的结果与产出 —— 用 stratix_task_result / stratix_task_status。',
    '边界：只读聚合，不回事件级明细；只记 token（不涉成本）；day 是本地日期 YYYY-MM-DD（不传 = 全部天），',
    'instance_id 缺省按沙盒归一（wsp_sandbox），group_by 选定分组维（默认 instance），组条目默认 20、上限 100，',
    '超额按组键码位序截断并带 truncated；join 不上任务索引的维度如实归 (unknown)。',
    '错误：invalid_arguments（day 不是 YYYY-MM-DD / limit 越界 / group_by 词表外）/ internal_error（本进程没有账目读口 —— 未接 readUsageLedger 端口，或账目读不出来）。',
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
        description: '每组最多返回几条组（默认 20，上限 100；超出截断并带 truncated）。',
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
        description: '分组维：instance（默认）/ character（角色）/ task（任务单）。',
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
    const dayFiltered =
      day === null
        ? joined.events
        : joined.events.filter((event) => usageDayKeyOf(event) === day);
    const scoped = filterByInstance(
      dayFiltered.map((event) => ({
        event,
        instanceId: joined.taskIndex.get(event.taskId)?.instanceId ?? null,
      })),
      instanceId ?? null,
    );
    const events = scoped.map((entry) => entry.event);
    const report = summarizeUsageByDimensions(events, joined.taskIndex);
    const total = {
      count: report.count,
      total_input: report.totalInput,
      total_cached: report.totalCached,
      total_output: report.totalOutput,
      cached_ratio: report.cachedRatio,
    };
    const groups = report.groups.filter((group) => group.kind === groupBy);
    const truncated = groups.length > limit;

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
        // 查法引导：换维再看（组键码位序截断 —— 顶部组就是用量最大的组）。
        next:
          groups.length > 0
            ? {
                tool: 'stratix_usage_list',
                args: {
                  group_by: groupBy === 'instance' ? 'character' : 'task',
                  ...(day !== null ? { day } : {}),
                },
                hint: '换一个分组维看同一份账目（instance → character → task）；截断时前几条就是用量最大的组',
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

/** 事件 → 本地日键（账目落账的归天口径 —— usageDayKey 同一份逻辑，本地时区 YYYY-MM-DD）。 */
const usageDayKeyOf = (event: UsageEvent): string => usageDayKey(event.at);
