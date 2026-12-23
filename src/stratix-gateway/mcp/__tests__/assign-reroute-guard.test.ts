/**
 * 文件职责：**按池均衡改道的授权闸**（@since task_1798051473178_18）。
 *
 * 四条钉子：
 *   ① 点名角色在办达上限 ⇒ **缺省拒收**（零副作用：不建任务、不占 driver），错误带占用明细；
 *   ② 编组 units 钉死点名角色 ⇒ **一律拒绝改道**（allow_reroute 也不作例外）；
 *   ③ 显式 opt-in（allow_reroute=true）⇒ 仍走均衡改道，回执**第一行**明示「点名 X 已改道到 Y」；
 *   ④ 改道落点防呆：熔断 / **显式事故标记**的车道不入候选（2026-12-24 dsh 秒死第三案）。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand + createCoreMcpHost，不打桩 core）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单与相位回退都要真过一遍状态机；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView, WorldState } from '../../../core/types';
import type { TaskRateLimitSnapshot } from '../../../app/services/task-service';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskAssignTool } from '../tools/task';
import type { McpHost } from '../types';

const MISSION_ID = 'mission_1798051473178_18_units';
const INSTANCE = 'wsp_sandbox';

/**
 * 角色：点名角色（kimi）+ 同池备选（kimi）+ 跨池角色（claude-code）。
 * why 两个 kind：均衡选路先找「别的池」（claude-code）再回落同池（kimi）——
 *   跨池角色排在别的池 ⇒ 把它标成事故车道并排除后，落点才回落到同池备选
 *   （钉死「事故车道不入候选」：同一份事实，去掉它 ⇒ 落点换人）。
 */
const CHARACTERS = [
  { id: 'ch_named', name: '点名角色', persona: '名', level: 3, experience: 30, agentKind: 'kimi' },
  { id: 'ch_other', name: '同池备选', persona: '备', level: 3, experience: 30, agentKind: 'kimi' },
  { id: 'ch_otherpool', name: '跨池角色', persona: '跨', level: 3, experience: 30, agentKind: 'claude-code' },
];

function makeStore(patch: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: CHARACTERS as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/claude' },
    ],
    units: [
      { id: 'unit_named', name: '点名角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_named', online: true },
      { id: 'unit_other', name: '备选角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_other', online: true },
      { id: 'unit_otherpool', name: '跨池角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_otherpool', online: true },
    ],
    tasks: [],
    missions: [],
    ...patch,
  } as unknown as Parameters<typeof createStore>[0]);
}

/** 编组任务：units 钉死点名角色（units 是合同的一部分）。 */
function missionView(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: MISSION_ID,
    title: '改道授权闸夹具',
    phase: 'running',
    unitIds: ['unit_named'],
    createdAt: 1,
    instanceId: INSTANCE,
    ...patch,
  } as unknown as MissionView;
}

function taskOf(id: string, characterId: string, status: CharacterTask['status'], missionId: string | null): CharacterTask {
  return {
    id,
    characterId,
    prompt: `活儿 ${id}`,
    status,
    createdAt: 1,
    startedAt: status === 'running' ? 2 : null,
    endedAt: null,
    output: '',
    missionId,
    instanceId: INSTANCE,
  } as unknown as CharacterTask;
}

async function assignCall(host: McpHost, args: Record<string, unknown>) {
  return taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

/** 点名角色满载（两条排队 = 深度上限 2）⇒ 触发均衡改道面。 */
function busyStore(patch: Partial<WorldState> = {}): CoreStore {
  return makeStore({
    missions: [],
    tasks: [
      taskOf('task_q1', 'ch_named', 'queued', null),
      taskOf('task_q2', 'ch_named', 'queued', null),
    ],
    ...patch,
  });
}

/** 通道观察态 = 「疑似永久不可用」（显式事故标记）：挪过去必被受理门拒。 */
function incidentLaneSnapshot(): TaskRateLimitSnapshot {
  const now = 1_700_000_000_000;
  return {
    quotaGroups: [],
    channels: [
      {
        key: 'claude-code',
        kinds: ['claude-code'],
        view: {
          status: 'closed',
          cooldownUntil: 0,
          failures: 0,
          quotaFailures: 0,
          generation: 1,
          restored: false,
          observation: 'unavailable',
          nextHeartbeatAt: 0,
          heartbeatFailures: 5,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: false,
          unavailable: true,
        },
      },
    ],
    now,
  } as unknown as TaskRateLimitSnapshot;
}

/** 记 driver 授权调用的探针宿主（证明拒收发生在 driver 闸**之前** ⇒ 不占 driver）。 */
function withDriverSpy(host: McpHost): { host: McpHost; authorizeCalls: () => number } {
  let calls = 0;
  const wrapped = Object.assign(Object.create(host) as McpHost, {
    drivers: {
      authorize: () => {
        calls += 1;
        return null;
      },
    },
  });
  return { host: wrapped, authorizeCalls: () => calls };
}

describe('按池均衡改道的授权闸（task_1798051473178_18）', () => {
  it('① 点名满上限 ⇒ 缺省拒收（零副作用：不建任务、不占 driver；错误带占用明细）', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const { host: probed, authorizeCalls } = withDriverSpy(host);

      let thrown: McpToolError | null = null;
      try {
        await assignCall(probed, {
          character: 'ch_named',
          prompt: '缺省拒收的派单',
        });
      } catch (error) {
        thrown = error as McpToolError;
      }

      // 拒收形态：错误码沿用 invalid_arguments（不新增错误码）；机器码在 details.reason。
      expect(thrown).not.toBeNull();
      expect(thrown?.code).toBe('invalid_arguments');
      expect(thrown?.details?.reason).toBe('reroute_rejected');
      expect(thrown?.details?.requested_character).toBe('ch_named');
      expect(thrown?.details?.landed_character).toBeNull();
      expect(thrown?.details?.limit).toBe(2);
      // 占用明细：点名「谁占着」（id + 状态 + 理由）。
      const occupants = (thrown?.details?.occupants ?? []) as ReadonlyArray<{ id: string; status: string }>;
      expect(occupants.map((item) => item.id)).toEqual(['task_q1', 'task_q2']);
      expect(occupants.every((item) => item.status === 'queued')).toBe(true);
      // 消息里也点名占用者（派单方不用翻 details 就知道等谁）。
      expect(thrown?.message ?? '').toContain('task_q1');
      // 零副作用：不建任务、不动既有在办任务。
      expect(store.getState().tasks ?? []).toHaveLength(2);
      expect((store.getState().tasks ?? []).filter((task) => task.prompt === '缺省拒收的派单')).toHaveLength(0);
      // 零副作用：不占 driver（拒收发生在 driver 授权闸之前 ⇒ authorize 一次都没被调用）。
      expect(authorizeCalls()).toBe(0);
    } finally {
      stopRuntime();
    }
  });

  it('② units 钉死点名角色 ⇒ 一律拒绝改道（allow_reroute 也不作例外）', async () => {
    const store = busyStore({ missions: [missionView()] });
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });

      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_named',
          prompt: 'units 钉死 ⇒ 不许改道',
          mission_id: MISSION_ID,
          allow_reroute: true,
        });
      } catch (error) {
        thrown = error as McpToolError;
      }

      expect(thrown).not.toBeNull();
      expect(thrown?.code).toBe('invalid_arguments');
      expect(thrown?.details?.reason).toBe('reroute_blocked_by_mission_units');
      expect(thrown?.details?.mission_id).toBe(MISSION_ID);
      expect(thrown?.details?.landed_character).toBeNull();
      // 零副作用：没建单，也没落到别的角色身上。
      expect((store.getState().tasks ?? []).filter((task) => task.prompt === 'units 钉死 ⇒ 不许改道')).toHaveLength(0);
      expect((store.getState().tasks ?? []).every((task) => task.characterId === 'ch_named')).toBe(true);
    } finally {
      stopRuntime();
    }
  });

  it('③ 显式 opt-in（allow_reroute=true）⇒ 仍走均衡改道，回执第一行明示「点名 X 已改道到 Y」', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const result = (await assignCall(host, {
        character: 'ch_named',
        prompt: '显式授权 ⇒ 改道',
        allow_reroute: true,
      })) as { structuredContent?: { data?: Record<string, unknown> } };
      const data = result.structuredContent?.data ?? {};

      // 回执**第一行**：明示点名 X 已改道到 Y（不是埋在长回执中部）。
      const notice = data.reroute_notice;
      expect(typeof notice).toBe('string');
      expect(notice as string).toContain('点名「点名角色」已改道到「跨池角色」');
      // 回执第一把键就是它（JSON 序列化时排在最前）。
      expect(Object.keys(data)[0]).toBe('reroute_notice');
      // 既有的改道三字段照旧在（不回退既有回执形状）。
      expect(data.requested_character).toBe('ch_named');
      expect(data.landed_character).toBe('ch_otherpool');
      expect(typeof data.reroute_reason).toBe('string');
      // 落点确实是改道后的那个角色。
      const created = (store.getState().tasks ?? []).filter((task) => task.prompt === '显式授权 ⇒ 改道');
      expect(created[0]?.characterId).toBe('ch_otherpool');
    } finally {
      stopRuntime();
    }
  });

  it('④ 显式事故标记的车道不入候选 ⇒ 改道落到健康的同池角色（不是事故车道）', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        rateLimitSnapshot: () => incidentLaneSnapshot(),
      });
      const result = (await assignCall(host, {
        character: 'ch_named',
        prompt: '事故车道不得入选',
        allow_reroute: true,
      })) as { structuredContent?: { data?: Record<string, unknown> } };
      const data = result.structuredContent?.data ?? {};

      // 事故车道（claude-code，观察态=疑似永久不可用）不作落点 ⇒ 回落同池备选。
      expect(data.landed_character).toBe('ch_other');
      const created = (store.getState().tasks ?? []).filter((task) => task.prompt === '事故车道不得入选');
      expect(created[0]?.characterId).toBe('ch_other');
      // 留痕：排除依据点名「疑似永久不可用」的车道（不是别的理由排掉的）。
      const traces = warn.mock.calls.map((call) => call.map((item) => String(item)).join(' ')).join('\n');
      expect(traces).toContain('ch_otherpool');
      expect(traces).toContain('疑似永久不可用');
    } finally {
      warn.mockRestore();
      stopRuntime();
    }
  });

  it('⑤ 两个授权入口互相矛盾 ⇒ 拒收（不替调用方猜它想要哪一档）', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_named',
          prompt: '矛盾授权',
          allow_reroute: true,
          reroute_policy: 'reject',
        });
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.code).toBe('invalid_arguments');
      expect(thrown?.details?.reason).toBe('reroute_authorization_conflict');
      expect((store.getState().tasks ?? []).filter((task) => task.prompt === '矛盾授权')).toHaveLength(0);
    } finally {
      stopRuntime();
    }
  });
});
