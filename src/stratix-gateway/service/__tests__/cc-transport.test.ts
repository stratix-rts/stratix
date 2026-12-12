/**
 * 文件职责：CC 通道 transport 包装层的单测 —— 轻量/后台模型映射的落地 + 通道级瞬态的重试。
 * 输入：假 transport（记录每次 spawn 的入参，按脚本吐事件）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真拉 CLI —— 打桩 transport（测的是包装层，不测 cli-transport）；
 *   2. 不断言「重试一定成功」—— 重试到顶仍失败时**照旧上送失败**（既有语义）。
 */

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportPort } from '../../../app/services/task-service';

import { wrapCcTransport } from '../cc-transport';

const NOTICE_LINE =
  '[claude-code:unrecognized_model] {"model":"MiniMax-M3.1-Flash","query_source":"sdk"}';

/** 一次 spawn 的记录（入参 + 吐出来的事件）。 */
interface Call {
  readonly options: SpawnOptions | undefined;
}

/** 造一条按脚本吐事件的假 transport。 */
function fakeTransport(scripts: readonly (readonly TransportEvent[])[]): {
  readonly transport: TaskTransportPort;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;
  return {
    calls,
    transport: {
      spawn: (_prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          calls.push({ options });
          const script = scripts[Math.min(index, scripts.length - 1)];
          index += 1;
          for (const event of script) yield event;
        },
      }),
    },
  };
}

describe('CC transport 包装层：轻量/后台模型映射', () => {
  it('spawn 带主模型 ⇒ 子进程环境里三个轻量模型键都跟着主模型', async () => {
    const { transport, calls } = fakeTransport([[{ type: 'done', exitCode: 0, text: 'ok', sessionId: null }]]);
    const wrapped = wrapCcTransport(transport, { hostEnv: {} });

    const events: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { model: 'MiniMax-M3.1-Flash' })) events.push(event);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.env).toEqual({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3.1-Flash',
      ANTHROPIC_SMALL_FAST_MODEL: 'MiniMax-M3.1-Flash',
      CLAUDE_CODE_SUBAGENT_MODEL: 'MiniMax-M3.1-Flash',
    });
    expect(events.at(-1)).toMatchObject({ type: 'done' });
  });

  it('没绑主模型 ⇒ 环境一个字都不加（不猜）', async () => {
    const { transport, calls } = fakeTransport([[{ type: 'done', exitCode: 0, text: 'ok', sessionId: null }]]);
    const wrapped = wrapCcTransport(transport, { hostEnv: {} });

    for await (const _event of wrapped.spawn('干活', {})) { /* 跑完即可 */ }

    expect(calls[0]?.options?.env).toBeUndefined();
  });
});

describe('CC transport 包装层：通道级瞬态的重试', () => {
  it('失败原因只剩框架提示 ⇒ 重试一次，且**保会话续接**（第二轮带 session id）', async () => {
    const { transport, calls } = fakeTransport([
      [
        { type: 'session', sessionId: 'sess_1' },
        { type: 'error', message: NOTICE_LINE, code: 'nonzero_exit' },
      ],
      [
        { type: 'session', sessionId: 'sess_1' },
        { type: 'done', exitCode: 0, text: '接着干完了', sessionId: 'sess_1' },
      ],
    ]);
    const wrapped = wrapCcTransport(transport, { hostEnv: {} });

    const events: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', { model: 'MiniMax-M3.1-Flash' })) events.push(event);

    // 重试发生了一次（两次 spawn），第二轮带上了会话 id（--resume 由 adapter 映射）。
    expect(calls).toHaveLength(2);
    expect(calls[0]?.options?.sessionId).toBeUndefined();
    expect(calls[1]?.options?.sessionId).toBe('sess_1');
    // 上层看到的是**成功**：第一轮那条失败事件不上送（只在日志里留痕）。
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: '接着干完了' });
    // 同一会话只上送一次 session 事件。
    expect(events.filter((event) => event.type === 'session')).toHaveLength(1);
  });

  it('重试到顶仍失败 ⇒ 照旧把失败上送（既有语义不变）', async () => {
    const { transport, calls } = fakeTransport([
      [{ type: 'error', message: NOTICE_LINE, code: 'nonzero_exit' }],
    ]);
    const wrapped = wrapCcTransport(transport, { hostEnv: {}, maxChannelTransientRetries: 1 });

    const events: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', {})) events.push(event);

    expect(calls).toHaveLength(2);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
  });

  it('带别的证据的失败 ⇒ 不重试（真问题不降级）', async () => {
    const { transport, calls } = fakeTransport([
      [{ type: 'error', message: `API Error: 400\n${NOTICE_LINE}`, code: 'nonzero_exit' }],
    ]);
    const wrapped = wrapCcTransport(transport, { hostEnv: {} });

    const events: TransportEvent[] = [];
    for await (const event of wrapped.spawn('干活', {})) events.push(event);

    expect(calls).toHaveLength(1);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
  });
});
