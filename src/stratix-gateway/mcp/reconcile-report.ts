/**
 * 文件职责：跨重启工作区对账报告的**有界内存快照**（task_1797418339990_4 · §6.3② 只读读口）——
 *   `stratix_reconcile_report` 工具的数据面形状与捕获函数。
 *
 * 输入：restore 对账句柄产出的 `TaskWorkspaceReconcileReport`（app/services/task-workspace-reconcile-node.ts）。
 * 输出：snake_case 的 `ReconcileReportSnapshot`（MCP 回执形状）+ `captureReconcileReportSnapshot`
 *   （逐桶 ≤200 裁最旧）。组合根（stratix-gateway/index.ts）在 restore 对账 `.then` 里调它并持有
 *   最近一份快照，经 McpHost 的 `taskReconcileReport` 可选端口挂给工具。
 * 禁止事项：
 *   1. 工具层零 fs —— 读的就是这份内存快照（审计 jsonl 是判死通道自己的留痕，口径不同，不读）；
 *   2. 不造默认值 —— 尚无对账 ⇒ 快照为 null ⇒ 工具如实报 internal_error；
 *   3. 不改判据 —— 本文件只做形状投影与截断，六桶判定逻辑全在既有判据里（一份口径）。
 *
 * why 在 restore 对账的 `.then` 里**先于判死通道**捕获（deaths 为空会早退，但快照要在早退之前
 *   留下）：rescue / orphan-only 的对账（deaths 桶为空）同样要可查 —— 快照是「最近一次对账」的
 *   全景，不是判死通道的附属品。
 *
 * @since task_1797418339990_4
 */

import type {
  TaskWorkspaceDriftItem,
} from '../../app/services/task-workspace-reconcile';
import type {
  TaskWorkspaceReconcileReport,
  TaskWorkspaceReclaimSuggestion,
  TaskWorkspaceRescueOutcome,
} from '../../app/services/task-workspace-reconcile-node';

/** 单桶快照上限（与判死回执通道的 RECONCILE_DEATH_RECEIPT_LIMIT 同口径；超出裁最旧）。 */
export const RECONCILE_REPORT_SNAPSHOT_LIMIT = 200;

/** drift 条目的快照投影（TaskWorkspaceDriftItem 的 snake_case 形）。 */
export interface ReconcileDriftItemSnapshot {
  readonly kind: string;
  readonly task_id: string;
  readonly status: string | null;
  readonly pid: number | null;
  readonly session_id: string | null;
  readonly directory: string | null;
  readonly branch: string | null;
  readonly reason: string;
  readonly detail: string;
  readonly has_work_evidence: boolean;
  readonly ledger_active: boolean;
}

/** 打捞结果条目的快照投影（TaskWorkspaceRescueOutcome 的 snake_case 形）。 */
export interface ReconcileRescueOutcomeSnapshot {
  readonly task_id: string;
  readonly directory: string;
  readonly saved: boolean;
  readonly artifact_directory: string | null;
  readonly changes: number | null;
  readonly gap: string | null;
}

/** 回收建议条目的快照投影（TaskWorkspaceReclaimSuggestion 的 snake_case 形）。 */
export interface ReconcileReclaimSuggestionSnapshot {
  readonly task_id: string;
  readonly directory: string;
  readonly branch: string;
  readonly action: string;
  readonly reason: string;
  readonly detail: string | null;
  readonly registered: boolean;
}

/** 对账统计（TaskWorkspaceReconcileReport.plan.stats 的 snake_case 形）。 */
export interface ReconcileStatsSnapshot {
  readonly roster_inflight: number;
  readonly ledger_active: number;
  readonly live_workers: number;
  readonly workspaces: number;
  readonly rescues: number;
  readonly deaths: number;
  readonly orphans: number;
}

/** 最近一次跨重启对账报告的快照（`stratix_reconcile_report` 回执 ok.data 的形状）。 */
export interface ReconcileReportSnapshot {
  /** 对账开始 / 结束时刻（ISO 8601，宿主本地时区偏移形 —— 源头是毫秒时间戳）。 */
  readonly started_at: string;
  readonly finished_at: string;
  readonly stats: ReconcileStatsSnapshot;
  readonly deaths: readonly ReconcileDriftItemSnapshot[];
  readonly rescues: readonly ReconcileDriftItemSnapshot[];
  /** 规则①打捞动作的真实落点（saved / 现场目录 / 条数 / 缺口 —— 与 rescues 桶的判定条目互补）。 */
  readonly rescued: readonly ReconcileRescueOutcomeSnapshot[];
  readonly orphans: readonly ReconcileDriftItemSnapshot[];
  readonly reclaim_suggestions: readonly ReconcileReclaimSuggestionSnapshot[];
  /** 某桶超上限被裁 ⇒ true（如实标注，不冒充全景）。 */
  readonly truncated: boolean;
}

/** drift 条目 → 快照投影（逐字段搬运，不加工）。 */
function toDriftSnapshot(item: TaskWorkspaceDriftItem): ReconcileDriftItemSnapshot {
  return {
    kind: item.kind,
    task_id: item.taskId,
    status: item.status,
    pid: item.pid,
    session_id: item.sessionId,
    directory: item.directory,
    branch: item.branch,
    reason: item.reason,
    detail: item.detail,
    has_work_evidence: item.hasWorkEvidence,
    ledger_active: item.ledgerActive,
  };
}

/** 打捞结果 → 快照投影（可空字段如实 null，不造默认值）。 */
function toRescueOutcomeSnapshot(item: TaskWorkspaceRescueOutcome): ReconcileRescueOutcomeSnapshot {
  return {
    task_id: item.taskId,
    directory: item.directory,
    saved: item.saved,
    artifact_directory: item.artifactDirectory ?? null,
    changes: item.changes ?? null,
    gap: item.gap ?? null,
  };
}

/** 回收建议 → 快照投影（可空字段如实 null，不造默认值）。 */
function toReclaimSuggestionSnapshot(
  item: TaskWorkspaceReclaimSuggestion,
): ReconcileReclaimSuggestionSnapshot {
  return {
    task_id: item.taskId,
    directory: item.directory,
    branch: item.branch,
    action: item.action,
    reason: item.reason,
    detail: item.detail ?? null,
    registered: item.registered,
  };
}

/** 有界裁剪：保留**最后** limit 条（最新的），丢最旧的 —— 判死回执通道同款纪律。 */
function capBucket<T>(items: readonly T[], limit: number): { items: T[]; truncated: boolean } {
  if (items.length <= limit) return { items: [...items], truncated: false };
  return { items: [...items.slice(items.length - limit)], truncated: true };
}

/**
 * 从一份 restore 对账报告捕获快照（纯函数，不碰 IO）。
 *
 * why 各桶独立裁：六个桶（deaths / rescues / orphans / reclaim_suggestions）各自 ≤200，
 *   超上限的桶裁最旧并回执 `truncated=true` —— 宁可如实标注残缺，也不冒充全景。
 */
export function captureReconcileReportSnapshot(
  report: TaskWorkspaceReconcileReport,
): ReconcileReportSnapshot {
  const deaths = capBucket(report.plan.deaths, RECONCILE_REPORT_SNAPSHOT_LIMIT);
  const rescues = capBucket(report.plan.rescues, RECONCILE_REPORT_SNAPSHOT_LIMIT);
  const rescued = capBucket(report.rescued, RECONCILE_REPORT_SNAPSHOT_LIMIT);
  const orphans = capBucket(report.plan.orphans, RECONCILE_REPORT_SNAPSHOT_LIMIT);
  const suggestions = capBucket(report.reclaimSuggestions, RECONCILE_REPORT_SNAPSHOT_LIMIT);
  return {
    started_at: new Date(report.startedAt).toISOString(),
    finished_at: new Date(report.finishedAt).toISOString(),
    stats: {
      roster_inflight: report.plan.stats.rosterInflight,
      ledger_active: report.plan.stats.ledgerActive,
      live_workers: report.plan.stats.liveWorkers,
      workspaces: report.plan.stats.workspaces,
      rescues: report.plan.stats.rescues,
      deaths: report.plan.stats.deaths,
      orphans: report.plan.stats.orphans,
    },
    deaths: deaths.items.map(toDriftSnapshot),
    rescues: rescues.items.map(toDriftSnapshot),
    rescued: rescued.items.map(toRescueOutcomeSnapshot),
    orphans: orphans.items.map(toDriftSnapshot),
    reclaim_suggestions: suggestions.items.map(toReclaimSuggestionSnapshot),
    truncated:
      deaths.truncated || rescues.truncated || rescued.truncated || orphans.truncated || suggestions.truncated,
  };
}
