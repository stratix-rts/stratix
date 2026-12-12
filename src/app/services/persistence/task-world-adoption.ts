/**
 * 文件职责：**残单收编**（@since task_1797086285215_18）——
 *   把「账本里**在办**、世界态里**没有**」的任务行收编进世界态（`WorldState.tasks`），
 *   让「账本口径」（`stratix_task_list` 直读 `character_tasks`）与「世界态口径」
 *   （`stratix_task_status` / `stratix_task_cancel` / `stratix_world_snapshot`）读到同一批任务。
 *
 * ★ 为什么需要这一件（真机现象 2026-12-12，mission_1797072108265_46）：
 *   service 开机是**大厅态** —— boot 只恢复角色 / 单位，世界态快照（`world-snapshot.json`）
 *   只带 missions + characters（**不带任务**）⇒ 库里的在办行**不在世界态**：
 *     ① `stratix_task_status` / `stratix_task_cancel` / `stratix_world_snapshot` 三个口都看不见它；
 *     ② `taskService.requeueOnBoot()` 扫的是世界态 ⇒ 扫不到 ⇒ 没人执行它；
 *     ③ 拉取式任务（`source = 'pull'`）的认领读的是世界态 ⇒ 重启后整条拉取队列在**世界态**里凭空消失。
 *   而账本（`stratix_task_list` 直读库）看得见它 ⇒ **三口径不一致的僵尸排队单**
 *   （真机样本：`task_1796958702164_4`，queued / `pool:unclaimed` / `wsp_sandbox`）。
 *
 * ★ 为什么是**按需收编**而不是开机水合（这一条是踩过坑才定下来的）：
 *   开机把在办行装进世界态（boot hydration）会**打破一条被三处单测钉死的大厅态铁律** ——
 *   「service 拓扑开机是大厅态，任务不进内存态（进副本才读库）⇒ 开机这一拍交还 0 条」
 *   （`boot-requeue-on-boot.test.ts` / `default-sandbox-boot.test.ts` / `instance-load-inflight-first.test.ts`）：
 *     - 装进去的派单活会被 `requeueOnBoot()` 当成合法排队活**交给任务泵**（真机实测：开机就跑了起来）；
 *     - 装进去的行让 `store.getState().tasks` 非空 ⇒ 三处断言当场崩。
 *   ⇒ 收编只能是**按需**的：有人**问**这条任务时（status / cancel）才把它装进世界态，
 *     装进去之后它就是一条**真的在办**任务（能查、能停、能作废），不再既占列表又不可操作。
 *
 * 口径（与 `project.enter` 的副本装载**同一口径**，见 `instance-loader-node.ts`）：
 *   - 只收编**在办**行（queued / running / awaiting_approval）—— 终态行是**历史**，
 *     历史本就不在世界态里（重启后查不到旧任务是既有口径，不是残单）；
 *   - 只收编**本副本**的行（COALESCE 口径：缺省 ⇒ 默认沙盒）；
 *   - 总量有界（世界态的任务数组有 `MAX_TASKS` 上限）。
 *
 * 禁止事项：
 *   1. 不写库 —— 收编只动内存态（账本那一行一个字都不改）；
 *   2. 不判相位 —— 该不该作废由开机孤儿对账（`reconcileOrphanQueuedTasks` / `reconcileOrphanedTasks`）
 *      裁决，本件只把**对账后仍在办**的行收编进来；
 *   3. 不碰终态行 —— 见上。
 */

import { scopeOf } from '../../../core/project/entity-scope';
import type { CoreStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  MAX_TASKS,
  type CharacterTask,
  type ProjectInstanceId,
} from '../../../core/types';

import type { SqliteDatabaseLike } from './game-save-dao';
import { toCharacterTask } from './instance-loader-node';
import { loadTaskById } from './task-record-dao';

/** 在办相位（残单只可能是这三种 —— 终态行是历史，不是残单）。 */
export const RESIDUAL_IN_FLIGHT_STATUSES: readonly string[] = [
  'queued',
  'running',
  'awaiting_approval',
];

/** 收编结果的原因码（工具层据此决定回什么，不猜）。 */
export type ResidualAdoptionReason =
  /** 收编成功：这一行现在在世界态里。 */
  | 'adopted'
  /** 世界态里本来就有它（幂等：重复收编安全）。 */
  | 'already_present'
  /** 账本里没有这一行（真的不存在）。 */
  | 'not_found'
  /** 账本里这一行已终态 —— 历史，不是残单。 */
  | 'terminal'
  /** 属于别的副本 —— 世界态口径是**按副本**的，不跨副本收编。 */
  | 'out_of_scope'
  /** 世界态任务数组已满（`MAX_TASKS`）—— 不挤掉别人。 */
  | 'capacity';

export interface ResidualAdoptionOutcome {
  readonly reason: ResidualAdoptionReason;
  /** 收编后（或本来就在）的任务；未收编时缺省。 */
  readonly task?: CharacterTask;
}

export interface ResidualAdoptionOptions {
  /** 要收编的任务 id。 */
  readonly taskId: string;
  /** 当前副本（缺省 / null = 大厅态 ⇒ 默认沙盒，COALESCE 口径）。 */
  readonly instanceId?: ProjectInstanceId | null;
}

/**
 * 收编一条残单：账本里有、世界态里没有、且仍在办的行 ⇒ 装进世界态。
 *
 * 幂等：世界态里已有的 id 直接回 `already_present`（不重复装）。
 * 不写库：账本那一行一个字都不改（**相位裁决权**仍在 task-service 的事件回环与开机对账手里）。
 *
 * @since task_1797086285215_18
 */
export function adoptResidualTask(
  store: CoreStore,
  db: SqliteDatabaseLike,
  options: ResidualAdoptionOptions,
): ResidualAdoptionOutcome {
  const taskId = options.taskId;
  if (!taskId) return { reason: 'not_found' };

  const present = (store.getState().tasks ?? []).find((task) => task.id === taskId);
  if (present) return { reason: 'already_present', task: present };

  const record = loadTaskById(db, taskId);
  if (!record) return { reason: 'not_found' };
  if (!RESIDUAL_IN_FLIGHT_STATUSES.includes(record.status)) return { reason: 'terminal' };

  // 副本归属（COALESCE 口径：老行没有 instance_id ⇒ 归默认沙盒）。
  const owner = record.instanceId ?? DEFAULT_INSTANCE_ID;
  if (owner !== scopeOf(options.instanceId)) return { reason: 'out_of_scope' };

  const task: CharacterTask = { ...toCharacterTask(record), instanceId: owner };

  // 判重与写入在**同一个 updater** 里（store.setState 同步执行 updater ⇒ 不会并发装两次）。
  let outcome: ResidualAdoptionOutcome = { reason: 'not_found' };
  store.setState((current) => {
    const found = (current.tasks ?? []).find((item) => item.id === taskId);
    if (found) {
      outcome = { reason: 'already_present', task: found };
      return current;
    }
    const tasks = current.tasks ?? [];
    if (tasks.length >= MAX_TASKS) {
      outcome = { reason: 'capacity' };
      return current;
    }
    outcome = { reason: 'adopted', task };
    return { ...current, tasks: [...tasks, task] };
  });
  return outcome;
}
