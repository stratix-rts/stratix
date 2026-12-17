/**
 * 守卫测试：**车道画像 —— 豁免顺延总时长预算**（@since task_1797493732943_7 · mission_1797493396654_6）。
 *
 * ============ 钉住的三条（brief §2 D2）============
 *   ① **缓冲型通道 + 进程树活 ⇒ 顺延不杀**：命中车道画像的 spawn 走**车道体制**
 *     （唯一封顶 = 顺延总时长预算）—— 缺省体制里第 3 拍强收的连豁上限与 4×窗静默预算
 *     都不在车道体制内生效；预算没到顶就不杀，直到新预算上限；
 *   ② **预算到顶仍必杀**（红线不松）：车道体制的封顶到点照发 idle_timeout ——
 *     判死只推迟不取消，杀的能力从不让渡；
 *   ③ **无车道画像 ⇒ 缺省行为逐字节不变**：不注入 `laneIdleProfileFor`（或钩子给不出
 *     预算）时，既有豁免封顶（静默预算 4×窗 + 连豁上限 2 次 / 顺延 2×窗）原样生效 ——
 *     同一夹具在缺省体制下第 3 拍强收（与 idle-liveness-probe.test.ts 的口径互为印证）。
 *
 * 手法：假工厂 + 注入探针（确定性时序，不真起进程树）—— ①级探针给
 *   `productiveChildren: 1`（进程树判活）模拟「缓冲型通道里 CLI 树还在」的形态。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { ChildProcessActivityProbe, TransportEvent } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

/** ①级探针：主进程活着且有一个**干活的**子进程（进程树判活 —— 缓冲型通道的豁免形态）。 */
const productiveTreeProbe: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 1,
  productiveChildren: 1,
});

afterEach(() => {
  jest.useRealTimers();
});

// ============================================================================
// ① 车道体制：预算内顺延不杀（进程树活 + 连豁上限不再先到）
// ============================================================================

describe('runtime：车道豁免预算 —— 预算内顺延不杀', () => {
  test('进程树判活 + 大预算：跨过缺省体制的连豁上限（第 3 拍）仍不杀，直到预算上限', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe,
      // 车道画像命中：预算给足（远大于缺省体制的 2×窗 = 60ms 封顶）。
      laneIdleProfileFor: () => 300,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('缓冲型通道在等本地推理', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 缺省体制在第 3 拍（90ms）就会因连豁上限（2 次）强收；车道体制必须挺过去。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]);

    // 再跨过静默预算（4×窗 = 120ms）也照样不杀 —— 车道体制里它不是封顶。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]);

    // worker 出声 + 正常退出 ⇒ 终局是 done，不是 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });
});

// ============================================================================
// ② 预算到顶 ⇒ 仍必杀（红线不松）
// ============================================================================

describe('runtime：车道豁免预算 —— 到顶必杀', () => {
  test('顺延总时长到车道预算：哪怕探活仍判活，也照发 idle_timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe, // 进程树一直判活
      laneIdleProfileFor: () => 60, // 预算 = 2 × 窗口
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('预算到顶必收', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 第 1、2 拍：豁免记账 0ms / 30ms，都 < 60ms 预算 ⇒ 顺延。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 第 3 拍：顺延总时长 60ms ≥ 预算 60ms ⇒ 必杀（哪怕进程树判活）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ③ 无车道画像 ⇒ 缺省行为逐字节不变
// ============================================================================

describe('runtime：无车道画像 —— 缺省豁免封顶逐字不变', () => {
  test('不注入 laneIdleProfileFor：同一夹具在缺省体制下第 3 拍强收（连豁上限 2）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe,
      // 不注入 laneIdleProfileFor —— 与本单之前完全相同的装配。
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('缺省体制口径', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 前两拍顺延（豁免 1、2）。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 第 3 拍：夹具带 productiveChildren（graded）⇒ capApplies=true，连豁 2 次到上限
    //   ⇒ 强收 —— 这正是六连死的判死形态（车道体制才会把这一拍救回来，见 ①）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('钩子给不出预算（undefined / 非法值 / 抛错）⇒ 回落缺省体制，不崩 spawn', async () => {
    for (const profile of [undefined, null, 0, -5, Number.NaN] as const) {
      const fake = createFakeProcessFactory({ autoClose: false, pid: 424273 });
      const transport = createCliTransport(createClaudeAdapter(), {
        factory: fake.factory,
        childProcessActivityProbe: productiveTreeProbe,
        laneIdleProfileFor: () => profile as number | undefined,
      });
      const events: readonly TransportEvent[] = await collect(
        transport.spawn('非法预算回落', { timeoutMs: 5_000, idleTimeoutMs: 25 })
      );
      // 缺省体制：探活判活（进程树）⇒ 顺延到静默预算（4×25=100ms）才收。
      expect(fake.kills).toEqual(['SIGTERM']);
      expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    }

    // 钩子抛错：按「没有车道画像」处理，spawn 链照常走完。
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424274 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe,
      laneIdleProfileFor: () => {
        throw new Error('车道表炸了');
      },
    });
    const events: readonly TransportEvent[] = await collect(
      transport.spawn('钩子炸了', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});
