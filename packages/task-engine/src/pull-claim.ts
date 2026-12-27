/**
 * 文件职责：**拉取式任务的认领裁决**（SAC A1，DESIGN §9.1 / §9.5）—— 纯函数：候选排序、
 *   互斥判定、依赖过滤、软预留过滤。只回答「这条任务现在能不能被这个 worker 领、为什么不能」。
 * 输入：当前副本的任务与编组任务快照、当前时刻、认领者的 worker id、仍生效的软预留、票面的任务提示。
 * 输出：可领候选（已排序）+ 被排除的任务及原因（`PullCandidateExclusion`）。
 * 禁止事项：
 *   1. 写状态 / 发事件 —— 读-判-写的「写」只有 manager.claimTask 一处，本模块不碰 store；
 *   2. IO、时钟 —— `now` 由调用方传入（core 零 IO；同一份输入永远同一份输出）；
 *   3. 另写一份路径归一规则 —— 前缀重叠的归一与判定复用 @stratix-rts/task-engine 的
 *      `normalizeRepoRelativePath` / `auditTaskWriteScope`（DESIGN §9.1：与交付门禁同一把尺子）；
 *   4. 改依赖语义 —— 「依赖未满足」原样调 `isMissionUnlocked`，本切片不碰它的判据。
 *
 * ============ 候选与排序 ============
 * 候选 = `queued` 且 `source = pull` 的任务，按（priority P0→P3，没给按 P2，createdAt，id）排 ——
 *   前两键是 SPEC 点名的排序键，id 是平局兜底（同样输入得到同样结果）。
 *   带票时票面的任务提示排在最前（首选、备选的次序照票面），其余候选接在后面。
 *
 * ============ 三道过滤（各返回一个原因，按下面的先后报第一个命中的）============
 *   - dependency_unmet：任务挂的编组任务有未满足的依赖（编组任务不在名册里 = 没有依赖信息，不拦）；
 *   - scope_conflict：任务的 allowedPaths 与任何**在办**任务的 allowedPaths 前缀重叠 —— 「在办」=
 *     running 或 awaiting_approval（租约已过期的 pull 任务仍算在办：旧 worker 可能还在写，
 *     保守起见照拦）；没有写范围合同的在办任务（旧的派单式任务）不参与比较；
 *   - held_for_other：别的 worker 的票把这条任务点作首选，且 90 秒软预留还没过。
 *
 * @since SAC A1（任务字段 + stratix_task_enqueue + 原子认领）。
 * @since task-engine-extract-s2：本模块自 core/task/claim.ts **原样迁入**本包
 *   （任务域纯逻辑 —— 候选排序 / 互斥判定 / 依赖过滤 / 软预留过滤；
 *   依赖改指向包内模块，判定逻辑逐字未动）。
 *   「是不是拉取式任务」的判据本体在 ./pull-task（task-engine-extract-s1 已迁入）——
 *   本模块原先私有的那份同名实现已删除，包内只留一处定义（判据单一事实源）。
 */

import { auditTaskWriteScope, normalizeRepoRelativePath } from './delivery-gates';
import { filterInstanceScope } from './entity-scope';
import { deriveGoalTitle } from './goal-title';
import { isMissionUnlocked } from './mission-machine';
import { isPullTask } from './pull-task';
import {
  DEFAULT_MISSION_PRIORITY,
  MISSION_PRIORITIES,
  type CharacterTask,
  type MissionPriority,
  type MissionView,
  type ProjectInstanceId,
  type TaskDeliveryContract,
} from './types';
import type { WakeTicketHold } from './wake-ticket';
import { DEFAULT_WIRING_SCOPE_PATHS } from './wiring-scope';

/** 候选被排除的原因（回执 details 里原样透出）。 */
export type PullCandidateExclusion = 'dependency_unmet' | 'scope_conflict' | 'held_for_other';

/** 一条被排除的候选。 */
export interface PullCandidateExcluded {
  readonly taskId: string;
  readonly reason: PullCandidateExclusion;
}

/**
 * 认法用的**最小角色形状**（CharacterView 的子集）—— 只取认领者身份认法用得到的字段。
 * 结构化兼容：WorldState.characters（完整 CharacterView）可直接传入，不需要投影。
 * @since task_1797867063521_64（认领资格判定面读名册）。
 */
export interface PullClaimCharacterLike {
  readonly id: string;
  readonly name?: string | null;
  /** 外部会话 id（worker 以会话身份自报时可能拿它对上角色）。 */
  readonly externalSessionId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
}

/**
 * 认法用的**最小单位形状**（UnitView 的子集）—— 把编组钉死名单里的 unitId 投影回角色。
 * 结构化兼容：WorldState.units（完整 UnitView）可直接传入，不需要投影。
 * @since task_1797867063521_64（认领资格判定面读名册）。
 */
export interface PullClaimUnitLike {
  readonly id: string;
  readonly characterId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
}

/**
 * 被编组钉死名单拦下的一条候选（**独立回执通道**，不走 `PullCandidateExcluded`）。
 *
 * why 不进 `excluded`：`PullCandidateExclusion` 是三值穷举联合，派单面
 *   （core/dispatch/match.ts 的 EXCLUSION_DETAIL、pump.ts 的窄 Map）按穷举消费 ——
 *   多一个值 = 禁写文件的类型面破环。钉死是**认领资格**判定（「这条活是不是给你的」），
 *   不是候选互斥（「两条活能不能同时办」），语义上也不该混进同一张表。
 * @since task_1797867063521_64。
 */
export interface PullCandidateUnitsPinnedExcluded {
  readonly taskId: string;
  readonly reason: 'units_pinned';
  /** 人话原因：任务钉的是谁、来的是谁（回执 details 原样透出）。 */
  readonly detail: string;
}

export interface PullCandidateContext {
  /** 当前副本内的全部任务（调用方已按副本过滤）。 */
  readonly tasks: readonly CharacterTask[];
  /** 编组任务名册（判依赖用；调用方已按副本过滤）。 */
  readonly missions?: readonly MissionView[];
  /**
   * 角色名册（认领者身份认法用；调用方已按副本过滤）。
   * 不给 ⇒ 钉死闸不启用（认不出人就不拦 —— 不误伤任何既有认领）。
   * @since task_1797867063521_64。
   */
  readonly characters?: readonly PullClaimCharacterLike[];
  /**
   * 单位名册（把编组钉死名单 unitId 投影回角色用；调用方已按副本过滤）。
   * 不给 ⇒ 同上，钉死闸不启用。
   * @since task_1797867063521_64。
   */
  readonly units?: readonly PullClaimUnitLike[];
  readonly now: number;
  /** 认领者的 worker id；不带身份（只看候选）时不给 ⇒ 任何软预留都拦。 */
  readonly workerId?: string;
  /** 仍生效的软预留（任务 id → 持有人），由票台给出。 */
  readonly holds?: ReadonlyMap<string, WakeTicketHold>;
}

export interface PullCandidateSelection {
  /** 可领候选，已排序。 */
  readonly candidates: readonly CharacterTask[];
  /** 被排除的 queued pull 任务及原因。 */
  readonly excluded: readonly PullCandidateExcluded[];
  /**
   * 被编组钉死名单拦下的 queued pull 任务（独立回执通道；可为空数组）。
   * @since task_1797867063521_64。
   */
  readonly unitsPinnedOut?: readonly PullCandidateUnitsPinnedExcluded[];
}

/** 在办 = running 或 awaiting_approval（终态与排队都不算）。 */
export function isInFlightTask(task: Pick<CharacterTask, 'status'>): boolean {
  return task.status === 'running' || task.status === 'awaiting_approval';
}

/**
 * 候选回执里的标题：与任务看板 / 结果信封同一份推导（首行一级标题被剥成短标题）。
 * prompt 是空白的任务不会经 stratix_task_enqueue 入队；真是空白就如实回空串。
 */
export function pullTaskTitle(task: Pick<CharacterTask, 'prompt'>): string {
  return deriveGoalTitle(task.prompt);
}

/**
 * 认领者的角色认法：worker id 对名册里的角色（id / 名字 / 外部会话 id 三种认法）。
 * 与 app 层 pull-affinity.resolveWorkerAffinityProfile **同一口径、同一顺序** ——
 *   那边认得出人设的 worker，这边认得出资格；那边认不出的，这边也不拦（不误伤）。
 * 认不出 ⇒ null（调用方按「钉死闸不启用」处理，不猜身份）。
 * @since task_1797867063521_64。
 */
export function resolvePullClaimCharacter(
  characters: readonly PullClaimCharacterLike[] | null | undefined,
  workerId: string,
): PullClaimCharacterLike | null {
  const roster = characters ?? [];
  return (
    roster.find((character) => character.id === workerId) ??
    roster.find((character) => character.name === workerId) ??
    roster.find((character) => character.externalSessionId === workerId) ??
    null
  );
}

/**
 * 编组钉死名单的认领资格判定：任务经 missionId 挂编组、编组挂了单位（`MissionView.unitIds`
 * 非空）⇒ 这条活**钉死**给名单里的角色；认领者（经三认法对上角色）不在名单内 ⇒ 不资格领。
 *
 * 判据与放行口径（每一档都是「证据不足不拦」—— 资格闸只拦**确证不匹配**）：
 *   - 任务没挂编组 / 编组不在名册 ⇒ 不钉死（与 dependency_unmet 的「没信息不拦」同款）；
 *   - 编组 `unitIds` 为空 ⇒ 没钉死（没挂单位 = 全员可领）；
 *   - 没给认领者身份（workerId 缺省）⇒ 不比（候选列举面只看池，无从谈起「给你的」）；
 *   - workerId 认不上任何角色 ⇒ 不比（与 pull-affinity 同口径：认不出就不启用）；
 *   - 认领者角色 **在** 钉死名单（unitId → characterId）内 ⇒ 放行；
 *   - 其余（名单非空且认领者不在其中）⇒ 返回人话 detail（钉的是谁 / 来的是谁）。
 *
 * 返回 null = 不因钉死拦（「能不能领」的其余判据照走 `pullCandidateExclusion`）。
 * @since task_1797867063521_64。
 */
export function unitsPinnedExclusion(
  task: CharacterTask,
  context: Pick<PullCandidateContext, 'missions' | 'units' | 'characters' | 'workerId'>,
): string | null {
  const missionId = task.missionId;
  if (!missionId) return null;
  const mission = (context.missions ?? []).find((item) => item.id === missionId);
  if (!mission) return null;
  const unitIds = mission.unitIds;
  if (!unitIds || unitIds.length === 0) return null;
  const workerId = context.workerId;
  if (workerId === undefined || workerId.length === 0) return null;
  const character = resolvePullClaimCharacter(context.characters, workerId);
  if (!character) return null;
  const roster = context.units ?? [];
  const resolved: { readonly characterId: string }[] = [];
  for (const unitId of unitIds) {
    const unit = roster.find((item) => item.id === unitId);
    const characterId = unit?.characterId;
    // 名单里的单位在名册里对不上 / 没绑角色（老快照 / 名册不全）⇒ 投影不出完整名单
    //   ⇒ 无法确证认领者不在名单内 ⇒ 不拦（资格闸只拦**确证**不匹配，不误伤）。
    if (unit === undefined || typeof characterId !== 'string' || characterId.length === 0) return null;
    resolved.push({ characterId });
  }
  const characterIds = new Set(resolved.map((item) => item.characterId));
  if (characterIds.has(character.id)) return null;
  const pinned = resolved
    .map(({ characterId }) => context.characters?.find((item) => item.id === characterId)?.name ?? characterId)
    .join('、');
  return `任务钉死给 ${pinned}（编组 ${mission.id} 的单位名单），认领者 ${workerId}（角色 ${character.id}）不在名单内`;
}

function priorityRank(priority: MissionPriority | undefined): number {
  const index = priority === undefined ? -1 : MISSION_PRIORITIES.indexOf(priority);
  // 没给优先级（或词表外的脏值）按缺省档算。
  return index >= 0 ? index : MISSION_PRIORITIES.indexOf(DEFAULT_MISSION_PRIORITY);
}

/**
 * 候选排序：（priority P0→P3，createdAt，id）。返回新数组，不改入参。
 * 稳定排序之上再比 id：createdAt 来自注入时钟，同毫秒入队的任务靠 id 定序。
 */
export function rankPullTasks(tasks: readonly CharacterTask[]): CharacterTask[] {
  return tasks
    .filter((task) => isPullTask(task) && task.status === 'queued')
    .sort((left, right) => {
      const byPriority = priorityRank(left.priority) - priorityRank(right.priority);
      if (byPriority !== 0) return byPriority;
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

/**
 * 一条路径是否落在某份写范围合同的可写范围内（且不在禁区）。
 * 归一失败（绝对路径 / .. / 空段 / 空 allowedPaths）⇒ 抛错，由调用方按「说不清边界」处理。
 */
function withinWriteScope(
  path: string,
  contract: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): boolean {
  // 路径先过一遍与交付门禁同一个归一（trim / 拒绝对路径与 ..），再按合同的 allowedPaths / forbiddenPaths 审。
  return auditTaskWriteScope([normalizeRepoRelativePath(path)], contract).violations.length === 0;
}

/**
 * 写范围里**不参与排他判定**的条目：组合根接线缺省白名单（@since task_1797513034002_65）。
 *
 * why：缺省白名单是**共享授权** —— 每条派单合同都带着同一份接线常客清单，
 *   若把它们算进排他判定，任何两条任务都「写范围重叠」⇒ 认领面全量排除（scope_conflict）、
 *   调度泵全量互斥（mutual_exclusion）⇒ 队列直接瘫掉（实测：两条互不相干的 pull 单互相排除）。
 * 代价（如实记账）：这几个接线文件失去「两条在办任务不得同时写」的排他保护 ——
 *   它们是共享接线位，并发改动的冲突在交付合并面解决，不值得为它把整条队列堵死。
 */
const NON_EXCLUSIVE_SCOPE_PATHS: ReadonlySet<string> = new Set(DEFAULT_WIRING_SCOPE_PATHS);

/** 扣掉共享授权条目后的写范围（排他判定专用；forbidden 原样保留）。 */
function exclusiveScope(
  contract: TaskDeliveryContract,
): Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'> {
  return {
    allowedPaths: contract.allowedPaths.filter((path) => !NON_EXCLUSIVE_SCOPE_PATHS.has(path)),
    forbiddenPaths: contract.forbiddenPaths,
  };
}

/**
 * 两条写范围是否前缀重叠（DESIGN §9.1）。
 * 判法：把一侧的每条 allowedPath 当作一条「改动」丢进**另一侧**的合同里审（`auditTaskWriteScope`）——
 *   审得过 = 这条路径落在对方的可写范围内且不在对方禁区 ⇒ 两边都可能写同一个文件。
 * 正反各审一遍：只审一边会漏掉「对方的范围整段落在这一侧里」（对方 allowed = src/a，
 *   这一侧 allowed = src）。按路径段比，`src/app` 与 `src/appx` 不算重叠。
 * 任一侧归一失败 ⇒ 保守按重叠算（范围说不清边界，就不放两条同时进）。
 *
 * 组合根接线缺省白名单（共享授权）**不参与**本判定 —— 见 NON_EXCLUSIVE_SCOPE_PATHS 的 why。
 */
export function pullWriteScopesOverlap(
  left: TaskDeliveryContract,
  right: TaskDeliveryContract,
): boolean {
  try {
    const leftScope = exclusiveScope(left);
    const rightScope = exclusiveScope(right);
    // 一侧扣完共享授权后没有排他范围 ⇒ 两边写不到同一处（不排他）。
    // 注意：合同**本身**就是空 allowedPaths（说不清边界）⇒ 仍按既有口径保守按重叠算。
    if (leftScope.allowedPaths.length === 0 && left.allowedPaths.length > 0) return false;
    if (rightScope.allowedPaths.length === 0 && right.allowedPaths.length > 0) return false;
    if (leftScope.allowedPaths.some((path) => withinWriteScope(path, rightScope))) return true;
    return rightScope.allowedPaths.some((path) => withinWriteScope(path, leftScope));
  } catch {
    return true;
  }
}

/** 这条任务认领时要不要排除；null = 可以领。 */
export function pullCandidateExclusion(
  task: CharacterTask,
  context: PullCandidateContext,
): PullCandidateExclusion | null {
  const missionId = task.missionId;
  if (missionId) {
    const missions = context.missions ?? [];
    const mission = missions.find((item) => item.id === missionId);
    if (mission && !isMissionUnlocked(mission, missions)) return 'dependency_unmet';
  }
  const delivery = task.workspace?.delivery;
  if (delivery) {
    for (const other of context.tasks) {
      if (other.id === task.id || !isInFlightTask(other)) continue;
      const otherDelivery = other.workspace?.delivery;
      if (otherDelivery && pullWriteScopesOverlap(delivery, otherDelivery)) return 'scope_conflict';
    }
  }
  const hold = context.holds?.get(task.id);
  if (hold && hold.holdUntil > context.now && hold.heldFor !== context.workerId) {
    return 'held_for_other';
  }
  return null;
}

/**
 * 算出这个 worker 现在的可领候选（已排序）与被排除的任务。
 * `taskHints` 给了（票面的首选 + 备选）⇒ 其中可领的排在最前，次序照票面；其余按排名接在后面。
 * 同一条提示重复出现只算第一次。
 */
export function selectPullCandidates(
  context: PullCandidateContext,
  taskHints: readonly string[] = [],
): PullCandidateSelection {
  const candidates: CharacterTask[] = [];
  const excluded: PullCandidateExcluded[] = [];
  const unitsPinnedOut: PullCandidateUnitsPinnedExcluded[] = [];
  for (const task of context.tasks) {
    if (!isPullTask(task) || task.status !== 'queued') continue;
    // 钉死闸先走（认领资格），命中的进独立回执通道 —— 不进 excluded 的三值穷举词表，
    //   派单面（match.ts / pump.ts 按穷举消费）看不到这个通道，天然零回归。
    const pinnedDetail = unitsPinnedExclusion(task, context);
    if (pinnedDetail !== null) {
      unitsPinnedOut.push({ taskId: task.id, reason: 'units_pinned', detail: pinnedDetail });
      continue;
    }
    const reason = pullCandidateExclusion(task, context);
    if (reason) excluded.push({ taskId: task.id, reason });
    else candidates.push(task);
  }
  const ranked = rankPullTasks(candidates);
  const byId = new Map(ranked.map((task) => [task.id, task]));
  const hinted: CharacterTask[] = [];
  for (const hint of taskHints) {
    const task = byId.get(hint);
    if (!task) continue;
    hinted.push(task);
    byId.delete(hint);
  }
  // 钉死通道只在非空时出现：无钉死（或名册没给）的回执里**没有这个键** ——
  //   旧消费方（泵面 / 派单面 / 既有精确断言）看到的回执形状逐字不变（零回归）。
  const selection: PullCandidateSelection = { candidates: [...hinted, ...byId.values()], excluded };
  return unitsPinnedOut.length > 0 ? { ...selection, unitsPinnedOut } : selection;
}

/** 副本口径的候选上下文：只看当前副本的任务与编组任务（上限与互斥都是每副本的）。 */
export function pullCandidateContextOf(
  state: {
    readonly tasks?: readonly CharacterTask[];
    readonly missions?: readonly MissionView[];
    readonly characters?: readonly PullClaimCharacterLike[];
    readonly units?: readonly PullClaimUnitLike[];
    readonly activeInstanceId?: string | null;
  },
  options: {
    readonly now: number;
    readonly workerId?: string;
    readonly holds?: ReadonlyMap<string, WakeTicketHold>;
  },
): PullCandidateContext {
  return {
    tasks: filterInstanceScope(state.tasks ?? [], state.activeInstanceId),
    missions: filterInstanceScope(state.missions ?? [], state.activeInstanceId),
    characters: filterInstanceScope(state.characters ?? [], state.activeInstanceId),
    units: filterInstanceScope(state.units ?? [], state.activeInstanceId),
    now: options.now,
    ...(options.workerId !== undefined ? { workerId: options.workerId } : {}),
    ...(options.holds ? { holds: options.holds } : {}),
  };
}
