/**
 * 文件职责：**孤儿任务（执行体已死、仍写着 running）的受控收尾接线**（@since task_1797792082052_2 ·
 *   mission_103 SPEC P1）。
 *
 * 事故形状（2026-12-21 02:2x，task_1797783332028_44）：worker 进程死亡后任务永 running，
 *   两个入口互相堵死 ——
 *   - `stratix_task_cancel` → `task_not_cancellable`「本进程没有执行现场」；
 *   - `stratix_mission_cancel` → `illegal_transition`「先收尾挂载任务」。
 *
 * 本模块是这两个入口**共用**的一条接线（一份事实收集 + 一次收尾动作）：
 *   ① `collectExecutionSiteFacts` —— 把「执行体在不在」的事实收齐（判据在
 *      `@stratix-rts/task-engine` 的 `orphan-execution.ts`，本模块只喂事实）；
 *   ② `settleOrphanTaskIfEligible` —— 判「可不可以按孤儿收尾」，可收就收（幂等）。
 *
 * 禁止事项：
 *   1. 自造判据 —— 判据只有引擎那一份（`classifyExecutionSite` / `isOrphanSettlementEligible`）；
 *   2. 判不了就收 —— `unknown` 一律不收（宁可漏收，不可误杀正在跑的活儿）；
 *   3. 改相位语义 —— 收尾落**既有**的 `failed`（不新增相位），失败原因带契约前缀
 *      ⇒ `taskFailureCode` 反推出 `execution_body_lost`。
 */

import {
  claimLeaseStateOf,
  isOrphanSettlementEligible,
  orphanExecutionFailureText,
  planMissionCancelCascade,
  taskRunSessionStateOf,
  ORPHAN_EXECUTION_FAILURE_CODE,
  taskFailureCode,
  type ExecutionSiteFacts,
  type ExecutionSiteState,
} from '@stratix-rts/task-engine';

import type { CharacterTask, TaskStatus } from '../../../core/types';
import type { McpHost } from '../types';

/** 事实收集的入参。 */
export interface ExecutionSiteFactsInput {
  /**
   * 宿主对「本进程有没有执行现场」的已知事实：true=有 / false=没有 / null=判不了。
   *
   * 缺省 = 向 `host.taskExecutionSite` 探针问一次（探针缺席 ⇒ null = 判不了）。
   */
  readonly inProcessSite?: boolean | null;
  /** 时钟（缺省 Date.now；单测可注入）。 */
  readonly now?: number;
}

/**
 * 收齐「执行体在不在」的事实（**只读**；不改状态、不发事件、不杀进程）。
 *
 * 三条事实来源（引擎判据只认这三条）：
 *   - `inProcessSite` —— 调用方给的（本进程执行现场；宿主探针或 `stopTask` 的结局）；
 *   - `claimState` —— 任务自己的认领租约（拉取式任务的执行体在外部 worker 那边）；
 *   - `sessionState` —— 它的 task_run 会话相位（会话收尾 = 那一轮结束的坐实证据）。
 */
export async function collectExecutionSiteFacts(
  host: McpHost,
  task: CharacterTask,
  input: ExecutionSiteFactsInput = {},
): Promise<ExecutionSiteFacts> {
  const now = input.now ?? Date.now();
  const inProcessSite =
    input.inProcessSite !== undefined ? input.inProcessSite : await probeInProcessSite(host, task.id);
  return {
    status: task.status,
    inProcessSite,
    claimState: claimLeaseStateOf(task, now),
    sessionState: taskRunSessionStateOf(host.getWorldState().sessions, task.id),
  };
}

/**
 * 问宿主「本进程有没有这条任务的执行现场」（**纯读**探针）。
 *
 * why 探针缺席就回 null（判不了）而不回 false：探针缺席不等于「执行体没了」——
 *   那是 stdio 等宿主没有执行环的场景 ⇒ 孤儿收尾整路不生效（行为与现状逐字不变）。
 */
export async function probeInProcessSite(
  host: McpHost,
  taskId: string,
): Promise<boolean | null> {
  if (!host.taskExecutionSite) return null;
  try {
    const state = await host.taskExecutionSite(taskId);
    return inProcessSiteOf(state);
  } catch {
    // 探针读不到 ⇒ 判不了（不猜成「没了」—— 宁可漏收，不可误杀正在跑的活儿）。
    return null;
  }
}

/** 探针三态 → 引擎事实包的布尔位（alive=有现场 / gone=没现场 / unknown=判不了）。 */
export function inProcessSiteOf(state: ExecutionSiteState): boolean | null {
  if (state === 'alive') return true;
  if (state === 'gone') return false;
  return null;
}

/** 收尾尝试的结果（工具层据此回执）。 */
export interface OrphanSettleAttempt {
  /** 收成了吗（false = 没资格 / 没通道 / 没成）。 */
  readonly settled: boolean;
  /** 收尾后的相位（收成了才有）。 */
  readonly status?: TaskStatus;
  /** 失败原因全文（收成了才有；带契约前缀 ⇒ 失败码可反查）。 */
  readonly reason?: string;
  /** 没收成的人话原因（工具据此把话说清楚，不编造）。 */
  readonly detail?: string;
}

/** 收尾尝试的入参。 */
export interface OrphanSettleOptions extends ExecutionSiteFactsInput {
  /** 失败原因里的人话补充（写进 output ⇒ 审计可见）。 */
  readonly detail?: string;
  /**
   * 已收齐的事实（缺省 = 本函数自己收）。
   *
   * why 给这一档：编组级联要**先**把一批任务的事实收齐再判（探针多半是异步的，
   *   逐条判逐条探会探出不同结果）⇒ 判据用同一批事实，收尾也用同一批事实。
   */
  readonly facts?: ExecutionSiteFacts;
}

/**
 * 判「可不可以按孤儿收尾」，可收就收（**幂等**）。
 *
 * why 幂等：收尾走 core 的任务写面（终态一律拒）⇒ 已终态的任务不会被改写
 *   （第二次调用回 `not-running`，调用方据此回「已收尾过」的幂等成功）。
 */
export async function settleOrphanTaskIfEligible(
  host: McpHost,
  task: CharacterTask,
  options: OrphanSettleOptions = {},
): Promise<OrphanSettleAttempt> {
  const facts = options.facts ?? (await collectExecutionSiteFacts(host, task, options));
  if (!isOrphanSettlementEligible(facts)) {
    return { settled: false, detail: '执行体在不在判不了（或还活着）⇒ 不按孤儿收尾' };
  }
  if (!host.settleOrphanTask) {
    return { settled: false, detail: '本进程没有孤儿收尾通道（core 任务写面缺席）' };
  }
  const reason = orphanExecutionFailureText(
    options.detail ?? 'worker 执行体没了（进程死亡 / 执行现场消失），任务不再永 running',
  );
  const outcome = await host.settleOrphanTask(task.id, reason);
  if (!outcome.ok) {
    return { settled: false, detail: outcome.message };
  }
  return { settled: true, status: outcome.status, reason };
}

/** 级联收尾的结果（编组任务撤编组前的收尾面）。 */
export interface OrphanCascadeResult {
  /** 收成了的挂载任务 id（执行体确实没了的那几条）。 */
  readonly settledTaskIds: readonly string[];
  /** 挡着撤编组的挂载任务 id（还活着 / 判不了）。 */
  readonly blockingTaskIds: readonly string[];
}

/**
 * **编组级联收尾**（@since task_1797792082052_2 · mission_103 SPEC P1）——
 * 名下挂载任务里「执行体没了」的那些先收尾，再让编组任务撤得掉。
 *
 * why 要它：worker 进程死亡后挂载任务永远 running ⇒ 编组任务撤不掉
 *   （「撤任务不等于撤活儿」那道守门）⇒ 编组任务也永远撤不掉 —— 两条入口互相堵死。
 *
 * 口径：判据只有引擎那一份（`planMissionCancelCascade`）：能收的收，
 *   **判不了的也算挡着**（宁可让调用方如实说「还差哪几条」，不可把活儿连坐掉）。
 */
export async function settleOrphanMountedTasks(
  host: McpHost,
  missionId: string,
  mountedTasks: readonly CharacterTask[],
): Promise<OrphanCascadeResult> {
  // ① 事实先收齐（探针多半是异步的：逐条判逐条探会探出不同结果 ⇒ 判与收用同一批事实）。
  const factsByTask = new Map<string, ExecutionSiteFacts>();
  for (const task of mountedTasks) {
    factsByTask.set(task.id, await collectExecutionSiteFacts(host, task));
  }
  // ② 判据（引擎那一份）：能收的 / 挡着的。
  const plan = planMissionCancelCascade({
    mountedTasks: mountedTasks.map((task) => ({ id: task.id, status: task.status })),
    factsOf: (taskId) => factsByTask.get(taskId) ?? null,
  });
  // ③ 收尾：只收判得了的（收不成的照旧算挡着 —— 不假装收掉了）。
  const settledTaskIds: string[] = [];
  const blockingTaskIds = [...plan.blockingTaskIds];
  for (const taskId of plan.orphanTaskIds) {
    const task = mountedTasks.find((item) => item.id === taskId);
    if (!task) {
      blockingTaskIds.push(taskId);
      continue;
    }
    const attempt = await settleOrphanTaskIfEligible(host, task, {
      facts: factsByTask.get(taskId),
      detail: `编组任务「${missionId}」撤编组前的级联收尾：worker 执行体没了（进程死亡 / 执行现场消失）`,
    });
    if (attempt.settled) settledTaskIds.push(taskId);
    else blockingTaskIds.push(taskId);
  }
  return { settledTaskIds, blockingTaskIds };
}

/**
 * 这条任务是不是**已经**按孤儿收过尾（幂等命中用）。
 *
 * why 看失败码不看文案：失败码由契约前缀反推（`taskFailureCode`）⇒ 文案变体不影响判定。
 */
export function isOrphanSettledTask(task: CharacterTask): boolean {
  if (task.status !== 'failed') return false;
  return taskFailureCode(task) === ORPHAN_EXECUTION_FAILURE_CODE;
}
