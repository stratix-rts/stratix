/**
 * 单测：**dsh（DeepSeek Harness）adapter 的上游限流归一**（mission_1796622577507_9）。
 *
 * 事故链（2026-12-07 13:46，任务 task_1796622352956_1；专用实例 master 1d5b5390）：
 *   dsh 角色（端点 = OpenAI 兼容网关 → MiniMax Token Plan）额度耗尽，dsh 0.2.2-rc.5 报
 *   `turn_end reason.kind=error`，`reason.error.message` =
 *   `429: {"message":"已达到 Token Plan 用量上限：… (2056)","type":"rate_limit_error","param":"","code":null}`
 *   dsh adapter 当时把一切错误都归成 `error{code:'cli_error'}` ⇒ **不进熔断**
 *   ⇒ 额度没了还「换个任务再撞一轮」。同一句文案在 minimax adapter（task_260）早被认成
 *   quota_exhausted —— 本单补齐 dsh 这半。
 *
 * 覆盖五块（合同「测试」节的 1–5）：
 *   1. `isDshRateLimitMessage` —— 上游限流语境的判定（宁窄勿宽）；
 *   2. `dshErrorEvent` —— 事故原文 ⇒ rate_limited + quota_exhausted + evidence；裸 429 ⇒ transient；
 *      非限流文案 ⇒ cli_error 且与改动前的对象深相等；
 *   3. 夹具回放 —— 真机 dsh 的 stdout（NDJSON）与 stderr 尾巴（探针第 8 项誊写）；
 *   4. runtime —— 归一后的 `error{rate_limited}` 是终局：以它结束、没有 done、killTree 被调用；
 *      stderr 里的限流只在非 0 退出的失败语境被采纳（退出码 0 不翻成限流）；
 *   5. `extractParenthesizedCodes` —— 经 rate-limit-breaker 出口可用（minimax 不再自带一份）。
 *
 * ⚠️ 证据边界：夹具来自**本机桩上游**（`scripts/dsh-endpoint-smoke.ts` 第 8 项：桩回 HTTP 429 +
 *   事故文案）+ 真实 dsh 0.2.2-rc.5 —— 不是真实额度耗尽的现场；runtime 这块用假进程工厂，不调真实 dsh。
 */

import * as fs from 'fs';
import * as path from 'path';

import { createCliTransport, createDshAdapter, parseDshLine } from '../services/cli-transport';
import {
  dshErrorEvent,
  isDshRateLimitMessage,
  parseDshStderrLine,
} from '../services/cli-transport/adapters/dsh';
import { extractParenthesizedCodes } from '../services/cli-transport/rate-limit-breaker';
import {
  RATE_LIMIT_EVIDENCE_MAX_CHARS,
  type TransportEvent,
} from '../services/cli-transport/transport';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 真机形状（2026-12-07 13:46 事故原文；与本机桩上游回给 dsh 的文案逐字相同）
// ============================================================================

/**
 * 事故原文（session.log 里 `failed` 事件的 `payload.reason`）—— dsh 把上游 429 的错误信封
 * 以 `429: {…}` 的形状放进 `reason.error.message`，厂商码 2056 在括号里。
 */
const INCIDENT_MESSAGE =
  '429: {"message":"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)","type":"rate_limit_error","param":"","code":null}';

/** 真机 stderr 诊断行（dsh 0.2.2-rc.5，桩上游回 429；`dsh: <CODE>: <原因>`）。 */
const STDERR_LINE = `dsh: RATE_LIMIT: ${INCIDENT_MESSAGE}`;

/** 事故那条的归一结果（三条入口共用一份期望）。 */
const QUOTA_EVENT: TransportEvent = {
  type: 'error',
  message: INCIDENT_MESSAGE,
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
  evidence: INCIDENT_MESSAGE,
};

/** 真机形状：`turn_end reason.kind=error`，`reason.error.code` 是 dsh 自己的 `RATE_LIMIT`。 */
const TURN_END_RATE_LIMIT = JSON.stringify({
  type: 'status',
  phase: 'turn_end',
  turn: 1,
  reason: { kind: 'error', error: { message: INCIDENT_MESSAGE, code: 'RATE_LIMIT' } },
});

/** session 行（夹具第 1 行的同构行，路径换成占位）。 */
const SESSION_LINE = '{"type":"session","sessionId":"session-1","cwd":"/x"}';

// ============================================================================
// 1. isDshRateLimitMessage：上游限流语境的判定
// ============================================================================

describe('isDshRateLimitMessage：上游限流语境的判定（宁窄勿宽）', () => {
  test('以 HTTP 状态 429 开头 ⇒ true', () => {
    expect(isDshRateLimitMessage(INCIDENT_MESSAGE)).toBe(true);
    expect(isDshRateLimitMessage('429 Too Many Requests')).toBe(true);
    expect(isDshRateLimitMessage('  429: {"message":"slow down"}')).toBe(true); // 首尾空白不算内容
  });

  test('含 rate_limit / rate limit / too many requests 字样（不分大小写）⇒ true', () => {
    expect(isDshRateLimitMessage('dsh: RATE_LIMIT: upstream rejected the request')).toBe(true);
    expect(isDshRateLimitMessage('{"type":"rate_limit_error"}')).toBe(true);
    expect(isDshRateLimitMessage('Rate limit exceeded, retry later')).toBe(true);
    expect(isDshRateLimitMessage('Too many requests')).toBe(true);
    expect(isDshRateLimitMessage('too many requests')).toBe(true);
  });

  test('缺凭据 / 未知会话 / 普通句子 / 空串 ⇒ false', () => {
    expect(
      isDshRateLimitMessage(
        'llm-pi-ai: no credential for provider route "openai-gateway"; its profile resolves STRATIX_DSH_SMOKE_KEY, which is not set'
      )
    ).toBe(false);
    expect(isDshRateLimitMessage('MISSING_CREDENTIAL: no credential for provider route "deepseek-official"')).toBe(
      false
    );
    expect(isDshRateLimitMessage('unknown session')).toBe(false);
    expect(isDshRateLimitMessage('我先看一下目录')).toBe(false);
    expect(isDshRateLimitMessage('')).toBe(false);
  });

  test('宁窄勿宽：429 不在开头、且没有限流字样 ⇒ 不算（`4290` 也不是状态码）', () => {
    expect(isDshRateLimitMessage('upstream error, status 429')).toBe(false);
    expect(isDshRateLimitMessage('4290 tasks failed')).toBe(false);
  });
});

// ============================================================================
// 2. dshErrorEvent：错误文案 → 事件
// ============================================================================

describe('dshErrorEvent：错误文案 → 事件', () => {
  test('事故原文 ⇒ rate_limited + quota_exhausted，evidence 含 2056 与 Token Plan', () => {
    const event = dshErrorEvent(INCIDENT_MESSAGE, 'dsh 执行失败');
    expect(event).toEqual(QUOTA_EVENT);
    if (event.type !== 'error') throw new Error('应当是 error 事件');
    expect(event.evidence).toContain('2056');
    expect(event.evidence).toContain('Token Plan');
    // 有界：证据长度封顶（不许一条错误文案撑爆失败原因）。
    expect((event.evidence ?? '').length).toBeLessThanOrEqual(RATE_LIMIT_EVIDENCE_MAX_CHARS);
  });

  test('裸 429（无 2056、无配额文案）⇒ rate_limited + transient（由分类器裁决）', () => {
    const bare = '429: {"message":"slow down","type":"rate_limit_error"}';
    expect(dshErrorEvent(bare, 'dsh 执行失败')).toEqual({
      type: 'error',
      message: bare,
      code: 'rate_limited',
      rateLimitKind: 'transient',
      evidence: bare,
    });
    // 没有内嵌 JSON 的裸 429 同理。
    expect(dshErrorEvent('429 Too Many Requests', 'dsh 执行失败')).toMatchObject({
      code: 'rate_limited',
      rateLimitKind: 'transient',
    });
    // 括号里的 429 是 HTTP 状态码、不是配额码 ⇒ 仍是 transient。
    expect(dshErrorEvent('429: rate limit exceeded (429)', 'dsh 执行失败')).toMatchObject({
      code: 'rate_limited',
      rateLimitKind: 'transient',
    });
  });

  test('内嵌 JSON 的 type / code 字符串值进得了分类器（结构化配额码 ⇒ quota_exhausted）', () => {
    // 文案里没有 2056、也没有配额文案 ⇒ 只能靠 typeCodes 判成配额（证明 JSON 解析不是摆设）。
    expect(dshErrorEvent('429: {"message":"usage capped","type":"insufficient_quota"}', 'dsh 执行失败')).toMatchObject(
      { code: 'rate_limited', rateLimitKind: 'quota_exhausted' }
    );
    expect(
      dshErrorEvent('429: {"message":"usage capped","type":"requests","code":"Usage-Limit_Reached"}', 'dsh 执行失败')
    ).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });

  test('typeCodes 只收字符串、解析不了就空数组：都不改变分类（不编造）', () => {
    // code 是数字 / null ⇒ 不是类型码。
    expect(
      dshErrorEvent('429: {"message":"slow down","type":"rate_limit_error","code":429}', 'dsh 执行失败')
    ).toMatchObject({ code: 'rate_limited', rateLimitKind: 'transient' });
    // JSON 截断（解析不了）⇒ typeCodes 空数组。
    expect(dshErrorEvent('429: {"message":"slow down","type":"rate_limit_error"', 'dsh 执行失败')).toMatchObject({
      code: 'rate_limited',
      rateLimitKind: 'transient',
    });
  });

  test('非限流文案 ⇒ cli_error，且与改动前的对象深相等（没有多余字段）', () => {
    for (const message of [
      'llm-deepseek: no API key for provider route "deepseek-official"',
      'session "session-x" does not exist; omit --session-id to start a new Session',
      'boom',
    ]) {
      expect(dshErrorEvent(message, 'dsh 执行失败')).toEqual({ type: 'error', message, code: 'cli_error' });
    }
  });

  test('文案为空串 ⇒ 用兜底文案（与 asString 的空判定同口径）', () => {
    expect(dshErrorEvent('', 'dsh 执行失败')).toEqual({ type: 'error', message: 'dsh 执行失败', code: 'cli_error' });
  });

  test('evidence 有界：超长限流文案封顶在 RATE_LIMIT_EVIDENCE_MAX_CHARS（message 原样）', () => {
    const long = `429: {"message":"${'x'.repeat(2000)}","type":"rate_limit_error"}`;
    const event = dshErrorEvent(long, 'dsh 执行失败');
    if (event.type !== 'error') throw new Error('应当是 error 事件');
    expect(event.evidence?.length).toBe(RATE_LIMIT_EVIDENCE_MAX_CHARS);
    expect(event.message).toBe(long);
  });
});

// ============================================================================
// 3. 夹具回放：真机 dsh 0.2.2-rc.5 的上游 429 输出（探针第 8 项誊写）
// ============================================================================

describe('夹具回放：真机 dsh 0.2.2-rc.5 的上游 429 输出', () => {
  const FIXTURE_DIR = path.join(
    __dirname,
    '../services/cli-transport/adapters/__fixtures__/mission-1796622577507-9'
  );
  const fixtureLines = (name: string): readonly string[] =>
    fs
      .readFileSync(path.join(FIXTURE_DIR, name), 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0);

  /** 那一轮 dsh stdout 的 NDJSON 原文（6 行：session / turn_start / step_start / step_end / turn_end(error) / final）。 */
  const STDOUT_LINES = fixtureLines('dsh-0.2.2-rc.5-upstream-429.jsonl');
  /** 那一轮 dsh stderr 尾巴（1 行诊断行）。 */
  const STDERR_LINES = fixtureLines('dsh-0.2.2-rc.5-upstream-429-stderr.txt');

  test('夹具与事故原文对得上（誊写没有走样）', () => {
    expect(STDOUT_LINES).toHaveLength(6);
    expect(STDERR_LINES).toHaveLength(1);
    expect(STDERR_LINES[0]).toBe(STDERR_LINE);
    const turnEnd = JSON.parse(STDOUT_LINES[4]) as { phase?: string; reason?: { kind?: string } };
    expect(turnEnd.phase).toBe('turn_end');
    expect(turnEnd.reason?.kind).toBe('error');
    expect(parseDshLine(STDOUT_LINES[4])).toEqual([QUOTA_EVENT]);
  });

  test('stdout 逐行喂 parseDshLine ⇒ 至少一条 rate_limited，没有任何 message 事件把它当对话', () => {
    const events = STDOUT_LINES.flatMap((line) => parseDshLine(line));
    expect(events.map((event) => event.type)).toEqual(['session', 'error']);
    expect(events[0]).toMatchObject({ type: 'session', sessionId: expect.any(String) });
    expect(events[1]).toEqual(QUOTA_EVENT);
    // 第 6 行（final，带同一段错误 reason、text 为空）不上送：既不是对话，也不是第二条错误。
    expect(parseDshLine(STDOUT_LINES[5])).toEqual([]);
  });

  test('stderr 夹具喂 parseStderrLine ⇒ 一条 rate_limited / quota_exhausted（整行原文进 message）', () => {
    const line = STDERR_LINES[0];
    const events = STDERR_LINES.flatMap((entry) => parseDshStderrLine(entry));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: 'error',
      message: line,
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      evidence: line,
    });
    // 经 adapter 的可选钩子 `parseStderrLine` 也是同一份（接线没漏）。
    expect(createDshAdapter().parseStderrLine?.(line)).toEqual(events);
  });

  test('三条入口同一口径：顶层 error / turn_end reason=error / stderr 诊断行', () => {
    expect(parseDshLine(JSON.stringify({ type: 'error', message: INCIDENT_MESSAGE }))).toEqual([QUOTA_EVENT]);
    expect(parseDshLine(TURN_END_RATE_LIMIT)).toEqual([QUOTA_EVENT]);
    expect(parseDshStderrLine(STDERR_LINE)?.[0]).toEqual({ ...QUOTA_EVENT, message: STDERR_LINE, evidence: STDERR_LINE });
  });

  test('stderr 钩子的其它行一律 []：不产 message、普通诊断行不升格', () => {
    expect(
      parseDshStderrLine('dsh: MISSING_CREDENTIAL: no credential for provider route "openai-gateway"')
    ).toEqual([]);
    expect(
      parseDshStderrLine('dsh: session "session-x" does not exist; omit --session-id to start a new Session')
    ).toEqual([]);
    expect(parseDshStderrLine('npm warn deprecated foo@1.0.0')).toEqual([]); // 不以 dsh: 开头
    expect(parseDshStderrLine('')).toEqual([]);
    expect(parseDshStderrLine('   ')).toEqual([]);
  });
});

// ============================================================================
// 4. runtime：归一后的 error{rate_limited} 是终局（adapter 只归一，杀树与熔断归 runtime）
// ============================================================================

describe('dsh runtime：上游 429 归一后被当终局', () => {
  test('stdout 推一条限流 error 行 ⇒ 以 error{rate_limited} 结束、没有 done、killTree 被调用', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createDshAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('列目录'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(SESSION_LINE);
    fake.pushStderr(STDERR_LINE); // stderr 里也有同一句 —— 不许变成第二条错误
    fake.pushStdout(TURN_END_RATE_LIMIT);
    // dsh 在 turn_end 之后还会写 final（夹具第 6 行的形状）—— 归一后已杀树，读不到、也不上送。
    fake.pushStdout(
      JSON.stringify({ type: 'final', sessionId: 'session-1', reason: { kind: 'error' }, text: '' })
    );

    const events = await pumping;

    expect(events.map((event) => event.type)).toEqual(['session', 'error']);
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=quota_death 一行），正文照旧原样透传。
    expect(events[1]).toEqual({ ...QUOTA_EVENT, deathChain: expect.stringContaining('"cat":"quota_death"') });
    expect(events.some((event) => event.type === 'done')).toBe(false);
    // runtime 的既有行为：结构化限流 ⇒ 立刻杀树（SIGTERM），不让 CLI 跑完剩余重试。
    expect(fake.kills).toEqual(['SIGTERM']);
  });

  test('限流只出现在 stderr + 非 0 退出 ⇒ 采纳它收尾（取代 nonzero_exit，不补 done）', async () => {
    const fake = createFakeProcessFactory({ stdout: [SESSION_LINE], stderr: [STDERR_LINE], exitCode: 1 });
    const transport = createCliTransport(createDshAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual(['session', 'error']);
    expect(events[1]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('退出码 0 + stderr 带限流行 ⇒ 以 done 收尾（成功就是成功，不许翻成限流）', async () => {
    const fake = createFakeProcessFactory({
      stdout: [SESSION_LINE, '{"type":"text","text":"ok"}'],
      stderr: [STDERR_LINE],
      exitCode: 0,
    });
    const transport = createCliTransport(createDshAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
  });
});

// ============================================================================
// 5. extractParenthesizedCodes：证据采集器住在分类器旁边（rate-limit-breaker）
// ============================================================================

describe('extractParenthesizedCodes：经 rate-limit-breaker 出口可用', () => {
  test("'(2056) (429) (123456)' ⇒ [2056, 429]（只认 3–5 位）", () => {
    expect(extractParenthesizedCodes('(2056) (429) (123456)')).toEqual([2056, 429]);
    expect(extractParenthesizedCodes(INCIDENT_MESSAGE)).toEqual([2056]);
    expect(extractParenthesizedCodes('')).toEqual([]);
    expect(extractParenthesizedCodes('no codes here')).toEqual([]);
  });
});

// ============================================================================
// 小工具
// ============================================================================

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}
