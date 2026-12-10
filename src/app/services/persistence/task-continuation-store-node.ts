/**
 * 审批续段记录的 Node 落盘实现（@since task_249）：<dataDir>/task-continuations/<taskId>.json。
 *
 * ============ 落盘纪律 ============
 * - **原子替换**：先写同目录临时文件再 rename ⇒ 进程被杀时不会留下半截 JSON
 *   （半截 JSON 会被读成"损坏记录"⇒ 任务诚实失败；原子写让"损坏"只来自真正的外部破坏）。
 * - **文件名 = taskId，且过路径安全闸**（safeContinuationTaskId）⇒ taskId 不能带 `..` / `/`
 *   把文件写到目录外。
 * - **损坏不吞**：读不出来的文件照样出现在 list() 里（带可读原因）——
 *   续段记录是"批准后能不能干活"的真相，吞掉就变成看不见的丢单。
 * - **单机单写**：与 task-workspaces 登记处同一前提（一个执行环进程拥有这份目录），
 *   不做跨进程锁（跨进程并发写同一 task 的续段本身就是 bug，不是要兜的场景）。
 */

import fs from 'fs';
import path from 'path';

import type { TaskContinuationEntry, TaskContinuationRecord, TaskContinuationStore } from '../task-continuation-store';
import { parseTaskContinuationEntry, safeContinuationTaskId } from '../task-continuation-store';

export interface NodeTaskContinuationStoreOptions {
  /** Stratix 数据目录（与 task-workspaces 登记处同源）。 */
  readonly dataDir: string;
  /** 日志口；缺省静默。 */
  readonly logger?: (line: string) => void;
}

/** 续段记录的子目录名（与 task-workspaces 登记处平级，互不覆盖）。 */
export const TASK_CONTINUATION_DIRNAME = 'task-continuations';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 读一个续段记录文件 → 条目（有效 or 损坏带原因）。
 *
 * why 文件名兜底 taskId：JSON 坏了以后正文里的 taskId 也读不出来，
 *   而"这条挂单属于哪个任务"必须可诊断 ⇒ 用文件名（我们写出去时的唯一真相）兜底。
 */
function readEntry(filePath: string, fallbackTaskId: string): TaskContinuationEntry {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'invalid', taskId: fallbackTaskId, reason: '记录文件不存在' };
    }
    return {
      status: 'invalid',
      taskId: fallbackTaskId,
      reason: `记录文件读不出来：${describe(error)}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      status: 'invalid',
      taskId: fallbackTaskId,
      reason: `记录不是合法 JSON：${describe(error)}`,
    };
  }
  return parseTaskContinuationEntry(fallbackTaskId, parsed);
}

export function createNodeTaskContinuationStore(
  options: NodeTaskContinuationStoreOptions
): TaskContinuationStore {
  const directory = path.join(options.dataDir, TASK_CONTINUATION_DIRNAME);
  const fileFor = (taskId: string): string =>
    path.join(directory, `${safeContinuationTaskId(taskId)}.json`);

  return {
    save(record: TaskContinuationRecord): void {
      // 先过路径安全闸再落盘：taskId 带 `..` / `/` 会把文件写到目录外 ⇒ 直接拒。
      const target = fileFor(record.taskId);
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
        fs.renameSync(temporary, target);
      } catch (error) {
        // 临时文件残留不能让目录留垃圾（下次 list 会把它当记录读）。
        try {
          fs.unlinkSync(temporary);
        } catch {
          // 残留清理失败不掩盖原始错误。
        }
        throw error;
      }
    },

    remove(taskId: string): void {
      let target: string;
      try {
        target = fileFor(taskId);
      } catch (error) {
        // 非法 taskId 本来就没有对应的文件（写出去时就被闸拦住了）⇒ 视为已删除。
        options.logger?.(`[task-continuation] 记录删除跳过（${taskId}）：${describe(error)}`);
        return;
      }
      try {
        fs.unlinkSync(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        options.logger?.(`[task-continuation] 记录删除失败（${taskId}）：${describe(error)}`);
        throw error;
      }
    },

    get(taskId: string): TaskContinuationEntry | null {
      let target: string;
      try {
        target = fileFor(taskId);
      } catch (error) {
        return { status: 'invalid', taskId, reason: `非法 taskId：${describe(error)}` };
      }
      if (!fs.existsSync(target)) return null;
      return readEntry(target, taskId);
    },

    list(): readonly TaskContinuationEntry[] {
      if (!fs.existsSync(directory)) return [];
      const names = fs.readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
      return names.map((name) => readEntry(path.join(directory, name), name.slice(0, -'.json'.length)));
    },
  };
}
