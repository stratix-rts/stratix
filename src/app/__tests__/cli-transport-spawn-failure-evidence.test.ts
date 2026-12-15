/**
 * 守卫测试：**启动失败死因信封**（@since task_1797188376878_3）。
 *
 * 钉住两件事：
 *   ① **截断口径** —— 非 0 退出时，死因信封必须带**完整首行** + **stderr 尾部有界摘录**
 *      （≤ 2000 码点的证据窗）+ 时间戳 + 退出码；且整条失败原因在会话层（core/session）
 *      **不再被 200 码点拦腰截断**（真机事故：只剩「CLI 异常退出：mise WARN …」半句，
 *      stderr 里真正的 EROFS 根因整段消失）。
 *   ② **限流回归** —— 限流路径的既有截断口径（RATE_LIMIT_EVIDENCE_MAX_CHARS = 500）
 *      与采纳次序**一字不变**（不许一刀切改公共路径）。
 */

import { normalizeSessionEventDraft } from '../../core/session';
import {
  createCliTransport,
  createMinimaxAdapter,
  MAX_SPAWN_FAILURE_BODY_CHARS,
  MAX_SPAWN_FAILURE_EVIDENCE_CHARS,
  SPAWN_FAILURE_EVIDENCE_THRESHOLD,
} from '../services/cli-transport';
import { buildRateLimitEvidence, RATE_LIMIT_EVIDENCE_MAX_CHARS } from '../services/cli-transport/transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 伪 CLI 的首行（模拟「CLI 起的头一句」）。 */
const FIRST_LINE = 'FIRST-LINE-CLI-BOOT';

/** 伪 CLI 的尾部填充（模拟几百行日志）。 */
const TAIL_FILLER = 'z'.repeat(2990);

/** 伪 CLI 的 stderr 全文（> 3000 码点）。 */
const LONG_STDERR = `${FIRST_LINE}\n${TAIL_FILLER}`;

/** app 层给失败原因加的前缀（app/services/task-service.ts 的 ERROR_LABELS）。 */
const APP_PREFIX = 'CLI 异常退出：';

/** 拿尾部摘录（连同「前略」标记）—— 信封的最后一段。 */
function tailSection(message: string): { readonly elision: string; readonly tail: string } {
  const match = /上游原文：…（前略 (\d+) 码点）(z*)$/.exec(message);
  if (match === null) return { elision: '', tail: '' };
  return { elision: match[1], tail: match[2] };
}

describe('启动失败死因信封：截断口径（task_1797188376878_3）', () => {
  test('伪 CLI 输出 3000 码点 stderr ⇒ 信封含尾部摘录且首行完整', async () => {
    const fake = createFakeProcessFactory({
      stderr: [FIRST_LINE, TAIL_FILLER],
      exitCode: 1,
    });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events).toHaveLength(1);
    const message = (events[0] as { readonly message: string }).message;
    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });

    // ① 首行**完整**（一个码点不少）。
    expect(message).toContain(FIRST_LINE);
    // ② 尾部摘录在（stderr 的末尾那截，≥ 1500 码点 ⇒ 证据窗被用满，不是只留个尾巴尖）。
    const { elision, tail } = tailSection(message);
    expect(tail.length).toBeGreaterThanOrEqual(1500);
    expect(tail).toBe(TAIL_FILLER.slice(TAIL_FILLER.length - tail.length));
    // ③ 省略量对得上（前略的 + 留着的 = stderr 全长 ⇒ 没有静默丢证据）。
    expect(Number(elision) + tail.length).toBe(LONG_STDERR.length);
    // ④ **尾部末尾完整**（根因通常在最后几行 —— 它一个码点都不能少）。
    expect(message.endsWith(tail)).toBe(true);
    // ⑤ 时间戳 + 退出码在信封头上。
    expect(message).toMatch(/^启动失败留证 ts=\d{4}-\d{2}-\d{2}T[\d:.]+Z exit=1\n/);
    // ⑥ 有界：正文不许越界（perf：不许把会话行撑爆）。
    expect(message.length).toBeLessThanOrEqual(MAX_SPAWN_FAILURE_BODY_CHARS);
    expect(MAX_SPAWN_FAILURE_BODY_CHARS).toBeLessThan(MAX_SPAWN_FAILURE_EVIDENCE_CHARS);
  });

  test('事故同款 stderr（头一句上下文 + 末句根因）⇒ 两行都在，一个码点不少', async () => {
    // 真机事故同款（task_1797180017116_22）：mise WARN 那一行是上下文，
    //   末行（EROFS / 模型不可用）才是**根因** —— 两行都得留住。
    const stderr = [
      `mise WARN  tracking config: failed to ln -sf /tmp/worktree/.mise.toml /home/hotjp/.local/state/mise/tracked-configs/e72b3a69a5b4b8df: Read-only file system (os error 30)`,
      `mcode exec failed: The run failed: EROFS: read-only file system, open '/home/hotjp/.minimax/v2/migration/migration.lock'.`,
    ].join('\n');
    const fake = createFakeProcessFactory({ stderr: stderr.split('\n'), exitCode: 4 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));
    const message = (events[0] as { readonly message: string }).message;

    // 头一句完整、末句根因完整（末句在最后 ⇒ 不会被会话层截掉）。
    expect(message).toContain(stderr.split('\n')[0]);
    expect(message).toContain(stderr.split('\n')[1]);
    expect(message.endsWith(stderr.split('\n')[1])).toBe(true);
    // 同一段证据不抄两遍（首行已在尾部摘录里 ⇒ 不再单列一段）。
    expect(message).not.toContain('首行：');
    expect(message).toContain('上游原文：');
  });

  test('会话层不再把这条失败原因拦腰截断（首行与尾部根因都进得去 session.log）', () => {
    const fake = createFakeProcessFactory({ stderr: [FIRST_LINE, TAIL_FILLER], exitCode: 1 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    return collect(transport.spawn('你好')).then((events) => {
      const message = (events[0] as { readonly message: string }).message;
      const reason = `${APP_PREFIX}${message}`;

      // 会话层（core/session）对 failed.reason 的封顶：带留证行 ⇒ 2000 档；不带 ⇒ 200 档。
      const capped = normalizeSessionEventDraft({
        type: 'failed',
        payload: { reason },
        createdAt: 0,
      }).payload as { readonly reason: string };

      // 一字不丢（真机事故的根因就在这两处：首行 + 尾部摘录的末尾）。
      const { tail } = tailSection(message);
      expect(capped.reason).toBe(reason);
      expect(capped.reason).toContain(FIRST_LINE);
      expect(capped.reason.endsWith(tail)).toBe(true);
      expect(tail.length).toBeGreaterThanOrEqual(1500);

      // 反证：**旧口径**（只有尾巴、没有留证行）会被 200 码点拦腰截断 —— 根因整段消失。
      const legacy = normalizeSessionEventDraft({
        type: 'failed',
        payload: { reason: `${APP_PREFIX}${TAIL_FILLER}` },
        createdAt: 0,
      }).payload as { readonly reason: string };
      expect(legacy.reason.length).toBe(200);
      expect(legacy.reason).not.toContain(TAIL_FILLER);
    });
  });

  test('短 stderr ⇒ 失败原因原样透传（逐字不变：既有断言 / 失败归类都不受影响）', async () => {
    const fake = createFakeProcessFactory({ stderr: ['boom'], exitCode: 1 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文仍逐字不变。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.any(String) },
    ]);
    // 短 ⇒ 不补窗（补窗只会多一层包装文案，还会打乱「只剩框架提示 ⇒ 通道级瞬态」的归类）。
    expect(SPAWN_FAILURE_EVIDENCE_THRESHOLD).toBe(200);
  });

  test('stderr 为空 ⇒ 既有兜底文案逐字不变', async () => {
    const fake = createFakeProcessFactory({ stderr: [], exitCode: 4 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events).toEqual([
      { type: 'error', message: 'mise 退出码 4', code: 'nonzero_exit', deathChain: expect.any(String) },
    ]);
  });
});

describe('启动失败死因信封：限流回归（口径不回退）', () => {
  test('stderr 里的配额耗尽仍被优先采纳 ⇒ 不补证据窗、不出 nonzero_exit', async () => {
    const quotaStderr =
      'mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.';
    const fake = createFakeProcessFactory({ stderr: [quotaStderr], exitCode: 1 });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      message: quotaStderr,
    });
    // 限流路径**不经过**死因信封 ⇒ 文案逐字不变（没有「启动失败留证」/「上游原文：」两段）。
    const message = (events[0] as { readonly message: string }).message;
    expect(message).not.toContain('启动失败留证');
    expect(message).not.toContain('上游原文：');
    expect(events.some((event) => event.type === 'error' && event.code === 'nonzero_exit')).toBe(false);
  });

  test('限流 evidence 的既有截断口径不变（500 码点 + 省略号）', () => {
    const long = 'q'.repeat(RATE_LIMIT_EVIDENCE_MAX_CHARS + 100);
    const evidence = buildRateLimitEvidence(long);

    expect(evidence.length).toBe(RATE_LIMIT_EVIDENCE_MAX_CHARS);
    expect(evidence.endsWith('…')).toBe(true);
    expect(evidence.startsWith('q')).toBe(true);
  });
});
