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
    && typeof state.budget.deadlineAt === 'number';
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
