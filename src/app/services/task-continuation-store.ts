/**
 * 审批续段的持久记录与**同步 store 端口**（@since task_249 / AGENT-AUTOLOOP P0-1）。
 *
 * ============ 为什么要有这一层 ============
 * task_049 的审批门把「计划轮的驱动上下文」（kind / sessionId / referenceBlock / worktree 租约）
 * 只放在 task-service 的**内存 Map**里 ⇒ 进程一重启，挂单表就没了：库里的 awaiting_approval
 * 快照还在（审计可见），但**批准时没人能续发**（旧口径：诚实 failed，transport 调用为 0）。
 * P0-1 要求把这条续段做成**跨重启可续办** ⇒ 需要一份可持久化的续段记录。
 *
 * ============ 记录形状（版本化） ============
 * - `version` 固定 1：形状演进靠版本号，旧版本文件**不猜、不自动迁移** ⇒ 读出来是"不认识"，
 *   对应任务诚实 failed（不假装恢复成功）。
 * - `kind` / `sessionId` / `referenceBlock` / `workspaceLeaseRef` 是续段**必需**的驱动上下文：
 *   少了任何一项，重启后都拼不出与重启前一致的续段 ⇒ 宁可诚实失败。
 * - `workspaceLeaseRef` 只存**可序列化的租约引用**（目录 / 分支 / 基点 / 进程环境），
 *   **不存函数** —— 租约本体由 workspace lifecycle 从登记处找回（见 task-workspace-lifecycle.ts）。
 * - `prompt` / `plan` 是重讲兜底要用的原文（无有效 session 时按原指令 + 计划全文重讲）。
 *
 * ============ 端口形状（同步） ============
 * 与 eval-optimize-loop 的 store 同款：同步读写、调用方自己决定何时落盘。
 * why 同步：续段记录要在**挂起形成的同一拍**写下去（进程随时可能被杀），异步写会丢窗口。
 * 读侧返回 `TaskContinuationEntry` 而不是裸记录 —— **损坏的记录也要能被读到并如实报告**
 * （不能因为一个文件坏了就整份清单读不出来 ⇒ 那会把"可诊断"变成"看不见"）。
 */

import type { AgentKind } from '../../core/types';
import { isBindableAgentKind } from '../../core/types';

import type { TaskWorkspaceLeaseRef } from './task-workspace-lifecycle';

/** 续段记录版本号（形状演进靠它，旧版本不猜不迁）。 */
export const TASK_CONTINUATION_VERSION = 1;

/** 续段记录的状态词表：目前只有「等批准」一种（批准即消费记录）。 */
export const TASK_CONTINUATION_STATES = ['awaiting_approval'] as const;

export type TaskContinuationState = (typeof TASK_CONTINUATION_STATES)[number];

/**
 * 一条可持久化的审批续段记录。
 *
 * why 每项都是"续段必需"：重启后要**原样**接上重启前那一轮（kind / cwd / 分支 / 基点 /
 * 进程环境 / session / 引用块全一致），少一项就凑不出等价续段。
 */
export interface TaskContinuationRecord {
  readonly version: typeof TASK_CONTINUATION_VERSION;
  readonly taskId: string;
  readonly characterId: string;
  /** 计划轮用的 agent 种类（重启后不重新推导：角色改绑不该让旧续段换执行器）。 */
  readonly kind: AgentKind;
  /** 计划轮记下的会话 id；null = 当时没有可复用的会话（续段走"重讲"）。 */
  readonly sessionId: string | null;
  /** @会话引用注入块（丢 session 的重讲要带上它，否则重讲的不是用户交代的那件事）。 */
  readonly referenceBlock: string;
  /** 原任务指令（重讲兜底用）。 */
  readonly prompt: string;
  /** 计划全文（重讲兜底用）。 */
  readonly plan: string;
  /** worktree 租约的**可序列化引用**；null = 这条任务没有隔离工作区。 */
  readonly workspaceLeaseRef: TaskWorkspaceLeaseRef | null;
  readonly state: TaskContinuationState;
  readonly createdAt: string;
}

/**
 * store 读出来的一条记录：**要么有效，要么带可读原因**。
 *
 * why 不把损坏记录直接丢掉：丢了就变成"看不见的丢单"，人只知道批准后失败了，
 * 不知道是记录坏了还是上下文没了。invalid 分支带 taskId（从文件名推的）与原因。
 */
export type TaskContinuationEntry =
  | {
      readonly status: 'ok';
      readonly taskId: string;
      readonly record: TaskContinuationRecord;
    }
  | {
      readonly status: 'invalid';
      readonly taskId: string;
      readonly reason: string;
    };

/** 续段记录的同步 store 端口。 */
export interface TaskContinuationStore {
  /** 落一条记录（覆盖同 taskId 的旧记录）。 */
  save(record: TaskContinuationRecord): void;
  /** 消费/删除一条记录（批准开始续段、驳回、收尾时各删一次）。 */
  remove(taskId: string): void;
  /** 读一条记录；缺省 = null（没有这条记录）。 */
  get(taskId: string): TaskContinuationEntry | null;
  /** 读全量记录（损坏的也在内，带原因）。 */
  list(): readonly TaskContinuationEntry[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** 租约引用的形状校验（目录 / 分支 / 基点 / 进程环境必填；租约的 taskId 另与记录对齐）。 */
function validLeaseRef(value: unknown): value is TaskWorkspaceLeaseRef {
  if (!isPlainObject(value)) return false;
  if (!nonEmptyString(value.taskId)) return false;
  if (!nonEmptyString(value.directory)) return false;
  if (!nonEmptyString(value.branch)) return false;
  if (!nonEmptyString(value.baseCommit)) return false;
  if (!isPlainObject(value.executionEnvironment)) return false;
  const env = value.executionEnvironment;
  if (env.dataDir !== undefined && typeof env.dataDir !== 'string') return false;
  if (env.logDir !== undefined && typeof env.logDir !== 'string') return false;
  return true;
}

/**
 * 校验并归一一条记录（纯函数；store 实现与单测共用同一份口径）。
 *
 * 返回 invalid 时带**可读原因**（人要看懂"为什么这条记录不能续"）：
 *   - 未知版本 → 「未知版本：N」
 *   - 缺字段   → 「缺少字段：kind」
 *   - 形状不对 → 「字段 kind 不是字符串」
 *
 * @param taskId **文件名推导**的 taskId（写出去时文件名就是它 ⇒ 它是这条记录的唯一真相）。
 *   记录正文里的 taskId 必须与它一致：不一致 = 这份文件被改名 / 被塞进了别人的位置 ⇒ 损坏。
 */
export function parseTaskContinuationEntry(taskId: string, raw: unknown): TaskContinuationEntry {
  if (!isPlainObject(raw)) {
    return { status: 'invalid', taskId, reason: '记录不是对象' };
  }
  if (raw.version !== TASK_CONTINUATION_VERSION) {
    return {
      status: 'invalid',
      taskId,
      reason: `未知版本：${String(raw.version)}`,
    };
  }
  const required: Array<[string, unknown]> = [
    ['taskId', raw.taskId],
    ['characterId', raw.characterId],
    ['kind', raw.kind],
    ['referenceBlock', raw.referenceBlock],
    ['prompt', raw.prompt],
    ['plan', raw.plan],
    ['createdAt', raw.createdAt],
  ];
  for (const [field, value] of required) {
    if (value === undefined || value === null) {
      return { status: 'invalid', taskId, reason: `缺少字段：${field}` };
    }
    if (typeof value !== 'string') {
      return { status: 'invalid', taskId, reason: `字段 ${field} 不是字符串` };
    }
  }
  if (!nonEmptyString(raw.taskId)) {
    return { status: 'invalid', taskId, reason: '字段 taskId 为空' };
  }
  if (!nonEmptyString(raw.characterId)) {
    return { status: 'invalid', taskId, reason: '字段 characterId 为空' };
  }
  if (!nonEmptyString(raw.kind)) {
    return { status: 'invalid', taskId, reason: '字段 kind 为空' };
  }
  // kind 必须是**真实词表**里的 agent 种类：续段要按它选执行器，
  // 认不出来的字符串拼不出等价续段 ⇒ 宁可诚实失败，也不"随便找个 agent 跑"。
  if (!isBindableAgentKind(raw.kind)) {
    return { status: 'invalid', taskId, reason: `字段 kind 不是合法的 agent 种类：${raw.kind}` };
  }
  // 正文 taskId 必须与文件名一致（文件名 = 写出去时的唯一真相）。
  if (raw.taskId !== taskId) {
    return {
      status: 'invalid',
      taskId,
      reason: `记录 taskId 与文件名不一致：${raw.taskId} ≠ ${taskId}`,
    };
  }
  if (raw.sessionId !== null && typeof raw.sessionId !== 'string') {
    return { status: 'invalid', taskId, reason: '字段 sessionId 不是字符串或 null' };
  }
  if (typeof raw.state !== 'string' || !TASK_CONTINUATION_STATES.includes(raw.state as TaskContinuationState)) {
    return {
      status: 'invalid',
      taskId,
      reason: `未知状态：${String(raw.state)}`,
    };
  }
  if (raw.workspaceLeaseRef !== null && raw.workspaceLeaseRef !== undefined) {
    if (!validLeaseRef(raw.workspaceLeaseRef)) {
      return { status: 'invalid', taskId, reason: '字段 workspaceLeaseRef 形状不合法' };
    }
    // 租约引用的 taskId 必须与记录同一条：租约是"这条任务的那个 worktree"，
    // 指到别的任务上 = 恢复出来的目录不是这条任务的工作区 ⇒ 不能续发。
    if ((raw.workspaceLeaseRef as TaskWorkspaceLeaseRef).taskId !== raw.taskId) {
      return {
        status: 'invalid',
        taskId,
        reason: '字段 workspaceLeaseRef 的 taskId 与记录不一致',
      };
    }
  }
  const record: TaskContinuationRecord = {
    version: TASK_CONTINUATION_VERSION,
    taskId: raw.taskId as string,
    characterId: raw.characterId as string,
    kind: raw.kind as AgentKind,
    sessionId: (raw.sessionId ?? null) as string | null,
    referenceBlock: raw.referenceBlock as string,
    prompt: raw.prompt as string,
    plan: raw.plan as string,
    workspaceLeaseRef: (raw.workspaceLeaseRef ?? null) as TaskWorkspaceLeaseRef | null,
    state: raw.state as TaskContinuationState,
    createdAt: raw.createdAt as string,
  };
  return { status: 'ok', taskId: record.taskId, record };
}

/**
 * 任务 id 的路径安全闸（防目录穿越）。
 *
 * why 独立成一份：文件名 = taskId ⇒ taskId 一旦带 `..` 或 `/` 就能把文件写到目录外。
 * 白名单（字母数字 / `-` / `_`）与 task-workspace-lifecycle-node 的 safeTaskId 同口径。
 */
export function safeContinuationTaskId(taskId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error(`非法 taskId：${taskId}`);
  return taskId;
}
