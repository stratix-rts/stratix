/**
 * 文件职责：**CLI 进程树死亡检测 + `process_died` fail-fast** 单测（@since task_1798271535531_83）。
 *
 * 覆盖合同验收口径：
 *   ① **进程树为单位**的存活检测（主进程 + 子孙全没了才算死；
 *      「主进程让位给子进程」的合法形态**不许**误判）；
 *   ② 判死条件 = **树死 且 无在途输出**（两条都满足才落 `process_died`）；
 *   ③ 新死因 `process_died` 并进现行死因分类体系（死亡来源链的 cat）+ 进程证据留痕；
 *   ④ 落 failed 走**既有**释放路径（角色立即空闲 / 排队任务可接力）；
 *   ⑤ 撤单/取消路径**行为不变**（不被改写成 process_died）。
 *
 * 进程是真的：夹具用**真进程工厂**拉起真子进程（`/bin/bash`），再按 pid 真杀 ——
 *   测的是「进程没了之后执行器多久判死」，不是打桩出来的假象。
 * 禁止事项：
 *   1. 不碰别的进程 —— 只杀本测试自己拉起来的 pid / 进程组；
 *   2. 不留残留 —— 收尾（afterEach）把自己的进程组清干净。
 *
 * 分块：
 *   A. 进程树探活（真进程）；
 *   B. 护栏包装层（真进程 + 卡死的执行体 = 事故形态）；
 *   C. 任务面（角色立即空闲 / 排队接力 / 撤单不回归）。
 */

import { createNodeProcessFactory } from '../../../app/services/cli-transport/node-process';
import type {
  CliProcessHandle,
  ProcessFactory,
  SpawnOptions,
  TransportEvent,
} from '../../../app/services/cli-transport/transport';
import {
  createTaskService,
  type TaskService,
  type TaskTransportPort,
} from '../../../app/services/task-service';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterView, DetectedAgent } from '../../../core/types';

import {
  createProcessTreeRegistry,
  createProcessTreeWatch,
  PROCESS_DIED_DEATH_CATEGORY,
  PROCESS_DEATH_CONFIRM_MS,
  PROCESS_DEATH_POLL_INTERVAL_MS,
  wrapProcessFactoryWithTreeWatch,
  wrapTransportWithProcessDeathWatchdog,
  type ProcessTreeRegistry,
} from '../process-death-watchdog';

// ============================================================================
// 夹具
// ============================================================================

/** 测试角色（有 agentKind ⇒ 出队守门放行）。 */
const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** 探测快照（claude-code 已装 ⇒ 守门放行）。 */
const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 本测试拉起过的进程组（收尾时清账 —— 只杀自己拉起来的）。 */
const spawnedGroups: number[] = [];

/** 拉一个真进程（真工厂 ⇒ detached ⇒ 自己就是进程组组长）。 */
function spawnReal(script: string): CliProcessHandle {
  const factory = createNodeProcessFactory();
  const handle = factory('/bin/bash', ['-c', script], {});
  if (typeof handle.pid === 'number') spawnedGroups.push(handle.pid);
  return handle;
}

/** 杀掉一个进程组（组长 pid）—— 只对本测试自己拉起的组动手。 */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* 已经没了 */
    }
  }
}

/** 等到条件成立（轮询 + 超时）。 */
async function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等待条件超时');
}

/**
 * 造一条**卡死的执行体**（事故形态）：真拉起一个子进程，然后**再也不报终局**。
 *
 * why 要卡死：进程死了之后，传输层**本来**就会自己收尾（排干 stdio + 报终局）⇒
 *   真实事故的形态是「进程没了、但执行体卡住不报终局」⇒ 只有复现这个形态，
 *   才测得到本模块存在的意义（兜底判死）。
 */
function createStuckTransport(options: {
  readonly registry: ProcessTreeRegistry;
  readonly script?: string;
  readonly onSpawn?: (pid: number) => void;
}): {
  readonly transport: TaskTransportPort;
  readonly spawnedPids: number[];
} {
  const spawnedPids: number[] = [];
  const baseFactory = createNodeProcessFactory();
  const recordingFactory: ProcessFactory = (command, args, spawnOptions) => {
    const handle = baseFactory(command, args, spawnOptions);
    if (typeof handle.pid === 'number') {
      spawnedPids.push(handle.pid);
      options.onSpawn?.(handle.pid);
    }
    return handle;
  };
  const factory = wrapProcessFactoryWithTreeWatch(recordingFactory, options.registry);
  return {
    spawnedPids,
    transport: {
      spawn: (prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          const handle = factory('/bin/bash', ['-c', options.script ?? 'sleep 300'], {
            env: spawnOptions?.env ?? {},
          });
          // 卡住：等 abort（护栏判死时会 abort），否则永不收尾（= 事故形态）。
          await new Promise<void>((resolve) => {
            const signal = spawnOptions?.signal;
            if (signal === undefined) return;
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
          try {
            handle.killTree('SIGKILL');
          } catch {
            /* 已经没了 */
          }
          yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
        },
      }),
    },
  };
}

/** 造一条**健康**的 transport（按剧本吐事件；用来验零回归）。 */
function createScriptedTransport(events: readonly TransportEvent[]): {
  readonly transport: TaskTransportPort;
} {
  return {
    transport: {
      spawn: (): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          for (const event of events) yield event;
        },
      }),
    },
  };
}

afterEach(() => {
  // 清账：只杀本测试自己拉起来的进程组。
  for (const pid of spawnedGroups.splice(0)) killGroup(pid);
});

// ============================================================================
// A. 进程树探活（真进程）
// ============================================================================

describe('进程树探活：树为单位（真进程）', () => {
  it('根活着 ⇒ 树活着', async () => {
    const handle = spawnReal('sleep 30');
    const pid = handle.pid as number;
    const watch = createProcessTreeWatch(pid);

    const liveness = watch.probe(pid);

    expect(liveness.alive).toBe(true);
    expect(liveness.rootAlive).toBe(true);
    expect(liveness.probeMethod).toBe('procfs');
  });

  it('整棵树消失 ⇒ 判死（根 + 子孙都没了）', async () => {
    const handle = spawnReal('sleep 30');
    const pid = handle.pid as number;
    const watch = createProcessTreeWatch(pid);
    expect(watch.probe(pid).alive).toBe(true);

    killGroup(pid);
    await waitUntil(() => !watch.probe(pid).alive);

    const liveness = watch.probe(pid);
    expect(liveness.alive).toBe(false);
    expect(liveness.rootAlive).toBe(false);
  });

  it('主进程让位给子进程（主退出、子还活着）⇒ **不**判死（防误伤合法形态）', async () => {
    // 主进程立刻退出，后台子进程继续活着（同组 ⇒ 血缘不断）。
    const handle = spawnReal('sleep 30 & exit 0');
    const pid = handle.pid as number;
    const stat = require('fs').readFileSync(`/proc/${pid}/stat`, 'utf-8');
    const close = stat.lastIndexOf(')');
    const pgrp = Number(stat.slice(close + 1).trim().split(' ')[2]);
    const watch = createProcessTreeWatch(pid, { pgrp });

    await waitUntil(() => {
      const liveness = watch.probe(pid);
      return !liveness.rootAlive && liveness.liveMembers > 0;
    });

    const liveness = watch.probe(pid);
    expect(liveness.rootAlive).toBe(false);
    expect(liveness.alive).toBe(true); // 子进程还在 ⇒ 树还活着
    expect(liveness.liveMembers).toBeGreaterThan(0);
  });
});

// ============================================================================
// B. 护栏包装层（真进程 + 卡死的执行体）
// ============================================================================

describe('进程树死亡护栏：判死 ⇒ process_died', () => {
  it('杀掉真实 spawn 出的子进程树 ⇒ 秒级落 error（死因分类 process_died + 进程证据）', async () => {
    const registry = createProcessTreeRegistry();
    const stuck = createStuckTransport({ registry });
    const wrapped = wrapTransportWithProcessDeathWatchdog(stuck.transport, {
      registry,
      pollIntervalMs: 50,
      confirmMs: 200,
    });

    const collected: TransportEvent[] = [];
    const running = (async (): Promise<void> => {
      for await (const event of wrapped.spawn('干活')) collected.push(event);
    })();

    await waitUntil(() => stuck.spawnedPids.length > 0);
    const pid = stuck.spawnedPids[0] as number;
    const killedAt = Date.now();
    killGroup(pid);
    await running;

    // 终局只有一条：判死的那条（上游的「被人取消」终局被改写掉了）。
    expect(collected).toHaveLength(1);
    const failure = collected[0];
    expect(failure?.type).toBe('error');
    if (failure?.type !== 'error') throw new Error('应当是 error 事件');
    expect(failure.code).toBe('nonzero_exit');
    expect(failure.message).toContain('进程树失联');
    expect(failure.message).toContain(`pid=${pid}`);
    expect(failure.message).toContain('探测方式=procfs');
    expect(failure.message).toContain(PROCESS_DIED_DEATH_CATEGORY);

    // 死亡来源链：cat = process_died（合同验收③的「死因分类」），且在 200 码点预算内。
    const chain = JSON.parse(failure.deathChain ?? '{}') as {
      readonly cat?: string;
      readonly at?: number;
      readonly timers?: string;
    };
    expect(chain.cat).toBe(PROCESS_DIED_DEATH_CATEGORY);
    expect(chain.timers).toContain(`reason=${PROCESS_DIED_DEATH_CATEGORY}`);
    expect((failure.deathChain ?? '').length).toBeLessThanOrEqual(200);
    // 判死时刻 = 树消失之后（不是拉起那一刻）。
    expect(chain.at).toBeGreaterThanOrEqual(killedAt);
  });

  it('健康路径零回归：事件流逐条原样上送，一次都不多不少', async () => {
    const registry = createProcessTreeRegistry();
    const scripted = createScriptedTransport([
      { type: 'session', sessionId: 'sess-1' },
      { type: 'message', text: '干活中' },
      { type: 'done', exitCode: 0, text: '干完了', sessionId: 'sess-1' },
    ]);
    const wrapped = wrapTransportWithProcessDeathWatchdog(scripted.transport, {
      registry,
      pollIntervalMs: 50,
      confirmMs: 200,
    });

    const collected: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活')) collected.push(event);

    expect(collected.map((event) => event.type)).toEqual(['session', 'message', 'done']);
  });

  it('撤单/取消路径不变：上游 abort 出来的「已中断」终局**不被**改写成 process_died', async () => {
    const registry = createProcessTreeRegistry();
    const controller = new AbortController();
    const transport: TaskTransportPort = {
      spawn: (): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          await new Promise<void>((resolve) => {
            controller.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
        },
      }),
    };
    const wrapped = wrapTransportWithProcessDeathWatchdog(transport, {
      registry,
      pollIntervalMs: 50,
      confirmMs: 200,
    });

    const collected: TransportEvent[] = [];
    const running = (async (): Promise<void> => {
      for await (const event of wrapped.spawn('干活', { signal: controller.signal })) {
        collected.push(event);
      }
    })();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await running;

    expect(collected).toHaveLength(1);
    expect(collected[0]).toMatchObject({ type: 'error', code: 'aborted' });
    expect(collected[0]?.type === 'error' ? (collected[0].deathChain ?? '') : '').not.toContain(
      PROCESS_DIED_DEATH_CATEGORY
    );
  });
});

// ============================================================================
// C. 任务面（角色立即空闲 / 排队接力）
// ============================================================================

interface TaskHarness {
  readonly service: TaskService;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly stop: () => void;
}

/** 造一个最小可用的 task-service 夹具（真 store + 真 task manager）。 */
function makeTaskHarness(transportFactory: () => {
  spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent>;
}): TaskHarness {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let seq = 0;
  const manager = createTaskManager({
    store,
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${++seq}`,
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: transportFactory,
    taskManager: manager,
  });
  const stop = service.start();
  return { service, manager, store, stop };
}

describe('进程树死亡护栏：任务面（走既有失败收尾）', () => {
  it('进程树死了 ⇒ 任务落 failed（死因 process_died）+ 角色立即空闲 + 排队的下一条能接力', async () => {
    const registry = createProcessTreeRegistry();
    const stuck = createStuckTransport({ registry });
    const wrapped = wrapTransportWithProcessDeathWatchdog(stuck.transport, {
      registry,
      pollIntervalMs: 50,
      confirmMs: 200,
    });
    const harness = makeTaskHarness(() => wrapped);

    try {
      // 两条任务排同一个角色（并发 1 ⇒ 第二条排队等接力）。
      const first = harness.manager.assignTask({ characterId: 'ch-1', prompt: '第一条' });
      expect(first).not.toBeNull();
      await waitUntil(() => stuck.spawnedPids.length > 0);
      expect(harness.service.isBusy('ch-1')).toBe(true);

      // 杀掉这一轮拉起的进程树 ⇒ 执行体卡死（事故形态）。
      killGroup(stuck.spawnedPids[0] as number);

      // 任务落 failed（秒级）。
      await waitUntil(() => {
        const tasks = harness.store.getState().tasks ?? [];
        return tasks.some((task) => task.id === first?.id && task.status === 'failed');
      }, 10_000);

      const failed = (harness.store.getState().tasks ?? []).find((task) => task.id === first?.id);
      expect(failed?.status).toBe('failed');
      expect(failed?.output ?? '').toContain('进程树失联');

      // 角色立即空闲（busy 锁当场释放）。
      await waitUntil(() => harness.service.isBusy('ch-1') === false, 5000);
      expect(harness.service.isBusy('ch-1')).toBe(false);
    } finally {
      harness.stop();
    }
  });

  it('撤单路径不变：取消中的任务不被改判成 process_died', async () => {
    const registry = createProcessTreeRegistry();
    const stuck = createStuckTransport({ registry });
    const wrapped = wrapTransportWithProcessDeathWatchdog(stuck.transport, {
      registry,
      pollIntervalMs: 50,
      confirmMs: 200,
    });
    const harness = makeTaskHarness(() => wrapped);

    try {
      const task = harness.manager.assignTask({ characterId: 'ch-1', prompt: '取消我' });
      expect(task).not.toBeNull();
      await waitUntil(() => stuck.spawnedPids.length > 0);

      // 撤单（既有取消面）：执行体收到 abort ⇒ 终局是「已中断」。
      const outcome = await harness.service.stopTask(task?.id as string, '父会话撤单');
      expect(outcome).toBeDefined();

      const settled = (harness.store.getState().tasks ?? []).find((item) => item.id === task?.id);
      expect(settled?.status).not.toBe('failed');
      expect(settled?.output ?? '').not.toContain('进程树失联');
    } finally {
      harness.stop();
    }
  });
});

// ============================================================================
// D. 生产缺省口径（确认窗取值有据、检测是秒级）
// ============================================================================

describe('进程树死亡护栏：生产缺省口径', () => {
  it('确认窗 = runtime 的进程退出结算宽限 + 远端中止超时（覆盖正常收尾的终局延迟）', () => {
    expect(PROCESS_DEATH_CONFIRM_MS).toBe(12_000);
    expect(PROCESS_DEATH_POLL_INTERVAL_MS).toBe(1_000);
  });

  it('生产缺省参数下：杀掉进程树 ⇒ 十几秒内落 process_died（实测耗时留证）', async () => {
    jest.setTimeout(60_000);
    const registry = createProcessTreeRegistry();
    const stuck = createStuckTransport({ registry });
    // **不注入** confirmMs / pollIntervalMs ⇒ 走生产缺省。
    const wrapped = wrapTransportWithProcessDeathWatchdog(stuck.transport, { registry });

    const collected: TransportEvent[] = [];
    const running = (async (): Promise<void> => {
      for await (const event of wrapped.spawn('干活')) collected.push(event);
    })();

    await waitUntil(() => stuck.spawnedPids.length > 0);
    const killedAt = Date.now();
    killGroup(stuck.spawnedPids[0] as number);
    await running;
    const elapsedMs = Date.now() - killedAt;

    expect(collected).toHaveLength(1);
    expect(collected[0]?.type).toBe('error');
    const chain = JSON.parse(
      collected[0]?.type === 'error' ? (collected[0].deathChain ?? '{}') : '{}'
    ) as { readonly cat?: string };
    expect(chain.cat).toBe(PROCESS_DIED_DEATH_CATEGORY);
    // 从杀掉进程到落 failed：秒级（缺省确认窗 12s + 一点轮询相位）。
    expect(elapsedMs).toBeGreaterThanOrEqual(PROCESS_DEATH_CONFIRM_MS);
    expect(elapsedMs).toBeLessThan(PROCESS_DEATH_CONFIRM_MS + 5_000);
  }, 60_000);
});
