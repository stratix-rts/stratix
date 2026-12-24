/**
 * 文件职责：**units 记名判据 × 跨车道挂载 × settle 改派建议**三条契约钉子
 *   （task_1797856647383_22）。
 *
 * ★ 判据（权威出处：docs/UBIQUITOUS-LANGUAGE.md §2a「编组单位名单（units）」）：
 *   units 是**记名（roster record）**，不是派单闸 —— `stratix_task_assign` 挂 `mission_id`
 *   只查存在性与相位（pending 拒），**不校验承接角色是否在 units 名单里**；确认后名单不可改
 *   （`stratix_mission_update` 的 units 只在 draft / pending 相位可改 —— @since task_1798080315930_23）
 *   ⇒ 「换人」的合法通道就是跨车道 assign。
 *
 * ★ 三条钉子（测名即口径）：
 *   1. units 记名不约束：跨车道角色 assign 挂同一 mission_id 受理成功（相位与单位面板如实变化）；
 *   2. units 记名不约束：聚合不受跨车道影响 —— 跨车道任务 completed ⇒ running → awaiting_review
 *      （done 仍只认显式 stratix_mission_complete，本测显式断言「不是 done」）；
 *   3. 白占名额（not_dispatched / settled_not_closed）的 settle 建议含跨车道改派出口，
 *      不再只给 halt/cancel
 *      （active_work 等有活儿在干的占用原样透传 core 建议 —— 一个字不覆写）。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand + createCoreMcpHost，不打桩）；
 *       聚合收尾走生产同款 settleMissionFromTaskReport + 真 MissionManager。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单、聚合、相位都要真过一遍状态机（否则测的是「回执长得对」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不动 pending 挂载闸（missionBlocksTaskMount）与 units 语义本体 —— 本文件只钉现状。
 */

import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, MissionView, UnitView, WorldState } from '../../../core/types';
import { settleMissionFromTaskReport } from '../../service/mission-report';
import { createCoreMcpHost } from '../context';
import { missionReadyTool } from '../tools/governance';
import { taskAssignTool } from '../tools/task';
import type { McpHost } from '../types';

const MISSION_ID = 'mission_1797856647383_22';

const CHARACTERS: CharacterView[] = [
  { id: 'ch_ada', name: 'Ada', persona: '名单内车道', level: 3, experience: 30, agentKind: 'kimi' },
  // 名单外角色同样走 kimi 通道：kimi 的适配器登记 requiredEnv = []（无凭据环境门），
  //   测试进程不注入凭据变量也能走完受理链 —— 换成 codex 会被 NEWAPI_API_KEY 预检拒收。
  { id: 'ch_bob', name: 'Bob', persona: '名单外车道', level: 3, experience: 30, agentKind: 'kimi' },
];

const UNITS: UnitView[] = [
  { id: 'unit_ada', name: 'Ada', status: 'idle', missionId: null, power: 3, characterId: 'ch_ada' },
  { id: 'unit_bob', name: 'Bob', status: 'idle', missionId: null, power: 3, characterId: 'ch_bob' },
];

/** 最小世界态：两个角色 + 两个单位（Ada 在编组名单里，Bob 天然在名单外）。
 *  detectedAgents 与角色 agentKind 一一在档 —— stratix_task_assign 的受理前守门
 *  （guardCharacter）会真查「角色绑定的 CLI 已检出」，夹具必须如实供齐。 */
function makeStore(missions: WorldState['missions'] = []): CoreStore {
  return createStore({
    characters: CHARACTERS,
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
      { kind: 'codex', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/codex' },
    ],
    units: UNITS.map((unit) => ({ ...unit, missionId: null })),
    tasks: [],
    missions,
  });
}

function missionView(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: MISSION_ID,
    title: '跨车道挂载夹具',
    phase: 'running',
    unitIds: ['unit_ada'],
    createdAt: 1,
    ...patch,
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

function missionOf(store: CoreStore, missionId: string): MissionView {
  const mission = store.getState().missions?.find((item) => item.id === missionId);
  expect(mission).toBeDefined();
  return mission as MissionView;
}

// ---------------------------------------------------------------------------
// 钉子 1 + 2：跨车道挂载受理 + 聚合语义不变（真 core 运行时）
// ---------------------------------------------------------------------------

describe('units 记名不约束（task_1797856647383_22 · 权威出处 docs/UBIQUITOUS-LANGUAGE.md §2a）', () => {
  it('units 记名不约束：跨车道角色 assign 挂同一 mission_id 受理成功（挂载落名单外角色，相位与单位面板不动）', async () => {
    const store = makeStore([missionView()]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });

      // ch_bob 不在 mission.unitIds（名单只记了 unit_ada ⇒ ch_ada）—— 跨车道挂载。
      await assignCall(host, {
        character: 'ch_bob',
        prompt: '跨车道改派：名单外角色接编组挂载',
        mission_id: MISSION_ID,
      });

      const tasks = store.getState().tasks ?? [];
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ characterId: 'ch_bob', missionId: MISSION_ID });
      // 相位不变（挂载不是相位迁移）；单位面板也不动 —— 单位占用只在 mission.create / assign
      // 记名时同步（syncUnitMissions），stratix_task_assign 派单碰都不碰它：
      // 这正是「units 记名 ≠ 派单闸」的另一个证据面（与 pending 挂载闸测试的零副作用钉子同源）。
      expect(missionOf(store, MISSION_ID)).toMatchObject({ phase: 'running' });
      expect(store.getState().units?.find((unit) => unit.id === 'unit_ada')).toMatchObject({
        missionId: null,
      });
      expect(store.getState().units?.find((unit) => unit.id === 'unit_bob')).toMatchObject({
        missionId: null,
      });
    } finally {
      stopRuntime();
    }
  });

  it('units 记名不约束：聚合不受跨车道影响，completed ⇒ awaiting_review（显式 complete 才 done）', async () => {
    const store = makeStore([missionView()]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      await assignCall(host, {
        character: 'ch_bob',
        prompt: '跨车道挂载后跑完回报',
        mission_id: MISSION_ID,
      });

      const task = (store.getState().tasks ?? [])[0];
      expect(task).toBeDefined();

      // 生产同款回报链：completed ⇒ core 的 settleMission（任务完成 ≠ 关单）。
      const outcome = settleMissionFromTaskReport(
        { store, mission: createMissionManager({ store }) },
        { taskId: task.id, status: 'completed', missionId: MISSION_ID }
      );
      expect(outcome).toMatchObject({ kind: 'settled', missionId: MISSION_ID, phase: 'awaiting_review' });
      expect(missionOf(store, MISSION_ID).phase).toBe('awaiting_review');
      // done 只认显式 stratix_mission_complete —— 跨车道回报绝不改写这条收口惯例。
      expect(missionOf(store, MISSION_ID).phase).not.toBe('done');
    } finally {
      stopRuntime();
    }
  });
});

// ---------------------------------------------------------------------------
// 钉子 3：白占名额的 settle 建议含跨车道改派出口（mission_ready 回执投影层）
// ---------------------------------------------------------------------------

interface OccupantView {
  readonly id: string;
  readonly phase: string;
  readonly reason: string;
  readonly active_task_ids: readonly string[];
  readonly settle: {
    readonly task_cancel: readonly string[];
    readonly mission_cancel: boolean;
    readonly mission_halt: boolean;
    readonly cross_lane_reassign?: boolean;
    readonly mission_withdraw?: boolean;
    readonly note: string;
  };
}

interface ReadyView {
  readonly wip_occupants: { readonly count: number; readonly items: readonly OccupantView[] };
}

async function readReady(host: McpHost): Promise<ReadyView> {
  const result = (await missionReadyTool.handler({}, host)) as {
    structuredContent?: { ok: boolean; data: ReadyView };
  };
  expect(result.structuredContent?.ok).toBe(true);
  return result.structuredContent?.data as ReadyView;
}

describe('白占名额（not_dispatched / settled_not_closed）的 settle 建议含跨车道改派出口（task_1797856647383_22）', () => {
  it('not_dispatched + confirmed 占用的 settle 建议含跨车道改派出口，不再只给 halt/cancel', async () => {
    const store = makeStore([
      missionView({ id: 'mission_stuck', title: '确认后零挂载', phase: 'confirmed', unitIds: ['unit_ada'] }),
    ]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const ready = await readReady(host);
      const occupant = ready.wip_occupants.items.find((item) => item.id === 'mission_stuck');
      expect(occupant?.reason).toBe('not_dispatched');

      // 改派出口：建议先跨车道 assign（带示例命令），撤回重派不适用（confirmed 不是 running）。
      expect(occupant?.settle.cross_lane_reassign).toBe(true);
      expect(occupant?.settle.mission_withdraw).toBe(false);
      expect(occupant?.settle.note).toContain('stratix_task_assign');
      expect(occupant?.settle.note).toContain('mission_id: "mission_stuck"');
      // 兜底仍在：confirmed 撤不掉（cancel 只认从未开工 / 结清的 running/awaiting_review），halt 是真话。
      expect(occupant?.settle.mission_cancel).toBe(false);
      expect(occupant?.settle.mission_halt).toBe(true);
      expect(occupant?.settle.note).toContain('stratix_mission_halt');
    } finally {
      stopRuntime();
    }
  });

  it('running 白占（零挂载）⇒ 建议改派 + withdraw 撤回重派；有活儿在干的占用原样透传（不覆写）', async () => {
    const store = makeStore([
      missionView({ id: 'mission_stuck_running', title: 'running 零挂载', phase: 'running', unitIds: ['unit_ada'] }),
      missionView({ id: 'mission_active', title: '在跑的编组', phase: 'running', unitIds: [] }),
    ]);
    // 给第二条编组挂一个在跑任务 ⇒ reason=active_work（有活儿在干，不该建议收 / 改派）。
    store.setState((prev) => ({
      ...prev,
      tasks: [
        {
          id: 'task_active_1',
          characterId: 'ch_bob',
          prompt: '在跑的活儿',
          status: 'running',
          createdAt: 2,
          startedAt: 2,
          endedAt: null,
          output: '',
          missionId: 'mission_active',
        },
      ],
    }));
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const ready = await readReady(host);
      const items = ready.wip_occupants.items;

      const stuck = items.find((item) => item.id === 'mission_stuck_running');
      expect(stuck?.reason).toBe('not_dispatched');
      expect(stuck?.settle.cross_lane_reassign).toBe(true);
      // running + 挂载结清：withdraw 撤回重派是合法出口（回 pending，名额立即释放）。
      expect(stuck?.settle.mission_withdraw).toBe(true);
      expect(stuck?.settle.note).toContain('stratix_mission_withdraw');
      expect(stuck?.settle.mission_cancel).toBe(true);

      const active = items.find((item) => item.id === 'mission_active');
      expect(active?.reason).toBe('active_work');
      // 透传钉子：有活儿在干的占用建议一字不改（core 的原文），且不给改派档。
      expect(active?.settle.cross_lane_reassign).toBe(false);
      expect(active?.settle.mission_withdraw).toBe(false);
      expect(active?.settle.note).toBe(
        '先逐条 stratix_task_cancel 收掉没收尾的挂载任务' +
          '（在跑 / 待批准的那几条是受控停止，需要该副本的活跃 driver）；' +
          '结清后用 stratix_mission_cancel 撤掉这条编组任务（或用 stratix_mission_halt 叫停）'
      );
    } finally {
      stopRuntime();
    }
  });

  it('settled_not_closed 占用（挂载全部终态、编组没收尾）⇒ settle 建议含跨车道改派出口与 withdraw 撤回重派', async () => {
    const store = makeStore([
      missionView({ id: 'mission_zombie', title: '挂载全收尾', phase: 'running', unitIds: ['unit_ada'] }),
    ]);
    // 挂一条已终态（completed）的挂载任务 ⇒ occupancyReason = settled_not_closed
    //   （活儿干完了但编组没收尾的僵尸占用；判定出处 src/core/mission/wip.ts 的 occupancyReason）。
    store.setState((prev) => ({
      ...prev,
      tasks: [
        {
          id: 'task_done_1',
          characterId: 'ch_ada',
          prompt: '干完的活儿',
          status: 'completed',
          createdAt: 2,
          startedAt: 2,
          endedAt: 3,
          output: '',
          missionId: 'mission_zombie',
        },
      ],
    }));
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      const host = createCoreMcpHost({ store, dispatch: emitCommand });
      const ready = await readReady(host);
      const occupant = ready.wip_occupants.items.find((item) => item.id === 'mission_zombie');
      expect(occupant?.reason).toBe('settled_not_closed');

      // 改派出口（第一优先）+ running 档的 withdraw 撤回重派都在；
      //   兜底真话照旧：running + 挂载已结清 ⇒ mission_cancel 可撤。
      expect(occupant?.settle.cross_lane_reassign).toBe(true);
      expect(occupant?.settle.mission_withdraw).toBe(true);
      expect(occupant?.settle.mission_cancel).toBe(true);
      expect(occupant?.settle.note).toContain('stratix_task_assign');
      expect(occupant?.settle.note).toContain('mission_id: "mission_zombie"');
      expect(occupant?.settle.note).toContain('stratix_mission_withdraw');
      expect(occupant?.settle.note).toContain('stratix_mission_cancel');
    } finally {
      stopRuntime();
    }
  });
});
