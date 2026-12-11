/**
 * mission_1796649463041_3 K1：任务看板「待办（编组任务）」区的视图模型（纯逻辑，不碰 DOM）。
 *
 * 背景：任务看板只列角色任务，编组任务（mission）的积压在看板上看不见 —— 全项目的待办都是
 *   pending 编组任务，看板「待完成」却显示 0。K1 只做视图模型（resolveMissionBacklog /
 *   missionBacklogSignature），画到看板上是 K2。
 * 钉住：空态与降级数据、相位筛选与计数、排序、作用域、前置依赖阻断、在制已满、折叠阈值、重渲染签名。
 * 夹具一律经 @stratix/task-engine 的 createMission / applyMissionAction 产出，不手写违反状态机的对象。
 *
 * @jest-environment node
 */

import {
  applyMissionAction,
  buildMissionQueue,
  compareMissionReadiness,
  createMission,
  DEFAULT_INSTANCE_ID,
  DEFAULT_MISSION_WIP_LIMIT,
  type MissionAction,
  type MissionView,
} from '@stratix/task-engine';
import type { WorldState } from '../../core/types';
import {
  MISSION_BACKLOG_COLLAPSE_AT,
  missionBacklogSignature,
  resolveMissionBacklog,
} from '../panels/task-board-catalog';

const CONFIRM: MissionAction = { type: 'decide', decision: 'accept' };
const START: MissionAction = { type: 'start' };
// @since task_1797009318241_10：任务完成回报只落待复核（settle），done 只认复核后的显式关闭（complete）。
const SETTLE: MissionAction = { type: 'settle' };
const COMPLETE: MissionAction = { type: 'complete' };
const CANCEL: MissionAction = { type: 'cancel' };

type MissionInput = Parameters<typeof createMission>[0];
type BacklogModel = ReturnType<typeof resolveMissionBacklog>;

/** 沿状态机走零步或多步；任何一步没生效（非法迁移）当场红。 */
function act(source: MissionView, ...actions: readonly MissionAction[]): MissionView {
  return actions.reduce((current, action) => {
    const transition = applyMissionAction(current, action);
    expect(transition.changed).toBe(true);
    return transition.next;
  }, source);
}

/** 造一条编组任务：默认已指派一个单位 ⇒ pending；传 unitIds: [] 即 draft（还没指派单位）。 */
function mission(id: string, patch: Partial<MissionInput> = {}): MissionView {
  return createMission({ id, title: `任务 ${id}`, unitIds: ['u-neo'], createdAt: 1, ...patch });
}

/** 用状态机把一条 pending 编组任务推到 confirmed / running / done。 */
function advance(source: MissionView, phase: 'confirmed' | 'running' | 'done'): MissionView {
  const confirmed = act(source, CONFIRM);
  if (phase === 'confirmed') return confirmed;
  const running = act(confirmed, START);
  return phase === 'running' ? running : act(act(running, SETTLE), COMPLETE);
}

/** 一条已完成的编组任务，带需求全文（签名用例要改它）。 */
function doneWithBrief(id: string, requirements: string): MissionView {
  return advance(mission(id, { brief: { requirements } }), 'done');
}

/** 同一条编组任务换一批单位（仍是类型合法的 MissionView）。 */
function withUnits(source: MissionView, ...unitIds: readonly string[]): MissionView {
  return { ...source, unitIds: [...unitIds] };
}

function stateWith(missions: readonly MissionView[], patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [...missions],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...patch,
  };
}

/** 降级数据：missions 字段换成任意脏值（只能靠断言绕过类型，这正是被测的运行时形态）。 */
function degradedState(missions: unknown): WorldState {
  return { ...stateWith([]), missions } as unknown as WorldState;
}

const backlogIds = (missions: readonly MissionView[], patch: Partial<WorldState> = {}): string[] =>
  resolveMissionBacklog(stateWith(missions, patch)).rows.map((row) => row.missionId);

function rowOf(model: BacklogModel, missionId: string) {
  const row = model.rows.find((item) => item.missionId === missionId);
  if (!row) throw new Error(`待办里没有 ${missionId}`);
  return row;
}

function emptyModel(limit: number) {
  return {
    rows: [],
    total: 0,
    pendingCount: 0,
    draftCount: 0,
    blockedCount: 0,
    inProgress: 0,
    limit,
    atWipLimit: false,
    collapsed: false,
  };
}

/** n 条同优先级、同创建时间的 pending 编组任务（id 两位补零，便于按 id 排序）。 */
function pendingBatch(count: number): MissionView[] {
  return Array.from({ length: count }, (_, index) => mission(`m_${String(index).padStart(2, '0')}`));
}

describe('任务看板「待办（编组任务）」区视图模型 resolveMissionBacklog', () => {
  describe('空态与降级数据', () => {
    test('state 为 null ⇒ 空模型：无行、计数全 0、在制 0、不折叠；limit 取入参（缺省 = DEFAULT_MISSION_WIP_LIMIT）', () => {
      expect(resolveMissionBacklog(null)).toEqual(emptyModel(DEFAULT_MISSION_WIP_LIMIT));
      expect(resolveMissionBacklog(null, 5)).toEqual(emptyModel(5));
    });

    test.each<[string, unknown]>([
      ['缺失', undefined],
      ['null', null],
      ['非数组对象', {}],
      ['字符串', 'missions'],
    ])('missions 为%s（降级数据）⇒ 空模型、不抛', (_label, missions) => {
      const state = degradedState(missions);
      expect(() => resolveMissionBacklog(state)).not.toThrow();
      expect(resolveMissionBacklog(state)).toEqual(emptyModel(DEFAULT_MISSION_WIP_LIMIT));
      // 降级 = 没有待办：签名与「确实没有待办」的快照一致
      expect(missionBacklogSignature(state)).toBe(missionBacklogSignature(stateWith([])));
    });

    test('missions 数组里混进空项（降级数据）⇒ 跳过空项、不抛', () => {
      const state = degradedState([null, mission('m_real'), undefined]);
      expect(() => resolveMissionBacklog(state)).not.toThrow();
      expect(resolveMissionBacklog(state)).toEqual(resolveMissionBacklog(stateWith([mission('m_real')])));
    });
  });

  describe('相位筛选与计数', () => {
    test('done / cancelled / confirmed / running 不进行列，pending 与 draft 进行列；各计数正确；快照原顺序不动', () => {
      const draft = mission('mission_1796649463041_3', { unitIds: [] });
      const state = stateWith([
        advance(mission('m_done'), 'done'),
        act(mission('m_cancelled'), CANCEL),
        advance(mission('m_confirmed'), 'confirmed'),
        advance(mission('m_running'), 'running'),
        mission('mission_a'),
        draft,
        mission('mission_b', { priority: 'P0', unitIds: ['u-1', 'u-2'] }),
      ]);
      const originalOrder = state.missions.map((item) => item.id);

      const model = resolveMissionBacklog(state);
      // 排序：mission_b 是 P0 排第一；其余同是 P2、同创建时间，按 id 升序（'…_3' 的 '1' 排在 'mission_a' 的 'a' 前）
      expect(model.rows.map((row) => row.missionId)).toEqual(['mission_b', draft.id, 'mission_a']);
      expect(model.total).toBe(3);
      expect(model.pendingCount).toBe(2);
      expect(model.draftCount).toBe(1);
      expect(model.blockedCount).toBe(0);
      // confirmed + running 都算在制
      expect(model.inProgress).toBe(2);
      // 只读：WorldState.missions 的原顺序一个字都没动（没有就地排序）
      expect(state.missions.map((item) => item.id)).toEqual(originalOrder);
    });

    test('行的形状：pending 行（显式 P0、两个单位）与 draft 行（短 id、没单位）', () => {
      const draft = mission('mission_1796649463041_3', { unitIds: [] });
      const model = resolveMissionBacklog(stateWith([
        draft,
        mission('mission_b', { priority: 'P0', unitIds: ['u-1', 'u-2'], createdAt: 42 }),
      ]));
      expect(model.rows[0]).toEqual({
        missionId: 'mission_b',
        shortId: 'mission_b',
        title: '任务 mission_b',
        priority: 'P0',
        phase: 'pending',
        createdAt: 42,
        blockedBy: [],
        blocked: false,
        draft: false,
        unitCount: 2,
      });
      expect(model.rows[1]).toEqual({
        missionId: 'mission_1796649463041_3',
        shortId: 'mission_3',
        title: '任务 mission_1796649463041_3',
        // 没写优先级 ⇒ 缺省 P2
        priority: 'P2',
        phase: 'draft',
        createdAt: 1,
        blockedBy: [],
        blocked: false,
        draft: true,
        unitCount: 0,
      });
    });
  });

  describe('排序', () => {
    test('P0 → P1 → P2：P2（早）排在 P1（晚）后面，P1 排在 P0（最晚）后面', () => {
      expect(backlogIds([
        mission('m_p2_early', { priority: 'P2', createdAt: 1 }),
        mission('m_p1_late', { priority: 'P1', createdAt: 100 }),
        mission('m_p0_latest', { priority: 'P0', createdAt: 1000 }),
      ])).toEqual(['m_p0_latest', 'm_p1_late', 'm_p2_early']);
    });

    test('同优先级按创建时间升序；创建时间也相同按 id 升序', () => {
      expect(backlogIds([
        mission('m_b', { createdAt: 20 }),
        mission('m_z', { createdAt: 10 }),
        mission('m_a', { createdAt: 10 }),
        mission('m_c', { createdAt: 5 }),
      ])).toEqual(['m_c', 'm_a', 'm_z', 'm_b']);
    });

    test('draft 与 pending 同一张表排，不分区；没写优先级当 P2', () => {
      expect(backlogIds([
        mission('m_pending_default', { createdAt: 3 }),
        mission('m_draft_p0', { unitIds: [], priority: 'P0', createdAt: 900 }),
        mission('m_draft_default', { unitIds: [], createdAt: 4 }),
      ])).toEqual(['m_draft_p0', 'm_pending_default', 'm_draft_default']);
    });

    test('逐项等于 @stratix/task-engine 的 compareMissionReadiness（P0–P3 全覆盖，没有第二份比较器）', () => {
      const missions = [
        mission('m_3', { priority: 'P3', createdAt: 1 }),
        mission('m_0', { priority: 'P0', createdAt: 9 }),
        mission('m_1', { priority: 'P1', createdAt: 9 }),
        mission('m_2', { priority: 'P2', createdAt: 9 }),
        mission('m_0_early', { priority: 'P0', createdAt: 2 }),
        mission('m_3_draft', { priority: 'P3', unitIds: [], createdAt: 0 }),
      ];
      const expected = [...missions].sort(compareMissionReadiness).map((item) => item.id);
      expect(expected).toEqual(['m_0_early', 'm_0', 'm_1', 'm_2', 'm_3_draft', 'm_3']);
      expect(backlogIds(missions)).toEqual(expected);
    });
  });

  describe('作用域：只认当前副本', () => {
    test('别的副本的 pending 不进行列，别的副本的 running 不计入在制；instanceId 缺省 ≠ 当前副本', () => {
      const state = stateWith([
        mission('m_alpha_todo', { instanceId: 'wsp_alpha' }),
        advance(mission('m_alpha_running', { instanceId: 'wsp_alpha' }), 'running'),
        mission('m_beta_todo', { instanceId: 'wsp_beta' }),
        advance(mission('m_beta_running', { instanceId: 'wsp_beta' }), 'running'),
        // instanceId 缺省 = 默认副本，不是 wsp_alpha
        mission('m_default_todo'),
      ], { activeInstanceId: 'wsp_alpha' });
      const model = resolveMissionBacklog(state);
      expect(model.rows.map((row) => row.missionId)).toEqual(['m_alpha_todo']);
      expect(model.inProgress).toBe(1);
      expect(model.total).toBe(1);
    });

    test('activeInstanceId 缺省 / null ⇒ 按默认副本算（与 buildMissionQueue 一致）：instanceId 缺省与显式默认副本都算，别的副本不算', () => {
      const missions = [
        // instanceId 缺省 ⇒ 默认副本
        mission('m_implicit'),
        // instanceId 显式写成默认副本 id ⇒ 同一副本
        mission('m_explicit', { instanceId: DEFAULT_INSTANCE_ID }),
        mission('m_beta_todo', { instanceId: 'wsp_beta' }),
        advance(mission('m_beta_running', { instanceId: 'wsp_beta' }), 'running'),
      ];
      for (const activeInstanceId of [undefined, null]) {
        const state = stateWith(missions, { activeInstanceId });
        const model = resolveMissionBacklog(state);
        expect(model.rows.map((row) => row.missionId)).toEqual(['m_explicit', 'm_implicit']);
        expect(model.inProgress).toBe(0);
        // 对照：就绪队列在同样入参下认的也是默认副本
        expect(buildMissionQueue(state.missions, state.activeInstanceId).instanceId).toBe(DEFAULT_INSTANCE_ID);
      }
    });
  });

  describe('前置依赖阻断', () => {
    test('A 依赖 B（B 还是 pending）⇒ A.blocked，blockedBy 恰好是 B 且 satisfied === false；B 自己不被阻断', () => {
      const a = mission('mission_1796649463041_a', { dependsOn: ['mission_1796649463041_b'] });
      const b = mission('mission_1796649463041_b');
      const state = stateWith([a, b]);
      const model = resolveMissionBacklog(state);
      expect(rowOf(model, a.id).blocked).toBe(true);
      expect(rowOf(model, a.id).blockedBy).toEqual([{
        id: 'mission_1796649463041_b',
        shortId: 'mission_b',
        title: '任务 mission_1796649463041_b',
        phase: 'pending',
        satisfied: false,
      }]);
      expect(rowOf(model, b.id)).toMatchObject({ blocked: false, blockedBy: [] });
      expect(model.blockedCount).toBe(1);
    });

    test('B 完成后（phase 改成 done）⇒ A 不再被阻断，B 离开待办，签名跟着变', () => {
      const a = mission('m_a', { dependsOn: ['m_b'] });
      const blockedState = stateWith([a, mission('m_b')]);
      const doneState = stateWith([a, advance(mission('m_b'), 'done')]);
      const model = resolveMissionBacklog(doneState);
      expect(rowOf(model, 'm_a')).toMatchObject({ blocked: false, blockedBy: [] });
      expect(model.blockedCount).toBe(0);
      expect(model.rows.map((row) => row.missionId)).toEqual(['m_a']);
      expect(missionBacklogSignature(doneState)).not.toBe(missionBacklogSignature(blockedState));
    });

    test('draft 的单子也照算阻断（界面照实显示它被谁挡着）', () => {
      const model = resolveMissionBacklog(stateWith([
        mission('m_draft', { unitIds: [], dependsOn: ['m_b'] }),
        mission('m_b'),
      ]));
      expect(rowOf(model, 'm_draft')).toMatchObject({
        phase: 'draft', draft: true, blocked: true,
        blockedBy: [{ id: 'm_b', satisfied: false }],
      });
      expect(model.blockedCount).toBe(1);
    });

    test('blockedBy 只留未满足的：done / cancelled 的依赖算满足，不进列表；在制中的依赖算未满足', () => {
      const model = resolveMissionBacklog(stateWith([
        mission('m_a', { dependsOn: ['m_done', 'm_cancelled', 'm_running'] }),
        advance(mission('m_done'), 'done'),
        act(mission('m_cancelled'), CANCEL),
        advance(mission('m_running'), 'running'),
      ]));
      expect(rowOf(model, 'm_a').blockedBy).toEqual([
        { id: 'm_running', shortId: 'm_running', title: '任务 m_running', phase: 'running', satisfied: false },
      ]);
    });

    test('依赖找不到（不在当前副本里）⇒ 沿用引擎口径视为满足，不自己发明阻断', () => {
      const model = resolveMissionBacklog(stateWith([
        mission('m_a', { dependsOn: ['mission_ghost'] }),
        mission('m_b', { instanceId: 'wsp_beta' }),
      ], { activeInstanceId: DEFAULT_INSTANCE_ID }));
      expect(rowOf(model, 'm_a')).toMatchObject({ blocked: false, blockedBy: [] });
      expect(model.blockedCount).toBe(0);
    });
  });

  describe('在制上限', () => {
    test('在制已满（2 条 running、limit 2）⇒ atWipLimit，且 rows 仍然给全（同一份状态下就绪队列为空）', () => {
      const state = stateWith([
        advance(mission('m_run_1'), 'running'),
        advance(mission('m_run_2'), 'running'),
        mission('m_todo_1'),
        mission('m_todo_2'),
        mission('m_todo_draft', { unitIds: [] }),
      ]);
      const model = resolveMissionBacklog(state, 2);
      expect(model.inProgress).toBe(2);
      expect(model.atWipLimit).toBe(true);
      expect(model.rows.map((row) => row.missionId)).toEqual(['m_todo_1', 'm_todo_2', 'm_todo_draft']);
      expect(model.total).toBe(3);
      // 对照：就绪队列在在制已满时不给 ready —— 看板恰恰要把这份积压亮出来
      expect(buildMissionQueue(state.missions, state.activeInstanceId, 2).ready).toEqual([]);
      // 在制口径与就绪队列同一把尺
      expect(model.inProgress).toBe(buildMissionQueue(state.missions, state.activeInstanceId, 2).inProgress);
      // 缺省上限也是 2：不传 limit 与传 2 等价
      expect(resolveMissionBacklog(state)).toEqual(model);
    });

    test('confirmed + running 都算在制；恰好等于上限即已满；未到上限 atWipLimit 为 false；limit 取入参', () => {
      const state = stateWith([
        advance(mission('m_confirmed'), 'confirmed'),
        advance(mission('m_running'), 'running'),
        mission('m_todo_1'),
        mission('m_todo_2'),
      ]);
      expect(resolveMissionBacklog(state, 3)).toMatchObject({ inProgress: 2, limit: 3, atWipLimit: false });
      expect(resolveMissionBacklog(state, 2)).toMatchObject({ inProgress: 2, limit: 2, atWipLimit: true });
      expect(resolveMissionBacklog(state, 1)).toMatchObject({ inProgress: 2, limit: 1, atWipLimit: true });
      // 在制数不随 limit 变；待办不因在制被裁
      expect(resolveMissionBacklog(state, 1).total).toBe(2);
    });
  });

  describe('折叠阈值', () => {
    test('折叠阈值常量是 10：10 条 pending ⇒ 不折叠；11 条 ⇒ collapsed', () => {
      expect(MISSION_BACKLOG_COLLAPSE_AT).toBe(10);
      const ten = pendingBatch(10);
      expect(resolveMissionBacklog(stateWith(ten))).toMatchObject({ total: 10, collapsed: false });
      expect(resolveMissionBacklog(stateWith([...ten, mission('m_10')]))).toMatchObject({
        total: 11, collapsed: true,
      });
    });

    test('折叠只数待办（pending + draft）：在制与终态不占名额，draft 也占名额', () => {
      const ninePending = pendingBatch(9);
      const background = [
        advance(mission('m_run_1'), 'running'),
        advance(mission('m_run_2'), 'running'),
        advance(mission('m_done'), 'done'),
        act(mission('m_cancelled'), CANCEL),
      ];
      // 9 pending + 1 draft = 10 条待办 ⇒ 不折叠（在制与终态不算）
      expect(resolveMissionBacklog(stateWith([...background, ...ninePending, mission('m_draft', { unitIds: [] })])))
        .toMatchObject({ total: 10, pendingCount: 9, draftCount: 1, collapsed: false });
      // 再多一条 draft ⇒ 第 11 条 ⇒ 折叠
      expect(resolveMissionBacklog(stateWith([
        ...background, ...ninePending, mission('m_draft', { unitIds: [] }), mission('m_draft_2', { unitIds: [] }),
      ]))).toMatchObject({ total: 11, collapsed: true });
    });
  });
});

describe('待办区重渲染签名 missionBacklogSignature', () => {
  test('state 为 null ⇒ 空串（照 taskBoardMetadataSignature 的手法）', () => {
    expect(missionBacklogSignature(null)).toBe('');
  });

  test('同输入 ⇒ 同输出', () => {
    const state = stateWith([mission('m_a'), mission('m_b', { dependsOn: ['m_a'] })]);
    expect(missionBacklogSignature(state)).toBe(missionBacklogSignature(stateWith([...state.missions])));
  });

  test('与待办区无关的变化签名不变：改一条 done 编组任务的 brief、增删 done / cancelled 编组任务', () => {
    const base = stateWith([mission('m_todo'), doneWithBrief('m_done', '旧需求全文')]);
    const touched = stateWith([mission('m_todo'), doneWithBrief('m_done', '改了需求全文')]);
    const added = stateWith([
      mission('m_todo'),
      doneWithBrief('m_done', '旧需求全文'),
      advance(mission('m_done_2'), 'done'),
      act(mission('m_cancelled'), CANCEL),
    ]);
    // 前提：brief 确实改了
    expect(touched.missions[1].brief).not.toEqual(base.missions[1].brief);
    const expected = missionBacklogSignature(base);
    expect(missionBacklogSignature(touched)).toBe(expected);
    expect(missionBacklogSignature(added)).toBe(expected);
    expect(resolveMissionBacklog(touched)).toEqual(resolveMissionBacklog(base));
  });

  test('brief 全文不进签名：pending 编组任务的 brief 变了签名不变', () => {
    const base = stateWith([mission('m_todo', { brief: { requirements: '旧需求全文' } })]);
    const touched = stateWith([mission('m_todo', { brief: { requirements: '新需求全文', acceptance: '新增验收' } })]);
    expect(touched.missions[0].brief).not.toEqual(base.missions[0].brief);
    expect(missionBacklogSignature(touched)).toBe(missionBacklogSignature(base));
  });

  test('pending 编组任务的优先级变了 ⇒ 签名变', () => {
    const base = missionBacklogSignature(stateWith([mission('m_todo')]));
    expect(missionBacklogSignature(stateWith([mission('m_todo', { priority: 'P0' })]))).not.toBe(base);
    expect(missionBacklogSignature(stateWith([mission('m_todo', { priority: 'P3' })]))).not.toBe(base);
  });

  test('activeInstanceId 变了 ⇒ 签名变（作用域里一条待办都没有也要变）；null 与缺省同义', () => {
    const lobby = missionBacklogSignature(stateWith([]));
    expect(missionBacklogSignature(stateWith([], { activeInstanceId: 'wsp_beta' }))).not.toBe(lobby);
    expect(missionBacklogSignature(stateWith([], { activeInstanceId: DEFAULT_INSTANCE_ID }))).not.toBe(lobby);
    // null 与缺省都是「没有活动副本」（按默认副本算）
    expect(missionBacklogSignature(stateWith([], { activeInstanceId: null }))).toBe(lobby);
    // 作用域换了、进作用域的编组任务也跟着换
    const missions = [mission('m_todo'), mission('m_beta', { instanceId: 'wsp_beta' })];
    expect(missionBacklogSignature(stateWith(missions, { activeInstanceId: 'wsp_beta' }))).not.toBe(lobby);
  });

  test('limit 变了 ⇒ 签名变；不传 limit 与传默认上限等价', () => {
    const state = stateWith([mission('m_todo')]);
    expect(missionBacklogSignature(state, 3)).not.toBe(missionBacklogSignature(state));
    expect(missionBacklogSignature(state, DEFAULT_MISSION_WIP_LIMIT)).toBe(missionBacklogSignature(state));
  });

  test('相位变化 ⇒ 签名变：pending → confirmed（在制 +1）、running → done（在制 −1）、draft → pending', () => {
    const pending = missionBacklogSignature(stateWith([mission('m_a')]));
    expect(missionBacklogSignature(stateWith([advance(mission('m_a'), 'confirmed')]))).not.toBe(pending);
    const running = missionBacklogSignature(stateWith([advance(mission('m_a'), 'running')]));
    expect(running).not.toBe(pending);
    expect(missionBacklogSignature(stateWith([advance(mission('m_a'), 'done')]))).not.toBe(running);
    expect(missionBacklogSignature(stateWith([mission('m_a', { unitIds: [] })]))).not.toBe(pending);
  });

  test('依赖满足情况翻转 ⇒ 签名变；挡路的是哪一条换了 ⇒ 签名变', () => {
    const blocked = missionBacklogSignature(stateWith([mission('m_a', { dependsOn: ['m_b'] }), mission('m_b')]));
    const unblocked = missionBacklogSignature(stateWith([
      mission('m_a', { dependsOn: ['m_b'] }),
      advance(mission('m_b'), 'done'),
    ]));
    expect(unblocked).not.toBe(blocked);
    // m_b 已完成（满足）后把依赖从 m_b 换成同样已完成的 m_c：满足情况没变 ⇒ 签名不变
    const satisfiedByB = stateWith([mission('m_a', { dependsOn: ['m_b'] }), advance(mission('m_b'), 'done')]);
    const satisfiedByC = stateWith([mission('m_a', { dependsOn: ['m_c'] }), advance(mission('m_c'), 'done')]);
    expect(missionBacklogSignature(satisfiedByC)).toBe(missionBacklogSignature(satisfiedByB));
    // 被挡时把挡路的从 m_b 换成 m_c：行上 blockedBy 画的是另一条 ⇒ 签名变
    const blockedByB = stateWith([mission('m_a', { dependsOn: ['m_b'] }), mission('m_b'), mission('m_c')]);
    const blockedByC = stateWith([mission('m_a', { dependsOn: ['m_c'] }), mission('m_b'), mission('m_c')]);
    expect(missionBacklogSignature(blockedByC)).not.toBe(missionBacklogSignature(blockedByB));
  });

  test('单位数变了 ⇒ 签名变', () => {
    const base = stateWith([mission('m_todo')]);
    expect(missionBacklogSignature(stateWith([withUnits(mission('m_todo'), 'u-1', 'u-2')]))).not.toBe(missionBacklogSignature(base));
  });

  test('行上要画的字变了 ⇒ 签名变：标题、创建时间', () => {
    const base = missionBacklogSignature(stateWith([mission('m_todo', { title: '旧标题' })]));
    expect(missionBacklogSignature(stateWith([mission('m_todo', { title: '新标题' })]))).not.toBe(base);
    expect(missionBacklogSignature(stateWith([mission('m_todo', { title: '旧标题', createdAt: 99 })]))).not.toBe(base);
  });

  test('快照里数组的先后变了 ⇒ 签名不变（行的顺序由 compareMissionReadiness 决定）', () => {
    const a = mission('m_a', { priority: 'P2' });
    const b = mission('m_b', { priority: 'P1' });
    const c = mission('m_c', { priority: 'P0' });
    expect(missionBacklogSignature(stateWith([a, b, c]))).toBe(missionBacklogSignature(stateWith([c, a, b])));
    expect(resolveMissionBacklog(stateWith([a, b, c]))).toEqual(resolveMissionBacklog(stateWith([c, a, b])));
  });

  test('只看当前副本：别的副本里的编组任务怎么变，签名都不变', () => {
    const inScope = [mission('m_alpha', { instanceId: 'wsp_alpha' })];
    const other = mission('m_beta', { instanceId: 'wsp_beta' });
    const base = missionBacklogSignature(stateWith([...inScope, other], { activeInstanceId: 'wsp_alpha' }));
    expect(missionBacklogSignature(stateWith(
      [...inScope, advance(other, 'running'), mission('m_beta_2', { instanceId: 'wsp_beta', priority: 'P0' })],
      { activeInstanceId: 'wsp_alpha' },
    ))).toBe(base);
  });
});
