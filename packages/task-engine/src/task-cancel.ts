/**
 * 文件职责：**撤单（cancel）的来源与收尾相位判据**（@since task_1798237110467_6 ·
 *   mission_1798089710171_23 SPEC「task_cancel 与编组解耦」）——
 *   「谁要求这次收尾」与「收尾落哪个相位」两份真相源。
 *
 * 背景（实证 2026-12-24 13:17，task_1798088667236_1 → mission_1798087352066_16）：
 *   父会话经 `stratix_task_cancel` 撤一条**在跑**的任务 ⇒ CLI 进程树被杀 ⇒ 死亡按
 *   **既有失败分类**收尾为 failed（原因带「已中断：」前缀）⇒ 编组机把它当 worker
 *   失败 ⇒ 连坐中止（cancelled 墓碑，来源 task-failed）⇒ 父会话随后带 missionId
 *   重派被 mission_terminal 拒（只能新建编组 + confirm 再派：多 3 次调用 + 新 id +
 *   上下文断裂）。
 *
 * 本模块给出三件东西（纯判据 / 纯文案；宿主只负责喂事实与执行动作）：
 *   ① **撤单来源词表**（`TaskCancelOrigin`）：谁要求这次收尾；
 *   ② **来源 → 收尾相位**的判据（`taskCancelSettlementOf`）——
 *      父会话撤单 ⇒ `cancelled`（既有终态，不新增第七态）；
 *      服务关停 / 超时收尸 / 其它来源 ⇒ `failed`（既有口径逐字不变）；
 *   ③ **撤单原因的人话文案**（`parentCancelTaskOutput`）：落任务的 output（审计可见）。
 *
 * 禁止事项：
 *   1. **不新增任务相位** —— 收尾只落既有的 cancelled / failed；
 *   2. **不碰连坐主语义** —— worker 真失败仍落 failed、编组仍连坐
 *      （判据在 mission-machine.ts 的 `missionDispositionForTaskFailure`）；
 *   3. **不自造取消审计来源** —— 审计链三个既有入口（task-failed / mission-cancel /
 *      mission-halt）语义不动；父会话撤单**不是**连坐入口（任务撤了，编组不动）。
 */

import { MAX_TASK_SUMMARY_LEN } from './types';

/**
 * 撤单的来源（**谁**要求这次收尾）。
 *
 * - `parent-session`   —— 父会话经 `stratix_task_cancel` 显式撤单（**本单新增的口径**：
 *   任务落 cancelled，编组不连坐）；
 * - `service-shutdown` —— 服务关停的受控收尾（既有口径：落 failed）；
 * - `timeout-reap`     —— 墙钟到点的收尸（既有口径：落 failed）；
 * - `other`            —— 其它来源（既有口径：落 failed）。
 *
 * why 要单列来源：同一个「进程被杀」的现象，**归因不同则下游分流不同** ——
 *   父会话撤单是「这单不要了」（编组不必陪葬），服务关停 / 超时是「这单没跑完」
 *   （归因在运行条件，不是父会话的判断）。若只看「进程死了」就统一落 failed，
 *   父会话撤单必然被误判成 worker 失败 ⇒ 连坐（实证事故的根因）。
 */
export type TaskCancelOrigin =
  | 'parent-session'
  | 'service-shutdown'
  | 'timeout-reap'
  | 'other';

/**
 * 撤单收尾的目标相位（**既有**任务相位词表里的字，不新增第七态）。
 *
 * - `cancelled` —— 任务被撤（父会话撤单 / 排队取消）；
 * - `failed`    —— 任务没收尾（服务关停 / 超时收尸 / 其它来源）。
 */
export type TaskCancelSettlement = 'cancelled' | 'failed';

/**
 * 撤单来源 → 收尾相位（**判据单源**）。
 *
 * 口径：**只有父会话显式撤单落 cancelled**；其余来源一律 `failed`（既有口径逐字不变）。
 *
 * why 父会话撤单落 cancelled：撤单是「这单不要了」，不是「这单做砸了」——
 *   落 failed 会被编组机读成 worker 失败 ⇒ 连坐中止（实证 2026-12-24 13:17）。
 *   落 cancelled 则是既有终态里的「被撤」义 ⇒ 编组不连坐、可原地重派
 *   （编组相位不动 ⇒ 挂载闸不挡 ⇒ 同一条编组任务能再挂一条新任务）。
 *
 * why 其余来源仍落 failed：服务关停 / 超时收尸不是父会话的判断，是运行条件耗尽 ——
 *   它们的既有口径（failed ⇒ 可能连坐）逐字不动，免得把「运行条件问题」也洗成「撤单」。
 */
export function taskCancelSettlementOf(origin: TaskCancelOrigin): TaskCancelSettlement {
  return origin === 'parent-session' ? 'cancelled' : 'failed';
}

/** 这是不是父会话显式撤单（判据单源；与 {@link taskCancelSettlementOf} 同一条口径）。 */
export function isParentSessionCancel(origin: TaskCancelOrigin): boolean {
  return origin === 'parent-session';
}

/**
 * 父会话撤单的**标记**（人话；审计面一眼看出「这单是被撤的，不是跑砸的」）。
 *
 * why 前缀是契约的一半：`taskFailureCode` 靠 output 首句前缀反推分类码 ——
 *   撤单任务的相位是 cancelled ⇒ 分类码恒为 `cancelled`（与前缀无关），但前缀仍要
 *   人能读：审计面 / 任务状态回执都只看这一行。
 */
export const PARENT_CANCEL_TASK_OUTPUT_PREFIX = '父会话撤单';

/**
 * 父会话撤单的**原因前缀**（**判据**：停止原因带这个前缀 ⇒ 这次收尾是父会话撤单）。
 *
 * why 用前缀而不是「多传一个参数」：停止面（`stratix_task_cancel` → app 层 `stopTask`）
 *   的端口签名是既有契约（`src/stratix-gateway/mcp/types.ts` 的 `host.stopTask`），
 *   改签名会波及每一处注入点（组合根 / 残留收尾 / 单测替身）。
 *   而「前缀即判据」在本仓是**既有**纪律（失败分类码就是这么判的：`taskFailureCode`
 *   靠首句前缀反推）⇒ 撤单来源用同一款前缀表达，判据仍只有一份（本文件）。
 *
 * 口径：调用方（网关工具层）给**父会话撤单**的停止原因加这个前缀；
 *   服务关停 / 超时收尸 / 其它来源的原因**不带** ⇒ 落 failed（既有口径逐字不变）。
 */
export const PARENT_CANCEL_REASON_PREFIX = `${PARENT_CANCEL_TASK_OUTPUT_PREFIX}：`;

/** 这条停止原因是不是父会话撤单（判据单源）。 */
export function isParentSessionCancelReason(reason: string): boolean {
  return reason.trim().startsWith(PARENT_CANCEL_REASON_PREFIX);
}

/**
 * 停止原因 → 撤单来源（**判据单源**：宿主只喂「原因」这一样事实）。
 *
 * 口径：带 `${PARENT_CANCEL_REASON_PREFIX}` 前缀 ⇒ `parent-session`；其余 ⇒ `other`。
 *
 * why 缺来源时只能落 `other`（⇒ failed）：判不出「谁要求收尾」时**不许**洗成撤单 ——
 *   宁可多一次连坐（既有口径），不可把「运行条件问题」误判成「父会话不要了」。
 */
export function cancelOriginOfReason(reason: string): TaskCancelOrigin {
  return isParentSessionCancelReason(reason) ? 'parent-session' : 'other';
}

/**
 * 父会话撤单的任务 output（落 cancelled 终态的 output 字段；审计可见）。
 *
 * 口径：前缀 + 原因；**缺原因不拒绝**（撤单是父会话的明确意图，不能因为少写一句
 *   说明就撤不掉）⇒ 落「未提供原因」默认标注（与取消审计链的缺省原因口径同款）。
 *
 * why 幂等：原因里已经带撤单前缀时**不再套一层**（否则「父会话撤单：父会话撤单：…」）。
 *
 * why 要截断：output 随任务进世界态全量广播 + 落库 ⇒ 无界文本能把一次广播撑爆
 *   （perf 硬约束）；上限取任务摘要上限（`MAX_TASK_SUMMARY_LEN`）。
 */
export function parentCancelTaskOutput(reason: string): string {
  const trimmed = reason.trim();
  const text = trimmed.length === 0
    ? `${PARENT_CANCEL_TASK_OUTPUT_PREFIX}（未提供原因）`
    : trimmed.startsWith(PARENT_CANCEL_REASON_PREFIX)
      ? trimmed
      : `${PARENT_CANCEL_TASK_OUTPUT_PREFIX}：${trimmed}`;
  return text.length <= MAX_TASK_SUMMARY_LEN ? text : `${text.slice(0, MAX_TASK_SUMMARY_LEN)}…`;
}
