/**
 * 单测：编组任务**收尾**的交付血统守门（core/mission/manager.ts + lineage.ts）。
 *
 * 事故背景（mission_1797133068050_9，2026-12-13 实证家族）：P0 webboot 修复那一单被关成 done、
 * 周报记「一次通过」，但交付 commit 从未落在 master 血统 —— 前端坏半天才被发现。
 * 板上 done 被当成了「已落地」。
 *
 * 本文件钉四条（SPEC 的四个钉子）：
 *   ① 编组内一条**代码**任务 commit 不在 master 血统 ⇒ 关单被拒、任务不动、错误点名任务 id 与 commit；
 *   ② 纯报告交付不在血统上 ⇒ 豁免，正常关单；
 *   ③ `allowOffMaster`（allow_off_master）逃生门 ⇒ 强制关单且审计留痕；
 *   ④ 合并后（commit 成为祖先）⇒ 正常关单。
 * 外加两条纪律：自动收尾路径（settle）只留痕不挡相位；探针判不了时不误杀。
 *
 * 夹具照 core/__tests__/mission-completion-guard.test.ts 的 setup()：id 按前缀各自计数；
 * now 用真实时钟（假时钟会让通知一落地就被剔掉）。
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
import { createStore, type CoreStore } from '../../store';
import type { MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5 },
];

/** 一条代码交付（默认越线：commit 不在 master 血统上）。 */
const CODE_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-code',
  headCommit: 'off-master-commit',
  changedFiles: ['src/core/foo.ts'],
};

/** 一条纯报告交付（不在血统上，但豁免）。 */
const REPORT_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-report',
  headCommit: 'report-commit',
  changedFiles: ['reports/delivery.md'],
};

/** 假探针：给结论的表（不在表里的一律 off-master）。 */
function probe(table: Record<string, MissionLineageProbeResult>): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

/**
 * 造一台 manager：守门是真的那道（lineage 的判据 + 注入的假探针），
 * 不是把结论写死 —— 这样「守门问没问」「判据算得对不对」都在同一条链上。
 */
function setup(options: {
  readonly evidence: readonly MissionDeliveryEvidence[];
  readonly probe: MissionLineageProbe;
}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const rejections: CoreCommandRejection[] = [];
  const guard = (mission: MissionView) =>
    evaluateMissionDeliveryLineage(options.evidence, options.probe);
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: guard,
    onRejection: (rejection) => rejections.push(rejection),
  });
  return { store, manager, rejections };
}

/** 立一条任务并接单 ⇒ running。 */
function runningMission(manager: MissionManager, title = '合并链完整性守卫'): MissionView {
  const mission = manager.createMission({ title, unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  return mission;
}

/** 把一条 running 的任务推到待复核（awaiting_review）。 */
function reviewMission(manager: MissionManager, title = '合并链完整性守卫'): MissionView {
  const mission = runningMission(manager, title);
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

/** 编组任务上的检查点（append-only 记账行）。 */
function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

function warnNotices(store: CoreStore): readonly string[] {
  return store
    .getState()
    .notices.filter((notice) => notice.level === 'warn')
    .map((notice) => notice.text);
}

describe('收尾交付血统守门 · 四条钉子（@since mission_1797133068050_9）', () => {
  test('① 代码交付不在 master 血统 ⇒ 关单被拒、任务不动、错误点名任务 id 与 commit', () => {
    const { store, manager, rejections } = setup({
      evidence: [CODE_DELIVERY],
      probe: probe({}),
    });

    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)).toBeNull();

    // 关不了单：相位原样停在待复核
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 结构化拒绝码：不是 internal_error，是「交付没落地」
    expect(rejections.map((rejection) => [rejection.command, rejection.code, rejection.targetId])).toEqual([
      ['mission.complete', 'delivery-off-master', mission.id],
    ]);
    // 人话里点名任务 id 与 commit（两条都要在）
    const notices = warnNotices(store);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('task-code');
    expect(notices[0]).toContain('off-master-commit');
    expect(notices[0]).toContain('不能关单');
  });

  test('② 纯报告交付不在血统上 ⇒ 豁免，正常关单', () => {
    const { store, manager, rejections } = setup({
      evidence: [REPORT_DELIVERY],
      probe: probe({}),
    });

    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(rejections).toEqual([]);
  });

  test('③ 逃生门 allowOffMaster ⇒ 强制关单且审计留痕（检查点 + 通知都写明）', () => {
    const { store, manager, rejections } = setup({
      evidence: [CODE_DELIVERY],
      probe: probe({}),
    });

    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id, { allowOffMaster: true })?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 逃生门不是「静默放行」：审计痕迹两处都在
    const notes = checkpoints(store, mission.id);
    expect(notes.join('\n')).toContain('allow_off_master');
    expect(notes.join('\n')).toContain('off-master-commit');
    expect(warnNotices(store).join('\n')).toContain('allow_off_master');
    // 逃生门放行不算拒绝（结构化拒绝上报里没有它）
    expect(rejections).toEqual([]);
  });

  test('④ 合并后（commit 成为 master 祖先）⇒ 正常关单', () => {
    const { store, manager, rejections } = setup({
      evidence: [CODE_DELIVERY],
      probe: probe({ 'off-master-commit': 'ancestor' }),
    });

    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(rejections).toEqual([]);
  });
});

describe('收尾交付血统守门 · 两条纪律', () => {
  test('自动收尾路径（settle）只留痕不挡相位：检查点点名越线的任务与 commit', () => {
    const { store, manager } = setup({ evidence: [CODE_DELIVERY], probe: probe({}) });

    const mission = runningMission(manager);
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');

    // 相位没有被挡住（挡住会把编组任务永远卡在 running = 打死正常流）
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 但检查点点名了：哪条任务的哪个 commit 不在血统上
    const notes = checkpoints(store, mission.id).join('\n');
    expect(notes).toContain('task-code');
    expect(notes).toContain('off-master-commit');
  });

  test('探针判不了（origin/master 缺失）⇒ 跳过校验，不误杀', () => {
    const { store, manager, rejections } = setup({
      evidence: [CODE_DELIVERY],
      probe: probe({ 'off-master-commit': 'unknown' }),
    });

    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(rejections).toEqual([]);
  });

  test('没有交付证据（编组内没有带 commit 的完成交付）⇒ 守门空转，正常关单', () => {
    const { manager } = setup({ evidence: [], probe: probe({}) });
    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)?.phase).toBe('done');
  });
});
