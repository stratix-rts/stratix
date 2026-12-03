import fs from 'fs';
import path from 'path';

import { buildAtlasProjection } from '../../core/project/atlas-projection';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type {
  CharacterView,
  ProjectInstanceView,
  ProjectView,
  UnitView,
} from '../../core/types';
import { createAtlasCopilotService, type AtlasCopilotService } from '../services/atlas-copilot-service';
import { createInMemoryInstanceRegistry } from '../services/persistence/instance-loader';

const NOW = 1_700_000_000_000;

function instance(id: string, title: string): ProjectInstanceView {
  return {
    instanceId: `wsp_${id}`,
    projectId: `spx_${id}`,
    path: `/work/${id}`,
    title,
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
  };
}

function character(id: string, instanceId: string): CharacterView {
  return {
    id,
    name: id,
    persona: '',
    level: 1,
    experience: 0,
    agentKind: 'claude-code',
    instanceId,
  };
}

function unit(characterId: string, instanceId: string): UnitView {
  return {
    id: `unit_${characterId}`,
    characterId,
    name: characterId,
    status: 'idle',
    missionId: null,
    power: 0,
    instanceId,
  };
}

interface Harness {
  readonly service: AtlasCopilotService;
  readonly store: CoreStore;
  readonly tasks: TaskManager;
}

function harness(): Harness {
  const instances = [instance('a', 'Alpha'), instance('b', 'Beta')];
  const characters = [character('agent-a', 'wsp_a'), character('agent-b', 'wsp_b')];
  const units = [unit('agent-a', 'wsp_a'), unit('agent-b', 'wsp_b')];
  const projects: ProjectView[] = [
    { id: 'spx_a', name: 'Alpha', description: '订单与支付接口', formatVersion: 1 },
    { id: 'spx_b', name: 'Beta', description: '像素页面与视觉设计', formatVersion: 1 },
  ];
  const store = createStore({
    activeInstanceId: null,
    projects,
    projectInstances: instances,
    characters,
    units,
    tasks: [],
  });
  const registry = createInMemoryInstanceRegistry(instances);
  let clock = NOW;
  const tasks = createTaskManager({ store, now: () => ++clock });
  const service = createAtlasCopilotService({
    store,
    registry,
    tasks,
    now: () => ++clock,
    projection: {
      snapshot: async () => buildAtlasProjection(instances.map((item) => ({
        instance: item,
        projectName: item.title,
        now: clock,
        entities: {
          units: store.getState().units.filter((entry) => entry.instanceId === item.instanceId),
          tasks: (store.getState().tasks ?? []).filter((entry) => entry.instanceId === item.instanceId),
          sessions: [],
        },
      })), clock),
    },
  });
  return { service, store, tasks };
}

describe('AtlasCopilotService', () => {
  it('模糊指令只确认、不派单；回复“对”后才走既有 task manager', async () => {
    const h = harness();
    const pending = await h.service.submit('修一下那个问题');
    expect(pending.kind).toBe('confirmation-required');
    expect(h.store.getState().tasks).toEqual([]);
    expect(h.service.audit().map((entry) => entry.action)).toEqual([
      'route_confirmation', 'received',
    ]);
    if (pending.kind !== 'confirmation-required') return;

    const dispatched = await h.service.submit('对', pending.requestId);
    expect(dispatched.kind).toBe('dispatched');
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(h.service.audit().some((entry) => entry.action === 'task_assigned')).toBe(true);
  });

  it('点名项目正确路由，终态后全局回复包含该项目真实结果摘要', async () => {
    const h = harness();
    const submitted = await h.service.submit('让 Beta 检查页面回归');
    expect(submitted).toMatchObject({
      kind: 'dispatched',
      done: false,
      segments: [{
        target: { instanceId: 'wsp_b', projectName: 'Beta' },
        characterId: 'agent-b',
        status: 'queued',
      }],
    });
    const task = h.store.getState().tasks?.[0];
    expect(task).toMatchObject({
      characterId: 'agent-b', instanceId: 'wsp_b', prompt: '让 Beta 检查页面回归',
    });
    if (!task) throw new Error('任务未创建');
    h.tasks.startTask(task.id);
    h.tasks.completeTask(task.id, '页面回归已完成，12 项检查通过');

    const status = h.service.status(submitted.requestId);
    expect(status).toMatchObject({ kind: 'dispatched', done: true });
    expect(status?.reply).toContain('Beta（已完成）：页面回归已完成，12 项检查通过');
    expect(status?.segments[0]?.summary).toBe('页面回归已完成，12 项检查通过');
    expect(h.service.audit().some((entry) =>
      entry.action === 'task_settled' && entry.taskId === task.id)).toBe(true);
    // 再读一次只刷新摘要，不重复写终态审计。
    const before = h.service.audit().length;
    h.service.status(submitted.requestId);
    expect(h.service.audit()).toHaveLength(before);
  });

  it('多项目按段独立派单并记录 task 依赖骨架，不互塞提示词', async () => {
    const h = harness();
    const result = await h.service.submit('Alpha 修支付接口；然后 Beta 更新页面');
    expect(result.kind).toBe('dispatched');
    if (result.kind !== 'dispatched') return;
    expect(result.segments).toHaveLength(2);
    expect(result.segments.map((segment) => segment.prompt)).toEqual([
      'Alpha 修支付接口', 'Beta 更新页面',
    ]);
    expect(result.segments[1]?.dependsOnTaskId).toBe(result.segments[0]?.taskId);
    const tasks = h.store.getState().tasks ?? [];
    expect(tasks.map((task) => [task.instanceId, task.prompt])).toEqual([
      ['wsp_a', 'Alpha 修支付接口'],
      ['wsp_b', 'Beta 更新页面'],
    ]);
    const planned = h.service.audit().filter((entry) => entry.action === 'segment_planned');
    expect(planned.map((entry) => entry.instanceId)).toEqual(['wsp_b', 'wsp_a']);
  });

  it('副驾实现没有项目文件、shell 或 transport 写口；审计动作只覆盖调度', async () => {
    const h = harness();
    await h.service.submit('Alpha 检查支付接口');
    const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'atlas-copilot-service.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+['"](?:fs|child_process)|writeFile|appendFile|\.spawn\(/);
    const actions = new Set(h.service.audit().map((entry) => entry.action));
    expect([...actions].sort()).toEqual([
      'received', 'segment_planned', 'assignment_started', 'task_assigned',
    ].sort());
  });
});
