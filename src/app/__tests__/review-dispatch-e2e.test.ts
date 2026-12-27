/**
 * 端到端（SAC C08 切片五）：跨模型评审的调度链 —— 「同族 worker 认领评审任务被拒」在真实数据上成立。
 * 链路：enqueueReviewTask（真 app 服务：真实 store + 真实 TaskManager 入队分支，registry / policy 注入）
 *   造出的 kind=review 评审任务（reviewOf 带实现者的池与模型族线索）→ 真调度匹配（core/dispatch/match.ts
 *   的 matchTaskWorker + prepareTaskPools）→ 同族池的 worker 判 family_conflict、异族池放行。
 * FIX3 的排除语义本身在 match.test.ts 有单测（直接手写 reviewOf）；这里验的是两层之间不靠约定 ——
 *   评审服务**写的字段**就是调度**读的字段**，用真实实现接起来。
 * 禁止事项：不在本文件重验 match 的分支语义（那是 match.test.ts 的职责），只验链路接通。
 */

import { parseCapabilityRecord, type CapabilityRecord } from '../../core/capability';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import { matchTaskWorker, prepareTaskPools, type DispatchPoolState, type DispatchWorker, type MatchContext } from '../../core/dispatch/match';
import { createTaskManager, type TaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import { type CharacterTask } from '@stratix-rts/task-engine';
import { enqueueReviewTask } from '../services/review-service';

const NOW = 5_000_000;

/** 两个池各一族（与 match.test 同款夹具口径：池名过 POOL_PATTERN）。 */
function policy(): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: {
      'mini-lane': { modelFamilies: ['mini'], concurrency: 4 },
      'pro-lane': { modelFamilies: ['pro'], concurrency: 2 },
    },
    priority: { default: ['mini-lane', 'pro-lane'], byKind: {} },
  };
}

/** 真实形状的能力记录：模型名归键，池名指到策略里的池（实现者族线索与候选 worker 池都从它来）。 */
function record(model: string, pool: string, labels: string[] = ['skill:review']): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key: `openclaw+${model}`,
    runtime: 'openclaw',
    model,
    competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    pool,
    labels,
  });
  if (!parsed) throw new Error(`夹具记录不合法：${model}`);
  return parsed;
}

/** 一个开着的池（capacity = 在办上限）。 */
function openPool(capacity: number): DispatchPoolState {
  return { capacity, inFlight: 0, backoffUntil: 0, breakerUntil: 0, probeBusy: false, spent: 0, throttledUntil: 0 };
}

function workerOf(capability: CapabilityRecord): DispatchWorker {
  return {
    id: `${capability.key}#0`,
    capabilityKey: capability.key,
    record: capability,
    pool: capability.pool ?? capability.key,
    load: 0,
    lastWakeAt: null,
  };
}

function context(policyValue: DispatchPolicy, tasks: readonly CharacterTask[]): MatchContext {
  return {
    now: NOW,
    policy: policyValue,
    tasks: [...tasks],
    missions: [],
    holds: new Map(),
    pools: { 'mini-lane': openPool(4), 'pro-lane': openPool(2) },
    knownPools: ['mini-lane', 'pro-lane'],
    served: {},
  };
}

describe('跨模型评审：入队 → 调度排除（端到端）', () => {
  it('同族池的 worker 匹配被拒（family_conflict），异族池放行 —— 评审服务写的 reviewOf 就是调度读的那份', async () => {
    const store = createStore();
    // 入队时钟拨早 120 秒：真实入队分支用 manager 的 now 盖 createdAt，不拨的话任务相对
    // 匹配时钟是「刚入队」，会撞 claim_grace（宽限窗内只有首选池能领），family 排除就被遮住了。
    const manager: TaskManager = createTaskManager({ store, now: () => NOW - 120_000 });
    // 被评审任务：gates_passed、第 1 轮，认领在 mini-lane 池的 worker 名下（实现者族 = mini）。
    const reviewedTask = {
      id: 'task_src',
      characterId: 'pool:unclaimed',
      prompt: '修复登录态泄漏',
      status: 'completed',
      createdAt: NOW - 200_000,
      startedAt: NOW - 100_000,
      endedAt: NOW - 90_000,
      output: '修完了，门禁全过',
      source: 'pull',
      labels: { kind: 'code-light' },
      claim: { workerId: 'openclaw+mini-a3b#2', epoch: 1, claimedAt: NOW - 100_000, leaseUntil: NOW + 60_000 },
      pipeline: { stage: 'gates_passed', attempts: 1 },
      spec: { text: '修复登录态泄漏', version: 1 },
    } as CharacterTask;
    store.patch({ tasks: [reviewedTask] });

    const outcome = await enqueueReviewTask({
      reviewedTask,
      manager,
      persistTask: () => undefined,
      gatesEvidencePath: '/data/task-artifacts/task_src/gates/gates.json',
      dataDir: '/data',
      readPolicy: () => policy(),
      readRegistry: () => [record('mini-a3b', 'mini-lane')],
    });
    expect(outcome.action).toBe('enqueued');
    if (outcome.action !== 'enqueued') return;
    // 评审服务写下的实现者线索（与 match.ts 的 implementerFamiliesOf 同一份字段）。
    expect(outcome.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-lane', family: 'mini' });
    const stored = store.getState().tasks?.find((item) => item.id === outcome.taskId);
    expect(stored?.labels).toEqual({ kind: 'review', requires: ['skill:review'] });
    expect(stored?.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-lane', family: 'mini' });

    // 调度匹配：候选评审 worker 一同族（mini-lane 池）一异族（pro-lane 池），都声明了 skill:review。
    const registry = [record('mini-a3b', 'mini-lane'), record('pro-a3b', 'pro-lane')];
    const ctx = context(policy(), store.getState().tasks ?? []);
    const sameFamily = workerOf(registry[0]);
    const crossFamily = workerOf(registry[1]);
    const verdictSame = matchTaskWorker(
      stored!,
      sameFamily,
      ctx,
      prepareTaskPools(stored!, registry, ctx)
    );
    expect(verdictSame).toMatchObject({ ok: false, block: 'family_conflict' });
    const verdictCross = matchTaskWorker(
      stored!,
      crossFamily,
      ctx,
      prepareTaskPools(stored!, registry, ctx)
    );
    expect(verdictCross).toMatchObject({ ok: true, requireReview: false });
  });

  it('实现者族判不出（登记表查不到实现者）⇒ 不排除 —— 没依据不硬猜，同族异族都放行', async () => {
    const store = createStore();
    // 同上：入队时钟拨早，别让 claim_grace 宽限窗盖住本用例要验的「不排除」。
    const manager: TaskManager = createTaskManager({ store, now: () => NOW - 120_000 });
    const reviewedTask = {
      id: 'task_src',
      characterId: 'pool:unclaimed',
      prompt: '修复登录态泄漏',
      status: 'completed',
      createdAt: NOW - 200_000,
      source: 'pull',
      labels: { kind: 'code-light' },
      claim: { workerId: 'ghost#1', epoch: 1, claimedAt: NOW - 100_000, leaseUntil: NOW + 60_000 },
      pipeline: { stage: 'gates_passed', attempts: 1 },
    } as CharacterTask;
    store.patch({ tasks: [reviewedTask] });

    const outcome = await enqueueReviewTask({
      reviewedTask,
      manager,
      persistTask: () => undefined,
      gatesEvidencePath: '/data/task-artifacts/task_src/gates/gates.json',
      dataDir: '/data',
      readPolicy: () => policy(),
      readRegistry: () => [record('mini-a3b', 'mini-lane')],
    });
    expect(outcome.action).toBe('enqueued');
    if (outcome.action !== 'enqueued') return;
    expect(outcome.reviewOf).toEqual({ taskId: 'task_src' });

    const stored = store.getState().tasks?.find((item) => item.id === outcome.taskId);
    const registry = [record('mini-a3b', 'mini-lane'), record('pro-a3b', 'pro-lane')];
    const ctx = context(policy(), store.getState().tasks ?? []);
    expect(
      matchTaskWorker(stored!, workerOf(registry[0]), ctx, prepareTaskPools(stored!, registry, ctx))
    ).toMatchObject({ ok: true });
    const pro = matchTaskWorker(stored!, workerOf(registry[1]), ctx, prepareTaskPools(stored!, registry, ctx));
    expect(pro).toMatchObject({ ok: true });
  });
});
