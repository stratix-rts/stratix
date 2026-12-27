/**
 * 文件职责：跨重启对账「A活B死」**判死通道**的回执 / 审计 / MCP 可见性补全
 *   （task_1797404420493_35）。
 *
 * 背景与分工（为什么不另起一套判死）：
 *   - 开机有两条并行的对账：`reconcileOrphanedTasks`（既有通道，处理名册 running 行 ——
 *     证据齐全且有交接 ⇒ 转 queued 待续；有缺口 ⇒ 直接落 failed）与 world restore 的
 *     三方工作区对账（判据 `decideTaskWorkspaceReconcile`，deaths 桶判死；名册行的终态
 *     **显式归既有 running 对账通道**，restore 侧跳过不写名册）。
 *   - 生产时序上 deaths 桶的名册 running 行大多**已被既有通道落成 failed（终态）**；
 *     本通道跑在其后（`restore.reconcile.then`），职责是**补回执 / 审计 / MCP 可见性** ——
 *     只有行仍非终态（竞态窗口）时才补落库，绝不改写既有终态。
 *   - 台账 archived 由 node 侧完成；本通道**不做任何台账写**。
 *
 * 回执口径（与手工 `stratix_task_cancel` 受控停止成功回执**字段级同形**）：
 *   cancel data = { task_id, status, previous_status, stopped, idempotent, reason, output, poll }；
 *   本通道逐字段复用同一形状，**所有新字段全部收进 details**，不扩顶层、不新增错误码。
 *   `applied` / `terminal_before_channel` 如实区分「本通道落的库」与「既有通道已落终态、
 *   本通道只留痕」—— 消费方据此判读，不靠猜。
 *
 * 失败码：output 串首沿用既有前缀 `重启对账判死：`（RESTART_RECONCILED_FAILURE_PREFIX），
 *   `taskFailureCode` 据此自动读出 `reconciled_after_restart` —— 与既有 orphan 对账
 *   （ORPHAN_TASK_INTERRUPT_REASON）同一档，零新增错误码。
 *
 * 事件：task-service 的事件订阅在服务启动后才挂，restore 时刻 emit 即丢 ⇒ 本通道**不 emit**
 *   task.failed；留痕 = 既有对账审计 jsonl（追加带证据的判死行）+ 回执快照（MCP 读口）。
 */
import { promises as fs } from 'fs';
import path from 'path';

import {
  applyTaskAction,
  RESTART_RECONCILED_FAILURE_PREFIX,
  type CharacterTask,
  type TaskStatus,
} from '@stratix-rts/task-engine';

import type { SqliteDatabaseLike } from '../../app/services/persistence/game-save-dao';
import {
  RESTART_EVIDENCE_GAP_TASK_META_KEY,
  RESTART_RESUME_TASK_META_KEY,
  toCharacterTask,
} from '../../app/services/persistence/instance-loader-node';
import {
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../app/services/persistence/task-record-dao';
import type {
  TaskWorkspaceDriftItem,
} from '../../app/services/task-workspace-reconcile';
import type {
  TaskWorkspaceReconcileReport,
} from '../../app/services/task-workspace-reconcile-node';

// ============================================================================
// 契约
// ============================================================================

/**
 * 统一失败原因前缀（与既有 orphan 对账的 ORPHAN_TASK_INTERRUPT_REASON 逐字同源 ——
 * gateway 侧本地拼装，不扩状态词表；详细死因在对账时刻与三方证据摘要里补全）。
 */
const RECONCILE_DEATH_INTERRUPT_REASON = `${RESTART_RECONCILED_FAILURE_PREFIX}：服务重启后开机对账判定任务不可继续执行`;

/** 审计上限（与既有对账审计同一口径：读全部行 → push → slice(-N) → 整写）。 */
const AUDIT_MAX_LINES = 200;

/**
 * 回执内存快照的有界上限（组合根按它裁剪；与审计同一量级 —— 一次对账的判死数远小于它）。
 */
export const RECONCILE_DEATH_RECEIPT_LIMIT = 200;

/** 本通道认得的 task_meta 键（写库前后做「已知键保形」，未知键由 upsertTask 的 COALESCE 兜住）。 */
const KNOWN_TASK_META_KEYS: readonly string[] = [
  RESTART_RESUME_TASK_META_KEY,
  RESTART_EVIDENCE_GAP_TASK_META_KEY,
];

/** 判死回执（`stratix_task_status` 的 `reconcile_death` 字段同款读型）。 */
export interface ReconcileDeathReceipt {
  /** 与手工 cancel 回执同形：任务 id。 */
  readonly task_id: string;
  /** 与手工 cancel 回执同形：终态相位（判死恒为 failed）。 */
  readonly status: TaskStatus;
  /** 与手工 cancel 回执同形：判死前相位（查无行 ⇒ null）。 */
  readonly previous_status: TaskStatus | null;
  /** 与手工 cancel 回执同形：这是对账判死，不是交互式停止，但「任务被收停」语义一致。 */
  readonly stopped: true;
  /** 与手工 cancel 回执同形：既有通道已落终态 ⇒ 本通道只留痕（第二次观测，幂等命中）。 */
  readonly idempotent: boolean;
  /** 与手工 cancel 回执同形：失败原因（= output，带对账时刻与三方证据摘要）。 */
  readonly reason: string;
  /** 与手工 cancel 回执同形：落库的失败全文（行已终态 ⇒ 观测到的既有 output 原文）。 */
  readonly output: string;
  /** 与手工 cancel 回执同形：续读指引。 */
  readonly poll: { readonly tool: 'stratix_task_status'; readonly args: { readonly task_id: string } };
  /** 本通道的全部扩展字段（顶层零新增 —— 新字段全收 details）。 */
  readonly details: {
    /** 走的哪条通道。 */
    readonly channel: 'workspace_reconcile';
    /** 机器可读死因码（判据 six-bucket 的 reason）。 */
    readonly reconcile_reason: string;
    /** 人话补充（判据的 detail）。 */
    readonly reconcile_detail: string;
    /** true = 本通道落的库；false = 既有通道已落终态（本通道只留痕）。 */
    readonly applied: boolean;
    /** true = 通道跑到时行已是终态（绝不改写；observed_status 给观测值）。 */
    readonly terminal_before_channel?: boolean;
    /** 通道观测到的相位（行已终态时给；查无行不给）。 */
    readonly observed_status?: TaskStatus;
    /** 三方证据摘要（判死那一拍的事实快照）。 */
    readonly evidence: ReconcileDeathEvidence;
    /** 本通道留痕时刻。 */
    readonly observed_at: string;
  };
}

/** 三方证据摘要（名册 / 进程 / 工作区）。 */
export interface ReconcileDeathEvidence {
  readonly roster_status: TaskStatus | null;
  readonly worker_pid: number | null;
  readonly session_id: string | null;
  readonly ledger_active: boolean;
  readonly worktree_directory: string | null;
  readonly worktree_branch: string | null;
  readonly has_work_evidence: boolean;
}

export interface ReconcileDeathChannelOptions {
  /** 全局数据根（给审计 jsonl 落盘用；不给 ⇒ 只产回执不落审计）。 */
  readonly dataDir?: string;
  /** 时钟（测试可注入）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默；与既有对账同一口径：失败不抛，日志收口）。 */
  readonly logger?: (line: string) => void;
  /** 台账投影跟写（可选；投影失败不碰对账结果 —— 既有通道同款先例）。 */
  readonly syncTaskProjection?: (record: PersistedTaskRecord) => void;
}

export interface ReconcileDeathChannelResult {
  readonly receipts: readonly ReconcileDeathReceipt[];
  /** 审计判死行是否真的落了盘（没给 dataDir / 落盘失败 ⇒ false，日志收口）。 */
  readonly auditAppended: boolean;
}

// ============================================================================
// 通道主体
// ============================================================================

/**
 * 消化一次 world restore 对账报告里的 deaths 桶：逐条产回执 + 补落库（只在竞态窗口）+
 * 追加审计判死行。全部失败不抛（logger 收口，与既有对账口径一致）。
 */
export async function reconcileTaskWorkspaceDeaths(
  db: SqliteDatabaseLike,
  report: TaskWorkspaceReconcileReport,
  options: ReconcileDeathChannelOptions = {},
): Promise<ReconcileDeathChannelResult> {
  const at = (options.now ?? Date.now)();
  const logger = options.logger ?? ((): void => undefined);
  const receipts: ReconcileDeathReceipt[] = [];

  for (const item of report.plan.deaths) {
    try {
      const receipt = reconcileOneDeath(db, item, at, options, logger);
      if (receipt) receipts.push(receipt);
    } catch (error) {
      logger(`[reconcile-death-channel] 判死留痕失败（${item.taskId}）：${describe(error)}`);
    }
  }

  const auditAppended = await appendDeathAudit(report, receipts, at, options, logger);
  return { receipts, auditAppended };
}

/** 单条判死：读行 → 分「缺行 / 已终态 / 仍非终态」三路处置，产回执。 */
function reconcileOneDeath(
  db: SqliteDatabaseLike,
  item: TaskWorkspaceDriftItem,
  at: number,
  options: ReconcileDeathChannelOptions,
  logger: (line: string) => void,
): ReconcileDeathReceipt {
  const record = loadTaskById(db, item.taskId);

  // 路径①：查无此行（判据口径外的竞态，如行刚被清）⇒ 只产回执留痕，不造行。
  if (!record) {
    return receiptFor(item, {
      applied: false,
      idempotent: false,
      output: reconcileDeathOutput(item, at),
      previousStatus: null,
      at,
    });
  }

  const output = reconcileDeathOutput(item, at);

  // 路径②：行已是终态（生产常态 —— 既有 running 对账通道已落 failed）⇒
  //   绝不改写历史，回执如实标注 terminal_before_channel，output 带观测到的既有原文。
  if (isTerminalStatus(record.status)) {
    return receiptFor(item, {
      applied: false,
      idempotent: true,
      terminalBeforeChannel: true,
      observedStatus: record.status,
      output: record.output.length > 0 ? record.output : output,
      reason: output,
      previousStatus: record.status,
      at,
    });
  }

  // 路径③：行仍非终态（竞态窗口：restore 对账先于既有通道收敛）⇒
  //   走既有状态机 fail（任意非终态可落 failed，output=reason，终态拒绝）补终态。
  const task: CharacterTask = toCharacterTask(record);
  const transition = applyTaskAction(task, { type: 'fail', at, reason: output });
  if (!transition.changed) {
    // 状态机拒了（读到终态与第一次读之间又被改写）⇒ 按路径②口径留痕。
    return receiptFor(item, {
      applied: false,
      idempotent: true,
      terminalBeforeChannel: true,
      observedStatus: task.status,
      output: record.output.length > 0 ? record.output : output,
      reason: output,
      previousStatus: task.status,
      at,
    });
  }

  const finalized: PersistedTaskRecord = {
    ...record,
    status: 'failed',
    output,
    endedAt: at,
  };
  persistFailedPreservingMeta(db, finalized, [item.reason], output, at);
  try {
    options.syncTaskProjection?.(finalized);
  } catch (error) {
    logger(
      `[reconcile-death-channel] 账本投影同步失败（${finalized.id}）：${describe(error)}`
    );
  }

  return receiptFor(item, {
    applied: true,
    idempotent: false,
    output,
    previousStatus: record.status,
    at,
  });
}

/** 回执装配（cancel data 字段级同形 + details 扩展）。 */
function receiptFor(
  item: TaskWorkspaceDriftItem,
  parts: {
    readonly applied: boolean;
    readonly idempotent: boolean;
    readonly output: string;
    readonly reason?: string;
    readonly previousStatus: TaskStatus | null;
    readonly terminalBeforeChannel?: boolean;
    readonly observedStatus?: TaskStatus;
    readonly at: number;
  },
): ReconcileDeathReceipt {
  return {
    task_id: item.taskId,
    status: 'failed',
    previous_status: parts.previousStatus,
    stopped: true,
    idempotent: parts.idempotent,
    reason: parts.reason ?? parts.output,
    output: parts.output,
    poll: { tool: 'stratix_task_status', args: { task_id: item.taskId } },
    details: {
      channel: 'workspace_reconcile',
      reconcile_reason: item.reason,
      reconcile_detail: item.detail,
      applied: parts.applied,
      ...(parts.terminalBeforeChannel ? { terminal_before_channel: true } : {}),
      ...(parts.observedStatus ? { observed_status: parts.observedStatus } : {}),
      evidence: evidenceOf(item),
      observed_at: new Date(parts.at).toISOString(),
    },
  };
}

/** 三方证据快照（判据 item → 摘要形状）。 */
function evidenceOf(item: TaskWorkspaceDriftItem): ReconcileDeathEvidence {
  return {
    roster_status: item.status,
    worker_pid: item.pid,
    session_id: item.sessionId,
    ledger_active: item.ledgerActive,
    worktree_directory: item.directory,
    worktree_branch: item.branch,
    has_work_evidence: item.hasWorkEvidence,
  };
}

/** 判死 output（格式逐字仿既有 reconciliationFailureReason；死因 = 原因码 + 三方证据摘要）。 */
function reconcileDeathOutput(item: TaskWorkspaceDriftItem, at: number): string {
  const evidence = evidenceOf(item);
  const causes = [
    `${item.reason}（${item.detail}）`,
    `名册相位=${evidence.roster_status ?? '查无'}`,
    evidence.worker_pid === null
      ? '进程=无存活worker'
      : `进程=pid ${evidence.worker_pid} 仍存活`,
    `台账=${evidence.ledger_active ? '在途' : '无在途记录'}`,
    ...(evidence.worktree_directory ? [`工作区=${evidence.worktree_directory}`] : []),
    ...(evidence.worktree_branch ? [`分支=${evidence.worktree_branch}`] : []),
    `干活痕迹=${evidence.has_work_evidence ? '有' : '无'}`,
  ];
  return `${RECONCILE_DEATH_INTERRUPT_REASON}；对账时刻=${new Date(at).toISOString()}；死因=${causes.join('；')}`;
}

// ============================================================================
// 落库（与既有 orphan 对账的 persistFailed 同一写面语义）
// ============================================================================

function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

/** task_meta 读取（解析不出 ⇒ 空对象；与既有 readTaskMeta 同口径）。 */
function readTaskMeta(db: SqliteDatabaseLike, taskId: string): Record<string, unknown> {
  try {
    const row = db
      .prepare('SELECT task_meta FROM character_tasks WHERE id = ?')
      .get(taskId) as { task_meta?: unknown } | undefined;
    if (typeof row?.task_meta !== 'string' || row.task_meta.length === 0) return {};
    const parsed: unknown = JSON.parse(row.task_meta);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * 落 failed + meta 镜像（既有通道 persistFailed 的等价写法）：
 *   ① 已知键先读出（upsertTask 只透传 12 个契约键，自定义键靠这里保形）；
 *   ② upsertTask 落 status/output/endedAt（其余列 COALESCE 保旧）；
 *   ③ meta 复写：已知旧键回填 + 删 restartResume + 写 restartEvidenceGap。
 * 未知键的保形由 upsertTask 的 task_meta COALESCE（excluded 非空才覆盖）兜底 ——
 * 与既有通道「preservingUnknownMeta」同一效果，不依赖未导出的私有实现。
 */
function persistFailedPreservingMeta(
  db: SqliteDatabaseLike,
  record: PersistedTaskRecord,
  missingEvidence: readonly string[],
  output: string,
  at: number,
): void {
  const before = readTaskMeta(db, record.id);
  const knownBefore: Record<string, unknown> = {};
  for (const key of KNOWN_TASK_META_KEYS) {
    if (key in before) knownBefore[key] = before[key];
  }
  upsertTask(db, record);
  const after = readTaskMeta(db, record.id);
  const next: Record<string, unknown> = { ...knownBefore, ...after };
  delete next[RESTART_RESUME_TASK_META_KEY];
  next[RESTART_EVIDENCE_GAP_TASK_META_KEY] = {
    interruptedAt: at,
    missingEvidence: [...missingEvidence],
    note: output,
  };
  db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
    Object.keys(next).length > 0 ? JSON.stringify(next) : null,
    record.id
  );
}

// ============================================================================
// 审计（与既有对账审计同文件同轮转口径：追加带三方证据的判死行）
// ============================================================================

function reconcileAuditPath(root: string): string {
  return path.join(root, 'task-workspaces', 'reconcile-audit.jsonl');
}

/**
 * 追加判死行到既有对账审计（append-only，200 行轮转）。
 *
 * why 追加同一份而不是另开文件：既有审计行没有 per-item detail / evidence（只有 taskId +
 * reason 摘要），判死行带上三方证据与回执摘要是**净增信息**；且该文件当前没有读方
 * （逐字核实过），行是自描述 JSON，混排不破坏任何既有消费。轮转口径与既有通道一致
 * （读全部行 → push → slice(-200) → 整写），两通道共存时共享同一个 200 行窗口。
 */
async function appendDeathAudit(
  report: TaskWorkspaceReconcileReport,
  receipts: readonly ReconcileDeathReceipt[],
  at: number,
  options: ReconcileDeathChannelOptions,
  logger: (line: string) => void,
): Promise<boolean> {
  const dataDir = options.dataDir;
  if (!dataDir) return false;
  const auditPath = reconcileAuditPath(dataDir);
  const line = JSON.stringify({
    at: new Date(at).toISOString(),
    channel: 'workspace_reconcile_death_receipts' as const,
    window: {
      startedAt: new Date(report.startedAt).toISOString(),
      finishedAt: new Date(report.finishedAt).toISOString(),
    },
    stats: report.plan.stats,
    deaths: report.plan.deaths.map((item) => ({
      taskId: item.taskId,
      reason: item.reason,
      detail: item.detail,
      evidence: evidenceOf(item),
    })),
    receipts: receipts.map((receipt) => ({
      taskId: receipt.task_id,
      applied: receipt.details.applied,
      terminalBeforeChannel: receipt.details.terminal_before_channel === true,
      output: receipt.output,
    })),
    ledgerDead: report.ledgerDead,
    gaps: report.gaps,
  });
  try {
    await fs.mkdir(path.dirname(auditPath), { recursive: true });
    let existing: string[] = [];
    try {
      existing = (await fs.readFile(auditPath, 'utf8')).split('\n').filter((row) => row.length > 0);
    } catch {
      existing = [];
    }
    const next = [...existing, line].slice(-AUDIT_MAX_LINES);
    await fs.writeFile(auditPath, `${next.join('\n')}\n`, 'utf8');
    return true;
  } catch (error) {
    logger(`[reconcile-death-channel] 审计落盘失败（${dataDir}）：${describe(error)}`);
    return false;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
