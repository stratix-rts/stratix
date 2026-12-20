/**
 * 守卫测试：看门狗**探活**与**判死双条件**（@since task_1797480027087_12 · mission_1797470197963_122）。
 *
 * ============ 钉住的三条（brief §2 D4）============
 *   ① 静默但探活活着 ⇒ **顺延**（不杀）—— 静默 ≠ 挂死；
 *   ② 双无（输出静默 AND 探活全失败）⇒ **判死**（idle_timeout）；
 *   ③ 探活豁免**超上限** ⇒ 仍判死（防永久悬死）。
 *
 * ============ 为什么要有这一层（与 R2 活性分级互补）============
 *   R2 判「树里的子进程算不算活性证据」（sleep 600 一类挂起型不算）；
 *   本单判「这个会话此刻是不是还活着」—— 会话事件流刚写过 / CLI 自己还在烧 CPU，
 *   都是「它在干活」的正面证据 ⇒ 静默不该直接判死。
 *   但探活**只放宽一次**：豁免有上限（连续次数 + 顺延总时长），超了照样收尸。
 *
 * 手法：假工厂 + 注入探针（确定性时序，不真起进程树）。
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createClaudeAdapter } from '../adapters/claude';
import { createCliStatusLivenessProbe } from '../cli-status-liveness';
import {
  assessLiveness,
  classifyCliStatusLiveness,
  classifyProcessTreeLiveness,
  classifySessionEventLiveness,
} from '../liveness-probe';
import { createCliTransport, IDLE_EXEMPTION_MAX_CONSECUTIVE } from '../runtime';
import {
  classifyStepInSilenceWindow,
  createSessionEventLivenessProbe,
  SESSION_EVENT_STEP_TOLERANCE_MS,
} from '../session-event-liveness';
import type {
  ChildProcessActivityProbe,
  CliStatusLivenessProbe,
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
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这些用例钉的是**豁免机制本身**
 *   （探活判活 ⇒ 顺延、连豁上限 ⇒ 强收），所以夹具必须先产出一行，
 *   让硬顶不生效、现行豁免语义**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

// ============================================================================
// ① 静默但探活活着 ⇒ 顺延
// ============================================================================

describe('runtime：判死双条件 —— 静默但探活活着则顺延（不杀）', () => {
  test('会话事件流刚写过事件（②级探活判活）⇒ 到点不杀，顺延等待', async () => {
    // ①级（进程树）判「死」：主进程活着但名下只有挂起型子进程（sleep 600 一类）。
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 0,
      suspendedChildren: 1,
    });
    // ②级（会话事件流）判「活」：会话事件流刚写过（now）。
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-event',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424260 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('静默但在干活', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是**现行豁免语义**）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 第一个整窗到点：输出静默，但探活判活 ⇒ 不杀（顺延）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);

    // worker 出声 + 正常退出 ⇒ 终局是 done，不是 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('③级探活（CLI 进程还在且 CPU 在长）判活 ⇒ 同样顺延', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
    });
    const cliStatusProbe: CliStatusLivenessProbe = () => ({
      processAlive: true,
      cpuAdvanced: true,
      source: 'test-cli-status',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424261 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      cliStatusLivenessProbe: cliStatusProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('静默但还在烧 CPU', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual([]);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});

// ============================================================================
// ② 双无 ⇒ 判死
// ============================================================================

describe('runtime：判死双条件 —— 输出静默 AND 探活失败 ⇒ 判死', () => {
  test('三级探活全失败（树里没活子进程 / 事件流探不到 / CLI 进程没了）⇒ 到点照杀', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => null; // 探不到
    const cliStatusProbe: CliStatusLivenessProbe = () => ({
      processAlive: false,
      cpuAdvanced: false,
      source: 'test-cli-status',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424262 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
      cliStatusLivenessProbe: cliStatusProbe,
    });

    const events: readonly TransportEvent[] = await collect(
      transport.spawn('真挂死', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('探针全部缺席（增强缺席 = 零行为变更）⇒ 照旧照杀', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424263 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events: readonly TransportEvent[] = await collect(
      transport.spawn('没有探针', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('探针抛错 ⇒ 降级为「判不了」（算探活失败）⇒ 照杀，绝不因探针坏而漏杀', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => {
      throw new Error('会话流炸了');
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424264 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
    });

    const events: readonly TransportEvent[] = await collect(
      transport.spawn('探针炸了', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ③ 豁免超上限 ⇒ 仍判死（防永久悬死）
// ============================================================================

describe('runtime：探活豁免的上限 —— 超上限仍判死（防永久悬死）', () => {
  test('探活一直判活：连续豁免到上限后，下一次到点强收', async () => {
    const activityProbe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
      suspendedChildren: 1,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-event',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424265 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: activityProbe,
      sessionEventLivenessProbe: sessionEventProbe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('一直活着但一直静默', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是连豁上限本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 前两个整窗：探活判活 ⇒ 顺延（豁免计数 1、2）。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 第 '上限 + 1' 个整窗：豁免超上限 ⇒ 强收（不许无限续命）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    // 终局是 idle_timeout（前面那条 assistant 产出事件在它之前 —— 产出计数正是它顶掉硬顶的原因）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
    expect(IDLE_EXEMPTION_MAX_CONSECUTIVE).toBe(2);
  });
});

// ============================================================================
// 三级探活的口径单测
// ============================================================================

describe('liveness-probe：三级探活的汇总口径', () => {
  test('任一级判活 ⇒ 整体活（aliveBy 记下是哪一级）', () => {
    const assessment = assessLiveness([
      { tier: 'process-tree', verdict: 'dead', detail: '树里没有干活的后代' },
      { tier: 'session-event', verdict: 'alive', detail: '会话流刚写过' },
      { tier: 'cli-status', verdict: 'unknown', detail: 'CPU 没长' },
    ]);
    expect(assessment.verdict).toBe('alive');
    expect(assessment.aliveBy).toBe('session-event');
  });

  test('没有一级判活但有级别判死 ⇒ 整体死；全判不了 ⇒ unknown（仍算探活失败）', () => {
    expect(
      assessLiveness([
        { tier: 'process-tree', verdict: 'dead', detail: 'x' },
        { tier: 'session-event', verdict: 'unknown', detail: 'y' },
      ]).verdict
    ).toBe('dead');
    expect(
      assessLiveness([{ tier: 'cli-status', verdict: 'unknown', detail: 'z' }]).verdict
    ).toBe('unknown');
  });
});

describe('liveness-probe：逐级判定口径', () => {
  test('①进程树：挂起型子进程不算活性证据 ⇒ 判死（不放宽 R2 的门）', () => {
    expect(
      classifyProcessTreeLiveness({
        rootAlive: true,
        activeChildren: 1,
        productiveChildren: 0,
        suspendedChildren: 1,
      }).verdict
    ).toBe('dead');
    expect(
      classifyProcessTreeLiveness({
        rootAlive: true,
        activeChildren: 1,
        productiveChildren: 1,
      }).verdict
    ).toBe('alive');
    expect(classifyProcessTreeLiveness({ rootAlive: false, activeChildren: 0 }).verdict).toBe(
      'dead'
    );
    expect(classifyProcessTreeLiveness(null).verdict).toBe('unknown');
  });

  test('②会话事件流：本轮内 + 时效窗内才算活；旧事件 / 陈旧事件 / 探不到都不算', () => {
    const nowMs = 1_000_000;
    const query = { nowMs, sinceMs: nowMs - 1_000, freshnessWindowMs: 5_000 };
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: nowMs - 500, source: 's' },
        query
      ).verdict
    ).toBe('alive');
    // 上一轮的旧事件（本轮开始之前）⇒ 不冒领。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: nowMs - 10_000, source: 's' },
        query
      ).verdict
    ).toBe('dead');
    // 流在但事件陈旧（过了时效窗）⇒ 死。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: nowMs - 60_000, source: 's' },
        { nowMs, sinceMs: nowMs - 120_000, freshnessWindowMs: 5_000 }
      ).verdict
    ).toBe('dead');
    // 探不到 ⇒ 判不了（仍算探活失败）。
    expect(classifySessionEventLiveness(null, query).verdict).toBe('unknown');
  });

  test('②级「一步落在静默窗内」的两条边都带容差（@since task_1797504099445_16 · R2 返修）', () => {
    const nowMs = 1_000_000;
    const windowMs = 180_000;
    const sinceMs = nowMs - windowMs; // 第一个整窗到点：窗 = [拉起时刻, now]
    const query = { nowMs, sinceMs, freshnessWindowMs: windowMs };

    // 边一：一步落在拉起时刻**之前**几毫秒（CLI 自己写的那一步 + 进程拉起零头）⇒ 算窗内。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: sinceMs - 2, source: 's' },
        query
      ).verdict
    ).toBe('alive');
    // 边二：一步落在窗口起点之后几毫秒（静默窗边缘）⇒ 算窗内。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: sinceMs + 2, source: 's' },
        query
      ).verdict
    ).toBe('alive');
    // 出了容差 ⇒ 照旧不冒领旧事件（上一轮的事件不许算本轮的活性证据）。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: sinceMs - SESSION_EVENT_STEP_TOLERANCE_MS - 1, source: 's' },
        query
      ).verdict
    ).toBe('dead');
    // 出了容差 ⇒ 照旧判陈旧（真静默照样按时杀）。
    expect(
      classifySessionEventLiveness(
        { lastEventAtMs: sinceMs - windowMs - SESSION_EVENT_STEP_TOLERANCE_MS - 1, source: 's' },
        { nowMs: sinceMs + windowMs * 2, sinceMs, freshnessWindowMs: windowMs }
      ).verdict
    ).toBe('dead');

    // 口径的单一事实源：位置三态 + 容差缺省值（口径同 claude-transcript.ts 的 5s）。
    expect(SESSION_EVENT_STEP_TOLERANCE_MS).toBe(5_000);
    expect(
      classifyStepInSilenceWindow(sinceMs - 2, { nowMs, sinceMs, windowMs })
    ).toBe('inside');
    expect(
      classifyStepInSilenceWindow(sinceMs - SESSION_EVENT_STEP_TOLERANCE_MS - 1, {
        nowMs,
        sinceMs,
        windowMs,
      })
    ).toBe('before-round');
    expect(
      classifyStepInSilenceWindow(sinceMs + windowMs / 2, {
        nowMs: sinceMs + windowMs * 2,
        sinceMs,
        windowMs,
      })
    ).toBe('stale');
  });

  test('③CLI 状态：进程没了 ⇒ 死；还在且 CPU 在长 ⇒ 活；还在但 CPU 没长 ⇒ 判不了', () => {
    expect(
      classifyCliStatusLiveness({
        processAlive: false,
        cpuAdvanced: false,
        source: 's',
      }).verdict
    ).toBe('dead');
    expect(
      classifyCliStatusLiveness({ processAlive: true, cpuAdvanced: true, source: 's' }).verdict
    ).toBe('alive');
    expect(
      classifyCliStatusLiveness({ processAlive: true, cpuAdvanced: false, source: 's' }).verdict
    ).toBe('unknown');
    expect(classifyCliStatusLiveness(null).verdict).toBe('unknown');
  });
});

describe('探针真实实现（只读观测）', () => {
  test('③级探针：读 /proc 的进程状态；两次采样之间 CPU 变长 ⇒ cpuAdvanced', () => {
    const root = mkdtempSync(join(tmpdir(), 'stratix-liveness-status-'));
    const pid = 424266;
    mkdirSync(join(root, String(pid)), { recursive: true });
    const statPath = join(root, String(pid), 'stat');
    const writeStat = (utime: number): void => {
      writeFileSync(
        statPath,
        `${pid} (fake) S 1 ${pid} ${pid} 0 -1 4194304 100 0 0 0 ${utime} 100 0 0 20 0 1 0 5000 0`,
        'utf8'
      );
    };
    writeStat(250);
    const probe = createCliStatusLivenessProbe({ procRoot: root });
    const first = probe({ pid, nowMs: 1 });
    expect(first?.processAlive).toBe(true);
    expect(first?.cpuAdvanced).toBe(false); // 第一次采样没有「上一次」可比
    writeStat(900);
    const second = probe({ pid, nowMs: 2 });
    expect(second?.cpuAdvanced).toBe(true);
    // 没有 pid ⇒ 降级（这一级不提供证据）。
    expect(probe({ pid: undefined, nowMs: 3 })).toBeNull();
  });

  test('②级探针：会话事件流文件的最后写入时刻 = 最近事件时间（只读）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stratix-liveness-stream-'));
    const streamPath = join(dir, 'session.jsonl');
    writeFileSync(streamPath, '{}\n', 'utf8');
    const probe = createSessionEventLivenessProbe({
      resolver: () => ({ path: streamPath, source: 'test-stream', timeSource: 'mtime' }),
    });
    const nowMs = Date.now();
    const fact = probe({
      kind: 'claude-code',
      cwd: '/tmp/x',
      sessionId: 's1',
      sinceMs: nowMs - 1_000,
      freshnessWindowMs: 60_000,
      nowMs,
    });
    expect(fact).not.toBeNull();
    expect(fact?.lastEventAtMs).not.toBeNull();
    // mtime 带亚毫秒精度 ⇒ 可能比 nowMs 大零点几毫秒（断言给 1s 容差）。
    expect((fact?.lastEventAtMs ?? 0) <= nowMs + 1_000).toBe(true);
    expect((fact?.lastEventAtMs ?? 0) >= nowMs - 10_000).toBe(true);
    // 定位不到流 ⇒ 交 null（降级）。
    const missing = createSessionEventLivenessProbe({ resolver: () => null });
    expect(
      missing({
        kind: 'claude-code',
        cwd: '/tmp/x',
        sessionId: 's1',
        sinceMs: nowMs,
        freshnessWindowMs: 60_000,
        nowMs,
      })
    ).toBeNull();
  });
});
