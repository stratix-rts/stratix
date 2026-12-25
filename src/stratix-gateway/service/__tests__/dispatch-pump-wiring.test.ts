/**
 * 文件职责：调度泵的组合根接线（StratixService · SAC B05）单测 —— 验四层接线：
 *   ① 没接任务执行环 ⇒ `dispatchPump` 为 null；接了执行环 + 数据目录而没提 `dispatchPump` ⇒ **缺省开**
 *      （SAC FIX2 · F-06：此前要显式传才起，组合根从没传过 ⇒ 泵在产品里一次都没起过）；
 *   ② 接了 `dispatchPump` 但没接任务执行环 ⇒ 泵不起、如实告警（泵签的票要在执行环的票台里才认）；
 *   ③ 接了执行环 + 泵 ⇒ 泵在本进程跑、租约落在执行环的数据目录、stop 停泵并释放租约；
 *   ④ 端到端：泵按数据目录里的登记表（A0）与策略（A2）给排队中的拉取式任务签票，
 *      worker 拿这张票来认领 —— A1 的真认领入口（同一个 taskService 实例的票台）认。
 *   ⑤ F-06：开关 `STRATIX_DISPATCH_PUMP`（缺省开、明确写「关」才关）/ `dispatchPump: false` 显式关 /
 *      boot 链路（index.ts → boot.ts → createStratixService）缺省就把泵挂上、stop 收干净 /
 *      wake 缺省是真唤醒 adapter（FIX4b · R3-01：STRATIX_DISPATCH_WAKE 缺省开），显式写 0 才回退日志实现。
 * 输入：真临时目录 + 真 boot（createStratixService / bootStratixService）+ 只记录的假唤醒端口（不调真 CLI、不起真 worker）。
 * 输出：jest 断言。
 */

import fs from 'fs';
import path from 'path';

import { parseCapabilityRecord } from '../../../core/capability';
import { LEADER_LEASE_FILE, type DispatchPumpEvent } from '../../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../../core/dispatch-policy';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';

import type { TaskTransportFactory } from '../../../app/services/task-service';
import { SANDBOX_RO_ENV_VAR } from '../../../app/services/cli-transport/pid-namespace-command';
import type { ProcessFactory } from '../../../app/services/cli-transport/transport';
import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { DEFAULT_PUMP_INTERVAL_MS, DISPATCH_WAKE_ENV_VAR } from '../../../app/services/dispatch-pump-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import type { IssuedWakeTicket } from '../../../core/task';
import type { WakePlan } from '../../../core/dispatch';

/** 轮询等条件成立（spawn 前有 mkdir 等异步步，不是同步的）。 */
async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 2_000) throw new Error(`等待超时：${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

import { bootStratixService } from '../boot';
import {
  createStratixService,
  DISPATCH_PUMP_SWITCH_ENV,
  dispatchPumpSwitchEnabled,
} from '../stratix-service';

/** 临时根落在真正的系统 `/tmp`，不用 `os.tmpdir()`（同 boot-requeue-on-boot.test.ts：TMPDIR 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
/** 一个很大的节拍：测试里只手动触发（service.dispatchPump.tick()），不等定时器。 */
const NEVER_MS = 1_000_000_000;

/** 假 transport 工厂：拉取式任务不走旧的出队环，这里永远不会被调到；给个空的即可。 */
const idleTransport: TaskTransportFactory = () => {
  throw new Error('夹具前置不成立：泵测试里不该有人 spawn CLI');
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-dispatch-pump-wiring-'));
}

describe('调度泵接线（StratixService · SAC B05）', () => {
  let root: string;
  beforeEach(() => {
    root = tempDir();
  });
  afterEach(() => {
    resetBus();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('没接任务执行环 ⇒ dispatchPump 为 null、不告警（泵签的票没有票台可落）', () => {
    const service = createStratixService({ store: createStore() });
    expect(service.dispatchPump).toBeNull();
    expect(service.taskService).toBeNull();
    service.stop();
  });

  test('接了 dispatchPump 但没接任务执行环 ⇒ 泵不起，如实告警', () => {
    const warns: string[] = [];
    const service = createStratixService({
      store: createStore(),
      dispatchPump: { dataDir: root },
      logger: (line) => warns.push(line),
    });
    expect(service.dispatchPump).toBeNull();
    expect(warns).toContain('[Stratix][service] 接了调度泵但没接任务执行环：泵没有启动（它签的票要在执行环的票台里才认）');
    service.stop();
  });

  test('接了执行环 + 泵 ⇒ 泵在本进程跑（数据目录缺省取执行环的）；stop 停泵并释放租约', async () => {
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: { intervalMs: NEVER_MS },
    });
    try {
      const pump = service.dispatchPump;
      if (pump === null) throw new Error('夹具前置不成立：泵没起来');
      expect(pump.snapshot()).toMatchObject({ running: true, intervalMs: NEVER_MS, leader: false, ticks: 0 });
      const report = await pump.tick();
      expect(report).toMatchObject({ leader: true, lease: 'create' });
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);
    } finally {
      service.stop();
    }
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');
    expect(pump.snapshot().running).toBe(false);
    expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
  });

  test('端到端：泵按数据目录里的登记表与策略给排队中的拉取式任务签票；worker 拿票来认领，A1 的真认领入口认', async () => {
    createNodeCapabilityStore({ dataDir: root }).save({
      records: [
        parseCapabilityRecord({
          key: 'openclaw+mini',
          runtime: 'openclaw',
          model: 'mini',
          competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
          pool: 'mini',
        }) ?? unreachable(),
      ],
    });
    const policy: DispatchPolicy = {
      ...defaultPolicy(),
      pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } },
      priority: { default: ['mini'], byKind: {} },
    };
    createDispatchPolicyService({ dataDir: root }).set(policy, { actor: 'test', reason: '接一个池' });
    const wakes: { plan: WakePlan; ticket: IssuedWakeTicket }[] = [];
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: { wake: (plan, ticket) => void wakes.push({ plan, ticket }) },
    });
    try {
      const pump = service.dispatchPump;
      const taskService = service.taskService;
      if (pump === null || taskService === null) throw new Error('夹具前置不成立：泵或执行环没起来');

      // 入队一条拉取式任务（A1 的入队口：source = pull ⇒ 进待领池，不走旧的出队环）。
      const queued = service.task.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 拉取式任务\n\n正文',
        source: 'pull',
        labels: { kind: 'code' },
      });
      if (queued === null) throw new Error('夹具前置不成立：入队被拒');

      // 泵一拍：按登记表给这条任务签一张票（mini 只有一个并发位）。
      const report = await pump.tick();
      expect(report?.plans.map((entry) => [entry.plan.taskId, entry.plan.worker.id])).toEqual([[queued.id, 'openclaw+mini#0']]);
      expect(wakes).toHaveLength(1);

      // worker 拿这张票来认领：身份来自票，走的是同一个 taskService 实例的票台。
      const outcome = await taskService.claimPullTask({ wakeTicket: wakes[0].ticket.secret });
      expect(outcome).toMatchObject({ ok: true, receipt: { task_id: queued.id, worker_id: 'openclaw+mini#0' } });
      const claimed = service.store.getState().tasks?.find((item) => item.id === queued.id);
      expect(claimed).toMatchObject({ status: 'running', claim: { workerId: 'openclaw+mini#0', wakeTicketId: wakes[0].ticket.id } });

      // 在办占着 mini 唯一的并发位 ⇒ 后面排队的任务这一拍不派（池满）。
      const second = service.task.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 第二条\n\n正文',
        source: 'pull',
        labels: { kind: 'code' },
      });
      if (second === null) throw new Error('夹具前置不成立：入队被拒');
      const next = await pump.tick();
      expect(next?.decision).toMatchObject({ queued: 1, plans: 0, candidates: 0 });
      expect(wakes).toHaveLength(1);
    } finally {
      service.stop();
    }
  });

  // ---- SAC FIX2 · F-06：组合根接线 —— 缺省开、开关 STRATIX_DISPATCH_PUMP、起停干净 ----

  /** 只留组合根自己的接线日志（执行环开机另有自己的日志，比如限流熔断快照恢复，不属于这里验的接线）。 */
  function wiringLines(lines: readonly string[]): string[] {
    return lines.filter((line) => line.startsWith('[Stratix][service]'));
  }

  /** 设 / 还原开关（环境变量是进程级的：用完必须还原，不能漏给后面的用例）。 */
  function withPumpSwitch<T>(raw: string | undefined, run: () => T): T {
    const previous = process.env[DISPATCH_PUMP_SWITCH_ENV];
    if (raw === undefined) delete process.env[DISPATCH_PUMP_SWITCH_ENV];
    else process.env[DISPATCH_PUMP_SWITCH_ENV] = raw;
    try {
      return run();
    } finally {
      if (previous === undefined) delete process.env[DISPATCH_PUMP_SWITCH_ENV];
      else process.env[DISPATCH_PUMP_SWITCH_ENV] = previous;
    }
  }

  /** 造一个「登记表里有一个池 + 池里排着一条拉取式任务」的数据目录（缺省 wake 那条用例的前置）。 */
  function seedPoolWithQueuedTask(service: ReturnType<typeof createStratixService>): string {
    createNodeCapabilityStore({ dataDir: root }).save({
      records: [
        parseCapabilityRecord({
          key: 'openclaw+mini',
          runtime: 'openclaw',
          model: 'mini',
          competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
          pool: 'mini',
        }) ?? unreachable(),
      ],
    });
    const policy: DispatchPolicy = {
      ...defaultPolicy(),
      pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } },
      priority: { default: ['mini'], byKind: {} },
    };
    createDispatchPolicyService({ dataDir: root }).set(policy, { actor: 'test', reason: '接一个池' });
    const queued = service.task.assignTask({
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 拉取式任务\n\n正文',
      source: 'pull',
      labels: { kind: 'code' },
    });
    if (queued === null) throw new Error('夹具前置不成立：入队被拒');
    return queued.id;
  }

  test('F-06 缺省开：接了执行环 + 数据目录、没提 dispatchPump ⇒ 泵在本进程跑；stop 停泵、释放租约、不留定时器', async () => {
    // 假定时器：数得清「起泵多了几个定时器、stop 之后是不是一个不剩」。
    jest.useFakeTimers();
    try {
      const before = jest.getTimerCount();
      const service = createStratixService({
        store: createStore(),
        taskExecution: { createTransport: idleTransport, dataDir: root },
      });
      const pump = service.dispatchPump;
      if (pump === null) throw new Error('夹具前置不成立：泵没起来');
      expect(pump.snapshot()).toMatchObject({ running: true, intervalMs: DEFAULT_PUMP_INTERVAL_MS, ticks: 0 });
      // 多出来的正好三个：泵的节拍 + 执行环自己的租约巡检 + 孤儿收尾巡检（常挂，不随执行现场
      //   起停 —— task_1798191876454_1 起执行环恒挂这一条，判死收尾靠它；基线由 +2 调 +1）。
      expect(jest.getTimerCount()).toBe(before + 3);
      expect(await pump.tick()).toMatchObject({ leader: true, lease: 'create' });
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);

      service.stop();
      service.stop(); // 幂等：第二次 stop 什么都不做，也不抛。
      expect(pump.snapshot().running).toBe(false);
      expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
      expect(jest.getTimerCount()).toBe(before);
    } finally {
      jest.useRealTimers();
    }
  });

  /** 设 / 还原 wake 开关（同 withPumpSwitch：进程级环境变量，用完必须还原）。 */
  function withWakeSwitch<T>(raw: string | undefined, run: () => T): T {
    const previous = process.env[DISPATCH_WAKE_ENV_VAR];
    if (raw === undefined) delete process.env[DISPATCH_WAKE_ENV_VAR];
    else process.env[DISPATCH_WAKE_ENV_VAR] = raw;
    try {
      return run();
    } finally {
      if (previous === undefined) delete process.env[DISPATCH_WAKE_ENV_VAR];
      else process.env[DISPATCH_WAKE_ENV_VAR] = previous;
    }
  }

  /** 假 wake 进程工厂：记 spawn、回一个永不退出的句柄（启动确认靠窗口超时回成功）。 */
  function fakeWakeFactory(): {
    readonly spawns: { readonly command: string; readonly args: readonly string[]; readonly cwd?: string }[];
    readonly factory: ProcessFactory;
  } {
    const spawns: { command: string; args: readonly string[]; cwd?: string }[] = [];
    const factory: ProcessFactory = (command, args, options) => {
      spawns.push({ command, args, cwd: options.cwd });
      return {
        stdout: (async function* () {
          /* 不产生输出 */
        })(),
        stderr: (async function* () {
          /* 不产生输出 */
        })(),
        exit: new Promise<number>(() => {
          /* 永不退出：窗口过后 adapter 视为唤醒成功 */
        }),
        killTree: () => {
          /* 测试里不用 */
        },
      };
    };
    return { spawns, factory };
  }

  test('F-06 wake 端口日志实现（显式 STRATIX_DISPATCH_WAKE=0）：缺省接线下一拍签了票，唤醒只落一行日志（不调真 worker）', async () => {
    const lines: string[] = [];
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      logger: (line) => lines.push(line),
      dispatchPump: { env: { [DISPATCH_WAKE_ENV_VAR]: '0' } },
    });
    try {
      const pump = service.dispatchPump;
      if (pump === null) throw new Error('夹具前置不成立：泵没起来');
      const taskId = seedPoolWithQueuedTask(service);
      const report = await pump.tick();
      expect(report?.plans.map((entry) => [entry.plan.taskId, entry.plan.worker.id])).toEqual([[taskId, 'openclaw+mini#0']]);
      expect(lines.filter((line) => line.startsWith('[dispatch-pump] 唤醒 worker='))).toEqual([
        `[dispatch-pump] 唤醒 worker=openclaw+mini#0 任务=${taskId}（备选 无）`,
      ]);
    } finally {
      service.stop();
    }
  });

  test('F-06 wake 缺省开（FIX4b · R3-01）：缺省接线（不注开关、进程环境未设）走真唤醒 adapter —— shim 起进程、记 wake_spawned、stop 起停干净', async () => {
    // 沙箱开关钉在关：本用例断言的是 B06a 的 exec 形态（spawns[0].command === 'openclaw'），
    // 沙箱形态（B06b 缺省开）另有专门用例（wake-adapter 的 B06b describe）。不钉的话，spawn 形状
    // 取决于同 worker 里前序文件给进程环境留了什么（既有潜伏缺陷，SAC E14 排查全量 jest 偶挂时定位）。
    // 用完还原：进程级环境变量，不能漏给后面的用例。
    const previousSandbox = process.env[SANDBOX_RO_ENV_VAR];
    process.env[SANDBOX_RO_ENV_VAR] = '0';
    try {
      // 必须 await：回调是 async 的 —— 不 await 的话测试在同步前缀跑完就被判分，真正的断言在
      // 判分之后才作为孤儿续体跑，一挂就是 unhandled rejection、归属到 worker 里下一个文件的用例上。
      await withWakeSwitch(undefined, async () => {
        const { spawns, factory } = fakeWakeFactory();
        const lines: string[] = [];
        const events: DispatchPumpEvent[] = [];
        const service = createStratixService({
          store: createStore(),
          taskExecution: { createTransport: idleTransport, dataDir: root },
          logger: (line) => lines.push(line),
          dispatchPump: {
            intervalMs: NEVER_MS,
            wakeProcessFactory: factory,
            wakeStartupConfirmMs: 50,
            onEvent: (event) => events.push(event),
          },
        });
        try {
          const pump = service.dispatchPump;
          if (pump === null) throw new Error('夹具前置不成立：泵没起来');
          const taskId = seedPoolWithQueuedTask(service);
          const report = await pump.tick();
          expect(report?.plans.map((entry) => entry.plan.taskId)).toEqual([taskId]);
          // 真 adapter：spawn 出 openclaw exec、worktree 目录落盘、wake_spawned 入事件环；日志实现那行没了。
          await until(() => spawns.length > 0, '等 wake adapter 起 shim worker');
          expect(spawns).toHaveLength(1);
          expect(spawns[0].command).toBe('openclaw');
          expect(spawns[0].args[0]).toBe('agent');
          expect(spawns[0].args[1]).toBe('exec');
          const worktreePath = path.join(root, 'task-workspaces', taskId, 'worktree');
          expect(spawns[0].cwd).toBe(worktreePath);
          expect(fs.existsSync(worktreePath)).toBe(true);
          const spawned = events.find(
            (event): event is Extract<DispatchPumpEvent, { type: 'task.wake_spawned' }> => event.type === 'task.wake_spawned'
          );
          expect(spawned).toMatchObject({ taskId, workerId: 'openclaw+mini#0', channel: 'openclaw' });
          expect(lines.filter((line) => line.startsWith('[dispatch-pump] 唤醒 worker='))).toEqual([]);
          // 起停干净：stop 停泵、释放租约，第二次 stop 幂等不抛。
          service.stop();
          service.stop();
          expect(pump.snapshot().running).toBe(false);
          expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
        } finally {
          service.stop();
        }
      });
    } finally {
      if (previousSandbox === undefined) delete process.env[SANDBOX_RO_ENV_VAR];
      else process.env[SANDBOX_RO_ENV_VAR] = previousSandbox;
    }
  });

  test('F-06 开关 STRATIX_DISPATCH_PUMP：明确写「关」才关（压过显式设置）并如实告警；没设 / 写别的值照常起', () => {
    const execution = (): Parameters<typeof createStratixService>[0] => ({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: { intervalMs: NEVER_MS },
    });
    for (const off of ['0', 'false', 'OFF', ' no ']) {
      withPumpSwitch(off, () => {
        const warns: string[] = [];
        const service = createStratixService({ ...execution(), logger: (line) => warns.push(line) });
        expect(service.dispatchPump).toBeNull();
        expect(wiringLines(warns)).toEqual(['[Stratix][service] 调度泵被 STRATIX_DISPATCH_PUMP 关闭：本进程不起泵']);
        expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);
        service.stop();
      });
    }
    for (const on of [undefined, '', '1', 'true', 'on', '写歪了的值']) {
      withPumpSwitch(on, () => {
        const service = createStratixService(execution());
        expect(service.dispatchPump).not.toBeNull();
        service.stop();
      });
    }
  });

  test('F-06 dispatchPumpSwitchEnabled（纯函数）：只有 0 / false / off / no 是关', () => {
    for (const off of ['0', 'false', 'False', 'off', 'NO', ' 0 ']) expect(dispatchPumpSwitchEnabled(off)).toBe(false);
    for (const on of [undefined, '', '1', 'true', 'on', 'yes', 'open', '00']) expect(dispatchPumpSwitchEnabled(on)).toBe(true);
    expect(DISPATCH_PUMP_SWITCH_ENV).toBe('STRATIX_DISPATCH_PUMP');
  });

  test('F-06 dispatchPump: false ⇒ 显式关：压过缺省开，不起泵、不告警（这是调用方的明确意图，不是缺件）', () => {
    const warns: string[] = [];
    const service = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport, dataDir: root },
      dispatchPump: false,
      logger: (line) => warns.push(line),
    });
    expect(service.dispatchPump).toBeNull();
    expect(service.taskService).not.toBeNull();
    expect(wiringLines(warns)).toEqual([]);
    service.stop();
  });

  test('F-06 没有数据目录 ⇒ 缺省开也起不了：静默（没人数落一个没被要的泵）；显式接了才告警', () => {
    const implicitWarns: string[] = [];
    const implicit = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport },
      logger: (line) => implicitWarns.push(line),
    });
    expect(implicit.dispatchPump).toBeNull();
    expect(wiringLines(implicitWarns)).toEqual([]);
    implicit.stop();

    const explicitWarns: string[] = [];
    const explicit = createStratixService({
      store: createStore(),
      taskExecution: { createTransport: idleTransport },
      dispatchPump: { intervalMs: NEVER_MS },
      logger: (line) => explicitWarns.push(line),
    });
    expect(explicit.dispatchPump).toBeNull();
    expect(wiringLines(explicitWarns)).toEqual(['[Stratix][service] 接了调度泵但没给数据目录：泵没有启动（leader 租约文件要有地方落）']);
    explicit.stop();
  });

  test('F-06 boot 链路（index.ts → boot.ts → createStratixService）：带数据目录开机，泵缺省就在跑；stop 收干净', async () => {
    const booted = bootStratixService({
      store: createStore(),
      dataDir: root,
      detectAgents: false,
      createTransport: idleTransport,
    });
    const pump = booted.service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：boot 之后泵没起来');
    expect(pump.snapshot()).toMatchObject({ running: true, intervalMs: DEFAULT_PUMP_INTERVAL_MS });
    expect(await pump.tick()).toMatchObject({ leader: true });
    expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(true);

    booted.stop();
    expect(pump.snapshot().running).toBe(false);
    expect(fs.existsSync(path.join(root, LEADER_LEASE_FILE))).toBe(false);

    // 开关关着开机：同一条链路上泵不挂。
    const switchedOff = withPumpSwitch('0', () =>
      bootStratixService({ store: createStore(), dataDir: root, detectAgents: false, createTransport: idleTransport }),
    );
    expect(switchedOff.service.dispatchPump).toBeNull();
    switchedOff.stop();
  });
});

function unreachable(): never {
  throw new Error('夹具记录不合法');
}
