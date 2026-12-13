/**
 * 单测：任务状态机（core/mission/machine.ts）+ store 投影（core/mission/manager.ts）+ 命令闭环。
 *
 * 分三段：
 *   1. machine —— 纯函数，把**全路径**穷举一遍（含每条非法迁移与"实质未变"）；
 *   2. manager —— 真 store，验证投影、上限、对账、Notice 与非法操作不改状态；
 *   3. 闭环 —— 真 core/bus + 真 createCoreRuntime：HudCommand → 状态机 → WorldState 广播。
 *
 * 隔离靠 resetBus() 与每个用例新建的 createStore()；不 mock 总线 —— runtime 的职责就是接在总线上。
 */

import { emitCommand, onState, resetBus, type Unsubscribe } from '../bus';
import { createMissionManager, reconcileAssignedUnits, syncUnitMissions } from '../mission';
import { applyMissionAction, createMission, dropSettledMissions, isTerminalPhase, renameMission, type MissionAction, type MissionDecompositionSpec } from '../mission/machine';
import { createCoreRuntime } from '../runtime';
import { createStore, type CoreStore } from '../store';
import { MISSION_TITLE_PENDING } from '../types';
import type { MissionPhase, MissionView, UnitView, WorldState } from '../types';

// ============================================================================
// 1. 状态机（纯函数）
// ============================================================================

const MISSION: MissionView = {
  id: 'm-1',
  title: '侦察北门',
  unitIds: ['u1', 'u2'],
  createdAt: 1000,
  phase: 'pending',
};

/** 在给定相位上造一条任务。 */
function missionAt(phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return { ...MISSION, phase, ...patch };
}

function apply(current: MissionView, action: MissionAction) {
  return applyMissionAction(current, action);
}

describe('createMission：新建即定相位', () => {
  test('指派名单非空 → pending（待确认）', () => {
    expect(createMission({ id: 'm', title: '侦察北门', unitIds: ['u1', 'u2'], createdAt: 1 })).toEqual({
      id: 'm',
      title: '侦察北门',
      unitIds: ['u1', 'u2'],
      createdAt: 1,
      phase: 'pending',
    });
  });

  test('指派名单为空 → draft（待指派）', () => {
    expect(createMission({ id: 'm', title: '待办', unitIds: [], createdAt: 1 }).phase).toBe('draft');
  });

  test('名单去重并截断到 MAX_SELECTION_SIZE（超大编组不许进状态）', () => {
    const huge = Array.from({ length: 400 }, (_, i) => `u${i}`);
    const withDupes = ['u1', 'u1', 'u2', ...huge];
    const view = createMission({ id: 'm', title: '全员出动', unitIds: withDupes, createdAt: 1 });
    expect(view.unitIds[0]).toBe('u1');
    expect(new Set(view.unitIds).size).toBe(view.unitIds.length);
    expect(view.unitIds.length).toBe(256);
  });
});

describe('状态机主路径：draft → pending → confirmed → running → done', () => {
  test('draft + assign(非空) → pending', () => {
    const next = apply(missionAt('draft'), { type: 'assign', unitIds: ['u7'] });
    expect(next.changed).toBe(true);
    expect(next.next).toEqual(missionAt('pending', { unitIds: ['u7'] }));
  });

  test('pending + decide(accept) → confirmed', () => {
    expect(apply(MISSION, { type: 'decide', decision: 'accept' }).next.phase).toBe('confirmed');
  });

  test('confirmed + start → running', () => {
    expect(apply(missionAt('confirmed'), { type: 'start' }).next.phase).toBe('running');
  });

  test('running + settle → awaiting_review；只有待复核能 complete → done（终态）', () => {
    // @since task_1797009318241_10：任务完成回报只落待复核，done 只认复核后的显式关闭。
    const settled = apply(missionAt('running'), { type: 'settle' }).next;
    expect(settled.phase).toBe('awaiting_review');
    expect(isTerminalPhase(settled.phase)).toBe(false);
    const done = apply(settled, { type: 'complete' }).next;
    expect(done.phase).toBe('done');
    expect(isTerminalPhase(done.phase)).toBe(true);
    // running 上直接 complete 是非法迁移（空收尾关单的闸门）。
    expect(apply(missionAt('running'), { type: 'complete' }).error).toBe('illegal-transition');
  });

  test('一条 happy path 串起来：draft → pending → confirmed → running → awaiting_review → done', () => {
    const actions: MissionAction[] = [
      { type: 'assign', unitIds: ['u1', 'u2'] },
      { type: 'decide', decision: 'accept' },
      { type: 'start' },
      { type: 'settle' },
      { type: 'complete' },
    ];
    const phases: MissionPhase[] = [];
    let current = missionAt('draft');
    for (const action of actions) {
      const step = applyMissionAction(current, action);
      expect(step.error).toBeUndefined();
      current = step.next;
      phases.push(current.phase);
    }
    expect(phases).toEqual(['pending', 'confirmed', 'running', 'awaiting_review', 'done']);
  });
});

describe('状态机旁路：拒单 / 改人 / 收回指派 / 叫停', () => {
  test('pending + decide(reject) → cancelled（契约里没有 rejected，拒绝即作废）', () => {
    const rejected = apply(MISSION, { type: 'decide', decision: 'reject' }).next;
    expect(rejected.phase).toBe('cancelled');
    expect(isTerminalPhase(rejected.phase)).toBe(true);
  });

  test('pending + assign(另一批人) → 仍是 pending（改指派对象，改完重新待确认）', () => {
    const next = apply(MISSION, { type: 'assign', unitIds: ['u3'] });
    expect(next.next).toEqual(missionAt('pending', { unitIds: ['u3'] }));
  });

  test('pending + assign(空) → 退回 draft（收回指派）', () => {
    expect(apply(MISSION, { type: 'assign', unitIds: [] }).next.phase).toBe('draft');
  });

  test('任何非终态都能 cancel：draft / pending / confirmed / running', () => {
    for (const phase of ['draft', 'pending', 'confirmed', 'running'] as const) {
      const step = apply(missionAt(phase), { type: 'cancel' });
      expect(step.changed).toBe(true);
      expect(step.next.phase).toBe('cancelled');
    }
  });
});

describe('状态机非法迁移：原样返回 + 机器可读原因', () => {
  test('decide 只能从 pending 出发', () => {
    for (const phase of ['draft', 'confirmed', 'running', 'done', 'cancelled'] as const) {
      const step = apply(missionAt(phase), { type: 'decide', decision: 'accept' });
      expect(step).toEqual({ next: missionAt(phase), changed: false, error: 'illegal-transition' });
    }
  });

  test('start 只能从 confirmed 出发（重复开工是最容易出的错，必须挡住）', () => {
    for (const phase of ['draft', 'pending', 'running', 'done', 'cancelled'] as const) {
      expect(apply(missionAt(phase), { type: 'start' }).error).toBe('illegal-transition');
    }
  });

  test('complete 只能从 running 出发', () => {
    for (const phase of ['draft', 'pending', 'confirmed', 'done', 'cancelled'] as const) {
      expect(apply(missionAt(phase), { type: 'complete' }).error).toBe('illegal-transition');
    }
  });

  test('assign 只能在 draft / pending（已开工后换人等于把活悄悄转走）', () => {
    for (const phase of ['confirmed', 'running', 'done', 'cancelled'] as const) {
      expect(apply(missionAt(phase), { type: 'assign', unitIds: ['u9'] }).error).toBe('illegal-transition');
    }
  });

  test('终态不可再动：重复 complete / cancel 都不改写历史', () => {
    for (const phase of ['done', 'cancelled'] as const) {
      for (const action of [
        { type: 'complete' } as const,
        { type: 'cancel' } as const,
        { type: 'start' } as const,
      ]) {
        const step = apply(missionAt(phase), action);
        expect(step.changed).toBe(false);
        expect(step.error).toBe('illegal-transition');
      }
    }
  });

  test('非法迁移不抛异常（命令总线是同步的，抛异常会打断整轮广播）', () => {
    expect(() => apply(MISSION, { type: 'start' })).not.toThrow();
  });
});

describe('状态机"实质未变"：不制造无谓广播', () => {
  test('pending 指派同一批人（顺序不同也算同一批）→ changed=false 且返回原引用', () => {
    const step = apply(MISSION, { type: 'assign', unitIds: ['u2', 'u1', 'u1'] });
    expect(step).toEqual({ next: MISSION, changed: false });
    expect(step.next).toBe(MISSION);
  });

  test('draft 上反复指派空名单 → changed=false', () => {
    const draft = missionAt('draft', { unitIds: [] });
    expect(apply(draft, { type: 'assign', unitIds: [] }).changed).toBe(false);
  });
});

describe('dropSettledMissions：腾位置时只丢终态历史', () => {
  const rows = (phase: MissionPhase, i: number): MissionView => ({
    id: `m${i}`,
    title: `t${i}`,
    unitIds: [],
    createdAt: i,
    phase,
  });

  test('位置够用时原样返回', () => {
    const list = [rows('running', 0)];
    expect(dropSettledMissions(list, 3)).toEqual(list);
  });

  test('优先丢终态（done / cancelled），保留在办任务', () => {
    const list = [rows('done', 0), rows('running', 1), rows('cancelled', 2), rows('running', 3)];
    expect(dropSettledMissions(list, 2).map((m) => m.id)).toEqual(['m1', 'm3']);
  });

  test('全是在办任务时一条都不丢（调用方据此拒绝新建，而不是静默挤掉某条）', () => {
    const list = [rows('running', 0), rows('pending', 1), rows('running', 2)];
    expect(dropSettledMissions(list, 2).map((m) => m.id)).toEqual(['m0', 'm1', 'm2']);
  });
});

// ============================================================================
// 2. manager：store 投影
// ============================================================================

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5 },
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

function setup(options: { maxMissions?: number; units?: UnitView[] } = {}) {
  const store = createStore({ units: options.units ?? UNITS });
  // id 按前缀各自计数：通知与任务各走一条序列，断言里的 mission-1 才是稳定的。
  // now 用真实时钟：通知的过期剔除走 store 自己的 Date.now()，注入假时钟会让通知一落地就被剔掉。
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    maxMissions: options.maxMissions,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
  });
  return { store, manager };
}

describe('manager：命令 → 状态机 → store', () => {
  test('createMission 写入 missions，并给被指派单位挂上 missionId', () => {
    const { store, manager } = setup();
    const mission = manager.createMission({ title: '  侦察北门 ', unitIds: ['u1', 'u2'] });

    expect(mission?.phase).toBe('pending');
    expect(mission?.title).toBe('侦察北门');
    expect(store.getState().missions).toEqual([mission]);
    expect(store.getState().units.map((u) => u.missionId)).toEqual(['mission-1', 'mission-1', null]);
  });

  test('空标题被拒：不写库，回一条 warn 通知', () => {
    const { store, manager } = setup();
    expect(manager.createMission({ title: '   ', unitIds: ['u1'] })).toBeNull();
    expect(store.getState().missions).toHaveLength(0);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', text: '任务标题不能为空' });
  });

  test('decideMission(accept) 接单即开工：pending → running 一次写入', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    const mission = manager.decideMission('mission-1', 'accept');

    expect(mission?.phase).toBe('running');
    expect(store.getState().missions[0].phase).toBe('running');
    // 终端相位之外，单位的占用仍然挂着（活儿还在干）
    expect(store.getState().units[0].missionId).toBe('mission-1');
  });

  test('decideMission(reject) 作废任务并释放单位占用', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1', 'u2'] });
    expect(manager.decideMission('mission-1', 'reject')?.phase).toBe('cancelled');
    expect(store.getState().units.map((u) => u.missionId)).toEqual([null, null, null]);
  });

  test('重复确认被判非法：不改任务状态，回 warn 通知', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');

    const before = store.getState().missions;
    const refs: (readonly MissionView[])[] = [];
    const off = store.subscribe((state) => refs.push(state.missions));
    expect(manager.decideMission('mission-1', 'accept')).toBeNull();
    off();

    expect(store.getState().missions[0].phase).toBe('running');
    // 任务数组一次都没换引用 → 面板不会因这次无效操作重渲染（只有那条 warn 通知广播了一次）
    expect(refs.every((ref) => ref === before)).toBe(true);
    expect(store.getState().notices.some((n) => n.text.includes('不可执行'))).toBe(true);
  });

  test('assignMission 改指派对象；空名单 = 收回指派退回 draft', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.assignMission('mission-1', ['u3']);
    expect(store.getState().missions[0]).toMatchObject({ phase: 'pending', unitIds: ['u3'] });
    expect(store.getState().units.map((u) => u.missionId)).toEqual([null, null, 'mission-1']);

    manager.assignMission('mission-1', []);
    expect(store.getState().missions[0].phase).toBe('draft');
    expect(store.getState().units.map((u) => u.missionId)).toEqual([null, null, null]);
  });

  test('已开工的任务不能改指派（非法迁移不写库）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');

    expect(manager.assignMission('mission-1', ['u2'])).toBeNull();
    expect(store.getState().missions[0].unitIds).toEqual(['u1']);
  });

  test('未知单位被对账丢弃，并给出提示（悬空 id 不许留在任务上）', () => {
    const { store, manager } = setup();
    const mission = manager.createMission({ title: '侦察北门', unitIds: ['u1', 'ghost'] });
    expect(mission?.unitIds).toEqual(['u1']);
    expect(store.getState().notices.some((n) => n.text.includes('1 个不存在的单位'))).toBe(true);
  });

  test('completeMission 走回报路径：running → awaiting_review → done 并释放单位占用', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');
    expect(store.getState().missions[0].phase).toBe('running');

    // running 上直接关单被拒（空收尾关单的闸门：done 只认复核后的显式关闭）。
    expect(manager.completeMission('mission-1')).toBeNull();
    expect(store.getState().missions[0].phase).toBe('running');
    // @since task_1797009318241_10：任务完成回报落待复核，**不**直接关单。
    expect(manager.settleMission('mission-1')?.phase).toBe('awaiting_review');
    expect(store.getState().missions[0].phase).toBe('awaiting_review');
    // 复核后的显式关闭才落 done，并释放单位占用。
    expect(manager.completeMission('mission-1')?.phase).toBe('done');
    expect(store.getState().units[0].missionId).toBeNull();
    // 收尾后不能再操作：重复完成被判非法
    expect(manager.completeMission('mission-1')).toBeNull();
  });

  test('cancelMission 释放占用；终态不能再取消', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    expect(manager.cancelMission('mission-1')?.phase).toBe('cancelled');
    expect(store.getState().units[0].missionId).toBeNull();
    expect(manager.cancelMission('mission-1')).toBeNull();
  });

  test('removeMission 撤掉一条没开工的任务：任务消失，单位占用释放（@since v3.6 task_120）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '探针任务', unitIds: ['u1'] });
    expect(store.getState().missions[0].phase).toBe('pending');
    expect(store.getState().units[0].missionId).toBe('mission-1');

    const removed = manager.removeMission('mission-1');

    expect(removed?.id).toBe('mission-1');
    // 撤掉 = 从状态里消失（不留终态墓碑）
    expect(store.getState().missions).toHaveLength(0);
    // 占用的单位一并释放（否则 WorldState 内部自相矛盾）
    expect(store.getState().units.map((u) => u.missionId)).toEqual([null, null, null]);
  });

  test('removeMission 只认没开工的任务：在跑的撤不掉（撤任务不等于撤活儿）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');

    expect(manager.removeMission('mission-1')).toBeNull();
    expect(store.getState().missions[0].phase).toBe('running');
    expect(store.getState().units[0].missionId).toBe('mission-1');
    expect(store.getState().notices.some((n) => n.text.includes('不能撤掉'))).toBe(true);
  });

  test('removeMission 对终态任务拒绝（历史不改写）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });
    manager.cancelMission('mission-1');

    expect(manager.removeMission('mission-1')).toBeNull();
    expect(store.getState().missions[0].phase).toBe('cancelled');
  });

  test('未知 missionId → not-found：不写库，回 warn 通知', () => {
    const { store, manager } = setup();
    expect(manager.assignMission('nope', ['u1'])).toBeNull();
    expect(store.getState().missions).toHaveLength(0);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', text: '任务不存在' });
  });

  test('达到上限后拒绝新建（不静默挤掉在办任务），并回 warn 通知', () => {
    const { store, manager } = setup({ maxMissions: 2 });
    manager.createMission({ title: 'a', unitIds: ['u1'] });
    manager.createMission({ title: 'b', unitIds: ['u2'] });

    expect(manager.createMission({ title: 'c', unitIds: ['u3'] })).toBeNull();
    expect(store.getState().missions).toHaveLength(2);
    expect(store.getState().notices.some((n) => n.text.includes('上限'))).toBe(true);
  });

  test('超上限新建时先丢终态历史腾位置（在办任务一条都不能少）', () => {
    const { store, manager } = setup({ maxMissions: 2 });
    manager.createMission({ title: 'a', unitIds: ['u1'] });
    manager.createMission({ title: 'b', unitIds: ['u2'] });
    manager.cancelMission('mission-1'); // 'a' 进终态

    expect(manager.createMission({ title: 'c', unitIds: ['u3'] })?.id).toBe('mission-3');
    expect(store.getState().missions.map((m) => m.title)).toEqual(['b', 'c']);
  });

  test('一次命令只写一次 missions（广播有成本：状态变更不能刷两遍）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '侦察北门', unitIds: ['u1'] });

    const before = store.getState().missions;
    const refs: (readonly MissionView[])[] = [];
    const off = store.subscribe((state) => refs.push(state.missions));
    manager.decideMission('mission-1', 'accept');
    off();

    // 任务数组只换过一次引用；随后 pushNotice 那次广播带的是同一个引用，不算第二次写入
    expect(Array.from(new Set(refs)).filter((ref) => ref !== before)).toHaveLength(1);
  });
});

describe('纯投影工具', () => {
  test('reconcileAssignedUnits：去重 + 未知丢弃 + 上限截断', () => {
    expect(reconcileAssignedUnits(['u1', 'u1', 'ghost', '', 'u2'], ['u1', 'u2'])).toEqual(['u1', 'u2']);
    const huge = Array.from({ length: 300 }, (_, i) => `u${i}`);
    expect(reconcileAssignedUnits(huge, huge).length).toBe(256);
  });

  test('syncUnitMissions：非终态占用、终态释放、无变化返回原引用', () => {
    const mission: MissionView = { ...MISSION, phase: 'running' };
    const occupied = syncUnitMissions(UNITS, mission);
    expect(occupied.map((u) => u.missionId)).toEqual(['m-1', 'm-1', null]);
    // 已占用且名单没变 → 原引用（让 store 的引用判重对 units 也生效）
    expect(syncUnitMissions(occupied, mission)).toBe(occupied);
    expect(syncUnitMissions(occupied, { ...mission, phase: 'done' }).map((u) => u.missionId))
      .toEqual([null, null, null]);
  });
});

// ============================================================================
// 3. 闭环：HudCommand → 状态机 → WorldState 广播（真总线 + 真 runtime）
// ============================================================================

interface Loop {
  readonly store: CoreStore;
  readonly states: WorldState[];
  stop(): void;
}

function loop(units: UnitView[] = UNITS): Loop {
  resetBus();
  const store = createStore({ units });
  const states: WorldState[] = [];
  const offState: Unsubscribe = onState((state) => states.push(state));
  // 默认装配（不注入 mission）：这条路径本身要被验 —— 命令确实落到本运行时持有的状态里
  const runtime = createCoreRuntime({ store });
  const stop = runtime.start();
  return { store, states, stop: () => { stop(); offState(); resetBus(); } };
}

let cleanups: (() => void)[] = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(() => {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  resetBus();
});

describe('闭环：mission.* 命令 → 状态机 → WorldState 广播', () => {
  test('mission.create → missions 更新并广播', () => {
    const { store, states, stop } = loop();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '侦察北门', unitIds: ['u1', 'u2'] });

    expect(store.getState().missions[0]).toMatchObject({ title: '侦察北门', phase: 'pending' });
    const last = states[states.length - 1];
    expect(last.missions).toHaveLength(1);
    expect(last.units[0].missionId).toBe(last.missions[0].id);
  });

  test('mission.assign → 状态机 → WorldState.missions（确认前改人）', () => {
    const { store, states, stop } = loop();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '待指派', unitIds: [] });
    const missionId = store.getState().missions[0].id;
    expect(store.getState().missions[0].phase).toBe('draft');

    emitCommand({ type: 'mission.assign', missionId, unitIds: ['u3'] });

    expect(store.getState().missions[0]).toMatchObject({ phase: 'pending', unitIds: ['u3'] });
    expect(states[states.length - 1].missions[0].unitIds).toEqual(['u3']);
    expect(states[states.length - 1].units[2].missionId).toBe(missionId);
  });

  test('mission.confirm(accept) → 接单开工；mission.confirm(reject) → 作废并释放占用', () => {
    const { store, stop } = loop();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '侦察北门', unitIds: ['u1'] });
    const first = store.getState().missions[0].id;
    emitCommand({ type: 'mission.confirm', missionId: first, decision: 'accept' });
    expect(store.getState().missions[0].phase).toBe('running');

    emitCommand({ type: 'mission.create', title: '加固城墙', unitIds: ['u2'] });
    const second = store.getState().missions[1].id;
    emitCommand({ type: 'mission.confirm', missionId: second, decision: 'reject' });

    expect(store.getState().missions[1].phase).toBe('cancelled');
    expect(store.getState().units.map((u) => u.missionId)).toEqual([first, null, null]);
  });

  test('mission.cancel 停掉在办任务', () => {
    const { store, stop } = loop();
    cleanups.push(stop);

    emitCommand({ type: 'mission.create', title: '侦察北门', unitIds: ['u1'] });
    const missionId = store.getState().missions[0].id;
    emitCommand({ type: 'mission.cancel', missionId });

    expect(store.getState().missions[0].phase).toBe('cancelled');
    expect(store.getState().units[0].missionId).toBeNull();
  });

  test('mission.complete 只关待复核的编组任务；在跑的关不掉（@since task_1797009318241_10）', () => {
    const { store, stop } = loop();
    cleanups.push(stop);

    // running → complete 被拒（空收尾关单的闸门：done 只认复核后的显式关闭）
    emitCommand({ type: 'mission.create', title: '修完城墙', unitIds: ['u1'] });
    const missionId = store.getState().missions[0].id;
    emitCommand({ type: 'mission.confirm', missionId, decision: 'accept' });
    expect(store.getState().missions[0].phase).toBe('running');
    emitCommand({ type: 'mission.complete', missionId });
    expect(store.getState().missions[0].phase).toBe('running');

    // 待复核（awaiting_review）→ done：任务完成回报那一拍落待复核，父会话复核后显式关单。
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        mission.id === missionId ? { ...mission, phase: 'awaiting_review' } : mission),
    }));
    emitCommand({ type: 'mission.complete', missionId });
    expect(store.getState().missions[0].phase).toBe('done');

    // 没开工（pending）的关不掉：相位不变
    emitCommand({ type: 'mission.create', title: '侦察北门', unitIds: ['u2'] });
    const pendingId = store.getState().missions[1].id;
    emitCommand({ type: 'mission.complete', missionId: pendingId });
    expect(store.getState().missions[1].phase).toBe('pending');
  });

  test('mission.* 不再走 onUnhandled（已经落地的命令不许被当成"没接上"）', () => {
    resetBus();
    const store = createStore({ units: UNITS });
    const unhandled: string[] = [];
    const offState: Unsubscribe = onState(() => {});
    const runtime = createCoreRuntime({
      store,
      onUnhandled: (_channel, payload) => unhandled.push(payload.type),
    });
    const stop = runtime.start();
    cleanups.push(() => { stop(); offState(); });

    emitCommand({ type: 'mission.create', title: '侦察北门', unitIds: ['u1'] });
    const missionId = store.getState().missions[0].id;
    emitCommand({ type: 'mission.confirm', missionId, decision: 'accept' });
    emitCommand({ type: 'mission.cancel', missionId });

    expect(unhandled).toEqual([]);
  });
});
// ============================================================================
// 标题回写（@since v3.11，task_155）—— 标题不再由用户提供，由 Agent 首轮回报生成
// ============================================================================

describe('renameMission：改标题不改相位', () => {
  test('非终态 → 改标题（相位原样）', () => {
    const step = renameMission(missionAt('running'), '重构总线');
    expect(step.error).toBeUndefined();
    expect(step.changed).toBe(true);
    expect(step.next?.title).toBe('重构总线');
    expect(step.next?.phase).toBe('running');
  });

  test('标题 trim 后为空 → 拒（不擦掉占位又没东西可填）', () => {
    const step = renameMission(missionAt('running'), '   ');
    expect(step.error).toBeTruthy();
    expect(step.next?.title).toBe('侦察北门');
  });

  test('终态 → 拒（收尾后的任务不改写历史）', () => {
    expect(renameMission(missionAt('done'), '重构总线').error).toBeTruthy();
    expect(renameMission(missionAt('cancelled'), '重构总线').error).toBeTruthy();
  });

  test('与现标题相同 → changed=false（不制造无谓广播）', () => {
    const step = renameMission(missionAt('running'), '侦察北门');
    expect(step.error).toBeUndefined();
    expect(step.changed).toBe(false);
  });
});

describe('manager.applyGeneratedTitle：只补占位标题', () => {
  test('占位标题 → 换成生成的标题（静默，不发 Notice）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: MISSION_TITLE_PENDING, unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');
    const noticesBefore = store.getState().notices.length;

    const updated = manager.applyGeneratedTitle('mission-1', '重构总线');

    expect(updated?.title).toBe('重构总线');
    expect(store.getState().missions[0].title).toBe('重构总线');
    // 静默：状态里就看得见，不必再弹一条通知盖掉别的消息。
    expect(store.getState().notices).toHaveLength(noticesBefore);
  });

  test('标题不是占位 → 不覆盖（别人的标题不许被 worker 顶掉）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '人工起的标题', unitIds: ['u1'] });

    expect(manager.applyGeneratedTitle('mission-1', 'worker 给的')).toBeNull();
    expect(store.getState().missions[0].title).toBe('人工起的标题');
  });

  test('终态任务 → 不改（终态机只认 running 之后的流转）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: MISSION_TITLE_PENDING, unitIds: ['u1'] });
    manager.decideMission('mission-1', 'accept');
    manager.settleMission('mission-1'); // → awaiting_review（任务完成回报那一拍）
    manager.completeMission('mission-1'); // → done（复核后的显式关闭）

    expect(manager.applyGeneratedTitle('mission-1', '重构总线')).toBeNull();
    expect(store.getState().missions[0].title).toBe(MISSION_TITLE_PENDING);
  });

  test('任务不存在 / 空标题 → 静默拒绝', () => {
    const { manager } = setup();
    expect(manager.applyGeneratedTitle('mission-none', '重构总线')).toBeNull();
  });
});

// ============================================================================
// 动态拆解（@since task_201_02）—— manager 原子写入 + completeMission 父聚合验收门
// ============================================================================

/** 合法四段 brief（拆解合同要求全段非空）。 */
const CHILD_BRIEF = {
  requirements: '做子任务',
  acceptance: '子任务可验收',
  deliverables: '子任务交付物',
  constraints: '子任务约束',
};

/** 造一条合法子任务 spec（键名即身份，其余可覆盖）。 */
function spec(key: string, patch: Partial<MissionDecompositionSpec> = {}): MissionDecompositionSpec {
  return { key, title: `子任务 ${key}`, unitIds: [], brief: CHILD_BRIEF, ...patch };
}

/** 拆解失败前后的状态引用（missions / units 引用不变 = 零写入 = 面板零重渲染）。 */
function stateRefs(store: CoreStore): { missions: unknown; units: unknown } {
  const state = store.getState();
  return { missions: state.missions, units: state.units };
}

describe('manager.decomposeMission：一次原子拆解', () => {
  test('2 个子任务原子落库：parentId / decomposition / 真实 dependsOn / 单位占用一次到位', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    expect(parent.phase).toBe('draft');

    const result = manager.decomposeMission(parent.id, [
      spec('a', { unitIds: ['u1'], dependsOnKeys: ['b'] }),
      spec('b', { unitIds: ['u2'] }),
    ]);
    expect(result).not.toBeNull();

    const missions = store.getState().missions;
    expect(missions).toHaveLength(3);
    const [p, a, b] = missions;
    // 审计记录：按输入顺序的 key → 真实 id 映射（真实 id 由 manager 的 createId 生成）
    expect(p.decomposition).toEqual({
      at: expect.any(Number),
      children: [
        { key: 'a', missionId: a.id },
        { key: 'b', missionId: b.id },
      ],
    });
    // 子任务带父指针；客户端键依赖映射成真实 mission id
    expect(a.parentId).toBe(p.id);
    expect(a.dependsOn).toEqual([b.id]);
    expect(b.parentId).toBe(p.id);
    expect(b.dependsOn).toBeUndefined();
    // 名单非空的子任务直接进入 pending，单位占用同一次写入同步
    expect(a.phase).toBe('pending');
    expect(b.phase).toBe('pending');
    expect(store.getState().units.map((u) => u.missionId)).toEqual([a.id, b.id, null]);
    // 返回值 = 更新后的 parent + 全量 children
    expect(result!.parent.id).toBe(p.id);
    expect(result!.children.map((c) => c.id)).toEqual([a.id, b.id]);
  });

  test('非法 DAG（依赖成环）→ 拒绝：状态引用与 units 不变，没有半棵树', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: [] });

    const before = stateRefs(store);
    const result = manager.decomposeMission('mission-1', [
      spec('a', { dependsOnKeys: ['b'] }),
      spec('b', { dependsOnKeys: ['a'] }),
    ]);

    expect(result).toBeNull();
    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().units).toBe(before.units);
    expect(store.getState().missions).toHaveLength(1);
    expect(store.getState().notices.some((n) => n.text.includes('依赖成环'))).toBe(true);
  });

  test('重复拆解 → 拒绝（审计记录只此一份）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: [] });
    expect(manager.decomposeMission('mission-1', [spec('a'), spec('b')])).not.toBeNull();

    const before = stateRefs(store);
    const result = manager.decomposeMission('mission-1', [spec('c'), spec('d')]);

    expect(result).toBeNull();
    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().missions).toHaveLength(3);
    expect(store.getState().notices.some((n) => n.text.includes('已拆解过'))).toBe(true);
  });

  test('父任务终态 → 拒绝拆解', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: ['u1'] });
    manager.cancelMission('mission-1');

    const before = stateRefs(store);
    const result = manager.decomposeMission('mission-1', [spec('a'), spec('b')]);

    expect(result).toBeNull();
    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().notices.some((n) => n.text.includes('父任务已收尾'))).toBe(true);
  });

  test('父任务不存在 → not-found：不写库，回 warn 通知', () => {
    const { store, manager } = setup();

    const before = stateRefs(store);
    const result = manager.decomposeMission('nope', [spec('a'), spec('b')]);

    expect(result).toBeNull();
    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', text: '任务不存在' });
  });

  test('specs 为空 / 数量不在 2..6 → 拒绝', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: [] });

    expect(manager.decomposeMission('mission-1', [])).toBeNull();
    expect(manager.decomposeMission('mission-1', [spec('only-one')])).toBeNull();
    expect(store.getState().missions).toHaveLength(1);
    expect(store.getState().notices.some((n) => n.text.includes('数量不在允许区间'))).toBe(true);
  });

  test('容量不足 → 拒绝且不挤掉任何在办任务（状态引用与 units 不变）', () => {
    const { store, manager } = setup({ maxMissions: 2 });
    manager.createMission({ title: '父任务', unitIds: [] });
    manager.createMission({ title: '占位的', unitIds: ['u2'] });

    const before = stateRefs(store);
    const result = manager.decomposeMission('mission-1', [spec('a', { unitIds: ['u1'] }), spec('b')]);

    expect(result).toBeNull();
    expect(store.getState().missions).toBe(before.missions);
    expect(store.getState().units).toBe(before.units);
    expect(store.getState().missions).toHaveLength(2);
    expect(store.getState().notices.some((n) => n.text.includes('上限'))).toBe(true);
  });

  test('容量够但需腾位：只丢终态历史腾位置（在办任务一条不少）', () => {
    const { store, manager } = setup({ maxMissions: 3 });
    manager.createMission({ title: '父任务', unitIds: ['u1'] });
    manager.createMission({ title: '历史包袱', unitIds: ['u2'] });
    manager.cancelMission('mission-2'); // 终态历史，可腾

    const result = manager.decomposeMission('mission-1', [spec('a', { unitIds: ['u1'] }), spec('b')]);

    expect(result).not.toBeNull();
    const missions = store.getState().missions;
    expect(missions).toHaveLength(3);
    // 父任务（在办）没被腾掉，终态历史让了位
    expect(missions.map((m) => m.title)).toEqual(['父任务', '子任务 a', '子任务 b']);
  });

  test('生成的 id 与既有任务冲突 → 拒绝（拆解绝不覆盖任何已存在的任务）', () => {
    const store = createStore({ units: UNITS });
    const manager = createMissionManager({ store, createId: () => 'dup-id' });
    manager.createMission({ title: '父任务', unitIds: [] });

    const result = manager.decomposeMission('dup-id', [spec('a'), spec('b')]);

    expect(result).toBeNull();
    expect(store.getState().missions).toHaveLength(1);
    expect(store.getState().notices.some((n) => n.text.includes('id 冲突'))).toBe(true);
  });

  test('未知单位按既有 reconcile 口径丢弃并播报（悬空 id 不进子任务）', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: [] });

    const result = manager.decomposeMission('mission-1', [
      spec('a', { unitIds: ['u1', 'ghost'] }),
      spec('b'),
    ]);

    expect(result).not.toBeNull();
    const childA = store.getState().missions[1];
    expect(childA.unitIds).toEqual(['u1']);
    expect(store.getState().notices.some((n) => n.text.includes('1 个不存在的单位'))).toBe(true);
  });

  test('子任务可声明自己的副本归属：跨副本拆解各回各的 scope，容量按副本各查各的', () => {
    const { store, manager } = setup();
    manager.createMission({ title: '父任务', unitIds: [] });

    const result = manager.decomposeMission('mission-1', [
      spec('a', { unitIds: ['u1'] }),
      spec('b', { instanceId: 'wsp_other' }),
    ]);

    expect(result).not.toBeNull();
    const [, a, b] = store.getState().missions;
    // a 缺省继承父任务的归属（manager 建的父任务带显式 instanceId = 默认沙盒）
    expect(a.instanceId).toBe('wsp_sandbox');
    expect(b.instanceId).toBe('wsp_other');
  });
});

describe('completeMission 父聚合验收门（@since task_201_02）', () => {
  /**
   * 造一棵最小父子树：父任务 running；子任务 a 带单位（pending）、子任务 b 无单位（draft）。
   * 子任务 id 按 missions 顺序：[父, a, b]。
   */
  function tree() {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept'); // → running
    const missions = store.getState().missions;
    const ids = { parent: parent.id, a: missions[1].id, b: missions[2].id };
    /**
     * 把一条子任务推到 done（draft 先指派；pending 先接单）。
     * @since task_1797009318241_10：完成任务先落待复核（settle），再显式关单（complete）。
     */
    const finishChild = (id: string): void => {
      const mission = store.getState().missions.find((m) => m.id === id)!;
      if (mission.phase === 'draft') manager.assignMission(id, ['u2']);
      manager.decideMission(id, 'accept');
      manager.settleMission(id);
      manager.completeMission(id);
    };
    /** 父任务先落待复核（任务完成回报那一拍），再显式关单 —— 相位守门只认 awaiting_review。 */
    const closeParent = (id: string): ReturnType<typeof manager.completeMission> => {
      manager.settleMission(id);
      return manager.completeMission(id);
    };
    return { store, manager, ids, finishChild, closeParent };
  }

  test('有未完成子任务 → 拒绝 done，列出全部未收尾 ids（@since task_1797194520324_7：cancelled 算已结算）', () => {
    const { store, manager, ids, finishChild, closeParent } = tree();
    expect(store.getState().missions[0].phase).toBe('running');

    // a pending + b draft：两个都未完成
    expect(closeParent(ids.parent)).toBeNull();
    expect(store.getState().missions[0].phase).toBe('awaiting_review'); // 未被推进到 done
    let notice = store.getState().notices.find((n) => n.text.includes('聚合验收未过'));
    expect(notice).toBeDefined();
    expect(notice!.text).toContain('2 个子任务未完成');
    expect(notice!.text).toContain('子任务 a'); // 人能看懂：带标题
    expect(notice!.text).toContain('子任务 b');

    // a cancelled 也算已结算（@since task_1797194520324_7：叫停 = 合法终态，不再挡父门）；
    // b 仍在办（draft）—— 挡门的只剩 b：通知如实点名 b、不把 cancelled 算进去。
    manager.cancelMission(ids.a);
    expect(closeParent(ids.parent)).toBeNull();
    expect(store.getState().missions[0].phase).toBe('awaiting_review');
    // pushNotice 最新在前：filter 后取 [0] = 最近一次拒绝的通知
    notice = store.getState().notices.filter((n) => n.text.includes('聚合验收未过'))[0];
    expect(notice!.text).toContain(ids.b);
    expect(notice!.text).not.toContain(ids.a);

    // b 也收尾后（a=cancelled 已结算 + b=done）⇒ 父任务放行收尾（@since task_1797194520324_7）
    finishChild(ids.b);
    expect(closeParent(ids.parent)?.phase).toBe('done');
  });

  test('审计声明但 missions 缺失的 child 也阻塞父门（不"看不见就放行"）', () => {
    const { store, manager, ids, closeParent } = tree();
    // 模拟"记录声明但子任务缺失"（快照恢复时子任务被判脏丢弃的同一形态）
    store.setState((state) => ({
      ...state,
      missions: state.missions.filter((mission) => mission.id !== ids.a),
    }));

    expect(closeParent(ids.parent)).toBeNull();
    const notice = store.getState().notices.filter((n) => n.text.includes('聚合验收未过'))[0];
    expect(notice!.text).toContain(ids.a);
    expect(store.getState().missions[0].phase).toBe('awaiting_review');
  });

  test('子任务全部 done → 放行；无子任务的旧 mission 行为不变', () => {
    const { store, manager, ids, finishChild, closeParent } = tree();

    finishChild(ids.b);
    finishChild(ids.a);
    expect(closeParent(ids.parent)?.phase).toBe('done');

    // 无子任务的 mission 不受这道门影响（既有行为）
    const plain = manager.createMission({ title: '独立任务', unitIds: ['u1'] })!;
    manager.decideMission(plain.id, 'accept');
    manager.settleMission(plain.id);
    expect(manager.completeMission(plain.id)?.phase).toBe('done');
  });

  test('跨 instance 子任务按包语义（记录权威）参与父门', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    // b 声明到另一个副本：legacy「同 instance」口径看不见它，记录权威必须算它
    manager.decomposeMission(parent.id, [
      spec('a', { unitIds: ['u1'] }),
      spec('b', { instanceId: 'wsp_other' }),
    ]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');

    // b 还没 done → 即使它在别的副本也阻塞父门
    // @since task_1797009318241_10：完成任务先落待复核（settle），再显式关单（complete）。
    const finishChild = (id: string): void => {
      const mission = store.getState().missions.find((m) => m.id === id)!;
      if (mission.phase === 'draft') manager.assignMission(id, ['u2']);
      manager.decideMission(id, 'accept');
      manager.settleMission(id);
      manager.completeMission(id);
    };
    const missions = store.getState().missions;
    const aId = missions[1].id;
    const bId = missions[2].id;
    // 相位守门只认 awaiting_review（@since task_1797009318241_10）：先落待复核再关单。
    const closeParent = (): ReturnType<typeof manager.completeMission> => {
      manager.settleMission(parent.id);
      return manager.completeMission(parent.id);
    };
    expect(closeParent()).toBeNull();

    finishChild(aId);
    // a 已 done、b（跨副本）未 done → 仍拒绝，且只报 b（记录权威：legacy 口径看不见 b）
    expect(closeParent()).toBeNull();
    const notice = store.getState().notices.filter((n) => n.text.includes('聚合验收未过'))[0];
    expect(notice!.text).toContain('子任务 b');
    expect(notice!.text).not.toContain('子任务 a');

    finishChild(bId);
    expect(closeParent()?.phase).toBe('done');
  });

  test('既有非法状态迁移优先级不变：draft 父任务报"不可执行"，不报聚合验收', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a'), spec('b')]);
    // 父任务还是 draft（未指派未确认）—— 非法迁移先说话
    expect(manager.completeMission(parent.id)).toBeNull();
    expect(store.getState().notices.some((n) => n.text.includes('不可执行'))).toBe(true);
    expect(store.getState().notices.some((n) => n.text.includes('聚合验收未过'))).toBe(false);
  });

  test('叫停不受父门限制：有未完成子任务的父任务仍可取消', () => {
    const { store, manager, ids } = tree();
    expect(manager.cancelMission(ids.parent)?.phase).toBe('cancelled');
    // 按 id 读回（不按名册下标）：进终态的那条会被移到名册末尾（task_1797182697845_38
    // 的淘汰顺序纠正 —— 终态段按收尾先后排队），名册下标不是这条单的地址。
    expect(store.getState().missions.find((m) => m.id === ids.parent)?.phase).toBe('cancelled');
  });
});

// ============================================================================
// 子任务没传 units ⇒ 继承父任务并落 pending（task_1796772010500_5）
// ============================================================================

/**
 * 没传 units 的子任务 spec：unitIds 键**不出现**（= 继承父任务 units）。
 * 与 spec(key)（显式 unitIds: [] = 待指派草稿）是两种意图，不能互相替代。
 */
function specInherit(key: string): MissionDecompositionSpec {
  return { key, title: `子任务 ${key}`, brief: CHILD_BRIEF };
}

describe('manager.decomposeMission：没传 units 的子任务继承父任务并落 pending', () => {
  test('父任务带 1 个单位、6 个子任务都没传 units ⇒ 全部 pending，unitIds 等于父任务的', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: ['u1'] })!;
    expect(parent.phase).toBe('pending');

    const result = manager.decomposeMission(
      parent.id,
      ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => specInherit(key))
    );

    expect(result).not.toBeNull();
    for (const child of result!.children) {
      expect({ phase: child.phase, unitIds: child.unitIds }).toEqual({ phase: 'pending', unitIds: ['u1'] });
      expect(child.parentId).toBe(parent.id);
    }
    // 落库的与回执逐条一致（真机故障是名册与回执里都是 draft / 空名单）
    expect(
      store
        .getState()
        .missions.filter((mission) => mission.parentId === parent.id)
        .map((mission) => [mission.phase, mission.unitIds])
    ).toEqual(Array.from({ length: 6 }, () => ['pending', ['u1']]));
    // 继承到了单位：既没有 dropped，也没有「没继承到单位」的播报
    expect(store.getState().notices.some((n) => n.text.includes('不存在的单位'))).toBe(false);
    expect(store.getState().notices.some((n) => n.text.includes('没继承到单位'))).toBe(false);
  });

  test('其中一条显式 units: [] ⇒ 那一条是 draft（待指派草稿），其余继承并落 pending', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: ['u1'] })!;

    const result = manager.decomposeMission(parent.id, [specInherit('a'), spec('b'), specInherit('c')]);

    expect(result!.children.map((child) => [child.phase, child.unitIds])).toEqual([
      ['pending', ['u1']],
      ['draft', []],
      ['pending', ['u1']],
    ]);
    // 显式 [] 是调用方自己要的草稿，不算「没继承到」—— 不播报
    expect(store.getState().notices.some((n) => n.text.includes('没继承到单位'))).toBe(false);
  });

  test('父任务也是 draft（没单位）⇒ 没传 units 的子任务仍是 draft，并播报一条 info 通知', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    expect(parent.phase).toBe('draft');

    const result = manager.decomposeMission(parent.id, [specInherit('a'), specInherit('b')]);

    expect(result!.children.map((child) => [child.phase, child.unitIds])).toEqual([
      ['draft', []],
      ['draft', []],
    ]);
    const notice = store.getState().notices.find((n) => n.text.includes('没继承到单位'));
    // info 级：拆解本身成功了，warn 会被命令面（world-sync）当成 core 拒绝的证据
    expect(notice).toMatchObject({ level: 'info' });
    expect(notice!.text).toContain('2 个子任务');
  });

  test('拆解后单位占用不被子任务抢走：unit.missionId 仍是父任务 id', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: ['u1'] })!;
    expect(store.getState().units[0].missionId).toBe(parent.id);

    const result = manager.decomposeMission(parent.id, [
      spec('a', { unitIds: ['u1', 'u3'] }),
      specInherit('b'),
    ]);

    // u1 在父任务名单上 ⇒ 仍挂父任务（最后同步的是父任务，不是子任务 b）；
    // u3 不在父任务名单里 ⇒ 归显式指派它的子任务 a（既有口径不变）；u2 没人指派。
    expect(store.getState().units.map((u) => u.missionId)).toEqual([parent.id, null, result!.children[0].id]);
    // 子任务的 unitIds 照常带着父任务的单位（confirm / 指派读的是它）
    expect(result!.children.map((child) => child.unitIds)).toEqual([['u1', 'u3'], ['u1']]);
  });

  test('父任务 units 里有已不存在的单位 ⇒ 继承时被剔掉、dropped_units 报数，其余单位照常继承', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: ['u1', 'u2'] })!;
    // u2 在拆解前离线：从战场上拿掉（父任务名单里还留着它）
    store.setState((state) => ({ ...state, units: state.units.filter((unit) => unit.id !== 'u2') }));

    const result = manager.decomposeMission(parent.id, [specInherit('a'), specInherit('b')]);

    expect(result!.children.map((child) => [child.phase, child.unitIds])).toEqual([
      ['pending', ['u1']],
      ['pending', ['u1']],
    ]);
    // 两条子任务各继承到 1 个已不存在的单位 ⇒ dropped = 2，与 create 同一处播报
    expect(store.getState().notices.some((n) => n.text.includes('2 个不存在的单位'))).toBe(true);
    expect(store.getState().notices.some((n) => n.text.includes('没继承到单位'))).toBe(false);
  });

  test('父任务的单位全部已不存在 ⇒ 继承名单被剔空：子任务 draft，dropped 与「没继承到」都播报', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: ['u1'] })!;
    store.setState((state) => ({ ...state, units: state.units.filter((unit) => unit.id !== 'u1') }));

    const result = manager.decomposeMission(parent.id, [specInherit('a'), specInherit('b')]);

    expect(result!.children.map((child) => [child.phase, child.unitIds])).toEqual([['draft', []], ['draft', []]]);
    expect(store.getState().notices.some((n) => n.text.includes('2 个不存在的单位'))).toBe(true);
    expect(store.getState().notices.some((n) => n.text.includes('2 个子任务没继承到单位'))).toBe(true);
  });
});
