/**
 * 文件职责：**启动恢复时的孤儿 running 任务对账**（task_243）——
 *   把「执行进程已随 service 消失」的 running 任务行落成**既有 failed 终态**。
 *
 * 为什么独立成件（而不是塞进某个读口里）：对账是**启动恢复**的义务，
 *   不是「读某副本」的副作用 —— 开机是大厅态（activeInstanceId = null），
 *   没人进副本 ⇒ 挂在读口上的对账永远不会发生（真机事故 task_1796484860562_16：
 *   service 23:41:54 重启后该行到 23:56 仍是 running / ended_at=NULL）。
 *   两个调用方（开机恢复 / 进副本读口）共用这一份实现 ⇒ 口径不会漂移。
 *
 * 输入：一个 better-sqlite3 兼容的数据库连接（SqliteDatabaseLike）+ 对账口径。
 * 输出：对账结果（条数 + 任务 id 列表）。
 *
 * 禁止事项：
 *   1. 重新入队 / 调用 transport —— 进程已消失，任务**绝不自动重跑**（task_164 合同）；
 *   2. 发明新状态词 —— 复用既有 failed 终态（status='failed'），失败原因写进 output；
 *   3. 碰 queued / completed / failed / cancelled —— 只有 running 是孤儿；
 *   4. 把「保存现场」当前置 —— 现场保存是旁路：它坏了也必须把任务落成 failed；
 *   5. 跨副本改写 —— 每条行只在自己的副本里收尾（instance_id 原样保留）。
 *
 * ============ 两段式：终态先落，现场后补 ============
 *   ① **同步段**（无 await）：先把 running 行落成 failed（output=中断原因、endedAt=now）。
 *      调用方在同一个同步块里就能看到终态 —— 开机那一刻库里不该再有「进程已死却仍 running」的行。
 *   ② **异步段**（现场保存）：git 现场是 IO，不能挡住终态；保存完把现场位置**追加**进 output。
 *      两段写的是同一行、同一 endedAt ⇒ 幂等（重复对账不会改写终态时间）。
 *
 * @since task_243。
 */

import type { ProjectInstanceId } from '../../../core/types';
import {
  appendTaskArtifactNotice,
  taskArtifactRescueNotice,
  type TaskArtifactRescue,
} from '../task-artifact-rescue';

import type { SqliteDatabaseLike } from './game-save-dao';
import {
  ensureCharacterTasksTable,
  loadRunningTasks,
  upsertTask,
  type PersistedTaskRecord,
} from './task-record-dao';

/** service 消失后遗留 running 行的统一失败原因（沿用既有 failed 终态，不扩状态词表）。 */
export const ORPHAN_TASK_INTERRUPT_REASON = '服务重启导致执行中断';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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
  /** 终态时间戳来源（测试可注入固定值）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

export interface OrphanTaskReconcileResult {
  /** 对账成 failed 的行数。 */
  readonly reconciled: number;
  /** 被对账的任务 id（审计 / 日志用）。 */
  readonly taskIds: readonly string[];
}

/**
 * 对账：把范围内仍处于 running 的任务行落成既有 failed 终态。
 *
 * 幂等：只认 running 行 ⇒ 已收尾的行（completed / failed / cancelled）与 queued 行一个不碰；
 *   重复调用第二次是空转（没有 running 行可对账）。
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
  if (tasks.length === 0) return { reconciled: 0, taskIds: [] };

  const endedAt = (options.now ?? Date.now)();

  // ===== ① 同步段：终态先落（这一段没有 await ⇒ 调用方在同一个同步块里就能看到终态）=====
  for (const task of tasks) {
    upsertTask(db, {
      ...task,
      status: 'failed',
      output: ORPHAN_TASK_INTERRUPT_REASON,
      endedAt,
    });
  }

  // ===== ② 异步段：现场保存（旁路）→ 把现场位置追加进 output =====
  for (const task of tasks) {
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
      upsertTask(db, {
        ...task,
        status: 'failed',
        output: appendTaskArtifactNotice(
          ORPHAN_TASK_INTERRUPT_REASON,
          taskArtifactRescueNotice(cwd, rescued)
        ),
        endedAt,
      });
    } catch (error) {
      // 现场保存是旁路：即便注入件违约抛错，终态（①）已经落好，这里只记日志。
      options.logger?.(
        `[orphan-reconcile] 孤儿任务现场保存失败（${task.id}）：${describe(error)}`
      );
    }
  }

  return { reconciled: tasks.length, taskIds: tasks.map((task) => task.id) };
}
