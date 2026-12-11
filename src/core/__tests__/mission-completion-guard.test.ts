/**
 * 单测：completeMission 的关单守门端口（mission_1796617749310_16 R1，core/mission/manager.ts）。
 *
 * 守门判定由组合根注入，core 不读账本 —— 这里用真 store + 注入的假守门验证：
 *   1. 不设守门 = 行为与此前完全一致；
 *   2. 守门拒绝 ⇒ 关不了单、任务原样不动、结构化上报 + Notice；
 *   3. 只有**待复核**（awaiting_review）的任务才问守门，非法迁移照旧
 *      （@since task_1797009318241_10：complete 的相位守门从 running 改成 awaiting_review ——
 *       done 只认复核后的显式关闭，守门跟着改口径，否则这道门在新链路上永远不会被问到）；
 *   4. 守门先于父任务聚合验收门。
 *
 * 夹具照 mission.test.ts 的 setup()：id 按前缀各自计数；now 用真实时钟（假时钟会让通知一落地就被剔掉）。
 */

import type { CoreCommandRejection } from '../command-rejection';
import {
  createMissionManager,
  type MissionCompletionGuard,
  type MissionCompletionGuardResult,
  type MissionManager,
  type MissionManagerOptions,
} from '../mission';
import type { MissionDecompositionSpec } from '../mission/machine';
import { createStore, type CoreStore } from '../store';
import type { MissionView, UnitView } from '../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5 },
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

/** 一律拒绝的守门（需求门没过）。 */
const REFUSE: MissionCompletionGuard = () => ({
  ok: false,
  code: 'requirement-gate-not-passed',
  detail: '需求澄清还有 2 个问题待答',
});

type SetupOptions = Pick<MissionManagerOptions, 'completionGuard' | 'onRejection'>;

function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    completionGuard: options.completionGuard,
    onRejection: options.onRejection,
  });
  return { store, manager };
}

/** 造一条收集结构化上报的夹具。 */
function setupWithRejections(options: Omit<SetupOptions, 'onRejection'> = {}) {
  const rejections: CoreCommandRejection[] = [];
  const { store, manager } = setup({ ...options, onRejection: (rejection) => rejections.push(rejection) });
  return { store, manager, rejections };
}

/** 立一条任务并接单 ⇒ running（指派名单非空 ⇒ pending，accept ⇒ running）。 */
function runningMission(manager: MissionManager, title = '接入需求门账本'): MissionView {
  const mission = manager.createMission({ title, unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  return mission;
}

/**
 * 把一条 running 的任务推到**待复核**（awaiting_review）——
 * @since task_1797009318241_10：任务完成回报只落待复核，关单是父会话复核后的显式动作。
 */
function reviewMission(manager: MissionManager, title = '接入需求门账本'): MissionView {
  const mission = runningMission(manager, title);
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

/** 写入前后的状态引用（missions / units 引用不变 = 零写入）。 */
function stateRefs(store: CoreStore): { missions: unknown; units: unknown } {
  const state = store.getState();
  return { missions: state.missions, units: state.units };
}

function warnNotices(store: CoreStore): readonly string[] {
  return store
    .getState()
    .notices.filter((notice) => notice.level === 'warn')
    .map((notice) => notice.text);
}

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

describe('completeMission 关单守门端口（@since mission_1796617749310_16 R1）', () => {
  test('不设守门 ⇒ 行为不变：待复核 → done；pending 仍报不可执行；不存在仍报 not-found', () => {
    const { store, manager, rejections } = setupWithRejections();

    const running = reviewMission(manager);
    expect(manager.completeMission(running.id)?.phase).toBe('done');
    expect(missionOf(store, running.id)?.phase).toBe('done');

    // pending（已指派未接单）上 complete = 非法迁移，照旧
    const pending = manager.createMission({ title: '待确认', unitIds: ['u2'] })!;
    expect(pending.phase).toBe('pending');
    expect(manager.completeMission(pending.id)).toBeNull();
    expect(missionOf(store, pending.id)?.phase).toBe('pending');

    expect(manager.completeMission('mission-nope')).toBeNull();
    expect(rejections.map((rejection) => [rejection.command, rejection.code, rejection.targetId])).toEqual([
      ['mission.complete', 'illegal-transition', pending.id],
      ['mission.complete', 'not-found', 'mission-nope'],
    ]);
  });

  test('守门 ok: false ⇒ 返回 null、任务仍是 running、上报 requirement-gate-not-passed、有 warn Notice', () => {
    const guard = jest.fn(REFUSE);
    const { store, manager, rejections } = setupWithRejections({ completionGuard: guard });

    const mission = reviewMission(manager);
    const before = stateRefs(store);

    expect(manager.completeMission(mission.id)).toBeNull();

    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard.mock.calls[0][0]).toMatchObject({ id: mission.id, phase: 'awaiting_review', title: '接入需求门账本' });
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 任务原样不动：missions / units 的引用都没换，单位占用不变
    expect(stateRefs(store)).toEqual(before);
    expect(store.getState().units[0].missionId).toBe(mission.id);

    expect(rejections).toHaveLength(1);
    expect(rejections[0]).toMatchObject({
      command: 'mission.complete',
      code: 'requirement-gate-not-passed',
      targetId: mission.id,
    });

    expect(warnNotices(store)).toEqual(['任务「接入需求门账本」不能关单：需求澄清还有 2 个问题待答']);
  });

  test('守门 ok: true ⇒ 放行到 done', () => {
    const guard = jest.fn<MissionCompletionGuardResult, [MissionView]>(() => ({ ok: true }));
    const { store, manager, rejections } = setupWithRejections({ completionGuard: guard });

    const mission = reviewMission(manager);
    const done = manager.completeMission(mission.id);
    expect(done?.phase).toBe('done');
    expect(done?.id).toBe(mission.id);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(rejections).toEqual([]);
    // done 后单位占用释放（既有行为不变）
    expect(store.getState().units[0].missionId).toBeNull();
  });

  test('任务不是待复核（pending / draft / 已 done）时守门没被调用，仍走原来的路径', () => {
    const guard = jest.fn(REFUSE);
    const { store, manager, rejections } = setupWithRejections({ completionGuard: guard });

    const pending = manager.createMission({ title: '待确认', unitIds: ['u2'] })!;
    expect(manager.completeMission(pending.id)).toBeNull();

    expect(guard).not.toHaveBeenCalled();
    expect(rejections).toHaveLength(1);
    expect(rejections[0]).toMatchObject({
      command: 'mission.complete',
      code: 'illegal-transition',
      targetId: pending.id,
    });
    expect(missionOf(store, pending.id)?.phase).toBe('pending');
    expect(store.getState().notices.some((notice) => notice.text.includes('不可执行'))).toBe(true);
    expect(store.getState().notices.some((notice) => notice.text.includes('不能关单'))).toBe(false);

    // draft（从未指派）与已 done 的任务同样不问守门
    const draft = manager.createMission({ title: '草稿', unitIds: [] })!;
    expect(manager.completeMission(draft.id)).toBeNull();
    expect(missionOf(store, draft.id)?.phase).toBe('draft');

    // running（还在干）也不问守门 —— complete 的相位守门只认 awaiting_review。
    const running = runningMission(manager, '还在跑');
    expect(manager.completeMission(running.id)).toBeNull();
    expect(missionOf(store, running.id)?.phase).toBe('running');

    guard.mockImplementation(() => ({ ok: true }));
    const done = reviewMission(manager, '另一条');
    expect(manager.completeMission(done.id)?.phase).toBe('done');
    expect(manager.completeMission(done.id)).toBeNull();
    expect(missionOf(store, done.id)?.phase).toBe('done');
    // 唯一一次调用 = 那条待复核的任务
    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard.mock.calls[0][0]).toMatchObject({ id: done.id, phase: 'awaiting_review' });
  });

  test('守门先于父任务聚合验收：有未完成子任务 + 守门拒绝 ⇒ 上报的是 requirement-gate-not-passed', () => {
    const guard = jest.fn(REFUSE);
    const { store, manager, rejections } = setupWithRejections({ completionGuard: guard });

    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u2'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept'); // → running
    manager.settleMission(parent.id); // → awaiting_review（任务完成回报那一拍）
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');

    expect(manager.completeMission(parent.id)).toBeNull();
    expect(guard).toHaveBeenCalledTimes(1);
    expect(rejections.map((rejection) => rejection.code)).toEqual(['requirement-gate-not-passed']);
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');
    expect(warnNotices(store)).toEqual(['任务「父任务」不能关单：需求澄清还有 2 个问题待答']);
    // 没有走到聚合验收门（它的说法不出现）
    expect(store.getState().notices.some((notice) => notice.text.includes('聚合验收未过'))).toBe(false);

    // 守门放行后，聚合验收门照旧说话（守门不抢它的活）
    guard.mockImplementation(() => ({ ok: true }));
    expect(manager.completeMission(parent.id)).toBeNull();
    expect(rejections.map((rejection) => rejection.code)).toEqual([
      'requirement-gate-not-passed',
      'children-incomplete',
    ]);
    expect(store.getState().notices.some((notice) => notice.text.includes('聚合验收未过'))).toBe(true);
  });

  test('守门自己抛异常 ⇒ 按没放行处理（fail closed），不向外抛', () => {
    const { store, manager, rejections } = setupWithRejections({
      completionGuard: () => {
        throw new Error('账本读不出来');
      },
    });
    const mission = reviewMission(manager);

    expect(() => manager.completeMission(mission.id)).not.toThrow();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections).toMatchObject([
      { command: 'mission.complete', code: 'requirement-gate-not-passed', targetId: mission.id },
    ]);
    expect(warnNotices(store)).toEqual(['任务「接入需求门账本」不能关单：守门判定出错：账本读不出来']);
  });

  test('守门只拦关单：检查点与叫停不受影响', () => {
    const guard = jest.fn(REFUSE);
    const { store, manager } = setup({ completionGuard: guard });

    const mission = runningMission(manager);
    expect(manager.checkpointMission(mission.id, '记一笔')).not.toBeNull();
    expect(manager.cancelMission(mission.id)?.phase).toBe('cancelled');
    expect(guard).not.toHaveBeenCalled();
    expect(missionOf(store, mission.id)?.phase).toBe('cancelled');
  });
});
