/**
 * 文件职责：一句话建队③（M2 · mission_1797440650507_23，试锋）—— 团队预览服务。
 * 匹配成功 → 生成团队预览（§2 队形 + §3 护栏全带）；**确认前零写**：预览是纯值，
 * `confirmed: true` 后才按 plannedCommands 逐字执行真实写面（character.create /
 * mission.create，全是既有 core 通道）。
 * 合同：预写守门抛错（TeamPreviewError），写后失败如实回执（不回滚、不编造 id）。
 * 护栏数值全部引用既有常量（eval-optimize-loop / task-engine / core/types），不另造数。
 *
 * ============ 队形随模板变（mission_1797517259944_119 · R2）============
 * 队形与护栏**不再写死**：队形（角色位构成 / 人数）、模板特有护栏条目、任务约束句
 * 全部来自 team-intent-matcher 的队形规格表（TEAM_TEMPLATE_SPECS）——
 * 四类模板产出四种不同的队伍与护栏，而不是「只换标签的固定 4 人队」。
 *
 * ============ 人数 / 职责进队形（G5 · task_1797526561036_18）============
 * 解析层（team-request-parser）此前**没有消费方** —— 用户说「三人队」「负责前端」零生效。
 * 现在预览链把 parser 的结果接进队形生成：
 *   · **人数**：明说的人数逐字等于队形人数（超单次上限钳制并如实标 clamped）；
 *     只点职责时人数按职责数反推（模板固定角色位另计）；没说 ⇒ 模板默认。
 *   · **职责**：用户点名的职责词进角色 persona；parser 兜底补的通用成员**如实标 generic**。
 *   · **回执**：新增 headcountSource（用户指定 vs 模板默认）与逐位 dutySource。
 *   · 模板语义不许伸缩的（评估-优化：一名工人 + 一名复核者固定对）⇒ **拒**，不硬改模板语义。
 *
 * ============ 确认链补开工步（G3 · task_1797530690518_1）============
 * confirm() 此前在 mission.create 后停手：编组任务停在 pending 草稿态，还要第二次显式
 * 确认（stratix_mission_confirm）才开工 —— 确认链断在半路。现在 mission.create 成功后
 * 立即 decideMission(mission.id, 'accept')（开工语义单源 core MissionManager.decideMission：
 * decide+start 原子动作串，正常 pending → confirmed → running；token 预算超阈值时停在
 * confirmed 显式确认相位）：
 *   · phase=running  ⇒ 回执如实「已开工」；
 *   · phase=confirmed（超预算停）⇒ 回执如实「已接单但排队未开工」—— 不伪造 running；
 *   · 返回 null / 抛错 ⇒ 走既有写后失败路径如实回执（status='failed'，编组任务真实存在
 *     但未开工 —— 不回滚不编造），failedKey='mission.confirm'。
 * 回执新增 missionPhase 记最终编组相位；预览（零写）面零变化。
 */

import {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  type MissionBrief,
  type MissionPriority,
} from '@stratix-rts/task-engine';

import { MAX_CHARACTERS_PER_INSTANCE } from '../../core/capacity';
import { validateCharacterName } from '../../core/character/name';
import { CHARACTER_UNIT_ID_PREFIX } from '../../core/character/unit-projection';
import { scopeOf } from '../../core/project/entity-scope';
import { SKIN_IDS } from '../../core/theme/skin-registry';
import {
  DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  isBindableAgentKind,
  type AgentKind,
  type CharacterView,
} from '../../core/types';

import {
  DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
} from './eval-optimize-loop';
import {
  defaultTeamGuardrailContract,
  renderTeamGuardrailBlock,
  renderTeamGuardrailHumanLine,
  type TeamGuardrailContract,
  type TeamVerificationCommand,
  type TeamWriteScope,
} from './team-guardrail-contract';
import {
  TEAM_MAX_SIZE,
  matchTeamIntent,
  type TeamDutySource,
  type TeamHeadcountSource,
  type TeamRoleId,
  type TeamTemplateId,
  type TeamTemplateSeat,
  type TeamTemplateSpec,
} from './team-intent-matcher';
import { MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS } from './team-plan';
import {
  MAX_TEAM_MEMBERS,
  parseTeamRequest,
  type TeamHeadcountBasis,
  type TeamRequestMember,
  type TeamRequestParseResult,
} from './team-request-parser';

// ============================ 常量 ============================

export { TEAM_MAX_SIZE };
/** 目标上限（码点）——「一句话」口径，与 TEAM_REQUEST_MAX_CODEPOINTS 同级。 */
export const MAX_PREVIEW_GOAL_CODEPOINTS = 200;
/** 进程内有界预览 store：满员拒新建（预览是合同不是缓存），不淘汰。 */
export const MAX_PENDING_PREVIEWS = 64;
/** 中文序号（工人命名用）。 */
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;

/**
 * §3.1 真实验证作停止条件 —— 四类模板**共有**的基句。
 *
 * why 单独拎出来：停止条件要「随模板变」，但共有的那半句不许各模板各抄一遍
 *   （抄一遍就多一份事实源）。模板差异由 spec.verificationNote 追加。
 */
const BASE_VERIFICATION_STOP =
  '真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。';

/** 角色职责句（进 persona；§2 术语：编排者 / 工人 / 复核者）。 */
const ROLE_DUTY: Record<TeamPreviewMember['role'], string> = {
  orchestrator: '负责拆解目标、派工与汇总',
  worker: '负责执行分配的子工作',
  reviewer: '负责按验收标准独立复核产出',
};

// ==================== 队形与护栏的单一事实源（三入口共用） ====================

/**
 * 队形角色位的**跨入口词表**（编排者 / 工人 / 复核者）。
 *
 * why 要跨入口：三条建队入口（命令面板 / 看板向导 / 首启向导）说的都是这三个角色位，
 *   各写一份标签就多一份事实源（术语漂移的起点）。这里给一份，
 *   名册内执行链（M1 team-plan：lead / implementer / reviewer）也在此登记别名，
 *   于是「同一件事两种叫法」在代码里可查、可守。
 */
export interface TeamRoleFact {
  /** 队形角色位 id（与模板规格里的 seat.role 同名同义）。 */
  readonly role: TeamRoleId;
  /** 人话标签（§2 术语：编排者 / 工人 / 复核者）。 */
  readonly label: string;
  /** 名册内执行链里的同义角色名（M1 team-plan 的 role 字面量）。 */
  readonly rosterRole: 'lead' | 'implementer' | 'reviewer';
}

export const TEAM_ROLE_FACTS: readonly TeamRoleFact[] = Object.freeze([
  Object.freeze({ role: 'orchestrator', label: '编排者', rosterRole: 'lead' }),
  Object.freeze({ role: 'worker', label: '工人', rosterRole: 'implementer' }),
  Object.freeze({ role: 'reviewer', label: '复核者', rosterRole: 'reviewer' }),
]);

/** 角色位 id → 人话标签（模板规格里的 roleLabel 必须与本表一致，守卫钉住）。 */
export function teamRoleLabel(role: TeamRoleId): string {
  const fact = TEAM_ROLE_FACTS.find((entry) => entry.role === role);
  if (!fact) throw new Error(`未知队形角色位: ${role}`);
  return fact.label;
}

/**
 * §3 护栏的**共有项取值**（跨入口单一事实源）。
 *
 * 为什么放这里而不是各入口各写：预览链（team-preview-service）与名册内执行链
 *   （M1 team-plan）都要说同一套护栏数字与同一条停止端点 —— 两处各写一份，
 *   漂移时没人会发现（这正是 G4 缺口的一半）。
 *   数值全部引用既有常量（eval-optimize-loop / task-engine / core），不另造数。
 */
export interface TeamGuardrailFacts {
  /** 最大返修轮次（评估-优化自循环；其余模板返修=重跑该环节，不另计轮次）。 */
  readonly maxReworkRounds: number;
  /** 整个自循环共享的硬超时（ms）。 */
  readonly timeoutMs: number;
  /** 跨轮共享的输出事件预算。 */
  readonly maxOutputEvents: number;
  /** 在制品上限（同时运行的任务数）。 */
  readonly wipLimit: number;
  /** 单 driver：一个项目同一时刻一个编排者。 */
  readonly singleDriver: true;
  /** 一键停止端点（人可随时 halt，保留现场）。 */
  readonly haltEndpoint: string;
  /** §3.1 真实验证作停止条件（四类模板共有的基句）。 */
  readonly verificationStopCondition: string;
}

export const TEAM_GUARDRAIL_FACTS: TeamGuardrailFacts = Object.freeze({
  maxReworkRounds: DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  timeoutMs: DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
  maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
  wipLimit: DEFAULT_MISSION_WIP_LIMIT,
  singleDriver: true,
  haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
  verificationStopCondition: BASE_VERIFICATION_STOP,
});

// ============================ 拒绝 ============================

export type TeamPreviewErrorCode =
  // 意图匹配兜底（matchTeamIntent 原样透传）
  | 'empty-request' | 'request-too-long' | 'no-template-match' | 'ambiguous-intent'
  // 解析层兜底（parseTeamRequest 原样透传 · 不硬凑）
  | 'role-headcount-conflict' | 'too-many-members'
  // 队形守门（模板语义 / 人数下限）
  | 'fixed-formation' | 'formation-too-small'
  // 预览阶段守门
  | 'no-orchestrator'   // 名册空：没有可派生拟名的既有角色
  | 'roster-full'       // 名册 + 本队规模（随模板变）超上限
  | 'no-driver'         // 名册有角色但无活跃 driver（确认者缺位）
  | 'bad-goal'          // 拟名过不了 core 命名裁决面（禁词/版本号/超长）
  | 'preview-store-full' // 待确认预览满 64 张
  // 确认阶段预写守门（全部在第一处真实写之前）
  | 'not-found' | 'bad-confirmation' | 'instance-mismatch' | 'preview-not-draft' | 'driver-mismatch' | 'name-conflict';

export class TeamPreviewError extends Error {
  readonly suggestion: string | null;
  constructor(readonly code: TeamPreviewErrorCode, message: string, suggestion?: string) {
    super(message);
    this.name = 'TeamPreviewError';
    this.suggestion = suggestion ?? null;
  }
}

// ============================ 预览形状 ============================

/** 预览成员位：字段即 character.create 载荷的形状（逐字一致守卫的口径）。 */
export interface TeamPreviewMember {
  readonly role: 'orchestrator' | 'worker' | 'reviewer';
  readonly roleLabel: string;
  readonly name: string;
  readonly agentKind: AgentKind;
  readonly skinId: string;
  readonly persona: string;
  /**
   * 职责来源标注（用户指定 vs 模板默认）。
   *
   * why 带在成员位上（而不是预览顶上一份平行数组）：平行数组会与 members 错位
   *   （队形一改就可能对不上人）；带在位上 ⇒ 逐字对得上，HUD 展开展平后也不会错。
   */
  readonly dutySource: TeamDutySource;
}

/**
 * 队形（预览里给人看的队形摘要）。
 *
 * 角色位构成来自模板规格（team-intent-matcher 的 TEAM_TEMPLATE_SPECS）——
 *   四类模板的队形互不相同（并行队没有编排者位、顺序链队没有复核者位……）。
 */
export interface TeamFormation {
  readonly template: TeamTemplateId;
  readonly label: string;
  /** 角色位构成（顺序即建档顺序：编排者位 → 工人位 → 复核者位）。 */
  readonly seats: readonly TeamTemplateSeat[];
  /** 队形规模（人数）。 */
  readonly size: number;
  /** 人话队形说明。 */
  readonly summary: string;
}

export interface TeamPreview {
  readonly version: 1;
  readonly previewId: string;
  /** draft = 待确认（零写）；confirmed = 已落库（重复确认拒）。 */
  readonly status: 'draft' | 'confirmed';
  readonly goal: string;
  readonly template: TeamTemplateId;
  readonly templateLabel: string;
  /**
   * 人数来源标注（用户指定 vs 模板默认；钳制如实标）。
   *
   * why 回执必须带这个：用户说「三人队」而模板默认两人 —— 回执不说清楚，
   *   用户就不知道自己的话到底生效了没有（那正是「说了不算」的缺口）。
   */
  readonly headcountSource: TeamHeadcountSource;
  /** 队形规格摘要（角色位构成 / 规模）—— 队形随模板变的真相源。 */
  readonly formation: TeamFormation;
  /**
   * 队形成员（**规范真相源**）：按 formation.seats 展开，顺序即建档顺序。
   *
   * why 另有下面三个旧槽位：HUD 侧按 [orchestrator, ...workers, reviewer] 平铺渲染队形卡，
   *   而四类模板的队形并不都有编排者位/复核者位（槽位按角色填就会出空槽 ⇒ 前端崩）。
   *   ⇒ 约定：旧三槽 = **位置投影**（队首 / 中段 / 末位），平铺后逐字等于 members；
   *   真实角色看 member.role / member.roleLabel，角色位构成看 formation.seats。
   */
  readonly members: readonly TeamPreviewMember[];
  readonly instanceId: string;
  readonly createdAt: number;
  /** 位置投影：队首成员（不保证角色是编排者）。 */
  readonly orchestrator: TeamPreviewMember;
  /** 位置投影：中段成员（不保证角色都是工人）。 */
  readonly workers: readonly TeamPreviewMember[];
  /** 位置投影：末位成员（不保证角色是复核者）。 */
  readonly reviewer: TeamPreviewMember;
  /** §3 护栏（全带；数值引用既有常量；模板特有条目见 guardrailExtras 键）。 */
  readonly guardrails: {
    readonly verificationStopCondition: string;
    readonly maxReworkRounds: number;
    readonly timeoutMs: number;
    readonly maxOutputEvents: number;
    readonly wipLimit: number;
    readonly singleDriver: true;
    readonly confirmedBy: string;
    readonly haltEndpoint: string;
    /** 顺序链：串行门控。 */
    readonly chainGate?: string;
    /** 并行：同批并行人数上限。 */
    readonly parallelBatchLimit?: number;
    /** 编排者-工人：派工策略。 */
    readonly dispatchPolicy?: string;
    /** 评估-优化：返修停止策略。 */
    readonly reworkStopPolicy?: string;
    /**
     * 验收命令（真实验证作停止条件的那几条命令）。
     *
     * @since task_1797684978433_28（R4）：随队生成的护栏合同的一部分 ——
     *   缺省取 core 的本部署缺省门禁表（不是本模块编的），确认建队后随编组任务的
     *   brief 落进**世界态**（可读回，见 team-guardrail-contract）。
     */
    readonly verificationCommands: readonly TeamVerificationCommand[];
    /**
     * 写范围（允许白名单 + 禁改红线）。
     *
     * @since task_1797684978433_28（R4）：同上的护栏合同部分；允许白名单刻意为空
     *   （仓内铁律：白名单须按任务真实目标与项目实际结构确定，不得虚构默认白名单）。
     */
    readonly writeScope: TeamWriteScope;
  };
  /** 确认后将派发的真实命令（逐字载荷；unitIds 未创建不可编造 ⇒ mission 一条以 null 占位）。 */
  readonly plannedCommands: readonly {
    readonly key: string;
    readonly command: 'character.create' | 'mission.create';
    readonly payload: Record<string, unknown>;
  }[];
}

export interface TeamPreviewConfirmResult {
  readonly previewId: string;
  readonly instanceId: string;
  readonly idempotencyKey: string;
  readonly status: 'succeeded' | 'failed';
  readonly steps: readonly {
    readonly key: string;
    readonly command: 'character.create' | 'mission.create' | 'mission.confirm';
    readonly executed: boolean;
    readonly ref: { readonly kind: 'character' | 'mission'; readonly id: string } | null;
  }[];
  /** 建档成功的角色 id（按预览成员序；半失败时只含已成功的，如实）。 */
  readonly characterIds: readonly string[];
  /** 立任务 id（未立为 null，不编造）。 */
  readonly missionId: string | null;
  /**
   * 最终编组相位（G3 确认链补开工步的开工事实）：
   *   running = 已开工（确认 = 接单并开工）；confirmed = 已接单但排队未开工（超预算停）；
   *   pending = 编组任务已立但未接单（开工被拒）；null = 编组任务未立（无相位可言）。
   */
  readonly missionPhase: 'running' | 'confirmed' | 'pending' | null;
  readonly failedKey: string | null;
  readonly error: string | null;
}

export interface TeamPreviewContext {
  readonly characters: readonly CharacterView[];
  readonly activeDriver: string | null;
}

export interface TeamPreviewServiceOptions {
  /** 唯一建档通道（core CharacterManager.createCharacter 的收窄视图）。 */
  readonly characters: {
    createCharacter(input: {
      readonly name: string;
      readonly agentKind: AgentKind;
      readonly skinId: string;
      readonly persona?: string;
    }): { readonly ok: true; readonly character: { readonly id: string; readonly name: string } }
      | { readonly ok: false; readonly code: string };
  };
  /** 唯一立任务通道（core MissionManager.createMission 的收窄视图；指派名单非空 ⇒ pending）。 */
  readonly missions: {
    createMission(input: {
      readonly title: string;
      readonly unitIds: readonly string[];
      readonly brief?: MissionBrief;
      readonly priority?: MissionPriority;
    }): { readonly id: string } | null;
    /**
     * 唯一接单开工通道（core MissionManager.decideMission 的收窄视图）：
     * 'accept' = 接单并开工（decide+start 原子串；token 预算超阈值时停在 confirmed 显式确认相位，
     * 下一次显式确认放行）。返回 null = core 拒绝（任务不存在 / 相位不对等）。
     */
    decideMission(missionId: string, decision: 'accept'): { readonly id: string; readonly phase: string } | null;
  };
  /** 名册与活跃 driver 读口（全量 store；服务内按 scopeOf 过滤到本副本）。 */
  readonly getContext: (instanceId: string) => TeamPreviewContext;
}

export interface TeamPreviewService {
  preview(goal: string, instanceId: string): TeamPreview;
  confirm(previewId: string, input: {
    readonly confirmed: true;
    readonly instanceId: string;
    readonly driverId: string;
    readonly idempotencyKey: string;
  }): Promise<TeamPreviewConfirmResult>;
  get(previewId: string): TeamPreview | null;
  pendingCount(): number;
}

// ============================ 小工具 ============================

const codePoints = (value: string): number => Array.from(value).length;

/** 按名额序从 SKIN_IDS 确定性选皮肤（相对名册现状偏移，不随机）。 */
const pickSkin = (seatIndex: number): string => SKIN_IDS[seatIndex % SKIN_IDS.length];

/**
 * 拟建档名唯一化：与名册大小写不敏感冲突时加中文序号后缀（≤10 次仍撞 ⇒ 返回 null）。
 * why 预览期就算：确认执行才撞名会半途失败；预览给的名 = 确认后落库的名。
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

/** 目标 → 名字词根：取前 8 码点、去掉命名裁决面拒收的收尾标点。 */
function goalRoot(goal: string): string {
  const root = Array.from(goal.trim()).slice(0, 8).join('');
  return root.replace(/[。.,，、!！?？:：;；\s]+$/u, '') || '建队';
}

// ==================== 人数 / 职责消费（parser → 队形） ====================

/** 队形的**有效构成**（人数与职责消费后的结果）。 */
interface EffectiveFormation {
  /** 派生后的角色位构成（顺序即建档顺序）。 */
  readonly seats: readonly TeamTemplateSeat[];
  /** 队形规模（= 各角色位个数之和）。 */
  readonly size: number;
  /** 人话队形说明（随人数变 —— 模板默认人数时逐字等于 spec.summary）。 */
  readonly summary: string;
  /** 人数来源标注（用户指定 vs 模板默认；钳制如实标）。 */
  readonly headcountSource: TeamHeadcountSource;
  /** 职责来源标注（顺序与派生成员位一一对应）。 */
  readonly duties: readonly TeamDutySource[];
}

/** 展开角色位 → 成员位（顺序即建档顺序；标签取跨入口词表）。 */
function expandSeats(seats: readonly TeamTemplateSeat[]): { role: TeamRoleId; label: string }[] {
  const slots: { role: TeamRoleId; label: string }[] = [];
  for (const seat of seats) {
    for (let i = 0; i < seat.count; i += 1) {
      slots.push({ role: seat.role, label: teamRoleLabel(seat.role) });
    }
  }
  return slots;
}

/** 用户点名的职责（按出现顺序；兜底通用成员不算）。 */
function namedDuties(members: readonly TeamRequestMember[]): string[] {
  return members.filter((member) => !member.generic).map((member) => member.role);
}

/**
 * 职责落位：用户点名的职责先落在**工人位**（干活的就是工人），名额不够再落到其余角色位。
 *
 * why 工人位优先：用户点的是「前端 / 后端」这类**活**，而编排者 / 复核者是模板的固定角色位；
 *   把活派给工人位才合语义（把「后端」派给编排者位是模板语义被改写）。
 * why 不丢职责：职责数 ≤ 队形人数（解析层已拒冲突），落位一定落得下 ——
 *   每个用户点名的职责**逐条**都有归属（回执里逐位标来源，不静默丢弃）。
 */
function assignDuties(
  seats: readonly TeamTemplateSeat[],
  duties: readonly string[],
): TeamDutySource[] {
  const slots = expandSeats(seats);
  const assigned: (string | null)[] = slots.map(() => null);
  let cursor = 0;
  for (let i = 0; i < slots.length && cursor < duties.length; i += 1) {
    if (slots[i]?.role === 'worker') {
      assigned[i] = duties[cursor] ?? null;
      cursor += 1;
    }
  }
  for (let i = 0; i < slots.length && cursor < duties.length; i += 1) {
    if (assigned[i] === null) {
      assigned[i] = duties[cursor] ?? null;
      cursor += 1;
    }
  }
  return assigned.map((duty) => (duty === null
    ? {
        origin: 'template-default' as const,
        label: '模板默认' as const,
        duty: null,
        generic: true,
        note: '用户没点名这个位子的职责（通用成员，按模板补位）',
      }
    : {
        origin: 'user-specified' as const,
        label: '用户指定职责' as const,
        duty,
        generic: false,
        note: `职责「${duty}」是用户点名的`,
      }));
}

/**
 * 把 parser 的解析结果接进队形：**人数伸缩工人位 + 职责落位 + 来源标注**。
 *
 * 口径（每条都能逐字对上）：
 *   · 用户**明说**人数 ⇒ 队形人数**逐字等于**它（超单次上限钳到 MAX_TEAM_MEMBERS 并如实标 clamped）；
 *   · 用户只点职责（人数靠反推）⇒ 职责数 = **工人位数**，模板的固定角色位（编排者 / 复核者）另计；
 *   · 用户没说人数也没点职责 ⇒ 模板默认人数（来源标「模板默认人数」）；
 *   · 模板语义不允许伸缩（评估-优化：一名工人 + 一名复核者是一对）⇒ **拒**（不改模板语义）；
 *   · 人数撑不起模板的固定角色位（人少到没有工人位）⇒ **拒**（不硬凑一个空壳队）。
 *
 * why 拒的码原样透传：解析层已经写好了「为什么 + 怎么说」，预览层不重写、不硬凑。
 */
function resolveFormation(
  spec: TeamTemplateSpec,
  parsed: TeamRequestParseResult,
): EffectiveFormation {
  // ① 解析层结果 → 预览层事实（人数 / 人数依据 / 用户点名的职责）
  let requested: number | null = null;
  let basis: TeamHeadcountBasis | null = null;
  let duties: string[] = [];
  if (parsed.ok) {
    requested = parsed.request.headcount;
    basis = parsed.request.headcountBasis;
    duties = namedDuties(parsed.request.members);
  } else if (parsed.code === 'role-headcount-conflict') {
    // 句子自相矛盾（职责比人数多）⇒ 如实拒（不硬凑），解析层的人话原样透出。
    throw new TeamPreviewError(
      'role-headcount-conflict',
      parsed.message,
      '把人数说清楚，或去掉多余的职责词',
    );
  } else if (parsed.code === 'too-many-members' && parsed.requested === null) {
    // 职责条数本身就超了单次建队上限 ⇒ 拒（不静默丢职责）。
    throw new TeamPreviewError(
      'too-many-members',
      parsed.message,
      '一句话最多建一个 8 人的队 · 请减少职责词或分批建队',
    );
  } else if (parsed.requested !== null) {
    // 其余带事实的拒绝（如 no-goal：目标剥不出，但人数与职责认出来了）⇒ 照用事实。
    requested = parsed.requested;
    basis = parsed.headcountBasis;
    duties = namedDuties(parsed.members ?? []);
  }

  const templateDefault = spec.size;
  const elasticRole = spec.elasticSeatRole;
  /** 模板的固定角色位个数（编排者位 / 复核者位 —— 不随人数变）。 */
  const metaCount = spec.seats
    .filter((seat) => seat.role !== elasticRole)
    .reduce((sum, seat) => sum + seat.count, 0);

  // ② 用户没说人数 ⇒ 模板默认（来源如实标「模板默认人数」）
  if (requested === null) {
    return {
      seats: spec.seats,
      size: spec.size,
      summary: spec.summary,
      headcountSource: {
        origin: 'template-default',
        label: '模板默认人数',
        requested: null,
        basis: 'template-default',
        applied: spec.size,
        templateDefault,
        clamped: false,
        clampedFrom: null,
        note: `用户没说人数 · 按模板默认 ${spec.size} 人`,
      },
      duties: assignDuties(spec.seats, duties),
    };
  }

  // ③ 明说的人数 = 队形总人数（逐字等于它）
  if (basis === 'explicit') {
    if (elasticRole === null) {
      // 模板语义固定 ⇒ 不许硬改（评估-优化：一名工人 + 一名复核者是一对）。
      if (requested !== spec.size) {
        throw new TeamPreviewError(
          'fixed-formation',
          `模板「${spec.label}」的队形固定为 ${spec.size} 人（${spec.summary}）· 模板语义不允许改成 ${requested} 人`,
          '换一个模板（按步骤来 / 几件事一起干 / 你看着分工），或把人数说成模板默认的人数',
        );
      }
      return {
        seats: spec.seats,
        size: spec.size,
        summary: spec.summary,
        headcountSource: {
          origin: 'user-specified',
          label: '用户指定人数',
          requested,
          basis: 'explicit',
          applied: spec.size,
          templateDefault,
          clamped: false,
          clampedFrom: null,
          note: `用户指定 ${requested} 人 · 与模板默认一致（${spec.size} 人）`,
        },
        duties: assignDuties(spec.seats, duties),
      };
    }
    const applied = Math.min(requested, MAX_TEAM_MEMBERS);
    const workerCount = applied - metaCount;
    if (workerCount < 1) {
      // 人话里说清**下限的队形构成**（编排者 1 + 工人 1），而不是模板默认的说明句。
      const minimum = spec.seats
        .map((seat) => `${teamRoleLabel(seat.role)} ${seat.role === elasticRole ? 1 : seat.count}`)
        .join(' + ');
      throw new TeamPreviewError(
        'formation-too-small',
        `模板「${spec.label}」至少要 ${metaCount + 1} 人（${minimum}）· 你说了 ${requested} 人，建不出这个队形`,
        '把人数说清楚，或换一个模板',
      );
    }
    const clamped = applied !== requested;
    return {
      seats: spec.seats.map((seat) => (
        seat.role === elasticRole
          ? { role: seat.role, roleLabel: seat.roleLabel, count: workerCount }
          : seat
      )),
      size: applied,
      summary: spec.elasticSummary ? spec.elasticSummary(workerCount) : spec.summary,
      headcountSource: {
        origin: 'user-specified',
        label: '用户指定人数',
        requested,
        basis: 'explicit',
        applied,
        templateDefault,
        clamped,
        clampedFrom: clamped ? requested : null,
        note: clamped
          ? `用户指定 ${requested} 人，超过单次建队上限 ${MAX_TEAM_MEMBERS} 人 · 已钳制到 ${applied} 人`
          : `用户指定 ${requested} 人（模板默认 ${templateDefault} 人）· 已按用户指定的人数成形`,
      },
      duties: assignDuties(
        spec.seats.map((seat) => (
          seat.role === elasticRole
            ? { role: seat.role, roleLabel: seat.roleLabel, count: workerCount }
            : seat
        )),
        duties,
      ),
    };
  }

  // ④ 人数是从职责数反推的（用户没说人数）⇒ 职责数 = 工人位数，模板固定角色位另计
  if (elasticRole === null) {
    // 固定规模的模板：队形由模板说了算（职责数不改队形）。
    if (duties.length > spec.size) {
      throw new TeamPreviewError(
        'fixed-formation',
        `模板「${spec.label}」的队形固定为 ${spec.size} 人 · 你点了 ${duties.length} 个职责（${duties.join(' / ')}），落不下`,
        '减少职责词，或换一个可伸缩的模板',
      );
    }
    return {
      seats: spec.seats,
      size: spec.size,
      summary: spec.summary,
      headcountSource: {
        origin: 'template-default',
        label: '模板默认人数',
        requested: null,
        basis: 'template-default',
        applied: spec.size,
        templateDefault,
        clamped: false,
        clampedFrom: null,
        note: `模板「${spec.label}」的队形固定为 ${spec.size} 人 · 用户只点了职责，职责数不改队形`,
      },
      duties: assignDuties(spec.seats, duties),
    };
  }

  const targetSize = duties.length + metaCount;
  const applied = Math.min(targetSize, MAX_TEAM_MEMBERS);
  const workerCount = applied - metaCount;
  const clamped = applied !== targetSize;
  const seats = spec.seats.map((seat) => (
    seat.role === elasticRole
      ? { role: seat.role, roleLabel: seat.roleLabel, count: workerCount }
      : seat
  ));
  return {
    seats,
    size: applied,
    summary: spec.elasticSummary ? spec.elasticSummary(workerCount) : spec.summary,
    headcountSource: {
      origin: 'user-specified',
      label: '用户指定人数',
      requested,
      basis: 'derived-from-duties',
      applied,
      templateDefault,
      clamped,
      clampedFrom: clamped ? targetSize : null,
      note: clamped
        ? `用户点名了 ${duties.length} 个职责（${duties.join(' / ')}）· 队形 ${targetSize} 人超过单次建队上限 ${MAX_TEAM_MEMBERS} 人，已钳制到 ${applied} 人`
        : `用户点名了 ${duties.length} 个职责（${duties.join(' / ')}）· 队形 ${applied} 人（${spec.seats.map((s) => `${teamRoleLabel(s.role)} ${s.count}`).join(' + ')}，模板默认 ${templateDefault} 人）`,
    },
    duties: assignDuties(seats, duties),
  };
}

// ============================ 工厂 ============================

export function createTeamPreviewService(options: TeamPreviewServiceOptions): TeamPreviewService {
  let seq = 0;
  /** 进程内有界 store（预览 id → 预览值）。 */
  const previews = new Map<string, TeamPreview>();
  /** 已消耗幂等键（同键重复确认拒，防重放）。 */
  const usedIdempotencyKeys = new Set<string>();

  const countInstance = (instanceId: string): number => {
    const scope = scopeOf(instanceId);
    let n = 0;
    for (const p of previews.values()) if (scopeOf(p.instanceId) === scope) n += 1;
    return n;
  };

  const service: TeamPreviewService = {
    pendingCount: () => previews.size,

    get: (previewId) => previews.get(previewId) ?? null,

    preview(goalRaw, instanceId) {
      // ① 意图匹配（兜底原样透传，零写）
      const intent = matchTeamIntent(goalRaw);
      if (!intent.ok) {
        throw new TeamPreviewError(intent.code, intent.message, intent.suggestion);
      }

      // ①b 人数 / 职责消费（parser → 队形）：队形规格的事实源是模板表，
      //   人数与职责的事实源是解析层（team-request-parser）—— 两者各管一头，不互相代劳。
      //   拒不了的都在这一层拒（不硬凑），拒得住的就把队伍按用户的话成形。
      const spec = intent.match.spec;
      const formation = resolveFormation(spec, parseTeamRequest(goalRaw));

      // ② 名册读口 + scopeOf 过滤到本副本
      const roster = options.getContext(instanceId).characters
        .filter((c) => scopeOf(c.instanceId) === scopeOf(instanceId));
      if (roster.length === 0) {
        throw new TeamPreviewError('no-orchestrator', '当前项目名册为空，没有可派生拟名的既有角色 · 请先建档一个角色');
      }
      // 队形规模随模板与用户指定人数变（并行 3 人 / 编排者-工人 3 人 / 顺序链 2 人 / 评估-优化 2 人）
      if (roster.length + formation.size > MAX_CHARACTERS_PER_INSTANCE) {
        throw new TeamPreviewError('roster-full', `名册 ${roster.length} + 本队 ${formation.size} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}，建不下这个队`);
      }

      // ③ 活跃 driver（确认者缺位拒；§3 单 driver 护栏的预览侧）
      const driver = (options.getContext(instanceId).activeDriver ?? '').trim();
      if (!driver) {
        throw new TeamPreviewError('no-driver', '当前项目没有活跃 driver（确认者缺位）· 请先接管 driver 再生成预览');
      }

      // ④ 有界 store 满员拒新建
      if (previews.size >= MAX_PENDING_PREVIEWS) {
        throw new TeamPreviewError('preview-store-full', `待确认预览已满 ${MAX_PENDING_PREVIEWS} 张（预览是合同不是缓存）`);
      }
      if (countInstance(instanceId) >= MAX_PENDING_PREVIEWS) {
        throw new TeamPreviewError('preview-store-full', `本项目待确认预览已满 ${MAX_PENDING_PREVIEWS} 张`);
      }

      // ⑤ 拟名：词根 = 目标前 8 码点；与名册查重 + 后缀化；全员过 core 命名裁决面
      const goal = goalRaw.trim();
      const root = goalRoot(goal);
      const taken = new Set(roster.map((c) => c.name.toLowerCase()));
      // 队形按**派生后的角色位**展开（角色位 → 成员位；同一角色位多于一个时带中文序号）
      const planned: { role: TeamPreviewMember['role']; label: string; name: string }[] = [];
      for (const seat of formation.seats) {
        for (let i = 0; i < seat.count; i += 1) {
          const suffix = seat.count > 1 ? ORDINALS[i] ?? '' : '';
          planned.push({
            role: seat.role,
            // 标签取**跨入口词表**（不取 spec.roleLabel）：标签只有一份事实源，
            //   模板规格若与词表漂移，守卫会报出来，而不是两处各说各话。
            label: teamRoleLabel(seat.role),
            name: dedupeName(`${root}${seat.roleLabel}${suffix}`, taken) ?? '',
          });
        }
      }
      if (planned.length !== formation.size) {
        throw new TeamPreviewError('bad-goal', `模板「${spec.label}」的队形规格与展开人数不一致（${planned.length} ≠ ${formation.size}）· 这是规格表的错，不是用户输入的错`);
      }
      for (const m of planned) {
        if (!m.name) {
          throw new TeamPreviewError('bad-goal', `目标词根「${root}」的拟名后缀空间耗尽（10 个候选全撞名）· 请换一个说法`);
        }
        const verdict = validateCharacterName(m.name);
        if (!verdict.ok) {
          throw new TeamPreviewError('bad-goal', `拟名「${m.name}」过不了建档命名规则（${verdict.code}）· 请换一个目标说法`, '换不含禁词/版本号的目标说法');
        }
      }

      // ⑥ agentKind：从活跃 driver 对应名册角色读 kind，认不得回落 'claude-code'
      const driverChar = roster.find((c) => c.name === driver);
      const driverKind = driverChar?.agentKind;
      const agentKind: AgentKind = driverKind !== null && driverKind !== undefined && isBindableAgentKind(driverKind) ? driverKind : 'claude-code';

      // ⑦ 组装成员（皮肤按名册现状 + 名额序确定性轮转）
      //    职责：用户点名的职责词进 persona；parser 兜底补的通用成员**如实标 generic**（不冒充用户指定）。
      //    没有用户点名的职责时，persona 一个字不多加（既有预览逐字不变）。
      const hasNamedDuty = formation.duties.some((duty) => duty.duty !== null);
      const members: TeamPreviewMember[] = planned.map((m, i) => {
        const duty = formation.duties[i];
        const dutyClause = duty?.duty
          ? `职责：${duty.duty}（用户指定）。`
          : (hasNamedDuty ? '职责：通用成员（用户未点名，按模板补位）。' : '');
        return {
          role: m.role,
          roleLabel: m.label,
          name: m.name,
          agentKind,
          skinId: pickSkin(roster.length + i),
          persona: `【${m.label}】围绕目标「${goal}」按「${spec.label}」模板协作：${ROLE_DUTY[m.role]}。队形：${formation.summary}。${dutyClause}`,
          dutySource: duty ?? {
            origin: 'template-default' as const,
            label: '模板默认' as const,
            duty: null,
            generic: true,
            note: '用户没点名这个位子的职责（通用成员，按模板补位）',
          },
        };
      });

      // ⑧ §3 护栏：共有项（数值全部引用既有常量）+ 模板特有条目（键随模板不同）
      //    + 护栏合同（在制品上限 / 验收命令 / 写范围 —— 随队生成，确认后落进世界态）
      const guardrailContract: TeamGuardrailContract = defaultTeamGuardrailContract();
      const guardrails = {
        verificationStopCondition: `${TEAM_GUARDRAIL_FACTS.verificationStopCondition}${spec.verificationNote}`,
        // 只有评估-优化自循环才有「返修轮次」；其余模板返修=重跑该环节，不另计轮次。
        maxReworkRounds: spec.template === 'evaluator-optimizer' ? TEAM_GUARDRAIL_FACTS.maxReworkRounds : 0,
        timeoutMs: TEAM_GUARDRAIL_FACTS.timeoutMs,
        maxOutputEvents: TEAM_GUARDRAIL_FACTS.maxOutputEvents,
        wipLimit: TEAM_GUARDRAIL_FACTS.wipLimit,
        singleDriver: TEAM_GUARDRAIL_FACTS.singleDriver,
        confirmedBy: driver,
        haltEndpoint: TEAM_GUARDRAIL_FACTS.haltEndpoint,
        ...spec.guardrailExtras,
        // 护栏合同（验收命令 + 写范围）：与 wipLimit 同一份合同的其余两项。
        verificationCommands: guardrailContract.verificationCommands,
        writeScope: guardrailContract.writeScope,
      };

      // ⑨ plannedCommands：N 条 character.create（逐字载荷，N = 队形规模）+ 1 条 mission.create
      //    （unitIds 未创建不可编造 ⇒ null 占位）；mission brief 逐字随模板变（队形/护栏/约束）
      const reworkClause = guardrails.maxReworkRounds > 0
        ? `返修 ≤${guardrails.maxReworkRounds} 轮（达上限转副驾确认）`
        : '本模板无自循环返修轮次（不过即停并转副驾确认）';
      // 护栏合同落盘块：人话一行 + 机器一行（JSON）。编组任务落进世界态时，这份合同
      //   随之落进 brief.constraints ⇒ 事后可从世界态**读回**同一份合同
      //   （team-guardrail-contract 的 parse 一对；读回口见 /api/team-guardrails）。
      const guardrailBlock = renderTeamGuardrailBlock(guardrailContract);
      const guardrailHumanLine = renderTeamGuardrailHumanLine(guardrailContract);
      const plannedCommands = [
        ...members.map((m, i) => ({
          key: `character.create#${i + 1}`,
          command: 'character.create' as const,
          payload: { name: m.name, agentKind: m.agentKind, skinId: m.skinId, persona: m.persona } as Record<string, unknown>,
        })),
        {
          key: 'mission.create',
          command: 'mission.create' as const,
          payload: {
            title: `一句话建队 · ${spec.label}`,
            // 预览时新角色还不存在，单位 id 不可编造 —— null 占位，确认执行时填真实单位 id。
            unitIds: null,
            brief: {
              requirements: `围绕目标「${goal}」按「${spec.label}」模板完成实现：${formation.summary}。`,
              acceptance: `${guardrails.verificationStopCondition} 验收命令（${guardrailContract.verificationCommands.length} 条）：${guardrailContract.verificationCommands.map((item) => item.name).join(' / ')} —— 逐条 exit 0 才算通过。`,
              deliverables: `${members.length} 个新角色档案（${members.map((m) => m.name).join('、')}）+ 一条指派给全队的父任务。`,
              constraints: `确认前零写；确认由活跃 driver ${driver} 执行；队形：${formation.summary}；${spec.constraint}；${reworkClause}；超时 ${guardrails.timeoutMs}ms 与输出事件 ≤${guardrails.maxOutputEvents} 跨轮共享；在制品 ≤${guardrails.wipLimit}；可经 ${guardrails.haltEndpoint} 一键停止。${guardrailHumanLine}\n${guardrailBlock}`,
            } satisfies MissionBrief,
            priority: DEFAULT_MISSION_PRIORITY,
          } as Record<string, unknown>,
        },
      ];

      // ⑩ 位置投影（HUD 平铺渲染用）：队首 / 中段 / 末位 —— 平铺后逐字等于 members
      const lead = members[0];
      const tail = members[members.length - 1] ?? lead;
      const middle = members.slice(1, Math.max(1, members.length - 1));

      const value: TeamPreview = {
        version: 1,
        previewId: `tprev_${(seq += 1)}_${Date.now()}`,
        status: 'draft',
        goal,
        template: intent.match.template,
        templateLabel: spec.label,
        headcountSource: formation.headcountSource,
        formation: {
          template: spec.template,
          label: spec.label,
          seats: formation.seats,
          size: formation.size,
          summary: formation.summary,
        },
        members,
        instanceId,
        createdAt: Date.now(),
        orchestrator: lead,
        workers: middle,
        reviewer: tail,
        guardrails,
        plannedCommands,
      };
      previews.set(value.previewId, value);
      return value;
    },

    async confirm(previewId, input) {
      // ===== 预写守门（全部在第一处真实写之前；任一不过即抛，零写）=====
      const p = previews.get(previewId);
      if (!p) throw new TeamPreviewError('not-found', `预览 ${previewId} 不存在`);
      if (input.confirmed !== true) {
        throw new TeamPreviewError('bad-confirmation', '确认必须显式 confirmed: true（预览是合同，不默认执行）');
      }
      if (scopeOf(input.instanceId) !== scopeOf(p.instanceId)) {
        throw new TeamPreviewError('instance-mismatch', '确认所在项目与预览生成项目不一致');
      }
      if (p.status !== 'draft') {
        throw new TeamPreviewError('preview-not-draft', '预览已确认过，不可重复确认');
      }
      if (usedIdempotencyKeys.has(input.idempotencyKey)) {
        throw new TeamPreviewError('preview-not-draft', '幂等键已消耗，疑似重复确认');
      }
      // 单 driver 双读核对：请求 driverId = 预览时快照 = 执行时现读（TOCTOU）
      const fresh = options.getContext(p.instanceId);
      if (input.driverId !== p.guardrails.confirmedBy || (fresh.activeDriver ?? '').trim() !== input.driverId) {
        throw new TeamPreviewError('driver-mismatch', `确认者必须是当前活跃 driver（预览时为 ${p.guardrails.confirmedBy}）`);
      }
      // 名册复核：容量 + 拟名仍不与名册冲突（TOCTOU）
      const roster = fresh.characters.filter((c) => scopeOf(c.instanceId) === scopeOf(p.instanceId));
      if (roster.length + p.members.length > MAX_CHARACTERS_PER_INSTANCE) {
        throw new TeamPreviewError('roster-full', `名册 ${roster.length} + 本队 ${p.members.length} 超上限 ${MAX_CHARACTERS_PER_INSTANCE}`);
      }
      const takenNow = new Set(roster.map((c) => c.name.toLowerCase()));
      const members = p.members;
      for (const m of members) {
        if (takenNow.has(m.name.toLowerCase())) {
          throw new TeamPreviewError('name-conflict', `拟名「${m.name}」已被名册占用（确认窗口内他人建档）· 请重新生成预览`);
        }
      }

      // ===== 按预览成员序派发真实写面（顺序执行；写后失败如实回执，不回滚不编造）=====
      const steps: { key: string; command: 'character.create' | 'mission.create' | 'mission.confirm'; executed: boolean; ref: { kind: 'character' | 'mission'; id: string } | null }[] = [];
      const characterIds: string[] = [];
      for (let i = 0; i < members.length; i += 1) {
        const m = members[i];
        const key = `character.create#${i + 1}`;
        const result = options.characters.createCharacter({
          name: m.name,
          agentKind: m.agentKind,
          skinId: m.skinId,
          persona: m.persona,
        });
        if (!result.ok) {
          return {
            previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
            status: 'failed',
            steps: [...steps, { key, command: 'character.create', executed: false, ref: null }],
            characterIds,
            missionId: null,
            missionPhase: null,
            failedKey: key,
            error: `建档「${m.name}」被 core 拒绝（${result.code}）· 已建档 ${characterIds.length} 个角色真实存在，任务未立`,
          };
        }
        steps.push({ key, command: 'character.create', executed: true, ref: { kind: 'character', id: result.character.id } });
        characterIds.push(result.character.id);
      }

      // mission.create：unitIds 用真实单位 id（`unit_<characterId>`，形状唯一真相 = unit-projection）
      const missionKey = 'mission.create';
      const mission: { readonly id: string } | null = (() => {
        const mc = p.plannedCommands.find((c) => c.command === 'mission.create');
        const payload = (mc?.payload ?? {}) as {
          title?: string;
          brief?: MissionBrief;
        };
        return options.missions.createMission({
          title: payload.title ?? `一句话建队 · ${p.templateLabel}`,
          unitIds: characterIds.map((id) => `${CHARACTER_UNIT_ID_PREFIX}${id}`),
          brief: payload.brief,
          priority: DEFAULT_MISSION_PRIORITY,
        });
      })();
      if (!mission) {
        return {
          previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
          status: 'failed',
          steps: [...steps, { key: missionKey, command: 'mission.create', executed: false, ref: null }],
          characterIds,
          missionId: null,
          missionPhase: null,
          failedKey: missionKey,
          error: `立任务被 core 拒绝 · 已建档 ${characterIds.length} 个角色真实存在，任务未立`,
        };
      }
      steps.push({ key: missionKey, command: 'mission.create', executed: true, ref: { kind: 'mission', id: mission.id } });

      // ===== G3 确认链补开工步：接单即开工（开工语义单源 core decideMission，decide+start 原子串）=====
      const confirmKey = 'mission.confirm';
      let decided: { readonly id: string; readonly phase: string } | null = null;
      let decideError: string | null = null;
      try {
        decided = options.missions.decideMission(mission.id, 'accept');
      } catch (error) {
        decideError = error instanceof Error ? error.message : String(error);
      }
      if (!decided) {
        // 写后失败如实回执：编组任务真实存在但未开工 —— 不回滚角色、不回滚编组、不编造相位。
        return {
          previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
          status: 'failed',
          steps: [...steps, { key: confirmKey, command: 'mission.confirm', executed: false, ref: { kind: 'mission', id: mission.id } }],
          characterIds,
          missionId: mission.id,
          missionPhase: 'pending',
          failedKey: confirmKey,
          error: decideError
            ? `开工被 core 拒绝（${decideError}）· 编组任务 ${mission.id} 真实存在但停在 pending，未开工（不回滚）`
            : `开工被 core 拒绝 · 编组任务 ${mission.id} 真实存在但停在 pending，未开工（不回滚）`,
        };
      }
      // 开工事实如实记：running = 已开工；confirmed = 已接单但排队未开工（超预算停，不伪造 running）。
      //   decide('accept') 只会产出这两态；其余字符串理论不可达，按 pending 如实记（不编 running）。
      const missionPhase: TeamPreviewConfirmResult['missionPhase'] = decided.phase === 'running'
        ? 'running'
        : decided.phase === 'confirmed' ? 'confirmed' : 'pending';
      // 执行日志补上开工步（executed:true，ref 指向编组任务）—— 成败两条路径的 steps 都要记全。
      steps.push({ key: confirmKey, command: 'mission.confirm', executed: true, ref: { kind: 'mission', id: mission.id } });

      // ===== 全部成功：标记 + 记幂等键 =====
      previews.set(previewId, { ...p, status: 'confirmed' });
      usedIdempotencyKeys.add(input.idempotencyKey);
      return {
        previewId, instanceId: p.instanceId, idempotencyKey: input.idempotencyKey,
        status: 'succeeded', steps, characterIds, missionId: mission.id, missionPhase,
        failedKey: null, error: null,
      };
    },
  };
  return service;
}
