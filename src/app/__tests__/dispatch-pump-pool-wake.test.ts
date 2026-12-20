/**
 * 文件职责：**池唤醒（①）+ 拉取保留槽（②）**的单测 —— 拉取式运营闭环那两块服务层运营件。
 *   · `planPoolWakes`：纯函数 —— 车道空着 + 拉取池非空 + 该池这一拍没有唤醒计划 ⇒ 补一次点名；
 *   · `withPullReserveSlots`：纯函数 —— 给泵的策略加拉取保底位（0 = 关闭保留）；
 *   · 服务层集成：一拍里池唤醒真的签了票、叫了人（票落 A1 的真票台、事件进事件环）。
 * 输入：临时目录（leader 租约真落盘）+ 注入的时钟与端口 + A1 的真票台。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里测 core/dispatch 的匹配算法 —— 那是 core 的单测（这里只验「服务把运营件用起来」）；
 *   2. mock fs —— 租约文件只有真文件系统验得出；
 *   3. 断言「大概被叫醒过」这种模糊话 —— 票、事件、唤醒端口三样都要钉住。
 */

import fs from 'fs';
import path from 'path';

import { parseCapabilityRecord, type CapabilityRecord } from '../../core/capability';
import type { DispatchPumpEvent, WakePlan } from '../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import {
  createQueuedTask,
  createWakeTicketTable,
  type IssuedWakeTicket,
  type WakeTicketTable,
} from '../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type CharacterTask } from '../../core/types';

import {
  createDispatchPumpService,
  planPoolWakes,
  withPullReserveSlots,
  type DispatchPumpService,
  type DispatchPumpWake,
  type PumpTickReport,
} from '../services/dispatch-pump-service';

/** 临时根落在真正的系统 `/tmp`（理由照既有泵测试：不依赖 os.tmpdir()）。 */
const SYSTEM_TMP_ROOT = '/tmp';
const T0 = 5_000_000;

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

function policyWith(patch: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { mini: { modelFamilies: ['mini'], concurrency: 4 }, pro: { modelFamilies: ['pro'], concurrency: 2 } },
    priority: { default: ['mini', 'pro'], byKind: {} },
    ...patch,
  };
}

/** 在办的那条（占着一个并发位）。 */
function inFlight(id: string, workerId: string): CharacterTask {
  return {
    ...task(id),
    status: 'running',
    startedAt: T0 - 1_000,
    pipeline: { stage: 'implementing', attempts: 1 },
    claim: { workerId, epoch: 1, claimedAt: T0 - 1_000, leaseUntil: T0 + 901_000 },
  };
}

interface WakeCall {
  readonly plan: WakePlan;
  readonly ticket: IssuedWakeTicket;
}

interface Harness {
  readonly service: DispatchPumpService;
  readonly table: WakeTicketTable;
  readonly wakes: WakeCall[];
  readonly events: DispatchPumpEvent[];
  readonly warns: string[];
}

interface HarnessOptions {
  readonly dataDir: string;
  readonly holderId: string;
  readonly tasks?: readonly CharacterTask[];
  readonly registry?: readonly CapabilityRecord[];
  readonly policy?: DispatchPolicy;
  readonly wake?: DispatchPumpWake;
  readonly poolWake?: { readonly enabled?: boolean; readonly maxPerTick?: number };
  readonly pullReserveSlots?: number;
}

function harness(options: HarnessOptions): Harness {
  const tasks = options.tasks ?? [];
  const registry = options.registry ?? [record('mini', { concurrency: 2 })];
  const table = createWakeTicketTable({ now: () => T0 });
  const wakes: WakeCall[] = [];
  const events: DispatchPumpEvent[] = [];
  const warns: string[] = [];
  const service = createDispatchPumpService({
    dataDir: options.dataDir,
    holderId: options.holderId,
    now: () => T0,
    logger: () => {},
    warn: (line) => warns.push(line),
    wake: (plan, ticket) => {
      wakes.push({ plan, ticket });
    },
    onEvent: (event) => events.push(event),
    ...(options.poolWake ? { poolWake: options.poolWake } : {}),
    ...(options.pullReserveSlots !== undefined ? { pullReserveSlots: options.pullReserveSlots } : {}),
    ports: {
      getState: () => ({ tasks, missions: [] }),
      issueWakeTicket: (input) => table.issueWakeTicket(input),
      readPolicy: () => options.policy ?? policyWith(),
      readRegistry: () => registry,
    },
  });
  return { service, table, wakes, events, warns };
}

async function tickOf(service: DispatchPumpService, at = T0): Promise<PumpTickReport> {
  const report = await service.tick(at);
  if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
  return report;
}

describe('池唤醒（①）：车道空着 + 拉取池非空 ⇒ 点名一次', () => {
  const registry = [record('mini', { concurrency: 2 })];
  const policy = policyWith();

  test('车道空着、池里有排队拉取活、这一拍该池没有唤醒计划 ⇒ 补一条池唤醒计划', () => {
    const plans = planPoolWakes({
      tasks: [task('t1')],
      registry,
      policy,
      knownPools: ['mini', 'pro'],
      plannedPools: new Set<string>(),
      busyWorkers: new Set<string>(),
      maxCount: 1,
      now: T0,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0].worker.pool).toBe('mini');
    expect(plans[0].worker.id).toBe('openclaw+mini#0');
    expect(plans[0].taskId).toBe('t1');
    expect(plans[0].hints).toEqual(['t1']);
  });

  test('这一拍该池已经有唤醒计划 ⇒ 不补（已有计划的车道不重复叫）', () => {
    const plans = planPoolWakes({
      tasks: [task('t1')],
      registry,
      policy,
      knownPools: ['mini', 'pro'],
      plannedPools: new Set(['mini']),
      busyWorkers: new Set<string>(),
      maxCount: 1,
      now: T0,
    });
    expect(plans).toHaveLength(0);
  });

  test('车道全被占着（认领持有中）⇒ 不补（叫了也没人接）', () => {
    const plans = planPoolWakes({
      tasks: [task('t1')],
      registry,
      policy,
      knownPools: ['mini', 'pro'],
      plannedPools: new Set<string>(),
      busyWorkers: new Set(['openclaw+mini#0', 'openclaw+mini#1']),
      maxCount: 1,
      now: T0,
    });
    expect(plans).toHaveLength(0);
  });

  test('拉取池空（没有排队的拉取式任务）⇒ 不补', () => {
    const plans = planPoolWakes({
      tasks: [],
      registry,
      policy,
      knownPools: ['mini', 'pro'],
      plannedPools: new Set<string>(),
      busyWorkers: new Set<string>(),
      maxCount: 1,
      now: T0,
    });
    expect(plans).toHaveLength(0);
  });

  test('maxCount = 0 ⇒ 不补（一拍最多补几张是有界的）', () => {
    const plans = planPoolWakes({
      tasks: [task('t1')],
      registry,
      policy,
      knownPools: ['mini', 'pro'],
      plannedPools: new Set<string>(),
      busyWorkers: new Set<string>(),
      maxCount: 0,
      now: T0,
    });
    expect(plans).toHaveLength(0);
  });
});

describe('拉取保留槽（②）：池容量里的拉取保底位', () => {
  test('保留 1 个位 ⇒ 每个池的并发上限 +1（策略里写了容量的池）', () => {
    const policy = policyWith();
    const bumped = withPullReserveSlots(policy, 1);
    expect(bumped.pools?.mini?.concurrency).toBe(5);
    expect(bumped.pools?.pro?.concurrency).toBe(3);
    // 入参不被改（纯函数）。
    expect(policy.pools.mini.concurrency).toBe(4);
  });

  test('保留 0 ⇒ 原样返回（关闭保留 = 逐字回到今天的行为）', () => {
    const policy = policyWith();
    expect(withPullReserveSlots(policy, 0)).toBe(policy);
  });

  test('策略里没写这个池 ⇒ 原样返回（保底位无从加起，如实不假装）', () => {
    const policy: DispatchPolicy = { ...defaultPolicy(), pools: {} };
    expect(withPullReserveSlots(policy, 1)).toBe(policy);
  });
});

describe('服务层：池唤醒真的签票 + 叫人；保留槽真的让池满时拉取仍能进', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-pump-pool-wake-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('能力对不上导致这一拍没配出计划 ⇒ 池唤醒补一次：签票 + 叫人 + 记事件', async () => {
    // 这条活要 hard 档，而记录只够 medium ⇒ 泵的匹配配不出计划（tier_insufficient）。
    const h = harness({
      dataDir: path.join(root, 'pool-wake'),
      holderId: 'pump-pool-wake',
      tasks: [task('t1', { difficulty: 'hard' })],
      registry: [record('mini', { concurrency: 2 })],
      poolWake: { enabled: true },
    });
    const report = await tickOf(h.service);
    expect(report.decision?.plans ?? 0).toBe(0);
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].plan.worker.pool).toBe('mini');
    // 票落 A1 的真票台（凭据只回签发方；票 id 不是秘密）。
    const record_ = h.table.peekWakeTicket(h.wakes[0].ticket.secret);
    expect(record_?.taskHints).toEqual(['t1']);
    // 事件环里有这一条唤醒计划。
    const planned = h.events.filter((event) => event.type === 'task.wake_planned');
    expect(planned).toHaveLength(1);
  });

  test('池唤醒关掉 ⇒ 不补（配置面生效，逐字回到今天的行为）', async () => {
    const h = harness({
      dataDir: path.join(root, 'pool-wake-off'),
      holderId: 'pump-pool-wake-off',
      tasks: [task('t1', { difficulty: 'hard' })],
      registry: [record('mini', { concurrency: 2 })],
      poolWake: { enabled: false },
    });
    await tickOf(h.service);
    expect(h.wakes).toHaveLength(0);
  });

  test('池满（池容量 1、那条位被认领中的活占着）：保留槽 = 1 ⇒ 拉取仍进得来；保留槽 = 0 ⇒ 进不来', async () => {
    // 两条车道（登记表的并发位），但池容量只给 1 ⇒ 池满；保底位让池多出一席给拉取式。
    const withReserve = harness({
      dataDir: path.join(root, 'reserve-on'),
      holderId: 'pump-reserve-on',
      tasks: [inFlight('busy', 'openclaw+mini#0'), task('queued')],
      registry: [record('mini', { concurrency: 2 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      pullReserveSlots: 1,
    });
    await tickOf(withReserve.service);
    expect(withReserve.wakes).toHaveLength(1);
    expect(withReserve.wakes[0].plan.taskId).toBe('queued');
    expect(withReserve.wakes[0].plan.worker.id).toBe('openclaw+mini#1');

    const withoutReserve = harness({
      dataDir: path.join(root, 'reserve-off'),
      holderId: 'pump-reserve-off',
      tasks: [inFlight('busy', 'openclaw+mini#0'), task('queued')],
      registry: [record('mini', { concurrency: 2 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      pullReserveSlots: 0,
    });
    await tickOf(withoutReserve.service);
    expect(withoutReserve.wakes).toHaveLength(0);
  });
});