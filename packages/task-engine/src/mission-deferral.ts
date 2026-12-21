/**
 * 文件职责：编组任务对**运营死因**（operational failure）的改道判据 + 留痕文案
 *   （@since mission_1797729295653_32 · task_1797729310912_44）。
 *
 * 背景（真机四类事故，归因都在**环境 / 预算 / 时序 / 上游容量**，不在「这单做砸了」）：
 *   - `spawn_failed` —— 车道拉起失败（minimax ABI 未解禁，native-preflight 在拉起前拦下；
 *     实证 mission_1797729184028_24）：worker 一步没跑，交付压根不存在；
 *   - `output_budget_exceeded` —— 输出预算耗尽（误配预算 60；实证 mission_1797679097860_13）；
 *   - `timeout` —— 墙钟截断（3600s 到点；实证 mission_1797712759344_10）；
 *   - `rate_limited` —— 上游限流（CC 计划级 429；2026-12-21 夜实证 74 条失败任务涉 50 条编组，
 *     留存的世界快照里 7 条涉限流编组全是 `cancelled` 连坐墓碑）—— 归因在**上游容量**，
 *     等额度恢复就能重派，不是工作质量。
 *   既有口径里「任务 failed ⇒ 编组任务连坐 cancelled」⇒ 这四类纯运营原因会把整条编组烧成墓碑。
 *
 * 口径（判据只有一份，就在本文件）：
 *   ① **运营死因名单**（`OPERATIONAL_FAILURE_CODES`）：上面四类；
 *   ② **改道条件**：失败分类码 ∈ 名单 **且** 该编组下**无其他在办挂载任务**
 *      （在办 = `running` / `awaiting_approval`，见 `DEFERRAL_BLOCKING_TASK_STATUSES`）
 *      ⇒ 编组相位回 `pending`（保留 brief / units / labels，可再次 `stratix_mission_confirm` 重派）；
 *   ③ 编组下还有在办挂载任务 ⇒ **相位不动**（那批活儿还得干完，只是这一单死因不连坐）。
 *
 * why 名单里**没有** `idle_timeout`：它早已有专属改道语义 —— 通道病自动改道
 *   （落 `awaiting_review` + 记一次改道计数 + 达上限转人工，见 `mission-machine.ts` 的
 *   `IDLE_TIMEOUT_FAILURE_CODE` 与 docs/MISSION-GOVERNANCE.md「通道病自动改道」小节）。
 *   它本来就不连坐 cancelled；把它挪进本名单会**丢掉「连死三次转人工」那道守门** ——
 *   拿新语义盖掉旧治理，比少一条白名单成员更糟。
 *
 * why 相位回 `pending` 而不是新造一个 `deferred` 相位：相位词表是既有契约
 *   （`MISSION_PHASES`），`pending` 已有确切含义（待确认，可再次 confirm）；
 *   改道后编组保留 brief / units / labels —— 同一份需求、同一批人，重新确认即可重派。
 *
 * why 单独成文件而不是塞进 `mission-machine.ts`：本文件是**判据 + 文案**（纯函数），
 *   相位机那份是**相位迁移**；判据被 core 的编组写入面与 app 侧编排点共用一份。
 */

import { SPAWN_FAILED_FAILURE_CODE, WALL_CLOCK_TIMEOUT_FAILURE_CODE } from './result';
import type { MissionView } from './types';

/**
 * 墙钟截断的失败分类码（人话前缀「执行超时：」，见 `task-failure-text.ts` 的 `TASK_ERROR_LABELS`）。
 *
 * why 就地写死而不从 `result.ts` 引：`result.ts` 的前缀表只给字面量，没有导出常量；
 *   判据（前缀 ⇒ 码）仍只有 `taskFailureCode` 一份，本常量不重复判前缀。
 */
export const TIMEOUT_FAILURE_CODE = 'timeout' as const;

/**
 * 输出预算耗尽的失败分类码（人话前缀「输出预算耗尽：」）。
 *
 * why 同上：前缀判据仍只有 `taskFailureCode` 一份。
 */
export const OUTPUT_BUDGET_EXCEEDED_FAILURE_CODE = 'output_budget_exceeded' as const;

/**
 * 上游限流的失败分类码（人话前缀「CLI 触发上游限流：」）。
 *
 * why 同上：前缀判据仍只有 `taskFailureCode` 一份。
 */
export const RATE_LIMITED_FAILURE_CODE = 'rate_limited' as const;

/**
 * **运营死因**分类码名单 —— 归因在车道 / 预算 / 时序 / 上游容量，不在「这单做砸了」。
 *
 * 五个成员逐个列明依据：
 * - `spawn_failed` —— CLI **压根没起来**（binary 缺失 / 无权限 / 车道环境起不来 /
 *   native-preflight 在拉起前拦下）⇒ worker 一步没跑 ⇒ 没有交付物可复核，
 *   更谈不上「这单做砸了」（真机实证 mission_1797729184028_24）。
 * - `output_budget_exceeded` —— 输出预算耗尽（误配预算 60；真机实证 mission_1797679097860_13）
 *   ⇒ 死因是**预算配错**，不是工作质量。
 * - `timeout` —— 墙钟截断（3600s 到点；真机实证 mission_1797712759344_10）
 *   ⇒ 死因是**时序预算**，不是工作质量。task_1797796927240_3 起该码收窄为
 *   「CLI 上游调用超时」的落点；合同墙钟到点改落 `wall_clock_timeout`（下一成员）。
 * - `wall_clock_timeout` —— 合同墙钟到点（task_1797796927240_3 细分后新落码）：
 *   死因同样是**时序预算**（配置给多少就活多久），不是工作质量 ⇒ 同样不连坐。
 *   ⚠ 漏名单的后果：改道判据回 `not-operational` ⇒ 墙钟到点会重新连坐 cancelled
 *   （回归 task_1797729310912_44 之前的墓碑事故）—— 名单与新码必须同单交付。
 * - `rate_limited` —— 上游限流（**第四类**，@since task_1797879747092_6 ·
 *   task_1797882798390_22 收编进本名单）：死因是**上游容量**（CC 计划级 429，计划用量上限），
 *   不是工作质量 ⇒ 同样不连坐（回 `pending` 可重派，不自动换车道）。
 *   依据（真机取证，2026-12-21 夜）：**74 条** `rate_limited` 失败任务（`artifacts` 全空 ⇒
 *   没有交付物可复核）涉 **50 条**编组；留存的世界快照里 **7 条**涉限流编组**全部**是
 *   `cancelled` 墓碑（连坐原因清一色「分类码=rate_limited」）；**同一条编组**上
 *   `wall_clock_timeout` 已经能回 `pending`、紧接着的 `rate_limited` 却连坐烧掉 ——
 *   同一条编组两类死因待遇相反，就是本名单要治的口子。
 *   ⚠ 漏名单的后果同上：改道判据回 `not-operational` ⇒ 限流会重新连坐 cancelled（墓碑复发）。
 *
 * why 这五类进名单、其余不进：其余分类码（交付验收失败 / 越界 / 零改动 …）
 *   说的是「这一单没做成」，连坐中止是既有语义（`abort`），一个字不改。
 *
 * why 名单只有这一份（@since task_1797882798390_22）：第四类原先只落在 `src/` 侧的扩展名单
 *   （包内名单 + `rate_limited`，见 `src/core/mission/failed-delivery-disposition.ts`），
 *   于是「什么算运营死因」出现**两个出处** —— 包内判据认不了第四类，src 侧先请包内判、
 *   `not-operational` 时再补判（能跑，但两处各写一份必然漂）。本单把它收编回本名单 ⇒
 *   **包内判据即完整判据**，src 侧那份退役为别名 / 转发（消费面 import 名一个字不改）。
 */
export const OPERATIONAL_FAILURE_CODES: ReadonlySet<string> = new Set([
  SPAWN_FAILED_FAILURE_CODE,
  TIMEOUT_FAILURE_CODE,
  OUTPUT_BUDGET_EXCEEDED_FAILURE_CODE,
  // 合同墙钟到点（task_1797796927240_3）：与 timeout 同为时序预算死因，见上面成员注。
  WALL_CLOCK_TIMEOUT_FAILURE_CODE,
  // 第四类：上游限流（task_1797879747092_6 · task_1797882798390_22 收编进包内名单 —— 单一出处）。
  RATE_LIMITED_FAILURE_CODE,
]);

/** 失败分类码 ∈ 运营死因名单？ */
export function isOperationalFailureCode(code: string | null): boolean {
  return code !== null && OPERATIONAL_FAILURE_CODES.has(code);
}

/**
 * **会挡住「改道回 pending」的挂载任务相位**（挂载任务 = 带 `missionId` 的角色任务）。
 *
 * why 是这两个：编组下还有在跑的活儿 ⇒ 那批活儿的产出还要落到这条编组上 ⇒
 *   把编组退回 `pending` 会让在跑的兄弟任务失去归属（`pending` 相位不可挂新任务，
 *   见 `missionBlocksTaskMount`）。等在跑的活儿都收尾了，再由下一次失败触发改道。
 *
 * why `awaiting_approval` 也算「在办」：任务在等人批，还没收尾（与编组侧的
 *   `awaiting_review` 同一族语义 —— **还没结束，还在等一个人**）。
 */
export const DEFERRAL_BLOCKING_TASK_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'awaiting_approval',
]);

/**
 * 改道裁决的三种结局。
 *
 * - `deferred` —— 编组相位回 `pending`（可再次 confirm 重派）。
 * - `kept-running` —— 编组下还有在办挂载任务 ⇒ 相位不动（不连坐、不改道）。
 * - `not-operational` —— 失败分类码不在运营死因名单里 ⇒ 走既有处置（一个字不改）。
 */
export type MissionDeferralOutcome = 'deferred' | 'kept-running' | 'not-operational';

/**
 * 改道**写面**的回执结局（在裁决结局之上多一档「被拒」）。
 *
 * `rejected` = 编组不存在 / 当前相位不是 `running` / 写面没接上 ⇒ 相位一个字没动。
 */
export type MissionDeferralResultOutcome = MissionDeferralOutcome | 'rejected';

/**
 * 改道写面的回执（core 的编组写入面 → app 侧编排点）。
 *
 * why 带 `mission`：改道成功时回**改道后的**编组视图（相位已是 `pending`），
 *   编排点据此发通知 / 留痕，不必回读。
 */
export interface MissionDeferralResult {
  readonly outcome: MissionDeferralResultOutcome;
  readonly mission: MissionView | null;
}

/** 改道裁决的入参：失败分类码 + **同编组下其他**挂载任务的相位。 */
export interface MissionDeferralDecisionInput {
  /** 失败分类码（`taskFailureCode(...)` 的结果）。 */
  readonly failureCode: string | null;
  /** 同编组下**其他**挂载任务的相位（触发失败的那条不算）。 */
  readonly otherMountedTaskStatuses: readonly string[];
}

/**
 * 运营死因改道的**裁决**（纯函数，判据只有这一份）。
 *
 * @param input 失败分类码 + 同编组下其他挂载任务的相位。
 * @returns 见 {@link MissionDeferralOutcome}。
 */
export function missionDeferralDecision(
  input: MissionDeferralDecisionInput,
): MissionDeferralOutcome {
  if (!isOperationalFailureCode(input.failureCode)) return 'not-operational';
  const blocking = input.otherMountedTaskStatuses.filter((status) =>
    DEFERRAL_BLOCKING_TASK_STATUSES.has(status));
  return blocking.length > 0 ? 'kept-running' : 'deferred';
}

/**
 * 改道审计的**事件名**（机器可辨；落在编组任务的检查点正文里）。
 *
 * why 用这个词：`deferred`（延后）说的是「这一单没做成，但这条编组不该因此结束」——
 *   与既有 `cancelled`（中止，留墓碑）、`awaiting_review`（待复核）都不撞词。
 *   词表见 docs/UBIQUITOUS-LANGUAGE.md §2（编组域）与 docs/MCP-SPEC.md。
 */
export const MISSION_DEFERRED_AUDIT_EVENT = 'mission_deferred' as const;

/** 改道留痕文案的入参。 */
export interface MissionDeferNoteInput {
  /** 失败分类码（`taskFailureCode(...)` 的结果）。 */
  readonly code: string;
  /** 触发改道的挂载任务 id。 */
  readonly taskId: string;
  /** 编组任务 id。 */
  readonly missionId: string;
}

/**
 * 改道留痕正文（编组任务检查点）。
 *
 * why 形如「取消（cancelled）：来源=…；操作者=driver」（既有取消审计链口径）：
 *   相位 + 事件名 + 死因 + 任务 + 操作者，一行说清「谁、因为什么、被改成什么」。
 */
export function missionDeferNote(input: MissionDeferNoteInput): string {
  return `延后（pending）：事件=${MISSION_DEFERRED_AUDIT_EVENT}；死因=${input.code}（运营死因）；`
    + `任务=${input.taskId}；编组=${input.missionId}；操作者=driver`;
}

/**
 * **未改道**的留痕正文（编组下还有在办挂载任务 ⇒ 相位不动）。
 *
 * why 也要留痕：这一拍编组任务**什么相位变化都没有** —— 不留痕的话，
 *   板上看不出「这里本该改道却没改道」（与既有 hold 档同纪律：绝不静默）。
 */
export function missionKeptRunningNote(
  input: MissionDeferNoteInput & { readonly blockingTaskIds: readonly string[] },
): string {
  const blocking = input.blockingTaskIds.length > 0
    ? input.blockingTaskIds.join('、')
    : '未指明';
  return `未改道（留原相位）：死因=${input.code}（运营死因）；任务=${input.taskId}；`
    + `编组=${input.missionId}；原因=编组下还有在办挂载任务（${blocking}）；操作者=driver`;
}
