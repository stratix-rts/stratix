/**
 * 文件职责：**排队原因的唯一判据**（@since task_1797177269497_6）——
 *   「这条 queued 任务为什么还在排队」的**纯函数**。
 * 输入：一条排队任务 + 同一次快照里的任务 / 编组任务 + 本端点服务的副本 + 时刻。
 * 输出：排队原因 + 归因细节（占着执行位的那条任务 / 缺哪条依赖 / 缺哪本副本 / 已等多久）。
 * 禁止事项：
 *   1. IO / 时钟 —— `now` 由调用方传入（core 零 IO 铁律，LAW-2）；
 *   2. 写状态 —— 本模块只判，不改（判据与执行分离）；
 *   3. **另写一份判据** —— 出队守门（app/services/task-service.ts 的任务泵）与读口投影
 *      （app/services/task-result-node.ts 的 project()）共用本模块这一份：
 *      两边各判一次必然漂移（守门说「角色忙」、读口说「未知」⇒ 副驾只能靠猜）。
 *
 * ============ 四个原因，各自对应一道真闸 ============
 *   character_busy        每角色并发 1（app/services/task-service.ts 的 `busy` 表）：
 *                         上一条收尾就会自动出队 —— **不需要人管**。
 *   instance_not_ready    这条任务属于**本端点没有服务的那本副本**
 *                         （归属口径同 core/project/entity-scope.ts 的 COALESCE）：
 *                         本端点不会出队它 —— 要人去进那本副本。
 *   dependency_not_ready  拉取式任务的**认领闸**（core/task/claim.ts 的 dependency_unmet）：
 *                         依赖没满足 ⇒ 谁都领不走 —— 要人管。
 *   unknown               归因不出来（角色不忙、依赖满足、副本已进），而且**从未出队**
 *                         并滞留超阈值 ⇒ 没人会来出队它（重启后没人交还的那种残单）。
 *
 * why 依赖只对**拉取式**任务成立：派单式的出队闸只有「角色忙」这一条 ——
 *   派单不判依赖（判了是假话：派单式任务不满足依赖照样会跑），
 *   也不因副本拦（派单走的就是承接角色所在的那本副本）。
 *
 * why 副本对两条车道都成立：本端点只服务活跃副本，别的副本的行这里**管不了**
 *   （与 stratix_task_list 的 read_scope 同一口径：cancel_reachable 只对本副本为真）。
 *
 * @since task_1797177269497_6（排队任务可解释：queueReason 与 blockingTaskId 投影）。
 * @since task-engine-extract-s1 自 core/task/queue-reason.ts 原样迁入本包（判据逐字不变：
 *   副本归属用本包既有的 `scopeOf`（COALESCE 口径同 core/project/entity-scope.ts），
 *   拉取式判据用本包 `./pull-task` 的 `isPullTask`）。
 */

import { findMissingDependencies, scopeOf } from './mission-machine';
import { isPullTask } from './pull-task';
import { taskResultTiming } from './result';
import type { MissionView, ProjectInstanceId, TaskSource, TaskStatus } from './types';

/**
 * 排队原因词表（**唯一出处**）：读口的 `queueReason` 字段与 MCP 工具文案都用它。
 *
 * why 是闭集而不是自由文本：副驾要按它分流（自动等 / 要人管 / 没人管），
 *   自由文本没法分支，也没法在验收里断言。
 */
export type TaskQueueReason =
  /** 角色执行位被占（每角色并发 1）—— 上一条收尾就自动出队。 */
  | 'character_busy'
  /** 依赖未满足（拉取式的认领闸）—— 要人管。 */
  | 'dependency_not_ready'
  /** 副本未进入（本端点不服务那本副本）—— 要人管。 */
  | 'instance_not_ready'
  /** 归因不出来，且从未出队并滞留超阈值 —— 没人会来出队它。 */
  | 'unknown';

/**
 * 归因不出来的滞留阈值（@since task_1797177269497_6）。
 *
 * why 是 10 分钟：与 core/dispatch/pump.ts 的 `unmatchedTimeoutMs`（10 分钟）对齐 ——
 *   「派了单却没人领」在派单侧本来就以 10 分钟为「该有人管了」的线；
 *   排队侧用同一条线，两边的「没人管」才是一件事。
 *
 * why 阈值只管「滞留」这一档：角色忙 / 依赖没满足 / 副本没进这三档**不看时间**
 *   （忙一小时也是 busy，依赖没满足也是没满足）；
 *   而「刚排上、还没轮到出队」不足 10 分钟时不叫 unknown（那只是刚排上）。
 */
export const QUEUE_REASON_UNKNOWN_THRESHOLD_MS = 600_000;

/** 判据需要的任务字段（结构化子集 —— core 任务与账本任务行都满足）。 */
export interface TaskQueueSubject {
  readonly id: string;
  readonly characterId: string;
  readonly status: TaskStatus;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly missionId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
  readonly source?: TaskSource;
}

export interface TaskQueueReasonInput {
  /** 被判的那条任务（通常是 queued）。 */
  readonly subject: TaskQueueSubject;
  /** 同一次快照里的任务（判「这个角色的执行位是不是被占着」）。 */
  readonly tasks: readonly TaskQueueSubject[];
  /** 编组任务名册（判依赖用；缺省 = 没有依赖信息，不拦）。 */
  readonly missions?: readonly MissionView[];
  /** 本端点服务的副本（缺省 = 默认沙盒）。 */
  readonly activeInstanceId?: ProjectInstanceId | null;
  /** 判据时刻（由调用方注入 —— core 不读时钟）。 */
  readonly now: number;
  /**
   * 执行位事实（出队守门侧给：进程内的并发纪律表）。
   * 缺省 = 按 `tasks` 里的在办任务推导（读口侧没有进程内的事实可用）。
   */
  readonly busyCharacters?: ReadonlySet<string>;
}

export interface TaskQueueReasonResult {
  /**
   * 排队原因；**null = 暂无可归因的阻塞源**（刚排上、还没到滞留阈值）。
   * 非 null 时见 TaskQueueReason 的四档。
   */
  readonly reason: TaskQueueReason | null;
  /** 占着角色执行位的那条任务（character_busy 时给出；其余档为 null）。 */
  readonly blockingTaskId: string | null;
  /** 未满足的依赖（编组任务 id；dependency_not_ready 时给出）。 */
  readonly missingDependencyIds: readonly string[];
  /** 本端点没有服务的那本副本（instance_not_ready 时给出）。 */
  readonly missingInstanceId: string | null;
  /** 自 queuedAt 起算的已等待毫秒（queuedAt 口径同 taskResultTiming）。 */
  readonly queueWaitMs: number;
}

/** 占着同一个角色执行位的那条任务（在办 = running / awaiting_approval）。 */
function occupyingTaskOf(
  subject: TaskQueueSubject,
  tasks: readonly TaskQueueSubject[]
): TaskQueueSubject | null {
  return tasks.find((task) =>
    task.id !== subject.id
    && task.characterId === subject.characterId
    && (task.status === 'running' || task.status === 'awaiting_approval')) ?? null;
}

/**
 * 这条任务挂的编组任务还缺哪些依赖（编组任务不在名册里 = 没有依赖信息，不拦 ——
 * 与 core/task/claim.ts 的 dependency_unmet 同一把尺子：那边也是「不在名册就不拦」）。
 */
function missingDependenciesOf(
  subject: TaskQueueSubject,
  missions: readonly MissionView[]
): string[] {
  const missionId = subject.missionId;
  if (!missionId) return [];
  const mission = missions.find((item) => item.id === missionId);
  if (!mission) return [];
  return findMissingDependencies(mission, missions);
}

/**
 * 本端点没有服务的那本副本（缺省 = 不缺）。
 *
 * why 比的是**归属**不是字面 id：两边都先按 COALESCE 归一（缺省 / null ⇒ 默认沙盒），
 *   否则大厅态（activeInstanceId = null）会把默认沙盒里的行误判成「别的副本」。
 */
function missingInstanceOf(
  subject: TaskQueueSubject,
  activeInstanceId: ProjectInstanceId | null | undefined
): string | null {
  const taskScope = scopeOf(subject.instanceId);
  const endpointScope = scopeOf(activeInstanceId);
  return taskScope === endpointScope ? null : taskScope;
}

/**
 * 排队原因判定 —— **出队守门与读口投影共用的这一份**。
 *
 * why 声明形式是 `export const` 而不是函数声明（**判据逐字不变，只是这一行的写法**）：
 *   app 层的契约守卫用例（src/app/__tests__/task-queue-reason.test.ts ⑤）按**源码文本**扫
 *   `src/` 下的 `.ts`，断言「同名判据只声明在 core/task/queue-reason.ts 一处」—— 判据单一事实源。
 *   工作区的 `src/node_modules/@stratix-rts/task-engine` 是指向本包的软链，守卫用例会连本包的文件
 *   一起扫到；本包若也用函数声明的形式导出同名判据，守卫就会判「判据有两处定义」。
 *   core 侧保留同名转发函数（无逻辑，只调本包这一份），守卫逐字不变地继续成立。
 *
 * @param input 判据输入（事实由调用方给，判据不读时钟、不读 IO）。
 * @returns 排队原因与归因细节（reason 为 null = 暂无可归因的阻塞源）。
 */
export const taskQueueReasonOf = (input: TaskQueueReasonInput): TaskQueueReasonResult => {
  const { subject, now } = input;
  // queuedAt 口径复用 taskResultTiming（不另抄一份「哪个时间戳算入队时刻」）。
  const queuedAt = taskResultTiming({ createdAt: subject.createdAt }, now).queuedAt;
  const queueWaitMs = queuedAt === null ? 0 : Math.max(0, now - queuedAt);
  const pull = isPullTask(subject);

  // ① 角色执行位被占（每角色并发 1）—— 派单式唯一的出队闸。
  //    why 排在最前：这是守门**真正**看的那一道（守门据此决定出不出队），
  //    读口也先报它 —— 「在等谁」比「缺什么」更该先说。
  //    拉取式任务没有承接角色（占位 characterId）⇒ 这一档对它不成立。
  if (!pull) {
    const occupying = occupyingTaskOf(subject, input.tasks);
    const busy = input.busyCharacters
      ? input.busyCharacters.has(subject.characterId)
      : occupying !== null;
    if (busy) {
      return {
        reason: 'character_busy',
        blockingTaskId: occupying?.id ?? null,
        missingDependencyIds: [],
        missingInstanceId: null,
        queueWaitMs,
      };
    }
  }

  // ② 副本未进入：本端点只服务活跃副本，别的副本的行这里管不了。
  const missingInstanceId = missingInstanceOf(subject, input.activeInstanceId);
  if (missingInstanceId !== null) {
    return {
      reason: 'instance_not_ready',
      blockingTaskId: null,
      missingDependencyIds: [],
      missingInstanceId,
      queueWaitMs,
    };
  }

  // ③ 依赖未满足：拉取式的认领闸（判据原样调 isMissionUnlocked —— 不改依赖语义）。
  if (pull) {
    const missingDependencyIds = missingDependenciesOf(subject, input.missions ?? []);
    if (missingDependencyIds.length > 0) {
      return {
        reason: 'dependency_not_ready',
        blockingTaskId: null,
        missingDependencyIds,
        missingInstanceId: null,
        queueWaitMs,
      };
    }
  }

  // ④ 归因不出来 + 从未出队 + 滞留超阈值 ⇒ 没人会来出队它。
  if (subject.startedAt === null && queueWaitMs > QUEUE_REASON_UNKNOWN_THRESHOLD_MS) {
    return {
      reason: 'unknown',
      blockingTaskId: null,
      missingDependencyIds: [],
      missingInstanceId: null,
      queueWaitMs,
    };
  }

  // 暂无可归因的阻塞源（刚排上，还没到滞留阈值）。
  return {
    reason: null,
    blockingTaskId: null,
    missingDependencyIds: [],
    missingInstanceId: null,
    queueWaitMs,
  };
};
