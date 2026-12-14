/**
 * 单测：core 缓存层（core/cache.ts）—— 派生只读投影的快照内记忆。
 *
 * 覆盖：投影纯函数（纯度：同入参逐字段相等、不读模块态）、内容键（同内容同键、
 *   异内容异键）、登记 / 判存 / 世代失效（clear 后旧键一律视为未算）、清空返回值与
 *   幂等、容量上限（LRU 淘汰最早条目）、会话摘要内容键。
 * 隔离口径：clearCache() 在用例尾部归零（不污染同文件后续用例的世代 / 水位）。
 */

import {
  CACHE_DOMAINS,
  MAX_CACHE_ENTRIES,
  cacheEpochNow,
  cacheHas,
  cacheRemember,
  cacheSize,
  clearCache,
  projectionKey,
  projectBattleSnapshot,
  sessionDigestKey,
} from '../cache';
import type { CharacterTask, SessionRecord } from '../types';

const TASK = (id: string, status: CharacterTask['status']): CharacterTask => ({
  id,
  characterId: 'c1',
  prompt: 'p',
  status,
  createdAt: 1,
  startedAt: null,
  endedAt: null,
  output: '',
});

const SESSION = (id: string, lastEventAt: number): SessionRecord => ({
  id,
  kind: 'task_run',
  title: id,
  participants: [],
  status: 'active',
  createdAt: 0,
  lastEventAt,
  closedAt: null,
  eventCount: 0,
});

describe('战场快照投影 projectBattleSnapshot（派生只读投影）', () => {
  test('聚合任务状态 + 单位数 + 站位形心', () => {
    const projection = projectBattleSnapshot(
      [TASK('t1', 'queued'), TASK('t2', 'running'), TASK('t3', 'failed')],
      [
        { id: 'u1', x: 0, y: 0 },
        { id: 'u2', x: 100, y: 200 },
      ]
    );
    expect(projection.taskCounts).toEqual({
      queued: 1,
      running: 1,
      awaiting_approval: 0,
      completed: 0,
      failed: 1,
      cancelled: 0,
    });
    expect(projection.totalTasks).toBe(3);
    expect(projection.unitCount).toBe(2);
    expect(projection.centroid).toEqual({ x: 50, y: 100 });
  });

  test('空快照 → 全零聚合 + 形心 null（明确空态，不编造坐标）', () => {
    const projection = projectBattleSnapshot([], []);
    expect(projection.totalTasks).toBe(0);
    expect(projection.unitCount).toBe(0);
    expect(projection.centroid).toBeNull();
  });

  test('无位姿的单位不进形心（core 不持有坐标 —— 快照里没有就不算）', () => {
    const projection = projectBattleSnapshot(
      [TASK('t1', 'queued')],
      [
        { id: 'u1', x: null, y: null },
        { id: 'u2' },
        { id: 'u3', x: 30, y: 60 },
      ]
    );
    expect(projection.unitCount).toBe(3);
    expect(projection.centroid).toEqual({ x: 30, y: 60 });
  });

  test('纯度：同一入参多次调用结果逐字段相等（缓存记的是「算过没有」，不是算的结果）', () => {
    const tasks = [TASK('t1', 'running')];
    const units = [{ id: 'u1', x: 10, y: 20 }];
    const a = projectBattleSnapshot(tasks, units);
    const b = projectBattleSnapshot(tasks, units);
    expect(a).toEqual(b);
    expect(a.taskCounts).not.toBe(b.taskCounts);
  });
});

describe('内容键（同内容同键，按内容不按引用）', () => {
  test('projectionKey：任务 id+状态 与单位 id 相同 → 同键', () => {
    const a = projectionKey([TASK('t1', 'queued')], [{ id: 'u1' }]);
    const b = projectionKey([TASK('t1', 'queued')], [{ id: 'u1' }]);
    const c = projectionKey([TASK('t1', 'running')], [{ id: 'u1' }]);
    const d = projectionKey([TASK('t1', 'queued')], [{ id: 'u2' }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });

  test('sessionDigestKey：同摘要集同键；空集回落明确空态键', () => {
    const a = sessionDigestKey([SESSION('s1', 10), SESSION('s2', 20)]);
    const b = sessionDigestKey([SESSION('s1', 10), SESSION('s2', 20)]);
    expect(a).toBe(b);
    expect(a).not.toBe(sessionDigestKey([SESSION('s2', 20), SESSION('s1', 10)]));
    expect(sessionDigestKey([])).toBe('session:empty');
  });});

describe('登记 / 判存 / 清空（cache.clear 的落点语义）', () => {
  test('登记后命中；清空后同键一律视为未算（世代翻新）', () => {
    const key = projectionKey([TASK('t1', 'queued')], [{ id: 'u1' }]);
    expect(cacheHas(key)).toBe(false);

    const registeredEpoch = cacheRemember(key);
    expect(registeredEpoch).toBe(cacheEpochNow());
    expect(cacheHas(key)).toBe(true);
    expect(cacheSize()).toBe(1);

    const cleared = clearCache();
    expect(cleared).toBe(1);
    expect(cacheSize()).toBe(0);
    // 世代翻新：同键在旧世代登记过 → 现在必须重算
    expect(cacheEpochNow()).toBe(registeredEpoch + 1);
    expect(cacheHas(key)).toBe(false);
  });

  test('clear 幂等：空表清零返回 0（危险动作不谎报清理量）', () => {
    expect(clearCache()).toBe(0);
    cacheRemember('k1');
    expect(clearCache()).toBe(1);
    expect(clearCache()).toBe(0);
  });

  test('容量上限：超过 MAX_CACHE_ENTRIES 淘汰最早条目（缓存不许无限增长）', () => {
    expect(clearCache()).toBe(0);
    const first = 'oldest-entry';
    cacheRemember(first);
    for (let i = 0; i < MAX_CACHE_ENTRIES; i += 1) {
      cacheRemember(`entry-${i}`);
    }
    expect(cacheSize()).toBe(MAX_CACHE_ENTRIES);
    expect(cacheHas(first)).toBe(false);
    expect(cacheHas(`entry-${MAX_CACHE_ENTRIES - 1}`)).toBe(true);
    clearCache();
  });

  test('域词表非空（缓存域有名字，clear 将来按域细分时有落点）', () => {
    expect(CACHE_DOMAINS.length).toBeGreaterThan(0);
  });
});
