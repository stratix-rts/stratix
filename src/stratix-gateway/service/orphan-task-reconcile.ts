/**
 * 文件职责：**孤儿任务（执行体已死、仍写着 running）的周期对账**（@since task_1797792082052_2 ·
 *   mission_103 SPEC P1）。
 *
 * 事故形状（2026-12-21 02:2x，task_1797783332028_44）：外部 worker 进程死亡 ⇒
 *   它的任务永远停在 `running` ⇒ 占死车道、编组任务撤不掉（`stratix_task_cancel` 与
 *   `stratix_mission_cancel` 两条入口互相堵死）。
 *
 * 本模块是那条「**自动**收尾」的腿（另两条腿是 MCP 面的显式 cancel 与编组级联）：
 *   周期巡检在办任务 ⇒ 执行体确实没了（引擎判据）⇒ 落 failed（既有终态，不新增相位）。
 *
 * 与既有两条面的分工（**不重复判、也不互相改写**）：
 *   - 开机对账（`reconcileOrphanedTasks`，既有）：进程**换过一代**的 running 行；
 *   - 本模块：进程**没换代**、但 worker 那一头已经没了（租约到期 ⇒ 外部 worker 失联）；
 *   - MCP 显式 cancel / 编组级联：有人**明确要求**收尾（不等宽限期）。
 *
 * 判据只有引擎那一份（@stratix-rts/task-engine 的 `classifyExecutionSite` /
 *   `isOrphanSettlementEligible` / `isOrphanSettlementDue`）；本模块只喂事实、执行动作。
 *
 * 性能（PERFORMANCE_GUIDELINES）：一次巡检 = 一遍在办任务（≤ MAX_TASKS）⇒ O(任务数)；
 *   定时器 unref（不吊住进程退出）；启动即跑（不等第一个周期）。
 */

import {
  claimLeaseStateOf,
  isOrphanSettlementEligible,
  isOrphanSettlementDue,
  orphanExecutionFailureText,
  orphanGoneSinceOf,
  taskRunSessionStateOf,
  ORPHAN_SETTLE_GRACE_MS,
  type ExecutionSiteFacts,
  type ExecutionSiteState,
} from '@stratix-rts/task-engine';

import type { CharacterTask, WorldState } from '../../core/types';

/** 巡检周期（毫秒）—— 与租约巡检同档（一分钟一拍）。 */
export const ORPHAN_RECONCILE_SWEEP_INTERVAL_MS = 60_000;

/** 一次巡检的结果（供日志与单测断言）。 */
export interface OrphanTaskReconcileResult {
  /** 本拍看了多少条在办任务。 */
  readonly swept: number;
  /** 收掉了的孤儿任务 id（执行体确实没了 ⇒ 落 failed）。 */
  readonly settledTaskIds: readonly string[];
  /** 没收的任务 id（还活着 / 判不了 / 宽限期未到）。 */
  readonly keptTaskIds: readonly string[];
}

/** 巡检节点的装配面（端口 —— 本模块不 import 具体实现）。 */
export interface OrphanTaskReconcileOptions {
  /** 只读：世界态快照。 */
  readonly getWorldState: () => WorldState;
  /**
   * 只读：**执行体在不在**的探针（app 层 task-service 的 `taskExecutionSite` 语义）。
   *
   * 缺省 / 抛错 ⇒ 判不了（`null`）⇒ 本拍一条也不收（宁可不收，不可误杀正在跑的活儿）。
   */
  readonly executionSiteOf: (taskId: string) => ExecutionSiteState | null;
  /**
   * 写：把一条在办任务落 failed（core 的任务写面；终态一律拒 ⇒ 幂等）。
   *
   * 返回 true = 收掉了；false = 没相（相位没走动 / 任务不在了）。
   */
  readonly settle: (taskId: string, reason: string) => boolean;
  /** 时钟（缺省 Date.now；单测可注入）。 */
  readonly now?: () => number;
  /** 巡检周期（缺省 `ORPHAN_RECONCILE_SWEEP_INTERVAL_MS`）。 */
  readonly sweepIntervalMs?: number;
  /** 宽限期（缺省 `ORPHAN_SETTLE_GRACE_MS` —— 一个租约周期）。 */
  readonly graceMs?: number;
  /** 日志口（一行一条收尾 ⇒ 审计可见）。 */
  readonly logger?: (message: string) => void;
}

/** 巡检节点（起 / 停 / 手动跑一拍）。 */
export interface OrphanTaskReconcileNode {
  /** 起巡检（幂等；起即跑一拍 —— 不等第一个周期）。 */
  start(): void;
  /** 停巡检（幂等；清定时器 —— 不留悬垂句柄）。 */
  stop(): void;
  /** 手动跑一拍（单测与「立刻对一次」用）。 */
  sweep(): OrphanTaskReconcileResult;
}

/**
 * 收尾原因的人话正文（写进 failed.output 的首句之后 ⇒ 审计可读）。
 *
 * why 带 worker / 租约时刻：孤儿收尾最要紧的事实是「谁没了、什么时候没的」——
 *   只写「执行体没了」的话，事后查不出是哪次心跳断的。
 */
function settleReason(detail: string): string {
  return orphanExecutionFailureText(detail);
}

/**
 * 事实收集（只读）：把「执行体在不在」的三条事实收齐（判据在引擎）。
 */
function factsOf(
  task: CharacterTask,
  world: WorldState,
  site: ExecutionSiteState | null,
  now: number,
): ExecutionSiteFacts {
  return {
    status: task.status,
    inProcessSite: site === 'alive' ? true : site === 'gone' ? false : null,
    claimState: claimLeaseStateOf(task, now),
    sessionState: taskRunSessionStateOf(world.sessions, task.id),
  };
}

/**
 * 建一个孤儿对账节点（周期巡检 + 受控收尾）。
 *
 * why 是**节点**而不是直接写在 boot 里：巡检的节拍、宽限期、判据喂法都要能单测
 *   （生产链路上没法制造「worker 死了」那一刻）。
 */
export function createOrphanTaskReconcileNode(
  options: OrphanTaskReconcileOptions,
): OrphanTaskReconcileNode {
  const clock = options.now ?? ((): number => Date.now());
  const graceMs = options.graceMs ?? ORPHAN_SETTLE_GRACE_MS;
  const intervalMs = options.sweepIntervalMs ?? ORPHAN_RECONCILE_SWEEP_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | null = null;

  const sweep = (): OrphanTaskReconcileResult => {
    const world = options.getWorldState();
    const tasks = world.tasks ?? [];
    const now = clock();
    const settledTaskIds: string[] = [];
    const keptTaskIds: string[] = [];
    for (const task of tasks) {
      if (task.status !== 'running') continue;
      let site: ExecutionSiteState | null = null;
      try {
        site = options.executionSiteOf(task.id);
      } catch {
        site = null; // 探针读不到 ⇒ 判不了（不猜成「没了」）。
      }
      const facts = factsOf(task, world, site, now);
      // ① 执行体确实没了？（引擎判据 —— 本模块不另写一份）
      if (!isOrphanSettlementEligible(facts)) {
        keptTaskIds.push(task.id);
        continue;
      }
      // ② 「没了多久」判得出来 + 宽限期到了？（自动对账不等宽限期之外的东西）
      const goneSince = orphanGoneSinceOf(task, now);
      if (!isOrphanSettlementDue(facts, goneSince, now, graceMs)) {
        keptTaskIds.push(task.id);
        continue;
      }
      // ③ 收尾（core 的任务写面；终态一律拒 ⇒ 幂等）。
      const reason = settleReason(
        `worker 执行体没了（进程死亡 / 执行现场消失；租约于 ${goneSince ?? '未知时刻'} 之后没有心跳）` +
          ' —— 任务按孤儿收尾，不再永远 running',
      );
      if (options.settle(task.id, reason)) {
        settledTaskIds.push(task.id);
        options.logger?.(
          `[orphan-reconcile] 孤儿任务收尾：${task.id} 已落 failed（执行体没了，租约失联于 ${goneSince ?? '未知时刻'}）`,
        );
      } else {
        keptTaskIds.push(task.id);
      }
    }
    return { swept: tasks.length, settledTaskIds, keptTaskIds };
  };

  return {
    start(): void {
      if (timer) return;
      sweep();
      timer = setInterval(sweep, intervalMs);
      // Node 侧有 unref；浏览器侧没有 → 跳过（与既有巡检器同一手法）。
      (timer as unknown as { unref?: () => void }).unref?.();
    },
    stop(): void {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
    sweep,
  };
}
