/**
 * 文件职责：**派单失败回退**（@since task_1798037696563_18 · mission_1797999789279_35）——
 *   带 mission_id 的 assign 被拒（熔断门 / claim 失败 / 校验拒绝 / 建单未落地）时，
 *   把那条编组任务从 running / confirmed 拉回 **pending**（受控回退），并留一条审计检查点。
 *
 * why 补这个口（缺口原文）：confirm 是 decide + start 的合并迁移 —— 编组任务确认即落在 running；
 *   随后的角色任务派单若被受理前守门拒掉（熔断冷却、driver 不是活跃驱动者、交付写范围越界、
 *   缺凭据、容量满……），**编组任务已经占住一个在制名额，而它名下零挂载** ⇒
 *   白占（not_dispatched）且既派不出别的活儿（零挂载没有可重派的对象）、撤也撤不回（旧口径只认 confirmed）。
 *   前作 task_1797796910300_1 已经把「撤回」放宽到 running + 零挂载（判据单源 missionWithdrawDecision，
 *   已并入主干）—— 本单**吸收**那个成果，不再另造一条回退边：本文件只负责
 *   「派单失败 ⇒ 调一次既有 withdraw-confirm 命令」，相位规则一个字都不在工具层重写。
 *
 * 回退的**准入条件**（三条同时成立才动）：
 *   ① 这条编组任务存在；
 *   ② 相位是 running / confirmed（pending / awaiting_review / 终态一律不动）；
 *   ③ 名下**零挂载任务**（挂载任务存在 ⇒ 本次不是「没派出去」而是「派了别的活儿在跑」——
 *      这时把编组拉回 pending 会把正在干的活儿悬空 ⇒ 绝不动）。
 * 条件 ③ 同时也是「本次 assign 未创建任务」的**事实判据**：core 的 task.assign 是原子的
 *   （任务落库成功才会挂 mission_id）⇒ 名下零挂载 ⇔ 这次没建出任务。
 *
 * 审计：回退前先记一条检查点（mission.checkpoint —— 既有命令、append-only、不发 Notice），
 *   正文写明**为什么**回退（错误码 + 错误文案）；回退不成（core 拒）时检查点仍留着 ——
 *   「试过、没成」也是事实，不留痕就只剩一条白占的名额。
 *
 * 禁止事项：
 *   1. 不在这里判相位规则 —— 相位合法性由 core 的 missionWithdrawDecision 裁决（工具层只发命令）。
 *   2. 不动已有挂载任务的编组 —— 已开工的活儿不跟着回退。
 *   3. 不改既有任务状态机语义 —— failed → cancelled 的连坐语义一个字不动；本文件只补派单失败路径。
 */

import { McpToolError } from '../envelope';
import type { McpHost } from '../types';

/** 一次回退的结果（回执 / 报告共用一份形状）。 */
export interface AssignFailureRollback {
  /** 是否**尝试**过回退（false = 前置条件不成立，一条命令都没发）。 */
  readonly attempted: boolean;
  /** 是否真的回到 pending（true = 相位已回退；false = 尝试了但 core 没放行）。 */
  readonly rolled_back: boolean;
  /** 目标编组任务 id（没给 mission_id = null）。 */
  readonly mission_id: string | null;
  /** 回退前的相位（没找到这条编组 = null）。 */
  readonly previous_phase: string | null;
  /** 回退后的相位（没找到 / 没动 = null）。 */
  readonly phase: string | null;
  /** 不回退 / 回退结果的机器可读短码。 */
  readonly reason: string;
  /** 留痕正文（记上的检查点正文；没记 = null）。 */
  readonly note: string | null;
}

/** 不回退时的统一形状（零副作用）。 */
function skipped(missionId: string | null, reason: string): AssignFailureRollback {
  return {
    attempted: false,
    rolled_back: false,
    mission_id: missionId,
    previous_phase: null,
    phase: null,
    reason,
    note: null,
  };
}

/**
 * 失败原因的一句话（进检查点正文）—— 错误码 + 错误文案，取得到什么写什么，不编造。
 */
function describeAssignFailure(error: unknown): string {
  if (error instanceof McpToolError) {
    return `错误码=${error.code}；原因=${error.message}`;
  }
  if (error instanceof Error) {
    return `原因=${error.message}`;
  }
  return `原因=派单失败（错误详情不可读：${String(error)}）`;
}

/**
 * 派单失败 ⇒ 编组任务回 pending（零副作用前置条件不成立时什么都不做）。
 *
 * @param host MCP 宿主（读世界态 + 发命令）。
 * @param missionId 本次派单带的编组任务 id（没带 = 不用回退）。
 * @param error 本次派单抛出的错误（进审计正文）。
 */
export function rollbackMissionOnAssignFailure(
  host: McpHost,
  missionId: string | null | undefined,
  error: unknown
): AssignFailureRollback {
  if (!missionId) return skipped(null, 'no_mission_id');
  const state = host.getWorldState();
  const mission = (state.missions ?? []).find((item) => item.id === missionId);
  if (!mission) return skipped(missionId, 'mission_not_found');
  if (mission.phase !== 'running' && mission.phase !== 'confirmed') {
    return skipped(missionId, 'phase_not_reversible');
  }
  // 名下零挂载 —— 既保证「本次没建出任务」，也保证「没有正在干的活儿会被悬空」。
  const mounted = (state.tasks ?? []).filter((task) => task.missionId === missionId);
  if (mounted.length > 0) return skipped(missionId, 'mission_has_mounted_tasks');

  const note = `派单失败回退（${mission.phase} → pending）：本次带 mission_id 的角色任务没派出去，`
    + `编组任务不留在白占名额的相位上。${describeAssignFailure(error)}`;
  // 先留痕后回退：回退成功后这条检查点仍在 pending 上（append-only 账）；
  // 回退失败时它就是「试过、没成」的证据 —— 两个方向都不留空账。
  host.dispatchCommand({ type: 'mission.checkpoint', missionId, note });
  host.dispatchCommand({ type: 'mission.withdraw-confirm', missionId });

  const after = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
  const phase = after?.phase ?? null;
  const rolledBack = phase === 'pending';
  return {
    attempted: true,
    rolled_back: rolledBack,
    mission_id: missionId,
    previous_phase: mission.phase,
    phase,
    reason: rolledBack ? 'rolled_back' : 'rollback_rejected',
    note,
  };
}
