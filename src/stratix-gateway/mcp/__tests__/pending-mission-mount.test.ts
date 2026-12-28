/**
 * 文件职责：**pending 编组任务的挂载闸**（mission_1796755167290_8，治理口径 B）——
 *   `stratix_task_assign` 带 mission_id 指向 phase=pending（未 confirm）的编组任务时，
 *   受理前直接拒收（illegal_transition），**零副作用**：不建单、不建工作区、不占角色、
 *   不起 CLI、不动编组相位；既有合法路径（running 挂载、confirm 后挂载、draft 挂载、
 *   不带 mission_id 的普通派发）逐字不变。
 *   （task_1797877176498_81 追加）终态（done / cancelled）编组任务的挂载闸：方案①拒收
 *   （mission_terminal / 零副作用）—— 终态没有任务终态回报的迁移边，挂了就是把交付挂到孤儿上。
 * 输入：真实 core 运行时（createCoreRuntime + createStore + core 总线 emitCommand，不打桩）；
 *      事故复现形状：pending 编组任务 + 带 mission_id 的派单。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拒收路径也要真过一遍 core 总线前的工具 handler（否则测的是"抛了个错"）；
 *   2. 不动相位机 —— 判据只有 missionBlocksTaskMount（@stratix-rts/task-engine）一份；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离 store。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { missionBlocksTaskMount, missionTerminalMountRejection } from '@stratix-rts/task-engine';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { taskAssignTool, taskAttachLinkTool } from '../tools/task';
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

// ── 终态编组任务的挂载闸（task_1797877176498_81 · 方案①：拒收）────────────────
//   事故（task_1797861844521_48，2026-12-21）：phase=cancelled 的**终态**编组任务
//   mission_1797861351400_68 于 22:37 因 t44 aborted 被连坐取消，22:45 仍被受理挂载
//   —— 任务真跑完 completed 时相位机没有终态 ← 任务回报 的迁移边（settle 只认 running），
//   检查点也对终态拒写 ⇒ 交付或成孤儿，收割要手工补账。
describe('终态编组任务的挂载闸（task_1797877176498_81 · 方案①拒收）', () => {
  it('事故复现：cancelled 终态编组任务挂 mission_id ⇒ mission_terminal 拒收，零副作用（不建单、相位不动、单位不占）', async () => {
    const store = makeStore([
      missionView({
        phase: 'cancelled',
        checkpoints: [
          { at: 1_000, note: '取消（cancelled）：来源=task-failed；原因=t44 aborted 连坐' },
        ],
      }),
    ]);
    const host = makeTrackedHost(store);

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '往墓碑上挂单（事故同形状）',
        mission_id: PENDING_MISSION_ID,
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('mission_terminal');
    expect(thrown?.retryable).toBe(false);
    expect(thrown?.details?.reason).toBe('mission_terminal_cancelled');
    expect(thrown?.details?.missionId).toBe(PENDING_MISSION_ID);
    expect(thrown?.details?.missionPhase).toBe('cancelled');
    // 终态时间线索：终态相位没有时间戳字段 —— 如实给最近一条检查点（终态前的最后留痕），
    //   且文案点明它不是终态时刻（不冒充）。
    expect(thrown?.details?.missionPhaseLastCheckpoint).toMatchObject({
      at: 1_000,
      note: '取消（cancelled）：来源=task-failed；原因=t44 aborted 连坐',
    });
    expect(String(thrown?.message)).toContain('cancelled');
    expect(String(thrown?.message)).toContain('非终态时刻');
    expect(String(thrown?.hint)).toContain('stratix_mission_create');

    // 零副作用铁律：一条任务都没建，编组相位原样，单位没被占上。
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().missions?.[0]).toMatchObject({ id: PENDING_MISSION_ID, phase: 'cancelled' });
    expect(store.getState().units?.[0]).toMatchObject({ id: 'unit_kimi', missionId: null });
  });

  it('done 终态编组任务挂 mission_id ⇒ mission_terminal 拒收（details.reason=mission_terminal_done）', async () => {
    const store = makeStore([missionView({ phase: 'done' })]);
    const host = makeTrackedHost(store);

    let thrown: McpToolError | null = null;
    try {
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: '往关单的编组上挂单',
        mission_id: PENDING_MISSION_ID,
      });
    } catch (error) {
      thrown = error as McpToolError;
    }

    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('mission_terminal');
    expect(thrown?.details?.reason).toBe('mission_terminal_done');
    expect(thrown?.details?.missionPhase).toBe('done');
    expect(String(thrown?.message)).toContain('done');
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().missions?.[0]).toMatchObject({ phase: 'done' });
  });

  it('非终态形态零回归：running / awaiting_review（返修回路）照旧受理', async () => {
    for (const phase of ['running', 'awaiting_review'] as const) {
      const store = makeStore([missionView({ id: `mission_${phase}_1`, phase, unitIds: [] })]);
      const host = makeTrackedHost(store);
      await assignCall(host, {
        character: 'ch_kimi',
        prompt: `${phase} 编组的正常挂载（终态闸不误伤）`,
        mission_id: `mission_${phase}_1`,
      });
      expect(store.getState().tasks ?? []).toHaveLength(1);
    }
  });

  it('不带 mission_id 的普通派发在终态编组在场时照旧受理（与回报链路无关，行为不变）', async () => {
    const store = makeStore([missionView({ phase: 'cancelled' })]);
    const host = makeTrackedHost(store);

    await assignCall(host, { character: 'ch_kimi', prompt: '普通派单不挂编组' });
    expect(store.getState().tasks ?? []).toHaveLength(1);
  });

  it('纯函数判据：只有终态被终态闸拦；pending 仍归 pending 闸（口径 B 不回归）', () => {
    expect(missionTerminalMountRejection('done')).not.toBeNull();
    expect(missionTerminalMountRejection('cancelled')).not.toBeNull();
    expect(missionTerminalMountRejection('pending')).toBeNull();
    expect(missionBlocksTaskMount('pending')).toBe(true);
  });
});

// ── 事故复现：确认后的编组被「挂载被拒」打回 pending（task_1798429805204_10）──────
//   真机事故（mission_1798411078225_3，2026-12-28 07:0x）：confirm 后相位 running，
//   随后的挂载尝试连续被参数校验拒收（invalid_arguments）⇒ 每次拒收都触发
//   「派单失败回退」（running → pending）⇒ 第三次重试撞上 pending 闸
//   `illegal_transition: mission_pending_not_confirmed`（报出来的错还把责任指错了地方）。
//   本块钉住修复后的时序：**挂载被拒不动相位**，且后续挂载照旧受理（不撞 pending 闸）。
describe('确认后的编组被挂载被拒打回 pending（task_1798429805204_10 · 事故复现）', () => {
  /** 经 schema 门包装后的外链回填工具（生产入口：注册表在注册时统一包 withSchemaValidationGate）。 */
  function gatedAttachLink() {
    const registry = buildToolRegistry([taskAttachLinkTool]);
    const tool = registry.getTool('stratix_task_attach_link');
    if (!tool) throw new Error('工具未注册：stratix_task_attach_link');
    return tool;
  }

  it('attach_link 带 missionId 被 schema 门拒收 ⇒ 编组相位纹丝不动（running），零副作用', async () => {
    const store = makeStore([missionView({ phase: 'pending' })]);
    const host = makeTrackedHost(store);

    // confirm：pending → confirmed → running（真过一遍相位机）。
    emitCommand({ type: 'mission.confirm', missionId: PENDING_MISSION_ID, decision: 'accept' });
    expect(store.getState().missions?.[0]?.phase).toBe('running');

    // 事故同形状：带 missionId 调 attach_link ⇒ schema 门拒收（additionalProperties:false）。
    let thrown: McpToolError | null = null;
    try {
      await gatedAttachLink().handler({ missionId: PENDING_MISSION_ID } as never, host);
    } catch (error) {
      thrown = error as McpToolError;
    }
    expect(thrown).toBeInstanceOf(McpToolError);
    expect(thrown?.code).toBe('invalid_arguments');

    // 编组相位**纹丝不动**：attach_link 与编组相位本就无关（它只写外链账本）。
    expect(store.getState().missions?.[0]).toMatchObject({ id: PENDING_MISSION_ID, phase: 'running' });
    expect(store.getState().tasks ?? []).toEqual([]);
    expect(store.getState().missions?.[0]?.checkpoints ?? []).toEqual([]);
  });

  it('挂载被参数校验拒收 ⇒ 编组相位保持 running，随后挂载照旧受理（不再撞 pending 闸）', async () => {
    const store = makeStore([missionView({ phase: 'pending' })]);
    const host = makeTrackedHost(store);

    emitCommand({ type: 'mission.confirm', missionId: PENDING_MISSION_ID, decision: 'accept' });
    expect(store.getState().missions?.[0]?.phase).toBe('running');

    // 挂载被拒（请求形状类：title 空）—— 契约语义不变：invalid_arguments 该拒还拒。
    await expect(
      assignCall(host, {
        character: 'ch_kimi',
        prompt: '事故同形状的挂载尝试',
        mission_id: PENDING_MISSION_ID,
        title: '   ',
      }),
    ).rejects.toThrow();

    // 相位保持 running —— 事故里它被错误地打回了 pending。
    expect(store.getState().missions?.[0]?.phase).toBe('running');

    // 改对参数重试 ⇒ 照旧受理（**不再出现** mission_pending_not_confirmed 误报）。
    await assignCall(host, {
      character: 'ch_kimi',
      prompt: '事故同形状的挂载尝试（改对参数重试）',
      mission_id: PENDING_MISSION_ID,
    });
    expect(store.getState().tasks ?? []).toHaveLength(1);
    expect(store.getState().missions?.[0]?.phase).toBe('running');
  });
});
