/**
 * 文件职责：S3 T4（task_1798476695694_22 · docs/design/mcp-surface-final-spec.md §6 组 5/6/7）的
 *   **接线级**守卫 —— 每一组至少一条用例穿过真实装配层（真 MCP server 信封出口 + 真域路由 +
 *   真相位机（@stratix-rts/task-engine）+ 真 core store），不接受纯函数单测冒充接线证据：
 *
 *   组 5 mission 挂起 / 恢复全链：stratix_mission 可逆挂起（host.missionLifecycle.suspendMission 直投，
 *     task_1798491435656_7 起域路由 suspend 键直达同一写面；halt 键保留旧面终态墓碑语义）→
 *     halted + 级联 hold 名下在办任务（pending 不动）→ resume 全链回原相位 +
 *     级联解冻 + 恢复检查点逐字 + 挂起审计检查点逐字 + haltPolicy 到点自动恢复（假时钟 sweep）。
 *   组 7 task 挂起 / 恢复：stratix_task hold（status 原值不动 + hold 留痕）→ completed → hold
 *     illegal_transition → hold-resume 回原态 → 重复挂起拒。
 *   组 6 goal.close：stratix_goal_close 关单 → aborted + close_summary 归档 → close 后
 *     propose / advance 全被 goal_not_climbing 拒。
 *
 * 输入：见各 describe 的夹具段。输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 相位机 / 信封出口 / 域路由 / lifecycle 写面 —— 一律走真实现（夹具只造假时钟与假盘）；
 *   2. 不改既有测试文件 —— 本文件只追加（既有钉子的同步在各自文件内做，见 s3-t1 / s3-t2）。
 *
 * @since task_1798476695694_22（S3 T4）。
 */

import { createGoalService } from '../../../app/services/goal-service';
import { emitCommand } from '../../../core/bus';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView } from '../../../core/types';
import * as fs from 'fs';
import * as path from 'path';

import { createCoreMcpHost } from '../context';
import { MCP_ERROR_CATALOG } from '../envelope';
import { createMissionLifecycleWriter } from '../hold-writer';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { DOMAIN_ROUTES_BY_TOOL } from '../tools/domain';
import type { JsonRpcResponse, McpHost, ToolCallResult } from '../types';

/* ────────────────────────── 常量与夹具（照抄 s3-t3-wiring 同款） ────────────────────────── */

const T0 = 1_700_000_000_000;
/** 本文件统一的外部 driver。 */
const DRIVER = 'external:zhaoye';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

type Structured = Record<string, unknown>;

function makeStore(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [],
    missions: [...missions],
    tasks: [...tasks],
  });
}

function makeMission(id: string, phase: MissionView['phase'], patch: Partial<MissionView> = {}): MissionView {
  return { id, title: `编组-${id}`, phase, unitIds: [], createdAt: T0, ...patch } as MissionView;
}

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_s3_t4',
    characterId: 'ch_kimi',
    prompt: '# 原任务\n把挂起面摸清',
    status: 'running',
    createdAt: T0,
    startedAt: T0 + 10,
    endedAt: null,
    output: '在跑的活儿',
    missionId: 'mission_a',
    timeoutMs: 600_000,
    priority: 'P1',
    ...patch,
  } as CharacterTask;
}

interface Context {
  readonly dataDir: string;
  readonly store: CoreStore;
}

/** 真 core 宿主（真 lifecycle 写面 = createCoreMcpHost 的缺省装配 + goal 服务）。 */
function makeHost(context: Context, overrides: Partial<McpHost> = {}): McpHost {
  const drivers = {
    authorize: (instanceId: string, driver: string): string | null =>
      instanceId === scopeOf(null) && driver === DRIVER ? null : 'driver 不活跃（夹具）',
  };
  const goalService = createGoalService({
    manager: { store: context.store },
    persistTask: () => { /* 测试里不落任务行 */ },
    dataDir: context.dataDir,
    logger: noopLogger,
  });
  return {
    ...createCoreMcpHost({
      store: context.store,
      dispatch: emitCommand,
      ...(drivers !== undefined ? { drivers: drivers as unknown as McpHost['drivers'] } : {}),
      defaultDriver: DRIVER,
      dataDir: context.dataDir,
    }),
    goalService,
    ...overrides,
  } as McpHost;
}

/** 主面 /mcp 的 server 装配 —— 与 index.ts 挂载行同一组选项（v3 信封出口开着）。 */
function makeMainFaceServer(host: McpHost): McpServer {
  return createMcpServer({
    host,
    registry: buildToolRegistry(DEFAULT_MCP_TOOLS),
    v3Envelope: true,
    v3EnvelopeScope: 'domain',
  });
}

let rpcSequence = 0;

async function callServer(server: McpServer, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolCallResult> {
  const response: JsonRpcResponse | null = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++rpcSequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null || !('result' in response)) throw new Error('期望 JSON-RPC 成功帧');
  return (response as { result: ToolCallResult }).result;
}

function structuredOf(result: ToolCallResult): Structured {
  return (result.structuredContent ?? {}) as Structured;
}

/** 域工具（v3 信封出口开着）把 data **展平在顶层** —— 读回读顶层。 */
function dataOf(result: ToolCallResult): Structured {
  return structuredOf(result);
}

/** 域工具失败在 v3 信封出口是 `code`（buildV3FailureEnvelope 的 v3 码）—— 读顶层。 */
function errorCodeOf(result: ToolCallResult): string {
  return String(structuredOf(result)['code'] ?? '');
}

/** 普通直调工具（goal_* 三件是独立注册工具，非域路由）走经典信封 —— 错误码在 error.code。 */
function legacyErrorCodeOf(result: ToolCallResult): string {
  return String((structuredOf(result)['error'] as { code?: string } | undefined)?.code ?? '');
}

/** 经域工具调一个 action（编排面的真实到达路径）。 */
function callDomain(server: McpServer, tool: 'stratix_task' | 'stratix_mission' | 'stratix_goal', action: string, args: Readonly<Record<string, unknown>> = {}): Promise<ToolCallResult> {
  return callServer(server, tool, { action, ...args });
}

/** 每个 describe 的标准夹具：真目录 + 真运行时，afterEach 收干净。 */
function useContext(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = []): { readonly get: () => Context } {
  let context: Context;
  let stopRuntime: () => void;
  beforeEach(() => {
    context = { dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t4-')), store: makeStore(missions, tasks) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });
  afterEach(() => {
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });
  return { get: () => context };
}

/* ══════════════════════════ 组 5：mission 挂起 / 恢复全链 ══════════════════════════ */

describe('S3 T4 组 5 · mission 挂起（suspend → halted）→ resume 全链 + 级联 + 超时自动恢复', () => {
  const ctx = useContext(
    [makeMission('mission_a', 'running')],
    [
      makeTask({ id: 'task_running', status: 'running', startedAt: T0 + 10 }),
      makeTask({ id: 'task_queued', status: 'queued', startedAt: null, endedAt: null, output: '' }),
      makeTask({ id: 'task_pending', status: 'queued', missionId: undefined, startedAt: null, endedAt: null, output: '' } as Partial<CharacterTask>),
    ],
  );

  it('① suspend（lifecycle 直投）：running → halted + 挂起审计检查点逐字 + 级联 hold（名下在办 held，域外任务不动）', () => {
    const host = makeHost(ctx.get());
    const outcome = host.missionLifecycle!.suspendMission({
      missionId: 'mission_a',
      reason: '等父会话回来',
      haltPolicy: { maxWaitSec: 60, onTimeout: 'resume' },
    });
    expect(outcome.ok).toBe(true);
    const mission = ctx.get().store.getState().missions.find((item) => item.id === 'mission_a')!;
    expect(mission.phase).toBe('halted');
    expect(mission.haltedAt).toBeDefined();
    expect(mission.haltPolicy).toEqual({ maxWaitSec: 60, onTimeout: 'resume' });
    expect(mission.haltedFrom).toBe('running');
    // 挂起审计检查点逐字（missionHaltedAuditNote 的固定文案，先记后迁 ⇒ 在履历第一格）。
    expect(mission.checkpoints?.some((checkpoint) =>
      checkpoint.note === '叫停（halted）：来源=mission-suspend；原因=等父会话回来；任务=-；操作者=driver')).toBe(true);
    // 级联：名下在办（running / queued）逐条 hold —— status 原值不动 + hold 留痕。
    const tasks = ctx.get().store.getState().tasks ?? [];
    const running = tasks.find((task) => task.id === 'task_running')!;
    expect(running.status).toBe('running');
    expect(running.hold?.previousStatus).toBe('running');
    expect(running.hold?.reason).toBe('等父会话回来');
    const queued = tasks.find((task) => task.id === 'task_queued')!;
    expect(queued.status).toBe('queued');
    expect(queued.hold?.previousStatus).toBe('queued');
    // 域外任务（不带 missionId）不动。
    expect(tasks.find((task) => task.id === 'task_pending')?.hold).toBeUndefined();
  });

  it('② resume（域路由 stratix_mission resume）：halted → running + 级联解冻 + 恢复检查点逐字', async () => {
    const host = makeHost(ctx.get());
    host.missionLifecycle!.suspendMission({ missionId: 'mission_a', reason: '先挂' });
    const server = makeMainFaceServer(host);
    const result = await callDomain(server, 'stratix_mission', 'resume', { mission_id: 'mission_a', reason: ' 继续干 ' });
    expect(result.isError).toBeFalsy();
    expect(dataOf(result)).toMatchObject({ mission_id: 'mission_a', action: 'resumed', phase: 'running' });
    const mission = ctx.get().store.getState().missions.find((item) => item.id === 'mission_a')!;
    expect(mission.phase).toBe('running');
    // 恢复检查点逐字（写面 resumeMission 的固定文案，trim 后的原因进正文）。
    expect(mission.checkpoints?.some((checkpoint) =>
      checkpoint.note === '挂起恢复（resume）：回到=running；原因=继续干；任务=-；操作者=driver')).toBe(true);
    // 挂起三键清账（旧账不泄给下一次挂起）。
    expect(mission.haltedAt).toBeUndefined();
    expect(mission.haltPolicy).toBeUndefined();
    expect(mission.haltedFrom).toBeUndefined();
    // 级联解冻：hold 在位的任务逐条清账回原态。
    const tasks = ctx.get().store.getState().tasks ?? [];
    expect(tasks.find((task) => task.id === 'task_running')?.hold).toBeUndefined();
    expect(tasks.find((task) => task.id === 'task_running')?.status).toBe('running');
    expect(tasks.find((task) => task.id === 'task_queued')?.hold).toBeUndefined();
  });

  it('③ 超时自动恢复（假时钟 sweep）：到点的那拍 resume，没到点不动；非 resume 策略不裁决', () => {
    const clock = { now: T0 + 50_000 };
    // lifecycle 写面整体换假时钟装配（suspend 的 haltedAt 与 sweep 的 now 同一把尺）。
    const host = makeHost(ctx.get(), {
      missionLifecycle: createMissionLifecycleWriter({ store: ctx.get().store, now: () => clock.now }),
    });
    host.missionLifecycle!.suspendMission({
      missionId: 'mission_a',
      haltPolicy: { maxWaitSec: 30, onTimeout: 'resume' },
      source: 'session-interrupt',
    });
    // 没到点：sweep 不动。
    clock.now += 29_000;
    expect(host.missionLifecycle!.sweepHaltTimeouts(clock.now)).toEqual([]);
    expect(ctx.get().store.getState().missions.find((item) => item.id === 'mission_a')!.phase).toBe('halted');
    // 到点：自动恢复，回原相位。
    clock.now += 2_000;
    expect(host.missionLifecycle!.sweepHaltTimeouts(clock.now)).toEqual(['mission_a']);
    const mission = ctx.get().store.getState().missions.find((item) => item.id === 'mission_a')!;
    expect(mission.phase).toBe('running');
    // 恢复检查点带自动恢复原因。
    expect(mission.checkpoints?.some((checkpoint) => checkpoint.note.includes('挂起超时自动恢复'))).toBe(true);
  });

  it('④ 拒绝显式化：resume 非 halted 拒 illegal_transition；不存在拒 mission_not_found；旧 halt 语义逐字不动', async () => {
    const host = makeHost(ctx.get());
    const server = makeMainFaceServer(host);
    // running（未挂起）→ resume 拒。
    const illegal = await callDomain(server, 'stratix_mission', 'resume', { mission_id: 'mission_a' });
    expect(illegal.isError).toBe(true);
    expect(errorCodeOf(illegal)).toBe('invalid_transition');
    // 不存在 → mission_not_found。
    const missing = await callDomain(server, 'stratix_mission', 'resume', { mission_id: 'mission_x' });
    expect(missing.isError).toBe(true);
    expect(errorCodeOf(missing)).toBe('not_found');
    // 旧 halt（cancelled 墓碑）逐字不动：running 走 halt → cancelled。
    const halted = await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_mission', 'halt', { missionId: 'mission_a', reason: '旧语义核对' });
    expect(dataOf(halted)).toMatchObject({ phase: 'cancelled', halted: true });
  });

  it('⑤ events（域路由 stratix_mission events）：只回挂起插曲行，since 过滤生效；mission_not_found 如实', async () => {
    // 检查点时间戳 = core 盖章的 Date.now() —— 同拍两次 append 可能同毫秒，假时钟拉开两拍。
    const clock = { now: T0 + 50_000 };
    const host = makeHost(ctx.get(), {
      missionLifecycle: createMissionLifecycleWriter({ store: ctx.get().store, now: () => clock.now }),
    });
    host.missionLifecycle!.suspendMission({ missionId: 'mission_a', reason: '第一拍' });
    clock.now += 5_000;
    host.missionLifecycle!.resumeMission('mission_a', { reason: '第二拍' });
    const server = makeMainFaceServer(host);
    const result = await callDomain(server, 'stratix_mission', 'events', { mission_id: 'mission_a' });
    expect(result.isError).toBeFalsy();
    const events = dataOf(result)['events'] as readonly Structured[];
    expect(events).toHaveLength(2);
    expect(String(events[0]!['note'])).toContain('叫停（halted）：来源=mission-suspend');
    expect(String(events[1]!['note'])).toContain('挂起恢复（resume）：回到=running');
    // since 过滤：只要恢复那行。
    const firstAt = events[0]!['at'] as number;
    const filtered = await callDomain(server, 'stratix_mission', 'events', { mission_id: 'mission_a', since: firstAt + 1 });
    expect((dataOf(filtered)['events'] as readonly Structured[])).toHaveLength(1);
    // 缺席钉：不存在回 mission_not_found。
    const missing = await callDomain(server, 'stratix_mission', 'events', { mission_id: 'mission_x' });
    expect(missing.isError).toBe(true);
    expect(errorCodeOf(missing)).toBe('not_found');
  });

  it('⑥ suspend（域路由 stratix_mission suspend，task_1798491435656_7 补齐的工具面入口）：running → halted + 挂起审计检查点 + 级联 hold + halt_policy 透传', async () => {
    const host = makeHost(ctx.get());
    const server = makeMainFaceServer(host);
    const result = await callDomain(server, 'stratix_mission', 'suspend', {
      mission_id: 'mission_a',
      reason: ' 等父会话回来 ',
      halt_policy: { max_wait_sec: 60, on_timeout: 'resume' },
    });
    expect(result.isError).toBeFalsy();
    expect(dataOf(result)).toMatchObject({
      mission_id: 'mission_a',
      action: 'suspended',
      previous_phase: 'running',
      phase: 'halted',
      halted_at: expect.any(Number),
      halt_policy: { max_wait_sec: 60, on_timeout: 'resume' },
      tasks_held: 2,
    });
    const mission = ctx.get().store.getState().missions.find((item) => item.id === 'mission_a')!;
    expect(mission.phase).toBe('halted');
    expect(mission.haltedFrom).toBe('running');
    expect(mission.haltedAt).toBeDefined();
    expect(mission.haltPolicy).toEqual({ maxWaitSec: 60, onTimeout: 'resume' });
    // 挂起审计检查点逐字（先记后迁 ⇒ 在履历里；缺省来源 = mission-suspend，不是旧 halt 的 mission-halt）。
    expect(mission.checkpoints?.some((checkpoint) =>
      checkpoint.note === '叫停（halted）：来源=mission-suspend；原因=等父会话回来；任务=-；操作者=driver')).toBe(true);
    // 级联：名下在办逐条 hold（status 原值不动）；域外任务（不带 missionId）不动。
    const tasks = ctx.get().store.getState().tasks ?? [];
    expect(tasks.find((task) => task.id === 'task_running')?.status).toBe('running');
    expect(tasks.find((task) => task.id === 'task_running')?.hold?.reason).toBe('等父会话回来');
    expect(tasks.find((task) => task.id === 'task_queued')?.hold).toBeDefined();
    expect(tasks.find((task) => task.id === 'task_pending')?.hold).toBeUndefined();
  });

  it('⑦ 全链穿真实装配层（缺口 A 钉子）：suspend（域路由）→ resume（域路由）→ events 读回挂起 / 恢复行；旧 halt 墓碑语义逐字不动', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const suspended = await callDomain(server, 'stratix_mission', 'suspend', { mission_id: 'mission_a', reason: '先挂' });
    expect(suspended.isError).toBeFalsy();
    expect(dataOf(suspended)).toMatchObject({ mission_id: 'mission_a', action: 'suspended', phase: 'halted' });
    const resumed = await callDomain(server, 'stratix_mission', 'resume', { mission_id: 'mission_a', reason: '续跑' });
    expect(resumed.isError).toBeFalsy();
    expect(dataOf(resumed)).toMatchObject({ mission_id: 'mission_a', action: 'resumed', phase: 'running' });
    const events = await callDomain(server, 'stratix_mission', 'events', { mission_id: 'mission_a' });
    expect(events.isError).toBeFalsy();
    const rows = dataOf(events)['events'] as readonly Structured[];
    expect(rows).toHaveLength(2);
    expect(String(rows[0]!['note'])).toContain('叫停（halted）：来源=mission-suspend；原因=先挂');
    expect(String(rows[1]!['note'])).toContain('挂起恢复（resume）：回到=running');
    // 旧 halt（cancelled 终态墓碑）语义与签名逐字不动：同一域入口的 halt 照旧走墓碑。
    const tombstone = await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_mission', 'halt', { missionId: 'mission_a', reason: '旧语义核对' });
    expect(dataOf(tombstone)).toMatchObject({ phase: 'cancelled', halted: true });
  });
});

/* ══════════════════════════ 组 7：task 挂起 / 恢复 ══════════════════════════ */

describe('S3 T4 组 7 · task hold（status 原值不动 + hold 留痕）→ hold-resume 回原态', () => {
  const ctx = useContext([], [makeTask({ id: 'task_hold_me', status: 'running' })]);

  it('① hold：status 原值不动 + hold 账在位（previous_status / held_at / reason）；hold-resume 清账回原态', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const held = await callDomain(server, 'stratix_task', 'hold', { task_id: 'task_hold_me', reason: ' 等料 ' });
    expect(held.isError).toBeFalsy();
    expect(dataOf(held)).toMatchObject({
      task_id: 'task_hold_me',
      action: 'held',
      status: 'running',
      hold: { held_at: expect.any(Number), previous_status: 'running', reason: '等料' },
    });
    const storeTask = (ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_hold_me')!;
    expect(storeTask.status).toBe('running');
    expect(storeTask.hold?.reason).toBe('等料');

    const resumed = await callDomain(server, 'stratix_task', 'resume', { task_id: 'task_hold_me' });
    expect(resumed.isError).toBeFalsy();
    expect(dataOf(resumed)).toMatchObject({ task_id: 'task_hold_me', action: 'hold-resumed', status: 'running' });
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_hold_me')?.hold).toBeUndefined();
  });

  it('② 拒绝显式化：completed → hold 是 illegal_transition；没挂起过 → resume 拒；不存在 → task_not_found', async () => {
    const store = ctx.get().store;
    store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task) =>
        task.id === 'task_hold_me' ? { ...task, status: 'completed' as const, endedAt: T0 + 99, output: '干完了' } : task),
    }));
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const terminal = await callDomain(server, 'stratix_task', 'hold', { task_id: 'task_hold_me' });
    expect(terminal.isError).toBe(true);
    expect(errorCodeOf(terminal)).toBe('invalid_transition');
    const missing = await callDomain(server, 'stratix_task', 'hold', { task_id: 'task_nope' });
    expect(missing.isError).toBe(true);
    expect(errorCodeOf(missing)).toBe('not_found');
    // 恢复回 running 再测「没挂起过 → resume 拒」。
    store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task) =>
        task.id === 'task_hold_me' ? { ...task, status: 'running' as const, endedAt: null } : task),
    }));
    const neverHeld = await callDomain(server, 'stratix_task', 'resume', { task_id: 'task_hold_me' });
    expect(neverHeld.isError).toBe(true);
    expect(errorCodeOf(neverHeld)).toBe('invalid_transition');
  });

  it('③ 重复挂起拒（hold 在位再 hold 是 illegal_transition）', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    expect((await callDomain(server, 'stratix_task', 'hold', { task_id: 'task_hold_me' })).isError).toBeFalsy();
    const again = await callDomain(server, 'stratix_task', 'hold', { task_id: 'task_hold_me', reason: '第二次' });
    expect(again.isError).toBe(true);
    expect(errorCodeOf(again)).toBe('invalid_transition');
  });
});

/* ══════════════════════════ 组 6：goal.close ══════════════════════════ */

describe('S3 T4 组 6 · goal.close：关单落既有 aborted + close_summary 归档 + close 后 propose/advance 拒', () => {
  const GOAL = { text: '爬山的改写方向', version: 2, phase: 'climbing', maxRounds: 5, round: 3, bestScore: 60 };
  const ctx = useContext([], [makeTask({ id: 'task_goal', status: 'running', goal: GOAL } as Partial<CharacterTask>)]);

  it('① close：phase=aborted、text 归位任务指令原文、close_summary 存档；回执带 goal 快照与 poll', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const closed = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_goal', summary: ' 目标砍掉了，改写方向存档 ' });
    expect(closed.isError).toBeFalsy();
    const data = dataOf(closed);
    expect(data).toMatchObject({ task_id: 'task_goal', action: 'closed', summary: '目标砍掉了，改写方向存档' });
    const goal = data['goal'] as Structured;
    expect(goal['phase']).toBe('aborted');
    expect(goal['text']).toBe('# 原任务\n把挂起面摸清');
    expect(goal['close_summary']).toBe('目标砍掉了，改写方向存档');
    // 轮次 / 最优分保留（爬过几轮是事实）。
    expect(goal['round']).toBe(3);
    expect(goal['best_score']).toBe(60);
    // store 快照同步。
    const storeGoal = (ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_goal')!.goal!;
    expect(storeGoal.phase).toBe('aborted');
    expect(storeGoal.closeSummary).toBe('目标砍掉了，改写方向存档');
    // 关单轨迹行落盘（score=0 / accepted=false）—— appendTrail 是 fire-and-forget ⇒ 轮询等它落。
    const trailFile = path.join(ctx.get().dataDir, 'task-artifacts', 'task_goal', 'goal-trail.jsonl');
    let lines: string[] = [];
    for (let waited = 0; waited < 2_000; waited += 25) {
      lines = fs.existsSync(trailFile)
        ? fs.readFileSync(trailFile, 'utf8').split('\n').filter((line) => line.trim().length > 0)
        : [];
      if (lines.length > 0) break;
      // 让出事件循环（appendTrail 是 async fs —— 阻塞等待反而饿死它）。
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(lines.length).toBeGreaterThan(0);
    const last = JSON.parse(lines[lines.length - 1]!) as Structured;
    expect(last).toMatchObject({ round: 3, goalVersion: 2, score: 0, accepted: false, verdict: '目标砍掉了，改写方向存档' });
  });

  it('② close 后 propose / advance 全被 goal_not_climbing 拒（aborted 不是 climbing，既有闸零改动生效）', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    expect((await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_goal' })).isError).toBeFalsy();
    const propose = await callServer(server, 'stratix_goal_propose', { task_id: 'task_goal', proposed_text: '换个方向爬' });
    expect(propose.isError).toBe(true);
    expect(legacyErrorCodeOf(propose)).toBe('goal_not_climbing');
    // advance 先装证据再过 climbing 闸 —— 给一份真 gates.json（passed:true）让闸的裁决（不是
    //   「证据读不了」）成为回执：goal 已 aborted ⇒ goal_not_climbing。
    const gatesFile = path.join(ctx.get().dataDir, 'gates.json');
    fs.writeFileSync(gatesFile, JSON.stringify({ passed: true }), 'utf8');
    const advance = await callServer(server, 'stratix_goal_advance', { task_id: 'task_goal', gate_result_ref: gatesFile });
    expect(advance.isError).toBe(true);
    expect(legacyErrorCodeOf(advance)).toBe('goal_not_climbing');
    // 重复关单也拒（幂等拒绝，不报成功）。
    const again = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_goal' });
    expect(again.isError).toBe(true);
    expect(errorCodeOf(again)).toBe('invalid_transition');
  });

  it('③ 不存在的任务 / 没有 goal 的任务 → goal_not_found', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const missing = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_nope' });
    expect(missing.isError).toBe(true);
    expect(errorCodeOf(missing)).toBe('not_found');
    ctx.get().store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task) => (task.id === 'task_goal' ? { ...task, goal: undefined } : task)),
    }));
    const noGoal = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_goal' });
    expect(noGoal.isError).toBe(true);
    expect(errorCodeOf(noGoal)).toBe('not_found');
  });
});

/* ══════════════════════════ 组 8：goal.attach（发版验收缺口 B · task_1798493815034_10） ══════════════════════════ */

describe('缺口 B · goal.attach：挂 goal → climbing → close 全链（穿真实装配层；判据与 CLI `stratix goal set` 同源）', () => {
  const ctx = useContext([], [makeTask({ id: 'task_fresh', status: 'running' })]);

  it('① attach：无 goal 任务挂上 goal（v1 / climbing / round 0 / best_score null；max_rounds 缺省 5）', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const attached = await callDomain(server, 'stratix_goal', 'attach', {
      task_id: 'task_fresh',
      text: '  把发版验收缺口 B 收口  ',
    });
    expect(attached.isError).toBeFalsy();
    const data = dataOf(attached);
    expect(data).toMatchObject({ task_id: 'task_fresh', action: 'attached' });
    // 缺省面 compact 投影丢 null 键 ⇒ best_score 占位不出现（「没有」与不写等价）；
    //   起点 bestScore=null 钉在 store 快照断言里（goalViewOf 原样带出，debug 面可取回）。
    expect(data['goal']).toMatchObject({
      text: '把发版验收缺口 B 收口',
      version: 1,
      phase: 'climbing',
      max_rounds: 5,
      round: 0,
    });
    // store 快照同步（camelCase 同形）。
    const storeGoal = (ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_fresh')!.goal!;
    expect(storeGoal).toMatchObject({ text: '把发版验收缺口 B 收口', version: 1, phase: 'climbing', maxRounds: 5, round: 0, bestScore: null });
    // 任务相位不动（goal.phase 是 goal 自己的字段）。
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_fresh')!.status).toBe('running');
    // max_rounds 显式生效见 ②；越上界的 999 在 schema 门（maximum:50）先被拦 —— 经典 invalid_arguments
    // 不在 v3 五码映射表内 ⇒ 原样透传（经典信封 error.code），这正是「域面逐 action 门 = 旧工具门」的实证。
    const capped = await callDomain(server, 'stratix_goal', 'attach', {
      task_id: 'task_fresh',
      text: '还没挂上就会先被 already_climbing 拒，这条不成立',
      max_rounds: 999,
    });
    expect(capped.isError).toBe(true);
    expect(legacyErrorCodeOf(capped)).toBe('invalid_arguments');
  });

  it('② attach 全链：挂 goal → stratix_goal close → aborted + close_summary + 轨迹行 score=0 → propose/advance 被既有闸拒 → 重挂（终态是新一轮起点）', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    // 挂（max_rounds=2 显式生效）。
    const attached = await callDomain(server, 'stratix_goal', 'attach', {
      task_id: 'task_fresh',
      text: '全链爬一轮再关',
      max_rounds: 2,
    });
    expect(attached.isError).toBeFalsy();
    expect(dataOf(attached)['goal']).toMatchObject({ version: 1, phase: 'climbing', max_rounds: 2 });
    // v3 具名主键桥接：goal.attach → taskId。
    expect(dataOf(attached)['taskId']).toBe('task_fresh');
    expect(String(dataOf(attached)['state'])).toBe('climbing');
    // close：aborted + 归档。
    const closed = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_fresh', summary: '换目标重爬' });
    expect(closed.isError).toBeFalsy();
    expect(dataOf(closed)['goal']).toMatchObject({ phase: 'aborted', close_summary: '换目标重爬' });
    // 轨迹行落盘（score=0 / accepted=false）—— appendTrail 是 fire-and-forget ⇒ 轮询等它落。
    const trailFile = path.join(ctx.get().dataDir, 'task-artifacts', 'task_fresh', 'goal-trail.jsonl');
    let lines: string[] = [];
    for (let waited = 0; waited < 2_000; waited += 25) {
      lines = fs.existsSync(trailFile)
        ? fs.readFileSync(trailFile, 'utf8').split('\n').filter((line) => line.trim().length > 0)
        : [];
      if (lines.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.parse(lines[lines.length - 1]!) as Structured).toMatchObject({
      round: 0,
      goalVersion: 1,
      score: 0,
      accepted: false,
      verdict: '换目标重爬',
    });
    // close 后 propose / advance 全被 goal_not_climbing 拒（既有闸，零改动生效）。
    const propose = await callServer(server, 'stratix_goal_propose', { task_id: 'task_fresh', proposed_text: '换个方向' });
    expect(propose.isError).toBe(true);
    expect(legacyErrorCodeOf(propose)).toBe('goal_not_climbing');
    const gatesFile = path.join(ctx.get().dataDir, 'gates.json');
    fs.writeFileSync(gatesFile, JSON.stringify({ passed: true }), 'utf8');
    const advance = await callServer(server, 'stratix_goal_advance', { task_id: 'task_fresh', gate_result_ref: gatesFile });
    expect(advance.isError).toBe(true);
    expect(legacyErrorCodeOf(advance)).toBe('goal_not_climbing');
    // 终态 goal（aborted）是新一轮爬山的合法起点：重挂回 v1 / climbing（round / bestScore 清零重来）。
    const reattached = await callDomain(server, 'stratix_goal', 'attach', {
      task_id: 'task_fresh',
      text: '重新出发的方向',
      max_rounds: 3,
    });
    expect(reattached.isError).toBeFalsy();
    // compact 丢 null 键：best_score 占位不出现（起点清零钉在 goal.round=0 与 version=1）。
    expect(dataOf(reattached)['goal']).toMatchObject({
      text: '重新出发的方向',
      version: 1,
      phase: 'climbing',
      max_rounds: 3,
      round: 0,
    });
  });

  it('③ 拒绝显式化：climbing 再 attach 是 illegal_transition；不存在的任务 → not_found；无 goal 任务 close 仍 not_found', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    // 本 describe 每个用例都是新夹具（useContext 的 beforeEach/afterEach）—— task_fresh 起步无 goal：
    //   先挂一条，再对 climbing 的 goal 再 attach，钉「不偷偷覆盖爬到一半的目标」。
    const first = await callDomain(server, 'stratix_goal', 'attach', { task_id: 'task_fresh', text: '重新出发的方向' });
    expect(first.isError).toBeFalsy();
    const again = await callDomain(server, 'stratix_goal', 'attach', {
      task_id: 'task_fresh',
      text: '想偷偷覆盖',
    });
    expect(again.isError).toBe(true);
    expect(errorCodeOf(again)).toBe('invalid_transition');
    const details = dataOf(again)['details'] as Structured | undefined;
    // v3 失败信封只带五码 + message + 附件通道，不透传 details ⇒ 完整 details 断言走经典面（见 ④）。
    expect(details).toBeUndefined();
    // 既有 goal 未被覆盖。
    expect((ctx.get().store.getState().tasks ?? []).find((task) => task.id === 'task_fresh')!.goal!.text).toBe('重新出发的方向');
    // 不存在的任务 → not_found（v3 五码投影；经典信封同码 goal_not_found）。
    const missing = await callDomain(server, 'stratix_goal', 'attach', { task_id: 'task_ghost', text: '没有这条任务' });
    expect(missing.isError).toBe(true);
    expect(errorCodeOf(missing)).toBe('not_found');
    // 无 goal 任务 close 仍 not_found（缺口 B 前的既有闸逐字不动）。
    ctx.get().store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task) => (task.id === 'task_fresh' ? { ...task, goal: undefined } : task)),
    }));
    const noGoalClose = await callDomain(server, 'stratix_goal', 'close', { task_id: 'task_fresh' });
    expect(noGoalClose.isError).toBe(true);
    expect(errorCodeOf(noGoalClose)).toBe('not_found');
  });

  it('④ 文本门：空白文本 schema 门先拦（invalid_arguments，经典信封同码透传）；errors 声明全在附录 A 目录', async () => {
    const server = makeMainFaceServer(makeHost(ctx.get()));
    const blank = await callDomain(server, 'stratix_goal', 'attach', { task_id: 'task_fresh', text: '   ' });
    expect(blank.isError).toBe(true);
    // 经典 invalid_arguments 不在 v3 五码映射表 ⇒ 原样透传（经典信封 error.code）。
    expect(legacyErrorCodeOf(blank)).toBe('invalid_arguments');
    // 本件声明的错误码必须都在附录 A 目录（悬空的码 = 客户端查不到元数据）。
    const tool = DOMAIN_ROUTES_BY_TOOL['stratix_goal']['attach'];
    expect(tool).toBeDefined();
    expect(tool?.domain).toBe('goal');
    expect(tool?.verb).toBe('attach');
    for (const code of tool?.errors ?? []) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
  });
});
