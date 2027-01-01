/**
 * 文件职责：**收割回执兜底**（@since task_1798560256867_5 · mission_1798560228574_3）的判据表与接线单测 ——
 *   ① 纯函数：`indexDeliveryMergeReceiptsByMission`（任务→编组归属拼装）/ `decideMergeReceiptFallback`
 *      （四态判据表）/ `describeMergeReceiptEvidence`（审计串）；
 *   ② manager 接线（reevaluateDeliveryLineage ⑤′）：**真机四连形状**（守门空结论 + 任务离场）
 *      ⇒ 账本回执 + 合并提交图可达 ⇒ auto-closed + 检查点留痕「任务 id ↔ 并回提交」；
 *   ③ 「判不了 ≠ 判过」不破坏：回执没有 / 证不了 / 读不到账 ⇒ 维持 no-auditable-merge-evidence；
 *      回执不救越线、不绕其它门（结算门 / 其它未过检查点 / 血统检查点门）。
 *
 * 背景（父会话真机四连实证，2026-12-29 晚：mission_1798555954543_11 / _15 / _19 / _22）：
 *   交付经 stratix_delivery_merge 正常收割（merged + mergeCommit 落 delivery-merges-audit.jsonl），
 *   settle head 实测都在 master 祖先链上 —— 编组却永不自动关单：守门证据来自服务侧内存台账
 *   （网关 23:59 重启即失忆）+ 任务离开世界态 ⇒ 守门回空结论 ⇒ 兜底证据门判
 *   no-auditable-merge-evidence ⇒ 卡死。本单给重评**追加**一路持久证据源：账本里的 merged 回执。
 *
 * 输入：真 core store + 真 core mission manager（注入「空结论」假守门 + 假回执读口 + 假复核探针）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 自动关单要真的过一遍相位机与两道门；
 *   2. 不复用全局 worldStore / 全局登记处残留 —— 每个用例一份隔离 store，登记处用完即撤。
 */

import {
  createMissionManager,
  decideLineageProbeOutcome,
  decideMergeReceiptFallback,
  describeMergeReceiptEvidence,
  indexDeliveryMergeReceiptsByMission,
  setMissionDeliveryMergeReceiptReader,
  setMissionMergeCommitProbe,
  type MissionDeliveryMergeReceipt,
  type MissionDeliveryMergeReceiptReader,
  type MissionLineageProbe,
  type MissionLineageVerdict,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/**
 * 真机四连的守门结论形状：**空结论** —— 服务侧内存台账重启失忆 ⇒ 没有要判的交付 ⇒
 * violations / skipped / onMaster 全空（三态「全过」但零证据 ⇒ 兜底证据门落下）。
 */
function emptyEvidenceVerdict(): MissionLineageVerdict {
  return { ok: true, violations: [], skipped: [], onMaster: [], onExternalHome: [] };
}

/** 真机 m11 的账本回执形状（delivery-merges-audit.jsonl 的那行，去掉 kind / actor / branch / baseCommit）。 */
function receipt(
  taskId: string,
  mergeCommit: string,
  outcome: MissionDeliveryMergeReceipt['outcome'] = 'merged',
  at = 1_797_000_000_000
): MissionDeliveryMergeReceipt {
  return { taskId, mergeCommit, outcome, at };
}

/** 假复核探针：按「合并提交 → 结论」表判（缺省 off-master —— 没在表里的提交一律不在基线上）。 */
function probeOf(table: Record<string, ReturnType<MissionLineageProbe>>): MissionLineageProbe {
  return (commit) => table[commit] ?? 'off-master';
}

afterEach(() => {
  // 登记处用完即撤：全局模块级登记不许跨用例残留（缺省路径的用例才测得到缺省）。
  setMissionMergeCommitProbe(null);
  setMissionDeliveryMergeReceiptReader(null);
});

/** 一条角色任务。 */
function roleTask(id: string, missionId: string, status: TaskStatus = 'completed'): CharacterTask {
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

function mountTasks(store: CoreStore, tasks: readonly CharacterTask[]): void {
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), ...tasks] }));
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

function checkpoints(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note);
}

interface SetupOptions {
  /** 收割回执读口（构造参数注入；缺省 = 不给 ⇒ manager 缺省问登记处）。 */
  readonly reader?: MissionDeliveryMergeReceiptReader;
  /** 守门（缺省 = 真机四连的空结论）。 */
  readonly guard?: () => MissionLineageVerdict;
  /** 重评冷却毫秒（缺省 0 = 不节流）。 */
  readonly cooldownMs?: number;
}

/**
 * 真机四连形状的夹具：待复核 + 血统检查点 + 名下任务**全部离场**（store.tasks 里一条都没有）。
 * 血统检查点手工补：空结论守门 verdict.ok=true ⇒ settle 那刻按零噪声口径不留越线痕
 * （真机那条痕是重启前的进程写的 —— 这里手工补上同一句）。
 */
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
  const mission = manager.createMission({ title: '真机四连形状：收割后任务离场', unitIds: ['u1'] })!;
  manager.decideMission(mission.id, 'accept');
  manager.settleMission(mission.id);
  manager.checkpointMission(
    mission.id,
    '交付血统检查：任务 t-gone 的交付 commit baf0c5ba 不在 master 血统（改动 src/app.ts）' +
      '（关单前须先合并进 master；纯报告交付豁免）'
  );
  return { store, manager, missionId: mission.id };
}

describe('收割回执 · 归属拼装（indexDeliveryMergeReceiptsByMission · 纯函数）', () => {
  test('按归属台账把回执归到编组名下；拼不出归属的回执不归任何编组（不猜归属）', () => {
    const index = indexDeliveryMergeReceiptsByMission(
      [receipt('t-a', 'merge-a'), receipt('t-b', 'merge-b'), receipt('t-orphan', 'merge-x')],
      new Map([['t-a', 'mission-1'], ['t-b', 'mission-2']])
    );
    expect(index.get('mission-1')).toEqual([receipt('t-a', 'merge-a')]);
    expect(index.get('mission-2')).toEqual([receipt('t-b', 'merge-b')]);
    expect(index.has('mission-x')).toBe(false);
    // 没有归属台账 ⇒ 全部不归（账本按任务 id 记、不带 mission id —— 没有归属就没有证据）。
    expect(indexDeliveryMergeReceiptsByMission([receipt('t-a', 'merge-a')], null).size).toBe(0);
  });

  test('同任务多条取 at 最新的一条（台账只往前走，旧账不冒充最新结局）；形状不合格的条目剔除', () => {
    const index = indexDeliveryMergeReceiptsByMission(
      [
        receipt('t-a', 'merge-old', 'already_merged', 1),
        receipt('t-a', 'merge-new', 'merged', 2),
        // 形状不合格（mergeCommit 空 / outcome 不是并成）⇒ 不是这条账。
        { taskId: 't-b', mergeCommit: '   ', at: 3, outcome: 'merged' },
        { taskId: 't-c', mergeCommit: 'merge-c', at: 3, outcome: 'failed' as unknown as 'merged' },
      ],
      new Map([['t-a', 'mission-1'], ['t-b', 'mission-1'], ['t-c', 'mission-1']])
    );
    expect(index.get('mission-1')).toEqual([receipt('t-a', 'merge-new', 'merged', 2)]);
  });
});

describe('收割回执兜底 · 判据表（decideMergeReceiptFallback · 纯函数）', () => {
  /** 兜底证据门落下的那份结局（真机四连的 no-auditable-merge-evidence）。 */
  function noEvidenceOutcome() {
    return decideLineageProbeOutcome(emptyEvidenceVerdict());
  }

  test('只在兜底证据门落下时追查：其它结局码（越线 / 判不了）原样返回 —— 回执不救越线', () => {
    const offMaster = decideLineageProbeOutcome({
      ok: false,
      violations: [{ taskId: 't-gone', commit: 'baf0c5ba', changedFiles: ['src/app.ts'] }],
      skipped: [],
      onMaster: [],
    });
    const kept = decideMergeReceiptFallback({
      outcome: offMaster,
      receipts: [receipt('t-gone', 'merge-aaaa')],
      probe: probeOf({ 'merge-aaaa': 'ancestor' }),
    });
    expect(kept).toBe(offMaster);
    expect(kept.code).toBe('still-off-master');
    expect(kept.closable).toBe(false);
  });

  test('态一：读不到账（读口缺席 / 账本 degraded ⇒ receipts=null）⇒ 维持 no-auditable-merge-evidence，留痕说清「读不到账 ≠ 没有账」', () => {
    const outcome = decideMergeReceiptFallback({ outcome: noEvidenceOutcome(), receipts: null, probe: probeOf({}) });
    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closable).toBe(false);
    expect(outcome.mergeReceipts).toEqual([]);
    expect(outcome.detail).toContain('读不到账');
  });

  test('态二：账读了、这条编组名下没有 merged 回执（receipts=[]）⇒ 维持本码，留痕说清「查了没有」', () => {
    const outcome = decideMergeReceiptFallback({ outcome: noEvidenceOutcome(), receipts: [], probe: probeOf({}) });
    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closable).toBe(false);
    expect(outcome.detail).toContain('没有这条编组名下任何任务的 merged 回执');
  });

  test('态三：回执在案但探针缺席 / 提交不在基线上 / 判不了 ⇒ 都不算证据，维持本码（判不了 ≠ 判过）', () => {
    const base = { outcome: noEvidenceOutcome(), receipts: [receipt('t-gone', 'merge-aaaa')] };
    const noProbe = decideMergeReceiptFallback({ ...base, probe: null });
    expect(noProbe.code).toBe('no-auditable-merge-evidence');
    expect(noProbe.detail).toContain('没有合并提交复核探针');

    const offMaster = decideMergeReceiptFallback({ ...base, probe: probeOf({ 'merge-aaaa': 'off-master' }) });
    expect(offMaster.code).toBe('no-auditable-merge-evidence');
    expect(offMaster.closable).toBe(false);
    expect(offMaster.detail).toContain('merge-aaaa');
    expect(offMaster.detail).toContain('不在基线血统上');

    const unknown = decideMergeReceiptFallback({ ...base, probe: probeOf({ 'merge-aaaa': 'unknown' }) });
    expect(unknown.code).toBe('no-auditable-merge-evidence');
    expect(unknown.detail).toContain('判不了');

    // 探针抛错 = 判不了 ⇒ 同样不算证据（fail closed）。
    const thrown = decideMergeReceiptFallback({ ...base, probe: () => { throw new Error('git 炸了'); } });
    expect(thrown.code).toBe('no-auditable-merge-evidence');
    expect(thrown.detail).toContain('判不了');
  });

  test('态四：回执在案 + 合并提交图可达（ancestor）⇒ auto-closed、可关单，证据带「任务 id ↔ 并回提交」', () => {
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-gone', 'merge-aaaa'), receipt('t-gone-2', 'merge-bbbb', 'already_merged')],
      probe: probeOf({ 'merge-aaaa': 'ancestor', 'merge-bbbb': 'ancestor' }),
    });
    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closable).toBe(true);
    expect(outcome.mergeReceipts).toEqual([
      { taskId: 't-gone', mergeCommit: 'merge-aaaa', outcome: 'merged', at: 1_797_000_000_000 },
      { taskId: 't-gone-2', mergeCommit: 'merge-bbbb', outcome: 'already_merged', at: 1_797_000_000_000 },
    ]);
    // 守门那三桶证据仍是空的（证据来源分得清：这次放行靠的是回执，不是守门）。
    expect(outcome.mergedCommits).toEqual([]);
    expect(outcome.detail).toContain('按收割回执放行');
    expect(outcome.detail).toContain('merge-aaaa');
  });

  test('GitHub 另生合并提交：本地 merge off-master、其 ^2 是交付 head 且 ancestor ⇒ auto-closed，证据同时点名两者', () => {
    const asked: string[] = [];
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-github-pr', 'merge-local')],
      probe: (commit) => {
        asked.push(commit);
        return probeOf({ 'merge-local': 'off-master', 'merge-local^2': 'ancestor' })(commit);
      },
    });

    expect(asked).toEqual(['merge-local', 'merge-local^2']);
    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closable).toBe(true);
    expect(outcome.mergeReceipts).toEqual([
      {
        taskId: 't-github-pr',
        mergeCommit: 'merge-local',
        deliveryCommit: 'merge-local^2',
        outcome: 'merged',
        at: 1_797_000_000_000,
      },
    ]);
    expect(outcome.detail).toContain('本地合并提交 merge-local ↔ 交付 head merge-local^2');
    expect(describeMergeReceiptEvidence(outcome.mergeReceipts)).toContain(
      '本地合并提交 merge-local ↔ 交付 head merge-local^2'
    );
  });

  test.each([
    { primary: 'off-master', secondParent: 'off-master' },
    { primary: 'unknown', secondParent: 'unknown' },
  ] as const)('本地 merge=$primary、^2=$secondParent ⇒ 都不构成证据，维持 no-auditable-merge-evidence', ({ primary, secondParent }) => {
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-gone', 'merge-local')],
      probe: probeOf({ 'merge-local': primary, 'merge-local^2': secondParent }),
    });

    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closable).toBe(false);
    expect(outcome.mergeReceipts).toEqual([]);
    expect(outcome.detail).toContain('merge-local');
    expect(outcome.detail).toContain('merge-local^2');
  });

  test('第二父探针抛错、普通非合并提交（^2 判不了）⇒ fail closed，不放行', () => {
    const thrown = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-thrown', 'merge-local')],
      probe: (commit) => {
        if (commit === 'merge-local^2') throw new Error('第二父对象丢失');
        return 'off-master';
      },
    });
    expect(thrown.code).toBe('no-auditable-merge-evidence');
    expect(thrown.closable).toBe(false);
    expect(thrown.detail).toContain('merge-local^2');

    const asked: string[] = [];
    const nonMerge = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-non-merge', 'plain-commit')],
      probe: (commit) => {
        asked.push(commit);
        return commit === 'plain-commit' ? 'off-master' : 'unknown';
      },
    });
    expect(asked).toEqual(['plain-commit', 'plain-commit^2']);
    expect(nonMerge.code).toBe('no-auditable-merge-evidence');
    expect(nonMerge.closable).toBe(false);
  });

  test('原 mergeCommit 已是祖先 ⇒ 旧路径不探第二父，证据键集与审计串逐字不变', () => {
    const asked: string[] = [];
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-direct', 'merge-direct')],
      probe: (commit) => {
        asked.push(commit);
        return 'ancestor';
      },
    });

    expect(asked).toEqual(['merge-direct']);
    expect(outcome.mergeReceipts).toEqual([
      { taskId: 't-direct', mergeCommit: 'merge-direct', outcome: 'merged', at: 1_797_000_000_000 },
    ]);
    expect(Object.keys(outcome.mergeReceipts[0] ?? {})).toEqual(['taskId', 'mergeCommit', 'outcome', 'at']);
    expect(describeMergeReceiptEvidence(outcome.mergeReceipts)).toBe(
      '任务 t-direct 经 stratix_delivery_merge 并回（合并提交 merge-direct，merged）'
    );
  });

  test('态四变体：docs 线并回（ancestor-docs-line）⇒ 同等放行，证据带 lineageRef 点名是哪条线', () => {
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-docs', 'merge-dddd')],
      probe: probeOf({ 'merge-dddd': 'ancestor-docs-line' }),
    });
    expect(outcome.closable).toBe(true);
    expect(outcome.mergeReceipts[0]?.lineageRef).toBe('origin/docs/product-atlas');
    expect(describeMergeReceiptEvidence(outcome.mergeReceipts)).toContain('origin/docs/product-atlas 血统');
  });

  test('多条回执部分成立 ⇒ 成立的放行、不成立的那条在 detail 里如实点名（不吞掉）', () => {
    const outcome = decideMergeReceiptFallback({
      outcome: noEvidenceOutcome(),
      receipts: [receipt('t-ok', 'merge-good'), receipt('t-local', 'merge-local')],
      probe: probeOf({ 'merge-good': 'ancestor' }),
    });
    expect(outcome.closable).toBe(true);
    expect(outcome.mergeReceipts.map((item) => item.taskId)).toEqual(['t-ok']);
    expect(outcome.detail).toContain('另有不算证据的回执');
    expect(outcome.detail).toContain('merge-local');
  });

  test('审计串：空清单 ⇒ 空串；逐条点名「任务 id ↔ 并回提交 ↔ 结局」', () => {
    expect(describeMergeReceiptEvidence([])).toBe('');
    expect(describeMergeReceiptEvidence([
      { taskId: 't-gone', mergeCommit: 'merge-aaaa', outcome: 'merged', at: 1 },
    ])).toBe('任务 t-gone 经 stratix_delivery_merge 并回（合并提交 merge-aaaa，merged）');
  });
});

describe('收割回执兜底 · manager 接线（真机四连形状：守门空结论 + 任务离场）', () => {
  test('① 账本回执 + 合并提交图可达 ⇒ auto-closed（awaiting_review → done）+ 检查点留痕「任务 id ↔ 并回提交」', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({
      reader: () => [receipt('task_1798556009947_15', '1c8040b3')],
    });
    // 名下零挂载任务（任务离开世界态）—— 结算门按空集放行。
    expect(store.getState().tasks ?? []).toHaveLength(0);

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('auto-closed');
    expect(outcome.closed).toBe(true);
    expect(outcome.evaluated).toBe(true);
    expect(missionOf(store, missionId)?.phase).toBe('done');
    const notes = checkpoints(store, missionId).join('\n');
    expect(notes).toContain('血统重评自动关单');
    expect(notes).toContain('按收割回执放行');
    expect(notes).toContain(
      '任务 task_1798556009947_15 经 stratix_delivery_merge 并回（合并提交 1c8040b3，merged）'
    );
    // 回执里没有「已并回 master 血统」那句假证词（守门证据是空的，这次放行靠的是回执）。
    expect(notes).not.toContain('（已并回 master 血统）');
    // 读面回执的 detail 带放行依据（不必翻检查点才知道靠什么关的）。
    expect(outcome.detail).toContain('按收割回执放行');
  });

  test('② 读口缺席（构造参数没给、登记处没登记）⇒ 维持 no-auditable-merge-evidence，相位不动，detail 说清「读不到账」', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup();

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closed).toBe(false);
    expect(outcome.detail).toContain('读不到账');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
    expect(checkpoints(store, missionId).join('\n')).not.toContain('血统重评自动关单');
  });

  test('③ 账里没有这条编组的回执（读口回空数组）⇒ 维持本码，detail 说清「查了没有」', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({ reader: () => [] });

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.detail).toContain('没有这条编组名下任何任务的 merged 回执');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
  });

  test('④ 回执在案但合并提交不在基线上（本地并了没推上远端）⇒ 不关单，detail 点名那个提交', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'off-master' }));
    const { store, manager, missionId } = setup({ reader: () => [receipt('t-gone', '1c8040b3')] });

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('no-auditable-merge-evidence');
    expect(outcome.closed).toBe(false);
    expect(outcome.detail).toContain('1c8040b3');
    expect(outcome.detail).toContain('不在基线血统上');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
  });

  test('⑤ 读口经登记处注入（构造参数没给 ⇒ 缺省问登记处）⇒ 同样 auto-closed', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    setMissionDeliveryMergeReceiptReader(() => [receipt('t-gone', '1c8040b3')]);
    const { store, manager, missionId } = setup();

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('auto-closed');
    expect(missionOf(store, missionId)?.phase).toBe('done');
  });

  test('⑥ 读口抛错 / 回形状不合格 ⇒ 按读不到账 / 没有这条账处理（fail closed，不掀翻重评）', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const thrown = setup({ reader: () => { throw new Error('账本读挂了'); } });
    const thrownOutcome = thrown.manager.reevaluateDeliveryLineage(thrown.missionId, { trigger: '单测·读面' });
    expect(thrownOutcome.code).toBe('no-auditable-merge-evidence');
    expect(thrownOutcome.detail).toContain('读不到账');

    const junk = setup({
      reader: () => [{ taskId: 't-gone', mergeCommit: '', at: 1, outcome: 'merged' }],
    });
    const junkOutcome = junk.manager.reevaluateDeliveryLineage(junk.missionId, { trigger: '单测·读面' });
    expect(junkOutcome.code).toBe('no-auditable-merge-evidence');
    expect(junkOutcome.detail).toContain('没有这条编组名下任何任务的 merged 回执');
  });

  test('⑦ 回执不绕别的门：有未过检查点（需求门）⇒ other-checkpoint-open，回执在案也不关单', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({ reader: () => [receipt('t-gone', '1c8040b3')] });
    manager.checkpointMission(missionId, '[需求门·G0 待答] 「q1：怎么验收」');

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('other-checkpoint-open');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
  });

  test('⑧ 回执不绕结算门：名下还有活儿在跑 ⇒ tasks-not-settled', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({ reader: () => [receipt('t-gone', '1c8040b3')] });
    mountTasks(store, [roleTask('t-running', missionId, 'running')]);

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('tasks-not-settled');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
  });

  test('⑨ 守门仍有越线交付 ⇒ still-off-master（回执不是「救越线」的道）', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({
      reader: () => [receipt('t-gone', '1c8040b3')],
      guard: () => ({
        ok: false,
        violations: [{ taskId: 't-gone', commit: 'baf0c5ba', changedFiles: ['src/app.ts'] }],
        skipped: [],
        onMaster: [],
      }),
    });

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('still-off-master');
    expect(outcome.detail).toContain('baf0c5ba');
    expect(missionOf(store, missionId)?.phase).toBe('awaiting_review');
  });

  test('⑩ 已有守门证据（onMaster 非空）⇒ 走主路放行，留痕仍是守门口径（回执兜底不多付一次探针）', () => {
    setMissionMergeCommitProbe(() => { throw new Error('主路不该问复核探针'); });
    const { store, manager, missionId } = setup({
      reader: () => [receipt('t-gone', '1c8040b3')],
      guard: () => ({ ok: true, violations: [], skipped: [], onMaster: [{ taskId: 't-kept', commit: 'abc1234' }] }),
    });

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('auto-closed');
    const notes = checkpoints(store, missionId).join('\n');
    expect(notes).toContain('任务 t-kept 的交付 commit abc1234');
    expect(notes).not.toContain('经 stratix_delivery_merge 并回');
  });

  test('⑪ 部分离场：名下还有一条已结算任务留下，守门对它零证据 ⇒ 仍靠回执放行（追加证据源，不看挂载数）', () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, manager, missionId } = setup({ reader: () => [receipt('t-gone', '1c8040b3')] });
    mountTasks(store, [roleTask('t-kept', missionId, 'completed')]);

    const outcome = manager.reevaluateDeliveryLineage(missionId, { trigger: '单测·读面' });

    expect(outcome.code).toBe('auto-closed');
    expect(missionOf(store, missionId)?.phase).toBe('done');
  });
});
