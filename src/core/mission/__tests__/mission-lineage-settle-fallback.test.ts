/**
 * 单测：自动收尾（settle）路径的**血统留痕兜底**（@since task_1797530939138_3）。
 *
 * 事故背景（2026-12-18 真机，mission_1797530864183_2）：两单编组任务落 awaiting_review 时
 * `checkpoints=0` ⇒ 血统重评的 ② 血统门判 no-lineage-checkpoint ⇒ 自动关单路径永远不适用
 * ⇒ 编组滞留待复核、父会话只能人工关单。
 *
 * 本文件钉「静默失效不许再发生」的三态 + 两条配套纪律：
 *   ① 守门**未注入**（本进程没有交付血统守门）settle ⇒ **留痕存在**（可查）；
 *   ② 守门**抛错** settle ⇒ **留痕存在**（可查）；
 *   ③ 守门**正常且判过了** settle ⇒ **无多余留痕**（零噪声，与现状逐字一致）。
 * 配套纪律：
 *   ④ 兜底留痕**不得**被认成「血统检查点」（isMissionLineageCheckpointNote）——
 *      否则重评 ② 血统门会把「没判出来」当成「卡在血统上」⇒ 自动关单路径被误开（绕过门禁）；
 *   ⑤ 兜底留痕**不挡 settle 相位**（挡住 = 把编组任务永远卡在 running = 打死正常流）。
 *
 * why 用「判不了」的既有口径（skipped 非空）：血统重评路径的 decideLineageProbeOutcome
 *   就是拿 skipped 非空判 probe-unknown ⇒ settle 路径与它同口径（同一件事两条路两种待遇）。
 */

import {
  createMissionManager,
  EMPTY_LINEAGE_VERDICT,
  isMissionLineageCheckpointNote,
  MISSION_LINEAGE_CHECKPOINT_PREFIX,
  MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX,
  setMissionDeliveryLineageGuard,
  type MissionLineageVerdict,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/**
 * 造一台 manager。
 *
 * @param guard 守门：不给 = 本进程没有守门（构造参数缺省 + 模块级登记处撤下）。
 */
function setup(options: { readonly guard?: (mission: MissionView) => MissionLineageVerdict }) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager: MissionManager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    ...(options.guard ? { deliveryLineageGuard: options.guard } : {}),
  });
  return { store, manager };
}

/** 立一条任务并接单 ⇒ running。 */
function runningMission(manager: MissionManager): MissionView {
  const mission = manager.createMission({ title: '血统留痕兜底', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  return mission;
}

/** 编组任务上的检查点原文（append-only 记账行）。 */
function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  const mission = store.getState().missions.find((item) => item.id === missionId);
  return (mission?.checkpoints ?? []).map((item) => item.note);
}

beforeEach(() => {
  // 模块级登记处也要撤下：构造参数缺省时 manager 缺省会问登记处（不撤 = 测不到「未注入」）。
  setMissionDeliveryLineageGuard(null);
});

afterEach(() => {
  setMissionDeliveryLineageGuard(null);
});

describe('收尾血统留痕兜底 · 三态（@since task_1797530939138_3）', () => {
  test('① 守门未注入 ⇒ 留痕存在（写明原因与相位走向），且不被认成血统检查点', () => {
    const { store, manager } = setup({});

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    const notes = checkpoints(store, mission.id);
    expect(notes).toHaveLength(1);
    // 兜底留痕的前缀与「越线留痕」可区分（读侧靠它区分「没判出来」与「越线」）。
    expect(notes[0].startsWith(MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX)).toBe(true);
    expect(notes[0].startsWith(MISSION_LINEAGE_CHECKPOINT_PREFIX)).toBe(false);
    // 写明原因（没判出血统）与当时的相位走向（落到待复核）。
    expect(notes[0]).toContain('没有判交付血统');
    expect(notes[0]).toContain('awaiting_review');
    // 纪律④：不得被认成血统检查点 ⇒ 重评 ② 血统门仍判 no-lineage-checkpoint（不误开自动关单）。
    expect(isMissionLineageCheckpointNote(notes[0])).toBe(false);
  });

  test('② 守门抛错 ⇒ 留痕存在（不静默），相位照旧落到待复核', () => {
    const { store, manager } = setup({
      guard: () => {
        throw new Error('探针炸了');
      },
    });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    const notes = checkpoints(store, mission.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].startsWith(MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX)).toBe(true);
    expect(notes[0]).toContain('没有判交付血统');
    expect(notes[0]).toContain('awaiting_review');
    expect(isMissionLineageCheckpointNote(notes[0])).toBe(false);
  });

  test('③ 守门正常且判过了 ⇒ 无多余留痕（零噪声：不多写任何检查点）', () => {
    const { store, manager } = setup({ guard: () => EMPTY_LINEAGE_VERDICT });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    expect(checkpoints(store, mission.id)).toEqual([]);
  });

  test('③b 守门判过且都在 master 血统上 ⇒ 同样无多余留痕', () => {
    const { store, manager } = setup({
      guard: () => ({
        ok: true,
        violations: [],
        skipped: [],
        onMaster: [{ taskId: 'task-1', commit: 'merged-commit' }],
      }),
    });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    expect(checkpoints(store, mission.id)).toEqual([]);
  });

  test('④ 守门判不了（探针给不出结论）⇒ 留痕存在（与重评路径的 probe-unknown 同口径）', () => {
    const { store, manager } = setup({
      guard: () => ({
        ok: true,
        violations: [],
        skipped: ['任务 task-1：commit abc1234 判不了（origin/master 缺失或 git 不可用，跳过）'],
        onMaster: [],
      }),
    });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    const notes = checkpoints(store, mission.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].startsWith(MISSION_LINEAGE_UNDECIDED_CHECKPOINT_PREFIX)).toBe(true);
    // 留痕里点出「哪一条交付没判成」（可查）。
    expect(notes[0]).toContain('task-1');
    expect(notes[0]).toContain('abc1234');
    expect(isMissionLineageCheckpointNote(notes[0])).toBe(false);
  });

  test('⑤ 守门判越线 ⇒ 留痕逐字不变（仍是「交付血统检查：」那条，不被兜底口径吞掉）', () => {
    const { store, manager } = setup({
      guard: () => ({
        ok: false,
        violations: [{ taskId: 'task-code', commit: 'off-master-commit', changedFiles: ['src/core/foo.ts'] }],
        skipped: [],
        onMaster: [],
      }),
    });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    const notes = checkpoints(store, mission.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].startsWith(MISSION_LINEAGE_CHECKPOINT_PREFIX)).toBe(true);
    expect(notes[0]).toContain('task-code');
    expect(notes[0]).toContain('off-master-commit');
    // 越线留痕**是**血统检查点（重评 ② 血统门据此放行自动关单路径）。
    expect(isMissionLineageCheckpointNote(notes[0])).toBe(true);
  });
});
