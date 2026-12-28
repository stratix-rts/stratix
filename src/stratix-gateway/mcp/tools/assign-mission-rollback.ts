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
 * 回退的**归因分档**（@since task_1798429805204_10 · mission_1798412611652_23）—— 条件 ④：
 *   ④ 本次失败**不是「请求形状类」**（判据单源 `classifyAssignFailure`）—— 说的是「调用方
 *      这次请求本身不成立」的拒收（参数写错、顶层未知字段……）**不回退**：
 *      这条编组任务没病，它在等一次**正确的**派单；回退它是**归因错误**
 *      （把调用方的拼写错误记成「这条编组派不出去」），而且会把「改对参数重试」这条正路
 *      堵死 —— 重试时相位已经是 pending，撞上挂载闸 `mission_pending_not_confirmed`。
 *      真机事故 mission_1798411078225_3（2026-12-28 07:0x）：confirm 后相位 running，
 *      连续两次参数校验拒收（invalid_arguments）把编组打回 pending，第三次重试就撞上
 *      那个闸 —— 报出来的错还把责任指错了地方（说「你还没 confirm」，实际是系统自己
 *      把确认收回去了）。
 *      判据落在**拒收点自己**（派单面显式打「入参形状类」标记，见 `markRequestShapeFailure`）——
 *      没打标记的一律沿用既有回退语义：合同面（交付落点与合同写域矛盾、合同自相矛盾）、
 *      编组面（编组 units 钉死角色）、环境面（通道熔断 / 缺凭据 / 角色满载）**照旧回退**
 *      —— 那才是真·白占在制名额，既有钉子逐字不变。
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
  /** 本次失败的归因分档（null = 前置条件不成立，没走到分档那一步）。 */
  readonly kind: AssignFailureKind | null;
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
function skipped(missionId: string | null, reason: string, kind: AssignFailureKind | null = null): AssignFailureRollback {
  return {
    attempted: false,
    rolled_back: false,
    kind,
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
 * 一次派单失败的**归因分档** —— 判「这次失败该不该把编组任务拉回 pending」。
 *
 * 分档只有两档，判据是**「这次失败说的是谁的事」**：
 *
 * - `request_shape`（请求形状类）：说的是**调用方这次请求本身**不成立
 *   （参数写错了、顶层未知字段……）。
 *   ⇒ **不回退**。这条编组任务没病，它在等一次**正确的**派单；回退它是**归因错误**，
 *   而且会把「改对参数重试」这条正路堵死 —— 重试时相位已是 pending，撞上挂载闸
 *   `mission_pending_not_confirmed`（真机事故 mission_1798411078225_3：两次参数校验拒收
 *   把 running 编组打回 pending，第三次重试就撞上那个闸）。
 * - `mission_or_environment`（编组 / 环境侧）：说的是**这条编组任务 / 这条车道**现在派不出
 *   活儿（编组 brief 的交付落点与合同写域矛盾、合同面自相矛盾、编组 units 钉死点名角色、
 *   通道熔断 / 缺凭据 / 角色满载……）。⇒ **回退** —— 那才是真·白占在制名额
 *   （既有口径 task_1798037696563_18，既有钉子逐字不变）。
 *
 * why 用**显式标记**而不是按错误码 / 理由清单分档：`invalid_arguments` 这一个码下面
 *   同时住着「调用方把参数写错」与「合同与编组互相矛盾」两类拒收，错误码分不开；
 *   而按理由清单分档要靠**文案/键名清单**兜底（漏归档一条就静默改语义）。
 *   ⇒ 判据落在**拒收点自己**：派单面每一个「入参形状类」的拒收点显式打标记，
 *   没打标记的一律沿用既有回退语义（零回归由构造保证，不靠清单）。
 */
export type AssignFailureKind = 'request_shape' | 'mission_or_environment';

/**
 * 「入参形状类」拒收的**标记登记处** —— 一份弱引用集合。
 *
 * what：派单面所有「调用方这次请求本身不成立」的拒收点都调 `markRequestShapeFailure`
 *   打标记；归因分档只读这一份 ⇒ 判据单一出处。
 *
 * why 不写进 `details.reason`（错误信封）：派单面的参数校验**契约语义一个字不动**
 *   （错误码 / 文案 / hint / 可重试性逐字不变）—— 标记只落在进程内的错误对象上，
 *   调用方看到的信封与事故前一模一样（连多一个键都不给）。
 *
 * why 弱引用：登记处只在本进程内存活，错误对象被回收即自动出账 ⇒ 不攒无主条目。
 */
const requestShapeFailures = new WeakSet<object>();

/**
 * 给一次拒收打上「入参形状类」标记（原地标记，不改错误信封）。
 *
 * @param error 本次拒收的错误对象（不是对象时原样返回）。
 * @returns 同一个错误对象（类型、栈、信封全不变）。
 */
export function markRequestShapeFailure<T>(error: T): T {
  if (error !== null && typeof error === 'object') requestShapeFailures.add(error);
  return error;
}

/**
 * 这次拒收是不是「入参形状类」（调用方这次请求本身不成立）。
 */
export function isRequestShapeFailure(error: unknown): boolean {
  return error !== null && typeof error === 'object' && requestShapeFailures.has(error);
}

/**
 * 派单失败的归因分档（纯函数，零 IO）—— 回退准入条件 ④ 的判据唯一出处。
 *
 * @param error 本次派单抛出的错误。
 */
export function classifyAssignFailure(error: unknown): AssignFailureKind {
  // 只有**显式打过「入参形状类」标记**的拒收才不回退；其余（受理门 / 环境侧 / 合同面 /
  //   编组面 / 认不出的异常）一律沿用既有回退语义 —— 既有钉子逐字不变。
  if (isRequestShapeFailure(error)) return 'request_shape';
  return 'mission_or_environment';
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
  // ── 准入条件 ④（@since task_1798429805204_10）：请求形状类拒收不回退 ──
  //   why 放在最前：这一档与编组当下的相位、挂载数都无关 —— 「你这次请求本身不成立」
  //   说的是调用方的错，不是这条编组的错；回退它既归因错误，又把「改对参数重试」
  //   这条正路堵死（重试会撞挂载闸 mission_pending_not_confirmed）。
  const kind = classifyAssignFailure(error);
  if (kind === 'request_shape') {
    return skipped(missionId, 'request_shape_not_reverted', kind);
  }
  const state = host.getWorldState();
  const mission = (state.missions ?? []).find((item) => item.id === missionId);
  if (!mission) return skipped(missionId, 'mission_not_found');
  if (mission.phase !== 'running' && mission.phase !== 'confirmed') {
    return skipped(missionId, 'phase_not_reversible');
  }
  // 名下零挂载 —— 既保证「本次没建出任务」，也保证「没有正在干的活儿会被悬空」。
  const mounted = (state.tasks ?? []).filter((task) => task.missionId === missionId);
  if (mounted.length > 0) return skipped(missionId, 'mission_has_mounted_tasks');

  // 留痕三要素（@since task_1798429805204_10）：**原因**（错误码 + 文案，见 describeAssignFailure）
  //   + **操作者**（恒为 driver —— 本仓系统侧唯一操作者，与 Notice source / 取消审计链同口径）
  //   + **时间**（检查点本体的 `at` 字段，由 core 在 checkpointMission 里盖章 ——
  //   时间戳不进正文：正文再写一遍就是第二个真相源，与 missionCancelAuditNote 同纪律）。
  const note = `派单失败回退（${mission.phase} → pending）：本次带 mission_id 的角色任务没派出去，`
    + `编组任务不留在白占名额的相位上。${describeAssignFailure(error)}；操作者=driver`;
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
    kind,
    mission_id: missionId,
    previous_phase: mission.phase,
    phase,
    reason: rolledBack ? 'rolled_back' : 'rollback_rejected',
    note,
  };
}
