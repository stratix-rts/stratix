/**
 * 单测：**限流熔断的只读观察口**（@since task_264）。
 *
 * 覆盖三件事：
 *   1. **通道清单**（`RateLimitBreaker.list()`）—— 只列已经建出来的通道，且说清这条通道上有谁；
 *   2. **熔断的两条观测日志**（结算 / 快速失败）—— 结构化、可 grep、指名任务号；
 *   3. **限流快照**（`TaskService.rateLimitSnapshot()`）—— 读口唯一的数据面。
 *
 * 为什么自带一份 harness（不 import cli-transport-rate-limit.test.ts）：
 *   import 另一个**测试文件**会把它的 describe/it 重新注册进本文件的模块树
 *   ⇒ 那批用例会跑两遍（慢 + 双倍日志）。故这里写一份最小可用的 harness。
 */

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import type { AgentKind } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport/transport';
import type { SpawnOptions } from '../services/cli-transport/transport';
import {
  createRateLimitBreaker,
  createTaskService,
  RATE_LIMIT_HEARTBEAT_PROMPT,
  type RateLimitBreakerOptions,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具
// ============================================================================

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

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 配额耗尽事件（task_248 语义：长窗口冷却）。 */
const QUOTA_EXHAUSTED_EVENT: TransportEvent = {
  type: 'error',
  message: '上游配额耗尽（Token Plan 用量上限）',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
};

/** 让事件循环跑几拍（执行环是 fire-and-forget 的，只靠微任务/宏任务推进）。 */
async function tick(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

interface ServiceHarness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly lines: string[];
  readonly spawnCalls: number;
  /** 心跳探针的 spawn 次数（提前探 probe，mission_1797720454678_8）——与正式任务分开数。 */
  readonly heartbeatProbeCalls: number;
  assign(prompt: string): CharacterTask;
}

/**
 * 造一个最小可用的 task-service（注入 logger 数组 + 可控时钟）。
 *
 * @param loggerEnabled 是否给 service 注入 logger（观测日志只在有 logger 时才有）。
 */
function makeServiceHarness(options: {
  readonly now: () => number;
  readonly loggerEnabled?: boolean;
  readonly breaker?: Partial<RateLimitBreakerOptions>;
}): ServiceHarness {
  resetBus();
  const store: CoreStore = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const lines: string[] = [];
  let spawnCalls = 0;
  let heartbeatProbeCalls = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        // 心跳探针与正式任务走同一个 transport 口，按口令区分（persist 测试同款）。
        if (prompt === RATE_LIMIT_HEARTBEAT_PROMPT) {
          heartbeatProbeCalls += 1;
        } else {
          spawnCalls += 1;
        }
        yield QUOTA_EXHAUSTED_EVENT;
      },
    }),
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    ...(options.loggerEnabled === false ? {} : { logger: (line: string) => lines.push(line) }),
    rateLimitBreaker: {
      now: options.now,
      baseCooldownMs: 1_000,
      maxCooldownMs: 8_000,
      ...options.breaker,
    },
  });
  service.start();
  return {
    service,
    lines,
    get spawnCalls(): number {
      return spawnCalls;
    },
    get heartbeatProbeCalls(): number {
      return heartbeatProbeCalls;
    },
    assign: (prompt: string): CharacterTask => {
      const task = manager.assignTask({ characterId: character.id, prompt });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
  };
}

// ============================================================================
// 1. 通道清单
// ============================================================================

describe('限流熔断：通道清单（task_264）', () => {
  test('没碰过任何 kind 时清单是空的（懒建语义：列清单不建通道）', () => {
    const breaker = createRateLimitBreaker({
      quotaGroups: [['claude-code', 'minimax']],
    });
    expect(breaker.list()).toEqual([]);
  });

  test('admit 一个 kind ⇒ 恰好一条通道；分组时带上整组 kind', () => {
    const breaker = createRateLimitBreaker({
      quotaGroups: [['claude-code', 'minimax']],
    });
    breaker.admit('claude-code');
    const list = breaker.list();
    expect(list).toHaveLength(1);
    expect(list[0].key).toBe('claude-code');
    // 同组共用一条通道 ⇒ 这条通道上载着整组（否则读口说不清「封的是哪几条路」）。
    expect(list[0].kinds).toEqual(['claude-code', 'minimax']);
    expect(list[0].view.status).toBe('closed');
  });

  test('未分组的 kind ⇒ 通道上只有它自己', () => {
    const breaker = createRateLimitBreaker();
    breaker.admit('claude-code');
    const list = breaker.list();
    expect(list).toHaveLength(1);
    expect(list[0].key).toBe('claude-code');
    expect(list[0].kinds).toEqual(['claude-code']);
  });

  test('清单不建没碰过的通道（组里另一个 kind 不被顺带建出来）', () => {
    const breaker = createRateLimitBreaker({
      quotaGroups: [['claude-code', 'minimax']],
    });
    breaker.admit('claude-code');
    expect(breaker.list()).toHaveLength(1);
    expect(breaker.stateOf('minimax').status).toBe('closed');
    // stateOf 走的是同一条（分组的）通道 ⇒ 清单仍是一条。
    expect(breaker.list()).toHaveLength(1);
  });

  test('quotaGroups() 回显配置；没配就是空', () => {
    const grouped = createRateLimitBreaker({ quotaGroups: [['claude-code', 'minimax']] });
    expect(grouped.quotaGroups()).toEqual([['claude-code', 'minimax']]);
    const plain = createRateLimitBreaker();
    expect(plain.quotaGroups()).toEqual([]);
  });
});

// ============================================================================
// 2. 熔断的观测日志
// ============================================================================

describe('限流熔断：观测日志（task_264）', () => {
  test('配额耗尽结算 ⇒ 有一行「限流结算」，带分类 / 冷却 / 任务号', async () => {
    const at = 5_000_000;
    const harness = makeServiceHarness({ now: () => at });

    const task = harness.assign('跑一个');
    await tick();

    const settleLine = harness.lines.find((line) => line.includes('限流结算'));
    expect(settleLine).toBeDefined();
    expect(settleLine).toContain('kind=claude-code');
    expect(settleLine).toContain('分类=quota_exhausted');
    // 冷却毫秒必须是真的（配额耗尽 ⇒ 长窗口；不是 0，也不是编的数）。
    expect(settleLine).toMatch(/冷却=\d+ms/);
    expect(settleLine).toContain(`任务=${task.id}`);
  });

  test('冷却期内第二条任务 ⇒ 有一行「熔断快速失败」，带分类 / 剩余 / 任务号', async () => {
    const at = 5_000_000;
    const harness = makeServiceHarness({ now: () => at });

    // ① 第一条：撞配额耗尽 ⇒ 通道开闸。
    harness.assign('跑一个');
    await tick();
    expect(harness.spawnCalls).toBe(1);
    expect(harness.heartbeatProbeCalls).toBe(0); // 结算只排期，不立刻探。

    // ② 第二条：冷却期内 ⇒ 快速失败（**不创建 CLI 进程**）。
    // 派单被拒 ⇒ 有需求⇒提前探（task-service.ts admit 拒绝分支调 requestHeartbeatNow）
    // ⇒ 探针走 transport 真实 spawn 一次 —— 这是观察态引擎的**合法** spawn（语义变更，
    // persist 测试 task-service-rate-limit-persist.test.ts 已钉同一语义），不是快速失败漏拦：
    // 正式任务本身仍被拦下（spawnCalls 不再涨），只是探针多了一次。
    const second = harness.assign('再跑一个');
    await tick();
    expect(harness.spawnCalls).toBe(1);
    expect(harness.heartbeatProbeCalls).toBe(1); // 恰好一次提前探。

    const failLine = harness.lines.find((line) => line.includes('熔断快速失败'));
    expect(failLine).toBeDefined();
    expect(failLine).toContain('kind=claude-code');
    expect(failLine).toContain('分类=quota_exhausted');
    expect(failLine).toMatch(/剩余=\d+ms/);
    expect(failLine).toContain(`任务=${second.id}`);
  });

  test('没接 logger 时不打观测日志（缺省静默，不改既有行为）', async () => {
    const harness = makeServiceHarness({ now: () => 5_000_000, loggerEnabled: false });
    harness.assign('跑一个');
    await tick();
    expect(harness.lines).toEqual([]);
  });
});

// ============================================================================
// 3. 限流快照（读口的数据面）
// ============================================================================

describe('限流熔断：只读快照（task_264）', () => {
  test('快照 = 分组回显 + 通道投影 + 读这一刻的时刻', async () => {
    const at = 5_000_000;
    const harness = makeServiceHarness({
      now: () => at,
      breaker: { quotaGroups: [['claude-code', 'minimax']] },
    });

    // 还没派单：没有任何通道 ⇒ 通道清单如实为空。
    const before = harness.service.rateLimitSnapshot();
    expect(before.quotaGroups).toEqual([['claude-code', 'minimax']]);
    expect(before.channels).toEqual([]);
    expect(typeof before.now).toBe('number');

    // 派一条撞配额 ⇒ 通道建出来，快照里看得见（status / 分类 / 冷却点）。
    harness.assign('跑一个');
    await tick();

    const after = harness.service.rateLimitSnapshot();
    expect(after.channels).toHaveLength(1);
    const channel = after.channels[0];
    expect(channel.key).toBe('claude-code');
    expect(channel.kinds).toEqual(['claude-code', 'minimax']);
    expect(channel.view.status).toBe('open');
    expect(channel.view.lastKind).toBe('quota_exhausted');
    expect(channel.view.quotaFailures).toBe(1);
    expect(channel.view.cooldownUntil).toBeGreaterThan(after.now);
  });
});
