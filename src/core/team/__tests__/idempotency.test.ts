/**
 * 文件职责：一句话建队**幂等账纯契约**的单测（@since task_1798860272026_1 · mission_1798860184562_1）。
 *
 * 输入：`src/core/team/idempotency.ts` 的纯函数与内存实现（无 IO、无 Node 依赖）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩纯函数 —— 作用域判定 / 淘汰口径 / 两态流转就是这里要钉的东西；
 *   2. 不在这里测落盘（那是 app/services/__tests__/team-idempotency-store.test.ts 的活）。
 */

import {
  TEAM_IDEMPOTENCY_MAX_RECORDS,
  TeamIdempotencyError,
  createInMemoryTeamIdempotencyLedger,
  evictTeamIdempotencyRecords,
  findTeamIdempotencyRecord,
  isSameTeamIdempotencyScope,
  normalizeTeamIdempotencyIntent,
  upsertTeamIdempotencyRecord,
  type TeamIdempotencyRecord,
  type TeamIdempotencyScope,
} from '../idempotency';

const INSTANCE_A = 'wsp_sandbox';
const INSTANCE_B = 'wsp_other';

/** 造一条记录（只填用例要关心的字段）。 */
function recordOf(
  scope: TeamIdempotencyScope,
  state: 'pending' | 'completed',
  order: number,
): TeamIdempotencyRecord {
  return {
    instanceId: scope.instanceId,
    idempotencyKey: scope.idempotencyKey,
    state,
    intent: { tool: 'stratix_team_bootstrap', goal: `目标 ${order}` },
    data: state === 'completed' ? { order } : null,
    startedAt: 1_000 + order,
    updatedAt: 1_000 + order,
  };
}

describe('建队幂等账 · 纯契约', () => {
  // ==========================================================================
  // 作用域：实例 id + 幂等键
  // ==========================================================================

  it('作用域：实例 id 不同 ⇒ 不是同一个键（跨实例不串回执）', () => {
    const a: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const b: TeamIdempotencyScope = { instanceId: INSTANCE_B, idempotencyKey: 'k1' };
    expect(isSameTeamIdempotencyScope(a, a)).toBe(true);
    expect(isSameTeamIdempotencyScope(a, b)).toBe(false);
  });

  it('作用域：键不同 ⇒ 不是同一个键', () => {
    const a: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const b: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k2' };
    expect(isSameTeamIdempotencyScope(a, b)).toBe(false);
  });

  it('查找：同作用域命中那一条；换实例查不到（记录带着自己的作用域）', () => {
    const scope: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const records = [recordOf(scope, 'completed', 1)];
    expect(findTeamIdempotencyRecord(records, scope)).not.toBeNull();
    expect(findTeamIdempotencyRecord(records, { instanceId: INSTANCE_B, idempotencyKey: 'k1' })).toBeNull();
  });

  it('并入：同作用域替换原位（不追加重复条），异作用域追加', () => {
    const a: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const b: TeamIdempotencyScope = { instanceId: INSTANCE_B, idempotencyKey: 'k1' };
    const first = recordOf(a, 'pending', 1);
    const updated = { ...first, state: 'completed' as const, data: { done: true } };
    const merged = upsertTeamIdempotencyRecord([first], updated);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.state).toBe('completed');

    const grown = upsertTeamIdempotencyRecord(merged, recordOf(b, 'pending', 2));
    expect(grown).toHaveLength(2);
  });

  // ==========================================================================
  // 淘汰口径：只淘汰已完成记录，未决记录一条都不丢
  // ==========================================================================

  it('淘汰：未超上限 ⇒ 一条不动', () => {
    const records = [recordOf({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, 'completed', 1)];
    expect(evictTeamIdempotencyRecords(records, 32)).toHaveLength(1);
  });

  it('淘汰：超上限 ⇒ 从最老开始丢**已完成**的；pending 一条都不丢', () => {
    const scope = (key: string): TeamIdempotencyScope => ({ instanceId: INSTANCE_A, idempotencyKey: key });
    const records = [
      recordOf(scope('old-done'), 'completed', 1),
      recordOf(scope('old-pending'), 'pending', 2),
      recordOf(scope('new-done'), 'completed', 3),
      recordOf(scope('new-pending'), 'pending', 4),
    ];
    const kept = evictTeamIdempotencyRecords(records, 2);
    expect(kept).toHaveLength(2);
    // 最老的已完成被淘汰；两条未决都还在。
    expect(kept.some((record) => record.idempotencyKey === 'old-done')).toBe(false);
    expect(kept.some((record) => record.idempotencyKey === 'old-pending')).toBe(true);
    expect(kept.some((record) => record.idempotencyKey === 'new-pending')).toBe(true);
  });

  it('淘汰：全是未决 ⇒ 宁可临时超限也不丢（丢一条 pending = 放行第二次建队）', () => {
    const records = Array.from({ length: 40 }, (_, index) => recordOf(
      { instanceId: INSTANCE_A, idempotencyKey: `k${index}` },
      'pending',
      index,
    ));
    const kept = evictTeamIdempotencyRecords(records, TEAM_IDEMPOTENCY_MAX_RECORDS);
    expect(kept).toHaveLength(40);
  });

  it('淘汰：32 条上限下，第 33 条挤掉最老的那条已完成记录', () => {
    const records = Array.from({ length: 33 }, (_, index) => recordOf(
      { instanceId: INSTANCE_A, idempotencyKey: `k${index}` },
      'completed',
      index,
    ));
    const kept = evictTeamIdempotencyRecords(records, TEAM_IDEMPOTENCY_MAX_RECORDS);
    expect(kept).toHaveLength(TEAM_IDEMPOTENCY_MAX_RECORDS);
    expect(kept.some((record) => record.idempotencyKey === 'k0')).toBe(false);
    expect(kept.some((record) => record.idempotencyKey === 'k32')).toBe(true);
  });

  // ==========================================================================
  // 意图归一
  // ==========================================================================

  it('意图：目标截断到上限（账本不是日志，不存整段长文）', () => {
    const normalized = normalizeTeamIdempotencyIntent({
      tool: 'stratix_team_bootstrap',
      goal: `  ${'x'.repeat(500)}  `,
    });
    expect(Array.from(normalized.goal)).toHaveLength(200);
    expect(normalized.tool).toBe('stratix_team_bootstrap');
  });

  // ==========================================================================
  // 内存账（进程级兜底实现）
  // ==========================================================================

  it('内存账：begin ⇒ pending 记录；finalize ⇒ completed 记录带着完整终回执', () => {
    const ledger = createInMemoryTeamIdempotencyLedger();
    const scope: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const begun = ledger.begin(scope, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    expect(begun.state).toBe('pending');
    expect(begun.data).toBeNull();
    expect(ledger.read(scope)?.state).toBe('pending');

    const finalized = ledger.finalize(scope, { mission_id: 'mission_1', program: { id: 'program_1' } });
    expect(finalized.state).toBe('completed');
    expect(finalized.data).toEqual({ mission_id: 'mission_1', program: { id: 'program_1' } });
    expect(ledger.read(scope)?.data).toEqual({ mission_id: 'mission_1', program: { id: 'program_1' } });
  });

  it('内存账：同作用域重复 begin ⇒ 抛（重复 begin 是调用方的 bug）', () => {
    const ledger = createInMemoryTeamIdempotencyLedger();
    const scope: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    ledger.begin(scope, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    expect(() => ledger.begin(scope, { tool: 'stratix_team_bootstrap', goal: '做点事' }))
      .toThrow(TeamIdempotencyError);
  });

  it('内存账：没 begin 就 finalize ⇒ 抛（终回执必须挂在一条未决记录上）', () => {
    const ledger = createInMemoryTeamIdempotencyLedger();
    expect(() => ledger.finalize({ instanceId: INSTANCE_A, idempotencyKey: 'k1' }, { ok: true }))
      .toThrow(TeamIdempotencyError);
  });

  it('内存账：实例隔离 —— 同一个键在另一个实例上查不到前一个实例的记录', () => {
    const ledger = createInMemoryTeamIdempotencyLedger();
    const a: TeamIdempotencyScope = { instanceId: INSTANCE_A, idempotencyKey: 'k1' };
    const b: TeamIdempotencyScope = { instanceId: INSTANCE_B, idempotencyKey: 'k1' };
    ledger.begin(a, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    expect(ledger.read(a)).not.toBeNull();
    expect(ledger.read(b)).toBeNull();
    // 另一个实例用同一个键 ⇒ 自己的记录（不串前一个实例的）。
    const begun = ledger.begin(b, { tool: 'stratix_team_bootstrap', goal: '做点事' });
    expect(begun.instanceId).toBe(INSTANCE_B);
  });
});
