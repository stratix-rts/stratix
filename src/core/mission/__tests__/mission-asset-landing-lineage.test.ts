/**
 * 单测：**素材落点双落点判定**（@since mission_1798260743354_41）。
 *
 * 事故（真机 mission_1798259005997_33 / hunyuan R3）：素材类交付按**资源落点纪律**不进主仓
 *   （判例 7f1804e5：sprites 树不得进主仓），实物落在素材仓 stratix-sprites ⇒ 交付 commit
 *   天然不在主仓 master 血统上 ⇒ 血统闸恒判越线 ⇒ 关单被拒 ⇒ 父会话被迫
 *   'git merge -s ours' 空吸收血统（4ec8068a）才关单 —— **绕过式 workaround**。
 *
 * 本文件钉的钉子：
 *   ① **放行路**：合同登记了素材落点的交付（战报入主仓血统 + 素材入登记仓）⇒ 关单放行，
 *      且**检查点留痕双落点判定**（素材侧落点 + 主仓侧事实都可查）；
 *   ② **不放行路**：未登记素材落点的代码交付 commit 不在 master 血统 ⇒ 照旧拒收
 *      （拒绝码 / 错误文案 / 相位逐字不变 —— 纯代码交付一点不放宽）；
 *   ③ 素材范围**之外**的主仓代码改动仍照旧拒收（登记只放行素材那半）；
 *   ④ 血统重评路同口径：素材侧按登记放行 + 主仓侧并回 ⇒ 受控自动关单（留痕含双落点）；
 *   ⑤ 合同归一：登记缺锚点 / 提交号不合法 / 路径不合法 ⇒ 当场拒收（不静默当成未登记）；
 *   ⑥ 判据纯函数：未登记 ⇒ 结论逐字不变；登记不完整 ⇒ 不给出口（fail closed）。
 *
 * 夹具照 mission-external-home.test.ts 的 setup()：守门是真的那道（lineage 判据 + 注入的假探针），
 *   素材落点登记来自**任务记录上的合同**（派单面写进 workspace.delivery 的那一份事实）。
 */

import { normalizeTaskDeliveryContract } from '@stratix-rts/task-engine';

import type { CoreCommandRejection } from '../../command-rejection';
import {
  createMissionManager,
  decideAssetLandingRelease,
  evaluateMissionDeliveryLineage,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, TaskDeliveryContract, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 素材类交付（实物在素材仓 ⇒ 交付分支不并回本仓 master ⇒ 越线）。 */
const ASSET_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-asset',
  headCommit: 'asset-off-master-commit',
  changedFiles: ['sprites/hunyuan/v2/closeup/frame-arms.png'],
};

/** 纯代码交付（未登记素材落点 ⇒ 越线且照旧拒收）。 */
const CODE_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-code',
  headCommit: 'code-off-master-commit',
  changedFiles: ['src/app/thing.ts'],
};

/** 战报交付（已并回 master 血统 ⇒ 主仓侧的那一半）。 */
const REPORT_DELIVERY: MissionDeliveryEvidence = {
  taskId: 'task-report',
  headCommit: 'report-merged-commit',
  changedFiles: ['reports/weak-model/task.md'],
};

/** 素材落点登记（合同面那份事实：素材仓 + 归属提交 + 素材路径范围）。 */
const ASSET_LANDING = {
  repo: 'stratix-sprites',
  commit: '363065a',
  paths: ['sprites'],
} as const;

function contractWithLanding(
  landing: TaskDeliveryContract['assetLanding'] | undefined
): TaskDeliveryContract {
  return {
    allowedPaths: ['src', 'sprites', 'reports'],
    forbiddenPaths: [],
    verificationCommands: ['true'],
    ...(landing !== undefined ? { assetLanding: landing } : {}),
  };
}

/** 假探针（可翻转：父会话合并之后父会话把正结论翻过来）。 */
function probe(table: Record<string, MissionLineageProbeResult>): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

function setup(options: {
  readonly evidence: readonly MissionDeliveryEvidence[];
  readonly probeTable: Record<string, MissionLineageProbeResult>;
  readonly tasks: readonly CharacterTask[];
}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const rejections: CoreCommandRejection[] = [];
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: (mission: MissionView) =>
      evaluateMissionDeliveryLineage(options.evidence, probe(options.probeTable)),
    onRejection: (rejection) => rejections.push(rejection),
  });
  return { store, manager, rejections };
}

/** 名下已结算的角色任务（带合同 —— 素材落点登记就住在 workspace.delivery 上）。 */
function roleTask(
  missionId: string,
  id: string,
  landing: TaskDeliveryContract['assetLanding'] | undefined
): CharacterTask {
  return {
    id,
    characterId: 'char-1',
    prompt: '素材类交付',
    status: 'completed',
    createdAt: 1,
    startedAt: 1,
    endedAt: 2,
    output: '交付完成',
    missionId,
    workspace: { delivery: contractWithLanding(landing) },
  };
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((item) => item.id === missionId);
}

function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

/** 派单 → 确认 → 收尾（进待复核），并把名下任务挂进世界态（任务要带合同）。 */
function reviewMission(
  manager: MissionManager,
  store: CoreStore,
  buildTasks: (missionId: string) => readonly CharacterTask[]
): MissionView {
  const mission = manager.createMission({ title: '素材交付关单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  store.setState((state) => ({ ...state, tasks: [...buildTasks(mission.id)] }));
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

describe('素材落点双落点判定 · 血统闸（@since mission_1798260743354_41）', () => {
  test('① 放行路：合同登记素材落点的交付（战报入主仓血统 + 素材入登记仓）⇒ 关单放行 + 双落点留痕', () => {
    const { store, manager, rejections } = setup({
      evidence: [ASSET_DELIVERY, REPORT_DELIVERY],
      probeTable: { 'report-merged-commit': 'ancestor' },
      tasks: [],
    });
    const mission = reviewMission(manager, store, (id) => [roleTask(id, 'task-asset', ASSET_LANDING)]);
    const closed = manager.completeMission(mission.id);

    expect(closed?.phase).toBe('done');
    expect(rejections).toEqual([]);
    const notes = checkpoints(store, mission.id);
    // 双落点判定要留痕：素材侧落点（外部仓 + 提交）与主仓侧事实都能查到。
    expect(notes.some((note) => note.includes('交付双落点留痕'))).toBe(true);
    expect(notes.some((note) => note.includes('stratix-sprites') && note.includes('363065a'))).toBe(true);
  });

  test('② 不放行路：未登记素材落点的代码交付不在 master 血统 ⇒ 照旧拒收（文案与拒绝码不变）', () => {
    const { store, manager, rejections } = setup({
      evidence: [CODE_DELIVERY],
      probeTable: {},
      tasks: [],
    });
    const mission = reviewMission(manager, store, (id) => [roleTask(id, 'task-code', undefined)]);

    const closed = manager.completeMission(mission.id);

    expect(closed).toBeNull();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(rejections.map((item) => item.code)).toContain('delivery-off-master');
    expect(checkpoints(store, mission.id).some((note) => note.includes('不在 master 血统'))).toBe(true);
  });

  test('③ 素材范围之外的主仓代码改动仍照旧拒收（登记只放行素材那半）', () => {
    const { store, manager, rejections } = setup({
      evidence: [
        {
          taskId: 'task-asset',
          headCommit: 'mixed-off-master-commit',
          changedFiles: ['sprites/hunyuan/v2/sheet.png', 'src/app/thing.ts'],
        },
      ],
      probeTable: {},
      tasks: [],
    });
    const mission = reviewMission(manager, store, (id) => [roleTask(id, 'task-asset', ASSET_LANDING)]);

    const closed = manager.completeMission(mission.id);

    expect(closed).toBeNull();
    expect(rejections.map((item) => item.code)).toContain('delivery-off-master');
  });

  test('④ 血统重评路同口径：素材侧按登记放行 + 主仓侧并回 ⇒ 受控自动关单（留痕含双落点）', () => {
    const probeTable: Record<string, MissionLineageProbeResult> = {};
    const { store, manager } = setup({
      evidence: [ASSET_DELIVERY, CODE_DELIVERY],
      probeTable,
      tasks: [],
    });
    const mission = reviewMission(manager, store, (id) => [
      roleTask(id, 'task-asset', ASSET_LANDING),
      roleTask(id, 'task-code', undefined),
    ]);
    // 收尾那刻代码交付还在 master 血统之外 ⇒ 留一条血统检查点（自动关单路径的入口条件）。
    expect(checkpoints(store, mission.id).some((note) => note.includes('交付血统检查'))).toBe(true);
    // 父会话合并了代码交付 ⇒ 探针翻成 ancestor（正结论）。
    probeTable['code-off-master-commit'] = 'ancestor';

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closed).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(checkpoints(store, mission.id).some((note) => note.includes('双落点'))).toBe(true);
  });

  test('⑤ 合同归一：登记缺锚点 / 提交号不合法 / 路径不合法 ⇒ 当场拒收（不静默当成未登记）', () => {
    expect(() =>
      normalizeTaskDeliveryContract(
        contractWithLanding({ repo: 'stratix-sprites' } as never)
      )
    ).toThrow(/落点锚点/);
    expect(() =>
      normalizeTaskDeliveryContract(
        contractWithLanding({ repo: 'stratix-sprites', commit: 'zzz' } as never)
      )
    ).toThrow(/十六进制/);
    expect(() =>
      normalizeTaskDeliveryContract(
        contractWithLanding({ repo: 'stratix-sprites', commit: '363065a', paths: ['/abs'] } as never)
      )
    ).toThrow(/repo-relative/);
    // 合法登记：归一后仍在（登记值不得被白名单归一剥掉）。
    expect(
      normalizeTaskDeliveryContract(contractWithLanding(ASSET_LANDING)).assetLanding
    ).toEqual(ASSET_LANDING);
    // 未登记：不物化该键（既有全形状断言不因新键而红）。
    expect(
      'assetLanding' in normalizeTaskDeliveryContract(contractWithLanding(undefined))
    ).toBe(false);
  });

  test('⑥ 判据纯函数：未登记 ⇒ 结论逐字不变；登记不完整 ⇒ 不给出口（fail closed）', () => {
    const verdict = {
      ok: false,
      violations: [{ taskId: 'task-asset', commit: 'abc1234', changedFiles: ['sprites/a.png'] }],
      skipped: [],
      onMaster: [],
      onExternalHome: [],
    };

    const noDeclaration = decideAssetLandingRelease({ verdict, declarations: [] });
    expect(noDeclaration.verdict).toBe(verdict);
    expect(noDeclaration.landings).toEqual([]);

    const unusable = decideAssetLandingRelease({
      verdict,
      declarations: [{ taskId: 'task-asset', repo: 'stratix-sprites' }],
    });
    expect(unusable.verdict).toBe(verdict);
    expect(unusable.landings).toEqual([]);

    const released = decideAssetLandingRelease({
      verdict,
      declarations: [{ taskId: 'task-asset', repo: 'stratix-sprites', commit: '363065a' }],
    });
    expect(released.verdict.ok).toBe(true);
    expect(released.verdict.violations).toEqual([]);
    expect(released.landings).toHaveLength(1);
    expect(released.landings[0]?.repo).toBe('stratix-sprites');
  });
});
