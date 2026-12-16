/**
 * 文件职责：调度泵服务（app/services/dispatch-pump-service.ts）的单测 —— 定时器起停（无泄漏）、
 *   leader 租约互斥与接管、签票走 A1 的真票台、唤醒端口（缺省只打日志 / 抛错不杀泵）、
 *   池的退避与半开（经熔断器读口）、unmatched 事件、读口数据面、缺省从数据目录读策略与登记表。
 * 输入：真实的系统 /tmp 下的临时目录（租约文件、策略、登记表都真落盘）+ 注入的时钟与端口收集
 *   + A1 的真票台（createWakeTicketTable）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock fs —— 租约文件的建 / 续 / 接管 / 释放只有真文件系统验得出；
 *   2. 在这里测匹配与退避的算法 —— 那是 core/dispatch 的单测（这里只验「服务把读口的数据递进去、
 *      把结果用起来」）；
 *   3. 用 chmod 造「读不了」—— 不依赖「不是 root」。
 */

import fs from 'fs';
import path from 'path';

import { parseCapabilityRecord, type CapabilityRecord } from '../../core/capability';
import {
  LEADER_LEASE_FILE,
  MAX_PUMP_EVENTS,
  type DispatchPumpEvent,
  type LeaderLeaseFile,
  type PumpBreakerChannel,
  type PumpBreakerSnapshot,
  type PumpTuning,
  type WakePlan,
} from '../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';
import {
  DEFAULT_WAKE_TICKET_TTL_MS,
  WAKE_TICKET_HOLD_MS,
  createQueuedTask,
  createWakeTicketTable,
  type IssuedWakeTicket,
  type WakeTicketTable,
} from '../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type CharacterTask } from '../../core/types';
import {
  COPILOT_EVENTS_FILE,
  buildEventPacket,
  buildNeedsYouSummary,
  encodeCopilotEventPacket,
  parseCopilotEventPackets,
  processUnmatchedInbox,
  type CopilotEventPacket,
} from '../../core/needs-you';

import { createDispatchPolicyService } from '../services/dispatch-policy-service';
import {
  DEFAULT_PUMP_INTERVAL_MS,
  DISPATCH_WAKE_ENV_VAR,
  PUMP_WAKE_TICKET_TTL_MS,
  createDispatchPumpService,
  createFileLeaseStore,
  createNodeCopilotEventArchive,
  dispatchPumpUnavailableResponse,
  parseWakeSwitch,
  type DispatchPumpLeaseStore,
  type DispatchPumpService,
  type DispatchPumpWake,
  type CopilotEventArchive,
  type PumpTickReport,
} from '../services/dispatch-pump-service';
import { createNodeCapabilityStore } from '../services/persistence/capability-store';

/**
 * 临时根落在真正的系统 `/tmp`，不用 `os.tmpdir()`（理由见 default-sandbox-boot.test.ts 的
 * task_243 R5 注：OpenClaw 把 TMPDIR 指进另一个 git 工作区内部）。
 */
const SYSTEM_TMP_ROOT = '/tmp';
const T0 = 5_000_000;
const INTERVAL = DEFAULT_PUMP_INTERVAL_MS;
/** 缺省节拍下的租约有效期：max(30 秒, 3 × 10 秒)。 */
const TTL = 30_000;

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

function channel(status: 'closed' | 'open' | 'half_open', generation: number): PumpBreakerChannel {
  return {
    key: 'openclaw',
    kinds: ['openclaw'],
    view: { status, cooldownUntil: status === 'open' ? T0 + 300_000 : 0, failures: generation, generation },
  };
}

/** 不做池级唤醒节流（缺省节流下同一个池一拍只叫醒一个，见 pump.test.ts）。 */
const NO_POOL_THROTTLE: Partial<PumpTuning> = { poolWakeIntervalMs: 0 };

interface WakeCall {
  readonly plan: WakePlan;
  readonly ticket: IssuedWakeTicket;
}

interface Harness {
  readonly service: DispatchPumpService;
  /** A1 的真票台（服务签的票都落在这里）。 */
  readonly table: WakeTicketTable;
  readonly wakes: WakeCall[];
  readonly events: DispatchPumpEvent[];
  readonly warns: string[];
  readonly lines: string[];
  readonly leasePath: string;
  readonly setTasks: (tasks: readonly CharacterTask[]) => void;
  readonly setRegistry: (registry: readonly CapabilityRecord[]) => void;
  readonly setBreaker: (breaker: PumpBreakerSnapshot) => void;
  readonly setClock: (at: number) => void;
}

interface HarnessOptions {
  readonly dataDir: string;
  readonly holderId: string;
  readonly tasks?: readonly CharacterTask[];
  readonly registry?: readonly CapabilityRecord[];
  readonly policy?: DispatchPolicy;
  readonly wake?: DispatchPumpWake;
  /** 省略读口 = 用服务的缺省（从数据目录读）。 */
  readonly defaultPolicySource?: boolean;
  readonly intervalMs?: number;
  readonly tuning?: Partial<PumpTuning>;
  readonly leaseStore?: DispatchPumpLeaseStore;
  /** 注入副驾事件包存档（缺省 = 数据目录上的 jsonl 落盘件）。 */
  readonly copilotEvents?: CopilotEventArchive;
}

function harness(options: HarnessOptions): Harness {
  let tasks = options.tasks ?? [];
  let registry = options.registry ?? [record('mini', { concurrency: 2 }), record('pro')];
  let breaker: PumpBreakerSnapshot = { channels: [channel('closed', 0)], now: T0 };
  let at = T0;
  const table = createWakeTicketTable({ now: () => at });
  const wakes: WakeCall[] = [];
  const events: DispatchPumpEvent[] = [];
  const warns: string[] = [];
  const lines: string[] = [];
  const service = createDispatchPumpService({
    dataDir: options.dataDir,
    holderId: options.holderId,
    now: () => at,
    logger: (line) => lines.push(line),
    warn: (line) => warns.push(line),
    intervalMs: options.intervalMs,
    tuning: options.tuning,
    leaseStore: options.leaseStore,
    ...(options.copilotEvents ? { copilotEvents: options.copilotEvents } : {}),
    wake: (plan, ticket) => {
      wakes.push({ plan, ticket });
    },
    onEvent: (event) => events.push(event),
    ports: {
      getState: () => ({ tasks, missions: [] }),
      issueWakeTicket: (input) => table.issueWakeTicket(input),
      rateLimitSnapshot: () => breaker,
      ...(options.defaultPolicySource ? {} : { readPolicy: () => options.policy ?? policyWith() }),
      ...(options.defaultPolicySource ? {} : { readRegistry: () => registry }),
    },
  });
  return {
    service,
    table,
    wakes,
    events,
    warns,
    lines,
    leasePath: path.join(options.dataDir, LEADER_LEASE_FILE),
    setTasks: (next) => {
      tasks = next;
    },
    setRegistry: (next) => {
      registry = next;
    },
    setBreaker: (next) => {
      breaker = next;
    },
    setClock: (next) => {
      at = next;
    },
  };
}

function readLease(target: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, unknown>;
}

async function tickOf(service: DispatchPumpService, at = T0): Promise<PumpTickReport> {
  const report = await service.tick(at);
  if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
  return report;
}

/** 等到条件成立（真定时器的用例用；上限 5 秒）。 */
async function waitFor(check: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 5_000) throw new Error(`等待条件超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('调度泵服务：一拍（租约 → 匹配 → 签票 → 唤醒 → 读口）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('一拍：取租约、给可领的任务签一张票（落在 A1 的真票台里）、叫醒 worker、读口回决策摘要', async () => {
    // 数据目录还不存在：第一次写租约时顺手建。
    const h = harness({ dataDir: path.join(root, 'nested', 'data'), holderId: 'pump-a', tasks: [task('t1')] });
    expect(h.service.snapshot()).toMatchObject({ running: false, leader: false, ticks: 0, last: null, events: [] });

    const report = await tickOf(h.service, T0);

    expect(report).toMatchObject({
      at: T0,
      leader: true,
      lease: 'create',
      retryAt: null,
      wakeFailed: 0,
      problem: null,
      unmatched: [],
      unmatchedNew: 0,
    });
    // 决策摘要：候选数、计划数、被各条规则挡下的计数。
    expect(report.decision).toMatchObject({ queued: 1, considered: 1, candidates: 1, plans: 1, blocked: {} });
    expect(report.plans).toHaveLength(1);
    expect(report.plans[0]).toMatchObject({
      plan: { taskId: 't1', alternatives: [], hints: ['t1'], probe: false, worker: { id: 'openclaw+mini#0', pool: 'mini' } },
      wakeFailed: false,
      // 泵签的票：首个租约 + 10 分钟（SAC FIX2 · F-23）。
      wakeTicketExpiresAt: T0 + PUMP_WAKE_TICKET_TTL_MS,
    });
    // 唤醒端口拿到的就是那张票（secret 只在这里出现）。
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].plan.taskId).toBe('t1');
    expect(h.wakes[0].ticket.id).toBe(report.plans[0].wakeTicketId);
    expect(h.wakes[0].ticket.secret.length).toBeGreaterThan(0);
    // 票在 A1 的真票台里：首选 90 秒软预留，留给被叫的那个 worker。
    expect([...h.table.listWakeTicketHolds().entries()]).toEqual([
      ['t1', { taskId: 't1', heldFor: 'openclaw+mini#0', holdUntil: T0 + WAKE_TICKET_HOLD_MS }],
    ]);
    expect(h.table.size).toBe(1);
    // 事件：记一条 task.wake_planned（票的 id 是幂等键，不是秘密）。
    expect(h.events).toEqual([
      {
        type: 'task.wake_planned',
        at: T0,
        taskId: 't1',
        workerId: 'openclaw+mini#0',
        capabilityKey: 'openclaw+mini',
        pool: 'mini',
        alternatives: [],
        probe: false,
        wakeTicketId: report.plans[0].wakeTicketId,
      },
    ]);
    // 租约文件：数据目录上一个带到期时间的租约。
    expect(readLease(h.leasePath)).toEqual({
      version: 1,
      holderId: 'pump-a',
      acquiredAt: T0,
      renewedAt: T0,
      expiresAt: T0 + TTL,
    });

    // 读口：与框架无关的响应。
    const response = h.service.httpResponse();
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data).toMatchObject({
      running: false,
      leader: true,
      holderId: 'pump-a',
      intervalMs: INTERVAL,
      ticks: 1,
      skippedTicks: 0,
    });
    expect(response.body.data.last?.decision).toEqual(report.decision);
    expect(response.body.data.events).toHaveLength(1);
    // secret 不进读口。
    expect(JSON.stringify(response.body)).not.toContain(h.wakes[0].ticket.secret);
  });

  test('坏池条目的写范围含空白 ⇒ 不签票、不唤醒并记结构化失败；同拍正确合同照常派单', async () => {
    const corruptAllowed = 'src/hud src/app tests';
    const corruptForbidden = 'src/app/private src/hud/private';
    const h = harness({
      dataDir: path.join(root, 'contract-guard'),
      holderId: 'pump-contract-guard',
      tasks: [
        task('bad-allowed', scope([corruptAllowed])),
        task('bad-forbidden', {
          workspace: {
            baseRef: 'origin/master',
            delivery: {
              allowedPaths: ['src/app'],
              forbiddenPaths: [corruptForbidden],
              verificationCommands: [],
            },
          },
        }),
        task('good', scope(['src/good'])),
      ],
      tuning: NO_POOL_THROTTLE,
    });

    const report = await tickOf(h.service, T0);

    expect(report.decision).toMatchObject({ queued: 1, considered: 1, plans: 1 });
    expect(report.plans.map((entry) => entry.plan.taskId)).toEqual(['good']);
    expect(h.wakes.map((entry) => entry.plan.taskId)).toEqual(['good']);
    expect([...h.table.listWakeTicketHolds().keys()]).toEqual(['good']);
    expect(h.events).toEqual([
      {
        type: 'task.delivery_contract_invalid',
        at: T0,
        taskId: 'bad-allowed',
        field: 'allowedPaths',
        index: 0,
        entry: corruptAllowed,
        reason: 'whitespace',
        detail: expect.stringContaining(corruptAllowed),
      },
      {
        type: 'task.delivery_contract_invalid',
        at: T0,
        taskId: 'bad-forbidden',
        field: 'forbiddenPaths',
        index: 0,
        entry: corruptForbidden,
        reason: 'whitespace',
        detail: expect.stringContaining(corruptForbidden),
      },
      expect.objectContaining({ type: 'task.wake_planned', taskId: 'good' }),
    ]);
    expect(h.warns).toEqual([
      expect.stringContaining('任务=bad-allowed delivery.allowedPaths[0]'),
      expect.stringContaining('任务=bad-forbidden delivery.forbiddenPaths[0]'),
    ]);
    expect(h.service.snapshot().events.filter((event) => event.type === 'task.delivery_contract_invalid')).toHaveLength(2);
  });

  test('没接泵时的读口响应：503 + unavailable（与别的读口未附着时同一口径）', () => {
    expect(dispatchPumpUnavailableResponse()).toEqual({
      status: 503,
      body: { success: false, error: 'dispatch pump not attached', code: 'unavailable' },
    });
  });

  test('开关显式关（STRATIX_DISPATCH_WAKE=0）的唤醒实现只打一行日志并记事件，不真的起进程；半开探活在日志里标出来', async () => {
    let at = T0;
    const lines: string[] = [];
    const events: DispatchPumpEvent[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-loud',
      now: () => at,
      logger: (line) => lines.push(line),
      onEvent: (event) => events.push(event),
      // 这条用例验的是日志实现的形状（FIX4b · R3-01 起缺省是真唤醒，日志实现要显式关才走）。
      env: { STRATIX_DISPATCH_WAKE: '0' },
      ports: {
        getState: () => ({ tasks: [task('t1')] }),
        issueWakeTicket: (input) => createWakeTicketTable({ now: () => at }).issueWakeTicket(input),
        readPolicy: () => policyWith(),
        readRegistry: () => [record('mini')],
        // T0 那一拍通道报了 429 ⇒ 池退避 60 秒；之后通道恢复。
        rateLimitSnapshot: () => (at === T0 ? { now: T0, channels: [channel('open', 1)] } : { now: at, channels: [channel('closed', 1)] }),
      },
    });
    expect((await tickOf(service, T0)).plans).toEqual([]);
    expect(lines).toEqual([]);

    // 退避期满 ⇒ 半开探活。没有注入 wake ⇒ 走缺省实现：只有一行日志（不带票）。
    at = T0 + 61_000;
    const probe = await tickOf(service, at);
    expect(probe.plans[0].plan.probe).toBe(true);
    expect(lines).toEqual(['[dispatch-pump] 唤醒 worker=openclaw+mini#0 任务=t1（备选 无）【半开探活】']);
    expect(events.map((event) => event.type)).toEqual(['task.wake_planned']);
  });
});

describe('调度泵服务：票据日志', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('票还活着 ⇒ 那个并发位算占着、任务不重派；票过期 ⇒ 重排；租约每拍续', async () => {
    const h = harness({
      dataDir: root,
      holderId: 'pump-a',
      tasks: [task('t1', scope(['src/a'])), task('t2', scope(['src/b']))],
      registry: [record('mini', { concurrency: 1 })],
    });
    expect((await tickOf(h.service, T0)).plans.map((entry) => entry.plan.taskId)).toEqual(['t1']);

    // 票活着：t1 已点名（等 worker 来认领），mini 唯一的并发位被它占着 ⇒ t2 没空位。
    h.setClock(T0 + INTERVAL);
    const held = await tickOf(h.service, T0 + INTERVAL);
    expect(held.plans).toEqual([]);
    expect(held.decision).toMatchObject({ queued: 2, plans: 0, ticketed: 1, blocked: { worker_busy: 1 } });
    expect(h.wakes).toHaveLength(1);
    expect(h.table.size).toBe(1);
    // 续租：acquiredAt 不变，renewedAt / expiresAt 往后推。
    expect(readLease(h.leasePath)).toEqual({
      version: 1,
      holderId: 'pump-a',
      acquiredAt: T0,
      renewedAt: T0 + INTERVAL,
      expiresAt: T0 + INTERVAL + TTL,
    });

    // 票过期 ⇒ 不再占位，t1 重新排、重新签一张新票。泵签的票比票台缺省的 10 分钟长
    // （SAC FIX2 · F-23：≥ 首个租约 + 10 分钟）—— 走到票台缺省期限之后它仍占着位，要到泵的期限过了才让位。
    const stillLive = T0 + DEFAULT_WAKE_TICKET_TTL_MS + 1;
    h.setClock(stillLive);
    expect(h.table.peekWakeTicket(h.wakes[0].ticket.secret)).not.toBeNull();
    expect((await tickOf(h.service, stillLive)).plans).toEqual([]);
    expect(h.wakes).toHaveLength(1);

    const later = T0 + PUMP_WAKE_TICKET_TTL_MS + 1;
    h.setClock(later);
    const again = await tickOf(h.service, later);
    expect(again.plans.map((entry) => entry.plan.taskId)).toEqual(['t1']);
    expect(h.wakes).toHaveLength(2);
    expect(h.wakes[1].ticket.id).not.toBe(h.wakes[0].ticket.id);
    expect(h.wakes[1].ticket.expiresAt).toBe(later + PUMP_WAKE_TICKET_TTL_MS);
  });

  test('泵签的唤醒票有效期 ≥ 首个租约 + 10 分钟（SAC FIX2 · F-23）；票台自己的缺省值仍是 10 分钟', async () => {
    const h = harness({
      dataDir: root,
      holderId: 'pump-a',
      tasks: [task('t1', scope(['src/a']))],
      registry: [record('mini', { concurrency: 1 })],
    });
    expect((await tickOf(h.service, T0)).plans).toHaveLength(1);

    expect(PUMP_WAKE_TICKET_TTL_MS).toBeGreaterThanOrEqual(15 * 60_000 + 10 * 60_000);
    expect(h.wakes[0].ticket.expiresAt).toBe(T0 + PUMP_WAKE_TICKET_TTL_MS);
    // 签票口收到的入参里带着这个 ttlMs（不是落回票台的缺省值）。
    expect(h.table.peekWakeTicket(h.wakes[0].ticket.secret)).toMatchObject({ expiresAt: T0 + PUMP_WAKE_TICKET_TTL_MS });
    expect(DEFAULT_WAKE_TICKET_TTL_MS).toBe(10 * 60_000);
  });

  test('唤醒端口抛错 ⇒ 那张票从泵的票据日志撤掉、下一拍重排；泵不死', async () => {
    let attempts = 0;
    const failing: DispatchPumpWake = () => {
      attempts += 1;
      if (attempts === 1) throw new Error('worker 的会话起不来');
    };
    const table = createWakeTicketTable({ now: () => T0 });
    const events: DispatchPumpEvent[] = [];
    const warns: string[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-fail',
      now: () => T0,
      warn: (line) => warns.push(line),
      wake: failing,
      onEvent: (event) => events.push(event),
      ports: {
        getState: () => ({ tasks: [task('t1')] }),
        issueWakeTicket: (input) => table.issueWakeTicket(input),
        readPolicy: () => policyWith(),
        readRegistry: () => [record('mini')],
      },
    });
    const first = await tickOf(service, T0);
    expect(first).toMatchObject({ leader: true, wakeFailed: 1, problem: null });
    expect(first.plans).toHaveLength(1);
    expect(first.plans[0].wakeFailed).toBe(true);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('唤醒 worker 失败');
    expect(warns[0]).toContain('worker=openclaw+mini#0 任务=t1');
    // 事件照记：这一拍安排过唤醒（wake_planned），端口抛错后再记一笔失败（wake_failed，B05b 起的新合同）。
    expect(events.map((event) => event.type)).toEqual(['task.wake_planned', 'task.wake_failed']);
    const failed = events.find(
      (event): event is Extract<DispatchPumpEvent, { type: 'task.wake_failed' }> => event.type === 'task.wake_failed'
    );
    expect(failed).toMatchObject({ taskId: 't1', workerId: 'openclaw+mini#0' });
    expect(failed?.detail).toContain('worker 的会话起不来');

    // 下一拍：同一个任务重新排、重新签票，这次叫醒了。
    const second = await tickOf(service, T0 + INTERVAL);
    expect(second.plans.map((entry) => [entry.plan.taskId, entry.wakeFailed])).toEqual([['t1', false]]);
    expect(second.wakeFailed).toBe(0);
    expect(attempts).toBe(2);
  });

  test('签票口抛错 ⇒ 这一拍作废但报告带得回来（problem），下一拍照常', async () => {
    let broken = true;
    const table = createWakeTicketTable({ now: () => T0 });
    const warns: string[] = [];
    const events: DispatchPumpEvent[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-a',
      now: () => T0,
      tuning: NO_POOL_THROTTLE,
      warn: (line) => warns.push(line),
      onEvent: (event) => events.push(event),
      // 用例主体是票据日志回滚（FIX4b · R3-01 起缺省真唤醒会起真进程，这里显式关掉）。
      env: { STRATIX_DISPATCH_WAKE: '0' },
      ports: {
        getState: () => ({ tasks: [task('t1'), task('t2', scope(['src/b']))] }),
        issueWakeTicket: (input) => {
          if (broken) throw new Error('票台坏了');
          return table.issueWakeTicket(input);
        },
        readPolicy: () => policyWith(),
        readRegistry: () => [record('mini', { concurrency: 2 })],
      },
    });
    const first = await tickOf(service, T0);
    expect(first).toMatchObject({ leader: true, wakeFailed: 0 });
    expect(first.decision?.plans).toBe(2);
    expect(first.plans).toEqual([]);
    expect(first.problem).toBe('签唤醒票失败：票台坏了');
    expect(events).toEqual([]);
    expect(warns).toEqual(['[dispatch-pump] 签唤醒票失败：票台坏了']);

    broken = false;
    const second = await tickOf(service, T0 + INTERVAL);
    expect(second.problem).toBeNull();
    expect(second.plans).toHaveLength(2);
    expect(events.map((event) => event.type)).toEqual(['task.wake_planned', 'task.wake_planned']);
  });

  test('读口抛错 ⇒ 这一拍作废（problem），泵不死，下一拍照常', async () => {
    let broken = true;
    const warns: string[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-a',
      now: () => T0,
      warn: (line) => warns.push(line),
      // 第二拍会真出计划（FIX4b · R3-01 起缺省真唤醒会起真进程，这里显式关掉）。
      env: { STRATIX_DISPATCH_WAKE: '0' },
      ports: {
        getState: () => {
          if (broken) throw new Error('世界态读不出来');
          return { tasks: [task('t1')] };
        },
        issueWakeTicket: (input) => createWakeTicketTable({ now: () => T0 }).issueWakeTicket(input),
        readPolicy: () => policyWith(),
        readRegistry: () => [record('mini')],
      },
    });
    const first = await tickOf(service, T0);
    expect(first).toMatchObject({ leader: true, lease: 'create', plans: [], decision: null, problem: '这一拍出错：世界态读不出来' });
    expect(warns).toEqual(['[dispatch-pump] 这一拍出错：世界态读不出来（下一拍照常）']);
    // 租约已经拿到了（出错在读世界态之后）⇒ 快照里仍是 leader，文件在。
    expect(service.snapshot().leader).toBe(true);
    expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);

    broken = false;
    const second = await tickOf(service, T0 + INTERVAL);
    expect(second).toMatchObject({ leader: true, lease: 'renew', problem: null, decision: { plans: 1 } });
  });
});

describe('调度泵服务：回执唯一绑定（SAC FIX5 · R4-01）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('泵签的票带 bindTaskId；票被换成了别的任务 ⇒ task.wake_receipt_mismatch 告警 + 票撤掉、绑定任务当拍重排', async () => {
    const h = harness({
      dataDir: path.join(root, 'data'),
      holderId: 'pump-a',
      tasks: [task('b1')],
      registry: [record('mini', { concurrency: 2 })],
      tuning: NO_POOL_THROTTLE,
    });

    // 第一拍：b1 排队 ⇒ 计划 b1 → openclaw+mini#0；票绑定 b1
    const first = await tickOf(h.service, T0);
    expect(first.plans).toHaveLength(1);
    const ticketId = first.plans[0].wakeTicketId;
    expect(h.wakes[0].plan.taskId).toBe('b1');
    expect(h.wakes[0].ticket.id).toBe(ticketId);

    // worker 没拿这张票领 b1，反而让另一条任务 a1 挂着这张票的认领记录 —— 回执与绑定不符
    h.setTasks([
      {
        ...task('a1'),
        status: 'running',
        startedAt: T0 + 1_000,
        pipeline: { stage: 'implementing', attempts: 1 },
        claim: {
          workerId: 'openclaw+mini#0',
          epoch: 1,
          claimedAt: T0 + 1_000,
          leaseUntil: T0 + 901_000,
          wakeTicketId: ticketId,
        },
      },
      task('b1'),
    ]);

    // 第二拍：泵校验绑定 ⇒ 告警事件 + 票从票据日志撤掉；b1 不再被这张票占着 ⇒ 当拍重排给空位 #1
    const second = await tickOf(h.service, T0 + INTERVAL);

    expect(h.events).toEqual([
      expect.objectContaining({ type: 'task.wake_planned', taskId: 'b1', wakeTicketId: ticketId }),
      {
        type: 'task.wake_receipt_mismatch',
        at: T0 + INTERVAL,
        taskId: 'b1',
        claimedTaskId: 'a1',
        workerId: 'openclaw+mini#0',
        wakeTicketId: ticketId,
      },
      expect.objectContaining({ type: 'task.wake_planned', taskId: 'b1' }),
    ]);
    expect(h.warns.some((line) => line.includes('回执绑定不符'))).toBe(true);
    expect(second.plans).toHaveLength(1);
    expect(second.plans[0].plan).toMatchObject({ taskId: 'b1', worker: { id: 'openclaw+mini#1' } });
    expect(second.plans[0].wakeTicketId).not.toBe(ticketId);
  });

  test('绑定票被它绑定的任务自己换走 ⇒ 不告警、不撤票（合法认领不是错配）', async () => {
    const h = harness({
      dataDir: path.join(root, 'data'),
      holderId: 'pump-a',
      tasks: [task('b1')],
      registry: [record('mini', { concurrency: 1 })],
      tuning: NO_POOL_THROTTLE,
    });

    const first = await tickOf(h.service, T0);
    const ticketId = first.plans[0].wakeTicketId;

    // worker 拿这张票领了 b1 本尊：合法，票据日志原样留着（撑幂等窗口）
    h.setTasks([
      {
        ...task('b1'),
        status: 'running',
        startedAt: T0 + 1_000,
        pipeline: { stage: 'implementing', attempts: 1 },
        claim: {
          workerId: 'openclaw+mini#0',
          epoch: 1,
          claimedAt: T0 + 1_000,
          leaseUntil: T0 + 901_000,
          wakeTicketId: ticketId,
        },
      },
    ]);

    const second = await tickOf(h.service, T0 + INTERVAL);

    expect(h.events.every((event) => event.type !== 'task.wake_receipt_mismatch')).toBe(true);
    expect(h.warns.some((line) => line.includes('回执绑定不符'))).toBe(false);
    // b1 已在办（认领还在）⇒ 无人可派也不该重排它
    expect(second.plans).toHaveLength(0);
  });
});

describe('调度泵服务：leader 租约（数据目录上只有一个持有者在泵）', () => {
  let root: string;
  let dataDir: string;
  let leasePath: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
    dataDir = path.join(root, 'data');
    leasePath = path.join(dataDir, LEADER_LEASE_FILE);
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('互斥：同一时刻只有一个进程泵；对方到期 / 租约文件坏了 ⇒ 接管；接管后原持有者转待命', async () => {
    const tasks = [task('t1')];
    const a = harness({ dataDir, holderId: 'pump-a', tasks });
    const b = harness({ dataDir, holderId: 'pump-b', tasks });

    // a 先到 ⇒ 建租约、泵一拍。
    expect(await tickOf(a.service, T0)).toMatchObject({ leader: true, lease: 'create', decision: { plans: 1 } });
    // b 同一瞬间的下一拍：租约是 a 的、没过期 ⇒ 不泵、不签票、不叫人。
    expect(await tickOf(b.service, T0)).toMatchObject({
      leader: false,
      lease: 'standby',
      retryAt: T0 + TTL,
      decision: null,
      plans: [],
    });
    expect(b.wakes).toEqual([]);
    expect(b.table.size).toBe(0);
    expect(b.events).toEqual([]);
    expect(readLease(leasePath).holderId).toBe('pump-a');
    // a 续租：acquiredAt 不变。
    expect(await tickOf(a.service, T0 + INTERVAL)).toMatchObject({ leader: true, lease: 'renew' });
    expect(readLease(leasePath)).toMatchObject({ holderId: 'pump-a', acquiredAt: T0, expiresAt: T0 + INTERVAL + TTL });

    // a 不再续（当作它没了）：租约没到期之前 b 还是待命。
    expect(await tickOf(b.service, T0 + INTERVAL + TTL - 1)).toMatchObject({ leader: false, retryAt: T0 + INTERVAL + TTL });
    // 到期之后 b 接管。
    const takeoverAt = T0 + INTERVAL + TTL + 1;
    expect(await tickOf(b.service, takeoverAt)).toMatchObject({ leader: true, lease: 'takeover', decision: { plans: 1 } });
    expect(b.wakes).toHaveLength(1);
    expect(readLease(leasePath)).toEqual({
      version: 1,
      holderId: 'pump-b',
      acquiredAt: takeoverAt,
      renewedAt: takeoverAt,
      expiresAt: takeoverAt + TTL,
    });
    // a 回来了：租约已是别人的 ⇒ 待命，说一声。
    expect(await tickOf(a.service, takeoverAt + 1)).toMatchObject({ leader: false, lease: 'standby', retryAt: takeoverAt + TTL });
    expect(a.wakes).toHaveLength(1);
    expect(a.service.snapshot().leader).toBe(false);
    expect(a.warns.some((line) => line.includes('租约已被别的进程接走'))).toBe(true);

    // 租约文件坏了（说不清有主）⇒ 接管。
    fs.writeFileSync(leasePath, '{ 不是租约');
    const repairAt = takeoverAt + INTERVAL;
    expect(await tickOf(a.service, repairAt)).toMatchObject({ leader: true, lease: 'takeover' });
    expect(readLease(leasePath).holderId).toBe('pump-a');
  });

  test('两个进程同时看到「没主」：只有一个建得成，另一个这一拍待命', async () => {
    const tasks = [task('t1')];
    const real = createFileLeaseStore(dataDir);
    // a 的落盘件：读的时候还没人建；写之前另一个进程（b）先把租约建好了。
    let raced = false;
    const racing: DispatchPumpLeaseStore = {
      read: () => real.read(),
      write: (lease, action) => {
        if (!raced) {
          raced = true;
          real.write(
            { version: 1, holderId: 'pump-b', acquiredAt: T0, renewedAt: T0, expiresAt: T0 + TTL },
            'create'
          );
        }
        return real.write(lease, action);
      },
      release: (holderId) => real.release(holderId),
    };
    const a = harness({ dataDir, holderId: 'pump-a', tasks, leaseStore: racing });
    const report = await tickOf(a.service, T0);

    // a 的 wx 建失败了；回读是 b 的 ⇒ 这一拍不泵。
    expect(report).toMatchObject({ leader: false, lease: 'standby', retryAt: T0 + TTL });
    expect(a.wakes).toEqual([]);
    expect(readLease(leasePath).holderId).toBe('pump-b');
    expect(a.warns).toEqual([]);
    expect(fs.readdirSync(dataDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('stop 释放租约：只删自己的那份；停了之后不再拍、也不能再起；重复 stop 幂等', async () => {
    const a = harness({ dataDir, holderId: 'pump-a', tasks: [task('t1')] });
    const b = harness({ dataDir, holderId: 'pump-b', tasks: [task('t1')] });
    await tickOf(a.service, T0);
    expect(fs.existsSync(leasePath)).toBe(true);

    // b 从没持有过：stop 不碰 a 的租约。
    b.service.stop();
    expect(fs.existsSync(leasePath)).toBe(true);

    a.service.stop();
    a.service.stop();
    expect(fs.existsSync(leasePath)).toBe(false);
    expect(a.service.snapshot()).toMatchObject({ running: false, leader: false });
    expect(await a.service.tick(T0 + INTERVAL)).toBeNull();
    expect(a.service.start()).toBe(false);
    expect(a.wakes).toHaveLength(1);

    // 租约放掉了 ⇒ 另一个进程下一拍直接接手（新建，不用等谁到期）。
    const c = harness({ dataDir, holderId: 'pump-c', tasks: [task('t1')] });
    expect(await tickOf(c.service, T0 + INTERVAL)).toMatchObject({ leader: true, lease: 'create' });
    expect(readLease(leasePath).holderId).toBe('pump-c');
  });

  test('stop 时还有一拍在跑 ⇒ 等它收尾再放租约；剩下的唤醒不再发', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wakes: WakeCall[] = [];
    const service = createDispatchPumpService({
      dataDir,
      holderId: 'pump-a',
      now: () => T0,
      tuning: NO_POOL_THROTTLE,
      ports: {
        getState: () => ({ tasks: [task('t1', scope(['src/a'])), task('t2', scope(['src/b']))] }),
        issueWakeTicket: (input) => createWakeTicketTable({ now: () => T0 }).issueWakeTicket(input),
        readPolicy: () => policyWith(),
        readRegistry: () => [record('mini', { concurrency: 2 })],
      },
      wake: async (plan, ticket) => {
        wakes.push({ plan, ticket });
        await gate;
      },
    });
    const pending = service.tick(T0);
    // 第一条的唤醒卡着；这一拍还没跑完 ⇒ 下一拍跳过（不重入）。
    expect(await service.tick(T0)).toBeNull();
    expect(service.snapshot().skippedTicks).toBe(1);

    service.stop();
    expect(fs.existsSync(leasePath)).toBe(true);
    release();
    const report = await pending;
    expect(report?.decision?.plans).toBe(2);
    // 第一条发出去了，第二条在停机后不再发（计划还是那两条）。
    expect(report?.plans).toHaveLength(1);
    expect(wakes).toHaveLength(1);
    expect(fs.existsSync(leasePath)).toBe(false);
    expect(service.snapshot()).toMatchObject({ leader: false, running: false });
  });
});

describe('调度泵服务：定时器（缺省 10 秒一拍，可配；起停干净无泄漏）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('定时触发：start 之后按节拍自己跑；重复 start 幂等；stop 之后不再拍、定时器清干净', async () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    try {
      const wakes: WakeCall[] = [];
      const warns: string[] = [];
      // 不注入时钟 ⇒ 真时钟；票台也用真时钟（票的过期时刻与泵看到的「现在」是同一把尺子）。
      const table = createWakeTicketTable();
      const service = createDispatchPumpService({
        dataDir: root,
        holderId: 'pump-timer',
        intervalMs: 8,
        warn: (line) => warns.push(line),
        wake: (plan, ticket) => {
          wakes.push({ plan, ticket });
        },
        ports: {
          getState: () => ({ tasks: [task('t1')] }),
          issueWakeTicket: (input) => table.issueWakeTicket(input),
          readPolicy: () => policyWith(),
          readRegistry: () => [record('mini')],
        },
      });
      expect(service.snapshot().intervalMs).toBe(8);
      expect(service.start()).toBe(true);
      expect(service.start()).toBe(false);
      expect(service.snapshot().running).toBe(true);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);

      // 首拍在一个节拍之后：跑过至少两拍（第一拍签票；后面的拍看到票还活着，不再签）。
      await waitFor(() => service.snapshot().ticks >= 2, '定时器按节拍跑了两拍');
      expect(wakes).toHaveLength(1);
      expect(warns).toEqual([]);
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);

      service.stop();
      const ticksAtStop = service.snapshot().ticks;
      expect(service.snapshot().running).toBe(false);
      // 再等好几个节拍：拍数不涨（定时器真的停了）。
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(service.snapshot().ticks).toBe(ticksAtStop);
      expect(setIntervalSpy).toHaveBeenCalledTimes(clearIntervalSpy.mock.calls.length);
      // 租约释放了。
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
    }
  });

  test('节拍间隔不合法 ⇒ 用缺省 10 秒并告警', () => {
    const warns: string[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-bad-interval',
      now: () => T0,
      intervalMs: 0,
      warn: (line) => warns.push(line),
      ports: {
        getState: () => ({}),
        issueWakeTicket: (input) => createWakeTicketTable().issueWakeTicket(input),
      },
    });
    expect(service.snapshot().intervalMs).toBe(DEFAULT_PUMP_INTERVAL_MS);
    expect(warns).toEqual([`[dispatch-pump] 节拍间隔不合法（0），改用缺省 ${DEFAULT_PUMP_INTERVAL_MS} 毫秒`]);
  });

  test('池级唤醒间隔缺省 = 节拍的九成：同一个池两次唤醒至少隔 9 秒（可调项能改）', async () => {
    const tasks = [task('t1', scope(['src/a'])), task('t2', scope(['src/b']))];
    const registry = [record('mini', { concurrency: 2 })];
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks, registry });
    // 一拍只叫醒 mini 里的一个；8 秒后还被节流挡着；满 9 秒才轮到第二个。
    expect((await tickOf(h.service, T0)).plans).toHaveLength(1);
    expect(await tickOf(h.service, T0 + 8_000)).toMatchObject({ plans: [], decision: { blocked: { pool_throttled: 1 } } });
    expect((await tickOf(h.service, T0 + 9_000)).plans).toHaveLength(1);

    // 关掉节流 ⇒ 同一拍两个都叫。
    const free = harness({ dataDir: path.join(root, 'free'), holderId: 'pump-free', tasks, registry, tuning: NO_POOL_THROTTLE });
    expect((await tickOf(free.service, T0)).plans).toHaveLength(2);
  });
});

describe('调度泵服务：池的退避与半开（经限流熔断器的读口）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('退避：池的通道报了 429 ⇒ 这一池退避 60 秒不派；半开：期满放一个探活名额，没再报错 ⇒ 恢复', async () => {
    const tasks = [task('t1', scope(['src/a'])), task('t2', scope(['src/b']))];
    // 探活窗口收短到 30 秒（缺省 90 秒，见 pump.test.ts），好让「恢复」发生在 t1 的 90 秒软预留之内。
    const h = harness({
      dataDir: root,
      holderId: 'pump-a',
      tasks,
      registry: [record('mini', { concurrency: 2 })],
      tuning: { ...NO_POOL_THROTTLE, probeWindowMs: 30_000 },
    });
    h.setBreaker({ now: T0, channels: [channel('open', 1)] });

    // 退避：不签票、不叫人；池视图说清退避到什么时候。
    const tripped = await tickOf(h.service, T0);
    expect(tripped).toMatchObject({ leader: true, plans: [], wakeFailed: 0 });
    expect(tripped.decision).toMatchObject({ candidates: 0, plans: 0, blocked: { pool_backoff: 2 } });
    expect(tripped.pools[0]).toMatchObject({
      pool: 'mini',
      status: 'backoff',
      backoffLevel: 1,
      backoffUntil: T0 + 60_000,
      probeBusy: false,
      breakerUntil: T0 + 300_000,
      planned: 0,
    });
    // 报错的是 openclaw 通道；别的池（策略里有、登记表里还没接 worker）不受牵连。
    expect(tripped.pools[1]).toMatchObject({ pool: 'pro', status: 'closed' });
    expect(h.wakes).toEqual([]);
    expect(h.table.size).toBe(0);
    h.setClock(T0 + INTERVAL);
    expect((await tickOf(h.service, T0 + INTERVAL)).pools[0]).toMatchObject({ status: 'backoff', backoffLevel: 1 });

    // 退避期满；熔断器那条通道还停在 open（冷却已过、还没人去 admit —— A2 的熔断器要等一次 admit
    // 才转 half_open）⇒ 泵放一个探活名额，只放一个。
    const staleOpen: PumpBreakerSnapshot = {
      now: T0 + 61_000,
      channels: [{ key: 'openclaw', kinds: ['openclaw'], view: { status: 'open', cooldownUntil: T0 + 30_000, failures: 1, generation: 1 } }],
    };
    h.setClock(T0 + 61_000);
    h.setBreaker(staleOpen);
    const probing = await tickOf(h.service, T0 + 61_000);
    expect(probing.decision?.plans).toBe(1);
    expect(probing.plans.map((entry) => [entry.plan.taskId, entry.plan.probe])).toEqual([['t1', true]]);
    expect(probing.pools[0]).toMatchObject({ status: 'half_open', probeBusy: true, backoffLevel: 1, planned: 1 });
    expect(h.wakes[0].plan.probe).toBe(true);
    expect(h.events.map((event) => (event.type === 'task.wake_planned' ? event.probe : null))).toEqual([true]);
    // 名额被占期间其余的等：下一拍不派第二条。
    h.setClock(T0 + 61_000 + INTERVAL);
    expect(await tickOf(h.service, T0 + 61_000 + INTERVAL)).toMatchObject({
      plans: [],
      decision: { plans: 0, ticketed: 1, blocked: { pool_half_open: 1 } },
    });

    // 探活窗口过了没再报错（世代号没变）⇒ 恢复正常：t2 照常派（t1 的票还活着，不重派）。
    const recoveredAt = T0 + 61_000 + 30_000 + 1;
    h.setClock(recoveredAt);
    h.setBreaker({ ...staleOpen, now: recoveredAt });
    const recovered = await tickOf(h.service, recoveredAt);
    expect(recovered.pools[0]).toMatchObject({ status: 'closed', probeBusy: false, backoffLevel: 1 });
    expect(recovered.plans.map((entry) => [entry.plan.taskId, entry.plan.probe])).toEqual([['t2', false]]);
    // 读口里看得到最近一拍的池视图。
    expect(h.service.snapshot().last?.pools[0]).toMatchObject({ status: 'closed', inFlight: 2 });
  });
});

describe('调度泵服务：unmatched（等太久仍无人可领）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('记 task.unmatched（带原因与挡下的门）并在读口列出；同一任务同一原因只记一次；原因变了再记', async () => {
    const waited = 11 * 60_000;
    const hard = task('hard', { difficulty: 'hard', createdAt: T0 - waited });
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [task('fresh', { difficulty: 'hard', createdAt: T0 - 600_000 })] });

    // 刚到线（10 分钟）不算。
    const fresh = await tickOf(h.service, T0);
    expect(fresh.unmatched).toEqual([]);
    expect(fresh.decision).toMatchObject({ plans: 0, unmatched: 0, blocked: { tier_insufficient: 1 } });

    h.setTasks([hard]);
    h.setClock(T0 + INTERVAL);
    const first = await tickOf(h.service, T0 + INTERVAL);
    expect(first.unmatched).toEqual([
      { taskId: 'hard', queuedMs: waited + INTERVAL, reason: 'tier', blocks: ['tier_insufficient'], detail: expect.any(String) },
    ]);
    expect(first.unmatchedNew).toBe(1);
    expect(first.decision).toMatchObject({ candidates: 0, plans: 0, unmatched: 1, blocked: { tier_insufficient: 1 } });
    expect(h.events).toEqual([
      {
        type: 'task.unmatched',
        at: T0 + INTERVAL,
        taskId: 'hard',
        queuedMs: waited + INTERVAL,
        reason: 'tier',
        blocks: ['tier_insufficient'],
        detail: expect.any(String),
      },
    ]);
    // 读口里列着它（给「需要你」的投影接线用）。
    expect(h.service.httpResponse().body.data.last?.unmatched).toEqual(first.unmatched);

    // 下一拍还是同一个原因 ⇒ 列表里仍有它，但不再重复记事件。
    h.setClock(T0 + 2 * INTERVAL);
    const second = await tickOf(h.service, T0 + 2 * INTERVAL);
    expect(second.unmatched.map((item) => item.taskId)).toEqual(['hard']);
    expect(second.unmatchedNew).toBe(0);
    expect(h.events).toHaveLength(1);

    // 原因变了（登记表整个没了 ⇒ 没有任何 worker）⇒ 再记一次。
    h.setRegistry([]);
    h.setClock(T0 + 3 * INTERVAL);
    const third = await tickOf(h.service, T0 + 3 * INTERVAL);
    expect(third.unmatched).toEqual([expect.objectContaining({ taskId: 'hard', reason: 'tier', blocks: ['no_worker'] })]);
    expect(third.unmatchedNew).toBe(1);
    expect(h.events).toHaveLength(2);

    // 任务离开队列（被领走 / 取消）后又回来 ⇒ 重新记。
    h.setRegistry([record('mini', { concurrency: 2 }), record('pro')]);
    h.setTasks([]);
    await h.service.tick(T0 + 4 * INTERVAL);
    h.setTasks([hard]);
    h.setClock(T0 + 5 * INTERVAL);
    const again = await tickOf(h.service, T0 + 5 * INTERVAL);
    expect(again.unmatchedNew).toBe(1);
    expect(again.unmatched.map((item) => item.taskId)).toEqual(['hard']);
  });
});

describe('调度泵服务：unmatched 清单进 needs-you 收件箱（投影接线）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
    // 进程内那份失配清单是跨用例的全局（产品路径就是它）：每个用例从干净状态起步。
    processUnmatchedInbox().clear();
  });
  afterEach(() => {
    processUnmatchedInbox().clear();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('泵产出 unmatched ⇒ 投影里出现对应条目；同一任务重复产出不堆叠', async () => {
    const waited = 11 * 60_000;
    const hard = task('hard', { difficulty: 'hard', createdAt: T0 - waited });
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [hard] });

    // 一拍：这条任务排队太久没人能领 ⇒ 泵记下 unmatched。
    const first = await tickOf(h.service, T0);
    expect(first.unmatched.map((item) => item.taskId)).toEqual(['hard']);

    // 收件箱里就是这一拍的当前清单（带任务上下文：入队时刻 / 标题 / 原因 / 挡下的门）。
    expect(processUnmatchedInbox().list()).toEqual([
      expect.objectContaining({
        id: 'hard',
        reason: 'tier',
        since: T0 - waited,
        queuedMs: waited,
        blocks: ['tier_insufficient'],
      }),
    ]);
    expect(processUnmatchedInbox().list()[0].title).toContain('（hard）');

    // 投影里出现对应条目（kind=unmatched、人话文案、带任务上下文）。
    const summary = buildNeedsYouSummary({ now: T0 });
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({
      id: 'unmatched:hard',
      kind: 'unmatched',
      taskId: 'hard',
      since: T0 - waited,
      waitingMs: waited,
      action: { tool: 'stratix_task_status', args: { task_id: 'hard' } },
    });
    expect(summary.items[0].detail).toContain('排队超过时限仍无人可领');
    expect(summary.counts.unmatched).toBe(1);

    // 下一拍还是同一条 ⇒ 收件箱里一份、投影里一条（不堆叠）。
    h.setClock(T0 + INTERVAL);
    const second = await tickOf(h.service, T0 + INTERVAL);
    expect(second.unmatched.map((item) => item.taskId)).toEqual(['hard']);
    expect(processUnmatchedInbox().list()).toHaveLength(1);
    const again = buildNeedsYouSummary({ now: T0 + INTERVAL });
    expect(again.items.filter((item) => item.kind === 'unmatched')).toHaveLength(1);
    expect(again.counts.unmatched).toBe(1);

    // 任务被领走（不再排队）⇒ 下一拍清单清空，收件箱里不再有它。
    h.setTasks([]);
    h.setClock(T0 + 2 * INTERVAL);
    await tickOf(h.service, T0 + 2 * INTERVAL);
    expect(processUnmatchedInbox().list()).toEqual([]);
    expect(buildNeedsYouSummary({ now: T0 + 2 * INTERVAL }).items).toEqual([]);
  });
});

describe('调度泵服务：缺省从数据目录读策略与登记表（每拍读一次，不缓存）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('文件没有 ⇒ 没人可领；写进去之后下一拍就生效（与 MCP 工具写的是同一份文件）', async () => {
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [task('t1')], defaultPolicySource: true });
    const empty = await tickOf(h.service, T0);
    expect(empty).toMatchObject({ leader: true, plans: [] });
    expect(empty.decision).toMatchObject({ queued: 1, workers: 0, candidates: 0 });
    expect(empty.pools).toEqual([]);

    // 登记表（A0 的落盘件）+ 策略（A2 的落盘件）写进同一个数据目录。
    createNodeCapabilityStore({ dataDir: root }).save({ records: [record('mini')] });
    createDispatchPolicyService({ dataDir: root }).set(
      policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } }, priority: { default: ['mini'], byKind: {} } }),
      { actor: 'test', reason: '接一个池' }
    );

    h.setClock(T0 + INTERVAL);
    const wired = await tickOf(h.service, T0 + INTERVAL);
    expect(wired.plans.map((entry) => entry.plan.worker.id)).toEqual(['openclaw+mini#0']);
    expect(wired.pools[0]).toMatchObject({ pool: 'mini', capacity: 1 });

    // 策略文件坏了 ⇒ 降级用缺省策略（A2 的口径：告警、不抛）：泵不死，照常出计划（池次序落到登记表里的池）。
    const warns: string[] = [];
    fs.writeFileSync(path.join(root, 'dispatch-policy.json'), '{ 坏了');
    // 等上一张票过期（泵签的票 = 首个租约 + 10 分钟）后才会再出计划。
    h.setClock(T0 + INTERVAL + PUMP_WAKE_TICKET_TTL_MS + INTERVAL);
    const degraded = await tickOf(h.service, T0 + INTERVAL + PUMP_WAKE_TICKET_TTL_MS + INTERVAL);
    expect(degraded.problem).toBeNull();
    expect(degraded.plans).toHaveLength(1);
    expect(warns).toEqual([]);
  });

  test('pool 必填的迁移（FIX4b · R3-08）：缺 pool 的存量记录 ⇒ 按「策略第一个池」回填并写回盘；告警带 pool_required；worker 可派', async () => {
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [task('t1')], defaultPolicySource: true });
    // 落一份缺 pool 的登记表（旧格式）+ 两池策略（mini 在前）。
    const poolLess = parseCapabilityRecord({
      key: 'openclaw+ghost',
      runtime: 'openclaw',
      model: 'ghost',
      competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    });
    if (!poolLess) throw new Error('夹具记录不合法');
    createNodeCapabilityStore({ dataDir: root }).save({ records: [poolLess] });
    createDispatchPolicyService({ dataDir: root }).set(
      policyWith({
        pools: { mini: { modelFamilies: ['mini'], concurrency: 1 }, pro: { modelFamilies: ['pro'], concurrency: 1 } },
        priority: { default: ['mini', 'pro'], byKind: {} },
      }),
      { actor: 'test', reason: '接两个池' }
    );

    const report = await tickOf(h.service, T0);
    // 回填成第一个池 mini ⇒ worker 进了 mini 池、出了计划。
    expect(report.plans.map((entry) => [entry.plan.worker.id, entry.plan.worker.pool])).toEqual([['openclaw+ghost#0', 'mini']]);
    expect(h.warns.some((line) => line.includes('pool_required') && line.includes('openclaw+ghost'))).toBe(true);
    // 盘上已写回：读回来 pool=mini。
    const reread = createNodeCapabilityStore({ dataDir: root, logger: () => {} }).load();
    expect(reread.records[0]).toMatchObject({ key: 'openclaw+ghost', pool: 'mini' });
    h.service.stop();
  });
});

// ============================================================================
// 真唤醒开关（SAC B05b）：STRATIX_DISPATCH_WAKE=1 才把缺省 wake 接成真 adapter
// ============================================================================

/** 可结算的假句柄（与 wake-adapter.test.ts 同一形状；这里是泵接线测试，只关心 spawn 与退出码）。 */
interface PumpFakeHandle {
  readonly handle: {
    readonly stdout: AsyncIterable<string>;
    readonly stderr: AsyncIterable<string>;
    readonly exit: Promise<number>;
    readonly killTree: (signal?: NodeJS.Signals) => void;
  };
  readonly exitWith: (code: number) => void;
}

interface PumpSpawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly fake: PumpFakeHandle;
}

/** 假进程工厂：记录 spawn、句柄可手动结算退出码。 */
function pumpFakeFactory(): {
  readonly spawns: PumpSpawn[];
  readonly factory: NonNullable<Parameters<typeof createDispatchPumpService>[0]['wakeProcessFactory']>;
} {
  const spawns: PumpSpawn[] = [];
  const factory = (command: string, args: readonly string[], options: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> }) => {
    let resolveExit!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const fake: PumpFakeHandle = {
      handle: {
        stdout: (async function* () {
          /* 不产生输出 */
        })(),
        stderr: (async function* () {
          /* 不产生输出 */
        })(),
        exit,
        killTree: () => {
          /* 测试里不用 */
        },
      },
      exitWith: (code) => resolveExit(code),
    };
    spawns.push({ command, args, cwd: options.cwd, env: options.env, fake });
    return fake.handle;
  };
  return { spawns, factory };
}

describe('调度泵服务：真唤醒开关 STRATIX_DISPATCH_WAKE（SAC B05b）', () => {
  let root: string;
  let previousSandboxRo: string | undefined;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-wake-'));
    // 本组用例盯的是**旧形态**唤醒 argv（泵的接线，不是沙箱形状）⇒ 把沙箱开关钉在关。
    // 沙箱形态由 wake-adapter 的专门用例覆盖（SAC B06b）。
    previousSandboxRo = process.env.STRATIX_SANDBOX_RO;
    process.env.STRATIX_SANDBOX_RO = '0';
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (previousSandboxRo === undefined) delete process.env.STRATIX_SANDBOX_RO;
    else process.env.STRATIX_SANDBOX_RO = previousSandboxRo;
  });

  /** 等到 spawn 发生（spawn 前有 mkdir 的 await，不是同步的）。 */
  async function untilSpawns(spawns: readonly PumpSpawn[], count: number): Promise<void> {
    const start = Date.now();
    while (spawns.length < count) {
      if (Date.now() - start > 2_000) throw new Error(`等待 spawn 超时（期望第 ${count} 次）`);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }

  /** 造一个「开关 + 假工厂」的服务（任务 / 登记表 / 策略同 harness 的缺省）。 */
  function wakeHarness(
    spawns: PumpSpawn[],
    factory: NonNullable<Parameters<typeof createDispatchPumpService>[0]['wakeProcessFactory']>,
    patch: {
      readonly env?: Readonly<Record<string, string | undefined>>;
      /** 注入回合收尾裁决口（R3-02 的退出上报用；R4-03 起请求必带 claimEpoch）。 */
      readonly endPullTaskRound?: (request: {
        readonly taskId: string;
        readonly outputTail: string;
        readonly claimEpoch?: number;
      }) => unknown;
      /** 注入票据召回口（SAC FIX5 · R4-03）：退出上报按 secret 召回认领 epoch 与实际换来的任务。 */
      readonly recallConsumedWakeTicket?: (secret: string) => {
        readonly consumedEpoch?: number;
        readonly consumedForTaskId?: string;
      } | null;
    } = {}
  ) {
    const at = { now: T0 };
    const table = createWakeTicketTable({ now: () => at.now });
    const issued: IssuedWakeTicket[] = [];
    const events: DispatchPumpEvent[] = [];
    const lines: string[] = [];
    const warns: string[] = [];
    const tasks = [task('t1')];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-wake',
      now: () => at.now,
      logger: (line) => lines.push(line),
      warn: (line) => warns.push(line),
      wakeStartupConfirmMs: 60,
      ...(patch.env !== undefined ? { env: patch.env } : {}),
      wakeProcessFactory: factory,
      onEvent: (event) => events.push(event),
      tuning: NO_POOL_THROTTLE,
      ports: {
        getState: () => ({ tasks, missions: [] }),
        issueWakeTicket: (input) => {
          const ticket = table.issueWakeTicket(input);
          issued.push(ticket);
          return ticket;
        },
        rateLimitSnapshot: () => ({ channels: [channel('closed', 0)], now: at.now }),
        readPolicy: () => policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } }, priority: { default: ['mini'], byKind: {} } }),
        readRegistry: () => [record('mini')],
        ...(patch.endPullTaskRound !== undefined ? { endPullTaskRound: patch.endPullTaskRound } : {}),
        ...(patch.recallConsumedWakeTicket !== undefined
          ? { recallConsumedWakeTicket: patch.recallConsumedWakeTicket }
          : {}),
      },
    });
    return { service, events, lines, warns, issued, at };
  }

  test('开关显式关（STRATIX_DISPATCH_WAKE=0）：wake 仍是日志实现 —— 一个进程都不起、不记 wake_spawned、日志行逐字同旧', async () => {
    const { spawns, factory } = pumpFakeFactory();
    for (const env of [{ STRATIX_DISPATCH_WAKE: '0' }, { STRATIX_DISPATCH_WAKE: ' 0 ' }]) {
      const h = wakeHarness(spawns, factory, { env });
      const report = await tickOf(h.service, T0);
      expect(report.plans).toHaveLength(1);
      expect(report.plans[0]?.wakeFailed).toBe(false);
      expect(spawns).toHaveLength(0);
      expect(h.events.filter((event) => event.type === 'task.wake_spawned')).toEqual([]);
      expect(h.lines.filter((line) => line.startsWith('[dispatch-pump] 唤醒 worker='))).toEqual([
        '[dispatch-pump] 唤醒 worker=openclaw+mini#0 任务=t1（备选 无）',
      ]);
      h.service.stop();
    }
  });

  test('开关缺省（未设 / 空串）⇒ 开（SAC FIX4b · R3-01）：一拍真起 worker、记 wake_spawned，与显式 1 同一行为', async () => {
    const { spawns, factory } = pumpFakeFactory();
    for (const env of [undefined, { STRATIX_DISPATCH_WAKE: undefined }, { STRATIX_DISPATCH_WAKE: '' }]) {
      const before = spawns.length;
      const h = wakeHarness(spawns, factory, { env });
      const report = await tickOf(h.service, T0);
      await untilSpawns(spawns, before + 1);
      expect(report.plans).toHaveLength(1);
      expect(report.plans[0]?.wakeFailed).toBe(false);
      expect(spawns).toHaveLength(before + 1);
      const spawned = h.events.find(
        (event): event is Extract<DispatchPumpEvent, { type: 'task.wake_spawned' }> => event.type === 'task.wake_spawned'
      );
      expect(spawned).toMatchObject({ taskId: 't1', workerId: 'openclaw+mini#0', channel: 'openclaw' });
      h.service.stop();
      spawns[before].fake.exitWith(0);
    }
  });

  test('开关取值非法 ⇒ 告警 + 按关处理（不猜用户想不想起真进程）', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const h = wakeHarness(spawns, factory, { env: { STRATIX_DISPATCH_WAKE: 'true' } });
    await tickOf(h.service, T0);
    expect(spawns).toHaveLength(0);
    expect(h.warns.some((line) => line.includes('STRATIX_DISPATCH_WAKE') && line.includes('按缺省日志实现'))).toBe(true);
    h.service.stop();
  });

  test('开关开：一拍真起 worker（exec argv、--cwd、TMPDIR 钉数据目录）、记 task.wake_spawned、报告 wakeFailed=false', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const h = wakeHarness(spawns, factory, { env: { STRATIX_DISPATCH_WAKE: '1' } });
    const report = await tickOf(h.service, T0);
    await untilSpawns(spawns, 1);
    expect(spawns).toHaveLength(1);
    expect(spawns[0].command).toBe('openclaw');
    expect(spawns[0].args[0]).toBe('agent');
    expect(spawns[0].args[1]).toBe('exec');
    expect(spawns[0].cwd).toBe(path.join(root, 'task-workspaces', 't1', 'worktree'));
    expect(spawns[0].env).toEqual({ TMPDIR: path.join(root, 'tmp') });
    // 票的 secret 进了 prompt（凭据投递），不进日志与事件。
    const prompt = spawns[0].args[spawns[0].args.length - 1];
    expect(prompt).toContain(report.plans[0]?.plan.taskId);
    const ticketSecret = h.issued[0]?.secret;
    if (ticketSecret === undefined) throw new Error('夹具前置不成立：票读不出来');
    expect(prompt).toContain(ticketSecret);
    for (const line of h.lines) expect(line).not.toContain(ticketSecret);
    // 事件：wake_spawned 带 taskId / workerId / channel / wakeTicketId。
    const spawned = h.events.find((event): event is Extract<DispatchPumpEvent, { type: 'task.wake_spawned' }> => event.type === 'task.wake_spawned');
    expect(spawned).toMatchObject({
      taskId: 't1',
      workerId: 'openclaw+mini#0',
      channel: 'openclaw',
      wakeTicketId: report.plans[0]?.wakeTicketId,
    });
    expect(report.plans[0]).toMatchObject({ wakeFailed: false });
    expect(report.wakeFailed).toBe(0);
    h.service.stop();
    spawns[0].fake.exitWith(0);
  });

  test('开关开：重试一次仍失败 ⇒ 记 task.wake_failed、票从泵的票据日志撤掉、下一拍重排', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const h = wakeHarness(spawns, factory, { env: { STRATIX_DISPATCH_WAKE: '1' } });
    const pending = h.service.tick(T0);
    await untilSpawns(spawns, 1);
    spawns[0].fake.exitWith(1);
    await untilSpawns(spawns, 2);
    spawns[1].fake.exitWith(1);
    const report = await pending;
    if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
    expect(report.plans[0]).toMatchObject({ wakeFailed: true });
    expect(report.wakeFailed).toBe(1);
    const failed = h.events.find((event): event is Extract<DispatchPumpEvent, { type: 'task.wake_failed' }> => event.type === 'task.wake_failed');
    expect(failed).toMatchObject({ taskId: 't1', workerId: 'openclaw+mini#0' });
    expect(failed?.detail).toContain('启动即退出');
    // 票已撤：同一拍里泵的票据日志不再有这张票（下一拍同一并发位可以重新出计划）。
    h.at.now = T0 + INTERVAL;
    const next = await tickOf(h.service, T0 + INTERVAL);
    expect(next.plans).toHaveLength(1);
    expect(next.plans[0]?.wakeTicketId).not.toBe(report.plans[0]?.wakeTicketId);
    h.service.stop();
    for (const spawn of spawns) spawn.fake.exitWith(0);
  });

  test('worker 进程退出有人管（R3-02 基础上 fencing 必选，SAC FIX5 · R4-03）：退出上报带票里召回的认领 epoch', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const ends: { readonly taskId: string; readonly outputTail: string; readonly claimEpoch?: number }[] = [];
    const h = wakeHarness(spawns, factory, {
      env: { STRATIX_DISPATCH_WAKE: '1' },
      endPullTaskRound: (request) => void ends.push(request),
      // 票台召回口：这一票消费时记下的认领 epoch 是 7（夹具直接给，泵只管转交）。
      recallConsumedWakeTicket: () => ({ consumedEpoch: 7 }),
    });
    await tickOf(h.service, T0);
    await untilSpawns(spawns, 1);
    // 窗口 60ms 已在 tickOf 里过完 ⇒ 进程此刻退出属于「跑过窗口」的退出，必须上报。
    spawns[0].fake.exitWith(9);
    const start = Date.now();
    while (ends.length === 0) {
      if (Date.now() - start > 2_000) throw new Error('等待超时：endPullTaskRound 没被调');
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    // fencing 必选：claimEpoch 必须来自票（consumedEpoch），不是裸报（task-service 侧拿它对认领记录做对账）。
    expect(ends).toEqual([{ taskId: 't1', outputTail: '', claimEpoch: 7 }]);
    expect(h.lines.some((line) => line.includes('worker 进程退出') && line.includes('任务=t1') && line.includes('epoch=7'))).toBe(true);
    h.service.stop();
  });

  test('票召不回（worker 没认领过就退出）⇒ 没有可收尾的回合：不调 endPullTaskRound，日志记跳过（SAC FIX5 · R4-03）', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const ends: { readonly taskId: string; readonly outputTail: string; readonly claimEpoch?: number }[] = [];
    const h = wakeHarness(spawns, factory, {
      env: { STRATIX_DISPATCH_WAKE: '1' },
      endPullTaskRound: (request) => void ends.push(request),
      // 召回不到（票没被消费 / 票已不在档）⇒ 泵没有 epoch 可带，绝不能裸报。
      recallConsumedWakeTicket: () => null,
    });
    await tickOf(h.service, T0);
    await untilSpawns(spawns, 1);
    spawns[0].fake.exitWith(9);
    // 给 fire-and-forget 的退出上报留出落地时间；此后 endPullTaskRound 必须仍然没被调。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ends).toEqual([]);
    expect(h.lines.some((line) => line.includes('worker 进程退出') && line.includes('无已消费的唤醒票'))).toBe(true);
    h.service.stop();
  });

  test('备选认领：绑定票被换成备选后进程退出 ⇒ 收尾的是备选，不是计划点名的首选（SAC FIX6 · N1）', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const ends: { readonly taskId: string; readonly outputTail: string; readonly claimEpoch?: number }[] = [];
    const h = wakeHarness(spawns, factory, {
      env: { STRATIX_DISPATCH_WAKE: '1' },
      endPullTaskRound: (request) => void ends.push(request),
      // 票消费留档：计划点名 t1（wakeHarness 的唯一任务 = 首选），但首选 90 秒软预留后被别人
      //   领走，认领入口合法把票换成备选 t-alt —— consumedForTaskId / consumedEpoch 都记的是
      //   备选那一笔（票消费时记下，两条不同任务的 epoch 通常同为首轮 1，对不上也换不出备选）。
      recallConsumedWakeTicket: () => ({ consumedEpoch: 1, consumedForTaskId: 't-alt' }),
    });
    await tickOf(h.service, T0);
    await untilSpawns(spawns, 1);
    // worker 进程无结局退出（崩溃 / 被杀 / 跑完没调 complete）：此刻属于「跑过启动窗口」的退出。
    spawns[0].fake.exitWith(9);
    const start = Date.now();
    while (ends.length === 0) {
      if (Date.now() - start > 2_000) throw new Error('等待超时：endPullTaskRound 没被调');
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    // 修前的错：上报的 taskId 取计划首选 t1 ⇒ 别人在办的首选被误判 worker_exited_without_result，
    //   真正在办的备选 t-alt 永远没人收尾。修后：上报绑定票实际换来的备选。
    expect(ends).toEqual([{ taskId: 't-alt', outputTail: '', claimEpoch: 1 }]);
    expect(
      h.lines.some((line) => line.includes('worker 进程退出') && line.includes('任务=t-alt') && line.includes('epoch=1'))
    ).toBe(true);
    // 日志明示这次是备选换票（运维可读，secret 不出现）。
    expect(h.lines.some((line) => line.includes('合法换成备选'))).toBe(true);
    h.service.stop();
  });

  test('显式注入 wake 时开关不起作用（注入优先；注入的实现回 void ⇒ 不记 wake_spawned）', async () => {
    const { spawns, factory } = pumpFakeFactory();
    const injected: string[] = [];
    const at = { now: T0 };
    const table = createWakeTicketTable({ now: () => at.now });
    const events: DispatchPumpEvent[] = [];
    const service = createDispatchPumpService({
      dataDir: root,
      holderId: 'pump-injected',
      now: () => at.now,
      env: { STRATIX_DISPATCH_WAKE: '1' },
      wake: (plan) => {
        injected.push(plan.taskId);
      },
      wakeProcessFactory: factory,
      onEvent: (event) => events.push(event),
      tuning: NO_POOL_THROTTLE,
      ports: {
        getState: () => ({ tasks: [task('t1')], missions: [] }),
        issueWakeTicket: (input) => table.issueWakeTicket(input),
        rateLimitSnapshot: () => ({ channels: [channel('closed', 0)], now: at.now }),
        readPolicy: () => policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } }, priority: { default: ['mini'], byKind: {} } }),
        readRegistry: () => [record('mini')],
      },
    });
    const report = await tickOf(service, T0);
    expect(injected).toEqual(['t1']);
    expect(spawns).toHaveLength(0);
    expect(events.some((event) => event.type === 'task.wake_spawned')).toBe(false);
    expect(report.plans[0]).toMatchObject({ wakeFailed: false });
    service.stop();
  });

  test('parseWakeSwitch（纯函数）：缺省 / 空白 / 1 是开（R3-01 起缺省真唤醒）；0 是显式关；其它取值报非法（不回显取值）', () => {
    expect(parseWakeSwitch(undefined)).toEqual({ ok: true, enabled: true });
    expect(parseWakeSwitch('')).toEqual({ ok: true, enabled: true });
    expect(parseWakeSwitch('  ')).toEqual({ ok: true, enabled: true });
    expect(parseWakeSwitch('1')).toEqual({ ok: true, enabled: true });
    expect(parseWakeSwitch(' 1 ')).toEqual({ ok: true, enabled: true });
    expect(parseWakeSwitch('0')).toEqual({ ok: true, enabled: false });
    expect(parseWakeSwitch(' 0 ')).toEqual({ ok: true, enabled: false });
    const invalid = parseWakeSwitch('true');
    expect(invalid).toMatchObject({ ok: false });
    if (!invalid.ok) expect(invalid.error).not.toContain('true');
    expect(DISPATCH_WAKE_ENV_VAR).toBe('STRATIX_DISPATCH_WAKE');
  });
});

describe('调度泵服务：副驾事件包出口（SAC D11 ③）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('unmatched 出口追加事件包到 <dataDir>/copilot-events.jsonl；同一任务同一原因只追加一次；原因变了再追加', async () => {
    const waited = 11 * 60_000;
    const hard = task('hard', { difficulty: 'hard', createdAt: T0 - waited });
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [hard] });
    const archivePath = path.join(root, COPILOT_EVENTS_FILE);
    // 懒加载：没事件没落盘（构造与每拍都不为空档付 IO）。
    expect(fs.existsSync(archivePath)).toBe(false);

    const first = await tickOf(h.service, T0);
    expect(first.unmatchedNew).toBe(1);
    const afterFirst = parseCopilotEventPackets(fs.readFileSync(archivePath, 'utf8'));
    expect(afterFirst.skipped).toBe(0);
    expect(afterFirst.packets).toStrictEqual([
      buildEventPacket(
        { kind: 'unmatched', taskId: 'hard', unmatchedReason: 'tier', detail: first.unmatched[0]?.detail },
        T0,
      ),
    ]);

    // 下一拍同一个原因 ⇒ 不重复追加（与 task.unmatched 事件同一份去重口径）。
    h.setClock(T0 + INTERVAL);
    const second = await tickOf(h.service, T0 + INTERVAL);
    expect(second.unmatchedNew).toBe(0);
    expect(parseCopilotEventPackets(fs.readFileSync(archivePath, 'utf8')).packets).toHaveLength(1);

    // 原因变了（登记表整个没了 ⇒ 挡下的门变成 no_worker）⇒ 去重签名变了 ⇒ 再追加一份包
    //（与 task.unmatched 事件同口径：UnmatchedReason 粗词不变，变的是 blocks / 说明）。
    h.setRegistry([]);
    h.setClock(T0 + 2 * INTERVAL);
    const third = await tickOf(h.service, T0 + 2 * INTERVAL);
    expect(third.unmatchedNew).toBe(1);
    const packets = parseCopilotEventPackets(fs.readFileSync(archivePath, 'utf8')).packets;
    expect(packets).toHaveLength(2);
    expect(packets[1]).toMatchObject({ kind: 'unmatched', taskId: 'hard' });
    expect(packets[1].reason).not.toBe(packets[0].reason);

    // 存档读口（读口 `GET /api/copilot-events` 的数据面）：最新的在前。
    const archive = createNodeCopilotEventArchive({ dataDir: root });
    expect(archive.list({ limit: 5 }).map((packet) => packet.createdAt)).toEqual([
      T0 + 2 * INTERVAL,
      T0,
    ]);
    h.service.stop();
  });

  test('copilotEvents 选项可注入替身；注入后缺省落盘件不动', async () => {
    const appended: CopilotEventPacket[] = [];
    const memory: CopilotEventArchive = {
      append: (packet) => appended.push(packet),
      list: ({ limit } = {}) => [...appended].slice(-(limit ?? 50)).reverse(),
    };
    const waited = 11 * 60_000;
    const hard = task('hard', { difficulty: 'hard', createdAt: T0 - waited });
    const h = harness({ dataDir: root, holderId: 'pump-a', tasks: [hard], copilotEvents: memory });
    await tickOf(h.service, T0);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ kind: 'unmatched', taskId: 'hard', context: { unmatchedReason: 'tier' } });
    expect(fs.existsSync(path.join(root, COPILOT_EVENTS_FILE))).toBe(false);
    h.service.stop();
  });
});

describe('createNodeCopilotEventArchive：jsonl 落盘件（SAC D11 ③）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const packetAt = (n: number, at = T0 + n): CopilotEventPacket =>
    buildEventPacket({ kind: 'unmatched', taskId: `t-${n}`, unmatchedReason: 'tier' }, at);

  test('懒加载 + 追加 + list（最新的在前、limit 缺省收幅）；换新实例从盘上读同一份', () => {
    const archive = createNodeCopilotEventArchive({ dataDir: root });
    const archivePath = path.join(root, COPILOT_EVENTS_FILE);
    expect(fs.existsSync(archivePath)).toBe(false);
    expect(archive.list()).toEqual([]);
    expect(fs.existsSync(archivePath)).toBe(false);
    const one = packetAt(1);
    const two = packetAt(2);
    archive.append(one);
    archive.append(two);
    expect(fs.readFileSync(archivePath, 'utf8').split('\n').filter((line) => line.trim() !== '')).toHaveLength(2);
    expect(archive.list()).toEqual([two, one]);
    expect(archive.list({ limit: 1 })).toEqual([two]);
    const again = createNodeCopilotEventArchive({ dataDir: root });
    expect(again.list()).toEqual([two, one]);
  });

  test('滚动丢弃最旧：档满后再追加走整档重写，档里留下的是最后 500 条', () => {
    const archivePath = path.join(root, COPILOT_EVENTS_FILE);
    // 预置 499 条（模拟历史档，直接写文件）。
    const seeded = Array.from({ length: 499 }, (_, i) => encodeCopilotEventPacket(packetAt(i)));
    fs.writeFileSync(archivePath, `${seeded.join('\n')}\n`);
    const archive = createNodeCopilotEventArchive({ dataDir: root });
    archive.append(packetAt(499, T0 + 499)); // 第 500 条：仍走追加
    expect(fs.readFileSync(archivePath, 'utf8').split('\n').filter((line) => line.trim() !== '')).toHaveLength(500);
    archive.append(packetAt(500, T0 + 500)); // 挤掉最旧 ⇒ 整档重写
    const after = parseCopilotEventPackets(fs.readFileSync(archivePath, 'utf8'));
    expect(after.packets).toHaveLength(500);
    expect(after.packets[0]).toMatchObject({ taskId: 't-1' });
    expect(after.packets[499]).toMatchObject({ taskId: 't-500' });
    expect(archive.list({ limit: 1 })[0]).toMatchObject({ taskId: 't-500' });
  });

  test('档里的坏行跳过（不冒充空档整档重写掉）；落盘失败只告警不抛', () => {
    const archivePath = path.join(root, COPILOT_EVENTS_FILE);
    fs.writeFileSync(
      archivePath,
      ['{broken json', encodeCopilotEventPacket(packetAt(1)), ''].join('\n'),
    );
    const archive = createNodeCopilotEventArchive({ dataDir: root });
    expect(archive.list()).toEqual([packetAt(1)]);
    // 落盘目标撞上同名目录：读档告警一条、追加失败告警一条，都不抛（旁路观测面不拦任务调度）。
    fs.rmSync(archivePath);
    fs.mkdirSync(archivePath);
    const warns: string[] = [];
    const failing = createNodeCopilotEventArchive({ dataDir: root, logger: (line) => warns.push(line) });
    expect(() => failing.append(packetAt(2))).not.toThrow();
    expect(warns.length).toBeGreaterThanOrEqual(1);
    expect(warns.some((line) => line.includes('[copilot-events]'))).toBe(true);
  });
});

// ============================================================================
// 池容量守卫（池归属与容量约束验收 · task_1797381363436_13）
// ============================================================================

describe('调度泵服务：池容量限流（同池在办达 concurrency ⇒ 排队不派、不抛错、不丢单）', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-pump-pool-capacity-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** 在办的那条：状态 running + 认领记录（形状照真实迁移补齐）—— 它占着 mini 的唯一并发位。 */
  const inFlight = (id: string, workerId: string): CharacterTask => ({
    ...task(id),
    status: 'running',
    startedAt: T0 - 1_000,
    pipeline: { stage: 'implementing', attempts: 1 },
    claim: { workerId, epoch: 1, claimedAt: T0 - 1_000, leaseUntil: T0 + 901_000 },
  });

  test('池满：这一拍不派新任务 —— 不签票、不叫醒、不抛错、不报无人可领；位子空出来下一拍就派（没丢单）', async () => {
    const h = harness({
      dataDir: path.join(root, 'pool-capacity'),
      holderId: 'pump-pool-capacity',
      tasks: [inFlight('in-flight', 'openclaw+mini#0'), task('queued')],
      registry: [record('mini', { concurrency: 1 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      tuning: NO_POOL_THROTTLE,
    });

    // ① 池满（策略 concurrency = 1、在办 1）⇒ 新任务排队不派。
    const report = await tickOf(h.service, T0);
    expect(report.problem).toBeNull();
    expect(report.plans).toEqual([]);
    expect(report.decision).toMatchObject({ queued: 1, considered: 1, plans: 0, blocked: { pool_full: 1 } });
    // 不抛错、不报「无人可领」（有人在办，做完就空出来 —— 瞬态门）。
    expect(report.unmatched).toEqual([]);
    expect(report.unmatchedNew).toBe(0);
    // 没人被点名：没签票、没叫醒 worker。
    expect(h.wakes).toEqual([]);
    expect(h.table.size).toBe(0);
    // 池读数：在办 1 / 上限 1。
    expect(report.pools.find((view) => view.pool === 'mini')).toMatchObject({ capacity: 1, inFlight: 1 });

    // ② 不丢单：在办那条收工（从在办列表里去掉）⇒ 同一条排队任务下一拍就派出去。
    h.setTasks([task('queued')]);
    const next = await tickOf(h.service, T0 + 60_000);
    expect(next.plans).toHaveLength(1);
    expect(next.plans[0]).toMatchObject({
      plan: { taskId: 'queued', worker: { id: 'openclaw+mini#0', pool: 'mini' } },
      wakeFailed: false,
    });
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].plan.taskId).toBe('queued');
  });

  test('池满不误报 unmatched：等得再久也不进 needs-you 的「无人可领」清单', async () => {
    // 这条排队任务入队已久（早过 unmatchedTimeoutMs = 10 分钟），但池满只是瞬态 ⇒ 不报。
    const old = task('queued', { createdAt: T0 - 30 * 60_000 });
    const h = harness({
      dataDir: path.join(root, 'pool-capacity-unmatched'),
      holderId: 'pump-pool-capacity-unmatched',
      tasks: [inFlight('in-flight', 'openclaw+mini#0'), old],
      registry: [record('mini', { concurrency: 1 })],
      policy: policyWith({ pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } } }),
      tuning: NO_POOL_THROTTLE,
    });

    const report = await tickOf(h.service, T0);
    expect(report.decision).toMatchObject({ blocked: { pool_full: 1 } });
    expect(report.unmatched).toEqual([]);
    expect(report.unmatchedNew).toBe(0);
  });
});
