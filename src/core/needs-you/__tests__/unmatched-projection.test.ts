/**
 * 文件职责：`core/needs-you` 的**派单失配（unmatched）一路**用例（@since task_1797204510300_27）。
 * 覆盖：泵写进进程内收件箱的失配清单 ⇒ 投影里出现对应条目（kind=unmatched、人话文案、带任务上下文）、
 *   同一任务号重复产出不堆叠（去重口径与既有条目一致）、显式入参优先于进程内那份、
 *   没有失配条目时 counts 的键集仍是七类（不空出 unmatched 键）。
 * 时钟一律显式传 now：纯函数的用例不依赖真实时钟。
 */

import { buildNeedsYouSummary } from '../needs-you-summary';
import { processUnmatchedInbox, type UnmatchedInboxEntry } from '../unmatched-inbox';

const NOW = 1_765_000_000_000;
const MINUTE = 60_000;

/** 一条失配条目（= 泵每拍写进收件箱的那份形状）。 */
function entry(patch: Partial<UnmatchedInboxEntry> = {}): UnmatchedInboxEntry {
  return {
    id: 'task-1',
    reason: 'tier',
    title: '实现需求门（task-1）',
    detail: '没有任何 worker 可领：tier_insufficient',
    since: NOW - 11 * MINUTE,
    queuedMs: 11 * MINUTE,
    ...patch,
  };
}

describe('needs-you 投影：派单失配一路（unmatched）', () => {
  afterEach(() => {
    processUnmatchedInbox().clear();
  });

  test('泵写进收件箱的失配清单 ⇒ 投影出现对应条目（kind=unmatched、人话文案、带任务上下文）', () => {
    processUnmatchedInbox().publish([entry()], NOW);

    const summary = buildNeedsYouSummary({ now: NOW });

    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      id: 'unmatched:task-1',
      kind: 'unmatched',
      blockedKind: 'decision',
      title: '实现需求门（task-1）',
      taskId: 'task-1',
      since: NOW - 11 * MINUTE,
      waitingMs: 11 * MINUTE,
      ageUnknown: false,
      action: { tool: 'stratix_task_status', args: { task_id: 'task-1' } },
    });
    // 人话文案：原因句来自副驾事件包（同一个拼装器），泵给的说明跟在后面。
    expect(summary.items[0].detail).toContain('排队超过时限仍无人可领');
    expect(summary.items[0].detail).toContain('tier');
    expect(summary.items[0].detail).toContain('tier_insufficient');
    // 计数：全量算（有这类条目时才给 counts 补上 unmatched 键）。
    expect(summary.counts.unmatched).toBe(1);
  });

  test('没有标题与时刻 ⇒ 落到缺省（不编造）：标题「任务 <id>」、ageUnknown', () => {
    processUnmatchedInbox().publish([{ id: 'task-2', reason: 'pool' }], NOW);

    const summary = buildNeedsYouSummary({ now: NOW });

    expect(summary.items[0]).toMatchObject({
      id: 'unmatched:task-2',
      kind: 'unmatched',
      title: '任务 task-2',
      since: null,
      waitingMs: null,
      ageUnknown: true,
    });
    expect(summary.items[0].detail).toBe('排队超过时限仍无人可领（pool）');
  });

  test('同一任务号重复产出不堆叠：收件箱里一份、投影里一条、计数 1', () => {
    const inbox = processUnmatchedInbox();
    inbox.publish([entry()], NOW);
    inbox.publish([entry({ detail: '没有任何 worker 可领：no_worker' })], NOW);
    // 一次写入里也只留一条（先到的为准）。
    inbox.publish([entry(), entry({ reason: 'pool' })], NOW);

    const summary = buildNeedsYouSummary({ now: NOW });

    expect(inbox.list()).toHaveLength(1);
    expect(summary.items.filter((item) => item.kind === 'unmatched')).toHaveLength(1);
    expect(summary.counts.unmatched).toBe(1);
  });

  test('显式入参优先：传数组以入参为准、传 null 明确没有（不读进程内那份）', () => {
    processUnmatchedInbox().publish([entry()], NOW);

    const explicit = buildNeedsYouSummary({ unmatched: [entry({ id: 'task-9', title: '别的任务（task-9）' })], now: NOW });
    expect(explicit.items.map((item) => item.id)).toEqual(['unmatched:task-9']);

    const none = buildNeedsYouSummary({ unmatched: null, now: NOW });
    expect(none.items).toEqual([]);
    expect(none.counts.unmatched).toBeUndefined();
  });

  test('没有失配条目时 counts 的键集仍是七类（不空出 unmatched 键）', () => {
    const summary = buildNeedsYouSummary({ now: NOW });

    expect(Object.keys(summary.counts).sort()).toStrictEqual([
      'atlas_block',
      'eval_loop',
      'mission_confirm',
      'requirement_gate',
      'task_approval',
      'task_question',
      'unmerged_delivery',
    ]);
    expect(summary.counts.unmatched).toBeUndefined();
  });

  test('缺任务 id 的条目不入列（id 与 action 参数都无从指向）', () => {
    const summary = buildNeedsYouSummary({ unmatched: [entry({ id: '' })], now: NOW });

    expect(summary.items).toEqual([]);
    expect(summary.counts.unmatched).toBeUndefined();
  });

  test('失配条目多起来时按类别保底：窗口里只留 8 条，counts 按全量', () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      entry({ id: `task-${index}`, since: NOW - (12 - index) * MINUTE, queuedMs: (12 - index) * MINUTE }),
    );

    const summary = buildNeedsYouSummary({ unmatched: many, now: NOW });

    expect(summary.items.filter((item) => item.kind === 'unmatched')).toHaveLength(8);
    expect(summary.counts.unmatched).toBe(12);
    // 等得最久的排在前面（窗口里取的是那 8 条）。
    expect(summary.items[0].id).toBe('unmatched:task-0');
    expect(summary.oldestWaitingMs).toBe(12 * MINUTE);
  });
});
