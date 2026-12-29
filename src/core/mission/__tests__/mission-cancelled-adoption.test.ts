/**
 * 文件职责：**收编转正**（@since task_1798573317412_3 · mission_1798494485314_30 实证）的判据表与接线单测 ——
 *   ① 纯函数：`parseMissionCancelAuditNote` / `findLatestMissionCancelAudit`（取消审计链读侧）、
 *      `decideAdoptionEvidence`（第五证据桶：reviewOverride 回执 + 合并提交图可达）、
 *      `describeAdoptionEvidence`（审计串）；
 *   ② manager 接线（reevaluateCancelledAdoption）：task-failed 连坐的墓碑 + 触发任务被收编且合并提交
 *      图可达 ⇒ cancelled → pending → done（adopted-reinstated）+ 检查点留痕「任务 id ↔ 合并提交 ↔ 复核人」，
 *      取消审计链原样保留；
 *   ③ fail closed：无收编证据的 cancelled 照旧不动（回归）；reviewOverride 在案但提交不可达 ⇒ 不构成证据；
 *      人工放弃 / 结算未清 / 其它未过检查点 / 守门越线 / 冷却 ⇒ 相位原样不动；
 *   ④ 收割收尾被拒（父聚合门）⇒ 不留半截 pending：留痕 + 回落 cancelled 墓碑。
 *
 * 输入：真 core store + 真 core mission manager（注入假守门 + 假回执读口 + 假复核探针）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 core —— 转正要真的过一遍相位机（revive → harvest-complete 两条既有边）。
 */

import {
  createMissionManager,
  decideAdoptionEvidence,
  describeAdoptionEvidence,
  findLatestMissionCancelAudit,
  parseMissionCancelAuditNote,
  setMissionDeliveryMergeReceiptReader,
  setMissionMergeCommitProbe,
  type MissionDeliveryMergeReceipt,
  type MissionDeliveryMergeReceiptReader,
  type MissionLineageProbe,
  type MissionLineageVerdict,
  type MissionReviewOverrideReceipt,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

const TRIGGER = 'task_1798495653766_22';
const MERGE = '13c61a9f1cad508908a57311cd32b653cb0c57cd';

/** 真机台账行（delivery-merges-audit.jsonl 第 182 行）的 reviewOverride 附加键原文形状。 */
const OVERRIDE: MissionReviewOverrideReceipt = {
  source: 'review_override',
  reviewer: '寻迹（父会话自动驾驶）',
  sampledScope: 'git ls-tree b3d9ce00 全树核验 q1-q5.json 五件齐（ls 计数 5>=5）',
  reason: '验收命令在交付树上复跑达标（n=5）；环境性假红，非交付缺陷',
  overrideFailureCode: 'verification_failed',
};

function receipt(
  taskId: string,
  mergeCommit: string,
  reviewOverride?: MissionReviewOverrideReceipt
): MissionDeliveryMergeReceipt {
  return { taskId, mergeCommit, outcome: 'merged', at: 1_798_573_142_399, ...(reviewOverride ? { reviewOverride } : {}) };
}

function emptyEvidenceVerdict(): MissionLineageVerdict {
  return { ok: true, violations: [], skipped: [], onMaster: [], onExternalHome: [] };
}

function probeOf(table: Record<string, ReturnType<MissionLineageProbe>>): MissionLineageProbe {
  return (commit) => table[commit] ?? 'off-master';
}

/** 真机取消审计链原文（mission_1798494485314_30 唯一一条检查点；写侧 = task-engine missionCancelAuditNote）。 */
function cancelNote(source: string, taskId = TRIGGER): string {
  return `取消（cancelled）：来源=${source}；原因=挂载任务 ${taskId} failed 连坐中止（系统自动裁决，默认标注，` +
    `分类码=verification_failed；回报未携带人类可读原因）；任务=${taskId}；操作者=driver`;
}

afterEach(() => {
  setMissionMergeCommitProbe(null);
  setMissionDeliveryMergeReceiptReader(null);
});

function roleTask(id: string, missionId: string, status: TaskStatus): CharacterTask {
  return {
    id,
    characterId: 'ch-1',
    prompt: `交付 ${id}`,
    status,
    createdAt: 1_000,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId,
  };
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

interface SetupOptions {
  readonly reader?: MissionDeliveryMergeReceiptReader;
  readonly guard?: () => MissionLineageVerdict;
  readonly cooldownMs?: number;
  /** 取消来源（缺省 task-failed 连坐）。 */
  readonly cancelSource?: string;
  readonly cancelTaskId?: string;
}

/** 真机形状的夹具：running → 取消审计链 → cancelled（名下任务已离场：store.tasks 为空）。 */
function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: options.guard ?? emptyEvidenceVerdict,
    ...(options.reader ? { deliveryMergeReceiptReader: options.reader } : {}),
    lineageReevaluationCooldownMs: options.cooldownMs ?? 0,
  });
  const mission = manager.createMission({ title: 'S6 qwen 车道选工具实测', unitIds: ['u1'] })!;
  manager.decideMission(mission.id, 'accept');
  manager.checkpointMission(
    mission.id,
    cancelNote(options.cancelSource ?? 'task-failed', options.cancelTaskId ?? TRIGGER)
  );
  manager.cancelMission(mission.id);
  return { store, manager, missionId: mission.id };
}

describe('收编转正 · 取消审计链读侧（parseMissionCancelAuditNote / findLatestMissionCancelAudit · 纯函数）', () => {
  test('按写侧格式解析来源与触发任务；原因段里的「；」与「任务=」不干扰（任务段锚句尾）', () => {
    const parsed = parseMissionCancelAuditNote(cancelNote('task-failed'));
    expect(parsed).toEqual({ source: 'task-failed', taskId: TRIGGER });
    const tricky = parseMissionCancelAuditNote(
      '取消（cancelled）：来源=task-failed；原因=挂载任务 a failed（注：；任务=decoy；仍在这一段）；任务=t-real；操作者=driver'
    );
    expect(tricky).toEqual({ source: 'task-failed', taskId: 't-real' });
  });

  test('任务写 `-` ⇒ null；不是取消审计正文 ⇒ null；取末条（取消 → 复活 → 再取消，作数的是末次）', () => {
    expect(parseMissionCancelAuditNote(cancelNote('task-failed', '-'))).toEqual({ source: 'task-failed', taskId: null });
    expect(parseMissionCancelAuditNote('交付血统检查：任务 x 的交付 commit abc 不在 master 血统')).toBeNull();
    const latest = findLatestMissionCancelAudit([
      { note: cancelNote('mission-cancel') },
      { note: '已撤回确认（running → pending，可再次确认）' },
      { note: cancelNote('task-failed', 't-second') },
    ]);
    expect(latest).toEqual({ source: 'task-failed', taskId: 't-second' });
    expect(findLatestMissionCancelAudit([{ note: '别的检查点' }])).toBeNull();
  });
});

describe('收编转正 · 收编证据判据表（decideAdoptionEvidence · 纯函数）', () => {
  test('没点名触发任务 / 读不到账 / 没有带 reviewOverride 的回执 ⇒ 不构成证据（fail closed，detail 说清哪一态）', () => {
    expect(decideAdoptionEvidence({ receipts: [receipt(TRIGGER, MERGE, OVERRIDE)], triggerTaskId: null }).triggerCovered).toBe(false);
    expect(decideAdoptionEvidence({ receipts: null, triggerTaskId: TRIGGER, probe: null }).detail).toContain('读不到账');
    const plain = decideAdoptionEvidence({ receipts: [receipt(TRIGGER, MERGE)], triggerTaskId: TRIGGER, probe: probeOf({ [MERGE]: 'ancestor' }) });
    expect(plain).toMatchObject({ evidence: [], triggerCovered: false });
    expect(plain.detail).toContain('没有这条编组名下任何带 reviewOverride');
  });

  test('③ reviewOverride 在案但合并提交不可达 / 探针缺席 ⇒ 不构成证据（账 + 图可达双证，缺一不算）', () => {
    const off = decideAdoptionEvidence({ receipts: [receipt(TRIGGER, MERGE, OVERRIDE)], triggerTaskId: TRIGGER, probe: probeOf({}) });
    expect(off).toMatchObject({ evidence: [], triggerCovered: false });
    expect(off.detail).toContain(MERGE);
    expect(off.detail).toContain('不在基线血统上');
    const noProbe = decideAdoptionEvidence({ receipts: [receipt(TRIGGER, MERGE, OVERRIDE)], triggerTaskId: TRIGGER, probe: null });
    expect(noProbe.triggerCovered).toBe(false);
    expect(noProbe.detail).toContain('没有合并提交复核探针');
  });

  test('① 图可达且覆盖触发任务 ⇒ 证据成立（带复核留痕）；docs 线并回带 lineageRef；普通回执不进收编桶', () => {
    const ok = decideAdoptionEvidence({
      receipts: [receipt('t-other', 'aaaa1111'), receipt(TRIGGER, MERGE, OVERRIDE), receipt('t-docs', 'dddd4444', OVERRIDE)],
      triggerTaskId: TRIGGER,
      probe: probeOf({ [MERGE]: 'ancestor', dddd4444: 'ancestor-docs-line' }),
    });
    expect(ok.triggerCovered).toBe(true);
    expect(ok.evidence.map((item) => item.taskId)).toEqual([TRIGGER, 't-docs']);
    expect(ok.evidence[0]).toMatchObject({ mergeCommit: MERGE, reviewOverride: OVERRIDE });
    expect(ok.evidence[1].lineageRef).toBe('origin/docs/product-atlas');
    expect(ok.detail).toContain(TRIGGER);
  });

  test('证据没覆盖触发任务（名下别的任务被收编）⇒ triggerCovered=false —— 解释不了这座墓碑', () => {
    const miss = decideAdoptionEvidence({
      receipts: [receipt('t-other', 'aaaa1111', OVERRIDE)],
      triggerTaskId: TRIGGER,
      probe: probeOf({ aaaa1111: 'ancestor' }),
    });
    expect(miss.triggerCovered).toBe(false);
    expect(miss.evidence).toHaveLength(1);
    expect(miss.detail).toContain('没有覆盖触发连坐的任务');
  });

  test('审计串：空清单 ⇒ 空串；逐条点名「任务 id ↔ 合并提交 ↔ 复核人 ↔ 理由 ↔ 强开的失败码」', () => {
    expect(describeAdoptionEvidence([])).toBe('');
    const line = describeAdoptionEvidence(decideAdoptionEvidence({
      receipts: [receipt(TRIGGER, MERGE, OVERRIDE)],
      triggerTaskId: TRIGGER,
      probe: probeOf({ [MERGE]: 'ancestor' }),
    }).evidence);
    expect(line).toContain(`任务 ${TRIGGER} 经 review_override 收编并回（合并提交 ${MERGE}`);
    expect(line).toContain('复核人=寻迹（父会话自动驾驶）');
    expect(line).toContain('环境性假红，非交付缺陷');
    expect(line).toContain('强开的失败码=verification_failed');
  });
});

describe('收编转正 · manager 接线（真机形状：task-failed 连坐墓碑 + 任务离场 + 守门空结论）', () => {
  test('① override 收编证据 ⇒ cancelled → done（adopted-reinstated）+ 检查点留痕证据与 merge commit；取消审计链原样保留', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { store, missionId } = setup({ reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)] });
    const result = createMissionManager({
      store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      lineageReevaluationCooldownMs: 0,
    }).reevaluateCancelledAdoption(missionId, { trigger: 'jest' });
    expect(result).toMatchObject({ missionId, code: 'adopted-reinstated', closed: true, evaluated: true, trigger: 'jest' });
    expect(missionOf(store, missionId)?.phase).toBe('done');
    const notes = checkpoints(store, missionId);
    // 先留痕后迁移：取消审计链（第一条）原样在，收编留痕是**追加**的一条。
    expect(notes[0]).toBe(cancelNote('task-failed'));
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain('收编转正（触发时机：jest）');
    expect(notes[1]).toContain(`任务 ${TRIGGER} 经 review_override 收编并回（合并提交 ${MERGE}`);
    expect(notes[1]).toContain('cancelled → pending');
    expect(notes[1]).toContain('pending → done');
    // done 仍不可逆：再跑一次 ⇒ not-cancelled（终态一个字不改）。
    expect(missionOf(store, missionId)?.phase).toBe('done');
  });

  test('② 无收编证据的 cancelled 照旧不动（回归）：读口回空 / 读不到账 / 没有 reviewOverride ⇒ 相位与检查点逐字不变', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    for (const reader of [(): readonly MissionDeliveryMergeReceipt[] => [], () => [receipt(TRIGGER, MERGE)]]) {
      const { store, missionId } = setup({ reader });
      const before = checkpoints(store, missionId);
      const manager = createMissionManager({
        store,
        deliveryLineageGuard: emptyEvidenceVerdict,
        deliveryMergeReceiptReader: reader,
        lineageReevaluationCooldownMs: 0,
      });
      expect(manager.reevaluateCancelledAdoption(missionId)).toMatchObject({ code: 'no-adoption-evidence', closed: false });
      expect(missionOf(store, missionId)?.phase).toBe('cancelled');
      expect(checkpoints(store, missionId)).toEqual(before);
    }
    // 读不到账（读口缺席）：登记处也没登记 ⇒ null。
    const { store, missionId } = setup();
    const before = checkpoints(store, missionId);
    const bare = createMissionManager({ store, deliveryLineageGuard: emptyEvidenceVerdict, lineageReevaluationCooldownMs: 0 });
    expect(bare.reevaluateCancelledAdoption(missionId)).toMatchObject({ code: 'no-adoption-evidence', closed: false });
    expect(missionOf(store, missionId)?.phase).toBe('cancelled');
    expect(checkpoints(store, missionId)).toEqual(before);
  });

  test('③ 台账行带 reviewOverride 但合并提交不可达 ⇒ 不构成证据（fail closed）：相位 cancelled，零新检查点', () => {
    setMissionMergeCommitProbe(probeOf({}));
    const { store, missionId } = setup({ reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)] });
    const before = checkpoints(store, missionId);
    const manager = createMissionManager({
      store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      lineageReevaluationCooldownMs: 0,
    });
    const result = manager.reevaluateCancelledAdoption(missionId);
    expect(result).toMatchObject({ code: 'no-adoption-evidence', closed: false, evaluated: true });
    expect(result.detail).toContain('不在基线血统上');
    expect(missionOf(store, missionId)?.phase).toBe('cancelled');
    expect(checkpoints(store, missionId)).toEqual(before);
  });

  test('④ 只翻 task-failed 连坐的墓碑：人工放弃（mission-cancel）⇒ not-task-failed-cancel，证据在案也不动', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { store, missionId } = setup({
      reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      cancelSource: 'mission-cancel',
    });
    const manager = createMissionManager({
      store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      lineageReevaluationCooldownMs: 0,
    });
    expect(manager.reevaluateCancelledAdoption(missionId)).toMatchObject({ code: 'not-task-failed-cancel', closed: false, evaluated: false });
    expect(missionOf(store, missionId)?.phase).toBe('cancelled');
  });

  test('⑤ 不绕别的门：名下还有活儿在跑 ⇒ tasks-not-settled；需求门检查点 ⇒ other-checkpoint-open', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const reader = (): readonly MissionDeliveryMergeReceipt[] => [receipt(TRIGGER, MERGE, OVERRIDE)];
    const running = setup({ reader });
    running.store.setState((state) => ({ ...state, tasks: [roleTask('t-sibling', running.missionId, 'running')] }));
    const runningManager = createMissionManager({
      store: running.store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: reader,
      lineageReevaluationCooldownMs: 0,
    });
    expect(runningManager.reevaluateCancelledAdoption(running.missionId)).toMatchObject({ code: 'tasks-not-settled', closed: false });
    expect(missionOf(running.store, running.missionId)?.phase).toBe('cancelled');

    const gated = setup({ reader });
    // 墓碑是终态 ⇒ 检查点写不进去：需求门检查点手工补进 store（真机是取消前写的）。
    gated.store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) => mission.id === gated.missionId
        ? { ...mission, checkpoints: [...(mission.checkpoints ?? []), { at: 1, note: '[需求门] 需求澄清未裁定' }] }
        : mission),
    }));
    const gatedManager = createMissionManager({
      store: gated.store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: reader,
      lineageReevaluationCooldownMs: 0,
    });
    expect(gatedManager.reevaluateCancelledAdoption(gated.missionId)).toMatchObject({ code: 'other-checkpoint-open', closed: false });
    expect(missionOf(gated.store, gated.missionId)?.phase).toBe('cancelled');
  });

  test('⑤ 变体：被收编任务**自身**的失败检查点是唯一豁免（那正是收编要收掉的疑点）⇒ 照样转正', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { store, missionId } = setup({ reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)] });
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) => mission.id === missionId
        ? { ...mission, checkpoints: [{ at: 1, note: `角色任务 ${TRIGGER} 失败：verification_failed（G2 假红）` }, ...(mission.checkpoints ?? [])] }
        : mission),
    }));
    const manager = createMissionManager({
      store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      lineageReevaluationCooldownMs: 0,
    });
    expect(manager.reevaluateCancelledAdoption(missionId)).toMatchObject({ code: 'adopted-reinstated', closed: true });
    expect(missionOf(store, missionId)?.phase).toBe('done');
  });

  test('⑥ 不放宽血统门：守门点名越线 ⇒ still-off-master；守门缺席 ⇒ no-lineage-guard；相位不动', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const reader = (): readonly MissionDeliveryMergeReceipt[] => [receipt(TRIGGER, MERGE, OVERRIDE)];
    const violating = setup({
      reader,
      guard: () => ({
        ok: false,
        violations: [{ taskId: 't-sibling', commit: '0f0f0f0f', changedFiles: ['src/app.ts'] }],
        skipped: [],
        onMaster: [],
        onExternalHome: [],
      }),
    });
    const violatingManager = createMissionManager({
      store: violating.store,
      deliveryLineageGuard: () => ({
        ok: false,
        violations: [{ taskId: 't-sibling', commit: '0f0f0f0f', changedFiles: ['src/app.ts'] }],
        skipped: [],
        onMaster: [],
        onExternalHome: [],
      }),
      deliveryMergeReceiptReader: reader,
      lineageReevaluationCooldownMs: 0,
    });
    expect(violatingManager.reevaluateCancelledAdoption(violating.missionId)).toMatchObject({ code: 'still-off-master', closed: false });
    expect(missionOf(violating.store, violating.missionId)?.phase).toBe('cancelled');

    const noGuard = setup({ reader });
    const noGuardManager = createMissionManager({ store: noGuard.store, deliveryMergeReceiptReader: reader, lineageReevaluationCooldownMs: 0 });
    expect(noGuardManager.reevaluateCancelledAdoption(noGuard.missionId)).toMatchObject({ code: 'no-lineage-guard', closed: false });
    expect(missionOf(noGuard.store, noGuard.missionId)?.phase).toBe('cancelled');
  });

  test('⑦ 相位门与冷却：非 cancelled ⇒ not-cancelled（便宜判定，不碰探针）；冷却期内 ⇒ throttled', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { manager, missionId } = setup({ reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)], cooldownMs: 60_000 });
    expect(manager.reevaluateCancelledAdoption(missionId)).toMatchObject({ code: 'adopted-reinstated', closed: true });
    // 已 done：终态一个字不改。
    const again = manager.reevaluateCancelledAdoption(missionId);
    expect(again).toMatchObject({ code: 'not-cancelled', closed: false, evaluated: false });

    const cooling = setup({ cooldownMs: 60_000 });
    // 冷却账按编组记：先让一条**别的**证据缺席的墓碑跑一次（evaluated=true 记账），再在冷却期内跑第二次。
    const first = cooling.manager.reevaluateCancelledAdoption(cooling.missionId);
    expect(first.code).toBe('no-adoption-evidence');
    const second = cooling.manager.reevaluateCancelledAdoption(cooling.missionId);
    expect(second).toMatchObject({ code: 'throttled', closed: false, evaluated: false });
  });

  test('⑧ 收割收尾被拒（父聚合门：拆解子单没收尾）⇒ 不留半截 pending：留痕 + 回落 cancelled 墓碑', () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { store, missionId } = setup({ reader: () => [receipt(TRIGGER, MERGE, OVERRIDE)] });
    // 把墓碑改成「拆解父单」且子单还在 running ⇒ harvest-complete 撞父聚合门（children-incomplete）。
    const child = missionOf(store, missionId)!;
    store.setState((state) => ({
      ...state,
      missions: [
        ...state.missions.map((mission) => mission.id === missionId
          ? { ...mission, decomposition: { at: 1, children: [{ key: 'k1', missionId: 'mission-child' }] } }
          : mission),
        { ...child, id: 'mission-child', parentId: missionId, phase: 'running', decomposition: undefined, checkpoints: [] },
      ],
    }));
    const manager = createMissionManager({
      store,
      deliveryLineageGuard: emptyEvidenceVerdict,
      deliveryMergeReceiptReader: () => [receipt(TRIGGER, MERGE, OVERRIDE)],
      lineageReevaluationCooldownMs: 0,
    });
    const result = manager.reevaluateCancelledAdoption(missionId);
    expect(result).toMatchObject({ code: 'close-rejected', closed: false });
    expect(missionOf(store, missionId)?.phase).toBe('cancelled');
    const notes = checkpoints(store, missionId);
    expect(notes.some((note) => note.startsWith('收编转正（'))).toBe(true);
    expect(notes.some((note) => note.startsWith('收编转正未能关单（'))).toBe(true);
    expect(notes[0]).toBe(cancelNote('task-failed'));
  });
});
