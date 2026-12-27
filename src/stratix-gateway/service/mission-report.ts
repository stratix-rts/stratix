/**
 * 文件职责：任务终态 → 编组任务（mission）的**回报落点** —— 含「编组任务已消失」的兜底。
 * 输入：一条任务终态记录（任务 id / 终态 / missionId）+ core store + mission 写入面 + 日志口。
 *      R2 起多两项可选输入：任务输出全文（解析需求门裁定用）+ 需求门账本。
 * 输出：回报结果（已落相位 / 编组任务不存在 / 被相位机拒 / 本单不带编组 / 需求门未过不关单）。
 * 禁止事项：
 *   1. 静默丢弃回报 —— 回报落空（编组已被撤掉 / 删除）必须**留痕**：warn 日志 + Notice，
 *      绝不"任务跑完了、编组那边一声不响"（评估报告 r4 P1：终态回报静默蒸发，日志零异常）；
 *   2. 自己判相位 —— 落不落相位由 core 的 mission 写入面裁决，这里只判**存在性**
 *      （查出来的，不是算出来的 —— 与 mission_cancel 的 unknown 拒绝同口径）；
 *   3. 编造编组任务 —— 编组不存在时**不重建**（重建会把"断链"伪装成"新任务"）；
 *   4. 直接改 store —— 状态写入一律走 core 写入面（铁律：裁决在 core）。
 *
 * ============ 为什么兜底放在 service 层（而不是 MCP 工具层）============
 * 终态回报**不是一次 MCP 调用** —— 它是执行环内部的事件（任务跑完 → 回报给编组）。
 * MCP 工具层看不到这个时刻；能看见的是 service 进程（它持有 core runtime 与执行环）。
 * 所以兜底落在这里：日志进网关日志，Notice 进世界态（HUD / world-sync 可见）。
 *
 * @since mission_1796617749310_16 R2 需求门接进任务收尾：挂了门的编组任务，角色任务 completed 时
 *   先解析需求守门角色写在交付里的裁定（decideRequirementGate）并记进账本 —— 门没过就写检查点、
 *   **不关单**（任务完成 ≠ 门通过）；门过了才往下走交给 core（@since task_1797009318241_10 起落
 *   awaiting_review 待复核，不是直接关单）。
 *
 * @since task_1797009318241_10：completed 回报**不再直接关单** —— 走 core 的 settleMission
 *   把编组任务推到 awaiting_review（待复核）；done 只认父会话复核后的显式关闭
 *   （stratix_mission_complete）。需求门分支不动（门没过不落任何相位，门过了走 settle）。
 *   failed → cancelled 的中止语义不动（mission_1796617843257_126 的域）；唯一新增例外是
 *   执行环已核对绿验尸与非空交付的崩溃类 failed，改落 awaiting_review 并标注，任务相位不变。
 *
 * @since task_1797084849002_14：failed 回报多一条**通道级瞬态**的例外 —— 失败原因里只剩 CC 的框架提示
 *   （`[claude-code:unrecognized_model] …`）⇒ 归因不足 ⇒ **不把编组任务打成 cancelled**（留在原相位），
 *   留痕（warn 日志 + Notice）后返回 `channel_transient`。有别的证据的失败仍照旧中止。
 *
 * @since task_1797096446632_29：failed 回报再多一条**基础设施相位**的例外 —— 失败分类码
 *   `workspace_unavailable`（工作区创建失败：分支被占用 / 基点不可达 / 目录不可写）⇒
 *   **不把编组任务打成 cancelled**（留在原相位，可重派），写**检查点** + Notice 后返回
 *   `infrastructure_failure`。判据只有一份（@stratix-rts/task-engine 的
 *   `missionDispositionForTaskFailure`），有别的分类码的失败仍照旧中止。
 *   零改动交付复用同一 hold 返回形状：任务落 `failed/zero_change`，编组保持原相位，检查点写明补救。
 *
 * @since task_1797464840163_27：failed 回报再多一条**通道病自动改道**的例外 —— 失败分类码
 *   `idle_timeout`（执行体判死零产出：空闲看门狗到点）⇒ 那是**通道**死了，不是这单做砸了 ⇒
 *   **不把编组任务整单打成 cancelled**：编组落 awaiting_review 并记一次自动改道
 *   （`automaticReassignCount` +1，上限 3，达限转人工）。记账 / 计数 / 检查点 / Notice 都在
 *   core（`settleMissionForChannelFailure`），本文件只判「要不要走这条路」（判据只有一份，
 *   `missionDispositionForTaskFailure` ⇒ `reassign`）并留日志；编组不可改道（已终态 /
 *   已达限待人工）时返回 `rejected`（与既有 rejected 同口径：core 已发过 Notice，这里只补日志）。
 *   内容类失败码（timeout / 其余词表）的中止语义**逐字不变**。
 *   ⚠️ 后续修订（task_1797879747092_6）：**`rate_limited` 不再是「内容类」** —— 它是**第四类
 *   运营死因**（上游限流）⇒ 归因在**上游容量**，不在「这单做砸了」⇒ 编组**不连坐 cancelled**，
 *   回 `pending` 可重派（判据：`src/core/mission/failed-delivery-disposition.ts` 的
 *   `OPERATIONAL_FAILURE_CODES_EXTENDED` —— 名单只有一份）。
 *
 * @since task_1797691693486_44：hold 档多一档 **spawn_failed（车道拉起失败）** ——
 *   CLI 压根没起来 ⇒ worker 一步没跑 ⇒ 编组任务**不连带中止**（留在原相位，
 *   可对同一编组任务重派）；判据仍是唯一那份（missionDispositionForTaskFailure），
 *   留痕文案共用 @stratix-rts/task-engine 的 missionHoldNote。
 *
 * @since v3.8（task_143）。
 */

import {
  CLI_CRASH_BUT_GATES_GREEN,
  missionCancelAuditNote,
  missionDispositionForTaskFailure,
  missionHoldNote,
  taskFailureCode,
  type CliCrashButGatesGreen,
  type MissionTaskFailureDisposition,
  type MissionView,
} from '@stratix-rts/task-engine';

import {
  decideRequirementGate,
  type RequirementGateKind,
  type RequirementGateLedger,
  type RequirementGateStatus,
} from '../../app/services/requirement-gate';
import {
  failedDeliveryFactsFromFailureOutput,
  isOperationalFailureCodeExtended,
  missionDispositionForFailedTask,
  RATE_LIMITED_FAILURE_CODE,
  type FailedDeliveryFacts,
  type MissionManager,
} from '../../core/mission';
import type { CoreStore } from '../../core/store';
import { NOTICE_TTL_MS, type MissionPhase } from '../../core/types';

import { classifyCcChannelFailure } from './cc-channel';

/** 任务终态记录的最小形状（只取回报需要的三项）。 */
export interface MissionReportInput {
  /** 任务 id（留痕时用得上：调用方据此回查是哪一单的回报落空了）。 */
  readonly taskId: string;
  /** 任务终态（completed / failed / …）。 */
  readonly status: string;
  /** 关联的编组任务 id；null / undefined = 本单不带编组（无需回报）。 */
  readonly missionId?: string | null;
  /**
   * 任务终态时的输出全文（可选，mission_1796617749310_16 R2）—— 解析需求门裁定用。
   * 缺省按空文本裁决（没有裁定块 = malformed，解析不了不算通过）。
   */
  readonly output?: string;
  /**
   * 崩溃改判的**受信标注**（@since task_1797268131392_88）。
   *
   * what：`cli_crash_but_gates_green` —— 执行环已核对「CLI/transport 崩溃类失败 + 验尸真门禁绿
   *   + 交付非空」，本次 failed 不由系统替父会话拍板中止编组。
   * why 收成受信类型（不是任意 string）：外部文本不能伪造这个键 ——
   *   只有执行环内部算出来的才能带上；缺省 = 没有标注 = 走既有连坐语义。
   */
  readonly failureReviewReason?: CliCrashButGatesGreen;
  /**
   * **交付事实**（@since task_1797854573942_16）—— 这次失败留下了什么交付物。
   *
   * what：零交付（`none`）/ 快照已成形（`formed`）/ 判不了（`unknown`）+ 指名哪笔 head 提交。
   * why 需要它：既有判据**只看失败分类码**（答「谁的责任」），看不见交付状态（答「留下了什么」）
   *   —— 零交付的失败连坐烧掉整个编组是误伤（真机 R1：dsh 车道凭据缺失 ⇒ nonzero_exit 零快照
   *   ⇒ 编组被 cancelled），快照成形的失败被连坐烧掉则让交付白留（真机 m35）。
   * 缺省 = 没有事实 ⇒ 落回既有口径（一个字不变）。
   */
  readonly failedDelivery?: FailedDeliveryFacts;
}

/**
 * 回报结果（五态，穷举 —— 调用方能据此区分"收好了"与"没送出去"）。
 * 第五态 gate_held（mission_1796617749310_16 R2）：编组任务挂着需求门、这次 completed 回报的裁定没通过 ——
 * 已写检查点、**没有关单**，编组任务留在原相位等回答 / 返修后重新交裁定。
 * `status` 是门的状态（awaiting_answers / rejected / malformed），`questions` / `gaps` 是裁决记下的那一份。
 *
 * @since task_1797009318241_10：`settled` 这一态的 phase 在 completed 回报下是
 *   **awaiting_review**（待复核），不再是 done —— 任务完成 ≠ 关单。
 */
export type MissionReportOutcome =
  /** 本单不带编组任务：无事可做（不是异常）。 */
  | { readonly kind: 'no_mission' }
  /** 编组任务已落相位（completed → awaiting_review；failed → cancelled）。 */
  | { readonly kind: 'settled'; readonly missionId: string; readonly phase: MissionPhase }
  /** 编组任务已不存在（被撤掉 / 删除）—— 回报**无处可落**，已留痕。 */
  | {
      readonly kind: 'unknown_mission';
      readonly missionId: string;
      readonly taskId: string;
      readonly status: string;
    }
  /** 编组任务在，但这次回报不合法（相位不对，例如已经收尾）—— 也留痕，绝不静默。 */
  | {
      readonly kind: 'rejected';
      readonly missionId: string;
      readonly taskId: string;
      readonly status: string;
    }
  /** 需求门未过：已写检查点、没有关单（见上）。 */
  | {
      readonly kind: 'gate_held';
      readonly missionId: string;
      readonly taskId: string;
      readonly gate: RequirementGateKind;
      readonly status: RequirementGateStatus;
      readonly questions: readonly string[];
      readonly gaps: readonly string[];
    }
  /**
   * **通道级瞬态**（@since task_1797084849002_14）：任务 failed，但失败原因里只剩 CC 的框架提示
   * （`unrecognized_model`）⇒ 归因不足 ⇒ **不把编组任务打成 cancelled**（留在原相位，可重派）。
   * 已留痕（warn 日志 + Notice）—— 绝不静默。
   */
  | {
      readonly kind: 'channel_transient';
      readonly missionId: string;
      readonly taskId: string;
      readonly code: string;
    }
  /**
   * **基础设施相位失败**（@since task_1797096446632_29）：任务 failed，但失败发生在**干活之前**
   * （工作区 / git worktree 建不出来 ⇒ 失败分类码 `workspace_unavailable`；
   *   @since task_1797691693486_44 多一档：CLI 压根没起来 ⇒ `spawn_failed`）
   * ⇒ **不把编组任务打成 cancelled**（留在原相位，可重派）。
   * 已留痕：**检查点**（写在编组任务上）+ Notice + warn 日志 —— 绝不静默。
   */
  | {
      readonly kind: 'infrastructure_failure';
      readonly missionId: string;
      readonly taskId: string;
      readonly code: string;
    }
  /**
   * **改道回待确认**（@since task_1797854573942_16）：任务 failed 且**这次失败没留下任何交付物**
   *   （零交付）⇒ 编组任务**不连坐 `cancelled`**，相位回 `pending`（待确认，可再次确认重派）。
   *   运营死因改道（既有口径）走同一档。
   *
   * `phase` 如实报落点：`pending`（已改道）/ `running`（还有在办的兄弟任务 ⇒ 相位不动，不连坐）。
   */
  | {
      readonly kind: 'deferred';
      readonly missionId: string;
      readonly taskId: string;
      readonly phase: MissionPhase;
      readonly code: string;
    }
  /**
   * **收割收尾**（@since task_1797829722931_18）：任务 failed，但交付已并回基线血统
   *   ⇒ 编组任务按收割直接关单（pending → done，跳过 awaiting_review）——
   *   **已并回血统的交付事实强于归因不足的失败疑点**。收割判据与门序全在 core
   *   （harvestMission：结算门 / 挡门检查点 / 需求门 / 血统判据），没收成 ⇒ 逐字落回
   *   原有分档（channel_transient / cancelled 照旧），本 kind 只在关单落地时出现。
   */
  | {
      readonly kind: 'harvested';
      readonly missionId: string;
      readonly taskId: string;
      readonly phase: 'done';
    };

/** 兜底所需的端口。 */
export interface MissionReportDeps {
  /** 世界态持有者（真相源：查名册 + 落 Notice）。 */
  readonly store: CoreStore;
  /** core 编组任务写入面（收尾裁决在这里）。 */
  readonly mission: MissionManager;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /**
   * 需求门账本（可选，mission_1796617749310_16 R2）—— 给了才在 completed 回报时解析需求门裁定。
   * 缺省 = 不解析：任务 completed 照旧落待复核（awaiting_review），不关单。
   */
  readonly requirementGates?: RequirementGateLedger;
}

/** 兜底留痕用的来源标记（与 HUD 日志抽屉的"来源"列同一口径）。 */
export const MISSION_REPORT_SOURCE = 'service/mission-report';

/**
 * 回报落空（编组任务已不存在）的留痕 —— 日志 + Notice（绝不静默）。
 *
 * why 抽出来：`settleMissionFromTaskReport` 与 `holdMissionForInfrastructureFailure`
 *   两条路都要它（同一份留痕口径，不写两遍）。
 */
function reportUnknownMission(
  deps: MissionReportDeps,
  report: MissionReportInput,
  missionId: string,
  logger: (line: string) => void,
  now: () => number
): MissionReportOutcome {
  const text =
    `终态回报落空：编组任务「${missionId}」已不存在（任务 ${report.taskId} / ${report.status}）` +
    '—— 回报未送达（unknown_mission）';
  logger(`[Stratix][service] ${text}`);
  const at = now();
  deps.store.pushNotice({
    id: `notice_mission_report_${report.taskId}`,
    level: 'warn',
    text,
    createdAt: at,
    expiresAt: at + NOTICE_TTL_MS,
    source: MISSION_REPORT_SOURCE,
    missionId,
  });
  return {
    kind: 'unknown_mission',
    missionId,
    taskId: report.taskId,
    status: report.status,
  };
}

/**
 * **基础设施相位失败** ⇒ 编组任务**不中止**（@since task_1797096446632_29）。
 *
 * why 要这一条：工作区（git worktree）建不出来 —— 分支已被别的任务占用 / 基点不可达 /
 *   目录不可写 —— 失败发生在**干活之前**：worker 一步都没跑，那不是「这单做砸了」。
 *   连带 cancel 的代价是实打实的（真机事故 2026-12-12 22:5x）：同一编组下**已完成待复核**的
 *   任务被一并打死，父会话的复核面凭空塌一块。
 *
 * why 分类码由外面给：判据只有一份（@stratix-rts/task-engine 的 `taskFailureCode` 认失败输出的人话
 *   前缀 ⇒ `workspace_unavailable` / `spawn_failed`；`missionDispositionForTaskFailure` 认它 ⇒ hold）。
 *   本函数只负责**留痕**（检查点 + Notice + 日志）与「不动相位」。
 *
 * @since task_1797691693486_44：hold 档多一档 **spawn_failed（车道拉起失败）** ——
 *   CLI 压根没起来（binary 缺失 / 车道环境起不来 / native-preflight 拉起前拦下）⇒ worker 一步没跑
 *   ⇒ 归因是车道不是这单做砸了 ⇒ 编组任务留在原相位，**可对同一编组任务重派**。
 *   留痕文案也共用一份（@stratix-rts/task-engine 的 `missionHoldNote`）。
 *
 * why 写检查点：编组任务停在原相位不动 ⇒ 板上看不出「这里本该派活却没派成」。
 *   一条检查点把「基础设施相位失败，不连带 cancel」写进编组任务的履历（MCP 可查）。
 */
export function holdMissionForInfrastructureFailure(
  deps: MissionReportDeps,
  report: MissionReportInput
): MissionReportOutcome {
  const missionId = report.missionId ?? null;
  if (!missionId) return { kind: 'no_mission' };

  const logger = deps.logger ?? ((): void => {});
  const now = deps.now ?? Date.now;

  const known = (deps.store.getState().missions ?? []).some((mission) => mission.id === missionId);
  if (!known) return reportUnknownMission(deps, report, missionId, logger, now);

  const code =
    report.status === 'failed'
      ? taskFailureCode({ status: 'failed', output: report.output ?? '' }) ?? 'unknown'
      : 'unknown';
  // 留痕文案只有一份（@stratix-rts/task-engine 的 missionHoldNote）：三处消费面共用，
  //   免得同一个码三种说法。判据（哪些码算 hold）仍只有 missionDispositionForTaskFailure。
  const note = missionHoldNote({ code, taskId: report.taskId, missionId });
  // 检查点：编组任务的履历里留下这一行（写不写得上去由 core 的写入面裁决 —— 终态任务静默拒）。
  deps.mission.checkpointMission(missionId, note);
  logger(`[Stratix][service] ${note}`);
  const at = now();
  deps.store.pushNotice({
    id: `notice_mission_infrastructure_failure_${report.taskId}`,
    level: 'warn',
    text: note,
    createdAt: at,
    expiresAt: at + NOTICE_TTL_MS,
    source: MISSION_REPORT_SOURCE,
    missionId,
  });
  return {
    kind: 'infrastructure_failure',
    missionId,
    taskId: report.taskId,
    code,
  };
}

/**
 * 回报面**拿不到交付事实**时的兜底处置（@since task_1797879747092_6 补第四类）。
 *
 * what：老信封 / 直调回报面的调用方拿不到「这次失败留下了什么」⇒ 落回分类码维的既有四值
 *   （`missionDispositionForTaskFailure`）—— **包内三类一个字不改**（既有测试
 *   `mission-cancel-audit.test.ts` 钉着「`timeout` 无交付事实 ⇒ 连坐 cancelled」）。
 *
 * **第四类**（上游限流 `rate_limited`）在这里补判：包内那份判据认不了它
 *   （`packages/task-engine/**` 是本单红线，禁改）⇒ 归因在**上游容量**，不在「这单做砸了」
 *   ⇒ 回 `pending` 可重派，**不连坐 cancelled**。
 *
 * why 这条补判不是装饰（真机墓碑就是在这条路上诞生的）：没有托管工作区 ⇒ 没有交付事实
 *   ⇒ 落回 `abort` ⇒ 取消审计链「取消（cancelled）：来源=task-failed；…分类码=rate_limited」
 *   ⇒ 编组被烧成墓碑（2026-12-21 夜 CC 计划级 429：6 条编组任务全部如此）。
 *
 * why 只补新类、其余码逐字不变：本单只动新维度；包内三类在这条路上的既有口径是**既有契约**，
 *   改了就是越权改判（docs/MISSION-GOVERNANCE.md 相位判据总表「事实拿不到」那一行同步订正）。
 */
function reportFaceFallbackDisposition(
  failureCode: string | null,
  failureReviewReason: string | null,
): MissionTaskFailureDisposition | 'defer_pending' {
  const packaged = missionDispositionForTaskFailure(failureCode, failureReviewReason);
  if (packaged !== 'abort') return packaged;
  if (failureCode === RATE_LIMITED_FAILURE_CODE) return 'defer_pending';
  return packaged;
}

/**
 * 把一条任务终态回报给它的编组任务。
 *
 * @returns 回报结果（见 MissionReportOutcome）。
 */
export function settleMissionFromTaskReport(
  deps: MissionReportDeps,
  report: MissionReportInput
): MissionReportOutcome {
  const missionId = report.missionId ?? null;
  if (!missionId) return { kind: 'no_mission' };

  const logger = deps.logger ?? ((): void => {});
  const now = deps.now ?? Date.now;

  // 存在性是**查**出来的（不是判出来的）：不在名册里就是不存在。
  const known = (deps.store.getState().missions ?? []).some((mission) => mission.id === missionId);
  if (!known) {
    // 回报落空：编组任务已被撤掉 / 删除 —— 这条回报送不到任何地方。
    // 留两道痕：① 日志（网关日志里能 grep 到）；② Notice（世界态里可见，HUD / world-sync 都吃）。
    return reportUnknownMission(deps, report, missionId, logger, now);
  }

  // 判据只有一份（@since task_1797854573942_16）：**分类码维 + 交付状态维**合一的
  //   missionDispositionForFailedTask（core 侧 failed-delivery-disposition.ts）——
  //   交付状态维的输入 = 这次失败留下的交付事实（执行环收尾时算好的结算事实）。
  //
  //   **事实缺省（老信封 / 直接调回报面的调用方）⇒ 落回既有口径，一个字不变**：
  //   交付状态维是**追加**的一维（docs/MISSION-GOVERNANCE.md 的相位判据总表「事实拿不到」那一行：
  //   `zero_change` ⇒ hold，其余 ⇒ abort）—— 拿不到事实就没有第二维可判，
  //   此时走分类码维的既有四值（`missionDispositionForTaskFailure`），连坐语义逐字不变
  //   （既有的连坐审计链 / 收割档因此原样可达）。
  const failureCode = report.status === 'failed'
    ? taskFailureCode({ status: 'failed', output: report.output ?? '' })
    : null;
  // 交付事实（@since task_1798409510735_1）：回报自带的事实优先；**没有**时从失败原因里的
  //   交付事实信封解出来（失联判死那条路不经执行环的失败收尾 ⇒ 换乘表拿不到事实，
  //   判死前取到的工作区事实随失败原因一路带到这里 ⇒ 判据不再恒吃 `unknown`）。
  //   两处都没有 ⇒ 事实判不了 ⇒ 落回既有口径（一个字不变）。
  const deliveryFacts = report.failedDelivery
    ?? (report.status === 'failed' ? failedDeliveryFactsFromFailureOutput(report.output) : null);
  const disposition = report.status === 'failed'
    ? (deliveryFacts
        ? missionDispositionForFailedTask({
          failureCode,
          failureReviewReason: report.failureReviewReason ?? null,
          deliveryState: deliveryFacts.state,
          deliveryGateFailureCode: deliveryFacts.gateFailureCode ?? null,
          deliveryHasContent: deliveryFacts.hasContent ?? null,
          workspaceHasChanges: deliveryFacts.workspaceHasChanges ?? null,
        })
        : reportFaceFallbackDisposition(failureCode, report.failureReviewReason ?? null))
    : null;

  // —— 基础设施相位失败：**不把编组任务打成 cancelled**（@since task_1797096446632_29）——
  //   失败分类码 `workspace_unavailable`（工作区创建失败）/ `spawn_failed`（车道拉起失败，
  //   @since task_1797691693486_44）⇒ 失败发生在干活之前，
  //   归因不是 worker ⇒ 编组任务留在原相位（可重派），检查点 + Notice 留痕。
  //   判据只有一份（missionDispositionForFailedTask），其余分类码照旧中止。
  //
  // —— 崩溃改判（@since task_1797268131392_88）——
  //   受信标注 `cli_crash_but_gates_green` 在位（执行环已核对：CLI/transport 崩溃类失败 +
  //   验尸真门禁绿 + 交付非空）⇒ 任务**仍** failed，但编组**不**按连坐语义打成 cancelled，
  //   改落既有 awaiting_review 相位等父会话复核（检查点写明改判原因）。
  //   真门禁红与其余失败路径逐字不变（仍走下面的 cancelMission 连坐）。
  if (report.status === 'failed') {
    // —— 零交付 / 运营死因 ⇒ 相位回 `pending`（可再次确认重派），**不连坐 cancelled** ——
    //   零交付（@since task_1797854573942_16）：这次失败没留下任何交付物 ⇒ 没有可复核的东西 ⇒
    //   连坐烧掉整个编组是误伤（真机 R1：dsh 车道凭据缺失 ⇒ nonzero_exit 零快照 ⇒ 编组被 cancelled）。
    //   运营死因（既有口径）：app 侧 task-service 那一拍已经改道 ⇒ 这里同一把尺（口径对齐）。
    if (disposition === 'defer_pending') {
      // 名单取 src 侧扩展份（含第四类上游限流 rate_limited）—— 判据单源。
      const operational = isOperationalFailureCodeExtended(failureCode);
      const deferOutcome = operational
        ? deps.mission.deferMission(missionId, report.taskId, { failureCode })
        : deps.mission.deferMissionForEmptyDelivery(missionId, report.taskId, { failureCode });
      if (deferOutcome.outcome === 'deferred' || deferOutcome.outcome === 'kept-running') {
        logger(
          `[Stratix][service] ${operational ? '运营死因' : '零交付'}改道：编组任务「${missionId}」` +
            `落 ${deferOutcome.mission?.phase ?? 'pending'}（任务 ${report.taskId}：${failureCode ?? 'unknown'}）`
        );
        return {
          kind: 'deferred',
          missionId,
          taskId: report.taskId,
          phase: deferOutcome.mission?.phase ?? 'pending',
          code: failureCode ?? 'unknown',
        };
      }
      // 改道没落地（编组不在 running / 相位机拒）⇒ 退回 hold 档留痕（绝不连坐）。
      logger(
        `[Stratix][service] ${operational ? '运营死因' : '零交付'}改道未落地（${deferOutcome.outcome}）：` +
          `编组任务「${missionId}」相位未变（不连坐）`
      );
      return holdMissionForInfrastructureFailure(deps, report);
    }
    // —— 快照已成形 ⇒ 落待复核（awaiting_review），**不连坐 cancelled** ——
    //   这次失败留下了交付快照 ⇒ 父会话要复核的是**那份交付**（并回 / 废弃），不是把编组烧掉。
    //   崩溃改判档（`cli_crash_but_gates_green`）走既有分支（留痕文案与落点逐字不变）。
    if (disposition === 'awaiting_review'
      && report.failureReviewReason !== 'cli_crash_but_gates_green') {
      const settled = deps.mission.settleMissionForDeliveryReview(missionId, report.taskId, {
        failureCode,
        headCommit: report.failedDelivery?.headCommit ?? null,
      });
      if (settled) {
        logger(
          `[Stratix][service] 交付快照已成形：编组任务「${missionId}」落 ${settled.phase}` +
            `（任务 ${report.taskId}：${failureCode ?? 'unknown'}；待复核，不连坐 cancelled）`
        );
        return { kind: 'settled', missionId, phase: settled.phase };
      }
      logger(
        `[Stratix][service] 快照待复核未落地：编组任务「${missionId}」当前相位不接受（任务 ${report.taskId}）`
      );
      return { kind: 'rejected', missionId, taskId: report.taskId, status: report.status };
    }
    if (disposition === 'hold') {
      return holdMissionForInfrastructureFailure(deps, report);
    }
    if (disposition === 'awaiting_review') {
      const settled = deps.mission.settleMission(missionId);
      if (!settled) {
        logger(
          `[Stratix][service] 终态回报未落地：编组任务「${missionId}」当前相位不接受 failed 回报` +
            `（任务 ${report.taskId}）`
        );
        return { kind: 'rejected', missionId, taskId: report.taskId, status: report.status };
      }
      deps.mission.checkpointMission(
        missionId,
        `任务 ${report.taskId}：${CLI_CRASH_BUT_GATES_GREEN}；CLI 崩溃但验尸门禁全绿且交付非空，` +
          '任务保持 failed，编组待父会话复核',
      );
      return { kind: 'settled', missionId, phase: settled.phase };
    }
  }

  // —— 通道病自动改道：**不把编组任务整单打成 cancelled**（@since task_1797464840163_27）——
  //   失败分类码 idle_timeout（执行体判死零产出）⇒ 编组落 awaiting_review 记一次自动改道
  //   （计数 +1；上限 3，达限转人工 manualReviewReason，不是 cancelled）。放在通道级瞬态之后、
  //   最终 settle/cancel 之前：保持「特例在前，兜底在后」的顺序 —— 两者判据天然互斥
  //   （空闲超时的人话前缀不是 CC 框架提示，归不了 channel_transient）。
  //   why 不再发 Notice：settle 成功路径 core 已发通道改道 Notice，这里再发就是双条；
  //   rejected 路径（编组不可改道）若因已达限，core 刚发过转人工 Notice，同样不重复。
  if (report.status === 'failed' && disposition === 'reassign') {
    const reassigned = deps.mission.settleMissionForChannelFailure(missionId, report.taskId);
    if (!reassigned) {
      logger(
        `[Stratix][service] 通道病改道未落地：编组任务「${missionId}」当前不可改道` +
          `（已终态或已达自动改道上限待人工）（任务 ${report.taskId}）`
      );
      return { kind: 'rejected', missionId, taskId: report.taskId, status: report.status };
    }
    logger(
      `[Stratix][service] 通道病自动改道：编组任务「${missionId}」落 ${reassigned.phase}` +
        `（任务 ${report.taskId}：空闲超时；第 ${reassigned.automaticReassignCount ?? 0}/${reassigned.automaticReassignLimit ?? 0} 次自动改道）`
    );
    return { kind: 'settled', missionId, phase: reassigned.phase };
  }

  // —— 收割收尾（@since task_1797829722931_18）：failed 回报的收割档 ——
  //   位置钉死在 reassign 块**之后**、channel_transient **之前**：交付已并回基线血统的
  //   交付事实强于归因不足的疑点（channel_transient 只覆盖「失败原因里只剩框架提示」
  //   的归因不足 —— 若交付已并回，疑点不挡关单）。判据与门序全在 core 的 harvestMission
  //   （结算门 / 挡门检查点（豁免触发任务自身的失败检查点）/ 需求门 / 血统判据），
  //   没收成（返 null）就逐字落回原逻辑 —— channel_transient / cancelled 一字不改；
  //   联动原单同样在 core 的 harvestMission 里完成，gateway 层不重复做。
  if (report.status === 'failed') {
    // 只在 pending 相位尝试收割（其它相位连门都不进 —— 常规 failed → cancel 路径
    //   一次探针都不白跑、不播任何收割警告通知，通知队列纪律与「高频不响」同一口径）；
    //   相位合法性最终仍由 core 的相位机兜底（判据单源 missionHarvestDecision）。
    const phase = (deps.store.getState().missions ?? []).find(
      (candidate) => candidate.id === missionId
    )?.phase;
    if (phase === 'pending') {
      const harvested = deps.mission.harvestMission(missionId, {
        sourceTaskId: report.taskId,
        trigger: 'task-failed 回报（交付已并回基线血统）',
      });
      if (harvested?.phase === 'done') {
        logger(
          `[Stratix][service] 收割收尾：编组任务「${missionId}」关单（pending → done）` +
            `（任务 ${report.taskId}：交付已并回基线血统）`
        );
        return { kind: 'harvested', missionId, taskId: report.taskId, phase: 'done' };
      }
      // 没收成：不拦 —— 贯穿落回原分档（下面的 channel_transient 判档与 cancelled
      //   连坐逐字原样），交付事实不足时失败照旧中止，一字不改。
    }
  }

  // 需求门（mission_1796617749310_16 R2）：任务完成 ≠ 门通过。
  // 挂了门的编组任务，completed 回报先把需求守门角色写在交付文本里的裁定解析出来（decideRequirementGate）
  // 并记进账本 —— 门没过就写检查点、**不关单**（编组任务留在原相位，等回答 / 返修后重新交裁定）；
  // 门过了才往下走，走 core 的 settle（落 awaiting_review，不是关单）。
  // 只在 completed 时解析：failed 等其他终态与门无关（中止语义不变）；没挂门的编组任务不受影响。
  // 这里仍不判相位：门没过时写不写得上检查点由 core 的写入面裁决（终态任务静默拒）。
  const requirementGates = report.status === 'completed' ? deps.requirementGates : undefined;
  const gate = requirementGates?.get(missionId) ?? null;
  if (requirementGates && gate) {
    const output = report.output ?? '';
    const decision = decideRequirementGate(gate.kind, output);
    requirementGates.recordVerdict({ missionId, taskId: report.taskId, resultText: output });
    if (decision.status !== 'passed') {
      if (decision.checkpointNote) deps.mission.checkpointMission(missionId, decision.checkpointNote);
      logger(
        `[Stratix][service] 需求门未过（${gate.kind} / ${decision.status}）：编组任务「${missionId}」，` +
          `任务 ${report.taskId} 未关单`
      );
      return {
        kind: 'gate_held',
        missionId,
        taskId: report.taskId,
        gate: gate.kind,
        status: decision.status,
        questions: decision.questions,
        gaps: decision.gaps,
      };
    }
  }

  // —— 通道级瞬态：**不把编组任务打成 cancelled**（@since task_1797084849002_14）——
  //   失败原因里只剩 CC 的框架提示（`[claude-code:unrecognized_model] …`）⇒ 归因不足：
  //   那不是「这单做砸了」，是通道抖了一下（真机证据见 reports/weak-model/cc-unrecognized-model-20261212.md：
  //   `nonzero_exit` 的失败原因就是 stderr 尾巴，而 CC 每轮 stderr 只有这一行启动期提示）。
  //   既有口径（failed → cancelled 中止语义）只对**有别的证据**的失败成立 —— 这里是它的例外。
  //   编组任务留在原相位（可重派 / 等上层重试），并留痕（warn 日志 + Notice）—— 绝不静默。
  if (report.status === 'failed') {
    const classification = classifyCcChannelFailure(report.output ?? '');
    if (classification.kind === 'channel_transient') {
      const text =
        `通道级瞬态（${classification.code}）：任务「${report.taskId}」的失败原因里只剩框架提示，归因不足` +
        '—— 编组任务「' + missionId + '」**不中止**（留在原相位，可重派）';
      logger(`[Stratix][service] ${text}`);
      const at = now();
      deps.store.pushNotice({
        id: `notice_mission_channel_transient_${report.taskId}`,
        level: 'warn',
        text,
        createdAt: at,
        expiresAt: at + NOTICE_TTL_MS,
        source: MISSION_REPORT_SOURCE,
        missionId,
      });
      return {
        kind: 'channel_transient',
        missionId,
        taskId: report.taskId,
        code: classification.code,
      };
    }
  }

  // 收尾裁决交给 core（completed → awaiting_review 待复核；failed → cancelled 中止语义）。
  // @since task_1797009318241_10：completed **不再直接关单** —— 任务完成只把编组任务推到
  //   awaiting_review，done 只认父会话复核后的显式关闭（stratix_mission_complete）。
  //   真机证据（**旧口径下的观测**，2026-12-07，专用实例 aea2050b）：completed 与 done 同一拍，
  //   而复核 / 合并 / 发版验证都发生在 done 之后 —— 板上 done 不等于已落地。
  const settled =
    report.status === 'completed'
      ? deps.mission.settleMission(missionId)
      : report.status === 'failed'
        ? cancelMissionWithAudit(deps, missionId, report)
        : null;

  if (!settled) {
    // 编组任务在，但这次回报不合法（相位不对）—— 同样留痕（core 那边已发过相位 Notice，
    // 这里补一条日志，让"回报没落地"在日志里也可追溯）。
    logger(
      `[Stratix][service] 终态回报未落地：编组任务「${missionId}」当前相位不接受 ${report.status} 回报` +
        `（任务 ${report.taskId}）`
    );
    return { kind: 'rejected', missionId, taskId: report.taskId, status: report.status };
  }

  return { kind: 'settled', missionId, phase: settled.phase };
}

/**
 * failed 连坐的**入口侧审计**（@since task_1797480260230_14）—— 补齐取消审计链。
 *
 * what：连坐取消前先在编组任务上记一条检查点（来源 + 原因 + 分类码 + 触发任务 + 操作者），
 *   再照旧调 core 的 cancelMission。时间戳由检查点本体携带（`{at, note}`，core 盖章）。
 *
 * why 只落检查点不落事件：MCP / world-sync 面没有独立的 mission 事件流查询工具
 *   （world-sync 只做 core WorldEvent 同名转发），checkpoints 已是 append-only 账、
 *   stratix_mission_status 单条回显全量 —— 介质选它（core 契约零改动）。
 *
 * why「先记后取消」：appendMissionCheckpoint 对终态静默拒 —— 取消之后就没地方记了。
 *   两笔都是同步 store 写入（同一拍，无交错窗口）：检查点记上 ⇒ 编组必是非终态
 *   ⇒ 随后的 cancel 必然落地，检查点不会成为无因的孤账。
 *
 * 缺省原因口径：failed 连坐是系统自动裁决，任务回报不携带人类可读的取消原因
 *   ⇒ 按 docs/MISSION-GOVERNANCE.md 的「补默认来源标注」口径落痕（写明是系统裁决），
 *   不拒绝、不追问 —— 入口硬拒会把这条自动中止链打死（mission_1796617843257_126 的语义）。
 *
 * 到达条件：failed 回报走到这里时，例外档（hold / awaiting_review / reassign /
 * channel_transient）都已提前返回 —— 本函数只承接「无例外」的连坐路径，不复检分类码。
 *
 * @returns cancelMission 的返回值（null = 连坐没发生：已终态 / 名册里没了），语义不变。
 */
function cancelMissionWithAudit(
  deps: MissionReportDeps,
  missionId: string,
  report: MissionReportInput,
): MissionView | null {
  const taskId = report.taskId;
  const failureCode = taskFailureCode({ status: 'failed', output: report.output ?? '' });
  deps.mission.checkpointMission(
    missionId,
    missionCancelAuditNote({
      source: 'task-failed',
      taskId,
      reason: `挂载任务 ${taskId} failed 连坐中止（系统自动裁决，默认标注`
        + `${failureCode ? `，分类码=${failureCode}` : ''}；回报未携带人类可读原因）`,
    }),
  );
  return deps.mission.cancelMission(missionId);
}
