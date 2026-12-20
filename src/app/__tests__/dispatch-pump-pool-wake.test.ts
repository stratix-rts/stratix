/**
 * 文件职责：**池唤醒（①）+ 拉取保留槽（②）**的单测 —— 拉取式运营闭环那两块服务层运营件。
 *   · `planPoolWakes`：纯函数 —— 车道空着 + 拉取池非空 + 该池这一拍没有唤醒计划 ⇒ 补一次点名；
 *   · 拉取保留槽（R4「派单式 C−N」口径）：**服务层只读不改** —— 池容量门在 core
 *     （core/dispatch/match.ts 的 `poolCapacityLimitFor`；口径与尺子的单测在
 *     src/core/dispatch/__tests__/match-pull-reserve.test.ts），这里钉的是「服务不再改池容量」；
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
  pullReserveSlotsOf,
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

describe('拉取保留槽（②）：R4「派单式 C−N」口径 —— 服务层只读不改', () => {
  test('读口是 core 的那一份（服务层只转出，不另抄一份口径）', () => {
    // 缺省 1；策略里写了以策略为准；运行期覆盖值优先（含显式 0 = 关闭）。
    expect(pullReserveSlotsOf(policyWith())).toBe(1);
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 3 }))).toBe(3);
    expect(pullReserveSlotsOf(policyWith({ pullReserveSlots: 3 }), 0)).toBe(0);
  });

  test('策略里没写这个池也不假装：保留槽是**每个池**的让位，不是某个池的扩容', () => {
    const empty: DispatchPolicy = { ...defaultPolicy(), pools: {} };
    expect(pullReserveSlotsOf(empty)).toBe(1);
    expect(empty.pools).toEqual({});
  });
});

describe('服务层：池唤醒真的签票 + 叫人；保留槽只读不改（池容量不被扩容）', () => {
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

  test('保留槽不再改池容量：池的容量读数就是策略里的原值（1，不是 2）', async () => {
    // 上一单的 `withPullReserveSlots` 会把 N 加进每个池的 concurrency（兼写）⇒ 池容量读数会是 2。
    // R4 起它退成纯读口：策略原样递给 core，容量读数就是策略里的 1。
    const h = harness({
      dataDir: path.join(root, 'reserve-readonly'),
      holderId: 'pump-reserve-readonly',
      tasks: [task('queued')],
      registry: [record('mini', { concurrency: 2 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      pullReserveSlots: 1,
    });
    const report = await tickOf(h.service);
    // 容量读数 = 策略里的 1（上一单的兼写会是 2）；在办 1 = 刚签出去的那张唤醒票。
    expect(report.pools.find((view) => view.pool === 'mini')).toMatchObject({ capacity: 1, inFlight: 1 });
  });

  test('池满（池容量 1、那条位被认领中的活占着）：拉取式仍进不来（保留槽不放宽拉取式那一侧）', async () => {
    // R4 口径：拉取式用满 C（= 策略里的 concurrency），保留槽只让**派单式**让位（C−N）。
    // ⇒ 既有「池满 ⇒ 这一拍不派」的判据逐字不变（core 的 pool_full 硬门）。
    const withReserve = harness({
      dataDir: path.join(root, 'reserve-on'),
      holderId: 'pump-reserve-on',
      tasks: [inFlight('busy', 'openclaw+mini#0'), task('queued')],
      registry: [record('mini', { concurrency: 2 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      pullReserveSlots: 1,
    });
    const report = await tickOf(withReserve.service);
    expect(report.plans).toEqual([]);
    expect(report.decision).toMatchObject({ blocked: { pool_full: 1 } });
    expect(withReserve.wakes).toHaveLength(0);

    // 保留槽 = 0 ⇒ 同一把尺（逐字回到旧口径）。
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