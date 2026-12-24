/**
 * 单测：**外部归宿**（跨仓收割型交付）的关单出口（@since task_1798116805342_53 · mission_1798093192502_34）。
 *
 * 事故背景（实证两案）：跨仓收割型交付的实物落进了**外部仓**（stratix-sprites），
 *   交付分支含凭据副本依法**不并回**本仓 master ⇒ 交付血统门判「不在 master 血统上」⇒
 *   编组任务永远关不了单（真机：stratix_mission_complete 仍 illegal_transition，
 *   task_1798089642906_4 / task_1798089679555_6 / task_1798094472830_10 三例）。
 *
 * 本文件钉六条：
 *   ① **合法外部归宿关单**：废弃台账有标记 + 编组任务上有「外部归宿」检查点（点名任务 + 外部仓 + 外部提交）
 *      ⇒ 关单放行，且**关单检查点带外部仓 commit 证据**（可审计）；
 *   ② **无外部归宿证据的 discard 照样拒**：只有废弃标记、没有外部归宿检查点 ⇒ 照旧判越线、照旧拒关
 *      （真未收割的交付不许借这条道过门）；
 *   ③ **需求门不被绕过**：外部归宿只开血统道，需求门没过照样拒；
 *   ④ **血统重评自动关单**：越线留痕在案 + 后来补齐外部归宿证据 ⇒ 惰性重评受控关单（检查点带落点）；
 *   ⑤ **既有血统回归零删零弱化**：纯报告豁免交付照旧豁免；普通越线交付照旧拒；
 *   ⑥ **读口判据**：双证才给出口（缺废弃标记 / 检查点格式不对 ⇒ 没有外部归宿）。
 *
 * 夹具照 mission-delivery-lineage.test.ts 的 setup()：守门是真的那道（lineage 判据 + 注入的假探针），
 *   外部归宿读口也是生产装配（createMissionExternalHomeReader + 注入的两个 IO 口）。
 */

import type { CoreCommandRejection } from '../../command-rejection';
import {
  createMissionExternalHomeReader,
  createMissionManager,
  describeExternalHomeEvidence,
  evaluateMissionDeliveryLineage,
  setMissionExternalHomeReader,
  type MissionCompletionGuard,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 一条代码交付（跨仓收割型：实物在外部仓，交付分支不并回本仓 master ⇒ 越线）。 */
const CROSS_REPO_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-cross-repo',
  headCommit: 'off-master-commit',
  changedFiles: ['assets/sprites/hero.png'],
};

/** 一条纯报告交付（越线但豁免 —— 既有行为，本单不得改动）。 */
const REPORT_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-report',
  headCommit: 'report-commit',
  changedFiles: ['reports/delivery.md'],
};

/** 假探针：交付一律不在 master 血统上。 */
function probe(table: Record<string, MissionLineageProbeResult> = {}): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

/** 外部归宿检查点的**生产格式**（core 的解析器认这一种，别的一律不认）。 */
const EXTERNAL_HOME_NOTE =
  '外部归宿：task=task-cross-repo repo=stratix-sprites commit=ea37572';

function setup(options: {
  readonly evidence?: readonly MissionDeliveryEvidence[];
  readonly discarded?: readonly string[];
  readonly completionGuard?: MissionCompletionGuard;
}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const rejections: CoreCommandRejection[] = [];
  // 废弃台账的可变快照（测试里模拟「父会话后来标了废弃」）。
  const discarded = new Set(options.discarded ?? []);
  const guard = (mission: MissionView) =>
    evaluateMissionDeliveryLineage(
      options.evidence ?? [CROSS_REPO_DELIVERY],
      probe()
    );
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: guard,
    onRejection: (rejection) => rejections.push(rejection),
    ...(options.completionGuard ? { completionGuard: options.completionGuard } : {}),
  });
  // 外部归宿读口（生产装配：废弃台账 + world 态检查点两个 IO 口注入 core 的纯工厂）。
  setMissionExternalHomeReader(
    createMissionExternalHomeReader({
      readDiscardedTaskIds: () => discarded,
      listMissions: () => store.getState().missions ?? [],
    })
  );
  return { store, manager, rejections, discarded };
}

/** 名下已结算的角色任务（关单留痕要按任务点名）。 */
function settledTask(missionId: string): CharacterTask {
  return {
    id: 'task-cross-repo',
    characterId: 'char-1',
    prompt: '跨仓收割型交付',
    status: 'completed',
    createdAt: 1,
    startedAt: 1,
    endedAt: 2,
    output: '交付完成（实物已收割进外部仓）',
    missionId,
  };
}

function reviewMission(manager: MissionManager): MissionView {
  const mission = manager.createMission({ title: '跨仓收割关单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((item) => item.id === missionId);
}

function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

afterEach(() => {
  // 读口登记处是模块级的 —— 每个用例后撤下（别把状态漏给下一个用例）。
  setMissionExternalHomeReader(null);
});

describe('外部归宿（跨仓收割型交付）· 关单出口（@since task_1798116805342_53）', () => {
  test('① 合法外部归宿（废弃标记 + 外部归宿检查点）⇒ 关单放行，留痕带外部仓 commit', () => {
    const { store, manager, rejections } = setup({ discarded: ['task-cross-repo'] });
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, EXTERNAL_HOME_NOTE);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    const closed = manager.completeMission(mission.id);

    expect(closed?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(rejections).toEqual([]);
    // 关单留痕：外部仓 + 外部提交都在（事后能在外部仓里复算那笔实物）。
    const notes = checkpoints(store, mission.id);
    expect(notes.some((note) => note.includes('外部归宿留痕'))).toBe(true);
    expect(notes.some((note) => note.includes('stratix-sprites') && note.includes('ea37572'))).toBe(true);
    // 落点文案的形状（@since task_1798133169370_36 · W3 叠字订正）：无双「仓」叠字 ——
    //   「外部仓 stratix-sprites 仓 ea37572」读起来像两份仓名，审计时容易当成两个锚点。
    const trailNote = notes.find((note) => note.startsWith('外部归宿留痕：'))!;
    expect(trailNote).toBeTruthy();
    expect(trailNote).toContain(
      '任务 task-cross-repo 的交付落在外部仓 stratix-sprites（提交 ea37572）'
    );
    expect(trailNote).not.toContain('仓 stratix-sprites 仓');
  });

  test('② 无外部归宿证据的 discard 照样拒（真未收割不许过门）', () => {
    // 废弃标记在，但**没有**外部归宿检查点（没有落点证据）⇒ 照旧判越线、照旧拒关。
    const { store, manager, rejections } = setup({ discarded: ['task-cross-repo'] });
    const mission = reviewMission(manager);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    expect(manager.completeMission(mission.id)).toBeNull();

    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((rejection) => [rejection.command, rejection.code])).toEqual([
      ['mission.complete', 'delivery-off-master'],
    ]);
  });

  test('②b 检查点格式不对 ⇒ 不认（不猜落点）', () => {
    const { store, manager, rejections } = setup({ discarded: ['task-cross-repo'] });
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, '外部归宿：task=task-cross-repo repo=stratix-sprites commit=不是提交号');
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    expect(manager.completeMission(mission.id)).toBeNull();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
  });

  test('③ 需求门不被外部归宿绕过（只开血统道）', () => {
    const completionGuard: MissionCompletionGuard = () => ({
      ok: false,
      code: 'requirement-gate-not-passed',
      detail: '需求门没过（需求澄清还有待答问题）',
    });
    const { store, manager, rejections } = setup({
      discarded: ['task-cross-repo'],
      completionGuard,
    });
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, EXTERNAL_HOME_NOTE);
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    expect(manager.completeMission(mission.id)).toBeNull();

    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((rejection) => rejection.code)).toEqual(['requirement-gate-not-passed']);
  });

  test('④ 血统重评：越线留痕在案 + 后来补齐外部归宿证据 ⇒ 受控自动关单（检查点带落点）', () => {
    // 收尾那一刻还没有废弃标记 ⇒ 血统门判越线 ⇒ 留「交付血统检查：」越线留痕。
    const { store, manager, discarded } = setup({ discarded: [] });
    const mission = reviewMission(manager);
    expect(checkpoints(store, mission.id).some((note) => note.startsWith('交付血统检查：'))).toBe(true);

    // 父会话后来补齐双证（废弃标记 + 外部归宿检查点）。
    manager.checkpointMission(mission.id, EXTERNAL_HOME_NOTE);
    discarded.add('task-cross-repo');
    store.setState((state) => ({ ...state, tasks: [settledTask(mission.id)] }));

    const result = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测：外部归宿补证后重评' });

    expect(result.code).toBe('auto-closed');
    expect(result.closed).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    const notes = checkpoints(store, mission.id);
    expect(notes.some((note) => note.includes('外部归宿') && note.includes('ea37572'))).toBe(true);
    // 重评留痕里的落点串也是同一形状（无双「仓」叠字 —— @since task_1798133169370_36 · W3）。
    const reevalNote = notes.find((note) => note.startsWith('血统重评自动关单'))!;
    expect(reevalNote).toBeTruthy();
    expect(reevalNote).toContain(
      '外部归宿：任务 task-cross-repo 的交付落在外部仓 stratix-sprites（提交 ea37572）'
    );
    expect(reevalNote).not.toContain('仓 stratix-sprites 仓');
  });

  test('⑤ 既有血统回归零删零弱化：纯报告豁免照旧豁免、普通越线照旧拒', () => {
    // ⑤a 纯报告交付：越线但豁免（既有行为逐字不变 —— 本单不许动它）。
    const report = setup({ evidence: [REPORT_DELIVERY], discarded: [] });
    const reportMission = reviewMission(report.manager);
    report.store.setState((state) => ({ ...state, tasks: [settledTask(reportMission.id)] }));
    expect(report.manager.completeMission(reportMission.id)?.phase).toBe('done');

    // ⑤b 普通越线交付（既没有外部归宿、也不是纯报告）⇒ 照旧拒。
    const plain = setup({ evidence: [CROSS_REPO_DELIVERY], discarded: [] });
    const plainMission = reviewMission(plain.manager);
    plain.store.setState((state) => ({ ...state, tasks: [settledTask(plainMission.id)] }));
    expect(plain.manager.completeMission(plainMission.id)).toBeNull();
    expect(missionOf(plain.store, plainMission.id)?.phase).toBe('awaiting_review');
    expect(plain.rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
  });

  test('⑥ 读口判据：双证才给出口（缺废弃标记 ⇒ 没有外部归宿）', () => {
    const store = createStore({ units: UNITS });
    const missions: MissionView[] = [
      {
        id: 'mission-x',
        title: '带外部归宿检查点的编组任务',
        phase: 'awaiting_review',
        unitIds: ['u1'],
        createdAt: 1,
        checkpoints: [{ at: 1, note: EXTERNAL_HOME_NOTE }],
      },
    ];
    const withDiscard = createMissionExternalHomeReader({
      readDiscardedTaskIds: () => new Set(['task-cross-repo']),
      listMissions: () => missions,
    });
    const withoutDiscard = createMissionExternalHomeReader({
      readDiscardedTaskIds: () => new Set<string>(),
      listMissions: () => missions,
    });

    expect(withDiscard('task-cross-repo')).toEqual({
      taskId: 'task-cross-repo',
      externalRepo: 'stratix-sprites',
      externalCommit: 'ea37572',
      via: 'discard+checkpoint',
    });
    // 没有废弃标记 ⇒ 不给出口（双证缺一不可）。
    expect(withoutDiscard('task-cross-repo')).toBeNull();
    // 点名别的任务 ⇒ 不认（不许张冠李戴）。
    expect(withDiscard('task-other')).toBeNull();
  });

  test('⑦ 落点审计串无双「仓」叠字（@since task_1798133169370_36 · W3 叠字订正）', () => {
    // 「外部仓 R 仓 C」读起来像两份仓名（审计时容易当成两个锚点）⇒ 订正为
    //   「外部仓 R（提交 C）」：仓名一个、提交一个，语义不变。
    expect(
      describeExternalHomeEvidence([
        {
          taskId: 'task-cross-repo',
          externalRepo: 'stratix-sprites',
          externalCommit: 'ea37572',
          via: 'discard+checkpoint',
        },
      ])
    ).toBe('任务 task-cross-repo 的交付落在外部仓 stratix-sprites（提交 ea37572）');
    // 多条落点仍以「；」分隔（形状不变）。
    expect(
      describeExternalHomeEvidence([
        {
          taskId: 'task-cross-repo',
          externalRepo: 'stratix-sprites',
          externalCommit: 'ea37572',
          via: 'discard+checkpoint',
        },
        {
          taskId: 'task-cross-repo-2',
          externalRepo: 'stratix-world',
          externalCommit: 'bc12345',
          via: 'discard',
        },
      ])
    ).toBe(
      '任务 task-cross-repo 的交付落在外部仓 stratix-sprites（提交 ea37572）；' +
        '任务 task-cross-repo-2 的交付落在外部仓 stratix-world（提交 bc12345）'
    );
  });
});
