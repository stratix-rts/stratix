/**
 * 未并回交付只读清单（`stratix_unmerged_deliveries`）的**请求契约**与处置过滤口径。
 *
 * 边界（合同）：本文件只承载「跨进程说话用的」类型、常量与纯函数 —— 零 IO、零 git、零探针。
 * 判「并回没有」的活仍在 gateway 侧（`src/stratix-gateway/mcp/tools/governance.ts`：
 * `git merge-base --is-ancestor` 探针）；这里只定义**请求形状**与「调用方点名排除哪些条目」
 * 这一条纯口径。
 *
 * why 单独起一份契约（@since task_1797566363937_40）：清单的请求参数此前只活在工具本地的
 * JSON Schema 里，跨进程调用方拿不到一份可引用的请求类型 —— 「处置过滤」这类参数一旦只写在
 * 工具本地，调用方与实现方就会各写各的字段名（同一件事两个口径）。
 *
 * @since task_1797566363937_40
 */

/** 单次清单条数缺省值（与工具本地的缺省同源）。 */
export const UNMERGED_DELIVERIES_DEFAULT_LIMIT = 50;

/** 单次清单条数上限（并回判定是每条一次 git 探针，不给无界调用留口子）。 */
export const UNMERGED_DELIVERIES_MAX_LIMIT = 200;

/**
 * 未并回交付清单的**请求形状**（字段全可选 —— 缺省行为 = 不带键的现状）。
 *
 * 处置过滤（`excluded_task_ids`）：调用方已经处置过（已废弃 / 已并回 / 已忽略）的任务号列进来，
 * 这些条目不进清单 —— 清单只回「还需要人裁决的悬空交付」，不逼调用方每轮重新 triage 同一批条目。
 *
 * 两条不变式（工具侧与这里同源）：
 * - 空数组 = 不带键（不过滤）；
 * - 不带键 = 逐字节维持现状（回执里连 `excluded_count` 这个键都没有）。
 */
export interface UnmergedDeliveriesRequest {
  /** 项目实例 id（副本）；缺省用当前活跃副本。 */
  readonly instance_id?: string;
  /** 单页条数上限（1..200，缺省 50）。 */
  readonly limit?: number;
  /** 分页游标：上一次回包的 next_cursor 原样传回。 */
  readonly cursor?: string;
  /** 只列完成时间晚于该毫秒时间戳的（不含等于）。 */
  readonly completed_after?: number;
  /** 只列完成时间不晚于该毫秒时间戳的（含等于）。 */
  readonly completed_before?: number;
  /** 处置过滤：这些任务号的条目不进清单（空数组 = 不带键 = 不过滤）。 */
  readonly excluded_task_ids?: readonly string[];
}

/** 处置过滤的结果：留下的条目 + 本轮被排除的条数（对账用）。 */
export interface UnmergedDeliveriesExclusionResult<T> {
  /** 留在清单里的条目（顺序与传入一致）。 */
  readonly kept: readonly T[];
  /** 本轮被排除的条数（被排除的条目整条不在清单里）。 */
  readonly excludedCount: number;
}

/**
 * 处置过滤的**唯一口径**（纯函数、零 IO）：按 task_id 精确匹配，整条移除。
 *
 * - `excludedTaskIds` 缺省 / 空数组 ⇒ 原样返回（**不过滤**、排除数 0）—— 空数组与不带键同义。
 * - 同一个任务号重复出现只算一次（集合匹配，不按出现次数计）。
 * - 被排除的条目**整条不出现**在清单里（不是打个状态位）：排除事实在 `excludedCount` 里如实报数。
 */
export function filterByExcludedTaskIds<T extends { readonly task_id: string }>(
  entries: readonly T[],
  excludedTaskIds: readonly string[] | undefined,
): UnmergedDeliveriesExclusionResult<T> {
  if (excludedTaskIds === undefined || excludedTaskIds.length === 0) {
    return { kept: entries, excludedCount: 0 };
  }
  const excluded = new Set(excludedTaskIds);
  const kept: T[] = [];
  let excludedCount = 0;
  for (const entry of entries) {
    if (excluded.has(entry.task_id)) {
      excludedCount += 1;
      continue;
    }
    kept.push(entry);
  }
  return { kept, excludedCount };
}
