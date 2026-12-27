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

import { scopeOf } from '../../core/project/entity-scope';
import { DEFAULT_TASK_MAX_OUTPUT_EVENTS, type CharacterView, type UnitView } from '../../core/types';

import {
  DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
  DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
} from './eval-optimize-loop';

// ============================================================================
// 有界常量（计划本身随广播/读回走 HTTP，体积必须有界；口径与 mission MCP 工具一致）
// ============================================================================

/** 目标长度上限（码点）——「一句话」目标，不收长文。 */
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
// 内部工具（有界 + 确定性，不用 Math.random）
// ============================================================================

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 按码点截断（中文场景按 length 截会把代理对截半）。 */
function clip(value: string, max: number): string {
  const points = Array.from(value);
  return points.length <= max ? value : points.slice(0, max).join('');
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}

/**
 * 「可用单位」：绑定该角色、在线（缺省在线）、且不是 offline / error。
 * busy 允许 —— 任务排队由既有任务状态机管，计划不替它裁决忙闲。
 */
function usableUnitOf(units: readonly UnitView[], characterId: string): UnitView | null {
  return units.find((unit) => unit.characterId === characterId
    && unit.online !== false
    && unit.status !== 'offline'
    && unit.status !== 'error') ?? null;
}

function normalizeGoal(raw: unknown): string {
  if (typeof raw !== 'string') throw new TeamPlanError('bad-goal-shape', '目标必须是字符串');
  const goal = raw.trim();
  if (goal.length === 0) throw new TeamPlanError('empty-goal', '目标不能为空：一句话说清要把什么做完');
  if (/\r|\n/u.test(goal) || hasControlCharacter(goal)) {
    throw new TeamPlanError('bad-goal-shape', '目标必须是单句：去掉换行与控制字符');
  }
  if (codePointLength(goal) > MAX_TEAM_PLAN_GOAL_CODEPOINTS) {
    throw new TeamPlanError('bad-goal-shape', `目标超过 ${MAX_TEAM_PLAN_GOAL_CODEPOINTS} 码点上限`);
  }
  return goal;
}

function normalizeInstanceId(raw: unknown): string {
  if (typeof raw !== 'string') throw new TeamPlanError('bad-instance-id', '副本 id 必须是字符串');
  const instanceId = raw.trim();
  if (instanceId.length === 0 || instanceId.length > 200 || hasControlCharacter(instanceId)) {
    throw new TeamPlanError('bad-instance-id', '副本 id 不能为空、不能含控制字符，且最长 200 字符');
  }
  return instanceId;
}

function normalizeMemberId(raw: unknown, code: TeamPlanIssueCode, label: string): string {
  if (typeof raw !== 'string') throw new TeamPlanError(code, `${label} id 必须是字符串`);
  const id = raw.trim();
  if (id.length === 0 || codePointLength(id) > MAX_TEAM_PLAN_MEMBER_ID_CODEPOINTS || hasControlCharacter(id)) {
    throw new TeamPlanError(code, `${label} id 不能为空、不能含控制字符，且最长 ${MAX_TEAM_PLAN_MEMBER_ID_CODEPOINTS} 码点`);
  }
  return id;
}

function normalizeVerificationCommands(raw: readonly string[] | undefined): readonly string[] {
  // undefined = 调用方没给验证 —— 缺真实验证必须拒绝（LRA 纪律），不回退任何默认弱检查。
  if (raw === undefined) {
    throw new TeamPlanError('missing-verification-commands',
      '缺真实验证命令：调用方必须显式提供至少一条非空、真实字符串命令，全部 exit 0 才算完成 —— 不用默认弱检查冒充真实验证');
  }
  if (!Array.isArray(raw)) throw new TeamPlanError('bad-verification-commands', '验证命令必须是字符串数组');
  if (raw.length > MAX_TEAM_PLAN_VERIFICATION_COMMANDS) {
    throw new TeamPlanError('bad-verification-commands',
      `验证命令超过 ${MAX_TEAM_PLAN_VERIFICATION_COMMANDS} 条上限`);
  }
  const trimmed: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw new TeamPlanError('bad-verification-commands', '每条验证命令都必须是字符串');
    }
    const command = entry.trim();
    if (command.length === 0) {
      throw new TeamPlanError('missing-verification-commands',
        '缺真实验证命令：护栏要求至少一条非空命令，全部 exit 0 才算完成，不许自称完成');
    }
    if (codePointLength(command) > MAX_TEAM_PLAN_COMMAND_CODEPOINTS) {
      throw new TeamPlanError('bad-verification-commands',
        `单条验证命令超过 ${MAX_TEAM_PLAN_COMMAND_CODEPOINTS} 码点上限`);
    }
    if (!trimmed.includes(command)) trimmed.push(command);
  }
  // 空列表与「全空白条目」同样 = 没有真实验证，拒绝生成。
  if (trimmed.length === 0) {
    throw new TeamPlanError('missing-verification-commands',
      '缺真实验证命令：护栏要求至少一条非空命令，全部 exit 0 才算完成，不许自称完成');
  }
  return trimmed;
}

function resolveCharacter(
  characters: readonly CharacterView[],
  id: string,
  codes: { readonly unknown: TeamPlanIssueCode; readonly crossInstance: TeamPlanIssueCode },
  label: string,
  instanceId: string,
): CharacterView {
  const character = characters.find((item) => item.id === id);
  if (!character) {
    throw new TeamPlanError(codes.unknown,
      `${label}「${id}」不在当前角色名册：默认计划只能从真实存在的成员生成，不伪造角色`);
  }
  // 副本归属以 instanceId 字段为准（N4b 规则①：禁止解析 id 字符串判身份）；
  // 缺省 / null 按 COALESCE 口径归默认沙盒（与落库层 / 桥接层同一份 scopeOf）。
  if (scopeOf(character.instanceId) !== scopeOf(instanceId)) {
    throw new TeamPlanError(codes.crossInstance,
      `${label}「${character.name}」归属副本「${scopeOf(character.instanceId)}」，不属于当前副本「${instanceId}」`);
  }
  return character;
}

function memberOf(role: TeamPlanMember['role'], character: CharacterView, unit: UnitView): TeamPlanMember {
  return {
    role,
    characterId: character.id,
    characterName: character.name,
    unitId: unit.id,
    unitName: unit.name,
  };
}

// ============================================================================
// 纯生成器
// ============================================================================

/** 子任务模板的固定 key 与 DAG（2..6 个节点：实施 → 真实验证 → 独立复核 → driver 确认收尾）。 */
const SUBTASK_TEMPLATE = ['implement', 'verify', 'review', 'driver-confirm'] as const;

/**
 * 从一句目标 + 选定主控生成草稿团队计划。
 *
 * 确定性分工（无显式复核者时）：
 * - 实施者 = 副本名册顺序里第一个「非主控且绑定可用单位」的角色（编排者-工人）；
 * - 复核者 = 主控本人（与实施者不同 character，符合「父会话独立复核」惯例）。
 * 显式给复核者时：主控承接实施（用户已表达 evaluator-optimizer 最小队形）。
 * 只有主控可用时如实拒绝「缺独立复核者」—— 不复制主控冒充两人。
 */
export function generateTeamPlan(
  input: TeamPlanCreateInput,
  context: TeamPlanContext,
  options: TeamPlanGenerateOptions = {},
): TeamPlan {
  const characters = context.characters ?? [];
  const units = context.units ?? [];

  // ① 确认者：当前活跃 driver / 副驾（合并、超预算、超轮次的决策者）。
  const activeDriver = (context.activeDriver ?? '').trim();
  if (!activeDriver) {
    throw new TeamPlanError('no-active-driver',
      '当前副本没有活跃 driver / 副驾：合并与预算确认点无人担当，拒绝生成计划（护栏缺护栏不上线）');
  }

  // ② 目标 / 副本 / 验证命令。
  const goal = normalizeGoal(input.goal);
  const instanceId = normalizeInstanceId(input.instanceId);
  const commands = normalizeVerificationCommands(input.verificationCommands);

  // ③ 主控：真实存在 → 属于当前副本 → 绑定可用单位。
  const lead = resolveCharacter(characters, normalizeMemberId(input.leadCharacterId, 'bad-lead-character-id', '主控'),
    { unknown: 'unknown-lead-character', crossInstance: 'lead-character-cross-instance' }, '主控', instanceId);
  const leadUnit = usableUnitOf(units, lead.id);
  if (!leadUnit) {
    throw new TeamPlanError('lead-character-without-usable-unit',
      `主控「${lead.name}」没有绑定可用单位（未绑定 / 离线 / error）：无单位可承接实施与收尾`);
  }

  // ④ 实施者与独立复核者（复核者 ≠ 实施者，禁止自批）。
  let implementer: CharacterView;
  let implementerUnit: UnitView;
  let reviewer: CharacterView;
  let reviewerUnit: UnitView;
  if (input.reviewerCharacterId !== undefined) {
    const explicit = resolveCharacter(characters,
      normalizeMemberId(input.reviewerCharacterId, 'bad-reviewer-character-id', '复核者'),
      { unknown: 'unknown-reviewer-character', crossInstance: 'reviewer-character-cross-instance' },
      '复核者', instanceId);
    const explicitUnit = usableUnitOf(units, explicit.id);
    if (!explicitUnit) {
      throw new TeamPlanError('reviewer-character-without-usable-unit',
        `复核者「${explicit.name}」没有绑定可用单位（未绑定 / 离线 / error）：复核要跑真实证据链，不能纸面复核`);
    }
    // 显式复核者 ⇒ 主控承接实施；同一 character 直接拒绝。
    if (explicit.id === lead.id) {
      throw new TeamPlanError('reviewer-conflicts-with-implementer',
        `复核者「${explicit.name}」与实施者（主控本人）是同一 character：禁止自批，独立复核者必须是不同角色`);
    }
    implementer = lead;
    implementerUnit = leadUnit;
    reviewer = explicit;
    reviewerUnit = explicitUnit;
  } else {
    let worker: CharacterView | null = null;
    let workerUnit: UnitView | null = null;
    for (const candidate of characters) {
      // 与 resolveCharacter 同一份归属口径：缺省 / null 归默认沙盒（COALESCE），不解析 id 字符串。
      if (scopeOf(candidate.instanceId) !== scopeOf(instanceId) || candidate.id === lead.id) continue;
      const unit = usableUnitOf(units, candidate.id);
      if (unit) {
        worker = candidate;
        workerUnit = unit;
        break;
      }
    }
    if (!worker || !workerUnit) {
      throw new TeamPlanError('no-independent-reviewer',
        `当前副本「${instanceId}」除了主控「${lead.name}」没有可用的其他角色：缺独立复核者，如实拒绝 —— 不复制主控冒充两人`);
    }
    implementer = worker;
    implementerUnit = workerUnit;
    reviewer = lead;
    reviewerUnit = leadUnit;
  }

  // ⑤ 子任务合同：固定 4 节点 DAG，brief 全部由真实成员、真实命令与护栏常量构成。
  const commandSummary = commands.join('；');
  const goalCited = clip(goal, 120);
  const subtasks: TeamPlanSubtask[] = [
    {
      key: 'implement',
      title: clip(`实施：${goal}`, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
      unitIds: [implementerUnit.id],
      brief: {
        requirements: clip(`围绕目标「${goalCited}」完成实现：交付满足目标、可独立验证的改动，不越出本任务范围。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        acceptance: clip('实现完成且不破坏既有行为；下游 verify 节点的全部真实验证命令 exit 0 才算通过，不得以实施者自述完成代替真实验证。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        deliverables: clip('满足目标的代码/配置改动 + 简短交付说明（改动文件清单与关键决策摘要），全部落在任务声明的写范围内。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        constraints: clip(`在实施者单位的独立 worktree 内作业；受共享护栏约束：总轮次 ≤${DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS}（含首轮）、整个自循环共享超时与输出事件预算、在制品 ≤${DEFAULT_MISSION_WIP_LIMIT}；不得自行合并主干。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
      },
      dependsOnKeys: [],
      instanceId,
      purpose: '实施节点：交付真实改动；完成后才允许进入真实验证。',
    },
    {
      key: 'verify',
      title: clip(`真实验证：${goal}`, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
      unitIds: [implementerUnit.id],
      brief: {
        requirements: clip(`在真实工作目录逐条执行全部真实验证命令并记录结果：${clip(commandSummary, 380)}。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        acceptance: clip('每条命令 exit 0 且未超时；任何一条失败即验证失败 —— 如实记录 stdout/stderr 与 exit code，不粉饰、不改判。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        deliverables: clip('验证记录（命令、exit code、耗时、输出摘要）作为独立复核与合并确认的证据输入。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        constraints: clip('验证命令与计划 guardrails.verificationCommands 完全一致，不得替换、增删或跳过；「无证据即未通过」。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
      },
      dependsOnKeys: ['implement'],
      instanceId,
      purpose: '真实验证节点：以真实命令输出为停止条件，不允许“写完就完成”。',
    },
    {
      key: 'review',
      title: clip(`独立复核：${goal}`, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
      unitIds: [reviewerUnit.id],
      brief: {
        requirements: clip(`由与实施者不同角色的复核者「${reviewer.name}」独立复核：对照四段合同检查 diff、验证记录与目标达成度。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        acceptance: clip('结论为 pass 仅当真实验证全部通过且改动满足验收标准；发现差异必须给出结构化 differences（expected/actual）供返修。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        deliverables: clip('结构化复核结论（pass/rework + summary + differences），作为活跃 driver 合并确认的依据。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        constraints: clip(`复核者（${reviewer.name}）不得是实施者（${implementer.name}）本人，不得自批；复核只基于真实证据（diff 与验证输出），不接受实施者自述。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
      },
      dependsOnKeys: ['verify'],
      instanceId,
      purpose: '独立复核节点：evaluator-optimizer 的独立评估侧，消费真实验证证据。',
    },
    {
      key: 'driver-confirm',
      title: clip(`合并确认与收尾：${goal}`, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
      unitIds: [leadUnit.id],
      brief: {
        requirements: clip(`在实施、真实验证与独立复核全部通过后，由当前活跃 driver「${activeDriver}」确认合并与收尾；主控单位挂名跟踪收尾状态。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        acceptance: clip('活跃 driver 给出 approve_merge 或明确的返修/停止决策并留审计记录；没有 driver 确认不得合并。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        deliverables: clip('driver 决策记录（确认点、理由、追加的预算或轮次）与任务收尾状态。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
        constraints: clip(`自循环与实施者不得自行 merge；超预算或超轮次同样由 driver「${activeDriver}」决策继续、追加或停止；一键停止走既有 evaluation halt 并保留现场。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
      },
      dependsOnKeys: ['verify', 'review'],
      instanceId,
      purpose: '确认节点：合并/超预算/超轮次由当前活跃 driver 决策，自循环不自我确认。',
    },
  ];

  // ⑥ 用包的**同一份**纯函数校验生成的 DAG（不是自称兼容；校验不过即拒绝，不产出半份合同）。
  const specs: MissionDecompositionSpec[] = subtasks.map((subtask) => ({
    key: subtask.key,
    title: subtask.title,
    unitIds: subtask.unitIds,
    brief: subtask.brief,
    dependsOnKeys: subtask.dependsOnKeys,
    instanceId: subtask.instanceId,
  }));
  const validation = validateMissionDecomposition(specs);
  if (!validation.ok) {
    throw new TeamPlanError('decomposition-invalid',
      `生成的拆解合同未通过 validateMissionDecomposition：${validation.issues
        .map((issue) => `${issue.code}${issue.key ? `@${issue.key}` : ''}${issue.detail ? `(${issue.detail})` : ''}`)
        .join('；')}`);
  }

  // ⑦ 命令编排：只描述真实既有命令的载荷形状；mission id 以 null 占位 + fills 声明来源。
  const parentBrief: MissionBrief = {
    requirements: clip(`目标：${goal}`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
    acceptance: clip('全部子任务 done；DAG 中真实验证与独立复核节点通过；聚合验收按父任务完成门执行。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
    deliverables: clip('按 subtasks 合同产出的交付物与验证/复核证据。', MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
    constraints: clip(`草稿合同，未派发任何命令；在制品 ≤${DEFAULT_MISSION_WIP_LIMIT}；合并/超预算/超轮次由活跃 driver「${activeDriver}」确认，自循环不得自行 merge。`, MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS),
  };
  const prompt = clip(
    `[STRATIX_TEAM_PLAN] 目标：${goal}\n`
    + `实施者：${implementer.name}；独立复核者：${reviewer.name}；活跃 driver：${activeDriver}\n`
    + `按团队计划子任务合同与 DAG 推进；真实验证命令全部 exit 0 且独立复核 pass 才算完成；`
    + `合并/超预算/超轮次由活跃 driver 确认；不得自行 merge。`,
    2000,
  );

  const creationSteps: TeamPlanCommandStep[] = [
    {
      key: 'create-parent',
      summary: '创建父编组任务（草稿：不指派单位、不确认开工）；产出真实 parent mission id 供后续步骤填入。',
      command: 'mission.create',
      payload: {
        type: 'mission.create',
        title: clip(goal, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
        unitIds: [],
        priority: DEFAULT_MISSION_PRIORITY,
        brief: parentBrief,
      },
      produces: ['parent-mission'],
      fills: [],
      requiresConfirmationBy: null,
      executed: false,
    },
    {
      key: 'decompose-children',
      summary: '把父任务一次拆解为子任务（合同与 DAG 见 subtasks，已经 validateMissionDecomposition 校验）；子任务带真实单位名单 → 落在 pending 待确认，不擅自开工。',
      command: 'mission.decompose',
      payload: {
        type: 'mission.decompose',
        missionId: null,
        specs,
      },
      produces: SUBTASK_TEMPLATE.map((key) => `child:${key}`),
      fills: [{
        field: 'missionId',
        from: 'parent-mission',
        note: 'create-parent 真实落地后的 mission id；本计划不预填假 id',
      }],
      requiresConfirmationBy: null,
      executed: false,
    },
    ...SUBTASK_TEMPLATE.map((key): TeamPlanCommandStep => {
      const subtask = subtasks.find((item) => item.key === key);
      if (!subtask) {
        throw new TeamPlanError('decomposition-invalid', `子任务模板 key「${key}」没有对应合同（不应发生）`);
      }
      return {
        key: `confirm:${key}`,
        summary: `在「${key}」的全部前置子任务 done 后，确认它开工（core 只认 pending）；由活跃 driver 放行。`,
        command: 'mission.confirm',
        payload: {
          type: 'mission.confirm',
          missionId: null,
          decision: 'accept',
        },
        produces: [],
        fills: [{
          field: 'missionId',
          from: `child:${key}`,
          note: 'decompose-children 真实落地后该 key 对应的子任务 mission id',
        }],
        requiresConfirmationBy: activeDriver,
        executed: false,
      };
    }),
    {
      key: 'start-evaluation',
      summary: '为执行单派生的实施任务启动评估-优化自循环（实施者/复核者/验证命令/护栏见 guardrails）；taskId 填入真实 URL 路径参数、workspace 由执行单用真实值填入，本计划不虚构（instanceId 由服务端从任务档案推导，不在 body 里传）。',
      command: 'evaluation.start',
      payload: {
        type: 'evaluation.start',
        endpoint: 'POST /api/tasks/:taskId/evaluation',
        // 既有路由从 URL path 取 taskId、从任务档案（TaskResultEnvelope）推导 instanceId —— body 不携带两者。
        pathParams: { taskId: null },
        body: {
          prompt,
          implementerId: implementer.id,
          reviewerId: reviewer.id,
          workspace: { cwd: null, branch: null, baseCommit: null },
          verificationCommands: [...commands],
          maxAttempts: DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
          timeoutMs: DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
          maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
        },
      },
      produces: [],
      fills: [
        { field: 'pathParams.taskId', from: 'execution-order:task-id', note: '执行单真实派生出的任务 id，填入 URL 路径参数 /api/tasks/:taskId/evaluation' },
        { field: 'body.workspace', from: 'execution-order:workspace', note: '执行单真实创建的 worktree cwd / branch / baseCommit' },
      ],
      requiresConfirmationBy: null,
      executed: false,
    },
  ];

  // ⑧ 组装草稿计划（稳定、可序列化、可读回）。
  const createdAt = (options.now ?? Date.now)();
  const planId = options.planId ?? `team_plan_${createdAt}_1`;
  if (!/^[A-Za-z0-9_-]+$/.test(planId)) throw new Error('planId 含非法字符');
  const notes: readonly string[] = [
    '草稿计划：仅生成合同，未派发任何 core 命令 —— mission.create / mission.decompose / mission.confirm 与 eval loop.start 都没有执行，每一步 executed=false。',
    `子任务合同已通过 @stratix-rts/task-engine 的 validateMissionDecomposition 校验（${subtasks.length} 个节点 ∈ 2..6，四段 brief 齐全，DAG 无环）。`,
    `真实验证（${commands.length} 条命令）与独立复核（${reviewer.name} ≠ 实施者 ${implementer.name}）已纳入 DAG，不允许“写完就完成”。`,
    `合并、超预算、超轮次由当前活跃 driver「${activeDriver}」确认；自循环不得自行 merge。`,
    '一键停止：POST /api/tasks/:taskId/evaluation/halt（既有 evaluation halt 能力，保留现场与已产出）。本合同只描述既有能力，不新造停止状态机。',
    'parent / 子任务 mission id 均以 null 占位并在 fills 里声明来源，由后续执行单在真实落地后填入；本计划不含任何虚构 mission id。',
  ];

  return {
    version: 1,
    planId,
    status: 'draft',
    goal,
    instanceId,
    activeDriver,
    createdAt,
    lead: memberOf('lead', lead, leadUnit),
    implementer: memberOf('implementer', implementer, implementerUnit),
    reviewer: memberOf('reviewer', reviewer, reviewerUnit),
    parentMission: {
      idPlanKey: 'parent-mission',
      missionId: null,
      title: clip(goal, MAX_TEAM_PLAN_TITLE_CODEPOINTS),
      brief: parentBrief,
    },
    subtasks,
    guardrails: {
      maxAttempts: DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
      timeoutMs: DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
      maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
      wipLimit: DEFAULT_MISSION_WIP_LIMIT,
      verificationCommands: [...commands],
      mergeAndBudgetConfirmedBy: activeDriver,
      selfMergeAllowed: false,
      sharedBudgetAcrossAttempts: true,
    },
    stopContract: {
      capability: 'evaluation-halt',
      httpEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
      serviceMethod: 'EvalOptimizeLoopService.haltForTask',
      guarantees: [
        '立即通过 AbortSignal 中止当前阶段',
        '保留已落盘轮次、diff、真实测试输出与 worktree 路径',
        '不清理现场：续作或人工接管都可从保留状态继续',
      ],
    },
    creationSteps,
    notes,
  };
}

// ============================================================================
// 窄 service：有界进程内 store（本单不要求重启持久化）
// ============================================================================

export interface TeamPlanStore {
  save(plan: TeamPlan): void;
  get(planId: string): TeamPlan | null;
  list(): readonly TeamPlan[];
}

export function createMemoryTeamPlanStore(initial: readonly TeamPlan[] = []): TeamPlanStore {
  const plans = new Map(initial.map((plan) => [plan.planId, clone(plan)]));
  return {
    save(plan): void {
      plans.set(plan.planId, clone(plan));
    },
    get(planId): TeamPlan | null {
      const plan = plans.get(planId);
      return plan ? clone(plan) : null;
    },
    list(): readonly TeamPlan[] {
      return [...plans.values()]
        // 最新优先；同 createdAt 时按 planId 降序 tie-break（默认 id 内嵌递增 sequence ⇒ 序号大者更新）。
        .sort((a, b) => b.createdAt - a.createdAt || b.planId.localeCompare(a.planId))
        .map(clone);
    },
  };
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

export function createTeamPlanService(options: TeamPlanServiceOptions): TeamPlanService {
  const store = options.store ?? createMemoryTeamPlanStore();
  const now = options.now ?? Date.now;
  const maxPlans = options.maxPlans ?? MAX_TEAM_PLANS;
  let sequence = 0;

  return {
    create(input): TeamPlan {
      // 先验副本 id 形状再读上下文：不给 resolveContext 喂垃圾输入。
      const instanceId = normalizeInstanceId(input.instanceId);
      const existing = store.list();
      if (existing.length >= maxPlans) {
        throw new TeamPlanError('plan-store-full',
          `团队计划数已达上限 ${maxPlans}：计划是合同不是缓存，满员拒绝新建（请先收敛既有草稿）`);
      }
      const context = options.resolveContext(instanceId);
      const createdAt = now();
      sequence += 1;
      const planId = options.createPlanId?.(createdAt, sequence) ?? `team_plan_${createdAt}_${sequence}`;
      const plan = generateTeamPlan(input, context, { now: () => createdAt, planId });
      store.save(plan);
      return plan;
    },

    get(planId): TeamPlan | null {
      return store.get(planId);
    },

    list: (): readonly TeamPlan[] => store.list(),
  };
}
