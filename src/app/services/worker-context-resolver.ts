/**
 * task_209 R2：worker context 的**服务端水合**边界（app 层组合件；IO 全部经注入端口）。
 *
 * R1 的 workerContext 只是调用方手填字符串 —— 生产上调用方可以伪造父/兄交付内容。
 * R2 把生产合同改成「**id 由调用方给、事实由服务端水合**」：
 *   - HTTP 调用方只携带真实 id（`parentTask.taskId` = 父 mission id、`completedSiblings[].taskId`）
 *     与可选 `projectGoal`；调用方传入的 `title` / `contractSummary` / `deliverySummary` 等
 *     摘要字段**一律忽略、不透传**（伪造值进不了 state，也进不了实现者 prompt）。
 *   - 父任务：经注入端口读 core store 的真实 `MissionView`，取 title 与 MissionBrief 四段
 *     生成有界合同摘要。
 *   - 兄弟：经注入端口（生产 = `TaskResultService.get`）读真实结果信封，结合 task 记录
 *     生成有界交付摘要（status / 改动文件 / 新增未跟踪 / 验证结果等结构化事实）。
 *   - 只有真实 `status === 'completed'` 的兄弟可进入 `completedSiblings`；父 mission 缺失、
 *     兄弟缺失或未完成 → `WorkerContextHydrationError`（HTTP 层转 400 显式拒绝：
 *     不静默丢、不拿调用方摘要顶替，实现器不会启动）。
 *
 * 职责分层：`worker-context.ts` 仍是纯函数（白名单/截断/渲染）；本文件只做 id→事实 的水合编排。
 * 水合产物交给 `eval-optimize-loop.start` 做唯一一次归一（白名单 + 逐层截断）——
 * 故意**不**在这里预归一：归一两次会把兄弟省略计数（`omittedSiblings`）清零（第二次归一
 * 只看到前 5 条，省略证据丢失）。
 *
 * 复用既有 store / TaskResultService；不新增 MCP 工具，不改 core，不接 LRA。
 */

import type { MissionView } from '../../core/types';

import type { TaskResultEnvelope } from './task-result';
import type {
  EvalOptimizeWorkerContext,
  EvalOptimizeWorkerContextParentTask,
  EvalOptimizeWorkerContextSiblingTask,
} from './worker-context';

/** 调用方一次请求允许指明的兄弟 id 数上限；超出直接 400（防止无限 IO），5 条以内的照常全收。 */
export const MAX_WORKER_CONTEXT_REQUEST_SIBLING_IDS = 20;
/** 交付摘要里改动文件 / 未跟踪清单的展示条数上限；超出只留总数（省略细节走只读展开口）。 */
export const MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES = 12;
/** id 形状上限（与 worker-context.ts 的 requireId 同口径；超长是坏形状，拒绝而非截断）。 */
const MAX_WORKER_CONTEXT_ID_LENGTH = 200;

/** 水合失败（父 mission 缺失 / 兄弟缺失 / 兄弟未完成）；HTTP 层转 400 显式拒绝。 */
export class WorkerContextHydrationError extends Error {}

/** 调用方的 worker context 请求：只有 id 与可选项目目标；摘要字段即使传了也被忽略。 */
export interface WorkerContextRequest {
  readonly projectGoal?: string | null;
  /** 父 mission 的真实 id（stratix_mission_status 的 mission_id 同口径）。 */
  readonly parentTaskId?: string;
  /** 声称已完成的兄弟任务真实 id；服务端逐个核实信封 status === 'completed'。 */
  readonly completedSiblingIds?: readonly string[];
}

/** 兄弟 task 记录的最小投影（生产 = core store 内存态或 SQLite 的 PersistedTaskRecord）。 */
export interface WorkerContextTaskRecordView {
  /** 任务合同原文；交付摘要的 title 取其首行。 */
  readonly prompt?: string | null;
}

/** 水合数据源端口（生产接线见 stratix-gateway/index.ts；测试注入 fake）。 */
export interface WorkerContextReadPort {
  /** 父 mission 的真实 MissionView（core store）；缺失返回 null。 */
  readonly getMission: (missionId: string) =>
    | MissionView | null
    | Promise<MissionView | null>;
  /** 兄弟任务的真实结果信封（生产 = TaskResultService.get）；缺失返回 null。 */
  readonly getTaskResult: (taskId: string) =>
    | TaskResultEnvelope | null
    | Promise<TaskResultEnvelope | null>;
  /** 兄弟 task 记录（可选；用于交付摘要 title）；缺失返回 null。 */
  readonly getTask?: (taskId: string) =>
    | WorkerContextTaskRecordView | null
    | Promise<WorkerContextTaskRecordView | null>;
}

export interface WorkerContextHydrator {
  /** id → 服务端事实；失败抛 WorkerContextHydrationError。无任何内容时返回 null。 */
  hydrate(request: WorkerContextRequest): Promise<EvalOptimizeWorkerContext | null>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(field: string, expected: string): never {
  throw new Error(`workerContext${field ? `.${field}` : ''} ${expected}`);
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

/**
 * 解析**调用方**的 worker context 请求形状；坏形状抛错（HTTP 层转 400，带具体原因）。
 *
 * 合同：只读 id 与可选 projectGoal。调用方传入的 `title` / `contractSummary` /
 * `deliverySummary` / 未知字段**静默忽略** —— 不是信任，而是「摘要事实必须来自服务端」；
 * 伪造值不会被读取，更不会透传。没有提供任何 id 时仍返回请求对象（可能只有 projectGoal）。
 */
export function parseWorkerContextRequest(value: unknown): WorkerContextRequest {
  if (!isPlainObject(value)) fail('', '必须是普通对象');
  let projectGoal: string | null = null;
  if (value.projectGoal !== undefined && value.projectGoal !== null) {
    if (typeof value.projectGoal !== 'string') fail('projectGoal', '必须是字符串');
    const trimmed = value.projectGoal.trim();
    projectGoal = trimmed || null;
  }
  let parentTaskId: string | undefined;
  if (value.parentTask !== undefined && value.parentTask !== null) {
    if (!isPlainObject(value.parentTask)) fail('parentTask', '必须是普通对象');
    parentTaskId = requireId(value.parentTask.taskId, 'parentTask.taskId');
  }
  let completedSiblingIds: string[] | undefined;
  if (value.completedSiblings !== undefined && value.completedSiblings !== null) {
    if (!Array.isArray(value.completedSiblings)) fail('completedSiblings', '必须是数组');
    if (value.completedSiblings.length > MAX_WORKER_CONTEXT_REQUEST_SIBLING_IDS) {
      fail('completedSiblings', `一次最多指明 ${MAX_WORKER_CONTEXT_REQUEST_SIBLING_IDS} 个兄弟任务 id`);
    }
    const ids = value.completedSiblings.map((item, index) => {
      if (!isPlainObject(item)) fail(`completedSiblings[${index}]`, '必须是普通对象');
      return requireId(item.taskId, `completedSiblings[${index}].taskId`);
    });
    // 重复 id 去重（保持首次出现顺序）；同一兄弟水合两次只会浪费 IO，不会更真实。
    completedSiblingIds = [...new Set(ids)];
  }
  return {
    ...(projectGoal !== null ? { projectGoal } : {}),
    ...(parentTaskId !== undefined ? { parentTaskId } : {}),
    ...(completedSiblingIds !== undefined ? { completedSiblingIds } : {}),
  };
}

/** 父 mission 的 title + MissionBrief 四段 → 有界合同摘要（四段各自的长度上限交给 loop 归一）。 */
function parentContractSummary(mission: MissionView): string {
  const brief = mission.brief;
  const sections: string[] = [];
  const push = (label: string, value: unknown): void => {
    if (typeof value === 'string' && value.trim()) sections.push(`${label}: ${value.trim()}`);
  };
  push('需求', brief?.requirements);
  push('验收', brief?.acceptance);
  push('交付', brief?.deliverables);
  push('约束', brief?.constraints);
  return sections.length > 0 ? sections.join('\n') : '（父任务没有 MissionBrief 四段合同）';
}

/** 真实结果信封 + task 记录 → 有界交付摘要（只含结构化事实，不含 diff 全文/原始输出/思维链）。 */
function siblingDeliverySummary(envelope: TaskResultEnvelope): string {
  const lines: string[] = [`status=${envelope.status}`];
  if (envelope.failureCode) lines.push(`failureCode=${envelope.failureCode}`);
  const files = envelope.changes?.files ?? [];
  if (files.length > 0) {
    const shown = files.slice(0, MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES).map((file) => {
      const delta = file.added === null && file.removed === null
        ? ''
        : ` (+${file.added ?? '?'}/-${file.removed ?? '?'})`;
      return `${file.path}${delta}`;
    });
    const more = files.length > MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES
      ? ` …另有 ${files.length - MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES} 个未列出`
      : '';
    lines.push(`改动文件(${files.length}): ${shown.join('; ')}${more}`);
  }
  const untracked = envelope.changes?.untracked ?? [];
  if (untracked.length > 0) {
    const shown = untracked.slice(0, MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES).join('; ');
    const more = untracked.length > MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES
      ? ` …另有 ${untracked.length - MAX_WORKER_CONTEXT_SUMMARY_LIST_ENTRIES} 个未列出`
      : '';
    lines.push(`新增未跟踪(${untracked.length}): ${shown}${more}`);
  }
  const verification = envelope.verification;
  if (verification) {
    lines.push([
      '验证: ', verification.command ?? '(未记录命令)',
      ` → exit=${verification.exitCode ?? '?'}`,
      ` passed=${verification.passed ?? '?'}`,
      ` failed=${verification.failed ?? '?'}`,
    ].join(''));
  }
  return lines.join('\n');
}

/** 组合边界注入口：生产由 stratix-gateway/index.ts 用真实 store + TaskResultService 装配。 */
export function createWorkerContextHydrator(port: WorkerContextReadPort): WorkerContextHydrator {
  const buildParent = async (missionId: string): Promise<EvalOptimizeWorkerContextParentTask> => {
    const mission = await port.getMission(missionId);
    if (!mission) {
      throw new WorkerContextHydrationError(
        `workerContext.parentTask 父任务 mission 不存在：${missionId}；拒绝用调用方摘要顶替，请传入真实父任务 id`,
      );
    }
    return {
      taskId: mission.id,
      title: typeof mission.title === 'string' ? mission.title : '',
      contractSummary: parentContractSummary(mission),
    };
  };

  const buildSibling = async (taskId: string): Promise<EvalOptimizeWorkerContextSiblingTask> => {
    const envelope = await port.getTaskResult(taskId);
    if (!envelope) {
      throw new WorkerContextHydrationError(
        `workerContext.completedSiblings 任务结果不存在：${taskId}；请传入真实已完成兄弟任务 id`,
      );
    }
    if (envelope.status !== 'completed') {
      throw new WorkerContextHydrationError(
        `workerContext.completedSiblings 未完成（status=${envelope.status}）：${taskId}；只有真实 completed 的兄弟任务才能进入 completedSiblings`,
      );
    }
    const record = port.getTask ? await port.getTask(taskId) : null;
    const prompt = typeof record?.prompt === 'string' ? record.prompt.trim() : '';
    const title = prompt ? (prompt.split('\n', 1)[0]?.trim() ?? '') : '';
    return {
      taskId: envelope.taskId,
      title,
      deliverySummary: siblingDeliverySummary(envelope),
    };
  };

  return {
    async hydrate(request): Promise<EvalOptimizeWorkerContext | null> {
      const parentTask = request.parentTaskId ? await buildParent(request.parentTaskId) : null;
      const completedSiblings: EvalOptimizeWorkerContextSiblingTask[] = [];
      for (const siblingId of request.completedSiblingIds ?? []) {
        completedSiblings.push(await buildSibling(siblingId));
      }
      const context: EvalOptimizeWorkerContext = {
        ...(request.projectGoal ? { projectGoal: request.projectGoal } : {}),
        ...(parentTask ? { parentTask } : {}),
        ...(completedSiblings.length > 0 ? { completedSiblings } : {}),
      };
      return Object.keys(context).length > 0 ? context : null;
    },
  };
}
