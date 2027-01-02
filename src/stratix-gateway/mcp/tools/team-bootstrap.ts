/**
 * 文件职责：`stratix_team_bootstrap` —— **一句话建队向导**（M2 · docs/AGENT-LOOPS §2 / §3）
 *   的**服务端 MCP 工具面**：一句人话目标 ⇒ 自动选队形模板 ⇒ 组出「1 编排者 + N 工人 + 1 复核者」
 *   ⇒ 装配护栏默认值 ⇒ 立一条带护栏合同的编组任务并接单开工 ⇒ **建队过程留在编组任务的事件流里**
 *   （看板可回放）。
 *
 * ============ 与 `stratix_team_create` 的分工（不是重复造轮子）============
 *   · `stratix_team_create`（§2.74）：**两段式** —— `confirm` 缺省 false = 零写计划面，
 *     true 才落盘；队形/拟名/人设/护栏**全部**由既有生成链（app/services/team-preview-service）产出。
 *   · `stratix_team_bootstrap`（本件）：**一键式** —— 一句话直接给出「所选模板 + 角色清单 + 护栏默认值
 *     + 编组任务 id」；队形是**组合形**（§2 的「编排者-工人」+ §2 的「评估-优化循环」合成一队：
 *     既有四类模板各自只给一半 —— 编排者-工人没有复核者位，评估-优化没有编排者位）；
 *     护栏多了 §3 的**超时 / 预算 / 审批**三档默认值（既有链只落了队形合同三项）；
 *     建队过程逐步记进**编组任务的检查点事件流**（看板可回放）。
 *   ⇒ 两者共用同一批事实源（意图匹配器 / 模板规格表 / 护栏合同 / 核心写面），互不重造。
 *
 * ============ 复用（先读后写，一个字都不重写）============
 *   · **队形选择**：`matchTeamIntent`（app/services/team-intent-matcher）—— 四类向导模板的信号词表
 *     与诚实兜底（歧义不猜）都在那儿；本件只做「显式指定与句中信号必须一致」的守门。
 *   · **队形规格**：`teamTemplateSpec`（同上）—— 标签 / 角色位构成 / 模板特有护栏条目 / 约束句。
 *   · **人数与职责**：`parseTeamRequest`（app/services/team-request-parser）—— 「几人队」「负责 X 和 Y」。
 *   · **队形合同**：`defaultTeamGuardrailContract`（app/services/team-guardrail-contract）——
 *     在制品上限 / 验收命令 / 写范围（**允许写范围刻意为空**：不得虚构默认白名单）。
 *   · **自循环护栏**：本目录的 `team-bootstrap-guardrails.ts` —— 超时 / 预算 / 审批（数值全引既有事实源）。
 *   · **写面**：既有 `HudCommand`（character.create / mission.create / mission.assign /
 *     mission.checkpoint / mission.confirm）—— 落库、名册投影、战场单位投影、相位机全由 core 裁决。
 *
 * ============ 硬前置（如实说清，不假装零前置）============
 *   建队要有**活跃 driver**（§3.5 的确认者 / 审批拍板者）与**非空名册**（拟名查重 + 绑定 CLI 继承）。
 *
 * ============ 组合入口（M2-M1 · task_1798423742012_33）============
 *   一次建队调用的全部实现收在 `runTeamBootstrap`（文件末尾）：本工具的 handler 只做入参门，
 *   `stratix_team_wizard`（一句话建队向导 · 行业模板）经它**组合**本件 —— 注入行业模板与定死的队形，
 *   队形装配 / 拟名 / 护栏 / 写面 / 幂等台账仍只在这里有一份（不另起炉灶）。
 *
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态；
 *   2. 编造护栏数值（全部引用既有事实源）、编造 id（没落地就如实报错）；
 *   3. 把「认不出模板」当失败硬拒（认不出落**默认组合**并如实标来源）；
 *   4. 把审批确认者写成「人」（§3.5：确认者恒为当前活跃 driver）。
 *
 * @since task_1798260696683_40（M2 续作 · 一句话建队向导的服务端一键入口）。
 */

import { DEFAULT_MISSION_PRIORITY, type MissionBrief } from '@stratix-rts/task-engine';

import {
  defaultTeamGuardrailContract,
  renderTeamGuardrailBlock,
  renderTeamGuardrailHumanLine,
  type TeamGuardrailContract,
} from '../../../app/services/team-guardrail-contract';
import {
  matchTeamIntent,
  teamTemplateSpec,
  type TeamTemplateId,
} from '../../../app/services/team-intent-matcher';
import {
  MAX_PREVIEW_GOAL_CODEPOINTS,
  TEAM_GUARDRAIL_FACTS,
  teamRoleLabel,
} from '../../../app/services/team-preview-service';
import { MAX_TEAM_MEMBERS, parseTeamRequest } from '../../../app/services/team-request-parser';
import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { validateCharacterName } from '../../../core/character/name';
import { CHARACTER_UNIT_ID_PREFIX } from '../../../core/character/unit-projection';
import { scopeOf } from '../../../core/project/entity-scope';
import {
  createInMemoryTeamIdempotencyLedger,
  type TeamIdempotencyLedger,
  type TeamIdempotencyRecord,
  type TeamIdempotencyScope,
} from '../../../core/team/idempotency';
import { SKIN_IDS } from '../../../core/theme/skin-registry';
import { DEFAULT_INSTANCE_ID, isBindableAgentKind, type AgentKind } from '../../../core/types';
import { countCodePoints, optionalBoolean, optionalEnum, optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';
import {
  defaultTeamBootstrapGuardrails,
  renderTeamBootstrapGuardrailBlock,
  renderTeamBootstrapGuardrailHumanLine,
  teamBootstrapGuardrailsAuditView,
  type TeamBootstrapGuardrails,
} from './team-bootstrap-guardrails';

// ============================================================================
// 队形目录
// ============================================================================

/** 四类向导模板（事实源 = 意图匹配器的模板规格表）。 */
const TEMPLATE_CHOICES = [
  'step-by-step',
  'parallel',
  'orchestrator-workers',
  'evaluator-optimizer',
] as const;

type BootstrapTemplateId = (typeof TEMPLATE_CHOICES)[number];

/** 队形来源标注（如实说清队形是怎么来的 —— 「说了算了」是本仓反复点名的缺口）。 */
type TemplateSource = 'explicit' | 'goal-signal' | 'default-combined' | 'wizard-fixed';

const TEMPLATE_SOURCE_LABEL: Readonly<Record<TemplateSource, string>> = Object.freeze({
  explicit: '调用方指定',
  'goal-signal': '从这句话里认出来的',
  'default-combined': '默认组合（这句话里没认出建队方式）',
  // 向导（stratix_team_wizard）经 runTeamBootstrap 组合本件时：队形由向导定死、不从句中认
  //（行业模板不改队形 —— 两类行业模板恒为「编排者-工人 + 评估-优化循环」）。
  'wizard-fixed': '向导固定队形（行业模板不改队形，不从这句话里认）',
});

/**
 * 向导注入的**行业模板**（`stratix_team_wizard` 经 `runTeamBootstrap` 传入；本件单独调用时恒无）。
 *
 * why 是一份注入而不是本件自己认：行业（游戏开发 / 通用工程）与队形（顺序链 / 并行 / …）是
 *   **两个正交的轴** —— 本件只管队形，行业归向导的关键词模板表管；两轴各自单源，不互相抄。
 */
export interface TeamBootstrapDomain {
  /** 行业模板 id（进回执的 `wizard.template`；本件不消费）。 */
  readonly id: string;
  /** 行业模板标签（进 persona / 编组任务标题 / brief / 选队形检查点）。 */
  readonly label: string;
  /** 这支队为谁活的一句话（进 persona 与 brief 需求段）。 */
  readonly focus: string;
  /** 句子里没点名职责时，工人位的缺省职责（顺序即落位顺序；多出工人数的截掉）。 */
  readonly defaultDuties: readonly string[];
  /** 追加到编组 brief 验收段的行业验收口径。 */
  readonly acceptanceAddendum: string;
}

/**
 * 认不出建队方式时的**默认模板**：编排者-工人（§2「你看着分工」）。
 *
 * why 是它：§2 的四句人话里，「你看着分工」是**兜底语义** —— 「帮我把这件事做完」没说怎么分工，
 *   那就由编排者看着分工（而 §2 的另外三句都是用户**明说**了组织方式）。
 *   再把评估-优化循环 graft 上去 ⇒ 默认组合 = 1 编排者 + N 工人 + 1 复核者。
 */
const DEFAULT_TEMPLATE_ID: BootstrapTemplateId = 'orchestrator-workers';

/**
 * 角色职责句（进 persona）。
 *
 * why 这里有一份而既有链也有一份：既有链那三句是**模块私有**常量（team-preview-service / team.ts
 *   各存一份），本面不能 import ⇒ 逐字对齐同一口径，并由守卫钉住
 *   （见 `__tests__/team-bootstrap.test.ts` 的漂移守卫：任一边改了职责句，这条守卫即红）。
 */
const ROLE_DUTY: Readonly<Record<'orchestrator' | 'worker' | 'reviewer', string>> = Object.freeze({
  orchestrator: '负责拆解目标、派工与汇总',
  worker: '负责执行分配的子工作',
  reviewer: '负责按验收标准独立复核产出',
});

/** 中文序号（多工人位命名用）。 */
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;

/** 队形里的角色位。 */
type BootstrapRole = 'orchestrator' | 'worker' | 'reviewer';

// ============================================================================
// 幂等台账（有界）
// ============================================================================

/**
 * 幂等账的**兜底实例**：宿主没挂持久账（stdio 等没有 dataDir 的宿主）时用的**进程级**内存账。
 *
 * why 是模块级单例：`stratix_team_bootstrap` 与 `stratix_team_wizard` 必须共用**同一个**账本 ——
 *   两件工具各持一份的话，同一个键在两件工具之间会看到两份不同的账（回放会串）。
 *
 * **边界如实说清**：这份兜底账**仅进程级**（网关重启即清空）—— 工具描述里如实写明，
 *   不拿「幂等」两个字了事。宿主挂了持久账（`host.teamIdempotency`，生产 = Node 文件账）时
 *   走的是那份**跨进程重建可恢复**的账。
 */
const fallbackIdempotencyLedger = createInMemoryTeamIdempotencyLedger();

/** 取幂等账（宿主那份优先；没挂就回落进程级内存账）。 */
function ledgerOf(host: McpHost): TeamIdempotencyLedger {
  return host.teamIdempotency ?? fallbackIdempotencyLedger;
}

/** 把未知错误说成人话（回执里不甩栈）。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 读幂等账（**fail-closed**：读不出来就拒，不降级成「空账本」）。
 *
 * why 降级成空账本很危险：判不了账本状态当「没有记录」⇒ 同键会再建一队 ——
 *   那正是本单要消灭的那件事。宁可这次建队被拒（有据可查），也不放行一次重复建队。
 */
function readLedger(ledger: TeamIdempotencyLedger, scope: TeamIdempotencyScope): TeamIdempotencyRecord | null {
  try {
    return ledger.read(scope);
  } catch (error) {
    throw new McpToolError(
      'internal_error',
      `幂等账读不出来（${describeError(error)}）· 判不了账本状态，本次不放行建队`,
      { hint: '查一下幂等账文件是否损坏（<dataDir>/team-idempotency.json）' },
    );
  }
}

// ============================================================================
// 形状
// ============================================================================

/** 一位队形成员。 */
interface BootstrapMember {
  readonly role: BootstrapRole;
  readonly roleLabel: string;
  readonly name: string;
  readonly agentKind: AgentKind;
  readonly skinId: string;
  readonly persona: string;
  /** 用户点名的职责（没点名 = null）。 */
  readonly duty: string | null;
}

/** 建队过程的一条事件（顺序 = 发生顺序；落进编组任务的检查点流 ⇒ 看板可回放）。 */
interface BootstrapEvent {
  readonly step: string;
  readonly detail: string;
}

/** 一份建队计划（零写那一面的产物；写面按它逐字执行）。 */
interface BootstrapPlan {
  readonly goal: string;
  readonly template: BootstrapTemplateId;
  readonly templateLabel: string;
  readonly templateSource: TemplateSource;
  readonly templateSignals: readonly string[];
  readonly formation: {
    readonly size: number;
    readonly summary: string;
    readonly seats: readonly { readonly role: BootstrapRole; readonly roleLabel: string; readonly count: number }[];
  };
  readonly members: readonly BootstrapMember[];
  /** 自循环护栏（超时 / 预算 / 审批 / 返修轮次 / 在制品上限）。 */
  readonly guardrails: TeamBootstrapGuardrails;
  /** 队形合同（在制品上限 / 验收命令 / 写范围）—— 与自循环护栏各归各的块。 */
  readonly teamContract: TeamGuardrailContract;
  /** 模板特有护栏条目（chainGate / parallelBatchLimit / dispatchPolicy / reworkStopPolicy）。 */
  readonly templateExtras: Readonly<Record<string, string | number>>;
  /** 行业模板标签（向导注入时有；本件单独调用 = null）。 */
  readonly domainLabel: string | null;
  readonly missionTitle: string;
  readonly missionBrief: MissionBrief;
}

/** 写面结局。 */
interface BootstrapOutcome {
  readonly status: 'succeeded' | 'failed';
  readonly characterIds: readonly string[];
  readonly unitIds: readonly string[];
  readonly missionId: string | null;
  readonly missionPhase: string | null;
  readonly events: readonly BootstrapEvent[];
  readonly failedStep: string | null;
  readonly error: string | null;
}

// ============================================================================
// 名册 / driver / 拟名
// ============================================================================

/** 名册（按副本过滤到本项目）。 */
function rosterOf(host: McpHost, instanceId: string): readonly { id: string; name: string; agentKind: string | null }[] {
  const world = host.getWorldStateForInstance?.(instanceId) ?? host.getWorldState();
  const scope = scopeOf(instanceId);
  return world.characters
    .filter((character) => scopeOf(character.instanceId ?? null) === scope)
    .map((character) => ({ id: character.id, name: character.name, agentKind: character.agentKind ?? null }));
}

/** 活跃 driver（确认者 / 审批拍板者；缺省 = 内置副驾 ui-copilot，与既有 driver 注册表同口径）。 */
function activeDriverOf(host: McpHost, instanceId: string): string | null {
  return host.drivers?.get(instanceId)?.driver ?? null;
}

/** 目标 → 名字词根：取前 8 码点、去掉命名裁决面拒收的收尾标点（与既有链同口径）。 */
function goalRoot(goal: string): string {
  const root = Array.from(goal.trim()).slice(0, 8).join('');
  return root.replace(/[。.,，、!！?？:：;；\s]+$/u, '') || '建队';
}

/** 拟建档名唯一化：与名册大小写不敏感冲突时加中文序号后缀（≤10 次仍撞 ⇒ null）。 */
function dedupeName(candidate: string, taken: ReadonlySet<string>): string | null {
  let name = candidate;
  for (let i = 0; i <= ORDINALS.length; i += 1) {
    if (!taken.has(name.toLowerCase())) return name;
    if (i === ORDINALS.length) return null;
    name = `${candidate}${ORDINALS[i]}`;
  }
  return null;
}

// ============================================================================
// 队形解析：一句话 ⇒ 模板
// ============================================================================

interface TemplateChoice {
  readonly template: BootstrapTemplateId;
  readonly source: TemplateSource;
  readonly signals: readonly string[];
}

/**
 * 一句话（+ 可选的显式模板）⇒ 队形模板。
 *
 * why 显式模板必须跟句中信号对齐：既有四类模板各有一套护栏消费方式（链门控 / 同批并行 /
 *   动态派工 / 返修循环），悄悄换一支队伍 = 用户说的话不作数 ⇒ **不一致就拒**。
 * why 认不出 ⇒ 默认组合（编排者-工人 + 评估-优化）：§2「你看着分工」是兜底语义，
 *   而「歧义句」不兜底（两类以上信号 ⇒ 不替用户选，如实拒）。
 */
function resolveTemplate(
  goal: string,
  requested: BootstrapTemplateId | undefined,
): TemplateChoice {
  const intent = matchTeamIntent(goal);
  if (!intent.ok && intent.code === 'ambiguous-intent') {
    throw new McpToolError('invalid_arguments', intent.message, { hint: intent.suggestion });
  }
  if (!intent.ok && intent.code !== 'no-template-match') {
    throw new McpToolError('invalid_arguments', intent.message, { hint: intent.suggestion });
  }
  if (requested !== undefined) {
    const spec = teamTemplateSpec(requested);
    if (!intent.ok) {
      // 句子里没信号 ⇒ 显式指定生效（不与任何信号冲突）。
      return { template: requested, source: 'explicit', signals: [] };
    }
    if (intent.match.template !== requested) {
      throw new McpToolError(
        'invalid_arguments',
        `指定了「${spec.label}」模板，但这句话说的是「${intent.match.label}」· 两者不一致`,
        { hint: `把 template 改成 ${intent.match.template}，或把那句话改成「${intent.match.label}」的说法` },
      );
    }
    return { template: requested, source: 'explicit', signals: [...intent.match.signals] };
  }
  if (intent.ok) {
    return { template: intent.match.template, source: 'goal-signal', signals: [...intent.match.signals] };
  }
  return { template: DEFAULT_TEMPLATE_ID, source: 'default-combined', signals: [] };
}

// ============================================================================
// 人数解析：N 名工人
// ============================================================================

/** 模板缺省工人数（= 模板规格表里工人位的个数 —— 事实源，不另造数）。 */
function templateWorkerCount(template: BootstrapTemplateId): number {
  const spec = teamTemplateSpec(template);
  return spec.seats
    .filter((seat) => seat.role === 'worker')
    .reduce((sum, seat) => sum + seat.count, 0);
}

/** 人数来源（回执要能说清「这个人数哪来的」）。 */
type WorkerCountSource = 'explicit-param' | 'goal-headcount' | 'goal-duties' | 'template-default';

interface WorkerCountPlan {
  readonly workers: number;
  readonly source: WorkerCountSource;
  /** 落到成员位上的职责（顺序即落位顺序）。缺省路径 = 用户在句子里点名的职责。 */
  readonly duties: readonly string[];
  /**
   * 每项职责的来路（与 duties 同长）。缺省（undefined）= 全部「用户指定」—— 本件单独调用时的既有口径；
   * 向导注入行业模板时，句子里没点名的职责如实标「模板缺省」（不把模板补位说成用户说的）。
   */
  readonly dutyOrigins?: readonly ('user-specified' | 'template-default')[];
  /** 人数依据的人话。 */
  readonly note: string;
}

/**
 * 工人数 N 的解析（顺序即优先级）：
 *   显式入参 › 句子里明说的人数 › 句子里点名的职责数 › 模板缺省。
 *
 * why 人数要能写进句子里：「三人队」「四人」明说的人数就是队伍总人数
 *   （总人数 = 1 编排者 + N 工人 + 1 复核者 ⇒ N = 总人数 − 2）；「负责前端和后端」
 *   点名的职责数 = 干活的位。
 * why 撑不起固定两位就**拒**：不硬凑一个空壳队（编排者位与复核者位各只该有一个）。
 */
function resolveWorkerCount(
  goal: string,
  explicit: number | undefined,
  template: BootstrapTemplateId,
): WorkerCountPlan {
  const maxWorkers = MAX_TEAM_MEMBERS - 2;
  if (explicit !== undefined) {
    return {
      workers: explicit,
      source: 'explicit-param',
      duties: [],
      note: `工人数由入参指定（${explicit}）`,
    };
  }
  const parsed = parseTeamRequest(goal);
  if (parsed.ok) {
    const request = parsed.request;
    const duties = request.members.filter((member) => !member.generic).map((member) => member.role);
    if (request.headcountBasis === 'explicit') {
      const workers = request.headcount - 2;
      if (workers < 1) {
        throw new McpToolError(
          'invalid_arguments',
          `这句话说的是 ${request.headcount} 人的队，但建队最少要 3 人（编排者 1 + 工人 1 + 复核者 1）`,
          { hint: '把人数改到 3 人以上，或用 worker_count 指定工人数' },
        );
      }
      return {
        workers: Math.min(workers, maxWorkers),
        source: 'goal-headcount',
        duties,
        note: `人数由这句话明说（总 ${request.headcount} 人 ⇒ 工人 ${Math.min(workers, maxWorkers)} 名）`,
      };
    }
    if (duties.length > 0) {
      return {
        workers: Math.min(duties.length, maxWorkers),
        source: 'goal-duties',
        duties,
        note: `工人数由这句话点名的 ${duties.length} 项职责反推（工人 ${Math.min(duties.length, maxWorkers)} 名）`,
      };
    }
  } else if (parsed.requested !== null && parsed.headcountBasis === 'explicit') {
    // 解析层拒了但**认得出人数**（如人数超上限）⇒ 认得出来的就照用（钳到上限），不丢掉用户说的话。
    const workers = Math.min(Math.max(parsed.requested - 2, 1), maxWorkers);
    return {
      workers,
      source: 'goal-headcount',
      duties: (parsed.members ?? []).filter((member) => !member.generic).map((member) => member.role),
      note: `人数由这句话明说（${parsed.requested} 人，钳到单队上限）`,
    };
  }
  return {
    workers: templateWorkerCount(template),
    source: 'template-default',
    duties: [],
    note: `工人数取模板缺省（${templateWorkerCount(template)} 名）`,
  };
}

// ============================================================================
// 计划装配
// ============================================================================

/** 队形说明（人话；随人数变）。 */
function formationSummary(template: BootstrapTemplateId, workers: number): string {
  const spec = teamTemplateSpec(template);
  return `编排者-工人 + 评估-优化循环：1 名编排者 + ${workers} 名工人 + 1 名复核者（${spec.label}）`;
}

/**
 * 计划装配（零写那一面；写面按它逐字执行）。
 *
 * 数值与命令全部引用既有事实源；拟名与既有链同口径（词根 + 角色标签 + 中文序号 + 名册查重 +
 * core 命名裁决面）。
 */
function buildPlan(
  host: McpHost,
  instanceId: string,
  goalRaw: string,
  template: BootstrapTemplateId,
  templateSource: TemplateSource,
  templateSignals: readonly string[],
  workerCount: WorkerCountPlan,
  driver: string,
  agentKind: AgentKind,
  guardrailOverrides: { readonly timeoutMs?: number; readonly budgetTokens?: number },
  domain?: TeamBootstrapDomain,
): BootstrapPlan {
  const goal = goalRaw.trim();
  const spec = teamTemplateSpec(template);
  // 人设与编组任务里「按哪个模板」的标签：向导注入行业模板时写行业标签（队形标签仍在 formation.summary 里）。
  const templateLabel = domain?.label ?? spec.label;
  const roster = rosterOf(host, instanceId);
  const taken = new Set(roster.map((character) => character.name.toLowerCase()));

  const workers = workerCount.workers;
  const seats: readonly { role: BootstrapRole; roleLabel: string; count: number }[] = [
    { role: 'orchestrator', roleLabel: teamRoleLabel('orchestrator'), count: 1 },
    { role: 'worker', roleLabel: teamRoleLabel('worker'), count: workers },
    { role: 'reviewer', roleLabel: teamRoleLabel('reviewer'), count: 1 },
  ];
  const size = seats.reduce((sum, seat) => sum + seat.count, 0);

  // 拟名：词根 = 目标前 8 码点；与名册查重 + 后缀化；全员过 core 命名裁决面。
  const root = goalRoot(goal);
  const planned: { role: BootstrapRole; label: string; name: string }[] = [];
  for (const seat of seats) {
    for (let i = 0; i < seat.count; i += 1) {
      const suffix = seat.count > 1 ? ORDINALS[i] ?? '' : '';
      planned.push({
        role: seat.role,
        label: seat.roleLabel,
        name: dedupeName(`${root}${seat.roleLabel}${suffix}`, taken) ?? '',
      });
    }
  }
  for (const member of planned) {
    if (!member.name) {
      throw new McpToolError(
        'invalid_arguments',
        `目标词根「${root}」的拟名后缀空间耗尽（10 个候选全撞名）· 请换一个说法`,
      );
    }
    const verdict = validateCharacterName(member.name);
    if (!verdict.ok) {
      throw new McpToolError(
        'invalid_arguments',
        `拟名「${member.name}」过不了建档命名规则（${verdict.code}）· 请换一个目标说法`,
        { hint: '换不含禁词/版本号的目标说法' },
      );
    }
  }

  // 职责落位：用户点名的职责先落在**工人位**（干活的就是工人），名额不够再落到其余角色位。
  // 来路跟着职责走（与职责同一个 cursor），不按成员下标取 —— 否则「工人二」会错拿成「用户指定」。
  const dutySlots: (string | null)[] = planned.map(() => null);
  const dutyOriginSlots: ('user-specified' | 'template-default')[] = planned.map(() => 'user-specified');
  let cursor = 0;
  for (let i = 0; i < dutySlots.length && cursor < workerCount.duties.length; i += 1) {
    if (planned[i]?.role === 'worker') {
      dutySlots[i] = workerCount.duties[cursor] ?? null;
      dutyOriginSlots[i] = workerCount.dutyOrigins?.[cursor] ?? 'user-specified';
      cursor += 1;
    }
  }
  for (let i = 0; i < dutySlots.length && cursor < workerCount.duties.length; i += 1) {
    if (dutySlots[i] === null) {
      dutySlots[i] = workerCount.duties[cursor] ?? null;
      dutyOriginSlots[i] = workerCount.dutyOrigins?.[cursor] ?? 'user-specified';
      cursor += 1;
    }
  }

  const summary = formationSummary(template, workers);
  const hasNamedDuty = workerCount.duties.length > 0;
  const members: BootstrapMember[] = planned.map((member, i) => {
    // 来路按成员下标取（dutyOriginSlots 在落位时已按职责 cursor 填好）。
    const duty = dutySlots[i] ?? null;
    const dutyOrigin = dutyOriginSlots[i] ?? 'user-specified';
    const dutyClause = duty
      ? `职责：${duty}（${dutyOrigin === 'template-default' ? '模板缺省' : '用户指定'}）。`
      : (hasNamedDuty ? '职责：通用成员（用户未点名，按模板补位）。' : '');
    const domainClause = domain ? `行业侧重：${domain.focus}` : '';
    return {
      role: member.role,
      roleLabel: member.label,
      name: member.name,
      agentKind,
      skinId: SKIN_IDS[(roster.length + i) % SKIN_IDS.length],
      persona: `【${member.label}】围绕目标「${goal}」按「${templateLabel}」模板协作：${ROLE_DUTY[member.role]}。队形：${summary}。${domainClause}${dutyClause}`,
      duty,
    };
  });

  // 护栏：队形合同（既有三项）+ 自循环护栏（超时 / 预算 / 审批）+ 模板特有条目。
  const teamContract = defaultTeamGuardrailContract();
  const guardrails = defaultTeamBootstrapGuardrails(driver, guardrailOverrides);
  const evalLoopSpec = teamTemplateSpec('evaluator-optimizer');
  const templateExtras: Readonly<Record<string, string | number>> = {
    ...spec.guardrailExtras,
    // 评估-优化循环恒在（向导产物必带复核者位）⇒ 返修停止策略恒在，取自评估-优化模板规格。
    reworkStopPolicy: evalLoopSpec.guardrailExtras.reworkStopPolicy ?? '',
  };

  const guardrailBlock = renderTeamGuardrailBlock(teamContract);
  const guardrailHumanLine = renderTeamGuardrailHumanLine(teamContract);
  const bootstrapBlock = renderTeamBootstrapGuardrailBlock(guardrails);
  const bootstrapHumanLine = renderTeamBootstrapGuardrailHumanLine(guardrails);
  const extrasText = Object.entries(templateExtras)
    .map(([key, value]) => `${key}=${value}`)
    .join('；');

  const missionBrief: MissionBrief = {
    requirements: `围绕目标「${goal}」${domain ? `按「${domain.label}」行业模板` : ''}组建一支队并完成交付：${summary}。${domain ? `${domain.focus}` : ''}`,
    acceptance: `${TEAM_GUARDRAIL_FACTS.verificationStopCondition}${spec.verificationNote} 验收命令（${teamContract.verificationCommands.length} 条）：${teamContract.verificationCommands.map((item) => item.name).join(' / ')} —— 逐条 exit 0 才算通过。${domain ? domain.acceptanceAddendum : ''}`,
    deliverables: `${members.length} 个新角色档案（${members.map((member) => member.name).join('、')}）+ 一条指派给全队的父任务。`,
    constraints: `确认由活跃 driver ${driver} 执行（§3.5 确认者恒是副驾，不是自循环自己）；队形：${summary}；${spec.constraint}；模板护栏：${extrasText}；返修 ≤${guardrails.maxReworkRounds} 轮（达上限转副驾确认）；超时 ${guardrails.timeoutMs}ms；共享预算 ${guardrails.budgetTokens} token（跨轮共享，不每轮重置）；输出事件 ≤${guardrails.maxOutputEvents}；在制品 ≤${guardrails.wipLimit}；单 driver；可经 ${TEAM_GUARDRAIL_FACTS.haltEndpoint} 一键停止。${guardrailHumanLine}
${guardrailBlock}
${bootstrapHumanLine}
${bootstrapBlock}`,
  };

  return {
    goal,
    template,
    templateLabel: spec.label,
    templateSource,
    templateSignals,
    formation: { size, summary, seats },
    members,
    guardrails,
    teamContract,
    templateExtras,
    domainLabel: domain?.label ?? null,
    missionTitle: domain
      ? `一句话建队 · ${spec.label} · ${domain.label} · ${goal}`
      : `一句话建队 · ${spec.label} · ${goal}`,
    missionBrief,
  };
}

// ============================================================================
// 写面：建队 + 事件流
// ============================================================================

/** 往编组任务上记一条检查点（看板可回放的事件流）。 */
function checkpoint(host: McpHost, missionId: string, note: string): void {
  host.dispatchCommand({ type: 'mission.checkpoint', missionId, note });
}

/**
 * 建队写面（全部走既有 HudCommand）。
 *
 * 顺序为什么是「先立编组任务 → 再建档 → 再派工 → 再接单」：
 *   **编组任务先立**（草稿态、暂不挂人）⇒ 建队的每一步都能记成它自己的一条检查点
 *   （检查点只能记在**已存在**的编组任务上）⇒ 建队过程整段留在任务事件流里 ⇒ 看板可回放。
 *   若先建人后立单，建档那几步就没有载体可记（只能塞进回执，看板上看不见）。
 */
function executeBootstrap(host: McpHost, plan: BootstrapPlan): BootstrapOutcome {
  const events: BootstrapEvent[] = [];
  const characterIds: string[] = [];
  const unitIds: string[] = [];

  const record = (step: string, detail: string): void => {
    events.push({ step, detail });
  };

  // ① 立编组任务（草稿：暂不挂人 —— 留出「建档」那几步的记账载体）。
  const beforeMissions = new Set((host.getWorldState().missions ?? []).map((mission) => mission.id));
  host.dispatchCommand({
    type: 'mission.create',
    title: plan.missionTitle,
    unitIds: [],
    priority: DEFAULT_MISSION_PRIORITY,
    ...(plan.missionBrief ? { brief: plan.missionBrief } : {}),
  });
  const mission = (host.getWorldState().missions ?? []).find((item) => !beforeMissions.has(item.id));
  if (!mission) {
    record('mission.create', '未落地');
    return {
      status: 'failed',
      characterIds,
      unitIds,
      missionId: null,
      missionPhase: null,
      events,
      failedStep: 'mission.create',
      error: '立编组任务未落地：本进程没有 core 运行时接管这条命令 · 什么都没建出来',
    };
  }
  const missionId = mission.id;
  record('mission.create', missionId);
  checkpoint(
    host,
    missionId,
    `选队形：${plan.templateLabel}（来源：${TEMPLATE_SOURCE_LABEL[plan.templateSource]}${plan.templateSignals.length > 0 ? ` · 命中信号 ${plan.templateSignals.join('、')}` : ''}）· 队形：${plan.formation.summary}${plan.domainLabel ? ` · 行业模板：${plan.domainLabel}` : ''}`,
  );

  // ② 建档（每建一个记一条 —— 名册与战场单位同步长出来）。
  for (const member of plan.members) {
    const before = new Set(host.getWorldState().characters.map((character) => character.id));
    host.dispatchCommand({
      type: 'character.create',
      name: member.name,
      agentKind: member.agentKind,
      skinId: member.skinId,
      persona: member.persona,
    });
    const created = host.getWorldState().characters.find((character) => !before.has(character.id));
    if (!created) {
      record(`character.create:${member.name}`, '未落地');
      return {
        status: 'failed',
        characterIds,
        unitIds,
        missionId,
        missionPhase: mission.phase,
        events,
        failedStep: `character.create:${member.name}`,
        error: `建档「${member.name}」未落地：本进程没有 core 运行时接管这条命令 · 已建档 ${characterIds.length} 个角色真实存在，编组任务 ${missionId} 停在 ${mission.phase}`,
      };
    }
    characterIds.push(created.id);
    const unitId = `${CHARACTER_UNIT_ID_PREFIX}${created.id}`;
    unitIds.push(unitId);
    record(`character.create:${member.name}`, created.id);
    checkpoint(host, missionId, `建档：${member.name}（${member.roleLabel} · ${member.agentKind}）已进名册并上场`);
  }

  // ③ 派工：全队挂到这条编组任务上（草稿 → 待确认）。
  host.dispatchCommand({ type: 'mission.assign', missionId, unitIds: [...unitIds] });
  const assigned = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
  if (!assigned || (assigned.phase !== 'pending' && assigned.phase !== 'confirmed' && assigned.phase !== 'running')) {
    record('mission.assign', '未落地');
    return {
      status: 'failed',
      characterIds,
      unitIds,
      missionId,
      missionPhase: assigned?.phase ?? null,
      events,
      failedStep: 'mission.assign',
      error: `派工未落地：编组任务 ${missionId} 停在 ${assigned?.phase ?? '未知相位'}，未挂上全队（不回滚）`,
    };
  }
  record('mission.assign', `${unitIds.length} 个单位`);
  checkpoint(
    host,
    missionId,
    `派工：${plan.formation.seats.map((seat) => `${seat.roleLabel} ${seat.count}`).join(' + ')} 已挂到本编组任务`,
  );

  // ④ 护栏：随编组任务落进世界态（brief 里那两块），这里再记一条人话摘要。
  checkpoint(host, missionId, `护栏已装配：${renderTeamBootstrapGuardrailHumanLine(plan.guardrails)}`);

  // ⑤ 接单开工（confirm = decide + start 由 core 合并裁决）。
  host.dispatchCommand({ type: 'mission.confirm', missionId, decision: 'accept' });
  const confirmed = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
  const phase = confirmed?.phase ?? null;
  if (phase !== 'running' && phase !== 'confirmed') {
    record('mission.confirm', '未落地');
    return {
      status: 'failed',
      characterIds,
      unitIds,
      missionId,
      missionPhase: phase,
      events,
      failedStep: 'mission.confirm',
      error: `开工被 core 拒收 · 编组任务 ${missionId} 真实存在但停在 ${phase ?? '未知相位'}，未开工（不回滚）`,
    };
  }
  record('mission.confirm', phase);
  checkpoint(host, missionId, `开工：编组任务 ${missionId} 进入 ${phase}（接单即开工；确认者 ${plan.guardrails.approval.decidedBy}）`);

  return {
    status: 'succeeded',
    characterIds,
    unitIds,
    missionId,
    missionPhase: phase,
    events,
    failedStep: null,
    error: null,
  };
}

// ============================================================================
// 回执
// ============================================================================

export type BootstrapData = Readonly<Record<string, unknown>>;

function guardrailsData(plan: BootstrapPlan): Record<string, unknown> {
  return {
    timeout_ms: plan.guardrails.timeoutMs,
    budget_tokens: plan.guardrails.budgetTokens,
    max_rework_rounds: plan.guardrails.maxReworkRounds,
    max_output_events: plan.guardrails.maxOutputEvents,
    wip_limit: plan.guardrails.wipLimit,
    approval: {
      decided_by: plan.guardrails.approval.decidedBy,
      checkpoints: [...plan.guardrails.approval.checkpoints],
      escalation: plan.guardrails.approval.escalation,
    },
    template_extras: { ...plan.templateExtras },
    verification_commands: plan.teamContract.verificationCommands.map((item) => ({
      name: item.name,
      command: item.command,
    })),
    write_scope: {
      allowed_paths: [...plan.teamContract.writeScope.allowedPaths],
      forbidden_paths: [...plan.teamContract.writeScope.forbiddenPaths],
    },
  };
}

function planData(plan: BootstrapPlan): BootstrapData {
  return {
    status: 'planned',
    goal: plan.goal,
    template: plan.template,
    template_label: plan.templateLabel,
    template_source: plan.templateSource,
    template_source_label: TEMPLATE_SOURCE_LABEL[plan.templateSource],
    template_signals: [...plan.templateSignals],
    formation: {
      size: plan.formation.size,
      summary: plan.formation.summary,
      seats: plan.formation.seats.map((seat) => ({
        role: seat.role,
        role_label: seat.roleLabel,
        count: seat.count,
      })),
    },
    members: plan.members.map((member) => ({
      role: member.role,
      role_label: member.roleLabel,
      name: member.name,
      agent_kind: member.agentKind,
      skin_id: member.skinId,
      persona: member.persona,
      duty: member.duty,
    })),
    guardrails: guardrailsData(plan),
    mission_title: plan.missionTitle,
    events: [],
    idempotent_replay: false,
    next: {
      tool: 'stratix_team_bootstrap',
      args: { goal: plan.goal },
      hint: '把 confirm 改成 true 就按这份计划落盘（建档 ×N + 立编组 + 派工 + 接单开工）',
    },
  };
}

function buildData(
  plan: BootstrapPlan,
  outcome: BootstrapOutcome,
  host: McpHost,
): BootstrapData {
  const units = host.getWorldState().units;
  const characters = host.getWorldState().characters;
  return {
    ...planData(plan),
    status: outcome.status,
    characters: outcome.characterIds.map((id) => {
      const character = characters.find((item) => item.id === id);
      const unit = units.find((item) => item.characterId === id);
      return { id, name: character?.name ?? null, unit_id: unit?.id ?? null };
    }),
    mission_id: outcome.missionId,
    mission_phase: outcome.missionPhase,
    events: outcome.events.map((event) => ({ step: event.step, detail: event.detail })),
    failed_step: outcome.failedStep,
    error: outcome.error,
    idempotent_replay: false,
    next: {
      tool: 'stratix_registry',
      args: {},
      hint: '队伍已进名册 —— 用 stratix_registry 复核；用 stratix_task_assign 给某位成员派活',
    },
  };
}

// ============================================================================
// 工具注册项
// ============================================================================

/** 工具面：一句话 ⇒ 一支队（默认一键落盘；confirm=false = 零写计划面）。 */
export const teamBootstrapTool: ToolSpec = {
  name: 'stratix_team_bootstrap',
  domain: 'team',
  verb: 'bootstrap',
  // 清单位次：新增工具排在既有工具之后（既有工具的相对次序不变 —— 见 registry.ts 的排序口径）。
  order: 36.5,
  description: [
    '一句话建队向导（一键式）：给一句人话目标（例「修掉登录页的崩溃，你看着分工」），本工具自动选队形模板、',
    '组出「1 名编排者 + N 名工人 + 1 名复核者」并装配护栏默认值（超时 / 预算 / 审批 / 返修轮次 / 在制品上限），',
    '立一条带护栏合同的编组任务并接单开工 —— 生成的角色随即出现在名册与战场上，**可以接单**。',
    '何时用：外部 agent 要**一句话**拉起一支队伍（而不是一句句手工 stratix_character_create）。',
    '何时不用：只想看现有名册 —— 用 stratix_registry；只想看战场忙闲 —— 用 stratix_world_snapshot；',
    '只想建一个角色 —— 用 stratix_character_create；想要**先看计划再落盘**（两段式）—— 用 stratix_team_create。',
    '队形模板（四类，向导自动选）：按步骤来（顺序链）/ 几件事一起干（并行）/ 你看着分工（编排者-工人）/',
    '做完自己改到通过（评估-优化）；认不出 ⇒ 落**默认组合**（编排者-工人 + 评估-优化循环），',
    '回执里 template_source 如实标来源（explicit = 你指定的 / goal-signal = 从这句话里认出来的 /',
    'default-combined = 默认组合）。template 选填：显式指定时必须与句中信号一致（不一致就拒 —— 不悄悄换队伍）。',
    '护栏默认值：超时 / 预算 / 审批三档都可显式覆盖（timeout_ms / budget_tokens / approval_by），',
    '缺省引用既有事实源（评估-优化自循环的超时口径、编组任务 token 预算缺省）；',
    '审批确认者恒为**当前活跃 driver**（AGENT-LOOPS §3.5：合并进主干 / 超预算 / 超轮次三件事由副驾拍板，',
    '默认不等人类；没有活跃 driver 才升级给人）—— approval_by 只能与当前活跃 driver 一致。',
    '建队过程**逐步记进编组任务的检查点事件流**（建档 / 派工 / 护栏 / 开工）⇒ 看板可回放。',
    'confirm 缺省 **true** = 直接落盘；confirm=false = 零写（只回计划）。',
    'audit=true（审计干跑）：队形解析 / 前置守门 / 计划装配照常跑，但**不落盘** —— 不建编组任务 / 角色 /',
    '护栏装配，不进名册、不占在制，幂等台账不消耗；回执带 dry_run: true 标记（形状与 confirm=false 的',
    '计划面同一张计划）。探针 / 审计调用在共享实例上的**零残留**形态 —— 缺省 false 照旧真建，不做自动探测。',
    '硬前置（与界面向导同一套守门）：本项目要有**活跃 driver**（确认者）与**非空名册**。',
    '幂等：同一个 idempotencyKey 重复调用回放首次的**完整**终回执（不再建第二支队、不新增角色 / mission / program）；',
    '台账有界（32 条 FIFO，只淘汰已完成记录）。作用域 = **实例 id + 幂等键** —— 不同实例用同一个键各建各的，互不串回执。',
    '台账落点随宿主：挂了持久账的宿主（网关 / service）⇒ 账落在 <dataDir>/team-idempotency.json，**跨重启可恢复**；',
    '没有 dataDir 的宿主（stdio 等）⇒ 回落**进程级**内存台账（网关重启即清空，重启后同键会再建一队 —— ',
    '名册里会出现「…工人一」这种后缀名，工具描述不宣称跨重启）。',
    '同键的建队没走完（台账里是未决记录）⇒ 后续同键调用 fail-closed（不再建一队）；要真正重做请换键。',
    '错误：invalid_arguments（目标为空 / 超长 / 歧义句 / 模板与句中信号不一致 / 人数撑不起队形 / 名册为空 /',
    '名册已满）/ driver_not_active（本项目没有活跃 driver）/ internal_error。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      goal: {
        type: 'string',
        minLength: 1,
        maxLength: MAX_PREVIEW_GOAL_CODEPOINTS,
        description: `一句话目标（必填）。trim 后非空、≤ ${MAX_PREVIEW_GOAL_CODEPOINTS} 码点；队形与人数都从这句话里认。`,
      },
      template: {
        type: 'string',
        enum: [...TEMPLATE_CHOICES],
        description: '队形模板（选填）。缺省 = 从这句话里认；认不出落默认组合。显式指定时必须与句中信号一致。',
      },
      workerCount: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_TEAM_MEMBERS - 2,
        description: `干活的位（工人）数（选填）。缺省 = 句子里明说的人数 − 2 ⇒ 点名的职责数 ⇒ 模板缺省。`,
      },
      timeoutMs: {
        type: 'integer',
        minimum: 1000,
        maximum: 24 * 60 * 60 * 1000,
        description: '自循环单任务硬超时（毫秒，选填）。缺省 = 评估-优化自循环的既有超时口径。',
      },
      budgetTokens: {
        type: 'integer',
        minimum: 1000,
        maximum: 100_000_000,
        description: '自循环共享预算（token，选填）。缺省 = 编组任务 token 预算缺省（跨轮共享，不每轮重置）。',
      },
      approvalBy: {
        type: 'string',
        maxLength: 200,
        description: '审批拍板者（选填）。缺省 = 当前活跃 driver；显式给的名字必须与当前活跃 driver 一致（§3.5 单 driver）。',
      },
      confirm: {
        type: 'boolean',
        default: true,
        description: '是否落盘。缺省 true = 直接建队；false = 零写（只回计划）。',
      },
      audit: {
        type: 'boolean',
        default: false,
        description:
          '审计干跑开关（选填，缺省 false = 正常建队）。true：队形解析 / 前置守门 / 计划装配照常跑，'
          + '但**不落盘** —— 不建编组任务 / 角色 / 护栏装配，不进名册、不占在制，回执带 dry_run: true 标记；'
          + '幂等台账不消耗。探针 / 审计调用用这一档保证零残留。',
      },
      instanceId: {
        type: 'string',
        maxLength: 200,
        description: '项目实例 id（选填）。缺省 = 当前默认实例。',
      },
      idempotencyKey: {
        type: 'string',
        maxLength: 200,
        description: '幂等键（选填）。同一个键重复调用回放首次的完整终回执，不再建第二支队。作用域含实例 id（不同实例同键各建各的）。台账随宿主：挂了持久账的宿主跨重启可恢复；无 dataDir 的宿主仅进程级（重启后不保留）。',
      },
    },
    required: ['goal'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
  readOnly: false,
  argumentContract: 'goal 必填（≤ 200 码点，一句人话）；template / worker_count / timeout_ms / budget_tokens / approval_by / confirm / audit / instance_id / idempotency_key 选填。',
  handler: async (args, host) => {
    // —— 入参（形状与范围）——
    const goal = requireString(args, 'goal');
    const run = await runTeamBootstrap(host, {
      goal,
      template: optionalEnum(args, 'template', TEMPLATE_CHOICES),
      workerCount: optionalInteger(args, 'workerCount', { min: 1, max: MAX_TEAM_MEMBERS - 2 }),
      timeoutMs: optionalInteger(args, 'timeoutMs', { min: 1000, max: 24 * 60 * 60 * 1000 }),
      budgetTokens: optionalInteger(args, 'budgetTokens', { min: 1000, max: 100_000_000 }),
      approvalBy: optionalString(args, 'approvalBy'),
      confirm: optionalBoolean(args, 'confirm', true),
      audit: optionalBoolean(args, 'audit', false),
      instanceId: optionalString(args, 'instanceId') ?? DEFAULT_INSTANCE_ID,
      idempotencyKey: optionalString(args, 'idempotencyKey'),
    });
    return toToolResult({ ok: true, data: run.data });
  },
};

// ============================================================================
// 一次建队调用（工具 handler 与向导共用的组合入口）
// ============================================================================

/** 一次建队调用的入参（已过入参门的值；工具 handler 与 `stratix_team_wizard` 共用这一份）。 */
export interface TeamBootstrapRunInput {
  readonly goal: string;
  /** 队形模板（缺省 = 从这句话里认；认不出落默认组合）。 */
  readonly template?: BootstrapTemplateId;
  /**
   * 队形定死、不从句中认（向导用）：行业模板不改队形 ⇒ 句子里有没有别的建队方式信号都不影响，
   * 歧义句也不拒（向导替用户定了队形 —— 来源如实标 wizard-fixed）。缺省 false = 既有口径。
   */
  readonly formationLocked?: boolean;
  /** 工人数（显式给定 ⇒ 人数由它定，不从句子里认）。 */
  readonly workerCount?: number;
  readonly timeoutMs?: number;
  readonly budgetTokens?: number;
  readonly approvalBy?: string;
  readonly confirm: boolean;
  readonly instanceId: string;
  readonly idempotencyKey?: string;
  /**
   * 审计干跑（task_1798519307408_92）：true ⇒ 形照常做（队形解析 / 前置守门 / 计划装配照常跑），
   * 但**不落盘** —— 不立编组任务 / 不建档 / 不派工 / 不接单 / 不记检查点 / 不进幂等台账，
   * 回执带 `dry_run: true` 标记。缺省 false = 既有口径（默认行为一个字不变）。
   */
  readonly audit?: boolean;
  /** 向导注入的行业模板（本件单独调用 = undefined）。 */
  readonly domain?: TeamBootstrapDomain;
  /**
   * 发起这次建队的**工具名**（记进幂等账的意图段，审计用）。
   *
   * 缺省 = `stratix_team_bootstrap`；向导（`stratix_team_wizard`）经本件组合时显式传自己的名字 ——
   *   意图里写「谁占了这个键」要写**真的**那个（不然台账里的审计信息是假的）。
   */
  readonly tool?: string;
  /**
   * 终回执附加段（向导用）：建队写面走完后、写最终回执**之前**调用，返回要并进终回执的那一段。
   *
   * why 需要它：向导的 `program` 是**终回执的一部分** —— 首次调用成功时 program 已在回执里，
   *   幂等回放必须**原样带回** program / program_note（改前回放写「回放所以 program=null」，
   *   那是对调用方的谎：program 明明建过）。
   *   ⇒ 最外层组合必须**先**把 program 补齐、**再**让幂等账原子替换写最终回执。
   *
   * 缺省 = 不调用（`stratix_team_bootstrap` 单独调用时终回执就是它自己的形状，逐字不变）。
   */
  readonly finalizeExtra?: (data: BootstrapData) => Promise<Readonly<Record<string, unknown>>>;
}

/** 一次建队调用的结果：回执数据段 + 是否幂等回放（回放时不再建队、不派任何命令）。 */
export interface TeamBootstrapRunResult {
  readonly data: BootstrapData;
  readonly replayed: boolean;
}

/**
 * 句子里点名的职责（「负责 X 和 Y」）；解析层拒了但认得出成员的（如「做一个…队，负责设计和测试」被人数冲突拒），
 * 认出来的照用（与 resolveWorkerCount 对人数的口径一致：认得出来的不丢）；什么都认不出 = 没点名（不猜）。
 */
function goalDutiesOf(goal: string): readonly string[] {
  const parsed = parseTeamRequest(goal);
  const members = parsed.ok ? parsed.request.members : (parsed.members ?? []);
  return members.filter((member) => !member.generic).map((member) => member.role);
}

/**
 * 人数计划叠加行业模板的缺省职责（向导路径）：句子里点名的职责照旧优先，没点名才用模板缺省 ——
 * 来路逐项如实标（模板补位不冒充用户说的）；缺省职责多出工人数的截掉（编排者 / 复核者位不接行业缺省职责）。
 */
function withDomainDuties(plan: WorkerCountPlan, goal: string, domain: TeamBootstrapDomain): WorkerCountPlan {
  if (plan.duties.length > 0) return plan;
  const named = goalDutiesOf(goal);
  if (named.length > 0) {
    return { ...plan, duties: named, dutyOrigins: named.map(() => 'user-specified' as const) };
  }
  const defaults = domain.defaultDuties.slice(0, plan.workers);
  return {
    ...plan,
    duties: defaults,
    dutyOrigins: defaults.map(() => 'template-default' as const),
    note: `${plan.note}；职责取「${domain.label}」模板缺省（${defaults.length} 项）`,
  };
}

/**
 * 一次建队调用（队形选择 + 人数 + 前置守门 + 计划 + 可选写面）—— 工具 handler 与向导共用的**唯一**实现。
 *
 * why 抽成函数：`stratix_team_wizard`（M2-M1）要「组合」本件而不是再抄一份建队链 ——
 *   队形装配 / 拟名 / 护栏 / 写面 / 幂等台账都只在这里有一份，向导只注入行业模板与定死的队形。
 */
export async function runTeamBootstrap(host: McpHost, input: TeamBootstrapRunInput): Promise<TeamBootstrapRunResult> {
  const { goal, confirm, instanceId, idempotencyKey } = input;

  if (countCodePoints(goal) > MAX_PREVIEW_GOAL_CODEPOINTS) {
    throw new McpToolError('invalid_arguments', `目标超过 ${MAX_PREVIEW_GOAL_CODEPOINTS} 码点上限`, {
      hint: '写短一点，一句话说清建队方式与目标',
    });
  }

  // —— 幂等回放（写面才消耗台账；计划面不消耗；audit 干跑不读台账 —— 探针不吃真建回执）——
  //   作用域 = **实例 id + 幂等键**（不同实例用同一个键各建各的，互不串回执）。
  const scope: TeamIdempotencyScope | null = idempotencyKey !== undefined
    ? { instanceId, idempotencyKey }
    : null;
  const ledger = ledgerOf(host);
  if (scope !== null && confirm && input.audit !== true) {
    const existing = readLedger(ledger, scope);
    if (existing !== null) {
      if (existing.state === 'completed') {
        // 回放 = 原样再给一次首次的**完整**终回执（不新增角色 / mission / program）。
        return { data: { ...(existing.data ?? {}), idempotent_replay: true }, replayed: true };
      }
      // 未决（pending）⇒ fail-closed：终回执没落 = 状态不明 ⇒ 同键不得再建一队。
      throw new McpToolError(
        'internal_error',
        `幂等键「${scope.idempotencyKey}」在实例「${scope.instanceId}」上还有一条未决记录（建队没走完）· 不得再建一队`,
        { hint: '等首次调用收尾后重试；要真正重做请换一个 idempotencyKey' },
      );
    }
  }

  // —— 队形选择 + 人数 + 前置守门 + 计划 ——
  const choice: TemplateChoice = input.formationLocked
    ? { template: input.template ?? DEFAULT_TEMPLATE_ID, source: 'wizard-fixed', signals: [] }
    : resolveTemplate(goal, input.template);
  const driver = activeDriverOf(host, instanceId);
  if (!driver) {
    throw new McpToolError(
      'driver_not_active',
      '当前项目没有活跃 driver（确认者缺位）· 请先接管 driver 再建队',
      { hint: '用 stratix_driver_claim 接管本项目的驱动权后再建队' },
    );
  }
  if (input.approvalBy !== undefined && input.approvalBy !== driver) {
    throw new McpToolError(
      'invalid_arguments',
      `审批拍板者写的是「${input.approvalBy}」，但当前活跃 driver 是「${driver}」· 两者不一致`,
      { hint: '§3.5 单 driver：确认者恒是当前活跃 driver，不能自选 —— 改成本项目的活跃 driver 或不传' },
    );
  }
  const roster = rosterOf(host, instanceId);
  if (roster.length === 0) {
    throw new McpToolError(
      'invalid_arguments',
      '当前项目名册为空，没有可派生拟名的既有角色 · 请先建档一个角色',
      { hint: '用 stratix_character_create 建一个角色再建队（建队的硬前置，与界面向导同一套）' },
    );
  }
  const baseWorkerCount = resolveWorkerCount(goal, input.workerCount, choice.template);
  const workerCount = input.domain ? withDomainDuties(baseWorkerCount, goal, input.domain) : baseWorkerCount;
  const plan = buildPlan(
    host,
    instanceId,
    goal,
    choice.template,
    choice.source,
    choice.signals,
    workerCount,
    driver,
    agentKindFor(host, instanceId, driver),
    {
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
    },
    input.domain,
  );
  if (roster.length + plan.formation.size > MAX_CHARACTERS_PER_INSTANCE) {
    throw new McpToolError(
      'invalid_arguments',
      `名册 ${roster.length} + 本队 ${plan.formation.size} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}，建不下这个队`,
    );
  }

  // —— 审计干跑面（task_1798519307408_92）：形照常做，写面零命令 ——
  // 放在零写 / 写面分支**之前**：audit=true 时回执恒带 dry_run 旗标（confirm 同传 true/false 都不影响
  // 零写结果）。与 confirm=false 的零写计划面同一条出口、同一张计划，只多一枚旗标与一句干跑 next；
  // 不消耗幂等台账（台账只记真建队）。同一句入参，audit 与真建的计划装配结果逐字一致 ——
  // 战报的对照面（audit 开 vs 关）要的就是这个可比性。
  if (input.audit === true) {
    const guardrailsAudit = teamBootstrapGuardrailsAuditView(plan.guardrails);
    return {
      data: {
        ...planData(plan),
        dry_run: true,
        guardrails_audit: {
          dry_run: guardrailsAudit.dryRun,
          block: guardrailsAudit.block,
          human_line: guardrailsAudit.humanLine,
        },
        next: {
          tool: 'stratix_team_bootstrap',
          args: { goal: plan.goal, confirm: true },
          hint: 'audit 干跑回执：这是将要建出的队形（零残留）—— 去掉 audit 参数重发同一句 goal_text 才会真建',
        },
      },
      replayed: false,
    };
  }
  // —— 零写面 / 写面 ——
  if (!confirm) {
    // 零写面：**完全不落幂等账**（计划面不是一次建队 —— 不占键、不留 pending）。
    const data = planData(plan);
    return { data: await withFinalizeExtra(input, data), replayed: false };
  }

  // ① 先落 pending 意图（写失败 ⇒ **零副作用拒收**：一条命令都还没发出去）。
  if (scope !== null) {
    try {
      ledger.begin(scope, { tool: input.tool ?? 'stratix_team_bootstrap', goal });
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `幂等账写入失败（pending 意图没落盘）：${describeError(error)} · 本次建队零副作用拒收`,
        { hint: '查一下落盘目录是否可写；确认台账状态后再重试（换一个 idempotencyKey 也行）' },
      );
    }
  }

  // ② 建队（写面：立编组 → 建档 → 派工 → 检查点 → 接单开工）。
  const outcome = executeBootstrap(host, plan);
  let data = buildData(plan, outcome, host);

  // ③ 终回执附加段（向导的 program 在这里补齐）—— 必须在 finalize **之前**：
  //    program 是终回执的一部分 ⇒ 回放要原样带回它。
  data = await withFinalizeExtra(input, data);

  // ④ 原子替换写最终完整回执（写失败 ⇒ pending **保留** ⇒ 同键后续调用 fail-closed）。
  if (scope !== null) {
    try {
      ledger.finalize(scope, data);
    } catch (error) {
      throw new McpToolError(
        'internal_error',
        `幂等账完成写失败（pending 保留）：${describeError(error)} · 同键后续调用一律 fail-closed，不再建队`,
        { hint: '这次建队已经落地（查名册 / 编组任务）；修好落盘后同键可回放，不要换键重做' },
      );
    }
  }
  return { data, replayed: false };
}

/**
 * 终回执附加段（向导注入）。
 *
 * why 是**最外层组合**才能做的事：program 是建好队之后才建的（给一支没建成的队挂目标层编组 = 孤儿），
 *   而 program 又必须进**终回执**（回放要原样带回它）⇒ 只能在建队写面之后、终回执落账之前补。
 */
async function withFinalizeExtra(
  input: TeamBootstrapRunInput,
  data: BootstrapData,
): Promise<BootstrapData> {
  if (!input.finalizeExtra) return data;
  const extra = await input.finalizeExtra(data);
  return { ...data, ...extra };
}

/** 绑定 CLI：从活跃 driver 对应的名册角色读 kind，认不得回落 claude-code（与既有链同口径）。 */
function agentKindFor(host: McpHost, instanceId: string, driver: string): AgentKind {
  const roster = rosterOf(host, instanceId);
  const driverKind = roster.find((character) => character.name === driver)?.agentKind ?? null;
  return driverKind !== null && isBindableAgentKind(driverKind) ? driverKind : 'claude-code';
}
