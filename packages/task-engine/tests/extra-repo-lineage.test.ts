/**
 * 文件职责：**附加仓交付进入统一交付血统事实**的引擎侧单测（@since task_1798317732446_1）。
 *
 * 钉的是纯判据 evaluateMissionExtraRepoLineage 的七条口径（零 IO：探针 / 台账都是注入的假件）：
 *   ① 基点 → 交付头有新 commit 且探针判 off-master ⇒ **越线**（任务 id ↔ 附加仓 ↔ 交付头 ↔ 基点逐字段）；
 *   ② 并回后（探针判 ancestor）⇒ ok + onMaster 记「任务 id ↔ 附加仓 ↔ 提交」可复算锚点；
 *   ③ 相对基点没有新 commit ⇒ 不是一条附加仓交付 —— 不进任何清单（真零代码报告单的豁免行为不变）；
 *   ④ 探针判不了（unknown / 抛错）⇒ skipped 留痕、不越线（fail-open：判不了不误杀）；
 *   ⑤ 差量判不了 / 不可归属（known / attributable 为假）⇒ skipped 留痕、不判；
 *   ⑥ rescue 补录进台账：off-master 但台账并回提交在该仓主链上 ⇒ 认已并回；台账提交不在该仓主链 ⇒ 照判越线（不假绿）；
 *   ⑦ 翻译形状：toLineageViolationShape 的 changedFiles 带仓路径标记（审计读者能一眼看出是哪个仓）。
 *
 * 真机实证对照：mission_1798297965352_38 —— 主仓 task_1798298000718_31 纯报告 + world 附加仓
 *   基点 0a46fe1c → 交付头 0f9eac3（当时不在 world master）。本文件用例①就是那个形状。
 */

import {
  EMPTY_EXTRA_REPO_LINEAGE_VERDICT,
  describeExtraRepoLineageViolation,
  evaluateMissionExtraRepoLineage,
  extraRepoDeliveryOf,
  toLineageViolationShape,
  type ExtraRepoLineageProbeResult,
  type MissionExtraRepoDelivery,
} from '@stratix-rts/task-engine';

const WORLD = '/home/hotjp/Work/stratix-world';
const BASE = '0a46fe1cd8fd4f4f95c8d44a7c670a2e35103768';
const DELIVERED = '0f9eac3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MERGE_COMMIT = '029af48bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function delivery(overrides: Partial<MissionExtraRepoDelivery> = {}): MissionExtraRepoDelivery {
  return {
    taskId: 'task_1798298000718_31',
    repo: WORLD,
    headCommitFrom: BASE,
    headCommitTo: DELIVERED,
    committedPaths: ['package.json', 'package-lock.json'],
    known: true,
    attributable: true,
    ...overrides,
  };
}

/** 假探针：按 (repo, commit) 查表；查不到 = unknown。 */
function probeOf(table: Readonly<Record<string, ExtraRepoLineageProbeResult>>) {
  const calls: { repo: string; commit: string }[] = [];
  const probe = (repo: string, commit: string): ExtraRepoLineageProbeResult => {
    calls.push({ repo, commit });
    return table[`${repo}@${commit}`] ?? 'unknown';
  };
  return { probe, calls };
}

describe('附加仓交付血统 · 纯判据', () => {
  it('① 有新 commit 且未并回该仓主链 ⇒ 越线（逐字段点名任务 / 附加仓 / 交付头 / 基点）', () => {
    const { probe, calls } = probeOf({ [`${WORLD}@${DELIVERED}`]: 'off-master' });
    const verdict = evaluateMissionExtraRepoLineage([delivery()], probe);
    expect(verdict.ok).toBe(false);
    expect(verdict.violations).toEqual([{
      taskId: 'task_1798298000718_31',
      repo: WORLD,
      commit: DELIVERED,
      baseCommit: BASE,
      committedPaths: ['package.json', 'package-lock.json'],
    }]);
    expect(verdict.skipped).toEqual([]);
    expect(verdict.onMaster).toEqual([]);
    // 探针问的是**那个仓**（不是主仓）：主仓探针对附加仓提交天然判不出，这正是本判据存在的理由。
    expect(calls).toEqual([{ repo: WORLD, commit: DELIVERED }]);
  });

  it('② 并回后（交付头已是该仓主链祖先）⇒ ok，onMaster 带可复算锚点', () => {
    const { probe } = probeOf({ [`${WORLD}@${DELIVERED}`]: 'ancestor' });
    const verdict = evaluateMissionExtraRepoLineage([delivery()], probe);
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped).toEqual([]);
    expect(verdict.onMaster).toEqual([{ taskId: 'task_1798298000718_31', repo: WORLD, commit: DELIVERED, deliveryCommit: DELIVERED }]);
  });

  it('③ 相对基点没有新 commit ⇒ 不是一条附加仓交付：不越线、不留痕、不问探针', () => {
    const { probe, calls } = probeOf({ [`${WORLD}@${BASE}`]: 'off-master' });
    // 基点自己不在主链上也不关本单的事 —— 没有新 commit 就没有「附加仓交付」可判。
    const verdict = evaluateMissionExtraRepoLineage([delivery({ headCommitTo: BASE })], probe);
    expect(verdict).toEqual(EMPTY_EXTRA_REPO_LINEAGE_VERDICT);
    expect(calls).toEqual([]);
  });

  it('④ 探针判不了（unknown / 抛错）⇒ skipped 留痕、不越线（fail-open：判不了不误杀）', () => {
    const unknown = evaluateMissionExtraRepoLineage([delivery()], () => 'unknown');
    expect(unknown.ok).toBe(true);
    expect(unknown.violations).toEqual([]);
    expect(unknown.skipped).toHaveLength(1);
    expect(unknown.skipped[0]).toContain('task_1798298000718_31');
    expect(unknown.skipped[0]).toContain(WORLD);
    expect(unknown.skipped[0]).toContain(DELIVERED);
    expect(unknown.skipped[0]).toContain('判不了');

    const thrown = evaluateMissionExtraRepoLineage([delivery()], () => {
      throw new Error('git 不可用');
    });
    expect(thrown.ok).toBe(true);
    expect(thrown.skipped).toEqual(unknown.skipped);
  });

  it('⑤ 差量判不了 / 不可归属 ⇒ skipped 留痕、不判、不问探针', () => {
    const { probe, calls } = probeOf({ [`${WORLD}@${DELIVERED}`]: 'off-master' });
    const notKnown = evaluateMissionExtraRepoLineage([delivery({ known: false })], probe);
    expect(notKnown.ok).toBe(true);
    expect(notKnown.skipped[0]).toContain('known=false');
    const notAttributable = evaluateMissionExtraRepoLineage(
      [delivery({ attributable: false, headCommitFrom: null })],
      probe,
    );
    expect(notAttributable.ok).toBe(true);
    expect(notAttributable.skipped[0]).toContain('attributable=false');
    // 交付头 / 基点不是合法提交号 ⇒ 同样判不了 ⇒ 不判。
    const malformed = evaluateMissionExtraRepoLineage([delivery({ headCommitTo: 'not-a-sha' })], probe);
    expect(malformed.ok).toBe(true);
    expect(malformed.skipped[0]).toContain('HEAD 判不了');
    expect(calls).toEqual([]);
  });

  it('⑥ rescue 补录进台账：台账并回提交在该仓主链上 ⇒ 认已并回；不在 ⇒ 照判越线（不假绿）', () => {
    const { probe } = probeOf({
      [`${WORLD}@${DELIVERED}`]: 'off-master',
      [`${WORLD}@${MERGE_COMMIT}`]: 'ancestor',
    });
    // 不给台账 ⇒ 越线（并回事实没有落到任何可复算的地方）。
    const noLedger = evaluateMissionExtraRepoLineage([delivery()], probe);
    expect(noLedger.ok).toBe(false);
    // 台账里有该任务的并回提交，且它在该仓主链上 ⇒ 已并回（锚点 = 台账提交，另记交付头）。
    const withLedger = evaluateMissionExtraRepoLineage(
      [delivery()],
      probe,
      new Map([['task_1798298000718_31', MERGE_COMMIT]]),
    );
    expect(withLedger.ok).toBe(true);
    expect(withLedger.violations).toEqual([]);
    expect(withLedger.onMaster).toEqual([{
      taskId: 'task_1798298000718_31',
      repo: WORLD,
      commit: MERGE_COMMIT,
      deliveryCommit: DELIVERED,
    }]);
    // 台账里是**别的仓**的并回提交（主仓 merge）⇒ 在该仓主链上找不到 ⇒ 不得借台账假绿。
    const foreignLedger = evaluateMissionExtraRepoLineage(
      [delivery()],
      probe,
      new Map([['task_1798298000718_31', '1111111111111111111111111111111111111111']]),
    );
    expect(foreignLedger.ok).toBe(false);
    expect(foreignLedger.violations).toHaveLength(1);
    // 台账里没这条任务的账 ⇒ 照判越线。
    const otherTaskLedger = evaluateMissionExtraRepoLineage(
      [delivery()],
      probe,
      new Map([['task_other', MERGE_COMMIT]]),
    );
    expect(otherTaskLedger.ok).toBe(false);
  });

  it('⑦ 翻译形状：changedFiles 带仓路径标记（审计读者一眼看出越线在哪个仓）', () => {
    const { probe } = probeOf({ [`${WORLD}@${DELIVERED}`]: 'off-master' });
    const verdict = evaluateMissionExtraRepoLineage([delivery()], probe);
    const shape = toLineageViolationShape(verdict.violations[0]);
    expect(shape.taskId).toBe('task_1798298000718_31');
    expect(shape.commit).toBe(DELIVERED);
    expect(shape.changedFiles).toHaveLength(1);
    expect(shape.changedFiles[0]).toContain(WORLD);
    expect(shape.changedFiles[0]).toContain(BASE);
    expect(shape.changedFiles[0]).toContain('package.json');
    // 没有提交路径 ⇒ 如实写「未记录」，不编一条空串。
    const noPaths = toLineageViolationShape({ ...verdict.violations[0], committedPaths: [] });
    expect(noPaths.changedFiles[0]).toContain('未记录提交路径');
    expect(describeExtraRepoLineageViolation(verdict.violations[0])).toContain('不在该仓 master 血统');
  });

  it('⑧ 搬运不变形：extraRepoDeliveryOf 原样带过审计差量条目（筛是判据的事，不是搬运的事）', () => {
    const moved = extraRepoDeliveryOf('task_x', {
      repo: WORLD,
      headCommitFrom: BASE,
      headCommitTo: DELIVERED,
      committedPaths: ['a.ts'],
      dirtyPaths: ['b.ts'],
      known: false,
      attributable: false,
      detail: '现场判不了',
    });
    expect(moved).toEqual({
      taskId: 'task_x',
      repo: WORLD,
      headCommitFrom: BASE,
      headCommitTo: DELIVERED,
      committedPaths: ['a.ts'],
      known: false,
      attributable: false,
    });
    // 没有任何附加仓交付 ⇒ 这一维放行（空结论）。
    expect(evaluateMissionExtraRepoLineage([], () => 'off-master')).toEqual(EMPTY_EXTRA_REPO_LINEAGE_VERDICT);
  });
});
