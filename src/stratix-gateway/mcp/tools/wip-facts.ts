/**
 * 文件职责：**在制（WIP）事实源** —— 工具面共读的一份（@since task_1797942340730_12）。
 *
 * 为什么单独成文件：两处要读同一批事实，抄两份必然漂移 ——
 *   ① `stratix_mission_confirm` 的**在制闸**（受理前预检：名额满了 ⇒ 零副作用拒收）；
 *   ② `stratix_mission_ready` / `stratix_copilot_status` 的**在制占用明细**（谁占着、能不能收）。
 * 两者必须读到**同一个上限**（否则闸与看板对不上：看板说满了、闸说没满）。
 *
 * 上限的事实源（**不另起口径**）：
 *   - 上限值 = 调度策略里的在制上限段（`missionWip`：逐实例覆盖优先于全局 `limit`），
 *     经 `host.dispatchPolicy` 读；策略里没这一段 / 宿主没接策略服务 ⇒ 回落缺省上限 2。
 *     与 `stratix_mission_ready` 读的是**同一份策略、同一个实例**（`resolveMissionWipLimit` 单一实现）。
 *   - 在制计数 = `core/mission` 的 `buildWipOccupancy`（数 confirmed / running 两个相位，
 *     与 `buildMissionQueue` 的 `in_progress` 同一集合 —— 用例钉死 count === in_progress）。
 *
 * ★ 偏差说明（task_1797942340730_12）：真正的相位机在 `src/core/mission`（**不在本单写范围**），
 *   所以「确认前的在制闸」挂在网关工具面（拒派型闸、零副作用），而不是 core 的相位机里。
 *   最小后续修法：把同一套判定下沉进 core 的 mission manager（`decideMission` 之前），
 *   让 `stratix_mission_create(autoConfirm=true)` 这条旁路也受同一道闸管 ——
 *   本单只堵住了 `stratix_mission_confirm` 这一条受理口（详见交付报告「偏差」段）。
 */

import { resolveMissionWipLimit } from '../../../core/dispatch-policy';
import { buildWipOccupancy, type WipOccupancy, type WipOccupant } from '../../../core/mission';
import { DEFAULT_MISSION_WIP_LIMIT, type ProjectInstanceId, type WorldState } from '../../../core/types';
import type { McpHost } from '../types';

/**
 * **空占未派出**的超时阈值（2 小时）—— 确认后一直不派角色任务、却在白占在制名额的编组任务，
 * 到点就在治理读数里被点名（`stale_undispatched` 标记 + 建议处置文案）。
 *
 * why 是常量而不是入参：这是治理口径（父会话怎么看待「占着名额不干活」），
 *   不是调用方这一次的要求 —— 与 `wip_limit`（策略里的实例级上限）不同层。
 * why 导出：阈值要有**一处**事实源（治理读数与用例钉子共用同一个数），不许各处各写一个 2 小时。
 */
export const MISSION_STALE_UNDISPATCHED_MS = 2 * 60 * 60 * 1000;

/**
 * 调度策略里的在制上限 —— 与 `stratix_mission_ready` 同一口径、同一实现。
 *
 * why 读不出来不报错：宿主没接策略服务 / 策略文件坏了 ⇒ 如实回落缺省上限 2（现行为不变）。
 *   在制闸与在制看板都是「数字读口」，读不出策略不该让整条工具挂掉。
 */
export function readPolicyMissionWipLimit(host: McpHost, instanceId: string): number {
  const service = host.dispatchPolicy;
  if (!service) return DEFAULT_MISSION_WIP_LIMIT;
  try {
    const snapshot = service.get();
    return resolveMissionWipLimit(snapshot.policy, instanceId);
  } catch {
    return DEFAULT_MISSION_WIP_LIMIT;
  }
}

/**
 * 本副本的**在制占用投影**（同一份 `buildWipOccupancy`）—— 闸与看板读的是同一个集合。
 *
 * why 不重数一遍：在制口径（数哪些相位、算不算别的副本）只有 core 这一份实现，
 *   抄一遍必然漂移（漂了就是「看板说 2、闸说 3」这种没法自证的场面）。
 */
export function missionWipOccupancy(
  state: WorldState,
  instanceId: ProjectInstanceId
): WipOccupancy {
  return buildWipOccupancy({
    missions: state.missions ?? [],
    tasks: state.tasks ?? [],
    instanceId,
  });
}

/** 空占未派出的判定结果（只有一条，不成立就是 null —— 没有「不成立」这个形状）。 */
export interface StaleUndispatched {
  readonly stale: true;
  readonly age_ms: number;
  readonly threshold_ms: number;
  readonly advice: string;
}

/**
 * **空占未派出**的判定（@since task_1797942340730_12）：confirmed 相位 + 名下 0 挂载任务
 *   + 距创建超过阈值（2 小时）⇒ 这条编组任务确认了很久却一个角色任务都没派出去，白占一个在制名额。
 *
 * why 这件事要有告警：2026-12-22 真机事故（`stratix_mission_ready` 报 in_progress:8 / wip_limit:4、
 *   capacity_available:0，六条 P1 编组任务照样 confirm 成功）里，父会话只能自己从明细里拼出
 *   「这几条空占」—— 治理读数得自己点名，否则每次都要人工比对 created_at。
 *
 * why 只认 confirmed 相位 + 0 挂载：这两条同时成立才是「白占」（`not_dispatched` 那一档）；
 *   在跑的、待批准的、挂载全终态但没收尾的，各有自己的收尾通道，不混进这一档。
 */
export function staleUndispatched(
  occupant: WipOccupant,
  now: number
): StaleUndispatched | null {
  if (occupant.phase !== 'confirmed') return null;
  if (occupant.tasks.length > 0) return null;
  const ageMs = now - occupant.created_at;
  if (ageMs <= MISSION_STALE_UNDISPATCHED_MS) return null;
  const hours = Math.floor(ageMs / 3_600_000);
  return {
    stale: true,
    age_ms: ageMs,
    threshold_ms: MISSION_STALE_UNDISPATCHED_MS,
    advice:
      `空占已超时：确认后约 ${hours} 小时（阈值 ${MISSION_STALE_UNDISPATCHED_MS / 3_600_000} 小时）` +
      '仍未派出任何角色任务（名下 0 挂载），白占一个在制名额。收口通道：' +
      'stratix_mission_withdraw 撤回确认（confirmed → pending，名额立即归还）→ 再 stratix_mission_cancel 撤掉；' +
      '或直接 stratix_mission_halt 叫停（转 cancelled 留墓碑，名额立即归还）。' +
      'confirmed 相位 stratix_mission_cancel 直接撤不掉（core 只认 draft / pending），先 withdraw 再 cancel。',
  };
}
