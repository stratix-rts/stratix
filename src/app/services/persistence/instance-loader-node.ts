/**
 * 文件职责：切副本的 **node 侧 IO 适配**（task_179 / M1-05）—— 给 `InstanceLoaderPort`
 *   实现（instance-loader.ts）提供两件有 IO 的零件：
 *   ① 路径可达性判定（`nodePathExists`）；
 *   ② 实例数据源（`createSqliteInstanceDataSource`）—— 恢复前先把本副本的孤儿 running
 *      任务对账为 queued 待续或 failed（对账实现住在本文件的 `reconcileOrphanedTasks`，开机恢复也用它），
 *      再从**真实的 SQLite 行**读出 characters / units / sessions / tasks，
 *      配上**内存态**的 missions，整份交给 store。
 * 输入：一个 better-sqlite3 兼容的数据库连接（SqliteDatabaseLike）+ mission 来源口。
 * 输出：InstanceDataSource 实现 / 路径判定函数。
 * 禁止事项：
 *   1. 在这里做业务判断（副本能不能进、任务能不能派）—— 那是 core 裁决 + 端口实现的职责；
 *   2. 改表结构 / 加列 —— **M1 零 DDL**（design §7.1 M1-16 验收③）：
 *      库里没有 instance_id 列，行按「全局行」进出（默认沙盒 = 现有全部数据）；
 *   3. 造数据 —— 读不到就是读不到（空集合），不编造角色 / 任务 / 会话；
 *   4. 直接写 store —— 内存态仍只由端口实现经 store.replaceEntities 落（一次写入一次广播）；
 *      这里唯一的写是 SQLite 孤儿任务对账（对账件自己的写），不执行任务、不发执行事件。
 *
 * why 行 → 视图的翻译住在这里而不是 DAO：DAO 只搬数据（行 ↔ 持久化记录），
 *   「持久化记录 ↔ core 视图」是**core 契约的形状**，归 app 层的翻译件（与 character-record.ts 同源纪律）。
 *
 * ============ 副本维度：读口按 instance 过滤（@since v3.3，task_198 / M2-01）============
 *   进副本 A 只读到 A 的行（`COALESCE(instance_id, 'wsp_sandbox')` 命中口径 —— 步 N2）；
 *   旧行（`instance_id IS NULL`）语义上归默认沙盒 ⇒ 存量数据在切副本后**照常读得到**。
 *
 * ============ 步 N6：roster 物化（@since v3.3，task_202 / M2-05）============
 *   **物化点就在这个读口**：进入副本时，先把该副本根下 `.stratix/roster` 声明的角色
 *   **投影**成该副本的 `characters` 行（契约 → 运行层，**单向**；步 N6），再读。
 *   why 在读之前：物化出来的行**正是本副本要读的行** ⇒ 物化与读同一处
 *   ⇒ 不会出现「行建了、这次进副本却看不到」的错位。
 *   why 落在 node 侧：读盘（fs）+ 落库（sqlite）两半的 IO 都在这一层（分层铁律）。
 *   幂等：重复进入 ⇒ 零重复行（复合唯一索引 `(role_id, instance_id)` 兜底）。
 *   默认沙盒**不物化**（历史数据的 catch-all；把沙盒存量归入项目是步 N7 的显式迁移动作）。
 *
 * ============ 任务装载：在办优先 + 历史公平（@since task_1796769725970_1）============
 *   旧口径「按名册顺序逐角色取最近窗口、总量截到 MAX_TASKS」⇒ 前几个角色的历史占满名额，
 *   名册靠后的角色一条任务都装不进世界态（queued 没人执行、历史查不到）。
 *   现口径：该副本的在办任务全装 → 剩余名额按角色数均分 → 余量按副本内全局最近补，选段见 loadInstanceTasks。
 *
 * @since v3.3（task_179 / M1-05）。
 */

import { execFile } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';

import { RESTART_RECONCILED_FAILURE_PREFIX } from '@stratix-rts/task-engine';

import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { toCharacterUnit } from '../../../core/character';
import type { EntitySnapshot } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  MAX_SESSIONS,
  MAX_TASKS,
  type CharacterTask,
  type CharacterView,
  type MissionView,
  type ProjectInstanceId,
  type SessionRecord,
  type UnitView,
} from '../../../core/types';
import {
  appendTaskArtifactNotice,
  taskArtifactRescueNotice,
  type TaskArtifactRescue,
} from '../task-artifact-rescue';
import { parseTaskArtifactsJson } from '../task-artifacts';
import type { RestartResumeMarker } from '../task-service';
import type { TaskWorkspaceLeaseRef } from '../task-workspace-lifecycle';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../task-workspace-lifecycle-node';

import { recordToCharacterView } from './character-record';
import { ensureGameSaveTables, loadCharacters, type SqliteDatabaseLike } from './game-save-dao';
import type {
  InstanceCharactersProvider,
  InstanceDataSource,
  InstanceMissionsProvider,
} from './instance-loader';
import { materializeInstanceRoster } from './roster-materializer';
import { listSessionRecords, type PersistedSessionRecord } from './session-dao';
import { TASK_HISTORY_LOAD_LIMIT } from './task-record';
import {
  ensureCharacterTasksTable,
  loadInFlightTasks,
  loadQueuedTasks,
  loadRecentTerminalTasks,
  loadRunningTasks,
  upsertTask,
  type PersistedTaskRecord,
} from './task-record-dao';

/**
 * service 消失后遗留 running 行的统一失败原因前缀（沿用既有 failed 终态，不扩状态词表）。
 * 详细死因在对账时补上判定时刻与续接证据缺口；旧的「重启中断」记录仍按 restart_interrupted 读取。
 */
export const ORPHAN_TASK_INTERRUPT_REASON = `${RESTART_RECONCILED_FAILURE_PREFIX}：服务重启后开机对账判定任务不可继续执行`;

/** 已生成的续接标记只允许在这个窗口内交还，避免 queued 行跨多次重启无限等待。 */
export const RESTART_RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 路径可达性判定（node 侧）。
 *
 * why 吞掉异常返回 false：判定本身**不能抛** —— 路径不可达是一个**事实**（status = missing），
 *   不是错误（用户把目录挪了而已，HUD 要的是「路径已移动」的修复入口，不是异常栈）。
 */
export function nodePathExists(path: string): boolean {
  if (!path) return false;
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

// ============================================================================
// 行 → 视图（纯映射）
// ============================================================================

/** 持久化任务行 → core 任务视图（只带 core 契约上的字段；artifacts / pipelineId 是存储件的事）。 */
export function toCharacterTask(record: PersistedTaskRecord): CharacterTask {
  return {
    id: record.id,
    characterId: record.characterId,
    prompt: record.prompt,
    status: record.status,
    output: record.output,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    ...(record.plan ? { plan: record.plan } : {}),
    ...(record.missionId ? { missionId: record.missionId } : {}),
    ...(record.timeoutMs !== undefined ? { timeoutMs: record.timeoutMs } : {}),
    ...(record.idleTimeoutMs !== undefined ? { idleTimeoutMs: record.idleTimeoutMs } : {}),
    ...(record.maxOutputEvents !== undefined ? { maxOutputEvents: record.maxOutputEvents } : {}),
    ...(record.driver !== undefined ? { driver: record.driver } : {}),
    // 任务来源（SAC A1）：**缺省即 push** —— 老行不带 source，读出来显式归一成 push，
    //   读方不必处处写 `?? 'push'`；拉取式字段原样带回（认领要重算互斥、队列要跨重启还在）。
    source: record.source === 'pull' ? 'pull' : 'push',
    ...(record.priority !== undefined ? { priority: record.priority } : {}),
    ...(record.spec !== undefined ? { spec: record.spec } : {}),
    ...(record.labels !== undefined ? { labels: record.labels } : {}),
    ...(record.family !== undefined ? { family: record.family } : {}),
    ...(record.difficulty !== undefined ? { difficulty: record.difficulty } : {}),
    ...(record.needs !== undefined ? { needs: record.needs } : {}),
    ...(record.risk !== undefined ? { risk: record.risk } : {}),
    ...(record.poolHint !== undefined ? { poolHint: record.poolHint } : {}),
    ...(record.claim !== undefined ? { claim: record.claim } : {}),
    ...(record.pipeline !== undefined ? { pipeline: record.pipeline } : {}),
    // goal 爬山循环（SAC E15）：NULL / 坏形状的行在 DAO 读口就已被丢弃 ⇒ 这里只管带回。
    ...(record.goal !== undefined ? { goal: record.goal } : {}),
    // 工作链（SAC E16）：与 goal 同口径 —— 坏形状的行在 DAO 读口被丢弃，这里只管带回
    //   （衔接判定读的是世界态里的这条链）。
    ...(record.link !== undefined ? { link: record.link } : {}),
    // program 编组归属（SAC W4）：DAO 读口已滤空值，这里只管带回（program 聚合按它捞叶子）。
    ...(record.programId !== undefined ? { programId: record.programId } : {}),
    // workspace 随快照落盘（task_meta；@since task_1797944001849_18 起 push 任务也落）⇒
    //   这里只管带回，判源不归本层（DAO 读口 parseTaskMeta 已按形状粗筛）。
    ...(record.workspace !== undefined ? { workspace: record.workspace } : {}),
    // task-214 契约增补：任务类型 / 批准时刻 / 取消时刻 —— DAO 读口已滤空值，这里只管带回
    //   （老行不带这些键 ⇒ 恢复出来的老任务与字段落地前逐字相同）。
    ...(record.kind !== undefined ? { kind: record.kind } : {}),
    ...(record.approvedAt !== undefined ? { approvedAt: record.approvedAt } : {}),
    ...(record.cancelledAt !== undefined ? { cancelledAt: record.cancelledAt } : {}),
    ...(record.rejectedAt !== undefined ? { rejectedAt: record.rejectedAt } : {}),
    ...(record.resubmissionCount !== undefined ? { resubmissionCount: record.resubmissionCount } : {}),
    ...(record.dependsOn !== undefined ? { dependsOn: [...record.dependsOn] } : {}),
    // 挂起留痕（S3 T4 · task_1798476695694_22）：task_meta.hold 的 JSON → hold 键（status 原值
    //   不动 —— 挂起不是相位；坏形状的行在 DAO 读口 parseTaskMeta 已被丢键，这里只管带回）。
    ...(record.hold !== undefined ? { hold: record.hold } : {}),
    // 成果物清单（task-214 契约增补⑤）：库里存的是 JSON 串，契约面是结构化对象 ——
    //   这里解析（宽容：坏 JSON / 老行 ⇒ 不带这个键，读口按「无成果物」处理）。
    ...(record.artifacts && parseTaskArtifactsJson(record.artifacts)
      ? { artifacts: parseTaskArtifactsJson(record.artifacts)! }
      : {}),
  };
}

/** 持久化会话行 → core 会话摘要视图（refId 空 = 无关联，不带这个键）。 */
export function toSessionRecord(record: PersistedSessionRecord): SessionRecord {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    participants: [...record.participants],
    status: record.status,
    ...(record.refId ? { refId: record.refId } : {}),
    createdAt: record.createdAt,
    lastEventAt: record.lastEventAt,
    closedAt: record.closedAt,
    eventCount: record.eventCount,
  };
}

// ============================================================================
// 孤儿 running 任务对账（启动恢复）
// ============================================================================

/**
 * **启动恢复时的孤儿 running 任务对账**（task_243；S2 分流）——
 *   session、工作区与现场占用三类证据齐全时转既有 queued 待续，否则落既有 failed。
 *
 * 为什么住在 node 侧这个既有文件里（而不是另起一件）：对账是**启动恢复**的义务，
 *   不是「读某副本」的副作用 —— 开机是大厅态（activeInstanceId = null），
 *   没人进副本 ⇒ 挂在读口上的对账永远不会发生（真机事故 task_1796484860562_16：
 *   service 23:41:54 重启后该行到 23:56 仍是 running / ended_at=NULL）。
 *   两个调用方（开机恢复 / 进副本读口）共用这一份实现 ⇒ 口径不会漂移。
 *
 * 禁止事项：
 *   1. 调用 transport —— 对账只改库行与 task_meta；证据齐全也只转 queued，由既有泵续接
 *      （设计 B1 改写 task_164 的「绝不重新入队」，续接不是盲目重跑）；
 *   2. 发明新相位词 —— 只用 queued / failed，判死统一带 reconciled_after_restart 人话前缀；
 *   3. 碰 completed / failed / cancelled —— running 与 queued 分别由两个对账入口分流；
 *   4. 证据不齐仍重派 —— session、工作区或占用证据任一缺失都诚实 failed 并写明缺口；
 *   5. 跨副本改写 —— 每条行只在自己的副本里收尾（instance_id 原样保留）。
 *
 * 工作区与分支证据需要异步只读 IO；failed 行的现场保存仍是旁路，保存失败不改写对账结论。
 */

export interface OrphanTaskReconcileOptions {
  /**
   * 副本范围（缺省 = **全副本**）。
   *
   * why 缺省不过滤：SQLite 由 service 进程独占（铁律 6）⇒ service 进程是本仓唯一的
   *   任务执行者 ⇒ 它重启 ⇒ 库里**每一条** running 行的执行进程都已消失 ⇒ 全表都是孤儿。
   *   `project.enter` 的读口仍按副本范围调用（那一侧口径不变），开机对账走这一口径。
   */
  readonly instanceId?: ProjectInstanceId;
  /**
   * 任务的执行现场目录（cwd）解析口 —— 现场保存用它。
   *
   * 给不出（undefined）= 不保存现场（**不猜目录**：猜错就把别人的改动当成本任务的现场）。
   * 可以是异步（读工作区登记处要 IO）。
   */
  readonly resolveCwd?: (
    task: PersistedTaskRecord
  ) => string | undefined | Promise<string | undefined>;
  /** 现场保存件（缺省 = 不保存现场）。 */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
  /**
   * 任务账本投影同步口（SAC FIX6 · L1-M1）：对账改写 running 行的**每一次 upsert**
   *   之后**同调用**一次 —— 让账本 md 跟上这次写。why 必须注入：本对账直接写 DAO（不经
   *   storage.persistTask）⇒ 修前这条写路径漏同步，投影永远停在旧相位（L1-M1 反例）。
   * fire-and-forget：投影失败绝不影响对账主路径（注入件自吞错误；组合根给的是
   *   storage.syncTaskProjection，契约 no-throw）。缺省 = 不接（纯单测 / 无投影拓扑）。
   */
  readonly syncLedger?: (record: PersistedTaskRecord) => void;
  /**
   * 每行 running 转 queued 待续后的交接口；组合根把它接到 task-service 的既有入队路径。
   * fire-and-forget：同步抛错与异步拒绝都只记日志，不改变对账结果，也不阻断后续行。
   * 缺省 = 证据齐全的行也退化为 failed，避免落 queued 后无人接走。
   */
  readonly onTaskRequeued?: (record: PersistedTaskRecord) => void | Promise<void>;
  /**
   * **在办判据**（@since task_1798705582170_1）：这条 running 行此刻**本进程还在执行**吗？
   *
   * why 需要它（导航不许判活任务死）：对账判的是「进程重启后没人接手的 running」——
   *   而**导航不是重启**（`project.enter` 只是界面换了一本副本，进程没换）。
   *   2026-12-31 真机事故：`project.enter` 切副本再切回 ⇒ 在途任务被写成
   *   `reconciled_after_restart`（判死）⇒ 执行体还在跑，任务却被收尾了。
   *
   * why 是**逐行**判据而不是「这次调用就是开机」：开机对账（全副本、无判据）与
   *   导航读口（按副本、有判据）走的是同一个函数 —— 判据把两类 running 行分开：
   *   **本进程还认得它在办** ⇒ 不碰（它有人接）；**没人接** ⇒ 照旧判死 / 待续。
   *   证据规则（restartResume / 现场 / 续接窗口）一个字没动。
   *
   * 缺省 = 不接（判不出在办 ⇒ 照旧判死，行为与修前逐字一致）。
   */
  readonly isTaskLive?: (taskId: string) => boolean;
  /** 终态时间戳来源（测试可注入固定值）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

export interface OrphanTaskReconcileResult {
  /** 对账成 failed 的行数（保留既有调用方口径）。 */
  readonly reconciled: number;
  /** 对账成 failed 的任务 id（保留既有调用方口径）。 */
  readonly taskIds: readonly string[];
  /** 证据齐全、转 queued 待续的行数；旧调用方的降级结果可缺省。 */
  readonly requeued?: number;
  /** 转 queued 待续的任务 id；旧调用方的降级结果可缺省。 */
  readonly requeuedTaskIds?: readonly string[];
}

export const RESTART_RESUME_TASK_META_KEY = 'restartResume';
export const RESTART_EVIDENCE_GAP_TASK_META_KEY = 'restartEvidenceGap';

const RESTART_REQUEUE_LOG_MAX_IDS = 20;

type TaskMeta = Record<string, unknown>;

function readTaskMeta(db: SqliteDatabaseLike, taskId: string): TaskMeta {
  const row = db.prepare('SELECT task_meta FROM character_tasks WHERE id = ?').get(taskId) as
    | { task_meta?: unknown }
    | undefined;
  if (typeof row?.task_meta !== 'string' || row.task_meta.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(row.task_meta);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as TaskMeta
      : {};
  } catch {
    return {};
  }
}

function updateTaskMeta(
  db: SqliteDatabaseLike,
  taskId: string,
  update: (meta: TaskMeta) => TaskMeta
): void {
  const next = update({ ...readTaskMeta(db, taskId) });
  db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
    Object.keys(next).length > 0 ? JSON.stringify(next) : null,
    taskId
  );
}

function upsertTaskPreservingUnknownMeta(db: SqliteDatabaseLike, record: PersistedTaskRecord): void {
  const original = readTaskMeta(db, record.id);
  upsertTask(db, record);
  updateTaskMeta(db, record.id, (current) => ({ ...original, ...current }));
}

function isLeaseRef(value: unknown): value is TaskWorkspaceLeaseRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const ref = value as Partial<TaskWorkspaceLeaseRef>;
  return typeof ref.taskId === 'string' && typeof ref.directory === 'string' &&
    typeof ref.branch === 'string' && typeof ref.baseCommit === 'string' &&
    typeof ref.executionEnvironment === 'object' && ref.executionEnvironment !== null;
}

function parseRestartResumeMarker(value: unknown): RestartResumeMarker | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const marker = value as Partial<RestartResumeMarker>;
  if (typeof marker.sessionId !== 'string' || marker.sessionId.length === 0) return null;
  if (typeof marker.interruptedAt !== 'number' || !Number.isFinite(marker.interruptedAt)) return null;
  if (marker.workspaceLeaseRef !== undefined && !isLeaseRef(marker.workspaceLeaseRef)) return null;
  return {
    sessionId: marker.sessionId,
    interruptedAt: marker.interruptedAt,
    ...(marker.workspaceLeaseRef ? { workspaceLeaseRef: marker.workspaceLeaseRef } : {}),
  };
}

function restartResumeEvidenceGaps(
  db: SqliteDatabaseLike,
  task: PersistedTaskRecord,
  sessionId: string,
  reconciledAt: number,
  requireMatchingSession = false,
): readonly string[] {
  const raw = readTaskMeta(db, task.id)[RESTART_RESUME_TASK_META_KEY];
  if (raw === undefined) return [];
  const marker = parseRestartResumeMarker(raw);
  if (!marker) return ['restartResume 标记无效'];
  const gaps: string[] = [];
  if (!sessionId) gaps.push('restartResume 会话缺');
  else if (requireMatchingSession && marker.sessionId !== sessionId) gaps.push('restartResume 会话不一致');
  if (marker.interruptedAt > reconciledAt) gaps.push('restartResume 标记时刻无效');
  else if (reconciledAt - marker.interruptedAt > RESTART_RESUME_WINDOW_MS) gaps.push('超过续接窗口');
  return gaps;
}

function reconciliationFailureReason(reconciledAt: number, gaps: readonly string[]): string {
  return `${ORPHAN_TASK_INTERRUPT_REASON}；对账时刻=${new Date(reconciledAt).toISOString()}；死因=${gaps.join('；')}`;
}

export function toCharacterTaskWithRestartResume(
  record: PersistedTaskRecord,
  db: SqliteDatabaseLike
): CharacterTask {
  const marker = parseRestartResumeMarker(readTaskMeta(db, record.id)[RESTART_RESUME_TASK_META_KEY]);
  const task = toCharacterTask(record);
  return marker ? Object.assign(task, { restartResume: marker }) : task;
}

function runGit(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], {
      timeout: 10_000,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
  });
}

function workspaceDataDir(taskId: string, cwd: string): string | null {
  const taskDirectory = path.dirname(cwd);
  const workspacesDirectory = path.dirname(taskDirectory);
  if (path.basename(cwd) !== 'worktree' || path.basename(taskDirectory) !== taskId ||
      path.basename(workspacesDirectory) !== 'task-workspaces') return null;
  return path.dirname(workspacesDirectory);
}

interface WorkspaceEvidence {
  readonly leaseRef: TaskWorkspaceLeaseRef | null;
  readonly missing: readonly string[];
}

async function inspectWorkspaceEvidence(
  task: PersistedTaskRecord,
  options: OrphanTaskReconcileOptions
): Promise<WorkspaceEvidence> {
  let cwd: string | undefined;
  try {
    cwd = await options.resolveCwd?.(task);
  } catch {
    return task.workspace
      ? { leaseRef: null, missing: ['工作区登记缺'] }
      : { leaseRef: null, missing: [] };
  }
  const dataDir = cwd ? workspaceDataDir(task.id, cwd) : null;
  // 没带 workspace 的行（含 @since task_1797944001849_18 之前的旧派单式行）：登记处返回的
  //   标准 worktree 路径仍可证明它声明过工作区 —— 判定照旧，逐字不变。
  if (!task.workspace && !dataDir) return { leaseRef: null, missing: [] };
  if (!cwd || !dataDir) return { leaseRef: null, missing: ['工作区登记缺'] };

  let entries: readonly TaskWorkspaceRegistryEntry[];
  try {
    entries = await readTaskWorkspaceRegistry(dataDir);
  } catch {
    return { leaseRef: null, missing: ['工作区登记缺'] };
  }
  const own = entries.find((entry) => entry.taskId === task.id && entry.state === 'active');
  if (!own) return { leaseRef: null, missing: ['工作区登记缺'] };

  const missing: string[] = [];
  const occupiedBy = entries.find((entry) => entry.taskId !== task.id && entry.state === 'active' &&
    (entry.directory === own.directory || entry.branch === own.branch));
  if (occupiedBy) missing.push(`分支被占（${occupiedBy.taskId}）`);
  if (!existsSync(own.directory) || own.directory !== cwd) {
    missing.push('路径或分支不一致');
  } else {
    try {
      const [inside, branch] = await Promise.all([
        runGit(own.directory, ['rev-parse', '--is-inside-work-tree']),
        runGit(own.directory, ['rev-parse', '--abbrev-ref', 'HEAD']),
      ]);
      if (inside !== 'true' || branch !== own.branch) missing.push('路径或分支不一致');
    } catch {
      missing.push('路径或分支不一致');
    }
  }
  if (missing.length > 0) return { leaseRef: null, missing };

  const executionRoot = path.join(dataDir, 'task-workspaces', task.id, 'execution');
  return {
    leaseRef: {
      taskId: task.id,
      directory: own.directory,
      branch: own.branch,
      baseCommit: own.baseCommit,
      executionEnvironment: {
        dataDir: path.join(executionRoot, 'data'),
        logDir: path.join(executionRoot, 'logs'),
      },
    },
    missing: [],
  };
}

function summarizeTaskIds(taskIds: readonly string[]): string {
  const shown = taskIds.slice(0, RESTART_REQUEUE_LOG_MAX_IDS).join(', ');
  return taskIds.length > RESTART_REQUEUE_LOG_MAX_IDS ? `${shown} 等 ${taskIds.length} 条` : shown;
}

/**
 * 对账：证据齐全的 running 行转 queued 待续；证据缺失的行落 failed 并写明缺口。
 *
 * 幂等：只认 running 行 ⇒ 已收尾的行（completed / failed / cancelled）与 queued 行一个不碰；
 *   重复调用第二次是空转；续接轮再次成为 running 时可重新判证据、再次分流。
 */
export async function reconcileOrphanedTasks(
  db: SqliteDatabaseLike,
  options: OrphanTaskReconcileOptions = {}
): Promise<OrphanTaskReconcileResult> {
  // 建表兜底（幂等）：开机这条路不经过读口的建表步骤，老库 / 空库也得能跑。
  ensureCharacterTasksTable(db);
  const tasks = loadRunningTasks(
    db,
    options.instanceId === undefined ? {} : { instanceId: options.instanceId }
  );
  if (tasks.length === 0) return { reconciled: 0, taskIds: [], requeued: 0, requeuedTaskIds: [] };

  const interruptedAt = (options.now ?? Date.now)();
  const failed: Array<{
    readonly task: PersistedTaskRecord;
    readonly record: PersistedTaskRecord;
    readonly missing: readonly string[];
  }> = [];
  const requeuedTaskIds: string[] = [];
  const unhandedTaskIds: string[] = [];
  /** 在办豁免掉的行（导航不许判它们死 —— 见 options.isTaskLive）。 */
  const liveTaskIds: string[] = [];

  const syncLedger = (record: PersistedTaskRecord): void => {
    try {
      options.syncLedger?.(record);
    } catch (error) {
      options.logger?.(
        `[orphan-reconcile] 账本投影同步失败（${record.id}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };
  const handoffRequeued = (record: PersistedTaskRecord): void => {
    if (!options.onTaskRequeued) return;
    const logFailure = (error: unknown): void => {
      options.logger?.(`[orphan-reconcile] 待续交接失败（${record.id}）：${describe(error)}`);
    };
    try {
      void Promise.resolve(options.onTaskRequeued(record)).catch(logFailure);
    } catch (error) {
      logFailure(error);
    }
  };
  const persistFailed = (
    record: PersistedTaskRecord,
    missing: readonly string[]
  ): void => {
    upsertTaskPreservingUnknownMeta(db, record);
    updateTaskMeta(db, record.id, (meta) => {
      delete meta[RESTART_RESUME_TASK_META_KEY];
      meta[RESTART_EVIDENCE_GAP_TASK_META_KEY] = {
        interruptedAt,
        missingEvidence: [...missing],
        note: `续接证据缺口：${missing.join('；')}`,
      };
      return meta;
    });
    syncLedger(record);
  };

  for (const task of tasks) {
    // ★ 在办豁免（@since task_1798705582170_1）：本进程还认得它在办 ⇒ 它有人接
    //   ⇒ 不是「重启后没人接手的孤儿」⇒ 这一行不碰（不判死、不转待续、不改库）。
    //   判据缺省时（开机对账那一侧）不豁免任何行 —— 进程换代了，库里没有一条 running
    //   是活着的（既有口径逐字不变）。
    if (options.isTaskLive?.(task.id)) {
      liveTaskIds.push(task.id);
      continue;
    }
    const sessionId = typeof task.sessionId === 'string' ? task.sessionId.trim() : '';
    const workspace = sessionId
      ? await inspectWorkspaceEvidence(task, options)
      : { leaseRef: null, missing: [] };
    const missing = [
      ...(sessionId ? [] : ['session 缺']),
      ...restartResumeEvidenceGaps(db, task, sessionId, interruptedAt),
      ...workspace.missing,
    ];
    const handoffMissing = missing.length === 0 && !options.onTaskRequeued;
    if (missing.length > 0 || handoffMissing) {
      const gaps = handoffMissing ? ['交接未装配'] : missing;
      const record: PersistedTaskRecord = {
        ...task,
        status: 'failed',
        output: reconciliationFailureReason(interruptedAt, gaps),
        endedAt: interruptedAt,
      };
      persistFailed(record, gaps);
      failed.push({ task, record, missing: gaps });
      if (handoffMissing) unhandedTaskIds.push(task.id);
      continue;
    }

    const record: PersistedTaskRecord = {
      ...task,
      status: 'queued',
      output: '',
      startedAt: null,
      endedAt: null,
      sessionId: task.sessionId,
    };
    upsertTaskPreservingUnknownMeta(db, record);
    const marker: RestartResumeMarker = {
      sessionId,
      interruptedAt,
      ...(workspace.leaseRef ? { workspaceLeaseRef: workspace.leaseRef } : {}),
    };
    updateTaskMeta(db, task.id, (meta) => {
      delete meta[RESTART_EVIDENCE_GAP_TASK_META_KEY];
      meta[RESTART_RESUME_TASK_META_KEY] = marker;
      return meta;
    });
    syncLedger(record);
    handoffRequeued(record);
    requeuedTaskIds.push(task.id);
  }

  // 现场保存只服务 failed 行；queued 待续行必须保留原 worktree 给同一 session 接着做。
  for (const entry of failed) {
    const { task } = entry;
    try {
      const cwd = await options.resolveCwd?.(task);
      if (!options.rescueTaskArtifacts || !cwd) continue;
      const rescued = await options.rescueTaskArtifacts({
        taskId: task.id,
        cwd,
        // 原执行进程的内存 recorder 已消失；落盘事件不属于本对账口径，空日志不伪造现场。
        sessionLog: '',
      });
      if (!rescued) continue;
      const finalized: PersistedTaskRecord = {
        ...entry.record,
        output: appendTaskArtifactNotice(
          entry.record.output,
          taskArtifactRescueNotice(cwd, rescued)
        ),
      };
      persistFailed(finalized, entry.missing);
    } catch (error) {
      options.logger?.(
        `[orphan-reconcile] 孤儿任务现场保存失败（${task.id}）：${describe(error)}`
      );
    }
  }

  if (unhandedTaskIds.length > 0) {
    options.logger?.(
      `[orphan-reconcile] 交接未装配，${unhandedTaskIds.length} 条退化为 failed（${summarizeTaskIds(unhandedTaskIds)}）`
    );
  }
  if (requeuedTaskIds.length > 0) {
    options.logger?.(
      `[orphan-reconcile] 转待续 ${requeuedTaskIds.length} 条（${summarizeTaskIds(requeuedTaskIds)}）`
    );
  }
  if (liveTaskIds.length > 0) {
    options.logger?.(
      `[orphan-reconcile] 在办豁免 ${liveTaskIds.length} 条（${summarizeTaskIds(liveTaskIds)}）`
    );
  }
  return {
    reconciled: failed.length,
    taskIds: failed.map((entry) => entry.task.id),
    requeued: requeuedTaskIds.length,
    requeuedTaskIds,
  };
}

// ============================================================================
// 孤儿 queued 任务对账（@since task_255）
// ============================================================================

/**
 * 排队任务的孤儿判据：**角色已不存在**（任务永远不会被派发 ⇒ 永远排不完）。
 */
export const ORPHAN_QUEUED_NO_CHARACTER_REASON = `${RESTART_RECONCILED_FAILURE_PREFIX}：角色已不存在，任务未派发即作废`;

/**
 * 排队任务的孤儿判据：**所属副本已不存在**（副本没了 ⇒ 派发口不在了 ⇒ 永远排不完）。
 */
export const ORPHAN_QUEUED_NO_INSTANCE_REASON = `${RESTART_RECONCILED_FAILURE_PREFIX}：所属副本已不存在，任务未派发即作废`;

export interface OrphanQueuedReconcileOptions {
  /**
   * 副本范围（缺省 = **全副本**；与 running 对账同口径）。
   */
  readonly instanceId?: ProjectInstanceId;
  /** 角色是否还在（注入口 —— 「角色在不在」是运行真相，存储层答不了）。 */
  readonly characterExists: (characterId: string) => boolean;
  /**
   * 副本是否还登记着（注入口；缺省 = 一律当存在，**保守**）。
   *
   * why 缺省保守：注册表读不到不等于副本没了（读口故障 / 换机器）⇒ 误作废一条
   *   还能派的任务比漏作废一条幽灵任务更贵（活任务被无故判死）。
   */
  readonly instanceExists?: (instanceId: string) => boolean;
  /**
   * 任务账本投影同步口（SAC FIX6 · L1-M1）：queued 行落 failed 的 upsert 之后**同调用**一次
   *   （口径与 running 对账的 syncLedger 相同 —— 旁路写路径也要带投影，否则账本停旧相位）。
   * fire-and-forget：投影失败绝不影响对账（注入件契约 no-throw；这里仍兜一层）。
   */
  readonly syncLedger?: (record: PersistedTaskRecord) => void;
  /** 终态时间戳来源（测试注入）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

export interface OrphanQueuedReconcileResult {
  /** 对账成 failed 的行数。 */
  readonly reconciled: number;
  /** 被对账的任务 id（审计 / 日志用）。 */
  readonly taskIds: readonly string[];
  /** 逐条给出作废原因（哪一条是角色没了、哪一条是副本没了）。 */
  readonly reasons: readonly {
    readonly taskId: string;
    readonly reason: 'character_missing' | 'instance_missing' | 'restart_unresumable';
  }[];
}

/**
 * 对账：把「角色已不存在」或「所属副本已不存在」的 **queued** 行落成既有 failed 终态。
 *
 * why 必须做（task_255）：启动对账只收 running 行 ⇒ 幽灵排队任务永远没人管 ——
 *   角色的行已删、副本已删 ⇒ 永远不会有执行环来认领它 ⇒ 它永远停在 queued。
 *
 * why 还要收敛「无续接标记且超窗」的行（@since task_1797235640313_48）：角色与副本都在、
 *   但任务没有 restartResume 标记时，旧口径无条件放行 ⇒ 拉取式排队单 / 名册漂移行 /
 *   名额挤掉的行滞留成幽灵（真机样本 task_1796958702164_4：active 列表长期可见、
 *   状态查无、滞留超 24h）。现口径：`对账时刻 - createdAt` 已超 RESTART_RESUME_WINDOW_MS
 *   且无标记 ⇒ 落 failed（死因=排队行缺续接标记且超过续接窗口）；窗内的行与带合法标记的
 *   行照旧不碰。
 *
 * 禁止事项（与 running 对账同款口径）：
 *   1. 碰 running / awaiting_approval / completed / failed / cancelled —— **只认 queued**；
 *   2. 新增状态词 —— 复用既有 failed 终态，原因写进 output；
 *   3. 重新入队 / 自动重跑 —— 派发条件（角色/副本）已经不成立，重跑也是白跑；
 *   4. 改写归属 —— `instance_id` **原样保留**（落库不改写归属，与 running 对账一致）。
 *   5. 保留「永远排不完」的排队行（@since task_1797235640313_48）—— 角色 / 副本都健在、
 *      但**没有续接标记**（restartResume）且已超 RESTART_RESUME_WINDOW_MS 的 queued 行
 *      不会有执行环来认领（开机泵只接带标记的行），同样在此收敛落 failed；
 *      窗口内的行照旧放行（它走自己的执行环），带合法标记的行照旧交还开机泵。
 *
 * 幂等：第二次调用 reconciled = 0（已落 failed 的行不再是 queued）。
 * 同步：本单没有现场保存 ⇒ 整个对账是同步的（调用方在同一个同步块里就能看到终态）。
 */
export function reconcileOrphanQueuedTasks(
  db: SqliteDatabaseLike,
  options: OrphanQueuedReconcileOptions
): OrphanQueuedReconcileResult {
  // 建表兜底（幂等）：开机这条路不经过读口的建表步骤，老库 / 空库也得能跑。
  ensureCharacterTasksTable(db);
  const tasks = loadQueuedTasks(
    db,
    options.instanceId === undefined ? {} : { instanceId: options.instanceId }
  );
  if (tasks.length === 0) return { reconciled: 0, taskIds: [], reasons: [] };

  const endedAt = (options.now ?? Date.now)();
  const taskIds: string[] = [];
  const reasons: Array<{
    taskId: string;
    reason: 'character_missing' | 'instance_missing' | 'restart_unresumable';
  }> = [];

  for (const task of tasks) {
    let output: string;
    let reason: 'character_missing' | 'instance_missing' | 'restart_unresumable';
    // 拉取式任务（SAC A1）入队时**没有承接角色**（character_id 是占位值，认领时才确定）⇒
    //   「角色没了」这一条对它不成立，只受下面的副本归属约束；否则每次开机整条拉取队列都会被判成孤儿。
    if (task.source !== 'pull' && !options.characterExists(task.characterId)) {
      // 角色没了 ⇒ 派发环认领不了它 ⇒ 未派发即作废。
      reason = 'character_missing';
      output = `${ORPHAN_QUEUED_NO_CHARACTER_REASON}；对账时刻=${new Date(endedAt).toISOString()}（角色 ${task.characterId}）`;
    } else {
      // 归属副本按步 N2 的 COALESCE 口径取：NULL = 默认沙盒。
      //   默认沙盒**恒视为存在**（它就是历史数据的 catch-all）⇒ 旧行永远不被误判。
      const owner = task.instanceId ?? DEFAULT_INSTANCE_ID;
      const ownerExists =
        owner === DEFAULT_INSTANCE_ID
          ? true
          : options.instanceExists
            ? options.instanceExists(owner)
            : true;
      if (!ownerExists) {
        reason = 'instance_missing';
        output = `${ORPHAN_QUEUED_NO_INSTANCE_REASON}；对账时刻=${new Date(endedAt).toISOString()}（副本 ${owner}）`;
      } else {
        const sessionId = typeof task.sessionId === 'string' ? task.sessionId.trim() : '';
        // 无续接标记且已超窗口的行（task_1797235640313_48）：开机泵只接带 restartResume
        //   标记的行（见 restartResumeEvidenceGaps 对 raw === undefined 的放行），这类行
        //   永远没人认领 ⇒ 按「不可续接」收敛落 failed；窗口内的新派单照旧放行
        //   （它走自己的执行环），评估任务（team-plan-eval 前缀）跨重启没有续跑通道，
        //   同样不豁免 —— 豁免只会把死单保成幽灵。
        const hasResumeMarker =
          readTaskMeta(db, task.id)[RESTART_RESUME_TASK_META_KEY] !== undefined;
        const pastResumeWindow = endedAt - task.createdAt > RESTART_RESUME_WINDOW_MS;
        if (!hasResumeMarker && pastResumeWindow) {
          reason = 'restart_unresumable';
          output = reconciliationFailureReason(endedAt, ['排队行缺续接标记且超过续接窗口']);
          const staleQueued: PersistedTaskRecord = { ...task, status: 'failed', output, endedAt };
          upsertTask(db, staleQueued);
          updateTaskMeta(db, task.id, (meta) => {
            delete meta[RESTART_RESUME_TASK_META_KEY];
            meta[RESTART_EVIDENCE_GAP_TASK_META_KEY] = {
              interruptedAt: endedAt,
              missingEvidence: ['queued 行缺续接标记'],
              note: output,
            };
            return meta;
          });
          try {
            options.syncLedger?.(staleQueued);
          } catch (error) {
            options.logger?.(
              `[orphan-queued-reconcile] 账本投影同步失败（${task.id}）：${error instanceof Error ? error.message : String(error)}`
            );
          }
          taskIds.push(task.id);
          reasons.push({ taskId: task.id, reason });
          continue;
        }
        const gaps = restartResumeEvidenceGaps(db, task, sessionId, endedAt, true);
        if (gaps.length === 0) continue; // 可交还既有开机泵的合法 queued 行不碰。
        reason = 'restart_unresumable';
        output = reconciliationFailureReason(endedAt, gaps);
      }
    }
    const finalized: PersistedTaskRecord = {
      ...task,
      status: 'failed',
      output,
      endedAt,
    };
    upsertTask(db, finalized);
    if (reason === 'restart_unresumable') {
      updateTaskMeta(db, task.id, (meta) => {
        delete meta[RESTART_RESUME_TASK_META_KEY];
        meta[RESTART_EVIDENCE_GAP_TASK_META_KEY] = {
          interruptedAt: endedAt,
          missingEvidence: ['queued 行不可续接'],
          note: output,
        };
        return meta;
      });
    }
    // 账本投影跟写（SAC FIX6 · L1-M1）：口径同 running 对账 —— 投影失败不碰对账结果。
    try {
      options.syncLedger?.(finalized);
    } catch (error) {
      options.logger?.(
        `[orphan-queued-reconcile] 账本投影同步失败（${task.id}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
    taskIds.push(task.id);
    reasons.push({ taskId: task.id, reason });
  }

  if (taskIds.length > 0) {
    options.logger?.(
      `[orphan-queued-reconcile] ${taskIds.length} 条排队任务已落 failed（`
        + reasons.map((entry) => `${entry.taskId}=${entry.reason}`).join(', ')
        + '）'
    );
  }

  return { reconciled: taskIds.length, taskIds, reasons };
}

// ============================================================================
// 实例数据源（SQLite 行 → 整份快照）
// ============================================================================

export interface SqliteInstanceDataSourceOptions {
  /**
   * mission 来源（**纯内存态** —— mission 是纯内存状态机，不落库，design §1.2.1 的注释）。
   * 缺省 = 该副本没有编组任务（空集合）—— 读口不编造。
   */
  readonly missions?: InstanceMissionsProvider;
  /**
   * 角色档案的**运行态**来源（@since task_210_06 —— 见 InstanceCharactersProvider 的注释）。
   *
   * 专用服务拓扑里 characters 表没有写入点（角色跨重启的唯一事实源是 world-snapshot.json，
   * 开机水合进 core store）⇒ 读口必须把这份运行真相读进来，否则 `project.enter`
   * 的整份替换会把水合好的角色 / 单位 / 任务擦掉（task_210_06 真实事故）。
   *
   * 合并口径：**store 先占位，库行按 id 补缺**（与 boot 恢复「快照先到先占、库补缺」同款）：
   *   - store 侧已按副本过滤（provider 口径），库行继续走 COALESCE 读侧 —— 双侧都不串副本；
   *   - store 赢 id 冲突：store 是运行期裁决后的最新真相（改名 / 升级 / 会话绑定都在它身上），
   *     库行是渲染侧旧档案，拿它覆盖运行态 = 状态回退；
   *   - 每副本上限照旧（MAX_CHARACTERS_PER_INSTANCE），store 排前（运行真相优先可见）；
   *   - 脏行（id / name 为空）照旧跳过 —— 不编造档案。
   * 缺省 = 只读库（嵌入式旧口径，行为不变）。
   */
  readonly characters?: InstanceCharactersProvider;
  /**
   * 历史公平轮里每个角色最多读回多少条终态任务（缺省 = TASK_HISTORY_LOAD_LIMIT = 20，与历史面板同窗口）。
   *
   * @since task_1796769725970_1 起它是**公平轮的每角色上限**，不再是每角色的硬上限：
   *   在办任务先装（不占这个窗口）、余量补齐按副本内全局最近补终态任务
   *   ⇒ 单个角色最终可能多于这个数（总量仍 ≤ MAX_TASKS）。
   */
  readonly taskWindow?: number;
  /**
   * 副本项目根解析口（**步 N6 物化要用**：roster 在副本根的 `.stratix/roster`）。
   *
   * 缺省 = 不物化（没有根 ⇒ 不知道该读哪份 roster ⇒ 什么都不做，不猜）。
   */
  readonly resolveInstanceRoot?: (instanceId: ProjectInstanceId) => string | undefined;
  /** 孤儿 running 任务的工作区现场保存口；复用 task_163 的 Node 实现，由 service 组合根注入。 */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
  /**
   * 孤儿任务的执行现场目录（cwd）解析口（@since task_243）。
   *
   * 缺省 = 该副本的项目根（`resolveInstanceRoot`）—— 既有口径。
   * 组合根可给更准的口径（隔离工作区任务用它自己的 worktree 目录：主检出里看不到那些
   *   未提交改动，拿项目根当 cwd 会把**别人的**改动当成本任务的现场）。
   */
  readonly resolveTaskCwd?: (
    task: PersistedTaskRecord
  ) => string | undefined | Promise<string | undefined>;
  /**
   * 任务账本投影同步口（SAC FIX6 · L1-M1）：透传给 `read()` 内部的孤儿 running 对账 ——
   *   `project.enter` 每次装载都可能对账出 failed 行，投影必须同拍跟上（口径见
   *   {@link OrphanTaskReconcileOptions.syncLedger}）。缺省 = 不接。
   */
  readonly syncLedger?: (record: PersistedTaskRecord) => void;
  /** 透传 running 转 queued 的逐行交接口；缺省 = 证据齐全的行也退化为 failed，不制造无人接走的 queued。 */
  readonly onTaskRequeued?: (record: PersistedTaskRecord) => void | Promise<void>;
  /**
   * **在办判据**（@since task_1798705582170_1）：该副本此刻**本进程还在执行**的任务 id。
   *
   * why 需要它（导航不许判活任务死）：读口的对账判的是「进程重启后没人接手的 running」，
   *   而**导航不是重启** —— 切副本时那条任务可能正在本进程里跑着（2026-12-31 真机事故：
   *   在途任务被写成 `reconciled_after_restart`）。有了这份判据，读口只判「没人接」的 running 行。
   *
   * 缺省 = 不接（判不出在办 ⇒ 照旧判死，行为与修前逐字一致）。
   */
  readonly liveTaskIds?: (instanceId: ProjectInstanceId) => ReadonlySet<string>;
  /** 终态时间戳来源（测试可注入固定值）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 副本任务装载的选段（@since task_1796769725970_1）：**在办优先 + 历史公平 + 余量补齐**。
 *
 * why 改（真机事故 2026-12-09，专用实例 master d19c3a44）：旧口径「按名册顺序逐角色取最近
 *   taskWindow 条、总量一到 MAX_TASKS 就停」⇒ 名册前几个角色的历史把名额占满，第 8 位起全是
 *   0 条 ⇒ 靠后角色的 queued 任务装不进世界态（requeueOnBoot 扫不到、永远没人执行），
 *   历史任务对 stratix_task_status / HUD 不可见。
 *
 * 顺序：
 *   ① **在办优先**：该副本**名册内角色**的全部在办任务（queued / running / awaiting_approval）
 *      先装 —— 任何一个角色、不管名册排第几、也不管它在该角色的历史里排第几；上限 MAX_TASKS；
 *   ② **历史公平**：剩余名额 = MAX_TASKS − 在办数；每角色窗口 =
 *      min(taskWindow, max(1, floor(剩余名额 ÷ 角色数)))，按名册顺序各取这么多条最近的终态任务；
 *   ③ **余量补齐**：还有空位 ⇒ 按名册内「全局最近」补终态任务，直到 MAX_TASKS 或没有更多；
 *   ④ 最终按 created_at 升序（同刻按 id 字典序），总量不超过 MAX_TASKS。
 * 在办任务永远不被历史挤掉；终态与在办两轮的状态词表互斥 ⇒ 不会重复装同一条。
 * **只装名册内角色的任务**（①②③ 都带名册）：世界里没有的角色，它的任务不进世界态 ——
 *   与旧口径「逐角色读 ⇒ 没有角色档案时任务不进内存」是同一条不变量（task_243 的用例钉着它）。
 *   唯一的例外是**拉取式任务**（SAC A1，只在 ①）：它们的 character_id 是入队占位值，按
 *   `source = 'pull'` 放行 —— 旧的不变量针对的是「characterId 悬空的派单」，拉取式任务本来就没有承接人。
 *
 * 纯读：只经 DAO 的读口取行，不写库、不造数据（读不到就是读不到）。
 * why 单独成函数：四步的分支（在办为空 / 窗口取下限 1 / 有无余量）要能脱离进程单独测。
 */
function loadInstanceTasks(
  db: SqliteDatabaseLike,
  params: {
    readonly instanceId: ProjectInstanceId;
    /** 名册顺序（store 运行真相先占位 + 库行补缺）。 */
    readonly characters: readonly CharacterView[];
    /** 公平轮的每角色上限（缺省 TASK_HISTORY_LOAD_LIMIT）。 */
    readonly taskWindow: number;
  }
): PersistedTaskRecord[] {
  // 只装名册内角色的任务；名册为空 ⇒ 世界里没有角色 ⇒ 一条不装（整批读必须显式短路，
  //   否则会灌进一批 characterId 悬空的任务 —— 旧口径逐角色读天然不会）。
  const characterIds = params.characters.map((character) => character.id);
  if (characterIds.length === 0) return [];

  const loaded: PersistedTaskRecord[] = [];
  const loadedIds = new Set<string>();
  /** 装到 MAX_TASKS 为止；已装的（按 id）跳过。 */
  const take = (records: readonly PersistedTaskRecord[]): void => {
    for (const record of records) {
      if (loaded.length >= MAX_TASKS) return;
      if (loadedIds.has(record.id)) continue;
      loadedIds.add(record.id);
      loaded.push(record);
    }
  };

  // ① 在办优先：名册内任何一个角色、不管名册排第几。
  //    拉取式任务（SAC A1）一并装：它们的 character_id 是占位值，不在任何名册里 ——
  //    不装进世界态就没人能认领（认领读的是世界态），重启后整条拉取队列会凭空消失。
  take(
    loadInFlightTasks(db, {
      instanceId: params.instanceId,
      limit: MAX_TASKS,
      characterIds,
      includePull: true,
    })
  );

  // ② 历史公平：剩余名额按角色数均分（下限 1 —— 名额再紧也不让任何角色空手）；
  //    某角色用不满的份额不转给后面的角色，留给 ③ 按全局最近补（先到先占会回到旧事故）。
  const fairWindow = Math.min(
    params.taskWindow,
    Math.max(1, Math.floor((MAX_TASKS - loaded.length) / characterIds.length))
  );
  for (const character of params.characters) {
    if (loaded.length >= MAX_TASKS) break;
    take(
      loadRecentTerminalTasks(db, {
        instanceId: params.instanceId,
        characterIds: [character.id],
        limit: fairWindow,
        excludeIds: [...loadedIds],
      })
    );
  }

  // ③ 余量补齐：名册内全局最近的终态任务（剔除已装的）；读口够数时恒回满额 ⇒ 一次调用到位。
  if (loaded.length < MAX_TASKS) {
    take(
      loadRecentTerminalTasks(db, {
        instanceId: params.instanceId,
        limit: MAX_TASKS - loaded.length,
        excludeIds: [...loadedIds],
        characterIds,
      })
    );
  }

  // ④ 最终顺序：created_at 升序，同刻按 id 字典序。
  return loaded.sort((left, right) =>
    left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

/**
 * 造 SQLite 侧的实例数据源。
 *
 * ★ **副本归属口径**（@since v3.3，task_198 / M2-01）：库里已有 `instance_id` 列 ⇒
 *   读口**按副本过滤**（`COALESCE(instance_id, 'wsp_sandbox')` 命中）⇒ 进副本 A 只读到 A 的行，
 *   旧行（`instance_id IS NULL`）语义上归默认沙盒 ⇒ 存量数据在切副本后照常读得到。
 *
 * ★ **步 N6 物化**（@since v3.3，task_202 / M2-05）：读之前先把该副本的 roster 角色物化成行
 *   （契约 → 运行层，单向；详见文件头与 roster-materializer.ts）。
 */
export function createSqliteInstanceDataSource(
  db: SqliteDatabaseLike,
  options: SqliteInstanceDataSourceOptions = {}
): InstanceDataSource {
  const taskWindow = options.taskWindow ?? TASK_HISTORY_LOAD_LIMIT;

  const read = async (instanceId: ProjectInstanceId): Promise<EntitySnapshot> => {
    // 建表兜底（幂等）：老库 / 测试库上直接调也能读，不要求调用方先建表。
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    // 步 N6：契约 → 运行层的物化（roster → 本副本的 characters 行）。
    //   why 在读之前：物化出来的行正是本副本要读的行 ⇒ 不会「建了却看不到」。
    //   why 对沙盒不做：沙盒是历史数据的 catch-all（物化会与存量行撞车）——
    //     把沙盒存量归入某个项目是步 N7 的显式迁移动作，不在这里悄悄做。
    const projectRoot = options.resolveInstanceRoot?.(instanceId);
    if (projectRoot) {
      materializeInstanceRoster(db, {
        instanceId,
        projectRoot,
        ...(options.logger ? { logger: options.logger } : {}),
      });
    }

    // 在构造恢复快照之前对账：本次读回的内存态与 SQLite 都直接看到 queued 待续或 failed。
    //   设计 B1 改写 task_164 的「绝不重新入队」：仅证据齐全的行转 queued，且仍不调用 transport；
    //   证据不足照旧 failed。cwd 优先取组合根的工作区登记路径，普通任务才回落项目根。
    // ★ 在办豁免（@since task_1798705582170_1）：**导航不是重启** —— 读口的对账只判
    //   「没人接」的 running 行；本进程还认得在办的那些（判据由组合根注入）一律不碰。
    //   开机对账（全副本、不注入判据）逐字不变 —— 那才是「进程换代了」的地方。
    const liveTaskIds = options.liveTaskIds?.(instanceId);
    await reconcileOrphanedTasks(db, {
      instanceId,
      resolveCwd: (task) => options.resolveTaskCwd?.(task) ?? projectRoot,
      ...(options.rescueTaskArtifacts ? { rescueTaskArtifacts: options.rescueTaskArtifacts } : {}),
      ...(options.syncLedger ? { syncLedger: options.syncLedger } : {}),
      ...(options.onTaskRequeued ? { onTaskRequeued: options.onTaskRequeued } : {}),
      ...(liveTaskIds ? { isTaskLive: (taskId: string) => liveTaskIds.has(taskId) } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    });

    // 角色档案 = **store 运行真相先占位 + 库行按 id 补缺**（task_210_06，口径见 options.characters）。
    //   专用服务拓扑里 characters 表没有写入点：只读库会把开机水合好的角色读没
    //   ⇒ units（同一投影）与 tasks（按角色循环读）一起归零，replaceEntities 再整份擦掉。
    const characters: CharacterView[] = [];
    const knownCharacterIds = new Set<string>();
    for (const view of options.characters?.(instanceId) ?? []) {
      // 上限 = **每副本**口径（本 loader 只读该副本的行）。
      if (characters.length >= MAX_CHARACTERS_PER_INSTANCE) break;
      // 脏行（id / name 为空）跳过 —— 与 buildRestoreInjection 同一口径（不编造档案）。
      if (!view.id || !view.name) continue;
      if (knownCharacterIds.has(view.id)) continue;
      knownCharacterIds.add(view.id);
      characters.push(view);
    }
    for (const record of loadCharacters(db, { instanceId })) {
      // 上限 = **每副本**口径（本 loader 只读该副本的行）。
      if (characters.length >= MAX_CHARACTERS_PER_INSTANCE) break;
      // store 已占位的 id 由 store 赢（运行真相优先，见 options.characters 注释）。
      if (knownCharacterIds.has(record.id)) continue;
      const view = recordToCharacterView(record);
      // 脏行（id / name 为空）跳过 —— 与 buildRestoreInjection 同一口径（不编造档案）。
      if (view) {
        knownCharacterIds.add(view.id);
        characters.push(view);
      }
    }
    const units: UnitView[] = characters.map(toCharacterUnit);

    const sessions: SessionRecord[] = listSessionRecords(db, {
      limit: MAX_SESSIONS,
      instanceId,
    }).map(toSessionRecord);

    // 任务装载：**在办优先 + 历史公平**（task_1796769725970_1，选段逻辑见 loadInstanceTasks）。
    //   总量不超过 MAX_TASKS（随 WorldState 全量广播，体积必须有界）。
    const tasks = loadInstanceTasks(db, { instanceId, characters, taskWindow })
      .map((record) => toCharacterTaskWithRestartResume(record, db));

    const missions: readonly MissionView[] = options.missions?.(instanceId) ?? [];

    // 盖上实例归属：**内存态**里每个实体都该说清自己属于谁
    //   （下游按 instanceId 过滤 —— M1-10 的桥接层过滤靠的就是这个字段）。
    return {
      missions: missions.map((mission) => ({ ...mission, instanceId })),
      tasks: tasks.map((task) => ({ ...task, instanceId })),
      sessions: sessions.map((session) => ({ ...session, instanceId })),
      characters: characters.map((character) => ({ ...character, instanceId })),
      units: units.map((unit) => ({ ...unit, instanceId })),
    };
  };

  return { read };
}
