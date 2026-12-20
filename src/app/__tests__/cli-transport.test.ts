/**
 * 单测：CLI 传输层运行时（app/services/cli-transport/runtime.ts，@since v3.8 / task_023）。
 *
 * 覆盖四块：
 *   1. 抽象契约 —— 内置 adapter 齐备、事件词汇表固定；
 *   2. 运行时 —— 喂样例 stdout 流，断言事件序列（message / tool_use / session / done）；
 *   3. 取消与超时 —— AbortSignal → killTree（**整个进程树**）→ error 事件；
 *   4. 真机杀树 —— 用真实 child_process 起一个带孙进程的 shell，取消后孙进程必须死。
 *
 * 假 stdout 流 = 注入桩（见 helpers/fake-process.ts）；真机往返另有 claude 真跑的一次验证。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { AGENT_KINDS } from '../../core/types';
import {
  createClaudeAdapter,
  createCodexAdapter,
  createDshAdapter,
  createKimiAdapter,
  createMinimaxAdapter,
  createNodeProcessFactory,
  createOpenclawAdapter,
  createOpencodeAdapter,
  createCliTransport,
  verifyAdapterRoster,
  type CliAdapter,
  type TransportEvent,
} from '../services/cli-transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';
import { isTimeoutReapReason, TASK_TIMEOUT_REAP_REASON } from '../services/cli-transport/timeout-reason';

// ============================================================================
// 1. 抽象契约
// ============================================================================

describe('CliTransport 抽象', () => {
  test('内置 adapter 齐备，且与 core 的 AGENT_KINDS 一一对应', () => {
    const { ok, missing } = verifyAdapterRoster();
    expect(missing).toEqual([]);
    expect(ok).toBe(true);
    expect(AGENT_KINDS).toHaveLength(7);
  });

  test('每家 adapter 都声明了自己的 kind / binary / 输出形态', () => {
    const cases: readonly [CliAdapter, string, string][] = [
      [createClaudeAdapter(), 'claude-code', 'claude'],
      [createCodexAdapter(), 'codex', 'codex'],
      [createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) }), 'opencode', 'opencode'],
      [createKimiAdapter(), 'kimi', 'kimi'],
      [createOpenclawAdapter(), 'openclaw', 'openclaw'],
      [createDshAdapter(), 'dsh', 'npx'],
      [createMinimaxAdapter(), 'minimax', 'mise'],
    ];
    for (const [adapter, kind, binary] of cases) {
      expect(adapter.kind).toBe(kind);
      expect(adapter.binary).toBe(binary);
    }
  });
});

// ============================================================================
// 2. 运行时：角色级模型绑定 → 真 argv（task_254_02）
// ============================================================================

describe('runtime：角色级模型绑定 → 真 argv（task_254_02）', () => {
  test('claude：spawn 的 model 入参落到真 argv 的 --model（prepare 不丢字段）', async () => {
    const fake = createFakeProcessFactory({ stdout: [JSON.stringify({ type: 'result', is_error: false })] });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    await collect(transport.spawn('回复 pong', { model: 'glm-5.4' }));

    expect(fake.calls).toHaveLength(1);
    const args = fake.calls[0].args;
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
  });

  test('没绑模型 ⇒ 真 argv 与绑定功能落地前逐字相同（零变化钉子）', async () => {
    const fake = createFakeProcessFactory({ stdout: [JSON.stringify({ type: 'result', is_error: false })] });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    await collect(transport.spawn('回复 pong'));

    expect(fake.calls[0].args).toEqual([
      '-p',
      '回复 pong',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
    ]);
  });

  test('openclaw：该 adapter 映射 model ⇒ 绑了模型真 argv 里带 --model <model>（--message 之前）', async () => {
    const fake = createFakeProcessFactory({ stdout: [JSON.stringify({ status: 'ok', result: { payloads: [] } })] });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
    await collect(transport.spawn('回复 pong', { model: 'glm-5.4' }));

    const args = fake.calls[0].args;
    expect(args.filter((item) => item === '--model')).toHaveLength(1);
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.4');
    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('--message'));
  });
});

// ============================================================================
// 3. 运行时：样例 stdout 流 → 事件序列
// ============================================================================

describe('runtime：样例 stdout 流 → 事件序列', () => {
  test('claude：system/assistant/user/result 四类事件翻译正确', async () => {
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-abc' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: '我看一下目录' },
            { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a\nb' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '我看一下目录' }),
    ];
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual([
      'session',
      'message',
      'tool_use',
      'tool_result',
      'done',
    ]);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'sess-abc' });
    expect(events[1]).toEqual({ type: 'message', text: '我看一下目录' });
    expect(events[2]).toMatchObject({ type: 'tool_use', tool: 'Bash', id: 't1' });
    expect(events[3]).toMatchObject({ type: 'tool_result', id: 't1', text: 'a\nb' });
    // done 带最终文本与会话 id（会话 id 原样透传，供 AgentProfile.externalSessionId 用）。
    expect(events[4]).toEqual({
      type: 'done',
      exitCode: 0,
      text: '我看一下目录',
      sessionId: 'sess-abc',
    });
  });

  test('codex：新格式（item.*）事件翻译正确', async () => {
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: 'th-1' }),
      JSON.stringify({ type: 'item.started', item: { id: 'i0', type: 'command_execution', command: 'ls' } }),
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'i0', type: 'command_execution', aggregated_output: 'a\nb\n', exit_code: 0 },
      }),
      JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '完成' } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }),
    ];
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport(createCodexAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual([
      'session',
      'tool_use',
      'tool_result',
      'message',
      'done',
    ]);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'th-1' });
    expect(events[3]).toEqual({ type: 'message', text: '完成' });
  });

  test('codex：旧格式（msg.* 信封）也认（版本切换不能整轮静默）', async () => {
    const lines = [
      JSON.stringify({ id: '0', msg: { type: 'session_configured', session_id: 'legacy-1' } }),
      JSON.stringify({ id: '1', msg: { type: 'exec_command_begin', command: ['bash', '-lc', 'ls'], call_id: 'c1' } }),
      JSON.stringify({ id: '2', msg: { type: 'exec_command_end', call_id: 'c1', stdout: 'a\n', exit_code: 0 } }),
      JSON.stringify({ id: '3', msg: { type: 'agent_message', message: '完成' } }),
    ];
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport(createCodexAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events.map((event) => event.type)).toEqual([
      'session',
      'tool_use',
      'tool_result',
      'message',
      'done',
    ]);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'legacy-1' });
    expect(events[3]).toEqual({ type: 'message', text: '完成' });
  });

  test('opencode：文本 part 与工具事件都认', async () => {
    const lines = [
      JSON.stringify({ type: 'text', timestamp: 1, sessionID: 'ses-1', text: '你好' }),
      JSON.stringify({
        type: 'tool',
        sessionID: 'ses-1',
        part: { id: 'p1', type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'ok' } },
      }),
    ];
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport(
      createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) }),
      { factory: fake.factory }
    );

    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual([
      'session',
      'message',
      'tool_use',
      'tool_result',
      'done',
    ]);
    expect(events[1]).toEqual({ type: 'message', text: '你好' });
  });

  test('opencode：CLI 自报的错误转成 error 事件（不再补 done）', async () => {
    const lines = [
      JSON.stringify({
        type: 'error',
        timestamp: 1,
        sessionID: 'ses-1',
        error: { name: 'APIError', data: { message: 'Model is unavailable.' } },
      }),
    ];
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport(
      createOpencodeAdapter({ probeServe: async () => ({ ok: false, url: null }) }),
      { factory: fake.factory }
    );

    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['session', 'error']);
    expect(events[1]).toMatchObject({ code: 'cli_error', message: 'Model is unavailable.' });
  });

  test('kimi（text 兼容面）：纯文本输出整段作为一条 message（不逐行拆）', async () => {
    const fake = createFakeProcessFactory({ stdout: ['pong', '第二行', '第三行'] });
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events.map((event) => event.type)).toEqual(['message', 'done']);
    expect(events[0]).toEqual({ type: 'message', text: 'pong\n第二行\n第三行' });
  });

  test('openclaw：pretty-print 的 JSON 整段解（不是 JSONL）', async () => {
    const doc = JSON.stringify(
      { payloads: [{ text: 'pong' }], meta: { sessionId: 'oc-1', durationMs: 12 } },
      null,
      2
    );
    const fake = createFakeProcessFactory({ stdout: doc.split('\n') });
    const transport = createCliTransport(createOpenclawAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'done']);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'oc-1' });
    expect(events[1]).toEqual({ type: 'message', text: 'pong' });
  });

  test('kimi（text 兼容面）：stderr 收尾提示行的会话 id → session 事件先于 done，done 带上 id（task_055）', async () => {
    // 真机形状：stdout 是整段回答文本，stderr 尾行带 resume 提示（成功/失败轮都打）。
    const fake = createFakeProcessFactory({
      stdout: ['pong'],
      stderr: ['To resume this session: kimi -r 1303b488-0da8-4870-817e-40ed13a45143'],
    });
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events).toEqual([
      { type: 'message', text: 'pong' },
      { type: 'session', sessionId: '1303b488-0da8-4870-817e-40ed13a45143' },
      { type: 'done', exitCode: 0, text: 'pong', sessionId: '1303b488-0da8-4870-817e-40ed13a45143' },
    ]);
  });

  test('kimi（text 兼容面）：非 0 退出但 stderr 带会话 id —— session 事件照常上送（失败轮的会话也建立了）', async () => {
    const fake = createFakeProcessFactory({
      stdout: ['Authorization failed.'],
      stderr: ['', 'To resume this session: kimi -r 79ffbdd1-4e9d-402e-94fb-93c783d6541a'],
      exitCode: 1,
    });
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    // message（错误文本整段）→ session（stderr 收割，先于 error）→ error（非 0 退出收尾）。
    expect(events.map((event) => event.type)).toEqual(['message', 'session', 'error']);
    expect(events[1]).toEqual({ type: 'session', sessionId: '79ffbdd1-4e9d-402e-94fb-93c783d6541a' });
    expect(events[2]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
  });

  test('非 0 退出：stderr 尾巴进 error 事件（不留空白错误信息）', async () => {
    const fake = createFakeProcessFactory({ stderr: ['boom: 模型不可用'], exitCode: 1 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    expect((events[0] as { message: string }).message).toContain('boom');
  });
});

// ============================================================================
// 4. 取消与超时
// ============================================================================

describe('runtime：AbortSignal → 终止进程树', () => {
  test('取消：killTree 被调用，且流以 error{aborted} 收尾', async () => {
    const controller = new AbortController();
    // autoClose: false —— 进程一直不结束，只有取消能收掉它。
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const collected: TransportEvent[] = [];
    const pumping = (async (): Promise<void> => {
      for await (const event of transport.spawn('你好', { signal: controller.signal })) {
        collected.push(event);
      }
    })();

    // 等传输真的拉起了进程再取消（否则取消发生在 spawn 之前，测不到 kill 路径）。
    await waitFor(() => fake.calls.length === 1);
    controller.abort();
    await pumping;

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(collected.map((event) => event.type)).toEqual(['error']);
    expect(collected[0]).toMatchObject({ type: 'error', code: 'aborted' });
  });

  test('取消信号在 spawn 前就已 aborted：立刻终止，不产生任何输出事件', async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好', { signal: controller.signal }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ code: 'aborted' });
  });

  test('超时：走同一条终止路径，只是错误码是 timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好', { timeoutMs: 20 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ code: 'timeout' });
  });

  test('idle 超时：错误码与文案均区别于 wall-clock timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(
      transport.spawn('你好', { timeoutMs: 500, idleTimeoutMs: 20 })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
      message: '连续 20ms 无输出，已终止进程',
    });
    expect(events[0]).not.toMatchObject({ code: 'timeout', message: expect.stringMatching(/^墙钟超时，/) });
  });

  test('持续输出的长任务总时长超过 idle 阈值也不会被误杀', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const pumping = collect(
      transport.spawn('持续工作', { timeoutMs: 1_000, idleTimeoutMs: 120 })
    );
    await waitFor(() => fake.calls.length === 1);

    // 总跨度约 180ms > idle=120ms，但每 30ms 都有 stdout，看门狗必须持续重置。
    for (let index = 0; index < 6; index += 1) {
      fake.pushStdout(JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: `进展 ${index}` }] },
      }));
      await delay(30);
    }
    fake.close();
    const events = await pumping;

    expect(events.filter((event) => event.type === 'message')).toHaveLength(6);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  test('输出事件预算：第 N+1 条不再上送，以独立错误码杀树收尾', async () => {
    const line = (text: string): string => JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text }] },
    });
    const fake = createFakeProcessFactory({ stdout: [line('一'), line('二'), line('三')] });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('控制输出量', { maxOutputEvents: 2 }));

    expect(events.map((event) => event.type)).toEqual(['message', 'message', 'error']);
    expect(events[2]).toMatchObject({
      code: 'output_budget_exceeded',
      message: '输出事件数超过预算 2，已终止进程',
    });
    expect(fake.kills).toEqual(['SIGTERM']);
  });

  test('不传 idle / 预算参数：没有新增看门狗，静默后正常退出仍按原行为完成', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const pumping = collect(transport.spawn('保持旧行为'));
    await waitFor(() => fake.calls.length === 1);

    await delay(40);
    fake.close();
    const events = await pumping;

    expect(events).toEqual([{ type: 'done', exitCode: 0, text: null, sessionId: null }]);
    expect(fake.kills).toEqual([]);
  });
});

// ============================================================================
// 5. 死因分类如实分派（@since task_1797517762540_100 · B-1/B-2）
// ============================================================================

/**
 * 死因分类的**正例**（B-1）：此前 `classifyDeathCategory` 把取消 / 硬超时 / 看门狗 / 输出预算
 *   一锅端收成 `idle_timeout` ⇒ 链上 cat 与同链的 timers（reason）、与 error 事件的 code 三方对不上
 *   （探针 §4.2：t76 明明是墙钟杀，链上却写「看门狗杀的」）。
 *   这里逐条钉住：cat 按死因如实分派，**timers/reason 字段如实不变**（不为了迁就 cat 改写 reason）。
 */
describe('runtime：死因分类如实分派（cat / timers 各说各的真话）', () => {
  /** 取 error 事件上的死亡来源链（结构化 JSON）。 */
  const chainOf = (event: TransportEvent): Record<string, unknown> => {
    const raw = event.type === 'error' ? event.deathChain : undefined;
    if (raw === undefined) throw new Error('事件上没有 deathChain');
    return JSON.parse(raw) as Record<string, unknown>;
  };

  test('硬超时杀 ⇒ cat=timeout，账本记 wall=f / reason=timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好', { timeoutMs: 20 }));

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('timeout');
    expect(chain.timers).toBe('idle=0;wall=f;call=f;reason=timeout');
  });

  test('人为取消 ⇒ cat=cancelled，账本 reason 仍如实是 aborted', async () => {
    const controller = new AbortController();
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好', { signal: controller.signal }));
    await waitFor(() => fake.calls.length === 1);
    controller.abort();
    const events = await pumping;

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'aborted' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('cancelled');
    // reason 字段**如实不变**：终止原因仍是 aborted（不为迁就新 cat 改写成 cancelled）。
    expect(chain.timers).toBe('idle=0;wall=0;call=0;reason=aborted');
  });

  test('空闲看门狗真判死 ⇒ cat=idle_timeout（不回退），账本记 idle=f', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(
      transport.spawn('你好', { timeoutMs: 5000, idleTimeoutMs: 20 })
    );

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('idle_timeout');
    expect(chain.timers).toBe('idle=f;wall=a;call=a;reason=idle_timeout');
  });

  test('兜底巡检的收尸 abort（带 TASK_TIMEOUT_REAP_REASON）⇒ cat=timeout，不靠时钟翻转', async () => {
    const controller = new AbortController();
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(
      transport.spawn('你好', { signal: controller.signal, timeoutMs: 600_000 })
    );
    await waitFor(() => fake.calls.length === 1);
    // 收尸 abort：带兜底巡检的原因 ⇒ 那是「墙钟到点」的执行者，不是人为取消。
    controller.abort(TASK_TIMEOUT_REAP_REASON);
    const events = await pumping;

    expect(events.map((event) => event.type)).toEqual(['error']);
    // 错误码也如实是 timeout（不再伪装成 aborted —— 这正是「墙钟杀被记成取消」的根）。
    expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('timeout');
    expect(chain.timers).toBe('idle=0;wall=f;call=f;reason=timeout');
  });

  test('abort 原因**等值**才算收尸：人为停止的原因哪怕含同款字样也不许被记成 timeout（B-2 边界）', async () => {
    // 判定口的单元钉子：isTimeoutReapReason 只许**等值**匹配 ——
    //   放宽成「含 timeout 字样 / 前缀匹配」的那天，人为停止就会被吞进超时类
    //   （本单要消灭的错标反向复发：超时吞掉取消）。钉死：长得像的不算数。
    expect(isTimeoutReapReason(TASK_TIMEOUT_REAP_REASON)).toBe(true);
    expect(isTimeoutReapReason(`${TASK_TIMEOUT_REAP_REASON}（driver 代发）`)).toBe(false);
    expect(isTimeoutReapReason(`【收尸】${TASK_TIMEOUT_REAP_REASON}`)).toBe(false);
    expect(isTimeoutReapReason('硬超时到点仍未结算，兜底巡检强制收尾 ')).toBe(false);
    expect(isTimeoutReapReason('idle_timeout')).toBe(false);
    expect(isTimeoutReapReason(undefined)).toBe(false);

    // 传输层同一条边界：带「长得像收尸」原因的人为 abort ⇒ 照旧 cancelled / aborted。
    const controller = new AbortController();
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(
      transport.spawn('你好', { signal: controller.signal, timeoutMs: 600_000 })
    );
    await waitFor(() => fake.calls.length === 1);
    controller.abort(`${TASK_TIMEOUT_REAP_REASON}（附注：driver 代发）`);
    const events = await pumping;

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'aborted' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('cancelled');
    // 墙钟虽已武装（timeoutMs 给了 600_000）但**未到点也未触发**：人为停止不许把 wall 记成 f
    //   （wall=f 是「墙钟到点」的账本事实，记了就是把超时事故栽给手动停止）。reason 如实是 aborted。
    expect(chain.timers).toBe('idle=0;wall=a;call=a;reason=aborted');
  });

  test('拉起失败 ⇒ cat=spawn_failed（进程压根没起来，不与「起来后崩了」混）', async () => {
    const throwing = (): never => {
      throw new Error('spawn stub-bin ENOENT');
    };
    const transport = createCliTransport(createClaudeAdapter(), { factory: throwing });

    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'spawn_failed' });
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('spawn_failed');
    expect(chain.exit).toBeNull();
  });

  test('绝对到期时刻（timeoutDeadlineAt）：墙钟按那个时刻到点，不从 spawn 另起算', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    // timeoutMs 给一分钟（照旧口径会等一分钟），绝对到期时刻给 20ms 后 ⇒ 20ms 就该到点。
    const deadlineAt = Date.now() + 20;
    const startedAt = Date.now();
    const events = await collect(
      transport.spawn('你好', { timeoutMs: 60_000, timeoutDeadlineAt: deadlineAt })
    );

    expect(events.map((event) => event.type)).toEqual(['error']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
    // 到点时刻落在绝对到期时刻附近（不是 spawn + timeoutMs）。
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    const chain = chainOf(events[0] as TransportEvent);
    expect(chain.cat).toBe('timeout');
  });
});

// ============================================================================
// 6. 真机杀树（真实 child_process）
// ============================================================================

describe('真机：杀进程树（孙进程必须一起死）', () => {
  const isPosix = process.platform !== 'win32';

  (isPosix ? test : test.skip)(
    '取消后孙进程被一并终止（只杀直接子进程会留下孤儿）',
    async () => {
      const pidFile = path.join(os.tmpdir(), `stratix-killtree-${process.pid}.pid`);
      const factory = createNodeProcessFactory();
      const controller = new AbortController();

      // shell 自己拉一个 sleep 孙进程，然后把孙进程 pid 写文件。
      const handle = factory(
        '/bin/sh',
        ['-c', `sleep 30 & echo $! > ${pidFile}; wait`],
        {}
      );

      const grandchildPid = await waitForPidFile(pidFile);
      expect(grandchildPid).toBeGreaterThan(0);
      expect(isAlive(grandchildPid)).toBe(true);

      handle.killTree('SIGTERM');

      // 等信号送达（进程回收有延迟，轮询一小会儿）。
      await waitFor(() => !isAlive(grandchildPid), 3000);

      expect(isAlive(grandchildPid)).toBe(false);
      expect(controller.signal.aborted).toBe(false); // 取消信号与杀树是两回事
      fs.rmSync(pidFile, { force: true });
    },
    15000
  );
});

// ============================================================================
// 小工具
// ============================================================================

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 读 pid 文件里的孙进程 pid。 */
async function waitForPidFile(file: string): Promise<number> {
  let pid = 0;
  await waitFor(() => {
    if (!fs.existsSync(file)) return false;
    const text = fs.readFileSync(file, 'utf-8').trim();
    pid = Number(text);
    return Number.isFinite(pid) && pid > 0;
  });
  return pid;
}

/** 进程还活着吗（signal 0 只做存在性检查，不真的发信号）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
