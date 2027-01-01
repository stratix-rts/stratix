/**
 * 文件职责：**未并回交付清单不得漏掉实际未并回的实现**
 *   （@since task_1798636931699_8 · 事故 task_1798591671078_5）。
 *
 * 事故形状（真机）：completed 登记的 head 只含文档、15 个 spike 实现仍躺在工作区
 *   没进任何提交；门禁把它们单列后放行 ⇒ 未并回清单按「交付头在不在血统上」判
 *   merged ⇒ **unmerged=0** —— 父会话盘点到的结论是「没有悬空交付」，实际是空壳。
 *
 * 本单钉的口径（judgeDeliveryEnvelope 是清单与 needs-you 两路共用的判定单源）：
 *   ① 探针判「交付头已并回」**但**信封带悬空实现（outOfScopeUntracked 非空）⇒ 判
 *      **unmerged**（那部分实现从未并回，交付整体没并回）—— 不许整条抹掉；
 *   ② failed/cancelled 且**没有交付快照**（head === base）、但有悬空实现 ⇒ 判 unmerged
 *      （此前判 no_delivery 不列 ⇒ 一样是漏）；
 *   ③ 没有悬空实现的交付（绝大多数）判定**逐字不变**（merged / unmerged / unknown 各归各位）；
 *   ④ unknown 档**不**改（判不了 ≠ 判未并回 —— 不猜）；
 *   ⑤ **老信封兼容**：两个悬空实现键都不存在（字段落地前的记录）⇒
 *      行为与字段落地前逐字一致（键缺省 = 空数组）；
 *   ⑥ allowed+ignored 由 untrackedNotCommitted 携带，同样不得漏判。
 */

import type { TaskResultEnvelope } from '@stratix/contracts';

import { judgeDeliveryEnvelope } from '../governance';

/** 造一份最小信封（只填判定用得到的字段；其余按契约的可选/空值口径）。 */
function envelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: 'task-x',
    characterId: 'ch-x',
    instanceId: 'project-a',
    driver: 'claude-code',
    status: 'completed',
    failureCode: null,
    workspace: {
      path: '/tmp/ws/task-x',
      branch: 'stratix/task-x',
      baseCommit: 'base-x',
      headCommit: 'head-x',
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: {
      command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null,
    },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    ...patch,
  };
}

/** 探针替身：按 head→base 查表；查不到 ⇒ 抛错（⇒ 判定落 unknown，不猜）。 */
function probeOf(table: Readonly<Record<string, boolean>>) {
  return (head: string, base: string): boolean => {
    const key = `${head}→${base}`;
    if (!(key in table)) throw new Error(`探针没有这条：${key}`);
    return table[key];
  };
}

describe('未并回判定：合同内外悬空实现都不得被漏掉', () => {
  it('① 探针判「已并回」但有悬空实现 ⇒ 判 unmerged（不整条抹掉）', () => {
    const judged = judgeDeliveryEnvelope(
      envelope({ outOfScopeUntracked: ['spike/scene.ts', 'spike/actor.ts'] }),
      probeOf({ 'head-x→base-x': true }),
    );
    expect(judged.verdict).toBe('unmerged');
    expect(judged.verdict === 'unmerged' ? judged.entry.id : null).toBe('task-x');
  });

  it('② 没有悬空实现 ⇒ 判定逐字不变（探针说已并回就是已并回，不列）', () => {
    expect(judgeDeliveryEnvelope(envelope(), probeOf({ 'head-x→base-x': true })).verdict).toBe('merged');
    expect(judgeDeliveryEnvelope(envelope(), probeOf({ 'head-x→base-x': false })).verdict).toBe('unmerged');
  });

  it('③ 终态 failed 且没有交付快照、但有悬空实现 ⇒ 判 unmerged（此前 no_delivery 不列 = 漏）', () => {
    const judged = judgeDeliveryEnvelope(
      envelope({
        status: 'failed',
        workspace: {
          path: '/tmp/ws/task-x',
          branch: 'stratix/task-x',
          baseCommit: 'base-x',
          headCommit: 'base-x', // head === base ⇒ 没有交付快照
          wipCommit: null,
        },
        outOfScopeUntracked: ['spike/scene.ts'],
      }),
      probeOf({}),
    );
    expect(judged.verdict).toBe('unmerged');
  });

  it('④ 终态 failed 且没有交付快照、也没有悬空实现 ⇒ no_delivery（既有口径不动）', () => {
    const judged = judgeDeliveryEnvelope(
      envelope({
        status: 'failed',
        workspace: {
          path: '/tmp/ws/task-x',
          branch: 'stratix/task-x',
          baseCommit: 'base-x',
          headCommit: 'base-x',
          wipCommit: null,
        },
      }),
      probeOf({}),
    );
    expect(judged.verdict).toBe('no_delivery');
  });

  it('⑤ 老信封兼容：两个悬空实现键都缺省 ⇒ 行为与字段落地前逐字一致', () => {
    const legacy = envelope();
    expect('outOfScopeUntracked' in legacy).toBe(false);
    expect('untrackedNotCommitted' in legacy).toBe(false);
    expect(judgeDeliveryEnvelope(legacy, probeOf({ 'head-x→base-x': true })).verdict).toBe('merged');
    // 空数组（显式带键但没内容）同样按「没有悬空实现」处理。
    expect(judgeDeliveryEnvelope(envelope({ outOfScopeUntracked: [] }), probeOf({ 'head-x→base-x': true })).verdict)
      .toBe('merged');
  });

  it('⑥ allowed+ignored 未入提交：untrackedNotCommitted 也让已并回交付头保持 unmerged', () => {
    const judged = judgeDeliveryEnvelope(
      envelope({
        untrackedNotCommitted: [
          'adapters/babylon/README.md',
          'adapters/babylon/gem-palette.ts',
          'adapters/babylon/index.ts',
          'adapters/babylon/scene-runtime.ts',
        ],
      }),
      probeOf({ 'head-x→base-x': true }),
    );
    expect(judged.verdict).toBe('unmerged');
  });

  it('⑦ unknown 档不放宽：探针判不了（抛错）⇒ 仍判 unknown（判不了 ≠ 判未并回，不猜）', () => {
    // 探针抛错 ⇒ unknown（判不了 ≠ 判未并回）。
    expect(judgeDeliveryEnvelope(envelope(), probeOf({})).verdict).toBe('unknown');
    // 有悬空实现时**也不**把 unknown 翻成 unmerged：本单只改「merged 被整条抹掉」那一条
    //   （事故形态），unknown 档的归因与计数口径逐字不变（红线不放宽）。
    expect(
      judgeDeliveryEnvelope(envelope({ outOfScopeUntracked: ['spike/scene.ts'] }), probeOf({})).verdict,
    ).toBe('unknown');
  });
});
