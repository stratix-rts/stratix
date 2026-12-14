/**
 * 文件职责：usage 账目读口的 **project 维 + 逐日序列** 单测（task_1797270333466_103 R2）——
 *   ① 既有三维聚合回归（缺省 kinds 逐字不变：project 组不跟着出来）；
 *   ② project 维聚合（两跳 join：信封 instanceId → 注册表 projectId；join 不上归 '(unknown)'）；
 *   ③ 逐日序列（多桶 / 断档日空桶 / 无数据日空桶 / 零事件零桶）；
 *   ④ 桶数超限截断（保留最近的桶 + truncated 如实）。
 * 输入：内存事件 + 内存任务索引；输出：jest 断言（纯函数层，不碰真账本）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { UsageEvent } from '../../../core/usage/usage-extract';
import {
  createUsageLedgerReader,
  loadUsageInstanceProjects,
  summarizeUsageByDay,
  summarizeUsageByDimensions,
  type UsageTaskIndex,
  type UsageTaskResultsPort,
} from '../usage-reading';
import { createUsageLedger } from '../usage-ledger-node';

/** 本地日 → 时刻（12:00 —— 落账归天用本地时区）。 */
function at(day: number, hour = 12): number {
  return new Date(2026, 11, day, hour, 0, 0).getTime();
}

/** 事件夹具。 */
function event(patch: Partial<UsageEvent>): UsageEvent {
  return {
    taskId: 'task_1',
    round: 1,
    inputTokens: 100,
    outputTokens: 20,
    at: at(14),
    ...patch,
  };
}

/** 任务索引夹具（信封维度 + project 维的第二跳结果）。 */
function index(entries: ReadonlyArray<readonly [string, string | null, string | null]>): UsageTaskIndex {
  return new Map(
    entries.map(([taskId, instanceId, projectId]) => [
      taskId,
      {
        characterId: 'ch-a',
        instanceId,
        ...(projectId !== null ? { projectId } : {}),
      },
    ]),
  );
}

describe('usage 读口：project 维 + 逐日序列（task_1797270333466_103 R2）', () => {
  test('既有三维聚合回归：缺省 kinds 仍是 instance/character/task，project 组不跟着出来', () => {
    const report = summarizeUsageByDimensions(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
      ],
      index([
        ['task_1', 'wsp_a', 'spx_alpha'],
        ['task_2', 'wsp_a', 'spx_alpha'],
      ]),
    );

    expect(report.count).toBe(2);
    expect(report.totalInput).toBe(30);
    // 组维次序与集合逐字不变（既有三维；project 要显式点名才出）。
    expect(report.groups.map((group) => group.kind)).toEqual([
      'instance',
      'character',
      'task',
      'task',
    ]);
    expect(report.groups.map((group) => group.key)).toEqual(['wsp_a', 'ch-a', 'task_1', 'task_2']);
  });

  test('project 维聚合：两跳 join 上的按项目分组；join 不上归 (unknown)', () => {
    const report = summarizeUsageByDimensions(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
        // 实例在索引里但注册表查不到 projectId ⇒ 第二跳断 ⇒ (unknown)。
        event({ taskId: 'task_3', inputTokens: 40, outputTokens: 4 }),
        // 任务不在索引里 ⇒ 第一跳就断 ⇒ (unknown)。
        event({ taskId: 'task_x', inputTokens: 80, outputTokens: 8 }),
      ],
      index([
        ['task_1', 'wsp_a', 'spx_alpha'],
        ['task_2', 'wsp_b', 'spx_beta'],
        ['task_3', 'wsp_c', null],
      ]),
      { kinds: ['project'] },
    );

    expect(report.groups.map((group) => [group.key, group.count, group.totalInput])).toEqual([
      ['(unknown)', 2, 120],
      ['spx_alpha', 1, 10],
      ['spx_beta', 1, 20],
    ]);
    expect(report.totalInput).toBe(150);
  });

  test('逐日序列：多桶聚合 + 断档日空桶（不编造也不吞掉）', () => {
    const report = summarizeUsageByDay(
      [
        event({ taskId: 'task_1', inputTokens: 10, cachedTokens: 5, outputTokens: 1, at: at(12) }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2, at: at(14) }),
      ],
      index([['task_1', 'wsp_a', 'spx_alpha'], ['task_2', 'wsp_a', 'spx_alpha']]),
      { kinds: ['project'] },
    );

    // 12-12 与 12-14 之间没有账 ⇒ 12-13 是**空桶**（count 0 / 合计 0 / 组空）。
    expect(report.buckets.map((bucket) => bucket.day)).toEqual([
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
    ]);
    expect(report.truncated).toBe(false);
    expect(report.totalBuckets).toBe(3);
    const [first, gap, last] = report.buckets;
    expect(first).toMatchObject({
      day: '2026-12-12',
      count: 1,
      totalInput: 10,
      totalCached: 5,
      totalOutput: 1,
      cachedRatio: 5 / 15,
    });
    expect(first?.groups.map((group) => group.key)).toEqual(['spx_alpha']);
    expect(gap).toMatchObject({
      day: '2026-12-13',
      count: 0,
      totalInput: 0,
      totalCached: 0,
      totalOutput: 0,
      cachedRatio: 0,
    });
    expect(gap?.groups).toEqual([]);
    expect(last).toMatchObject({ day: '2026-12-14', count: 1, totalInput: 20 });
  });

  test('显式 days：点到的没数据的天也给空桶；不给 days 时零事件 ⇒ 零桶', () => {
    const events = [event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1, at: at(12) })];

    const explicit = summarizeUsageByDay(events, new Map(), {
      kinds: ['task'],
      days: ['2026-12-12', '2026-12-13', '2026-12-12'],
    });
    expect(explicit.buckets.map((bucket) => [bucket.day, bucket.count])).toEqual([
      ['2026-12-12', 1],
      ['2026-12-13', 0],
    ]);

    const empty = summarizeUsageByDay([], new Map(), { kinds: ['task'] });
    expect(empty.buckets).toEqual([]);
    expect(empty.totalBuckets).toBe(0);
    expect(empty.truncated).toBe(false);
  });

  test('桶数超限：截断并保留最近的桶，truncated 如实', () => {
    const events = [12, 13, 14, 15, 16].map((day) =>
      event({ taskId: `task_${day}`, inputTokens: 10, outputTokens: 1, at: at(day) }),
    );

    const report = summarizeUsageByDay(events, new Map(), { kinds: ['task'], maxBuckets: 2 });
    expect(report.totalBuckets).toBe(5);
    expect(report.truncated).toBe(true);
    expect(report.buckets.map((bucket) => bucket.day)).toEqual(['2026-12-15', '2026-12-16']);
  });

  test('生产读口：注册表（workspaces.json）→ 实例 → 项目 两跳接上；默认沙盒按注册表恒定事实补齐', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-project-'));
    try {
      // 实例注册表落盘形态（与 atlas-workspace-node 的 isProjectInstanceView 同口径）。
      fs.writeFileSync(
        path.join(dataDir, 'workspaces.json'),
        JSON.stringify({
          version: 1,
          instances: [
            {
              instanceId: 'wsp_a',
              projectId: 'spx_alpha',
              path: '/tmp/wsp_a',
              title: 'alpha',
              lastOpenedAt: 0,
              pinned: false,
              archived: false,
              status: 'idle',
            },
          ],
        }),
        'utf8',
      );
      const ledger = createUsageLedger({ dataDir });
      ledger.append(event({ taskId: 't_1', inputTokens: 10, outputTokens: 1 }));
      ledger.append(event({ taskId: 't_2', inputTokens: 20, outputTokens: 2 }));

      const taskResults: UsageTaskResultsPort = {
        list: async (args) => ({
          tasks:
            args.view === 'done'
              ? [
                  { taskId: 't_1', characterId: 'ch-a', instanceId: 'wsp_a' },
                  { taskId: 't_2', characterId: 'ch-a', instanceId: 'wsp_sandbox' },
                ]
              : [],
          nextCursor: null,
        }),
      };

      // 注册表读口：默认沙盒不在 workspaces.json 里，但项目 id 是注册表恒定事实（spx_sandbox）。
      const projects = loadUsageInstanceProjects(dataDir);
      expect(projects.get('wsp_a')).toBe('spx_alpha');
      expect(projects.get('wsp_sandbox')).toBe('spx_sandbox');

      const reader = createUsageLedgerReader({ dataDir, taskResults });
      const { taskIndex } = await reader.readUsageLedger();
      expect(taskIndex.get('t_1')?.projectId).toBe('spx_alpha');
      expect(taskIndex.get('t_2')?.projectId).toBe('spx_sandbox');

      const report = summarizeUsageByDimensions(
        [
          event({ taskId: 't_1', inputTokens: 10, outputTokens: 1 }),
          event({ taskId: 't_2', inputTokens: 20, outputTokens: 2 }),
        ],
        taskIndex,
        { kinds: ['project'] },
      );
      expect(report.groups.map((group) => [group.key, group.count])).toEqual([
        ['spx_alpha', 1],
        ['spx_sandbox', 1],
      ]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
