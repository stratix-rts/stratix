/**
 * 单测：keepalive（重试通知）不刷新 idle 计时 —— idle 看门狗有牙咬得到（@since task_1797595459003_1 · R3 返修）。
 *
 * 背景（R3 事故 task_1797581072386_12）：CC 在上游 API 僵持期间持续吐 `system/api_retry`
 *   重试通知行，此前每一行都走 `noteOutputActivity` ⇒ idle 窗无限重启、静默账永不清算、
 *   豁免封顶（以「裁决发生」为前提）一拍都不触发 ⇒ 看门狗有牙咬不到，只能靠墙钟硬超时兜底
 *   （该单实跑 2400s 恰为墙钟到点）。
 *
 * 修复口径（runtime.ts jsonl 主循环）：retry-notice 行**不算输出活动**（不刷新 lastOutputAt、
 *   不清豁免记账、不算首 token）；真实产出行照旧刷新。判死只被推迟、从不取消 ——
 *   R2（task_1798363695469_36）起口径再收窄：**活跃子进程在场 ⇒ 静默超帽一律顺延**，
 *   唯一兜底是 spawn 的 timeoutMs 墙钟（「无子进程形态封顶必杀」仍由 ① 与既有守卫钉住）。
 *
 * 手法与 idle-silence-budget.test.ts 同源：假工厂 + 短窗（40ms）把分钟级口径压进 jest 预算。
 *   fixture 行形状与真机一致（task_1797120258220_3 样例）：system/api_retry 是重试**中**
 *   通知（attempt < max_retries）—— parseSystem 的上送面（[]）语义一并钉住。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { TransportEvent } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

/** 真机形状的 api_retry 重试**中**通知（attempt 1/5 —— parseSystem 应当不上送、不计预算）。 */
function retryNoticeLine(attempt = 1, maxRetries = 5): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'api_retry',
    attempt,
    max_retries: maxRetries,
    session_id: 'sess_probe',
  });
}

/** 一条会产出 message 事件的 assistant 行（真实产出的最小形状）。 */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  });
}

describe('runtime：keepalive 不刷新 idle 计时（task_1797595459003_1 · R3 返修）', () => {
  test('① api_retry 心跳风暴 + 探活判死（CC 单进程无子进程）⇒ 首拍即判死 idle_timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
    const checks: Array<{ action: string; silenceMs: number }> = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      // 无产出行、无子进程 ⇒ ① 级探活判 dead（主进程活着但无产出型子进程）
      //   ⇒ 判死双条件（真静默 AND 探死）首拍即满足 —— 这正是 R3 的 CC 形态。
      childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0, productiveChildren: 0 }),
    });

    const windowMs = 40;
    const startedAt = Date.now();
    const pumping = collect(
      transport.spawn('上游僵持的重试风暴', {
        timeoutMs: 5_000,
        idleTimeoutMs: windowMs,
        // 豁免/判死的裁决回执（R5 死亡来源链的观测口）：钉住「判死动作」与「静默账」。
        onIdleCheck: (info) => checks.push({ action: info.action, silenceMs: Math.round(info.silenceMs) }),
      })
    );
    await waitFor(() => fake.calls.length === 1);

    // 心跳风暴：重试通知行每半窗一发 —— 旧代码下这会无限续命（看门狗永不裁决）。
    const heartbeat = setInterval(() => fake.pushStdout(retryNoticeLine()), windowMs / 2);
    try {
      await waitFor(() => fake.kills.length > 0, 2_500);
      const elapsed = Date.now() - startedAt;
      // 判死发生在第一个整窗的到点（旧代码：心跳无限续命 ⇒ 永不到点 ⇒ waitFor 超时失败）。
      expect(elapsed).toBeGreaterThanOrEqual(windowMs - 5);
      // 裁决只发生一次，动作 = kill；静默账按心跳行**不刷新**的口径累计到 ~一整窗
      //   （旧口径下每条心跳都清账 ⇒ silenceMs 会停在 ~20ms 以内）。
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ action: 'kill' });
      expect(checks[0].silenceMs).toBeGreaterThanOrEqual(windowMs - 12);
    } finally {
      clearInterval(heartbeat);
    }

    const events: readonly TransportEvent[] = await pumping;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    expect((events[0] as { readonly message?: string }).message ?? '').toContain('无输出');
    // 判死 = 我们自己 terminate 的 ⇒ killTree 被调用过。
    expect(fake.kills.length).toBeGreaterThan(0);
  });

  test('①b 心跳风暴 + 探活判活 + 活跃子进程在场 ⇒ R2 顺延到墙钟兜底，从不取消', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424273 });
    const checks: Array<{ action: string; activeChildren: number | undefined }> = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      // 有产出型子进程 ⇒ 探活判活 —— R2 起静默超帽（连豁 2 次）也只顺延不收尸，
      //   心跳风暴下每拍都报 exempt（带 activeChildren 数），唯一兜底 = timeoutMs 墙钟。
      childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 1, productiveChildren: 1 }),
    });

    const windowMs = 40;
    const timeoutMs = 5_000; // 墙钟兜底 —— 判死只推迟到它，从不取消。
    const startedAt = Date.now();
    const pumping = collect(
      transport.spawn('探活判活的重试风暴', {
        timeoutMs,
        idleTimeoutMs: windowMs,
        onIdleCheck: (info) =>
          checks.push({ action: info.action, activeChildren: info.activeChildren }),
      })
    );
    await waitFor(() => fake.calls.length === 1);

    // 先产出一行真实产出（@since task_1797807603173_21 零输出硬顶）：把硬顶排除，
    //   本用例钉的是「豁免封顶到顶 + 子进程在场 ⇒ 顺延」这一段。
    fake.pushStdout(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: '开工了' }] },
      })
    );

    const heartbeat = setInterval(() => fake.pushStdout(retryNoticeLine()), windowMs / 2);
    try {
      // 心跳行不算输出活动 ⇒ 静默账只增不清 ⇒ 封顶到顶后每拍照常裁决：
      //   R2 顺延（exempt，不再强收）。前 3 拍内至少 3 次回执、动作全 exempt，
      //   且顺延回执带 activeChildren 数（R2 口径留证）。
      await waitFor(() => checks.length >= 3, 2_500);
      expect(checks.slice(0, 3).map((check) => check.action)).toEqual([
        'exempt',
        'exempt',
        'exempt',
      ]);
      expect(checks.every((check) => check.activeChildren === 1)).toBe(true);
      // 顺延期内零杀（旧口径：第 3 拍强收 ⇒ 此处必空）。
      expect(fake.kills).toEqual([]);
      // 墙钟兜底照旧：判死只推迟到 timeoutMs，从不取消。
      await waitFor(() => fake.kills.length > 0, 5_200);
      const elapsed = Date.now() - startedAt;
      expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - 100);
    } finally {
      clearInterval(heartbeat);
    }

    const events: readonly TransportEvent[] = await pumping;
    // 终局是墙钟兜底的 timeout（前面那条 assistant 产出事件在它之前）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
  });

  test('② retry 心跳与真实产出交错：真实产出照旧刷新计时，正常收尾不误杀', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      // 有产出型子进程的探活口：即便哪一拍意外到点，探活判活 ⇒ 顺延，绝不判死（排除假阳性干扰）。
      childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 1, productiveChildren: 1 }),
    });

    const windowMs = 40;
    const pumping = collect(transport.spawn('重试与产出交错', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await waitFor(() => fake.calls.length === 1);

    // 120ms：6 个整窗的长度。每 15ms 一条 retry 心跳（旧口径足以无限续命），
    //   每 20ms 一条真实产出（新口径下唯一合法的续命来源）。真实产出节奏 < 一窗 ⇒ 永不到点。
    const deadline = Date.now() + windowMs * 6;
    while (Date.now() < deadline) {
      fake.pushStdout(retryNoticeLine());
      fake.pushStdout(assistantLine(`产出 ${Date.now()}`));
      await delay(15);
    }
    // 风暴期没有任何判死。
    expect(fake.kills).toEqual([]);

    // 收尾：result 行 → 正常 done，零 error。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
    // 真实产出真的被上送（刷新计时不是空谈）。
    expect(events.some((event) => event.type === 'message')).toBe(true);
  });

  test('③ pending api_retry 行不计入输出预算（上送面 [] 语义不变）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0, productiveChildren: 0 }),
    });

    const pumping = collect(
      transport.spawn('预算面钉子', {
        timeoutMs: 5_000,
        // idle 窗放宽到与 timeoutMs 同级：本用例只测「输出预算」这一件事。
        //   前导的 5 条 pending api_retry 按口径**不产生活动**（不刷新 idle 计时），
        //   50ms 的 idle 窗在并行全量负载下会被无关的事件循环/计时器调度延迟抢先触发
        //   ⇒ idle 看门狗先以 idle_timeout 杀树（本用例还没进入要测的输出预算段）。
        //   idle 判死语义已由①（40ms 首拍判死）与①b（活跃子进程顺延到墙钟兜底）单独钉住，
        //   这里把无关看门狗隔离掉，避免并行负载下的无关误杀污染预算面的断言。
        idleTimeoutMs: 5_000,
        maxOutputEvents: 2,
      })
    );
    await waitFor(() => fake.calls.length === 1);

    // 预算 2：先塞 5 条 pending api_retry —— 全部不计预算（上送 []）；
    //   若有任何一条计了预算 ⇒ 第二条就 terminate(output_budget_exceeded) ⇒ 此处先死。
    for (let i = 0; i < 5; i += 1) {
      fake.pushStdout(retryNoticeLine(1, 5));
      await delay(5);
    }
    expect(fake.kills).toEqual([]);

    // 再塞 2 条真实产出：恰好把预算用满（第 2 条 admit 通过），预算不动；
    //   第 3 条真实产出 ⇒ output_budget_exceeded（钉住预算面只数真实事件）。
    fake.pushStdout(assistantLine('第一条'));
    fake.pushStdout(assistantLine('第二条'));
    await delay(10);
    expect(fake.kills).toEqual([]);

    fake.pushStdout(assistantLine('第三条'));
    await waitFor(() => fake.kills.length > 0, 2_000);

    const events: readonly TransportEvent[] = await pumping;
    // 前两条 message = 预算内的两条真实产出；终态 = 预算耗尽判死（retry 行零事件、零计数）。
    expect(events).toHaveLength(3);
    expect(events.slice(0, 2)).toEqual([
      { type: 'message', text: '第一条' },
      { type: 'message', text: '第二条' },
    ]);
    expect(events[2]).toMatchObject({ type: 'error', code: 'output_budget_exceeded' });
    // 终态文案沿用既有预算口径（事件层原文；「输出预算耗尽：」前缀由上层组装）。
    expect((events[2] as { readonly message?: string }).message ?? '').toContain('输出事件数超过预算 2');
  });
});
