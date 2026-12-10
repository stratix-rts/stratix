/**
 * 文件职责：usage 抽取 / 聚合纯模块（src/core/usage/usage-extract.ts）的单测 ——
 *   抽取（CC 形状字段 / openclaw 现场形状 / 下划线变体 / 缺失 / 非法值 ⇒ null / 缓存写入不算命中）、
 *   聚合（byModel / byDay / byPool / cachedRatio 零除边界 / 组序确定）、
 *   天键（usageDayKey 本地日界）、账行读回 coerce（坏行 / 可选字段）。
 * 输入：内存夹具（零 IO —— 被测对象是纯函数）。
 * 输出：jest 断言。
 */

import {
  USAGE_UNGROUPED_KEY,
  cachedRatioOf,
  coerceUsageEvent,
  extractUsageFromResult,
  summarizeUsage,
  usageDayKey,
  type UsageEvent,
} from '../usage-extract';

/** 现场形状一：openclaw exec 信封（2026-12-11 对已装 2026.12.1 的 dist 核过的 usage 形状）。 */
const OPENCLAW_ENVELOPE = {
  ok: 'ok',
  status: 'ok',
  final: 'done',
  payloads: [{ text: 'done' }],
  usage: {
    input: 1200,
    output: 340,
    cacheRead: 5600,
    cacheWrite: 700,
    totalTokens: 7840,
    cost: { input: 0.01, output: 0.02, cacheRead: 0.003, cacheWrite: 0.001, total: 0.034 },
  },
  model: 'minimax/MiniMax-M3.1-Flash',
  provider: 'minimax',
  sessionId: 's1',
};

describe('extractUsageFromResult（抽取）', () => {
  const ctx = { taskId: 'task_1', round: 2, at: 1_700_000_000_000 };

  test('openclaw exec 信封形状：input / output / cacheRead + 顶层 model + ctx.pool', () => {
    const event = extractUsageFromResult(OPENCLAW_ENVELOPE, {
      ...ctx,
      pool: 'mini',
    });
    expect(event).toEqual({
      taskId: 'task_1',
      round: 2,
      model: 'minimax/MiniMax-M3.1-Flash',
      pool: 'mini',
      inputTokens: 1200,
      cachedTokens: 5600,
      outputTokens: 340,
      at: 1_700_000_000_000,
    });
  });

  test('CC 形状（下划线变体）：usage.input_tokens / cache_read_input_tokens / output_tokens', () => {
    const event = extractUsageFromResult(
      {
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 50,
          output_tokens: 30,
        },
      },
      ctx
    );
    // cache_creation 是写入不算命中；input_tokens 本身不含缓存命中（两族分开记）。
    expect(event).toEqual({
      taskId: 'task_1',
      round: 2,
      inputTokens: 100,
      cachedTokens: 900,
      outputTokens: 30,
      at: 1_700_000_000_000,
    });
  });

  test('驼峰变体：usage.inputTokens / outputTokens / cacheReadInputTokens', () => {
    const event = extractUsageFromResult(
      { usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 20 } },
      ctx
    );
    expect(event?.inputTokens).toBe(10);
    expect(event?.outputTokens).toBe(5);
    expect(event?.cachedTokens).toBe(20);
  });

  test('usage 挂点缺失但计数摊在顶层（摊平形）也能抽', () => {
    const event = extractUsageFromResult({ input_tokens: 7, output_tokens: 3 }, ctx);
    expect(event).not.toBeNull();
    expect(event?.inputTokens).toBe(7);
    expect(event?.outputTokens).toBe(3);
    expect(event?.cachedTokens).toBeUndefined();
  });

  test('结果里没有 model 但 ctx.model 给了 ⇒ 用 ctx 的（配置侧兜底）；两处都没有 ⇒ 省略', () => {
    const fromResult = extractUsageFromResult(
      { usage: { input: 1, output: 1 }, model: 'envelope/model' },
      { ...ctx, model: 'config/model' }
    );
    expect(fromResult?.model).toBe('envelope/model');
    const fromCtx = extractUsageFromResult(
      { usage: { input: 1, output: 1 } },
      { ...ctx, model: 'config/model' }
    );
    expect(fromCtx?.model).toBe('config/model');
    const none = extractUsageFromResult({ usage: { input: 1, output: 1 } }, ctx);
    expect(none?.model).toBeUndefined();
  });

  test('缺失：没有 usage 也没有计数 ⇒ null（不编 0）', () => {
    expect(extractUsageFromResult({}, ctx)).toBeNull();
    expect(extractUsageFromResult({ model: 'm' }, ctx)).toBeNull();
    expect(extractUsageFromResult(null, ctx)).toBeNull();
    expect(extractUsageFromResult('text', ctx)).toBeNull();
    expect(extractUsageFromResult([1, 2], ctx)).toBeNull();
  });

  test('非法值：负数 / NaN / Infinity / 字符串数字 ⇒ 必需字段不合法整个 null', () => {
    expect(extractUsageFromResult({ usage: { input: -1, output: 1 } }, ctx)).toBeNull();
    expect(extractUsageFromResult({ usage: { input: Number.NaN, output: 1 } }, ctx)).toBeNull();
    expect(extractUsageFromResult({ usage: { input: Number.POSITIVE_INFINITY, output: 1 } }, ctx)).toBeNull();
    expect(extractUsageFromResult({ usage: { input: '5', output: 1 } }, ctx)).toBeNull();
    expect(extractUsageFromResult({ usage: { input: 5, output: 'x' } }, ctx)).toBeNull();
    // 部分合法也不行：input 有、output 缺 ⇒ null（不拿半个事件冒充一份用量）。
    expect(extractUsageFromResult({ usage: { input: 5 } }, ctx)).toBeNull();
  });

  test('cachedTokens 非法 ⇒ 只是省略该字段（可选），事件照出', () => {
    const event = extractUsageFromResult(
      { usage: { input: 5, output: 1, cacheRead: 'oops' } },
      ctx
    );
    expect(event).not.toBeNull();
    expect(event?.cachedTokens).toBeUndefined();
  });

  test('usage 是 null / 数组 ⇒ 当没给，退回顶层字段试探', () => {
    expect(extractUsageFromResult({ usage: null, input: 2, output: 3 }, ctx)?.inputTokens).toBe(2);
    expect(extractUsageFromResult({ usage: [1], input: 2, output: 3 }, ctx)?.outputTokens).toBe(3);
  });
});

describe('summarizeUsage（聚合）', () => {
  const base: Omit<UsageEvent, 'taskId' | 'round' | 'at' | 'inputTokens' | 'outputTokens'> = {};

  function event(patch: Partial<UsageEvent>): UsageEvent {
    return {
      taskId: 't',
      round: 1,
      inputTokens: 0,
      outputTokens: 0,
      at: 0,
      ...base,
      ...patch,
    };
  }

  test('总计：三计数加总 + cachedRatio = cached / (input + cached)', () => {
    const summary = summarizeUsage([
      event({ inputTokens: 100, cachedTokens: 300, outputTokens: 50 }),
      event({ inputTokens: 100, cachedTokens: 100, outputTokens: 50, model: 'm2' }),
    ]);
    expect(summary.count).toBe(2);
    expect(summary.totalInput).toBe(200);
    expect(summary.totalCached).toBe(400);
    expect(summary.totalOutput).toBe(100);
    expect(summary.cachedRatio).toBeCloseTo(400 / 600, 12);
  });

  test('零除边界：零事件 / 全零计数 ⇒ cachedRatio 0（不产 NaN）', () => {
    expect(summarizeUsage([]).cachedRatio).toBe(0);
    expect(summarizeUsage([]).count).toBe(0);
    const allZero = summarizeUsage([event({}), event({ inputTokens: 0, outputTokens: 0 })]);
    expect(allZero.cachedRatio).toBe(0);
    expect(cachedRatioOf(0, 0)).toBe(0);
    // cachedRatioOf 的定义口径直接钉住。
    expect(cachedRatioOf(100, 300)).toBeCloseTo(0.75, 12);
  });

  test('byModel：没带 model 的事件进占位键，组名升序（`(` 在字母前 ⇒ 占位键最先）', () => {
    const summary = summarizeUsage(
      [
        event({ inputTokens: 10, outputTokens: 1, model: 'zz/model' }),
        event({ inputTokens: 20, outputTokens: 2, model: 'aa/model', cachedTokens: 5 }),
        event({ inputTokens: 30, outputTokens: 3 }),
      ],
      { byModel: true }
    );
    expect(summary.groups.map((group) => [group.kind, group.key])).toEqual([
      ['model', USAGE_UNGROUPED_KEY],
      ['model', 'aa/model'],
      ['model', 'zz/model'],
    ]);
    const aaGroup = summary.groups[1];
    expect(aaGroup).toMatchObject({ count: 1, totalInput: 20, totalCached: 5, totalOutput: 2 });
    const unknownGroup = summary.groups[0];
    expect(unknownGroup).toMatchObject({ count: 1, totalInput: 30 });
  });

  test('byDay：按 usageDayKey 分（同日事件合一组）', () => {
    const summary = summarizeUsage(
      [
        // 2026-12-11 本地（时区偏移不跨日的时刻 + 跨日时刻各一）。
        event({ inputTokens: 10, outputTokens: 1, at: new Date(2026, 11, 11, 9, 0, 0).getTime() }),
        event({ inputTokens: 20, outputTokens: 2, at: new Date(2026, 11, 11, 23, 0, 0).getTime() }),
        event({ inputTokens: 40, outputTokens: 4, at: new Date(2026, 11, 12, 1, 0, 0).getTime() }),
      ],
      { byDay: true }
    );
    expect(summary.groups.map((group) => group.key)).toEqual(['2026-12-11', '2026-12-12']);
    expect(summary.groups[0]).toMatchObject({ count: 2, totalInput: 30 });
    expect(summary.groups[1]).toMatchObject({ count: 1, totalInput: 40 });
  });

  test('byPool：没带 pool 的事件进占位键', () => {
    const summary = summarizeUsage(
      [
        event({ inputTokens: 1, outputTokens: 1, pool: 'heavy' }),
        event({ inputTokens: 2, outputTokens: 2 }),
      ],
      { byPool: true }
    );
    expect(summary.groups.map((group) => group.key)).toEqual([USAGE_UNGROUPED_KEY, 'heavy']);
  });

  test('不开分组 ⇒ groups 空；多种分组并存时顺序 = model → day → pool', () => {
    expect(summarizeUsage([event({})]).groups).toEqual([]);
    const at = new Date(2026, 11, 11, 12, 0, 0).getTime();
    const summary = summarizeUsage(
      [event({ at, model: 'm', pool: 'p', inputTokens: 1, outputTokens: 1 })],
      { byModel: true, byDay: true, byPool: true }
    );
    expect(summary.groups.map((group) => group.kind)).toEqual(['model', 'day', 'pool']);
  });
});

describe('usageDayKey（天键）', () => {
  test('本地时区日界：同日两时刻同键、跨日两时刻异键、补零', () => {
    expect(usageDayKey(new Date(2026, 0, 2, 8, 0, 0).getTime())).toBe('2026-01-02');
    expect(usageDayKey(new Date(2026, 0, 2, 23, 59, 59).getTime())).toBe('2026-01-02');
    expect(usageDayKey(new Date(2026, 0, 3, 0, 0, 1).getTime())).toBe('2026-01-03');
  });
});

describe('coerceUsageEvent（账行读回）', () => {
  test('合法行原样读回（可选字段带与不带都行）', () => {
    const full = {
      taskId: 't1',
      round: 1,
      model: 'm',
      pool: 'p',
      inputTokens: 5,
      cachedTokens: 6,
      outputTokens: 7,
      at: 100,
    };
    expect(coerceUsageEvent(full)).toEqual(full);
    expect(coerceUsageEvent({ taskId: 't', round: 0, inputTokens: 1, outputTokens: 2, at: 0 })).toEqual({
      taskId: 't',
      round: 0,
      inputTokens: 1,
      outputTokens: 2,
      at: 0,
    });
  });

  test('非法行 ⇒ null（必需字段缺失 / 类型不对 / 负数）', () => {
    expect(coerceUsageEvent(null)).toBeNull();
    expect(coerceUsageEvent('x')).toBeNull();
    expect(coerceUsageEvent([])).toBeNull();
    expect(coerceUsageEvent({})).toBeNull();
    expect(coerceUsageEvent({ taskId: '', round: 0, inputTokens: 1, outputTokens: 1, at: 0 })).toBeNull();
    expect(coerceUsageEvent({ taskId: 't', round: -1, inputTokens: 1, outputTokens: 1, at: 0 })).toBeNull();
    expect(coerceUsageEvent({ taskId: 't', round: 0, inputTokens: '1', outputTokens: 1, at: 0 })).toBeNull();
    // 可选字段非法 ⇒ 丢可选字段但行照收（读口 tolerant）。
    expect(coerceUsageEvent({ taskId: 't', round: 0, inputTokens: 1, outputTokens: 2, at: 3, model: 9 })).toEqual({
      taskId: 't',
      round: 0,
      inputTokens: 1,
      outputTokens: 2,
      at: 3,
    });
  });
});
