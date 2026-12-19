/**
 * 任务看板 M0 的纯投影。
 *
 * 唯一任务事实源是 task_182 的 TaskResultEnvelope。WorldState 只补两类信封之外的
 * 既有元数据：任务原始 prompt（目标与失败重派载荷）和角色/项目显示名；相位、依赖
 * 阻断、改动量、验证、工作区与交付物一律读信封，绝不从 WorldState 另投一份状态。
 * 批量视图已由服务端按最近活动排序，这里分栏时稳定保序，不拿不完整的时间字段重排。
 */

import {
  compareMissionReadiness,
  DEFAULT_MISSION_WIP_LIMIT,
  deriveGoalTitle,
  GOAL_TITLE_MAX,
  missionPriorityOf,
  resolveMissionDependencies,
  scopeOf,
  shortMissionId,
  type MissionDependencyStatus,
  type MissionPriority,
  type MissionView,
} from '@stratix/task-engine';

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { CharacterTask, TaskStatus, WorldState } from '../../core/types';

import { resolveTaskStatusLine } from './task-status-line';

export const RECENT_COMPLETED_LIMIT = 20;
export const TASK_BOARD_VIEWS = ['active', 'done', 'failed'] as const;

/**
 * 「进行中」的相位集合（@since task_236）：任务看板「进行中」列与 RTS 顶栏「当前任务」共用这一份定义。
 *
 * why 不复用 @stratix/task-engine 的 isActiveTaskStatus：它把 queued 也算 active，
 *   而 queued 在看板上属于「待完成」列 —— 顶栏不能因此把排队任务说成"正在做"。
 *   终态（completed / failed / cancelled）两处都不显示。
 */
export const ONGOING_TASK_STATUSES: readonly TaskStatus[] = ['running', 'awaiting_approval'];

export type TaskBoardColumnId = 'queued' | 'running' | 'completed' | 'failed';

/**
 * 筛选切面（facet）：项目 / Agent / 状态三个维度各自的取值（@since mission_1797448002675_3 M1）。
 *
 * why 只是一份切面、不另存"筛选用的名字"：chips 上写什么，用户点下去看到的就得是什么 ——
 *   所以切面值直接由既有投影推出（WorldState 的显示名 + 信封的状态列），
 *   卡片正面与 chips 用同一份名字，不会出现「按 Alpha 工作区点进去看到的是 wsp_alpha」。
 */
export interface TaskBoardFilterFacet {
  /** 项目（副本）显示名；没有副本 ⇒ 未归属项目。 */
  readonly project: string;
  /** Agent（角色）显示名；查不到显示名 ⇒ 回落到角色 id（诚实，不编名字）。 */
  readonly agent: string;
  /** 状态维度 = 看板列（待完成 / 进行中 / 已完成 / 异常阻塞）。 */
  readonly status: TaskBoardColumnId;
}

/**
 * 异常卡的原因（纯投影：信封 + 依赖阻断，**绝不人工填写**）。
 *
 * why 两级来源（PRODUCT-task-cards §4「异常阻断列必须给原因」）：
 *   ① `blocked-by` —— 依赖阻断：前置任务失败/取消，这条跑不起来（信封的 blockedBy）。
 *   ② `death-reason` —— 失败死因：后端把失败任务输出的首行投成 `reason`
 *      （人话，如「执行超时：…」）；cancelled 没有这个字段（后端只给 failed 投影）。
 * 两者都没有 ⇒ null（不编原因）；机器失败码 `failureCode` 是另一条事实，留在状态胶囊里。
 */
export type TaskBoardReasonSource = 'blocked-by' | 'death-reason';

export interface TaskBoardReason {
  /** 人话原因（一行）。 */
  readonly text: string;
  /** 出处：依赖阻断 / 失败死因。 */
  readonly source: TaskBoardReasonSource;
}

/**
 * 异常卡的原因（纯函数：只读信封，不动任何状态）。
 *
 * why blocked 只写「被谁挡住」而不带 summary：summary 是挡住那条任务的输出首行，
 *   详情层的「依赖阻断」段已经把它连同前状态一起给了 —— 正面只给「谁」，
 *   详情给「为什么」，不把同一句话在同屏说两遍。
 */
export function taskBoardReason(result: TaskResultEnvelope): TaskBoardReason | null {
  const blocker = result.blockedBy;
  if (blocker) return { text: `被 ${blocker.taskId} 挡住`, source: 'blocked-by' };
  const reason = result.reason?.trim() ?? '';
  if (reason.length > 0) return { text: reason, source: 'death-reason' };
  return null;
}

/**
 * 重派载荷：这条任务的**原始需求全文**（重派就是「同一份原始指令再派一次」）。
 *
 * why 两个来源：WorldState 的任务元数据（有界快照 —— 任务超出范围就没了）
 *   → 信封的 `goalPrompt`（只有单条读口带，task_267 契约；点开卡片即拉到）。
 *   两个都没有 ⇒ null ⇒ **不给**重派按钮 —— 绝不能拿卡片标题或段摘要冒充原始指令。
 */
export function taskBoardReassignPrompt(
  result: TaskResultEnvelope,
  state: WorldState | null,
): string | null {
  const fromState = state?.tasks?.find((task) => task.id === result.taskId)?.prompt.trim() ?? '';
  if (fromState.length > 0) return fromState;
  const fromEnvelope = result.goalPrompt?.trim() ?? '';
  return fromEnvelope.length > 0 ? fromEnvelope : null;
}

export interface TaskBoardCardModel {
  readonly result: TaskResultEnvelope;
  /** 需求全文（任务的原始 prompt）。一个字符都不改，详情里的「需求全文」段读它。 */
  readonly goal: string;
  /** 异常卡的原因（纯投影）；null = 信封里没有可展示的原因。 */
  readonly reason: TaskBoardReason | null;
  /** 重派载荷 = 原始需求全文；null = 没有可安全重派的指令（不给重派按钮）。 */
  readonly reassignPrompt: string | null;
  /** 卡片正面用的短标题：从需求全文推导，绝不把全文铺在正面。 */
  readonly title: string;
  /** 卡片正面用的「角色 + 副本」，只含显示名，不含任何 ID。 */
  readonly ownerLabel: string;
  /** 筛选切面（项目 / Agent / 状态）；与卡片正面同一份名字。 */
  readonly facet: TaskBoardFilterFacet;
  /** 卡片正面用的时间标签（本地时间 YYYY-MM-DD HH:mm），缺失时是「未记录」。 */
  readonly timeLabel: string;
  /** 详情用的承接标签（含角色 ID），只在卡片详情里出现。 */
  readonly agentLabel: string;
  /** 详情用的项目标签（含副本 ID），只在卡片详情里出现。 */
  readonly projectLabel: string;
  readonly statusLabel: string;
  readonly changesLabel: string;
  readonly verificationLabel: string;
  readonly canCancel: boolean;
  readonly canReassign: boolean;
  readonly canApprove: boolean;
  readonly canEnterWorkspace: boolean;
}

export interface TaskBoardColumnModel {
  readonly id: TaskBoardColumnId;
  readonly title: string;
  readonly cards: readonly TaskBoardCardModel[];
  /** completed 列第 21 条起的历史；其余列恒为空。 */
  readonly history: readonly TaskBoardCardModel[];
  readonly count: number;
  readonly defaultOpen: boolean;
}

export interface TaskBoardModel {
  readonly columns: Readonly<Record<TaskBoardColumnId, TaskBoardColumnModel>>;
  readonly total: number;
}

export interface TaskBoardListPage {
  readonly tasks: readonly TaskResultEnvelope[];
  readonly nextCursor: string | null;
}

/** HUD 只声明端口形状；app/main 注入同构的 HTTP 实现，避免 app 反向依赖 HUD。 */
export interface TaskBoardReadPort {
  list(view: 'active' | 'done' | 'failed', cursor?: string, limit?: number): Promise<TaskBoardListPage>;
  get(taskId: string): Promise<TaskResultEnvelope>;
  readOutput(taskId: string): Promise<string | null>;
  /** task_186：自循环专用 halt；不是 core 的 queued cancel。 */
  haltEvaluation?(taskId: string): Promise<unknown>;
}

export const TASK_BOARD_COLUMN_TITLES: Readonly<Record<TaskBoardColumnId, string>> = {
  queued: '待完成',
  running: '进行中',
  completed: '已完成',
  failed: '异常阻断',
};

export const TASK_BOARD_STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  queued: '待完成',
  running: '进行中',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
};

/** 依赖失败/取消优先于自身 queued 等相位，进入异常阻断列。 */
export function taskBoardColumn(result: TaskResultEnvelope): TaskBoardColumnId {
  if (result.blockedBy) return 'failed';
  const status = result.status;
  // 「进行中」只有一份定义（ONGOING_TASK_STATUSES），看板列与顶栏当前任务据此对齐。
  if (ONGOING_TASK_STATUSES.includes(status)) return 'running';
  if (status === 'queued') return 'queued';
  if (status === 'completed') return 'completed';
  return 'failed';
}

function taskMetadata(state: WorldState | null, taskId: string): CharacterTask | null {
  return state?.tasks?.find((task) => task.id === taskId) ?? null;
}

function goalOf(result: TaskResultEnvelope, state: WorldState | null): string {
  const prompt = taskMetadata(state, result.taskId)?.prompt.trim();
  if (prompt) return prompt;
  // 编排任务即使 core 有界快照已经裁掉，也还有信封自身的段摘要可审计。
  const segment = result.segments.find((item) => item.taskId === result.taskId)
    ?? result.segments[0];
  return segment?.summary.trim() || result.taskId;
}

/** 卡片正面标题的长度上限（按码位计，不是 UTF-16 单元）。 */
export const TASK_BOARD_TITLE_MAX = GOAL_TITLE_MAX;

/**
 * 从需求全文推导卡片正面用的短标题（渐进披露：正面只放标题，全文放详情）。
 *
 * @since task_267：规则收进 @stratix/task-engine 的 deriveGoalTitle —— 这里只留薄包装，
 *   不再有第二份实现（服务端要用同一份规则把库行的需求全文折成信封里的目标标题）。
 */
export const taskBoardTitle = (goal: string): string => deriveGoalTitle(goal);

/**
 * 时间标签：本地时间 YYYY-MM-DD HH:mm（补零）。
 *
 * why 不用 UTC：看板读的是同一个人的任务时间轴，本地时间才与「什么时候做的」对得上。
 */
export function taskBoardTimeLabel(epochMs: number | null): string {
  if (epochMs === null) return '未记录';
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '未记录';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Agent 显示名（@since mission_1797448002675_3）：WorldState 的角色名；查不到就回落到角色 id。
 *
 * why 单独一份：卡片正面的「承接」与筛选 chips 的 Agent 维度必须是同一个名字 ——
 *   用户按「Neo」点下去，看到的就该是 Neo 的卡。
 */
function agentNameOf(result: TaskResultEnvelope, state: WorldState | null): string {
  const name = state?.characters.find((character) => character.id === result.characterId)?.name;
  return name ? name : result.characterId;
}

/**
 * 项目（副本）显示名（@since mission_1797448002675_3）：副本标题 → 副本 id → 未归属项目。
 *
 * why 不在这里补项目名：卡片正面的项目位今天写的就是副本标题或副本 id，
 *   筛选 chips 跟它对齐 ⇒ 按 chips 点下去看到的项目名与卡面上写的是同一个。
 */
function projectNameOf(result: TaskResultEnvelope, state: WorldState | null): string {
  if (!result.instanceId) return '未归属项目';
  const instance = state?.projectInstances?.find((item) => item.instanceId === result.instanceId);
  return instance?.title ? instance.title : result.instanceId;
}

/** 卡片正面用的「角色 + 副本」：只含显示名，绝不把 character_… / wsp_… 铺在正面。 */
function ownerLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
  return `${agentNameOf(result, state)} · ${projectNameOf(result, state)}`;
}

/**
 * 卡片时间：优先取信封的 endedAt ?? startedAt ?? createdAt（@since task_267），
 * 信封没有才回退 WorldState 任务元数据；两边都没有就是「未记录」。
 *
 * why 优先信封：WorldState 是有界快照，超出范围的任务在那里根本没有元数据（时间全是「未记录」）。
 */
function timeLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
  const fromEnvelope = result.endedAt ?? result.startedAt ?? result.createdAt ?? null;
  if (fromEnvelope !== null) return taskBoardTimeLabel(fromEnvelope);
  const task = taskMetadata(state, result.taskId);
  if (!task) return taskBoardTimeLabel(null);
  return taskBoardTimeLabel(task.endedAt ?? task.startedAt ?? task.createdAt);
}

function agentLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
  const name = state?.characters.find((character) => character.id === result.characterId)?.name;
  return name ? `${name} · ${result.characterId}` : result.characterId;
}

function projectLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
  if (!result.instanceId) return '未归属项目';
  const instance = state?.projectInstances?.find((item) => item.instanceId === result.instanceId);
  if (instance?.title) return `${instance.title} · ${result.instanceId}`;
  const project = state?.projects?.find((item) => item.id === instance?.projectId);
  return project ? `${project.name} · ${result.instanceId}` : result.instanceId;
}

export function taskBoardChangesLabel(result: TaskResultEnvelope): string {
  let added = 0;
  let removed = 0;
  let unknown = 0;
  for (const file of result.changes.files) {
    if (file.added === null || file.removed === null) unknown += 1;
    added += file.added ?? 0;
    removed += file.removed ?? 0;
  }
  const extras = [
    result.changes.untracked.length > 0 ? `${result.changes.untracked.length} 未跟踪` : '',
    unknown > 0 ? `${unknown} 项未计行` : '',
  ].filter(Boolean);
  return `+${added}/-${removed}${extras.length > 0 ? ` · ${extras.join(' · ')}` : ''}`;
}

export function taskBoardVerificationLabel(result: TaskResultEnvelope): string {
  const verification = result.verification;
  const hasEvidence = verification.command !== null
    || verification.exitCode !== null
    || verification.logPath !== null
    || verification.passed !== null
    || verification.failed !== null
    || verification.skipped !== null;
  if (!hasEvidence) return '未运行';
  if (verification.passed === null && verification.failed === null) {
    return `已运行 · 计数未记录${verification.exitCode === null ? '' : ` · exit ${verification.exitCode}`}`;
  }
  const passed = verification.passed ?? 0;
  const failed = verification.failed ?? 0;
  const skipped = verification.skipped === null ? '' : ` · ${verification.skipped} skipped`;
  const exit = verification.exitCode === null ? '' : ` · exit ${verification.exitCode}`;
  return `${passed} passed / ${failed} failed${skipped}${exit}`;
}

function evaluationStatusLabel(result: TaskResultEnvelope): string | null {
  const evaluation = result.evaluation;
  if (!evaluation) return null;
  if (evaluation.status === 'needs_driver') {
    return evaluation.driverAction?.reason === 'merge_confirmation' ? '待副驾确认合并' : '待副驾确认 · 护栏决策';
  }
  if (evaluation.status === 'needs_human') {
    return evaluation.humanAction?.reason === 'max_attempts' ? '待人工 · 已达轮次上限（无活跃副驾）' : '待人工 · 无活跃副驾或执行异常';
  }
  if (evaluation.status === 'halted') return '已 halt · 现场保留';
  if (evaluation.status === 'completed') {
    return evaluation.confirmations.some((item) => item.decision === 'approve_merge')
      ? '副驾已确认合并' : '待人工合并';
  }
  return `自循环 ${evaluation.currentAttempt}/${evaluation.maxAttempts}`;
}

function toCard(result: TaskResultEnvelope, state: WorldState | null): TaskBoardCardModel {
  const status = result.status;
  const goal = goalOf(result, state);
  // 短标题优先用服务端算好的目标标题（@since task_267）；信封没有才自己从需求全文推导。
  const envelopeTitle = result.goalTitle?.trim() ?? '';
  // —— 状态行（@since task_1797645446676_17）——
  //   相位只由信封的 status 决定；残留进程（孤儿 shell）只进附注，**不回退终态显示**。
  const phaseLabel = result.blockedBy
    ? '依赖阻断'
    : evaluationStatusLabel(result) ?? TASK_BOARD_STATUS_LABELS[status];
  const statusLine = resolveTaskStatusLine({ status, label: phaseLabel, shells: result.shells ?? null });
  return {
    result,
    goal,
    reason: taskBoardReason(result),
    reassignPrompt: taskBoardReassignPrompt(result, state),
    title: envelopeTitle.length > 0 ? envelopeTitle : taskBoardTitle(goal),
    ownerLabel: ownerLabelOf(result, state),
    facet: {
      project: projectNameOf(result, state),
      agent: agentNameOf(result, state),
      status: taskBoardColumn(result),
    },
    timeLabel: timeLabelOf(result, state),
    agentLabel: agentLabelOf(result, state),
    projectLabel: projectLabelOf(result, state),
    statusLabel: statusLine.label,
    changesLabel: taskBoardChangesLabel(result),
    verificationLabel: taskBoardVerificationLabel(result),
    canCancel: status === 'queued',
    // 重派（PRODUCT-task-cards §4：异常阻断列 = failed / cancelled / blocked，恢复入口包含重派）：
    // failed 与 cancelled 都给「重派」；queued 不给（那条路是「取消」）；awaiting_approval 不给。
    canReassign: status === 'failed' || status === 'cancelled',
    canApprove: status === 'awaiting_approval',
    canEnterWorkspace: result.instanceId !== null,
  };
}

function emptyColumn(id: TaskBoardColumnId): TaskBoardColumnModel {
  return { id, title: TASK_BOARD_COLUMN_TITLES[id], cards: [], history: [], count: 0, defaultOpen: id === 'running' };
}

export function resolveTaskBoard(
  results: readonly TaskResultEnvelope[],
  state: WorldState | null,
): TaskBoardModel {
  const grouped: Record<TaskBoardColumnId, TaskBoardCardModel[]> = {
    queued: [], running: [], completed: [], failed: [],
  };
  const seen = new Set<string>();
  for (const result of results) {
    if (seen.has(result.taskId)) continue;
    seen.add(result.taskId);
    grouped[taskBoardColumn(result)].push(toCard(result, state));
  }
  const columns = {} as Record<TaskBoardColumnId, TaskBoardColumnModel>;
  for (const id of ['queued', 'running', 'completed', 'failed'] as const) {
    const all = grouped[id];
    columns[id] = {
      ...emptyColumn(id),
      cards: id === 'completed' ? all.slice(0, RECENT_COMPLETED_LIMIT) : all,
      history: id === 'completed' ? all.slice(RECENT_COMPLETED_LIMIT) : [],
      count: all.length,
    };
  }
  return { columns, total: seen.size };
}

/* ────────────────────────────── 筛选（PROJECT-task-cards §8 M1「筛选与恢复」的筛选半） ──────────────────────────────
 * 纯前端投影：筛选只读既有投影（卡片切面），不写回数据源、不发任何写请求。
 */

/** 筛选的三个维度。 */
export type TaskBoardFilterDimension = 'project' | 'agent' | 'status';

export interface TaskBoardFilterState {
  /** 选中的项目名（同一维度内多选 = 并集）。空 = 该维度不限制。 */
  readonly projects: readonly string[];
  /** 选中的 Agent 名（同一维度内多选 = 并集）。空 = 该维度不限制。 */
  readonly agents: readonly string[];
  /** 选中的状态列（同一维度内多选 = 并集）。空 = 该维度不限制。 */
  readonly statuses: readonly TaskBoardColumnId[];
}

export const EMPTY_TASK_BOARD_FILTER: TaskBoardFilterState = {
  projects: [],
  agents: [],
  statuses: [],
};

/** 某个维度是否有选中项。 */
export function taskBoardFilterActive(filter: TaskBoardFilterState): boolean {
  return filter.projects.length > 0 || filter.agents.length > 0 || filter.statuses.length > 0;
}

/** chips 的候选取值（来自既有投影，不另存一份名单）。 */
export interface TaskBoardFilterOption {
  readonly value: string;
  /** 该取值下的卡片数（全量口径，不受其它维度影响）。 */
  readonly count: number;
}

export interface TaskBoardFilterOptions {
  /** 项目候选（去重后按名称排序）。 */
  readonly projects: readonly TaskBoardFilterOption[];
  /** Agent 候选（去重后按名称排序）。 */
  readonly agents: readonly TaskBoardFilterOption[];
  /** 每个状态列的卡片数（状态是固定四列，恒有四项）。 */
  readonly statusCounts: Readonly<Record<TaskBoardColumnId, number>>;
}

/**
 * 收集筛选候选：项目 / Agent 来自卡片切面（去重），状态是固定的四列。
 *
 * why 候选只来自既有数据：chips 上的每一条都必须对应真实存在的卡片或固定的四列状态，
 *   不许出现「点了没有结果」的装饰项。
 */
export function taskBoardFilterOptions(model: TaskBoardModel): TaskBoardFilterOptions {
  const projects = new Map<string, number>();
  const agents = new Map<string, number>();
  const statusCounts: Record<TaskBoardColumnId, number> = { queued: 0, running: 0, completed: 0, failed: 0 };
  for (const id of ['queued', 'running', 'completed', 'failed'] as const) {
    const column = model.columns[id];
    for (const card of [...column.cards, ...column.history]) {
      projects.set(card.facet.project, (projects.get(card.facet.project) ?? 0) + 1);
      agents.set(card.facet.agent, (agents.get(card.facet.agent) ?? 0) + 1);
    }
    statusCounts[id] = column.count;
  }
  const toOptions = (source: Map<string, number>): TaskBoardFilterOption[] => [...source.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => left.value.localeCompare(right.value, 'zh-Hans-CN'));
  return {
    projects: toOptions(projects),
    agents: toOptions(agents),
    statusCounts,
  };
}

/** 一张卡是否落在当前筛选内：维度内并集、维度间交集。 */
export function taskBoardCardMatchesFilter(card: TaskBoardCardModel, filter: TaskBoardFilterState): boolean {
  if (filter.projects.length > 0 && !filter.projects.includes(card.facet.project)) return false;
  if (filter.agents.length > 0 && !filter.agents.includes(card.facet.agent)) return false;
  if (filter.statuses.length > 0 && !filter.statuses.includes(card.facet.status)) return false;
  return true;
}

/**
 * 筛选后的看板模型（纯投影：不改传入的 model，不动信封）。
 *
 * why 另算一份模型而不是就地过滤：数据源（信封 + resolveTaskBoard 的结果）必须原样保留，
 *   「清空筛选」才可能一键回到全量，也不会让筛选态污染别的读口（泳道 / 战果墙）。
 */
export function resolveTaskBoardFilter(model: TaskBoardModel, filter: TaskBoardFilterState): TaskBoardModel {
  if (!taskBoardFilterActive(filter)) return model;
  const columns = {} as Record<TaskBoardColumnId, TaskBoardColumnModel>;
  let total = 0;
  for (const id of ['queued', 'running', 'completed', 'failed'] as const) {
    const column = model.columns[id];
    const cards = column.cards.filter((card) => taskBoardCardMatchesFilter(card, filter));
    const history = column.history.filter((card) => taskBoardCardMatchesFilter(card, filter));
    const count = cards.length + history.length;
    total += count;
    columns[id] = { ...column, cards, history, count };
  }
  return { columns, total };
}

/** 本地交付物使用 file URL；逐段编码，路径里的空格/#/? 不会变成别的资源。 */
export function localFileHref(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const prefix = normalized.startsWith('/') ? 'file://' : 'file:///';
  return `${prefix}${normalized.split('/').map(encodeURIComponent).join('/')}`;
}

/** 只把元数据纳入渲染签名；core 相位仅作为重新拉取信封的触发，不参与展示。 */
export function taskBoardMetadataSignature(state: WorldState | null): string {
  if (!state) return '';
  const tasks = (state.tasks ?? []).map((task) => [
    task.id, task.characterId, task.prompt, task.instanceId ?? '', task.status,
  ].join(':'));
  const characters = state.characters.map((character) => `${character.id}:${character.name}`);
  const instances = (state.projectInstances ?? []).map((instance) =>
    `${instance.instanceId}:${instance.projectId}:${instance.title}`,
  );
  const projects = (state.projects ?? []).map((project) => `${project.id}:${project.name}`);
  const units = state.units.map((unit) => `${unit.id}:${unit.characterId ?? ''}`);
  return [...tasks, ...characters, ...instances, ...projects, ...units].join('|');
}

/** 待办区折叠阈值：待办超过这个数时默认只显示前 N 条（K2 负责「展开全部」）。 */
export const MISSION_BACKLOG_COLLAPSE_AT = 10;

export type MissionBacklogPhase = 'pending' | 'draft';

export interface MissionBacklogRow {
  readonly missionId: string;
  /** shortMissionId(missionId) */
  readonly shortId: string;
  readonly title: string;
  /** missionPriorityOf（缺省 P2） */
  readonly priority: MissionPriority;
  readonly phase: MissionBacklogPhase;
  readonly createdAt: number;
  /** 未满足的前置依赖（只留 satisfied === false 的）；空数组 = 没有被阻断。 */
  readonly blockedBy: readonly MissionDependencyStatus[];
  /** blockedBy.length > 0 */
  readonly blocked: boolean;
  /** 草稿（draft）= 还没指派单位，确认前要先指派；界面据此给不同动作。 */
  readonly draft: boolean;
  /** mission.unitIds.length */
  readonly unitCount: number;
}

export interface MissionBacklogModel {
  /** 全部待办（pending + draft），已按 compareMissionReadiness 排好（P0→P3，再按创建时间、id）。 */
  readonly rows: readonly MissionBacklogRow[];
  /** rows.length */
  readonly total: number;
  /** phase === 'pending' 的个数 */
  readonly pendingCount: number;
  /** phase === 'draft' 的个数 */
  readonly draftCount: number;
  /** blocked 的个数 */
  readonly blockedCount: number;
  /** 当前副本在制（confirmed + running）的编组任务数与上限。 */
  readonly inProgress: number;
  readonly limit: number;
  /** 在制已满：就绪的单子也开不了工，界面要如实说明「在制已满 N/上限」。 */
  readonly atWipLimit: boolean;
  /** total > MISSION_BACKLOG_COLLAPSE_AT */
  readonly collapsed: boolean;
}

/** 进待办区的编组任务：pending（已指派、待确认）或 draft（还没指派单位）。 */
type BacklogMission = MissionView & { readonly phase: MissionBacklogPhase };

function isBacklogMission(mission: MissionView): mission is BacklogMission {
  return mission.phase === 'pending' || mission.phase === 'draft';
}

/** 在制相位：confirmed + running（口径同 buildMissionQueue 的 inProgress）。 */
function isInProgressMission(mission: MissionView): boolean {
  return mission.phase === 'confirmed' || mission.phase === 'running';
}

/** 与待办区相关的相位：待办两态 + 在制两态；done / cancelled 只通过「依赖是否满足」间接起作用。 */
function isBacklogRelevantMission(mission: MissionView): boolean {
  return isBacklogMission(mission) || isInProgressMission(mission);
}

/**
 * 当前副本内的编组任务（只读筛出副本，返回新数组，不动 WorldState）。
 *
 * why 作用域照 buildMissionQueue 的 scopeOf：mission.instanceId 与 activeInstanceId 缺省都算默认副本，
 *   不自己发明「全部副本」；没有活动副本时也按默认副本算。
 * why 降级数据不抛：missions 不是数组按空处理（口径同 world-snapshot 的
 *   `Array.isArray(obj.missions) ? obj.missions : []`），数组里混进的空项跳过。
 */
function missionBacklogScope(state: WorldState | null): readonly MissionView[] {
  if (!state || !Array.isArray(state.missions)) return [];
  const scope = scopeOf(state.activeInstanceId);
  return state.missions.filter((mission) => !!mission && scopeOf(mission.instanceId) === scope);
}

/** 任务看板「待办（编组任务）」区的视图模型：只认 WorldState（world-sync 快照），不另算状态。 */
export function resolveMissionBacklog(
  state: WorldState | null,
  limit: number = DEFAULT_MISSION_WIP_LIMIT,
): MissionBacklogModel {
  const scoped = missionBacklogScope(state);
  // 先 filter 出新数组再 sort：WorldState.missions 是共享快照，原顺序一个字都不动。
  const backlog = scoped.filter(isBacklogMission).sort(compareMissionReadiness);
  const rows = backlog.map((mission): MissionBacklogRow => {
    // draft 的单子也照算（界面照实显示它被谁挡着）。
    const blockedBy = resolveMissionDependencies(mission, scoped)
      .filter((dependency) => !dependency.satisfied);
    return {
      missionId: mission.id,
      shortId: shortMissionId(mission.id),
      title: mission.title,
      priority: missionPriorityOf(mission),
      phase: mission.phase,
      createdAt: mission.createdAt,
      blockedBy,
      blocked: blockedBy.length > 0,
      draft: mission.phase === 'draft',
      unitCount: mission.unitIds.length,
    };
  });
  const inProgress = scoped.filter(isInProgressMission).length;
  const pendingCount = rows.filter((row) => row.phase === 'pending').length;
  return {
    rows,
    total: rows.length,
    pendingCount,
    draftCount: rows.length - pendingCount,
    blockedCount: rows.filter((row) => row.blocked).length,
    inProgress,
    limit,
    // 在制已满时 rows 照给全：就绪队列这时返回空，看板恰恰要把积压亮出来。
    atWipLimit: inProgress >= limit,
    collapsed: rows.length > MISSION_BACKLOG_COLLAPSE_AT,
  };
}

/**
 * 待办区重渲染签名：与待办区相关的状态没变就不该重画（照 taskBoardMetadataSignature 的手法）。
 *
 * why 只取当前副本里 pending / draft / confirmed / running 的编组任务：done / cancelled 不进待办区，
 *   它们只通过「依赖是否满足」间接起作用；brief 全文不进签名。
 * why 依赖只列未满足的 id（= 行上 blockedBy 画的那几条）：已满足的依赖换一条，行没变，不该重画。
 * why 条目先排好序再串：行的顺序由 compareMissionReadiness 决定，与快照里数组的先后无关 ——
 *   同一批编组任务换个先后，不该让待办区重画。
 */
/**
 * 编组推进段（M2 G8）：**pending** 编组任务的可见推进卡（标题 / 相位 / 单位数）。
 *
 * why 只取 pending：一句话建队建出的编组就停在这一相位（mission.create 带单位 ⇒ pending）——
 *   没有角色任务、没有泳道段，而待办（编组任务）区默认折叠（K4）⇒ 看板上只剩一个计数，
 *   这条编组的推进此前完全看不见（AGENT-LOOPS §5「在基地/看板全程可见」只到一半）。
 * why 不取 draft：draft 还没指派单位（不是编组）；confirmed / running 的编组任务有自己的
 *   角色任务卡在四列里（编组级卡片缺位是另一处缺口，不在本单范围）。
 * why 复用 MissionBacklogRow：同一个编组任务在待办区与推进段看到的是同一份事实，不另造形状、
 *   不另算第二份状态（数据都来自 WorldState.missions 这一份 mission 列表）。
 */
export function missionProgressRows(model: MissionBacklogModel): readonly MissionBacklogRow[] {
  return model.rows.filter((row) => row.phase === 'pending');
}

/**
 * 编组任务的相位标签（术语口径见 docs/UBIQUITOUS-LANGUAGE.md「确认开工」）：
 *   pending = 待确认开工（还没确认开工，确认后才进 running）；draft = 草稿（还没指派单位）。
 *
 * why 单独一份：推进卡上的相位位与待办行的状态说明是同一份事实的两处投影 —— 相位词表只此一处。
 */
export function missionPhaseLabel(phase: MissionBacklogPhase): string {
  return phase === 'pending' ? '待确认开工' : '草稿 · 未指派单位';
}

export function missionBacklogSignature(
  state: WorldState | null,
  limit: number = DEFAULT_MISSION_WIP_LIMIT,
): string {
  if (!state) return '';
  const scoped = missionBacklogScope(state);
  const relevant = scoped
    .filter(isBacklogRelevantMission)
    .map((mission) => [
      mission.id,
      mission.phase,
      missionPriorityOf(mission),
      resolveMissionDependencies(mission, scoped)
        .filter((dependency) => !dependency.satisfied)
        .map((dependency) => dependency.id)
        .join(','),
      String(mission.unitIds.length),
      mission.title,
      mission.createdAt,
    ].join(':'))
    .sort();
  return [
    `activeInstanceId:${state.activeInstanceId ?? ''}`,
    `limit:${limit}`,
    ...relevant,
  ].join('|');
}
