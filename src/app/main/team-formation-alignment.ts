/**
 * 文件职责：首启/建档向导那条建队入口的**事实源对齐**（M2 · G4 三入口收敛 · task_1797523673479_7）。
 *
 * ============ 为什么需要这一层 ============
 * 三条建队入口里，(a) 命令面板与 (b) 看板向导已经走同一条后端链
 *   （app/services/team-preview-service.ts 的「预览 → 确认」）；
 *   (c) 首启/建档向导走的是**名册内执行链**（M1 team-plan：主控 / 实施者 / 复核者，
 *   绑真实护栏、起评估-优化自循环）—— 它的**队形与护栏**在
 *   app/services/team-plan.ts 里另写了一份口径（写域外，本单改不了）。
 *
 *   ⇒ 本文件在**接线层**把 (c) 绑到同一份事实源上：
 *   队形角色位词表与护栏数值都从 team-preview-service 导出的
 *   TEAM_ROLE_FACTS / TEAM_GUARDRAIL_FACTS 取（那是三条入口共用的那一份），
 *   计划回来时逐项核对 —— **对不上就拒**：护栏漂移时不上线，而不是两套数字各跑各的。
 *
 * ============ 为什么不改 team-plan.ts ============
 *   那是写域外的文件（生成计划的纯函数 + 它的既有守卫都在那儿）。
 *   本单能在**接线层**做的最诚实的事：让 (c) 明确消费同一份事实源，
 *   并在事实源与计划漂移时**当场拒**（不留两套口径并行）。
 *   残留项（team-plan.ts 内部仍有一份字面量口径）已写进交付报告的「偏差」，留给父会话裁决。
 *
 * ============ 护栏不上线时怎么说 ============
 *   拒绝必须**如实**：说清哪个字段、事实源期望多少、计划里是多少 ——
 *   「护栏不上线」不是拒绝的理由，理由是「护栏与事实源不一致」。
 */

import type {
  TeamOnboardingPlan,
  TeamOnboardingPlanPort,
} from '../../hud/components/team-onboarding/team-onboarding';
import {
  TEAM_GUARDRAIL_FACTS,
  TEAM_ROLE_FACTS,
} from '../services/team-preview-service';

/** 一处对不上（字段 / 事实源期望 / 计划实际）。 */
export interface TeamFormationDrift {
  readonly field: string;
  readonly expected: string;
  readonly actual: string;
}

/** 名册内执行链的角色位（lead / implementer / reviewer）↔ 跨入口词表的对应。 */
const ROSTER_ROLE_LABELS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(TEAM_ROLE_FACTS.map((fact) => [fact.rosterRole, fact.label])),
);

/**
 * 逐项核对一份计划与**共用事实源**的差异（空数组 = 完全一致）。
 *
 * 核对口径（为什么是这几项）：
 *   · 护栏数值（返修轮次 / 超时 / 输出事件 / 在制品）—— 两链必须同一套数字；
 *   · 预算跨轮共享 + 自循环不许自合 —— §3 护栏的两条硬约束；
 *   · 确认者 = 活跃 driver —— §3 单 driver（缺位即无人担当）；
 *   · 停止端点 —— §3 可一键停止（两条链都得指向同一个 halt 端点）；
 *   · 队形角色位 —— 名册内执行链的三个角色位必须落在**同一个词表**里
 *     （编排者 / 工人 / 复核者），且三者互不相同（不许自己批自己）。
 */
export function teamPlanFormationDrift(plan: TeamOnboardingPlan): TeamFormationDrift[] {
  const drift: TeamFormationDrift[] = [];
  const guardrails = plan.guardrails;

  const numeric: readonly { readonly field: string; readonly expected: number; readonly actual: number }[] = [
    { field: 'guardrails.maxAttempts', expected: TEAM_GUARDRAIL_FACTS.maxReworkRounds, actual: guardrails.maxAttempts },
    { field: 'guardrails.timeoutMs', expected: TEAM_GUARDRAIL_FACTS.timeoutMs, actual: guardrails.timeoutMs },
    { field: 'guardrails.maxOutputEvents', expected: TEAM_GUARDRAIL_FACTS.maxOutputEvents, actual: guardrails.maxOutputEvents },
    { field: 'guardrails.wipLimit', expected: TEAM_GUARDRAIL_FACTS.wipLimit, actual: guardrails.wipLimit },
  ];
  for (const item of numeric) {
    if (item.expected !== item.actual) {
      drift.push({ field: item.field, expected: String(item.expected), actual: String(item.actual) });
    }
  }

  if (guardrails.selfMergeAllowed !== false) {
    drift.push({ field: 'guardrails.selfMergeAllowed', expected: 'false', actual: String(guardrails.selfMergeAllowed) });
  }
  if (guardrails.sharedBudgetAcrossAttempts !== true) {
    drift.push({ field: 'guardrails.sharedBudgetAcrossAttempts', expected: 'true', actual: String(guardrails.sharedBudgetAcrossAttempts) });
  }
  if (guardrails.mergeAndBudgetConfirmedBy !== plan.activeDriver) {
    drift.push({
      field: 'guardrails.mergeAndBudgetConfirmedBy',
      expected: plan.activeDriver,
      actual: guardrails.mergeAndBudgetConfirmedBy,
    });
  }
  if (plan.stopContract.httpEndpoint !== TEAM_GUARDRAIL_FACTS.haltEndpoint) {
    drift.push({
      field: 'stopContract.httpEndpoint',
      expected: TEAM_GUARDRAIL_FACTS.haltEndpoint,
      actual: plan.stopContract.httpEndpoint,
    });
  }

  // 队形：三个角色位都必须在共用词表里，且互不相同（实施 ≠ 复核）。
  const members = [
    { field: 'lead', role: plan.lead.role },
    { field: 'implementer', role: plan.implementer.role },
    { field: 'reviewer', role: plan.reviewer.role },
  ];
  const seen = new Set<string>();
  for (const member of members) {
    const label = ROSTER_ROLE_LABELS[member.role];
    if (!label) {
      drift.push({ field: `${member.field}.role`, expected: 'lead / implementer / reviewer 之一', actual: member.role });
      continue;
    }
    if (seen.has(member.role)) {
      drift.push({ field: `${member.field}.role`, expected: '与其它角色位不同', actual: `${member.role}（${label}）` });
    }
    seen.add(member.role);
  }

  return drift;
}

/**
 * 给名册内执行链的端口套一层**事实源对齐**（(c) 入口用）。
 *
 * 行为：
 *   · create：计划回来后逐项核对 —— 一致就原样放行（自循环照旧起，不回退）；
 *     不一致就**当场拒**（护栏不上线），错误消息说清字段与两侧数字。
 *   · execute：原样透传（执行面不动 ⇒ 自循环触发不回归）。
 */
export function createAlignedTeamPlanPort(port: TeamOnboardingPlanPort): TeamOnboardingPlanPort {
  return {
    async create(input) {
      const plan = await port.create(input);
      const drift = teamPlanFormationDrift(plan);
      if (drift.length > 0) {
        const detail = drift.map((item) => `${item.field}（事实源 ${item.expected} ≠ 计划 ${item.actual}）`).join('；');
        throw new Error(`队形/护栏与事实源不一致 · 护栏不上线：${detail}`);
      }
      return plan;
    },
    execute: (plan, input) => port.execute(plan, input),
  };
}
