/**
 * 单测：限流**上游证据**的凭据脱敏 —— token 类键名收编（task_275）。
 *
 * 为什么要做：`buildRateLimitEvidence` 留的是上游限流错误的**原文摘录**，
 *   它会进任务失败原因（`stratix_task_status.output`）、session.log、结果信封与任务看板。
 *   task_268 的键名词表只认 `access_token` / `refresh_token` / `api_key` / `secret` …，
 *   `api_token` / `auth_token` / `x-api-token` / `x-api-key` / `sessionKey` / 裸 `token`
 *   **全漏** —— 中转层一旦把令牌回显进错误体，它就随失败原因落进日志与看板（凭据进明文）。
 *
 * 覆盖四块：
 *   1. **键名命中** —— token 类键名（各种拼法）逐个被抹成 `[redacted]`（一层 + 嵌套两层）；
 *   2. **键名不命中** —— **用量计数**类字段（`max_tokens` / `input_tokens` / `token_count` /
 *      `key_id` …）必须原样留着：它们是排查限流的必需品，抹了证据就没用了；
 *   3. **既有口径不回退** —— `api_key` / `secret` / `authorization` / `cookie` 仍被抹；
 *      文本两路（`sk-…` / `Bearer …`）仍被抹；500 字符封顶仍在；循环引用仍返回空串且不抛；
 *   4. **端到端** —— 经 adapter 的真机形状：claude 的 `system/api_error` 带 `x_api_key` 时
 *      证据里没有那个值；minimax 的 stderr 配额行不受影响（厂商码 2056 仍留着）。
 *
 * ⚠️ 证据边界：本轮**没有**真实上游载荷样本 —— 键名集合来自公开的常见拼法与事故文案，
 *   本单只保证「规则不变式」（命中集必抹 / 非凭据集必留），不宣称覆盖了上游全部拼法。
 */

import { createClaudeAdapter } from '../services/cli-transport';
import { createMinimaxAdapter } from '../services/cli-transport/adapters/minimax';
import {
  RATE_LIMIT_EVIDENCE_MAX_CHARS,
  buildRateLimitEvidence,
  type TransportEvent,
} from '../services/cli-transport/transport';

// ============================================================================
// 夹具
// ============================================================================

/** 必被抹掉的键名（token 类凭据的各种拼法）—— @since task_275。 */
const MUST_REDACT_KEYS: readonly string[] = [
  'token',
  'api_token',
  'auth_token',
  'x-api-token',
  'X-Api-Key',
  'api-key',
  'sessionKey',
  'session_key',
  'PRIVATE-KEY',
  'refresh_token',
  'apiKey',
  'key',
];

/** 必**不**被抹的键名（非凭据 —— 证据要留着，抹了就没法排查限流）。 */
const MUST_KEEP_KEYS: readonly string[] = [
  'status',
  'code',
  'type',
  'message',
  'resetAt',
  'retryAfter',
  'retry_after',
  'formatted',
  'tokens',
  'max_tokens',
  'input_tokens',
  'output_tokens',
  'token_count',
  'key_id',
];

/** 假凭据值：出现即说明脱敏漏了。 */
const SECRET = 'SUPER-SECRET-VALUE';

/** 假证据值：不该被抹掉的字段值。 */
const KEEP = 'KEEP-ME';

/** mcode（MiniMax 官方 CLI）真实配额耗尽 stderr 行（一字不改，来自 task_260 事故原文）。 */
const MCODE_QUOTA_STDERR =
  'mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.';

/** 把证据字符串当 JSON 解析（证据就是上游载荷的 JSON 摘录）。 */
function parseEvidence(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

// ============================================================================
// 1. 键名命中：token 类键名收编
// ============================================================================

describe('限流证据脱敏：token 类键名收编（task_275）', () => {
  test.each(MUST_REDACT_KEYS)('一层对象：键名 %s 的值被抹成 [redacted]', (key) => {
    const evidence = buildRateLimitEvidence({ [key]: SECRET });
    expect(parseEvidence(evidence)[key]).toBe('[redacted]');
    expect(evidence).not.toContain(SECRET);
  });

  test.each(MUST_REDACT_KEYS)('嵌套两层：键名 %s 的值仍被抹成 [redacted]', (key) => {
    const evidence = buildRateLimitEvidence({ error: { headers: { [key]: SECRET } } });
    const headers = (parseEvidence(evidence).error as Record<string, unknown>)
      .headers as Record<string, unknown>;
    expect(headers[key]).toBe('[redacted]');
    expect(evidence).not.toContain(SECRET);
  });

  test('同一层里命中与不命中混排：只有凭据被抹，用量计数原样留着', () => {
    const evidence = buildRateLimitEvidence({
      token: SECRET,
      max_tokens: 128,
      input_tokens: 12,
      status: 429,
    });
    const parsed = parseEvidence(evidence);
    expect(parsed.token).toBe('[redacted]');
    expect(parsed.max_tokens).toBe(128);
    expect(parsed.input_tokens).toBe(12);
    expect(parsed.status).toBe(429);
    expect(evidence).not.toContain(SECRET);
  });
});

// ============================================================================
// 2. 键名不命中：用量计数 / 诊断字段必须留
// ============================================================================

describe('限流证据脱敏：不误伤用量计数（task_275）', () => {
  test.each(MUST_KEEP_KEYS)('键名 %s 的值原样保留', (key) => {
    const evidence = buildRateLimitEvidence({ [key]: KEEP });
    expect(parseEvidence(evidence)[key]).toBe(KEEP);
    expect(evidence).toContain(KEEP);
  });

  test('嵌套两层的用量计数也留着', () => {
    const evidence = buildRateLimitEvidence({
      usage: { input_tokens: 12, output_tokens: 34, token_count: 46 },
    });
    const usage = parseEvidence(evidence).usage as Record<string, unknown>;
    expect(usage.input_tokens).toBe(12);
    expect(usage.output_tokens).toBe(34);
    expect(usage.token_count).toBe(46);
  });
});

// ============================================================================
// 3. 既有口径不回退
// ============================================================================

describe('限流证据脱敏：既有口径不回退（task_275）', () => {
  test('task_268 的四个键名仍被抹', () => {
    const evidence = buildRateLimitEvidence({
      api_key: SECRET,
      secret: SECRET,
      authorization: SECRET,
      cookie: SECRET,
    });
    const parsed = parseEvidence(evidence);
    expect(parsed.api_key).toBe('[redacted]');
    expect(parsed.secret).toBe('[redacted]');
    expect(parsed.authorization).toBe('[redacted]');
    expect(parsed.cookie).toBe('[redacted]');
    expect(evidence).not.toContain(SECRET);
  });

  test('文本一路：sk-… 与 Bearer … 仍被抹', () => {
    expect(buildRateLimitEvidence('sk-abcdefgh12345678')).toBe('[redacted]');
    expect(buildRateLimitEvidence('Bearer abcdefgh12345678')).toBe('[redacted]');
  });

  test('超过 500 字符仍被封顶并以省略号结尾', () => {
    const evidence = buildRateLimitEvidence('x'.repeat(RATE_LIMIT_EVIDENCE_MAX_CHARS + 100));
    expect(evidence.length).toBe(RATE_LIMIT_EVIDENCE_MAX_CHARS);
    expect(evidence.endsWith('…')).toBe(true);
  });

  test('循环引用对象返回空串（不抛）', () => {
    const circular: Record<string, unknown> = { name: 'root' };
    circular.self = circular;
    expect(() => buildRateLimitEvidence(circular)).not.toThrow();
    expect(buildRateLimitEvidence(circular)).toBe('');
  });
});

// ============================================================================
// 4. 真机形状回归 + 端到端（经 adapter）
// ============================================================================

describe('限流证据脱敏：真机形状（task_275）', () => {
  test('真实形状：429 信封里的 x-api-token 被抹，用量上限原话与 input_tokens 留着', () => {
    const payload = {
      error: {
        status: 429,
        message: '已达到 Token Plan 用量上限',
        headers: { 'x-api-token': 'abc' },
      },
      usage: { input_tokens: 12 },
    };
    const evidence = buildRateLimitEvidence(payload);
    expect(evidence).toContain('429');
    expect(evidence).toContain('用量上限');
    expect(evidence).toContain('"input_tokens":12');
    expect(evidence).not.toContain('abc');
  });

  test('端到端：claude adapter 的 system/api_error 带 x_api_key ⇒ 证据里没有那个值', () => {
    const line = JSON.stringify({
      type: 'system',
      subtype: 'api_error',
      error: {
        status: 429,
        formatted: '429 已达到 Token Plan 用量上限',
        message: '429 ... rate_limit_error ...',
        x_api_key: SECRET,
      },
    });
    const events: readonly TransportEvent[] = createClaudeAdapter().parseLine(line);
    expect(events).toHaveLength(1);
    const event = events[0];
    const evidence = event.type === 'error' ? (event.evidence ?? '') : '';
    expect(evidence).not.toBe('');
    expect(evidence).not.toContain(SECRET);
    expect(evidence).toContain('429');
  });

  test('端到端：minimax 的 stderr 配额行不受影响（厂商码 2056 仍留着）', () => {
    const events = createMinimaxAdapter().parseStderrLine?.(MCODE_QUOTA_STDERR) ?? [];
    expect(events).toHaveLength(1);
    const event = events[0];
    const evidence = event.type === 'error' ? (event.evidence ?? '') : '';
    expect(evidence).toContain('2056');
  });
});
