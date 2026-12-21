/**
 * 单测：**收割收尾**（task_1797829722931_18）—— pending 相位的编组任务在名下任务全部结算、
 *   交付已并回基线血统时，跳过 awaiting_review 直接关单（pending → done）。
 *
 * 钉三件事（对应任务钉死的三情形）：
 *   ① 可收割：pending + 名下任务全结算（含 failed）+ 交付已并回（探针 ancestor）
 *      ⇒ done + 「收割收尾：」检查点（含交付 commit 点名）+ 收尾台账记录；
 *   ② running 不回退：收割动作对 running 非法迁移；failed 回报的现行 cancel 语义逐字不变
 *      （由 mission-cancel-audit.test.ts 兜底 —— 那套测试跑过即证明未改）；
 *   ③ 无并回事实（探针 unknown / 名下无交付）⇒ 不收割、相位不动。
 *
 * 夹具照 mission-delivery-lineage.test.ts 的 setup()（守门注入 + 假探针）。
 * 收尾台账走注入端口（record 是 spy，read 永远放行 —— 兜底裁决不是本文件的主题）。
 */

import type { CoreCommandRejection } from '../../command-rejection';
import {
  createMissionManager,
  evaluateMissionDeliveryLineage,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
  type MissionManager,
} from '../index';
import type { MissionSettlementLedgerPort, MissionSettlementRecord } from '../settlement';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 已并回基线血统的交付证据（探针按 headCommit 查表给 ancestor）。 */
const MERGED_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-repaired',
  headCommit: 'merged-into-master',
  changedFiles: ['src/core/foo.ts'],
};

/** 假探针：给结论的表（不在表里的一律 off-master）。 */
function probe(table: Record<string, MissionLineageProbeResult>): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

/** 名下已结算的角色任务（failed 也算结算 —— 收割恰恰是从 failed 回报触发的）。 */
function settledTask(missionId: string): CharacterTask {
  return {
    id: 'task-repaired',
    characterId: 'char-1',
    prompt: '返修',
    status: 'failed',
    createdAt: 1,
    startedAt: 1,
    endedAt: 2,
    output: '失败原因（交付已并回基线血统）',
    missionId,
  };
}

function setup(options: {
  readonly evidence: readonly MissionDeliveryEvidence[];
  readonly probe: MissionLineageProbe;
  readonly missions?: readonly MissionView[];
}) {
  const store = createStore({ units: UNITS, missions: [...(options.missions ?? [])] });
  const seq = { mission: 0 };
  const rejections: CoreCommandRejection[] = [];
  const settlementRecords: MissionSettlementRecord[] = [];
  const settlementLedger: MissionSettlementLedgerPort = {
    read: () => null,
    record: (record) => settlementRecords.push(record),
  };
  const guard = (mission: MissionView) =>
    evaluateMissionDeliveryLineage(options.evidence, options.probe);
  const manager = createMissionManager({
    store,
    // mission id 用 `mission_<ts>_<n>` 形状：联动原单的提取判据是 brief 里的
    //   `派生自 mission_<ts>_<n>` 句式（regex），id 形状必须能被它命中。
    createId: (prefix) =>
      prefix === 'mission' ? `mission_1799999999999_${++seq.mission}` : `${prefix}-1`,
    deliveryLineageGuard: guard,
    onRejection: (rejection) => rejections.push(rejection),
    settlementLedger,
  });
  return { store, manager, rejections, settlementRecords };
}

/** 直立一条 pending 编组任务（跳过 decide：pending 就挂在名册里等收割）。 */
function pendingMission(manager: MissionManager, brief?: MissionView['brief']): MissionView {
  return manager.createMission({
    title: '收割收尾钉子编组',
    unitIds: ['u1'],
    ...(brief ? { brief } : {}),
  })!;
}

describe('harvestMission · 收割收尾（task_1797829722931_18）', () => {
  it('① pending + 名下全结算 + 交付已并回 ⇒ done + 收割检查点（含 commit 点名）+ 收尾台账', () => {
    const { store, manager, rejections, settlementRecords } = setup({
      evidence: [MERGED_DELIVERY],
      probe: probe({ 'merged-into-master': 'ancestor' }),
    });
    const mission = pendingMission(manager);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    const harvested = manager.harvestMission(mission.id, {
      trigger: 'task-failed 回报（交付已并回基线血统）',
      sourceTaskId: 'task-repaired',
    });

    // 关单落地：pending → done（既有终态词）。
    expect(harvested?.phase).toBe('done');
    expect(store.getState().missions[0]?.phase).toBe('done');

    // 收割检查点：前缀「收割收尾：」+ trigger + sourceTaskId + 交付 commit 点名。
    const notes = (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note);
    const harvestNote = notes.find((note) => note.startsWith('收割收尾：'));
    expect(harvestNote).toBeDefined();
    expect(harvestNote).toContain('task-failed 回报');
    expect(harvestNote).toContain('触发任务：task-repaired');
    expect(harvestNote).toContain('交付 commit merged-into-master');

    // 终态记账免费吃到：收尾台账记录了这条 done。
    expect(settlementRecords).toHaveLength(1);
    expect(settlementRecords[0]).toMatchObject({ missionId: mission.id, phase: 'done' });

    // 没有拒绝。
    expect(rejections).toHaveLength(0);
  });

  it('② running ⇒ 拒（illegal-transition，相位原样不动）', () => {
    const { store, manager, rejections } = setup({
      evidence: [MERGED_DELIVERY],
      probe: probe({ 'merged-into-master': 'ancestor' }),
    });
    const mission = manager.createMission({ title: '在办编组', unitIds: ['u1'] })!;
    manager.decideMission(mission.id, 'accept');
    expect(store.getState().missions[0]?.phase).toBe('running');

    const harvested = manager.harvestMission(mission.id, { sourceTaskId: 'task-repaired' });

    // running 有活儿在跑：收割不碰（叫停属 cancel 的领地）—— 相位原样不动。
    expect(harvested).toBeNull();
    expect(store.getState().missions[0]?.phase).toBe('running');
    // 收割检查点不落孤账（相位闸在检查点之前）。
    const notes = (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note);
    expect(notes.some((note) => note.startsWith('收割收尾：'))).toBe(false);
    expect(rejections.some((rejection) => rejection.code === 'illegal-transition')).toBe(true);
  });

  it('③ 探针 unknown（判不了）⇒ 不收割、相位不动', () => {
    const { store, manager, rejections } = setup({
      evidence: [MERGED_DELIVERY],
      probe: probe({ 'merged-into-master': 'unknown' }),
    });
    const mission = pendingMission(manager);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    const harvested = manager.harvestMission(mission.id, { sourceTaskId: 'task-repaired' });

    expect(harvested).toBeNull();
    expect(store.getState().missions[0]?.phase).toBe('pending');
    // 判不了就明说（人话 Notice 口径：走现行收尾语义）。
    expect(rejections.some((rejection) => rejection.code === 'other-checkpoint-open')).toBe(true);
  });

  it('③b 名下无交付证据（空 verdict 的 ok 不算证据）⇒ 不收割、相位不动', () => {
    const { store, manager, rejections } = setup({
      evidence: [],
      probe: probe({ 'merged-into-master': 'ancestor' }),
    });
    const mission = pendingMission(manager);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    const harvested = manager.harvestMission(mission.id, { sourceTaskId: 'task-repaired' });

    expect(harvested).toBeNull();
    expect(store.getState().missions[0]?.phase).toBe('pending');
    expect(rejections.some((rejection) => rejection.code === 'other-checkpoint-open')).toBe(true);
  });

  it('④ 名下还有未结算挂载 ⇒ 拒（withdraw-mount-not-settled，先收尾再谈收割）', () => {
    const { store, manager, rejections } = setup({
      evidence: [MERGED_DELIVERY],
      probe: probe({ 'merged-into-master': 'ancestor' }),
    });
    const mission = pendingMission(manager);
    store.setState((state) => ({
      ...state,
      tasks: [{ ...settledTask(mission.id), id: 'task-running', status: 'running' as const }],
    }));

    const harvested = manager.harvestMission(mission.id, { sourceTaskId: 'task-repaired' });

    expect(harvested).toBeNull();
    expect(store.getState().missions[0]?.phase).toBe('pending');
    expect(
      rejections.some((rejection) => rejection.code === 'withdraw-mount-not-settled')
    ).toBe(true);
  });

  it('⑤ 触发任务自身的失败检查点被豁免；别的挡门检查点照旧挡', () => {
    const { store, manager, rejections } = setup({
      evidence: [MERGED_DELIVERY],
      probe: probe({ 'merged-into-master': 'ancestor' }),
    });
    const mission = pendingMission(manager, {
      requirements: '修好',
      acceptance: '验收绿',
      deliverables: '交付',
      constraints: '派生自 mission_1799999999999_1',
    });
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));
    // 写两条检查点：触发任务自身的失败检查点（豁免）+ 别的挡门（人工评审待办，照旧挡）。
    store.setState((state) => {
      const target = state.missions.find((item) => item.id === mission.id);
      if (!target) return state;
      const missions = state.missions.map((item) =>
        item.id === mission.id
          ? {
              ...item,
              checkpoints: [
                { at: 1, note: '角色任务 task-repaired 失败：执行超时；编组任务保持 running，可返修重派' },
                { at: 2, note: '自动重派已达上限，转人工评审' },
              ],
            }
          : item
      );
      return { ...state, missions };
    });

    const harvested = manager.harvestMission(mission.id, { sourceTaskId: 'task-repaired' });

    // 人工评审待办照旧挡 —— 收割不绕任何门（豁免只给触发任务自身的失败检查点）。
    expect(harvested).toBeNull();
    expect(store.getState().missions[0]?.phase).toBe('pending');
    expect(rejections.some((rejection) => rejection.code === 'other-checkpoint-open')).toBe(true);

    // 对照：只有触发任务自身的失败检查点时，收割放行（豁免生效）。
    const store2 = createStore({ units: UNITS });
    const seq2 = { mission: 0 };
    const guard2 = (m: MissionView) =>
      evaluateMissionDeliveryLineage([MERGED_DELIVERY], () => 'ancestor');
    const manager2 = createMissionManager({
      store: store2,
      createId: (prefix) =>
        prefix === 'mission' ? `mission_1799999999999_${++seq2.mission}` : `${prefix}-1`,
      deliveryLineageGuard: guard2,
    });
    const mission2 = manager2.createMission({ title: '收割收尾钉子编组', unitIds: ['u1'] })!;
    store2.setState((state) => ({ ...state, tasks: [settledTask(mission2.id)] }));
    store2.setState((state) => {
      const missions = state.missions.map((item) =>
        item.id === mission2.id
          ? {
              ...item,
              checkpoints: [
                { at: 1, note: '角色任务 task-repaired 失败：执行超时；编组任务保持 running，可返修重派' },
              ],
            }
          : item
      );
      return { ...state, missions };
    });
    const harvested2 = manager2.harvestMission(mission2.id, { sourceTaskId: 'task-repaired' });
    expect(harvested2?.phase).toBe('done');
  });

  it('⑥ 联动原单：pending 原单被递归收割（trigger = 收割联动）', () => {
    const { store, manager, settlementRecords } = setup({
      evidence: [
        MERGED_DELIVERY,
        // 原单自己的返修交付也并回了（递归收割要过同一道血统判据）。
        { ...MERGED_DELIVERY, taskId: 'task-origin', headCommit: 'origin-merged' },
      ],
      probe: probe({ 'merged-into-master': 'ancestor', 'origin-merged': 'ancestor' }),
    });
    const origin = manager.createMission({ title: '原单', unitIds: ['u1'] })!;
    const derived = pendingMission(manager, {
      requirements: '返修',
      acceptance: '验收绿',
      deliverables: '交付',
      constraints: `派生自 ${origin.id}`,
    });
    // 原单也挂着已结算的任务（否则联动收割过不了结算门 —— 联动走同一套门序）。
    store.setState((state) => ({
      ...state,
      tasks: [
        settledTask(derived.id),
        { ...settledTask(origin.id), id: 'task-origin', characterId: 'char-origin' },
      ],
    }));

    const harvested = manager.harvestMission(derived.id, { sourceTaskId: 'task-repaired' });

    expect(harvested?.phase).toBe('done');
    const originAfter = store.getState().missions.find((item) => item.id === origin.id);
    expect(originAfter?.phase).toBe('done');
    // 两条编组的收尾台账都记了（联动收割也是终态迁移，记账免费吃到）。
    expect(settlementRecords.map((record) => record.missionId).sort()).toEqual(
      [origin.id, derived.id].sort()
    );
    // 联动检查点留痕。
    const notes = (store.getState().missions
      .find((item) => item.id === derived.id)?.checkpoints ?? []).map((item) => item.note);
    expect(notes.some((note) => note.includes('收割联动：原单'))).toBe(true);
  });
});
