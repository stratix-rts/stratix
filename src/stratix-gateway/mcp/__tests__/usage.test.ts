/**
 * 文件职责：`stratix_usage_list`（SAC L2 · v1.60）的直调单测 —— 不经 schema 门、不建真服务，
 *   host 用桩端口（readUsageLedger / taskResults），账目事件用内存夹具。
 * 输入：内存事件 + 桩索引；输出：jest 断言（聚合口径 / 过滤 / 截断 / 错误映射）。
 * 输入回执形状按信封 `structuredContent` 读（与 governance.test.ts 的 call 同款，本地内联一份）。
 */

import type { UsageEvent } from '../../../core/usage/usage-extract';
import { usageListTool } from '../tools/usage';
import type { McpHost } from '../types';
import type { UsageLedgerPortEvents } from '../../../app/services/usage-reading';

/** 基准时刻（本地 2026-12-14 12:00 —— day 过滤用例按本地日键取同一天）。 */
const AT = new Date(2026, 11, 14, 12, 0, 0).getTime();

/** 事件夹具（at 缺省基准时刻；tokens 可覆盖）。 */
function event(patch: Partial<UsageEvent>): UsageEvent {
  return {
    taskId: 'task_1',
    round: 1,
    inputTokens: 100,
    outputTokens: 20,
    at: AT,
    ...patch,
  };
}

/** 桩读口：固定事件与索引。 */
function readerHost(
  events: readonly UsageEvent[],
  taskIndex: UsageLedgerPortEvents['taskIndex'] = new Map(),
): { host: McpHost } {
  return {
    host: {
      getWorldState: () => {
        throw new Error('夹具不允许走到世界态');
      },
      dispatchCommand: () => {
        throw new Error('夹具不允许走到命令总线');
      },
      readUsageLedger: async () => ({ events, taskIndex }),
    } as McpHost,
  };
}

/** 直调 handler 并取成功信封的 data（ok 断言内联）。 */
async function call(args: Record<string, unknown>, host: McpHost): Promise<Record<string, unknown>> {
  const result = await usageListTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('stratix_usage_list：token 用量台账聚合（SAC L2 · v1.60）', () => {
  test('总计 + 默认 instance 维分组：组键码位序、token 合计、缓存命中率（cachedRatioOf 口径）', async () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ['task_3', { characterId: 'ch-b', instanceId: null }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 100, cachedTokens: 50, outputTokens: 20 }),
        event({ taskId: 'task_2', inputTokens: 300, cachedTokens: 0, outputTokens: 60 }),
        event({ taskId: 'task_3', inputTokens: 40, outputTokens: 10 }),
      ],
      index,
    );

    const data = await call({}, host);
    expect(data.total).toEqual({
      count: 3,
      total_input: 440,
      total_cached: 50,
      total_output: 90,
      cached_ratio: 50 / 490,
    });
    const groups = data.groups as {
      returned: number;
      total: number;
      truncated: boolean;
      items: Array<Record<string, unknown>>;
    };
    // 缺维（task_3 无 instance）如实归 '(unknown)'；组键码位序：'(unknown)' < 'wsp_a'。
    expect(groups.items.map((item) => [item.kind, item.key])).toEqual([
      ['instance', '(unknown)'],
      ['instance', 'wsp_a'],
    ]);
    expect(groups.items[1]).toEqual({
      kind: 'instance',
      key: 'wsp_a',
      count: 2,
      total_input: 400,
      total_cached: 50,
      total_output: 80,
      cached_ratio: 50 / 450,
    });
    expect(groups).toMatchObject({ returned: 2, total: 2, truncated: false });
  });

  test('group_by=character / task 维与 limit 截断（码位序截断，truncated 如实）', async () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-b', instanceId: 'wsp_a' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a' }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
      ],
      index,
    );

    const byCharacter = await call({ group_by: 'character' }, host);
    expect((byCharacter.groups as { items: unknown[] }).items).toEqual([
      {
        kind: 'character',
        key: 'ch-a',
        count: 1,
        total_input: 20,
        total_cached: 0,
        total_output: 2,
        cached_ratio: 0,
      },
      {
        kind: 'character',
        key: 'ch-b',
        count: 1,
        total_input: 10,
        total_cached: 0,
        total_output: 1,
        cached_ratio: 0,
      },
    ]);

    const byTask = await call({ group_by: 'task', limit: 1 }, host);
    const groups = byTask.groups as { returned: number; total: number; truncated: boolean; items: Array<{ key: string }> };
    expect(groups.total).toBe(2);
    expect(groups.returned).toBe(1);
    expect(groups.truncated).toBe(true);
    // 码位序截断：task_1 在前。
    expect(groups.items[0].key).toBe('task_1');
  });

  test('day / instance_id 过滤：day 按事件本地日键，instance 缺省归 wsp_sandbox 口径（COALESCE 双边归一）', async () => {
    const otherDay = new Date(2026, 11, 13, 8, 0, 0).getTime();
    const index = new Map([
      ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ['task_2', { characterId: 'ch-a', instanceId: null }],
      ['task_3', { characterId: 'ch-a', instanceId: 'wsp_b' }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 10 }),
        event({ taskId: 'task_2', inputTokens: 20 }),
        event({ taskId: 'task_3', inputTokens: 40, at: otherDay }),
      ],
      index,
    );

    const dayFiltered = await call({ day: '2026-12-14' }, host);
    expect((dayFiltered.total as { count: number }).count).toBe(2);
    expect(dayFiltered.day).toBe('2026-12-14');

    const instanceFiltered = await call({ instance_id: 'wsp_a' }, host);
    // task_2 无归属 ⇒ 归 wsp_sandbox；instance_id=wsp_a 时被滤掉（wsp_b 那条已被 day 过滤掉）。
    expect((instanceFiltered.total as { count: number }).count).toBe(1);

    const sandbox = await call({ instance_id: 'wsp_sandbox' }, host);
    expect((sandbox.total as { count: number }).count).toBe(1);
    // COALESCE 口径由计数证明（null 归属 ≡ wsp_sandbox，两条查询各剩同一条）；
    // 组键仍报账本原始维度：缺维如实 '(unknown)'，不因过滤改写归属。
    expect((sandbox.groups as { items: Array<{ key: string }> }).items[0].key).toBe('(unknown)');
  });

  test('参数门：day 非日期键 / limit 越界 / group_by 词表外 → invalid_arguments', async () => {
    const { host } = readerHost([], new Map());
    for (const args of [
      { day: '2026/12/14' },
      { limit: 0 },
      { limit: 101 },
      { group_by: 'model' },
    ]) {
      await expect(usageListTool.handler(args, host)).rejects.toMatchObject({ code: 'invalid_arguments' });
    }
    // 合法边界不抛：limit=1 / limit=100 / group_by=task。
    await call({ limit: 1 }, host);
    await call({ limit: 100 }, host);
    await call({ group_by: 'task' }, host);
  });

  test('端口未接 → internal_error；读口抛错 → internal_error（不回空报告）', async () => {
    const bare: McpHost = {
      getWorldState: () => {
        throw new Error('夹具不允许走到世界态');
      },
      dispatchCommand: () => {
        throw new Error('夹具不允许走到命令总线');
      },
    };
    await expect(usageListTool.handler({}, bare)).rejects.toMatchObject({
      code: 'internal_error',
    });

    const failing: McpHost = {
      ...bare,
      readUsageLedger: async () => {
        throw new Error('账本炸了');
      },
    };
    await expect(usageListTool.handler({}, failing)).rejects.toMatchObject({
      code: 'internal_error',
      message: expect.stringContaining('账本炸了'),
    });
  });

  test('零事件：total 全 0、cached_ratio=0（不产 NaN）、groups 空 + 放宽过滤的查法引导', async () => {
    const { host } = readerHost([], new Map());
    const data = await call({}, host);
    expect(data.total).toEqual({ count: 0, total_input: 0, total_cached: 0, total_output: 0, cached_ratio: 0 });
    expect((data.groups as { items: unknown[] }).items).toEqual([]);
    expect((data.next as { tool: string }).tool).toBe('stratix_usage_list');
  });
});

describe('stratix_usage_list：project 维 + 逐日序列（task_1797270333466_103 R2）', () => {
  test('group_by=project：按逻辑项目分组；join 不上的维度如实归 (unknown)', async () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a', projectId: 'spx_alpha' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_b', projectId: 'spx_beta' }],
      // 实例在索引里但注册表查不到 projectId ⇒ 第二跳断 ⇒ (unknown)。
      ['task_3', { characterId: 'ch-a', instanceId: 'wsp_c' }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
        event({ taskId: 'task_3', inputTokens: 40, outputTokens: 4 }),
        // 任务不在索引里 ⇒ 第一跳断 ⇒ (unknown)。
        event({ taskId: 'task_x', inputTokens: 80, outputTokens: 8 }),
      ],
      index,
    );

    const data = await call({ group_by: 'project' }, host);
    const groups = data.groups as { items: Array<Record<string, unknown>> };
    expect(groups.items.map((item) => [item.key, item.count, item.total_input])).toEqual([
      ['(unknown)', 2, 120],
      ['spx_alpha', 1, 10],
      ['spx_beta', 1, 20],
    ]);
  });

  test('series=true：多桶逐日序列（每桶 total + 按 group_by 维拆分）+ 断档日空桶', async () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a', projectId: 'spx_alpha' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a', projectId: 'spx_alpha' }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 10, cachedTokens: 5, outputTokens: 1 }),
        // 隔一天的一条（12-16）—— 中间的 12-15 是断档日。
        event({
          taskId: 'task_2',
          inputTokens: 20,
          outputTokens: 2,
          at: new Date(2026, 11, 16, 12, 0, 0).getTime(),
        }),
      ],
      index,
    );

    const data = await call({ series: true, group_by: 'project' }, host);
    const series = data.series as {
      returned: number;
      total: number;
      truncated: boolean;
      items: Array<Record<string, unknown>>;
    };
    expect(series.total).toBe(3);
    expect(series.returned).toBe(3);
    expect(series.truncated).toBe(false);
    expect(series.items.map((item) => item.day)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(series.items[0]).toMatchObject({
      day: '2026-12-14',
      count: 1,
      total_input: 10,
      total_cached: 5,
      total_output: 1,
      cached_ratio: 5 / 15,
    });
    expect(
      (series.items[0]?.groups as { items: Array<{ key: string }> }).items.map((item) => item.key),
    ).toEqual(['spx_alpha']);
    // 断档日 = 空桶（count 0 / 合计 0 / 组空）—— 不编造。
    expect(series.items[1]).toMatchObject({
      day: '2026-12-15',
      count: 0,
      total_input: 0,
      total_cached: 0,
      total_output: 0,
      cached_ratio: 0,
    });
    expect((series.items[1]?.groups as { items: unknown[] }).items).toEqual([]);
    // 序列是加法：总聚合仍在（既有语义不变）。
    expect(data.total).toMatchObject({ count: 2, total_input: 30 });
  });

  test('days：显式点桶（没数据的天也给空桶）；limit 同时约束桶数并带 truncated', async () => {
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', inputTokens: 10, outputTokens: 1 }),
        event({
          taskId: 'task_2',
          inputTokens: 20,
          outputTokens: 2,
          at: new Date(2026, 11, 16, 12, 0, 0).getTime(),
        }),
      ],
      new Map(),
    );

    const explicit = await call(
      { series: true, days: ['2026-12-14', '2026-12-15', '2026-12-16'] },
      host,
    );
    const series = explicit.series as {
      items: Array<Record<string, unknown>>;
      returned: number;
      total: number;
      truncated: boolean;
    };
    expect(series.items.map((item) => [item.day, item.count])).toEqual([
      ['2026-12-14', 1],
      ['2026-12-15', 0],
      ['2026-12-16', 1],
    ]);
    expect(series.total).toBe(3);
    expect(series.returned).toBe(3);

    // limit=1 ⇒ 桶数也受约束（超限保留最近的桶 + truncated 如实）。
    const capped = await call({ series: true, limit: 1 }, host);
    const cappedSeries = capped.series as {
      items: Array<Record<string, unknown>>;
      returned: number;
      total: number;
      truncated: boolean;
    };
    expect(cappedSeries.total).toBe(3);
    expect(cappedSeries.returned).toBe(1);
    expect(cappedSeries.truncated).toBe(true);
    expect(cappedSeries.items[0]?.day).toBe('2026-12-16');
  });

  test('参数门：days 不是日期键 → invalid_arguments（不悄悄忽略）；days 自带序列语义（不必配 series）', async () => {
    const { host } = readerHost([], new Map());
    await expect(
      usageListTool.handler({ series: true, days: ['2026/12/14'] }, host),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    // day/series 形状归一：给了桶清单就等于要逐日序列 —— 不再要求「必须配 series=true」。
    const implied = await call({ days: ['2026-12-14'] }, host);
    expect(implied).toHaveProperty('series');
    // 合法组合照旧不抛。
    await call({ series: true, days: ['2026-12-14'] }, host);
  });
});

describe('stratix_usage_list：pool 维（task_1797381363436_13 · 池归属与容量约束）', () => {
  test('group_by=pool：按 worker 池分组（键 = 事件上的池名）；没带池的旧事件如实归 (unknown)', async () => {
    const index = new Map([
      ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ['task_3', { characterId: 'ch-b', instanceId: null }],
    ]);
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', pool: 'mini', inputTokens: 100, cachedTokens: 50, outputTokens: 20 }),
        event({ taskId: 'task_2', pool: 'mini', inputTokens: 300, cachedTokens: 0, outputTokens: 60 }),
        event({ taskId: 'task_3', inputTokens: 40, outputTokens: 10 }),
      ],
      index,
    );

    const data = await call({ group_by: 'pool' }, host);
    const groups = data.groups as {
      returned: number;
      total: number;
      truncated: boolean;
      items: Array<Record<string, unknown>>;
    };
    // 组键码位序：'(unknown)' < 'mini'；没带池的旧事件归 '(unknown)'（不按角色 / 实例反推池）。
    expect(groups.items.map((item) => [item.kind, item.key])).toEqual([
      ['pool', '(unknown)'],
      ['pool', 'mini'],
    ]);
    expect(groups.items[1]).toEqual({
      kind: 'pool',
      key: 'mini',
      count: 2,
      total_input: 400,
      total_cached: 50,
      total_output: 80,
      cached_ratio: 50 / 450,
    });
    expect(groups).toMatchObject({ returned: 2, total: 2, truncated: false });
    // 总计与分组维无关（逐字不变）。
    expect(data.total).toMatchObject({ count: 3, total_input: 440, total_output: 90 });
  });

  test('pool 组只在显式点名时出现：缺省 group_by=instance 的回执形状逐字不变', async () => {
    const { host } = readerHost(
      [
        event({ taskId: 'task_1', pool: 'mini', inputTokens: 10, outputTokens: 1 }),
        event({ taskId: 'task_2', inputTokens: 20, outputTokens: 2 }),
      ],
      new Map([
        ['task_1', { characterId: 'ch-a', instanceId: 'wsp_a' }],
        ['task_2', { characterId: 'ch-a', instanceId: 'wsp_a' }],
      ]),
    );

    const byDefault = await call({}, host);
    expect(byDefault.group_by).toBe('instance');
    expect((byDefault.groups as { items: Array<Record<string, unknown>> }).items.map((item) => item.kind)).toEqual([
      'instance',
    ]);
    expect(JSON.stringify(byDefault)).not.toContain('"pool"');
    // 逐日序列同样只在点名的那一维上拆组。
    const byPoolSeries = await call({ group_by: 'pool', series: true, days: ['2026-12-14'] }, host);
    const series = byPoolSeries.series as {
      items: Array<{ groups: { items: Array<{ kind: string; key: string }> } }>;
    };
    expect(series.items[0]!.groups.items.map((item) => [item.kind, item.key])).toEqual([
      ['pool', '(unknown)'],
      ['pool', 'mini'],
    ]);
  });

  test('group_by 词表外（含拼错的 pool 变体）→ invalid_arguments', async () => {
    const { host } = readerHost([], new Map());
    await expect(usageListTool.handler({ group_by: 'pools' }, host)).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
    await expect(usageListTool.handler({ group_by: 'worker_pool' }, host)).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
  });
});
