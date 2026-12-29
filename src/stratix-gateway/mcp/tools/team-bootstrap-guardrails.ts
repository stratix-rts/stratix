/**
 * 文件职责：一句话建队向导 M2（`stratix_team_bootstrap`）的**自循环护栏合同** ——
 *   AGENT-LOOPS §3 护栏里的**超时 / 预算 / 审批**三档默认值的**单一事实源**，
 *   外加一对**落盘 / 读回**函数（落进编组任务 brief ⇒ 落进世界态 ⇒ 事后读得回）。
 *
 * ============ 为什么与既有护栏合同分开 ============
 *   既有合同（`src/app/services/team-guardrail-contract.ts`）管的是**队形合同**三项：
 *   在制品上限 / 验收命令 / 写范围 —— 回答「这支队被什么约束着干活」。
 *   本模块管的是**自循环护栏**三项：超时 / 预算 / 审批 —— 回答「这支队自己循环到什么时候必须停、
 *   花多少钱必须停、什么事必须有人拍板」。
 *   两者是 AGENT-LOOPS §3 清单里**不同的条目**、各有事实源 ⇒ 不并进既有合同
 *   （并进去要改既有合同的形状与版本号，而既有合同有既有读回口
 *   `GET /api/team-guardrails/:missionId`，那份形状不能被本单改动）。
 *
 * ============ 数值从哪来（不虚构）============
 *   · **超时**：`TEAM_GUARDRAIL_FACTS.timeoutMs`（= `DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS`）——
 *     评估-优化自循环的既有超时口径（app/services/team-preview-service 是跨入口单一事实源）。
 *   · **预算**：`DEFAULT_MISSION_TOKEN_BUDGET_TOKENS`（@stratix-rts/task-engine）——
 *     全仓编组任务 token 预算的既有缺省值。
 *   · **返修轮次 / 输出事件上限 / 在制品上限**：`TEAM_GUARDRAIL_FACTS` 同源（不另造数）。
 *   · **审批**：AGENT-LOOPS §3.5 —— 合并进主干 / 超预算 / 超轮次三件事由**当前活跃 driver** 拍板
 *     （继续 / 加预算 / 改方案 / 放弃 / 合并），默认不等人类；人可随时介入但不是必经环节；
 *     仅当没有活跃 driver 或副驾主动上交时才升级给人。
 *
 * ============ 落盘形状 ============
 *   与既有合同同一套做法：**一行「标记 + JSON」**（`<marker> {json}`）——
 *   标记让读回能在人话约束里精确定位，JSON 让合同保结构；人话那一行另写（屏上给人看）。
 *   本模块**只做纯翻译**：零 IO、零 core 依赖（落盘由 mission.create 走，读回由读口走）。
 *
 * 禁止事项：
 *   1. 另造一份护栏数值（每条都引用既有事实源）；
 *   2. 解析失败时编一份默认合同（读不回就返回 null —— 拿默认值冒充读回结果就是编造）；
 *   3. 把审批确认者写成「人」（§3.5：确认者恒为当前活跃 driver，人可介入但不是必经环节）。
 */

import { DEFAULT_MISSION_TOKEN_BUDGET_TOKENS } from '@stratix-rts/task-engine';

import { TEAM_GUARDRAIL_FACTS } from '../../../app/services/team-preview-service';

/** 自循环护栏合同在 brief 里的落盘标记（读回时按它精确定位那一行）。 */
export const TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER = '[team-bootstrap-guardrails-v1]';

/** 合同的落盘版本号（形状变了才 +1；读回时版本不认识 ⇒ 读不回）。 */
export const TEAM_BOOTSTRAP_GUARDRAIL_CONTRACT_VERSION = 1;

/**
 * 审批护栏（AGENT-LOOPS §3.5「副驾确认点」）。
 *
 * why 不是「谁来点确认」一句话：确认点是**三件事各自的拍板口径**（合并 / 超预算 / 超轮次），
 *   外加「什么时候才升级给人」—— 少一项，模型就会以为超预算也要等人类（那正是反模式：
 *   把「转人工等待」当默认确认路径）。
 */
export interface TeamBootstrapApproval {
  /** 拍板者（= 当前活跃 driver；§3.5：确认者恒是副驾，不是自循环自己）。 */
  readonly decidedBy: string;
  /** 必须拍板才放行的三个确认点（§3.5 逐条列名）。 */
  readonly checkpoints: readonly string[];
  /** 升级口径（没有活跃 driver 或副驾主动上交时才升级给人）。 */
  readonly escalation: string;
}

/** 随队生成并落进世界态的**自循环护栏合同**。 */
export interface TeamBootstrapGuardrails {
  /** 单任务硬超时（毫秒）。 */
  readonly timeoutMs: number;
  /** 共享预算（token；自循环共享预算而非每轮重置）。 */
  readonly budgetTokens: number;
  /** 最大返修轮次（达上限转副驾确认，不静默死循环）。 */
  readonly maxReworkRounds: number;
  /** 输出事件上限（输出预算）。 */
  readonly maxOutputEvents: number;
  /** 在制品上限（同时运行的任务数）。 */
  readonly wipLimit: number;
  /** 审批（副驾确认点）。 */
  readonly approval: TeamBootstrapApproval;
}

/** 三个必须拍板的确认点（AGENT-LOOPS §3.5 逐字口径；顺序即报告顺序）。 */
export const TEAM_BOOTSTRAP_APPROVAL_CHECKPOINTS: readonly string[] = Object.freeze([
  'merge-to-main',
  'over-budget',
  'over-rework-rounds',
]);

/** 升级口径人话（§3.5 末句）。 */
const ESCALATION_TEXT = '仅当没有活跃 driver 或副驾主动上交时才升级给人；人可随时介入但不是必经环节';

/**
 * 自循环护栏的**默认值**（全部引用既有事实源）。
 *
 * @param decidedBy 拍板者（= 当前活跃 driver；由调用方从宿主读出后传入 —— 本模块不读 driver）。
 * @param overrides 调用方显式覆盖（超时 / 预算）；缺省 = 上面的既有缺省值。
 */
export function defaultTeamBootstrapGuardrails(
  decidedBy: string,
  overrides?: { readonly timeoutMs?: number; readonly budgetTokens?: number },
): TeamBootstrapGuardrails {
  return {
    timeoutMs: overrides?.timeoutMs ?? TEAM_GUARDRAIL_FACTS.timeoutMs,
    budgetTokens: overrides?.budgetTokens ?? DEFAULT_MISSION_TOKEN_BUDGET_TOKENS,
    maxReworkRounds: TEAM_GUARDRAIL_FACTS.maxReworkRounds,
    maxOutputEvents: TEAM_GUARDRAIL_FACTS.maxOutputEvents,
    wipLimit: TEAM_GUARDRAIL_FACTS.wipLimit,
    approval: {
      decidedBy,
      checkpoints: [...TEAM_BOOTSTRAP_APPROVAL_CHECKPOINTS],
      escalation: ESCALATION_TEXT,
    },
  };
}

/** 合同 → 落盘用的 JSON（字段序固定 ⇒ 同一份合同两次渲染逐字相同）。 */
function contractToJson(contract: TeamBootstrapGuardrails): string {
  return JSON.stringify({
    version: TEAM_BOOTSTRAP_GUARDRAIL_CONTRACT_VERSION,
    timeoutMs: contract.timeoutMs,
    budgetTokens: contract.budgetTokens,
    maxReworkRounds: contract.maxReworkRounds,
    maxOutputEvents: contract.maxOutputEvents,
    wipLimit: contract.wipLimit,
    approval: {
      decidedBy: contract.approval.decidedBy,
      checkpoints: [...contract.approval.checkpoints],
      escalation: contract.approval.escalation,
    },
  });
}

/** 合同 → **落盘块**（一行：标记 + JSON）。 */
export function renderTeamBootstrapGuardrailBlock(contract: TeamBootstrapGuardrails): string {
  return `${TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER} ${contractToJson(contract)}`;
}

/** 合同 → **人话一行**（屏上给人看的那句；不含 JSON）。 */
export function renderTeamBootstrapGuardrailHumanLine(contract: TeamBootstrapGuardrails): string {
  return `自循环护栏：超时 ${contract.timeoutMs}ms；共享预算 ${contract.budgetTokens} token（跨轮共享，不每轮重置）；`
    + `返修 ≤${contract.maxReworkRounds} 轮；输出事件 ≤${contract.maxOutputEvents}；在制品 ≤${contract.wipLimit}；`
    + `审批 ${contract.approval.decidedBy}（${contract.approval.checkpoints.join(' / ')} 三点必须拍板）—— ${contract.approval.escalation}。`;
}

/** 审计干跑视图（回执用，**永不落盘**）：干跑旗标 + 本来会落盘的那一块 + 人话行。 */
export interface TeamBootstrapGuardrailsAuditView {
  /** 恒 true —— 读到这枚旗标就是「这次装配零残留」的形状标记。 */
  readonly dryRun: true;
  /** 本来会随编组任务落进 brief 的落盘块（与真建路径逐字同一份，渲染自同一份合同）。 */
  readonly block: string;
  /** 本来会记的那条人话摘要，前缀「审计干跑」标明未装配。 */
  readonly humanLine: string;
}

/**
 * 同一份自循环护栏合同的**审计干跑视图**（task_1798519307408_92）。
 *
 * why 只是再渲染一遍而不落盘：探针 / 审计调用要能核对「护栏**本来会**装配成什么样」，
 *   又不能在共享实例留下任何痕迹 —— 于是落盘块照常渲染（与真建路径逐字同一份，单一事实源不变），
 *   外层加一枚 `dryRun: true`、人话行前缀「审计干跑」，整份视图只进干跑回执。
 * 纯翻译：零 IO、零 core 依赖；真建路径的落盘形状一个字不变（v1 标记 + JSON，无旗标）。
 */
export function teamBootstrapGuardrailsAuditView(
  contract: TeamBootstrapGuardrails,
): TeamBootstrapGuardrailsAuditView {
  return {
    dryRun: true,
    block: renderTeamBootstrapGuardrailBlock(contract),
    humanLine: `审计干跑（零残留，护栏未装配）：${renderTeamBootstrapGuardrailHumanLine(contract)}`,
  };
}

/** 合同落盘块的形状校验（解析出来的东西必须是合同 —— 坏形状当没读到）。 */
function inspectContract(raw: unknown): TeamBootstrapGuardrails | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== TEAM_BOOTSTRAP_GUARDRAIL_CONTRACT_VERSION) return null;
  const numbers = ['timeoutMs', 'budgetTokens', 'maxReworkRounds', 'maxOutputEvents', 'wipLimit'] as const;
  for (const key of numbers) {
    const value = obj[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  }
  const approvalRaw = obj.approval;
  if (typeof approvalRaw !== 'object' || approvalRaw === null || Array.isArray(approvalRaw)) return null;
  const approval = approvalRaw as Record<string, unknown>;
  if (typeof approval.decidedBy !== 'string' || approval.decidedBy.length === 0) return null;
  if (typeof approval.escalation !== 'string') return null;
  if (!Array.isArray(approval.checkpoints)) return null;
  if (!approval.checkpoints.every((entry) => typeof entry === 'string')) return null;
  return {
    timeoutMs: obj.timeoutMs as number,
    budgetTokens: obj.budgetTokens as number,
    maxReworkRounds: obj.maxReworkRounds as number,
    maxOutputEvents: obj.maxOutputEvents as number,
    wipLimit: obj.wipLimit as number,
    approval: {
      decidedBy: approval.decidedBy,
      checkpoints: approval.checkpoints as readonly string[],
      escalation: approval.escalation,
    },
  };
}

/**
 * 从一段文本（brief 的任一字段，通常是 constraints）里**读回**自循环护栏合同。
 *
 * 返回 null = 读不到（没有标记 / JSON 坏了 / 形状不认识 / 版本不认识）——
 *   **不拿默认值冒充读回结果**（编造）。
 */
export function parseTeamBootstrapGuardrailBlock(
  text: string | null | undefined,
): TeamBootstrapGuardrails | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const markerAt = text.indexOf(TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER);
  if (markerAt < 0) return null;
  const rest = text.slice(markerAt + TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER.length);
  const lineEnd = rest.search(/\r?\n/);
  const payload = (lineEnd >= 0 ? rest.slice(0, lineEnd) : rest).trim();
  if (payload.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  return inspectContract(parsed);
}
