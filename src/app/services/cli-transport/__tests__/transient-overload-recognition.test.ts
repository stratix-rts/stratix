/**
 * 单测：**瞬时过载（503）的识别**（@since task_1797546021157_1 · 2026-12-18 事故）。
 *
 * 事故（2026-12-18）：五条任务（task_1797535652766_1 等）因上游瞬时过载**立即 failed**、
 * 编组被连坐 cancelled。两类真机原文：
 *   - `The AI service is temporarily overloaded | 503`
 *   - `system_cpu_overloaded`
 * 当时熔断器通道态保持 closed、failures=0 —— 两句都**没进限流语境判定**
 * （`isDshRateLimitMessage` 只认 `^429` / rate limit / too many requests）
 * ⇒ 错误以 `cli_error` 直达任务失败，**没有任何退避**。
 *
 * 本文件钉住（合同「交付 A」）：
 *   1. 两类文案 ⇒ `rate_limited` + `rateLimitKind:'transient'`（分类仍由 classifyRateLimitKind 裁决）；
 *   2. `429` + 配额文案仍判 `quota_exhausted`（配额证据在场 ⇒ 配额赢）；
 *   3. **裸 `503`（无过载语义）仍判 `cli_error`** —— 宁窄勿宽；
 *   4. 永久错误（配额耗尽 / 认证失败 / 其余 cli_error）行为逐字不变；
 *   5. dsh 与 openclaw 两个通道的过载判据**同宽严**（同一份语料逐条比对）。
 */

import {
  dshErrorEvent,
  isDshRateLimitMessage,
  parseDshStderrLine,
} from '../adapters/dsh';
import {
  isOpenclawRateLimitMessage,
  openclawErrorEvent,
} from '../adapters/openclaw';
import { isTransientOverloadMessage } from '../rate-limit-breaker';
import { RATE_LIMIT_EVIDENCE_MAX_CHARS, type TransportEvent } from '../transport';

// ============================================================================
// 真机形状（2026-12-18 事故原文）
// ============================================================================

/** 事故原文 1：上游网关回「AI 服务暂时过载」+ 503。 */
const OVERLOAD_MESSAGE = 'The AI service is temporarily overloaded | 503';

/** 事故原文 2：上游回 `system_cpu_overloaded`（不带状态码）。 */
const CPU_OVERLOAD_MESSAGE = 'system_cpu_overloaded';

/** 既有事故原文（2026-12-07，dsh）：429 + 配额文案 + 厂商码 2056 ⇒ 配额耗尽。 */
const QUOTA_MESSAGE =
  '429: {"message":"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)","type":"rate_limit_error","param":"","code":null}';

/** 裸 503（无过载语义）—— 不是限流语境。 */
const BARE_503 = '503 Service Unavailable';

/** 永久错误：认证失败（不是限流）。 */
const AUTH_FAILURE = 'llm-pi-ai: no credential for provider route "openai-gateway"';

// ============================================================================
// 1. dsh 通道：两类过载文案 ⇒ rate_limited + transient
// ============================================================================

describe('dsh 通道：瞬时过载（503）识别', () => {
  test('两类真机文案 ⇒ 限流语境成立（isDshRateLimitMessage true）', () => {
    expect(isDshRateLimitMessage(OVERLOAD_MESSAGE)).toBe(true);
    expect(isDshRateLimitMessage(CPU_OVERLOAD_MESSAGE)).toBe(true);
    expect(isTransientOverloadMessage(OVERLOAD_MESSAGE)).toBe(true);
    expect(isTransientOverloadMessage(CPU_OVERLOAD_MESSAGE)).toBe(true);
  });

  test('两类真机文案 ⇒ error{rate_limited, rateLimitKind:transient}，evidence 是上游原文', () => {
    for (const message of [OVERLOAD_MESSAGE, CPU_OVERLOAD_MESSAGE]) {
      const event = dshErrorEvent(message, 'dsh 执行失败');
      expect(event).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' });
      if (event.type !== 'error') throw new Error('应当是 error 事件');
      expect(event.message).toBe(message);
      expect(event.evidence).toBe(message);
      expect((event.evidence ?? '').length).toBeLessThanOrEqual(RATE_LIMIT_EVIDENCE_MAX_CHARS);
    }
  });

  test('503 与过载语义**同时**在场也算（`503 overloaded`）；裸 503 不算', () => {
    expect(isTransientOverloadMessage('503 overloaded')).toBe(true);
    expect(isDshRateLimitMessage('503 overloaded')).toBe(true);
    // 裸 503：没有过载语义 ⇒ 不是限流语境（宁窄勿宽）。
    expect(isTransientOverloadMessage(BARE_503)).toBe(false);
    expect(isDshRateLimitMessage(BARE_503)).toBe(false);
    expect(isDshRateLimitMessage('503')).toBe(false);
    expect(isDshRateLimitMessage('5031 tasks failed')).toBe(false);
  });

  test('stderr 诊断行也走同一条归一路径（dsh: 前缀 + 过载文案）', () => {
    const events = parseDshStderrLine(`dsh: ERROR: ${OVERLOAD_MESSAGE}`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' });
  });
});

// ============================================================================
// 2. openclaw 通道：同一口径、同一宽严
// ============================================================================

describe('openclaw 通道：瞬时过载（503）识别', () => {
  test('两类真机文案 ⇒ 限流语境成立 ⇒ error{rate_limited, transient}', () => {
    expect(isOpenclawRateLimitMessage(OVERLOAD_MESSAGE)).toBe(true);
    expect(isOpenclawRateLimitMessage(CPU_OVERLOAD_MESSAGE)).toBe(true);
    expect(isTransientOverloadMessage(OVERLOAD_MESSAGE)).toBe(true);
    expect(isTransientOverloadMessage(CPU_OVERLOAD_MESSAGE)).toBe(true);

    for (const message of [OVERLOAD_MESSAGE, CPU_OVERLOAD_MESSAGE]) {
      const event = openclawErrorEvent(message);
      expect(event).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' });
      if (event.type !== 'error') throw new Error('应当是 error 事件');
      expect(event.evidence).toBe(message);
    }
  });

  test('裸 503 不算限流语境 ⇒ cli_error（与改动前逐字相同）', () => {
    expect(isTransientOverloadMessage(BARE_503)).toBe(false);
    expect(isOpenclawRateLimitMessage(BARE_503)).toBe(false);
    const event = openclawErrorEvent(BARE_503);
    expect(event).toEqual({ type: 'error', message: BARE_503, code: 'cli_error' });
  });
});

// ============================================================================
// 3. 分类仍只交给 classifyRateLimitKind：配额证据在场 ⇒ 配额赢
// ============================================================================

describe('分类口径：配额证据在场 ⇒ quota_exhausted（过载不越权）', () => {
  test('429 + 配额文案 + 厂商码 2056 ⇒ quota_exhausted（不是 transient）', () => {
    const dsh = dshErrorEvent(QUOTA_MESSAGE, 'dsh 执行失败');
    expect(dsh).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
    const openclaw = openclawErrorEvent(QUOTA_MESSAGE);
    expect(openclaw).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });

  test('裸 429（无配额语义）仍判 transient（既有口径不变）', () => {
    expect(dshErrorEvent('429: {"message":"slow down","type":"rate_limit_error"}', 'dsh 执行失败')).toMatchObject({
      code: 'rate_limited',
      rateLimitKind: 'transient',
    });
  });

  test('过载文案里没有配额语义 ⇒ 不会误判成配额耗尽', () => {
    expect(dshErrorEvent(OVERLOAD_MESSAGE, 'dsh 执行失败')).toMatchObject({ rateLimitKind: 'transient' });
  });
});

// ============================================================================
// 4. 永久错误：行为逐字不变（不是限流 ⇒ 不是 transient）
// ============================================================================

describe('永久错误：既有限流判定逐字不变', () => {
  test('认证失败 / 普通失败 ⇒ cli_error（既有两个通道一致）', () => {
    for (const message of [AUTH_FAILURE, 'boom', 'unknown session', '']) {
      expect(dshErrorEvent(message, 'dsh 执行失败')).toMatchObject({ code: 'cli_error' });
      expect(openclawErrorEvent(message)).toMatchObject({ code: 'cli_error' });
    }
  });

  test('缺凭据 / 未知会话等老语料仍不被判成限流（回归）', () => {
    expect(isDshRateLimitMessage(AUTH_FAILURE)).toBe(false);
    expect(isDshRateLimitMessage('unknown session')).toBe(false);
    expect(isDshRateLimitMessage('upstream error, status 429')).toBe(false);
    expect(isDshRateLimitMessage('4290 tasks failed')).toBe(false);
  });
});

// ============================================================================
// 5. 两个通道的过载判据同宽严（同一份语料逐条比对）
// ============================================================================

describe('dsh 与 openclaw 的过载判据同宽严', () => {
  const CORPUS: readonly string[] = [
    OVERLOAD_MESSAGE,
    CPU_OVERLOAD_MESSAGE,
    'The AI service is temporarily overloaded | 503',
    'temporarily overloaded',
    'TEMPORARILY OVERLOADED',
    'system_cpu_overloaded',
    'system_cpu_overloaded: upstream',
    '503 overloaded',
    '503 Service Unavailable',
    '503',
    '5031',
    '1503',
    'overloaded',
    'The server is overloaded',
    '429 Too Many Requests',
    'boom',
  ];

  test('逐条比对：两个通道的限流语境判定一致（判据只有一份 ⇒ 构造上就同宽严）', () => {
    for (const message of CORPUS) {
      expect(isDshRateLimitMessage(message)).toBe(isOpenclawRateLimitMessage(message));
    }
  });

  test('语料里的关键判定（钉住口径，不让实现漂移）', () => {
    const verdict = (message: string): boolean => isTransientOverloadMessage(message);
    expect(verdict(OVERLOAD_MESSAGE)).toBe(true);
    expect(verdict(CPU_OVERLOAD_MESSAGE)).toBe(true);
    expect(verdict('503 overloaded')).toBe(true);
    expect(verdict(BARE_503)).toBe(false);
    expect(verdict('503')).toBe(false);
    expect(verdict('5031')).toBe(false);
    expect(verdict('overloaded')).toBe(false); // 弱标记单独出现不算
  });
});

// ============================================================================
// 6. 归一产物的形状（两条通道同型）
// ============================================================================

describe('归一产物形状', () => {
  test('dsh 与 openclaw 的归一事件同型（code / rateLimitKind / evidence）', () => {
    const dsh = dshErrorEvent(OVERLOAD_MESSAGE, 'dsh 执行失败');
    const openclaw = openclawErrorEvent(OVERLOAD_MESSAGE);
    const shape = (event: TransportEvent): Record<string, unknown> => {
      if (event.type !== 'error') throw new Error('应当是 error 事件');
      const { type, message, code, rateLimitKind, evidence } = event;
      return { type, message, code, rateLimitKind, evidence };
    };
    expect(shape(dsh)).toEqual(shape(openclaw));
  });
});
