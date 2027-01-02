/**
 * 守卫测试：**进程树已死不得豁免 idle 超时**（@since task_1798880927734_4）。
 *
 * ============ 事故背景（实证 task_1798869883100_9）============
 *   OpenClaw 通道（缓冲型：`outputMode = 'json'`）、车道 qwen：
 *   worker 从执行起 **18 分钟零输出事件、零工作区改动**；看门狗每一拍都看到
 *   「主进程仍活 / 活跃子进程 0」——①级进程树判 **dead**（名下没有干活的后代），
 *   ②级会话事件流判 **alive** ⇒ 整轮被豁免顺延，车道预算还没到顶 ⇒ 一路续命到
 *   owner 撤单为止。owner 的收口口径：**执行体已没有工作进程时，会话事件不得给
 *   首轮零产出无限续命**。
 *
 * ============ 这一层钉住的几条 ============
 *   ① 首个输出事件未到 + 进程树**明确判死** ⇒ 会话事件不得**单独**豁免 ⇒ 收尸
 *      （idle_timeout），且回执里带**三级证据**（process-tree / session-event / cli-status）；
 *   ② 进程树**判活**（产出型子进程 / 在烧 CPU 的后代）⇒ 首输出前的思考期**照旧豁免**，
 *      既有豁免 / 车道预算 / 封顶语义逐字不变；
 *   ③ 进程树**判不了**（探测抛错 ⇒ unknown）⇒ **不是 dead** ⇒ 照旧走既有探活链
 *      （本规则只认「明确判死」，不许把「判不了」当成「死了」）；
 *   ④ 已经有输出事件 ⇒ 旧行为逐字不变（既有豁免照走）；
 *   ⑤ 车道体制（命中车道画像）**不救**这一形态 —— 事故那一轮就在车道 qwen 里。
 *
 * 手法：假工厂 + 注入探针（确定性时序，不真起进程树）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createOpenclawAdapter } from '../adapters/openclaw';
import { createCliTransport } from '../runtime';
import type {
  ChildProcessActivityProbe,
  CliStatusLivenessProbe,
  IdleCheckInfo,
  SessionEventLivenessProbe,
  TransportEvent,
} from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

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
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

/** ①级探针：主进程活着但名下**没有**干活的后代 ⇒ 进程树判**死**（事故那一拍的形状）。 */
const deadTreeProbe: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 0,
  productiveChildren: 0,
});

/** ①级探针：名下有一个**产出型**子进程 ⇒ 进程树判**活**（真在干活的形状）。 */
const aliveTreeProbe: ChildProcessActivityProbe = () => ({
  rootAlive: true,
  activeChildren: 1,
  productiveChildren: 1,
});

/** ②级探针：会话事件流刚写过事件 ⇒ ②级判**活**。 */
const aliveSessionEventProbe: SessionEventLivenessProbe = () => ({
  lastEventAtMs: Date.now(),
  source: 'test-session-events',
});

/** ③级探针：进程还在但 CPU 没长 ⇒ ③级**判不了**（unknown）。 */
const idleCliStatusProbe: CliStatusLivenessProbe = () => ({
  processAlive: true,
  cpuAdvanced: false,
  source: 'test-cli-status',
});

// ============================================================================
// ① 首个输出前 + 进程树明确判死 ⇒ 会话事件不得单独豁免 ⇒ 收尸
// ============================================================================

describe('runtime：进程树已死 + 整轮零输出 ⇒ 会话事件不得单独豁免（收尸）', () => {
  test('OpenClaw 通道（事故形状）：零输出 + 进程树 dead + ②级活 ⇒ 到点收尸，回执带三级证据', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424280 });
    const receipts: IdleCheckInfo[] = [];
    const logs: string[] = [];
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
      logger: (line) => {
        logs.push(line);
      },
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('静默且进程树已死', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 整轮零输出（OpenClaw 是缓冲型通道：stdout 到退出才解析 ⇒ 输出事件恒为 0），
    //   进程树判死，②级判活 —— 事故那一拍的形状。
    await jest.advanceTimersByTimeAsync(30);

    expect(fake.kills).toEqual(['SIGTERM']);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });

    // —— 收口回执：带**三级证据**（哪一级判活、哪一级判死、哪一级判不了）——
    const receipt = receipts.at(-1);
    expect(receipt?.action).toBe('kill');
    expect(receipt?.liveness?.tiers.map((tier) => tier.tier + '=' + tier.verdict)).toEqual([
      'process-tree=dead',
      'session-event=alive',
      'cli-status=unknown',
    ]);
    expect(receipt?.liveness?.aliveBy).toBe('session-event');

    // —— 日志留证：说清「零输出 + 进程树已死 + 会话事件不得单独豁免」——
    const killLines = logs.filter((line) => line.includes('收尸'));
    expect(killLines.length).toBeGreaterThanOrEqual(1);
    expect(killLines[0]).toContain('进程树');
    expect(killLines[0]).toContain('零输出');
  });

  test('车道体制（事故那一轮就在车道 qwen 里）⇒ 车道豁免预算不救这一形态', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424281 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
      // 车道画像命中：豁免顺延总时长预算给足（远大于窗口）——
      //   车道体制里「顺延预算没到顶」不再能把「零产出 + 进程树已死」这一形态救回来。
      laneIdleProfileFor: () => 300,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('车道体制下的零产出死树', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ② 进程树判活 ⇒ 首输出前的思考期照旧豁免
// ============================================================================

describe('runtime：进程树判活 ⇒ 首输出前的思考期照旧豁免（不误伤）', () => {
  test('产出型子进程在场 ⇒ 连过三拍都不杀（既有豁免 / 封顶语义不变）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424282 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: aliveTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('真在干活（树里有产出型子进程）', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 三拍（90ms）过去：树里有产出型子进程 ⇒ 一拍都不杀。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]);
    expect(receipts.length).toBeGreaterThanOrEqual(1);
    expect(receipts.every((receipt) => receipt.action === 'exempt')).toBe(true);

    // worker 出声 + 正常退出 ⇒ 终局是 done，不是 idle_timeout。
    fake.pushStdout(ASSISTANT_LINE);
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('子树里有正在烧 CPU 的后代（busy descendants）⇒ 同样判活，照旧豁免', async () => {
    const busyTreeProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
      busyDescendants: 1,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424283 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: busyTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('子树在烧 CPU', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]);

    fake.close(0);
    await pumping;
  });

  test('③级判活（CLI 进程此刻还在烧 CPU）⇒ 照旧豁免（②级不是唯一的活性证据）', async () => {
    // ③级判活 = 「CLI 自己还在烧 CPU」—— 那是「真在干活」（长推理 / 长请求期间
    //   stdout 一行不出、也没有子进程，但 CPU 在长；见 cli-status-liveness.ts 的口径）。
    //   这时豁免**不是**「会话事件单独兜底」⇒ 本规则不进。
    const burningCliStatusProbe: CliStatusLivenessProbe = () => ({
      processAlive: true,
      cpuAdvanced: true,
      source: 'test-cli-status',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424286 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: burningCliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('CLI 还在烧 CPU', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);

    fake.close(0);
    await pumping;
  });
});

// ============================================================================
// ③ 判不了（unknown）≠ 判死 ⇒ 照旧走既有探活链
// ============================================================================

describe('runtime：进程树判不了（unknown）⇒ 不许当成 dead', () => {
  test('①级探针抛错（探不到快照）⇒ ②级判活时照旧豁免，不进新规则', async () => {
    const throwingProbe: ChildProcessActivityProbe = () => {
      throw new Error('/proc 读不到');
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424284 });
    const transport = createCliTransport(createOpenclawAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: throwingProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('探不到进程树', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);

    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);

    fake.close(0);
    await pumping;
  });
});

// ============================================================================
// ④ 已经有输出事件 ⇒ 旧行为逐字不变
// ============================================================================

describe('runtime：已有输出事件 ⇒ 旧行为不变（会话事件仍可豁免）', () => {
  test('产出过一次之后：零产出规则不进，照旧按探活豁免顺延', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424285 });
    const receipts: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTreeProbe,
      sessionEventLivenessProbe: aliveSessionEventProbe,
      cliStatusLivenessProbe: idleCliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('先出过声再静默', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行 ⇒ 整轮产出计数 = 1 ⇒ 新规则（要求整轮零输出）不进。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);
    expect(receipts.at(-1)?.action).toBe('exempt');

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });
});
