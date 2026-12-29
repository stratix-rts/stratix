/**
 * 单测：血统门的 **SPEC 放行道**（@since task_1798540112980_117 · R4 · mission_1798540105219_170）——
 *   ① **supersede 道**：旧交付被返修合并取代 —— 检查点通道里的取代证据行（替代单 id + 合并提交）
 *      在案、且合并提交经复核探针判「在基线血统上」⇒ 放行：旧单落 done（非 cancelled）、
 *      关单留痕检查点记替代单 id 与合并提交；
 *   ② **patch-id 道**：交付经 rebase 后内容同 patch 并进 master —— 探针判「内容补丁等价」⇒ 放行；
 *   ③ 回归钉子（「非取代场景照旧红」）：无证据行 / 探针缺席 / 合并提交判 off-master / unknown ⇒ 照旧拒
 *      （delivery-off-master 结构化拒绝 + 相位原样不动）；patch-id 判否 / 判不了也照旧拒；
 *   ④ 判据纯函数钉子：collectSupersedeEvidence（按旧单 id 归一） / parse / format / describe /
 *      decideSupersedeRelease（invalid 声明 —— 合并提交不在血统 ⇒ 不放行）。
 *
 * 判据分层与 fail-closed 纪律见 core/mission/lineage.ts 文件头；本文件只钉行为。
 */

import type { CoreCommandRejection } from '../../command-rejection';
import {
  collectSupersedeEvidence,
  createMissionManager,
  decideSupersedeRelease,
  describeMissionLineageReleases,
  evaluateMissionDeliveryLineage,
  formatSupersedeCheckpointNote,
  MISSION_SUPERSEDE_CHECKPOINT_PREFIX,
  getMissionPatchIdProbe,
  parseSupersedeCheckpointNote,
  setMissionMergeCommitProbe,
  setMissionPatchIdProbe,
  setMissionWorldMissionsReader,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { MissionView, UnitView } from '../../types';

// 每个用例收尾撤登记 —— 模块级登记处是进程全局的，不撤会串染其它测试文件。
afterEach(() => {
  setMissionWorldMissionsReader(null);
  setMissionMergeCommitProbe(null);
  setMissionPatchIdProbe(null);
});

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5 },
];

/** 一条越线的代码交付（旧单的交付：commit 不在血统上）。 */
const OFF_MASTER: MissionDeliveryEvidence = {
  taskId: 'task-old',
  headCommit: 'old-head',
  changedFiles: ['src/core/foo.ts'],
};

/** 假探针：给结论的表（不在表里的一律 off-master）。 */
function probe(table: Record<string, MissionLineageProbeResult>): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

/**
 * 造一台 manager：守门是真的那道判据（evaluateMissionDeliveryLineage + 注入的假探针），
 * 不是把结论写死 —— 「守门问没问」「判据算得对不对」都在同一条链上。
 */
function setup(options: {
  readonly evidence: readonly MissionDeliveryEvidence[];
  readonly probe: MissionLineageProbe;
}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const rejections: CoreCommandRejection[] = [];
  const guard = (mission: MissionView) => evaluateMissionDeliveryLineage(options.evidence, options.probe);
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: guard,
    onRejection: (rejection) => rejections.push(rejection),
  });
  // 生产接线同款（gateway 的 mcp/tools/mission.ts 模块加载时登记）：supersede 道的证据
  //   读口 = 世界态编组视图（检查点通道），manager 经 lineage.ts 登记处取。
  setMissionWorldMissionsReader(() => store.getState().missions ?? []);
  return { store, manager, rejections };
}

/** 立一条任务并接单 ⇒ running。 */
function runningMission(manager: MissionManager, title = '血统放行道'): MissionView {
  const mission = manager.createMission({ title, unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  return mission;
}

/** 把一条 running 的任务推到待复核（awaiting_review）。 */
function reviewMission(manager: MissionManager, title = '血统放行道'): MissionView {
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

describe('血统门 SPEC 放行道 · supersede（@since task_1798540112980_117）', () => {
  test('① 取代证据在案 + 合并提交复核成立 ⇒ 放行：旧单落 done、留痕记替代单与合并提交', () => {
    const { store, manager } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    // 复核在旧单轨迹上登记取代证据行（生产走 stratix_mission_checkpoint 的 canonical 化）。
    manager.checkpointMission(
      mission.id,
      formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-7', mergeCommit: 'merge-commit' })
    );
    // 合并提交复核探针判「在 master 血统上」。
    setMissionMergeCommitProbe(probe({ 'merge-commit': 'ancestor' }));
    try {
      expect(manager.completeMission(mission.id)?.phase).toBe('done');
      expect(missionOf(store, mission.id)?.phase).toBe('done');
      // 不走 cancelled 墓碑：取代口径的旧单落正常终态。
      expect(missionOf(store, mission.id)?.supersededBy).toBeUndefined();
      const notes = checkpoints(store, mission.id);
      const audit = notes.find((note) => note.startsWith('交付血统放行留痕'));
      expect(audit).toBeDefined();
      expect(audit).toContain('mission-fix-7');
      expect(audit).toContain('merge-commit');
      // 放行了就不写「关单被拒」的检查点（旧单已按取代口径落正常终态）。
      expect(notes.some((note) => note.includes('关单被拒'))).toBe(false);
    } finally {
      setMissionMergeCommitProbe(null);
    }
  });

  test('② 无取代证据行 ⇒ 照旧拒（delivery-off-master、相位不动）——缺省路径的回归钉子', () => {
    const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    // 探针登记着、但这条单没有证据行 ⇒ 放行道不生效。
    setMissionMergeCommitProbe(probe({}));
    try {
      expect(manager.completeMission(mission.id)).toBeNull();
      expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
      expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
      expect(checkpoints(store, mission.id).some((note) => note.includes('关单被拒'))).toBe(true);
    } finally {
      setMissionMergeCommitProbe(null);
    }
  });

  test('③ 合并提交判 off-master ⇒ 照旧拒（声明的锚点锚不住图可达事实，证据不成立）', () => {
    const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    manager.checkpointMission(
      mission.id,
      formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-8', mergeCommit: 'not-merged-commit' })
    );
    setMissionMergeCommitProbe(probe({ 'not-merged-commit': 'off-master' }));
    try {
      expect(manager.completeMission(mission.id)).toBeNull();
      expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
      expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
    } finally {
      setMissionMergeCommitProbe(null);
    }
  });

  test('④ 合并提交判 unknown（复核探针判不了）⇒ 照旧拒（fail closed，不猜）', () => {
    const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-9', mergeCommit: 'unreachable-commit' }));
    setMissionMergeCommitProbe(probe({ 'unreachable-commit': 'unknown' }));
    try {
      expect(manager.completeMission(mission.id)).toBeNull();
      expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
      expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
    } finally {
      setMissionMergeCommitProbe(null);
    }
  });

  test('⑤ 复核探针缺席（没登记）⇒ 照旧拒（放行道整路缺席 = 既有行为逐字不变）', () => {
    const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-10', mergeCommit: 'merge-commit' }));
    // 不登记 setMissionMergeCommitProbe —— 缺省路径。
    expect(manager.completeMission(mission.id)).toBeNull();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
  });
});

describe('血统门 SPEC 放行道 · patch-id（@since task_1798540112980_117）', () => {
  test('① 探针判「内容补丁等价」⇒ 放行：done + 留痕点名任务与 commit', () => {
    setMissionPatchIdProbe((commit) => (commit === 'rebased-head' ? true : null));
    try {
      const { store, manager } = setup({ evidence: [{ ...OFF_MASTER, headCommit: 'rebased-head' }], probe: probe({}) });
      const mission = reviewMission(manager);
      expect(manager.completeMission(mission.id)?.phase).toBe('done');
      expect(missionOf(store, mission.id)?.phase).toBe('done');
      const audit = checkpoints(store, mission.id).find((note) => note.startsWith('交付血统放行留痕'));
      expect(audit).toBeDefined();
      expect(audit).toContain('rebased-head');
      expect(audit).toContain('patch-id');
    } finally {
      setMissionPatchIdProbe(null);
    }
  });

  test('② 探针判否（内容不等价）⇒ 照旧越线拒关', () => {
    setMissionPatchIdProbe(() => false);
    try {
      const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
      const mission = reviewMission(manager);
      expect(manager.completeMission(mission.id)).toBeNull();
      expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
    } finally {
      setMissionPatchIdProbe(null);
    }
  });

  test('③ 探针判不了（null）⇒ 照旧越线拒关（fail closed —— 查不了不开门）', () => {
    setMissionPatchIdProbe(() => null);
    try {
      const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
      const mission = reviewMission(manager);
      expect(manager.completeMission(mission.id)).toBeNull();
      expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
    } finally {
      setMissionPatchIdProbe(null);
    }
  });

  test('④ 探针缺席 ⇒ 照旧越线拒关（既有行为逐字不变）', () => {
    expect(getMissionPatchIdProbe()).toBeNull();
    const { store, manager, rejections } = setup({ evidence: [OFF_MASTER], probe: probe({}) });
    const mission = reviewMission(manager);
    expect(manager.completeMission(mission.id)).toBeNull();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((rejection) => rejection.code)).toEqual(['delivery-off-master']);
  });
});

describe('supersede 证据通道 · 纯函数钉子', () => {
  test('format/parse 往返：字段原样保真；非证据行 / 字段残缺 ⇒ parse 回 null', () => {
    const note = formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-x', mergeCommit: 'abc1234' });
    expect(note.startsWith(MISSION_SUPERSEDE_CHECKPOINT_PREFIX)).toBe(true);
    expect(parseSupersedeCheckpointNote(note)).toEqual({ supersededByMissionId: 'mission-x', mergeCommit: 'abc1234' });
    // 字段残缺（只有标记没有字段）⇒ null —— 写歪的证据行守门读不出来。
    expect(parseSupersedeCheckpointNote(MISSION_SUPERSEDE_CHECKPOINT_PREFIX)).toBeNull();
    expect(parseSupersedeCheckpointNote('与血统无关的普通记账行')).toBeNull();
  });

  test('collectSupersedeEvidence 按检查点所属编组（被取代旧单）归一；同键多条取最后', () => {
    const missions = [
      {
        id: 'mission-old',
        checkpoints: [
          { at: 1, note: '普通记账' },
          { at: 2, note: formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-a', mergeCommit: 'm-a' }) },
          { at: 3, note: formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-fix-b', mergeCommit: 'm-b' }) },
        ],
      },
      { id: 'mission-other', checkpoints: [{ at: 4, note: formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-c', mergeCommit: 'm-c' }) }] },
      { id: undefined, checkpoints: [{ at: 5, note: formatSupersedeCheckpointNote({ supersededByMissionId: 'mission-d', mergeCommit: 'm-d' }) }] },
    ];
    const table = collectSupersedeEvidence(missions);
    expect(table.get('mission-old')).toEqual({ supersededByMissionId: 'mission-fix-b', mergeCommit: 'm-b' });
    expect(table.get('mission-other')).toEqual({ supersededByMissionId: 'mission-c', mergeCommit: 'm-c' });
    // 没有所属编组的检查点没有归属键 ⇒ 不收集。
    expect(table.size).toBe(2);
    // 读口没登记（null）⇒ 空表（没有证据，fail closed）。
    expect(collectSupersedeEvidence(null).size).toBe(0);
  });

  test('decideSupersedeRelease：invalid 声明（合并提交不在血统）⇒ 不放行、verdict 原样', () => {
    const verdict = evaluateMissionDeliveryLineage([OFF_MASTER], probe({}));
    const evidence = new Map([['mission-old', { supersededByMissionId: 'mission-fix', mergeCommit: 'bad' }]]);
    const released = decideSupersedeRelease({
      verdict,
      missionId: 'mission-old',
      evidence,
      mergeCommitProbe: probe({ bad: 'off-master' }),
    });
    expect(released.releases).toEqual([]);
    expect(released.verdict.ok).toBe(false);
    expect(released.verdict.violations).toHaveLength(1);
    // 探针缺席同样不放行（放行道整路缺席）。
    const noProbe = decideSupersedeRelease({ verdict, missionId: 'mission-old', evidence, mergeCommitProbe: null });
    expect(noProbe.releases).toEqual([]);
    // 证据表里没有这条单 ⇒ 放行道不生效。
    const notOurMission = decideSupersedeRelease({
      verdict,
      missionId: 'mission-someone-else',
      evidence,
      mergeCommitProbe: probe({ bad: 'ancestor' }),
    });
    expect(notOurMission.releases).toEqual([]);
    expect(notOurMission.verdict.ok).toBe(false);
  });

  test('describe：supersede 记替代单与合并提交；patch-id 记内容等价', () => {
    const text = describeMissionLineageReleases([
      { kind: 'supersede', taskId: 'task-old', commit: 'old-head', supersededByMissionId: 'mission-fix-7', mergeCommit: 'merge-commit' },
      { kind: 'patch-id', taskId: 'task-new', commit: 'rebased-head' },
    ]);
    expect(text).toContain('task-old');
    expect(text).toContain('mission-fix-7');
    expect(text).toContain('merge-commit');
    expect(text).toContain('patch-id');
    expect(text).toContain('rebased-head');
  });
});
