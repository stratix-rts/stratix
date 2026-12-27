/**
 * 文件职责：**对账孤儿回收建议清单 → 既有 reclaim 执行链**的接线壳（task_1797421491856_15 · §6.3③）。
 *
 * 缝 = restore 对账报告（booted.restore.reconcile）里的 `reclaimSuggestions`（规则③孤儿桶的产物，
 * 已带既有 reclaim 判据的 verdict）。本壳只做三件事，**零判定语义**：
 *   ① 候选转换：只收 `registered === true` 且目录形状合规（managedWorkspaceDirectory 单一事实源
 *      预检一次；真防线仍是执行链本体的删盘防线）的建议 ⇒ 喂给既有 `executeTaskWorkspaceReclaim`；
 *   ② 结果统计：执行链是**全量扫登记处**的（无 onlyTaskIds 入参，本体签名不动），本壳按建议
 *      清单里的 taskId 过滤统计 —— 清单外的既有 reclaim 结果不归本通道，如实不冒领；
 *   ③ 审计留痕：追加一行到 `<dataDir>/workspace-reclaim-audit.jsonl`（与保留工作区回收同文件、
 *      同款 append-only + 200 行轮转口径），行内带 `source: 'reconcile-suggestions'`（来源 =
 *      对账建议清单）与建议条目数。
 *
 * 拒收面（原样留在建议清单里，不删建议文件、不改对账语义）：`registered === false`（登记处外，
 * 既有执行链覆盖不到 —— execute 要求登记处有条目）/ 目录形状不合规 / 执行链判 skip（含
 * unsafe_directory / envelope_not_read 等既有否定判据）—— 全部如实计进 rejected 并留审计。
 *
 * why 经既有执行链而不是自写删除：现场保全（task-artifacts 快照）、形状防线、信封判据、
 *   分支合并判定、登记剪除全是既有链的既有语义，本通道一个字不改（任务红线）。
 *
 * @since task_1797421491856_15
 */

import { promises as fs } from 'fs';
import path from 'path';

import type { TaskStatus } from '@stratix-rts/task-engine';

import type { SqliteDatabaseLike } from '../../app/services/persistence/game-save-dao';
import { CHARACTER_TASKS_TABLE } from '../../app/services/persistence/task-record-dao';
import {
  managedWorkspaceDirectory,
  type TaskWorkspaceRegistryEntry,
} from '../../app/services/task-workspace-lifecycle-node';
import type { TaskWorkspaceReclaimReport , TaskWorkspaceReclaimOptions } from '../../app/services/task-workspace-reclaim';
import { executeTaskWorkspaceReclaim } from '../../app/services/task-workspace-reclaim-node';
import type {
  TaskWorkspaceReclaimSuggestion,
  TaskWorkspaceReconcileReport,
} from '../../app/services/task-workspace-reconcile-node';

/** 审计上限（与对账审计 / 判死通道同一口径：读全部行 → push → slice(-N) → 整写）。 */
const AUDIT_MAX_LINES = 200;

/** 审计文件（与保留工作区回收共用同一份 jsonl —— workspaceReclaimAuditPath 的落点）。 */
function feederAuditPath(dataDir: string): string {
  return path.join(dataDir, 'workspace-reclaim-audit.jsonl');
}

/** 一轮喂入的回执（组合根只打日志用；审计行带同一份计数）。 */
export interface ReconcileSuggestionFeedResult {
  /** 建议清单条数（原样如实）。 */
  readonly suggestionCount: number;
  /** 收进候选喂给既有执行链的条数。 */
  readonly acceptedCount: number;
  /** 拒收条数（未登记 / 形状不合规 / 执行链判 skip —— 原样留在建议清单里）。 */
  readonly rejectedCount: number;
  /** 建议清单内真删成功的条数（按执行链回执统计）。 */
  readonly executedCount: number;
  /** 建议清单内执行失败的条数（执行链已如实给 error）。 */
  readonly failedCount: number;
  /** 审计行是否落了盘（落盘失败不挡主流程，如实透出）。 */
  readonly auditAppended: boolean;
}

/** 喂入选项：db 只用来查任务相位（与对账判据 collectReclaimVerdicts 同款 SQL 口径）。 */
export interface ReconcileSuggestionFeederOptions {
  readonly dataDir: string;
  readonly db: SqliteDatabaseLike;
  /**
   * 时钟（测试可注入）。
   *
   * 必须透传给既有 reclaim 执行链（task_1798151259270_1）：执行链的「信封未读但超过
   * 保留期 ⇒ 照样回收」是一条既有判据（decideWorkspaceReclaim）。本壳若不透传 now，
   * 执行链会退回真实 Date.now() —— 注入了固定时钟的调用方（测试夹具 / 对账窗口）
   * 一旦其锚点加上 retainDays 落进真实过去，判据就从 envelope_not_read 翻成
   * retentionExpired ⇒ 判了该 skip 的建议被真删（信封未读目录被清 = 数据安全线破）。
   */
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
}

/** 任务相位真相源：character_tasks 表一列直读；查不到 ⇒ undefined（判据按 task_not_found 跳）。 */
function getTaskStatusFromDb(db: SqliteDatabaseLike) {
  return (taskId: string): TaskStatus | undefined => {
    try {
      const row = db
        .prepare(`SELECT status FROM ${CHARACTER_TASKS_TABLE} WHERE id = ?`)
        .get(taskId) as { status?: unknown } | undefined;
      return typeof row?.status === 'string' ? (row.status as TaskStatus) : undefined;
    } catch {
      return undefined;
    }
  };
}

/** 目录形状预检（单一事实源 managedWorkspaceDirectory；null = 不在托管根内 ⇒ 拒收）。 */
function directoryIsManaged(dataDir: string, suggestion: TaskWorkspaceReclaimSuggestion): boolean {
  // 形状校验只读 taskId 与 directory 两个字段（实现逐字核实过）——建议条目没有登记条目的
  // 其余字段，这里补一个探针对象（不落盘、不进任何下游）。
  const probe = {
    taskId: suggestion.taskId,
    directory: suggestion.directory,
  } as TaskWorkspaceRegistryEntry;
  return managedWorkspaceDirectory(dataDir, probe) !== null;
}

/** 追加一行审计（append-only，200 行轮转；失败不抛 —— 留痕不挡回收主流程）。 */
async function appendFeederAudit(
  dataDir: string,
  report: TaskWorkspaceReconcileReport,
  reclaim: TaskWorkspaceReclaimReport,
  accepted: readonly TaskWorkspaceReclaimSuggestion[],
  rejected: readonly TaskWorkspaceReclaimSuggestion[],
  rejectedReasons: ReadonlyMap<string, string>,
  executed: readonly string[],
  failed: readonly string[],
  at: number,
): Promise<boolean> {
  const line = JSON.stringify({
    version: 1,
    at: new Date(at).toISOString(),
    // 来源标识：本行来自「对账建议清单」喂入通道（区别于保留工作区回收的逐条行）。
    source: 'reconcile-suggestions',
    sourceNote: '跨重启对账孤儿回收建议清单（规则③）→ 既有 reclaim 执行链',
    suggestionCount: report.reclaimSuggestions.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    rejected: rejected.map((item) => ({
      taskId: item.taskId,
      reason: rejectedReasons.get(item.taskId) ?? item.reason,
    })),
    executedCount: executed.length,
    failedCount: failed.length,
    executed: [...executed],
    failed: [...failed],
    // 如实留痕：既有执行链是全量扫登记处的，清单外的条目它可能也动了 —— 那些结果
    // 不归本通道统计，这里只把扫描规模记下来供对账。
    registryScanned: reclaim.items.length,
    window: {
      reconcileStartedAt: new Date(report.startedAt).toISOString(),
      reconcileFinishedAt: new Date(report.finishedAt).toISOString(),
    },
  });
  const auditPath = feederAuditPath(dataDir);
  try {
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    let existing: string[] = [];
    try {
      existing = (await fs.readFile(auditPath, 'utf8'))
        .split('\n')
        .filter((row) => row.length > 0);
    } catch {
      existing = [];
    }
    const next = [...existing, line].slice(-AUDIT_MAX_LINES);
    await fs.writeFile(auditPath, `${next.join('\n')}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 把对账建议清单喂进既有 reclaim 执行链。
 *
 * 清单为空 ⇒ 零动作直接返回（审计也不追加 —— 没有建议就没有本通道的一轮）。
 * 全程 no-throw：调用方（组合根）在 restore 对账 `.then` 里 void 调用，失败只日志。
 */
export async function feedReconcileSuggestions(
  report: TaskWorkspaceReconcileReport,
  options: ReconcileSuggestionFeederOptions
): Promise<ReconcileSuggestionFeedResult> {
  const logger = options.logger ?? ((): void => undefined);
  const suggestions = report.reclaimSuggestions;
  if (suggestions.length === 0) {
    return {
      suggestionCount: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      executedCount: 0,
      failedCount: 0,
      auditAppended: false,
    };
  }

  // ① 候选转换：registered + 目录形状合规才收；其余原样留在建议清单里（本壳不改建议文件）。
  const accepted: TaskWorkspaceReclaimSuggestion[] = [];
  const rejected: TaskWorkspaceReclaimSuggestion[] = [];
  const rejectedReasons = new Map<string, string>();
  for (const suggestion of suggestions) {
    const ok = suggestion.registered && directoryIsManaged(options.dataDir, suggestion);
    if (ok) {
      accepted.push(suggestion);
    } else {
      rejected.push(suggestion);
      rejectedReasons.set(
        suggestion.taskId,
        suggestion.registered ? 'unsafe_directory' : 'registry_missing'
      );
    }
  }

  let reclaim: TaskWorkspaceReclaimReport | null = null;
  const executed: string[] = [];
  const failed: string[] = [];
  if (accepted.length > 0) {
    // ② 既有执行链原样跑（现场保全 / 形状防线 / 信封判据 / 分支合并判定 / 登记剪除全在本体内）。
    //    链是全量扫登记处的：清单外条目的处置结果不归本通道 —— 统计只认建议清单内的 taskId。
    //    now 必须透传（单一时钟源）：不透传 ⇒ 执行链用真实时钟算保留期，注入时钟的
    //    「信封未读 ⇒ skip」会被真实过去的保留期翻案成回收 ⇒ 目录被误删（task_1798151259270_1）。
    const reclaimOptions: TaskWorkspaceReclaimOptions = {
      dataDir: options.dataDir,
      getTaskStatus: getTaskStatusFromDb(options.db),
      now: options.now,
      logger,
    };
    reclaim = await executeTaskWorkspaceReclaim(reclaimOptions);
    const suggestionIds = new Set(accepted.map((item) => item.taskId));
    const seenInChain = new Set<string>();
    for (const item of reclaim.items) {
      seenInChain.add(item.taskId);
      if (!suggestionIds.has(item.taskId)) continue;
      if (item.executed === true) executed.push(item.taskId);
      else if (item.executed === false) failed.push(item.taskId);
      else {
        // skip ⇒ 拒收面：回填的仍是原建议（本壳不改建议形状），原因码取执行链给的。
        const original = accepted.find((candidate) => candidate.taskId === item.taskId);
        if (original) {
          rejected.push(original);
          rejectedReasons.set(item.taskId, item.reason);
        }
      }
    }
    // 执行链判 skip 的建议（unsafe_directory / envelope_not_read / active_lease …）
    // 也算拒收面：原样留在建议清单里，如实计进 rejected（原因码取执行链给的）。
    const settled = new Set([...executed, ...failed]);
    for (const suggestion of accepted) {
      if (!settled.has(suggestion.taskId) && !seenInChain.has(suggestion.taskId)) {
        rejected.push(suggestion);
        rejectedReasons.set(suggestion.taskId, 'registry_missing');
      }
    }
  } else {
    // 清单全被拒 ⇒ 不调执行链（零写动作），全部原样留在建议清单里。
    rejected.push(...accepted);
  }

  // ③ 审计留痕（有建议就有审计行 —— 含空执行轮，计数即真相）。
  const auditAppended = await appendFeederAudit(
    options.dataDir,
    report,
    reclaim ?? {
      mode: 'execute',
      retentionDays: 0,
      items: [],
      reclaimable: 0,
      skipped: 0,
      reclaimed: 0,
      failed: 0,
      branchesDeleted: 0,
    },
    accepted,
    rejected,
    rejectedReasons,
    executed,
    failed,
    (options.now ?? Date.now)()
  );
  logger(
    `[reconcile-suggestion-feeder] 建议清单 ${suggestions.length} 条：收 ${accepted.length} / 拒 ${rejected.length}` +
      ` / 真删 ${executed.length} / 失败 ${failed.length}（审计${auditAppended ? '已追加' : '未落盘'}）`
  );
  return {
    suggestionCount: suggestions.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    executedCount: executed.length,
    failedCount: failed.length,
    auditAppended,
  };
}
