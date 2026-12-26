/**
 * 单测：**session_tail 尾部的截断口径**（@since task_1798252386551_8 · mission_1798252243929_3）。
 *
 * 钉住的口径（抄 reports/design/executor-capability-matrix.md §2.2.1）：
 *   - 尾部 N 条（N = 20 缺省；env `SX_SESSION_TAIL_N` 可调；超出丢**头部**、保尾部）；
 *   - 每条取 type/role + 正文**前 200 码点**，超出打 `…`；
 *   - 总长上限 8000 码点，超出**从头部丢条、保尾部**（不切半条）；
 *   - 截断标记：任一环节截过就为真。
 * 外加读面口径：坏形状的载荷一律当「没有尾部」（不编造）。
 */

import {
  buildSessionTailText,
  parseSessionTailPayload,
  pickLatestSessionTail,
  resolveSessionTailLimit,
} from '../session-tail';
import {
  DEFAULT_SESSION_TAIL_N,
  MAX_SESSION_TAIL_ITEM_LEN,
  MAX_SESSION_TAIL_LEN,
} from '../types';

describe('session_tail：尾部条数上限（env SX_SESSION_TAIL_N）', () => {
  test('缺省 20 条', () => {
    expect(resolveSessionTailLimit({})).toBe(DEFAULT_SESSION_TAIL_N);
    expect(DEFAULT_SESSION_TAIL_N).toBe(20);
  });

  test('env 可调（合法值照用）', () => {
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: '5' })).toBe(5);
  });

  test('非法值回落缺省（env 是外部输入，配错不该让读口崩掉）', () => {
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: '' })).toBe(DEFAULT_SESSION_TAIL_N);
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: 'abc' })).toBe(DEFAULT_SESSION_TAIL_N);
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: '0' })).toBe(DEFAULT_SESSION_TAIL_N);
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: '-3' })).toBe(DEFAULT_SESSION_TAIL_N);
    expect(resolveSessionTailLimit({ SX_SESSION_TAIL_N: '9999' })).toBe(DEFAULT_SESSION_TAIL_N);
  });
});

describe('session_tail：单条截断（正文前 200 码点 + `…`）', () => {
  test('正文不超上限时不截、不打省略号', () => {
    const result = buildSessionTailText([{ type: 'assistant', text: '短句' }]);
    expect(result.text).toBe('assistant: 短句');
    expect(result.count).toBe(1);
    expect(result.truncated).toBe(false);
  });

  test('正文超上限：取前 200 码点并打 `…`，标 truncated', () => {
    const body = 'x'.repeat(MAX_SESSION_TAIL_ITEM_LEN + 50);
    const result = buildSessionTailText([{ type: 'assistant', text: body }]);
    expect(result.truncated).toBe(true);
    // 「assistant: 」前缀 + 200 个 x + 省略号。
    expect(result.text).toBe(`assistant: ${'x'.repeat(MAX_SESSION_TAIL_ITEM_LEN)}…`);
    expect(result.text.length).toBeLessThan(body.length);
  });

  test('按码点截（不是 UTF-16 单元）—— emoji 不被切成半个', () => {
    const body = '🙂'.repeat(MAX_SESSION_TAIL_ITEM_LEN + 10);
    const result = buildSessionTailText([{ type: 'assistant', text: body }]);
    expect(result.truncated).toBe(true);
    // 截出来的正文里没有「半个 emoji」（代理对被切开会长成孤立代理项）。
    const bodyPart = result.text.slice('assistant: '.length, -1);
    expect(Array.from(bodyPart).length).toBe(MAX_SESSION_TAIL_ITEM_LEN);
    expect(bodyPart.includes('�')).toBe(false);
  });

  test('type 为空时不加前缀（不出现「: 」这种空头）', () => {
    const result = buildSessionTailText([{ type: '  ', text: '正文' }]);
    expect(result.text).toBe('正文');
  });
});

describe('session_tail：条数上限（丢头部、保尾部）', () => {
  test('超出条数上限时丢**头部**、保尾部，并标 truncated', () => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      type: 'assistant',
      text: `第${index}条`,
    }));
    const result = buildSessionTailText(items, { limit: 20 });
    expect(result.count).toBe(20);
    expect(result.truncated).toBe(true);
    // 头被丢掉（没有「第0条」），尾还在（最后一条在）。
    expect(result.text).not.toContain('第0条');
    expect(result.text).toContain('第24条');
    expect(result.text.split('\n')).toHaveLength(20);
  });
});

describe('session_tail：总长上限（8000 码点，从头部丢条、保尾部）', () => {
  test('总长超限时丢头部条目，尾部完整保留', () => {
    // 单条正文已按 200 码点夹过 ⇒ 每行 ≈ 11 + 200 + 1 = 212 码点；
    //   100 条 ≈ 21 200 码点 > 8000 ⇒ 必须丢条（条数上限调到 100 才触发得到总长上限）。
    const items = Array.from({ length: 100 }, (_, index) => ({
      type: 'assistant',
      text: `${String(index).padStart(3, '0')}${'y'.repeat(300)}`,
    }));
    const result = buildSessionTailText(items, { limit: 100 });
    expect(result.truncated).toBe(true);
    expect(result.count).toBeLessThan(100);
    expect(Array.from(result.text).length).toBeLessThanOrEqual(MAX_SESSION_TAIL_LEN);
    // 丢的是**头部**：最后一条（最新的那条）必须在。
    expect(result.text).toContain('099');
    expect(result.text).not.toContain('000');
  });

  test('缺省 20 条时总长不会超限（单条 ≤ 200 码点 ⇒ 20 行 ≈ 4 200 码点 < 8000）', () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      type: 'assistant',
      text: `${String(index).padStart(3, '0')}${'y'.repeat(300)}`,
    }));
    const result = buildSessionTailText(items);
    expect(result.count).toBe(20);
    expect(Array.from(result.text).length).toBeLessThanOrEqual(MAX_SESSION_TAIL_LEN);
  });

  test('不超总长上限时一条不丢', () => {
    const items = Array.from({ length: 3 }, (_, index) => ({
      type: 'assistant',
      text: `第${index}条`,
    }));
    const result = buildSessionTailText(items);
    expect(result.count).toBe(3);
    expect(result.truncated).toBe(false);
  });

  test('空输入 ⇒ 空尾部（不是报错）', () => {
    const result = buildSessionTailText([]);
    expect(result).toEqual({ text: '', count: 0, truncated: false });
  });
});

describe('session_tail：读面解析（坏形状当「没有尾部」）', () => {
  const good = {
    executor: 'claude-code',
    executorSessionRef: 'sess-123',
    tail: 'assistant: 在做 X',
    tailCount: 1,
    sourceTime: 1_700_000_000_000,
    truncated: false,
  };

  test('形状正确 ⇒ 原样解析', () => {
    expect(parseSessionTailPayload(good)).toEqual(good);
  });

  test('缺字段 / 坏类型 ⇒ null（不编造尾部）', () => {
    expect(parseSessionTailPayload(null)).toBeNull();
    expect(parseSessionTailPayload('x')).toBeNull();
    expect(parseSessionTailPayload({ ...good, executor: '' })).toBeNull();
    expect(parseSessionTailPayload({ ...good, tail: 42 })).toBeNull();
    expect(parseSessionTailPayload({ ...good, tailCount: '3' })).toBeNull();
    expect(parseSessionTailPayload({ ...good, sourceTime: Number.NaN })).toBeNull();
  });

  test('挑最新的一条 session_tail（没有 ⇒ null）', () => {
    const events = [
      {
        sessionId: 's1',
        seq: 1,
        type: 'session_tail',
        payload: { ...good, tail: '旧' },
        createdAt: 1,
      },
      {
        sessionId: 's1',
        seq: 2,
        type: 'output_tail',
        payload: { text: 'stdout 尾部' },
        createdAt: 2,
      },
      {
        sessionId: 's1',
        seq: 3,
        type: 'session_tail',
        payload: { ...good, tail: '新' },
        createdAt: 3,
      },
    ];
    const latest = pickLatestSessionTail(events);
    expect(latest?.payload.tail).toBe('新');
    expect(latest?.event.seq).toBe(3);
    expect(pickLatestSessionTail([])).toBeNull();
    expect(
      pickLatestSessionTail([
        { sessionId: 's1', seq: 1, type: 'step', payload: {}, createdAt: 1 },
      ])
    ).toBeNull();
  });
});
