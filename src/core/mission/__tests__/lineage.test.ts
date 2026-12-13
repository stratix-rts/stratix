/**
 * 单测：交付血统判据（core/mission/lineage.ts，纯函数层）。
 *
 * 口径出处：mission_1797133068050_9（P0 webboot 交付没落 master 血统却关 done 那一族事故）。
 * 本文件只钉**判定**（哪条交付算越线、哪条豁免、越线清单怎么点名）——
 *   守门接线（关单被拒 / 放行 / 逃生门留痕）在 mission-delivery-lineage.test.ts；
 *   证据采集与探针接线在 src/app/__tests__/task-service-delivery-lineage.test.ts。
 *
 * 铁律：core 零 IO —— 本文件造探针（假 git），不 spawn 任何进程。
 */

import {
  describeLineageViolation,
  evaluateMissionDeliveryLineage,
  isReportOnlyDelivery,
  isReportOnlyPath,
  type MissionDeliveryEvidence,
  type MissionLineageProbe,
  type MissionLineageProbeResult,
} from '../lineage';

/** 造一条证据（默认：带代码改动的交付）。 */
function evidence(patch: Partial<MissionDeliveryEvidence> = {}): MissionDeliveryEvidence {
  return {
    taskId: 'task-1',
    headCommit: 'commit-1',
    changedFiles: ['src/core/foo.ts'],
    ...patch,
  };
}

/** 假探针：按 commit 给结论（不在表里的一律 off-master）。 */
function probe(table: Record<string, MissionLineageProbeResult>): MissionLineageProbe {
  return (commit: string) => table[commit] ?? 'off-master';
}

describe('路径归一：报告目录的判定只看归属，不看写法', () => {
  test('reports/ 下的路径算报告交付，代码目录不算', () => {
    expect(isReportOnlyPath('reports/x.md')).toBe(true);
    expect(isReportOnlyPath('./reports/x.md')).toBe(true);
    expect(isReportOnlyPath('reports/')).toBe(true);
    expect(isReportOnlyPath('reports')).toBe(true);
    expect(isReportOnlyPath('src/core/foo.ts')).toBe(false);
    expect(isReportOnlyPath('src/reportsish/x.ts')).toBe(false);
    expect(isReportOnlyPath('reportsx/x.md')).toBe(false);
  });

  test('纯报告 = 改动全在 reports/ 下（空改动集也算纯报告）', () => {
    expect(isReportOnlyDelivery(['reports/a.md', 'reports/b/c.md'])).toBe(true);
    expect(isReportOnlyDelivery([])).toBe(true);
    expect(isReportOnlyDelivery(['reports/a.md', 'src/core/foo.ts'])).toBe(false);
  });
});

describe('evaluateMissionDeliveryLineage：越线判定', () => {
  test('是 master 祖先 ⇒ 放行（没有越线清单）', () => {
    const verdict = evaluateMissionDeliveryLineage(
      [evidence({ headCommit: 'merged-commit' })],
      probe({ 'merged-commit': 'ancestor' })
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped).toEqual([]);
  });

  test('不是祖先 + 含代码改动 ⇒ 越线，点名任务 id ↔ commit ↔ 代码文件', () => {
    const verdict = evaluateMissionDeliveryLineage(
      [
        evidence({ taskId: 'task-a', headCommit: 'off-a', changedFiles: ['src/a.ts', 'reports/a.md'] }),
        evidence({ taskId: 'task-b', headCommit: 'off-b', changedFiles: ['src/b.ts'] }),
      ],
      probe({})
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.violations).toEqual([
      { taskId: 'task-a', commit: 'off-a', changedFiles: ['src/a.ts'] },
      { taskId: 'task-b', commit: 'off-b', changedFiles: ['src/b.ts'] },
    ]);
  });

  test('纯报告交付不在血统上 ⇒ 豁免（进 skipped，不进越线清单）', () => {
    const verdict = evaluateMissionDeliveryLineage(
      [evidence({ changedFiles: ['reports/delivery.md'] })],
      probe({})
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped.join('\n')).toContain('纯报告');
  });

  test('合同声明 allowEmptyDelivery ⇒ 豁免', () => {
    const verdict = evaluateMissionDeliveryLineage(
      [evidence({ allowEmptyDelivery: true })],
      probe({})
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped.join('\n')).toContain('allowEmptyDelivery');
  });

  test('判不了（origin/master 缺失 / git 不可用）⇒ 跳过，不误杀', () => {
    const verdict = evaluateMissionDeliveryLineage(
      [evidence()],
      probe({ 'commit-1': 'unknown' })
    );
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped.join('\n')).toContain('判不了');
  });

  test('探针炸了 ⇒ 按判不了处理（不误杀，也不往外抛）', () => {
    const verdict = evaluateMissionDeliveryLineage([evidence()], () => {
      throw new Error('git 挂了');
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.violations).toEqual([]);
    expect(verdict.skipped.join('\n')).toContain('判不了');
  });

  test('没有交付 commit ⇒ 跳过（没有可判的对象）', () => {
    const verdict = evaluateMissionDeliveryLineage([evidence({ headCommit: '  ' })], probe({}));
    expect(verdict.ok).toBe(true);
    expect(verdict.skipped.join('\n')).toContain('没有交付 commit');
  });

  test('越线清单的展示串：任务 id ↔ commit ↔ 改动文件都在', () => {
    const text = describeLineageViolation({
      taskId: 'task-x',
      commit: 'commit-x',
      changedFiles: ['src/x.ts'],
    });
    expect(text).toContain('task-x');
    expect(text).toContain('commit-x');
    expect(text).toContain('src/x.ts');
  });
});
