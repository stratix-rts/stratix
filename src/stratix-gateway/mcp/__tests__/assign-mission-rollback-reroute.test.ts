/**
 * 文件职责：**派单失败回退 + 改道回执**（@since task_1798037696563_18 · mission_1797999789279_35）。
 *
 * 四条钉子：
 *   ① 带 mission_id 的 assign 被熔断门拒收且**未创建任务** ⇒ 编组任务回 pending、WIP 释放、留一条检查点；
 *   ② 改道发生时回执显式含 requested_character / landed_character / reroute_reason；
 *   ③ reroute_policy=queue（忙则排队不落别的角色）与 reject（忙则显式报错拒绝）两档行为；
 *   ④ 编组任务名下**已有**挂载任务时不回退（正在干的活儿不跟着回退）。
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

const MISSION_ID = 'mission_1798037696563_18';
const INSTANCE = 'wsp_sandbox';

/** 角色：两个都走 kimi 通道（kimi 的 requiredEnv = [] —— 测试进程不需要注入凭据）。 */
const CHARACTERS = [
  { id: 'ch_busy', name: '忙角色', persona: '忙', level: 3, experience: 30, agentKind: 'kimi' },
  { id: 'ch_free', name: '闲角色', persona: '闲', level: 3, experience: 30, agentKind: 'kimi' },
];

function makeStore(patch: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: CHARACTERS as unknown as WorldState['characters'],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_busy', name: '忙角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_busy', online: true },
      { id: 'unit_free', name: '闲角色', status: 'idle', missionId: null, power: 1, characterId: 'ch_free', online: true },
    ],
    tasks: [],
    missions: [],
    ...patch,
  } as unknown as Parameters<typeof createStore>[0]);
}

function missionView(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: MISSION_ID,
    title: '派单失败回退夹具',
    phase: 'running',
    unitIds: ['unit_busy'],
    createdAt: 1,
    instanceId: INSTANCE,
    ...patch,
  } as unknown as MissionView;
}

/** 挂一条任务（状态 + 归属角色）。 */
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

/** 冷却中的熔断快照（受理前熔断门会拒收这一档）。 */
function breakerSnapshot(): TaskRateLimitSnapshot {
  const now = 1_700_000_000_000;
  return {
    quotaGroups: [],
    channels: [
      {
        key: 'kimi',
        kinds: ['kimi'],
        view: {
          status: 'open',
          cooldownUntil: now + 60_000,
          failures: 1,
          quotaFailures: 1,
          generation: 1,
          restored: false,
          observation: 'healthy',
          nextHeartbeatAt: 0,
          heartbeatFailures: 0,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: null,
          unavailable: false,
        },
      },
    ],
    now,
  } as unknown as TaskRateLimitSnapshot;
}

describe('派单失败回退（task_1798037696563_18 · mission_1797999789279_35）', () => {
  it('① assign 被熔断门拒收 + 带 mission_id ⇒ 编组任务回 pending、留审计检查点、没建任务', async () => {
    const store = makeStore({ missions: [missionView()] });
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        rateLimitSnapshot: () => breakerSnapshot(),
      });

      await expect(
        assignCall(host, {
          character: 'ch_busy',
          prompt: '会被熔断门拒掉的派单',
          mission_id: MISSION_ID,
        })
      ).rejects.toThrow();

      // 编组任务回 pending —— 白占的在制名额释放了。
      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      expect(after?.phase).toBe('pending');
      // 审计检查点：写明「派单失败回退」与原因。
      const notes = (after?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
      expect(notes.some((note) => note.includes('派单失败回退'))).toBe(true);
      // 零副作用：没建出任务。
      expect(store.getState().tasks ?? []).toHaveLength(0);
    } finally {
      stopRuntime();
    }
  });

  it('④ 名下已有挂载任务 ⇒ 不回退（正在干的活儿不跟着回退）', async () => {
    const store = makeStore({
      missions: [missionView()],
      tasks: [taskOf('task_busy', 'ch_busy', 'running', MISSION_ID)],
    });
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({
        store,
        dispatch: emitCommand,
        rateLimitSnapshot: () => breakerSnapshot(),
      });

      await expect(
        assignCall(host, {
          character: 'ch_busy',
          prompt: '会被熔断门拒掉的派单',
          mission_id: MISSION_ID,
        })
      ).rejects.toThrow();

      const after = store.getState().missions?.find((item) => item.id === MISSION_ID);
      expect(after?.phase).toBe('running');
    } finally {
      stopRuntime();
    }
  });
});

describe('改道回执与改道策略三档（task_1798037696563_18 · mission_1797999789279_35）', () => {
  /** 点名角色满载（两条排队 = 深度上限 2）⇒ 触发均衡改道面。 */
  function busyStore(): CoreStore {
    return makeStore({
      missions: [],
      tasks: [
        taskOf('task_q1', 'ch_busy', 'queued', null),
        taskOf('task_q2', 'ch_busy', 'queued', null),
      ],
    });
  }

  it('② allow_reroute（显式授权）：改道发生 ⇒ 回执含 requested_character / landed_character / reroute_reason', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const result = (await assignCall(host, {
        character: 'ch_busy',
        prompt: '点名忙角色 ⇒ 改道',
        // @since task_1798051473178_18：改道必须**显式授权**（缺省档翻成拒收）——
        //   本用例断言的是「授权后改道发生」，故显式传 allow_reroute=true；断言逐字未改。
        allow_reroute: true,
      })) as { structuredContent?: { data?: Record<string, unknown> } };
      const data = result.structuredContent?.data ?? {};
      expect(data.requested_character).toBe('ch_busy');
      expect(data.landed_character).toBe('ch_free');
      expect(typeof data.reroute_reason).toBe('string');
      expect(data.reroute_reason).toBeTruthy();
      // 落点确实是改道后的那个角色（回执里的落地角色 = 实际承接角色）。
      const created = (store.getState().tasks ?? []).filter((task) => task.prompt === '点名忙角色 ⇒ 改道');
      expect(created[0]?.characterId).toBe('ch_free');
    } finally {
      stopRuntime();
    }
  });

  it('③ queue 档：忙则排队不落别的角色（落回点名角色，回执说明没改道）', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const result = (await assignCall(host, {
        character: 'ch_busy',
        prompt: 'queue 档的派单',
        reroute_policy: 'queue',
      })) as { structuredContent?: { data?: Record<string, unknown> } };
      const data = result.structuredContent?.data ?? {};
      expect(data.reroute_policy).toBe('queue');
      expect(data.requested_character).toBe('ch_busy');
      expect(data.landed_character).toBe('ch_busy');
      expect(data.reroute_reason).toBe('queue_by_policy');
      // 真的没挪：任务落在点名角色身上。
      const created = (store.getState().tasks ?? []).filter((task) => task.prompt === 'queue 档的派单');
      expect(created[0]?.characterId).toBe('ch_busy');
    } finally {
      stopRuntime();
    }
  });

  it('③ reject 档：忙则显式报错拒绝（零副作用：不建单）', async () => {
    const store = busyStore();
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      let thrown: McpToolError | null = null;
      try {
        await assignCall(host, {
          character: 'ch_busy',
          prompt: 'reject 档的派单',
          reroute_policy: 'reject',
        });
      } catch (error) {
        thrown = error as McpToolError;
      }
      expect(thrown).not.toBeNull();
      expect(thrown?.code).toBe('invalid_arguments');
      expect(thrown?.details?.reason).toBe('reroute_rejected');
      expect(thrown?.details?.requested_character).toBe('ch_busy');
      // 零副作用：没建单。
      expect((store.getState().tasks ?? []).filter((task) => task.prompt === 'reject 档的派单')).toHaveLength(0);
    } finally {
      stopRuntime();
    }
  });
});
