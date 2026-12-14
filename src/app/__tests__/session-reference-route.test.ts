/**
 * 钉住测试：@会话引用的「近期内容」**必须经 core 压缩读取路由取数**
 *   （task_1797245012670_8 —— session-reference.ts 接线 core/session/compress.ts 的
 *   readRoutedSessionEvents，core 本体不改，只消费）。
 *
 * 两条钉子：
 *   1. **接线钉子**：resolve 一次引用 → readRoutedSessionEvents 必须被调用
 *      （带封顶读口 + 会话 id + 页大小），且服务**消费的是路由产物**
 *      （替换一次路由实现 → 注入块跟着变、底层读口一次都不被碰）；
 *   2. **行为钉子（真实现，零 mock）**：有折叠摘要的会话 → 注入块含「摘要：…」
 *      与近期原文，**不含**被折叠区间盖住的原文 —— 这是 core 路由的可见集口径，
 *      服务旧的自建口径（读到的全给时间线）会把被折叠原文漏出来。
 * 另钉读上限：服务侧封顶 SESSION_REFERENCE_MAX_PAGES 页（读也有上限）。
 */

import * as sessionCompress from '../../core/session/compress';
import type { SessionEventView, SessionRecord } from '../../core/session/types';
import {
  createSessionReferenceService,
  SESSION_REFERENCE_MAX_PAGES,
  SESSION_REFERENCE_PAGE_SIZE,
} from '../services/session-reference';

// ============================================================================
// 夹具
// ============================================================================

function makeSession(id: string, title: string): SessionRecord {
  return {
    id,
    kind: 'peer_chat',
    title,
    participants: ['ch-a', 'ch-b'],
    status: 'closed',
    createdAt: 1_700_000_000_000,
    lastEventAt: 1_700_000_600_000,
    closedAt: 1_700_000_600_000,
    eventCount: 2,
  };
}

function makeEvent(seq: number, type: string, payload: unknown): SessionEventView {
  return { sessionId: 'sess-1', seq, type, payload, createdAt: 1_700_000_000_000 + seq * 60_000 };
}

/** 读口桩：按 seq 正序存一串事件，按 DAO 口径切片（beforeSeq 游标 + limit 封顶）。 */
function makeReadPort(events: readonly SessionEventView[]): {
  readSessionEvents: (sessionId: string, options: { beforeSeq?: number; limit: number }) => readonly SessionEventView[];
  calls: Array<{ beforeSeq?: number; limit: number }>;
} {
  const calls: Array<{ beforeSeq?: number; limit: number }> = [];
  return {
    calls,
    readSessionEvents: (_sessionId, options) => {
      calls.push({ ...(options.beforeSeq === undefined ? {} : { beforeSeq: options.beforeSeq }), limit: options.limit });
      const limit = Math.min(Math.max(options.limit, 1), 200);
      const before = options.beforeSeq ?? Number.POSITIVE_INFINITY;
      return events.filter((event) => event.seq < before).slice(-limit);
    },
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

// ============================================================================
// 接线钉子：确实经 core 压缩读取路由取数
// ============================================================================

describe('session-reference 接 core 压缩读取路由（接线钉子）', () => {
  test('解析引用 → readRoutedSessionEvents 被调用（封顶读口 + 会话 id + 页大小）', () => {
    const spy = jest.spyOn(sessionCompress, 'readRoutedSessionEvents');
    const session = makeSession('sess-1', '先侦察还是先扩张');
    const port = makeReadPort([makeEvent(1, 'message', { author: '阿尔法', text: '在。' })]);
    const service = createSessionReferenceService({
      readSession: (id) => (id === 'sess-1' ? session : null),
      readSessionEvents: port.readSessionEvents,
    });
    const result = service.resolve('@session_sess-1');
    expect(result.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0].readSessionEvents).toEqual(expect.any(Function));
    expect(spy.mock.calls[0]![1]).toBe('sess-1');
    expect(spy.mock.calls[0]![2]).toMatchObject({ limit: SESSION_REFERENCE_PAGE_SIZE });
  });

  test('服务消费的是路由产物（替换一次路由实现 → 注入块跟着变、底层读口零调用）', () => {
    const fakeSummary: SessionEventView = makeEvent(1, 'compressed', {
      fromSeq: 1,
      toSeq: 9,
      rounds: 3,
      participants: ['阿尔法'],
      firstSummary: '路由伪造的开头',
      lastSummary: '路由伪造的结尾',
      keyEvents: [],
      foldedCount: 9,
    });
    const spy = jest.spyOn(sessionCompress, 'readRoutedSessionEvents').mockImplementationOnce(
      () => ({
        items: [fakeSummary],
        total: 1,
        hasMore: false,
        compressed: true,
        ranges: [{ fromSeq: 1, toSeq: 9 }],
      })
    );
    const port = makeReadPort([makeEvent(1, 'message', { author: '阿尔法', text: '真实原文。' })]);
    const service = createSessionReferenceService({
      readSession: (id) => (id === 'sess-1' ? makeSession(id, '带压缩的会话') : null),
      readSessionEvents: port.readSessionEvents,
    });
    const result = service.resolve('@session_sess-1');
    expect(result.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    // 底层读口一次都没被碰：素材只能来自路由产物。
    expect(port.calls).toHaveLength(0);
    // 注入块里是路由给的那条摘要，不是底层读口的原文。
    expect(result.block).toContain('摘要：');
    expect(result.block).toContain('共 3 轮');
    expect(result.block).toContain('路由伪造的开头');
    expect(result.block).toContain('路由伪造的结尾');
    expect(result.block).not.toContain('真实原文。');
  });
});

// ============================================================================
// 行为钉子：core 路由的可见集口径（真实现，零 mock）
// ============================================================================

describe('session-reference 走压缩路由的可见集（行为钉子）', () => {
  test('被折叠区间盖住的原文不进注入块，摘要与近期原文进', () => {
    const events: SessionEventView[] = [makeEvent(1, 'created', { title: '带压缩的会话' })];
    for (let seq = 2; seq <= 10; seq += 1) {
      events.push(makeEvent(seq, 'message', { author: '阿尔法', text: `被折叠第${seq}句` }));
    }
    events.push(
      makeEvent(11, 'compressed', {
        fromSeq: 1,
        toSeq: 10,
        rounds: 2,
        participants: ['阿尔法'],
        firstSummary: '起头：先侦察',
        lastSummary: '止：决定扩张',
        keyEvents: ['完成：定下方向'],
        foldedCount: 10,
      })
    );
    for (let seq = 12; seq <= 25; seq += 1) {
      events.push(makeEvent(seq, 'message', { author: '贝塔', text: `近期第${seq}句` }));
    }
    const port = makeReadPort(events);
    const service = createSessionReferenceService({
      readSession: (id) => (id === 'sess-1' ? makeSession(id, '带压缩的会话') : null),
      readSessionEvents: port.readSessionEvents,
    });
    const result = service.resolve('@session_sess-1');
    expect(result.ok).toBe(true);
    // 摘要在（core 路由只露最后一条累积摘要）。
    expect(result.block).toContain('摘要：');
    expect(result.block).toContain('止：决定扩张');
    // 近期原文在。
    expect(result.block).toContain('近期第25句');
    // 被折叠区间 [1..10] 盖住的原文**不漏**（服务旧的自建口径会把它们当"近期原文"漏出来）。
    expect(result.block).not.toContain('被折叠第6句');
    expect(result.block).not.toContain('被折叠第');
  });

  test('读上限钉住：服务侧封顶 SESSION_REFERENCE_MAX_PAGES 页（超出部分不读）', () => {
    const events: SessionEventView[] = [];
    for (let seq = 1; seq <= 1000; seq += 1) {
      events.push(makeEvent(seq, 'message', { author: '阿尔法', text: `第${seq}句` }));
    }
    const port = makeReadPort(events);
    const service = createSessionReferenceService({
      readSession: (id) => (id === 'sess-1' ? makeSession(id, '长会话') : null),
      readSessionEvents: port.readSessionEvents,
    });
    const result = service.resolve('@session_sess-1');
    expect(result.ok).toBe(true);
    // 底层读口恰好在封顶处停住（第 4 次起服务给空页，路由自然停）。
    expect(port.calls).toHaveLength(SESSION_REFERENCE_MAX_PAGES);
    expect(result.block).toContain('第1000句');
  });
});
