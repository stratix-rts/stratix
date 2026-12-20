/**
 * 单测：**池容量门的「派单式 C−N」口径**（R4，task_1797792209647_9）——
 *   core/dispatch/match.ts 的 `poolCapacityLimitFor` / `poolGate` 与
 *   core/dispatch-policy/pull-reserve.ts 的读口 `pullReserveSlotsOf`。
 *
 * 口径（逐字钉住）：
 *   C = 池的总容量（`pools.*.concurrency`，口径不变）；N = 拉取保留槽数（缺省 1，可配 0 关闭）；
 *   **拉取式（pull）用满 C；派单式（push）只能用 C−N**（份额让位给保留槽）。
 * why 拉取式那一侧逐字不变：既有「池满 ⇒ 这一拍不派」的判据（core 的 `pool_full` 硬门，
 *   泵服务与 core 的单测都钉着它）判的是拉取式的活 —— 保留槽不得放松它。
 *
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：不 mock 策略 —— 这里跑的就是 core 的真实判据。
 */

import { parseCapabilityRecord, type CapabilityRecord } from '../../capability';
import {
  DEFAULT_PULL_RESERVE_SLOTS,
  defaultPolicy,
  pullReserveSlotsOf,
  type DispatchPolicy,
} from '../../dispatch-policy';
import { createQueuedTask } from '../../task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type CharacterTask } from '../../types';
import {
  matchTaskWorker,
  poolCapacityLimitFor,
  prepareTaskPools,
  type DispatchPoolState,
  type DispatchWorker,
  type MatchContext,
} from '../match';

const NOW = 5_000_000;
/** 入队早已过了认领宽限期（缺省 60 秒）—— 否则先撞 claim_grace，看不到池门。 */
const QUEUED_AT = NOW - 120_000;

/** 缺省策略：一个池（mini），concurrency 4。 */
function policyWith(patch: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { mini: { modelFamilies: ['mini'], concurrency: 4 } },
    priority: { default: ['mini'], byKind: {} },
    ...patch,
  };
}

/** 造一条真实形状的能力记录（A0 的 parseCapabilityRecord）。 */
function record(pool: string): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key: `openclaw+${pool}`,
    runtime: 'openclaw',
    model: pool,
    competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    pool,
  });
  if (!parsed) throw new Error('夹具记录不合法');
  return parsed;
}

/** 一条任务：`source` 决定它是拉取式（pull，待领池）还是派单式（push，角色直派）。 */
function task(id: string, source: 'pull' | 'push'): CharacterTask {
  return createQueuedTask({
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${id}\n\n正文`,
    createdAt: QUEUED_AT,
    source,
    pipeline: { stage: 'queued', attempts: 0 },
    family: 'code',
    difficulty: 'simple',
    labels: { kind: 'tests' },
  });
}

/** 一个池的运行态：capacity = 在办上限，inFlight = 在办数。 */
function poolState(capacity: number, inFlight: number): DispatchPoolState {
  return {
    capacity,
    inFlight,
    backoffUntil: 0,
    breakerUntil: 0,
    probeBusy: false,
    spent: 0,
    throttledUntil: 0,
  };
}

function context(patch: Partial<MatchContext> = {}): MatchContext {
  return {
    now: NOW,
    policy: policyWith(),
    tasks: [],
    missions: [],
    holds: new Map(),
    pools: { mini: poolState(4, 0) },
    knownPools: ['mini'],
    served: {},
    ...patch,
  };
}

function worker(pool: string): DispatchWorker {
  const capability = record(pool);
  return {
    id: `${capability.key}#0`,
    capabilityKey: capability.key,
    record: capability,
    pool,
    load: 0,
    lastWakeAt: null,
  };
}

/** 按当前上下文判一对（任务，worker）—— 不满足时给出原因，满足时给 'ok'。 */
function blockOf(target: CharacterTask, ctx: MatchContext): string {
  const candidate = worker('mini');
  const verdict = matchTaskWorker(
    target,
    candidate,
    ctx,
    prepareTaskPools(target, [candidate.record], ctx),
  );
  return verdict.ok ? 'ok' : verdict.block;
}

describe('拉取保留槽的读口（core/dispatch-policy/pull-reserve.ts）', () => {
  test('缺省 1；策略里写了以策略为准；运行期覆盖值优先（含显式 0 = 关闭）', () => {
    expect(DEFAULT_PULL_RESERVE_SLOTS).toBe(1);
    // 策略里没写 ⇒ 缺省 1。
    expect(pullReserveSlotsOf(defaultPolicy())).toBe(1);
    // 策略里写了 ⇒ 以策略为准。
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 3 }))).toBe(3);
    // 运行期覆盖值优先（服务层的配置面）。
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 3 }), 2)).toBe(2);
    // 显式 0 = 关闭保留（覆盖策略里的非 0）。
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 3 }), 0)).toBe(0);
    // 覆盖值给了 undefined ⇒ 回落策略 / 缺省。
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 2 }), undefined)).toBe(2);
  });

  test('非法值不猜：负数夹到 0（关闭保留）；非数回落缺省 1；小数向下取整', () => {
    expect(pullReserveSlotsOf(defaultPolicy(), -3)).toBe(0);
    expect(pullReserveSlotsOf(defaultPolicy(), Number.NaN)).toBe(1);
    expect(pullReserveSlotsOf(defaultPolicy(), 2.7)).toBe(2);
  });
});

describe('池容量门：派单式 C−N 口径（R4）', () => {
  test('尺子本身：拉取式用满 C；派单式只能用 C−N；池没配上限（0）= 不限', () => {
    expect(poolCapacityLimitFor(task('t1', 'pull'), 4, 1)).toBe(4);
    expect(poolCapacityLimitFor(task('t1', 'push'), 4, 1)).toBe(3);
    expect(poolCapacityLimitFor(task('t1', 'push'), 4, 0)).toBe(4);
    // 保留槽比池还大 ⇒ 派单式一个位都没有（0 = 恒挡，不是「不限」）。
    expect(poolCapacityLimitFor(task('t1', 'push'), 2, 5)).toBe(0);
    // 池不在策略里（capacity 0 = 不限）⇒ 两边都不限。
    expect(poolCapacityLimitFor(task('t1', 'pull'), 0, 1)).toBe(0);
    expect(poolCapacityLimitFor(task('t1', 'push'), 0, 1)).toBe(0);
  });

  test('缺省 1 生效：策略没写保留槽 ⇒ 派单式在办到 C−1 就被挡（pool_full）', () => {
    const ctx = context({ pools: { mini: poolState(4, 3) } });
    // 派单式：上限 C−1 = 3，在办 3 ⇒ 挡。
    expect(blockOf(task('t1', 'push'), ctx)).toBe('pool_full');
    // 在办 2 < 3 ⇒ 放行。
    const room = context({ pools: { mini: poolState(4, 2) } });
    expect(blockOf(task('t1', 'push'), room)).toBe('ok');
  });

  test('配 0 关闭保留：派单式的尺子逐字回到旧口径（上限 = C）', () => {
    const ctx = context({ pools: { mini: poolState(4, 3) }, pullReserveSlots: 0 });
    expect(blockOf(task('t1', 'push'), ctx)).toBe('ok');
    const full = context({ pools: { mini: poolState(4, 4) }, pullReserveSlots: 0 });
    expect(blockOf(task('t1', 'push'), full)).toBe('pool_full');
  });

  test('C−N 口径下池满仍能让位保留槽：派单式那把尺满了（inFlight = C−N），拉取式仍进得来', () => {
    // C = 4、N = 1 ⇒ 派单式上限 3；池在办 3（派单式那把尺已满）。
    const ctx = context({ pools: { mini: poolState(4, 3) } });
    // 拉取式用满 C ⇒ 4 > 3 ⇒ 保留槽还在，放行。
    expect(blockOf(task('t1', 'pull'), ctx)).toBe('ok');
    // 派单式同一刻进不来（份额已让位）。
    expect(blockOf(task('t1', 'push'), ctx)).toBe('pool_full');
  });

  test('拉取式那一侧逐字不变：在办到 C 就是 pool_full（保留槽不放松既有判据）', () => {
    const ctx = context({ pools: { mini: poolState(4, 4) } });
    expect(blockOf(task('t1', 'pull'), ctx)).toBe('pool_full');
    // 保留槽开着也一样（C 满就是满）。
    const room = context({ pools: { mini: poolState(4, 3) } });
    expect(blockOf(task('t1', 'pull'), room)).toBe('ok');
  });

  test('池没配上限（capacity 0 = 不限）⇒ 两边都不挡（沿用既有口径）', () => {
    const ctx = context({ pools: { mini: poolState(0, 9) } });
    expect(blockOf(task('t1', 'pull'), ctx)).toBe('ok');
    expect(blockOf(task('t1', 'push'), ctx)).toBe('ok');
  });

  test('保留槽 ≥ 池容量 ⇒ 派单式一个位都没有（恒挡 pool_full），拉取式照旧用满 C', () => {
    const ctx = context({ pools: { mini: poolState(1, 0) } });
    expect(blockOf(task('t1', 'push'), ctx)).toBe('pool_full');
    expect(blockOf(task('t1', 'pull'), ctx)).toBe('ok');
  });

  test('策略里写 pullReserveSlots 也生效（副驾改策略即可，不用改代码）', () => {
    const ctx = context({
      policy: policyWith({ pullReserveSlots: 2 }),
      pools: { mini: poolState(4, 2) },
    });
    // 派单式上限 = 4−2 = 2，在办 2 ⇒ 挡。
    expect(blockOf(task('t1', 'push'), ctx)).toBe('pool_full');
    // 拉取式用满 4 ⇒ 放行。
    expect(blockOf(task('t1', 'pull'), ctx)).toBe('ok');
  });
});
