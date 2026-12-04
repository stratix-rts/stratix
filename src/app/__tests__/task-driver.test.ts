/** task_183：单活跃驱动者、项目隔离、显式切换与 dataDir 持久化的真实 core/MCP 验收。 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../core/bus';
import { createCoreRuntime } from '../../core/runtime';
import { createStore, type CoreStore } from '../../core/store';
import {
  createTaskManager,
  DEFAULT_TASK_DRIVER,
  type TaskManager,
} from '../../core/task';
import type { CharacterView, WorldState } from '../../core/types';
import { createNodeTaskDriverStateStore } from '../services/persistence/task-driver-node';
import { createTaskDriverService, type TaskDriverService } from '../services/task-driver';
import { createCoreMcpHost } from '../../stratix-gateway/mcp/context';
import { driverClaimTool } from '../../stratix-gateway/mcp/tools/driver';
import { taskAssignTool } from '../../stratix-gateway/mcp/tools/task';
import type { McpHost } from '../../stratix-gateway/mcp/types';

const INSTANCE_A = 'wsp_driver_a';
const INSTANCE_B = 'wsp_driver_b';

function character(id: string, instanceId: string): CharacterView {
  return { id, name: id, persona: '', level: 1, experience: 0, instanceId, agentKind: 'kimi' };
}

function makeStore(): CoreStore {
  return createStore({
    activeInstanceId: INSTANCE_A,
    characters: [character('ch_a', INSTANCE_A), character('ch_b', INSTANCE_B)],
    detectedAgents: [{ kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/kimi' }],
    tasks: [],
    units: [],
    notices: [],
  } as Partial<WorldState>);
}

function manager(store: CoreStore, drivers: TaskDriverService): TaskManager {
  let sequence = 0;
  return createTaskManager({
    store,
    authorizeDriver: drivers.authorize,
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${++sequence}`,
  });
}

describe('task_183 driver 模型', () => {
  it('同项目只有活跃 driver 能派单；另一个项目独立，切换不丢历史事实', () => {
    const store = makeStore();
    const drivers = createTaskDriverService({ now: () => 42 });
    const tasks = manager(store, drivers);
    const external = 'xunji:main';

    expect(drivers.claim(INSTANCE_A, external)).toMatchObject({
      previousDriver: DEFAULT_TASK_DRIVER,
      changed: true,
      state: { instanceId: INSTANCE_A, driver: external, updatedAt: 42 },
    });
    expect(tasks.assignTask({ characterId: 'ch_a', prompt: '内置不应重复派单' })).toBeNull();
    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(store.getState().notices[0]?.text).toContain('当前由外部 agent');
    expect(store.getState().notices[0]?.text).toContain('只读观察与解释');

    const dispatched = tasks.assignTask({ characterId: 'ch_a', prompt: '外部任务', driver: external });
    expect(dispatched).toMatchObject({ instanceId: INSTANCE_A, driver: external });
    const otherProject = tasks.assignTask({ characterId: 'ch_b', prompt: '另一项目仍由内置驱动' });
    expect(otherProject).toMatchObject({ instanceId: INSTANCE_B, driver: DEFAULT_TASK_DRIVER });

    drivers.claim(INSTANCE_A, DEFAULT_TASK_DRIVER);
    const reclaimed = tasks.assignTask({ characterId: 'ch_a', prompt: '切回内置后继续' });
    expect(reclaimed).toMatchObject({ driver: DEFAULT_TASK_DRIVER });
    expect(tasks.assignTask({ characterId: 'ch_a', prompt: '旧外部不能再派', driver: external })).toBeNull();
    expect(store.getState().tasks?.find((task) => task.id === dispatched?.id)).toMatchObject({
      prompt: '外部任务', driver: external, status: 'queued',
    });
  });

  it('driver 状态落 dataDir/drivers.json，重建服务后仍拒绝旧内置重复派单', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-drivers-'));
    try {
      const first = createTaskDriverService({ store: createNodeTaskDriverStateStore(dataDir), now: () => 7 });
      first.claim(INSTANCE_A, 'openclaw:main');
      expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'drivers.json'), 'utf8'))).toMatchObject({
        version: 1,
        drivers: [{ instanceId: INSTANCE_A, driver: 'openclaw:main', updatedAt: 7 }],
      });

      const restored = createTaskDriverService({ store: createNodeTaskDriverStateStore(dataDir) });
      expect(restored.get(INSTANCE_A)).toEqual({ instanceId: INSTANCE_A, driver: 'openclaw:main', updatedAt: 7 });
      expect(restored.authorize(INSTANCE_A, DEFAULT_TASK_DRIVER)).toContain('本次未派单');
      expect(restored.get(INSTANCE_B)).toEqual({ instanceId: INSTANCE_B, driver: DEFAULT_TASK_DRIVER, updatedAt: null });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('公共 MCP 非活跃 driver 返回 driver_not_active；显式 claim 后同一 core 真正建单', async () => {
    const store = makeStore();
    const drivers = createTaskDriverService();
    drivers.claim(INSTANCE_A, 'external:winner');
    const tasks = manager(store, drivers);
    const runtime = createCoreRuntime({ store, task: tasks });
    const stop = runtime.start();
    const host: McpHost = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: DEFAULT_TASK_DRIVER,
    });
    try {
      await expect(taskAssignTool.handler({
        character: 'ch_a', prompt: '内置越权派单', workspace: {},
        allowedPaths: ['src'], verificationCommands: ['npm test'],
      }, host))
        .rejects.toMatchObject({ code: 'driver_not_active' });
      expect(store.getState().tasks ?? []).toHaveLength(0);

      const claimed = await driverClaimTool.handler({ instance: INSTANCE_A, driver: 'external:winner' }, host);
      expect(claimed.structuredContent).toMatchObject({
        ok: true,
        data: { instance_id: INSTANCE_A, driver: 'external:winner', previous_driver: 'external:winner', changed: false },
      });
      const assigned = await taskAssignTool.handler({
        character: 'ch_a', prompt: '活跃外部任务', driver: 'external:winner', workspace: {},
        allowedPaths: ['src'], verificationCommands: ['npm test'],
      }, host);
      expect(assigned.structuredContent).toMatchObject({
        ok: true,
        data: { task_id: 'task_1', driver: 'external:winner' },
      });
      expect(store.getState().tasks?.[0]).toMatchObject({ prompt: '活跃外部任务', driver: 'external:winner' });
    } finally {
      stop();
    }
  });
});
