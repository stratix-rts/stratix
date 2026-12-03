/** Atlas 三段式编排的 Node JSON 落盘：一次状态一个原子替换文件，集成报告不截断。 */

import fs from 'fs';
import path from 'path';

import type {
  AtlasJointDebugState,
  AtlasJointDebugStore,
} from '../atlas-joint-debug-service';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validState(value: unknown): value is AtlasJointDebugState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<AtlasJointDebugState>;
  return state.version === 1
    && typeof state.orchestrationId === 'string'
    && /^[A-Za-z0-9_-]+$/.test(state.orchestrationId)
    && Array.isArray(state.stages)
    && state.stages.length === 3
    && Array.isArray(state.transitions);
}

export function createNodeAtlasJointDebugStore(directory: string): AtlasJointDebugStore {
  const filePath = (orchestrationId: string): string => {
    if (!/^[A-Za-z0-9_-]+$/.test(orchestrationId)) throw new Error('编排 id 含非法路径字符');
    return path.join(directory, `${orchestrationId}.json`);
  };
  const read = (target: string): AtlasJointDebugState => {
    const parsed: unknown = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!validState(parsed)) throw new Error(`Atlas 编排状态文件格式不合法：${target}`);
    return parsed;
  };
  return {
    save(state): void {
      fs.mkdirSync(directory, { recursive: true });
      const target = filePath(state.orchestrationId);
      const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(temporary, target);
    },
    get(orchestrationId): AtlasJointDebugState | null {
      const target = filePath(orchestrationId);
      return fs.existsSync(target) ? clone(read(target)) : null;
    },
    list(): readonly AtlasJointDebugState[] {
      if (!fs.existsSync(directory)) return [];
      return fs.readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => clone(read(path.join(directory, name))))
        .sort((a, b) => b.createdAt - a.createdAt || a.orchestrationId.localeCompare(b.orchestrationId));
    },
  };
}
