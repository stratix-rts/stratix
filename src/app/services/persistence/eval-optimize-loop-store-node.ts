/** task_186 自循环审计的 Node JSON 落盘：一次状态一个原子替换文件，halt/终态后可复查。 */

import fs from 'fs';
import path from 'path';

import type { EvalOptimizeLoopState, EvalOptimizeLoopStore } from '../eval-optimize-loop';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validState(value: unknown): value is EvalOptimizeLoopState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<EvalOptimizeLoopState>;
  return state.version === 1
    && typeof state.loopId === 'string'
    && /^[A-Za-z0-9_-]+$/.test(state.loopId)
    && typeof state.taskId === 'string'
    && typeof state.implementerId === 'string'
    && typeof state.reviewerId === 'string'
    && state.implementerId !== state.reviewerId
    && Array.isArray(state.attempts)
    && Array.isArray(state.audit)
    && !!state.budget
    && typeof state.budget.deadlineAt === 'number'
    // task_250：确认点上的重启中断标记必须自洽 —— 坏形状不许进状态（宁可读不出来，
    // 也不能拿一个看不懂的「中断原因」去驱动副驾决策）。
    && validDriverAction(state.driverAction);
}

/**
 * 确认点的形状校验。
 *
 * why 宽松到只查「读不懂就会误判」的部分：`automatic` 缺省读作 false（老审计没有这个字段），
 * `interruption` 老审计也没有 —— 只有**存在但形状坏**才判非法。
 */
function validDriverAction(action: EvalOptimizeLoopState['driverAction']): boolean {
  if (action === undefined || action === null) return true;
  if (typeof action !== 'object') return false;
  if (typeof action.driverId !== 'string' || !action.driverId.trim()) return false;
  if (typeof action.reason !== 'string' || !action.reason.trim()) return false;
  const interruption = action.interruption;
  if (interruption === undefined || interruption === null) return true;
  if (typeof interruption !== 'object') return false;
  return interruption.reason === 'restart_interrupted'
    && typeof interruption.phase === 'string'
    && typeof interruption.at === 'number'
    && typeof interruption.summary === 'string';
}

export function createNodeEvalOptimizeLoopStore(directory: string): EvalOptimizeLoopStore {
  const filePath = (loopId: string): string => {
    if (!/^[A-Za-z0-9_-]+$/.test(loopId)) throw new Error('自循环 id 含非法路径字符');
    return path.join(directory, `${loopId}.json`);
  };
  const read = (target: string): EvalOptimizeLoopState => {
    const parsed: unknown = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!validState(parsed)) throw new Error(`自循环审计文件格式不合法：${target}`);
    return parsed;
  };
  return {
    save(state): void {
      fs.mkdirSync(directory, { recursive: true });
      const target = filePath(state.loopId);
      const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(temporary, target);
    },
    get(loopId): EvalOptimizeLoopState | null {
      const target = filePath(loopId);
      return fs.existsSync(target) ? clone(read(target)) : null;
    },
    list(): readonly EvalOptimizeLoopState[] {
      if (!fs.existsSync(directory)) return [];
      return fs.readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => clone(read(path.join(directory, name))))
        .sort((a, b) => b.createdAt - a.createdAt || a.loopId.localeCompare(b.loopId));
    },
  };
}
