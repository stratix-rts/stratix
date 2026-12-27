/**
 * task_211_01 · 一句话建队①：把一句人话目标与用户选定主控生成**可执行、可读回的团队计划草稿**。
 *
 * 边界（合同）：
 * - 纯函数 + 窄 service：零 IO、零 dispatch —— 生成计划不等于开工，绝不发
 *   mission.create / mission.decompose / mission.confirm / eval loop.start。
 * - 复用既有机制，不另造工作流引擎：子任务合同直接映射 @stratix-rts/task-engine 的
 *   MissionDecompositionSpec，并用**同一份** validateMissionDecomposition 校验 DAG
 *   （不是自称兼容）；护栏复用 eval-optimize-loop 与 core/task-engine 的既有常量；
 *   一键停止指向既有 evaluation halt 能力，只描述、不新造停止状态机。
 * - 成员只从当前副本的真实 characters / units 里选：不伪造角色、不新建角色、
 *   不复制主控冒充复核者；复核者与实施者必须是不同 character（缺人如实拒绝）。
 * - 命令编排只**描述**真实既有命令的载荷形状；mission id 一律 null 占位 +
 *   fills 声明来源，由后续执行单在真实落地后填入 —— 不生成假 mission id、
 *   每一步 executed 恒为 false。
 */

import {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  validateMissionDecomposition,
  type MissionBrief,
  type MissionDecompositionSpec,
} from '@stratix-rts/task-engine';

import type { CharacterView, UnitView } from '../core/types';

import {
  DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
} from './eval-optimize';

// ============================================================================
// 契约层（M1-a 拷贝语义副本）：常量 + 类型 + 窄 service 接口（实现留 app 层）
// ============================================================================

export const MAX_TEAM_PLAN_GOAL_CODEPOINTS = 500;
/** 标题上限（码点）——与 stratix_mission_create 的 200 码点同口径。 */
export const MAX_TEAM_PLAN_TITLE_CODEPOINTS = 200;
/** brief 单段上限（码点）——与 stratix_mission_decompose 的 500 码点同口径。 */
export const MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS = 500;
/** 真实验证命令条数上限。 */
export const MAX_TEAM_PLAN_VERIFICATION_COMMANDS = 8;
/** 单条验证命令长度上限（码点）。 */
export const MAX_TEAM_PLAN_COMMAND_CODEPOINTS = 200;
/** character / unit id 长度上限（码点）。 */
export const MAX_TEAM_PLAN_MEMBER_ID_CODEPOINTS = 128;
/** 有界进程内计划 store 的容量上限；满员拒绝新建（不静默淘汰，计划是合同不是缓存）。 */
export const MAX_TEAM_PLANS = 64;
/** 读回正文大小上限（JSON 字节数）；计划有界构造，这是防御性闸门。 */
export const MAX_TEAM_PLAN_RESPONSE_BYTES = 262_144;

// ============================================================================
// 结构化拒绝
// ============================================================================

export type TeamPlanIssueCode =
  /** 目标缺失 / 纯空白。 */
  | 'empty-goal'
  /** 目标不是字符串、含换行或控制字符、超长。 */
  | 'bad-goal-shape'
  /** 副本 id 形状非法（空 / 控制字符 / 超 200）。 */
  | 'bad-instance-id'
  /** 主控 character id 形状非法。 */
  | 'bad-lead-character-id'
  /** 主控不在当前名册（伪造角色）。 */
  | 'unknown-lead-character'
  /** 主控存在但归属其他副本（跨副本角色）。 */
  | 'lead-character-cross-instance'
  /** 主控没有绑定可用单位。 */
  | 'lead-character-without-usable-unit'
  /** 当前副本没有活跃 driver / 副驾可担当确认者。 */
  | 'no-active-driver'
  /** 显式复核者 character id 形状非法。 */
  | 'bad-reviewer-character-id'
  /** 显式复核者不在名册（伪造角色）。 */
  | 'unknown-reviewer-character'
  /** 显式复核者归属其他副本。 */
  | 'reviewer-character-cross-instance'
  /** 显式复核者没有绑定可用单位。 */
  | 'reviewer-character-without-usable-unit'
  /** 复核者与实施者是同一 character（禁止自批）。 */
  | 'reviewer-conflicts-with-implementer'
  /** 当前副本没有可担当独立复核者的角色（如实报缺人，不复制主控冒充两人）。 */
  | 'no-independent-reviewer'
  /** 缺真实验证命令（空列表 / 全空白）。 */
  | 'missing-verification-commands'
  /** 验证命令形状非法（非字符串 / 超条数 / 超长）。 */
  | 'bad-verification-commands'
  /** 计划 store 已满（有界）。 */
  | 'plan-store-full'
  /** 防御性：生成的拆解合同未通过包纯函数校验（生成是确定性的，正常不可达）。 */
  | 'decomposition-invalid';

export class TeamPlanError extends Error {
  constructor(readonly code: TeamPlanIssueCode, message: string) {
    super(message);
    this.name = 'TeamPlanError';
  }
}

// ============================================================================
// 输入 / 上下文 / 计划形状
// ============================================================================

export interface TeamPlanCreateInput {
  /** 非空单句目标（trim 后 1..500 码点，不含换行 / 控制字符）。 */
  readonly goal: string;
  /** 副本 id：成员与子任务都落在这个副本。 */
  readonly instanceId: string;
  /** 用户选定的主控 character id（必须真实存在、属于该副本、绑定可用单位）。 */
  readonly leadCharacterId: string;
  /** 可选显式复核者；缺省由生成器从副本名册确定性挑选（实施者=首个非主控可用角色，复核者=主控）。 */
  readonly reviewerCharacterId?: string;
  /**
   * 真实验证命令（**必填**，全部真实 exit 0 才算完成）。
   * 调用方必须显式提供至少一条非空、真实字符串命令；
   * undefined / 空列表 / 全空白条目一律按「缺验证命令」结构化拒绝 ——
   * LRA 纪律「缺真实验证必须拒绝」，不用默认弱检查冒充目标的真实验证。
   */
  readonly verificationCommands: readonly string[];
}

/** 生成上下文：调用方（生产 = gateway 装配）从真实 core store 与 driver 注册表读出。 */
export interface TeamPlanContext {
  readonly characters: readonly CharacterView[];
  readonly units: readonly UnitView[];
  /** 当前活跃 driver / 副驾标识（确认者）；空 = 缺确认者，拒绝生成。 */
  readonly activeDriver: string | null;
}

export interface TeamPlanMember {
  readonly role: 'lead' | 'implementer' | 'reviewer';
  readonly characterId: string;
  readonly characterName: string;
  readonly unitId: string;
  readonly unitName: string;
}

export interface TeamPlanSubtask {
  /** 客户端 key：拆解内稳定唯一，依赖用它互相引用。 */
  readonly key: string;
  readonly title: string;
  /** 真实战场单位 id（来自当前副本名册，非空）。 */
  readonly unitIds: readonly string[];
  /** 四段合同，全部非空且 ≤500 码点（与 mission.decompose 同口径）。 */
  readonly brief: MissionBrief;
  readonly dependsOnKeys: readonly string[];
  readonly instanceId: string;
  /** 该节点在 DAG 里的角色说明（可读回）。 */
  readonly purpose: string;
}

export interface TeamPlanGuardrails {
  /** 最大总实施轮次（含首轮）= DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS。 */
  readonly maxAttempts: number;
  /** 整个自循环共享硬超时（ms）= DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS。 */
  readonly timeoutMs: number;
  /** 跨轮共享输出事件预算 = DEFAULT_TASK_MAX_OUTPUT_EVENTS。 */
  readonly maxOutputEvents: number;
  /** 在制品上限 = DEFAULT_MISSION_WIP_LIMIT。 */
  readonly wipLimit: number;
  /** 真实验证命令：全部真实 exit 0 才算完成，不许自称完成。 */
  readonly verificationCommands: readonly string[];
  /** 合并 / 超预算 / 超轮次的确认者 = 当前活跃 driver（缺人时升级人工，不冒充）。 */
  readonly mergeAndBudgetConfirmedBy: string;
  /** 自循环不得自行 merge。 */
  readonly selfMergeAllowed: false;
  /** 超时与输出事件预算跨所有轮次共享，不按轮重置。 */
  readonly sharedBudgetAcrossAttempts: true;
}

export interface TeamPlanStopContract {
  /** 既有能力：评估自循环一键 halt。 */
  readonly capability: 'evaluation-halt';
  /** 既有 HTTP 端点（按任务 halt）。 */
  readonly httpEndpoint: 'POST /api/tasks/:taskId/evaluation/halt';
  /** 同一能力的 service 入口。 */
  readonly serviceMethod: 'EvalOptimizeLoopService.haltForTask';
  /** 停止保证：立即中止当前阶段并保留现场。 */
  readonly guarantees: readonly string[];
}

export interface TeamPlanParentMission {
  /** 计划内引用 key：creationSteps 的 fills.from 用它指认「父任务 id」。 */
  readonly idPlanKey: 'parent-mission';
  /** 未创建：真实 mission id 由 create-parent 步骤落地后产生，绝不预填假 id。 */
  readonly missionId: null;
  readonly title: string;
  readonly brief: MissionBrief;
}

/** 载荷里 null 占位字段的填充合同：来源是计划内引用 key 或执行单产生的真实值。 */
export interface TeamPlanCommandFill {
  readonly field: string;
  readonly from: string;
  readonly note: string;
}

export interface TeamPlanCommandStep {
  readonly key: string;
  readonly summary: string;
  /** 真实既有命令 / 端点名，不发明新命令。 */
  readonly command: 'mission.create' | 'mission.decompose' | 'mission.confirm' | 'evaluation.start';
  /** 真实字段形状的载荷；待引用字段以 null 占位并在 fills 声明来源。 */
  readonly payload: Record<string, unknown>;
  /** 本步骤真实落地后产出的 id 记账 key。 */
  readonly produces: readonly string[];
  readonly fills: readonly TeamPlanCommandFill[];
  /** 开工 / 确认类步骤由当前活跃 driver 放行；null = 由执行单决定时机。 */
  readonly requiresConfirmationBy: string | null;
  /** 恒为 false：生成计划不等于开工，命令从未执行。 */
  readonly executed: false;
}

export interface TeamPlan {
  readonly version: 1;
  readonly planId: string;
  /** 生成计划 ≠ 开工：计划只会以草稿存在，开工由后续执行单经 driver 确认。 */
  readonly status: 'draft';
  readonly goal: string;
  readonly instanceId: string;
  readonly activeDriver: string;
  readonly createdAt: number;
  readonly lead: TeamPlanMember;
  readonly implementer: TeamPlanMember;
  readonly reviewer: TeamPlanMember;
  readonly parentMission: TeamPlanParentMission;
  readonly subtasks: readonly TeamPlanSubtask[];
  readonly guardrails: TeamPlanGuardrails;
  readonly stopContract: TeamPlanStopContract;
  readonly creationSteps: readonly TeamPlanCommandStep[];
  readonly notes: readonly string[];
}

export interface TeamPlanGenerateOptions {
  readonly now?: () => number;
  readonly planId?: string;
}

// ============================================================================
// 窄 service：有界进程内 store / service 接口（实现留 app 层）
// ============================================================================

export interface TeamPlanStore {
  save(plan: TeamPlan): void;
  get(planId: string): TeamPlan | null;
  list(): readonly TeamPlan[];
}

export interface TeamPlanServiceOptions {
  /** 从真实 core store 与 driver 注册表读上下文（生产装配在 gateway index.ts）。 */
  readonly resolveContext: (instanceId: string) => TeamPlanContext;
  readonly now?: () => number;
  readonly createPlanId?: (createdAt: number, sequence: number) => string;
  readonly store?: TeamPlanStore;
  /** 计划数上限；缺省 MAX_TEAM_PLANS，满员拒绝新建（合同不是缓存，不静默淘汰）。 */
  readonly maxPlans?: number;
}

export interface TeamPlanService {
  /** 只生成草稿计划；失败以 TeamPlanError 结构化拒绝，不产生 core 命令或半份计划。 */
  create(input: TeamPlanCreateInput): TeamPlan;
  get(planId: string): TeamPlan | null;
  list(): readonly TeamPlan[];
}
