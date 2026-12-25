/**
 * 文件职责：confirm 的**在制容量门**契约测试（task_1798217040044_35）——
 *   四颗钉：① 满载拒（零部分推进）；② 释放后放行；③ 边界值（恰好占满不拒，+1 才拒）；
 *   ④ 既有 pending 重确认不重复计数（重复拒绝不累积占用；已计数者重放行自占不叠加）。
 *   另钉住上限读口链（构造参数 → 模块级登记处 → 缺席 = 闸休眠）与
 *   「同一配置源」（resolveMissionWipLimit：逐实例覆盖 → 全局 limit → 缺省 2）。
 *
 * 输入：真 core store + 真 core mission manager（不打桩 —— 确认要真过一遍相位机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core；每个用例一份隔离 store，跑完即弃；
 *   2. 登记处用完必撤（afterEach setMissionWipLimitReader(null)）——
 *      模块级状态跨用例泄漏是登记处测试的头号事故源（settlement 同款纪律）；
 *   3. 不新增相位取值 —— confirmed / pending / cancelled / running 都是既有词。
 *
 * 夹具口径（照 mission-withdraw.test.ts 的先例）：**占用者**用 store.setState 手工置到
 * confirmed（等价且零桩 —— 它只当在制名额，不走相位机）；**候选**走真 decideMission(accept)
 * 合并串 —— 本配置下接单即开工，过门后直接落 running（车道熔断是显式选项，这里走真默认链）。
 */

import {
  createMissionManager,
  getMissionWipLimitReader,
  missionWipCapacityDecision,
  setMissionWipLimitReader,
  type MissionManager,
} from '../index';
import { DEFAULT_MISSION_WIP_LIMIT } from '../../types';
import { defaultPolicy } from '../../dispatch-policy/defaults';
import { resolveMissionWipLimit } from '../../dispatch-policy/mission-wip';
import { buildWipOccupancy } from '../wip';
import { createStore, type CoreStore } from '../../store';
import type { CoreCommandRejection } from '../../command-rejection';
import type { DispatchPolicy } from '../../dispatch-policy/types';
import type { CharacterTask, MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

type Rejection = CoreCommandRejection;

describe('decideMission 的在制容量门（task_1798217040044_35）', () => {
  let store: CoreStore;
  let manager: MissionManager;
  let seq: Record<string, number>;
  let rejections: Rejection[];
  /** 用例内可调的生效上限（构造参数读口闭包读它 —— 读口在 confirm 那一刻才取值）。 */
  let limit: number;

  const warnNotices = (s: CoreStore): string[] =>
    s.getState().notices.filter((notice) => notice.level === 'warn').map((notice) => notice.text);

  const occupancyCount = (): number =>
    buildWipOccupancy({
      missions: store.getState().missions,
      tasks: store.getState().tasks ?? [],
      instanceId: null,
    }).count;

  /**
   * 造一条**占用者**：真链路建到 pending，再手工把相位置成 confirmed
   * （既有测试可接受做法 —— withdraw 测试同款；它只占名额，不走相位机）。
   */
  function occupyMission(title = '在制单'): MissionView {
    const created = manager.createMission({ title, unitIds: ['u1'] });
    expect(created?.phase).toBe('pending');
    const id = (created as MissionView).id;
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((item) =>
        item.id === id ? { ...item, phase: 'confirmed' as const } : item
      ),
    }));
    const occupied = store.getState().missions.find((item) => item.id === id);
    expect(occupied?.phase).toBe('confirmed');
    return occupied as MissionView;
  }

  /** 建一条 pending 候选（候选才走真 confirm 门）。 */
  function newCandidate(title = '候选单'): MissionView {
    const created = manager.createMission({ title, unitIds: ['u1'] }) as MissionView;
    expect(created.phase).toBe('pending');
    return created;
  }

  const phaseOf = (id: string): string | undefined =>
    (store.getState().missions ?? []).find((item) => item.id === id)?.phase;

  beforeEach(() => {
    seq = { n: 0 };
    rejections = [];
    limit = DEFAULT_MISSION_WIP_LIMIT;
    store = createStore({ units: UNITS });
    manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_test_${++seq.n}`,
      onRejection: (rejection) => rejections.push(rejection),
      // 构造参数读口：读用例可调的 limit（缺省 2 —— 与生产缺省同值）。
      wipLimitReader: () => limit,
    });
  });

  afterEach(() => {
    // 登记处纪律：用例走构造参数读口，这里撤下登记处，防跨用例污染。
    setMissionWipLimitReader(null);
  });

  it('① 满载拒：相位原样落回 pending、零部分推进，拒绝码与占用/上限齐备', () => {
    const first = occupyMission('在制一');
    const second = occupyMission('在制二');
    expect(occupancyCount()).toBe(2);

    const candidate = newCandidate('候选单');

    // 满载（2/2）再确认 ⇒ 拒。
    expect(manager.decideMission(candidate.id, 'accept')).toBeNull();
    const rejection = rejections.find((item) => item.code === 'mission-wip-limit-reached');
    expect(rejection).toBeDefined();
    expect(rejection?.command).toBe('mission.confirm');
    expect(rejection?.targetId).toBe(candidate.id);

    // 零部分推进：相位纹丝不动（pending），占用没有变（还是 2 —— 拒绝不占位）。
    expect(phaseOf(candidate.id)).toBe('pending');
    expect(occupancyCount()).toBe(2);

    // 人话可判别：占用/上限 + 占用者点名（前两条短码）。
    const gateNotice = warnNotices(store).find((text) => text.includes('在制容量门'));
    expect(gateNotice).toBeDefined();
    expect(gateNotice).toContain('2/2');
    expect(gateNotice).toContain(first.id);
    expect(gateNotice).toContain(second.id);

    // 守门只认 accept：满载时对同一条显式「拒单」仍放行（撤单永远允许 —— 与依赖门同一铁律）。
    const refused = manager.decideMission(candidate.id, 'reject');
    expect(refused?.phase).toBe('cancelled');
    expect(rejections.some((item) => item.code === 'illegal-transition')).toBe(false);
  });

  it('② 释放后放行：撤回一条占用，名额立即归还，第三次确认成功', () => {
    const first = occupyMission('在制一');
    occupyMission('在制二');
    const candidate = newCandidate('候选单');
    expect(manager.decideMission(candidate.id, 'accept')).toBeNull();
    expect(phaseOf(candidate.id)).toBe('pending');

    // 释放：零挂载 confirmed 撤回 → pending（pending 不计数 ⇒ 名额立即归还）。
    const withdrawn = manager.withdrawMissionConfirmation(first.id);
    expect(withdrawn?.phase).toBe('pending');
    expect(occupancyCount()).toBe(1);

    // 同一条第三次确认：这次过门（接单即开工的既有合并不动 —— 过门后一路到 running）。
    const admitted = manager.decideMission(candidate.id, 'accept');
    expect(admitted?.phase).toBe('running');
    expect(occupancyCount()).toBe(2);
  });

  it('③ 边界值：恰好占满（projected === limit）不拒，+1 才拒（与网关预检同一拒线）', () => {
    limit = 1;
    // 第 1 条：空位确认 ⇒ projected = 1 ≤ 1 放行 —— 「达到上限」不是「超出上限」。
    const candidate = newCandidate('边界一');
    const admitted = manager.decideMission(candidate.id, 'accept');
    expect(admitted?.phase).toBe('running');
    expect(occupancyCount()).toBe(1);

    // +1：真要挤进新名额 ⇒ 拒。
    const second = newCandidate('边界二');
    expect(manager.decideMission(second.id, 'accept')).toBeNull();
    expect(phaseOf(second.id)).toBe('pending');
    expect(rejections.some((item) => item.code === 'mission-wip-limit-reached')).toBe(true);
    expect(warnNotices(store).find((text) => text.includes('1/1'))).toBeDefined();

    // 上限放宽后同一条再确认 ⇒ 放行（上限是活的策略值，不是建单时凝固的快照）。
    limit = 2;
    const reopened = manager.decideMission(second.id, 'accept');
    expect(reopened?.phase).toBe('running');
  });

  it('④ 重确认不重复计数：重复拒绝不累积占用；已计数者重放行自占不叠加（纯判据钉死）', () => {
    occupyMission('占用一');
    const second = occupyMission('占用二');
    const candidate = newCandidate('候选单');

    // 第一次拒（2/2，projected = 2 + 1 > 2）。
    expect(manager.decideMission(candidate.id, 'accept')).toBeNull();
    expect(rejections.filter((item) => item.code === 'mission-wip-limit-reached')).toHaveLength(1);

    // 重确认：候选还在 pending（没进计数相位），占用还是那 2 个 —— 不因上次拒绝而累积；
    // 再拒一次，占用依旧 2（拒绝零推进、零占位）。
    expect(manager.decideMission(candidate.id, 'accept')).toBeNull();
    expect(phaseOf(candidate.id)).toBe('pending');
    expect(occupancyCount()).toBe(2);
    expect(rejections.filter((item) => item.code === 'mission-wip-limit-reached')).toHaveLength(2);
    expect(rejections[1]?.targetId).toBe(candidate.id);
    expect(warnNotices(store).filter((text) => text.includes('2/2'))).toHaveLength(2);

    // 已计数者自占不叠加（判据面钉死）：confirmed 候选重放行 ⇒
    //   projected = 2 + 0 = 2 ⇒ 过门（它占的名额第一次 confirm 就占了）；
    //   同一份占用换 pending 候选 ⇒ projected = 2 + 1 = 3 > 2 ⇒ 拒。
    //   ⚠ 真链路二次放行的入口（token 超阈拆串 confirmed → running）需要注入 tokenBudget，
    //   createMission 入参不收预算，本测试不改相位取值 ⇒ 判据钉在纯函数上（等价且零桩，
    //   与 mission-withdraw.test.ts「手工置相位等价」同一取舍）。
    const selfOccupied = missionWipCapacityDecision({
      mission: second,
      missions: store.getState().missions,
      tasks: store.getState().tasks ?? [],
      instanceId: null,
      limit: 2,
    });
    expect(selfOccupied).toEqual({ ok: true, count: 2, limit: 2 });
    const stillPending = missionWipCapacityDecision({
      mission: store.getState().missions.find((item) => item.id === candidate.id) as MissionView,
      missions: store.getState().missions,
      tasks: store.getState().tasks ?? [],
      instanceId: null,
      limit: 2,
    });
    expect(stillPending.ok).toBe(false);
    if (!stillPending.ok) expect(stillPending.code).toBe('mission-wip-limit-reached');
  });

  it('读口缺席 = 闸休眠：构造参数与登记处都没有时，confirm 行为与此前逐字一致', () => {
    expect(getMissionWipLimitReader()).toBeNull();
    const bare = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_bare_${++seq.n}`,
    });
    for (let i = 0; i < 3; i += 1) {
      const created = bare.createMission({ title: `休眠单${i}`, unitIds: ['u1'] }) as MissionView;
      const confirmed = bare.decideMission(created.id, 'accept');
      expect(confirmed?.phase).toBe('running');
    }
    expect(rejections).toHaveLength(0);
  });

  it('登记处：构造参数缺省时问登记处；显式 null 覆盖登记处（闸关死）；用完撤下', () => {
    setMissionWipLimitReader(() => 1);
    // 构造参数没给 ⇒ 问登记处（构造那一家取到的读口被 manager 捕获）。
    const registered = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_reg_${++seq.n}`,
      onRejection: (rejection) => rejections.push(rejection),
    });
    const first = registered.createMission({ title: '登记一', unitIds: ['u1'] }) as MissionView;
    expect(registered.decideMission(first.id, 'accept')?.phase).toBe('running');
    const secondMission = registered.createMission({ title: '登记二', unitIds: ['u1'] }) as MissionView;
    expect(registered.decideMission(secondMission.id, 'accept')).toBeNull();
    expect(rejections.some((item) => item.code === 'mission-wip-limit-reached')).toBe(true);

    // 显式 null（构造参数给了 undefined 以外的值）⇒ 不问登记处，闸关死。
    setMissionWipLimitReader(() => 1);
    const disabled = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_off_${++seq.n}`,
      wipLimitReader: null,
    });
    const free = disabled.createMission({ title: '关死单', unitIds: ['u1'] }) as MissionView;
    expect(disabled.decideMission(free.id, 'accept')?.phase).toBe('running');

    // 撤下后回到休眠（登记处纪律的正面断言）。
    setMissionWipLimitReader(null);
    expect(getMissionWipLimitReader()).toBeNull();
  });
});

describe('resolveMissionWipLimit（同一配置源的读法，task_1798217040044_35）', () => {
  /** 合法完整策略快照：defaultPolicy() 展开 + 覆盖 missionWip 段。 */
  function policyWith(missionWip?: { limit: number; byInstance?: Record<string, number> }): DispatchPolicy {
    const base = defaultPolicy();
    return missionWip ? { ...base, missionWip } : base;
  }

  it('缺省：策略没有 missionWip 段 ⇒ DEFAULT_MISSION_WIP_LIMIT（现行为不变）', () => {
    expect(resolveMissionWipLimit(policyWith(), 'inst-a')).toBe(DEFAULT_MISSION_WIP_LIMIT);
    expect(DEFAULT_MISSION_WIP_LIMIT).toBe(2);
  });

  it('全局 limit 生效；逐实例覆盖优先于全局', () => {
    expect(resolveMissionWipLimit(policyWith({ limit: 3 }), 'inst-a')).toBe(3);
    expect(
      resolveMissionWipLimit(policyWith({ limit: 3, byInstance: { 'inst-a': 5 } }), 'inst-a')
    ).toBe(5);
    // 覆盖没提到的实例仍走全局。
    expect(
      resolveMissionWipLimit(policyWith({ limit: 3, byInstance: { 'inst-a': 5 } }), 'inst-b')
    ).toBe(3);
  });

  it('核心判据的拒线：projected > limit 才拒（occupants 摘要按就绪序，≤3 条短码）', () => {
    const now = 1_000;
    const mission = (id: string, phase: MissionView['phase']): MissionView => ({
      id,
      title: id,
      unitIds: ['u1'],
      phase,
      createdAt: now,
    });
    const all = [mission('m1', 'confirmed'), mission('m2', 'running'), mission('m3', 'pending')];
    const tasks: CharacterTask[] = [];
    const base = { missions: all, tasks, instanceId: null };

    // 占用 2（m1 confirmed + m2 running）：pending 候选要挤进新名额 ⇒ projected 3 > 2 拒；
    // confirmed 候选自占不叠加 ⇒ projected 2 ≤ 2 放行。
    expect(missionWipCapacityDecision({ ...base, mission: all[2], limit: 2 })).toEqual({
      ok: false, code: 'mission-wip-limit-reached', count: 2, limit: 2, occupants: ['m1', 'm2'],
    });
    expect(missionWipCapacityDecision({ ...base, mission: all[0], limit: 2 })).toEqual({
      ok: true, count: 2, limit: 2,
    });

    // 拒绝事实的摘要：占用者短码按就绪序（≤3 条）。
    const rejected = missionWipCapacityDecision({ ...base, mission: all[0], limit: 1 });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.code).toBe('mission-wip-limit-reached');
      expect(rejected.count).toBe(2);
      expect(rejected.occupants).toEqual(['m1', 'm2']);
    }
  });
});
