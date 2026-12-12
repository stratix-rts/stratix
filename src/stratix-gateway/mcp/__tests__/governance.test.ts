import type {
  EvalOptimizeLoopReader,
  EvalOptimizeLoopState,
} from '../../../app/services/eval-optimize-loop';
import type {
  RequirementGateLedger,
  RequirementGateState,
} from '../../../app/services/requirement-gate';
import type {
  TaskResultG2,
  TaskResultListFilter,
  TaskResultService,
  TaskResultEnvelope,
  TaskResultWriteScope,
} from '../../../app/services/task-result';
import {
  createMemoryTaskDriverStateStore,
  createTaskDriverService,
} from '../../../app/services/task-driver';
import {
  buildEventPacket,
  type CopilotEventPacket,
  type NeedsYouItem,
  type NeedsYouKind,
} from '../../../core/needs-you';
import { createStore, type CoreStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionPhase,
  type MissionView,
} from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { DEFAULT_MCP_TOOLS } from '../server';
import { copilotStatusTool, missionReadyTool, readCopilotEvents, readNeedsYou } from '../tools/governance';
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
    createdAt: source.createdAt,
    startedAt: source.startedAt,
    endedAt: source.endedAt,
  };
}

const passedWriteScope: TaskResultWriteScope = {
  status: 'passed',
  allowedPaths: ['src'],
  forbiddenPaths: [],
  violations: [],
  auditPath: '/audit/write-scope.json',
};

const passedG2: TaskResultG2 = {
  status: 'passed',
  failureCode: null,
  baseCommit: 'base',
  headCommit: 'head',
  changes: [],
  verification: [],
  auditPath: '/audit/g2.json',
};

function auditedResult(
  id: string,
  endedAt: number,
  patch: Partial<TaskResultEnvelope> = {},
): TaskResultEnvelope {
  return {
    ...resultEnvelope(task(id, { status: 'completed', endedAt })),
    writeScope: passedWriteScope,
    g2: passedG2,
    ...patch,
  };
}

interface ReadyData {
  instance_id: string;
  in_progress: number;
  wip_limit: number;
  capacity_available: number;
  returned: number;
  items: Array<{ id: string; priority: string }>;
  /** @since task_1797009318241_10 待复核段（不占在制名额、不在就绪队列里）。 */
  awaiting_review: { count: number; items: Array<{ id: string; phase: string }> };
}

interface StatusData {
  instance_id: string;
  ready: { count: number; items: Array<{ id: string }> };
  running: { count: number; items: Array<{ id: string }> };
  /** @since task_1797009318241_10 待复核段（编组看板单列一档）。 */
  awaiting_review: { count: number; items: Array<{ id: string; phase: string }> };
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
    out_of_bounds: Array<{
      task_id: string;
      write_scope_status: string | null;
      violations: string[];
      g2_status: string | null;
      recorded_at: number | null;
    }>;
    out_of_bounds_total: number;
    budget_near_limit: unknown[];
  };
  risk_capabilities: {
    timeout: { status: string };
    out_of_bounds: { status: string; reason?: string };
    budget_near_limit: { status: string };
  };
}

async function call<T>(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<T> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: T };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

function harness(store: CoreStore, result?: TaskResultEnvelope | readonly TaskResultEnvelope[]): {
  host: McpHost;
  dispatched: unknown[];
  resultFilters: TaskResultListFilter[];
} {
  const dispatched: unknown[] = [];
  const resultFilters: TaskResultListFilter[] = [];
  const results = result && 'taskId' in result ? [result] : result ?? [];
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim('project-a', 'xunji');
  const taskResults: TaskResultService = {
    get: async (taskId) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter) => {
      resultFilters.push(filter);
      const offset = filter.cursor ? Number.parseInt(filter.cursor, 10) : 0;
      const tasks = filter.view === 'done' ? results.slice(offset, offset + (filter.limit ?? 20)) : [];
      const nextOffset = offset + tasks.length;
      return {
        tasks,
        nextCursor: filter.view === 'done' && nextOffset < results.length ? String(nextOffset) : null,
      };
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

  // @since task_1797009318241_10 验收条目 1 / 7：待复核单列一段，不占在制名额、不进就绪队列。
  it('待复核（awaiting_review）单列一段：不占在制名额、不进就绪队列、看板也如实单列', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('running-1', 'running'),
        mission('awaiting', 'awaiting_review', { title: '等复核的活儿' }),
        mission('other-instance', 'awaiting_review', { instanceId: 'project-b' }),
        mission('ready', 'pending'),
      ],
    });
    const { host, dispatched } = harness(store);
    const before = store.getState();

    const data = await call<ReadyData>(missionReadyTool, host, {});
    // 在制只数 confirmed / running（口径不变）—— 待复核不占 WIP 名额。
    expect(data.in_progress).toBe(1);
    // 待复核不在就绪队列里，但如实单列一段。
    expect(data.items.map((item) => item.id)).toEqual(['ready']);
    expect(data.awaiting_review.count).toBe(1);
    expect(data.awaiting_review.items.map((item) => item.id)).toEqual(['awaiting']);
    expect(data.awaiting_review.items[0]?.phase).toBe('awaiting_review');
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);

    const status = await call<StatusData>(copilotStatusTool, host, {});
    expect(status.awaiting_review.count).toBe(1);
    expect(status.awaiting_review.items.map((item) => item.id)).toEqual(['awaiting']);
    // 不并进 running（不占在制）、也不并进 done（done 只认显式关单）。
    expect(status.running.items.map((item) => item.id)).toEqual(['running-1']);
    expect(status.done.count).toBe(0);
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
    expect(resultFilters).toEqual([
      { view: 'done', instanceId: 'project-a', limit: 1 },
      { view: 'done', instanceId: 'project-a', limit: 100 },
    ]);
    expect(data.risks.timeout).toHaveLength(1);
    expect(data.risks.timeout[0]).toMatchObject({ task_id: 'task-timeout', timeout_ms: 1000 });
    expect(data.risks.out_of_bounds).toEqual([]);
    expect(data.risks.budget_near_limit).toEqual([]);
    expect(data.risk_capabilities).toMatchObject({
      timeout: { status: 'available' },
      out_of_bounds: { status: 'available' },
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

  it('写范围 violations 形成真实越界事实，逐项带门状态、路径与记录时间', async () => {
    const store = createStore({ activeInstanceId: 'project-a' });
    const result = auditedResult('task-violation', 5000, {
      writeScope: { ...passedWriteScope, status: 'failed', violations: ['src/outside.ts', '../secret.txt'] },
    });
    const { host, dispatched } = harness(store, result);
    const before = store.getState();

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.risks.out_of_bounds).toEqual([{
      task_id: 'task-violation',
      write_scope_status: 'failed',
      violations: ['src/outside.ts', '../secret.txt'],
      g2_status: 'passed',
      recorded_at: 5000,
    }]);
    expect(data.risks.out_of_bounds_total).toBe(1);
    expect(data.risk_capabilities.out_of_bounds).toEqual({ status: 'available' });
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  it('writeScope 未通过、violations 非空、g2 未通过分别命中，total 统计窗口内全部三项', async () => {
    const results = [
      auditedResult('task-passed', 4000),
      auditedResult('task-scope-failed', 3000, {
        writeScope: { ...passedWriteScope, status: 'failed' },
      }),
      auditedResult('task-g2-failed', 2000, {
        g2: { ...passedG2, status: 'failed' },
      }),
      auditedResult('task-violations', 1000, {
        writeScope: { ...passedWriteScope, violations: ['outside.ts'] },
      }),
    ];
    const { host } = harness(createStore({ activeInstanceId: 'project-a' }), results);

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.risks.out_of_bounds_total).toBe(3);
    expect(data.risks.out_of_bounds.map((item) => item.task_id)).toEqual([
      'task-scope-failed',
      'task-g2-failed',
      'task-violations',
    ]);
  });

  it('越界命中按记录时间倒序截前 20 条，total 不被截断', async () => {
    const results = Array.from({ length: 25 }, (_, index) => auditedResult(
      `task-${String(index).padStart(2, '0')}`,
      index + 1,
      { writeScope: { ...passedWriteScope, status: 'failed' } },
    ));
    const { host } = harness(createStore({ activeInstanceId: 'project-a' }), results);

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.risks.out_of_bounds).toHaveLength(20);
    expect(data.risks.out_of_bounds_total).toBe(25);
    expect(data.risks.out_of_bounds[0]).toMatchObject({ task_id: 'task-24', recorded_at: 25 });
    expect(data.risks.out_of_bounds[19]).toMatchObject({ task_id: 'task-05', recorded_at: 6 });
  });

  it('窗口内 writeScope 与 g2 全部通过时越界数组为空且能力 available', async () => {
    const results = [auditedResult('task-passed-a', 2000), auditedResult('task-passed-b', 1000)];
    const { host } = harness(createStore({ activeInstanceId: 'project-a' }), results);

    const data = await call<StatusData>(copilotStatusTool, host, {});

    expect(data.risks.out_of_bounds).toEqual([]);
    expect(data.risks.out_of_bounds_total).toBe(0);
    expect(data.risk_capabilities.out_of_bounds).toEqual({ status: 'available' });
  });

  it('任务结果读口缺席时维持空数组并如实报 not_available', async () => {
    const { host } = harness(createStore({ activeInstanceId: 'project-a' }));
    const withoutTaskResults: McpHost = { ...host, taskResults: undefined };

    const data = await call<StatusData>(copilotStatusTool, withoutTaskResults, {});

    expect(data.risks.out_of_bounds).toEqual([]);
    expect(data.risks.out_of_bounds_total).toBe(0);
    expect(data.risk_capabilities.out_of_bounds).toEqual({
      status: 'not_available',
      reason: '任务结果读口未装配',
    });
  });

  it('任务结果读口抛错只降级越界风险，copilot_status 整体仍成功', async () => {
    const { host } = harness(createStore({ activeInstanceId: 'project-a' }));
    const brokenHost: McpHost = {
      ...host,
      taskResults: {
        ...host.taskResults!,
        list: async () => { throw new Error('结果库不可用'); },
      },
    };

    const data = await call<StatusData>(copilotStatusTool, brokenHost, {});

    expect(data.risks.out_of_bounds).toEqual([]);
    expect(data.risks.out_of_bounds_total).toBe(0);
    expect(data.risk_capabilities.out_of_bounds).toEqual({
      status: 'not_available',
      reason: '任务结果读口读取失败：结果库不可用',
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

describe('stratix_copilot_status · needs_you 段（mission_1796770596007_7 S2）', () => {
  type SourceStatus = { readonly status: string; readonly reason?: string };

  interface NeedsYouData {
    readonly items: readonly NeedsYouItem[];
    readonly counts: Readonly<Record<NeedsYouKind, number>>;
    readonly oldestWaitingMs: number | null;
    readonly generatedAt: number;
    readonly sources: Readonly<
      Record<'world_state' | 'requirement_gates' | 'eval_loops' | 'atlas_segments', SourceStatus>
    >;
  }

  /** 自循环状态的最小字面量：只填 needs_you 拼装会读的字段（完整形状见 app/services/eval-optimize-loop.ts）。 */
  function loop(patch: Record<string, unknown> = {}): EvalOptimizeLoopState {
    return {
      loopId: 'loop-x',
      taskId: 'task-x',
      instanceId: 'project-a',
      status: 'needs_driver',
      updatedAt: 0,
      humanAction: null,
      driverAction: null,
      ...patch,
    } as unknown as EvalOptimizeLoopState;
  }

  const evalLoopsOf =
    (...loops: readonly EvalOptimizeLoopState[]): Pick<EvalOptimizeLoopReader, 'list'> =>
    ({ list: () => loops });

  /** 一道门（默认挂在本副本的 gated 任务上、裁定过一次：registeredAt 100 → updatedAt 500）。 */
  function gate(patch: Partial<RequirementGateState> = {}): RequirementGateState {
    return {
      missionId: 'gated',
      kind: 'requirement-clarify',
      parentMissionId: null,
      instanceId: 'project-a',
      status: 'awaiting_answers',
      questions: ['要不要落库？'],
      gaps: [],
      verdictCount: 1,
      lastTaskId: 'task_wenchu',
      registeredAt: 100,
      updatedAt: 500,
      ...patch,
    };
  }

  /** 只读的需求门账本替身：listOpen 给固定清单，其余口不被 needs_you 调用。 */
  const gatesOf =
    (...gates: readonly RequirementGateState[]): RequirementGateLedger =>
    ({
      register: () => null,
      recordVerdict: () => null,
      get: () => null,
      listOpen: () => gates,
      lastWriteError: () => null,
    });

  async function needsYouOf(host: McpHost, args: Record<string, unknown>): Promise<NeedsYouData> {
    const data = await call<{ needs_you: NeedsYouData }>(copilotStatusTool, host, args);
    return data.needs_you;
  }

  it('WorldState 两路：pending 编组按等待时长、再按 id 排（被依赖挡住的带说明）；待批准任务不知道等了多久 ⇒ 殿后；needs_you 是 data 的最后一个键', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('dep', 'running', { title: '前置任务' }),
        mission('plain', 'pending'),
        mission('parent', 'pending', {
          decomposition: { at: 1, children: [{ key: 'a', missionId: 'child-blocked' }] },
        }),
        mission('child-blocked', 'pending', { parentId: 'parent', dependsOn: ['dep'] }),
      ],
      tasks: [
        task('task-approval', { status: 'awaiting_approval', prompt: '实现需求门' }),
        task('task-running'),
      ],
    });
    const { host, dispatched } = harness(store);
    const before = store.getState();

    const data = await call<Record<string, unknown>>(copilotStatusTool, host, { instance_id: 'project-a' });

    // 位置：data 的最后一个键，紧跟 requirement_gates。
    const keys = Object.keys(data);
    expect(keys[keys.length - 1]).toBe('needs_you');
    expect(keys[keys.length - 2]).toBe('requirement_gates');
    const needsYou = data['needs_you'] as NeedsYouData;

    // 已拆解的父任务不入列；两条 pending 编组等待时长相同 ⇒ 按 id 字典序；待批准的 ageUnknown ⇒ 排最后。
    expect(needsYou.items.map((item) => item.id)).toEqual([
      'mission_confirm:child-blocked',
      'mission_confirm:plain',
      'task_approval:task-approval',
    ]);
    expect(needsYou.items[0]).toMatchObject({
      kind: 'mission_confirm',
      blockedKind: 'decision',
      missionId: 'child-blocked',
      since: 100,
      ageUnknown: false,
      action: { tool: 'stratix_mission_confirm', args: { mission_id: 'child-blocked' } },
    });
    expect(needsYou.items[0].detail).toContain('被依赖挡住：前置任务');
    expect(needsYou.items[1]).toMatchObject({
      since: 100,
      action: { tool: 'stratix_mission_confirm', args: { mission_id: 'plain' } },
    });
    expect(needsYou.items[1].detail).not.toContain('被依赖挡住');
    expect(needsYou.items[2]).toMatchObject({
      kind: 'task_approval',
      blockedKind: 'approval',
      taskId: 'task-approval',
      since: null,
      waitingMs: null,
      ageUnknown: true,
      action: { tool: 'task.approve', args: { task_id: 'task-approval' } },
    });
    // 标题 = 目标标题（从 prompt 推导）+ 任务号。
    expect(needsYou.items[2].title).toBe('实现需求门（task-approval）');
    expect(needsYou.counts).toEqual({
      task_approval: 1,
      mission_confirm: 2,
      requirement_gate: 0,
      eval_loop: 0,
      atlas_block: 0,
      task_question: 0,
    });
    expect(needsYou.oldestWaitingMs).toBe(needsYou.generatedAt - 100);
    // 没接端口的宿主：三路如实报 not_available（world_state 恒 available）。
    expect(needsYou.sources).toEqual({
      world_state: { status: 'available' },
      requirement_gates: { status: 'not_available', reason: expect.stringContaining('没有需求门账本') },
      eval_loops: { status: 'not_available', reason: expect.stringContaining('没有自循环读口') },
      atlas_segments: { status: 'not_available', reason: expect.stringContaining('Atlas 段没有列出端口') },
    });
    // 纯读投影：没发命令、世界态没动。
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  it('按实例隔离：别的副本的 pending 编组与待批准任务都不入列', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('mine', 'pending'),
        mission('theirs', 'pending', { instanceId: 'project-b' }),
      ],
      tasks: [
        task('task-mine', { status: 'awaiting_approval' }),
        task('task-theirs', { status: 'awaiting_approval', instanceId: 'project-b' }),
      ],
    });
    const { host } = harness(store);

    const needsYou = await needsYouOf(host, { instance_id: 'project-a' });

    expect(needsYou.items.map((item) => item.id)).toEqual(['mission_confirm:mine', 'task_approval:task-mine']);
    expect(needsYou.counts).toMatchObject({ mission_confirm: 1, task_approval: 1 });
  });

  it('拉取式任务的阻塞提问（SAC B04）：stage = needs_copilot 的在办任务进 needs_you 第六路 task_question；非阻塞提问不入列', async () => {
    const askedAt = 2_000;
    const store = createStore({
      activeInstanceId: 'project-a',
      tasks: [
        task('task-blocked', {
          characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
          source: 'pull',
          prompt: '实现登录页',
          pipeline: { stage: 'needs_copilot', attempts: 1, question: { text: '用哪个分支？', assumption: '先feat-login', askedAt } },
        }),
        // 非阻塞提问：worker 继续干（阶段还是 implementing）⇒ 只记事件，不进「需要你」。
        task('task-nonblocking', {
          characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
          source: 'pull',
          pipeline: { stage: 'implementing', attempts: 1, question: { text: '日志放哪？', askedAt } },
        }),
      ],
    });
    const { host } = harness(store);

    const needsYou = await needsYouOf(host, { instance_id: 'project-a' });

    expect(needsYou.items).toHaveLength(1);
    expect(needsYou.items[0]).toEqual({
      id: 'task_question:task-blocked',
      kind: 'task_question',
      blockedKind: 'question',
      taskId: 'task-blocked',
      title: '实现登录页（task-blocked）',
      since: askedAt,
      waitingMs: needsYou.generatedAt - askedAt,
      ageUnknown: false,
      action: { tool: 'stratix_task_status', args: { task_id: 'task-blocked' } },
      detail: 'worker 阻塞在提问上，等回答：用哪个分支？；worker 的假设：先feat-login',
    });
    expect(needsYou.counts).toEqual({
      task_approval: 0,
      mission_confirm: 0,
      requirement_gate: 0,
      eval_loop: 0,
      atlas_block: 0,
      task_question: 1,
    });
    // 指向的工具真实存在（悬空指路 = agent 扑空）。
    const names = new Set(buildToolRegistry(DEFAULT_MCP_TOOLS).listTools().map((tool) => tool.name));
    expect(names.has('stratix_task_status')).toBe(true);
  });

  it('接了需求门与自循环端口：按 since 排（门 → 副驾 → 人工），action 指向真实工具；别的副本的自循环、running 的不入列', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('gated', 'running', { title: '挂门的编组' }),
        mission('theirs', 'running', { instanceId: 'project-b', title: '别的副本的编组' }),
      ],
    });
    const { host } = harness(store);
    // 别的那道门没记副本（老账本）⇒ 取所属任务的副本（project-b）⇒ 不入列。
    const wired: McpHost = {
      ...host,
      requirementGates: gatesOf(gate(), gate({ missionId: 'theirs', instanceId: null })),
      evalLoops: evalLoopsOf(
        loop({
          loopId: 'loop-driver',
          taskId: 'task-driver',
          status: 'needs_driver',
          // updatedAt 故意晚于人工那条：since 必须取 driverAction.requestedAt（最近一次发出确认请求的时刻）。
          updatedAt: 990,
          driverAction: { requestedAt: 800, summary: '等副驾确认合并' },
        }),
        loop({
          loopId: 'loop-human',
          taskId: 'task-human',
          status: 'needs_human',
          updatedAt: 950,
          humanAction: { kind: 'intervention', reason: 'merge_confirmation', summary: '需要人工确认合并' },
        }),
        loop({ loopId: 'loop-theirs', instanceId: 'project-b', driverAction: { requestedAt: 10, summary: '别的副本的' } }),
        loop({ loopId: 'loop-running', status: 'running' }),
      ),
    };

    const data = await call<{ needs_you: NeedsYouData; requirement_gates: Record<string, unknown> }>(
      copilotStatusTool,
      wired,
      { instance_id: 'project-a' },
    );
    const needsYou = data.needs_you;

    // since 越小 = 等得越久 = 越靠前：门 500 → 副驾 800 → 人工 950。
    expect(needsYou.items.map((item) => item.id)).toEqual([
      'requirement_gate:gated:requirement-clarify',
      'eval_loop:loop-driver',
      'eval_loop:loop-human',
    ]);
    expect(needsYou.items.map((item) => item.since)).toEqual([500, 800, 950]);
    expect(needsYou.items[0]).toMatchObject({
      kind: 'requirement_gate',
      blockedKind: 'question',
      missionId: 'gated',
      title: '挂门的编组',
      action: { tool: 'stratix_mission_status', args: { mission_id: 'gated' } },
    });
    expect(needsYou.items[0].detail).toContain('要不要落库？');
    expect(needsYou.items[1]).toMatchObject({
      kind: 'eval_loop',
      blockedKind: 'decision',
      title: '评估-优化自循环（任务 task-driver）',
      ageUnknown: false,
      // 认领目标 = 请求的副本 id。
      action: { tool: 'stratix_driver_claim', args: { instance_id: 'project-a' } },
      detail: '自循环等活跃副驾确认（needs_driver）：等副驾确认合并',
    });
    expect(needsYou.items[2]).toMatchObject({
      kind: 'eval_loop',
      blockedKind: 'question',
      title: '评估-优化自循环（任务 task-human）',
      action: { tool: 'stratix_copilot_status', args: {} },
      detail: '自循环等人工处理（needs_human，merge_confirmation）：需要人工确认合并',
    });
    expect(needsYou.counts).toEqual({
      task_approval: 0,
      mission_confirm: 0,
      requirement_gate: 1,
      eval_loop: 2,
      atlas_block: 0,
      task_question: 0,
    });
    expect(needsYou.sources).toEqual({
      world_state: { status: 'available' },
      requirement_gates: { status: 'available' },
      eval_loops: { status: 'available' },
      atlas_segments: { status: 'not_available', reason: expect.any(String) },
    });
    // 同一次调用里 requirement_gates 段与 needs_you 的需求门一路是同一个过滤结果。
    expect(data.requirement_gates).toMatchObject({
      status: 'available',
      count: 1,
      omitted_terminal: 0,
      omitted_other_instance: 1,
      open: [{ mission_id: 'gated' }],
    });

    // needs_you 里出现的 stratix_* 工具名都必须在注册表里（悬空指路 = agent 扑空）。
    const names = new Set(buildToolRegistry(DEFAULT_MCP_TOOLS).listTools().map((tool) => tool.name));
    const referenced = new Set(
      needsYou.items.flatMap((item) => item.action.tool.match(/stratix_[a-z_]+/g) ?? []),
    );
    expect([...referenced].sort()).toEqual([
      'stratix_copilot_status',
      'stratix_driver_claim',
      'stratix_mission_status',
    ]);
    for (const name of referenced) expect(names.has(name)).toBe(true);
  });

  it('evalLoops.list() 抛错 ⇒ 这一路如实报 unavailable 并带原因（不吞成「没有在等的自循环」），工具调用照常成功', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [mission('mine', 'pending')],
    });
    const { host } = harness(store);
    const wired: McpHost = {
      ...host,
      evalLoops: {
        list: () => {
          throw new Error('自循环审计第 3 行不是合法 JSON');
        },
      },
    };

    // needsYouOf 里的 call 已断言 ok: true。
    const needsYou = await needsYouOf(wired, { instance_id: 'project-a' });

    expect(needsYou.sources.eval_loops).toEqual({
      status: 'unavailable',
      reason: '自循环审计第 3 行不是合法 JSON',
    });
    expect(needsYou.sources.requirement_gates).toMatchObject({ status: 'not_available' });
    // 这一路不进 items；世界态那一路照常。
    expect(needsYou.items.map((item) => item.id)).toEqual(['mission_confirm:mine']);
    expect(needsYou.counts.eval_loop).toBe(0);
  });

  it('老审计没记副本的 needs_driver 自循环（默认沙盒口径）⇒ 认领目标是请求的副本，不是 loop.instanceId', async () => {
    const store = createStore();
    const { host } = harness(store);
    const wired: McpHost = {
      ...host,
      evalLoops: evalLoopsOf(
        loop({
          loopId: 'loop-legacy',
          instanceId: null,
          driverAction: { requestedAt: 800, summary: '重启对账后等副驾确认' },
        }),
      ),
    };

    const needsYou = await needsYouOf(wired, { instance_id: DEFAULT_INSTANCE_ID });

    expect(needsYou.items).toHaveLength(1);
    expect(needsYou.items[0]).toMatchObject({
      id: 'eval_loop:loop-legacy',
      since: 800,
      action: { tool: 'stratix_driver_claim', args: { instance_id: DEFAULT_INSTANCE_ID } },
    });
  });

  it('25 条 pending 编组 ⇒ items 只取 8 条（编组待确认的类上限），counts 按全量', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: Array.from({ length: 25 }, (_, index) =>
        mission(`m${String(index).padStart(2, '0')}`, 'pending'),
      ),
    });
    const { host } = harness(store);

    const needsYou = await needsYouOf(host, { instance_id: 'project-a' });

    expect(needsYou.items).toHaveLength(8);
    expect(needsYou.counts.mission_confirm).toBe(25);
    expect(needsYou.oldestWaitingMs).toBe(needsYou.generatedAt - 100);
  });

  it('积压下批准仍可见：25 条 pending 编组 + 1 条待批准任务 ⇒ items 含那条 task_approval、mission_confirm 恰 8 条（task_1796780416387_8）', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: Array.from({ length: 25 }, (_, index) =>
        mission(`m${String(index).padStart(2, '0')}`, 'pending'),
      ),
      tasks: [task('task-approval', { status: 'awaiting_approval', prompt: '实现需求门' })],
    });
    const { host } = harness(store);

    const needsYou = await needsYouOf(host, { instance_id: 'project-a' });

    const ids = needsYou.items.map((item) => item.id);
    // 旧规则下这条任务排在 25 条编组之后、被前 20 条截掉；现在编组只占 8 个名额。
    expect(ids.filter((id) => id.startsWith('mission_confirm:'))).toHaveLength(8);
    expect(ids).toContain('task_approval:task-approval');
    expect(ids).toHaveLength(9);
    expect(needsYou.items[needsYou.items.length - 1]).toMatchObject({
      kind: 'task_approval',
      taskId: 'task-approval',
      ageUnknown: true,
    });
    expect(needsYou.counts).toEqual({
      task_approval: 1,
      mission_confirm: 25,
      requirement_gate: 0,
      eval_loop: 0,
      atlas_block: 0,
      task_question: 0,
    });
  });

  it('createCoreMcpHost：给了 evalLoops 才挂这个键（与 requirementGates 同款）；没给不挂 ⇒ needs_you 如实报 not_available', async () => {
    const store = createStore({ activeInstanceId: 'project-a' });
    const evalLoops = evalLoopsOf(loop());
    const bare = createCoreMcpHost({ store, dispatch: () => undefined });
    expect('evalLoops' in bare).toBe(false);
    expect('requirementGates' in bare).toBe(false);
    expect(await needsYouOf(bare, {})).toMatchObject({
      sources: {
        requirement_gates: { status: 'not_available' },
        eval_loops: { status: 'not_available' },
      },
    });

    const wired = createCoreMcpHost({
      store,
      dispatch: () => undefined,
      evalLoops,
      requirementGates: gatesOf(),
    });
    expect(wired.evalLoops).toBe(evalLoops);
    expect(await needsYouOf(wired, {})).toMatchObject({
      sources: {
        requirement_gates: { status: 'available' },
        eval_loops: { status: 'available' },
      },
    });
  });
});

describe('readNeedsYou：对外读口与 stratix_copilot_status 的 needs_you 段同一份拼装（task_1796779191256_3）', () => {
  it('同一 store、同一 now ⇒ readNeedsYou(host, …) 与工具回执里的 needs_you 逐字段相等，且只含请求副本的那条', async () => {
    const store = createStore({
      activeInstanceId: 'project-a',
      missions: [
        mission('mine', 'pending'),
        mission('theirs', 'pending', { instanceId: 'project-b' }),
      ],
    });
    const { host } = harness(store);
    const now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const data = await call<{ needs_you: Record<string, unknown> & { generatedAt: number } }>(
        copilotStatusTool,
        host,
        { instance_id: 'project-b' },
      );
      const section = readNeedsYou(host, 'project-b', now);

      // 同一份拼装：逐字段相等（含 generatedAt —— 两边都是钉住的 now）。
      expect(section).toEqual(data.needs_you);
      expect(section.generatedAt).toBe(now);
      expect(data.needs_you.generatedAt).toBe(now);
      // now 缺省取 Date.now()：钉住时钟下与显式传 now 同一份。
      expect(readNeedsYou(host, 'project-b')).toEqual(section);
      // 按请求的副本过滤：只含 project-b 那条，活跃副本（project-a）的不入列。
      expect(section.items.map((item) => item.id)).toEqual(['mission_confirm:theirs']);
      expect(section.counts.mission_confirm).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('readCopilotEvents（SAC D11 ③：副驾事件包的只读读口）', () => {
  const packetAt = (n: number): CopilotEventPacket =>
    buildEventPacket({ kind: 'unmatched', taskId: `t-${n}`, unmatchedReason: 'tier' }, 1000 + n);

  test('宿主没有存档读口 ⇒ not_available（如实报，不冒充「没有事件包」）', () => {
    const section = readCopilotEvents({});
    expect(section.source).toEqual({ status: 'not_available', reason: expect.any(String) });
    expect(section.returned).toBe(0);
    expect(section.packets).toEqual([]);
    expect(readCopilotEvents({ copilotEvents: null }).source.status).toBe('not_available');
  });

  test('有读口 ⇒ available：最近的事件包最新的在前，limit 传给存档并原样带出（缺省 50）', () => {
    let archive: readonly CopilotEventPacket[] = [];
    const host = {
      copilotEvents: {
        list: (options?: { readonly limit?: number }) => [...archive].slice(-(options?.limit ?? 50)).reverse(),
      },
    };
    archive = [packetAt(1), packetAt(2), packetAt(3)];
    const section = readCopilotEvents(host);
    expect(section.source).toEqual({ status: 'available' });
    expect(section.limit).toBe(50);
    expect(section.returned).toBe(3);
    expect(section.packets.map((packet) => packet.taskId)).toEqual(['t-3', 't-2', 't-1']);
    expect(readCopilotEvents(host, 7).packets.map((packet) => packet.taskId)).toEqual(['t-3', 't-2', 't-1']);
    expect(readCopilotEvents(host, 7).limit).toBe(7);
  });

  test('读口抛错 ⇒ unavailable（读失败不吞，不冒充「没有事件包」）', () => {
    const section = readCopilotEvents({
      copilotEvents: {
        list: () => {
          throw new Error('存档读不了');
        },
      },
    });
    expect(section.source).toEqual({ status: 'unavailable', reason: '存档读不了' });
    expect(section.packets).toEqual([]);
    expect(section.returned).toBe(0);
  });
});
