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
 *   failed → cancelled 的中止语义不动（mission_1796617843257_126 的域）。
 *
 * @since task_1797084849002_14：failed 回报多一条**通道级瞬态**的例外 —— 失败原因里只剩 CC 的框架提示
 *   （`[claude-code:unrecognized_model] …`）⇒ 归因不足 ⇒ **不把编组任务打成 cancelled**（留在原相位），
 *   留痕（warn 日志 + Notice）后返回 `channel_transient`。有别的证据的失败仍照旧中止。
 *
 * @since v3.8（task_143）。
 */

import {
  decideRequirementGate,
  type RequirementGateKind,
  type RequirementGateLedger,
  type RequirementGateStatus,
} from '../../app/services/requirement-gate';
import type { MissionManager } from '../../core/mission';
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
        ? deps.mission.cancelMission(missionId)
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
