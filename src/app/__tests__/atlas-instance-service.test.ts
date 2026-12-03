import fs from 'fs';
import os from 'os';
import path from 'path';

import { createStore } from '../../core/store';
import { DEFAULT_INSTANCE_ID, type UnitView } from '../../core/types';

import { createAtlasInstanceService } from '../services/atlas-instance-service';
import {
  createNodeAtlasWorkspaceStore,
  inspectAtlasDirectory,
} from '../services/persistence/atlas-workspace-node';
import { createInstanceRegistryWithDefaultSandbox } from '../services/persistence/default-sandbox';

const NOW = 1_700_000_000_000;

function makeRegistry() {
  return createInstanceRegistryWithDefaultSandbox({
    cwd: '/work/sandbox',
    branch: 'main',
    now: NOW,
  });
}

describe('Atlas Instance 注册与归档', () => {
  let temporary: string;

  beforeEach(() => {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-atlas-instances-'));
  });
  afterEach(() => {
    fs.rmSync(temporary, { recursive: true, force: true });
  });

  it('选择真实目录注册为 Instance；归档默认收起且业务实体与目录数据不丢；重启后注册表仍在', () => {
    const projectDir = path.join(temporary, 'alpha');
    fs.mkdirSync(path.join(projectDir, '.stratix'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, '.stratix', 'project.json'), JSON.stringify({
      id: 'spx_alpha', name: 'Alpha Product', formatVersion: 1,
    }));
    const sourceFile = path.join(projectDir, 'keep.txt');
    fs.writeFileSync(sourceFile, 'do not delete');

    const workspacePath = path.join(temporary, 'workspaces.json');
    const workspaces = createNodeAtlasWorkspaceStore(workspacePath);
    const registry = makeRegistry();
    const units: UnitView[] = [{
      id: 'unit_alpha', characterId: 'alpha', name: 'Alpha Agent', status: 'idle',
      missionId: null, power: 0, instanceId: 'wsp_alpha',
    }];
    const store = createStore({ activeInstanceId: null, units });
    const service = createAtlasInstanceService({
      registry,
      store,
      inspectDirectory: inspectAtlasDirectory,
      createInstanceId: () => 'wsp_alpha',
      persist: (views) => workspaces.save(views),
    });

    const registered = service.register(projectDir);
    expect(registered).toMatchObject({
      ok: true,
      instance: {
        instanceId: 'wsp_alpha', projectId: 'spx_alpha', title: 'Alpha Product', archived: false,
      },
    });
    expect(store.getState().projectInstances?.map((item) => item.instanceId)).toContain('wsp_alpha');
    const worldBeforeArchive = store.getState();

    const archived = service.setArchived('wsp_alpha', true);
    expect(archived).toMatchObject({ ok: true, instance: { archived: true, status: 'archived' } });
    expect(registry.get('wsp_alpha')).toMatchObject({ archived: true, title: 'Alpha Product' });
    expect(store.getState().units).toBe(units);
    expect(store.getState().units).toBe(worldBeforeArchive.units);
    expect(fs.readFileSync(sourceFile, 'utf8')).toBe('do not delete');
    expect(fs.existsSync(path.join(projectDir, '.stratix', 'project.json'))).toBe(true);

    // 模拟重启：只从 workspaces.json 重建注册表，归档标记与原始路径都保留。
    const restarted = createInstanceRegistryWithDefaultSandbox({
      cwd: '/work/sandbox', views: workspaces.load(),
    });
    expect(restarted.get('wsp_alpha')).toMatchObject({
      path: fs.realpathSync(projectDir), archived: true, status: 'archived',
    });

    expect(service.setArchived('wsp_alpha', false)).toMatchObject({
      ok: true, instance: { archived: false, status: 'idle' },
    });
    expect(service.setArchived('wsp_alpha', false)).toMatchObject({
      ok: true, instance: { archived: false },
    });
  });

  it('同一路径注册幂等；默认沙盒和当前活跃项目不可归档', () => {
    const registry = makeRegistry();
    const store = createStore({ activeInstanceId: 'wsp_alpha' });
    const service = createAtlasInstanceService({
      registry,
      store,
      inspectDirectory: (input) => ({
        path: fs.realpathSync(input), projectId: 'spx_alpha', title: 'Alpha', branch: null,
      }),
      createInstanceId: () => 'wsp_alpha',
    });
    expect(service.register(temporary)).toMatchObject({ ok: true });
    expect(service.register(temporary)).toMatchObject({ ok: true, instance: { instanceId: 'wsp_alpha' } });
    expect(registry.list().filter((item) => item.instanceId === 'wsp_alpha')).toHaveLength(1);
    expect(service.setArchived(DEFAULT_INSTANCE_ID, true)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(service.setArchived('wsp_alpha', true)).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('注册表持久化失败时不发布半完成状态', () => {
    const registry = makeRegistry();
    const store = createStore({ activeInstanceId: null });
    const before = store.getState();
    const service = createAtlasInstanceService({
      registry,
      store,
      inspectDirectory: () => ({ path: '/work/alpha', projectId: 'spx_alpha', title: 'Alpha', branch: null }),
      persist: () => { throw new Error('disk full'); },
    });
    expect(service.register(temporary)).toMatchObject({ ok: false, code: 'persistence' });
    expect(registry.get('wsp_alpha')).toBeUndefined();
    expect(store.getState()).toBe(before);
  });
});
