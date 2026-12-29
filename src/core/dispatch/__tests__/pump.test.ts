/**
 * 单测：调度泵的决策（core/dispatch/pump.ts，SAC B05）—— 纯函数，不起 store、不碰总线。
 * 覆盖（SPEC 验收点名）：K 条互不互斥；claimGrace 窗口内低优先池不领；保留池只给指定类；
 *   预算用尽停派；首选加两条备选；软预留与 A1 票台对照；池的退避与半开；摘要计数；
 *   无人可领的原因（SAC FIX2 · F-22：只认持续性原因，瞬态门一律不计）；leader 租约的判法。
 */

import { parseCapabilityRecord, type CapabilityRecord } from '../../capability';
import { DEFAULT_TIER_FLOOR, defaultPolicy, type DispatchPolicy } from '../../dispatch-policy';
import { createQueuedTask, createWakeTicketTable, WAKE_TICKET_HOLD_MS } from '../../task';
import {
  DEFAULT_PUMP_TUNING,
  MAX_PLANS_PER_TICK,
  MAX_UNMATCHED_REPORT,
  advancePoolRuntime,
  backoffMsFor,
  decide,
  holdsOfPumpTickets,
  isTransientMatchBlock,
  TRANSIENT_MATCH_BLOCKS,
  judgeLeaderLease,
  leaderLeaseTtlMs,
  nextLeaderLease,
  parseLeaderLease,
  poolCapacityOf,
  poolChannelsOf,
  workerGroupsOf,
  type DispatchPumpEvent,
  type PoolRuntime,
  type PumpBreakerChannel,
  type PumpBreakerSnapshot,
  type PumpState,
  type PumpTicket,
  type PumpTuning,
  type WakePlan,
} from '../pump';
import type { MatchBlock } from '../match';
import { pullWriteScopesOverlap } from '../../task';
import {
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionView,
  type TaskStatus,
} from '../../types';

const T0 = 5_000_000;

/** 入队早已过了认领宽限期与 unmatchedTimeoutMs 之前的一个时刻：缺省入队 5 分钟前。 */
function task(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return createQueuedTask({
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${id}\n\n正文`,
    createdAt: T0 - 5 * 60_000,
    source: 'pull',
    pipeline: { stage: 'queued', attempts: 0 },
    family: 'code',
    difficulty: 'simple',
    labels: { kind: 'tests' },
    ...patch,
  });
}

function scope(allowedPaths: string[]): Partial<CharacterTask> {
  return {
    workspace: { baseRef: 'origin/master', delivery: { allowedPaths, forbiddenPaths: [], verificationCommands: [] } },
  };
}

/** 把任务摆到 running（认领记录按真实迁移的形状补齐）。 */
function running(item: CharacterTask, workerId: string): CharacterTask {
  const status: TaskStatus = 'running';
  return {
    ...item,
    status,
    startedAt: T0 - 1,
    claim: { workerId, epoch: 1, claimedAt: T0 - 1, leaseUntil: T0 + 60_000 },
    pipeline: { stage: 'implementing', attempts: 1 },
  };
}

function mission(id: string, patch: Partial<MissionView> = {}): MissionView {
  return { id, title: id, phase: 'pending', unitIds: [], createdAt: 1, ...patch };
}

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

/** 缺省策略：两个池，mini 在前。 */
function policyWith(patch: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { mini: { modelFamilies: ['mini'], concurrency: 4 }, pro: { modelFamilies: ['pro'], concurrency: 2 } },
    priority: { default: ['mini', 'pro'], byKind: {} },
    ...patch,
  };
}

/** 缺省登记表：mini 两个并发位、pro 一个。 */
const REGISTRY: CapabilityRecord[] = [record('mini', { concurrency: 2 }), record('pro')];

function state(patch: Partial<PumpState> = {}): PumpState {
  return { tasks: [], registry: REGISTRY, policy: policyWith(), ...patch };
}

/** 熔断器读口快照：openclaw 这条通道的状态。 */
function breaker(view: Partial<PumpBreakerChannel['view']> = {}): PumpBreakerSnapshot {
  return {
    now: T0,
    channels: [{ key: 'openclaw', kinds: ['openclaw'], view: { status: 'closed', cooldownUntil: 0, failures: 0, generation: 0, ...view } }],
  };
}

const ids = (plans: readonly WakePlan[]): string[] => plans.map((plan) => plan.taskId);
const workersOf = (plans: readonly WakePlan[]): string[] => plans.map((plan) => plan.worker.id);

describe('调度泵决策：一拍叫醒谁', () => {
  test('基线：一条可领的任务 ⇒ 一条计划，叫首选池里最前面的空位；拍内副作用记进下一拍的运行态', () => {
    const decision = decide(state({ tasks: [task('t1')] }), T0);
    expect(decision.plans).toEqual([
      {
        taskId: 't1',
        alternatives: [],
        hints: ['t1'],
        worker: { id: 'openclaw+mini#0', capabilityKey: 'openclaw+mini', pool: 'mini' },
        probe: false,
        requireReview: false,
        score: 0.7,
      },
    ]);
    expect(decision.summary).toEqual({
      queued: 1,
      considered: 1,
      workers: 3,
      freeWorkers: 2,
      candidates: 1,
      plans: 1,
      alternatives: 0,
      ticketed: 0,
      blocked: {},
      unmatched: 0,
      invalidWorkers: 0,
    });
    expect(decision.unmatched).toEqual([]);
    expect(decision.pools.mini).toMatchObject({ phase: 'closed', lastWakeAt: T0, dispatched: 1 });
    expect(decision.pools.pro).toMatchObject({ phase: 'closed', lastWakeAt: null, dispatched: 0 });
    expect(decision.workerWakeAt).toEqual({ 'openclaw+mini#0': T0 });
    expect(decision.poolViews.find((view) => view.pool === 'mini')).toMatchObject({ status: 'closed', planned: 1, inFlight: 1 });
  });

  test('同一个并发位不叫第二次：mini 只有两个位，第三条任务轮到 pro；在办任务占着位', () => {
    const busy = running(task('busy'), 'openclaw+mini#0');
    const decision = decide(state({ tasks: [busy, task('t1'), task('t2'), task('t3')] }), T0);
    expect(workersOf(decision.plans)).toEqual(['openclaw+mini#1', 'openclaw+pro#0']);
    expect(ids(decision.plans)).toEqual(['t1', 't2']);
    // 第三条：有能力的 worker 都没空位 ⇒ 不再出计划，只能当成先醒的那个的备选。
    expect(decision.summary.blocked).toEqual({});
    expect(decision.summary.alternatives).toBe(1);
    expect(decision.summary.freeWorkers).toBe(0);
  });

  test('K 条互不互斥：写范围互相重叠的任务一拍只出一条，其余的留给后面的拍', () => {
    const tasks = [
      task('a1', scope(['src/a'])),
      task('a2', scope(['src/a/deep'])),
      task('b', scope(['src/b'])),
      task('a3', scope(['src'])),
      task('c', scope(['docs/c'])),
    ];
    const decision = decide(state({ tasks }), T0);
    expect(ids(decision.plans)).toEqual(['a1', 'b', 'c']);
    expect(decision.summary.blocked).toEqual({ mutual_exclusion: 2 });
    for (const plan of decision.plans) {
      for (const other of decision.plans) {
        if (plan.taskId === other.taskId) continue;
        const left = tasks.find((item) => item.id === plan.taskId)?.workspace?.delivery;
        const right = tasks.find((item) => item.id === other.taskId)?.workspace?.delivery;
        expect(left && right ? pullWriteScopesOverlap(left, right) : null).toBe(false);
      }
    }
    // 下一拍：a1 已被领走在办 ⇒ a2 / a3 由 A1 的排除判法挡下（scope_conflict）。
    const claimed = [running(tasks[0], 'openclaw+mini#0'), running(tasks[2], 'openclaw+mini#1'), running(tasks[4], 'openclaw+pro#0')];
    const next = decide(state({ tasks: [...claimed, tasks[1], tasks[3]], pools: decision.pools, workerWakeAt: decision.workerWakeAt }), T0 + 10_000);
    expect(next.plans).toEqual([]);
    expect(next.summary.blocked).toEqual({ scope_conflict: 2 });
  });

  test('一拍最多 K 条（maxPlansPerTick）：多出来的可领任务被点作备选或记 plan_cap', () => {
    expect(MAX_PLANS_PER_TICK).toBe(8);
    const many = Array.from({ length: 12 }, (_, index) => task(`t${String(index).padStart(2, '0')}`, scope([`src/${index}`])));
    const wide = [record('mini', { concurrency: 8 }), record('pro', { concurrency: 8 })];
    const decision = decide(
      state({ tasks: many, registry: wide, policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 8 }, pro: { modelFamilies: ['pro'], concurrency: 8 } } }) }),
      T0
    );
    expect(decision.plans).toHaveLength(8);
    expect(decision.summary.candidates).toBe(12);
    // 剩下 4 条对已成交的 worker 可领，只是这一拍的名额用完了 ⇒ 被点作备选（一条任务一拍只点一次）。
    expect(decision.summary.alternatives).toBe(4);
    expect(decision.summary.blocked).toEqual({});
    expect(ids(decision.plans)).toEqual(['t00', 't01', 't02', 't03', 't04', 't05', 't06', 't07']);
    expect(decision.plans.map((plan) => plan.alternatives)).toEqual([['t08', 't09'], ['t10', 't11'], [], [], [], [], [], []]);
    // 账要平：看过的 = 计划 + 备选 + 已点名 + 各条规则挡下的。
    const blocked = Object.values(decision.summary.blocked).reduce((sum, value) => sum + value, 0);
    expect(decision.summary.considered).toBe(decision.summary.plans + decision.summary.alternatives + decision.summary.ticketed + blocked);
  });

  test('计划按（任务优先级，入队时间）排：P0 的后入队也排在前', () => {
    const late = task('late', { priority: 'P0', createdAt: T0 - 1000, ...scope(['src/late']) });
    const early = task('early', { priority: 'P2', ...scope(['src/early']) });
    const decision = decide(state({ tasks: [early, late] }), T0);
    expect(ids(decision.plans)).toEqual(['late', 'early']);
  });
});

describe('调度泵决策：备选', () => {
  test('首选 + 两条备选：对这个 worker 可领、按排队次序、与本拍已点名的任务互不互斥', () => {
    const tasks = [
      task('t1', scope(['src/one'])),
      task('t2', scope(['src/two'])),
      task('t3', scope(['src/three'])),
      task('t4', scope(['src/four'])),
    ];
    const decision = decide(state({ tasks, registry: [record('mini')] }), T0);
    expect(decision.plans).toHaveLength(1);
    expect(decision.plans[0].alternatives).toEqual(['t2', 't3']);
    expect(decision.plans[0].hints).toEqual(['t1', 't2', 't3']);
    expect(decision.summary.alternatives).toBe(2);
    // 第四条没被点上（备选只要两条）⇒ 记没空位。
    expect(decision.summary.blocked).toEqual({ worker_busy: 1 });
  });

  test('备选要对同一个 worker 可领：档位不够的不点；与已点名的任务互斥的不点', () => {
    const tasks = [
      task('t1', scope(['src/one'])),
      task('t2', { difficulty: 'hard', ...scope(['src/two']) }),
      task('t2b', scope(['src/one/inner'])),
      task('t3', scope(['src/three'])),
    ];
    const decision = decide(state({ tasks, registry: [record('mini')] }), T0);
    expect(decision.plans[0].alternatives).toEqual(['t3']);
    expect(decision.summary.blocked).toEqual({ tier_insufficient: 1, mutual_exclusion: 1 });
  });

  test('多个计划共用一批任务时一条任务一拍只点一次', () => {
    const tasks = [task('t1', scope(['a'])), task('t2', scope(['b'])), task('t3', scope(['c'])), task('t4', scope(['d']))];
    const decision = decide(state({ tasks }), T0);
    expect(ids(decision.plans)).toEqual(['t1', 't2', 't3']);
    expect(decision.plans.map((plan) => plan.alternatives)).toEqual([['t4'], [], []]);
  });
});

describe('调度泵决策：策略门（SPEC 验收点名）', () => {
  test('claimGrace 窗口内低优先池不领：首选池满了也等，窗口过了才轮到后位池', () => {
    const fresh = [task('t1', { createdAt: T0 - 10_000 }), running(task('busy1'), 'openclaw+mini#0'), running(task('busy2'), 'openclaw+mini#1')];
    const inside = decide(state({ tasks: fresh }), T0);
    expect(inside.plans).toEqual([]);
    // 首选池的两个位都在办（记「没空位」）；后位池被宽限窗口拦着（claim_grace）⇒ 这一拍谁也不叫。
    expect(inside.summary.blocked).toEqual({ worker_busy: 1 });
    const after = decide(state({ tasks: [task('t1', { createdAt: T0 - 70_000 }), fresh[1], fresh[2]] }), T0);
    expect(workersOf(after.plans)).toEqual(['openclaw+pro#0']);
    // 对照：没有宽限窗口（claimGraceMs = 0）时后位池立刻接手。
    const noGrace = decide(state({ tasks: fresh, policy: policyWith({ claimGraceMs: 0 }) }), T0);
    expect(workersOf(noGrace.plans)).toEqual(['openclaw+pro#0']);
    // 窗口内首选池有空位 ⇒ 立刻领，不用等。
    const free = decide(state({ tasks: [task('t1', { createdAt: T0 - 10_000 })] }), T0);
    expect(workersOf(free.plans)).toEqual(['openclaw+mini#0']);
  });

  test('保留池只给指定类：别的活在这个池上无人可领，等太久记 unmatched（原因 = 池）', () => {
    const policy = policyWith({ reserve: { mini: { onlyFor: ['feature'] }, pro: { onlyFor: ['review'] } } });
    const waited = T0 - 11 * 60_000;
    const tests = decide(state({ tasks: [task('t1', { createdAt: waited })], policy }), T0);
    expect(tests.plans).toEqual([]);
    expect(tests.summary.blocked).toEqual({ pool_reserved: 1 });
    expect(tests.unmatched).toEqual([
      { taskId: 't1', queuedMs: 11 * 60_000, reason: 'pool', blocks: ['pool_reserved'], detail: '没有任何 worker 可领：pool_reserved' },
    ]);
    expect(decide(state({ tasks: [task('t1', { labels: { kind: 'feature' } })], policy }), T0).plans).toHaveLength(1);
    // 没等够 unmatchedTimeoutMs 的只是被挡下，不进 unmatched。
    const recent = decide(state({ tasks: [task('t1', { createdAt: T0 - 60_000 })], policy }), T0);
    expect(recent.unmatched).toEqual([]);
    expect(recent.summary.blocked).toEqual({ pool_reserved: 1 });
  });

  test('预算用尽停派：本小时花完 ⇒ pool_budget，等太久记 unmatched（原因 = 池）；别的池照常', () => {
    const policy = policyWith({ budgets: { mini: { perHour: 1000 } } });
    const onlyMini = [record('mini')];
    const stopped = decide(
      state({ tasks: [task('t1', { createdAt: T0 - 11 * 60_000 })], registry: onlyMini, policy, spend: { mini: 1000 } }),
      T0
    );
    expect(stopped.plans).toEqual([]);
    expect(stopped.summary.blocked).toEqual({ pool_budget: 1 });
    expect(stopped.unmatched.map((item) => [item.reason, item.blocks])).toEqual([['pool', ['pool_budget']]]);
    expect(stopped.poolViews[0]).toMatchObject({ spent: 1000, perHour: 1000, planned: 0 });
    // 没花完 / 没给花费数据（缺省）= 照常派。
    expect(decide(state({ tasks: [task('t1')], registry: onlyMini, policy, spend: { mini: 999 } }), T0).plans).toHaveLength(1);
    expect(decide(state({ tasks: [task('t1')], registry: onlyMini, policy }), T0).plans).toHaveLength(1);
    // mini 用尽、pro 没设预算 ⇒ pro 接手（第二条成了它的备选）。
    const fallback = decide(state({ tasks: [task('t1'), task('t2')], policy, spend: { mini: 1000 } }), T0);
    expect(fallback.plans.map((plan) => [plan.taskId, plan.worker.pool, plan.alternatives])).toEqual([['t1', 'pro', ['t2']]]);
  });

  test('评审任务的实现者族排除：同族池无人可领，等太久记 unmatched（原因 = family）；异族池照常派', () => {
    const waited = T0 - 11 * 60_000;
    const review = task('rev', { createdAt: waited, labels: { kind: 'review' }, reviewOf: { family: 'mini' } });
    // 只有同族池：候选全被 family_conflict 挡下 —— 它由任务与策略决定、不会自己清（持续性原因），照报。
    const sameFamily = decide(state({ tasks: [review], registry: [record('mini')] }), T0);
    expect(sameFamily.plans).toEqual([]);
    expect(sameFamily.summary.blocked).toEqual({ family_conflict: 1 });
    expect(sameFamily.unmatched).toEqual([
      { taskId: 'rev', queuedMs: 11 * 60_000, reason: 'family', blocks: ['family_conflict'], detail: '没有任何 worker 可领：family_conflict' },
    ]);
    // 有异族池 ⇒ 照常派给异族 worker，不报 unmatched。
    const crossFamily = decide(state({ tasks: [review], registry: [record('mini'), record('pro')] }), T0);
    expect(crossFamily.plans).toHaveLength(1);
    expect(crossFamily.plans[0]).toMatchObject({ taskId: 'rev', worker: { pool: 'pro' } });
    expect(crossFamily.unmatched).toEqual([]);
  });

  test('weighted 分摊：按 weights 把任务摊给各池（已派 / 权重小的先轮到）', () => {
    const policy = policyWith({
      balance: 'weighted',
      weights: { mini: 1, pro: 3 },
      pools: { mini: { modelFamilies: ['mini'], concurrency: 8 }, pro: { modelFamilies: ['pro'], concurrency: 8 } },
    });
    const wide = [record('mini', { concurrency: 8 }), record('pro', { concurrency: 8 })];
    const tasks = Array.from({ length: 8 }, (_, index) => task(`t${index}`, scope([`src/${index}`])));
    const decision = decide(state({ tasks, registry: wide, policy }), T0);
    // 每步取「已派 / 权重」最小的：并列时按池优先级（权重大的在前）。
    expect(decision.plans.map((plan) => plan.worker.pool)).toEqual(['pro', 'mini', 'pro', 'pro', 'pro', 'mini', 'pro', 'pro']);
    expect(decision.pools).toMatchObject({ mini: { dispatched: 2 }, pro: { dispatched: 6 } });
  });

  test('poolHint 是硬约束（respectPoolHint）：只从点名的池里叫', () => {
    const hinted = [task('t1', { poolHint: ['pro'] }), task('t2', { poolHint: ['nope'] })];
    const decision = decide(state({ tasks: hinted, policy: policyWith({ respectPoolHint: true }) }), T0);
    expect(workersOf(decision.plans)).toEqual(['openclaw+pro#0']);
    expect(decision.summary.blocked).toEqual({ pool_hint: 1 });
  });

  test('非钉死任务改道候选永不含 kimi：按 minimax > dsh > glm 回退，standard 全满则排队', () => {
    const pools: DispatchPolicy['pools'] = {
      minimax: { modelFamilies: ['minimax'], concurrency: 1 },
      dsh: { modelFamilies: ['glm'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
      kimi: { modelFamilies: ['kimi'], concurrency: 1 },
    };
    const policy = policyWith({
      pools,
      priority: { default: ['minimax', 'dsh', 'glm', 'kimi'], byKind: {} },
    });
    const registry = [record('minimax'), record('dsh'), record('glm'), record('kimi')];
    const busy = (pool: string): CharacterTask => running(task(`busy-${pool}`), `openclaw+${pool}#0`);

    const minimaxFull = decide(
      state({ tasks: [busy('minimax'), task('ordinary')], registry, policy }),
      T0,
    );
    expect(minimaxFull.plans.map((plan) => plan.worker.pool)).toEqual(['dsh']);

    const dshFull = decide(
      state({ tasks: [busy('minimax'), busy('dsh'), task('ordinary')], registry, policy }),
      T0,
    );
    expect(dshFull.plans.map((plan) => plan.worker.pool)).toEqual(['glm']);

    const standardFull = decide(
      state({
        tasks: [
          busy('minimax'),
          busy('dsh'),
          busy('glm'),
          task('waiting', { createdAt: T0 - 700_000 }),
        ],
        registry,
        policy,
      }),
      T0,
    );
    expect(standardFull.plans).toEqual([]);
    expect(standardFull.unmatched).toEqual([]);
    expect(standardFull.poolViews.find((view) => view.pool === 'kimi')).toMatchObject({ inFlight: 0, planned: 0 });
  });

  test('钉死 kimi 任务在 kimi 满时排队不改道，kimi 有空位后才派给 kimi', () => {
    const pools: DispatchPolicy['pools'] = {
      minimax: { modelFamilies: ['minimax'], concurrency: 1 },
      dsh: { modelFamilies: ['glm'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
      kimi: { modelFamilies: ['kimi'], concurrency: 1 },
    };
    const policy = policyWith({
      pools,
      priority: { default: ['minimax', 'dsh', 'glm', 'kimi'], byKind: {} },
    });
    const registry = [record('minimax'), record('dsh'), record('glm'), record('kimi')];
    const pinned = task('pinned-kimi', { poolHint: ['kimi'], createdAt: T0 - 700_000 });
    const waiting = decide(
      state({
        tasks: [running(task('busy-kimi'), 'openclaw+kimi#0'), pinned],
        registry,
        policy,
      }),
      T0,
    );
    expect(waiting.plans).toEqual([]);
    expect(waiting.summary.blocked).toEqual({ pool_hint: 1 });
    expect(waiting.unmatched).toEqual([]);

    const available = decide(state({ tasks: [pinned], registry, policy }), T0);
    expect(available.plans.map((plan) => plan.worker.pool)).toEqual(['kimi']);
  });

  test('看图评审可进 kimi；pools.kimi.usageClass=standard 时普通任务也可进 kimi', () => {
    const pools: DispatchPolicy['pools'] = {
      minimax: { modelFamilies: ['minimax'], concurrency: 1 },
      dsh: { modelFamilies: ['glm'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
      kimi: { modelFamilies: ['kimi'], concurrency: 1 },
    };
    const priority = { default: ['minimax', 'dsh', 'glm', 'kimi'], byKind: {} };
    const registry = [
      record('minimax'),
      record('dsh'),
      record('glm'),
      record('kimi', { modalities: { vision: { native: true } } }),
    ];
    const visualReview = task('visual-review', { labels: { kind: 'review' }, needs: ['vision'] });
    const review = decide(
      state({ tasks: [visualReview], registry, policy: policyWith({ pools, priority }) }),
      T0,
    );
    expect(review.plans.map((plan) => plan.worker.pool)).toEqual(['kimi']);

    const standard = policyWith({
      pools: { ...pools, kimi: { ...pools.kimi, usageClass: 'standard' } },
      priority: { default: ['kimi', 'minimax', 'dsh', 'glm'], byKind: {} },
    });
    const ordinary = decide(state({ tasks: [task('ordinary-kimi')], registry, policy: standard }), T0);
    expect(ordinary.plans.map((plan) => plan.worker.pool)).toEqual(['kimi']);
  });

  test('pools.dsh.usageClass=vision-review：普通任务跳过 dsh，看图评审按策略序落在 dsh', () => {
    const pools: DispatchPolicy['pools'] = {
      minimax: { modelFamilies: ['minimax'], concurrency: 1 },
      dsh: { modelFamilies: ['glm'], concurrency: 1, usageClass: 'vision-review' },
    };
    const policy = policyWith({ pools, priority: { default: ['dsh', 'minimax'], byKind: {} } });
    const modalities = { vision: { native: true } };
    const registry = [record('dsh', { modalities }), record('minimax', { modalities })];
    const ordinary = decide(state({ tasks: [task('ordinary')], registry, policy }), T0);
    expect(ordinary.plans.map((plan) => plan.worker.pool)).toEqual(['minimax']);

    const visualReview = task('visual-review', { labels: { kind: 'review' }, needs: ['vision'] });
    const review = decide(state({ tasks: [visualReview], registry, policy }), T0);
    expect(review.plans.map((plan) => plan.worker.pool)).toEqual(['dsh']);
  });

  test('池级唤醒节流：同一个池两次唤醒之间至少隔 poolWakeIntervalMs', () => {
    const one = [record('mini')];
    const tuning: PumpTuning = { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 9_000 };
    const first = decide(state({ tasks: [task('t1')], registry: one }), T0, tuning);
    expect(first.plans).toHaveLength(1);
    // 上一张票作废了（唤醒失败、票从日志里撤掉）⇒ 位子又空出来，但节流没过 ⇒ 这一拍不叫。
    const throttled = decide(
      state({ tasks: [task('t1')], registry: one, pools: first.pools, workerWakeAt: first.workerWakeAt }),
      T0 + 5_000,
      tuning
    );
    expect(throttled.plans).toEqual([]);
    expect(throttled.summary.blocked).toEqual({ pool_throttled: 1 });
    const later = decide(
      state({ tasks: [task('t1')], registry: one, pools: first.pools, workerWakeAt: first.workerWakeAt }),
      T0 + 9_000,
      tuning
    );
    expect(workersOf(later.plans)).toEqual(['openclaw+mini#0']);
  });

  test('每池唤醒间隔（SAC FIX3 · A2-5）：策略 pools.*.wakeIntervalMs 各自生效；没写的池回落全局可调项', () => {
    const tuning: PumpTuning = { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 9_000 };
    const policy = policyWith({
      respectPoolHint: true,
      pools: {
        mini: { modelFamilies: ['mini'], concurrency: 4, wakeIntervalMs: 1_000 },
        pro: { modelFamilies: ['pro'], concurrency: 2, wakeIntervalMs: 50_000 },
      },
    });
    const throttledOf = (decision: { poolViews: ReturnType<typeof decide>['poolViews'] }, name: string): number =>
      decision.poolViews.find((view) => view.pool === name)?.throttledUntil ?? -1;

    // 同一拍里两个池各派一条（各自的任务只点名自己的池）：拍后的池视图按各自的间隔节流
    // —— mini 1 秒、pro 50 秒，全局的 9 秒这两个池都不再用。
    const first = decide(
      state({ tasks: [task('t1', { poolHint: ['mini'] }), task('t2', { poolHint: ['pro'] })], policy }),
      T0,
      tuning
    );
    expect(ids(first.plans).sort()).toEqual(['t1', 't2']);
    expect(throttledOf(first, 'mini')).toBe(T0 + 1_000);
    expect(throttledOf(first, 'pro')).toBe(T0 + 50_000);

    // +2 秒逐池验行为：mini 的间隔（1 秒）已过 ⇒ 照常再叫；pro 的间隔（50 秒）没过 ⇒ 池门拦下
    // （登记表只留被测池的记录，blocked 才干净地落在 pool_throttled）。
    const againMini = decide(
      state({
        tasks: [task('t1', { poolHint: ['mini'] })],
        policy,
        registry: [record('mini')],
        pools: first.pools,
        workerWakeAt: first.workerWakeAt,
      }),
      T0 + 2_000,
      tuning
    );
    expect(ids(againMini.plans)).toEqual(['t1']);
    const againPro = decide(
      state({
        tasks: [task('t2', { poolHint: ['pro'] })],
        policy,
        registry: [record('pro')],
        pools: first.pools,
        workerWakeAt: first.workerWakeAt,
      }),
      T0 + 2_000,
      tuning
    );
    expect(againPro.plans).toEqual([]);
    expect(againPro.summary.blocked).toEqual({ pool_throttled: 1 });
    // 没派成的池节流不动：pro 的 throttledUntil 还是第一拍的 T0 + 50 秒。
    expect(throttledOf(againPro, 'pro')).toBe(T0 + 50_000);

    // 回落：同一个池删掉 wakeIntervalMs 再走一遍 ⇒ 用全局可调项（9 秒），+2 秒醒不了。
    const fallbackPolicy = policyWith({
      respectPoolHint: true,
      pools: {
        mini: { modelFamilies: ['mini'], concurrency: 4, wakeIntervalMs: 1_000 },
        pro: { modelFamilies: ['pro'], concurrency: 2 },
      },
    });
    const fbFirst = decide(
      state({ tasks: [task('t2', { poolHint: ['pro'] })], policy: fallbackPolicy, registry: [record('pro')] }),
      T0,
      tuning
    );
    expect(fbFirst.plans).toHaveLength(1);
    const fbAgain = decide(
      state({
        tasks: [task('t2', { poolHint: ['pro'] })],
        policy: fallbackPolicy,
        registry: [record('pro')],
        pools: fbFirst.pools,
        workerWakeAt: fbFirst.workerWakeAt,
      }),
      T0 + 2_000,
      tuning
    );
    expect(fbAgain.plans).toEqual([]);
    expect(fbAgain.summary.blocked).toEqual({ pool_throttled: 1 });
    expect(throttledOf(fbAgain, 'pro')).toBe(T0 + 9_000);
  });
});

describe('调度泵决策：唤醒票与软预留', () => {
  test('票据日志推出的软预留与 A1 票台的 listWakeTicketHolds 逐项相同', () => {
    let at = T0;
    let seq = 0;
    const table = createWakeTicketTable({ now: () => at, createId: (prefix) => `${prefix}-${++seq}`, createSecret: () => `s${seq}` });
    const issued = [
      table.issueWakeTicket({ workerId: 'w1', taskHints: ['t1', 't2'] }),
      table.issueWakeTicket({ workerId: 'w2', taskHints: ['t1', 't3'] }),
      table.issueWakeTicket({ workerId: 'w3', taskHints: ['t4'], ttlMs: 30_000 }),
    ];
    const tickets: PumpTicket[] = issued.map((ticket, index) => ({
      id: ticket.id,
      workerId: ['w1', 'w2', 'w3'][index],
      taskHints: [['t1', 't2'], ['t1', 't3'], ['t4']][index],
      issuedAt: T0,
      expiresAt: ticket.expiresAt,
    }));
    for (const offset of [0, 30_000, WAKE_TICKET_HOLD_MS - 1, WAKE_TICKET_HOLD_MS, 2 * WAKE_TICKET_HOLD_MS]) {
      at = T0 + offset;
      expect(holdsOfPumpTickets(tickets, at)).toEqual(table.listWakeTicketHolds());
    }
    // 同一条任务被两张票点作首选 ⇒ 先签发的说了算；短票的软预留随票过期。
    expect(holdsOfPumpTickets(tickets, T0).get('t1')?.heldFor).toBe('w1');
    expect(holdsOfPumpTickets(tickets, T0).get('t4')?.holdUntil).toBe(T0 + 30_000);
    // 已换成任务的票不再占着首选。
    const consumed = new Set([issued[0].id]);
    expect(holdsOfPumpTickets(tickets, T0, consumed).get('t1')?.heldFor).toBe('w2');
  });

  test('已签票的任务不重派、持票人的位子算占着；与它互斥的任务这一拍先不派', () => {
    const tasks = [task('t1', scope(['src/a'])), task('t2', scope(['src/a/x'])), task('t3', scope(['src/b']))];
    const tickets: PumpTicket[] = [{ id: 'wt-1', workerId: 'openclaw+mini#0', taskHints: ['t1'], issuedAt: T0 - 10_000, expiresAt: T0 + 600_000 }];
    const decision = decide(state({ tasks, tickets }), T0);
    expect(decision.plans.map((plan) => [plan.taskId, plan.worker.id])).toEqual([['t3', 'openclaw+mini#1']]);
    expect(decision.summary.ticketed).toBe(1);
    expect(decision.summary.blocked).toEqual({ mutual_exclusion: 1 });
    expect(decision.unmatched).toEqual([]);
    // 软预留 90 秒到期后（票还有效）：任务重新可派，持票人的位子仍占着 ⇒ 派给别的位子。
    const later = decide(state({ tasks, tickets }), T0 + WAKE_TICKET_HOLD_MS);
    expect(later.plans.map((plan) => [plan.taskId, plan.worker.id])).toEqual([
      ['t1', 'openclaw+mini#1'],
      ['t3', 'openclaw+pro#0'],
    ]);
    expect(later.summary.blocked).toEqual({ mutual_exclusion: 1 });
  });

  test('票过期或已被消费 ⇒ 不再占位', () => {
    const tickets: PumpTicket[] = [
      { id: 'wt-old', workerId: 'openclaw+mini#0', taskHints: ['t1'], issuedAt: T0 - 700_000, expiresAt: T0 - 100_000 },
      { id: 'wt-used', workerId: 'openclaw+mini#1', taskHints: ['t2'], issuedAt: T0 - 10_000, expiresAt: T0 + 600_000 },
    ];
    const claimed: CharacterTask = { ...running(task('t2'), 'someone-else'), claim: { workerId: 'someone-else', epoch: 1, claimedAt: T0 - 5_000, leaseUntil: T0 + 60_000, wakeTicketId: 'wt-used' } };
    const decision = decide(state({ tasks: [claimed, task('t1'), task('t3')], tickets }), T0);
    expect(workersOf(decision.plans)).toEqual(['openclaw+mini#0', 'openclaw+mini#1']);
    expect(decision.summary.ticketed).toBe(0);
  });
});

describe('调度泵决策：池的退避与半开', () => {
  const one = [record('mini')];

  test('退避：池的通道报了 429（熔断器 open、世代号变了）⇒ 退避 60 秒，退避中不派', () => {
    const cooling = breaker({ status: 'open', cooldownUntil: T0 + 30_000, failures: 1, generation: 1 });
    const first = decide(state({ tasks: [task('t1')], registry: one, breaker: cooling }), T0);
    expect(first.plans).toEqual([]);
    expect(first.summary.blocked).toEqual({ pool_backoff: 1 });
    expect(first.pools.mini).toMatchObject({ phase: 'backoff', backoffLevel: 1, backoffUntil: T0 + 60_000, lastErrorAt: T0 });
    expect(first.unmatched).toEqual([]);
    // 熔断器自己的冷却早于池退避结束：退避没到期照样不派。
    const stillBackoff = decide(state({ tasks: [task('t1')], registry: one, breaker: breaker({ generation: 1 }), pools: first.pools }), T0 + 40_000);
    expect(stillBackoff.plans).toEqual([]);
    expect(stillBackoff.summary.blocked).toEqual({ pool_backoff: 1 });
  });

  test('半开：退避期满放一个探活名额（probe = true），名额被占期间其余的等；探活窗口过了没再报错 ⇒ 恢复', () => {
    const tripped = breaker({ status: 'open', cooldownUntil: T0 + 30_000, generation: 1 });
    const first = decide(state({ tasks: [task('t1'), task('t2')], registry: one, breaker: tripped }), T0);
    const halfOpenAt = T0 + 60_000;
    const probe = decide(state({ tasks: [task('t1'), task('t2')], registry: one, breaker: breaker({ generation: 1 }), pools: first.pools }), halfOpenAt);
    expect(probe.plans).toHaveLength(1);
    expect(probe.plans[0]).toMatchObject({ taskId: 't1', probe: true, worker: { id: 'openclaw+mini#0' } });
    expect(probe.pools.mini).toMatchObject({ phase: 'half_open', backoffLevel: 1, probeStartedAt: halfOpenAt });
    expect(probe.poolViews[0]).toMatchObject({ status: 'half_open', probeBusy: true });

    // 名额被占、worker 没来领（票作废、位子空着）、通道还开着 ⇒ 窗口内别的任务进不来。
    const staleOpen = breaker({ status: 'open', generation: 1 });
    const busy = decide(
      state({ tasks: [task('t1'), task('t2')], registry: one, breaker: staleOpen, pools: probe.pools, workerWakeAt: probe.workerWakeAt }),
      halfOpenAt + 10_000
    );
    expect(busy.plans).toEqual([]);
    expect(busy.summary.blocked).toEqual({ pool_half_open: 2 });
    expect(busy.summary.ticketed).toBe(0);

    // 过了探活窗口（90 秒）没再报错 ⇒ 恢复：档位留着，池照常派活（不再算探活）。
    const recoveredAt = halfOpenAt + DEFAULT_PUMP_TUNING.probeWindowMs;
    const recovered = decide(
      state({ tasks: [task('t1'), task('t2')], registry: one, breaker: breaker({ generation: 1 }), pools: probe.pools, workerWakeAt: probe.workerWakeAt }),
      recoveredAt
    );
    expect(recovered.plans).toHaveLength(1);
    expect(recovered.plans[0].probe).toBe(false);
    expect(recovered.pools.mini).toMatchObject({ phase: 'closed', backoffLevel: 1, probeStartedAt: null });
  });

  test('半开探活成功（熔断器通道回到 closed）⇒ 立刻恢复；探活失败（又报错）⇒ 档位加一、退避翻倍', () => {
    const cooling = breaker({ status: 'open', cooldownUntil: T0 + 30_000, generation: 1 });
    const first = decide(state({ tasks: [task('t1')], registry: one, breaker: cooling }), T0);
    const open = breaker({ generation: 1 });
    const probe = decide(state({ tasks: [task('t1')], registry: one, breaker: open, pools: first.pools }), T0 + 60_000);
    expect(probe.plans[0].probe).toBe(true);

    const healed = decide(
      state({ tasks: [task('t1')], registry: one, breaker: breaker(), pools: probe.pools, workerWakeAt: probe.workerWakeAt }),
      T0 + 65_000
    );
    expect(healed.pools.mini).toMatchObject({ phase: 'closed', backoffLevel: 1, probeStartedAt: null });

    const failedAgain = decide(
      state({ tasks: [task('t1')], registry: one, breaker: breaker({ status: 'open', cooldownUntil: T0 + 200_000, failures: 2, generation: 2 }), pools: probe.pools, workerWakeAt: probe.workerWakeAt }),
      T0 + 70_000
    );
    expect(failedAgain.plans).toEqual([]);
    expect(failedAgain.pools.mini).toMatchObject({ phase: 'backoff', backoffLevel: 2, backoffUntil: T0 + 70_000 + 120_000 });
  });

  test('退避指数涨到 10 分钟封顶；连续 10 分钟没报错 ⇒ 档位清零；熔断器冷却没过的通道照拦', () => {
    expect([1, 2, 3, 4, 5, 6].map((level) => backoffMsFor(level))).toEqual([60_000, 120_000, 240_000, 480_000, 600_000, 600_000]);
    const tripped = (generation: number): PumpBreakerSnapshot => breaker({ status: 'open', cooldownUntil: T0, generation });
    let runtime: PoolRuntime | undefined;
    for (let generation = 1; generation <= 6; generation += 1) {
      runtime = advancePoolRuntime(runtime, tripped(generation).channels, T0);
      expect(runtime.backoffUntil).toBe(T0 + backoffMsFor(generation));
    }
    expect(runtime).toMatchObject({ phase: 'backoff', backoffLevel: 5 });
    const quiet = advancePoolRuntime(runtime, breaker({ generation: 6 }).channels, T0 + 11 * 60_000);
    expect(quiet).toMatchObject({ phase: 'closed', backoffLevel: 0, backoffUntil: 0 });

    // 池退避到期了，但熔断器那边还在冷却 ⇒ pool_breaker_open（复用熔断器的读口）。
    const cooling = breaker({ status: 'open', cooldownUntil: T0 + 300_000, generation: 3 });
    const first = decide(state({ tasks: [task('t1')], registry: one, breaker: cooling }), T0);
    const blocked = decide(state({ tasks: [task('t1')], registry: one, breaker: cooling, pools: first.pools }), T0 + 61_000);
    expect(blocked.plans).toEqual([]);
    expect(blocked.summary.blocked).toEqual({ pool_breaker_open: 1 });
    expect(blocked.poolViews[0]).toMatchObject({ status: 'half_open', probeBusy: false, breakerUntil: T0 + 300_000 });
  });

  test('池的通道按池内 worker 的 runtime 对上熔断器的 kinds；别的通道报错不牵连', () => {
    const groups = workerGroupsOf([record('mini'), record('pro', { key: 'codex+pro', runtime: 'codex' })]).groups;
    const channels: PumpBreakerChannel[] = [
      { key: 'codex', kinds: ['codex'], view: { status: 'closed', cooldownUntil: 0, failures: 0, generation: 0 } },
      { key: 'openclaw', kinds: ['openclaw', 'claude'], view: { status: 'open', cooldownUntil: T0 + 1000, failures: 1, generation: 1 } },
    ];
    expect(poolChannelsOf('mini', groups, channels).map((channel) => channel.key)).toEqual(['openclaw']);
    expect(poolChannelsOf('pro', groups, channels).map((channel) => channel.key)).toEqual(['codex']);
    // 只有 openclaw 报错 ⇒ mini 退避，pro 照常。
    const decision = decide(
      state({ tasks: [task('t1'), task('t2')], registry: [record('mini'), record('pro', { key: 'codex+pro', runtime: 'codex' })], breaker: { now: T0, channels } }),
      T0
    );
    expect(decision.plans.map((plan) => plan.worker.pool)).toEqual(['pro']);
    expect(decision.pools).toMatchObject({ mini: { phase: 'backoff', backoffLevel: 1 }, pro: { phase: 'closed' } });
  });

  test('零产出判死账达阈值 ⇒ 该车道本拍排除、别的池照常（排除≠挂起；未达阈值照旧）', () => {
    const channelsFor = (deaths: number): PumpBreakerChannel[] => [
      // mini 池的通道（openclaw）：零产出判死账 deaths 笔；pro 池的通道（codex）健康。
      { key: 'openclaw', kinds: ['openclaw'], view: { status: 'closed', cooldownUntil: 0, failures: 0, generation: 0, zeroOutputDeaths: deaths } },
      { key: 'codex', kinds: ['codex'], view: { status: 'closed', cooldownUntil: 0, failures: 0, generation: 0 } },
    ];
    const scenario = (deaths: number) =>
      decide(
        state({
          tasks: [task('t1'), task('t2')],
          registry: [record('mini'), record('pro', { key: 'codex+pro', runtime: 'codex', concurrency: 2 })],
          breaker: { now: T0, channels: channelsFor(deaths) },
        }),
        T0
      );

    // 未达阈值（2 < 3）⇒ 均衡照旧：mini 在前、照常接单。
    const below = scenario(2);
    expect(below.plans.map((plan) => plan.worker.pool)).toEqual(['mini', 'pro']);

    // 达阈值（3）⇒ mini 本拍排除（它没有退避、熔断也没开 —— 排除只来自零产出账），
    //   pro 照常接满；排除算瞬态门 ⇒ 不计 unmatched（车道能自己回岗，不报「无人可领」）。
    const reached = scenario(3);
    expect(reached.plans.map((plan) => plan.worker.pool)).toEqual(['pro', 'pro']);
    expect(reached.unmatched).toEqual([]);
    expect(reached.pools.mini).toMatchObject({ phase: 'closed', backoffLevel: 0 });
  });
});

describe('调度泵决策：无人可领', () => {
  test('原因写明是哪一条不满足：档位 / 模态 / 标签 / 池 / 没空位 / 互斥；等得最久的在前', () => {
    const old = (minutes: number): number => T0 - minutes * 60_000;
    const tasks = [
      task('tier', { difficulty: 'hard', createdAt: old(20) }),
      task('modality', { needs: ['vision'], createdAt: old(30) }),
      task('label', { labels: { kind: 'tests', requires: ['lang:rust'] }, createdAt: old(12) }),
      task('pool', { poolHint: ['ghost'] }),
      task('mutex', { missionId: 'child', createdAt: old(40) }),
      running(task('busy1'), 'openclaw+mini#0'),
      running(task('busy2'), 'openclaw+mini#1'),
      running(task('busy3'), 'openclaw+pro#0'),
      task('nobody', { createdAt: old(25) }),
    ];
    const decision = decide(
      state({ tasks, policy: policyWith({ respectPoolHint: true }), missions: [mission('child', { dependsOn: ['parent'] }), mission('parent')] }),
      T0
    );
    expect(decision.plans).toEqual([]);
    // `nobody` 不在列（SAC FIX2 · F-22）：它谁都能领，只是三个位子此刻都在办（worker_busy）——
    // 瞬态门不算「无人可领」；`blocked` 摘要里照旧记着它被挡下。
    expect(decision.unmatched.map((item) => [item.taskId, item.reason, item.blocks])).toEqual([
      ['mutex', 'mutex', ['dependency_unmet']],
      ['modality', 'modality', ['modality_missing']],
      ['tier', 'tier', ['tier_insufficient']],
      ['label', 'label', ['label_unmet']],
    ]);
    expect(decision.summary.blocked).toEqual({
      dependency_unmet: 1,
      modality_missing: 1,
      pool_hint: 1,
      tier_insufficient: 1,
      worker_busy: 1,
      label_unmet: 1,
    });
    expect(decision.summary.unmatched).toBe(4);
  });

  test('超过 unmatchedTimeoutMs 才算；上限 50 条', () => {
    expect(MAX_UNMATCHED_REPORT).toBe(50);
    const many = Array.from({ length: 60 }, (_, index) => task(`hard-${index}`, { difficulty: 'hard', createdAt: T0 - (index + 11) * 60_000 }));
    const decision = decide(state({ tasks: many }), T0);
    expect(decision.unmatched).toHaveLength(50);
    expect(decision.unmatched[0].taskId).toBe('hard-59');
    expect(decision.summary.unmatched).toBe(60);
    expect(decision.summary.considered).toBe(60);
    // 刚过线的不算。
    const edge = decide(state({ tasks: [task('edge', { difficulty: 'hard', createdAt: T0 - 600_000 })] }), T0);
    expect(edge.unmatched).toEqual([]);
  });

  test('登记表是空的 ⇒ no_worker（档位那道门）', () => {
    const decision = decide(state({ tasks: [task('t1', { createdAt: T0 - 700_000 })], registry: [] }), T0);
    expect(decision.summary.workers).toBe(0);
    expect(decision.summary.blocked).toEqual({ no_worker: 1 });
    expect(decision.unmatched[0]).toMatchObject({ reason: 'tier', blocks: ['no_worker'] });
  });

  // ---- SAC FIX2 · F-22：unmatched 只认持续性原因；瞬态门一律不计 ----

  /** 一个池的运行态（这几条用例要手动摆「此刻」的状态：退避中、熔断冷却、半开名额被占、刚叫醒过）。 */
  function pool(patch: Partial<PoolRuntime> = {}): PoolRuntime {
    return {
      lastWakeAt: null,
      phase: 'closed',
      backoffLevel: 0,
      backoffUntil: 0,
      probeStartedAt: null,
      lastErrorAt: null,
      generations: {},
      dispatched: 0,
      ...patch,
    };
  }

  test('F-22 反例（REVIEW2 实测场景）：单池 4 个并发位、20 条 11 分钟前入队的任务 ⇒ 一个都不报 unmatched', () => {
    const twenty = Array.from({ length: 20 }, (_, index) => task(`bulk-${String(index).padStart(2, '0')}`, { createdAt: T0 - 11 * 60_000 - index }));
    const single = [record('mini', { concurrency: 4 })];
    const narrow = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 4 } } });
    // 服务的缺省节流：池唤醒间隔 = 节拍（10 秒）的九成。
    const serviceTuning: PumpTuning = { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 9_000 };
    const throttled = decide(state({ tasks: twenty, registry: single, policy: narrow }), T0, serviceTuning);
    // 现象本身照旧（一拍一条是 B05 的明示取舍，REVIEW2 F-15 另记）：节流把这一拍压成一条，
    // 1 条计划 + 2 条备选之外全落在 pool_throttled，3 个位子空着。
    expect(throttled.plans).toHaveLength(1);
    expect(throttled.summary).toMatchObject({ plans: 1, blocked: { pool_throttled: 17 }, freeWorkers: 3 });
    // 修的是判据：入队早就过了 unmatchedTimeoutMs，可这是「有人能领，只是这一拍被节流」⇒ 不报。
    expect(throttled.summary.unmatched).toBe(0);
    expect(throttled.unmatched).toEqual([]);
    // 关掉节流：4 个位子都派上，其余被 pool_full 挡下 —— 池满同样是「此刻」，在办的做完就空出来。
    const unthrottled = decide(state({ tasks: twenty, registry: single, policy: narrow }), T0, {
      ...DEFAULT_PUMP_TUNING,
      poolWakeIntervalMs: 0,
    });
    expect(unthrottled.plans).toHaveLength(4);
    expect(unthrottled.summary.blocked).toEqual({ pool_full: 8 });
    expect(unthrottled.summary.freeWorkers).toBe(0);
    expect(unthrottled.summary.unmatched).toBe(0);
    expect(unthrottled.unmatched).toEqual([]);
    // 对照：同样这 20 条任务，登记表是空的（真的没人能领）⇒ 照报，一条不少。
    const nobody = decide(state({ tasks: twenty, registry: [] }), T0);
    expect(nobody.summary.blocked).toEqual({ no_worker: 20 });
    expect(nobody.summary.unmatched).toBe(20);
    expect(nobody.unmatched).toHaveLength(20);
  });

  test('F-22 瞬态门一条都不计 unmatched：退避 / 熔断冷却 / 半开名额被占 / 刚叫醒过 / 池满 / 通道此刻不通', () => {
    const old = task('old', { createdAt: T0 - 700_000 });
    const single = [record('mini')];
    // 服务缺省的池唤醒间隔（节拍的九成）——「刚叫醒过」那条要用它才看得到节流。
    const serviceTuning: PumpTuning = { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 9_000 };
    const cases: [string, Partial<PumpState>, string][] = [
      [
        'pool_backoff',
        { pools: { mini: pool({ phase: 'backoff', backoffLevel: 1, backoffUntil: T0 + 30_000, lastErrorAt: T0 - 30_000 }) } },
        'pool_backoff',
      ],
      [
        'pool_breaker_open',
        {
          pools: { mini: pool({ generations: { openclaw: 1 } }) },
          breaker: breaker({ status: 'open', cooldownUntil: T0 + 30_000, generation: 1 }),
        },
        'pool_breaker_open',
      ],
      ['pool_throttled', { pools: { mini: pool({ lastWakeAt: T0 - 1_000 }) } }, 'pool_throttled'],
    ];
    for (const [label, patch, block] of cases) {
      const decision = decide(state({ tasks: [old], registry: single, ...patch }), T0, serviceTuning);
      expect([label, decision.plans, decision.summary.blocked]).toEqual([label, [], { [block]: 1 }]);
      expect([label, decision.summary.unmatched, decision.unmatched]).toEqual([label, 0, []]);
    }
    // 半开：退避期满放出的探活名额还被占着、通道还开着 ⇒ 其余的记 pool_half_open（瞬态：名额一空就能领）。
    const tripped = breaker({ status: 'open', cooldownUntil: T0 + 30_000, generation: 1 });
    const first = decide(state({ tasks: [old], registry: single, breaker: tripped }), T0);
    const halfOpenAt = T0 + 60_000;
    const probing = decide(state({ tasks: [old], registry: single, breaker: breaker({ generation: 1 }), pools: first.pools }), halfOpenAt);
    expect(probing.plans[0]).toMatchObject({ taskId: 'old', probe: true });
    const probeBusy = decide(
      state({
        tasks: [old, task('next')],
        registry: single,
        breaker: breaker({ status: 'open', generation: 1 }),
        pools: probing.pools,
        workerWakeAt: probing.workerWakeAt,
      }),
      halfOpenAt + 10_000
    );
    expect(probeBusy.plans).toEqual([]);
    expect(probeBusy.summary.blocked).toEqual({ pool_half_open: 2 });
    expect(probeBusy.unmatched).toEqual([]);
    // 池满：两个位子都在办、策略上限也是 2 ⇒ 第三条被 pool_full 挡下。
    const two = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 2 } } });
    const full = decide(
      state({
        tasks: [running(task('a'), 'openclaw+mini#0'), running(task('b'), 'openclaw+mini#1'), old],
        registry: [record('mini', { concurrency: 2 })],
        policy: two,
      }),
      T0
    );
    expect(full.summary.blocked).toEqual({ pool_full: 1 });
    expect(full.unmatched).toEqual([]);
    // 并发位忙：位子数少于策略上限 ⇒ 记的是 worker_busy。
    const busy = decide(
      state({ tasks: [running(task('a'), 'openclaw+mini#0'), running(task('b'), 'openclaw+mini#1'), old], registry: [record('mini', { concurrency: 2 })] }),
      T0
    );
    expect(busy.summary.blocked).toEqual({ worker_busy: 1 });
    expect(busy.unmatched).toEqual([]);
    // 通道此刻不通：worker 具备 vision，但它所在的池在退避 ⇒ modality_unavailable。
    const seeing = task('see', { needs: ['vision'], createdAt: T0 - 700_000 });
    const down = decide(
      state({
        tasks: [seeing],
        registry: [record('mini', { modalities: { vision: { native: true } } })],
        pools: { mini: pool({ phase: 'backoff', backoffLevel: 1, backoffUntil: T0 + 30_000 }) },
      }),
      T0
    );
    expect(down.summary.blocked).toEqual({ modality_unavailable: 1 });
    expect(down.unmatched).toEqual([]);
    // 退避一清，同一条任务就派得出去 —— 这正是它不该被报成「无人可领」的理由。
    const recovered = decide(
      state({ tasks: [seeing], registry: [record('mini', { modalities: { vision: { native: true } } })] }),
      T0
    );
    expect(recovered.plans.map((plan) => plan.taskId)).toEqual(['see']);
  });

  test('F-22 同一道门上有工人只是被瞬态条件挡着 ⇒ 不报；原因全是持续性的才报', () => {
    const see = task('see', { needs: ['vision'], createdAt: T0 - 700_000 });
    const blind = record('mini');
    const seeing = record('pro', { modalities: { vision: { native: true } } });
    // 甲没声明 vision（持续性）、乙具备但所在的池在退避（瞬态）⇒ 退避一清乙就能领 ⇒ 不报。
    const mixed = decide(
      state({
        tasks: [see],
        registry: [blind, seeing],
        pools: { pro: pool({ phase: 'backoff', backoffLevel: 1, backoffUntil: T0 + 30_000 }) },
      }),
      T0
    );
    // 摘要只记代表原因（同一道门按判的次序的第一条 = modality_missing）；两个原因都在「这条任务被挡下」的清单里。
    expect(mixed.summary.blocked).toEqual({ modality_missing: 1 });
    expect(mixed.unmatched).toEqual([]);
    // 只剩甲（没模态）⇒ 没有任何人能领 ⇒ 照报，原因 = 模态。
    const hopeless = decide(state({ tasks: [see], registry: [blind] }), T0);
    expect(hopeless.unmatched).toEqual([expect.objectContaining({ taskId: 'see', reason: 'modality', blocks: ['modality_missing'] })]);
    // 档位够的那个 worker 此刻忙、其余的档位不够 ⇒ 记的是最靠后的那道门（worker_busy）⇒ 不报。
    const strongest = record('pro', { competence: { code: 'hard', docs: 'hard', ui: 'hard', analysis: 'hard' } });
    const hardest = task('hard', { difficulty: 'hard', createdAt: T0 - 700_000 });
    const waitForTheBusy = decide(
      state({ tasks: [running(task('occupying'), 'openclaw+pro#0'), hardest], registry: [record('mini'), strongest] }),
      T0
    );
    expect(waitForTheBusy.summary.blocked).toEqual({ worker_busy: 1 });
    expect(waitForTheBusy.unmatched).toEqual([]);
    // 硬约束点名的池里没有 worker（pool_hint）、保留池不给这类活（pool_reserved）⇒ 持续性，照报。
    const hinted = decide(state({ tasks: [task('ghost', { poolHint: ['ghost'], createdAt: T0 - 700_000 })], policy: policyWith({ respectPoolHint: true }) }), T0);
    expect(hinted.summary.blocked).toEqual({ pool_hint: 1 });
    expect(hinted.unmatched).toEqual([expect.objectContaining({ taskId: 'ghost', reason: 'pool', blocks: ['pool_hint'] })]);
  });

  test('F-22 瞬态门清单钉住：七条派单点名的 + 通道此刻不通；其余原因都还算持续性', () => {
    const every: MatchBlock[] = [
      'no_worker',
      'dependency_unmet',
      'scope_conflict',
      'held_for_other',
      'tier_insufficient',
      'modality_missing',
      'modality_unavailable',
      'label_unmet',
      'label_excluded',
      'pool_hint',
      'pool_reserved',
      'claim_grace',
      'pool_throttled',
      'pool_backoff',
      'pool_breaker_open',
      'pool_half_open',
      'pool_lane_unhealthy',
      'pool_full',
      'pool_budget',
      'pool_budget_reserved',
      'worker_busy',
    ];
    expect([...TRANSIENT_MATCH_BLOCKS].sort()).toEqual(
      [
        'claim_grace',
        'modality_unavailable',
        'pool_backoff',
        'pool_breaker_open',
        'pool_half_open',
        'pool_lane_unhealthy',
        'pool_full',
        'pool_throttled',
        'worker_busy',
      ].sort()
    );
    expect(every.filter(isTransientMatchBlock).sort()).toEqual([...TRANSIENT_MATCH_BLOCKS].sort());
    expect(every.filter((block) => !isTransientMatchBlock(block)).sort()).toEqual(
      [
        'dependency_unmet',
        'held_for_other',
        'label_excluded',
        'label_unmet',
        'modality_missing',
        'no_worker',
        'pool_budget',
        'pool_budget_reserved',
        'pool_hint',
        'pool_reserved',
        'scope_conflict',
        'tier_insufficient',
      ].sort()
    );
  });
});

describe('调度泵决策：并发位、摘要、确定性', () => {
  test('并发位：每条记录 concurrency 个位置，身份 = 记录键#序号；拼不出合法身份的不派并计数', () => {
    const longName = `openclaw+${'m'.repeat(128)}`;
    const { groups, invalid } = workerGroupsOf([record('mini', { concurrency: 3 }), record('pro'), record('long', { key: longName, model: 'm'.repeat(128) })]);
    // 记录按键的码位序（m < p）。
    expect(groups.map((group) => [group.capabilityKey, group.pool, group.slots.map((slot) => slot.id)])).toEqual([
      ['openclaw+mini', 'mini', ['openclaw+mini#0', 'openclaw+mini#1', 'openclaw+mini#2']],
      [longName, 'long', []],
      ['openclaw+pro', 'pro', ['openclaw+pro#0']],
    ]);
    expect(invalid).toBe(1);
    expect(decide(state({ tasks: [task('t1')], registry: [record('long', { key: longName, model: 'm'.repeat(128) })] }), T0).summary.invalidWorkers).toBe(1);
  });

  test('pool 必填（FIX4b · R3-08）：没写 pool 的记录不在任何池 ⇒ 整条不派并发位、计入 invalid（不回退记录键当隐式池）', () => {
    const poolLess = record('ghost', { key: 'openclaw+ghost', pool: undefined });
    const { groups, invalid } = workerGroupsOf([record('mini'), poolLess]);
    expect(groups.map((group) => group.capabilityKey)).toEqual(['openclaw+mini']);
    expect(invalid).toBe(1);
    // 决策侧同口径：只有 pool-less 记录 ⇒ 没有可派并发位（invalidWorkers=1），不产生计划。
    const decision = decide(state({ tasks: [task('t1')], registry: [poolLess] }), T0);
    expect(decision.plans).toEqual([]);
    expect(decision.summary.invalidWorkers).toBe(1);
  });

  test('等副驾不占池位（FIX4b · R3-10）：阻塞提问挂起（needs_copilot）的认领任务不占并发位 ⇒ 同一位子立刻派新活', () => {
    const narrow = policyWith({
      pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } },
      priority: { default: ['mini'], byKind: {} },
    });
    const waiting = (stage: 'needs_copilot' | 'implementing'): CharacterTask => ({
      ...running(task('waiting'), 'openclaw+mini#0'),
      pipeline: { stage, attempts: 1 },
    } as CharacterTask);
    // 对照：还在 implementing 的认领照旧占位 ⇒ mini 满，新活派不出（pool_full）。
    const busy = decide(state({ tasks: [waiting('implementing'), task('t1')], registry: [record('mini')], policy: narrow }), T0);
    expect(busy.plans).toEqual([]);
    expect(busy.summary.blocked).toEqual({ pool_full: 1 });
    // needs_copilot ⇒ 不占位：同一位子立刻能派 t1；池的读口（poolViews）也不算它占着。
    const free = decide(state({ tasks: [waiting('needs_copilot'), task('t1')], registry: [record('mini')], policy: narrow }), T0);
    expect(free.plans.map((plan) => [plan.taskId, plan.worker.id, plan.worker.pool])).toEqual([
      ['t1', 'openclaw+mini#0', 'mini'],
    ]);
    // 池读数（拍内工作副本）：t1 成交后占 1。waiting 若仍计入，这条计划早就被 pool_full 挡掉
    //（见对照）、读数也会是 2 —— 所以 inFlight=1 本身就是「挂起者不占池位」的证据。
    expect(free.poolViews[0]).toMatchObject({ pool: 'mini', capacity: 1, inFlight: 1 });
  });

  test('池的在办上限：策略写了取策略的；没写取池内各记录并发位之和', () => {
    const groups = workerGroupsOf([record('mini', { concurrency: 3 }), record('pro'), record('solo')]).groups;
    expect(poolCapacityOf('mini', policyWith(), groups)).toBe(4);
    expect(poolCapacityOf('solo', policyWith(), groups)).toBe(1);
    // 策略的上限比记录的并发位小 ⇒ 按策略拦。
    const busy = ['openclaw+mini#0', 'openclaw+mini#1'].map((workerId) => running(task(`busy-${workerId}`), workerId));
    const narrow = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 2 } } });
    const decision = decide(state({ tasks: [...busy, task('t1'), task('t2')], registry: [record('mini', { concurrency: 3 })], policy: narrow }), T0);
    expect(decision.plans).toEqual([]);
    expect(decision.summary.blocked).toEqual({ pool_full: 2 });
  });

  test('同样的输入永远同样的计划；入参不被改动', () => {
    const tasks = [task('t1', scope(['a'])), task('t2', scope(['b']))];
    const snapshot = JSON.stringify(tasks);
    const pools = { mini: { lastWakeAt: T0 - 1000, phase: 'closed' as const, backoffLevel: 0, backoffUntil: 0, probeStartedAt: null, lastErrorAt: null, generations: {}, dispatched: 2 } };
    const frozen = JSON.stringify(pools);
    const first = decide(state({ tasks, pools, workerWakeAt: { 'openclaw+mini#0': T0 - 500 } }), T0);
    const second = decide(state({ tasks, pools, workerWakeAt: { 'openclaw+mini#0': T0 - 500 } }), T0);
    expect(second).toEqual(first);
    // 叫过的那个位子排后：没叫过的先轮到。
    expect(first.plans[0].worker.id).toBe('openclaw+mini#1');
    expect(JSON.stringify(tasks)).toBe(snapshot);
    expect(JSON.stringify(pools)).toBe(frozen);
  });

  test('一拍最多看 MAX_TICK_TASKS 条：其余下一拍再看（摘要里 queued 多于 considered）', () => {
    const many = Array.from({ length: 205 }, (_, index) => task(`t${index}`, scope([`src/${index}`])));
    const decision = decide(state({ tasks: many }), T0, { ...DEFAULT_PUMP_TUNING, maxTasksPerTick: 50 });
    expect(decision.summary.queued).toBe(205);
    expect(decision.summary.considered).toBe(50);
  });
});

describe('调度泵：leader 租约的判法', () => {
  test('没有租约 ⇒ 建；自己的 ⇒ 续；别人的没过期 ⇒ 不泵；别人的过期了 / 文件坏了 ⇒ 接管', () => {
    expect(judgeLeaderLease({ state: 'absent' }, 'a', T0)).toEqual({ owned: true, action: 'create' });
    const mine = { version: 1 as const, holderId: 'a', acquiredAt: T0 - 5000, renewedAt: T0 - 1000, expiresAt: T0 + 500 };
    expect(judgeLeaderLease({ state: 'held', lease: mine }, 'a', T0)).toEqual({ owned: true, action: 'renew' });
    const theirs = { ...mine, holderId: 'b', expiresAt: T0 + 1000 };
    expect(judgeLeaderLease({ state: 'held', lease: theirs }, 'a', T0)).toEqual({ owned: false, retryAt: T0 + 1000 });
    expect(judgeLeaderLease({ state: 'held', lease: { ...theirs, expiresAt: T0 } }, 'a', T0)).toEqual({ owned: true, action: 'takeover' });
    expect(judgeLeaderLease({ state: 'corrupt' }, 'a', T0)).toEqual({ owned: true, action: 'takeover' });
  });

  test('读回来的 JSON 要是合法租约；续租保留 acquiredAt，接管从现在起算', () => {
    expect(parseLeaderLease({ version: 1, holderId: 'pump-a', acquiredAt: 1, renewedAt: 2, expiresAt: 3 })).toEqual({
      version: 1,
      holderId: 'pump-a',
      acquiredAt: 1,
      renewedAt: 2,
      expiresAt: 3,
    });
    expect(parseLeaderLease({ version: 2, holderId: 'pump-a', acquiredAt: 1, renewedAt: 2, expiresAt: 3 })).toBeNull();
    expect(parseLeaderLease({ version: 1, holderId: 'has space', acquiredAt: 1, renewedAt: 2, expiresAt: 3 })).toBeNull();
    expect(parseLeaderLease({ version: 1, holderId: 'pump-a', acquiredAt: 'x', renewedAt: 2, expiresAt: 3 })).toBeNull();
    expect(parseLeaderLease(null)).toBeNull();
    expect(parseLeaderLease([])).toBeNull();
    expect(nextLeaderLease(mine(), 'pump-a', T0, 30_000)).toEqual({ ...mine(), renewedAt: T0, expiresAt: T0 + 30_000 });
    expect(nextLeaderLease(mine(), 'pump-b', T0, 30_000)).toMatchObject({ holderId: 'pump-b', acquiredAt: T0, expiresAt: T0 + 30_000 });
    expect(leaderLeaseTtlMs(10_000)).toBe(30_000);
    expect(leaderLeaseTtlMs(60_000)).toBe(180_000);
    expect(leaderLeaseTtlMs(0)).toBe(30_000);
  });

  test('事件类型的形状（仅类型层：这两种事件经服务端口外送，不进世界总线）', () => {
    const events: DispatchPumpEvent[] = [
      {
        type: 'task.wake_planned',
        at: T0,
        taskId: 't1',
        workerId: 'openclaw+mini#0',
        capabilityKey: 'openclaw+mini',
        pool: 'mini',
        alternatives: ['t2'],
        probe: false,
        wakeTicketId: 'wt-1',
      },
      { type: 'task.unmatched', at: T0, taskId: 't2', queuedMs: 1, reason: 'pool', blocks: ['pool_budget'], detail: 'x' },
    ];
    expect(events.map((event) => event.type)).toEqual(['task.wake_planned', 'task.unmatched']);
  });
});

function mine(): { version: 1; holderId: string; acquiredAt: number; renewedAt: number; expiresAt: number } {
  return { version: 1, holderId: 'pump-a', acquiredAt: 1, renewedAt: 2, expiresAt: 3 };
}

// ============================================================================
// 池容量守卫（池归属与容量约束验收 · task_1797381363436_13）
// ============================================================================

describe('池容量守卫：同池在办达 concurrency ⇒ 新任务排队不派、不抛错、不丢单', () => {
  test('在办达上限 ⇒ 新任务被 pool_full 挡下（不派、不抛错、不计 unmatched）；位子空出来立刻派上（没丢单）', () => {
    // 一个池、并发上限 1：mini 的唯一并发位被在办的那条占着（策略的 concurrency 说了算）。
    const narrow = policyWith({
      pools: { mini: { modelFamilies: ['mini'], concurrency: 1 }, pro: { modelFamilies: ['pro'], concurrency: 2 } },
    });
    const registry = [record('mini', { concurrency: 1 })];
    const inFlight = running(task('in-flight'), 'openclaw+mini#0');
    const queued = task('queued');

    // ① 在办达上限 ⇒ 这一拍不派新任务（plans 空）、不抛错、挡下原因是 pool_full（池容量门）。
    const full = decide(state({ tasks: [inFlight, queued], registry, policy: narrow }), T0);
    expect(full.plans).toEqual([]);
    expect(full.summary.blocked).toEqual({ pool_full: 1 });
    // 瞬态门：不算「无人可领」（有人在办，做完就空出来 —— 不是没人的那种卡死）。
    expect(full.summary.unmatched).toBe(0);
    expect(full.unmatched).toEqual([]);
    // 池读数：在办 1 / 上限 1（上限取策略的 concurrency）。
    expect(full.poolViews.find((view) => view.pool === 'mini')).toMatchObject({
      capacity: 1,
      inFlight: 1,
    });

    // ② 不丢单：在办那条做完（从在办列表里去掉）⇒ 同一条排队任务下一拍就派上（没被吞掉）。
    const freed = decide(state({ tasks: [queued], registry, policy: narrow }), T0 + 60_000);
    expect(ids(freed.plans)).toEqual(['queued']);
    expect(workersOf(freed.plans)).toEqual(['openclaw+mini#0']);
  });

  test('两扇门不是同一扇：池满 = pool_full；刚叫醒过（唤醒节流）= pool_throttled', () => {
    // 池满：节流关着（在办占着唯一的位子）⇒ pool_full。
    const narrow = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } });
    const full = decide(
      state({
        tasks: [running(task('in-flight'), 'openclaw+mini#0'), task('queued')],
        registry: [record('mini', { concurrency: 1 })],
        policy: narrow,
      }),
      T0,
      { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 0 },
    );
    expect(full.summary.blocked).toEqual({ pool_full: 1 });

    // 刚叫醒过：池没满（两个位子、策略上限 2），但离上次唤醒不够久 ⇒ pool_throttled（另一扇门）。
    const idle = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 2 } } });
    const throttled = decide(
      state({
        tasks: [task('queued')],
        registry: [record('mini', { concurrency: 2 })],
        policy: idle,
        pools: {
          mini: {
            lastWakeAt: T0 - 1_000,
            phase: 'closed',
            backoffLevel: 0,
            backoffUntil: 0,
            probeStartedAt: null,
            lastErrorAt: null,
            generations: {},
            dispatched: 1,
          },
        },
      }),
      T0,
      { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 9_000 },
    );
    expect(throttled.plans).toEqual([]);
    expect(throttled.summary.blocked).toEqual({ pool_throttled: 1 });
  });

  test('并发位比策略上限多时按策略的上限算（策略 concurrency 是池容量闸的唯一出处）', () => {
    // 登记表三个位子、策略上限 2 ⇒ 两个在办就满了，第三条排队。
    const narrow = policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 2 } } });
    const registry = [record('mini', { concurrency: 3 })];
    const busy = ['openclaw+mini#0', 'openclaw+mini#1'].map((workerId, index) =>
      running(task(`busy-${index}`), workerId),
    );
    const decision = decide(
      state({ tasks: [...busy, task('queued')], registry, policy: narrow }),
      T0,
      { ...DEFAULT_PUMP_TUNING, poolWakeIntervalMs: 0 },
    );
    expect(decision.plans).toEqual([]);
    expect(decision.summary.blocked).toEqual({ pool_full: 1 });
    expect(decision.poolViews.find((view) => view.pool === 'mini')).toMatchObject({
      capacity: 2,
      inFlight: 2,
    });
  });
});
