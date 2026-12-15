/**
 * task_209：eval loop worker 的分层上下文合同（纯函数、零 IO、不依赖 core）。
 *
 * 调用方（HTTP 启动路由 / loop 服务）提供项目目标、父任务与已完成兄弟任务的**结构化摘要**；
 * 本文件只负责：校验形状（坏形状直接抛错 → HTTP 400）、只保留白名单字段
 * （原始思维链等未知字段一律丢弃、不进 state 也不进 prompt）、逐层有界截断并留下可见证据、
 * 渲染分层 prompt 段（项目目标 → 父任务 → 已完成兄弟摘要 → 本子任务合同 → 只读展开口）。
 *
 * 本文件不查询任何数据源、不编造父/兄弟的完成状态。task_209 R2 起生产 HTTP 路由经
 * `worker-context-resolver.ts` 按「id 由调用方给、事实由服务端水合」装配父/兄摘要
 * （真实 MissionView + TaskResultEnvelope），调用方传入的伪造摘要一律忽略；直接调用
 * loop 服务的调用方仍可传完整摘要结构，由本文件的归一化白名单处理（「已完成」语义
 * 由该调用方的输入合同保证，服务只呈现收到的摘要与真实任务 id）。
 *
 * 渐进披露（MISSION-GOVERNANCE §11）：**注入摘要与可展开的只读查询口必须同时存在** ——
 * renderWorkerContext 在摘要之后列出既有 Stratix 只读 MCP 通道（stratix_mission_status /
 * stratix_task_result）与对应真实 id，worker 可按需展开；这不是新写的 MCP 工具。
 */

/** 项目目标摘要长度上限。 */
export const MAX_WORKER_CONTEXT_PROJECT_GOAL_LENGTH = 2_000;
/** 父任务 title 长度上限。 */
export const MAX_WORKER_CONTEXT_PARENT_TITLE_LENGTH = 300;
/** 父任务合同摘要长度上限。 */
export const MAX_WORKER_CONTEXT_PARENT_SUMMARY_LENGTH = 2_000;
/** 兄弟任务 title 长度上限。 */
export const MAX_WORKER_CONTEXT_SIBLING_TITLE_LENGTH = 300;
/** 单个兄弟任务交付摘要长度上限。 */
export const MAX_WORKER_CONTEXT_SIBLING_SUMMARY_LENGTH = 2_000;
/** 已完成兄弟任务条数上限；超出的只保留省略数量。 */
export const MAX_WORKER_CONTEXT_SIBLING_COUNT = 5;
/** 已完成兄弟任务摘要合计长度上限。 */
export const MAX_WORKER_CONTEXT_SIBLINGS_TOTAL_LENGTH = 8_000;
/** 项目目标 + 父任务 + 兄弟摘要的合计上限。本子任务合同与返修差异不在此预算内，它们各有既有限制。 */
export const MAX_WORKER_CONTEXT_TOTAL_LENGTH = 20_000;
/** 任务 id 形状上限（id 是只读查询口的定位凭据；超长视为坏形状而不是可截断内容）。 */
const MAX_WORKER_CONTEXT_ID_LENGTH = 200;

const TRUNCATED_MARK = '[...已截断...]';

export interface EvalOptimizeWorkerContextParentTask {
  /** 父任务（mission/task）id；用于只读展开口 stratix_mission_status。 */
  readonly taskId: string;
  readonly title: string;
  /** MissionBrief 四段合同的有界摘要，不是全文。 */
  readonly contractSummary: string;
}

export interface EvalOptimizeWorkerContextSiblingTask {
  readonly taskId: string;
  readonly title: string;
  /** 仅已完成兄弟任务的结构化交付摘要；不含 diff 全文、原始输出或思维链。 */
  readonly deliverySummary: string;
}

export interface EvalOptimizeWorkerContext {
  readonly projectGoal?: string | null;
  readonly parentTask?: EvalOptimizeWorkerContextParentTask | null;
  /** 仅已完成兄弟任务；直接调用 loop 服务时「已完成」由调用方合同保证（生产路由已服务端核实）。 */
  readonly completedSiblings?: readonly EvalOptimizeWorkerContextSiblingTask[];
  /** 因条数/总长上限被省略的已完成兄弟任务数量。 */
  readonly omittedSiblings?: number;
}

function fail(field: string, expected: string): never {
  throw new Error(`workerContext${field ? `.${field}` : ''} ${expected}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 有界摘要文本：只接受字符串；空白视为缺失；超长截断并留下可见证据。 */
function boundedText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(field, '必须是字符串');
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}${TRUNCATED_MARK}`;
}

/** 查询口定位 id：空白或超长都是坏形状（截断后的 id 无法用于查询，宁可拒绝）。 */
function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(field, '必须是非空字符串');
  const trimmed = value.trim();
  if (trimmed.length > MAX_WORKER_CONTEXT_ID_LENGTH) {
    fail(field, `过长（上限 ${MAX_WORKER_CONTEXT_ID_LENGTH} 字符）`);
  }
  return trimmed;
}

function normalizeParent(value: unknown): EvalOptimizeWorkerContextParentTask | null {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) fail('parentTask', '必须是普通对象');
  const taskId = requireId(value.taskId, 'parentTask.taskId');
  const title = boundedText(value.title, 'parentTask.title', MAX_WORKER_CONTEXT_PARENT_TITLE_LENGTH) ?? '';
  const contractSummary = boundedText(value.contractSummary, 'parentTask.contractSummary',
    MAX_WORKER_CONTEXT_PARENT_SUMMARY_LENGTH) ?? '';
  return { taskId, title, contractSummary };
}

function normalizeSibling(value: unknown): EvalOptimizeWorkerContextSiblingTask {
  if (!isPlainObject(value)) fail('completedSiblings[]', '必须是普通对象');
  return {
    taskId: requireId(value.taskId, 'completedSiblings[].taskId'),
    title: boundedText(value.title, 'completedSiblings[].title', MAX_WORKER_CONTEXT_SIBLING_TITLE_LENGTH) ?? '',
    deliverySummary: boundedText(value.deliverySummary, 'completedSiblings[].deliverySummary',
      MAX_WORKER_CONTEXT_SIBLING_SUMMARY_LENGTH) ?? '',
  };
}

/**
 * 校验并归一调用方提供的 worker context；坏形状抛错（HTTP 层转 400）。
 * 只保留白名单字段 —— 原始思维链等未知字段不会进入 state 或 prompt。
 * 没有提供任何有效内容时返回 null（等价于无上下文）。
 */
export function normalizeWorkerContext(value: unknown): EvalOptimizeWorkerContext | null {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) fail('', '必须是普通对象');
  const projectGoal = boundedText(value.projectGoal, 'projectGoal', MAX_WORKER_CONTEXT_PROJECT_GOAL_LENGTH);
  const parentTask = normalizeParent(value.parentTask);
  let completedSiblings: EvalOptimizeWorkerContextSiblingTask[] | undefined;
  let omittedSiblings = 0;
  if (value.completedSiblings !== undefined && value.completedSiblings !== null) {
    if (!Array.isArray(value.completedSiblings)) fail('completedSiblings', '必须是数组');
    completedSiblings = [];
    let usedLength = 0;
    for (const item of value.completedSiblings) {
      // 先校验再决定去留：坏形状即使注定被省略也是坏输入，直接拒绝。
      const sibling = normalizeSibling(item);
      const siblingLength = sibling.taskId.length + sibling.title.length + sibling.deliverySummary.length;
      if (completedSiblings.length >= MAX_WORKER_CONTEXT_SIBLING_COUNT
        || usedLength + siblingLength > MAX_WORKER_CONTEXT_SIBLINGS_TOTAL_LENGTH) {
        omittedSiblings += 1;
        continue;
      }
      completedSiblings.push(sibling);
      usedLength += siblingLength;
    }
  }
  const context: EvalOptimizeWorkerContext = {
    ...(projectGoal !== null ? { projectGoal } : {}),
    ...(parentTask !== null ? { parentTask } : {}),
    ...(completedSiblings !== undefined ? { completedSiblings } : {}),
    ...(omittedSiblings > 0 ? { omittedSiblings } : {}),
  };
  return Object.keys(context).length > 0 ? context : null;
}

/** HTTP 路由的轻量预检：形状合法（含缺省）返回 true；深度校验与截断仍由 normalizeWorkerContext 负责。 */
export function isWorkerContextShape(value: unknown): boolean {
  try {
    normalizeWorkerContext(value);
    return true;
  } catch {
    return false;
  }
}

export interface WorkerContextQueryDescriptor {
  readonly tool: 'stratix_mission_status' | 'stratix_task_result';
  /** 真实 MCP 参数名（对外方言 = camelCase）：stratix_mission_status 用 missionId，stratix_task_result 用 taskId。 */
  readonly args: Readonly<Record<string, string>>;
  readonly purpose: string;
}

/**
 * 结构化只读查询口：既有 Stratix 只读 MCP 通道 + 真实任务 id。
 * 本单不改 MCP server，也不声称新写了工具 —— 只是给 worker 的按需展开指南。
 */
export function buildWorkerContextQueryDescriptors(
  context: EvalOptimizeWorkerContext,
  currentTaskId: string,
): readonly WorkerContextQueryDescriptor[] {
  const descriptors: WorkerContextQueryDescriptor[] = [];
  if (context.parentTask) {
    descriptors.push({
      tool: 'stratix_mission_status',
      args: { missionId: context.parentTask.taskId },
      purpose: '父任务全文（目标/合同/状态）',
    });
  }
  for (const sibling of context.completedSiblings ?? []) {
    descriptors.push({
      tool: 'stratix_task_result',
      args: { taskId: sibling.taskId },
      purpose: '该已完成兄弟任务的结果信封（workspace、changes、artifacts）',
    });
  }
  descriptors.push({
    tool: 'stratix_task_result',
    args: { taskId: currentTaskId },
    purpose: '当前任务结果信封（evaluation/artifacts/sessionLogPath；返修轮含上轮失败日志与验证输出）',
  });
  return descriptors;
}

function siblingLine(sibling: EvalOptimizeWorkerContextSiblingTask): string {
  return [
    `- [${sibling.taskId}]${sibling.title ? ` ${sibling.title}` : ''}`,
    sibling.deliverySummary ? `  交付摘要: ${sibling.deliverySummary}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * 渲染分层上下文 prompt 段：项目目标 → 父任务 → 已完成兄弟摘要 → 本子任务合同 → 只读展开口。
 * 任一摘要层超过总上限时，在该层原位标注省略证据，不静默丢弃。
 * 本子任务合同正文不在本函数内 —— 它就是 prompt 的【任务指令】原文（返修轮附带上轮差异），
 * 受既有的 MAX_EVAL_REWORK_EVIDENCE_LENGTH 限制；本层只放定位标记与 id。
 */
export function renderWorkerContext(
  context: EvalOptimizeWorkerContext,
  currentTaskId: string,
): string {
  const sections: string[] = ['【分层上下文】以下为有界结构化摘要；完整信息用文末「只读展开口」按需查询，不要臆测全局。'];
  let used = 0;
  const addBounded = (title: string, body: string): void => {
    const section = `## ${title}\n${body}`;
    if (used + section.length > MAX_WORKER_CONTEXT_TOTAL_LENGTH) {
      sections.push(`## ${title}\n[...已省略：分层上下文总长超上限 ${MAX_WORKER_CONTEXT_TOTAL_LENGTH} 字符...]`);
      return;
    }
    used += section.length;
    sections.push(section);
  };

  if (context.projectGoal) addBounded('项目目标', context.projectGoal);

  if (context.parentTask) {
    const parent = context.parentTask;
    addBounded('父任务（大局）', [
      `- taskId: ${parent.taskId}`,
      parent.title ? `- title: ${parent.title}` : '',
      parent.contractSummary ? `- 合同摘要: ${parent.contractSummary}` : '',
    ].filter(Boolean).join('\n'));
  }

  const siblings = context.completedSiblings ?? [];
  const omitted = context.omittedSiblings ?? 0;
  if (siblings.length > 0 || omitted > 0) {
    const lines = siblings.map(siblingLine);
    if (omitted > 0) {
      lines.push(`[...已省略 ${omitted} 个已完成兄弟任务（超过条数/总长上限）...]`);
    }
    addBounded('已完成兄弟任务交付摘要', lines.join('\n'));
  }

  // 本子任务合同标记不计入摘要总预算：合同正文是下方【任务指令】原文，另有既有限制。
  sections.push([
    '## 本子任务合同',
    `当前子任务就是 taskId=${currentTaskId}；下方【任务指令】即本子任务合同原文（返修轮附带上轮复核差异与真实失败证据）。`,
  ].join('\n'));

  const descriptors = buildWorkerContextQueryDescriptors(context, currentTaskId);
  sections.push([
    '## 只读展开口（既有 Stratix 只读 MCP 通道，按需自行调用；这是查询指南，不是新工具）',
    ...descriptors.map((descriptor) => `- ${descriptor.purpose}: ${descriptor.tool} ${JSON.stringify(descriptor.args)}`),
  ].join('\n'));

  return sections.join('\n\n');
}
