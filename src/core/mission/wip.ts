/**
 * 文件职责：**在制（WIP）占用的明细口径** —— 谁占着在制名额、占的理由、能从哪条通道把它收掉。
 * 输入：世界态的编组任务（missions）与角色任务（tasks）+ 目标副本 id。
 * 输出：占用明细（纯投影，无 IO）。
 * 禁止事项：
 *   1. 在本文件**重新定义在制计数**（见下「真相源在哪」）；
 *   2. 直读数据库 / 落盘 —— core 零 IO 铁律；
 *   3. 跨层 import（hud / world / app）—— 上层只认 core/mission 出口。
 *
 * ★ 真相源在哪（@since task_1797121255183_7）：
 *   在制名额数的是**编组任务（mission）**、数的是 **confirmed / running 两个相位** ——
 *   权威实现是 `@stratix-rts/task-engine` 的 `buildMissionQueue`（它内部的 `inProgress` 那一行，
 *   见 packages/task-engine/src/mission-queue.ts）。本文件**不重新数一遍**，只把
 *   「被计数的那个集合」投影成**可读的明细**（谁 / 什么相位 / 为什么占 / 怎么收）。
 *   why 不自己数：两份计数各数各的，迟早漂 —— 漂了就变成「计数说满了、列表说没满」的老毛病
 *   （真机事故 2026-12-12 00:35–00:50：in_progress=2 而占用者看不见、撤不掉）。
 *   ⇒ 同一批相位常量在本文件只有一份（WIP_COUNTED_PHASES），并有用例把它与包里的计数**钉在一起**
 *     （明细条数 === `queue.inProgress`）：漂了就红。
 *
 * ★ 明细里的任务侧读口（**显式声明，不静默**）：
 *   挂载任务明细取自**世界态**（WorldState.tasks）—— 与 `stratix_task_list` 的**账本口径**
 *   （character_tasks 表）不是同一本：重启后还在账本里排队、还没进世界态的派单**不出现在**这里。
 *   why 不并表：账本是 app 层的存储真相、世界态是本进程内存真相；本文件在 core（零 IO）里，
 *   不可能直读库 ⇒ 口径由回执显式声明（tools/governance.ts 的 `wip_occupants.read_scope`）。
 *   不静默的后果：调用方知道自己看到的占用者**不含**账本里的僵尸排队单，
 *   那些单另有出口（`stratix_task_list` 读、`stratix_task_cancel` 撤）。
 *
 * ★ 占用理由（reason）——「它为什么占着名额」的一句话口径：
 *   - `active_work`：名下有**在跑**的挂载任务（真在制，占得对）；
 *   - `awaiting_approval`：名下挂载任务都在**待批准**（等人裁决，仍占名额）；
 *   - `queued_only`：名下挂载任务都**在排队**（排队僵尸：没人开跑，名额却占着）；
 *   - `not_dispatched`：名下**一条挂载任务都没有**（确认即占位，从未派出角色任务）；
 *   - `settled_not_closed`：名下挂载任务**全部终态**，编组没收尾（僵尸占用：活儿干完了，名额还占着）。
 *   why 分这么细：只有一个数字（「在制 2」）时，调用方分不清「真在跑」与「白占着」——
 *     而这两者的收尾通道完全不同（前者先停活儿，后者直接收编组）。
 */

import {
  compareMissionReadiness,
  isTerminalTaskStatus,
  missionPriorityOf,
  type TaskStatus,
} from '@stratix-rts/task-engine';

import { filterInstanceScope, scopeOf } from '../project/entity-scope';
import type {
  CharacterTask,
  MissionPhase,
  MissionPriority,
  MissionView,
  ProjectInstanceId,
} from '../types';

/**
 * 占住在制名额的相位（与 `@stratix-rts/task-engine` 的 `buildMissionQueue` 同一批）。
 *
 * why 是两个字面量而不是常量引用：那个包的 `inProgress` 是函数内部的一行 filter，
 * 没有导出成常量 —— 本文件把同一批相位**显式写出来**，并用用例把它与包的计数钉死
 * （明细条数 === `queue.inProgress`）。哪边改了，另一边红。
 */
export const WIP_COUNTED_PHASES: readonly MissionPhase[] = ['confirmed', 'running'];

/** 相位是否占住在制名额（与包的计数同一批相位）。 */
export function isWipCountedPhase(phase: MissionPhase): boolean {
  return phase === 'confirmed' || phase === 'running';
}

/** 占用理由（见文件头「占用理由」一段）。 */
export type WipOccupancyReason =
  | 'active_work'
  | 'awaiting_approval'
  | 'queued_only'
  | 'not_dispatched'
  | 'settled_not_closed';

/** 占用者名下的一条挂载任务。 */
export interface WipOccupantTask {
  readonly id: string;
  readonly status: TaskStatus;
  /** 承接角色 id（角色任务的 characterId）。 */
  readonly character_id: string;
  /** true = 非终态（还没收尾，仍占着活儿）。 */
  readonly active: boolean;
}

/** 一个占用者（= 一条占住在制名额的编组任务）。 */
export interface WipOccupant {
  readonly id: string;
  readonly title: string;
  readonly phase: MissionPhase;
  readonly priority: MissionPriority;
  readonly created_at: number;
  /** 编组单位（谁被这条编组占用）。 */
  readonly units: readonly string[];
  /** 承接角色（挂载任务的角色 id，去重保序）。 */
  readonly roles: readonly string[];
  readonly reason: WipOccupancyReason;
  readonly reason_text: string;
  /** 名下挂载任务（终态的也在 —— 「活儿干完了但编组没收尾」要看得见）。 */
  readonly tasks: readonly WipOccupantTask[];
  /** 没收尾的挂载任务 id（非终态）。 */
  readonly active_task_ids: readonly string[];
  /** 收尾通道：这个占用者能怎么被收掉。 */
  readonly settle: {
    /** 任务通道：需要先收尾的挂载任务 id（逐条 `stratix_task_cancel`）。 */
    readonly task_cancel: readonly string[];
    /** 现在就用 `stratix_mission_cancel` 能撤掉它吗（从没开工的 draft / pending；
     *  或 running / awaiting_review 且挂载已结清 —— 其它相位撤不掉）。 */
    readonly mission_cancel: boolean;
    /** 通用叫停 `stratix_mission_halt`（任意非终态相位都吃，留墓碑）。 */
    readonly mission_halt: boolean;
    /** 一句话收尾指引。 */
    readonly note: string;
  };
}

/** 占用明细的整份结果。 */
export interface WipOccupancy {
  readonly instance_id: ProjectInstanceId;
  /** 占用者条数（=== `in_progress` 计数 —— 由用例钉死）。 */
  readonly count: number;
  readonly occupants: readonly WipOccupant[];
  /** 计数口径：数的是哪些相位（回执里说清，便于一句话解释）。 */
  readonly counted_phases: readonly MissionPhase[];
}

/** 占用明细的入参。 */
export interface WipOccupancyInput {
  readonly missions: readonly MissionView[];
  readonly tasks: readonly CharacterTask[];
  /** 目标副本（缺省 / null ⇒ 默认沙盒，COALESCE 口径）。 */
  readonly instanceId?: ProjectInstanceId | null;
}

/** 理由的人话（一句话口径，回执与报告共用这一份）。 */
const REASON_TEXT: Record<WipOccupancyReason, string> = {
  active_work: '名下有在跑的挂载任务 —— 活儿在干，名额占得对',
  awaiting_approval: '名下挂载任务都在待批准 —— 等人裁决，名额仍占着',
  queued_only: '名下挂载任务都还在排队 —— 没人开跑（排队僵尸），名额却占着',
  not_dispatched: '名下没有挂载任务 —— 确认后从未派出角色任务，名额白占着',
  settled_not_closed: '名下挂载任务全部收尾 —— 活儿干完了但编组没收尾（僵尸占用）',
};

/**
 * 判占用理由：按「最强的活儿信号」优先 —— 在跑 > 待批准 > 排队 > 没派 > 全收尾。
 * why 这个次序：调用方最想知道的是「这条到底有没有活儿在干」——
 *   只要还有一条在跑/待批准/排队的挂载任务，这条编组就**该**占着名额（理由是活儿）；
 *   一条挂载任务都没有、或全部终态，才是**白占名额**（僵尸），需要人来收。
 */
function occupancyReason(tasks: readonly WipOccupantTask[]): WipOccupancyReason {
  if (tasks.some((task) => task.status === 'running')) return 'active_work';
  if (tasks.some((task) => task.status === 'awaiting_approval')) return 'awaiting_approval';
  if (tasks.some((task) => task.status === 'queued')) return 'queued_only';
  if (tasks.length === 0) return 'not_dispatched';
  return 'settled_not_closed';
}

/** 挂载任务排序（创建时间、id 兜底 —— 稳定序，不让同刻条目乱跳）。 */
function compareMountedTasks(a: CharacterTask, b: CharacterTask): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 构造占用明细。
 *
 * 口径：
 *   - 编组任务：按副本过滤（COALESCE：缺省 ⇒ 默认沙盒）后，取 counted 相位（confirmed / running）；
 *   - 挂载任务：同副本、且 `mission_id` 指向这条编组的任务（终态的也列出来 —— 僵尸要看得见）；
 *   - 收尾通道：挂载还有没收尾的 ⇒ 先逐条 `stratix_task_cancel`；`stratix_mission_cancel` 能撤的情形
 *     只有两种（从没开工的 draft / pending；running / awaiting_review 且挂载已结清）；
 *     `stratix_mission_halt` 对任意非终态相位都能叫停（兜底通道）。
 */
export function buildWipOccupancy(input: WipOccupancyInput): WipOccupancy {
  const scopedMissions = filterInstanceScope(input.missions, input.instanceId);
  const scopedTasks = filterInstanceScope(input.tasks, input.instanceId);
  const byMission = new Map<string, CharacterTask[]>();
  for (const task of scopedTasks) {
    const missionId = task.missionId ?? null;
    if (!missionId) continue;
    const bucket = byMission.get(missionId);
    if (bucket) bucket.push(task);
    else byMission.set(missionId, [task]);
  }

  const occupants: WipOccupant[] = scopedMissions
    .filter((mission) => isWipCountedPhase(mission.phase))
    // 排序与就绪队列同一套（优先级 → 创建时间 → id）—— 两处顺序不漂。
    .sort(compareMissionReadiness)
    .map((mission) => {
      const mounted = [...(byMission.get(mission.id) ?? [])]
        .sort(compareMountedTasks)
        .map<WipOccupantTask>((task) => ({
          id: task.id,
          status: task.status,
          character_id: task.characterId,
          active: !isTerminalTaskStatus(task.status),
        }));

      const reason = occupancyReason(mounted);
      const activeTaskIds = mounted.filter((task) => task.active).map((task) => task.id);
      const roles: string[] = [];
      for (const task of mounted) {
        if (!roles.includes(task.character_id)) roles.push(task.character_id);
      }
      // 「哪条通道现在就能收掉它」—— 逐条按各工具的真实守门算，不含糊：
      //   - stratix_task_cancel：收**挂载任务**（非终态的那些）；
      //   - stratix_mission_cancel：撤**编组任务** —— 只有两种情形能成：
      //       ① 从没开工（draft / pending）⇒ core 的 canRemoveMission 放行；
      //       ② running / awaiting_review 且挂载已结清 ⇒ 受控释放口（mission.cancel 留墓碑）；
      //     confirmed 相位撤不掉（撤只认从未开工；受控释放口只认 running / awaiting_review）；
      //   - stratix_mission_halt：任意非终态相位都能叫停（留墓碑）—— 兜底通道。
      const removable =
        mission.phase === 'draft'
        || mission.phase === 'pending'
        || ((mission.phase === 'running' || mission.phase === 'awaiting_review')
          && activeTaskIds.length === 0);
      const settleNote =
        activeTaskIds.length > 0
          ? '先逐条 stratix_task_cancel 收掉没收尾的挂载任务' +
            // 在跑 / 待批准的那几条走的是**受控停止**（真叫停执行环）—— 要该副本的活跃 driver，
            //   排队的那几条则是直接撤单。两条路不一样，指路时得说清。
            (mounted.some((task) => task.active && task.status !== 'queued')
              ? '（在跑 / 待批准的那几条是受控停止，需要该副本的活跃 driver）'
              : '（排队的那几条是直接撤单）') +
            '；结清后用 stratix_mission_cancel 撤掉这条编组任务（或用 stratix_mission_halt 叫停）'
          : mission.phase === 'confirmed'
            ? '这条已确认但还没开工（confirmed）：stratix_mission_cancel 撤不掉它，用 stratix_mission_halt 叫停（转 cancelled 留墓碑，名额立即归还）'
            : removable
              ? '名下没有没收尾的活儿：用 stratix_mission_cancel 撤掉这条编组任务'
              : '用 stratix_mission_halt 叫停这条编组任务（转 cancelled 留墓碑，名额立即归还）';
      return {
        id: mission.id,
        title: mission.title,
        phase: mission.phase,
        priority: missionPriorityOf(mission),
        created_at: mission.createdAt,
        units: [...mission.unitIds],
        roles,
        reason,
        reason_text: REASON_TEXT[reason],
        tasks: mounted,
        active_task_ids: activeTaskIds,
        settle: {
          task_cancel: activeTaskIds,
          mission_cancel: removable,
          mission_halt: true,
          note: settleNote,
        },
      } satisfies WipOccupant;
    });

  return {
    instance_id: scopeOf(input.instanceId),
    count: occupants.length,
    occupants,
    counted_phases: WIP_COUNTED_PHASES,
  };
}
