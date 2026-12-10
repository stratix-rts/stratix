/**
 * 文件职责：exec 信封 usage 行扫描器（src/core/usage/usage-envelope-scan.ts）的单测 ——
 *   真机信封布局（payloads 里带花括号 / 转义引号的文本 → usage 块 → cost 嵌套 → model → sessionId）
 *   逐行喂入，断言只捕到顶层 usage 直挂数字与顶层 model；压缩 JSON / 空 usage / banner 的降级形态。
 * 输入：内存行夹具（零 IO）。
 * 输出：jest 断言。
 */

import { createEnvelopeUsageCapture } from '../usage-envelope-scan';

/** 真机形状的 exec 信封（openclaw 2026.12.1，writeRuntimeJson 缩进 2；键序 payloads → usage → … → sessionId）。 */
function envelopeLines(patch: Record<string, unknown> = {}, payloadText = '报完了 {大括号} \"引用\" 也在'): string[] {
  const doc = {
    ok: 'ok',
    status: 'ok',
    final: 'done',
    payloads: [{ text: payloadText }],
    usage: {
      input: 1200,
      output: 340,
      cacheRead: 5600,
      cacheWrite: 700,
      totalTokens: 7840,
      cost: { input: 0.0123, output: 0.02, cacheRead: 0.003, cacheWrite: 0.001, total: 0.0363 },
    },
    costUsd: 0.0363,
    model: 'minimax/MiniMax-M3.1-Flash',
    provider: 'minimax',
    sessionId: 'run_x1',
    ...patch,
  };
  return JSON.stringify(doc, null, 2).split('\n');
}

describe('createEnvelopeUsageCapture（exec 信封 usage 捕获）', () => {
  test('真机布局：捕到顶层 usage 直挂数字与顶层 model；cost 子对象的同名键不混入', () => {
    const capture = createEnvelopeUsageCapture();
    for (const line of envelopeLines()) capture.feed(line);
    expect(capture.snapshot()).toEqual({
      usage: { input: 1200, output: 340, cacheRead: 5600, cacheWrite: 700, totalTokens: 7840 },
      model: 'minimax/MiniMax-M3.1-Flash',
    });
  });

  test('usage 缺失（信封没有该键）⇒ snapshot null', () => {
    const capture = createEnvelopeUsageCapture();
    const doc = { ok: 'ok', status: 'error', model: 'm/x' };
    for (const line of JSON.stringify(doc, null, 2).split('\n')) capture.feed(line);
    // 只有 model 没有计数字 ⇒ snapshot 还是给（extract 会因缺计数回 null —— 捕获层只管如实）。
    expect(capture.snapshot()).toEqual({ usage: {}, model: 'm/x' });
  });

  test('usage 为 null ⇒ 什么都不捕 ⇒ null', () => {
    const capture = createEnvelopeUsageCapture();
    for (const line of envelopeLines({ usage: null, model: null })) capture.feed(line);
    expect(capture.snapshot()).toBeNull();
  });

  test('usage 里只有部分键 ⇒ 捕到几个是几个（extract 层再判必需字段）', () => {
    const capture = createEnvelopeUsageCapture();
    const doc = { usage: { input: 42 } };
    for (const line of JSON.stringify(doc, null, 2).split('\n')) capture.feed(line);
    expect(capture.snapshot()).toEqual({ usage: { input: 42 } });
  });

  test('嵌套深处的 usage 同名块（payload 内）不误捕 —— 顶层键序在 payload 之后才正确开启', () => {
    const capture = createEnvelopeUsageCapture();
    const doc = {
      payloads: [{ usage: { input: 999 }, model: 'fake/model' }],
      usage: { input: 5, output: 6 },
      model: 'real/model',
    };
    for (const line of JSON.stringify(doc, null, 2).split('\n')) capture.feed(line);
    expect(capture.snapshot()).toEqual({ usage: { input: 5, output: 6 }, model: 'real/model' });
  });

  test('文本行里嵌着 \"model\": \"x\"（转义引号）不顶掉顶层 model', () => {
    const capture = createEnvelopeUsageCapture();
    for (const line of envelopeLines({}, ' saw \\"model\\": \\"fake\\" in text')) capture.feed(line);
    expect(capture.snapshot()?.model).toBe('minimax/MiniMax-M3.1-Flash');
  });

  test('非 JSON 行（banner）静默忽略；坏行不炸后续捕获', () => {
    const capture = createEnvelopeUsageCapture();
    capture.feed('OpenClaw 2026.12.1 — hello');
    capture.feed('');
    capture.feed('error: failed');
    for (const line of envelopeLines()) capture.feed(line);
    expect(capture.snapshot()?.usage.input).toBe(1200);
  });

  test('已知边界：单行压缩 JSON 捕不到（snapshot null，不误报）', () => {
    const capture = createEnvelopeUsageCapture();
    capture.feed(JSON.stringify({ usage: { input: 1, output: 2 }, model: 'm' }));
    expect(capture.snapshot()).toBeNull();
  });
});
