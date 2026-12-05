import * as fs from 'fs';
import * as path from 'path';

import { createInitialState } from '../../core/store';
import type { HudCommand, ProjectInstanceView, WorldState } from '../../core/types';
import {
  LAST_PROJECT_STORAGE_KEY,
  createProjectFocusMemory,
  readLastProjectId,
  writeLastProjectId,
  type WorldNavigationStorage,
} from '../services/world-navigation-preferences';

class MemoryStorage implements WorldNavigationStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function instance(
  instanceId: string,
  patch: Partial<ProjectInstanceView> = {},
): ProjectInstanceView {
  return {
    instanceId,
    projectId: 'project_alpha',
    path: `/work/${instanceId}`,
    title: instanceId,
    lastOpenedAt: 1,
    pinned: false,
    archived: false,
    status: 'idle',
    ...patch,
  };
}

function state(patch: Partial<WorldState> = {}): WorldState {
  return { ...createInitialState(), ...patch };
}

test('有效值按固定 key 以 JSON 保存，正常记录最后一次成功进入的项目', () => {
  const storage = new MemoryStorage();
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.projectChanged('wsp_alpha');
  expect(storage.getItem(LAST_PROJECT_STORAGE_KEY)).toBe('"wsp_alpha"');
  expect(readLastProjectId(storage)).toBe('wsp_alpha');

  memory.projectChanged('wsp_beta');
  expect(readLastProjectId(storage)).toBe('wsp_beta');
  memory.projectChanged(null);
  expect(readLastProjectId(storage)).toBe('wsp_beta');
  expect(commands).toEqual([]);
});

test.each(['', '{bad json', '""', '"   "', '{}', 'null', '42'])(
  '损坏或非法存储值 %j 安全降级',
  (raw) => {
    const storage = new MemoryStorage();
    storage.values.set(LAST_PROJECT_STORAGE_KEY, raw);
    expect(readLastProjectId(storage)).toBeNull();
  },
);

test('Storage 读取与写入抛错均不向外传播', () => {
  const storage: WorldNavigationStorage = {
    getItem: () => { throw new Error('read denied'); },
    setItem: () => { throw new Error('write denied'); },
  };
  expect(() => readLastProjectId(storage)).not.toThrow();
  expect(readLastProjectId(storage)).toBeNull();
  expect(() => writeLastProjectId(storage, 'wsp_alpha')).not.toThrow();
  expect(readLastProjectId(null)).toBeNull();
  expect(() => writeLastProjectId(null, 'wsp_alpha')).not.toThrow();
});

test('等待真实 projectInstances 就绪后只恢复一次，后续快照不重复派单', () => {
  const storage = new MemoryStorage();
  writeLastProjectId(storage, 'wsp_alpha');
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.observeState(state({ activeInstanceId: null }));
  expect(commands).toEqual([]);

  const ready = state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] });
  memory.observeState(ready);
  memory.observeState(ready);
  memory.observeState(state({ activeInstanceId: null, projectInstances: [] }));

  expect(commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_alpha' }]);
});

test('未知、归档或缺失 id 不派单，且之后不循环重试', () => {
  for (const candidate of [
    instance('wsp_other'),
    instance('wsp_alpha', { archived: true }),
    instance('wsp_alpha', { status: 'archived' }),
    instance('wsp_alpha', { missing: true }),
    instance('wsp_alpha', { status: 'missing' }),
  ]) {
    const storage = new MemoryStorage();
    writeLastProjectId(storage, 'wsp_alpha');
    const commands: HudCommand[] = [];
    const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });
    const snapshot = state({ activeInstanceId: null, projectInstances: [candidate] });

    memory.observeState(snapshot);
    memory.observeState(state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] }));
    expect(commands).toEqual([]);
  }
});

test('启动时已有活跃副本则不恢复；稍后回到大厅也不补派', () => {
  const storage = new MemoryStorage();
  writeLastProjectId(storage, 'wsp_alpha');
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage, dispatch: (command) => commands.push(command) });

  memory.observeState(state({
    activeInstanceId: 'wsp_existing',
    projectInstances: [instance('wsp_alpha'), instance('wsp_existing')],
  }));
  memory.observeState(state({ activeInstanceId: null, projectInstances: [instance('wsp_alpha')] }));

  expect(commands).toEqual([]);
});

test('远程快照中的真实活跃副本也会记录，未知 activeInstanceId 不记录', () => {
  const storage = new MemoryStorage();
  const memory = createProjectFocusMemory({ storage, dispatch: () => undefined });

  memory.observeState(state({ activeInstanceId: 'ghost', projectInstances: [instance('wsp_alpha')] }));
  expect(readLastProjectId(storage)).toBeNull();
  memory.observeState(state({ activeInstanceId: 'wsp_alpha', projectInstances: [instance('wsp_alpha')] }));
  expect(readLastProjectId(storage)).toBe('wsp_alpha');
});

test('没有已存 id 时保持真实空态，不伪造项目', () => {
  const commands: HudCommand[] = [];
  const memory = createProjectFocusMemory({ storage: new MemoryStorage(), dispatch: (command) => commands.push(command) });
  memory.observeState(state({ activeInstanceId: null, projectInstances: [] }));
  expect(commands).toEqual([]);
});

test('组合根接入状态观察、成功事件记录与卸载清理', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main', 'main-entry.ts'), 'utf8');
  expect(source).toContain('createProjectFocusMemory({');
  expect(source).toContain('adapter.subscribe((state) => projectFocusMemory.observeState(state))');
  expect(source).toContain('projectFocusMemory.observeState(worldStore.getState())');
  expect(source).toContain('projectFocusMemory.projectChanged(event.instanceId)');
  expect(source).toContain('stopProjectFocusMemory();');
});
