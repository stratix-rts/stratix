/**
 * 文件职责：usage 账目三维聚合读口（src/app/services/usage-reading.ts）的单测 ——
 *   纯函数聚合（三维分组 / 键序 / 缺维归 unknown / cachedRatio 零除⇒0）+
 *   索引翻页（信封 join / 分页游标 / 缺维原样收 / 不给端口则全 unknown）+
 *   生产读口（真账本临时目录 readAll → 聚合全链路）。
 * 输入：内存事件 + 桩任务结果服务（或临时数据目录）；输出：jest 断言。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { UsageEvent } from '../../core/usage/usage-extract';
import {
  buildUsageTaskIndexFromResults,
  createUsageLedgerReader,
  summarizeUsageByDimensions,
  type UsageTaskResultsPort,
} from '../services/usage-reading';
import { createUsageLedger } from '../services/usage-ledger-node';

/** 事件夹具（at = 本地 2026-12-14 12:00）。 */
function event(patch: Partial<UsageEvent>): UsageEvent {
  return {
    taskId: 'task_1',
    round: 1,
    inputTokens: 100,
    outputTokens: 20,
    at: new Date(2026, 11, 14, 12, 0, 0).getTime(),
    ...patch,
  };
}

describe('usage 账目三维聚合（SAC L2 · v1.60）', () => {
  test('summarizeUsageByDimensions：三维全出、组键码位序、缺维归 (unknown)', () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-b', instanceId: 'wsp_b' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a' }],
    ]);
    const report = summarizeUsageByDimensions(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
        event({ taskId: 'task_x', inputTokens: 40, outputTokens: 4 }), // join 不上
      ],
      index,
    );

    expect(report.count).toBe(3);
    expect(report.totalInput).toBe(70);
    expect(report.totalOutput).toBe(7);
    expect(report.cachedRatio).toBe(0);
    // 三维各成组：instance（unknown < wsp_a < wsp_b）/ character（ch-a < ch-b < unknown）/
    // task（码位序 task_1 < task_2 < task_x）。
    expect(report.groups.map((group) => `${group.kind}:${group.key}`)).toEqual([
      'instance:(unknown)',
      'instance:wsp_a',
      'instance:wsp_b',
      'character:(unknown)',
      'character:ch-a',
      'character:ch-b',
      'task:task_1',
      'task:task_2',
      'task:task_x',
    ]);
    // 单组的合计与条数。
    const wspA = report.groups.find((group) => group.kind === 'instance' && group.key === 'wsp_a');
    expect(wspA).toMatchObject({ count: 1, totalInput: 20, totalCached: 0, totalOutput: 2, cachedRatio: 0 });
  });

  test('cachedRatio：cached/(input+cached)，零除 ⇒ 0（不产 NaN）', () => {
    const report = summarizeUsageByDimensions([
      event({ taskId: 't1', inputTokens: 0, cachedTokens: 0, outputTokens: 5 }),
      event({ taskId: 't2', inputTokens: 30, cachedTokens: 30, outputTokens: 5 }),
    ]);
    expect(report.cachedRatio).toBe(30 / 60);
    expect(Number.isNaN(report.cachedRatio)).toBe(false);
    const zero = summarizeUsageByDimensions([]);
    expect(zero.cachedRatio).toBe(0);
    expect(zero.count).toBe(0);
    expect(zero.groups).toEqual([]);
  });

  test('buildUsageTaskIndexFromResults：信封翻页（done+failed 两视图）、游标续页、缺维原样收', async () => {
    const pages: Record<string, Array<{ taskId: string; characterId: string | null; instanceId: string | null }>> = {
      done: [
        { taskId: 't_done_1', characterId: 'ch-1', instanceId: 'wsp_a' },
        { taskId: 't_done_2', characterId: null, instanceId: null },
      ],
      failed: [{ taskId: 't_failed_1', characterId: 'ch-2', instanceId: 'wsp_b' }],
    };
    const views: string[] = [];
    const taskResults: UsageTaskResultsPort = {
      list: async (args) => {
        views.push(args.view);
        const rows = pages[args.view] ?? [];
        const offset = args.cursor !== undefined ? Number.parseInt(args.cursor, 10) : 0;
        const slice = rows.slice(offset, offset + args.limit);
        const next = offset + slice.length;
        return {
          tasks: slice,
          nextCursor: next < rows.length ? String(next) : null,
        };
      },
    };

    const index = await buildUsageTaskIndexFromResults(taskResults);
    // 两视图都翻了。
    expect(new Set(views)).toEqual(new Set(['done', 'failed']));
    expect(index.get('t_done_1')).toEqual({ characterId: 'ch-1', instanceId: 'wsp_a' });
    // 缺维原样收 null（聚合侧才归 unknown）。
    expect(index.get('t_done_2')).toEqual({ characterId: null, instanceId: null });
    expect(index.get('t_failed_1')).toEqual({ characterId: 'ch-2', instanceId: 'wsp_b' });
  });

  test('createUsageLedgerReader：真账本（临时目录）→ readAll → 聚合全链路；不给任务结果端口 ⇒ 维全 unknown', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-reading-'));
    try {
      const ledger = createUsageLedger({ dataDir });
      ledger.append(event({ taskId: 'task_1', inputTokens: 10, cachedTokens: 5, outputTokens: 2 }));
      ledger.append(event({ taskId: 'task_2', inputTokens: 20, outputTokens: 4 }));

      const reader = createUsageLedgerReader({ dataDir });
      const joined = await reader.readUsageLedger();
      expect(joined.events).toHaveLength(2);
      // 没给 taskResults ⇒ 索引空 ⇒ join 全归 '(unknown)'（零硬失败，不编造）。
      const report = summarizeUsageByDimensions(joined.events, joined.taskIndex);
      expect(report.count).toBe(2);
      expect(
        report.groups
          .filter((group) => group.kind === 'instance')
          .map((group) => group.key)
      ).toEqual(['(unknown)']);
      expect(report.totalInput).toBe(30);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('createUsageLedgerReader：给了任务结果端口 ⇒ 三维 join 全链路（账本 + 信封索引）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-reading-'));
    try {
      const ledger = createUsageLedger({ dataDir });
      ledger.append(event({ taskId: 't_1', inputTokens: 10, outputTokens: 1 }));
      ledger.append(event({ taskId: 't_2', inputTokens: 20, outputTokens: 2 }));

      const taskResults: UsageTaskResultsPort = {
        list: async (args) => ({
          tasks:
            args.view === 'done'
              ? [
                  { taskId: 't_1', characterId: 'ch-a', instanceId: 'wsp_a' },
                  { taskId: 't_2', characterId: 'ch-b', instanceId: 'wsp_a' },
                ]
              : [],
          nextCursor: null,
        }),
      };
      const reader = createUsageLedgerReader({ dataDir, taskResults });
      const { taskIndex } = await reader.readUsageLedger();
      const report = summarizeUsageByDimensions(
        [
          event({ taskId: 't_1', inputTokens: 10, outputTokens: 1 }),
          event({ taskId: 't_2', inputTokens: 20, outputTokens: 2 }),
        ],
        taskIndex,
      );
      expect(
        report.groups
          .filter((group) => group.kind === 'character')
          .map((group) => [group.key, group.count])
      ).toEqual([
        ['ch-a', 1],
        ['ch-b', 1],
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
