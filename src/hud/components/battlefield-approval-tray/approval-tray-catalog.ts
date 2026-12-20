/**
 * 文件职责：**战场审批门清单的纯视图模型派生**（@since task_1797266284879_67 · mission_74）。
 *
 * 它只回答一个问题：**此刻战场上有哪些任务卡在审批门上（awaiting_approval）**，以及
 * 每条该怎么读。输入 = core 广播的 WorldState（唯一真相）；输出 = 清单读数（零 DOM、零 IO、零命令）。
 *
 * 口径依据（注释里写清出处，避免后来者靠猜）：
 *   ① **审批门契约在 core**（src/core/types.ts:429-431）：仅 running 可挂起、
 *      仅 awaiting_approval 可 approve（回 running）/ reject（保持待批）
 *      ⇒ 本清单**只收 awaiting_approval 的任务**，别的相位一条都不进。
 *   ② **驳回语义**（docs/UBIQUITOUS-LANGUAGE.md §六-3「驳回（rejected）」）：
 *      驳回**保持** awaiting_approval、写 rejectedAt ⇒ **被驳回的任务仍留在清单里**
 *      （门还开着，人还得裁决），只是多一条留痕读数；它**不是**失败，不进终态。
 *   ③ **HUD 侧不自持第二份真相**（派单边界）：清单只投影 core 广播来的读数 ——
 *      不缓存相位、不预判批准结果、不自己算 resubmissionCount。
 *
 * 禁止事项：
 *   1. import world / phaser / app —— 铁律：hud 只认识 core；
 *   2. 在这里发命令 —— 命令构造在组件里，且只用**既有**的 buildTaskApproveCommand / buildTaskRejectCommand；
 *   3. 自己判相位 —— 相位裁决在 core 状态机，这里只**读** status 字段；
 *   4. 编造角色名 —— 角色名只从 state.characters 读；查不到就退回 characterId（不编一个名字出来）；
 *   5. 硬编码色值 / 文案表 —— 词表与截断长度收在本文件，渲染层只按读数画。
 */

import type { CharacterTask, WorldState } from '../../../core/types';
import { truncateTaskSummary } from '../../panels/agent-catalog';

/**
 * 清单抬头（术语：docs/UBIQUITOUS-LANGUAGE.md §六-3 —— 门叫「审批门」，
 * 卡住的位置叫「工位」；本清单是审批门的**清单面**，不是工位本身）。
 */
export const APPROVAL_TRAY_HEADLINE = '审批门';

/** 计划摘要的截断长度（码点）—— 摘要够认出门要批的是哪份计划，全文在确认卡里看。 */
export const APPROVAL_TRAY_PLAN_SUMMARY_LEN = 80;

/** 计划缺失时的占位读数（不编内容，只说"没有"）。 */
export const APPROVAL_TRAY_NO_PLAN_LABEL = '未提交计划';

/** 已驳回的留痕读数（§六-3：驳回保持待批，可重提）。 */
export const APPROVAL_TRAY_REJECTED_LABEL = '已驳回 · 可修订后重提';

/** 一条待批任务在清单里的读数（纯投影：不含命令、不含可点/禁用态）。 */
export interface ApprovalTrayItem {
  readonly taskId: string;
  readonly characterId: string;
  /** 角色名（core 的 characters 投影；查不到 = characterId，不编名字）。 */
  readonly characterName: string;
  /** 任务标题（指令摘要，剥掉 ATX 标题记号后截断）。 */
  readonly title: string;
  /** 计划摘要（截断；无计划 = 空串，由渲染层给占位读数）。 */
  readonly planSummary: string;
  /** 是否已被驳回（rejectedAt 有值）。驳回**保持**待批 ⇒ 这样的条目仍在清单里。 */
  readonly rejected: boolean;
  /** 重提次数（core 的 resubmissionCount；缺省 0）。 */
  readonly resubmissionCount: number;
}

/** 整份清单读数。 */
export interface ApprovalTrayModel {
  readonly items: readonly ApprovalTrayItem[];
  /** 条数（= items.length；渲染层不必再数一遍）。 */
  readonly count: number;
}

/** 单条任务的读数（导出让单测直接点名，不必经 WorldState）。 */
export function toApprovalTrayItem(
  task: CharacterTask,
  characterName: string | undefined,
): ApprovalTrayItem {
  return {
    taskId: task.id,
    characterId: task.characterId,
    characterName: characterName ?? task.characterId,
    title: truncateTaskSummary(task.prompt),
    planSummary: truncatePlanSummary(task.plan ?? ''),
    rejected: typeof task.rejectedAt === 'number',
    resubmissionCount: task.resubmissionCount ?? 0,
  };
}

/**
 * 由 core 广播的世界态派生清单。
 *
 * 排序：**先到的先批**（createdAt 升序，同刻按 taskId 升序）——
 *   why：审批门是不限时的等待（core/types.ts:429-431），等得最久的排最前，
 *   人的注意力才落在最该批的那条上；同刻按 id 排是为了**确定性**（同状态必得同清单）。
 */
export function deriveApprovalTray(state: WorldState | null | undefined): ApprovalTrayModel {
  const tasks = state?.tasks ?? [];
  const names = new Map<string, string>();
  for (const character of state?.characters ?? []) {
    names.set(character.id, character.name);
  }
  const awaiting = tasks
    .filter((task) => task.status === 'awaiting_approval')
    .slice()
    .sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const items = awaiting.map((task) => toApprovalTrayItem(task, names.get(task.characterId)));
  return { items, count: items.length };
}

/**
 * 渲染指纹：清单读数变了没有。
 *
 * why 要它：core 每次状态变更都**全量广播** WorldState（含框选拖拽时的高频 preview）
 *   —— 清单没变就不重建 DOM（与 agent-panel 的渲染签名同一取舍，perf 硬约束）。
 */
export function approvalTraySignature(model: ApprovalTrayModel): string {
  if (model.count === 0) return 'empty';
  return model.items
    .map((item) =>
      [item.taskId, item.characterName, item.title, item.planSummary, item.rejected, item.resubmissionCount]
        .join('')
    )
    .join('');
}

/** 计划摘要截断（与指令摘要同一套「不折行、给省略号」口径）。 */
function truncatePlanSummary(plan: string, maxLen: number = APPROVAL_TRAY_PLAN_SUMMARY_LEN): string {
  const text = plan.trim();
  if (text.length === 0) return '';
  const firstLine = text.split('\n').find((line) => line.trim().length > 0) ?? '';
  const flat = firstLine.trim();
  return flat.length <= maxLen ? flat : `${flat.slice(0, maxLen)}…`;
}
