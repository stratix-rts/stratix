/**
 * 文件职责：追加指令（steer）审计的 Node 落盘 —— <dataDir>/task-artifacts/<taskId>/steer.jsonl，一行一条（只追加）。
 * 输入：dataDir 与 task-service 的审计条目类型（TaskSteerAuditEntry，纯数据）。
 * 输出：追加指令审计的生产实现（append 只追加一条；写失败不抛 —— 如实记下，不打断任务主流程）。
 * 禁止事项：
 *   1. 改写 / 截断已有审计 —— 只追加（与缺口账本同一姿势）；
 *   2. 让写失败打断任务主流程 —— 追加指令已经受理，审计写不下去只记 warn + lastWriteError；
 *   3. 记正文之外的东西 —— 一条 entry 只落一行 JSON，字段与 TaskSteerAuditEntry 一一对应。
 */

import fs from 'fs';
import path from 'path';

import type { TaskSteerAuditEntry } from '../task-service';

/** 审计文件名（落在 task-artifacts/<taskId>/ 下）。 */
export const TASK_STEER_AUDIT_FILE_NAME = 'steer.jsonl';

/** 任务现场目录名（与任务失败现场 task-artifacts 同源，不另发明一套目录）。 */
export const TASK_STEER_AUDIT_DIR_NAME = 'task-artifacts';

export interface NodeTaskSteerAuditOptions {
  /** 数据目录（与 SQLite / 世界态快照同源）。 */
  readonly dataDir: string;
  /** 写失败时的告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
}

export interface NodeTaskSteerAudit {
  /**
   * 追加一条审计（受理一条追加指令时调一次）。
   *
   * 写失败**不抛**：追加指令已经受理，写不下去只记 warn + lastWriteError，
   * 任务主流程不受影响（照缺口账本的错误处理口径）。
   */
  append(entry: TaskSteerAuditEntry): void;
  /** 某条任务的审计文件路径（<dataDir>/task-artifacts/<taskId>/steer.jsonl）。 */
  filePathOf(taskId: string): string;
  /** 最近一次写失败的原因（没有失败过 = null）。 */
  lastWriteError(): string | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 任务号 → 目录名：只留字母数字与 - _ .，其余折成 _。
 *
 * why：任务号会拼进文件路径 —— 不消毒就等于把路径交给外部输入（../ 逃出 task-artifacts）。
 */
function sanitizeTaskId(taskId: string): string {
  const safe = taskId.replace(/[^A-Za-z0-9._-]/g, '_');
  return safe.length > 0 ? safe : '_';
}

/** 审计文件路径（<dataDir>/task-artifacts/<taskId>/steer.jsonl）。 */
export function taskSteerAuditFilePath(dataDir: string, taskId: string): string {
  return path.join(dataDir, TASK_STEER_AUDIT_DIR_NAME, sanitizeTaskId(taskId), TASK_STEER_AUDIT_FILE_NAME);
}

/** 一条审计 ⇒ 一行 JSON（字段与 TaskSteerAuditEntry 一一对应，不多不少）。 */
function serializeSteerAuditEntry(entry: TaskSteerAuditEntry): string {
  return JSON.stringify({
    taskId: entry.taskId,
    characterId: entry.characterId,
    who: entry.who,
    instruction: entry.instruction,
    at: entry.at,
    mode: entry.mode,
  });
}

export function createNodeTaskSteerAudit(options: NodeTaskSteerAuditOptions): NodeTaskSteerAudit {
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[task-steer-audit] ${message}`);
  });
  let lastWriteError: string | null = null;

  return {
    append(entry: TaskSteerAuditEntry): void {
      const filePath = taskSteerAuditFilePath(options.dataDir, entry.taskId);
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.appendFileSync(filePath, `${serializeSteerAuditEntry(entry)}\n`, { encoding: 'utf8', flag: 'a' });
        lastWriteError = null;
      } catch (error) {
        lastWriteError = `写追加指令审计失败（${filePath}）：${describe(error)}`;
        warn(lastWriteError);
      }
    },
    filePathOf(taskId: string): string {
      return taskSteerAuditFilePath(options.dataDir, taskId);
    },
    lastWriteError(): string | null {
      return lastWriteError;
    },
  };
}
