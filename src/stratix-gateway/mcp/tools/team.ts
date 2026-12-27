/**
 * 文件职责：`stratix_team_create` —— **一句话建队**（M2 · docs/AGENT-LOOPS §2 / §3）的
 *   **服务端 MCP 工具面**：一句人话目标 ⇒ 自动选队形模板 ⇒ 批量生成角色 ⇒ 落一条带护栏合同的
 *   编组任务 ⇒ 队伍随即在 MCP 注册表与看板里可见，且生成的角色**可接单**。
 *
 * ============ 这件工具做什么 ============
 *   一句话（goal）→ 队形模板（formation）→ 队形成员（名字 / 人设 / 绑定 CLI）→ 建档 ×N
 *   → 立一条编组任务（brief 带护栏合同块）→ 接单开工 ⇒ 名册、世界态、看板三面同时可见。
 *
 * ============ 两条生成路径（为什么不是一条）============
 *   · **四类向导模板**（顺序链 / 并行 / 编排者-工人 / 评估-优化）：**由既有生成链产出**
 *     （app/services/team-preview-service.ts）—— 队形解析 / 拟名 / 人设 / 护栏 / plannedCommands
 *     一个字都不在这里重写。本工具只做三件事：把「一句话」翻译成队形模板 id、把 MCP 宿主
 *     适配成该服务要的三个写面端口、把回执翻译成 snake_case。
 *   · **缺省三件套**（实现 / 复核 / 副驾 = 工人 + 复核者 + 编排者）：**本文件自带一份最小生成路径**。
 *     why 不复用既有链：既有链的队形**只能**由意图匹配器从句子里认（认不出 ⇒ no-template-match），
 *     表达不了「认不出 ⇒ 落缺省三件套」这一档。扩既有链要改 `src/app/services/team-*.ts`
 *     —— **超出本单合同写范围**（已按合同修订回路提问，未获回执 ⇒ 不硬写）。
 *     ⇒ 这一档在 MCP 工具面自带一份最小实现；四类向导模板**仍走既有链**（不重写）。
 *     两条路径的**命名口径与角色职责句逐字一致**（守卫钉住，见 `__tests__/team-build.test.ts`）。
 *
 * ============ 零写 / 写面 ============
 *   `confirm: false`（缺省）⇒ **零写**：只产出计划（队形 / 成员 / 护栏 / 将要派发的命令）。
 *   `confirm: true` ⇒ 才按计划逐字执行（建档 × N + 立编组 + 接单开工）。
 *   why 不做成两件工具：计划是**确定性**的（同一句话 + 同一名册 ⇒ 同一份计划），
 *     调用方可以先 `confirm=false` 看计划、再 `confirm=true` 落盘，两次各自重新规划即可 ——
 *     不必在工具面外挂一个跨调用的预览 id 存储（那会引入新的状态源）。
 *
 * ============ 硬前置（如实说清，不假装零前置）============
 *   建队要有一个**活跃 driver**（确认者）与**非空名册**（拟名查重 + 绑定 CLI 继承）
 *   —— 与 HUD 向导同一套守门，不是本工具另加的。
 *
 * 禁止事项：
 *   1. 绕过 core 总线直接写状态 —— 建档 / 立编组 / 开工全走既有 HudCommand；
 *   2. 编造护栏数值 —— 数值与验收命令全部由既有事实源产出（task-engine / core 门禁表）；
 *   3. 编造 id —— 建档 / 立编组没落地就如实报错，不回一个假的 id；
 *   4. 把「认不出模板」当失败硬拒 —— 认不出落**缺省三件套**（并在回执里标出来源）。
 *
 * @since task_1797772802273_4（R5 片一 · 服务端 MCP 工具面「一句话建队」）。
 */

import { DEFAULT_MISSION_PRIORITY, type MissionBrief } from '@stratix-rts/task-engine';

import {
  defaultTeamGuardrailContract,
  renderTeamGuardrailBlock,
  renderTeamGuardrailHumanLine,
} from '../../../app/services/team-guardrail-contract';
import {
  matchTeamIntent,
  teamTemplateSpec,
  type TeamTemplateId,
} from '../../../app/services/team-intent-matcher';
import {
  createTeamPreviewService,
  MAX_PREVIEW_GOAL_CODEPOINTS,
  TEAM_GUARDRAIL_FACTS,
  TeamPreviewError,
  teamRoleLabel,
  type TeamPreview,
  type TeamPreviewService,
} from '../../../app/services/team-preview-service';
import { MAX_TEAM_MEMBERS, parseTeamRequest } from '../../../app/services/team-request-parser';
import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { validateCharacterName } from '../../../core/character/name';
import { CHARACTER_UNIT_ID_PREFIX } from '../../../core/character/unit-projection';
import { scopeOf } from '../../../core/project/entity-scope';
import { SKIN_IDS } from '../../../core/theme/skin-registry';
import { DEFAULT_INSTANCE_ID, isBindableAgentKind, type AgentKind } from '../../../core/types';
import { countCodePoints, optionalBoolean, optionalEnum, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

// ============================================================================
// 队形目录
// ============================================================================

/** 缺省三件套的模板 id（实现 / 复核 / 副驾 = 工人 + 复核者 + 编排者）。 */
const TRIO_TEMPLATE_ID = 'implement-review-copilot';

/** 队形模板 id（MCP 面的队形目录）。 */
type FormationTemplateId = TeamTemplateId | typeof TRIO_TEMPLATE_ID;

/** 对外的队形选择词表（`auto` = 从这句话里认；认不出 ⇒ 缺省三件套）。 */
const FORMATION_CHOICES = [
  'auto',
  TRIO_TEMPLATE_ID,
  'step-by-step',
  'parallel',
  'orchestrator-workers',
  'evaluator-optimizer',
] as const;

/** 四类向导模板（走既有生成链的那一档）。 */
const WIZARD_TEMPLATE_IDS: readonly TeamTemplateId[] = [
  'step-by-step',
  'parallel',
  'orchestrator-workers',
  'evaluator-optimizer',
];

/** 队形来源标注（如实说清队形是怎么来的 —— 「说了算了」是本仓反复点名的缺口）。 */
type FormationSource = 'explicit' | 'goal-signal' | 'default-trio';

/** 队形来源的人话标签（回执里给调用方看）。 */
const FORMATION_SOURCE_LABEL: Readonly<Record<FormationSource, string>> = Object.freeze({
  explicit: '调用方指定',
  'goal-signal': '从这句话里认出来的',
  'default-trio': '默认三件套（这句话里没认出建队方式）',
});

// ============================================================================
// 幂等台账（有界）
// ============================================================================

/**
 * 幂等台账条数上限。
 *
 * why 有界：agent 会重试同一句建队指令 —— 没有台账，重试就会**再建一支队**（拟名带后缀，
 * 名册里多出「工人一一」这种怪名字）。台账按 FIFO 淘汰，满了丢最老的一条。
 */
const MAX_IDEMPOTENCY_RECORDS = 32;

/**
 * 幂等台账（key → 首次回执的数据段）。
 *
 * **作用域 = 进程内**（网关重启即清空）—— 这是台账的边界，不是它的 bug：
 *   本单不新增任何存储面（护栏合同落既有 mission brief），台账也就不落盘。
 *   ⇒ 重启后同一个 idempotency_key 会**再建一队**（拟名带「一」后缀，名册里多出「工人一」这种名字）。
 *   工具描述里已如实写明这条边界（不拿「幂等」两个字了事）；跨重启幂等留给后续切片（需接持久面）。
 */
const idempotencyRecords = new Map<string, Record<string, unknown>>();

/**
 * 台账写入 + 淘汰（满了丢最老的一条 ⇒ 内存有界）。
 *
 * why 先删后插：Map 的插入序即写入序 ⇒ `keys().next()` 拿到的就是最老的一条。
 */
function rememberIdempotency(key: string, data: Record<string, unknown>): void {
  idempotencyRecords.delete(key);
  idempotencyRecords.set(key, data);
  while (idempotencyRecords.size > MAX_IDEMPOTENCY_RECORDS) {
    const oldest = idempotencyRecords.keys().next();
    if (oldest.done) break;
    idempotencyRecords.delete(oldest.value);
  }
}

// ============================================================================
// 计划形状（两条生成路径共用）
// ============================================================================

/** 队形成员位。 */
interface TeamPlanMember {
  readonly role: string;
  readonly roleLabel: string;
  readonly name: string;
  readonly agentKind: AgentKind;
  /** 皮肤资源键（渲染侧染色用；按名册现状 + 名额序确定性轮转，与既有链同口径）。 */
  readonly skinId: string;
  readonly persona: string;
  /** 职责来源（用户点名的 vs 模板补位的）。 */
  readonly dutySource: 'user-specified' | 'template-default';
}

/** 护栏（数值与命令全部引用既有事实源）。 */
interface TeamPlanGuardrails {
  readonly verificationStopCondition: string;
  readonly maxReworkRounds: number;
  readonly timeoutMs: number;
  readonly maxOutputEvents: number;
  readonly wipLimit: number;
  readonly singleDriver: true;
  readonly confirmedBy: string;
  readonly haltEndpoint: string;
  readonly verificationCommands: readonly { readonly name: string; readonly command: string }[];
  readonly writeScope: { readonly allowedPaths: readonly string[]; readonly forbiddenPaths: readonly string[] };
}

/** 一份建队计划（两条生成路径的共同产物）。 */
interface TeamPlan {
  /** 目标句（trim 后；两条路径共用同一份 —— 回执要能说清「建的是哪个队」）。 */
  readonly goal: string;
  readonly template: string;
  readonly templateLabel: string;
  readonly formation: {
    readonly size: number;
    readonly summary: string;
    readonly seats: readonly { readonly role: string; readonly roleLabel: string; readonly count: number }[];
  };
  readonly members: readonly TeamPlanMember[];
  readonly guardrails: TeamPlanGuardrails;
  readonly plannedCommands: readonly { readonly key: string; readonly command: string }[];
  /** 编组任务 brief（写面立任务时逐字带上 ⇒ 护栏合同落进世界态，事后读得回）。 */
  readonly missionBrief?: MissionBrief;
}

/** 写面结局（两条生成路径的共同形状）。 */
interface BuildOutcome {
  readonly status: 'succeeded' | 'failed';
  readonly characterIds: readonly string[];
  readonly missionId: string | null;
  readonly missionPhase: 'running' | 'confirmed' | 'pending' | null;
  readonly failedKey: string | null;
  readonly error: string | null;
}
// ============================================================================
// 缺省三件套：MCP 面的**最小**生成路径（合同未授权扩既有生成链时的本地档）
// ============================================================================

/**
 * 三件套的队形规格（人话说明 / 约束句 / 停止条件追加句 / 模板特有护栏）。
 *
 * why 在本文件而不是既有链：既有链的队形只能由意图匹配器从句子里认（认不出 ⇒ no-template-match），
 *   表达不了「认不出 ⇒ 落缺省三件套」这一档；扩既有链要改 `src/app/services/team-*.ts`
 *   —— 超出本单合同写范围（已按合同修订回路提问，未获回执 ⇒ 不硬写）。
 */
const TRIO_SPEC = Object.freeze({
  label: '实现/复核/副驾三件套（一名编排者 + 一名工人 + 一名复核者）',
  summary: '三件套：一名编排者 + 一名工人 + 一名复核者',
  elasticSummary: (workerCount: number): string =>
    `三件套：一名编排者 + ${workerCount} 名工人 + 一名复核者`,
  constraint:
    '三件套：编排者拆解目标、派工与汇总；工人实施；复核者独立复核，不通过则带差异返修，达上限转副驾确认',
  verificationNote: '三件套里复核者以真实验证结论为准，未过则带差异返修，不得口头放行。',
  reviewStopPolicy: '复核者独立复核：不通过带差异返修，达最大返修轮次转副驾确认',
});

/**
 * 角色职责句（进 persona）。
 *
 * why 这里有一份而既有链也有一份：既有链那三句是**模块私有**常量，本面不能 import ⇒
 *   逐字对齐同一口径（守卫钉住：同一目标下两条路径的职责句逐字相同）。
 */
const ROLE_DUTY: Readonly<Record<'orchestrator' | 'worker' | 'reviewer', string>> = Object.freeze({
  orchestrator: '负责拆解目标、派工与汇总',
  worker: '负责执行分配的子工作',
  reviewer: '负责按验收标准独立复核产出',
});

/** 中文序号（多工人位命名用）。 */
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;

/** 目标 → 名字词根：取前 8 码点、去掉命名裁决面拒收的收尾标点（与既有链同口径）。 */
function goalRoot(goal: string): string {
  const root = Array.from(goal.trim()).slice(0, 8).join('');
  return root.replace(/[。.,，、!！?？:：;；\s]+$/u, '') || '建队';
}

/**
 * 拟建档名唯一化：与名册大小写不敏感冲突时加中文序号后缀（≤10 次仍撞 ⇒ 返回 null）。
 * why 预览期就算：确认执行才撞名会半途失败；计划里给的名 = 落库后的名。
 */
function dedupeName(candidate: string, taken: ReadonlySet<string>): string | null {
  let name = candidate;
  for (let i = 0; i <= ORDINALS.length; i += 1) {
    if (!taken.has(name.toLowerCase())) return name;
    if (i === ORDINALS.length) return null;
    name = `${candidate}${ORDINALS[i]}`;
  }
  return null;
}

/** 名册（按副本过滤到本项目；与既有链同口径）。 */
function rosterOf(host: McpHost, instanceId: string): readonly { id: string; name: string; agentKind: string | null }[] {
  const world = host.getWorldStateForInstance?.(instanceId) ?? host.getWorldState();
  const scope = scopeOf(instanceId);
  return world.characters
    .filter((character) => scopeOf(character.instanceId ?? null) === scope)
    .map((character) => ({ id: character.id, name: character.name, agentKind: character.agentKind ?? null }));
}

/** 活跃 driver（确认者；缺省 = 内置副驾 ui-copilot，与既有 driver 注册表同口径）。 */
function activeDriverOf(host: McpHost, instanceId: string): string | null {
  return host.drivers?.get(instanceId)?.driver ?? null;
}

/**
 * 三件套的人数（工人位数）—— 人数与职责都写在**目标句**里（「三人队」「负责前端」）。
 *
 * 口径（与既有链同款）：
 *   · 用户**明说**人数 ⇒ 队形总人数逐字等于它 ⇒ 工人位 = 总人数 − 固定两位（编排者 + 复核者）；
 *   · 只点职责 ⇒ 职责数 = 工人位数；
 *   · 都没说 ⇒ 一名工人（缺省三件套的最小完整取值）；
 *   · 人数撑不起固定两位 ⇒ **拒**（不硬凑一个空壳队）。
 */
function trioWorkerCount(goal: string): number {
  const parsed = parseTeamRequest(goal);
  const headcount = parsed.ok ? parsed.request.headcount : null;
  const duties = parsed.ok
    ? parsed.request.members.filter((member) => !member.generic).length
    : 0;
  const explicit = headcount !== null && parsed.ok && parsed.request.headcountBasis === 'explicit';
  if (explicit) {
    const applied = Math.min(headcount, MAX_TEAM_MEMBERS);
    const workers = applied - 2;
    if (workers < 1) {
      throw new McpToolError(
        'invalid_arguments',
        `三件套至少要 3 人（编排者 1 + 工人 1 + 复核者 1）· 你说了 ${headcount} 人，建不出这个队形`,
        { hint: '把人数说清楚，或换个建队方式' }
      );
    }
    return workers;
  }
  if (duties > 0) {
    return Math.min(duties, MAX_TEAM_MEMBERS - 2);
  }
  return 1;
}

/**
 * 缺省三件套的**计划**（零写那一面；写面按它逐字执行）。
 *
 * 数值与命令全部引用既有事实源（TEAM_GUARDRAIL_FACTS / defaultTeamGuardrailContract）；
 * 拟名与既有链同口径（goalRoot + 角色标签 + 中文序号 + 名册查重 + core 命名裁决面）。
 */
function planTrio(host: McpHost, goalRaw: string, instanceId: string): TeamPlan {
  const goal = goalRaw.trim();
  const roster = rosterOf(host, instanceId);
  if (roster.length === 0) {
    throw new McpToolError(
      'invalid_arguments',
      '当前项目名册为空，没有可派生拟名的既有角色 · 请先建档一个角色',
      { hint: '用 stratix_character_create 建一个角色再建队（建队的硬前置，与界面向导同一套）' }
    );
  }
  const driver = activeDriverOf(host, instanceId);
  if (!driver) {
    throw new McpToolError(
      'driver_not_active',
      '当前项目没有活跃 driver（确认者缺位）· 请先接管 driver 再建队',
      { hint: '用 stratix_driver_claim 接管本项目的驱动权后再建队' }
    );
  }
  const workerCount = trioWorkerCount(goal);
  const size = workerCount + 2;
  if (roster.length + size > MAX_CHARACTERS_PER_INSTANCE) {
    throw new McpToolError(
      'invalid_arguments',
      `名册 ${roster.length} + 本队 ${size} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}，建不下这个队`
    );
  }

  // 职责（用户点名的职责词进 persona；parser 兜底补的通用成员如实标 generic）。
  const parsed = parseTeamRequest(goal);
  const namedDuties = parsed.ok
    ? parsed.request.members.filter((member) => !member.generic).map((member) => member.role)
    : [];

  // 队形：编排者 1 + 工人 N + 复核者 1（顺序即建档顺序）。
  const seats: readonly { role: 'orchestrator' | 'worker' | 'reviewer'; label: string; count: number }[] = [
    { role: 'orchestrator', label: teamRoleLabel('orchestrator'), count: 1 },
    { role: 'worker', label: teamRoleLabel('worker'), count: workerCount },
    { role: 'reviewer', label: teamRoleLabel('reviewer'), count: 1 },
  ];

  // 拟名：词根 = 目标前 8 码点；与名册查重 + 后缀化；全员过 core 命名裁决面。
  const root = goalRoot(goal);
  const taken = new Set(roster.map((character) => character.name.toLowerCase()));
  const planned: { role: 'orchestrator' | 'worker' | 'reviewer'; label: string; name: string }[] = [];
  for (const seat of seats) {
    for (let i = 0; i < seat.count; i += 1) {
      const suffix = seat.count > 1 ? ORDINALS[i] ?? '' : '';
      planned.push({
        role: seat.role,
        label: seat.label,
        name: dedupeName(`${root}${seat.label}${suffix}`, taken) ?? '',
      });
    }
  }
  for (const member of planned) {
    if (!member.name) {
      throw new McpToolError(
        'invalid_arguments',
        `目标词根「${root}」的拟名后缀空间耗尽（10 个候选全撞名）· 请换一个说法`
      );
    }
    const verdict = validateCharacterName(member.name);
    if (!verdict.ok) {
      throw new McpToolError(
        'invalid_arguments',
        `拟名「${member.name}」过不了建档命名规则（${verdict.code}）· 请换一个目标说法`,
        { hint: '换不含禁词/版本号的目标说法' }
      );
    }
  }

  // 绑定 CLI：从活跃 driver 对应的名册角色读 kind，认不得回落 claude-code（与既有链同口径）。
  const driverKind = roster.find((character) => character.name === driver)?.agentKind ?? null;
  const agentKind: AgentKind =
    driverKind !== null && isBindableAgentKind(driverKind) ? driverKind : 'claude-code';

  // 职责落位：用户点名的职责先落在**工人位**（干活的就是工人），名额不够再落到其余角色位。
  const dutySlots: (string | null)[] = planned.map(() => null);
  let cursor = 0;
  for (let i = 0; i < dutySlots.length && cursor < namedDuties.length; i += 1) {
    if (planned[i]?.role === 'worker') {
      dutySlots[i] = namedDuties[cursor] ?? null;
      cursor += 1;
    }
  }
  for (let i = 0; i < dutySlots.length && cursor < namedDuties.length; i += 1) {
    if (dutySlots[i] === null) {
      dutySlots[i] = namedDuties[cursor] ?? null;
      cursor += 1;
    }
  }

  const summary = TRIO_SPEC.elasticSummary(workerCount);
  const hasNamedDuty = namedDuties.length > 0;
  const members: TeamPlanMember[] = planned.map((member, i) => {
    const duty = dutySlots[i] ?? null;
    const dutyClause = duty
      ? `职责：${duty}（用户指定）。`
      : (hasNamedDuty ? '职责：通用成员（用户未点名，按模板补位）。' : '');
    return {
      role: member.role,
      roleLabel: member.label,
      name: member.name,
      agentKind,
      skinId: SKIN_IDS[(roster.length + i) % SKIN_IDS.length],
      persona: `【${member.label}】围绕目标「${goal}」按「${TRIO_SPEC.label}」模板协作：${ROLE_DUTY[member.role]}。队形：${summary}。${dutyClause}`,
      dutySource: duty ? 'user-specified' : 'template-default',
    };
  });

  // §3 护栏：共有项（数值全部引用既有常量）+ 三件套特有条目 + 护栏合同（落进编组任务 brief）。
  const contract = defaultTeamGuardrailContract();
  const guardrails: TeamPlanGuardrails = {
    verificationStopCondition: `${TEAM_GUARDRAIL_FACTS.verificationStopCondition}${TRIO_SPEC.verificationNote}`,
    maxReworkRounds: TEAM_GUARDRAIL_FACTS.maxReworkRounds,
    timeoutMs: TEAM_GUARDRAIL_FACTS.timeoutMs,
    maxOutputEvents: TEAM_GUARDRAIL_FACTS.maxOutputEvents,
    wipLimit: TEAM_GUARDRAIL_FACTS.wipLimit,
    singleDriver: TEAM_GUARDRAIL_FACTS.singleDriver,
    confirmedBy: driver,
    haltEndpoint: TEAM_GUARDRAIL_FACTS.haltEndpoint,
    verificationCommands: contract.verificationCommands,
    writeScope: contract.writeScope,
  };

  // 护栏合同落盘块：人话一行 + 机器一行（JSON）—— 落进编组任务 brief ⇒ 事后从世界态读得回。
  const guardrailBlock = renderTeamGuardrailBlock(contract);
  const guardrailHumanLine = renderTeamGuardrailHumanLine(contract);

  // 编组任务 brief：护栏合同块落在 constraints 里 ⇒ 编组任务落进世界态后读得回。
  const missionBrief: MissionBrief = {
    requirements: `围绕目标「${goal}」按「${TRIO_SPEC.label}」模板完成实现：${summary}。`,
    acceptance: `${guardrails.verificationStopCondition} 验收命令（${contract.verificationCommands.length} 条）：${contract.verificationCommands.map((item) => item.name).join(' / ')} —— 逐条 exit 0 才算通过。`,
    deliverables: `${members.length} 个新角色档案（${members.map((member) => member.name).join('、')}）+ 一条指派给全队的父任务。`,
    constraints: `确认前零写；确认由活跃 driver ${driver} 执行；队形：${summary}；${TRIO_SPEC.constraint}；${TRIO_SPEC.reviewStopPolicy}；返修 ≤${guardrails.maxReworkRounds} 轮（达上限转副驾确认）；超时 ${guardrails.timeoutMs}ms 与输出事件 ≤${guardrails.maxOutputEvents} 跨轮共享；在制品 ≤${guardrails.wipLimit}；可经 ${guardrails.haltEndpoint} 一键停止。${guardrailHumanLine}\n${guardrailBlock}`,
  };

  const plannedCommands = [
    ...members.map((member, i) => ({
      key: `character.create#${i + 1}`,
      command: 'character.create' as const,
    })),
    { key: 'mission.create', command: 'mission.create' as const },
  ];

  return {
    goal,
    template: TRIO_TEMPLATE_ID,
    templateLabel: TRIO_SPEC.label,
    formation: {
      size,
      summary,
      seats: seats.map((seat) => ({ role: seat.role, roleLabel: seat.label, count: seat.count })),
    },
    members,
    guardrails,
    plannedCommands,
    missionBrief,
  };
}
// ============================================================================
// 宿主适配：MCP 端口 → 既有预览服务的三个写面端口（四类向导模板那一档）
// ============================================================================

/**
 * 把 MCP 宿主（core 总线 + 世界态）适配成既有预览服务要的三个写面端口。
 *
 * why 适配而不是新写一套：既有生成链（队形 / 拟名 / 人设 / 护栏 / plannedCommands）已经跑过
 *   四轮真机与守卫 —— 另写一份必然漂。这里只把「MCP 侧的 core 总线」翻译成那三个窄口。
 *
 * 写面全部是**既有 HudCommand**（character.create / mission.create / mission.confirm）——
 *   落库、名册投影、战场单位投影、相位机全由 core 裁决，MCP 侧不自己写状态。
 */
function createPlannerForHost(host: McpHost): TeamPreviewService {
  return createTeamPreviewService({
    characters: {
      createCharacter: (input) => {
        const before = new Set(host.getWorldState().characters.map((character) => character.id));
        host.dispatchCommand({
          type: 'character.create',
          name: input.name,
          agentKind: input.agentKind,
          skinId: input.skinId,
          ...(input.persona ? { persona: input.persona } : {}),
        });
        // 建档即上场：core 在同一次 setState 里把角色投影成战场单位（core/character/unit-projection.ts）。
        const created = host.getWorldState().characters.find((character) => !before.has(character.id));
        if (!created) {
          return { ok: false, code: 'character-not-landed' };
        }
        return { ok: true, character: { id: created.id, name: created.name } };
      },
    },
    missions: {
      createMission: (input) => {
        const before = new Set((host.getWorldState().missions ?? []).map((mission) => mission.id));
        host.dispatchCommand({
          type: 'mission.create',
          title: input.title,
          unitIds: [...input.unitIds],
          priority: input.priority ?? DEFAULT_MISSION_PRIORITY,
          ...(input.brief ? { brief: input.brief } : {}),
        });
        const created = (host.getWorldState().missions ?? []).find((mission) => !before.has(mission.id));
        return created ? { id: created.id } : null;
      },
      decideMission: (missionId, _decision) => {
        host.dispatchCommand({ type: 'mission.confirm', missionId, decision: 'accept' });
        const mission = (host.getWorldState().missions ?? []).find((item) => item.id === missionId);
        if (!mission) return null;
        // 相位没动 ⇒ core 拒了这次接单（如实返 null，让上层记「开工被拒」而不是编造 running）。
        if (mission.phase !== 'running' && mission.phase !== 'confirmed') return null;
        return { id: mission.id, phase: mission.phase };
      },
    },
    getContext: (instanceId) => {
      // 名册与 driver 都按**本项目**读：按副本取数（宿主有那口时）否则回落当前世界态。
      const world = host.getWorldStateForInstance?.(instanceId) ?? host.getWorldState();
      return {
        characters: world.characters,
        activeDriver: host.drivers?.get(instanceId)?.driver ?? null,
      };
    },
  });
}

// ============================================================================
// 错误翻译
// ============================================================================

/**
 * 既有生成链的拒因 → MCP 错误码。
 *
 * why 这么分：driver 缺位 / 确认者不符是**另一类**（换个动作能解：接管驱动权），
 *   其余是**入参 / 队形**问题（改参数能解）—— 模型据此决定「换动作」还是「改参数」。
 */
function toMcpError(error: unknown): McpToolError {
  if (!(error instanceof TeamPreviewError)) {
    return new McpToolError(
      'internal_error',
      error instanceof Error ? error.message : String(error),
      { hint: '查服务端日志确认 core 运行时是否异常' }
    );
  }
  if (error.code === 'no-driver' || error.code === 'driver-mismatch') {
    return new McpToolError('driver_not_active', error.message, {
      hint: error.suggestion ?? '用 stratix_driver_claim 接管本项目的驱动权后再建队',
    });
  }
  return new McpToolError('invalid_arguments', error.message, {
    hint: error.suggestion ?? undefined,
    details: { reason: error.code },
  });
}

// ============================================================================
// 计划与回执
// ============================================================================

/** 既有预览（零写那一面）→ 统一计划形状。 */
function planFromPreview(preview: TeamPreview): TeamPlan {
  // 编组任务 brief（既有链生成的那一份；护栏合同块就在它的 constraints 里）。
  const missionCommand = preview.plannedCommands.find((command) => command.command === 'mission.create');
  const brief = (missionCommand?.payload.brief ?? undefined) as MissionBrief | undefined;
  return {
    goal: preview.goal,
    template: preview.template,
    templateLabel: preview.templateLabel,
    formation: {
      size: preview.formation.size,
      summary: preview.formation.summary,
      seats: preview.formation.seats.map((seat) => ({
        role: seat.role,
        roleLabel: seat.roleLabel,
        count: seat.count,
      })),
    },
    members: preview.members.map((member) => ({
      role: member.role,
      roleLabel: member.roleLabel,
      name: member.name,
      agentKind: member.agentKind,
      skinId: member.skinId,
      persona: member.persona,
      dutySource: member.dutySource.origin,
    })),
    guardrails: {
      verificationStopCondition: preview.guardrails.verificationStopCondition,
      maxReworkRounds: preview.guardrails.maxReworkRounds,
      timeoutMs: preview.guardrails.timeoutMs,
      maxOutputEvents: preview.guardrails.maxOutputEvents,
      wipLimit: preview.guardrails.wipLimit,
      singleDriver: preview.guardrails.singleDriver,
      confirmedBy: preview.guardrails.confirmedBy,
      haltEndpoint: preview.guardrails.haltEndpoint,
      verificationCommands: preview.guardrails.verificationCommands.map((item) => ({
        name: item.name,
        command: item.command,
      })),
      writeScope: {
        allowedPaths: [...preview.guardrails.writeScope.allowedPaths],
        forbiddenPaths: [...preview.guardrails.writeScope.forbiddenPaths],
      },
    },
    plannedCommands: preview.plannedCommands.map((command) => ({
      key: command.key,
      command: command.command,
    })),
    missionBrief: brief,
  };
}

/** 回执的数据段（snake_case，与既有工具的载荷风格一致）。 */
type TeamBuildData = Readonly<Record<string, unknown>>;

/** 计划 → 回执数据段（零写那一面：计划 + 护栏合同 + 将要派发的命令）。 */
function planData(
  plan: TeamPlan,
  template: FormationTemplateId,
  source: FormationSource
): TeamBuildData {
  return {
    status: 'planned',
    goal: plan.goal,
    template,
    template_label: plan.templateLabel,
    template_source: source,
    template_source_label: FORMATION_SOURCE_LABEL[source],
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
      duty_source: member.dutySource,
    })),
    guardrails: {
      verification_stop_condition: plan.guardrails.verificationStopCondition,
      wip_limit: plan.guardrails.wipLimit,
      max_rework_rounds: plan.guardrails.maxReworkRounds,
      timeout_ms: plan.guardrails.timeoutMs,
      max_output_events: plan.guardrails.maxOutputEvents,
      single_driver: plan.guardrails.singleDriver,
      confirmed_by: plan.guardrails.confirmedBy,
      halt_endpoint: plan.guardrails.haltEndpoint,
      verification_commands: plan.guardrails.verificationCommands.map((item) => ({
        name: item.name,
        command: item.command,
      })),
      write_scope: {
        allowed_paths: [...plan.guardrails.writeScope.allowedPaths],
        forbidden_paths: [...plan.guardrails.writeScope.forbiddenPaths],
      },
    },
    planned_commands: plan.plannedCommands.map((command) => ({
      key: command.key,
      command: command.command,
    })),
    idempotent_replay: false,
    next: {
      tool: 'stratix_team_create',
      args: { goal: plan.goal, confirm: true },
      hint: '把 confirm 改成 true 就按这份计划落盘（建档 + 立编组 + 接单开工）',
    },
  };
}

/** 落盘后的回执数据段（写面：角色 id / 战场单位 id / 编组任务 id / 相位）。 */
function buildData(
  plan: TeamPlan,
  template: FormationTemplateId,
  source: FormationSource,
  outcome: BuildOutcome,
  host: McpHost
): TeamBuildData {
  const units = host.getWorldState().units;
  const characters = host.getWorldState().characters;
  return {
    ...planData(plan, template, source),
    status: outcome.status,
    characters: outcome.characterIds.map((id) => {
      const character = characters.find((item) => item.id === id);
      const unit = units.find((item) => item.characterId === id);
      return { id, name: character?.name ?? null, unit_id: unit?.id ?? null };
    }),
    mission_id: outcome.missionId,
    mission_phase: outcome.missionPhase,
    failed_key: outcome.failedKey,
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
// 队形解析：一句话 ⇒ 队形模板（两条生成路径的共同入口）
// ============================================================================

/** 队形解析结果：模板 + 来源 + 走哪条生成路径。 */
interface FormationChoice {
  readonly template: FormationTemplateId;
  readonly source: FormationSource;
  /** 生成路径：向导模板走既有生成链；缺省三件套走本文件的最小路径。 */
  readonly path: 'wizard' | 'trio';
}

/**
 * 一句话（+ 可选的显式队形）⇒ 队形模板。
 *
 * why 显式向导模板必须跟句中信号对齐：四类向导模板**只有一条路**能走 —— 既有生成链
 *   （app/services/team-preview-service.ts）自己调意图匹配器，句子里认不出那一档就抛
 *   no-template-match。本单改不了那条链（不在合同写范围）⇒ 显式指定与句中信号不一致时
 *   **如实拒**，而不是悄悄换一支队伍（那正是「说了算了」的缺口）。
 *
 * why 认不出 ⇒ 缺省三件套：既有链的兜底是「不建队」（no-template-match ⇒ 整条链拒），
 *   表达不了「认不出 ⇒ 落缺省三件套」这一档 ⇒ 这一档在本文件自带最小路径（见文件头）。
 */
function resolveFormation(
  goal: string,
  requested: FormationTemplateId | 'auto' | undefined,
): FormationChoice {
  const intent = matchTeamIntent(goal);
  if (!intent.ok && intent.code === 'ambiguous-intent') {
    // 歧义句 ⇒ 拒（不同建队方式产出的队伍不一样，不替用户选）。
    throw new McpToolError('invalid_arguments', intent.message, { hint: intent.suggestion });
  }
  if (!intent.ok && intent.code !== 'no-template-match') {
    // 空句 / 超长 ⇒ 原样透出解析层的拒因与建议。
    throw new McpToolError('invalid_arguments', intent.message, { hint: intent.suggestion });
  }
  if (requested !== undefined && requested !== 'auto') {
    if (requested === TRIO_TEMPLATE_ID) {
      return { template: TRIO_TEMPLATE_ID, source: 'explicit', path: 'trio' };
    }
    const spec = teamTemplateSpec(requested);
    if (!intent.ok) {
      throw new McpToolError(
        'invalid_arguments',
        `指定了「${spec.label}」模板，但这句话里没有它的话说（${intent.message}）`,
        { hint: '把那句话改成包含该模板的说法，或把 formation 改成 auto（认不出时落缺省三件套）' },
      );
    }
    if (intent.match.template !== requested) {
      throw new McpToolError(
        'invalid_arguments',
        `指定了「${spec.label}」模板，但这句话说的是「${intent.match.label}」· 两者不一致`,
        { hint: `把 formation 改成 ${intent.match.template}，或把那句话改成「${intent.match.label}」的说法` },
      );
    }
    return { template: requested, source: 'explicit', path: 'wizard' };
  }
  if (intent.ok) {
    return { template: intent.match.template, source: 'goal-signal', path: 'wizard' };
  }
  // 认不出建队方式 ⇒ 缺省三件套（如实标来源，不装作「认出来了」）。
  return { template: TRIO_TEMPLATE_ID, source: 'default-trio', path: 'trio' };
}

// ============================================================================
// 写面执行：两条路径各自的落盘顺序（全走既有 HudCommand）
// ============================================================================

/**
 * 既有生成链那一档的执行：预览（零写）→ 确认落盘。
 *
 * why 复用既有链的 confirm：它已经跑过四轮真机与守卫（预写守门 / 名册复核 / driver 双读核对 /
 *   写后失败如实回执）—— 另写一份必然漂。这里只把 MCP 侧的入参翻译成它要的那三个端口。
 */
async function executePreview(
  planner: TeamPreviewService,
  goal: string,
  instanceId: string,
  confirm: boolean,
  idempotencyKey: string,
): Promise<{ readonly plan: TeamPlan; readonly outcome: BuildOutcome | null }> {
  const preview = planner.preview(goal, instanceId);
  const plan = planFromPreview(preview);
  if (!confirm) {
    return { plan, outcome: null };
  }
  const result = await planner.confirm(preview.previewId, {
    confirmed: true,
    instanceId,
    driverId: preview.guardrails.confirmedBy,
    idempotencyKey,
  });
  return {
    plan,
    outcome: {
      status: result.status,
      characterIds: result.characterIds,
      missionId: result.missionId,
      missionPhase: result.missionPhase,
      failedKey: result.failedKey,
      error: result.error,
    },
  };
}

/**
 * 缺省三件套那一档的执行：建档 ×N → 立编组 → 接单开工。
 *
 * why 这里也走 HudCommand：写面只有 core 总线这一条路（core 裁决落库 / 名册投影 / 战场单位投影 /
 *   相位机）—— MCP 侧自己写状态就是第二份真相源。
 * why 不复用既有链的 confirm：那一档的队形只由意图匹配器认（认不出 ⇒ 整条链拒），
 *   表达不了「认不出 ⇒ 落缺省三件套」这一档（见文件头「两条生成路径」）。
 */
function executeTrio(host: McpHost, plan: TeamPlan): BuildOutcome {
  const characterIds: string[] = [];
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
      return {
        status: 'failed',
        characterIds,
        missionId: null,
        missionPhase: null,
        failedKey: `character.create#${characterIds.length + 1}`,
        error: `建档「${member.name}」未落地：本进程没有 core 运行时接管这条命令 · 已建档 ${characterIds.length} 个角色真实存在，任务未立`,
      };
    }
    characterIds.push(created.id);
  }

  const beforeMissions = new Set((host.getWorldState().missions ?? []).map((mission) => mission.id));
  host.dispatchCommand({
    type: 'mission.create',
    title: `一句话建队 · ${plan.templateLabel}`,
    // 单位 id 用真实单位 id（`unit_<角色 id>` —— 形状唯一真相在 core/character/unit-projection.ts）。
    unitIds: characterIds.map((id) => `${CHARACTER_UNIT_ID_PREFIX}${id}`),
    priority: DEFAULT_MISSION_PRIORITY,
    ...(plan.missionBrief ? { brief: plan.missionBrief } : {}),
  });
  const mission = (host.getWorldState().missions ?? []).find((item) => !beforeMissions.has(item.id));
  if (!mission) {
    return {
      status: 'failed',
      characterIds,
      missionId: null,
      missionPhase: null,
      failedKey: 'mission.create',
      error: `立任务未落地：本进程没有 core 运行时接管这条命令 · 已建档 ${characterIds.length} 个角色真实存在，任务未立`,
    };
  }

  // 接单即开工（开工语义单源 core 的 decideMission：decide + start 原子串）。
  host.dispatchCommand({ type: 'mission.confirm', missionId: mission.id, decision: 'accept' });
  const phase = (host.getWorldState().missions ?? []).find((item) => item.id === mission.id)?.phase ?? null;
  if (phase !== 'running' && phase !== 'confirmed') {
    return {
      status: 'failed',
      characterIds,
      missionId: mission.id,
      missionPhase: 'pending',
      failedKey: 'mission.confirm',
      error: `开工被 core 拒收 · 编组任务 ${mission.id} 真实存在但停在 ${phase ?? '未知相位'}，未开工（不回滚）`,
    };
  }
  return {
    status: 'succeeded',
    characterIds,
    missionId: mission.id,
    missionPhase: phase,
    failedKey: null,
    error: null,
  };
}

// ============================================================================
// 一次建队调用的结果
// ============================================================================

/** 一次建队调用的结果（队形选择 + 计划 + 写面结局）。 */
interface BuildRun {
  readonly choice: FormationChoice;
  readonly plan: TeamPlan;
  readonly outcome: BuildOutcome | null;
}

/** 自动生成的幂等键序号（调用方没给 idempotency_key 时用；进程内单调）。 */
let autoKeySeq = 0;

/**
 * 一次建队调用（队形解析 + 计划 + 可选写面）。
 *
 * why 错误翻译收在这里：两条路径的拒因（既有链的 TeamPreviewError / 本文件的 McpToolError）
 *   都在这一层翻成 MCP 错误码 —— handler 只管信封。
 */
async function runBuild(
  host: McpHost,
  goal: string,
  requested: FormationTemplateId | 'auto' | undefined,
  instanceId: string,
  confirm: boolean,
  idempotencyKey: string | undefined,
): Promise<BuildRun> {
  try {
    const choice = resolveFormation(goal, requested);
    if (choice.path === 'wizard') {
      const planner = createPlannerForHost(host);
      const key = idempotencyKey ?? `team_${Date.now()}_${(autoKeySeq += 1)}`;
      const executed = await executePreview(planner, goal, instanceId, confirm, key);
      return { choice, plan: executed.plan, outcome: executed.outcome };
    }
    const plan = planTrio(host, goal, instanceId);
    if (!confirm) {
      return { choice, plan, outcome: null };
    }
    return { choice, plan, outcome: executeTrio(host, plan) };
  } catch (error) {
    if (error instanceof McpToolError) throw error;
    if (error instanceof TeamPreviewError) throw toMcpError(error);
    throw new McpToolError(
      'internal_error',
      error instanceof Error ? error.message : String(error),
      { hint: '查服务端日志确认 core 运行时是否异常' },
    );
  }
}

// ============================================================================
// 工具注册项
// ============================================================================

/** 工具面：一句人话 ⇒ 一支队（零写 / 写面两段）。 */
export const teamCreateTool: ToolSpec = {
  name: 'stratix_team_create',
  domain: 'team',
  verb: 'create',
  // 清单位次：新增工具排在既有工具之后（既有工具的相对次序不变 —— 见 registry.ts 的排序口径）。
  order: 36,
  description: [
    '一句话建队：给一句人话目标（例「把搜索页也顺手做掉，你看着分工」），本工具自动选队形模板、批量建角色、',
    '立一条带护栏合同的编组任务并接单开工 —— 生成的角色随即出现在名册与战场上，**可以接单**。',
    '何时用：外部 agent 要一次拉起一支队伍（而不是一句句手工 stratix_character_create）。',
    '何时不用：只想看现有名册 —— 用 stratix_registry；只想看战场忙闲 —— 用 stratix_world_snapshot；',
    '只想建一个角色 —— 用 stratix_character_create（一个角色不必组队）。',
    '队形：四类向导模板（按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过）由既有意图匹配器从句子里认；',
    '认不出 ⇒ 落**缺省三件套**（一名编排者 + 一名工人 + 一名复核者），回执里 template_source 如实标来源',
    '（explicit = 你指定的 / goal-signal = 从这句话里认出来的 / default-trio = 默认三件套）。',
    'formation 选填：显式指定队形时，它必须与句中信号一致（不一致就拒 —— 不悄悄换队伍）；缺省 auto = 从这句话里认。',
    '两段执行：confirm 缺省 false = **零写**（只回计划：队形 / 成员 / 护栏 / 将要派发的命令）；',
    'confirm = true 才按计划落盘（建档 ×N + 立编组 + 接单开工）。计划是确定性的 —— 两次调用各自重新规划即可。',
    '护栏默认值（在制品上限 / 验收命令 / 写范围）随编组任务 brief 落进世界态 ⇒ 事后读得回',
    '（GET /api/team-guardrails/:missionId）；允许写范围**刻意为空**（不得虚构默认白名单）。',
    '硬前置（与界面向导同一套守门，不是本工具另加的）：本项目要有**活跃 driver**（确认者）与**非空名册**。',
    '幂等：同一个 idempotencyKey 重复调用回放首次回执（不再建第二支队）；台账有界（32 条 FIFO）。',
    '台账在**进程内**（网关重启即清空）：重启后同键会再建一队 —— 名册里会出现「…工人一」这种后缀名。',
    '要跨重启幂等：换一个键，或先用 stratix_world_snapshot 看这个目标是不是已经建过队。',
    '错误：invalid_arguments（目标为空 / 超长 / 歧义句 / 队形与句中信号不一致 / 名册为空 / 名册已满 /',
    '人数撑不起队形）/ driver_not_active（本项目没有活跃 driver）/ internal_error。',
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
      formation: {
        type: 'string',
        enum: [...FORMATION_CHOICES],
        description: '队形（选填）。缺省 auto = 从这句话里认；认不出落缺省三件套。显式指定时必须与句中信号一致。',
      },
      confirm: {
        type: 'boolean',
        default: false,
        description: '是否落盘。缺省 false = 零写（只回计划）；true = 按计划建档 ×N + 立编组 + 接单开工。',
      },
      instanceId: {
        type: 'string',
        maxLength: 200,
        description: '项目实例 id（选填）。缺省 = 当前默认实例。',
      },
      idempotencyKey: {
        type: 'string',
        maxLength: 200,
        description: '幂等键（选填）。同一个键重复调用回放首次回执，不再建第二支队。台账在进程内 —— 网关重启后不保留（重启后同键会再建一队）。',
      },
    },
    required: ['goal'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'driver_not_active', 'internal_error'],
  readOnly: false,
  argumentContract: 'goal 必填（≤ 200 码点，一句人话）；formation / confirm / instanceId / idempotencyKey 选填。',
  handler: async (args, host) => {
    // —— 入参（形状与范围）——
    const goal = requireString(args, 'goal');
    if (countCodePoints(goal) > MAX_PREVIEW_GOAL_CODEPOINTS) {
      throw new McpToolError('invalid_arguments', `目标超过 ${MAX_PREVIEW_GOAL_CODEPOINTS} 码点上限`, {
        hint: '写短一点，一句话说清建队方式与目标',
      });
    }
    const formationArg = optionalEnum(args, 'formation', FORMATION_CHOICES);
    const confirm = optionalBoolean(args, 'confirm', false);
    const instanceId = optionalString(args, 'instanceId') ?? DEFAULT_INSTANCE_ID;
    const idempotencyKey = optionalString(args, 'idempotencyKey');

    // —— 幂等回放（写面才消耗台账；计划面不消耗）——
    if (confirm && idempotencyKey !== undefined) {
      const replay = idempotencyRecords.get(idempotencyKey);
      if (replay) {
        return toToolResult({ ok: true, data: { ...replay, idempotent_replay: true } });
      }
    }

    // —— 队形解析 + 计划 + 可选写面 ——
    const run = await runBuild(host, goal, formationArg, instanceId, confirm, idempotencyKey);
    const data = run.outcome === null
      ? planData(run.plan, run.choice.template, run.choice.source)
      : buildData(run.plan, run.choice.template, run.choice.source, run.outcome, host);
    if (confirm && idempotencyKey !== undefined) {
      rememberIdempotency(idempotencyKey, data);
    }
    return toToolResult({ ok: true, data });
  },
};
