/**
 * 守卫测试：**空闲看门狗只认有信息量的输出**（@since task_1798406627999_3）。
 *
 * ============ 钉住的（验收 §1 / §2）============
 *   ① **仅进度点 / 纯标点的输出不续 idle 窗** ⇒ 静默跑满一个 idle 窗口 ⇒ 判 `idle_timeout`
 *      （判死时刻 = 拉起时刻 + idle 窗，**不是**「最后一个进度点 + idle 窗」——
 *       差这一点就是事故形态：task_1798396193931_7 靠 348 字符进度点续命近 2 小时）；
 *   ② **含字母的输出照旧续 idle 窗**（行为逐字不变）：判死时刻 = 最后一次输出 + idle 窗。
 *
 * 手法：真 runtime + 假进程工厂 + fake timers（判死时刻逐毫秒钉住，不真起进程树）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { ChildProcessActivityProbe } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

/** 一个「活着但名下没有产出型子进程」的进程树快照（探活会判死 ⇒ 静默即真挂死）。 */
const deadTree: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 0,
});

/** 一行**只有进度点**的 claude 事件（正文是 "."）—— 事故形态的输出块。 */
const PROGRESS_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '.' }] },
});

/** 一行**有信息量**的 claude 事件（对照组）。 */
const INFORMATIVE_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

afterEach(() => {
  jest.useRealTimers();
});

describe('runtime：空闲看门狗只认有信息量的输出（task_1798406627999_3）', () => {
  test('① 仅进度点的输出不续 idle 窗 ⇒ 静默跑满一个窗口即判 idle_timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424290 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('只吐进度点', {
        timeoutMs: 60_000,
        idleTimeoutMs: 100,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // —— 进度点在 t=10ms 到（真机是每 3 分钟一个）。
    await jest.advanceTimersByTimeAsync(10);
    fake.pushStdout(PROGRESS_LINE);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    // —— 这个进度点**照旧上送成 message 事件**（上层看得到它，只是它不算活性证据）。
    //    先把事件流收下来（收流本身不消费时间）。
    // —— idle 窗**没有被这个进度点续**：t=90 还没到点，t=100（拉起 + idle 窗）照杀。
    await jest.advanceTimersByTimeAsync(80);
    expect(fake.kills).toEqual([]);
    await jest.advanceTimersByTimeAsync(10);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events = await pumping;
    // —— 终局是 idle_timeout（不是墙钟 timeout：墙钟给的是 60s，测试只跑了 100ms）。
    expect(events.find((event) => event.type === 'error')).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
    });
    // —— 进度点确实以普通消息的形状上送了（判据只排它「不算活性」，不改事件面）。
    expect(events.some((event) => event.type === 'message' && event.text === '.')).toBe(true);
  });

  test('② 含字母的输出照旧续 idle 窗（判死时刻 = 最后一次输出 + idle 窗）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424291 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('正常输出', {
        timeoutMs: 60_000,
        idleTimeoutMs: 100,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    await jest.advanceTimersByTimeAsync(10);
    fake.pushStdout(INFORMATIVE_LINE);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    // —— t=100（拉起 + idle 窗）：**没杀**（窗口被这条真输出续了 ⇒ 既有行为逐字不变）。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]);
    // —— t=110（最后一次输出 + idle 窗）⇒ 到点照杀。
    await jest.advanceTimersByTimeAsync(20);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events = await pumping;
    expect(events.find((event) => event.type === 'error')).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
    });
  });
});
