/**
 * 文件职责：会话复用决策器（core/dispatch/session-reuse.ts，SAC E14）的全分支单测 ——
 *   cold（prev 缺失）/ tail-growth（增量 > 头部 × 0.6）/ task-cap（已完结满 8）/ reuse，
 *   以及边界值：0.6 倍整（恰好等于阈值不 fork，超出 1 字符才 fork）、8 个任务整（满 8 fork，7 个复用）、
 *   判定次序（tail-growth 先于 task-cap）、常数导出值。
 * 输入：构造的决策输入（纯函数，无 IO、无时钟依赖 —— `now` 只按合同占位）。
 * 输出：jest 断言。
 * 禁止事项：不起进程、不读文件 —— 这里测的是纯判定，adapter 侧接线另有 wake-adapter.test.ts。
 */

import {
  FORK_TAIL_RATIO,
  MAX_TASKS_PER_SESSION,
  decideSessionReuse,
  type PrevSessionInfo,
} from '../session-reuse';

/** 一份「可以复用」的基准输入：prev 在、增量小、任务数没满 —— 期望 reuse。 */
const REUSABLE_INPUT = {
  prev: { sessionId: 'sess-1', tasksDone: 2, approxChars: 12_000 },
  incomingBriefChars: 1_500,
  coldStartChars: 20_000,
  now: 1_000,
} as const;

describe('会话复用决策器（SAC E14）', () => {
  test('常数导出：FORK_TAIL_RATIO=0.6、MAX_TASKS_PER_SESSION=8（量纲与调法见常数注释）', () => {
    expect(FORK_TAIL_RATIO).toBe(0.6);
    expect(MAX_TASKS_PER_SESSION).toBe(8);
  });

  test('判定 1：prev 缺失 ⇒ cold（第一单 / 登记被抹后的必然路径）', () => {
    expect(decideSessionReuse({ ...REUSABLE_INPUT, prev: undefined })).toEqual({ action: 'cold' });
    // prev 键整个不给也一样（可选字段）。
    const { prev: _prev, ...withoutPrev } = REUSABLE_INPUT;
    expect(decideSessionReuse(withoutPrev)).toEqual({ action: 'cold' });
  });

  test('判定 3：增量 > 头部 × 0.6 ⇒ fork（tail-growth）', () => {
    // 20000 × 0.6 = 12000（float64 下恰为整）：12001 已越界。
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, incomingBriefChars: 12_001 })
    ).toEqual({ action: 'fork', reason: 'tail-growth' });
    // 头部不同量级同样成立（比值判据，不是绝对数）。
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, incomingBriefChars: 601, coldStartChars: 1_000 })
    ).toEqual({ action: 'fork', reason: 'tail-growth' });
  });

  test('边界值：增量恰为头部 × 0.6 整 ⇒ 不 fork（严格大于才判）', () => {
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, incomingBriefChars: 12_000 })
    ).toEqual({ action: 'reuse', sessionId: 'sess-1' });
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, incomingBriefChars: 600, coldStartChars: 1_000 })
    ).toEqual({ action: 'reuse', sessionId: 'sess-1' });
  });

  test('判定 4：已完结任务数满 8 ⇒ fork（task-cap）', () => {
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, prev: { ...REUSABLE_INPUT.prev, tasksDone: 8 } })
    ).toEqual({ action: 'fork', reason: 'task-cap' });
    // 满 8 之后即便增量很小也不复用（硬护栏，不看成本）。
    expect(
      decideSessionReuse({
        ...REUSABLE_INPUT,
        prev: { ...REUSABLE_INPUT.prev, tasksDone: 99 },
        incomingBriefChars: 10,
      })
    ).toEqual({ action: 'fork', reason: 'task-cap' });
  });

  test('边界值：已完结 7 个 ⇒ 仍复用（>= 才判，8 是第一个 fork 点）', () => {
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, prev: { ...REUSABLE_INPUT.prev, tasksDone: 7 } })
    ).toEqual({ action: 'reuse', sessionId: 'sess-1' });
  });

  test('判定次序：tail-growth 先于 task-cap（成本判据优先于护栏）', () => {
    expect(
      decideSessionReuse({
        ...REUSABLE_INPUT,
        prev: { ...REUSABLE_INPUT.prev, tasksDone: 8 },
        incomingBriefChars: 12_001,
      })
    ).toEqual({ action: 'fork', reason: 'tail-growth' });
  });

  test('判定 5：其余 ⇒ reuse（带会话 id 原样透传）', () => {
    expect(decideSessionReuse(REUSABLE_INPUT)).toEqual({ action: 'reuse', sessionId: 'sess-1' });
    // approxChars 不参与当前判定（启发式记账，留给 usage 升级后的输入）。
    expect(
      decideSessionReuse({ ...REUSABLE_INPUT, prev: { ...REUSABLE_INPUT.prev, approxChars: 999_999 } })
    ).toEqual({ action: 'reuse', sessionId: 'sess-1' });
  });

  test('PrevSessionInfo 形状对齐：sessionId / tasksDone / approxChars 三个只读字段', () => {
    const prev: PrevSessionInfo = { sessionId: 's', tasksDone: 0, approxChars: 0 };
    expect(Object.keys(prev).sort()).toEqual(['approxChars', 'sessionId', 'tasksDone']);
  });
});
