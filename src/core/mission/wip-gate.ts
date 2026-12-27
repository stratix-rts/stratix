/**
 * 文件职责：**在制（WIP）容量守卫的判据与上限读口** —— confirm 进计数相位之前问它一声。
 * 输入：世界态的编组任务与角色任务 + 目标副本 id + 生效上限。
 * 输出：判别结论（放行 / 拒绝并带占用明细摘要）—— 纯函数，零 IO，不写状态。
 * 禁止事项：
 *   1. 在本文件重新数在制 —— 占用统计**只有一份**：`./wip` 的 `buildWipOccupancy`
 *      （真相源是 `@stratix-rts/task-engine` 的 `buildMissionQueue`，见 wip.ts 文件头）；
 *   2. 在这里读调度策略文件 / 碰盘 —— 上限读口是注入的（core 零 IO 铁律）；
 *   3. 缺省编一个上限 —— 读口缺席 ⇒ 闸**休眠**（放行一切），行为与此前逐字一致；
 *      「缺省按 DEFAULT_MISSION_WIP_LIMIT 硬判」会把没接策略的宿主（单测 / 嵌入）打死。
 *
 * ★ 上限从哪来（与 `stratix_mission_ready` 同一配置源）：
 *   调度策略 `missionWip` 段的唯一读法是 `../dispatch-policy` 的 `resolveMissionWipLimit`
 *   （逐实例覆盖 → 全局 limit → 缺省 2）。core 不读盘，所以那份快照要**注入**进来：
 *   - 首选构造参数 `MissionManagerOptions.wipLimitReader`（显式、可测）；
 *   - 否则问模块级登记处（服务侧在组合根注入一次，覆盖全部 manager 组合点 ——
 *     与 `settlement.ts` 的收尾台账登记处同一条穿线路径，见 `setMissionWipLimitReader`）；
 *   - 两处都没有 ⇒ null ⇒ 闸休眠。
 */

import type { CharacterTask, MissionView, ProjectInstanceId } from '../types';

import { buildWipOccupancy, isWipCountedPhase } from './wip';

/**
 * 生效在制上限读口：给定副本 id，返回该副本当前生效的上限（正整数）。
 * 生产注入 = `resolveMissionWipLimit(dispatchPolicy.get().policy, instanceId)` 的闭包
 * （读盘在 dispatch-policy-service，每次调用都拿最新快照 —— 人手改策略文件立刻生效）。
 */
export type MissionWipLimitReader = (instanceId: ProjectInstanceId) => number;

let registeredWipLimitReader: MissionWipLimitReader | null = null;

/**
 * 登记 / 撤下默认的在制上限读口（服务侧组合根用；传 null = 撤下）。
 * why 模块级登记处而不是只靠构造参数：manager 的组合点有三个（main-entry / stratix-service /
 *   mcp context），服务进程里它们共享同一份调度策略 —— 登记一处，三处同源，不各自接线三遍。
 */
export function setMissionWipLimitReader(reader: MissionWipLimitReader | null): void {
  registeredWipLimitReader = reader;
}

/** 取登记的在制上限读口（没登记 = null = 闸休眠，行为与此前逐字一致）。 */
export function getMissionWipLimitReader(): MissionWipLimitReader | null {
  return registeredWipLimitReader;
}

/** 拒绝时的结构化事实（Notice 人话与缺口账本各取所需）。 */
export interface MissionWipCapacityRejection {
  /** 拒绝码（风格对齐 MCP 面 `wip_limit_reached`；core 词表用 kebab-case）。 */
  readonly code: 'mission-wip-limit-reached';
  /** 当前占用（含将被计入的候选 —— 拒绝时候选必然已在计数相位）。 */
  readonly count: number;
  /** 生效上限。 */
  readonly limit: number;
  /** 占用者短码（最多 3 条，Notice 里点名用；全量明细走 buildWipOccupancy 读口）。 */
  readonly occupants: readonly string[];
}

/** 容量守卫的结论：放行（结构化原因）/ 拒绝（带占用事实）。 */
export type MissionWipCapacityDecision =
  | { readonly ok: true; readonly count: number; readonly limit: number }
  | ({ readonly ok: false } & MissionWipCapacityRejection);

/** 容量守卫的入参：候选编组 + 世界态两本名册 + 副本 + 生效上限。 */
export interface MissionWipCapacityInput {
  /** 要确认（进 confirmed / running）的候选编组任务。 */
  readonly mission: MissionView;
  readonly missions: readonly MissionView[];
  readonly tasks: readonly CharacterTask[];
  /** 候选所在副本（缺省 / null ⇒ 默认沙盒，COALESCE 口径）。 */
  readonly instanceId?: ProjectInstanceId | null;
  /** 生效上限（读口解析结果）。 */
  readonly limit: number;
}

/**
 * confirm 的在制容量判据（纯函数）。
 *
 * 占用 = `buildWipOccupancy` 的 count（confirmed / running，按副本过滤）。
 * 判的是**决策落地后**的投影占用：候选已在计数相位（confirmed / running）就不重复计自己
 *   —— 自占的名额不是新占用：token 超阈的显式二次放行（confirmed → running），
 *   它占的名额第一次 confirm 就占了；pending / draft 候选则是真的要挤进一个新名额（+1）。
 * 拒线与网关预检同一句：`projected > limit`（落地后恰好占满 = 放行，超出才拒 —— 边界一致）。
 * count 两支都回**当前**占用（不含候选的投影）—— 人话与账本说「现在占了几格」。
 */
export function missionWipCapacityDecision(input: MissionWipCapacityInput): MissionWipCapacityDecision {
  const occupancy = buildWipOccupancy({
    missions: input.missions,
    tasks: input.tasks,
    instanceId: input.instanceId,
  });
  const projected = occupancy.count + (isWipCountedPhase(input.mission.phase) ? 0 : 1);
  if (projected <= input.limit) return { ok: true, count: occupancy.count, limit: input.limit };
  return {
    ok: false,
    code: 'mission-wip-limit-reached',
    count: occupancy.count,
    limit: input.limit,
    occupants: occupancy.occupants.slice(0, 3).map((occupant) => occupant.id),
  };
}
