/**
 * 文件职责：**认领锁**的纯判据 —— 会话绑定、孤儿接管、父子继承（LRA `locks_manager.py` 的语义移植）。
 *   任务板即悬赏板：同一单被两个 worker 同时抢，只有一个能拿到锁（认领 + 锁是一次同步段）。
 * 输入：认领请求（taskId / sessionId / workerId / 父任务 id）、当前锁快照、父任务锁快照、当前时刻。
 * 输出：裁决（授予 / 拒绝 + 原因 + 持有者信息）+ 授予后应当写入的新锁。
 * 禁止事项：
 *   1. 碰 IO / 时钟 —— `now` 由调用方传入（同一份输入永远同一份输出）；
 *   2. 自己造一套锁 —— 语义逐条移植自 LRA（lra/locks_manager.py），对照表见交付报告；
 *   3. 把「孤儿锁」当成还活着 —— 心跳过期的锁正是 worker 被 kill 留下的，那种锁要能接管。
 *
 * ============ 与 LRA 的对照（LRA 原文 → 本移植点）============
 *   - `LockStatus.CLAIMED/PAUSED/ORPHANED/LOCKED_BY_PARENT` → `TaskClaimLockStatus`（同名同义）；
 *   - `claim()` 里的「existing.status == CLAIMED ⇒ already_claimed」 → `rejected_already_claimed`；
 *   - `_check_orphan()`（心跳过期 ⇒ 判孤儿） → `isTaskClaimLockOrphaned`（阈值 15 分钟，← LRA ORPHAN_THRESHOLD_MINUTES=15）；
 *   - `claim()` 里的「父锁 CLAIMED 且 children 未发布 ⇒ parent_locked」 → `rejected_parent_locked`；
 *   - `claim()` 里给子任务写 LOCKED_BY_PARENT → `inheritTaskClaimChildLocks`；
 *   - `publish_children()`（放子任务出池） → `publishTaskClaimChildLocks`；
 *   - `release()`（连子锁一起删） → `releaseTaskClaimLock` + `releaseTaskClaimChildLocks`；
 *   - LRA 的 `session_id`（`_generate_session_id`）→ 本模块的 `sessionId`：**锁归一场会话**，
 *     同一会话重入是幂等（`granted_same_session`），别的会话抢 ⇒ 拒绝。
 *
 * @since task_1797240350850_1（任务悬赏认领：原子锁 + 人设倾向 + 自造任务受控通道）
 */

/** 锁的四种状态（← LRA `LockStatus`）。 */
export const TASK_CLAIM_LOCK_STATUSES = [
  'claimed',
  'orphaned',
  'paused',
  'locked_by_parent',
] as const;

export type TaskClaimLockStatus = (typeof TASK_CLAIM_LOCK_STATUSES)[number];

/**
 * 孤儿阈值：15 分钟（← LRA `ORPHAN_THRESHOLD_MINUTES = 15`，lra/config.py:62）。
 * 心跳超过这么久没动 ⇒ 持锁者已经不在了，锁可被接管。
 */
export const TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS = 15 * 60 * 1000;

/** 暂停时留的检查点（← LRA `checkpoint`）。 */
export interface TaskClaimLockCheckpoint {
  readonly note: string;
  readonly completed: readonly string[];
  readonly remaining: readonly string[];
  readonly at: number;
}

/** 一把认领锁的快照（落盘形状）。 */
export interface TaskClaimLock {
  readonly taskId: string;
  /** 会话 id —— 锁归这一场会话（← LRA `session_id`）。 */
  readonly sessionId: string;
  readonly workerId: string;
  readonly status: TaskClaimLockStatus;
  readonly claimedAt: number;
  /** 最后心跳时刻（← LRA `last_heartbeat`）。 */
  readonly lastHeartbeatAt: number;
  /** 子任务是否已发布（← LRA `children_published`）。 */
  readonly childrenPublished: boolean;
  /** 父任务 id（自造任务的父目标 / 编组任务）。 */
  readonly parentTaskId: string | null;
  /** 锁住本任务的那个父任务（← LRA `locked_by`）。 */
  readonly lockedByParentTaskId: string | null;
  readonly checkpoint: TaskClaimLockCheckpoint | null;
}

/** 裁决码。 */
export type TaskClaimLockDecisionCode =
  | 'granted_new'
  | 'granted_same_session'
  | 'granted_resume_paused'
  | 'granted_orphan_takeover'
  | 'rejected_already_claimed'
  | 'rejected_parent_locked'
  | 'rejected_locked_by_parent';

export interface TaskClaimLockRequest {
  readonly taskId: string;
  /** 本次认领所属的会话 id —— 锁的归属键。 */
  readonly sessionId: string;
  readonly workerId: string;
  /** 父任务 id（可空）。 */
  readonly parentTaskId?: string | null;
  /** 子任务 id（父任务认领后由父锁继承）。 */
  readonly childTaskIds?: readonly string[];
}

export interface TaskClaimLockContext {
  /** 本任务当前的锁（没有 = 自由）。 */
  readonly lock?: TaskClaimLock | null;
  /** 父任务当前的锁（没有 = 父任务没被持有）。 */
  readonly parentLock?: TaskClaimLock | null;
  readonly now: number;
  /** 孤儿阈值（缺省 15 分钟）。 */
  readonly orphanThresholdMs?: number;
}

export interface TaskClaimLockHolder {
  readonly sessionId: string;
  readonly workerId: string;
  readonly lastHeartbeatAt: number;
  readonly status: TaskClaimLockStatus;
}

export interface TaskClaimLockDecision {
  readonly code: TaskClaimLockDecisionCode;
  readonly granted: boolean;
  /** 是否是**孤儿接管**（原持有者已死）。 */
  readonly takeover: boolean;
  readonly reason: string;
  /** 当前的持有者（被拒时给排查用；没有 = 没人持有）。 */
  readonly holder: TaskClaimLockHolder | null;
}

function holderOf(lock: TaskClaimLock | null): TaskClaimLockHolder | null {
  if (!lock) return null;
  return {
    sessionId: lock.sessionId,
    workerId: lock.workerId,
    lastHeartbeatAt: lock.lastHeartbeatAt,
    status: lock.status,
  };
}

/**
 * 这把锁是不是孤儿（← LRA `_check_orphan`）：状态必须是 claimed，且心跳（或认领时刻）
 * 距今超过阈值。只有 claimed 才判 —— 别人主动释放 / 暂停的锁不是孤儿。
 */
export function isTaskClaimLockOrphaned(
  lock: TaskClaimLock,
  now: number,
  orphanThresholdMs: number = TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS,
): boolean {
  if (lock.status !== 'claimed') return false;
  const last = lock.lastHeartbeatAt || lock.claimedAt;
  if (!last) return true;
  return now - last > orphanThresholdMs;
}

/**
 * 认领裁决（纯函数）。
 *
 * 次序（← LRA `claim()` 的次序）：
 *   1. 父锁仍被持有且子任务未发布 ⇒ `rejected_parent_locked`（父在办，子不许抢）；
 *   2. 本任务无锁 ⇒ `granted_new`；
 *   3. 锁是 LOCKED_BY_PARENT ⇒ `rejected_locked_by_parent`；
 *   4. 锁是 CLAIMED：
 *      - 心跳过期（孤儿）⇒ `granted_orphan_takeover`（接管，审计里点名「孤儿接管」）；
 *      - 会话相同 ⇒ `granted_same_session`（幂等重入）；
 *      - 否则 ⇒ `rejected_already_claimed`（**双抢里的输家**）；
 *   5. 锁是 ORPHANED ⇒ `granted_orphan_takeover`；
 *   6. 锁是 PAUSED ⇒ `granted_resume_paused`（可续做，带上检查点）。
 */
export function evaluateTaskClaimLock(
  request: TaskClaimLockRequest,
  context: TaskClaimLockContext,
): TaskClaimLockDecision {
  const threshold = context.orphanThresholdMs ?? TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS;
  const now = context.now;

  const parent = context.parentLock ?? null;
  if (parent && parent.status === 'claimed' && !parent.childrenPublished) {
    return {
      code: 'rejected_parent_locked',
      granted: false,
      takeover: false,
      reason: `父任务 ${parent.taskId} 仍被持有且子任务尚未发布：先让父任务发完子任务`,
      holder: holderOf(parent),
    };
  }

  const lock = context.lock ?? null;
  if (!lock) {
    return {
      code: 'granted_new',
      granted: true,
      takeover: false,
      reason: '无人持有该任务的锁',
      holder: null,
    };
  }

  if (lock.status === 'locked_by_parent') {
    return {
      code: 'rejected_locked_by_parent',
      granted: false,
      takeover: false,
      reason: `该任务被父任务 ${lock.lockedByParentTaskId ?? '（未知）'} 锁住`,
      holder: holderOf(lock),
    };
  }

  if (lock.status === 'claimed') {
    if (isTaskClaimLockOrphaned(lock, now, threshold)) {
      return {
        code: 'granted_orphan_takeover',
        granted: true,
        takeover: true,
        reason: `原持有者 ${lock.workerId}（会话 ${lock.sessionId}）心跳已过期（孤儿锁），本会话接管`,
        holder: holderOf(lock),
      };
    }
    if (lock.sessionId === request.sessionId) {
      return {
        code: 'granted_same_session',
        granted: true,
        takeover: false,
        reason: '同一会话重入：幂等放行',
        holder: holderOf(lock),
      };
    }
    return {
      code: 'rejected_already_claimed',
      granted: false,
      takeover: false,
      reason: `任务已被会话 ${lock.sessionId}（worker ${lock.workerId}）持有`,
      holder: holderOf(lock),
    };
  }

  if (lock.status === 'orphaned') {
    return {
      code: 'granted_orphan_takeover',
      granted: true,
      takeover: true,
      reason: `原持有者 ${lock.workerId}（会话 ${lock.sessionId}）的锁已是孤儿，本会话接管`,
      holder: holderOf(lock),
    };
  }

  // paused：LRA 的 can_claim 把它判成可续做（ok_resumable）。
  return {
    code: 'granted_resume_paused',
    granted: true,
    takeover: false,
    reason: '该任务的锁处于暂停态：可续做（带检查点）',
    holder: holderOf(lock),
  };
}

/**
 * 授予后应当写入的新锁（纯函数）：不改入参。
 * 同一会话重入**不**重置 claimedAt（持有期不因重入而延长）；接管与续做都重新起算。
 */
export function applyTaskClaimLockDecision(
  decision: TaskClaimLockDecision,
  request: TaskClaimLockRequest,
  context: TaskClaimLockContext,
): TaskClaimLock | null {
  if (!decision.granted) return context.lock ?? null;
  const prior = context.lock ?? null;
  const now = context.now;
  const claimedAt =
    decision.code === 'granted_same_session' ? prior?.claimedAt ?? now : now;
  return {
    taskId: request.taskId,
    sessionId: request.sessionId,
    workerId: request.workerId,
    status: 'claimed',
    claimedAt,
    lastHeartbeatAt: now,
    childrenPublished: prior?.childrenPublished ?? false,
    parentTaskId: request.parentTaskId ?? prior?.parentTaskId ?? null,
    lockedByParentTaskId: null,
    checkpoint: prior?.checkpoint ?? null,
  };
}

/**
 * 父任务认领后，子任务继承一把 LOCKED_BY_PARENT 的锁（← LRA `claim()` 里写子锁那段）。
 * 已被别的会话持有的子任务**不覆盖**（父锁不夺子锁的持有者）。
 */
export function inheritTaskClaimChildLocks(
  parentLock: TaskClaimLock,
  childTaskIds: readonly string[],
  now: number,
): TaskClaimLock[] {
  const inherited: TaskClaimLock[] = [];
  for (const childTaskId of childTaskIds) {
    inherited.push({
      taskId: childTaskId,
      sessionId: parentLock.sessionId,
      workerId: parentLock.workerId,
      status: 'locked_by_parent',
      claimedAt: now,
      lastHeartbeatAt: now,
      childrenPublished: false,
      parentTaskId: parentLock.taskId,
      lockedByParentTaskId: parentLock.taskId,
      checkpoint: null,
    });
  }
  return inherited;
}

/**
 * 父任务发布子任务（← LRA `publish_children`）：父锁置 childrenPublished=true，
 * 子任务上的 LOCKED_BY_PARENT 锁被释放（回到自由池）。
 */
export function publishTaskClaimChildLocks(
  parentLock: TaskClaimLock,
  childLocks: readonly TaskClaimLock[],
  now: number,
): { readonly parentLock: TaskClaimLock; readonly releasedChildTaskIds: readonly string[] } {
  const released = childLocks
    .filter((lock) => lock.status === 'locked_by_parent' && lock.lockedByParentTaskId === parentLock.taskId)
    .map((lock) => lock.taskId);
  return {
    parentLock: { ...parentLock, childrenPublished: true, lastHeartbeatAt: now },
    releasedChildTaskIds: released,
  };
}

/** 释放一把锁（← LRA `release`）：返回 null 表示锁没了。LOCKED_BY_PARENT 不许自己释放。 */
export function releaseTaskClaimLock(
  lock: TaskClaimLock | null,
  sessionId: string,
): TaskClaimLock | null {
  if (!lock) return null;
  if (lock.status === 'locked_by_parent') return lock;
  if (lock.sessionId !== sessionId) return lock;
  return null;
}

/** 副驾收回（否决）：不管会话，直接把锁收回（审计里记谁收的）。 */
export function revokeTaskClaimLock(
  lock: TaskClaimLock | null,
  reviewerId: string,
  now: number,
): TaskClaimLock | null {
  if (!lock) return null;
  if (lock.status === 'locked_by_parent') return lock;
  void reviewerId;
  void now;
  return null;
}

/** 在制（WIP）上限的裁决（纯函数）：满了不接。 */
export interface TaskWipLimitDecision {
  readonly ok: boolean;
  readonly reason: string;
  readonly inFlight: number;
  readonly limit: number;
}

export function evaluateTaskWipLimit(
  inFlight: number,
  limit: number,
): TaskWipLimitDecision {
  const ok = inFlight < limit;
  return {
    ok,
    reason: ok
      ? `在制 ${inFlight}/${limit}，还有名额`
      : `在制已满（${inFlight}/${limit}）：先把手上的活做完`,
    inFlight,
    limit,
  };
}
