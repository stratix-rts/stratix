import fs from 'fs';
import path from 'path';

import { renderAtlasContractInjection, type AtlasProjectContractSnapshot } from '../../core/project/atlas-collaboration';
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
import type { AtlasCollaborationService } from '../services/atlas-collaboration-service';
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

function harness(options: {
  readonly collaboration?: AtlasCollaborationService;
  readonly authorizeDriver?: (instanceId: string, driver: string) => string | null;
} = {}): Harness {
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
    ...(options.authorizeDriver ? { authorizeDriver: options.authorizeDriver } : {}),
    ...(options.collaboration ? { collaboration: options.collaboration } : {}),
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

  it('结构化外部编排把 driver 写进任务与审计，内置提交仍标 ui-copilot', async () => {
    const h = harness();
    const internal = await h.service.submit('让 Beta 检查页面');
    if (internal.kind !== 'dispatched') throw new Error('内置派单失败');
    expect(h.store.getState().tasks?.[0]?.driver).toBe('ui-copilot');
    expect(h.service.audit().find((entry) => entry.taskId === internal.segments[0]?.taskId)?.driver)
      .toBe('ui-copilot');

    const external = await h.service.dispatch({
      driver: 'xunji:main',
      segments: [{ instanceId: 'wsp_a', characterId: 'agent-a', prompt: '外部编排任务' }],
    });
    const taskId = external.segments[0]?.taskId;
    expect(h.store.getState().tasks?.find((task) => task.id === taskId)?.driver).toBe('xunji:main');
    expect(h.service.audit().find((entry) => entry.action === 'task_assigned' && entry.taskId === taskId))
      .toMatchObject({ driver: 'xunji:main', instanceId: 'wsp_a' });
  });

  it('外部 driver 活跃时内置副驾返回明确只读原因且不建单', async () => {
    const h = harness({
      authorizeDriver: (_instanceId, driver) => driver === 'ui-copilot'
        ? '当前由外部 agent「xunji」驱动；内置副驾仅只读观察与解释，本次未派单'
        : null,
    });
    const result = await h.service.submit('让 Beta 检查页面');
    expect(result).toMatchObject({
      kind: 'dispatched',
      done: true,
      segments: [{ status: 'failed', summary: expect.stringContaining('只读观察与解释') }],
    });
    expect(h.store.getState().tasks ?? []).toHaveLength(0);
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

  it('多项目有序段等待 completed，后段只收到结构化摘要而不含前段上下文', async () => {
    const h = harness();
    const result = await h.service.submit('Alpha 修支付接口；然后 Beta 更新页面');
    expect(result.kind).toBe('dispatched');
    if (result.kind !== 'dispatched') return;
    expect(result.segments.map((segment) => segment.status)).toEqual(['queued', 'blocked']);
    expect(result.segments[1]?.dependsOnTaskId).toBe(result.segments[0]?.taskId);
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(h.service.status(result.requestId)?.segments[1]?.status).toBe('blocked');
    expect(h.store.getState().tasks).toHaveLength(1);

    const first = h.store.getState().tasks?.[0];
    if (!first) throw new Error('首段任务未创建');
    h.tasks.startTask(first.id);
    h.tasks.completeTask(first.id, '支付接口已完成：Payment.id 改为 string，12 项测试通过');
    const advanced = h.service.status(result.requestId);
    expect(advanced?.segments.map((segment) => segment.status)).toEqual(['completed', 'queued']);
    const tasks = h.store.getState().tasks ?? [];
    expect(tasks).toHaveLength(2);
    expect(tasks.map((task) => task.instanceId)).toEqual(['wsp_a', 'wsp_b']);
    expect(tasks[1]?.prompt).toContain('"source_status":"completed"');
    expect(tasks[1]?.prompt).toContain('支付接口已完成：Payment.id 改为 string，12 项测试通过');
    expect(tasks[1]?.prompt).toContain('Beta 更新页面');
    expect(tasks[1]?.prompt).not.toContain('Alpha 修支付接口');
    expect(tasks[1]?.prompt).not.toContain(first.prompt);
  });

  it('前段 failed 时后段标 blocked，不建单且全局回复可见', async () => {
    const h = harness();
    const result = await h.service.submit('Alpha 修支付接口；然后 Beta 更新页面');
    if (result.kind !== 'dispatched') throw new Error('计划未派出');
    const first = h.store.getState().tasks?.[0];
    if (!first) throw new Error('首段任务未创建');
    h.tasks.startTask(first.id);
    h.tasks.failTask(first.id, '类型检查失败');

    const status = h.service.status(result.requestId);
    expect(status).toMatchObject({ done: true });
    expect(status?.segments.map((segment) => segment.status)).toEqual(['failed', 'blocked']);
    expect(status?.segments[1]?.summary).toContain(first.id);
    expect(status?.reply).toContain('Beta（已阻断）');
    expect(status?.reply).toContain('本段未派单');
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(h.service.audit().some((entry) =>
      entry.action === 'assignment_blocked' && entry.segmentId === status?.segments[1]?.segmentId)).toBe(true);
  });

  it('前段 cancelled 同样阻断；显式契约与结构化摘要一起注入后段', async () => {
    const contract: AtlasProjectContractSnapshot = {
      sourceInstanceId: 'wsp_a', contractPath: 'payment.ts',
      content: 'export interface Payment { id: string }', sha256: 'abc123', readOnly: true,
    };
    let h: Harness;
    const injectContract = jest.fn((input: {
      readonly targetCharacterId: string;
      readonly prompt: string;
    }) => ({
      ok: true as const,
      contract,
      task: h.tasks.assignTask({
        characterId: input.targetCharacterId,
        prompt: renderAtlasContractInjection(contract, input.prompt),
      })!,
    }));
    h = harness({ collaboration: { injectContract } as unknown as AtlasCollaborationService });
    const result = await h.service.dispatch({ segments: [
      { instanceId: 'wsp_a', characterId: 'agent-a', prompt: '产出支付契约' },
      { instanceId: 'wsp_b', characterId: 'agent-b', prompt: '消费支付契约', contractPath: 'payment.ts' },
    ] });
    const first = h.store.getState().tasks?.[0];
    if (!first) throw new Error('首段任务未创建');
    h.tasks.cancelTask(first.id);
    const blocked = h.service.status(result.requestId);
    expect(blocked?.segments[1]?.status).toBe('blocked');
    expect(injectContract).not.toHaveBeenCalled();

    const success = await h.service.dispatch({ segments: [
      { instanceId: 'wsp_a', characterId: 'agent-a', prompt: '产出支付契约' },
      { instanceId: 'wsp_b', characterId: 'agent-b', prompt: '消费支付契约', contractPath: 'payment.ts' },
    ] });
    const producer = (h.store.getState().tasks ?? []).find((task) => task.id === success.segments[0]?.taskId);
    if (!producer) throw new Error('第二个首段任务未创建');
    h.tasks.startTask(producer.id);
    h.tasks.completeTask(producer.id, '契约 payment.ts 已产出并通过校验');
    const advanced = h.service.status(success.requestId);
    expect(advanced?.segments[1]?.status).toBe('queued');
    expect(injectContract).toHaveBeenCalledTimes(1);
    const consumer = (h.store.getState().tasks ?? []).find((task) => task.id === advanced?.segments[1]?.taskId);
    expect(consumer?.prompt).toContain(contract.content);
    expect(consumer?.prompt).toContain('契约 payment.ts 已产出并通过校验');
    expect(consumer?.prompt).toContain('消费支付契约');
    expect(consumer?.prompt).not.toContain('产出支付契约');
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
