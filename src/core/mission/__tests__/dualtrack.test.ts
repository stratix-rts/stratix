/**
 * 单测：**方案双轨**的 core 侧（core/mission/dualtrack.ts + manager.ts 的 dualTrackMission）。
 *
 * 本文件钉 SPEC 的五个钉子：
 *   ① **agentKind 必须互异** —— 同模型族两条轨道一律拒（dualtrack-rejected + 结构化 issue）；
 *   ② **原子回滚** —— 任一子任务建不出来（容量满 / id 撞车）就整体作废，名册里一条都不多；
 *   ③ **轨道标注与 twin 元数据** —— brief 的 requirements 头部带 `【双轨·<label>】`、
 *      constraints 尾部带独立解题铁条；双轨记录里有轨道与互为 twin 的子任务 id 对；
 *   ④ **非双轨 mission 拒合成** —— checkDualTrackSynthesisReady 如实拒；
 *   ⑤ **轨道未终态拒合成** —— 有一条轨道还在跑就拒，并点名是哪条。
 * 外加三条纪律：共享 brief 四段不全要拒；父任务终态 / 已双轨过要拒；轨道与记录跨副本不串。
 *
 * 夹具照 mission-delivery-lineage.test.ts 的 setup()：id 按前缀各自计数；now 用真实时钟
 * （假时钟会让通知一落地就被剔掉）。
 */

import {
  buildDualTrackBrief,
  checkDualTrackSynthesisReady,
  clearDualTrackRecords,
  createMissionManager,
  getDualTrackRecord,
  pairTwinTaskIds,
  validateDualTrackBrief,
  validateDualTrackTracks,
  DUALTRACK_INDEPENDENCE_RULE,
  DUALTRACK_TRACK_TAG_PREFIX,
  type DualTrackIssue,
  type MissionDualTrackRecord,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterView, MissionBrief, MissionView, UnitView } from '../../types';

const CHARACTERS: CharacterView[] = [
  { id: 'ch_kimi', name: 'Kimi', persona: '', level: 7, experience: 0, agentKind: 'kimi' },
  { id: 'ch_codex', name: 'Codex', persona: '', level: 5, experience: 0, agentKind: 'codex' },
  { id: 'ch_kimi2', name: 'Kimi 二号', persona: '', level: 3, experience: 0, agentKind: 'kimi' },
  { id: 'ch_unbound', name: '没绑 agent 的', persona: '', level: 1, experience: 0, agentKind: null },
];

const UNITS: UnitView[] = [
  { id: 'u_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi' },
  { id: 'u_codex', name: 'Codex', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex' },
  { id: 'u_kimi2', name: 'Kimi 二号', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi2' },
];

const BRIEF: MissionBrief = {
  requirements: '把登录流程拆成两层',
  acceptance: '两层都有单测',
  deliverables: '实现 + 测试',
  constraints: '不许改协议',
};

/** 造一台 manager（独立 store；id 按前缀各自计数）。 */
function setup(options: { readonly maxMissions?: number } = {}) {
  const store = createStore({ characters: CHARACTERS, units: UNITS, missions: [], tasks: [] });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    ...(options.maxMissions !== undefined ? { maxMissions: options.maxMissions } : {}),
  });
  return { store, manager };
}

/** 两条不同模型族的轨道。 */
const TRACKS = [
  { characterId: 'ch_kimi', label: '架构师' },
  { characterId: 'ch_codex', label: '实现者' },
];

/** 立一条父编组任务（未收尾）。 */
function parentMission(manager: ReturnType<typeof createMissionManager>): MissionView {
  const mission = manager.createMission({ title: '登录流程重构', unitIds: [] });
  expect(mission).not.toBeNull();
  return mission as MissionView;
}

beforeEach(() => {
  clearDualTrackRecords();
});

afterEach(() => {
  clearDualTrackRecords();
});

describe('方案双轨 · core 侧（task_1797187170991_66）', () => {
  it('① 同模型族两条轨道被拒（dualtrack-rejected + 结构化 issue），名册里一条子任务都不多', () => {
    const { store, manager } = setup();
    const parent = parentMission(manager);
    const before = store.getState().missions.length;

    const outcome = manager.dualTrackMission(
      parent.id,
      [
        { characterId: 'ch_kimi', label: '架构师' },
        { characterId: 'ch_kimi2', label: '实现者' },
      ],
      BRIEF
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该成功');
    expect(outcome.code).toBe('dualtrack-rejected');
    const issues = outcome.issues ?? [];
    expect(issues.some((issue: DualTrackIssue) => issue.code === 'duplicate-agent-kind')).toBe(true);
    // 零半棵树：父任务还在，子任务一条都没建。
    expect(store.getState().missions.length).toBe(before);
    expect(getDualTrackRecord(parent.id)).toBeUndefined();
  });

  it('①bis 角色没绑定 agent 种类 ⇒ 拒（无从判模型族互异）', () => {
    const { manager } = setup();
    const parent = parentMission(manager);
    const outcome = manager.dualTrackMission(
      parent.id,
      [
        { characterId: 'ch_unbound', label: '架构师' },
        { characterId: 'ch_codex', label: '实现者' },
      ],
      BRIEF
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该成功');
    expect((outcome.issues ?? []).some((issue) => issue.code === 'unknown-agent-kind')).toBe(true);
  });

  it('② 容量不足 ⇒ 整体回滚（一条子任务都不建），并回 limit-exceeded', () => {
    // 上限 2：父任务占 1 格 ⇒ 放不下 2 条轨道子任务。
    const { store, manager } = setup({ maxMissions: 2 });
    const parent = parentMission(manager);
    const before = store.getState().missions.length;

    const outcome = manager.dualTrackMission(parent.id, TRACKS, BRIEF);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该成功');
    expect(outcome.code).toBe('limit-exceeded');
    expect(store.getState().missions.length).toBe(before);
    expect(getDualTrackRecord(parent.id)).toBeUndefined();
  });

  it('③ 轨道标注与 twin 元数据：brief 带轨道标注与独立解题铁条，记录里有轨道与 twin 对', () => {
    const { store, manager } = setup();
    const parent = parentMission(manager);

    const outcome = manager.dualTrackMission(parent.id, TRACKS, BRIEF);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该成功');
    expect(outcome.children).toHaveLength(2);
    expect(outcome.children.map((child) => child.id)).toEqual([
      outcome.record.tracks[0].taskId,
      outcome.record.tracks[1].taskId,
    ]);

    // 轨道标注在 requirements 头部；独立解题铁条在 constraints 尾部。
    const first = outcome.children[0];
    expect(first.brief?.requirements).toBe(
      `${DUALTRACK_TRACK_TAG_PREFIX}架构师】${BRIEF.requirements}`
    );
    expect(first.brief?.constraints).toContain(BRIEF.constraints);
    expect(first.brief?.constraints).toContain(DUALTRACK_INDEPENDENCE_RULE);
    expect(first.brief?.acceptance).toBe(BRIEF.acceptance);
    expect(first.brief?.deliverables).toBe(BRIEF.deliverables);
    // 第二条轨道的标注不同（各自只看到自己那条轨道名）。
    expect(outcome.children[1].brief?.requirements).toContain('实现者');

    // twin 元数据：两条轨道互为 twin（1 对）。
    expect(outcome.record.twins).toEqual([[outcome.children[0].id, outcome.children[1].id]]);
    expect(outcome.record.tracks.map((track) => track.agentKind)).toEqual(['kimi', 'codex']);
    expect(outcome.record.tracks.map((track) => track.label)).toEqual(['架构师', '实现者']);

    // 登记处里读得到同一份记录（合成工具经 core 的统一出口读它）。
    expect(getDualTrackRecord(parent.id)).toEqual(outcome.record);
    // 子任务挂在父任务名下（父聚合验收门按 parentId 判）。
    expect(outcome.children.every((child) => child.parentId === parent.id)).toBe(true);
    // 轨道角色名下的单位归到该轨道的子任务上。
    expect(outcome.children[0].unitIds).toEqual(['u_kimi']);
    expect(outcome.children[1].unitIds).toEqual(['u_codex']);
    // 父任务上留了一条双轨检查点（履历线索）。
    expect(
      (store.getState().missions.find((mission) => mission.id === parent.id)?.checkpoints ?? []).some(
        (checkpoint) => checkpoint.note.includes('双轨派生')
      )
    ).toBe(true);
  });

  it('③bis 共享 brief 四段不全 ⇒ 拒（双轨解的必须是同一件事）', () => {
    const { manager } = setup();
    const parent = parentMission(manager);
    const outcome = manager.dualTrackMission(parent.id, TRACKS, {
      requirements: '要做的事',
      acceptance: '验收',
      deliverables: '',
      constraints: '约束',
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该成功');
    expect((outcome.issues ?? []).some((issue) => issue.code === 'incomplete-brief')).toBe(true);
  });

  it('③ter 父任务终态 / 已双轨过 ⇒ 拒（历史不改写、不重复派生）', () => {
    const { store, manager } = setup();
    const parent = parentMission(manager);
    const first = manager.dualTrackMission(parent.id, TRACKS, BRIEF);
    expect(first.ok).toBe(true);

    const again = manager.dualTrackMission(parent.id, TRACKS, BRIEF);
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error('不该成功');
    expect((again.issues ?? []).some((issue) => issue.code === 'parent-already-dualtracked')).toBe(true);

    // 终态父任务：把父任务推到底态后再派生 ⇒ 拒。
    const terminal = manager.createMission({ title: '已收尾的双轨父任务', unitIds: [] })!;
    manager.cancelMission(terminal.id);
    const outcome = manager.dualTrackMission(terminal.id, TRACKS, BRIEF);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该成功');
    expect((outcome.issues ?? []).some((issue) => issue.code === 'parent-terminal')).toBe(true);
    // 名册里：父任务 1 + 两条轨道子任务 + 已收尾的父任务 1 = 4（终态那条也没被派生加子任务）。
    expect(store.getState().missions.length).toBe(4);
  });

  it('④ 非双轨 mission 拒合成（没有双轨元数据就是不是双轨）', () => {
    const { manager } = setup();
    const plain = parentMission(manager);
    const check = checkDualTrackSynthesisReady(
      manager.store.getState().missions,
      getDualTrackRecord(plain.id)
    );
    expect(check.ok).toBe(false);
    if (check.ok) throw new Error('不该通过');
    expect(check.code).toBe('not-dualtrack');
  });

  it('⑤ 轨道未终态拒合成，并点名是哪条轨道（phase 原样报出）', () => {
    const { store, manager } = setup();
    const parent = parentMission(manager);
    const outcome = manager.dualTrackMission(parent.id, TRACKS, BRIEF);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该成功');
    const record: MissionDualTrackRecord = outcome.record;

    // 两条轨道都还在 pending ⇒ 拒。
    const pending = checkDualTrackSynthesisReady(store.getState().missions, record);
    expect(pending.ok).toBe(false);
    if (pending.ok) throw new Error('不该通过');
    expect(pending.code).toBe('tracks-not-terminal');
    expect(pending.pending?.map((state) => state.label)).toEqual(['架构师', '实现者']);
    expect(pending.pending?.[0]?.phase).toBe('pending');

    // 一条跑完、另一条还在跑 ⇒ 仍然拒（双轨要的是**两边**都有交付）。
    const first = outcome.children[0].id;
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        mission.id === first ? { ...mission, phase: 'done' as const } : mission
      ),
    }));
    const half = checkDualTrackSynthesisReady(store.getState().missions, record);
    expect(half.ok).toBe(false);
    if (half.ok) throw new Error('不该通过');
    expect(half.pending?.map((state) => state.label)).toEqual(['实现者']);

    // 两条都终态 ⇒ 放行。
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        outcome.children.some((child) => child.id === mission.id)
          ? { ...mission, phase: 'done' as const }
          : mission
      ),
    }));
    const ready = checkDualTrackSynthesisReady(store.getState().missions, record);
    expect(ready.ok).toBe(true);
    if (!ready.ok) throw new Error('该通过');
    expect(ready.trackStates.map((state) => state.terminal)).toEqual([true, true]);
  });

  it('纯函数口径：轨道校验 / brief 校验 / twin 配对 / brief 标注', () => {
    // 轨道数越界。
    const tooFew = validateDualTrackTracks(
      [{ characterId: 'ch_kimi', label: 'a' }],
      CHARACTERS.map((character) => ({
        id: character.id,
        name: character.name,
        agentKind: character.agentKind ?? null,
      })),
      []
    );
    expect(tooFew.ok).toBe(false);
    if (tooFew.ok) throw new Error('不该通过');
    expect(tooFew.issues[0].code).toBe('tracks-count');

    // 标签重复。
    const duplicateLabel = validateDualTrackTracks(
      [
        { characterId: 'ch_kimi', label: '甲' },
        { characterId: 'ch_codex', label: '甲' },
      ],
      CHARACTERS.map((character) => ({
        id: character.id,
        name: character.name,
        agentKind: character.agentKind ?? null,
      })),
      []
    );
    expect(duplicateLabel.ok).toBe(false);
    if (duplicateLabel.ok) throw new Error('不该通过');
    expect(duplicateLabel.issues[0].code).toBe('duplicate-label');

    // 角色不在册。
    const unknownCharacter = validateDualTrackTracks(
      [
        { characterId: 'ch_ghost', label: '甲' },
        { characterId: 'ch_codex', label: '乙' },
      ],
      CHARACTERS.map((character) => ({
        id: character.id,
        name: character.name,
        agentKind: character.agentKind ?? null,
      })),
      []
    );
    expect(unknownCharacter.ok).toBe(false);
    if (unknownCharacter.ok) throw new Error('不该通过');
    expect(unknownCharacter.issues[0].code).toBe('unknown-character');

    // brief 四段校验。
    expect(validateDualTrackBrief(BRIEF)).toBeNull();
    expect(validateDualTrackBrief({ requirements: 'x' })?.code).toBe('incomplete-brief');

    // twin 配对：两条 = 1 对，三条 = 3 对。
    expect(pairTwinTaskIds(['a', 'b'])).toEqual([['a', 'b']]);
    expect(pairTwinTaskIds(['a', 'b', 'c'])).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]);

    // brief 标注：constraints 为空时只留铁条（不留空行）。
    const tagged = buildDualTrackBrief(
      { requirements: '要做的事', acceptance: '验收', deliverables: '交付', constraints: '' },
      '架构师'
    );
    expect(tagged.requirements).toBe(`${DUALTRACK_TRACK_TAG_PREFIX}架构师】要做的事`);
    expect(tagged.constraints).toBe(DUALTRACK_INDEPENDENCE_RULE);
  });
});
