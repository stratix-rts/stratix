/**
 * 文件职责：**pending 编组任务的挂载闸**（mission_1796755167290_8，治理口径 B）——
 *   `stratix_task_assign` 带 mission_id 指向 phase=pending（未 confirm）的编组任务时，
 *   受理前直接拒收（illegal_transition），**零副作用**：不建单、不建工作区、不占角色、
 *   不起 CLI、不动编组相位；既有合法路径（running 挂载、confirm 后挂载、draft 挂载、
 *   不带 mission_id 的普通派发）逐字不变。
 * 输入：真实 core 运行时（createCoreRuntime + createStore + core 总线 emitCommand，不打桩）；
 *      事故复现形状：pending 编组任务 + 带 mission_id 的派单。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收路径也要真过一遍 core 总线前的工具 handler（否则测的是"抛了个错"）；
 *   2. 不动相位机 —— 判据只有 missionBlocksTaskMount（@stratix/task-engine）一份；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离 store。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { missionBlocksTaskMount } from '@stratix/task-engine';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskAssignTool } from '../tools/task';
import type { McpHost } from '../types';

const PENDING_MISSION_ID = 'mission_1796739446230_10';

/** 事故同形状的最小世界态：一条 pending 编组任务 + 一个在档在线角色。 */
function makeStore(missions: WorldState['missions'] = []): CoreStore {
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
    ],
    detectedAgents: [
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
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
    ],
    tasks: [],
    missions,
  });
}

function missionView(overrides: Partial<NonNullable<WorldState['missions']>[number]> = {}):
  NonNullable<WorldState['missions']>[number] {
  return {
    id: PENDING_MISSION_ID,
    title: '未确认的编组（事故同形状）',
    phase: 'pending',
    unitIds: ['unit_kimi'],
    createdAt: 1,
    ...overrides,
  };
}

async function assignCall(host: McpHost, args: Record<string, unknown>): Promise<void> {
  await taskAssignTool.handler(
    {
      workspace: {},
      allowedPaths: ['src'],
      verificationCommands: ['npm test'],
      ...args,
    },
    host
  );
}

function makeHost(store: CoreStore): McpHost {
  const runtime = createCoreRuntime({ store });
  // handler 全同步派单：把 stopRuntime 挂回宿主，用例结束统一停运行时（不留后台泵）。
  const stopRuntime = runtime.start();
  const host = createCoreMcpHost({ store, dispatch: emitCommand });
  (host as { stopRuntime?: () => void }).stopRuntime = stopRuntime;
  return host;
}

afterEach(() => {
  for (const host of hosts.splice(0)) {
    (host as { stopRuntime?: () => void }).stopRuntime?.();
  }
});

const hosts: McpHost[] = [];
function makeTrackedHost(store: CoreStore): McpHost {
  const host = makeHost(store);
  hosts.push(host);
  return host;
}

describe('pending 编组任务的挂载闸（mission_1796755167290_8 · 口径 B）', () => {
  it('事故复现：pending 编组任务挂 mission_id ⇒ illegal_transition 拒收，零副作用（不建单、相位不动、单位不占）', async () => {
    const store = makeStore([missionView()]);
    const host = makeTrackedHost(store);

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '收尾任务（事故同形状）',
        mission_id: PENDING_MISSION_ID,
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('illegal_transition');
    expect(thrown?.retryable).toBe(false);
    expect(thrown?.details?.reason).toBe('mission_pending_not_confirmed');
    expect(thrown?.details?.missionId).toBe(PENDING_MISSION_ID);
    expect(thrown?.details?.missionPhase).toBe('pending');
    expect(String(thrown?.message)).toContain('pending');
    expect(String(thrown?.hint)).toContain('stratix_mission_confirm');

    // 零副作用铁律：一条任务都没建，编组相位原样，单位没被占上。
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().missions?.[0]).toMatchObject({ id: PENDING_MISSION_ID, phase: 'pending' });
    expect(store.getState().units?.[0]).toMatchObject({ id: 'unit_kimi', missionId: null });
  });

  it('confirm 之后 ⇒ 挂载照旧受理（确认即开工，pending → confirmed → running）', async () => {
    const store = makeStore([missionView()]);
    const host = makeTrackedHost(store);

    // 真走一次 core 的确认命令（不打桩）：accept ⇒ running。
    emitCommand({ type: 'mission.confirm', missionId: PENDING_MISSION_ID, decision: 'accept' });
    expect(store.getState().missions?.[0]?.phase).toBe('running');

    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '确认后再挂单（合法路径不受伤）',
      mission_id: PENDING_MISSION_ID,
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(store.getState().missions?.[0]).toMatchObject({ phase: 'running' });
  });

  it('running 编组任务挂 mission_id ⇒ 照旧受理（既有合法路径逐字不变）', async () => {
    const store = makeStore([
      missionView({ id: 'mission_running_1', phase: 'running', unitIds: [] }),
    ]);
    const host = makeTrackedHost(store);

    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '在跑编组的正常挂载',
      mission_id: 'mission_running_1',
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('不带 mission_id 的普通派发 ⇒ 照旧受理（与编组回报链路无关，行为不变）', async () => {
    const store = makeStore([missionView()]);
    const host = makeTrackedHost(store);

    await assignCall(host, { character: 'ch_kimi', prompt: '普通派单不挂编组' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('纯函数判据：只有 pending 被拦；draft / confirmed / running / awaiting_review / done / cancelled 放行', () => {
    expect(missionBlocksTaskMount('pending')).toBe(true);
    expect(missionBlocksTaskMount('draft')).toBe(false);
    expect(missionBlocksTaskMount('confirmed')).toBe(false);
    expect(missionBlocksTaskMount('running')).toBe(false);
    expect(missionBlocksTaskMount('awaiting_review')).toBe(false);
    expect(missionBlocksTaskMount('done')).toBe(false);
    expect(missionBlocksTaskMount('cancelled')).toBe(false);
  });
});
