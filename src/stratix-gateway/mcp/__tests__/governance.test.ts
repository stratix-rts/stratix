// 副本口径的补记（@since task_1798717413810_4 · R3）：驾驶面读面**缺省副本改成沙盒**了
//   （界面切副本 / 退大厅不再改读数 —— 详见 tools/common.ts 的 readScopeInstanceId）。
//   本文件的夹具数据都在 'project-a' 这一本 ⇒ 涉及副本口径的用例**显式传 instance_id**，
//   别再依赖「缺省 = 界面当前所在副本」那条旧口径。
import fs from 'fs';
import os from 'os';
import path from 'path';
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
import {
  DELIVERY_DISCARDS_FILE_NAME,
  copilotStatusTool,
  missionReadyTool,
  readCopilotEvents,
  readNeedsYou,
  unmergedDeliveriesTool,
} from '../tools/governance';
import { DELIVERY_MERGES_AUDIT_FILE_NAME } from '../tools/orchestration';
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

    const data = await call<ReadyData>(missionReadyTool, host, { instance_id: 'project-a' });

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

    const full = await call<ReadyData>(missionReadyTool, host, { instance_id: 'project-a' });
    expect(full).toMatchObject({ in_progress: 2, wip_limit: 2, capacity_available: 0, returned: 0, items: [] });
    const raised = await call<ReadyData>(missionReadyTool, host, { instance_id: 'project-a', wip_limit: 3 });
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

    const data = await call<ReadyData>(missionReadyTool, host, { instance_id: 'project-a' });
    // 在制只数 confirmed / running（口径不变）—— 待复核不占 WIP 名额。
    expect(data.in_progress).toBe(1);
    // 待复核不在就绪队列里，但如实单列一段。
    expect(data.items.map((item) => item.id)).toEqual(['ready']);
    expect(data.awaiting_review.count).toBe(1);
    expect(data.awaiting_review.items.map((item) => item.id)).toEqual(['awaiting']);
    expect(data.awaiting_review.items[0]?.phase).toBe('awaiting_review');
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);

    const status = await call<StatusData>(copilotStatusTool, host, { instance_id: 'project-a' });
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

    const data = await call<ReadyData>(missionReadyTool, host, { instance_id: 'project-a' });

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

    const data = await call<StatusData>(copilotStatusTool, host, { instance_id: 'project-a' });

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
      Record<'world_state' | 'requirement_gates' | 'eval_loops' | 'atlas_segments' | 'task_results', SourceStatus>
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
      unmerged_delivery: 0,
    });
    expect(needsYou.oldestWaitingMs).toBe(needsYou.generatedAt - 100);
    // 没接端口的宿主：三路如实报 not_available（world_state 恒 available）。
    expect(needsYou.sources).toEqual({
      world_state: { status: 'available' },
      requirement_gates: { status: 'not_available', reason: expect.stringContaining('没有需求门账本') },
      eval_loops: { status: 'not_available', reason: expect.stringContaining('没有自循环读口') },
      atlas_segments: { status: 'not_available', reason: expect.stringContaining('Atlas 段没有列出端口') },
      task_results: { status: 'not_available', reason: expect.stringContaining('没有任务结果读口') },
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
      unmerged_delivery: 0,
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
          driverAction: { requestedAt: 800, summary: '等副驾确认合并', driverId: 'copilot-a' },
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
      // 确认工具的入参 = 任务 id + 这条自循环登记在案的副驾 id。
      action: { tool: 'stratix_eval_confirm', args: { task_id: 'task-driver', driver_id: 'copilot-a' } },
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
      unmerged_delivery: 0,
    });
    expect(needsYou.sources).toEqual({
      world_state: { status: 'available' },
      requirement_gates: { status: 'available' },
      eval_loops: { status: 'available' },
      atlas_segments: { status: 'not_available', reason: expect.any(String) },
      task_results: { status: 'not_available', reason: expect.stringContaining('没有任务结果读口') },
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
      'stratix_eval_confirm',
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
      action: { tool: 'stratix_eval_confirm', args: { task_id: 'task-x' } },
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
      unmerged_delivery: 0,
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
      const section = await readNeedsYou(host, 'project-b', now);

      // 同一份拼装：逐字段相等（含 generatedAt —— 两边都是钉住的 now）。
      expect(section).toEqual(data.needs_you);
      expect(section.generatedAt).toBe(now);
      expect(data.needs_you.generatedAt).toBe(now);
      // now 缺省取 Date.now()：钉住时钟下与显式传 now 同一份。
      expect(await readNeedsYou(host, 'project-b')).toEqual(section);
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

// ============================================================================
// 未并回交付（task_1797175679268_3）：needs_you 第七类 + stratix_unmerged_deliveries
// 判据：git merge-base --is-ancestor <head> <当前基线 origin/master>（对照服务侧当前基线；
// 信封里的交付时分叉点不参与判定 —— 旧口径拿它当基线恒判「未并回」，task_1797202141806_16 修掉）；
// 三态不猜：merged 不入列、unmerged 才入列、unknown（探针 null / 抛错 / 无资格）只报数。
// ============================================================================

describe('未并回交付（task_1797175679268_3）', () => {
  /** 探针替身：按记录直接给结论；不在记录里的提交对抛错（模拟 git 摸不到）。 */
  const probeOf = (verdicts: Record<string, boolean>): McpHost['deliveryLineage'] =>
    (head: string, base: string): boolean | null => {
      const key = `${head}→${base}`;
      if (key in verdicts) return verdicts[key];
      throw new Error(`git not available for ${key}`);
    };

  async function needsYouOfLocal(host: McpHost, args: Record<string, unknown>) {
    const data = await call<{ needs_you: {
      readonly items: NeedsYouItem[];
      readonly counts: Record<NeedsYouKind, number>;
      readonly sources: Record<string, { status: string; reason?: string }>;
    } }>(copilotStatusTool, host, args);
    return data.needs_you;
  }

  /** 完成信封：带工作区（分支 / 基线 / 末端提交）与完成时间。 */
  function delivered(id: string, patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
    return {
      ...resultEnvelope(task(id, { status: 'completed', endedAt: 1_700_000_000_000 })),
      workspace: {
        path: `/tmp/ws/${id}`,
        branch: `stratix/${id}`,
        baseCommit: `base-${id}`,
        headCommit: `head-${id}`,
        wipCommit: null,
      },
      timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
      goalTitle: `修门槛（${id}）`,
      ...patch,
    };
  }

  describe('needs_you 第七类 unmerged_delivery', () => {
    it('探针判成 unmerged ⇒ 入列（带任务号 / 分支 / 基线 / 完成时间，action 指向 stratix_unmerged_deliveries）；merged 不入列', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-merged', { taskId: 'task-merged' }),
        delivered('task-unmerged'),
      ]);
      // merged：head 是 base 的祖先；unmerged：不是。
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-merged→base-task-merged': true,
          'head-task-unmerged→base-task-unmerged': false,
        }),
      };

      const needsYou = await needsYouOfLocal(wired, { instance_id: 'project-a' });

      expect(needsYou.counts).toEqual({
        task_approval: 0,
        mission_confirm: 0,
        requirement_gate: 0,
        eval_loop: 0,
        atlas_block: 0,
        task_question: 0,
        unmerged_delivery: 1,
      });
      expect(needsYou.items).toHaveLength(1);
      expect(needsYou.items[0]).toMatchObject({
        id: 'unmerged_delivery:task-unmerged',
        kind: 'unmerged_delivery',
        title: '修门槛（task-unmerged）',
        branch: 'stratix/task-unmerged',
        baseCommit: 'base-task-unmerged',
        ageUnknown: false,
        blockedKind: 'decision',
        action: { tool: 'stratix_unmerged_deliveries', args: { task_id: 'task-unmerged' } },
      });
      // 判成 unmerged 才有源：task_results available（unknown=0）。
      expect(needsYou.sources.task_results).toEqual({ status: 'available' });
    });

    it('探针判不了（null / 抛错 / 信封没记提交）⇒ 不入列、counts 不虚报，sources.task_results 如实报 unavailable（带条数）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-null', { workspace: { path: '/tmp', branch: 'b', baseCommit: 'base', headCommit: null, wipCommit: null } }),
        // 探针会抛错的一对（替身按 key 查表，找不到就抛）。
        delivered('task-throw', { workspace: { path: '/tmp', branch: 'b', baseCommit: 'base-x', headCommit: 'head-x', wipCommit: null } }),
        // 没记提交 ⇒ 无资格，判不了。
        delivered('task-nocommit', { workspace: null }),
      ]);
      const wired: McpHost = { ...host, deliveryLineage: probeOf({}) };

      const needsYou = await needsYouOfLocal(wired, { instance_id: 'project-a' });

      expect(needsYou.items).toHaveLength(0);
      expect(needsYou.counts.unmerged_delivery).toBe(0);
      expect(needsYou.sources.task_results).toEqual({
        status: 'unavailable',
        reason: expect.stringContaining('有 3 条已完成交付的并回状态判不了'),
      });
    });

    it('宿主没接任务结果读口或探针 ⇒ 这一路如实 not_available，不冒充「没有未并回交付」', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store);

      const needsYou = await needsYouOfLocal(host, { instance_id: 'project-a' });

      expect(needsYou.items).toHaveLength(0);
      expect(needsYou.counts.unmerged_delivery).toBe(0);
      expect(needsYou.sources.task_results).toEqual({
        status: 'not_available',
        reason: expect.stringContaining('没有任务结果读口'),
      });
    });

    it('已废弃的交付（task_id 在 discard 账本里）⇒ 从第七类排除，counts 只数未废弃条目；排除优先于探针结论（@since mission_1797525504779_18）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-dead'), delivered('task-alive')]);
      const wired: McpHost = {
        ...host,
        // task-dead 的探针键故意不给（替身会抛错 ⇒ 若不排除会记 unknown）：钉住「先问账本再判血统」。
        deliveryLineage: probeOf({ 'head-task-alive→base-task-alive': false }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-needs-you-discard-'));
      try {
        fs.writeFileSync(
          path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME),
          JSON.stringify({
            version: 1,
            savedAt: 1_700_000_000_000,
            discards: {
              'task-dead': { task_id: 'task-dead', at: 1_700_000_000_000, by: 'xunji', reason: '结论作废' },
            },
          }, null, 2),
        );

        const needsYou = await needsYouOfLocal({ ...wired, dataDir }, { instance_id: 'project-a' });

        // 只剩未废弃条：counts 收窄（废掉的 1 条既不冒充 unmerged 也不冒充 unknown）。
        expect(needsYou.items).toHaveLength(1);
        expect(needsYou.items[0]).toMatchObject({ id: 'unmerged_delivery:task-alive' });
        expect(needsYou.counts.unmerged_delivery).toBe(1);
        expect(needsYou.sources.task_results).toEqual({ status: 'available' });
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('discard 账本损坏 ⇒ 排除判定降级：条目照旧按分支实况报（判不了 ≠ 判没了），sources.task_results available 但如实带降级原因', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-alive')]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({ 'head-task-alive→base-task-alive': false }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-needs-you-discard-'));
      try {
        fs.writeFileSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME), '{not-json');

        const needsYou = await needsYouOfLocal({ ...wired, dataDir }, { instance_id: 'project-a' });

        // 账本坏了照旧按分支实况报（这条确实未并回，不因降级冒充消失），降级原因如实带出。
        expect(needsYou.items).toHaveLength(1);
        expect(needsYou.counts.unmerged_delivery).toBe(1);
        expect(needsYou.sources.task_results).toEqual({
          status: 'available',
          reason: expect.stringContaining('降级'),
        });
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('别的副本的交付不进本实例的收件箱（inInstanceScope 过滤）；结果读口抛错 ⇒ unavailable（不吞错）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-other', { instanceId: 'project-b' }),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({ 'head-task-other→base-task-other': false }),
      };
      const scoped = await needsYouOfLocal(wired, { instance_id: 'project-a' });
      expect(scoped.items).toHaveLength(0);
      expect(scoped.sources.task_results).toEqual({ status: 'available' });

      const brokenHost: McpHost = {
        ...wired,
        taskResults: { ...wired.taskResults!, list: async () => { throw new Error('结果库不可用'); } },
      };
      const failing = await needsYouOfLocal(brokenHost, { instance_id: 'project-a' });
      expect(failing.items).toHaveLength(0);
      expect(failing.sources.task_results).toEqual({
        status: 'unavailable',
        reason: '结果库不可用',
      });
    });
  });

  describe('stratix_unmerged_deliveries', () => {
    interface UnmergedData {
      readonly instance_id: string;
      readonly items: ReadonlyArray<{
        readonly task_id: string;
        readonly title: string | null;
        readonly branch: string | null;
        readonly base_commit: string | null;
        readonly head_commit: string | null;
        readonly completed_at: number | null;
        readonly verdict: 'unmerged' | 'superseded' | 'adopted';
        readonly age_unknown: boolean;
        readonly discarded: boolean;
        /** 跨链收编的辅助判定（@since task_1797970009553_8）。 */
        readonly adoption: {
          readonly verdict: string;
          readonly signals: ReadonlyArray<{ readonly kind: string; readonly detail: string }>;
        };
      }>;
      readonly returned: number;
      readonly unmerged_count: number;
      readonly discarded_excluded_count: number;
      /** 合并台账排除条数（@since mission_1797805713196_13）：恒有键 —— 台账降级 / 没记录时恒 0。 */
      readonly merged_excluded_count: number;
      /** 合并台账状态（@since mission_1797805713196_13）：ok / missing / degraded / unavailable。 */
      readonly merge_ledger_state: 'ok' | 'missing' | 'degraded' | 'unavailable';
      /** 同 mission 链接替掉的条数（@since task_1797970009553_8）：恒有键。 */
      readonly superseded_count: number;
      /** 收编强证据判成 adopted 的条数（@since task_1797970009553_8）：恒有键。 */
      readonly adopted_excluded_count: number;
      /** 本轮实际做了收编探针的条数（@since task_1797970009553_8）。 */
      readonly adoption_checked_count: number;
      /** 本轮没探到的条数（@since task_1797970009553_8）。 */
      readonly adoption_unchecked_count: number;
      /** 归属台账状态（@since task_1797970009553_8）。 */
      readonly mission_binding_ledger_state: string;
      readonly unknown_count: number;
      readonly scanned_count: number;
      readonly discard_ledger_state: string;
      readonly next_cursor?: string;
      /** 处置过滤排除条数（@since task_1797566363937_40）：只在调用方点名排除时才有这个键。 */
      readonly excluded_count?: number;
    }

    it('只列判成 unmerged 的（带任务号 / 分支 / 基线 / 完成时间）；merged / unknown 不列，unknown_count 如实报数', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-a'),
        delivered('task-b'),
        delivered('task-c', { workspace: null }),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-a→base-task-a': false,
          'head-task-b→base-task-b': true,
        }),
      };

      const data = await call<UnmergedData>(unmergedDeliveriesTool, wired, { instance_id: 'project-a' });

      expect(data.items.map((item) => item.task_id)).toEqual(['task-a']);
      expect(data.items[0]).toEqual({
        task_id: 'task-a',
        title: '修门槛（task-a）',
        branch: 'stratix/task-a',
        base_commit: 'base-task-a',
        head_commit: 'head-task-a',
        completed_at: 1_700_000_000_000,
        verdict: 'unmerged',
        age_unknown: false,
        // 清单里只剩未废弃条（@since mission_1797525504779_18）：未废弃条恒 false（回执形状逐字兼容）。
        discarded: false,
        // 收编辅助判定（@since task_1797970009553_8）：本宿主没有 git 探针 / 归属台账 ⇒ 判不了（unknown，不猜）。
        adoption: { verdict: 'unknown', signals: [] },
      });
      expect(data.returned).toBe(1);
      expect(data.unmerged_count).toBe(1);
      expect(data.discarded_excluded_count).toBe(0);
      expect(data.merged_excluded_count).toBe(0);
      expect(data.merge_ledger_state).toBe('unavailable');
      expect(data.unknown_count).toBe(1);
      expect(data.scanned_count).toBe(3);
      expect(data.next_cursor).toBeUndefined();
    });

    it('已废弃的交付不列（第一类排除事实，无论 reason，排除优先于探针结论）：discarded_excluded_count 如实报数', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-dead'), delivered('task-alive')]);
      const wired: McpHost = {
        ...host,
        // task-dead 的探针键故意不给（替身会抛错 ⇒ unknown）：先问账本，废掉的条根本不走到探针。
        deliveryLineage: probeOf({ 'head-task-alive→base-task-alive': false }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-discard-'));
      try {
        fs.writeFileSync(
          path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME),
          JSON.stringify({
            version: 1,
            savedAt: 1_700_000_000_000,
            discards: {
              'task-dead': { task_id: 'task-dead', at: 1_700_000_000_000, by: 'xunji', reason: '结论作废' },
              // 账本里有、但本轮窗口里没有的条：不算进排除数（排除数只数「本轮真正排除」的）。
              'task-gone': { task_id: 'task-gone', at: 1_700_000_000_000, by: 'xunji', reason: '早就废了' },
            },
          }, null, 2),
        );

        const data = await call<UnmergedData>(unmergedDeliveriesTool, { ...wired, dataDir }, { instance_id: 'project-a' });

        expect(data.items.map((item) => item.task_id)).toEqual(['task-alive']);
        expect(data.items[0]?.discarded).toBe(false);
        expect(data.discarded_excluded_count).toBe(1);
        expect(data.unmerged_count).toBe(1);
        expect(data.unknown_count).toBe(0);
        expect(data.scanned_count).toBe(2);
        expect(data.discard_ledger_state).toBe('ok');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('接了 dataDir 但还没有账本文件 ⇒ 照常按分支实况报（没废弃过 = 不排除谁），账本状态如实报 missing', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a')]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({ 'head-task-a→base-task-a': false }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-discard-'));
      try {
        const data = await call<UnmergedData>(unmergedDeliveriesTool, { ...wired, dataDir }, { instance_id: 'project-a' });

        expect(data.items.map((item) => item.task_id)).toEqual(['task-a']);
        expect(data.discarded_excluded_count).toBe(0);
        expect(data.unmerged_count).toBe(1);
        expect(data.discard_ledger_state).toBe('missing');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('合并台账（第二类排除事实）：台账记了已并回且台账提交在基线血统上 ⇒ 不列，merged_excluded_count 如实报数', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      // task-cherry 的信封 head 不在基线血统（探针首轮判「未并回」）—— 但 stratix_delivery_merge
      //   把它 cherry-pick 并回了：台账 mergeCommit 自己在基线血统上 ⇒ 这份交付真落了基线。
      const { host } = harness(store, [
        delivered('task-cherry'),
        delivered('task-hot'),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          // 首轮血统判定：两份交付的信封 head 都不在基线血统上（未并回）。
          'head-task-cherry→base-task-cherry': false,
          'head-task-hot→base-task-hot': false,
          // 二次探针（只问台账 mergeCommit）：task-cherry 的并回提交在当前基线血统上。
          'merge-task-cherry→base-task-cherry': true,
        }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-merge-'));
      try {
        // 真实台账行形（写侧 appendAuditLine）：只认 outcome=merged/already_merged 的账；
        //   failed 行混在里面 = 本轮没并成，不是排除事实（读口跳过不认）。
        fs.writeFileSync(
          path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME),
          [
            JSON.stringify({
              kind: 'delivery_merge',
              at: 1_700_000_000_000,
              actor: 'xunji',
              taskId: 'task-cherry',
              branch: 'stratix/task-cherry',
              baseCommit: 'base-task-cherry',
              mergeCommit: 'merge-task-cherry',
              outcome: 'merged',
            }),
            JSON.stringify({
              kind: 'delivery_merge',
              at: 1_700_000_000_000,
              actor: 'xunji',
              taskId: 'task-hot',
              branch: 'stratix/task-hot',
              baseCommit: 'base-task-hot',
              mergeCommit: null,
              outcome: 'failed',
            }),
          ].join('\n') + '\n',
        );

        const data = await call<UnmergedData>(unmergedDeliveriesTool, { ...wired, dataDir }, { instance_id: 'project-a' });

        expect(data.items.map((item) => item.task_id)).toEqual(['task-hot']);
        expect(data.merged_excluded_count).toBe(1);
        expect(data.unmerged_count).toBe(1);
        expect(data.unknown_count).toBe(0);
        expect(data.scanned_count).toBe(2);
        expect(data.merge_ledger_state).toBe('ok');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('台账没记录的交付照列（有记录才认 —— 台账是滚动的，掉了行的旧交付不假装记得）；状态如实报 missing', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a')]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({ 'head-task-a→base-task-a': false }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-merge-'));
      try {
        // 台账里只有别的任务的账：task-a 没记录 ⇒ 照列（信封 head 不在血统 = 未并回照报）。
        fs.writeFileSync(
          path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME),
          JSON.stringify({
            kind: 'delivery_merge',
            at: 1_700_000_000_000,
            actor: 'xunji',
            taskId: 'task-other',
            branch: 'stratix/task-other',
            baseCommit: 'base-task-other',
            mergeCommit: 'merge-task-other',
            outcome: 'merged',
          }) + '\n',
        );

        const data = await call<UnmergedData>(unmergedDeliveriesTool, { ...wired, dataDir }, { instance_id: 'project-a' });

        expect(data.items.map((item) => item.task_id)).toEqual(['task-a']);
        expect(data.merged_excluded_count).toBe(0);
        expect(data.unmerged_count).toBe(1);
        expect(data.merge_ledger_state).toBe('ok');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('台账有记录但台账提交判不了 / 不在基线血统上 ⇒ 照列不假绿（只有二次探针 true 才排除）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-a'),
        delivered('task-b'),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-a→base-task-a': false,
          'head-task-b→base-task-b': false,
          // 二次探针：task-a 的台账提交不在当前基线血统上（基线又走了 / 记错了）⇒ 不排除。
          'merge-task-a→base-task-a': false,
          // task-b 的台账提交键故意不给（替身抛错 = 判不了）⇒ 不排除（也不计 unknown）。
        }),
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-merge-'));
      try {
        fs.writeFileSync(
          path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME),
          [
            JSON.stringify({
              kind: 'delivery_merge',
              at: 1_700_000_000_000,
              actor: 'xunji',
              taskId: 'task-a',
              branch: 'stratix/task-a',
              baseCommit: 'base-task-a',
              mergeCommit: 'merge-task-a',
              outcome: 'merged',
            }),
            JSON.stringify({
              kind: 'delivery_merge',
              at: 1_700_000_000_000,
              actor: 'xunji',
              taskId: 'task-b',
              branch: 'stratix/task-b',
              baseCommit: 'base-task-b',
              mergeCommit: 'merge-task-b',
              outcome: 'already_merged',
            }),
          ].join('\n') + '\n',
        );

        const data = await call<UnmergedData>(unmergedDeliveriesTool, { ...wired, dataDir }, { instance_id: 'project-a' });

        expect(data.items.map((item) => item.task_id)).toEqual(['task-a', 'task-b']);
        expect(data.merged_excluded_count).toBe(0);
        expect(data.unmerged_count).toBe(2);
        expect(data.unknown_count).toBe(0);
        expect(data.merge_ledger_state).toBe('ok');
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('分页：limit 截页 + next_cursor 续读不重不漏；游标按 (completed_at, task_id) 定位', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-old', { timing: { queuedAt: 0, startedAt: 0, completedAt: 1_000, durationMs: 0 } }),
        delivered('task-mid', { timing: { queuedAt: 0, startedAt: 0, completedAt: 2_000, durationMs: 0 } }),
        delivered('task-new', { timing: { queuedAt: 0, startedAt: 0, completedAt: 3_000, durationMs: 0 } }),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-old→base-task-old': false,
          'head-task-mid→base-task-mid': false,
          'head-task-new→base-task-new': false,
        }),
      };

      const page1 = await call<UnmergedData>(unmergedDeliveriesTool, wired, { instance_id: 'project-a', limit: 2 });
      expect(page1.items.map((item) => item.task_id)).toEqual(['task-old', 'task-mid']);
      expect(page1.unmerged_count).toBe(3);
      expect(page1.next_cursor).toBeDefined();

      const page2 = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        limit: 2,
        cursor: page1.next_cursor,
      });
      expect(page2.items.map((item) => item.task_id)).toEqual(['task-new']);
      expect(page2.next_cursor).toBeUndefined();
    });

    it('时间窗 completed_after / completed_before 按完成时间过滤；没记完成时间的条目 age_unknown=true 且时间窗过滤时排除', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-early', { timing: { queuedAt: 0, startedAt: 0, completedAt: 1_000, durationMs: 0 } }),
        delivered('task-late', { timing: { queuedAt: 0, startedAt: 0, completedAt: 9_000, durationMs: 0 } }),
        delivered('task-unknown-age', { timing: undefined, endedAt: null }),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-early→base-task-early': false,
          'head-task-late→base-task-late': false,
          'head-task-unknown-age→base-task-unknown-age': false,
        }),
      };

      const windowed = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        completed_after: 500,
        completed_before: 5_000,
      });
      expect(windowed.items.map((item) => item.task_id)).toEqual(['task-early']);

      const noWindow = await call<UnmergedData>(unmergedDeliveriesTool, wired, { instance_id: 'project-a' });
      const aged = noWindow.items.find((item) => item.task_id === 'task-unknown-age');
      expect(aged?.age_unknown).toBe(true);
      expect(aged?.completed_at).toBeNull();
    });

    it('completed_after > completed_before ⇒ invalid_arguments；坏游标 ⇒ invalid_arguments（带 hint）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a')]);
      const wired: McpHost = { ...host, deliveryLineage: probeOf({ 'head-task-a→base-task-a': false }) };

      await expect(
        call(unmergedDeliveriesTool, wired, { instance_id: 'project-a', completed_after: 10, completed_before: 5 }),
      ).rejects.toMatchObject({ code: 'invalid_arguments' });

      await expect(
        call(unmergedDeliveriesTool, wired, { instance_id: 'project-a', cursor: 'not-a-cursor' }),
      ).rejects.toMatchObject({ code: 'invalid_arguments', hint: expect.stringContaining('next_cursor') });
    });

    it('宿主未接读口或探针 ⇒ internal_error（不冒充空清单）；探针判不了的条数随窗口如实带出', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a')]);

      await expect(call(unmergedDeliveriesTool, host, { instance_id: 'project-a' }))
        .rejects.toBeInstanceOf(McpToolError);

      const noProbe: McpHost = { ...host, deliveryLineage: undefined };
      await expect(call(unmergedDeliveriesTool, noProbe, { instance_id: 'project-a' }))
        .rejects.toBeInstanceOf(McpToolError);
    });

    it('工具已按域聚拢注册在清单里（位次紧跟 stratix_task_wait，readOnly=true）', () => {
      const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
      const names = registry.listTools().map((tool) => tool.name);
      expect(names.indexOf('stratix_unmerged_deliveries')).toBe(names.indexOf('stratix_task_wait') + 1);
      const spec = registry.getTool('stratix_unmerged_deliveries');
      expect(spec).toBeDefined();
      expect(spec!.readOnly).toBe(true);
      expect(spec!.errors).toEqual(['invalid_arguments', 'internal_error']);
    });

    // 处置过滤（@since task_1797566363937_40）：调用方已经处置过的条目不该每轮重新 triage。
    it('excluded_task_ids 传入 ⇒ 被点名的条目不进清单，excluded_count 如实报数；其余条目与扫描计数照旧', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-a'),
        delivered('task-b'),
        delivered('task-c'),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-a→base-task-a': false,
          'head-task-b→base-task-b': false,
          'head-task-c→base-task-c': false,
        }),
      };

      const data = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        excluded_task_ids: ['task-a', 'task-b'],
      });

      expect(data.items.map((item) => item.task_id)).toEqual(['task-c']);
      expect(data.returned).toBe(1);
      // 计数口径：unmerged_count 数的是「留在清单里的条目」，被排除的条数单列。
      expect(data.unmerged_count).toBe(1);
      expect(data.excluded_count).toBe(2);
      // 扫描口径照旧（排除的是清单条目，不是扫描窗口）。
      expect(data.scanned_count).toBe(3);
      expect(data.unknown_count).toBe(0);
      expect(data.discarded_excluded_count).toBe(0);
    });

    it('不带 excluded_task_ids ⇒ 回执逐字节维持现状（连 excluded_count 键都没有）；空数组 = 不带键（同义）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a'), delivered('task-b')]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-a→base-task-a': false,
          'head-task-b→base-task-b': false,
        }),
      };

      const withoutKey = await call<UnmergedData>(unmergedDeliveriesTool, wired, { instance_id: 'project-a' });
      const withEmptyArray = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        excluded_task_ids: [],
      });

      // 现状回执的键集（逐字）：多了 excluded_count 就算行为变了。
      //   merged_excluded_count / merge_ledger_state（@since mission_1797805713196_13）是恒有键
      //   （第二类排除事实的对账口径），不属「行为变了」—— 行为变化只盯 excluded_count。
      //   superseded_count / adopted_excluded_count / adoption_checked_count / adoption_unchecked_count /
      //   mission_binding_ledger_state（@since task_1797970009553_8）同样是**恒有键**（收敛与收编辅助判定的
      //   对账口径）：它们只报账，不改「处置过滤」那条不变式。
      expect(Object.keys(withoutKey).sort()).toEqual([
        'adopted_excluded_count',
        'adoption_checked_count',
        'adoption_unchecked_count',
        'discard_ledger_state',
        'discarded_excluded_count',
        'instance_id',
        'items',
        'merge_ledger_state',
        'merged_excluded_count',
        'mission_binding_ledger_state',
        'returned',
        'scanned_count',
        'superseded_count',
        'unknown_count',
        'unmerged_count',
      ]);
      expect('excluded_count' in withoutKey).toBe(false);
      expect(Object.keys(withEmptyArray).sort()).toEqual(Object.keys(withoutKey).sort());
      expect(withEmptyArray).toEqual(withoutKey);
      expect(withoutKey.items.map((item) => item.task_id)).toEqual(['task-a', 'task-b']);
      expect(withoutKey.unmerged_count).toBe(2);
      expect(withoutKey.merged_excluded_count).toBe(0);
    });

    it('处置过滤在分页之前：被排除的条目不占页位，游标在过滤后的清单上定位（不重不漏）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [
        delivered('task-old', { timing: { queuedAt: 0, startedAt: 0, completedAt: 1_000, durationMs: 0 } }),
        delivered('task-mid', { timing: { queuedAt: 0, startedAt: 0, completedAt: 2_000, durationMs: 0 } }),
        delivered('task-new', { timing: { queuedAt: 0, startedAt: 0, completedAt: 3_000, durationMs: 0 } }),
      ]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-old→base-task-old': false,
          'head-task-mid→base-task-mid': false,
          'head-task-new→base-task-new': false,
        }),
      };

      const page1 = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        limit: 1,
        excluded_task_ids: ['task-old'],
      });
      expect(page1.items.map((item) => item.task_id)).toEqual(['task-mid']);
      expect(page1.unmerged_count).toBe(2);
      expect(page1.excluded_count).toBe(1);
      expect(page1.next_cursor).toBeDefined();

      const page2 = await call<UnmergedData>(unmergedDeliveriesTool, wired, {
        instance_id: 'project-a',
        limit: 1,
        excluded_task_ids: ['task-old'],
        cursor: page1.next_cursor,
      });
      expect(page2.items.map((item) => item.task_id)).toEqual(['task-new']);
      expect(page2.next_cursor).toBeUndefined();
    });

    it('excluded_task_ids 形状不对 ⇒ invalid_arguments（不静默忽略；空串条目也拒）', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a')]);
      const wired: McpHost = { ...host, deliveryLineage: probeOf({ 'head-task-a→base-task-a': false }) };

      await expect(
        call(unmergedDeliveriesTool, wired, { instance_id: 'project-a', excluded_task_ids: 'task-a' }),
      ).rejects.toMatchObject({ code: 'invalid_arguments' });
      await expect(
        call(unmergedDeliveriesTool, wired, { instance_id: 'project-a', excluded_task_ids: ['task-a', ''] }),
      ).rejects.toMatchObject({ code: 'invalid_arguments' });
    });

    it('schema 面：excluded_task_ids 是字符串数组；经注册表（协议方言层 + 拼写归一层）驼峰与下划线两种拼写都进得来', async () => {
      const store = createStore({ activeInstanceId: 'project-a' });
      const { host } = harness(store, [delivered('task-a'), delivered('task-b')]);
      const wired: McpHost = {
        ...host,
        deliveryLineage: probeOf({
          'head-task-a→base-task-a': false,
          'head-task-b→base-task-b': false,
        }),
      };
      expect(unmergedDeliveriesTool.inputSchema.properties?.excluded_task_ids).toEqual({
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: expect.any(String),
      });
      expect(unmergedDeliveriesTool.inputSchema.additionalProperties).toBe(false);

      const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
      const spec = registry.getTool('stratix_unmerged_deliveries');
      expect(spec).toBeDefined();
      // 协议面广播的是驼峰键（excludedTaskIds）；驼峰键进得来。
      const camel = await spec!.handler({ instanceId: 'project-a', excludedTaskIds: ['task-a'] }, wired);
      const camelData = (camel.structuredContent as { ok: boolean; data: UnmergedData }).data;
      expect(camelData.items.map((item) => item.task_id)).toEqual(['task-b']);
      expect(camelData.excluded_count).toBe(1);
      // 下划线拼写同样进得来（拼写归一层：excluded_task_ids 归一成 excludedTaskIds 后进实现）。
      const snake = await spec!.handler({ instanceId: 'project-a', excluded_task_ids: ['task-a'] }, wired);
      const snakeData = (snake.structuredContent as { ok: boolean; data: UnmergedData }).data;
      expect(snakeData.items.map((item) => item.task_id)).toEqual(['task-b']);
      expect(snakeData.excluded_count).toBe(1);
      // 真未知字段照旧被门拒（归一不是放宽 schema：表外的键原样透传）。
      await expect(spec!.handler({ instanceId: 'project-a', excludedTaskId: ['task-a'] }, wired))
        .rejects.toMatchObject({ code: 'invalid_arguments' });
    });
  });
});
