import type { TaskResultListFilter, TaskResultService, TaskResultEnvelope } from '../../../app/services/task-result';
import {
  createMemoryTaskDriverStateStore,
  createTaskDriverService,
} from '../../../app/services/task-driver';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionPhase, MissionView } from '../../../core/types';
import { McpToolError } from '../envelope';
import { copilotStatusTool, missionReadyTool } from '../tools/governance';
import type { McpHost, ToolSpec } from '../types';

function mission(
  id: string,
  phase: MissionPhase,
  patch: Partial<MissionView> = {},
): MissionView {
  return {
    id,
    title: `任务 ${id}`,
    phase,
    unitIds: [],
    createdAt: 100,
    instanceId: 'project-a',
    ...patch,
  };
}

function task(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'character-a',
    prompt: '实现并验证',
    status: 'running',
    createdAt: 100,
    startedAt: 1000,
    endedAt: null,
    output: '',
    instanceId: 'project-a',
    ...patch,
  };
}

function resultEnvelope(source: CharacterTask): TaskResultEnvelope {
  return {
    taskId: source.id,
    characterId: source.characterId,
    instanceId: source.instanceId ?? null,
    driver: source.driver ?? null,
    status: source.status,
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
  };
}

interface ReadyData {
  instance_id: string;
  in_progress: number;
  wip_limit: number;
  capacity_available: number;
  returned: number;
  items: Array<{ id: string; priority: string }>;
}

interface StatusData {
  instance_id: string;
  ready: { count: number; items: Array<{ id: string }> };
  running: { count: number; items: Array<{ id: string }> };
  blocked: {
    count: number;
    items: Array<{
      id: string;
      blocked_by_dependencies: Array<{ id: string; title: string; phase: string }>;
    }>;
  };
  done: { count: number; items: Array<{ id: string }> };
  in_progress: number;
  wip_limit: number;
  driver: { instance_id: string; driver: string; updated_at: number | null } | null;
  latest_delivery: {
    task_id: string;
    status: string;
    ended_at: number | null;
    summary: string | null;
    result_available: boolean;
    hint: string;
  } | null;
  risks: {
    timeout: Array<{ task_id: string; timeout_ms: number; overdue_ms: number }>;
    out_of_bounds: unknown[];
    budget_near_limit: unknown[];
  };
  risk_capabilities: {
    timeout: { status: string };
    out_of_bounds: { status: string };
    budget_near_limit: { status: string };
  };
}

async function call<T>(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<T> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: T };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

function harness(store: CoreStore, result?: TaskResultEnvelope): {
  host: McpHost;
  dispatched: unknown[];
  resultFilters: TaskResultListFilter[];
} {
  const dispatched: unknown[] = [];
  const resultFilters: TaskResultListFilter[] = [];
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim('project-a', 'xunji');
  const taskResults: TaskResultService = {
    get: async (taskId) => result?.taskId === taskId ? result : null,
    list: async (filter) => {
      resultFilters.push(filter);
      return { tasks: result && filter.view === 'done' ? [result] : [], nextCursor: null };
    },
    wait: async () => null,
  };
  return {
    dispatched,
    resultFilters,
    host: {
      getWorldState: () => store.getState(),
      dispatchCommand: (command) => dispatched.push(command),
      drivers,
      taskResults,
    },
  };
}

describe('stratix_mission_ready / stratix_copilot_status', () => {
  it('ready 排除依赖阻断与其他实例，按优先级、createdAt、id 稳定排序', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('mission-dep', 'running', { title: '前置任务' }),
        mission('blocked', 'pending', { priority: 'P0', dependsOn: ['mission-dep'] }),
        mission('p2-b', 'pending', { createdAt: 200 }),
        mission('p1', 'pending', { priority: 'P1', createdAt: 300 }),
        mission('p2-a', 'pending', { priority: 'P2', createdAt: 200 }),
        mission('other-instance', 'pending', { priority: 'P0', instanceId: 'project-b' }),
      ],
    });
    const { host, dispatched } = harness(store);
    const before = store.getState();

    const data = await call<ReadyData>(missionReadyTool, host, {});

    expect(data).toMatchObject({ instance_id: 'project-a', in_progress: 1, wip_limit: 2, capacity_available: 1 });
    expect(data.items.map((item) => item.id)).toEqual(['p1', 'p2-a', 'p2-b']);
    expect(data.items.map((item) => item.priority)).toEqual(['P1', 'P2', 'P2']);
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  it('在制达到 2 时 ready 为空；提高合法上限后仍只有真正 pending 可进入', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('running-1', 'running'),
        mission('running-2', 'confirmed'),
        mission('third', 'pending', { priority: 'P0' }),
      ],
    });
    const { host, dispatched } = harness(store);
    const before = store.getState();

    const full = await call<ReadyData>(missionReadyTool, host, {});
    expect(full).toMatchObject({ in_progress: 2, wip_limit: 2, capacity_available: 0, returned: 0, items: [] });
    const raised = await call<ReadyData>(missionReadyTool, host, { wip_limit: 3 });
    expect(raised.items.map((item) => item.id)).toEqual(['third']);
    expect(store.getState()).toBe(before);
    expect(dispatched).toEqual([]);

    await expect(call(missionReadyTool, host, { wip_limit: -1 })).rejects.toBeInstanceOf(McpToolError);
  });

  it('摘要一次返回项目进度、阻断原因、真实 driver、最近交付与风险能力状态', async () => {
    const delivered = task('task-delivered', {
      status: 'completed',
      startedAt: 3000,
      endedAt: 5000,
      output: '真实交付摘要',
      driver: 'xunji',
    });
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('mission-dep', 'running', { title: '前置任务', priority: 'P0' }),
        mission('blocked', 'pending', { dependsOn: ['mission-dep'] }),
        mission('ready', 'pending', { priority: 'P1' }),
        mission('done', 'done'),
      ],
      tasks: [
        delivered,
        task('task-timeout', {
          missionId: 'mission-dep',
          startedAt: Date.now() - 5000,
          timeoutMs: 1000,
        }),
      ],
    });
    const result = resultEnvelope(delivered);
    const { host, dispatched, resultFilters } = harness(store, result);
    const before = store.getState();

    const data = await call<StatusData>(copilotStatusTool, host, { instance_id: 'project-a' });

    expect(data.ready).toMatchObject({ count: 1, items: [{ id: 'ready' }] });
    expect(data.running).toMatchObject({ count: 1, items: [{ id: 'mission-dep' }] });
    expect(data.done).toMatchObject({ count: 1, items: [{ id: 'done' }] });
    expect(data.blocked).toMatchObject({
      count: 1,
      items: [{
        id: 'blocked',
        blocked_by_dependencies: [{ id: 'mission-dep', title: '前置任务', phase: 'running' }],
      }],
    });
    expect(data.in_progress).toBe(1);
    expect(data.wip_limit).toBe(2);
    expect(data.driver).toMatchObject({ instance_id: 'project-a', driver: 'xunji' });
    expect(data.latest_delivery).toMatchObject({
      task_id: 'task-delivered',
      status: 'completed',
      ended_at: 5000,
      summary: '真实交付摘要',
      result_available: true,
    });
    expect(data.latest_delivery?.hint).toContain('stratix_task_result');
    expect(resultFilters).toEqual([{ view: 'done', instanceId: 'project-a', limit: 1 }]);
    expect(data.risks.timeout).toHaveLength(1);
    expect(data.risks.timeout[0]).toMatchObject({ task_id: 'task-timeout', timeout_ms: 1000 });
    expect(data.risks.out_of_bounds).toEqual([]);
    expect(data.risks.budget_near_limit).toEqual([]);
    expect(data.risk_capabilities).toMatchObject({
      timeout: { status: 'available' },
      out_of_bounds: { status: 'not_available' },
      budget_near_limit: { status: 'not_available' },
    });
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  it('结果信封的 task 不在 core tasks 时不拼接其他完成任务的时间与摘要', async () => {
    const unrelated = task('task-unrelated', {
      status: 'completed',
      endedAt: 9000,
      output: '不相关任务摘要',
    });
    const delivered = task('task-result-only', { status: 'completed' });
    const store = createStore({ activeInstanceId: 'project-a', tasks: [unrelated] });
    const { host } = harness(store, resultEnvelope(delivered));

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.latest_delivery).toMatchObject({
      task_id: 'task-result-only',
      status: 'completed',
      ended_at: null,
      summary: null,
      result_available: true,
    });
  });
});

describe('已拆解的父任务不进就绪队列（task_1796772010500_5）', () => {
  const decomposed = {
    at: 1,
    children: [
      { key: 'a', missionId: 'child-a' },
      { key: 'b', missionId: 'child-b' },
    ],
  };

  it('stratix_mission_ready 不列带 decomposition 记录的父任务；它的 pending 子任务在（依赖满足时）', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('parent', 'pending', { decomposition: decomposed }),
        mission('child-a', 'pending', { parentId: 'parent' }),
        mission('child-b', 'pending', { parentId: 'parent', dependsOn: ['child-a'] }),
        mission('plain', 'pending', { priority: 'P0' }),
      ],
    });
    const { host, dispatched } = harness(store);
    const before = store.getState();

    const data = await call<ReadyData>(missionReadyTool, host, {});

    // parent（已拆解）不列；child-b 的前置 child-a 未完成 ⇒ 仍被依赖挡着；plain 照常在
    expect(data).toMatchObject({ in_progress: 0, returned: 2 });
    expect(data.items.map((item) => item.id)).toEqual(['plain', 'child-a']);
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  it('副驾摘要的 ready 段与 stratix_mission_ready 同一口径（读的是同一份就绪队列）', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('parent', 'pending', { decomposition: decomposed }),
        mission('child-a', 'pending', { parentId: 'parent' }),
      ],
    });
    const { host } = harness(store);

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.ready).toMatchObject({ count: 1, items: [{ id: 'child-a' }] });
  });
});
