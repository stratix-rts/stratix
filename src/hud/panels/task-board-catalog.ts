/**
 * 任务看板 M0 的纯投影。
 *
 * 唯一任务事实源是 task_182 的 TaskResultEnvelope。WorldState 只补两类信封之外的
 * 既有元数据：任务原始 prompt（目标与失败重派载荷）和角色/项目显示名；相位、依赖
 * 阻断、改动量、验证、工作区与交付物一律读信封，绝不从 WorldState 另投一份状态。
 * 批量视图已由服务端按最近活动排序，这里分栏时稳定保序，不拿不完整的时间字段重排。
 */

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { CharacterTask, TaskStatus, WorldState } from '../../core/types';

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

export interface TaskBoardCardModel {
  readonly result: TaskResultEnvelope;
  /** 需求全文（任务的原始 prompt）。一个字符都不改，详情里的「需求全文」段读它。 */
  readonly goal: string;
  /** 卡片正面用的短标题：从需求全文推导，绝不把全文铺在正面。 */
  readonly title: string;
  /** 卡片正面用的「角色 + 副本」，只含显示名，不含任何 ID。 */
  readonly ownerLabel: string;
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
export const TASK_BOARD_TITLE_MAX = 80;

/** 行首记号：连续的 # / > / - / *，以及「数字 + . 或 、」。循环剥掉这些记号。 */
const TITLE_MARKER = /^(?:#+|>+|-+|\*+|\d+[.、])\s*/;

/**
 * 行首方括号全大写记号，如 `[STRATIX_TEAM_PLAN]`。
 *
 * why 要剥：这是机器/队伍标签，不是需求本身，留在短标题里既占宽度又没有信息量。
 * 只认「方括号 + 全大写字母数字下划线」的形态，避免误伤 `[TODO]` 这类正文内容。
 */
const TITLE_BRACKET_MARKER = /^\[[A-Z][A-Z0-9_]{1,40}\]\s*/;

/** 句末标号：标题在第一个句末标号之前截断（标号本身不保留）。 */
const TITLE_SENTENCE_END = /[。！？!?]/;

/**
 * 从需求全文推导卡片正面用的短标题（渐进披露：正面只放标题，全文放详情）。
 *
 * 规则按顺序：取第一条非空行 → 反复剥掉行首记号 → 在第一个句末标号之前截断 →
 * 超长按码位截到 TASK_BOARD_TITLE_MAX 并追加省略号 → 结果为空则回退到需求全文前 80 字。
 *
 * why 不做摘要生成：看板是只读投影，标题必须能从原文机械推导，不能凭空编造。
 */
export function taskBoardTitle(goal: string): string {
  const line = goal.split('\n').find((item) => item.trim().length > 0)?.trim() ?? '';
  let text = line;
  let previous = '';
  while (text !== previous) {
    previous = text;
    text = text.replace(TITLE_MARKER, '').replace(TITLE_BRACKET_MARKER, '').trim();
  }
  const sentenceEnd = text.search(TITLE_SENTENCE_END);
  if (sentenceEnd >= 0) text = text.slice(0, sentenceEnd).trim();
  if (text.length > 0) {
    const chars = Array.from(text);
    return chars.length > TASK_BOARD_TITLE_MAX
      ? `${chars.slice(0, TASK_BOARD_TITLE_MAX).join('')}…`
      : text;
  }
  // 剥完记号后什么都不剩（如正文只有一个 '-'）：回退到需求全文，绝不编造。
  const fallback = Array.from(goal);
  return fallback.length > TASK_BOARD_TITLE_MAX
    ? `${fallback.slice(0, TASK_BOARD_TITLE_MAX).join('')}…`
    : goal;
}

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

/** 卡片正面用的「角色 + 副本」：只含显示名，绝不把 character_… / wsp_… 铺在正面。 */
function ownerLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
  const name = state?.characters.find((character) => character.id === result.characterId)?.name;
  const agent = name ? name : result.characterId;
  if (!result.instanceId) return `${agent} · 未归属项目`;
  const instance = state?.projectInstances?.find((item) => item.instanceId === result.instanceId);
  const project = instance?.title ? instance.title : result.instanceId;
  return `${agent} · ${project}`;
}

/** 卡片时间：任务元数据里的 endedAt ?? startedAt ?? createdAt；快照里没有这条任务就是「未记录」。 */
function timeLabelOf(result: TaskResultEnvelope, state: WorldState | null): string {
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
  return {
    result,
    goal,
    title: taskBoardTitle(goal),
    ownerLabel: ownerLabelOf(result, state),
    timeLabel: timeLabelOf(result, state),
    agentLabel: agentLabelOf(result, state),
    projectLabel: projectLabelOf(result, state),
    statusLabel: result.blockedBy ? '依赖阻断' : evaluationStatusLabel(result) ?? TASK_BOARD_STATUS_LABELS[status],
    changesLabel: taskBoardChangesLabel(result),
    verificationLabel: taskBoardVerificationLabel(result),
    canCancel: status === 'queued',
    canReassign: status === 'failed',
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
