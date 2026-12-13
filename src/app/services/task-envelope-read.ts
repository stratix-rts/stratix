/**
 * 结果信封「已被读走」的标记（@since task_1797157995728_13）。
 *
 * why 需要它：工作区回收的判据之一是「结果信封已被读走」——
 *   没人读走结果的时候把工作区删了，等于把「还没人验收的现场」提前清掉。
 *   但「有没有人读」这件事本身没有真相源（信封是即时投影，不落库），所以需要一个
 *   极小的、可写的标记文件：**读口读过一次就落一笔**。
 *
 * why 放 task-artifacts/<taskId>/ 里：现场保存物的地盘 —— 回收时它跟 diff / 日志一起留在那儿，
 *   读口（task-result-node.ts）在写标记时不需要知道工作区在哪。
 *
 * 纪律：
 *   1. **只写不读业务语义** —— 标记只是「有人读过」的证据，不参与任何相位判定；
 *   2. **写失败不抛** —— 读口是只读路径，标记写不进去不该把结果信封拖挂（照旧返回信封）；
 *   3. **有界** —— 一个任务一个文件（计数只增，不记历史流水）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 一次「读走」的标记。 */
export interface TaskEnvelopeReadMark {
  /** 最近一次读走的时刻（ISO）。 */
  readonly readAt: string;
  /** 累计读走次数（只增，不记流水）。 */
  readonly count: number;
}

/** 标记文件路径：<dataDir>/task-artifacts/<taskId>/envelope-read.json。 */
export function taskEnvelopeReadPath(dataDir: string, taskId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error(`非法 taskId：${taskId}`);
  return path.join(dataDir, 'task-artifacts', taskId, 'envelope-read.json');
}

/** 读标记；没有 / 坏了 ⇒ null（读不到 = 没被读走，不当成「已被读走」）。 */
export async function readTaskEnvelopeRead(
  dataDir: string,
  taskId: string
): Promise<TaskEnvelopeReadMark | null> {
  let raw: string;
  try {
    raw = await fs.readFile(taskEnvelopeReadPath(dataDir, taskId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<TaskEnvelopeReadMark> | null;
    if (!parsed || typeof parsed.readAt !== 'string') return null;
    return { readAt: parsed.readAt, count: typeof parsed.count === 'number' ? parsed.count : 1 };
  } catch {
    return null;
  }
}

/**
 * 记一笔「结果信封被读走」。
 *
 * why 返回 null 而不是抛：写标记是旁路（读口的附带动作），失败时上层照旧返回信封。
 */
export async function markTaskEnvelopeRead(
  dataDir: string,
  taskId: string,
  options: { readonly at?: string; readonly logger?: (line: string) => void } = {}
): Promise<TaskEnvelopeReadMark | null> {
  try {
    const previous = await readTaskEnvelopeRead(dataDir, taskId);
    const mark: TaskEnvelopeReadMark = {
      readAt: options.at ?? new Date().toISOString(),
      count: (previous?.count ?? 0) + 1,
    };
    const target = taskEnvelopeReadPath(dataDir, taskId);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${JSON.stringify(mark, null, 2)}\n`, 'utf8');
    return mark;
  } catch (error) {
    options.logger?.(
      `[task-envelope-read] 标记写入失败（${taskId}）：${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
}
