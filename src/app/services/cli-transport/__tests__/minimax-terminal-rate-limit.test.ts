import { parseMinimaxLine, parseMinimaxStderrLine } from '../adapters/minimax';
import type { TransportEvent } from '../transport';

const QUOTA_MESSAGE = '已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)';

function expectSingleError(events: readonly TransportEvent[]) {
  expect(events).toHaveLength(1);
  const event = events[0];
  if (event?.type !== 'error') throw new Error('应当是唯一的 error 事件');
  return event;
}

function expectRateLimit(
  events: readonly TransportEvent[],
  message: string,
  rateLimitKind: 'quota_exhausted' | 'transient'
) {
  const event = expectSingleError(events);
  expect(event).toEqual({
    type: 'error',
    message,
    code: 'rate_limited',
    rateLimitKind,
    evidence: message,
  });
  expect(event.message).toContain(message.includes('2056') ? '2056' : message);
  expect(event.evidence).toContain(message.includes('2056') ? '2056' : message);
}

describe('MiniMax 终局失败：限流信号统一进入配额分类', () => {
  test('真机 turn.failed.error.message 的 2056 原文 ⇒ quota_exhausted，message 与 evidence 留厂商码', () => {
    const events = parseMinimaxLine(
      JSON.stringify({
        type: 'turn.failed',
        status: 'failed',
        error: { message: QUOTA_MESSAGE },
      })
    );

    expectRateLimit(events, QUOTA_MESSAGE, 'quota_exhausted');
  });

  test('失败 exec.completed.result.message 与旧 result(is_error=true) 同口径识别 2056', () => {
    const terminalEvents = [
      {
        type: 'exec.completed',
        result: { status: 'failed', message: QUOTA_MESSAGE },
      },
      { type: 'result', is_error: true, result: QUOTA_MESSAGE },
    ];

    for (const terminal of terminalEvents) {
      expectRateLimit(parseMinimaxLine(JSON.stringify(terminal)), QUOTA_MESSAGE, 'quota_exhausted');
    }
  });

  test('终局明确普通 429 或 rate_limit ⇒ transient，不得错成长窗口配额', () => {
    const terminalEvents = [
      {
        doc: { type: 'turn.failed', error: { status: 429, message: 'Too Many Requests' } },
        message: 'Too Many Requests',
      },
      {
        doc: { type: 'turn.failed', error: { message: 'API Error: Request rejected (429)' } },
        message: 'API Error: Request rejected (429)',
      },
      {
        doc: { type: 'exec.completed', result: { status: 'failed', message: 'rate_limit: slow down' } },
        message: 'rate_limit: slow down',
      },
    ];

    for (const { doc, message } of terminalEvents) {
      expectRateLimit(parseMinimaxLine(JSON.stringify(doc)), message, 'transient');
    }
  });

  test('普通失败、认证阻塞与无限流信号的泛化错误仍逐字是 cli_error', () => {
    const messages = [
      'tool execution failed',
      "Sign in to MiniMax to use Agent features. Run 'mcode login', then retry.",
      'mcode 执行失败：上游连接已关闭',
    ];

    for (const message of messages) {
      expect(
        parseMinimaxLine(JSON.stringify({ type: 'turn.failed', error: { message } }))
      ).toEqual([{ type: 'error', message, code: 'cli_error' }]);
    }
  });

  test('成功终局、正文与 session 解析不变；既有 stderr 2056 仍进配额分类', () => {
    expect(parseMinimaxLine(JSON.stringify({ type: 'turn.completed', text: '重复正文' }))).toEqual([]);
    expect(
      parseMinimaxLine(
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', content: '正文保留' } })
      )
    ).toEqual([{ type: 'message', text: '正文保留' }]);
    expect(parseMinimaxLine(JSON.stringify({ type: 'session.started', sessionId: 'sess-mc-1' }))).toEqual([
      { type: 'session', sessionId: 'sess-mc-1' },
    ]);

    const stderr = `mcode exec failed: The run failed: ${QUOTA_MESSAGE}`;
    expect(parseMinimaxStderrLine(stderr)).toEqual([
      {
        type: 'error',
        message: stderr,
        code: 'rate_limited',
        rateLimitKind: 'quota_exhausted',
        evidence: stderr,
      },
    ]);
  });
});
