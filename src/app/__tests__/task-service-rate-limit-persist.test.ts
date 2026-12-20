/**
 * 单测：**限流熔断状态的跨重启持久化**（@since task_1796755150215_15；v2 快照 @since mission_1797720454678_8）。
 *
 * 覆盖两层：
 *   1. **熔断器**（createRateLimitBreaker + 持久化端口）：开闸都落盘（v2 快照带观察态与心跳排期）；
 *      重启后**观察态跨重启保留**（异常 ⇒ 照常恢复、admit 等心跳证据；疑似永久不可用 ⇒ 一律拒）；
 *      心跳排期原样恢复（已过期 ⇒ 拉回此刻）；half-open 恢复成 open + 短冷却；
 *      快照里的非法 kind 跳过；分组按当前配置重新落位；落盘 / 读取失败不抛、不影响裁决。
 *   2. **task-service**：用同一份 persistence 重建服务（模拟发版重启）⇒ 同通道的任务
 *      **零 spawn** 快速失败；窗口过后放一路试通，done 后 closed 且 restored 清回 false。
 *
 * 口径（owner 2026-12-20）：`cooldownUntil` 只是**退避提示**（上游说等多久），不再是受理主闸；
 *   受理判据 = **最近一次心跳证据**。所以「冷却已过期不恢复」这条旧规则退役 ——
 *   观察态是结论，不因冷却过期丢弃；恢复后受理等的是心跳，不是冷却到期。
 *
 * why 自带内存 persistence 而不用 Node 落盘：熔断器的恢复裁决与文件 IO 无关
 *   （文件那一层由 rate-limit-breaker-store.test.ts 钉）；内存版还能直接摆出
 *   「非法 kind」「坏快照」这类文件里不该有、但注入端口可能给的东西。
 *
 * 时钟可控、不真睡。
 */

import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import type { AgentKind } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import type {
  RateLimitBreakerPersistence,
  RateLimitBreakerSnapshot,
} from '../services/rate-limit-breaker-store';
import { createNodeRateLimitBreakerPersistence } from '../services/rate-limit-breaker-store-node';
import {
  createRateLimitBreaker,
  createTaskService,
  RATE_LIMIT_HEARTBEAT_PROMPT,
  type RateLimitBreakerOptions,
  type TaskTransportFactory,
} from '../services/task-service';

const T0 = 1_700_000_000_000;

/** 可控时钟：推进靠 advance，不真睡。 */
interface Clock {
  readonly now: () => number;
  advance(ms: number): void;
}

function clock(start: number): Clock {
  let at = start;
  return {
    now: () => at,
    advance: (ms: number): void => {
      at += ms;
    },
  };
}

/** 内存 persistence：记每次落盘的快照；可预置一份「上次落盘」的内容、可让 save / load 抛。 */
interface MemoryPersistence extends RateLimitBreakerPersistence {
  /** 每次 save 的快照（按先后）。 */
  readonly saved: RateLimitBreakerSnapshot[];
  loads: number;
  failSave: boolean;
  failLoad: boolean;
}

function memoryPersistence(initial: unknown = null): MemoryPersistence {
  let current: unknown = initial;
  const persistence: MemoryPersistence = {
    saved: [],
    loads: 0,
    failSave: false,
    failLoad: false,
    load(): RateLimitBreakerSnapshot | null {
      persistence.loads += 1;
      if (persistence.failLoad) throw new Error('盘读不出来');
      return current === null ? null : (JSON.parse(JSON.stringify(current)) as RateLimitBreakerSnapshot);
    },
    save(snapshot: RateLimitBreakerSnapshot): void {
      if (persistence.failSave) throw new Error('disk full');
      current = snapshot;
      persistence.saved.push(snapshot);
    },
  };
  return persistence;
}

/**
 * 一条「上次落盘」的 open 通道（v2 快照形状，纯 JSON；key 故意不设类型，方便摆非法值）。
 *
 * 缺省摆的是「异常（degraded）」通道：heartbeatFailures=1、排期在 1 分钟后 ——
 * 快照只存异常通道（健康的压根不落盘），所以不存在「健康」的夹具。
 */
function openChannel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'kimi',
    status: 'open',
    cooldownUntil: T0 + 60_000,
    nextHeartbeatAt: T0 + 60_000,
    failures: 1,
    quotaFailures: 0,
    heartbeatFailures: 1,
    lastHeartbeatAt: 0,
    lastHeartbeatOk: null,
    unavailable: false,
    unavailableNotified: false,
    lastKind: 'transient',
    generation: 1,
    ...overrides,
  };
}

function snapshotOf(...channels: Record<string, unknown>[]): unknown {
  return { version: 2, savedAt: T0, channels };
}

/** 让事件循环跑几拍（执行环是 fire-and-forget 的，只靠微任务/宏任务推进）。 */
async function tick(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

// ============================================================================
// 1. 熔断器
// ============================================================================

describe('限流熔断：跨重启持久化 —— 熔断器（task_1796755150215_15，v2 快照）', () => {
  test('额度耗尽开闸落盘 ⇒ 重启后观察态/排期原样恢复、admit 等心跳；窗口过后放一路试通，done 后回健康且 restored 清回 false', () => {
    const persistence = memoryPersistence();
    const lines: string[] = [];
    const time = clock(T0);
    const logger = (line: string): void => {
      lines.push(line);
    };

    // 进程 A：撞额度耗尽 ⇒ 开闸 + 落盘（v2：观察态 degraded + 心跳排期一起落）。
    const first = createRateLimitBreaker({
      now: time.now,
      baseCooldownMs: 60_000,
      persistence,
      logger,
    });
    const admitted = first.admit('claude-code');
    first.settle('claude-code', admitted.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    const opened = first.stateOf('claude-code');
    expect(opened.status).toBe('open');
    expect(opened.observation).toBe('degraded');
    expect(opened.nextHeartbeatAt).toBe(T0 + 15 * 60_000); // 缺省第一档：15 分钟
    // 每个熔断器在构造期读一次（进程 A 启动时还没有快照）。
    expect(persistence.loads).toBe(1);
    expect(persistence.saved).toEqual([
      {
        version: 2,
        savedAt: T0,
        channels: [
          {
            key: 'claude-code',
            status: 'open',
            cooldownUntil: opened.cooldownUntil,
            nextHeartbeatAt: opened.nextHeartbeatAt,
            failures: 0,
            quotaFailures: 1,
            heartbeatFailures: 0,
            lastHeartbeatAt: 0,
            lastHeartbeatOk: null,
            unavailable: false,
            unavailableNotified: false,
            lastKind: 'quota_exhausted',
            generation: 1,
          },
        ],
      },
    ]);

    // 进程 B（模拟重启，重启花了 10 分钟）：同一份 persistence、同一口径的时钟。
    time.advance(10 * 60_000);
    const second = createRateLimitBreaker({
      now: time.now,
      baseCooldownMs: 60_000,
      persistence,
      logger,
    });
    expect(persistence.loads).toBe(2); // 进程 B 构造期读了那一次
    // 冷却点 / 观察态 / 心跳排期 / 计数 / 分类 / 世代**全用快照值**，只多一个 restored = true。
    expect(second.stateOf('claude-code')).toEqual({ ...opened, restored: true });
    // 重启不算「再试一次」：窗口没过 + 心跳没到期 ⇒ 照拒（等心跳证据，不再看冷却到期）。
    const rejected = second.admit('claude-code');
    expect(rejected.allowed).toBe(false);
    expect(rejected.blockedBy).toBe('heartbeat_pending');
    expect(rejected.rateLimitKind).toBe('quota_exhausted');
    expect(lines).toEqual([
      `[task-service] 限流熔断恢复：claude-code（claude-code）观察态为异常（跨重启保留），心跳排期约 ${Math.ceil(
        (opened.nextHeartbeatAt - time.now()) / 1000
      )} 秒后`,
    ]);

    // 上游给的等待窗口已过 ⇒ 放一路真实任务去取证据（half-open；这一下也落盘）。
    time.advance(opened.cooldownUntil - time.now() + 1);
    expect(second.admit('claude-code')).toEqual({ allowed: true, generation: 1 });
    expect(second.stateOf('claude-code').status).toBe('half_open');
    expect(persistence.saved[persistence.saved.length - 1].channels[0].status).toBe('half_open');

    // 试通成功 ⇒ closed、退避清零、观察态回健康、restored 清回 false；落盘写空清单。
    expect(second.settle('claude-code', 1, 'done')).toEqual({ applied: true });
    expect(second.stateOf('claude-code')).toEqual({
      status: 'closed',
      cooldownUntil: 0,
      observation: 'healthy',
      nextHeartbeatAt: 0,
      heartbeatFailures: 0,
      lastHeartbeatAt: opened.cooldownUntil + 1, // 这一路成功就是最新的心跳证据
      lastHeartbeatOk: true,
      unavailable: false,
      failures: 0,
      quotaFailures: 0,
      generation: 1,
      restored: false,
    });
    expect(persistence.saved[persistence.saved.length - 1].channels).toEqual([]);
  });

  test('快照里的冷却已过期 ⇒ 观察态照常恢复（冷却只是提示，不再是主闸），心跳排期已过期 ⇒ 拉回此刻', () => {
    const persistence = memoryPersistence(snapshotOf(openChannel({ cooldownUntil: T0 + 60_000 })));
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({
      now: () => T0 + 60_001,
      persistence,
      logger: (line) => lines.push(line),
    });
    // v2 口径：观察态是结论，不因冷却过期丢弃 ⇒ 照常恢复。
    expect(breaker.list()).toHaveLength(1);
    expect(breaker.list()[0].view.status).toBe('open');
    // 心跳排期也已过期 ⇒ 拉回此刻：重启后第一次心跳立刻可探，不空等一整档。
    expect(breaker.nextHeartbeatAt()).toBe(T0 + 60_001);
    // 窗口已过 ⇒ degraded 照样放一路真实任务去取证据。
    expect(breaker.admit('kimi').allowed).toBe(true);
    expect(lines).toEqual([
      '[task-service] 限流熔断恢复：kimi（kimi）观察态为异常（跨重启保留），心跳排期约 0 秒后',
    ]);
  });

  test('冷却点恰好等于现在 ⇒ 窗口已过（判据是严格小于）⇒ 照样放一路取证据', () => {
    const persistence = memoryPersistence(snapshotOf(openChannel({ cooldownUntil: T0 + 60_000 })));
    const breaker = createRateLimitBreaker({ now: () => T0 + 60_000, persistence });
    expect(breaker.list()).toHaveLength(1);
    expect(breaker.admit('kimi').allowed).toBe(true);
  });

  test('half_open ⇒ 恢复成 open + 一段短冷却（计数 / 分类 / 世代保留），之后才放一路试通', () => {
    const persistence = memoryPersistence(
      snapshotOf(
        openChannel({
          status: 'half_open',
          cooldownUntil: T0 - 5_000, // 旧冷却点早就过了
          failures: 2,
          quotaFailures: 3,
          lastKind: 'quota_exhausted',
          generation: 4,
        })
      )
    );
    const lines: string[] = [];
    const time = clock(T0 + 1_000);
    // 不给 logger 也照常恢复（没给就静默，不抛）。
    const quiet = createRateLimitBreaker({ now: time.now, baseCooldownMs: 5_000, persistence });
    expect(quiet.stateOf('kimi').restored).toBe(true);

    const breaker = createRateLimitBreaker({
      now: time.now,
      baseCooldownMs: 5_000,
      persistence,
      logger: (line) => lines.push(line),
    });
    // half_open 的「试通任务随旧进程消失」⇒ 恢复成 open + 短冷却；心跳排期用快照值。
    expect(breaker.stateOf('kimi')).toEqual({
      status: 'open',
      cooldownUntil: T0 + 1_000 + 5_000,
      observation: 'degraded',
      nextHeartbeatAt: T0 + 60_000,
      heartbeatFailures: 1,
      lastHeartbeatAt: 0,
      lastHeartbeatOk: null,
      unavailable: false,
      failures: 2,
      quotaFailures: 3,
      lastKind: 'quota_exhausted',
      generation: 4,
      restored: true,
    });
    // 短冷却没过 ⇒ 照拒（等心跳 / 窗口，不再有「冷却到期即放行」）。
    expect(breaker.admit('kimi').allowed).toBe(false);
    expect(lines).toEqual([
      '[task-service] 限流熔断恢复：kimi（kimi）观察态为异常（跨重启保留），心跳排期约 59 秒后',
    ]);
    // 短冷却过后：严格单路 —— 第一路拿到试通名额，同通道并发第二路快速失败。
    time.advance(5_000);
    expect(breaker.admit('kimi').allowed).toBe(true);
    expect(breaker.admit('kimi').allowed).toBe(false);
    expect(breaker.admit('kimi').blockedBy).toBe('probe_busy');
  });

  test('快照里的 key 不是合法 kind ⇒ 跳过并记日志，其余通道照常恢复', () => {
    const persistence = memoryPersistence(
      snapshotOf(openChannel({ key: 'not-a-kind' }), openChannel())
    );
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({
      now: () => T0,
      persistence,
      logger: (line) => lines.push(line),
    });
    expect(breaker.list().map((item) => item.key)).toEqual(['kimi']);
    expect(lines[0]).toBe('[task-service] 限流熔断恢复跳过：「not-a-kind」不是合法的 agent kind');
    expect(lines[1]).toBe(
      '[task-service] 限流熔断恢复：kimi（kimi）观察态为异常（跨重启保留），心跳排期约 60 秒后'
    );
  });

  test('真实文件里混着一个不认识的 kind（如旧版本才有的内置 kind）⇒ 其余通道照常恢复，它被跳过并记日志', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-rl-persist-'));
    try {
      await writeFile(
        path.join(dataDir, 'rate-limit-breaker.json'),
        JSON.stringify(
          snapshotOf(
            openChannel({ key: 'claude-code', cooldownUntil: T0 + 3_600_000, quotaFailures: 1, lastKind: 'quota_exhausted' }),
            openChannel({ key: 'kind-from-old-version', cooldownUntil: T0 + 60_000 })
          )
        ),
        'utf8'
      );
      const lines: string[] = [];
      const breaker = createRateLimitBreaker({
        now: () => T0,
        persistence: createNodeRateLimitBreakerPersistence({ dataDir }),
        logger: (line) => lines.push(line),
      });
      // 观察态异常的通道照常恢复；不认识的那个 key 只跳过它自己。
      expect(breaker.list().map((item) => item.key)).toEqual(['claude-code']);
      expect(breaker.stateOf('claude-code')).toMatchObject({ status: 'open', restored: true });
      expect(lines).toEqual([
        '[task-service] 限流熔断恢复：claude-code（claude-code）观察态为异常（跨重启保留），心跳排期约 60 秒后',
        '[task-service] 限流熔断恢复跳过：「kind-from-old-version」不是合法的 agent kind',
      ]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('没有快照（load 返回 null）⇒ 不建通道、不打日志', () => {
    const persistence = memoryPersistence();
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({ now: () => T0, persistence, logger: (line) => lines.push(line) });
    expect(breaker.list()).toEqual([]);
    expect(lines).toEqual([]);
  });

  test('分组以当前配置为准：旧快照里的未分组通道并进当前分组，落位到组通道、标签用当前分组', () => {
    // 上次落盘时 minimax 未分组（通道键 = minimax）；现在 claude-code + minimax 并成一组。
    const persistence = memoryPersistence(snapshotOf(openChannel({ key: 'minimax', cooldownUntil: T0 + 100_000 })));
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({
      now: () => T0,
      persistence,
      quotaGroups: [['claude-code', 'minimax']],
      logger: (line) => lines.push(line),
    });
    expect(breaker.list()).toHaveLength(1);
    expect(breaker.list()[0].key).toBe('claude-code'); // 当前组通道键
    expect(breaker.list()[0].kinds).toEqual(['claude-code', 'minimax']);
    expect(breaker.list()[0].view.status).toBe('open');
    // 整组共用同一份观察结论 ⇒ 两路的 admit 都被拒（不会出现「清单里异常、实际放行」的假状态）。
    expect(breaker.admit('minimax').allowed).toBe(false);
    expect(breaker.admit('claude-code').allowed).toBe(false);
    expect(lines).toEqual([
      '[task-service] 限流熔断恢复：minimax（claude-code / minimax）观察态为异常（跨重启保留），心跳排期约 60 秒后',
    ]);
  });

  test('多条快照通道并到同一条组通道 ⇒ 只留一条，保留心跳排期更晚的那个', () => {
    // 快照只存异常通道 ⇒ 并组时「哪一方更能代表整组还没好」= 排期更晚的那一方。
    const lines: string[] = [];
    const laterFirst = createRateLimitBreaker({
      now: () => T0,
      persistence: memoryPersistence(
        snapshotOf(
          openChannel({ key: 'minimax', cooldownUntil: T0 + 100_000, nextHeartbeatAt: T0 + 100_000 }),
          openChannel({ key: 'claude-code', cooldownUntil: T0 + 50_000, nextHeartbeatAt: T0 + 50_000 })
        )
      ),
      quotaGroups: [['claude-code', 'minimax']],
      logger: (line) => lines.push(line),
    });
    expect(laterFirst.list()).toHaveLength(1);
    expect(laterFirst.list()[0].view.cooldownUntil).toBe(T0 + 100_000);
    expect(laterFirst.list()[0].view.nextHeartbeatAt).toBe(T0 + 100_000);
    expect(lines[1]).toBe(
      '[task-service] 限流熔断恢复：claude-code（claude-code / minimax）与 minimax 在当前配置下共用一条通道，心跳排期更晚的是 minimax，跳过 claude-code'
    );

    const reverseLines: string[] = [];
    const laterSecond = createRateLimitBreaker({
      now: () => T0,
      persistence: memoryPersistence(
        snapshotOf(
          openChannel({ key: 'claude-code', cooldownUntil: T0 + 50_000, nextHeartbeatAt: T0 + 50_000 }),
          openChannel({ key: 'minimax', cooldownUntil: T0 + 100_000, nextHeartbeatAt: T0 + 100_000 })
        )
      ),
      quotaGroups: [['claude-code', 'minimax']],
      logger: (line) => reverseLines.push(line),
    });
    expect(laterSecond.list()).toHaveLength(1);
    expect(laterSecond.list()[0].view.cooldownUntil).toBe(T0 + 100_000);
    expect(laterSecond.list()[0].view.nextHeartbeatAt).toBe(T0 + 100_000);
    expect(reverseLines[1]).toBe(
      '[task-service] 限流熔断恢复：minimax（claude-code / minimax）与 claude-code 在当前配置下共用一条通道，冷却更晚结束的是 minimax，覆盖 claude-code'
    );
  });

  test('save 抛错 ⇒ 不抛、不影响结算（通道照常开闸），记一行日志', () => {
    const persistence = memoryPersistence();
    persistence.failSave = true;
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({
      now: () => T0,
      persistence,
      logger: (line) => lines.push(line),
    });
    const admitted = breaker.admit('kimi');
    expect(() =>
      breaker.settle('kimi', admitted.generation, 'rate_limited')
    ).not.toThrow();
    expect(breaker.stateOf('kimi').status).toBe('open');
    expect(lines).toEqual(['[task-service] 限流熔断落盘失败（不影响本轮结算）：disk full']);
  });

  test('load 抛错 ⇒ 不抛、按无快照启动，记一行日志', () => {
    const persistence = memoryPersistence(snapshotOf(openChannel()));
    persistence.failLoad = true;
    const lines: string[] = [];
    const breaker = createRateLimitBreaker({
      now: () => T0,
      persistence,
      logger: (line) => lines.push(line),
    });
    expect(breaker.list()).toEqual([]);
    expect(lines).toEqual(['[task-service] 限流熔断恢复：快照读取失败，按无快照启动（盘读不出来）']);
  });

  test('没接持久化的熔断器：新通道 restored = false（行为与之前一致）', () => {
    const breaker = createRateLimitBreaker({ now: () => T0 });
    breaker.admit('kimi');
    expect(breaker.stateOf('kimi')).toEqual({
      status: 'closed',
      cooldownUntil: 0,
      observation: 'healthy',
      nextHeartbeatAt: 0,
      heartbeatFailures: 0,
      lastHeartbeatAt: 0,
      lastHeartbeatOk: null,
      unavailable: false,
      failures: 0,
      quotaFailures: 0,
      generation: 0,
      restored: false,
    });
  });
});

// ============================================================================
// 1.5 通道心跳：排期相位与退避计数跨重启保留（mission_1797720454678_8 接管旧探针）
// ============================================================================

describe('通道心跳：排期相位与退避计数跨重启保留（mission_1797720454678_8）', () => {
  // 心跳档位压短到秒级（base 1.5s / 上限 8s）；minIntervalMs 缺省有 30s 地板，压成 0 才能让短档生效。
  const options = (time: Clock, persistence: RateLimitBreakerPersistence) => ({
    now: time.now,
    persistence,
    heartbeatBaseIntervalMs: 1_500,
    heartbeatMaxIntervalMs: 8_000,
    heartbeatMinIntervalMs: 0,
  });
  const openQuota = (breaker: ReturnType<typeof createRateLimitBreaker>): void => {
    const admission = breaker.admit('claude-code');
    breaker.settle('claude-code', admission.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
  };

  test('内存快照带显式相位：首次排期与失败后的退避时刻都原样恢复', () => {
    const persistence = memoryPersistence();
    const time = clock(T0);
    const first = createRateLimitBreaker(options(time, persistence));
    openQuota(first);
    const initialHeartbeatAt = first.nextHeartbeatAt();
    expect(initialHeartbeatAt).toBe(T0 + 1_500);

    time.advance(500);
    const restoredInitial = createRateLimitBreaker(options(time, persistence));
    expect(restoredInitial.nextHeartbeatAt()).toBe(initialHeartbeatAt);

    time.advance(1_000); // 此刻排期到期：认领一路探测（lease 带当时的 generation）。
    const lease = restoredInitial.claimHeartbeat();
    expect(lease).toEqual({ kind: 'claude-code', generation: 1, token: expect.any(Number) });
    restoredInitial.settleHeartbeat(lease!, 'failed');
    const backedOffHeartbeatAt = restoredInitial.nextHeartbeatAt();
    expect(backedOffHeartbeatAt).toBe(T0 + 3_000); // 连续失败 1 次 ⇒ 第一档（base）
    expect(persistence.saved.at(-1)?.channels[0]).toMatchObject({
      nextHeartbeatAt: backedOffHeartbeatAt,
      heartbeatFailures: 1,
      lastHeartbeatOk: false,
    });

    time.advance(250);
    const restoredBackoff = createRateLimitBreaker(options(time, persistence));
    expect(restoredBackoff.nextHeartbeatAt()).toBe(backedOffHeartbeatAt);
  });

  test('真实 Node 快照：排期相位与退避计数原样还原；rate_limited 也是合法心跳证据（只退避，不刷冷却）', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-channel-heartbeat-'));
    try {
      const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
      const time = clock(T0);
      const first = createRateLimitBreaker(options(time, persistence));
      openQuota(first);
      time.advance(1_500);
      const lease = first.claimHeartbeat();
      expect(lease).not.toBeNull();
      first.settleHeartbeat(lease!, 'rate_limited');
      const expected = first.nextHeartbeatAt();
      expect(expected).toBe(T0 + 3_000);

      time.advance(500);
      const restored = createRateLimitBreaker(options(time, persistence));
      expect(restored.nextHeartbeatAt()).toBe(expected);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 1.6 通道观察态：疑似永久不可用跨重启保留（恢复即回岗）
// ============================================================================

describe('通道观察态：疑似永久不可用跨重启保留（恢复即回岗）', () => {
  test('unavailable 快照 ⇒ 恢复后 admit 一律拒（channel_unavailable）、标注保留；心跳成功 ⇒ 回健康且回岗', () => {
    const persistence = memoryPersistence(
      snapshotOf(
        openChannel({
          key: 'claude-code',
          cooldownUntil: 0,
          failures: 3,
          heartbeatFailures: 3,
          unavailable: true,
          unavailableNotified: true,
          lastHeartbeatOk: false,
          lastHeartbeatAt: T0 - 90_000,
          nextHeartbeatAt: T0 + 30_000,
          lastKind: 'quota_exhausted',
        })
      )
    );
    const lines: string[] = [];
    const time = clock(T0);
    const breaker = createRateLimitBreaker({
      now: time.now,
      persistence,
      logger: (line) => lines.push(line),
    });
    // 观察态 = unavailable（跨重启保留），日志写明「上次标注」。
    expect(breaker.stateOf('claude-code').observation).toBe('unavailable');
    expect(lines).toEqual([
      '[task-service] 限流熔断恢复：claude-code（claude-code）上次标注「疑似永久不可用」，观察态跨重启保留，心跳继续探（恢复即回岗）',
    ]);
    // 到期前 admit 一律拒：疑似永久不可用不走「等冷却」那档。
    const blocked = breaker.admit('claude-code');
    expect(blocked.allowed).toBe(false);
    expect(blocked.blockedBy).toBe('channel_unavailable');
    expect(blocked.retryAfterMs).toBe(30_000); // 距下一次心跳
    // 排期到期 ⇒ 可探：认领（lease 带快照里的 generation）。
    time.advance(30_000);
    const lease = breaker.claimHeartbeat();
    expect(lease).toEqual({ kind: 'claude-code', generation: 1, token: expect.any(Number) });
    // 心跳成功 ⇒ 观察态回健康、标注撤掉、一次性回岗日志；窗口 / 计数全清。
    expect(breaker.settleHeartbeat(lease!, 'done')).toEqual({ applied: true });
    expect(breaker.stateOf('claude-code')).toEqual({
      status: 'closed',
      cooldownUntil: 0,
      observation: 'healthy',
      nextHeartbeatAt: 0,
      heartbeatFailures: 0,
      lastHeartbeatAt: T0 + 30_000,
      lastHeartbeatOk: true,
      unavailable: false,
      failures: 0,
      quotaFailures: 0,
      generation: 1,
      restored: false,
    });
    expect(lines).toEqual([
      '[task-service] 限流熔断恢复：claude-code（claude-code）上次标注「疑似永久不可用」，观察态跨重启保留，心跳继续探（恢复即回岗）',
      '[task-service] 通道观察态恢复：claude-code（claude-code）心跳成功 ⇒ 撤「疑似永久不可用」标注、回岗',
    ]);
    // 恢复 ⇒ 受理立即放行。
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });
});

// ============================================================================
// 2. task-service：重启后恢复的观察态拦在 spawn 之前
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

const QUOTA_EXHAUSTED_EVENT: TransportEvent = {
  type: 'error',
  message: '上游配额耗尽（Token Plan 用量上限）',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
};

async function* quotaScript(): AsyncGenerator<TransportEvent> {
  yield QUOTA_EXHAUSTED_EVENT;
}

/** 真被 spawn 就会成功的那一轮（用来证明重启后是「被拒」而不是「又撞了一次」）。 */
async function* successScript(prompt: string): AsyncGenerator<TransportEvent> {
  yield { type: 'message', text: `done:${prompt}` };
  yield { type: 'done', exitCode: 0, text: `done:${prompt}`, sessionId: null };
}

/**
 * 正式任务成功；**心跳探针**（mission_1797720454678_8）也走 transport：
 *   探针 prompt 是「Reply with OK.」口令，回一句 OK 就算探活成功 ——
 *   它不是正式任务，不能当试通证据（探活成功 ⇒ 观察态回健康，受理立即恢复）。
 */
async function* heartbeatOrSuccessScript(prompt: string): AsyncGenerator<TransportEvent> {
  if (prompt === RATE_LIMIT_HEARTBEAT_PROMPT) {
    yield { type: 'done', exitCode: 0, text: 'OK', sessionId: null };
    return;
  }
  yield* successScript(prompt);
}

interface ServiceHarness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly lines: string[];
  readonly spawnCalls: () => number;
  /** 断开总线订阅（TaskService.start() 返回的那个 stop）。 */
  readonly stop: () => void;
  assign(prompt: string): CharacterTask;
  statusOf(task: CharacterTask): string | undefined;
}

/** 造一个最小可用的 task-service：可控时钟 + 注入持久化端口 + 脚本化 transport。 */
function makeServiceHarness(options: {
  readonly now: () => number;
  readonly persistence: RateLimitBreakerPersistence;
  readonly script: (prompt: string) => AsyncGenerator<TransportEvent>;
  readonly breaker?: Pick<RateLimitBreakerOptions, 'quotaGroups'>;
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
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        spawnCalls += 1;
        yield* options.script(prompt);
      },
    }),
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    logger: (line: string) => lines.push(line),
    rateLimitBreaker: { now: options.now, baseCooldownMs: 60_000, ...options.breaker },
    rateLimitBreakerPersistence: options.persistence,
  });
  return {
    service,
    lines,
    spawnCalls: () => spawnCalls,
    stop: service.start(),
    assign: (prompt: string): CharacterTask => {
      const task = manager.assignTask({ characterId: character.id, prompt });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
    statusOf: (task: CharacterTask): string | undefined =>
      store.getState().tasks?.find((item) => item.id === task.id)?.status,
  };
}

describe('限流熔断：跨重启持久化 —— task-service（task_1796755150215_15）', () => {
  test('额度耗尽 → 重启 → 派单被拒但**提前探**回岗 → 下一次派单立即放行 → closed', async () => {
    const persistence = memoryPersistence();
    const time = clock(T0);

    // 进程 A：撞额度耗尽 ⇒ 熔断开启 + 落盘。
    const first = makeServiceHarness({ now: time.now, persistence, script: quotaScript });
    first.assign('跑一个');
    await tick();
    expect(first.spawnCalls()).toBe(1);
    const opened = first.service.rateLimitSnapshot().channels[0];
    expect(opened.view.status).toBe('open');
    expect(opened.view.restored).toBe(false); // 本进程新建的
    expect(persistence.saved[persistence.saved.length - 1].channels).toHaveLength(1);
    first.stop();

    // 进程 B（模拟发版重启，重启花了 10 分钟）：同一份 persistence。
    time.advance(10 * 60_000);
    const second = makeServiceHarness({ now: time.now, persistence, script: heartbeatOrSuccessScript });
    try {
      const restored = second.service.rateLimitSnapshot();
      expect(restored.channels).toHaveLength(1);
      expect(restored.channels[0].key).toBe('claude-code');
      expect(restored.channels[0].view).toEqual({ ...opened.view, restored: true });
      expect(second.lines).toContain(
        `[task-service] 限流熔断恢复：claude-code（claude-code）观察态为异常（跨重启保留），心跳排期约 ${Math.ceil(
          (opened.view.nextHeartbeatAt - time.now()) / 1000
        )} 秒后`
      );

      // 再派一条：窗口没过 + 心跳没到期 ⇒ 快速失败；transport 只被**心跳探针**调了一次
      //   （mission_1797720454678_8：有派单需求 ⇒ 提前探，不让这一单干等 15 分钟）。
      const blocked = second.assign('重启后再跑一个');
      await tick();
      expect(second.spawnCalls()).toBe(1);
      expect(second.statusOf(blocked)).toBe('failed');
      expect(second.lines.some((line) => line.includes('熔断快速失败'))).toBe(true);

      // 探活成功就是证据：观察态回健康、restored 清回 false、落盘空清单（健康的通道不落盘）。
      expect(second.service.rateLimitSnapshot().channels[0].view).toEqual({
        status: 'closed',
        cooldownUntil: 0,
        observation: 'healthy',
        nextHeartbeatAt: 0,
        heartbeatFailures: 0,
        lastHeartbeatAt: time.now(), // 这一声 OK 就是最新的心跳证据
        lastHeartbeatOk: true,
        unavailable: false,
        failures: 0,
        quotaFailures: 0,
        generation: opened.view.generation,
        restored: false,
      });
      expect(persistence.saved[persistence.saved.length - 1].channels).toEqual([]);

      // 受理已恢复 ⇒ 紧接着的正式派单立即放行，跑通 → completed。
      const real = second.assign('探活回岗后再跑一个');
      await tick(10);
      expect(second.spawnCalls()).toBe(2);
      expect(second.statusOf(real)).toBe('completed');
      expect(second.service.rateLimitSnapshot().channels[0].view.observation).toBe('healthy');
    } finally {
      second.stop();
    }
  });
});
