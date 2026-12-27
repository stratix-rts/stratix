/**
 * 文件职责：**认领锁台账**（服务侧 IO）—— 把 @stratix-rts/task-engine 的锁判据（纯函数）落到一份
 *   进程内台账上：会话绑定、孤儿接管、父子继承、在制（WIP）上限、认领/收回审计。
 *   语义移植自 LRA（/home/hotjp/Work/long-run-agent/lra/locks_manager.py，只读参考；运行时不依赖 LRA 进程/CLI）。
 * 输入：认领请求（taskId / sessionId / workerId / 父任务 id / 子任务 id 列表）、心跳、释放 / 收回。
 * 输出：认领裁决（授予 / 拒绝 + 原因 + 持有者）、锁快照、审计条目。
 * 禁止事项：
 *   1. 自己造一套判据 —— 判据只有一份，在 @stratix-rts/task-engine 的 claim-lock.ts；
 *   2. 无上限增长 —— 台账与审计都有条数上限，超出丢最旧；
 *   3. 跨进程写同一份文件 —— 这是**进程内**台账（认领的原子性由调用方的同步段保证，见 task-service 的认领段）；
 *   4. 替调用方改任务状态 —— 本台账只管锁，不碰任务相位。
 *
 * 术语按 docs/UBIQUITOUS-LANGUAGE.md；治理依据 docs/MISSION-GOVERNANCE.md §9/§10。
 *
 * @since task_1797240350850_1（任务悬赏认领：原子锁 + 人设倾向 + 自造任务受控通道）
 */

import {
  applyTaskClaimLockDecision,
  evaluateTaskClaimLock,
  evaluateTaskWipLimit,
  inheritTaskClaimChildLocks,
  isTaskClaimLockOrphaned,
  publishTaskClaimChildLocks,
  TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS,
  type TaskClaimLock,
  type TaskClaimLockDecision,
  type TaskWipLimitDecision,
} from '@stratix-rts/task-engine';

/** 锁台账里最多留多少把锁（超出丢最旧的一把 —— 锁是短命的，审计才留长）。 */
export const TASK_CLAIM_LOCK_MAX_LOCKS = 512;

/** 审计最多留多少条（超出丢最旧）。 */
export const TASK_CLAIM_LOCK_MAX_AUDIT = 512;

/** 在制（WIP）上限：同一个 worker 同时持有的锁数上限（缺省 1，与拉取式「至多一条在办」同口径）。 */
export const TASK_CLAIM_LOCK_DEFAULT_WIP_LIMIT = 1;

/** 审计动作。 */
export type TaskClaimLockAuditAction =
  | 'claim'
  | 'heartbeat'
  | 'takeover'
  | 'release'
  | 'revoke'
  | 'publish_children'
  | 'reject_wip'
  | 'reject_conflict';

export interface TaskClaimLockAuditEntry {
  readonly id: string;
  readonly at: number;
  readonly action: TaskClaimLockAuditAction;
  readonly taskId: string;
  readonly sessionId: string | null;
  readonly workerId: string | null;
  readonly reason: string;
}

export interface TaskClaimLockAcquireRequest {
  readonly taskId: string;
  /** 会话 id —— 锁的归属键（票 id 或 worker 会话标识）。 */
  readonly sessionId: string;
  readonly workerId: string;
  /** 父任务 id（可空）：有则查父锁，父仍在办且子任务未发布 ⇒ 拒。 */
  readonly parentTaskId?: string | null;
  /** 子任务 id（父任务认领时继承）。 */
  readonly childTaskIds?: readonly string[];
  /**
   * 在制（WIP）数 —— **调用方口径**（给了就以它为准）。
   *
   * why 是端口：认领入口的权威在制口径是既有规则（至多一条在办；等副驾 needs_copilot 的不占位），
   * 台账自己数会把「等副驾」也算成在办 ⇒ 把本该能领的活挡在门外。不给 = 台账按自己的锁数算
   * （独立使用台账时的兜底口径）。
   */
  readonly inFlight?: number;
}

export interface TaskClaimLockAcquireResult {
  readonly granted: boolean;
  /** 锁判据的裁决（纯函数那份；拒绝时带原因）。 */
  readonly decision: TaskClaimLockDecision;
  /** 在制判定（拒在 WIP 满时用它）。 */
  readonly wip: TaskWipLimitDecision;
  /** 授予后写入的锁（拒绝时为 null）。 */
  readonly lock: TaskClaimLock | null;
  /** 因父锁继承而被锁住的子任务。 */
  readonly inheritedChildTaskIds: readonly string[];
}

export interface TaskClaimLockServiceOptions {
  readonly now?: () => number;
  /** 孤儿阈值（缺省 15 分钟，← LRA ORPHAN_THRESHOLD_MINUTES）。 */
  readonly orphanThresholdMs?: number;
  /** 每个 worker 的在制锁数上限（缺省 1）。 */
  readonly wipLimit?: number;
  readonly maxLocks?: number;
  readonly maxAudit?: number;
  readonly createId?: (prefix: string) => string;
}

export interface TaskClaimLockService {
  /**
   * 认领一把锁（原子语义由调用方的同步段保证：同一同步段内先判后写，中间没有 await）。
   * 拒：父锁在办 / 别人持有且心跳未过期 / 本 worker 在制已满。
   */
  acquire(request: TaskClaimLockAcquireRequest): TaskClaimLockAcquireResult;
  /** 心跳（续活）；返回是否刷新成功（锁不存在或不属于该会话 ⇒ false）。 */
  heartbeat(taskId: string, sessionId: string): boolean;
  /** 释放（认领人自己收工）；LOCKED_BY_PARENT 的锁不许自己释放。 */
  release(taskId: string, sessionId: string, reason?: string): boolean;
  /** 副驾收回（否决）：不管会话，直接收走并记审计。 */
  revoke(taskId: string, reviewerId: string, reason?: string): boolean;
  /** 父任务发布子任务：子任务上的 LOCKED_BY_PARENT 锁被释放（子任务可被认领）。 */
  publishChildren(taskId: string, sessionId: string): boolean;
  /** 标孤儿（租约到期时）：锁留在台账上，下一个会话可接管。 */
  markOrphan(taskId: string): boolean;
  /** 查一把锁。 */
  getLock(taskId: string): TaskClaimLock | null;
  /** 台账快照（全部锁）。 */
  listLocks(): readonly TaskClaimLock[];
  /** 某个 worker 当前在制的锁数（心跳未过期的 claimed 锁）。 */
  inFlightOf(workerId: string): number;
  /** 审计条目（按时间倒序，最多 limit 条）。 */
  audit(limit?: number): readonly TaskClaimLockAuditEntry[];
}

/**
 * 建一份锁台账（纯内存）。
 *
 * why 进程内而不是落盘：认领的原子性来自**调用方的同步段**（task-service 的认领段：读-判-写都在一次
 * setState 里），落一份文件不会让跨进程更安全（两个进程各写各的），只会造出第二份真相。
 * 进程重启后锁全丢 ⇒ 全部任务回到「无人持有」，等价于 LRA 里「重启后锁还在但判孤儿」的保守面。
 */
export function createTaskClaimLockService(
  options: TaskClaimLockServiceOptions = {},
): TaskClaimLockService {
  const now = options.now ?? ((): number => Date.now());
  const orphanThresholdMs = options.orphanThresholdMs ?? TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS;
  const wipLimit = options.wipLimit ?? TASK_CLAIM_LOCK_DEFAULT_WIP_LIMIT;
  const maxLocks = options.maxLocks ?? TASK_CLAIM_LOCK_MAX_LOCKS;
  const maxAudit = options.maxAudit ?? TASK_CLAIM_LOCK_MAX_AUDIT;
  let seq = 0;
  const createId = options.createId ?? ((prefix: string): string => `${prefix}_${now()}_${++seq}`);

  /** taskId → 锁。Map 的插入序 = 落锁序；满了从最旧的丢。 */
  const locks = new Map<string, TaskClaimLock>();
  /** 审计（append-only，按时间正序存）。 */
  const auditLog: TaskClaimLockAuditEntry[] = [];

  const audit = (
    action: TaskClaimLockAuditAction,
    taskId: string,
    sessionId: string | null,
    workerId: string | null,
    reason: string,
  ): void => {
    auditLog.push({ id: createId('claim_audit'), at: now(), action, taskId, sessionId, workerId, reason });
    if (auditLog.length > maxAudit) auditLog.splice(0, auditLog.length - maxAudit);
  };

  /** 写一把锁（超上限丢最旧的一把 —— 锁是短命的）。 */
  const writeLock = (lock: TaskClaimLock): void => {
    locks.delete(lock.taskId);
    locks.set(lock.taskId, lock);
    while (locks.size > maxLocks) {
      const oldest = locks.keys().next();
      if (oldest.done) break;
      locks.delete(oldest.value);
    }
  };

  const dropLock = (taskId: string): void => {
    locks.delete(taskId);
  };

  /**
   * 这个 worker 当前在制的锁数（claimed 且心跳未过期）。
   * `excludeTaskId`：同一条任务的**重入**不算新增在制（幂等重入不该被自己的在制上限挡）。
   */
  const inFlightOf = (workerId: string, excludeTaskId?: string): number => {
    const at = now();
    let count = 0;
    for (const lock of locks.values()) {
      if (lock.workerId !== workerId) continue;
      if (excludeTaskId !== undefined && lock.taskId === excludeTaskId) continue;
      if (lock.status !== 'claimed') continue;
      if (isTaskClaimLockOrphaned(lock, at, orphanThresholdMs)) continue;
      count += 1;
    }
    return count;
  };

  const acquire = (request: TaskClaimLockAcquireRequest): TaskClaimLockAcquireResult => {
    const at = now();
    const parentLock = request.parentTaskId ? locks.get(request.parentTaskId) ?? null : null;
    const existing = locks.get(request.taskId) ?? null;

    // 在制上限先判：满了不接（不看是谁的锁 —— 满了就是满了）。
    const wip = evaluateTaskWipLimit(
      request.inFlight ?? inFlightOf(request.workerId, request.taskId),
      wipLimit,
    );
    if (!wip.ok) {
      audit('reject_wip', request.taskId, request.sessionId, request.workerId, wip.reason);
      return {
        granted: false,
        decision: {
          code: 'rejected_already_claimed',
          granted: false,
          takeover: false,
          reason: wip.reason,
          holder: existing
            ? {
                sessionId: existing.sessionId,
                workerId: existing.workerId,
                lastHeartbeatAt: existing.lastHeartbeatAt,
                status: existing.status,
              }
            : null,
        },
        wip,
        lock: null,
        inheritedChildTaskIds: [],
      };
    }

    const decision = evaluateTaskClaimLock(
      { taskId: request.taskId, sessionId: request.sessionId, workerId: request.workerId },
      { lock: existing, parentLock, now: at, orphanThresholdMs },
    );
    if (!decision.granted) {
      audit('reject_conflict', request.taskId, request.sessionId, request.workerId, decision.reason);
      return { granted: false, decision, wip, lock: null, inheritedChildTaskIds: [] };
    }

    const next = applyTaskClaimLockDecision(
      decision,
      { taskId: request.taskId, sessionId: request.sessionId, workerId: request.workerId },
      { lock: existing, parentLock, now: at, orphanThresholdMs },
    );
    if (!next) {
      return { granted: false, decision, wip, lock: null, inheritedChildTaskIds: [] };
    }
    writeLock(next);

    // 父子继承：父任务认领 ⇒ 子任务上落一把 LOCKED_BY_PARENT 的锁（子任务不许被单独抢）。
    const inheritedChildTaskIds: string[] = [];
    for (const child of inheritTaskClaimChildLocks(next, request.childTaskIds ?? [], at)) {
      const held = locks.get(child.taskId);
      // 已被别的会话持有的子任务不夺（父锁不抢子锁的持有者）。
      if (held && held.status === 'claimed' && held.sessionId !== next.sessionId) continue;
      writeLock(child);
      inheritedChildTaskIds.push(child.taskId);
    }

    audit(
      decision.takeover ? 'takeover' : 'claim',
      request.taskId,
      request.sessionId,
      request.workerId,
      decision.reason,
    );
    return { granted: true, decision, wip, lock: next, inheritedChildTaskIds };
  };

  const heartbeat = (taskId: string, sessionId: string): boolean => {
    const lock = locks.get(taskId);
    if (!lock || lock.sessionId !== sessionId) return false;
    if (lock.status !== 'claimed') return false;
    locks.set(taskId, { ...lock, lastHeartbeatAt: now() });
    audit('heartbeat', taskId, sessionId, lock.workerId, '心跳续活');
    return true;
  };

  const release = (taskId: string, sessionId: string, reason = '认领人收工'): boolean => {
    const lock = locks.get(taskId);
    if (!lock) return false;
    if (lock.status === 'locked_by_parent') return false;
    if (lock.sessionId !== sessionId) return false;
    dropLock(taskId);
    audit('release', taskId, sessionId, lock.workerId, reason);
    return true;
  };

  const revoke = (taskId: string, reviewerId: string, reason = '副驾收回'): boolean => {
    const lock = locks.get(taskId);
    if (!lock) return false;
    if (lock.status === 'locked_by_parent') return false;
    dropLock(taskId);
    audit('revoke', taskId, lock.sessionId, lock.workerId, `${reason}（收回人 ${reviewerId}）`);
    return true;
  };

  const publishChildren = (taskId: string, sessionId: string): boolean => {
    const parentLock = locks.get(taskId);
    if (!parentLock || parentLock.sessionId !== sessionId) return false;
    const children = [...locks.values()].filter(
      (lock) => lock.status === 'locked_by_parent' && lock.lockedByParentTaskId === taskId,
    );
    const result = publishTaskClaimChildLocks(parentLock, children, now());
    writeLock(result.parentLock);
    for (const childTaskId of result.releasedChildTaskIds) dropLock(childTaskId);
    audit(
      'publish_children',
      taskId,
      sessionId,
      parentLock.workerId,
      `发布子任务 ${result.releasedChildTaskIds.length} 条`,
    );
    return true;
  };

  const markOrphan = (taskId: string): boolean => {
    const lock = locks.get(taskId);
    if (!lock || lock.status !== 'claimed') return false;
    locks.set(taskId, { ...lock, status: 'orphaned' });
    audit('release', taskId, lock.sessionId, lock.workerId, '租约到期：锁标孤儿（可被接管）');
    return true;
  };

  return {
    acquire,
    heartbeat,
    release,
    revoke,
    publishChildren,
    markOrphan,
    getLock: (taskId: string): TaskClaimLock | null => locks.get(taskId) ?? null,
    listLocks: (): readonly TaskClaimLock[] => [...locks.values()],
    inFlightOf,
    audit: (limit?: number): readonly TaskClaimLockAuditEntry[] => {
      const slice = limit === undefined ? auditLog : auditLog.slice(Math.max(0, auditLog.length - limit));
      return [...slice].reverse();
    },
  };
}
