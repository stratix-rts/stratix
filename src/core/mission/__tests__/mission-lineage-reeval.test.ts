/**
 * 文件职责：**血统重评**（@since mission_1797356576012_7 · R4）的判据表与逐分支单测 ——
 *   ① 判据表纯函数（./reevaluation.ts）：哪一道门挡、给哪个结局码、审计串怎么写；
 *   ② manager 接线（./manager.ts 的 reevaluateDeliveryLineage）：逐分支钉住；
 *   ③ 审计落痕：自动关单那次的检查点写明「任务 id ↔ commit」（哪笔合并关掉了哪条编组）。
 *
 * 背景（mission_1797332780639_117，2026-12-15 实证；R3 实现 @since mission_1797347877314_48）：
 *   交付任务 completed 那一刻编组任务落 awaiting_review 并记一条「交付不在 master 血统」的检查点；
 *   父会话随后合并 push 进 master —— 但没有任何时机自动重评 ⇒ 这条单永远停在待复核。
 *
 * R4 补的两处口径（相对 R3）：
 *   ① **结算门**：名下全部角色任务已结算才谈得上自动关单 —— `settle` 迁移不看名下任务
 *      （每有一个角色任务 completed 就落一次 awaiting_review）⇒ 相位已是 awaiting_review 时
 *      兄弟任务可能还在跑，自动关单会把在跑的活一起关掉；
 *   ② **审计落痕**：自动关单的检查点带「任务 id ↔ commit」—— 光一句「复核通过」查不出是哪笔变更。
 *
 * 输入：真 core store + 真 core mission manager（注入假血统守门当假探针）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 自动关单要真的过一遍相位机与两道门；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import {
  createMissionManager,
  decideLineageProbeOutcome,
  describeMergedLineageCommits,
  findBlockingCheckpointNote,
  findUnsettledMissionTasks,
  isLineageReevaluationThrottled,
  isMissionLineageCheckpointNote,
  type MissionCompletionGuard,
  type MissionLineageVerdict,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/** 一条角色任务（默认在跑）。 */
function roleTask(id: string, missionId: string | null, status: TaskStatus = 'running'): CharacterTask {
  return {
    id,
    characterId: 'ch-1',
    prompt: `交付 ${id}`,
    status,
    createdAt: 1_000,
    startedAt: null,
    endedAt: null,
    output: '',
    ...(missionId === null ? {} : { missionId }),
  };
}

/** 假血统守门的三态：已并回 / 未并回 / 判不了。 */
type VerdictMode = 'merged' | 'unmerged' | 'unknown';

function verdictOf(mode: VerdictMode): MissionLineageVerdict {
  if (mode === 'merged') {
    return { ok: true, violations: [], skipped: [], onMaster: [{ taskId: 'task-1', commit: 'abc1234' }] };
  }
  if (mode === 'unknown') {
    return {
      ok: true,
      violations: [],
      skipped: ['任务 task-1：commit abc1234 判不了（origin/master 缺失或 git 不可用，跳过）'],
      onMaster: [],
    };
  }
  return {
    ok: false,
    violations: [{ taskId: 'task-1', commit: 'abc1234', changedFiles: ['src/app.ts'] }],
    skipped: [],
    onMaster: [],
  };
}

interface SetupOptions {
  /** 需求门守门（注入即问；缺省 = 不设门）。 */
  readonly completionGuard?: MissionCompletionGuard;
  /** 守门缺省（不设血统守门）⇒ 重评走「本进程没有守门」那一支。 */
  readonly withoutGuard?: boolean;
  /** 重评冷却毫秒（缺省 0 = 不节流；生产默认 30s 见 manager.ts）。 */
  readonly cooldownMs?: number;
}

function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  // 探针口径可切换（模拟「父会话把交付合并 push 进 master」这一刻）。
  let mode: VerdictMode = 'unmerged';
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    ...(options.withoutGuard
      ? {}
      : { deliveryLineageGuard: () => verdictOf(mode) }),
    completionGuard: options.completionGuard,
    // 冷却默认关掉：单测要的是「这一拍就重评」的确定行为（生产默认 30s 冷却见 manager.ts）。
    lineageReevaluationCooldownMs: options.cooldownMs ?? 0,
  });
  return {
    store,
    manager,
    /** 模拟父会话合并 push：血统探针从「未并回」翻成「已并回」。 */
    mergeIntoMaster: () => {
      mode = 'merged';
    },
    setMode: (next: VerdictMode) => {
      mode = next;
    },
  };
}

/** 立一条编组任务并推到**待复核**（awaiting_review）—— 交付 completed 回报的落点。 */
function reviewMission(manager: MissionManager): MissionView {
  const mission = manager.createMission({ title: '血统重评验收单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

/** 编组任务上的检查点原文（append-only 记账行）。 */
function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

/** 往 store 里塞角色任务（挂到某条编组任务名下）。 */
function mountTasks(store: CoreStore, tasks: readonly CharacterTask[]): void {
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), ...tasks] }));
}

describe('血统重评判据表 · 纯函数（@since mission_1797356576012_7 · R4）', () => {
  test('结算门：名下全部角色任务已结算 ⇒ 没有未结算任务（空清单）', () => {
    const tasks = [
      roleTask('t1', 'm1', 'completed'),
      roleTask('t2', 'm1', 'failed'),
      roleTask('t3', 'm1', 'cancelled'),
    ];
    expect(findUnsettledMissionTasks(tasks, 'm1')).toEqual([]);
  });

  test('结算门：名下还有在跑 / 排队 / 待批准的任务 ⇒ 逐条点名（活儿没干完不许关单）', () => {
    const tasks = [
      roleTask('t1', 'm1', 'completed'),
      roleTask('t2', 'm1', 'running'),
      roleTask('t3', 'm1', 'queued'),
      roleTask('t4', 'm1', 'awaiting_approval'),
    ];
    expect(findUnsettledMissionTasks(tasks, 'm1')).toEqual(['t2', 't3', 't4']);
  });

  test('结算门：别条编组任务名下的任务不算（按 missionId 归属判）', () => {
    const tasks = [roleTask('t1', 'm1', 'completed'), roleTask('t2', 'm2', 'running')];
    expect(findUnsettledMissionTasks(tasks, 'm1')).toEqual([]);
    expect(findUnsettledMissionTasks(tasks, 'm2')).toEqual(['t2']);
  });

  test('结算门：名下零任务 / 未挂任务的任务 ⇒ 空清单（无未结算任务）', () => {
    expect(findUnsettledMissionTasks([], 'm1')).toEqual([]);
    expect(findUnsettledMissionTasks([roleTask('t1', null, 'running')], 'm1')).toEqual([]);
  });

  test('冷却：没重评过 ⇒ 不节流；冷却期内 ⇒ 节流；冷却期外 ⇒ 不节流；冷却为 0 ⇒ 不节流', () => {
    expect(isLineageReevaluationThrottled(1_000, undefined, 30_000)).toBe(false);
    expect(isLineageReevaluationThrottled(1_000, 990, 30_000)).toBe(true);
    expect(isLineageReevaluationThrottled(40_000, 1_000, 30_000)).toBe(false);
    expect(isLineageReevaluationThrottled(1_010, 1_000, 0)).toBe(false);
  });

  test('探针结论：没有守门 ⇒ no-lineage-guard，不关单（判不了就不判）', () => {
    const outcome = decideLineageProbeOutcome(null);
    expect(outcome.code).toBe('no-lineage-guard');
    expect(outcome.closable).toBe(false);
  });

  test('探针结论：仍有越线交付 ⇒ still-off-master，不关单', () => {
    const outcome = decideLineageProbeOutcome(verdictOf('unmerged'));
    expect(outcome.code).toBe('still-off-master');
    expect(outcome.closable).toBe(false);
    expect(outcome.detail).toContain('abc1234');
  });

  test('探针结论：探针判不了（skipped 非空）⇒ probe-unknown，不关单（不猜）', () => {
    const outcome = decideLineageProbeOutcome(verdictOf('unknown'));
    expect(outcome.code).toBe('probe-unknown');
    expect(outcome.closable).toBe(false);
  });

  test('探针结论：全过 ⇒ auto-closed，可关单，并带出「已并回」的交付清单（审计证据源）', () => {
    const outcome = decideLineageProbeOutcome(verdictOf('merged'));
    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closable).toBe(true);
    expect(outcome.mergedCommits).toEqual([{ taskId: 'task-1', commit: 'abc1234' }]);
  });

  test('审计串：空清单 ⇒ 空串；多条 ⇒ 逐条点名任务 id ↔ commit', () => {
    expect(describeMergedLineageCommits([])).toBe('');
    const text = describeMergedLineageCommits([
      { taskId: 'task-1', commit: 'abc1234' },
      { taskId: 'task-2', commit: 'def5678' },
    ]);
    expect(text).toContain('任务 task-1 的交付 commit abc1234');
    expect(text).toContain('任务 task-2 的交付 commit def5678');
  });

  test('血统检查点标记：三种写法都认，其它检查点不认', () => {
    expect(isMissionLineageCheckpointNote('交付血统检查：任务 t1 的交付 commit c1 不在 master 血统')).toBe(true);
    expect(isMissionLineageCheckpointNote('交付血统越线，关单被拒：任务 t1 的交付 commit c1 不在 master 血统')).toBe(true);
    expect(isMissionLineageCheckpointNote('血统重评自动关单（触发时机：读面）：交付血统复核通过')).toBe(true);
    expect(isMissionLineageCheckpointNote('[需求门·G0 待答] 「q1：怎么验收」')).toBe(false);
    expect(isMissionLineageCheckpointNote('角色任务 t1 失败：工作区写范围越界')).toBe(false);
  });

  test('未过检查点：需求门 / 角色任务失败 / 基础设施失败 / 零改动 / 人工评审 各挡一次，其余不挡', () => {
    expect(findBlockingCheckpointNote([{ at: 1, note: '[需求门·G0 待答] 「q1」' }])?.label).toBe('需求门未过');
    expect(findBlockingCheckpointNote([{ at: 1, note: '角色任务 t1 失败：写范围越界' }])?.label).toBe('角色任务失败未处理');
    expect(findBlockingCheckpointNote([{ at: 1, note: '基础设施相位失败：工作区不可用' }])?.label).toBe('基础设施相位失败未处理');
    expect(findBlockingCheckpointNote([{ at: 1, note: '零改动交付：没有可交付的改动' }])?.label).toBe('零改动交付未处理');
    expect(findBlockingCheckpointNote([{ at: 1, note: '自动重派已达上限，转人工评审' }])?.label).toBe('人工评审待办');
    expect(findBlockingCheckpointNote([{ at: 1, note: '交付血统检查：任务 t1 的交付 commit c1 不在 master 血统' }])).toBeNull();
  });
});

describe('血统重评的 manager 接线（逐分支钉住 · 含审计落痕）', () => {
  test('① 相位门：不在待复核相位 ⇒ 不重评（其它相位一个字都不碰）', () => {
    const { store, manager } = setup();
    const mission = manager.createMission({ title: '还没到待复核', unitIds: ['u1'] })!;

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('not-awaiting-review');
    expect(outcome.closed).toBe(false);
    expect(outcome.evaluated).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('pending');
  });

  test('② 血统检查点门：没有「交付不在 master 血统」的检查点 ⇒ 不自动关单（它等的不是血统）', () => {
    const { store, manager, mergeIntoMaster } = setup();
    // 交付当时就没被判越线 ⇒ 收尾那一刻不留血统检查点。
    mergeIntoMaster();
    const mission = reviewMission(manager);
    expect(checkpoints(store, mission.id)).toHaveLength(0);

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('no-lineage-checkpoint');
    expect(outcome.closed).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('③ 结算门（R4）：名下还有角色任务在跑 ⇒ 不自动关单（活儿没干完不许关单）', () => {
    const { store, manager, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    // 兄弟任务还在跑（settle 迁移不看名下任务 ⇒ 相位已经是 awaiting_review）。
    mountTasks(store, [roleTask('t-running', mission.id, 'running')]);
    mergeIntoMaster();

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('tasks-not-settled');
    expect(outcome.closed).toBe(false);
    expect(outcome.detail).toContain('t-running');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 没有自动关单的留痕。
    expect(checkpoints(store, mission.id).join('\n')).not.toContain('血统重评自动关单');
  });

  test('③ 结算门（R4）：名下角色任务全部已结算 ⇒ 放行（结算门不误挡）', () => {
    const { store, manager, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    mountTasks(store, [roleTask('t-done', mission.id, 'completed')]);
    mergeIntoMaster();

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('auto-closed');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
  });

  test('④ 其它未过检查点门：需求门未过 ⇒ 不自动关单（行为完全不变）', () => {
    const { store, manager, mergeIntoMaster } = setup({
      completionGuard: () => ({
        ok: false,
        code: 'requirement-gate-not-passed',
        detail: '需求澄清还有 2 个问题待答',
      }),
    });
    const mission = reviewMission(manager);
    mergeIntoMaster();

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('other-checkpoint-open');
    expect(outcome.closed).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑤ 冷却：冷却期内重评 ⇒ 节流（这一轮没碰 git）', () => {
    const { store, manager } = setup({ cooldownMs: 30_000 });
    const mission = reviewMission(manager);
    // 第一轮真跑了探针（交付仍未并回）⇒ 记上节流时刻。
    const first = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });
    expect(first.code).toBe('still-off-master');
    expect(first.evaluated).toBe(true);

    const second = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(second.code).toBe('throttled');
    expect(second.evaluated).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑥ 探针：交付仍未并回 master ⇒ still-off-master，维持待复核', () => {
    const { store, manager } = setup();
    const mission = reviewMission(manager);

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('still-off-master');
    expect(outcome.closed).toBe(false);
    expect(outcome.detail).toContain('abc1234');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑦ 探针：判不了（unknown）⇒ probe-unknown，维持待复核（不猜、不误关）', () => {
    const { store, manager, setMode } = setup();
    const mission = reviewMission(manager);
    setMode('unknown');

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('probe-unknown');
    expect(outcome.closed).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑧ 本进程没有血统守门 ⇒ no-lineage-guard，维持待复核（判不了就不判）', () => {
    const { store, manager } = setup({ withoutGuard: true });
    const mission = manager.createMission({ title: '没有守门', unitIds: ['u1'] })!;
    manager.decideMission(mission.id, 'accept');
    manager.settleMission(mission.id);
    // 手工补一条血统检查点（没有守门 ⇒ 收尾那一刻不会自动留痕）。
    manager.checkpointMission(
      mission.id,
      '交付血统检查：任务 task-1 的交付 commit abc1234 不在 master 血统（关单前须先合并进 master；纯报告交付豁免）'
    );

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '单测' });

    expect(outcome.code).toBe('no-lineage-guard');
    expect(outcome.closed).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑨ 全过 ⇒ auto-closed（awaiting_review → done）+ 审计留痕写明「任务 id ↔ commit」', () => {
    const { store, manager, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    mergeIntoMaster();

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '读面' });

    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closed).toBe(true);
    expect(outcome.evaluated).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 审计落痕：写明「血统重评自动关单 + 触发时机 + 任务 id ↔ commit」。
    const notes = checkpoints(store, mission.id).join('\n');
    expect(notes).toContain('血统重评自动关单');
    expect(notes).toContain('读面');
    expect(notes).toContain('任务 task-1 的交付 commit abc1234');
  });
});

describe('血统重评证据兜底门（@since task_1798213226396_23 · mission_1798087854415_7 误判修正）', () => {
  /**
   * mission_1798087854415_7 误判现场的守门结论形状：三态口径判「全过」
   *   （ok=true、无越线、无判不了），但**没有点名任何**「交付 commit 在 master 祖先链上」
   *   的证据（onMaster 空、无外部归宿）—— 台账空 / 证据串档 / 进程重启失忆都会落出这个形状。
   */
  function emptyEvidencePassVerdict(): MissionLineageVerdict {
    return { ok: true, violations: [], skipped: [], onMaster: [], onExternalHome: [] };
  }

  /** mission_7 误判现场的编组任务形态：待复核 + 有血统检查点 + 名下任务全部结算。 */
  function setupMission7Shape(store: import('../../store').CoreStore): {
    readonly manager: MissionManager;
    readonly missionId: string;
  } {
    const seq = { mission: 0, notice: 0 };
    const manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
      deliveryLineageGuard: () => emptyEvidencePassVerdict(),
      // 冷却默认关掉：单测要的是「这一拍就重评」的确定行为（生产默认 30s 冷却见 manager.ts）。
      lineageReevaluationCooldownMs: 0,
    });
    const mission = manager.createMission({ title: 'mission_7 形态：假「已并回」', unitIds: ['u1'] })!;
    manager.decideMission(mission.id, 'accept');
    manager.settleMission(mission.id);
    // 手工补 mission_7 现场的血统检查点（守门判「全过」⇒ settle 不会自动留越线痕）。
    manager.checkpointMission(
      mission.id,
      '交付血统检查：任务 task-1 的交付 commit 61c904d0 不在 master 血统（关单前须先合并进 master；纯报告交付豁免）'
    );
    // 名下任务全部已结算（过结算门，直抵⑤探针门）。
    mountTasks(store, [roleTask('t-done', mission.id, 'completed')]);
    return { manager, missionId: mission.id };
  }

  test('纯函数：三态判「全过」但零并回证据（onMaster 空、无外部归宿）⇒ no-auditable-merge-evidence，不关单', () => {
    const outcome = decideLineageProbeOutcome(emptyEvidencePassVerdict());

    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closable).toBe(false);
    expect(outcome.mergedCommits).toEqual([]);
    expect(outcome.detail).toContain('已并回');
  });

  test('纯函数：外部归宿放行（无 onMaster 但有外部落点）⇒ 仍 auto-closed（跨仓收割型合法放行道不受影响）', () => {
    const outcome = decideLineageProbeOutcome({
      ok: true,
      violations: [],
      skipped: [],
      onMaster: [],
      onExternalHome: [
        { taskId: 'task-1', externalRepo: 'stratix-sprites', externalCommit: 'ext1234', via: 'discard+checkpoint' },
      ],
    });

    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closable).toBe(true);
    expect(outcome.externalHomes).toHaveLength(1);
  });

  test('manager 接线（mission_7 编组形态）：守门放行却零并回证据 ⇒ no-auditable-merge-evidence，维持待复核（红→绿回归）', () => {
    const { store, manager } = setup();
    // setupMission7Shape 换上了 mission_7 误判现场的守门形状（零证据「全过」）。
    void manager;
    const target = setupMission7Shape(store);

    const outcome = target.manager.reevaluateDeliveryLineage(target.missionId, { trigger: '读面' });

    // 红灯行为（修复前）：auto-closed，相位被推到 done —— 而交付 61c904d0 实际不在 master 血统。
    // 绿灯断言：无可审计的并回证据 ⇒ 不许判「已并回」，维持待复核。
    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closed).toBe(false);
    expect(outcome.evaluated).toBe(true);
    expect(missionOf(store, target.missionId)?.phase).toBe('awaiting_review');
    // 审计里不得出现「血统重评自动关单」的通过留痕（零证据的通过不许再进履历）。
    expect(checkpoints(store, target.missionId).join('\n')).not.toContain('血统重评自动关单');
  });

  test('manager 接线：真有「任务 id ↔ commit」并回证据 ⇒ 照旧 auto-closed（证据门不误杀真并回）', () => {
    const store = createStore({ units: UNITS });
    const seq = { mission: 0, notice: 0 };
    const manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
      deliveryLineageGuard: () => ({
        ok: true,
        violations: [],
        skipped: [],
        onMaster: [{ taskId: 't-done', commit: '61c904d0' }],
      }),
      lineageReevaluationCooldownMs: 0,
    });
    const mission = manager.createMission({ title: '真并回形态', unitIds: ['u1'] })!;
    manager.decideMission(mission.id, 'accept');
    manager.settleMission(mission.id);
    manager.checkpointMission(
      mission.id,
      '交付血统检查：任务 t-done 的交付 commit 61c904d0 不在 master 血统（关单前须先合并进 master；纯报告交付豁免）'
    );
    mountTasks(store, [roleTask('t-done', mission.id, 'completed')]);

    const outcome = manager.reevaluateDeliveryLineage(mission.id, { trigger: '读面' });

    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closed).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 留痕必须点名「任务 id ↔ commit」（无可审计证据的通过留痕不许再出现）。
    expect(checkpoints(store, mission.id).join('\n')).toContain('任务 t-done 的交付 commit 61c904d0');
  });
});
