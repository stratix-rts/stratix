/**
 * 单测：调度泵的匹配（core/dispatch/match.ts，SAC B05）—— 纯函数，不起 store、不碰总线。
 * 覆盖（SPEC 验收点名）：五类不满足各一例（档位 / 模态 / 标签 / 互斥 / 没空位，外加池不可用）、
 *   得分排序确定、`tierFloor` 与模态用的是 A0 / A2 的真实数据结构（策略走 defaultPolicy + 真实形状，
 *   能力记录走 parseCapabilityRecord，互斥原样走 A1 的 pullCandidateExclusion）；
 *   评审任务的实现者模型族排除（SAC FIX3 · F-11：同族评审被拒 / 异族放行）。
 */

import { parseCapabilityRecord, type CapabilityRecord } from '../../capability';
import { DEFAULT_TIER_FLOOR, defaultPolicy, type DispatchPolicy } from '../../dispatch-policy';
import {
  BUDGET_RESERVE_FRACTION,
  IDLE_FULL_MS,
  MATCH_WEIGHTS,
  effectivePoolOrder,
  matchStage,
  matchTaskWorker,
  poolHintIsHard,
  prepareTaskPools,
  rankWorkersForTask,
  taskIsNamedFor,
  universalBlock,
  type DispatchPoolState,
  type DispatchWorker,
  type MatchContext,
} from '../match';
import { createQueuedTask, type WakeTicketHold } from '../../task';
import {
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionView,
  type TaskStatus,
} from '../../types';

const NOW = 5_000_000;

/** 入队早已过了认领宽限期（缺省 60 秒）—— 除非某个用例专门测宽限窗口。 */
const QUEUED_AT = NOW - 120_000;

/** 缺省策略：两个池（mini 在前）、cheapest-first、A2 的缺省档位下限。 */
function policyWith(patch: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { mini: { modelFamilies: ['mini'], concurrency: 4 }, pro: { modelFamilies: ['pro'], concurrency: 2 } },
    priority: { default: ['mini', 'pro'], byKind: {} },
    ...patch,
  };
}

/** 造一条真实形状的能力记录（A0 的 parseCapabilityRecord：键 = `<通道>+<模型>`，池 = 模型名）。 */
function record(pool: string, patch: Record<string, unknown> = {}): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key: `openclaw+${pool}`,
    runtime: 'openclaw',
    model: pool,
    competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    pool,
    ...patch,
  });
  if (!parsed) throw new Error(`夹具记录不合法：${pool}`);
  return parsed;
}

/** 一条缺省的拉取式任务：code / simple、类别 tests。 */
function task(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return createQueuedTask({
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${id}\n\n正文`,
    createdAt: QUEUED_AT,
    source: 'pull',
    pipeline: { stage: 'queued', attempts: 0 },
    family: 'code',
    difficulty: 'simple',
    labels: { kind: 'tests' },
    ...patch,
  });
}

/** 带写范围合同的任务补丁（与 A1 的认领测试同一句）。 */
function scope(allowedPaths: string[]): Partial<CharacterTask> {
  return {
    workspace: { baseRef: 'origin/master', delivery: { allowedPaths, forbiddenPaths: [], verificationCommands: [] } },
  };
}

/** 把任务摆到 running（认领记录按真实迁移的形状补齐）。 */
function running(task: CharacterTask, workerId: string): CharacterTask {
  const status: TaskStatus = 'running';
  return {
    ...task,
    status,
    startedAt: QUEUED_AT + 1,
    claim: { workerId, epoch: 1, claimedAt: QUEUED_AT + 1, leaseUntil: NOW + 60_000 },
    pipeline: { stage: 'implementing', attempts: 1 },
  };
}

function mission(id: string, patch: Partial<MissionView> = {}): MissionView {
  return { id, title: id, phase: 'pending', unitIds: [], createdAt: 1, ...patch };
}

function hold(taskId: string, heldFor: string): [string, WakeTicketHold] {
  return [taskId, { taskId, heldFor, holdUntil: NOW + 30_000 }];
}

/** 一个开着的池（capacity = 在办上限）。 */
function openPool(capacity: number): DispatchPoolState {
  return {
    capacity,
    inFlight: 0,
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
    pools: { mini: openPool(4), pro: openPool(2) },
    knownPools: ['mini', 'pro'],
    served: {},
    ...patch,
  };
}

function worker(pool: string, patch: Partial<DispatchWorker> = {}): DispatchWorker {
  const capability = record(pool);
  return {
    id: `${capability.key}#0`,
    capabilityKey: capability.key,
    record: capability,
    pool,
    load: 0,
    lastWakeAt: null,
    ...patch,
  };
}

/**
 * 按当前上下文判一对（任务，worker）—— 不满足时断言原因。
 * `records` 是登记表（算首选池用）：缺省只有这个 worker 一条记录；要测「首选池另有其人」的用例把整张表传进来。
 */
function blockOf(
  target: CharacterTask,
  candidate: DispatchWorker,
  ctx: MatchContext = context(),
  records: CapabilityRecord[] = [candidate.record]
): string {
  const verdict = matchTaskWorker(target, candidate, ctx, prepareTaskPools(target, records, ctx));
  return verdict.ok ? 'ok' : verdict.block;
}

describe('调度泵匹配：可领', () => {
  test('基线：档位够、模态齐、标签满足、不互斥、有空位、池开着 ⇒ 可领', () => {
    const ctx = context();
    const verdict = matchTaskWorker(task('t1'), worker('mini'), ctx, prepareTaskPools(task('t1'), [record('mini')], ctx));
    expect(verdict).toEqual({
      ok: true,
      // 池排第一 + 标签不契合（记录没带 kind:tests）+ 档位高出一档 + 池全空 + 从没叫过。
      score: { pool: 1, label: 0, fit: 0.5, load: 1, idle: 1, total: 0.7, poolRank: 0, servedRatio: 0 },
      requireReview: false,
    });
  });

  test('档位：策略 tierFloor（A2 的真实字段）说 hard 只给 hard 档 ⇒ medium 档的 worker 不够', () => {
    // 缺省下限来自 A2 的 DEFAULT_TIER_FLOOR，不是本切片另写的一份。
    expect(DEFAULT_TIER_FLOOR.hard).toEqual(['hard']);
    expect(blockOf(task('t1', { difficulty: 'hard' }), worker('mini'))).toBe('tier_insufficient');
    // 策略把 medium 的下限收窄到只要 medium ⇒ hard 档的 worker 反而进不来（下限是白名单，不是「越高越好」）。
    const narrow = context({ policy: policyWith({ tierFloor: { ...DEFAULT_TIER_FLOOR, medium: ['medium'] } }) });
    const strong = worker('mini', { record: record('mini', { competence: { code: 'hard' } }) });
    expect(blockOf(task('t1', { difficulty: 'medium' }), strong, narrow)).toBe('tier_insufficient');
    // 任务的族没评测过（unknown）只能领 simple。
    expect(blockOf(task('t1'), worker('mini', { record: record('mini', { competence: {} }) }))).toBe('ok');
    expect(blockOf(task('t1', { difficulty: 'medium' }), worker('mini', { record: record('mini', { competence: {} }) }))).toBe(
      'tier_insufficient'
    );
  });

  test('档位：没标 family / difficulty 的任务不过档位门（入队工具的口径是缺省不标）', () => {
    const unmarked = task('t1', { family: undefined, difficulty: undefined });
    const verdict = matchTaskWorker(
      unmarked,
      worker('mini', { record: record('mini', { competence: {} }) }),
      context(),
      prepareTaskPools(unmarked, [record('mini')], context())
    );
    // 没标族就没有「未知档」可言 —— 不因此强制评审。
    expect(verdict).toMatchObject({ ok: true, requireReview: false });
  });

  test('模态：worker 没声明具备 ⇒ modality_missing（A0 的 hasModality：只声明工具没授权 = 不具备）', () => {
    const target = task('t1', { needs: ['vision'] });
    expect(blockOf(target, worker('mini'))).toBe('modality_missing');
    const ungranted = worker('mini', { record: record('mini', { modalities: { vision: { native: false, viaTool: 'see' } } }) });
    expect(blockOf(target, ungranted)).toBe('modality_missing');
    const native = worker('mini', { record: record('mini', { modalities: { vision: { native: true } } }) });
    expect(blockOf(target, native)).toBe('ok');
  });

  test('模态：具备但所在的池在退避 / 熔断中 ⇒ modality_unavailable', () => {
    const target = task('t1', { needs: ['vision'] });
    const native = worker('mini', { record: record('mini', { modalities: { vision: { native: true } } }) });
    expect(blockOf(target, native, context({ pools: { mini: { ...openPool(4), backoffUntil: NOW + 1000 }, pro: openPool(2) } }))).toBe(
      'modality_unavailable'
    );
    expect(blockOf(target, native, context({ pools: { mini: { ...openPool(4), breakerUntil: NOW + 1000 }, pro: openPool(2) } }))).toBe(
      'modality_unavailable'
    );
    // 退避已到期（时刻相等）⇒ 通道算通。
    expect(blockOf(target, native, context({ pools: { mini: { ...openPool(4), backoffUntil: NOW }, pro: openPool(2) } }))).toBe('ok');
  });

  test('标签：requires 不是 worker 标签的子集 ⇒ label_unmet；excludes 与 worker 标签相交 ⇒ label_excluded', () => {
    const ts = worker('mini', { record: record('mini', { labels: ['lang:ts'] }) });
    expect(blockOf(task('t1', { labels: { kind: 'tests', requires: ['lang:ts'] } }), ts)).toBe('ok');
    expect(blockOf(task('t1', { labels: { kind: 'tests', requires: ['lang:go'] } }), ts)).toBe('label_unmet');
    expect(blockOf(task('t1', { labels: { kind: 'tests', excludes: ['lang:ts'] } }), ts)).toBe('label_excluded');
    expect(blockOf(task('t1', { labels: { kind: 'tests', excludes: ['lang:go'] } }), ts)).toBe('ok');
  });

  test('互斥：复用 A1 的排除判法 —— 与在办任务写范围重叠 ⇒ scope_conflict', () => {
    const ctx = context({ tasks: [running(task('run', scope(['src/app'])), 'openclaw+mini#0')] });
    expect(blockOf(task('t1', scope(['src/app/services'])), worker('mini'), ctx)).toBe('scope_conflict');
    // 不重叠的范围照常可领。
    expect(blockOf(task('t2', scope(['docs'])), worker('mini'), ctx)).toBe('ok');
  });

  test('互斥：别的 worker 的唤醒票把任务点作首选（软预留没过）⇒ held_for_other；持票人自己可领', () => {
    const target = task('t1');
    const ctx = context({ holds: new Map([hold('t1', 'openclaw+mini#1')]) });
    expect(blockOf(target, worker('mini'), ctx)).toBe('held_for_other');
    const holder = worker('mini', { id: 'openclaw+mini#1' });
    expect(blockOf(target, holder, ctx)).toBe('ok');
  });

  test('互斥：任务挂的编组任务依赖未满足 ⇒ dependency_unmet（判据原样来自 task-engine）', () => {
    const target = task('t1', { missionId: 'm2' });
    const missions = [mission('m2', { dependsOn: ['m1'] }), mission('m1', { phase: 'running' })];
    const ctx = context({ missions });
    const verdict = matchTaskWorker(target, worker('mini'), ctx, prepareTaskPools(target, [record('mini')], ctx));
    expect(verdict).toMatchObject({ ok: false, block: 'dependency_unmet' });
  });

  test('没空位：这个并发位已有在办（或没消费的票）⇒ worker_busy', () => {
    expect(blockOf(task('t1'), worker('mini', { load: 1 }))).toBe('worker_busy');
  });

  test('池不可用：在办到上限 / 退避中 / 熔断冷却中 / 半开名额被占 / 唤醒节流中', () => {
    const poolsOf = (mini: Partial<DispatchPoolState>): MatchContext =>
      context({ pools: { mini: { ...openPool(2), ...mini }, pro: openPool(2) } });
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ inFlight: 2 }))).toBe('pool_full');
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ backoffUntil: NOW + 1 }))).toBe('pool_backoff');
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ breakerUntil: NOW + 1 }))).toBe('pool_breaker_open');
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ probeBusy: true }))).toBe('pool_half_open');
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ throttledUntil: NOW + 1 }))).toBe('pool_throttled');
    // 上限为 0 的策略池（没写 concurrency 以外的约束时不拦）与已到期的事实都不拦。
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ capacity: 0, inFlight: 5 }))).toBe('ok');
    expect(blockOf(task('t1'), worker('mini'), poolsOf({ backoffUntil: NOW }))).toBe('ok');
  });

  test('池不可用：预算用尽 ⇒ pool_budget；只剩保留份额 ⇒ 只放 reserveFor 点名的活', () => {
    const policy = policyWith({ budgets: { mini: { perHour: 1000, reserveFor: ['feature', 'medium'] } } });
    const spent = (tokens: number): MatchContext =>
      context({ policy, pools: { mini: { ...openPool(4), spent: tokens }, pro: openPool(2) } });
    expect(blockOf(task('t1'), worker('mini'), spent(1000))).toBe('pool_budget');
    expect(blockOf(task('t1'), worker('mini'), spent(1000 - 1000 * BUDGET_RESERVE_FRACTION))).toBe('pool_budget_reserved');
    expect(blockOf(task('t1'), worker('mini'), spent(1000 - 1000 * BUDGET_RESERVE_FRACTION - 1))).toBe('ok');
    // 点名的活（类别或难度命中）在保留份额里照常可领。
    expect(blockOf(task('t1', { labels: { kind: 'feature' } }), worker('mini'), spent(999))).toBe('ok');
    // 难度 medium 的任务：worker 的 medium 档够（A2 缺省下限 medium = [medium, hard]），保留份额里也放行。
    expect(blockOf(task('t1', { difficulty: 'medium' }), worker('mini'), spent(999))).toBe('ok');
    expect(taskIsNamedFor({ difficulty: 'medium' }, ['feature', 'medium'])).toBe(true);
  });

  test('池不可用：保留池只给 onlyFor 点名的活；poolHint 是硬约束时别的池不领', () => {
    const reserved = context({ policy: policyWith({ reserve: { pro: { onlyFor: ['feature'] } } }) });
    expect(blockOf(task('t1'), worker('pro'), reserved)).toBe('pool_reserved');
    expect(blockOf(task('t1', { labels: { kind: 'feature' } }), worker('pro'), reserved)).toBe('ok');

    const hinted = task('t1', { poolHint: ['pro'] });
    expect(blockOf(hinted, worker('mini'), context())).toBe('ok');
    expect(poolHintIsHard(hinted, policyWith())).toBe(false);
    expect(poolHintIsHard(hinted, policyWith({ respectPoolHint: true }))).toBe(true);
    expect(poolHintIsHard(hinted, policyWith({ balance: 'manual' }))).toBe(true);
    expect(blockOf(hinted, worker('mini'), context({ policy: policyWith({ respectPoolHint: true }) }))).toBe('pool_hint');
  });

  test('认领宽限：入队不到 claimGraceMs 时只有首选池能领，首选池这会儿满了也不给后位池', () => {
    const fresh = task('t1', { createdAt: NOW - 10_000 });
    const ctx = context({ pools: { mini: { ...openPool(2), inFlight: 2 }, pro: openPool(2) } });
    const registry = [record('mini'), record('pro')];
    expect(prepareTaskPools(fresh, registry, ctx).firstChoice).toBe('mini');
    expect(blockOf(fresh, worker('pro'), ctx, registry)).toBe('claim_grace');
    expect(blockOf(fresh, worker('mini'), ctx, registry)).toBe('pool_full');
    // 首选池结构上就不可用（没档位够的记录）⇒ 首选池顺延到 pro，pro 立刻可领。
    const hard = task('t2', { createdAt: NOW - 10_000, difficulty: 'hard' });
    const strong = worker('pro', { record: record('pro', { competence: { code: 'hard' } }) });
    expect(blockOf(hard, strong, ctx, [record('mini'), strong.record])).toBe('ok');
    // weighted 分摊下各池平级，没有宽限窗口。
    expect(blockOf(fresh, worker('pro'), context({ policy: policyWith({ balance: 'weighted' }) }))).toBe('ok');
  });

  test('调用方给过的排除结论（exclusions）与逐 worker 重算结论一致', () => {
    const target = task('t1', scope(['src/app']));
    const ctx = context({ tasks: [running(task('run', scope(['src/app/x'])), 'openclaw+mini#0')] });
    const withCache = { ...ctx, exclusions: new Map([[target.id, 'scope_conflict' as const]]) };
    expect(blockOf(target, worker('mini'), withCache)).toBe('scope_conflict');
    expect(blockOf(target, worker('mini'), ctx)).toBe('scope_conflict');
  });
});

describe('调度泵匹配：评审任务的实现者族排除（SAC FIX3 · F-11）', () => {
  test('评审任务记了实现者的族：同族池的 worker 被拒（family_conflict），异族池放行', () => {
    const target = task('r1', { labels: { kind: 'review' }, reviewOf: { family: 'mini' } });
    expect(blockOf(target, worker('mini'))).toBe('family_conflict');
    expect(blockOf(target, worker('pro'), context(), [record('pro')])).toBe('ok');
  });

  test('实现者只记池：族由策略里该池的 modelFamilies 给 —— 同池被拒、异族放行；池不在策略里判不出族 ⇒ 不排除', () => {
    const byPool = task('r1', { labels: { kind: 'review' }, reviewOf: { pool: 'mini' } });
    expect(blockOf(byPool, worker('mini'))).toBe('family_conflict');
    expect(blockOf(byPool, worker('pro'), context(), [record('pro')])).toBe('ok');
    expect(blockOf(task('r1', { labels: { kind: 'review' }, reviewOf: { pool: 'nope' } }), worker('mini'))).toBe('ok');
  });

  test('family 与 pool 都记 ⇒ 两处族都计入排除', () => {
    const both = task('r1', { labels: { kind: 'review' }, reviewOf: { family: 'pro', pool: 'mini' } });
    expect(blockOf(both, worker('mini'))).toBe('family_conflict');
    expect(blockOf(both, worker('pro'), context(), [record('pro')])).toBe('family_conflict');
  });

  test('只对记了实现者的评审任务生效：非评审任务带了 reviewOf 不排除；评审任务没记实现者也不排除', () => {
    expect(blockOf(task('t1', { reviewOf: { family: 'mini' } }), worker('mini'))).toBe('ok');
    expect(blockOf(task('r1', { labels: { kind: 'review' } }), worker('mini'))).toBe('ok');
    expect(blockOf(task('r1', { labels: { kind: 'review' }, reviewOf: {} }), worker('mini'))).toBe('ok');
  });

  test('首选池也躲着族冲突走：同族池对不上 ⇒ 首选顺延到异族池；只剩同族池 ⇒ 没有首选', () => {
    const target = task('r1', { labels: { kind: 'review' }, reviewOf: { family: 'mini' } });
    const registry = [record('mini'), record('pro')];
    expect(prepareTaskPools(target, registry, context()).firstChoice).toBe('pro');
    expect(prepareTaskPools(target, [record('mini')], context()).firstChoice).toBeUndefined();
    // 与档位门同一道（第 2 道）：门号一致。
    expect(matchStage('family_conflict')).toBe(matchStage('tier_insufficient'));
  });

  test('pool 必填（FIX4b · R3-08）：缺 pool 的记录不属于任何池 ⇒ 不进任何首选池判定（不再回退「记录键当隐式池」）', () => {
    const poolLess = record('ghostless', { key: 'openclaw+ghostless', pool: undefined });
    // 旧行为会拿记录键 ghostless 当隐式池、给它出首选；现在它谁都不属于 ⇒ 只有它时没有首选。
    expect(prepareTaskPools(task('t1'), [poolLess, record('mini')], context()).firstChoice).toBe('mini');
    expect(prepareTaskPools(task('t1'), [poolLess], context()).firstChoice).toBeUndefined();
    // 评审任务的族排除同口径：缺 pool 判不出评审族 ⇒ 不排除（可选中与否仍由池归属决定）。
    const review = task('r1', { labels: { kind: 'review' }, reviewOf: { family: 'mini' } });
    expect(prepareTaskPools(review, [poolLess, record('pro')], context()).firstChoice).toBe('pro');
  });
});

describe('调度泵匹配：得分与排序', () => {
  test('分项得分：标签契合、档位刚好够、从没叫过 ⇒ 排在同类前位（加权和按 MATCH_WEIGHTS）', () => {
    const ctx = context();
    const target = task('t1');
    const exact = worker('mini', {
      record: record('mini', { competence: { code: 'simple' }, labels: ['kind:tests'] }),
    });
    const over = worker('mini', {
      id: 'openclaw+mini#1',
      record: record('mini', { labels: ['kind:docs'] }),
      lastWakeAt: NOW - IDLE_FULL_MS / 2,
    });
    const { eligible } = rankWorkersForTask(target, [over, exact], ctx, prepareTaskPools(target, [exact.record, over.record], ctx));
    expect(eligible.map((item) => item.worker.id)).toEqual(['openclaw+mini#0', 'openclaw+mini#1']);
    // 精确档：池 0.3 + 标签 0.2 + 刚好够 0.2 + 负载 0.15 + 最久没用 0.15 = 1。
    expect(eligible[0].score.total).toBeCloseTo(1, 6);
    // 高一档扣一半、半分钟前叫过算一半：0.3 + 0 + 0.1 + 0.15 + 0.075。
    expect(eligible[1].score.total).toBeCloseTo(
      0.3 + MATCH_WEIGHTS.fit * 0.5 + MATCH_WEIGHTS.load + MATCH_WEIGHTS.idle * 0.5,
      6
    );
  });

  test('cheapest-first：池次序是主键 —— 后位池各项再好也排在首位的池后面', () => {
    const ctx = context();
    const target = task('t1');
    const mini = worker('mini', { lastWakeAt: NOW - 1 });
    const pro = worker('pro', { record: record('pro', { competence: { code: 'simple' }, labels: ['kind:tests'] }) });
    const records = [mini.record, pro.record];
    const { eligible, verdicts } = rankWorkersForTask(target, [pro, mini], ctx, prepareTaskPools(target, records, ctx));
    expect(eligible.map((item) => [item.worker.id, item.score.poolRank])).toEqual([
      ['openclaw+mini#0', 0],
      ['openclaw+pro#0', 1],
    ]);
    expect(verdicts.every((item) => item.verdict.ok)).toBe(true);
    // 入参次序打乱，结论不变。
    const again = rankWorkersForTask(target, [mini, pro], ctx, prepareTaskPools(target, records, ctx));
    expect(again.eligible).toEqual(eligible);
  });

  test('weighted：按 weights 分摊 —— 「已派 / 权重」最小的池先轮到', () => {
    const policy = policyWith({ balance: 'weighted', weights: { mini: 1, pro: 3 } });
    const target = task('t1');
    const mini = worker('mini');
    const pro = worker('pro');
    const records = [mini.record, pro.record];
    const orderOf = (served: Record<string, number>): string[] => {
      const { eligible } = rankWorkersForTask(target, [mini, pro], context({ policy, served }), prepareTaskPools(target, records, context({ policy, served })));
      return eligible.map((item) => item.worker.pool);
    };
    // 都没派过 ⇒ 权重大的先（它迟早要接三倍的量）。
    expect(orderOf({ mini: 0, pro: 0 })).toEqual(['pro', 'mini']);
    expect(orderOf({ mini: 1, pro: 3 })).toEqual(['pro', 'mini']);
    // pro 超出了自己的份额 ⇒ mini 先。
    expect(orderOf({ mini: 1, pro: 4 })).toEqual(['mini', 'pro']);
  });

  test('负载最低：分项看的是所在池的空闲率（在办 3 / 上限 4 ⇒ 0.25）', () => {
    const busy = context({ pools: { mini: { ...openPool(4), inFlight: 3 }, pro: openPool(2) } });
    const target = task('t1');
    const mini = worker('mini');
    const { eligible } = rankWorkersForTask(target, [mini], busy, prepareTaskPools(target, [mini.record], busy));
    expect(eligible[0].score.load).toBeCloseTo(0.25, 6);
  });

  test('未知档的 worker 可领 simple，但 requireReview = true', () => {
    const ctx = context();
    const target = task('t1');
    const unknown = worker('mini', { record: record('mini', { competence: {} }) });
    const { eligible } = rankWorkersForTask(target, [unknown], ctx, prepareTaskPools(target, [unknown.record], ctx));
    expect(eligible[0].requireReview).toBe(true);
  });

  test('没人可领时原因记在最靠后的那道人人都没过得去的门上', () => {
    const v = (id: string, block: Parameters<typeof matchStage>[0]) => ({
      worker: worker('mini', { id }),
      verdict: { ok: false as const, block, detail: '' },
    });
    // 甲档位不够（第 2 道门）、乙没空位（第 6 道门）⇒ 记「没空位」。
    expect(universalBlock([v('a', 'tier_insufficient'), v('b', 'worker_busy')])).toEqual({
      block: 'worker_busy',
      blocks: ['worker_busy'],
    });
    // 甲档位不够、乙没模态 ⇒ 记「没模态」（档位够的那个没有模态）。
    expect(universalBlock([v('a', 'tier_insufficient'), v('b', 'modality_missing')])).toEqual({
      block: 'modality_missing',
      blocks: ['modality_missing'],
    });
    // 同一道门上几条原因都留着，按判的次序排。
    expect(universalBlock([v('a', 'label_excluded'), v('b', 'label_unmet'), v('c', 'label_unmet')])).toEqual({
      block: 'label_unmet',
      blocks: ['label_unmet', 'label_excluded'],
    });
    expect(universalBlock([])).toEqual({ block: 'no_worker', blocks: ['no_worker'] });
    expect(matchStage('worker_busy')).toBeGreaterThan(matchStage('tier_insufficient'));
  });
});

describe('调度泵匹配：有效池次序', () => {
  test('poolHint 排最前，接策略的 priority（byKind 没列的类别走 default），没排到的池按码位序垫底', () => {
    const policy = policyWith({
      priority: { default: ['pro', 'mini'], byKind: { docs: ['mini'] } },
    });
    expect(effectivePoolOrder(task('t1', { poolHint: ['pro'] }), policy, ['mini', 'pro', 'zeta'])).toEqual(['pro', 'mini', 'zeta']);
    expect(effectivePoolOrder(task('t1', { labels: { kind: 'docs' } }), policy, ['mini', 'pro'])).toEqual(['mini', 'pro']);
    expect(effectivePoolOrder(task('t1'), policyWith({ respectPoolHint: true }), ['mini', 'pro'])).toEqual(['mini', 'pro']);
    expect(effectivePoolOrder(task('t1', { poolHint: ['pro'] }), policyWith({ respectPoolHint: true }), ['mini', 'pro'])).toEqual(['pro']);
  });

  test('onlyFor / reserveFor 点名看任务类别名或难度名', () => {
    expect(taskIsNamedFor(task('t1'), ['tests'])).toBe(true);
    expect(taskIsNamedFor(task('t1'), ['simple'])).toBe(true);
    expect(taskIsNamedFor(task('t1'), ['feature'])).toBe(false);
  });

  test('首选池 = 结构上开放且有能力对得上的第一个池（这会儿满不满不影响）', () => {
    const target = task('t1', { difficulty: 'hard' });
    const ctx = context({ pools: { mini: { ...openPool(2), inFlight: 2 }, pro: openPool(2) } });
    expect(prepareTaskPools(target, [record('mini'), record('pro', { competence: { code: 'hard' } })], ctx).firstChoice).toBe('pro');
    // 保留池对这条任务不开放 ⇒ 跳过它。
    const reserved = context({ policy: policyWith({ reserve: { pro: { onlyFor: ['feature'] } } }) });
    expect(prepareTaskPools(target, [record('pro', { competence: { code: 'hard' } })], reserved).firstChoice).toBeUndefined();
  });
});
