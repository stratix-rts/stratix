/**
 * 单测：**限流熔断快照的纯校验 + Node 落盘实现**（@since task_1796755150215_15）。
 *
 * 覆盖两个面：
 *   1. **纯校验**（parseRateLimitBreakerSnapshot）—— 合法快照原样放行；版本不对 / 字段缺失 /
 *      status 非法 / 负数 ⇒ **整份判损坏返回 null**（不半恢复）；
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

/** 一条合法的通道快照（可按字段覆盖成坏值）。 */
function channel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

/** 一份合法的快照（可按字段覆盖成坏值）。 */
function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    savedAt: T0,
    channels: [channel()],
    ...overrides,
  };
}

// ============================================================================
// 1. 纯校验
// ============================================================================

describe('限流熔断快照：纯校验（task_1796755150215_15）', () => {
  test('合法快照 ⇒ 归一后原样返回（多余字段丢弃、空清单也合法）', () => {
    const valid = snapshot({
      channels: [
        channel({ note: '多余字段不致命' }),
        channel({ key: 'custom:reviewer', status: 'half_open', cooldownUntil: T0, lastKind: null }),
      ],
    });
    expect(parseRateLimitBreakerSnapshot(valid)).toEqual({
      version: 1,
      savedAt: T0,
      channels: [
        {
          key: 'claude-code',
          status: 'open',
          cooldownUntil: T0 + 3_600_000,
          failures: 0,
          quotaFailures: 1,
          lastKind: 'quota_exhausted',
          generation: 1,
        },
        {
          key: 'custom:reviewer',
          status: 'half_open',
          cooldownUntil: T0,
          failures: 0,
          quotaFailures: 1,
          lastKind: null,
          generation: 1,
        },
      ],
    } satisfies RateLimitBreakerSnapshot);
    // 全关时写空清单 —— 合法。
    expect(parseRateLimitBreakerSnapshot({ version: 1, savedAt: T0, channels: [] })).toEqual({
      version: 1,
      savedAt: T0,
      channels: [],
    });
  });

  test('不是对象（null / 数组 / 字符串 / undefined）⇒ null', () => {
    for (const raw of [null, undefined, [], 'x', 1, true]) {
      expect(parseRateLimitBreakerSnapshot(raw)).toBeNull();
    }
  });

  test('版本不对（2 / 缺失 / 字符串 "1"）⇒ null', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: 2 }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: undefined }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ version: '1' }))).toBeNull();
  });

  test('字段缺失（channels / savedAt / 通道里任一项）⇒ 整份 null', () => {
    expect(parseRateLimitBreakerSnapshot(snapshot({ channels: undefined }))).toBeNull();
    expect(parseRateLimitBreakerSnapshot(snapshot({ savedAt: undefined }))).toBeNull();
    for (const field of [
      'key',
      'status',
      'cooldownUntil',
      'failures',
      'quotaFailures',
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

  test('负数 / NaN / Infinity（任一数值字段）⇒ null', () => {
    for (const field of ['cooldownUntil', 'failures', 'quotaFailures', 'generation'] as const) {
      for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
        expect(parseRateLimitBreakerSnapshot(snapshot({ channels: [channel({ [field]: bad })] }))).toBeNull();
      }
    }
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '10']) {
      expect(parseRateLimitBreakerSnapshot(snapshot({ savedAt: bad }))).toBeNull();
    }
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
// 2. Node 落盘实现
// ============================================================================

describe('限流熔断快照：Node 落盘（task_1796755150215_15）', () => {
  test('save 原子落盘：同目录临时文件 + rename，读回一致，目录不留临时文件', async () => {
    const dataDir = await tempDir();
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    const original: RateLimitBreakerSnapshot = {
      version: 1,
      savedAt: T0,
      channels: [
        {
          key: 'claude-code',
          status: 'open',
          cooldownUntil: T0 + 3_600_000,
          failures: 0,
          quotaFailures: 1,
          lastKind: 'quota_exhausted',
          generation: 1,
        },
      ],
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
    persistence.save({ version: 1, savedAt: T0, channels: [] });
    expect(persistence.load()).toEqual({ version: 1, savedAt: T0, channels: [] });
  });

  test('覆盖写整份替换：第二次写空清单 ⇒ 旧的熔断通道不再留着', async () => {
    const dataDir = await tempDir();
    const persistence = createNodeRateLimitBreakerPersistence({ dataDir });
    persistence.save({
      version: 1,
      savedAt: T0,
      channels: [
        {
          key: 'kimi',
          status: 'open',
          cooldownUntil: T0 + 60_000,
          failures: 1,
          quotaFailures: 0,
          lastKind: 'transient',
          generation: 1,
        },
      ],
    });
    persistence.save({ version: 1, savedAt: T0 + 1, channels: [] });
    expect(persistence.load()).toEqual({ version: 1, savedAt: T0 + 1, channels: [] });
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
    await writeFile(path.join(dataDir, RATE_LIMIT_BREAKER_FILENAME), '{ "version": 1, "chan', 'utf8');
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

    await writeFile(target, JSON.stringify(snapshot({ version: 2 })), 'utf8');
    expect(persistence.load()).toBeNull();

    await writeFile(target, JSON.stringify(snapshot({ channels: [channel({ cooldownUntil: -5 })] })), 'utf8');
    expect(persistence.load()).toBeNull();

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('校验不过');
    expect(lines[1]).toContain('校验不过');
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
        version: 1,
        savedAt: T0,
        channels: [
          {
            key: 'kimi',
            status: 'open',
            cooldownUntil: T0 + 60_000,
            failures: 1,
            quotaFailures: 0,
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
