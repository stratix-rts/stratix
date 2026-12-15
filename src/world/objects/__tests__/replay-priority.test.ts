/**
 * 单测：**三档优先级纯函数 + 时间线版本字段**（task_1797294485098_1 · R3）。
 *
 * 表驱动逐档钉住（owner 评审裁决的执行机制）：
 *   ① **事件档** —— 事件写了就用事件，快照不许覆盖；
 *   ② **快照兜底档** —— 事件缺省才看快照；
 *   ③ **双缺省底** —— 两档都缺 ⇒ 底线值（相位回「排队中」、版本回当前事实源）。
 * 另覆盖版本解析/盖章/按时刻取版的边角（旧事件回退、坏 JSON、半键事件、既有键保留）。
 */

import type { TaskStatus, TaskTimelineEntry } from '../../../core/types';
import { BUILDING_COMPOSER_VERSION } from '../../appearance/building-composer-version';
import {
  TASK_ENGINE_PACKAGE_VERSION,
  currentTimelineVersion,
  resolveByPriority,
  resolveTimelineVersion,
  timelineVersionAt,
  withTimelineVersionFields,
  type ReplayPriorityResolution,
} from '../replay-priority';

function entryOf(patch: Partial<TaskTimelineEntry> & Pick<TaskTimelineEntry, 'taskId'>): TaskTimelineEntry {
  const at = patch.at ?? 1_000;
  return {
    characterId: 'ch_a',
    type: 'queued',
    at,
    day: '2026-12-14',
    ...patch,
  };
}

describe('resolveByPriority：三档优先级（表驱动逐档）', () => {
  const cases: readonly {
    readonly name: string;
    readonly event: TaskStatus | null | undefined;
    readonly snapshot: TaskStatus | null | undefined;
    readonly fallback: TaskStatus;
    readonly expected: ReplayPriorityResolution<TaskStatus>;
  }[] = [
    {
      name: '① 事件档：事件写了 ⇒ 用事件（快照不许覆盖）',
      event: 'running',
      snapshot: 'completed',
      fallback: 'queued',
      expected: { value: 'running', source: 'event' },
    },
    {
      name: '② 快照兜底档：事件缺省（null）⇒ 快照',
      event: null,
      snapshot: 'completed',
      fallback: 'queued',
      expected: { value: 'completed', source: 'snapshot' },
    },
    {
      name: '② 快照兜底档：事件缺省（undefined 同样算缺省）⇒ 快照',
      event: undefined,
      snapshot: 'awaiting_approval',
      fallback: 'queued',
      expected: { value: 'awaiting_approval', source: 'snapshot' },
    },
    {
      name: '③ 双缺省底：两档都缺 ⇒ 底线值',
      event: null,
      snapshot: undefined,
      fallback: 'queued',
      expected: { value: 'queued', source: 'fallback-default' },
    },
  ];

  test.each(cases)('$name', ({ event, snapshot, fallback, expected }) => {
    expect(resolveByPriority<TaskStatus>({ event, snapshot, fallback })).toEqual(expected);
  });

  test('未给的档位等价于缺省（可选参不传 = null/undefined）', () => {
    expect(resolveByPriority<TaskStatus>({ fallback: 'failed' })).toEqual({
      value: 'failed',
      source: 'fallback-default',
    });
    expect(resolveByPriority<TaskStatus>({ event: 'cancelled', fallback: 'queued' })).toEqual({
      value: 'cancelled',
      source: 'event',
    });
  });
});

describe('resolveTimelineVersion：事件档优先，旧事件回退当前', () => {
  test('① 事件档：payload 带版本键 ⇒ 原样按事件渲染（不被当前版本覆盖）', () => {
    const entry = entryOf({ taskId: 't1', payload: JSON.stringify({ packageVersion: 'pack-v1', recipeVersion: 'recipe-v1' }) });
    expect(resolveTimelineVersion(entry)).toEqual({
      packageVersion: 'pack-v1',
      recipeVersion: 'recipe-v1',
      versionSource: 'event',
    });
  });

  test('②/③ 旧事件：payload 没带版本键 ⇒ 回退当前事实源（fallback-current）', () => {
    const entry = entryOf({ taskId: 't1', payload: JSON.stringify({ kind: 'research', resubmissionCount: 1 }) });
    expect(resolveTimelineVersion(entry)).toEqual(currentTimelineVersion());
    expect(resolveTimelineVersion(entry).versionSource).toBe('fallback-current');
  });

  test('③ 双缺省底：payload 缺失 / 空串 / 坏 JSON ⇒ 回退当前', () => {
    const noPayload = entryOf({ taskId: 't1' });
    const emptyPayload = entryOf({ taskId: 't1', payload: '' });
    const brokenPayload = entryOf({ taskId: 't1', payload: '{"packageVersion": ' });
    for (const entry of [noPayload, emptyPayload, brokenPayload]) {
      expect(resolveTimelineVersion(entry)).toEqual(currentTimelineVersion());
    }
    expect(resolveTimelineVersion(null)).toEqual(currentTimelineVersion());
  });

  test('半键事件：带了的那半按事件，缺的那半回退当前（整条仍算事件档）', () => {
    const entry = entryOf({ taskId: 't1', payload: JSON.stringify({ packageVersion: 'pack-v2' }) });
    expect(resolveTimelineVersion(entry)).toEqual({
      packageVersion: 'pack-v2',
      recipeVersion: BUILDING_COMPOSER_VERSION,
      versionSource: 'event',
    });
  });

  test('显式兜底：调用方给的 fallback 压过当前常量（口径仍归调用方）', () => {
    const entry = entryOf({ taskId: 't1', payload: JSON.stringify({ kind: 'research' }) });
    expect(resolveTimelineVersion(entry, { packageVersion: 'pack-base', recipeVersion: 'recipe-base', versionSource: 'fallback-current' })).toEqual({
      packageVersion: 'pack-base',
      recipeVersion: 'recipe-base',
      versionSource: 'fallback-current',
    });
  });

  test('回退当前的事实源 = 本文件声明的两份常量（不运行时读文件）', () => {
    expect(currentTimelineVersion()).toEqual({
      packageVersion: TASK_ENGINE_PACKAGE_VERSION,
      recipeVersion: BUILDING_COMPOSER_VERSION,
      versionSource: 'fallback-current',
    });
  });
});

describe('withTimelineVersionFields：写侧盖章', () => {
  test('缺 payload 的旧事件 ⇒ 盖上当前版本（payload 变成版本 JSON）', () => {
    const entry = entryOf({ taskId: 't1' });
    const stamped = withTimelineVersionFields(entry);
    expect(JSON.parse(stamped.payload ?? '{}')).toEqual({
      packageVersion: TASK_ENGINE_PACKAGE_VERSION,
      recipeVersion: BUILDING_COMPOSER_VERSION,
    });
    // 其余字段原样带过去（append-only：不改事件本体）。
    expect(stamped.taskId).toBe('t1');
    expect(stamped.type).toBe('queued');
    expect(stamped.at).toBe(entry.at);
  });

  test('既有 payload 键一个不丢（kind / resubmissionCount 照旧）', () => {
    const entry = entryOf({
      taskId: 't1',
      type: 'resubmitted',
      payload: JSON.stringify({ kind: 'research', resubmissionCount: 2 }),
    });
    const stamped = withTimelineVersionFields(entry);
    expect(JSON.parse(stamped.payload ?? '{}')).toEqual({
      kind: 'research',
      resubmissionCount: 2,
      packageVersion: TASK_ENGINE_PACKAGE_VERSION,
      recipeVersion: BUILDING_COMPOSER_VERSION,
    });
  });

  test('坏 JSON 的旧 payload 原样保留（不为盖章毁掉旧载荷）', () => {
    const entry = entryOf({ taskId: 't1', payload: '{"packageVersion": ' });
    expect(withTimelineVersionFields(entry).payload).toBe('{"packageVersion": ');
  });

  test('纯函数：同输入两次 ⇒ 逐字节一致', () => {
    const entry = entryOf({ taskId: 't1', payload: JSON.stringify({ kind: 'research' }) });
    expect(Buffer.from(JSON.stringify(withTimelineVersionFields(entry))))
      .toEqual(Buffer.from(JSON.stringify(withTimelineVersionFields(entry))));
  });
});

describe('timelineVersionAt：t 时刻的版本（三档）', () => {
  const versions = [
    { at: 1_000, packageVersion: 'pack-v1', recipeVersion: 'recipe-v1', versionSource: 'event' },
    { at: 5_000, packageVersion: 'pack-v2', recipeVersion: 'recipe-v2', versionSource: 'event' },
  ] as const;

  test('① 事件档：≤ t 的最后一条版本生效', () => {
    expect(timelineVersionAt(versions, 1_000)).toEqual(versions[0]);
    expect(timelineVersionAt(versions, 4_999)).toEqual(versions[0]);
    expect(timelineVersionAt(versions, 5_000)).toEqual(versions[1]);
    expect(timelineVersionAt(versions, 9_999)).toEqual(versions[1]);
  });

  test('② 快照兜底档：t 早于流首 ⇒ 用流首条目的版本，来源重标 fallback-current', () => {
    // 事件还没发生（没有任何 ≤ t 的版本条目）⇒ 时间线快照隐含的起流版本兜底：
    //   版本值取流首条目（不编造未来版本），来源如实标注「回退」。
    expect(timelineVersionAt(versions, 999)).toEqual({ ...versions[0], versionSource: 'fallback-current' });
  });
  test('③ 双缺省底：版本条目集为空 ⇒ undefined（快照保持旧形状）', () => {
    expect(timelineVersionAt([], 1_000)).toBeUndefined();
    expect(timelineVersionAt(undefined, 1_000)).toBeUndefined();
  });

  test('同刻多条取输入靠后的那条（顺序稳定 ⇒ 输出可复现）', () => {
    const tied = [
      { at: 1_000, packageVersion: 'pack-a', recipeVersion: 'r-a', versionSource: 'event' },
      { at: 1_000, packageVersion: 'pack-b', recipeVersion: 'r-b', versionSource: 'event' },
    ] as const;
    expect(timelineVersionAt(tied, 1_000)).toEqual(tied[1]);
  });
});
