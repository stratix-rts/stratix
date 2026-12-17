/**
 * 守卫测试：**冷启动宽限窗**（@since task_1797483518554_3 · mission_1797470201593_128）。
 *
 * ============ 钉住的几条（brief §2 D2）============
 *   ① 冷启动窗内（首 token 还没出来）⇒ 看门狗**不判死**（「挂载中 ≠ 死亡」）；
 *   ② 窗是**绝对有界**的 ⇒ 窗一过，看门狗口径原样恢复（真挂死照样收尸）；
 *   ③ 首 token 一到 ⇒ 宽限立即失效（后续按既有 idle 窗口判）；
 *   ④ **没配宽限 ⇒ 行为逐字不变**（非千问车道的门禁钉子）；
 *   ⑤ 「warming」只是**显示语义**（日志 / 回执字段）—— 不新增任务相位取值。
 *
 * 手法：假工厂 + fake timers（确定性时序，不真起进程树）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { ChildProcessActivityProbe, IdleCheckInfo } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers();
});

/** 一个「活着但名下没有产出型子进程」的进程树快照（探活会判死 ⇒ 静默即真挂死）。 */
const deadTree: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 0,
});

describe('runtime：冷启动宽限窗 —— 挂载中 ≠ 死亡', () => {
  test('① 冷启动窗内到点：不杀（顺延到宽限窗末尾），回执带 warming', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
    const checks: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('挂载中（还没出首 token）', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        coldStartGraceMs: 200,
        onIdleCheck: (info) => checks.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 第一个整窗到点：还在宽限窗内 ⇒ **不杀**。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);
    expect(checks).toHaveLength(1);
    // 「warming」只是显示语义：回执带这个标记 + 宽限窗剩余时长。
    expect(checks[0]).toMatchObject({ action: 'exempt', warming: true });
    expect(checks[0]?.coldStartRemainingMs).toBeGreaterThan(0);

    // 窗内继续静默也不杀（顺延是整窗重启，不清静默记账）。
    await jest.advanceTimersByTimeAsync(100);
    expect(fake.kills).toEqual([]);

    // ② 宽限窗是绝对有界的：窗一过 ⇒ 判死口径原样恢复（真挂死照样收尸）。
    await jest.advanceTimersByTimeAsync(100);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('③ 首 token 一到 ⇒ 宽限立即失效（按既有 idle 窗口判，不因宽限多活）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('出了首 token 就安静了', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        coldStartGraceMs: 5_000,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 首 token 来了（宽限就此结束）。
    await jest.advanceTimersByTimeAsync(10);
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    // 之后的静默按**既有** idle 窗口判死（30ms 后到点）—— 宽限不再生效。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('④ 没配宽限 ⇒ 行为逐字不变（第一个整窗到点照杀；无 warming 回执）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
    const checks: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    const events = await collect(
      transport.spawn('没配宽限', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        onIdleCheck: (info) => checks.push(info),
      })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    // 没有宽限 ⇒ 回执里**没有** warming 段（字段形状与本单之前逐字一致）。
    expect(checks[0]?.warming).toBeUndefined();
  });
});
