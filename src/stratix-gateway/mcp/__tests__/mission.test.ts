/**
 * 文件职责：`stratix_mission_create` / `stratix_mission_status` / `stratix_mission_checkpoint`
 *   的单测 —— auto_confirm 合并语义、静默剔除单位、相位查询（单条 / 列表）、
 *   brief / depends_on 透传与依赖守门、检查点记账（含终态拒绝）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建任务必须真的过一遍 core 状态机（否则测的是"回执长得对"，
 *      不是"编组任务真的建出来并开工了"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import type { TaskResultService } from '../../../app/services/task-result';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import {
  DEFAULT_INSTANCE_ID,
  MAX_MISSIONS,
  type HudCommand,
  type MissionView,
  type WorldState,
} from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError, type McpFailureEnvelope } from '../envelope';
import { createDefaultMcpServer } from '../server';
import {
  missionCancelTool,
  missionCheckpointTool,
  missionCompleteTool,
  missionConfirmTool,
  missionCreateTool,
  missionDecomposeTool,
  missionStatusTool,
} from '../tools/mission';
import { worldSnapshotTool } from '../tools/world';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult, ToolSpec } from '../types';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
      {
        id: 'ch_codex',
        name: 'Codex',
        persona: '你是 Codex',
        level: 5,
        experience: 40,
        agentKind: 'codex',
      },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/kimi' },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
      {
        id: 'unit_codex',
        name: 'Codex',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_codex',
        online: true,
      },
    ],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

interface CreateData {
  mission_id: string;
  title: string;
  phase: string;
  priority: string;
  auto_confirm_applied: boolean;
  units: Array<{ id: string; name: string | null }>;
  dropped_units: number;
  created_at: number;
  brief_fields?: string[];
  depends_on?: string[];
  blocked_by_dependencies?: string[];
  next: { tool: string; args: Record<string, unknown>; hint: string };
  poll: { tool: string; args: Record<string, unknown> };
}

interface CheckpointData {
  mission_id: string;
  title: string;
  phase: string;
  note: string;
  at: number;
  checkpoint_count: number;
  checkpoint_limit: number;
  next: { tool: string; args: Record<string, unknown>; hint: string };
  poll: { tool: string; args: Record<string, unknown> };
}

interface StatusData {
  mission?: {
    id: string;
    title: string;
    phase: string;
    priority: string;
    unit_count: number;
    created_at: number;
    depends_on: string[];
    units: Array<{ id: string; name: string | null }>;
    parent_id?: string;
    instance_id?: string | null;
    brief?: {
      requirements?: string;
      acceptance?: string;
      deliverables?: string;
      constraints?: string;
    };
    decomposition?: {
      at: number;
      children: Array<{ key: string; mission_id: string }>;
    };
    children?: Array<
      | {
          key: string;
          id: string;
          title: string;
          phase: string;
          depends_on: string[];
          instance_id: string | null;
          superseded_by?: string;
        }
      | { key: string; id: string; missing: true }
    >;
    checkpoints?: Array<{ at: number; note: string }>;
    checkpoint_count?: number;
    checkpoint_limit?: number;
    aggregation?: {
      allowed: boolean;
      reason: string;
      incomplete_child_ids: string[];
      cancelled_child_ids: string[];
    };
  };
  tasks?: Array<{ id: string; character: { id: string; name: string | null }; status: string }>;
  task_totals?: { total: number; completed: number; running: number; failed: number };
  missions?: {
    returned: number;
    total: number;
    truncated: boolean;
    items: Array<{
      id: string;
      title: string;
      phase: string;
      priority: string;
      unit_count: number;
      depends_on: string[];
      parent_id?: string;
      child_count?: number;
    }>;
  };
}

interface DecomposeData {
  parent_id: string;
  parent_phase: string;
  children: Array<{
    key: string;
    mission_id: string;
    title: string;
    phase: string;
    depends_on: string[];
    unit_ids: string[];
    instance_id: string | null;
  }>;
  decomposition: { at: number; children: Array<{ key: string; mission_id: string }> };
  dependency_edges: Array<{ from: string; to: string }>;
  dropped_units: number;
  poll: { tool: string; args: Record<string, unknown> };
}

async function callCreate(
  host: McpHost,
  args: Record<string, unknown>
): Promise<CreateData> {
  const result = await missionCreateTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: CreateData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callStatus(
  host: McpHost,
  args: Record<string, unknown>
): Promise<StatusData> {
  const result = await missionStatusTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callCheckpoint(
  host: McpHost,
  args: Record<string, unknown>
): Promise<CheckpointData> {
  const result = await missionCheckpointTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: CheckpointData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('stratix_mission_create / stratix_mission_status', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('auto_confirm=true：一次调用完成建任务→指派→接单开工，直接落到 running', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '重构路由层',
      units: ['unit_kimi', 'unit_codex'],
    });

    expect(data.mission_id).toMatch(/^mission_/);
    expect(data.phase).toBe('running');
    expect(data.auto_confirm_applied).toBe(true);
    expect(data.dropped_units).toBe(0);
    expect(data.units).toEqual([
      { id: 'unit_kimi', name: 'Kimi' },
      { id: 'unit_codex', name: 'Codex' },
    ]);
    expect(data.next.tool).toBe('stratix_task_assign');
    expect(data.next.args).toEqual({ mission_id: data.mission_id });
    expect(data.poll).toEqual({
      tool: 'stratix_mission_status',
      args: { mission_id: data.mission_id },
    });

    // 真的建出来并开工了：编组任务落在 core 的世界态里（不是回执自说自话）。
    const mission = store.getState().missions.find((item) => item.id === data.mission_id);
    expect(mission).toMatchObject({ phase: 'running', title: '重构路由层' });
    expect(mission?.unitIds).toEqual(['unit_kimi', 'unit_codex']);
  });

  it('priority 创建后可在单条、列表与 world snapshot 读回；缺省为 P2', async () => {
    const host = makeHost();
    const urgent = await callCreate(host, {
      title: '紧急任务', units: ['unit_kimi'], auto_confirm: false, priority: 'P0',
    });
    const normal = await callCreate(host, {
      title: '普通任务', units: ['unit_codex'], auto_confirm: false,
    });

    expect(urgent.priority).toBe('P0');
    expect(normal.priority).toBe('P2');
    expect((await callStatus(host, { mission_id: urgent.mission_id })).mission?.priority).toBe('P0');
    const list = await callStatus(host, {});
    expect(list.missions?.items.find((mission) => mission.id === urgent.mission_id)?.priority).toBe('P0');
    expect(list.missions?.items.find((mission) => mission.id === normal.mission_id)?.priority).toBe('P2');

    const snapshot = await worldSnapshotTool.handler({ filters: { domains: ['missions'] } }, host);
    const data = (snapshot.structuredContent as {
      data: { missions: { items: Array<{ id: string; priority: string }> } };
    }).data;
    expect(data.missions.items.find((mission) => mission.id === urgent.mission_id)?.priority).toBe('P0');
  });

  it('priority 非法取值 → invalid_arguments，且不建任务', async () => {
    const host = makeHost();
    await expect(callCreate(host, {
      title: '错误优先级', units: ['unit_kimi'], priority: 'high',
    })).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(store.getState().missions).toEqual([]);
  });

  it('auto_confirm=false：任务停在 pending 待确认（不自己开工）', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '待确认的编组',
      units: ['unit_kimi'],
      auto_confirm: false,
    });

    expect(data.phase).toBe('pending');
    expect(data.auto_confirm_applied).toBe(false);
    const mission = store.getState().missions.find((item) => item.id === data.mission_id);
    expect(mission?.phase).toBe('pending');
  });

  it('单位 id 不存在时静默剔除并在 dropped_units 里报数（不报错、不猜）', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '带一个幽灵单位',
      units: ['unit_kimi', 'unit_ghost'],
    });

    expect(data.dropped_units).toBe(1);
    expect(data.units).toEqual([{ id: 'unit_kimi', name: 'Kimi' }]);
    expect(data.phase).toBe('running');
  });

  it('有效名单为空且 auto_confirm=true → illegal_transition（草稿任务不会自己开工）', async () => {
    const host = makeHost();
    try {
      await callCreate(host, { title: '全是不存在的单位', units: ['unit_ghost'] });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('illegal_transition');
      expect((error as McpToolError).retryable).toBe(false);
    }
  });

  // @since v3.7（task_126）失败路径**零副作用**：失败不留孤儿 draft（评估报告 N2）。
  it('创建失败不留孤儿：有效名单为空 + auto_confirm=true → 名册里一条都不多', async () => {
    const host = makeHost();
    const before = store.getState().missions.length;

    for (let i = 0; i < 3; i += 1) {
      await expect(
        callCreate(host, { title: `幽灵编组 ${i}`, units: ['unit_ghost'] })
      ).rejects.toBeInstanceOf(McpToolError);
      // 每次失败后名册计数恒定 —— 失败不建档（先验后建），不留下没人认领的 draft。
      expect(store.getState().missions.length).toBe(before);
    }
    expect(store.getState().missions).toEqual([]);
  });

  it('创建失败不留孤儿：units 为空 + auto_confirm=true → 同样零副作用', async () => {
    const host = makeHost();

    await expect(callCreate(host, { title: '没指派任何人' })).rejects.toBeInstanceOf(McpToolError);
    expect(store.getState().missions).toEqual([]);
  });

  it('失败响应说明"为什么没建成"（不留孤儿的前提下也要说清原因）', async () => {
    const host = makeHost();

    try {
      await callCreate(host, { title: '全是不存在的单位', units: ['unit_ghost'] });
      throw new Error('应当抛错');
    } catch (error) {
      const toolError = error as McpToolError;
      expect(toolError.code).toBe('illegal_transition');
      // 说清了两件事：为什么没建成 + 名册里没有留下东西。
      expect(toolError.message).toContain('没能建成');
      expect(toolError.message).toContain('没有建出任何编组任务');
      expect(toolError.hint).toContain('stratix_registry');
    }
  });

  it('正常路径不回退：auto_confirm=false + 空名单 → 照常建出 draft（可撤）', async () => {
    const host = makeHost();
    const data = await callCreate(host, { title: '先立一条草稿', auto_confirm: false });

    expect(data.phase).toBe('draft');
    expect(data.mission_id).toMatch(/^mission_/);
    expect(store.getState().missions.map((mission) => mission.id)).toEqual([data.mission_id]);
  });

  it('title 为空 / 超长 → invalid_arguments', async () => {
    const host = makeHost();
    await expect(callCreate(host, { title: '   ' })).rejects.toBeInstanceOf(McpToolError);
    await expect(callCreate(host, { title: 'x'.repeat(201) })).rejects.toBeInstanceOf(McpToolError);

    try {
      await callCreate(host, { title: 'x'.repeat(201) });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('invalid_arguments');
    }
  });

  it('编组任务数已满 → mission_capacity_exceeded（可重试）', async () => {
    const full = makeStore({
      missions: Array.from({ length: MAX_MISSIONS }, (_, index) => ({
        id: `mission_old_${index}`,
        title: `老任务 ${index}`,
        phase: 'running' as const,
        unitIds: [],
        createdAt: 1754000000000 + index,
      })),
    });
    const host = createCoreMcpHost({ store: full, dispatch: emitCommand });

    try {
      await callCreate(host, { title: '再开一条', units: ['unit_kimi'] });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('mission_capacity_exceeded');
      expect((error as McpToolError).retryable).toBe(true);
    }
  });

  it('命令没人接管时如实报 internal_error，不假装建任务成功', async () => {
    const host = makeHost({ dispatch: () => { /* 无人消费 */ } });
    try {
      await callCreate(host, { title: '没人接的单', units: ['unit_kimi'] });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('internal_error');
    }
  });

  // @since v3.7（task_126）建档**之后**才暴露的失败 → 回滚撤下，不留孤儿，且错误里带 mission_id。
  it('建档后才暴露的失败 → 回滚撤下这条任务（错误里带 mission_id 供调用方收尾）', async () => {
    // 模拟"确认命令没被 core 接管"（任务停在 pending，没能开工）。
    const host = makeHost({
      dispatch: (command) => {
        if (command.type !== 'mission.confirm') emitCommand(command);
      },
    });

    try {
      await callCreate(host, { title: '确认没被接管', units: ['unit_kimi'] });
      throw new Error('应当抛错');
    } catch (error) {
      const toolError = error as McpToolError;
      expect(toolError.code).toBe('illegal_transition');
      expect(toolError.message).toContain('已回滚撤下这条任务');
      expect(toolError.message).toMatch(/mission_id=mission_/);
    }

    // 撤掉了：名册里一条都不多（不留没人认领的孤儿）。
    expect(store.getState().missions).toEqual([]);
  });

  it('mission_status 单条模式：带回编组任务与其名下角色任务', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '带角色任务的编组', units: ['unit_kimi'] });

    // 挂一条角色任务到这条编组任务上（core 侧的关联键 missionId）。
    host.dispatchCommand({
      type: 'task.assign',
      characterId: 'ch_kimi',
      prompt: '干一件事',
      missionId: created.mission_id,
    });

    const data = await callStatus(host, { mission_id: created.mission_id });
    expect(data.mission).toMatchObject({
      id: created.mission_id,
      title: '带角色任务的编组',
      phase: 'running',
      unit_count: 1,
    });
    expect(data.mission?.units).toEqual([{ id: 'unit_kimi', name: 'Kimi' }]);
    expect(data.tasks).toHaveLength(1);
    expect(data.tasks?.[0]).toMatchObject({
      character: { id: 'ch_kimi', name: 'Kimi' },
      status: 'queued',
    });
    expect(data.task_totals).toEqual({ total: 1, completed: 0, running: 0, failed: 0 });
  });

  it('mission_status 不存在 → mission_not_found', async () => {
    const host = makeHost();
    try {
      await callStatus(host, { mission_id: 'mission_ghost' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('mission_not_found');
    }
  });

  it('mission_status 列表模式：按创建时间倒序，带 returned/total/truncated', async () => {
    const host = makeHost();
    await callCreate(host, { title: '第一条', units: ['unit_kimi'] });
    await callCreate(host, { title: '第二条', units: ['unit_kimi'] });

    const all = await callStatus(host, {});
    expect(all.missions?.total).toBe(2);
    expect(all.missions?.returned).toBe(2);
    expect(all.missions?.truncated).toBe(false);

    const limited = await callStatus(host, { limit: 1 });
    expect(limited.missions?.returned).toBe(1);
    expect(limited.missions?.total).toBe(2);
    expect(limited.missions?.truncated).toBe(true);
    expect(limited.missions?.items).toHaveLength(1);
  });
});

// ============================================================================
// 容量守门与 core 同一把尺子（照 task_277 在任务侧的修法）
//
// 真机事故（2026-12-08 20:59）：自动驾驶专用实例的世界态里有 100 条编组任务
//   （done 22 / cancelled 10 / pending 66 / draft 1 / running 1），stratix_mission_create
//   回 mission_capacity_exceeded「编组任务数已满（上限 100）」—— 但其中 32 条是**终态历史**，
//   core 的 createMission 本来就会先腾位子（只丢终态历史）再建单（同一条 mission.create
//   经 world-sync 命令面发给 core 就能建成）。
//   ⇒ 是 MCP 工具的**前置守门**把终态历史也算进了容量，命令根本没发到 core。
//
// 本块断言的是**同一把尺子**：容量 = 在办编组任务数（终态历史不算数），
//   且上限是**每副本**的（别的副本的编组任务不占本副本的位子）。
//   「100 条全是在办任务 ⇒ 拒」的既有用例在上面那组
//   （编组任务数已满 → mission_capacity_exceeded（可重试）），这里不重复。
// ============================================================================

describe('stratix_mission_create：容量守门与 core 同一把尺子（终态历史不算满）', () => {
  let store: CoreStore;
  let stopRuntime: (() => void) | undefined;
  let dispatched: HudCommand[];

  /** 另一个物理副本的 id（与本副本的 activeInstanceId 不同）。 */
  const OTHER_INSTANCE = 'wsp_other';

  /**
   * 造一批**终态历史**编组任务（done / cancelled 交替 —— 真机事故里终态就是这两种）。
   * 终态历史**不占位子**：它们只是世界态里的旧记录。
   */
  const settledMissions = (count: number, tag: string, instanceId?: string): MissionView[] =>
    Array.from({ length: count }, (_, index): MissionView => ({
      id: `mission_settled_${tag}_${index}`,
      title: `已收尾 ${tag} ${index}`,
      phase: index % 2 === 0 ? 'done' : 'cancelled',
      unitIds: [],
      createdAt: 1000 + index,
      ...(instanceId ? { instanceId } : {}),
    }));

  /** 造一批**在办**编组任务（全是 running —— 真正占位子的那种，一条都腾不出来）。 */
  const activeMissions = (count: number, tag: string, instanceId?: string): MissionView[] =>
    Array.from({ length: count }, (_, index): MissionView => ({
      id: `mission_active_${tag}_${index}`,
      title: `在办 ${tag} ${index}`,
      phase: 'running',
      unitIds: [],
      createdAt: 1000 + index,
      ...(instanceId ? { instanceId } : {}),
    }));

  /**
   * 起一份隔离的世界态：真 core 运行时 + 真总线（建单真的过一遍 core 状态机，不是打桩）。
   * dispatch 侧包一层记录器，用来直接观测「守门放行之后到底派出了什么命令」。
   *
   * why 先停掉上一个运行时：core runtime 订阅的是**进程内全局总线** ——
   *   两个 runtime 同时在跑时，一条命令会被两个 store 都接走（串台）。
   *   本块自己管运行时，不借用上面那组的 beforeEach。
   */
  const bootWorld = (missions: MissionView[], activeInstanceId?: string): McpHost => {
    stopRuntime?.();
    store = makeStore({
      missions,
      ...(activeInstanceId ? { activeInstanceId } : {}),
    });
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatched = [];
    return createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
  };

  const createCommands = (): HudCommand[] =>
    dispatched.filter((command) => command.type === 'mission.create');

  beforeEach(() => {
    dispatched = [];
  });

  afterEach(() => {
    stopRuntime?.();
    stopRuntime = undefined;
  });

  it('事故复现：99 条终态历史（done / cancelled）+ 1 条 running ⇒ 不被前置守门拒，照常派发 mission.create', async () => {
    // 与真机事故同形：世界态正好到上限，但绝大多数是终态历史。
    const host = bootWorld(
      [...settledMissions(MAX_MISSIONS - 1, 'old'), ...activeMissions(1, 'old')],
      DEFAULT_INSTANCE_ID
    );
    expect(store.getState().missions).toHaveLength(MAX_MISSIONS);

    // 旧守门在这里抛 mission_capacity_exceeded（全量 100 >= 100）；新口径下 core 会丢终态腾位 ⇒ 建成。
    const data = await callCreate(host, { title: '终态历史不算满', units: ['unit_kimi'] });

    expect(createCommands()).toHaveLength(1);
    expect(createCommands()[0]).toMatchObject({ type: 'mission.create', title: '终态历史不算满' });
    // core 真的先丢终态腾位：新任务建成并开工，在办的那条一条没丢，被丢掉的是终态历史。
    expect(data.phase).toBe('running');
    const after = store.getState().missions;
    expect(after).toHaveLength(MAX_MISSIONS);
    expect(after.find((mission) => mission.id === data.mission_id)).toMatchObject({
      phase: 'running',
      title: '终态历史不算满',
    });
    expect(after.some((mission) => mission.id === 'mission_active_old_0')).toBe(true);
    expect(
      after.filter((mission) => mission.phase === 'done' || mission.phase === 'cancelled')
    ).toHaveLength(MAX_MISSIONS - 2);
  });

  it('真的满了仍拒：100 条全是在办任务 ⇒ mission_capacity_exceeded（可重试），文案说清「全是在办任务，腾不出位置」', async () => {
    const host = bootWorld(activeMissions(MAX_MISSIONS, 'local'), DEFAULT_INSTANCE_ID);

    const failure = await callCreate(host, { title: '真的满了', units: ['unit_kimi'] }).then(
      () => {
        throw new Error('应当抛错');
      },
      (error: unknown) => error as McpToolError
    );

    expect(failure.code).toBe('mission_capacity_exceeded');
    expect(failure.retryable).toBe(true);
    expect(failure.message).toBe(`编组任务数已满（上限 ${MAX_MISSIONS}），全是在办任务，腾不出位置`);
    expect(failure.hint).toBe('等在办编组任务收尾后重试');
    // 零副作用：命令一条都没派出去，名册原封不动。
    expect(createCommands()).toHaveLength(0);
    expect(store.getState().missions).toHaveLength(MAX_MISSIONS);
  });

  it('副本口径：别的副本的 100 条在办任务不占本副本的位子 ⇒ 照常派发 mission.create', async () => {
    // 本副本是空的；100 条在办任务全在别的副本上 ⇒ 本副本的位子一个没被占。
    // 取在办（而不是终态）那一组：只有「按副本过滤」这一步才能让这组放行。
    const host = bootWorld(activeMissions(MAX_MISSIONS, 'other', OTHER_INSTANCE), DEFAULT_INSTANCE_ID);

    const data = await callCreate(host, { title: '别的副本满不算我满', units: ['unit_kimi'] });

    expect(createCommands()).toHaveLength(1);
    const after = store.getState().missions;
    expect(after.find((mission) => mission.id === data.mission_id)).toMatchObject({
      phase: 'running',
      instanceId: DEFAULT_INSTANCE_ID,
    });
    // 别的副本的任务既不占位，也不被本副本建单顺手丢掉。
    expect(after.filter((mission) => mission.instanceId === OTHER_INSTANCE)).toHaveLength(MAX_MISSIONS);
    expect(after).toHaveLength(MAX_MISSIONS + 1);
  });

  it('边界：99 条在办 + 0 条终态 ⇒ 放行（腾位子后 99 < 100，不差一格就误拒）', async () => {
    const host = bootWorld(activeMissions(MAX_MISSIONS - 1, 'local'), DEFAULT_INSTANCE_ID);

    const data = await callCreate(host, { title: '还差一格才满', units: ['unit_kimi'] });

    expect(createCommands()).toHaveLength(1);
    const after = store.getState().missions;
    expect(after).toHaveLength(MAX_MISSIONS);
    expect(after.find((mission) => mission.id === data.mission_id)).toMatchObject({ phase: 'running' });
  });
});

/**
 * brief / depends_on 透传与依赖守门（方案B·3/3）。
 * 独立 describe：这一组共用"先造一条前置任务"的夹具，混进上面那组会让用例互相干扰。
 */
describe('stratix_mission_create：brief / depends_on', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('brief 与 depends_on 透传到 mission.create 命令载荷', async () => {
    const dispatched: HudCommand[] = [];
    const host = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });

    await callCreate(host, {
      title: '带正文与依赖的编组',
      units: ['unit_kimi'],
      brief: {
        requirements: '拆掉旧总线',
        acceptance: '单测全绿',
        deliverables: '一份迁移说明',
        constraints: '不碰 core',
      },
      depends_on: ['mission_prev'],
    });

    const create = dispatched.find((command) => command.type === 'mission.create');
    expect(create).toMatchObject({
      type: 'mission.create',
      title: '带正文与依赖的编组',
      brief: {
        requirements: '拆掉旧总线',
        acceptance: '单测全绿',
        deliverables: '一份迁移说明',
        constraints: '不碰 core',
      },
      dependsOn: ['mission_prev'],
    });
  });

  it('brief 四段落到 MissionView.brief，回执只报段名（不重复回灌正文）', async () => {
    const host = makeHost();
    const data = await callCreate(host, {
      title: '重构路由层',
      units: ['unit_kimi'],
      brief: {
        requirements: '拆掉旧总线',
        acceptance: '单测全绿',
        deliverables: '一份迁移说明',
        constraints: '不碰 core',
      },
    });

    expect(data.brief_fields).toEqual(['requirements', 'acceptance', 'deliverables', 'constraints']);
    const mission = store.getState().missions.find((item) => item.id === data.mission_id);
    expect(mission?.brief).toEqual({
      requirements: '拆掉旧总线',
      acceptance: '单测全绿',
      deliverables: '一份迁移说明',
      constraints: '不碰 core',
    });
  });

  it('depends_on 未满足：confirm 被 core 拒绝 → 任务停在 pending，回执报出还差哪几个', async () => {
    const host = makeHost();
    const first = await callCreate(host, { title: '前置：加固城墙', units: ['unit_kimi'] });
    const second = await callCreate(host, {
      title: '后置：进攻北门',
      units: ['unit_codex'],
      depends_on: [first.mission_id],
    });

    // 任务确实建出来了（只是还没到能开工的时候）—— 不该被当成失败。
    expect(second.phase).toBe('pending');
    expect(second.auto_confirm_applied).toBe(false);
    expect(second.blocked_by_dependencies).toEqual([first.mission_id]);
    const mission = store.getState().missions.find((item) => item.id === second.mission_id);
    expect(mission?.phase).toBe('pending');
    expect(mission?.dependsOn).toEqual([first.mission_id]);
  });

  it('depends_on 已满足（前置进终态）：confirm 通过，直接进入 running', async () => {
    const host = makeHost();
    const first = await callCreate(host, { title: '前置：加固城墙', units: ['unit_kimi'] });
    host.dispatchCommand({ type: 'mission.cancel', missionId: first.mission_id });

    const second = await callCreate(host, {
      title: '后置：进攻北门',
      units: ['unit_codex'],
      depends_on: [first.mission_id],
    });

    expect(second.phase).toBe('running');
    expect(second.auto_confirm_applied).toBe(true);
    expect(second.blocked_by_dependencies).toBeUndefined();
  });

  it('brief 段非字符串 / 段超长 → invalid_arguments（handler 内形状读取器兜底，不静默透传）', async () => {
    const host = makeHost();

    for (const badBrief of [
      { requirements: 123 },
      { acceptance: 'x'.repeat(501) },
    ]) {
      try {
        await callCreate(host, { title: '坏 brief', units: ['unit_kimi'], brief: badBrief });
        throw new Error('应当抛错');
      } catch (error) {
        expect((error as McpToolError).code).toBe('invalid_arguments');
      }
    }
  });

  it('brief 段名非法由统一 schema 门拒收 → invalid_arguments，零建档（task_201_06 迁移）', async () => {
    // brief 的 additionalProperties: false 现由注册表的统一 schema 门递归执行（task_201_06
    // 收敛了 readBrief 的手写词表）—— 未知段必须经 server 分发路径才打得着那道门。
    const host = makeHost();
    const server = createDefaultMcpServer(host);
    const response = (await server.handlePayload({
      jsonrpc: '2.0',
      id: 'brief-gate',
      method: 'tools/call',
      params: {
        name: 'stratix_mission_create',
        arguments: { title: '坏 brief', units: ['unit_kimi'], brief: { foo: '不认识的一段' } },
      },
    })) as JsonRpcSuccessResponse;
    const result = response.result as ToolCallResult;
    expect(result.isError).toBe(true);
    const envelope = result.structuredContent as McpFailureEnvelope;
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe('invalid_arguments');
    expect(envelope.error.message).toContain('brief.foo');
    // 零建档：拒收发生在 handler 之前，名册里一条编组任务都不多。
    expect(store.getState().missions ?? []).toEqual([]);
  });

  it('depends_on 超过 32 条 → invalid_arguments（不静默截断依赖链）', async () => {
    const host = makeHost();
    const dependsOn = Array.from({ length: 33 }, (_, index) => `mission_${index}`);
    try {
      await callCreate(host, { title: '依赖太多', units: ['unit_kimi'], depends_on: dependsOn });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('invalid_arguments');
    }
  });
});

describe('stratix_mission_checkpoint', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('记账成功：追加一条检查点，回执带 mission_id 与计数（状态里真的多了一条）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '长任务', units: ['unit_kimi'] });

    const data = await callCheckpoint(host, {
      mission_id: created.mission_id,
      note: '派两人出门，先探北门',
    });

    expect(data.mission_id).toBe(created.mission_id);
    expect(data.note).toBe('派两人出门，先探北门');
    expect(data.checkpoint_count).toBe(1);
    expect(data.checkpoint_limit).toBe(64);
    expect(typeof data.at).toBe('number');
    expect(data.poll).toEqual({
      tool: 'stratix_mission_status',
      args: { mission_id: created.mission_id },
    });

    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.checkpoints).toHaveLength(1);
    expect(mission?.checkpoints?.[0]).toMatchObject({ note: '派两人出门，先探北门' });
  });

  it('连记多条：计数递增，顺序保持（append-only）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '多步长任务', units: ['unit_kimi'] });

    await callCheckpoint(host, { mission_id: created.mission_id, note: '第一步' });
    const second = await callCheckpoint(host, { mission_id: created.mission_id, note: '第二步' });

    expect(second.checkpoint_count).toBe(2);
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.checkpoints?.map((checkpoint) => checkpoint.note)).toEqual(['第一步', '第二步']);
  });

  it('终态任务 → mission_terminal（终态不改写历史，一条都记不上）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '要收尾的', units: ['unit_kimi'] });
    host.dispatchCommand({ type: 'mission.cancel', missionId: created.mission_id });

    try {
      await callCheckpoint(host, { mission_id: created.mission_id, note: '收尾后再记一笔' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('mission_terminal');
      expect((error as McpToolError).retryable).toBe(false);
    }

    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.checkpoints ?? []).toHaveLength(0);
  });

  it('任务不存在 → mission_not_found', async () => {
    const host = makeHost();
    try {
      await callCheckpoint(host, { mission_id: 'mission_ghost', note: '记一笔' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('mission_not_found');
    }
  });

  it('note 为空 / 超长 → invalid_arguments', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '长任务', units: ['unit_kimi'] });

    for (const note of ['   ', 'x'.repeat(501)]) {
      try {
        await callCheckpoint(host, { mission_id: created.mission_id, note });
        throw new Error('应当抛错');
      } catch (error) {
        expect((error as McpToolError).code).toBe('invalid_arguments');
      }
    }
  });

  it('命令没人接管时如实报 internal_error，不假装记上了', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '长任务', units: ['unit_kimi'] });
    const offline = createCoreMcpHost({ store, dispatch: () => { /* 无人消费 */ } });

    try {
      await callCheckpoint(offline, { mission_id: created.mission_id, note: '记一笔' });
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('internal_error');
    }
  });
});

/**
 * mission_status 的**读回面**（task_119 / MCP 评估 P2）：
 *   经 MCP 写进去的 brief、depends_on 与 checkpoints 必须读得回来 —— 否则记账流、契约正文与依赖都是"只写不读"。
 */
describe('mission_status 读回面：brief / depends_on / checkpoints', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('depends_on 单条与列表完整读回；无依赖统一为空数组', async () => {
    const host = makeHost();
    const first = await callCreate(host, { title: '前置：加固城墙', units: ['unit_kimi'] });
    const second = await callCreate(host, {
      title: '后置：进攻北门',
      units: ['unit_codex'],
      depends_on: [first.mission_id],
    });

    const single = await callStatus(host, { mission_id: second.mission_id });
    expect(single.mission?.depends_on).toEqual([first.mission_id]);

    const list = await callStatus(host, {});
    expect(
      list.missions?.items.find((mission) => mission.id === second.mission_id)?.depends_on
    ).toEqual([first.mission_id]);

    const noDependencies = await callStatus(host, { mission_id: first.mission_id });
    expect(noDependencies.mission?.depends_on).toEqual([]);
    expect(
      list.missions?.items.find((mission) => mission.id === first.mission_id)?.depends_on
    ).toEqual([]);
  });

  it('brief 正文读得回来（create 回执只报段名，status 给全文）', async () => {
    const host = makeHost();
    const created = await callCreate(host, {
      title: '带正文的编组',
      units: ['unit_kimi'],
      brief: {
        requirements: '拆掉旧总线',
        acceptance: '单测全绿',
        deliverables: '一份迁移说明',
        constraints: '不碰 core',
      },
    });

    const data = await callStatus(host, { mission_id: created.mission_id });
    expect(data.mission?.brief).toEqual({
      requirements: '拆掉旧总线',
      acceptance: '单测全绿',
      deliverables: '一份迁移说明',
      constraints: '不碰 core',
    });
  });

  it('checkpoints 全量读得回来（append-only，顺序即记账顺序，带 at 与计数）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '长任务', units: ['unit_kimi'] });

    const first = await callCheckpoint(host, {
      mission_id: created.mission_id,
      note: '第一步：派两人出门',
    });
    await callCheckpoint(host, { mission_id: created.mission_id, note: '第二步：北门有情况' });

    const data = await callStatus(host, { mission_id: created.mission_id });
    expect(data.mission?.checkpoints).toHaveLength(2);
    expect(data.mission?.checkpoints?.map((checkpoint) => checkpoint.note)).toEqual([
      '第一步：派两人出门',
      '第二步：北门有情况',
    ]);
    expect(data.mission?.checkpoints?.[0]?.at).toBe(first.at);
    expect(data.mission?.checkpoint_count).toBe(2);
    expect(data.mission?.checkpoint_limit).toBe(64);
  });

  it('裸任务（无 brief / 无记账）：brief 不出现，checkpoints 为空数组', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '裸任务', units: ['unit_kimi'] });

    const data = await callStatus(host, { mission_id: created.mission_id });
    expect(data.mission?.brief).toBeUndefined();
    expect(data.mission?.checkpoints).toEqual([]);
    expect(data.mission?.checkpoint_count).toBe(0);
  });

  it('读回面与状态里的事实一致（不是回执自说自话）', async () => {
    const host = makeHost();
    const created = await callCreate(host, {
      title: '一致性核对',
      units: ['unit_kimi'],
      brief: { requirements: '读回必须准' },
    });
    await callCheckpoint(host, { mission_id: created.mission_id, note: '记一笔' });

    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    const data = await callStatus(host, { mission_id: created.mission_id });
    expect(data.mission?.brief).toEqual(mission?.brief);
    expect(data.mission?.checkpoints).toEqual(
      mission?.checkpoints?.map((checkpoint) => ({ at: checkpoint.at, note: checkpoint.note }))
    );
  });
});

/**
 * 生命周期收尾（v3.6 · task_120）：`stratix_mission_confirm` / `stratix_mission_cancel`。
 *
 * 独立 describe：这两件工具改的是**相位迁移与任务存废**，与建任务 / 记账的用例互不干扰，
 * 混在一起会让"这条任务是谁造的"分不清（撤掉之后 id 就查不到了）。
 */
describe('stratix_mission_confirm / stratix_mission_cancel', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  /** 调工具并拆出信封数据（成功路径）。 */
  async function callTool(
    tool: ToolSpec,
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const result = await tool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  /** 调工具并断言它以某个错误码失败。 */
  async function expectToolError(
    tool: ToolSpec,
    host: McpHost,
    args: Record<string, unknown>,
    code: string
  ): Promise<McpToolError> {
    try {
      await tool.handler(args, host);
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe(code);
      return error as McpToolError;
    }
  }

  it('confirm：pending → running（走既有确认链，任务真的开工了）', async () => {
    const host = makeHost();
    const created = await callCreate(host, {
      title: '待确认的编组',
      units: ['unit_kimi'],
      auto_confirm: false,
    });
    expect(created.phase).toBe('pending');

    const data = await callTool(missionConfirmTool, host, { mission_id: created.mission_id });

    expect(data.phase).toBe('running');
    expect(data.confirmed).toBe(true);
    expect(data.units).toEqual([{ id: 'unit_kimi', name: 'Kimi' }]);
    expect(data.next).toMatchObject({ tool: 'stratix_task_assign', args: { mission_id: created.mission_id } });
    expect(data.poll).toEqual({
      tool: 'stratix_mission_status',
      args: { mission_id: created.mission_id },
    });

    // 状态里的相位真的变成 running（不是回执自说自话）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('running');
  });

  it('confirm：draft 相位拒绝并说明（没编组可确认）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '草稿编组', units: [], auto_confirm: false });
    expect(created.phase).toBe('draft');

    const error = await expectToolError(
      missionConfirmTool,
      host,
      { mission_id: created.mission_id },
      'illegal_transition'
    );
    expect(error.message).toContain('draft');
    expect(error.hint).toContain('stratix_registry');

    // 拒绝不改变状态（还在 draft）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('draft');
  });

  it('confirm：已确认过（在跑）→ illegal_transition（不重复确认）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '已经在跑', units: ['unit_kimi'] });

    await expectToolError(
      missionConfirmTool,
      host,
      { mission_id: created.mission_id },
      'illegal_transition'
    );
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('running');
  });

  it('confirm：任务不存在 → mission_not_found；终态 → mission_terminal', async () => {
    const host = makeHost();
    await expectToolError(
      missionConfirmTool,
      host,
      { mission_id: 'mission_ghost' },
      'mission_not_found'
    );

    const created = await callCreate(host, { title: '终态任务', units: ['unit_kimi'] });
    host.dispatchCommand({ type: 'mission.cancel', missionId: created.mission_id });
    await expectToolError(
      missionConfirmTool,
      host,
      { mission_id: created.mission_id },
      'mission_terminal'
    );
  });

  it('confirm：前置依赖未满足 → 不是失败，回执报出还差哪几个（任务停在 pending）', async () => {
    const host = makeHost();
    const first = await callCreate(host, { title: '前置：加固城墙', units: ['unit_kimi'] });
    const second = await callCreate(host, {
      title: '后置：进攻北门',
      units: ['unit_codex'],
      auto_confirm: false,
      depends_on: [first.mission_id],
    });

    const data = await callTool(missionConfirmTool, host, { mission_id: second.mission_id });
    expect(data.phase).toBe('pending');
    expect(data.confirmed).toBe(false);
    expect(data.blocked_by_dependencies).toEqual([first.mission_id]);
  });

  it('cancel：撤掉一条 draft 编组任务（world_snapshot 里不再出现）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '探针任务', units: [], auto_confirm: false });
    await callCheckpoint(host, { mission_id: created.mission_id, note: '探针记账' });
    expect(store.getState().missions).toHaveLength(1);

    const data = await callTool(missionCancelTool, host, { mission_id: created.mission_id });
    expect(data.removed).toBe(true);
    expect(data.previous_phase).toBe('draft');
    expect(data.mission_id).toBe(created.mission_id);

    // 真的从世界态里消失了（快照里不再有这条）。
    expect(store.getState().missions).toHaveLength(0);
    const snapshot = await worldSnapshotTool.handler(
      { filters: { domains: ['missions'] } },
      host
    );
    const snapshotData = (snapshot.structuredContent as { data: { missions: { total: number } } }).data;
    expect(snapshotData.missions.total).toBe(0);
  });

  it('cancel：撤掉一条 pending 编组任务，并把占用的单位释放掉', async () => {
    const host = makeHost();
    const created = await callCreate(host, {
      title: '待确认的编组',
      units: ['unit_kimi'],
      auto_confirm: false,
    });
    expect(store.getState().units.find((unit) => unit.id === 'unit_kimi')?.missionId).toBe(
      created.mission_id
    );

    const data = await callTool(missionCancelTool, host, { mission_id: created.mission_id });
    expect(data.removed).toBe(true);
    expect(data.previous_phase).toBe('pending');
    expect(data.units_released).toBe(1);

    expect(store.getState().missions).toHaveLength(0);
    expect(store.getState().units.find((unit) => unit.id === 'unit_kimi')?.missionId).toBeNull();
  });

  // @since mission_1797038335850_21 R1d 受控释放口：在跑但**挂载任务结清**的编组任务可以叫停
  //   （转 cancelled 留墓碑，在制名额归还）—— 旧口径下它撤不掉也关不掉，只能靠父会话手动假关单腾位子。
  //   详细的四分支钉住见 mission-release-port.test.ts；这里只钉主路径不回归。
  it('cancel：在跑但挂载任务结清的编组任务 ⇒ 受控释放口放行（转 cancelled 留墓碑）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '在跑的编组', units: ['unit_kimi'] });

    const data = await callTool(missionCancelTool, host, { mission_id: created.mission_id });
    expect(data.abandoned).toBe(true);
    expect(data.released).toBe(true);
    expect(data.previous_phase).toBe('running');

    // 留墓碑：任务还在名册里，相位是 cancelled（不是撤掉消失）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('cancelled');
  });

  it('cancel：在跑且名下还有活儿 ⇒ 拒绝并说明（撤任务不等于撤活儿）', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '在跑的编组', units: ['unit_kimi'] });
    // 名下挂一条在跑的活儿：撤任务不等于撤活儿 ⇒ 仍拒（夹具写世界态：任务相位由 app 层执行环驱动）。
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        {
          id: 'task_live',
          characterId: 'ch_kimi',
          prompt: '跑这条活儿',
          status: 'running',
          createdAt: 1,
          startedAt: 1,
          endedAt: null,
          output: '',
          missionId: created.mission_id,
        },
      ],
    }));

    const error = await expectToolError(
      missionCancelTool,
      host,
      { mission_id: created.mission_id },
      'illegal_transition'
    );
    expect(error.message).toContain('running');
    expect(error.message).toContain('挂载任务没收尾');
    expect(error.hint).toContain('撤任务不等于撤活儿');

    // 拒绝不改变状态（还在跑）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('running');
  });

  // @since task_1797009318241_10 验收条目 5：待复核的编组任务可以放弃（cancelled 留墓碑）。
  it('cancel：待复核（awaiting_review）的编组任务可以放弃 —— 留墓碑，不从战场消失', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    const created = await callCreate(host, { title: '待复核的编组', units: ['unit_kimi'] });
    manager.settleMission(created.mission_id as string);
    expect(
      store.getState().missions.find((item) => item.id === created.mission_id)?.phase
    ).toBe('awaiting_review');

    const data = await callTool(missionCancelTool, host, { mission_id: created.mission_id });
    expect(data.abandoned).toBe(true);
    expect(data.previous_phase).toBe('awaiting_review');

    // 留墓碑：任务还在名册里，相位是 cancelled（不是撤掉消失）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('cancelled');
  });

  it('cancel：任务不存在 → mission_not_found；终态 → mission_terminal', async () => {
    const host = makeHost();
    await expectToolError(
      missionCancelTool,
      host,
      { mission_id: 'mission_ghost' },
      'mission_not_found'
    );

    const created = await callCreate(host, { title: '终态任务', units: ['unit_kimi'] });
    host.dispatchCommand({ type: 'mission.cancel', missionId: created.mission_id });
    await expectToolError(
      missionCancelTool,
      host,
      { mission_id: created.mission_id },
      'mission_terminal'
    );
  });
});

describe('stratix_mission_complete（mission_1796653799586_19 K2：人工关单）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  async function callTool(
    tool: ToolSpec,
    host: McpHost,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const result = await tool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  async function expectToolError(
    tool: ToolSpec,
    host: McpHost,
    args: Record<string, unknown>,
    code: string
  ): Promise<McpToolError> {
    try {
      await tool.handler(args, host);
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe(code);
      return error as McpToolError;
    }
  }

  it('complete：running → 拒绝（空收尾关单的闸门）；待复核 → done（走 core 的 completeMission）', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    const created = await callCreate(host, { title: '在办的编组', units: ['unit_kimi'] });

    // 验收条目 3：running 上直接关单是非法迁移（done 只认复核后的显式关闭）。
    const error = await expectToolError(
      missionCompleteTool,
      host,
      { mission_id: created.mission_id },
      'illegal_transition'
    );
    expect(error.message).toContain('running');
    expect(
      store.getState().missions.find((item) => item.id === created.mission_id)?.phase
    ).toBe('running');

    // 任务完成回报那一拍落待复核（awaiting_review），复核后显式关单才落 done。
    expect(manager.settleMission(created.mission_id as string)?.phase).toBe('awaiting_review');
    const data = await callTool(missionCompleteTool, host, { mission_id: created.mission_id });

    expect(data.previous_phase).toBe('awaiting_review');
    expect(data.phase).toBe('done');
    expect(data.closed).toBe(true);
    expect(data.poll).toEqual({
      tool: 'stratix_mission_status',
      args: { mission_id: created.mission_id },
    });

    // 状态里的相位真的变成 done（不是回执自说自话）。
    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('done');
  });

  it('complete：pending 拒绝（还没开工，没得关）并说明，状态不变', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '待确认的编组', units: ['unit_kimi'], auto_confirm: false });
    const error = await expectToolError(
      missionCompleteTool,
      host,
      { mission_id: created.mission_id },
      'illegal_transition'
    );
    expect(error.message).toContain('pending');

    const mission = store.getState().missions.find((item) => item.id === created.mission_id);
    expect(mission?.phase).toBe('pending');
  });

  it('complete：任务不存在 → mission_not_found；已关单 → mission_terminal；mission_id 为空 → invalid_arguments', async () => {
    const host = makeHost();
    await expectToolError(
      missionCompleteTool,
      host,
      { mission_id: 'mission_nope' },
      'mission_not_found'
    );

    const manager = createMissionManager({ store });
    const created = await callCreate(host, { title: '在办的编组', units: ['unit_kimi'] });
    // 待复核 → done（先落待复核，再显式关单）。
    manager.settleMission(created.mission_id as string);
    await callTool(missionCompleteTool, host, { mission_id: created.mission_id });
    await expectToolError(
      missionCompleteTool,
      host,
      { mission_id: created.mission_id },
      'mission_terminal'
    );
    await expectToolError(missionCompleteTool, host, { mission_id: '' }, 'invalid_arguments');
  });
});

/**
 * stratix_mission_decompose（task_201_03）：真核拆解、原子落库与审计读回。
 * 独立 describe：拆解改的是"一变多"的树形写入，与建任务 / 收尾的用例互不干扰。
 */
describe('stratix_mission_decompose', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  /** 合法的子任务条目（四段 brief 齐全）。 */
  function okChild(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      key,
      title: `子任务 ${key}`,
      brief: {
        requirements: `把 ${key} 做完`,
        acceptance: `${key} 的验收标准`,
        deliverables: `${key} 的交付物`,
        constraints: `${key} 的约束`,
      },
      ...extra,
    };
  }

  async function callDecompose(host: McpHost, args: Record<string, unknown>): Promise<DecomposeData> {
    const result = await missionDecomposeTool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: DecomposeData };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  it('真核一次拆解：a 依赖 b，返回真实 id / 依赖边 / 合同 / 名单 / 副本归属；store 里只有一棵完整树', async () => {
    const host = makeHost();
    const parent = await callCreate(host, {
      title: '大任务：重构路由层',
      auto_confirm: false,
    });

    const dispatched: HudCommand[] = [];
    const countingHost = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });

    const data = await callDecompose(countingHost, {
      mission_id: parent.mission_id,
      children: [
        okChild('a', {
          units: ['unit_kimi', 'unit_ghost'],
          priority: 'P1',
          depends_on_keys: ['b'],
        }),
        okChild('b', { units: ['unit_codex'], instance_id: 'wsp_test_b' }),
      ],
    });

    // 实际写入只有一条 mission.decompose 命令（载荷形状 = core 合同的 camelCase）。
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      type: 'mission.decompose',
      missionId: parent.mission_id,
      specs: [
        {
          key: 'a',
          title: '子任务 a',
          unitIds: ['unit_kimi', 'unit_ghost'],
          priority: 'P1',
          dependsOnKeys: ['b'],
          brief: {
            requirements: '把 a 做完',
            acceptance: 'a 的验收标准',
            deliverables: 'a 的交付物',
            constraints: 'a 的约束',
          },
        },
        { key: 'b', instanceId: 'wsp_test_b' },
      ],
    });

    // 回执：父 + 按输入顺序的子任务 + 真实依赖边。
    expect(data.parent_id).toBe(parent.mission_id);
    expect(data.parent_phase).toBe('draft');
    expect(data.children.map((child) => child.key)).toEqual(['a', 'b']);
    const [childA, childB] = data.children;
    expect(childA.depends_on).toEqual([childB.mission_id]);
    expect(childB.depends_on).toEqual([]);
    expect(data.dependency_edges).toEqual([{ from: childA.mission_id, to: childB.mission_id }]);
    expect(data.decomposition.children).toEqual([
      { key: 'a', mission_id: childA.mission_id },
      { key: 'b', mission_id: childB.mission_id },
    ]);
    expect(typeof data.decomposition.at).toBe('number');
    expect(data.dropped_units).toBe(1); // unit_ghost 被 core 对账剔除
    expect(childA.unit_ids).toEqual(['unit_kimi']);
    expect(childA.phase).toBe('pending'); // 带名单 → 待确认
    expect(childB.phase).toBe('pending');
    expect(childA.instance_id).toBe('wsp_sandbox'); // 缺省继承父任务
    expect(childB.instance_id).toBe('wsp_test_b'); // 显式覆盖
    expect(data.poll).toEqual({
      tool: 'stratix_mission_status',
      args: { mission_id: parent.mission_id },
    });

    // store 只有一棵完整树：父（带审计记录）+ 2 子，没有半成品也没有多余任务。
    const missions = store.getState().missions;
    expect(missions).toHaveLength(3);
    const storedParent = missions.find((mission) => mission.id === parent.mission_id);
    expect(storedParent?.decomposition).toEqual({
      at: data.decomposition.at,
      children: [
        { key: 'a', missionId: childA.mission_id },
        { key: 'b', missionId: childB.mission_id },
      ],
    });
    const storedA = missions.find((mission) => mission.id === childA.mission_id);
    const storedB = missions.find((mission) => mission.id === childB.mission_id);
    expect(storedA).toMatchObject({
      parentId: parent.mission_id,
      phase: 'pending',
      priority: 'P1',
      unitIds: ['unit_kimi'],
      dependsOn: [childB.mission_id],
      brief: {
        requirements: '把 a 做完',
        acceptance: 'a 的验收标准',
        deliverables: 'a 的交付物',
        constraints: 'a 的约束',
      },
    });
    expect(storedB).toMatchObject({
      parentId: parent.mission_id,
      instanceId: 'wsp_test_b',
    });
    // 单位占用同步：unit_kimi 被子任务 a 占住。
    expect(store.getState().units.find((unit) => unit.id === 'unit_kimi')?.missionId).toBe(
      childA.mission_id
    );
  });

  it('decompose 不擅自 confirm 子任务：子任务分别经既有 confirm / cancel 路径推进', async () => {
    const host = makeHost();
    const parent = await callCreate(host, { title: '两步走', auto_confirm: false });

    const data = await callDecompose(host, {
      mission_id: parent.mission_id,
      children: [
        okChild('a', { units: ['unit_kimi'], depends_on_keys: ['b'] }),
        okChild('b', { units: ['unit_codex'] }),
      ],
    });

    // 拆解完的两个子任务都停在 pending（没人被擅自放行）。
    expect(data.children.map((child) => child.phase)).toEqual(['pending', 'pending']);
    const childA = data.children[0];
    const childB = data.children[1];

    // confirm 前置 b：走既有确认链 → running。
    const confirmB = await missionConfirmTool.handler(
      { mission_id: childB.mission_id },
      host
    );
    expect(
      (confirmB.structuredContent as { data: { phase: string } }).data.phase
    ).toBe('running');

    // confirm 被依赖的 a：前置 b 在跑（未终态）→ 仍停在 pending，报出还差谁。
    const blockedA = await missionConfirmTool.handler(
      { mission_id: childA.mission_id },
      host
    );
    const blockedData = (blockedA.structuredContent as {
      data: { phase: string; confirmed: boolean; blocked_by_dependencies?: string[] };
    }).data;
    expect(blockedData).toMatchObject({ phase: 'pending', confirmed: false });
    expect(blockedData.blocked_by_dependencies).toEqual([childB.mission_id]);

    // 叫停 b（进终态 cancelled）→ a 的依赖满足 → confirm 放行到 running。
    host.dispatchCommand({ type: 'mission.cancel', missionId: childB.mission_id });
    const confirmA = await missionConfirmTool.handler(
      { mission_id: childA.mission_id },
      host
    );
    expect(
      (confirmA.structuredContent as { data: { phase: string } }).data.phase
    ).toBe('running');

    const missions = store.getState().missions;
    expect(missions.find((mission) => mission.id === childB.mission_id)?.phase).toBe('cancelled');
    expect(missions.find((mission) => mission.id === childA.mission_id)?.phase).toBe('running');
  });

  it('children 不带 units ⇒ 继承父任务 units 并落 pending；载荷里没有 unitIds 键；没带依赖的子任务 confirm 可开工', async () => {
    const host = makeHost();
    const parent = await callCreate(host, {
      title: '带单位的父任务',
      units: ['unit_kimi'],
      auto_confirm: false,
    });
    expect(parent.phase).toBe('pending');

    const dispatched: HudCommand[] = [];
    const countingHost = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });

    const data = await callDecompose(countingHost, {
      mission_id: parent.mission_id,
      children: [
        okChild('a', { depends_on_keys: ['b'] }),
        okChild('b'),
        okChild('c', { units: [] }),
      ],
    });

    // 载荷：没传 units 的条目**没有 unitIds 键**（core 据「键不在」继承父任务 units）；显式 [] 原样是空数组。
    expect(dispatched[0]).toMatchObject({ type: 'mission.decompose' });
    const specs = (dispatched[0] as Extract<HudCommand, { type: 'mission.decompose' }>).specs;
    expect('unitIds' in specs[0]).toBe(false);
    expect('unitIds' in specs[1]).toBe(false);
    expect(specs[2].unitIds).toEqual([]);

    // 回执：每个子任务的 phase 与 units 如实带出
    expect(data.dropped_units).toBe(0);
    expect(data.children.map((child) => [child.key, child.phase, child.unit_ids])).toEqual([
      ['a', 'pending', ['unit_kimi']],
      ['b', 'pending', ['unit_kimi']],
      ['c', 'draft', []],
    ]);
    // 单位占用不被子任务抢走：仍挂父任务
    expect(store.getState().units.find((unit) => unit.id === 'unit_kimi')?.missionId).toBe(
      parent.mission_id
    );

    // 没带依赖的子任务 b：confirm 直接开工（此前经 MCP 拆出来的是 draft，confirm 被拒、又无处指派）
    const confirmB = await missionConfirmTool.handler(
      { mission_id: data.children[1].mission_id },
      host
    );
    expect(
      (confirmB.structuredContent as { data: { phase: string; confirmed: boolean } }).data
    ).toMatchObject({ phase: 'running', confirmed: true });
    // 带依赖的 a：前置 b 还在跑（未终态）⇒ 仍停在 pending（依赖守门照旧）
    const blockedA = await missionConfirmTool.handler(
      { mission_id: data.children[0].mission_id },
      host
    );
    expect(
      (blockedA.structuredContent as { data: { phase: string; confirmed: boolean } }).data
    ).toMatchObject({ phase: 'pending', confirmed: false });
  });

  it('父任务的单位在拆解前离线 ⇒ 没传 units 的子任务继承时被剔掉，dropped_units 按继承名单报数', async () => {
    const host = makeHost();
    const parent = await callCreate(host, {
      title: '名单会过期的父任务',
      units: ['unit_kimi', 'unit_codex'],
      auto_confirm: false,
    });
    // unit_codex 在拆解前离线（父任务名单里还留着它）
    store.setState((state) => ({
      ...state,
      units: state.units.filter((unit) => unit.id !== 'unit_codex'),
    }));

    const data = await callDecompose(host, {
      mission_id: parent.mission_id,
      children: [okChild('a'), okChild('b')],
    });

    expect(data.children.map((child) => [child.phase, child.unit_ids])).toEqual([
      ['pending', ['unit_kimi']],
      ['pending', ['unit_kimi']],
    ]);
    // 两条子任务各继承到 1 个已不存在的单位 ⇒ 与 core 播报的 dropped 同数
    expect(data.dropped_units).toBe(2);
  });
});

/**
 * stratix_mission_decompose 的失败面：非法入参零副作用（dispatch=0），core 拒绝零半成品。
 */
describe('stratix_mission_decompose：非法入参与 core 拒绝', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  function okChild(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      key,
      title: `子任务 ${key}`,
      brief: {
        requirements: `把 ${key} 做完`,
        acceptance: `${key} 的验收标准`,
        deliverables: `${key} 的交付物`,
        constraints: `${key} 的约束`,
      },
      ...extra,
    };
  }

  async function createParent(host: McpHost): Promise<string> {
    const result = await missionCreateTool.handler(
      { title: '待拆解的父任务', auto_confirm: false },
      host
    );
    return ((result.structuredContent as { data: { mission_id: string } }).data).mission_id;
  }

  /**
   * decompose 的 handler 是同步函数（与既有 mission 工具一致），非法入参会在调用瞬间
   * 同步抛错 —— 包一层 Promise 才能走 expect().rejects 断言。
   */
  function decomposeAsync(host: McpHost, args: Record<string, unknown>): Promise<unknown> {
    return Promise.resolve().then(() => missionDecomposeTool.handler(args, host));
  }

  it('未知字段（顶层 / children 条目 / brief 段）由统一 schema 门拒收 → invalid_arguments，dispatch=0（task_201_06 迁移）', async () => {
    // 词表检查已从 handler 收敛到注册表的统一 schema 门（registry.ts 注册时包装）——
    // 这三个用例 task_201_03 起在 handler 内手写把关，现在必须经 server 分发路径才打得着那道门。
    const host = makeHost();
    const parentId = await createParent(host);
    const missionsBefore = store.getState().missions;
    let dispatched = 0;
    const countingHost = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });
    const server = createDefaultMcpServer(countingHost);

    const unknownArgs: Array<{ args: Record<string, unknown>; expectField: string }> = [
      // 顶层未知字段（入参按驼峰拼写：missionId）。
      { args: { missionId: parentId, children: [okChild('a'), okChild('b')], foo: 1 }, expectField: 'foo' },
      // 条目未知字段。
      { args: { missionId: parentId, children: [{ ...okChild('a'), extra: 1 }, okChild('b')] }, expectField: 'children[0].extra' },
      // brief 未知段（三层嵌套的 additionalProperties:false 递归执行）。
      {
        args: {
          missionId: parentId,
          children: [
            {
              key: 'a',
              title: 't',
              brief: {
                requirements: 'r',
                acceptance: 'a',
                deliverables: 'd',
                constraints: 'c',
                extra: '多一段',
              },
            },
            okChild('b'),
          ],
        },
        expectField: 'children[0].brief.extra',
      },
    ];

    for (const { args, expectField } of unknownArgs) {
      const response = (await server.handlePayload({
        jsonrpc: '2.0',
        id: 'decompose-gate',
        method: 'tools/call',
        params: { name: 'stratix_mission_decompose', arguments: args },
      })) as JsonRpcSuccessResponse;
      const result = response.result as ToolCallResult;
      expect(result.isError).toBe(true);
      const envelope = result.structuredContent as McpFailureEnvelope;
      expect(envelope.ok).toBe(false);
      expect(envelope.error.code).toBe('invalid_arguments');
      expect(envelope.error.message).toContain(expectField);
    }
    // 全部在门内被拒（业务 handler 没跑）：一条命令都没发；名册原样（无半棵树、无孤儿）。
    expect(dispatched).toBe(0);
    expect(store.getState().missions).toEqual(missionsBefore);
  });

  it('非法 JSON 形状 / 数量 / 空 brief 段 → invalid_arguments，dispatch=0，状态零变化', async () => {
    const host = makeHost();
    const parentId = await createParent(host);
    const missionsBefore = store.getState().missions;
    let dispatched = 0;
    const countingHost = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });

    const badArgs: Array<Record<string, unknown>> = [
      { mission_id: parentId }, // children 缺失
      { mission_id: parentId, children: '不是数组' },
      { mission_id: parentId, children: [okChild('a')] }, // 只有 1 条
      {
        mission_id: parentId,
        children: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => okChild(key)), // 7 条
      },
      { mission_id: parentId, children: ['a', 'b'] }, // 条目不是对象
      { mission_id: parentId, children: [{ title: '没 key', brief: {} }, okChild('b')] },
      { mission_id: parentId, children: [okChild('  '), okChild('b')] }, // key 空白
      { mission_id: parentId, children: [okChild('x'.repeat(65)), okChild('b')] }, // key 超长
      { mission_id: parentId, children: [{ key: 'a', brief: {} }, okChild('b')] }, // title 缺失
      { mission_id: parentId, children: [okChild('a', { title: 'x'.repeat(201) }), okChild('b')] },
      { mission_id: parentId, children: [{ key: 'a', title: '没 brief' }, okChild('b')] },
      { mission_id: parentId, children: [{ key: 'a', title: 't', brief: '字符串' }, okChild('b')] },
      {
        mission_id: parentId,
        children: [
          {
            key: 'a',
            title: 't',
            brief: { requirements: 'r', acceptance: 'a', deliverables: 'd' }, // 缺 constraints
          },
          okChild('b'),
        ],
      },
      {
        mission_id: parentId,
        children: [
          {
            key: 'a',
            title: 't',
            brief: {
              requirements: 'r',
              acceptance: '   ', // 空段
              deliverables: 'd',
              constraints: 'c',
            },
          },
          okChild('b'),
        ],
      },
      {
        mission_id: parentId,
        children: [
          {
            key: 'a',
            title: 't',
            brief: { requirements: 1, acceptance: 'a', deliverables: 'd', constraints: 'c' },
          },
          okChild('b'),
        ],
      },
      {
        mission_id: parentId,
        children: [
          {
            key: 'a',
            title: 't',
            brief: { requirements: 'x'.repeat(501), acceptance: 'a', deliverables: 'd', constraints: 'c' },
          },
          okChild('b'),
        ],
      },
      { mission_id: parentId, children: [okChild('a', { units: '不是数组' }), okChild('b')] },
      { mission_id: parentId, children: [okChild('a', { units: [1] }), okChild('b')] },
      { mission_id: parentId, children: [okChild('a', { priority: 'high' }), okChild('b')] },
      {
        mission_id: parentId,
        children: [okChild('a', { instance_id: 'i'.repeat(129) }), okChild('b')],
      },
      { mission_id: parentId, children: [okChild('a', { depends_on_keys: 'b' }), okChild('b')] },
      { mission_id: parentId, children: [okChild('a', { depends_on_keys: ['  '] }), okChild('b')] },
      {
        mission_id: parentId,
        children: [
          okChild('a', { depends_on_keys: ['b', 'c', 'd', 'e', 'f', 'g'] }), // 6 条 > 5
          okChild('b'),
        ],
      },
      {
        mission_id: parentId,
        children: [okChild('a', { depends_on_keys: ['y'.repeat(65)] }), okChild('b')],
      },
    ];

    for (const args of badArgs) {
      await expect(decomposeAsync(countingHost, args)).rejects.toMatchObject({
        code: 'invalid_arguments',
      });
    }
    // 全部在 dispatch 前被拒：一条命令都没发；名册原样（无半棵树、无孤儿）。
    expect(dispatched).toBe(0);
    expect(store.getState().missions).toEqual(missionsBefore);
  });

  it('成环 DAG → invalid_arguments（同一份纯函数预校验，零 dispatch、零半成品，错误里带环路径）', async () => {
    const host = makeHost();
    const parentId = await createParent(host);
    const missionsBefore = store.getState().missions;

    try {
      await missionDecomposeTool.handler(
        {
          mission_id: parentId,
          children: [
            okChild('a', { depends_on_keys: ['b'] }),
            okChild('b', { depends_on_keys: ['a'] }),
          ],
        },
        host
      );
      throw new Error('应当抛错');
    } catch (error) {
      const toolError = error as McpToolError;
      expect(toolError.code).toBe('invalid_arguments');
      expect(toolError.message).toContain('依赖成环');
    }
    expect(store.getState().missions).toEqual(missionsBefore);
  });

  it('引用拆解外的 key → invalid_arguments（不在 MCP 静默丢弃未知依赖）', async () => {
    const host = makeHost();
    const parentId = await createParent(host);

    await expect(
      decomposeAsync(host, {
        mission_id: parentId,
        children: [okChild('a', { depends_on_keys: ['不存在的key'] }), okChild('b')],
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(store.getState().missions).toHaveLength(1);
  });

  it('父不存在 → mission_not_found；父终态 → mission_terminal；均零 dispatch', async () => {
    let dispatched = 0;
    const host = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });

    await expect(
      decomposeAsync(host, {
        mission_id: 'mission_ghost',
        children: [okChild('a'), okChild('b')],
      })
    ).rejects.toMatchObject({ code: 'mission_not_found' });
    expect(dispatched).toBe(0); // 父不存在：在派发命令之前就被拒

    const parentId = await createParent(host);
    host.dispatchCommand({ type: 'mission.cancel', missionId: parentId });
    const dispatchedBeforeTerminal = dispatched; // 建父 + 叫停的合法 dispatch 到此为止，只量拆解拒绝
    await expect(
      decomposeAsync(host, {
        mission_id: parentId,
        children: [okChild('a'), okChild('b')],
      })
    ).rejects.toMatchObject({ code: 'mission_terminal' });

    expect(dispatched).toBe(dispatchedBeforeTerminal); // 终态拒绝零 dispatch
    expect(store.getState().missions).toHaveLength(1);
  });

  it('重复拆解 → illegal_transition（名册里仍是原来那一棵树）', async () => {
    const host = makeHost();
    const parentId = await createParent(host);
    let dispatched = 0;
    const countingHost = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });

    const first = await missionDecomposeTool.handler(
      { mission_id: parentId, children: [okChild('a'), okChild('b')] },
      countingHost
    );
    expect((first.structuredContent as { ok: boolean }).ok).toBe(true);

    await expect(
      decomposeAsync(countingHost, {
        mission_id: parentId,
        children: [okChild('c'), okChild('d')],
      })
    ).rejects.toMatchObject({ code: 'illegal_transition' });

    // 第二次调用零 dispatch（预检挡下），树没有被复制或覆盖。
    const secondDispatch = dispatched - 1; // 减去第一次成功的 1 条
    expect(secondDispatch).toBe(0);
    expect(store.getState().missions).toHaveLength(3);
  });

  it('容量失败 → mission_capacity_exceeded（可重试；core 原子拒绝，零半棵树，错误含真实 Notice 文案）', async () => {
    const full = makeStore({
      missions: Array.from({ length: MAX_MISSIONS }, (_, index) => ({
        id: `mission_old_${index}`,
        title: `老任务 ${index}`,
        phase: 'running' as const,
        unitIds: [],
        createdAt: 1754000000000 + index,
      })),
    });
    const stopRuntimeFull = createCoreRuntime({ store: full }).start();
    try {
      const host = createCoreMcpHost({ store: full, dispatch: emitCommand });
      await expect(
        decomposeAsync(host, {
          mission_id: 'mission_old_0',
          children: [okChild('a'), okChild('b')],
        })
      ).rejects.toMatchObject({ code: 'mission_capacity_exceeded', retryable: true });

      // core 原子拒绝：仍是 100 条在办任务，父任务没有审计记录，也没有任何子任务。
      const missions = full.getState().missions;
      expect(missions).toHaveLength(MAX_MISSIONS);
      expect(missions.find((mission) => mission.id === 'mission_old_0')?.decomposition).toBeUndefined();
    } finally {
      stopRuntimeFull();
    }
  });

  it('命令没人接管时如实报 internal_error（与 create 的诚实口径一致），不假装拆成功', async () => {
    const host = makeHost();
    const parentId = await createParent(host);
    const offline = createCoreMcpHost({ store, dispatch: () => { /* 无人消费 */ } });

    try {
      await missionDecomposeTool.handler(
        { mission_id: parentId, children: [okChild('a'), okChild('b')] },
        offline
      );
      throw new Error('应当抛错');
    } catch (error) {
      expect((error as McpToolError).code).toBe('internal_error');
    }
    expect(store.getState().missions).toHaveLength(1);
  });
});

/**
 * mission_status 的父子审计读回面（task_201_03）：parent / children / decomposition /
 * aggregation —— 读回的是 core 状态的事实，不是回执自说自话。
 */
describe('mission_status 审计读回：父子树与聚合门', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  function okChild(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      key,
      title: `子任务 ${key}`,
      brief: {
        requirements: `把 ${key} 做完`,
        acceptance: `${key} 的验收标准`,
        deliverables: `${key} 的交付物`,
        constraints: `${key} 的约束`,
      },
      ...extra,
    };
  }

  async function callStatus(host: McpHost, args: Record<string, unknown>): Promise<StatusData> {
    const result = await missionStatusTool.handler(args, host);
    const envelope = result.structuredContent as { ok: boolean; data: StatusData };
    expect(envelope.ok).toBe(true);
    return envelope.data;
  }

  it('读回 parent / children / decomposition / depends_on；running + cancelled + missing + 跨副本的 aggregation 完整列出', async () => {
    const host = makeHost();
    const parent = await callCreate(host, { title: '跨副本的大任务', auto_confirm: false });

    const result = await missionDecomposeTool.handler(
      {
        mission_id: parent.mission_id,
        children: [
          okChild('impl', { units: ['unit_kimi'], instance_id: 'wsp_far' }), // 跨副本
          okChild('verify', { units: ['unit_codex'] }),
          okChild('cleanup'), // 无名单 → draft，下面把它撤下制造"声明但缺失"
        ],
      },
      host
    );
    const data = (result.structuredContent as { data: DecomposeData }).data;
    const [impl, verify, cleanup] = data.children;

    // impl：confirm → running；verify：叫停 → cancelled；cleanup：draft 被撤 → 记录里声明但名册缺失。
    host.dispatchCommand({ type: 'mission.confirm', missionId: impl.mission_id, decision: 'accept' });
    host.dispatchCommand({ type: 'mission.cancel', missionId: verify.mission_id });
    host.dispatchCommand({ type: 'mission.remove', missionId: cleanup.mission_id });

    const status = await callStatus(host, { mission_id: parent.mission_id });
    const mission = status.mission;
    expect(mission?.decomposition).toEqual({
      at: data.decomposition.at,
      children: [
        { key: 'impl', mission_id: impl.mission_id },
        { key: 'verify', mission_id: verify.mission_id },
        { key: 'cleanup', mission_id: cleanup.mission_id },
      ],
    });
    expect(mission?.children).toEqual([
      {
        key: 'impl',
        id: impl.mission_id,
        title: '子任务 impl',
        phase: 'running',
        depends_on: [],
        instance_id: 'wsp_far',
      },
      {
        key: 'verify',
        id: verify.mission_id,
        title: '子任务 verify',
        phase: 'cancelled',
        depends_on: [],
        instance_id: 'wsp_sandbox',
      },
      { key: 'cleanup', id: cleanup.mission_id, missing: true }, // 声明但缺失：不静默消失
    ]);
    // 聚合门（与 completeMission 同源的裁决版）：running + missing 挡门如实点名；
    //   cancelled 已结算单列 —— 不挡门、也不混进 done，审计读回看得见谁是被叫停的。
    expect(mission?.aggregation).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incomplete_child_ids: [impl.mission_id, cleanup.mission_id],
      cancelled_child_ids: [verify.mission_id],
    });

    // 子任务自己的读回：带 parent_id；列表模式带 parent_id / child_count。
    const childStatus = await callStatus(host, { mission_id: verify.mission_id });
    expect(childStatus.mission?.parent_id).toBe(parent.mission_id);
    const list = await callStatus(host, {});
    expect(list.missions?.items.find((item) => item.id === parent.mission_id)?.child_count).toBe(3);
    expect(
      list.missions?.items.find((item) => item.id === verify.mission_id)?.parent_id
    ).toBe(parent.mission_id);
  });

  it('全部子任务 done 后 aggregation allowed=true；父任务随即可收尾（读回与聚合门同一口径）', async () => {
    const host = makeHost();
    const manager = createMissionManager({ store });
    const parent = await callCreate(host, { title: '能收尾的大任务', auto_confirm: false });

    const result = await missionDecomposeTool.handler(
      {
        mission_id: parent.mission_id,
        children: [okChild('first'), okChild('second')],
      },
      host
    );
    const children = (result.structuredContent as { data: DecomposeData }).data.children;

    // 子任务分别经既有路径推进到 running，再由世界侧的完成链（task-service 同款入口）回报 done。
    for (const [index, child] of children.entries()) {
      host.dispatchCommand({
        type: 'mission.assign',
        missionId: child.mission_id,
        unitIds: [index === 0 ? 'unit_kimi' : 'unit_codex'],
      });
      host.dispatchCommand({
        type: 'mission.confirm',
        missionId: child.mission_id,
        decision: 'accept',
      });
      // @since task_1797009318241_10：完成任务先落待复核，复核后显式关单。
      manager.settleMission(child.mission_id);
      expect(manager.completeMission(child.mission_id)?.phase).toBe('done');
    }

    const status = await callStatus(host, { mission_id: parent.mission_id });
    const childPhases = (status.mission?.children ?? []).map((child) =>
      'phase' in child ? child.phase : 'missing'
    );
    expect(childPhases).toEqual(['done', 'done']);
    expect(status.mission?.aggregation).toEqual({
      allowed: true,
      reason: 'ok',
      incomplete_child_ids: [],
      cancelled_child_ids: [],
    });

    // 读回说 allowed，core 的父聚合验收门也放行 —— 同一份函数，不是两套口径。
    // （父任务走既有链到待复核：complete 只认 awaiting_review，MCP 没有也不该有"直接置完成"的后门。）
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: parent.mission_id,
      unitIds: ['unit_kimi'],
    });
    host.dispatchCommand({
      type: 'mission.confirm',
      missionId: parent.mission_id,
      decision: 'accept',
    });
    manager.settleMission(parent.mission_id);
    expect(manager.completeMission(parent.mission_id)?.phase).toBe('done');
  });

  it('cancelled 子单视为已结算：1 cancelled + 其余全 done ⇒ 聚合放行且显式单列（task_1797654725403_13 验收①）', async () => {
    const host = makeHost();
    // task_1797655185668_16（R3 修绿②的 id 撞号面）：本用例的 manager 只 settle/complete，
    //   不 mint id —— 但缺省 createId 是 `${prefix}_${Date.now()}_${++seq}` 且 seq 每实例从 0 起，
    //   与 runtime manager 同毫秒会撞出同 id 的**另一棵树**；钉死时钟从源头隔断（本用例无时间断言）。
    const manager = createMissionManager({ store, now: () => 1_700_000_000_000 });
    const parent = await callCreate(host, { title: '含叫停子单的大任务', auto_confirm: false });

    const result = await missionDecomposeTool.handler(
      {
        mission_id: parent.mission_id,
        children: [okChild('done-a'), okChild('done-b'), okChild('halted', { units: ['unit_kimi'] })],
      },
      host
    );
    const [a, b, halted] = (result.structuredContent as { data: DecomposeData }).data.children;

    // a / b 跑完；halted 叫停（cancelled 是合法终态：叫停 ≠ 还在办）。
    for (const child of [a, b]) {
      host.dispatchCommand({
        type: 'mission.assign',
        missionId: child.mission_id,
        unitIds: ['unit_kimi'],
      });
      host.dispatchCommand({
        type: 'mission.confirm',
        missionId: child.mission_id,
        decision: 'accept',
      });
      manager.settleMission(child.mission_id);
      manager.completeMission(child.mission_id);
    }
    host.dispatchCommand({ type: 'mission.cancel', missionId: halted.mission_id });

    // 聚合放行：cancelled 不挡门、也不混进 done —— 显式单列进 cancelled_child_ids。
    const settled = await callStatus(host, { mission_id: parent.mission_id });
    expect(settled.mission?.aggregation).toEqual({
      allowed: true,
      reason: 'ok',
      incomplete_child_ids: [],
      cancelled_child_ids: [halted.mission_id],
    });

    // 读回说放行，core 的父聚合验收门也放行 —— 同一份裁决函数，真 manager 链路收尾。
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: parent.mission_id,
      unitIds: ['unit_kimi'],
    });
    host.dispatchCommand({
      type: 'mission.confirm',
      missionId: parent.mission_id,
      decision: 'accept',
    });
    manager.settleMission(parent.mission_id);
    expect(manager.completeMission(parent.mission_id)?.phase).toBe('done');
  });

  it('superseded_by 回挂：cancelled 子单经替代单 done 收敛，读回投影 superseded_by 且聚合放行', async () => {
    const host = makeHost();
    // task_1797655185668_16（R3 修绿②的 id 撞号 flaky）：替代单由自建 manager mint，而缺省
    //   createId 是 `${prefix}_${Date.now()}_${++seq}` 且 **seq 每实例从 0 起** —— 与 runtime
    //   manager 同毫秒 mint ⇒ 父单与替代单同 id，status 按 id 查父任务查到平级替代单
    //   （无 decomposition ⇒ children 为 undefined ⇒ find(r1) undefined），读回的是另一棵树。
    //   同毫秒窗口是常态，三跑两红实证；钉死自建 manager 时钟错开，从源头隔断（本用例无时间断言）。
    const manager = createMissionManager({ store, now: () => 1_700_000_000_001 });
    const parent = await callCreate(host, { title: '返修回挂的任务', auto_confirm: false });

    const result = await missionDecomposeTool.handler(
      {
        mission_id: parent.mission_id,
        children: [okChild('r1', { units: ['unit_kimi'] }), okChild('stable', { units: ['unit_codex'] })],
      },
      host
    );
    const [r1, stable] = (result.structuredContent as { data: DecomposeData }).data.children;

    // stable 跑完；r1 叫停后按 R2 纪律立新单返修并跑完 —— 回挂指向替代单。
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: stable.mission_id,
      unitIds: ['unit_codex'],
    });
    host.dispatchCommand({
      type: 'mission.confirm',
      missionId: stable.mission_id,
      decision: 'accept',
    });
    manager.settleMission(stable.mission_id);
    manager.completeMission(stable.mission_id);
    host.dispatchCommand({ type: 'mission.cancel', missionId: r1.mission_id });
    const replacement = manager.createMission({ title: '返修替代单', unitIds: ['unit_kimi'] })!;
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: replacement.id,
      unitIds: ['unit_kimi'],
    });
    host.dispatchCommand({
      type: 'mission.confirm',
      missionId: replacement.id,
      decision: 'accept',
    });
    manager.settleMission(replacement.id);
    manager.completeMission(replacement.id);

    // 回挂标注走读侧消费面（写侧命令面另立一单）：直接给名册里的 r1 挂 supersededBy。
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        mission.id === r1.mission_id ? { ...mission, supersededBy: replacement.id } : mission,
      ),
    }));

    // 回挂收敛：替代单 done ⇒ r1 整条链收敛（既不挡门、也不进 cancelled_child_ids 分账 ——
    //   回挂子单按替代单相位结算，与 core 裁决版同源）；父任务随即可收尾。
    const status = await callStatus(host, { mission_id: parent.mission_id });
    expect(
      status.mission?.children?.find((child) => 'id' in child && child.id === r1.mission_id)
    ).toEqual(expect.objectContaining({ phase: 'cancelled', superseded_by: replacement.id }));
    expect(status.mission?.aggregation).toEqual({
      allowed: true,
      reason: 'ok',
      incomplete_child_ids: [],
      cancelled_child_ids: [],
    });

    // 读回说放行，core 的父聚合验收门也放行 —— 同一份裁决函数，真 manager 链路收尾。
    host.dispatchCommand({
      type: 'mission.assign',
      missionId: parent.mission_id,
      unitIds: ['unit_kimi'],
    });
    host.dispatchCommand({
      type: 'mission.confirm',
      missionId: parent.mission_id,
      decision: 'accept',
    });
    manager.settleMission(parent.mission_id);
    expect(manager.completeMission(parent.mission_id)?.phase).toBe('done');
  });

  it('无子任务的旧 mission：aggregation 恒 allowed=true、空数组；decomposition / children / parent_id 不出现', async () => {
    const host = makeHost();
    const created = await callCreate(host, { title: '普通任务', units: ['unit_kimi'] });

    const status = await callStatus(host, { mission_id: created.mission_id });
    expect(status.mission?.aggregation).toEqual({
      allowed: true,
      reason: 'ok',
      incomplete_child_ids: [],
      cancelled_child_ids: [],
    });
    expect(status.mission?.decomposition).toBeUndefined();
    expect(status.mission?.children).toBeUndefined();
    expect(status.mission?.parent_id).toBeUndefined();
    expect(status.mission?.instance_id).toBe('wsp_sandbox');

    const list = await callStatus(host, {});
    const item = list.missions?.items.find((entry) => entry.id === created.mission_id);
    expect(item?.child_count).toBeUndefined();
    expect(item?.parent_id).toBeUndefined();
  });
});

describe('stratix_mission_create 并发守卫（task_1797429837692_5）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    // 四个战场单位：给四条并发 lane 各一条独立单位，隔离 assign / confirm 的交叉变量
    // （守卫只盯「建单认领」这一环，不让单位占用噪声混进断言）。
    store = makeStore({
      units: [
        { id: 'unit_a', name: 'A', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
        { id: 'unit_b', name: 'B', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
        { id: 'unit_c', name: 'C', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex', online: true },
        { id: 'unit_d', name: 'D', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex', online: true },
      ],
    });
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * 挂一个「读任务结果有真实耗时」的桩 —— 与事故同形：create handler 在派发前有异步窗口
   * （readRecentDuplicateTasks 的 taskResults.list）。返回空 tasks：只借它的耗时，
   * 不喂任何重复样本（查重命中与否与本案无关，真 core 状态机不打桩）。
   */
  const stubTaskResults = (gate: Promise<void>, onEntered?: () => void): TaskResultService =>
    ({
      list: async () => {
        onEntered?.();
        await gate;
        return { tasks: [] };
      },
    }) as unknown as TaskResultService;

  it('并发四条 create（查重窗口在途）：四条全落库、回执 id 两两不同、title 与回执一一对应', async () => {
    const titles = ['并发守卫甲', '并发守卫乙', '并发守卫丙', '并发守卫丁'];
    const unitIds = ['unit_a', 'unit_b', 'unit_c', 'unit_d'];
    // 四路都带着同形事故窗口：派发前的查重读口各挂 20ms 真实耗时
    // （旧实现在这 20ms 里共享同一份旧快照，四条回执同一个 mission_id）。
    const hosts = titles.map((_title, i) => makeHost({ taskResults: stubTaskResults(delay(20)) }));

    const receipts = await Promise.all(
      hosts.map((host, i) => callCreate(host, { title: titles[i], units: [unitIds[i]] }))
    );

    // id 唯一性：四条回执两两不同（事故现场是四条回执同一个 mission_id）。
    const ids = receipts.map((receipt) => receipt.mission_id);
    expect(new Set(ids).size).toBe(4);

    // 回执与入参一一对应（旧实现里后三条回执的 title 被换成第一条的）。
    receipts.forEach((receipt, i) => expect(receipt.title).toBe(titles[i]));

    // 四条全部真实落库，且每条回执的 id 在库里就是同 title 的那条（认领没有张冠李戴）；
    // 全局 id 唯一性一并断言（同一毫秒内 core 靠序号区分，绝不互相覆盖）。
    const missions = store.getState().missions;
    const landedIds = missions.map((mission) => mission.id);
    expect(new Set(landedIds).size).toBe(landedIds.length);
    for (let i = 0; i < 4; i += 1) {
      const landed = missions.find((mission) => mission.id === ids[i]);
      expect(landed?.title).toBe(titles[i]);
    }
  });

  it('查重挂起期间他人先建成单：慢路恢复后拿到的是自己的新单，不把别人的认成自己的', async () => {
    let releaseProbe!: () => void;
    const probeEntered = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowHost = makeHost({ taskResults: stubTaskResults(gate, releaseProbe) });

    // 慢路先进查重异步窗口（挂在 taskResults.list 上），此刻世界态还是空的；
    // 快路趁机完整建成一条 —— 这正是事故里「共享旧快照」的时序。
    // 单位用本 describe 覆盖后的名册（unit_a..unit_d）——「名单为空」守卫在查重窗口之前，
    // 传了名册外单位会在进桩前就被拒，慢路根本挂不到 taskResults.list 上。
    const pendingSlow = callCreate(slowHost, { title: '慢路任务', units: ['unit_a'] });
    await probeEntered;
    const fast = await callCreate(makeHost(), { title: '快路任务', units: ['unit_b'] });
    release();
    const slow = await pendingSlow;

    expect(slow.mission_id).not.toBe(fast.mission_id);
    expect(slow.title).toBe('慢路任务');
    expect(fast.title).toBe('快路任务');

    // 两条各自落库、id 全局唯一，慢路的回执指回它自己那条（旧实现会指到快路那条）。
    const missions = store.getState().missions;
    const landedIds = missions.map((mission) => mission.id);
    expect(new Set(landedIds).size).toBe(landedIds.length);
    expect(missions.find((mission) => mission.id === fast.mission_id)?.title).toBe('快路任务');
    expect(missions.find((mission) => mission.id === slow.mission_id)?.title).toBe('慢路任务');
  });
});
