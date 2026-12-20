/**
 * 回归测试：派单泵空闲强收**封顶感知 CPU 活性**（@since task_1797725358178_24 · mission_1797697567109_16）。
 *
 * 背景（实证 task_1797695801906_4）：dsh worker 前台跑全量 jest（约 25 分钟静默）被
 *   空闲看门狗按 idle_timeout 判死 —— 输出流静默 ≠ 挂死。源码缺口：`busyDescendants`
 *   （子树里两拍 CPU 时间有增长的进程数）此前只用于判活证据与日志，**不参与封顶裁决**
 *   ⇒ 一棵 CPU 活跃的忙树照样被强收。
 *
 * 修复口径（runtime.ts onIdleDeadline 的「忙树顺延」）：两体制封顶到顶**且当拍快照
 *   busyDescendants > 0** ⇒ 本拍不收尸、豁免记账照旧、下一拍重新裁决。
 *   红线（本文件逐条钉死）：
 *     - 真静默（busy=0 且探活失败）按时杀，第一拍就杀；
 *     - busy=0 时既有封顶行为逐字不变（封顶到顶照旧收尸）；
 *     - 忙树顺延不是免死金牌：下一拍 busy 回 0 照样收尸；
 *     - 绝对上界不动：spawn 的 timeoutMs 墙钟兜底照样 terminate —— 判死只推迟不取消。
 *
 * 手法与 idle-silence-budget / idle-liveness-probe 同源：假工厂 + 注入桩探测口 +
 *   jest fake timers（短窗把分钟级口径压进 jest 预算，确定性时序不碰真实时钟）。
 */

import { createClaudeAdapter } from '../services/cli-transport/adapters/claude';
import {
  createCliTransport,
  IDLE_EXEMPTION_SILENCE_FACTOR,
} from '../services/cli-transport/runtime';
import type {
  ChildProcessActivityProbe,
  CliStatusLivenessProbe,
  SessionEventLivenessProbe,
  TransportEvent,
} from '../services/cli-transport/transport';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers();
});

/**
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；本文件钉的是**忙树顺延**（子树在烧 CPU
 *   ⇒ 顺延）与**真挂死按时杀**（探活失败 ⇒ 第一拍收尸），所以夹具必须先产出一行，
 *   让硬顶不生效、下面这些用例钉的语义**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

describe('runtime：忙树顺延 —— 强收封顶感知 CPU 活性（task_1797725358178_24）', () => {
  test('① 长命令存活：封顶全到顶 + busyDescendants>0 ⇒ 不判死，顺延继续', async () => {
    const lines: string[] = [];
    // 分级快照在手（productiveChildren 在场），子树里恒有 1 个正在烧 CPU 的后代。
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      busyDescendants: 1,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      logger: (line) => lines.push(line),
    });

    const windowMs = 30;
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('忙树长跑', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是忙树顺延 / 探活判死本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 连跑 10 个整窗（300ms）：顺延上限（2×窗=60ms）、连豁上限（2 次）、静默预算
    //   （4×窗=120ms）早在第 2~4 拍就全部到顶 —— busyDescendants>0 ⇒ 每一拍忙树顺延。
    await jest.advanceTimersByTimeAsync(windowMs * 10);
    expect(fake.kills).toEqual([]);

    // 走的确实是「忙树顺延」路径（封顶到顶后的拍子），不是没进过豁免裁决。
    expect(lines.filter((line) => line.includes('忙树顺延')).length).toBeGreaterThanOrEqual(1);

    // worker 交卷 ⇒ 正常收尾，全程无 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('② 真挂死：busy=0 且探活失败 ⇒ 第一拍到点照杀（真静默按时杀，红线逐字不动）', async () => {
    // ①级判死（名下只有挂起型子进程、没人烧 CPU）；②③级全失败 ⇒ aliveBy=null ⇒ 判死。
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
      suspendedChildren: 1,
      busyDescendants: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => null;
    const cliStatusProbe: CliStatusLivenessProbe = () => ({
      processAlive: false,
      cpuAdvanced: false,
      source: 'test-cli-status',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
      cliStatusLivenessProbe: cliStatusProbe,
    });

    const windowMs = 30;
    jest.useFakeTimers();
    const startedAt = Date.now();
    const pumping = collect(transport.spawn('真挂死', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是忙树顺延 / 探活判死本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(windowMs);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    // 事件流里多了一条产出事件（夹具先产出的那行 assistant 文本）⇒ 终局事件取末尾。
    expect(events).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
    // 按时杀：死在第一个整窗到点，远早于任何封顶预算（busy=0 时忙树顺延根本不生效）。
    expect(Date.now() - startedAt).toBeLessThan(windowMs * IDLE_EXEMPTION_SILENCE_FACTOR);
  });

  test('③ busy=0 时既有封顶行为逐字不变：预算内豁免照旧、封顶到顶照旧收尸', async () => {
    const lines: string[] = [];
    // ①级探活判活（产出型子进程在场）⇒ 走豁免顺延路径；但子树没人烧 CPU（busy=0）。
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      busyDescendants: 0,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      logger: (line) => lines.push(line),
    });

    const windowMs = 30;
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('静默的真静默', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是忙树顺延 / 探活判死本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 前两拍（预算内）：既有豁免行为逐字保留，不杀。
    await jest.advanceTimersByTimeAsync(windowMs * 2);
    expect(fake.kills).toEqual([]);

    // 封顶到顶（连豁 2 次 / 顺延 ≥2×窗）：busy=0 ⇒ 忙树顺延不生效 ⇒ 照旧收尸。
    await jest.advanceTimersByTimeAsync(windowMs * 4);
    expect(fake.kills).toEqual(['SIGTERM']);
    // 死前没有走过忙树顺延（busy=0 ⇒ 该路径根本不进）。
    expect(lines.some((line) => line.includes('忙树顺延'))).toBe(false);

    const events: readonly TransportEvent[] = await pumping;
    // 事件流里多了一条产出事件（夹具先产出的那行 assistant 文本）⇒ 终局事件取末尾。
    expect(events).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('④ 下一拍重新裁决：忙树停了（busy 回 0）⇒ 封顶到顶的那拍照样收尸（不是免死金牌）', async () => {
    const lines: string[] = [];
    let busy = 1;
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      busyDescendants: busy,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424273 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      logger: (line) => lines.push(line),
    });

    const windowMs = 30;
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('忙到一半', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是忙树顺延 / 探活判死本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 第 3 拍（90ms）：连豁/顺延封顶到顶 + busy=1 ⇒ 忙树顺延，本拍不收尸。
    await jest.advanceTimersByTimeAsync(windowMs * 3);
    expect(fake.kills).toEqual([]);
    expect(lines.some((line) => line.includes('忙树顺延'))).toBe(true);

    // 下一拍起树里没人烧 CPU 了 ⇒ 封顶仍在到顶 + busy=0 ⇒ 照样收尸。
    busy = 0;
    await jest.advanceTimersByTimeAsync(windowMs * 2);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    // 事件流里多了一条产出事件（夹具先产出的那行 assistant 文本）⇒ 终局事件取末尾。
    expect(events).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('⑤ 忙树也有尽：一路忙树顺延到 timeoutMs 总时长，墙钟兜底照样 terminate', async () => {
    const lines: string[] = [];
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      busyDescendants: 1,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424274 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      logger: (line) => lines.push(line),
    });

    const windowMs = 30;
    const timeoutMs = 240; // 总时长上界：8 个整窗 —— 墙钟兜底的绝对到期时刻。
    jest.useFakeTimers();
    const startedAt = Date.now();
    const pumping = collect(transport.spawn('忙到天荒地老', { timeoutMs, idleTimeoutMs: windowMs }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是忙树顺延 / 探活判死本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 忙树顺延硬扛所有封顶（远超连豁/顺延/静默预算），但 spawn 的 timeoutMs 是绝对上界。
    await jest.advanceTimersByTimeAsync(timeoutMs + windowMs * 2);
    expect(fake.kills).toEqual(['SIGTERM']);
    // 收尸前走的是忙树顺延路径（封顶到顶仍不收尸），不是没进过豁免裁决。
    expect(lines.some((line) => line.includes('忙树顺延'))).toBe(true);

    const events: readonly TransportEvent[] = await pumping;
    // 事件流里多了一条产出事件（夹具先产出的那行 assistant 文本）⇒ 终局事件取末尾。
    expect(events).toHaveLength(2);
    // 墙钟兜底的分类是 timeout（spawn 总时长到点），不是 idle_timeout —— 判死只推迟不取消。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
    // 死亡时刻被钉在 timeoutMs 总时长上（−5ms = 计时取样偏差的容差）。
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(timeoutMs - 5);
  });
});
