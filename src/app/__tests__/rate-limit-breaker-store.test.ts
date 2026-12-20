/**
 * 单测：**限流熔断快照的纯校验 + Node 落盘实现**（@since task_1796755150215_15；
 *   @since mission_1797720454678_8 形状升到 v2：带观察态与心跳相位）。
 *
 * 覆盖两个面：
 *   1. **纯校验**（parseRateLimitBreakerSnapshot）——
 *      - v2：合法快照原样放行；版本不对 / 字段缺失 / status 非法 / 负数 /
 *        心跳新字段形状不对 ⇒ **整份判损坏返回 null**（不半恢复）；
 *      - v1：**仍读**（机械升级，不猜）—— open/half_open ⇒ 观察态 degraded、
 *        心跳排期取 `min(cooldownUntil, quotaProbeAt ?? cooldownUntil)`、
 *        `quotaProbeFailures` ⇒ `heartbeatFailures`，升级结果用 v2 的同一把尺。
 *   2. **Node 落盘**（createNodeRateLimitBreakerPersistence）—— 原子写真落盘（同目录临时文件 +
 *      rename）、读回一致、不留临时文件；文件不存在 / 坏 JSON / 校验不过 ⇒ null 且不抛；
 *      写失败只记日志不抛（落盘不许绑架结算）。
 *
 * 输入：系统临时目录（每条用例自己建、自己清）。
 * 输出：jest 断言。
 */

import fs from 'fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
  RATE_LIMIT_BREAKER_SNAPSHOT_VERSION_V1,
  parseRateLimitBreakerSnapshot,
  type RateLimitBreakerSnapshot,
  type RateLimitBreakerSnapshotChannel,
} from '../services/rate-limit-breaker-store';
import {
  RATE_LIMIT_BREAKER_FILENAME,
  createNodeRateLimitBreakerPersistence,
} from '../services/rate-limit-breaker-store-node';

const T0 = 1_700_000_000_000;
const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stratix-rate-limit-store-'));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** 一条合法的 v2 通道快照（可按字段覆盖成坏值）。 */
function channel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'claude-code',
    status: 'open',
    cooldownUntil: T0 + 3_600_000,
    nextHeartbeatAt: T0 + 900_000,
    failures: 0,
    quotaFailures: 1,
    heartbeatFailures: 0,
    lastHeartbeatAt: 0,
    lastHeartbeatOk: null,
    unavailable: false,
    unavailableNotified: false,
    lastKind: 'quota_exhausted',
    generation: 1,
    ...overrides,
  };
}

/** 一份合法的 v2 快照（可按字段覆盖成坏值）。 */
function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
    savedAt: T0,
    channels: [channel()],
    ...overrides,
  };
}

/** 一条合法的 v1 通道快照（探测相位可选 —— 只有配额通道才有）。 */
function v1Channel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: 'claude-code',
    status: 'open',
    cooldownUntil: T0 + 3_600_000,
    failures: 0,
    quotaFailures: 1,
    lastKind: 'quota_exhausted',
    generation: 1,
    ...overrides,
  };
}

function v1Snapshot(channels: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return {
    version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION_V1,
    savedAt: T0,
    channels,
    ...overrides,
  };
}

// ============================================================================
// 1. 纯校验 —— v2（当前形状）
// ============================================================================

describe('限流熔断快照 v2：纯校验（task_1796755150215_15 / mission_1797720454678_8）', () => {
  test('合法快照 ⇒ 归一后原样返回（多余字段丢弃、空清单也合法）', () => {
    const valid = snapshot({
      channels: [
        channel({ note: '多余字段不致命' }),
        channel({
          key: 'custom:reviewer',
          status: 'half_open',
          cooldownUntil: T0,
          nextHeartbeatAt: T0 + 60_000,
          lastKind: null,
        }),
      ],
    });
    expect(parseRateLimitBreakerSnapshot(valid)).toEqual({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [
        {
          key: 'claude-code',
          status: 'open',
          cooldownUntil: T0 + 3_600_000,
          nextHeartbeatAt: T0 + 900_000,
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
        {
          key: 'custom:reviewer',
          status: 'half_open',
          cooldownUntil: T0,
          nextHeartbeatAt: T0 + 60_000,
          failures: 0,
          quotaFailures: 1,
          heartbeatFailures: 0,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: null,
          unavailable: false,
          unavailableNotified: false,
          lastKind: null,
          generation: 1,
        },
      ],
    } satisfies RateLimitBreakerSnapshot);
    // 全关时写空清单 —— 合法。
    expect(
      parseRateLimitBreakerSnapshot({ version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION, savedAt: T0, channels: [] })
    ).toEqual({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [],
    });
  });

  test('版本号钉死：写出去就是 v2（形状演进靠它）', () => {
    expect(RATE_LIMIT_BREAKER_SNAPSHOT_VERSION).toBe(2);
    expect(RATE_LIMIT_BREAKER_SNAPSHOT_VERSION_V1).toBe(1);
  });

  test('不是对象（null / 数组 / 字符串 / undefined）⇒ null', () => {
    for (const raw of [null, undefined, [], 'x', 1, true]) {
      expect(parseRateLimitBreakerSnapshot(raw)).toBeNull();
    }
  });

  test('版本不对（3 / 缺失 / 字符串 "2"）⇒ null', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: 3 }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: undefined }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: String(RATE_LIMIT_BREAKER_SNAPSHOT_VERSION) }))).toBeNull();
  });

  test('字段缺失（channels / savedAt / 通道里任一项）⇒ 整份 null', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: undefined }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ savedAt: undefined }))).toBeNull();
    for (const field of [
      'key',
      'status',
      'cooldownUntil',
      'nextHeartbeatAt',
      'failures',
      'quotaFailures',
      'heartbeatFailures',
      'lastHeartbeatAt',
      'lastHeartbeatOk',
      'unavailable',
      'unavailableNotified',
      'lastKind',
      'generation',
    ] as const) {
      const missing: Record<string, unknown> = channel();
      delete missing[field];
      expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [missing] }))).toBeNull();
    }
  });

  test('status 非法（closed / OPEN / 数字）⇒ null —— closed 不落盘，文件里出现就是坏快照', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ status: 'closed' })] }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ status: 'OPEN' })] }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ status: 1 })] }))).toBeNull();
  });

  test('负数 / NaN / Infinity / 非数（任一数值字段）⇒ null', () => {
    for (const field of [
      'cooldownUntil',
      'nextHeartbeatAt',
      'failures',
      'quotaFailures',
      'heartbeatFailures',
      'lastHeartbeatAt',
      'generation',
    ] as const) {
      for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
        expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ [field]: bad })] }))).toBeNull();
      }
    }
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
      expect(parseRateLimitBreakerSnapshot(snapshot({ savedAt: bad }))).toBeNull();
    }
  });

  test('v2 心跳新字段的形状校验（布尔位 / 三态位）⇒ 形状不对整份 null', () => {
    for (const field of ['unavailable', 'unavailableNotified'] as const) {
      for (const bad of [0, 'no', null, undefined]) {
        expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ [field]: bad })] }))).toBeNull();
      }
    }
    // lastHeartbeatOk：boolean | null 三态 —— 其他一律不合法。
    for (const bad of [0, 1, 'ok', undefined]) {
      expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ lastHeartbeatOk: bad })] }))).toBeNull();
    }
    const probed = parseRateLimitBreakerSnapshot(
      snapshot({
        channels: [
          channel({
            heartbeatFailures: 3,
            lastHeartbeatAt: T0 - 60_000,
            lastHeartbeatOk: false,
            unavailable: true,
            unavailableNotified: true,
          }),
        ],
      })
    );
    expect((probed?.channels[0] as RateLimitBreakerSnapshotChannel).unavailable).toBe(true);
    expect((probed?.channels[0] as RateLimitBreakerSnapshotChannel).lastHeartbeatOk).toBe(false);
  });

  test('lastKind 不在词表里 ⇒ null；null（从没限流过）合法', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ lastKind: 'quota' })] }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ lastKind: 1 })] }))).toBeNull();
    const parsed = parseRateLimitBreakerSnapshot(
      snapshot({ channels: [channel({ lastKind: null })] })
    );
    expect((parsed?.channels[0] as RateLimitBreakerSnapshotChannel).lastKind).toBeNull();
  });

  test('key 不是字符串（缺失 / 数字 / null）⇒ null', () => {
    for (const bad of [undefined, 7, null, {}, true]) {
      expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ key: bad })] }))).toBeNull();
    }
  });

  test('key 是字符串就放行，哪怕不是当前认识的 agent 种类 —— 取值由熔断器恢复时裁决（跳过并记日志）', () => {
    // why 不在这里整份判损坏：一次「内置 kind 改名 / 删除」不该把其余还生效的冷却一起丢掉。
    for (const key of ['', 'not-a-kind', 'custom:', 'kind-from-old-version']) {
      const parsed = parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ key }), channel({ key: 'kimi' })] }));
      expect(parsed?.channels.map((item) => item.key)).toEqual([key, 'kimi']);
    }
  });

  test('同一个通道键出现两次（快照自相矛盾）⇒ null', () => {
    expect(
      parseRateLimitBreakerSnapshot(
        snapshot({
          channels: [channel(), channel({ cooldownUntil: T0 + 7_200_000 })],
        })
      )
    ).toBeNull();
  });
});

// ============================================================================
// 1b. 纯校验 —— v1 升级（机械升级，不猜）
// ============================================================================

describe('限流熔断快照：v1 仍读，机械升级到 v2（mission_1797720454678_8）', () => {
  test('v1 open 通道 ⇒ 观察态 degraded；探测相位原样映射成心跳排期', () => {
    const parsed = parseRateLimitBreakerSnapshot(
      v1Snapshot([
        // 普通限流通道：没探测相位 ⇒ 排期 = cooldownUntil（原窗口兜底）。
        v1Channel({ key: 'kimi', lastKind: 'transient', cooldownUntil: T0 + 300_000 }),
        // 配额通道：探测相位另存 ⇒ 排期取 min(cooldownUntil, quotaProbeAt)。
        v1Channel({
          key: 'claude-code',
          cooldownUntil: T0 + 3_600_000,
          quotaProbeAt: T0 + 900_000,
          quotaProbeFailures: 2,
        }),
        // 配额通道但探测相位比冷却更晚 ⇒ 仍取较早者（先到先探）。
        v1Channel({
          key: 'minimax',
          cooldownUntil: T0 + 120_000,
          quotaProbeAt: T0 + 600_000,
        }),
      ])
    );
    expect(parsed?.version).toBe(RATE_LIMIT_BREAKER_SNAPSHOT_VERSION);
    expect(parsed?.channels).toEqual([
      {
        key: 'kimi',
        status: 'open',
        cooldownUntil: T0 + 300_000,
        nextHeartbeatAt: T0 + 300_000,
        failures: 0,
        quotaFailures: 1,
        heartbeatFailures: 0,
        lastHeartbeatAt: 0,
        lastHeartbeatOk: null,
        unavailable: false,
        unavailableNotified: false,
        lastKind: 'transient',
        generation: 1,
      },
      {
        key: 'claude-code',
        status: 'open',
        cooldownUntil: T0 + 3_600_000,
        nextHeartbeatAt: T0 + 900_000,
        failures: 0,
        quotaFailures: 1,
        heartbeatFailures: 2,
        lastHeartbeatAt: 0,
        lastHeartbeatOk: null,
        unavailable: false,
        unavailableNotified: false,
        lastKind: 'quota_exhausted',
        generation: 1,
      },
      {
        key: 'minimax',
        status: 'open',
        cooldownUntil: T0 + 120_000,
        nextHeartbeatAt: T0 + 120_000,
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
    ] satisfies RateLimitBreakerSnapshotChannel[]);
  });

  test('v1 half_open ⇒ status 保留 half_open、观察态 degraded（恢复时按异常重建）', () => {
    const parsed = parseRateLimitBreakerSnapshot(
      v1Snapshot([v1Channel({ key: 'kimi', status: 'half_open', cooldownUntil: T0 })])
    );
    expect(parsed?.channels[0].status).toBe('half_open');
    expect(parsed?.channels[0].nextHeartbeatAt).toBe(T0);
    expect(parsed?.channels[0].heartbeatFailures).toBe(0);
  });

  test('v1 探测相位是可选字段：给了就必须合法，没给就当没有', () => {
    // 形状不对 ⇒ 整份判损坏（同一把尺）。
    for (const bad of [-1, Number.NaN, '10', null]) {
      expect(
        parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel({ quotaProbeAt: bad })]))
      ).toBeNull();
      expect(
        parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel({ quotaProbeFailures: bad })]))
      ).toBeNull();
    }
    // quotaProbeFailures = 0 合法（探过但还没失败过）。
    const parsed = parseRateLimitBreakerSnapshot(
      v1Snapshot([v1Channel({ quotaProbeAt: T0 + 1, quotaProbeFailures: 0 })])
    );
    expect(parsed?.channels[0].heartbeatFailures).toBe(0);
    expect(parsed?.channels[0].nextHeartbeatAt).toBe(T0 + 1);
  });

  test('v1 与 v2 同一把尺：负数 / 缺字段 / 重复 key / 坏 lastKind ⇒ 整份 null', () => {
    expect(parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel({ cooldownUntil: -1 })]))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel({ lastKind: 'quota' })]))).toBeNull();
    expect(
      parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel(), v1Channel({ cooldownUntil: T0 + 1 })]))
    ).toBeNull();
    expect(parseRateLimitBreakerSnapshot(v1Snapshot([v1Channel({ status: 'closed' })]))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(v1Snapshot([{ key: 'kimi' }]))).toBeNull();
    expect(parseRateLimitBreakerSnapshot({ version: 1, savedAt: -1, channels: [] })).toBeNull();
    expect(parseRateLimitBreakerSnapshot({ version: 1, savedAt: T0, channels: 'no' })).toBeNull();
  });

  test('升级产物是 v2 合法快照：直接喂回 parser 原样通过（幂等）', () => {
    const parsed = parseRateLimitBreakerSnapshot(
      v1Snapshot([
        v1Channel({
          key: 'claude-code',
          quotaProbeAt: T0 + 900_000,
          quotaProbeFailures: 2,
        }),
      ])
    );
    expect(parsed).not.toBeNull();
    expect(parseRateLimitBreakerSnapshot(parsed)).toEqual(parsed);
  });
});

// ============================================================================
// 2. Node 落盘实现
// ============================================================================

describe('限流熔断快照：Node 落盘（task_1796755150215_15）', () => {
  test('save 原子落盘：同目录临时文件 + rename，读回一致，目录不留临时文件', async () => {
    const dataDir = await tempDir();
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    const original: RateLimitBreakerSnapshot = {
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [channel() as unknown as RateLimitBreakerSnapshotChannel],
    };

    const write = jest.spyOn(fs, 'writeFileSync');
    const rename = jest.spyOn(fs, 'renameSync');
    try {
      persistence.save(original);
      expect(write).toHaveBeenCalledTimes(1);
      const temporary = String(write.mock.calls[0][0]);
      const target = path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME);
      // 写的是 dataDir 下的临时文件，再 rename 成正式文件名（半截内容永远不会出现在正式文件名下）。
      expect(temporary).toMatch(/\.tmp$/);
      expect(path.dirname(temporary)).toBe(dataDir);
      expect(temporary).not.toBe(target);
      expect(rename.mock.calls[0]).toEqual([temporary, target]);
    } finally {
      write.mockRestore();
      rename.mockRestore();
    }

    expect(RATE_LIMIT_BREAKER_FILENAME).toBe('rate-limit-breaker.json');
    expect(await readdir(dataDir)).toEqual([RATE_LIMIT_BREAKER_FILENAME]); // 临时文件已 rename 掉
    expect(JSON.parse(await readFile(path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME), 'utf8'))).toEqual(
      original
    );
    expect(persistence.load()).toEqual(original);
  });

  test('dataDir 还不存在 ⇒ save 先建目录再落盘', async () => {
    const base = await tempDir();
    const dataDir = path.join(base, 'nested', 'data');
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    persistence.save({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [],
    });
    expect(persistence.load()).toEqual({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [],
    });
  });

  test('覆盖写整份替换：第二次写空清单 ⇒ 旧的熔断通道不再留着', async () => {
    const dataDir = await tempDir();
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    persistence.save({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [
        {
          key: 'kimi',
          status: 'open',
          cooldownUntil: T0 + 60_000,
          nextHeartbeatAt: T0 + 60_000,
          failures: 1,
          quotaFailures: 0,
          heartbeatFailures: 0,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: null,
          unavailable: false,
          unavailableNotified: false,
          lastKind: 'transient',
          generation: 1,
        },
      ],
    });
    persistence.save({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0 + 1,
      channels: [],
    });
    expect(persistence.load()).toEqual({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0 + 1,
      channels: [],
    });
    expect(await readdir(dataDir)).toEqual([RATE_LIMIT_BREAKER_FILENAME]);
  });

  test('文件不存在 ⇒ load 返回 null 且不抛（记一行日志说明没有快照）', async () => {
    const dataDir = await tempDir();
    const lines: string[] = [];
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir, logger: (line) => lines.push(line) });
    expect(persistence.load()).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('文件不存在');
  });

  test('坏 JSON ⇒ load 返回 null 且不抛，记一行日志', async () => {
    const dataDir = await tempDir();
    await writeFile(path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME), '{ "version": 2, "chan', 'utf8');
    const lines: string[] = [];
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir, logger: (line) => lines.push(line) });
    expect(() => persistence.load()).not.toThrow();
    expect(persistence.load()).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('不是合法 JSON');
  });

  test('校验不过（版本不认识 / 字段为负）⇒ null 且不抛，记一行日志（不半恢复）', async () => {
    const dataDir = await tempDir();
    const target = path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME);
    const lines: string[] = [];
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir, logger: (line) => lines.push(line) });

    await writeFile(target, JSON.stringify(snapshot({ version: 3 })), 'utf8');
    expect(persistence.load()).toBeNull();

    await writeFile(target, JSON.stringify(snapshot({ channels: [channel({ cooldownUntil: -5 })] })), 'utf8');
    expect(persistence.load()).toBeNull();

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('校验不过');
    expect(lines[1]).toContain('校验不过');
  });

  test('v1 文件读上来 ⇒ 机械升级成 v2（落盘实现不做形状魔术，升级在纯校验层）', async () => {
    const dataDir = await tempDir();
    const target = path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME);
    await writeFile(
      target,
      JSON.stringify(
        v1Snapshot([
          v1Channel({
            key: 'claude-code',
            cooldownUntil: T0 + 3_600_000,
            quotaProbeAt: T0 + 900_000,
            quotaProbeFailures: 1,
          }),
        ])
      ),
      'utf8'
    );
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    expect(persistence.load()).toEqual({
      version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
      savedAt: T0,
      channels: [
        {
          key: 'claude-code',
          status: 'open',
          cooldownUntil: T0 + 3_600_000,
          nextHeartbeatAt: T0 + 900_000,
          failures: 0,
          quotaFailures: 1,
          heartbeatFailures: 1,
          lastHeartbeatAt: 0,
          lastHeartbeatOk: null,
          unavailable: false,
          unavailableNotified: false,
          lastKind: 'quota_exhausted',
          generation: 1,
        },
      ],
    });
  });

  test('读失败（文件位置被一个目录占着）⇒ null 且不抛，记一行日志', async () => {
    const dataDir = await tempDir();
    await mkdir(path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME));
    const lines: string[] = [];
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir, logger: (line) => lines.push(line) });
    expect(() => persistence.load()).not.toThrow();
    expect(persistence.load()).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('读取失败');
  });

  test('写失败只记日志、不抛（dataDir 被一个同名普通文件占着），也不留临时文件', async () => {
    const base = await tempDir();
    const dataDir = path.join(base, 'blocked');
    await writeFile(dataDir, '我是一个普通文件，不是目录', 'utf8');
    const lines: string[] = [];
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir, logger: (line) => lines.push(line) });
    expect(() =>
      persistence.save({
        version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
        savedAt: T0,
        channels: [
          {
            key: 'kimi',
            status: 'open',
            cooldownUntil: T0 + 60_000,
            nextHeartbeatAt: T0 + 60_000,
            failures: 1,
            quotaFailures: 0,
            heartbeatFailures: 0,
            lastHeartbeatAt: 0,
            lastHeartbeatOk: null,
            unavailable: false,
            unavailableNotified: false,
            lastKind: 'transient',
            generation: 1,
          },
        ],
      })
    ).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('落盘失败');
    expect(await readdir(base)).toEqual(['blocked']); // 临时文件清掉了，正式文件没被造出来
  });
});
