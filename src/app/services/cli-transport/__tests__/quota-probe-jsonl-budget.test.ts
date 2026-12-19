/**
 * 单测：配额恢复探针的输出预算适配 jsonl adapter 前导事件（mission_1797720449036_5）。
 *
 * 事故（journal 实证）：claude-code 通道熔断后，服务自带的配额恢复探针**结构性必败**——
 *   旧预算 `maxOutputEvents: 1` 下，CC 的 jsonl 真实流首条是 `system/init` 前导行
 *   （解析成 session 事件；`pumpEvents` 里它在 `applySession` 去重后照样经
 *   `admitOutputEvent()` 计入预算），第二条才是 assistant 回复 ⇒ 预算 1 在第二条上
 *   `terminate('output_budget_exceeded')` ⇒ 探针收到 error ⇒ `settleQuotaProbe(failed)`
 *   把 `cooldownUntil` 续到 fail_time+1800s。journal 12-20 00:05→06:35 连续 14 个
 *   generation 全死于该码（2–3 秒内即死 = CLI 有输出、被预算杀），`结果=done` 计数 0。
 *
 * 取值依据（真机 fixture：adapters/__fixtures__/task-217-01/claude-stream-json-2.1.337-glm-5.3-flash.jsonl）：
 *   首条 assistant 出现在第 30 行；此前 = `system/init` ×1 + `system/thinking_tokens` ×28。
 *   thinking_tokens 与 init 同 session_id ⇒ 去重不计预算；**计入预算的前导计数事件只有 init
 *   那 1 条 session 事件** ⇒ 最小预算 = 1（前导）+ 1（首条 message）= 2
 *   （`RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS`）。
 *
 * 边界：探针循环结算语义（首 message ⇒ done / error ⇒ failed 续窗）与 60s 墙钟逐字不动；
 *   正式任务的全局预算口径（`executionOptionsFor` → `pumpEvents`）不经此处、零变化；
 *   失控保护不放松 —— 前导之后的垃圾真实产出超新预算仍照旧终止（用例③），
 *   retry-notice 行仍零上送、零计数、零输出活动（用例④⑤）。
 *   既有钉子 `src/app/__tests__/cli-transport-rate-limit.test.ts`（探针 spawn 参数
 *   `maxOutputEvents: 1`）按本单合同不改既有用例，其偏差在交付报告里留痕。
 *
 * 手法与同目录 retry-heartbeat-idle.test.ts 同源：假工厂 + 真实 claude-code adapter 解析形态，
 *   消费循环与 task-service `runDueQuotaProbe` 同形（首 message ⇒ 结算 done）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { TransportEvent } from '../transport';
import { createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';
import {
  RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS,
  RATE_LIMIT_QUOTA_PROBE_PROMPT,
  RATE_LIMIT_QUOTA_PROBE_TIMEOUT_MS,
} from '../../../services/task-service';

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

/** 真机形状的 init 前导行（首条计数事件的唯一来源；字段与 claude.ts parseSystem 对齐）。 */
function initLine(sessionId = 'sess-probe-jsonl'): string {
  return JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId });
}

/** 一条会产出 message 事件的 assistant 行（真实产出的最小形状，同 retry 套件）。 */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  });
}

/** 一条会产出 tool_use 事件的 assistant 行（真实产出但非 message —— 反向钉子用）。 */
function toolUseLine(id: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo ok' } }] },
  });
}

/** 真机形状的 api_retry 重试**中**通知（attempt < max_retries ⇒ 上送面 []，零事件零计数）。 */
function retryNoticeLine(attempt = 1, maxRetries = 5): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'api_retry',
    attempt,
    max_retries: maxRetries,
    session_id: 'sess-probe-jsonl',
  });
}

/** 探针 spawn 选项（与 runDueQuotaProbe 逐字同形：60s 墙钟 + 修复后的预算）。 */
function probeSpawnOptions(maxOutputEvents = RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS) {
  return {
    timeoutMs: RATE_LIMIT_QUOTA_PROBE_TIMEOUT_MS,
    maxOutputEvents,
  };
}

/** 探针同形的消费循环：首 message ⇒ done；error ⇒ failed；done ⇒ 按退出码。 */
async function consumeLikeQuotaProbe(
  stream: AsyncIterable<TransportEvent>,
  seen: TransportEvent[],
  onFirstMessage?: () => void
): Promise<'done' | 'failed' | 'none'> {
  let outcome: 'done' | 'failed' | 'none' = 'none';
  for await (const event of stream) {
    seen.push(event);
    if (event.type === 'message') {
      outcome = 'done';
      onFirstMessage?.();
      break;
    }
    if (event.type === 'done') {
      outcome = (event as { readonly exitCode?: number }).exitCode === 0 ? 'done' : 'failed';
      break;
    }
    if (event.type === 'error') {
      outcome = 'failed';
      break;
    }
  }
  return outcome;
}

describe('配额恢复探针：jsonl 前导事件预算适配（mission_1797720449036_5）', () => {
  test('⓪ 探针参数合同：prompt 与 60s 墙钟逐字不变，预算 = 前导修正后的最小值 2', () => {
    expect(RATE_LIMIT_QUOTA_PROBE_PROMPT).toBe('Reply with OK.');
    expect(RATE_LIMIT_QUOTA_PROBE_TIMEOUT_MS).toBe(60_000);
    expect(RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS).toBe(2);
  });

  test('① 修复后探针参数：init 前导 + assistant 回复 ⇒ 首条 message 可达，探针结算 done', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424301 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const controller = new AbortController();
    const seen: TransportEvent[] = [];

    const consume = consumeLikeQuotaProbe(
      transport.spawn(RATE_LIMIT_QUOTA_PROBE_PROMPT, { ...probeSpawnOptions(), signal: controller.signal }),
      seen,
      () => controller.abort() // 与 runDueQuotaProbe 同形：拿到首条 message 即中止
    );
    await waitFor(() => fake.calls.length === 1);

    // 真机 jsonl 流形态：首行 init 前导（→ session，计数 1），第二条才是回复。
    fake.pushStdout(initLine());
    await delay(5);
    fake.pushStdout(assistantLine('OK'));

    expect(await consume).toBe('done');
    expect(seen.map((event) => event.type)).toEqual(['session', 'message']);
    expect(seen[0]).toMatchObject({ type: 'session', sessionId: 'sess-probe-jsonl' });
    expect(seen[1]).toMatchObject({ type: 'message', text: 'OK' });
    // 探针主动中止 ⇒ 我们自己 terminate（killTree 恰一次）；不存在预算判死。
    expect(fake.kills).toHaveLength(1);
  });

  test('② 对照钉子（旧预算 1）：同一流形态 ⇒ 第二条计数事件必死，探针结算 failed（续窗）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424302 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const seen: TransportEvent[] = [];

    const consume = consumeLikeQuotaProbe(
      transport.spawn(RATE_LIMIT_QUOTA_PROBE_PROMPT, probeSpawnOptions(1)),
      seen
    );
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    await delay(5);
    fake.pushStdout(assistantLine('OK'));

    // 结构性必败的机制复现：init 计数 1 ⇒ 回复超预算 ⇒ terminate ⇒ 探针收到 error ⇒ failed。
    expect(await consume).toBe('failed');
    expect(seen.map((event) => event.type)).toEqual(['session', 'error']);
    expect(seen[1]).toMatchObject({ type: 'error', code: 'output_budget_exceeded' });
    expect((seen[1] as { readonly message?: string }).message ?? '').toContain('输出事件数超过预算 1');
    expect(fake.kills.length).toBeGreaterThan(0);
  });

  test('③ 反向钉子（失控保护不放松）：前导之后 N 条垃圾真实产出超新预算 ⇒ 仍判 output_budget_exceeded', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424303 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const seen: TransportEvent[] = [];

    const consume = consumeLikeQuotaProbe(
      transport.spawn(RATE_LIMIT_QUOTA_PROBE_PROMPT, probeSpawnOptions()),
      seen
    );
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    await delay(3);
    // 垃圾产出用 tool_use 行（探针循环对非 message 不提前结算，才能走到预算终止那条路）。
    fake.pushStdout(toolUseLine('t1'));
    fake.pushStdout(toolUseLine('t2'));
    await delay(3);
    fake.pushStdout(toolUseLine('t3'));

    // 预算 2 = 前导 session 1 + 真实产出 1：垃圾产出 1（tool_use）在预算内，
    //   第 2 条真实产出起超额 ⇒ output_budget_exceeded（旧预算 1 下这条活不过前导）。
    expect(await consume).toBe('failed');
    expect(seen.map((event) => event.type)).toEqual(['session', 'tool_use', 'error']);
    expect(seen[1]).toMatchObject({ type: 'tool_use', tool: 'Bash' });
    expect(seen[2]).toMatchObject({ type: 'error', code: 'output_budget_exceeded' });
    expect((seen[2] as { readonly message?: string }).message ?? '').toContain('输出事件数超过预算 2');
    expect(fake.kills.length).toBeGreaterThan(0);
  });

  test('④ retry-notice 行零事件零计数：预算 2 = 前导 1 + 真实产出 1，重试通知不占账', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424304 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const seen: TransportEvent[] = [];

    const consume = consumeLikeQuotaProbe(
      transport.spawn(RATE_LIMIT_QUOTA_PROBE_PROMPT, {
        ...probeSpawnOptions(),
        idleTimeoutMs: 200,
      }),
      seen
    );
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    await delay(3);
    // 5 条 pending api_retry：全部零上送、零计数 —— 若有任何一条计了预算，
    //   第 2 条真实产出就会提前死于 output_budget_exceeded（此处必红）。
    for (let i = 0; i < 5; i += 1) {
      fake.pushStdout(retryNoticeLine(1, 5));
      await delay(3);
    }
    fake.pushStdout(toolUseLine('t1'));
    fake.pushStdout(toolUseLine('t2'));
    await delay(3);
    fake.pushStdout(toolUseLine('t3'));

    expect(await consume).toBe('failed');
    // 预算 2 = 前导 session 1 + 真实产出 1（t1 在预算内，t2 起超额）。
    //   钉子点：5 条 retry 行若有一条计了预算/上了送，seen[1] 就不再是 tool_use
    //   （t1 会被提前判超额 ⇒ 序列变成 ['session', 'error']）。
    expect(seen.map((event) => event.type)).toEqual(['session', 'tool_use', 'error']);
    expect(seen[1]).toMatchObject({ type: 'tool_use', tool: 'Bash' });
    expect(seen[2]).toMatchObject({ type: 'error', code: 'output_budget_exceeded' });
    expect((seen[2] as { readonly message?: string }).message ?? '').toContain('输出事件数超过预算 2');
    expect(fake.kills.length).toBeGreaterThan(0);
  });

  test('⑤ retry-notice 行不算输出活动：探针参数下纯心跳风暴不续命，idle 照常判死', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424305 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      // CC 单进程无产出型子进程 ⇒ 探活判死（双条件首拍即满足，同 retry 套件①的 R3 形态）。
      childProcessActivityProbe: () => ({ rootAlive: true, activeChildren: 0, productiveChildren: 0 }),
    });
    const seen: TransportEvent[] = [];

    const windowMs = 40;
    const consume = consumeLikeQuotaProbe(
      transport.spawn(RATE_LIMIT_QUOTA_PROBE_PROMPT, {
        ...probeSpawnOptions(),
        idleTimeoutMs: windowMs,
      }),
      seen
    );
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    // 心跳风暴：重试通知每半窗一发 —— 若它们算输出活动，idle 窗会被无限重启（waitFor 必超时）。
    const heartbeat = setInterval(() => fake.pushStdout(retryNoticeLine()), windowMs / 2);
    try {
      await waitFor(() => fake.kills.length > 0, 2_500);
    } finally {
      clearInterval(heartbeat);
    }
    expect(await consume).toBe('failed');
    expect(seen[0]).toMatchObject({ type: 'session', sessionId: 'sess-probe-jsonl' });
    const terminal = seen[seen.length - 1];
    expect(terminal).toMatchObject({ type: 'error', code: 'idle_timeout' });
    expect((terminal as { readonly message?: string }).message ?? '').toContain('无输出');
    expect(fake.kills.length).toBeGreaterThan(0);
  });
});
