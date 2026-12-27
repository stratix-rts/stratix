/**
 * 守卫测试：**空闲看门狗的零输出硬顶**（@since task_1797807603173_21 ·
 * mission_1797807517607_21）。
 *
 * ============ 钉住的（验收 §2 / §3）============
 *   ① **零输出 + 零子进程 ⇒ 第一拍判死**（`idle_timeout`）：整轮一个输出事件都没有
 *      （`runOutputEventCount === 0`）且名下没有活跃子进程 ⇒ **不进豁免顺延**，直接收尸。
 *      实证基线 task_1797749894989_3：worker 全程零输出却因子进程存活连续顺延 4 次、
 *      烧满 40 分钟墙钟 —— 「进程还在」不等于「它在产出」；零子进程形态下硬顶必杀逐字不变。
 *      R2（task_1798363695469_36）起「零输出 + **子进程活**」改判顺延（活跃子进程是干活
 *      的直接证据）—— 该形态由 idle-busy-deferral.test.ts ⑥⑦ 钉死，本单不再钉反面；
 *   ② **有输出 + 子进程活 ⇒ 顺延**（现行豁免语义**逐字不变**）：
 *      这一轮产出过东西之后再静默，子进程活照样能顺延；
 *   ③ **车道体制不进硬顶**（对照）：缓冲型通道（千问 exec 形态缓冲 stdout 到退出才吐）
 *      的整轮输出事件恒为 0 —— 那是**正常形态**不是挂死；车道画像的豁免预算照旧生效
 *      （守卫见 idle-lane-budget.test.ts）。
 *
 * 手法：假工厂 + 注入探针（确定性时序，不真起进程树）—— 子进程活的形态用
 *   `productiveChildren: 1`（进程树判活）模拟。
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

/** ①级探针：主进程活着且有一个**干活的**子进程（进程树判活）。 */
const productiveTreeProbe: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 1,
  productiveChildren: 1,
});

/** 一行真实产出（claude 的 assistant 文本 ⇒ 适配器上送 `message` 事件 ⇒ 计入整轮产出）。 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

afterEach(() => {
  jest.useRealTimers();
});

describe('runtime：零输出硬顶（task_1797807603173_21）', () => {
  test('① 零输出 + 零子进程 ⇒ 第一拍判死（不进豁免顺延）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424280 });
    // 名下**零子进程**（①级判死 + 硬顶守卫的 evidenceChildren === 0 命中），且无②级
    //   判活证据 ⇒ 整轮零输出的静默到点直接收尸（R2 只豁免「有活跃子进程」一档）。
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('整轮零输出的 worker', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 第一个 idle 窗到点：整轮零输出且零子进程 ⇒ 硬顶判死（第一拍，零豁免）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('② 有输出 + 子进程活 ⇒ 照旧顺延（现行豁免语义逐字不变）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424281 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe,
    });

    jest.useFakeTimers();
    const seen: TransportEvent[] = [];
    const pumping = (async () => {
      for await (const event of transport.spawn('产出过东西的 worker', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
      })) {
        seen.push(event);
      }
    })();
    await spinUntil(() => fake.calls.length === 1);

    // 先产出一行（整轮产出计数 = 1 ⇒ 硬顶不生效）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);
    expect(seen.some((event) => event.type === 'message')).toBe(true);

    // 产出后连过两个 idle 窗：现行豁免语义（子进程活 ⇒ 顺延）逐字不变。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 正常收尾 ⇒ 终局是 done，不是 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    await pumping;
    expect(seen.some((event) => event.type === 'error')).toBe(false);
    expect(seen.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('③ 车道体制 + 零输出 ⇒ 不进硬顶（车道豁免预算照旧生效）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424282 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe,
      // 车道画像命中：预算给足（缓冲型通道的真实耗时 10–30 分钟）。
      laneIdleProfileFor: () => 300,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('缓冲型通道的整轮零输出', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 车道体制不进零输出硬顶 ⇒ 第一个 idle 窗照旧豁免顺延。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);

    // 收尾：正常退出。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});
