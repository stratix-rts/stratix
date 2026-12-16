/**
 * 文件职责：**跨重启对账的三方一致判据**（纯函数层）——
 *   服务启动时把「在途任务 / 存活 worker 进程 / 磁盘工作区与 WIP 交付」三方摆到一张
 *   桌子上对账，分类出三类漂移，并给出每类该走哪条**既有**处置路径。
 *
 * 三方（口径写死，见 SPEC「跨重启对账」一节）：
 *   - **A = 在途任务**：名册（任务库里的活态行）∪ 台账（工作区账本里 state=active/restored
 *     的记录 —— 台账说「这个工作区在用」，它就是在途的另一半真相）；
 *   - **B = 存活 worker 进程**：托管会话还活着、pid 可探；
 *   - **C = 磁盘工作区与 WIP 交付**：工作区目录还在盘上，且有「干活痕迹」
 *     （未提交改动 / 相对基点的新提交 / 已落 WIP 快照）。
 *
 * 三类漂移与处置（**不发明第三种相位** —— 只用既有相位与既有处置通道）：
 *   ① **B 死 C 活**（进程没了，工作区还在干活）⇒ 打捞：走既有现场保存（rescue）语义留痕，
 *      **不静默判死**；
 *   ② **A 活 B 死**（登记在途，进程没了，也没有 WIP）⇒ 判死：台账那条记录按既有状态机
 *      迁出在途态；名册那一行的终态由既有 running 对账通道拥有（本单只出判定 + 审计留痕）；
 *   ③ **C 有 A/B 全无**（孤儿 worktree：登记处外或无任务归属）⇒ 产出回收建议清单，
 *      走既有 reclaim 语义；**本单不自动删盘**。
 *
 * 另有一类**观察项**（不是漂移处置，是留痕）：B 活但名册里没有在途任务 ⇒
 *   「判死后进程还在干活」（task_261「判死真停」的反例形状）—— 只报 pid 与事实，不动手。
 *
 * 禁止事项：
 *   1. 在这里做 IO —— 本文件只有纯类型与纯判据（事实由 node 侧喂进来）；
 *   2. 新造失败码 / 新造任务相位 —— 判死沿用既有对账死因词表，处置只落在既有通道上；
 *   3. 在这里删盘 —— 回收只出建议清单，删盘归既有 reclaim CLI；
 *   4. 判死「可续接」的任务 —— 有续接证据的由既有续接通道接回去，本单只记「待续」。
 *
 * @since task_1797399463686_10（跨重启对账：启动核对任务/进程/worktree 三方一致）。
 */

import type { TaskStatus } from '../../core/types';

/** 名册里的一条**在途**任务（三方之一 · A）。 */
export interface ReconcileRosterTask {
  readonly taskId: string;
  /** 任务相位（既有六值之一）。 */
  readonly status: TaskStatus;
  /** worker 会话 id（没有 ⇒ 没有可续接的会话）。 */
  readonly sessionId: string | null;
}

/** 台账里的一条**在途**工作区记录（三方之一 · A 的另一半）。 */
export interface ReconcileLedgerTask {
  readonly taskId: string;
  /** 工作区路径（台账记的那一份）。 */
  readonly path: string;
  /** 分支。 */
  readonly branch: string;
  /** 台账当前态（active / restored = 还在用；archived / destroyed = 不在途）。 */
  readonly state: 'active' | 'restored' | 'archived' | 'destroyed';
  /** 台账最近一次落账时刻（毫秒）。 */
  readonly updatedAt: number;
}

/** 一条**存活 worker 进程**的事实（三方之一 · B）。 */
export interface ReconcileLiveWorker {
  readonly taskId: string;
  readonly sessionId: string | null;
  /** 宿主可见 pid（探不到 ⇒ null）。 */
  readonly pid: number | null;
}

/** 磁盘上的一个工作区（三方之一 · C）。 */
export interface ReconcileWorkspace {
  readonly taskId: string;
  /** worktree 目录（绝对路径）。 */
  readonly directory: string;
  readonly branch: string;
  /** 目录还在盘上。 */
  readonly exists: boolean;
  /** 有「干活痕迹」：未提交改动 / 相对基点的新提交 / 已落 WIP 快照。 */
  readonly hasWorkEvidence: boolean;
  /** 证据可不可信（git 探不到 ⇒ 证据未知，不当成「没有痕迹」）。 */
  readonly evidenceKnown: boolean;
  /** 人话补充（证据细节）。 */
  readonly detail?: string;
  /** 登记处（task-workspaces/registry.json）里有没有这一条。 */
  readonly registered: boolean;
}

/** 一次对账的全部事实（三方 + 辅助判定位）。 */
export interface TaskWorkspaceReconcileFacts {
  /** 名册在途任务（库行）。 */
  readonly roster: readonly ReconcileRosterTask[];
  /** 台账在途工作区记录。 */
  readonly ledger: readonly ReconcileLedgerTask[];
  /** 存活 worker 进程。 */
  readonly liveWorkers: readonly ReconcileLiveWorker[];
  /** 磁盘上的工作区（含登记处外的）。 */
  readonly workspaces: readonly ReconcileWorkspace[];
  /**
   * 这些任务**可续接**（既有续接证据齐全 ⇒ 既有通道能把活接回去）。
   *
   * why 要单独给：本单不判死可续接的任务 —— 判死会毁掉跨重启续接这条路。
   */
  readonly resumableTaskIds?: readonly string[];
  /**
   * 这些任务在任务库里**查无此行**（无任务归属）。
   *
   * why 要单独给：孤儿 worktree 的判据是「无任务归属」，不是「不在途」——
   *   终态任务的工作区归既有 reclaim CLI 管（它按终态 + 保留期回收），
   *   本单不重复收它。
   */
  readonly unknownTaskIds?: readonly string[];
}

/** 漂移的类别。 */
export type TaskWorkspaceDriftKind =
  /** 规则①：进程死了但工作区还在干活 ⇒ 打捞。 */
  | 'process_dead_work_alive'
  /** 规则②：登记在途但进程没了（且无 WIP）⇒ 判死。 */
  | 'task_live_process_dead'
  /** 规则③：孤儿 worktree（C 有，A/B 全无）⇒ 回收建议。 */
  | 'orphan_workspace'
  /** 观察项：进程还活着但名册里没有在途任务 ⇒ 只留痕。 */
  | 'live_without_task'
  /** 观察项：相位本来就期望没有 worker（queued 未派 / awaiting_approval 等审批）⇒ 不判死。 */
  | 'phase_expects_no_worker'
  /** 观察项：可续接 ⇒ 既有续接通道接管，本单不判死。 */
  | 'resumable_pending'
  /** 观察项：一切一致。 */
  | 'consistent';

/** 一条漂移判定（分类 + 事实 + 处置方向）。 */
export interface TaskWorkspaceDriftItem {
  readonly kind: TaskWorkspaceDriftKind;
  readonly taskId: string;
  /** 名册相位（查不到 ⇒ null）。 */
  readonly status: TaskStatus | null;
  /** 存活 worker 的 pid（没有 ⇒ null）。 */
  readonly pid: number | null;
  readonly sessionId: string | null;
  /** 工作区目录（没有 ⇒ null）。 */
  readonly directory: string | null;
  readonly branch: string | null;
  /** 机器可读的原因码。 */
  readonly reason: string;
  /** 人话补充。 */
  readonly detail: string;
  /** 有没有干活痕迹。 */
  readonly hasWorkEvidence: boolean;
  /** 台账里有没有这条（在途台账记录）。 */
  readonly ledgerActive: boolean;
}

/** 一次对账的判定结果（六类分桶 + 计数）。 */
export interface TaskWorkspaceReconcilePlan {
  /** 规则①：打捞清单。 */
  readonly rescues: readonly TaskWorkspaceDriftItem[];
  /** 规则②：判死清单。 */
  readonly deaths: readonly TaskWorkspaceDriftItem[];
  /** 规则③：孤儿 worktree（回收建议清单的原料）。 */
  readonly orphans: readonly TaskWorkspaceDriftItem[];
  /** 观察项：进程活着但名册里没有在途任务。 */
  readonly liveWithoutTask: readonly TaskWorkspaceDriftItem[];
  /** 观察项：相位期望无 worker / 可续接 ⇒ 不判死。 */
  readonly deferred: readonly TaskWorkspaceDriftItem[];
  /** 观察项：一切一致。 */
  readonly consistent: readonly TaskWorkspaceDriftItem[];
  /** 计数（给日志与审计用）。 */
  readonly stats: {
    readonly rosterInflight: number;
    readonly ledgerActive: number;
    readonly liveWorkers: number;
    readonly workspaces: number;
    readonly rescues: number;
    readonly deaths: number;
    readonly orphans: number;
  };
}

/** 相位是否**期望**有活着的 worker 进程。 */
export function phaseExpectsLiveWorker(status: TaskStatus | null | undefined): boolean {
  // 只有 running 才期望：queued = 还没派发（进程本就不在），awaiting_approval = 等人审批。
  return status === 'running';
}

/**
 * 三方对账的**唯一判据**（纯函数）。
 *
 * 口径（逐条）：
 *   1. **一切一致**（名册在途 running + 进程活着）⇒ consistent；
 *   2. **规则①**：在途 running、进程没了、但工作区有干活痕迹 ⇒ rescue（打捞，不判死）；
 *   3. **规则②**：在途 running、进程没了、也没有干活痕迹 ⇒ death（判死）；
 *      —— 但**可续接**的不判死（既有续接通道能接回去）⇒ deferred；
 *   4. **规则③**：工作区在盘上，名册与台账都没有在途归属、进程也不在 ⇒ orphan（回收建议）；
 *   5. **观察项**：进程活着但名册没有在途任务 ⇒ liveWithoutTask（判死后还在干活的形状）；
 *   6. 其余活态（queued / awaiting_approval）⇒ deferred（不判死）。
 *
 * 幂等：同一份事实重复对账 ⇒ 同一份判定（纯函数，无副作用）。
 */
export function decideTaskWorkspaceReconcile(
  facts: TaskWorkspaceReconcileFacts,
): TaskWorkspaceReconcilePlan {
  const rosterById = new Map(facts.roster.map((task) => [task.taskId, task]));
  const ledgerById = new Map(facts.ledger.map((record) => [record.taskId, record]));
  const liveById = new Map(facts.liveWorkers.map((worker) => [worker.taskId, worker]));
  const workspaceById = new Map(facts.workspaces.map((entry) => [entry.taskId, entry]));
  const resumable = new Set(facts.resumableTaskIds ?? []);
  const unknownTask = new Set(facts.unknownTaskIds ?? []);

  const rescues: TaskWorkspaceDriftItem[] = [];
  const deaths: TaskWorkspaceDriftItem[] = [];
  const orphans: TaskWorkspaceDriftItem[] = [];
  const liveWithoutTask: TaskWorkspaceDriftItem[] = [];
  const deferred: TaskWorkspaceDriftItem[] = [];
  const consistent: TaskWorkspaceDriftItem[] = [];

  const taskIds = new Set<string>([
    ...rosterById.keys(),
    ...ledgerById.keys(),
    ...liveById.keys(),
    ...workspaceById.keys(),
  ]);

  for (const taskId of [...taskIds].sort()) {
    const rosterTask = rosterById.get(taskId) ?? null;
    const ledgerRecord = ledgerById.get(taskId) ?? null;
    const worker = liveById.get(taskId) ?? null;
    const workspace = workspaceById.get(taskId) ?? null;
    const ledgerActive =
      ledgerRecord !== null &&
      (ledgerRecord.state === 'active' || ledgerRecord.state === 'restored');
    const workEvidence = workspace?.hasWorkEvidence === true;
    const base = {
      taskId,
      status: rosterTask?.status ?? null,
      pid: worker?.pid ?? null,
      sessionId: worker?.sessionId ?? rosterTask?.sessionId ?? null,
      directory: workspace?.directory ?? ledgerRecord?.path ?? null,
      branch: workspace?.branch ?? ledgerRecord?.branch ?? null,
      hasWorkEvidence: workEvidence,
      ledgerActive,
    };

    // ── 进程还活着 ──
    if (worker !== null) {
      if (rosterTask !== null && phaseExpectsLiveWorker(rosterTask.status)) {
        consistent.push({ ...base, kind: 'consistent', reason: 'worker_alive', detail: '进程在，名册在途 ⇒ 一致' });
        continue;
      }
      // 名册里没有在途任务（或相位本就不该有进程），进程却还活着 ⇒ 判死后还在干活的形状。
      liveWithoutTask.push({
        ...base,
        kind: 'live_without_task',
        reason: rosterTask === null ? 'no_roster_entry' : 'phase_not_running',
        detail: '进程还活着但名册里没有在途任务 ⇒ 只留痕，不动手',
      });
      continue;
    }

    // ── 进程不在 ──
    const inflight = rosterTask !== null || ledgerActive;
    if (!inflight) {
      // 规则③：工作区在盘上（登记处外或无任务归属），没有任何在途归属 ⇒ 孤儿。
      if (workspace !== null && workspace.exists) {
        const unregistered = !workspace.registered;
        const unattributed = unknownTask.has(taskId);
        if (unregistered || unattributed) {
          orphans.push({
            ...base,
            kind: 'orphan_workspace',
            reason: unregistered ? 'registry_missing' : 'no_task_attribution',
            detail: unregistered
              ? '工作区在盘上但登记处没有这一条 ⇒ 孤儿 worktree'
              : '工作区在盘上但任务库查无此行 ⇒ 无任务归属的孤儿 worktree',
          });
          continue;
        }
      }
      deferred.push({
        ...base,
        kind: 'phase_expects_no_worker',
        reason: 'not_inflight',
        detail: '既不在途也没有工作区归属 ⇒ 不处置',
      });
      continue;
    }

    // 名册里的相位本就期望没有进程（queued 未派 / awaiting_approval 等审批）⇒ 不判死。
    if (rosterTask !== null && !phaseExpectsLiveWorker(rosterTask.status)) {
      deferred.push({
        ...base,
        kind: 'phase_expects_no_worker',
        reason: `phase_${rosterTask.status}`,
        detail: '该相位本就不期望有活着的 worker ⇒ 不判死',
      });
      continue;
    }

    // ── 在途但进程没了 ──
    if (workEvidence) {
      // 规则①：进程死了，工作区还在干活 ⇒ 打捞（不静默判死）。
      rescues.push({
        ...base,
        kind: 'process_dead_work_alive',
        reason: workspace?.evidenceKnown === false ? 'work_evidence_unknown' : 'work_alive',
        detail: workspace?.detail ?? '工作区仍有干活痕迹 ⇒ 走既有打捞路径留痕',
      });
      continue;
    }

    if (resumable.has(taskId)) {
      // 可续接 ⇒ 既有续接通道接回去；本单不判死（判死会毁掉续接路径）。
      deferred.push({
        ...base,
        kind: 'resumable_pending',
        reason: 'resumable_session',
        detail: '续接证据齐全 ⇒ 交既有续接通道，本单不判死',
      });
      continue;
    }

    // 规则②：在途、进程没了、也没有 WIP ⇒ 判死。
    deaths.push({
      ...base,
      kind: 'task_live_process_dead',
      reason: rosterTask === null ? 'ledger_without_roster' : 'worker_gone_no_wip',
      detail:
        rosterTask === null
          ? '台账说在途，名册里没有在途任务，进程也不在，工作区没有痕迹 ⇒ 判死'
          : '登记在途但进程没了，工作区也没有痕迹 ⇒ 判死',
    });
  }

  return {
    rescues,
    deaths,
    orphans,
    liveWithoutTask,
    deferred,
    consistent,
    stats: {
      rosterInflight: facts.roster.length,
      ledgerActive: facts.ledger.filter((record) => record.state === 'active' || record.state === 'restored').length,
      liveWorkers: facts.liveWorkers.length,
      workspaces: facts.workspaces.filter((entry) => entry.exists).length,
      rescues: rescues.length,
      deaths: deaths.length,
      orphans: orphans.length,
    },
  };
}
