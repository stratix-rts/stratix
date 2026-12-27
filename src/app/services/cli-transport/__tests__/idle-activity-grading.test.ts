/**
 * 单测：空闲看门狗的**活性分级 + 豁免顺延上限**，以及**进程树收割**（@since task_1797427668153_26 · R2 返修）。
 *
 * 背景（真机证据：G2 canary task_1797417852282_1）：
 *   - 90s 预期实跑 **364s** ⇒ `sleep 600` 被当成「活着的子代理」，看门狗每拍都顺延；
 *   - 判死后 `sleep 600` 残留 pid 2620262 ⇒ 只能靠父会话手工 kill（组信号打不到它）。
 *
 * 本文件钉住三条：
 *   ① 挂起型子进程（`sleep` 一类）**不算活性证据** ⇒ 不豁免顺延，到点照杀；
 *   ② 豁免顺延有上限（连续 ≤2 次 / 顺延总时长 ≤ 窗口 × 2，取更严者）⇒ 超限强收；
 *   ③ 判死后**进程组零残留**（含脱离进程组的孙进程 —— 组信号打不到，只能逐个点名）。
 *
 * 夹具：①③ 用**真子进程**（`sleep` / `setsid sleep`）；②用假工厂 + 分级快照（确定性时序）。
 */

import { spawn } from 'child_process';

import { createClaudeAdapter } from '../adapters/claude';
import { createNodeProcessFactory } from '../node-process';
import { createProcChildProcessActivityProbe } from '../proc-activity';
import { isProcessAlive, PROC_ROOT } from '../proc-fs';
import { reapProcessTree, type ReapReport } from '../proc-reaper';
import { createCliTransport } from '../runtime';
import type { ChildProcessActivityProbe, ProcessFactory } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等子进程真正起来（uv_spawn 是异步的 —— 不等就有可能 /proc 里还没这一条）。 */
function waitSpawned(child: {
  once(event: 'spawn' | 'error', cb: (...args: never[]) => void): unknown;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', ((error: Error) => reject(error)) as (...args: never[]) => void);
  });
}

/**
 * 微任务冲刷：把 promise 链推到下一个「真正在等外部事件」的挂起点。
 * why 不用 delay：假定时器开着时 setTimeout 永远不来；promise 的微任务不被假定时器接管。
 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers();
});

// ============================================================================
// ① 活性分级：挂起型子进程不算活性证据
// ============================================================================

// /proc 仅 Linux：真 probe（活性分级 / ppid 树点名 / 端到端真工厂）在非 Linux 交 null，相关断言只在 Linux 跑。
const onLinux = process.platform === 'linux';

describe('proc-activity：活性分级（挂起型子进程不算活性证据）', () => {
  (onLinux ? test : test.skip)('真 `sleep 30` 子进程：activeChildren 数到它，但 productiveChildren 不算它', async () => {
    const probe = createProcChildProcessActivityProbe();
    const before = probe(process.pid);
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    await waitSpawned(child);
    try {
      const during = probe(process.pid);
      expect(during?.rootAlive).toBe(true);
      // 原始口径：**活着的直接子进程**照旧数到它（既有守卫钉着的语义不动）。
      expect(during!.activeChildren).toBe((before?.activeChildren ?? 0) + 1);
      // 分级口径：挂起型（sleep 命中词表）**不算活性证据** ⇒ 产出型计数不变。
      expect(during!.productiveChildren).toBe(before?.productiveChildren ?? 0);
      expect(during!.suspendedChildren).toBe((before?.suspendedChildren ?? 0) + 1);
    } finally {
      child.kill('SIGKILL');
    }
  });

  (onLinux ? test : test.skip)('产出型子进程（烧 CPU 的 `yes`）：productiveChildren 数到它', async () => {
    const probe = createProcChildProcessActivityProbe();
    const before = probe(process.pid);
    // `yes > /dev/null` 持续烧 CPU ⇒ 不是挂起型（词表没命中，CPU 时间也不是 0）。
    const child = spawn('sh', ['-c', 'exec yes > /dev/null'], { stdio: 'ignore' });
    await waitSpawned(child);
    try {
      await delay(50); // 给它烧上 CPU（CPU 时间的刻度是 10ms）
      const during = probe(process.pid);
      expect(during!.activeChildren).toBe((before?.activeChildren ?? 0) + 1);
      expect(during!.productiveChildren).toBe((before?.productiveChildren ?? 0) + 1);
      expect(during!.suspendedChildren).toBe(before?.suspendedChildren ?? 0);
    } finally {
      child.kill('SIGKILL');
    }
  });
});

/**
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这几条用例钉的是**豁免机制本身**
 *   （分级判定 / 连豁上限），所以夹具必须先产出一行，让硬顶不生效、现行语义**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

describe('runtime：分级快照里挂起型子进程不豁免顺延', () => {
  test('分级快照（产出型 0 / 挂起型 1）：到点照杀，不顺延', async () => {
    // 快照形状 = 真探测口对 `sleep 600` 的回答：主进程活着、名下有个挂起型子进程。
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 0,
      suspendedChildren: 1,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424250 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    const events = await collect(
      transport.spawn('挂起型子进程冒充活子代理', { timeoutMs: 5_000, idleTimeoutMs: 25 })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('分级缺席（老探测口形状）：既有口径逐字不变 —— 仍豁免顺延', async () => {
    // 边界钉子：`productiveChildren` 缺席 ⇒ 看门狗沿用 activeChildren（既有守卫不动）。
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 1 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424251 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(transport.spawn('老探测口', { timeoutMs: 5_000, idleTimeoutMs: 30 }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 仍是豁免顺延）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(30); // 第一个整窗：豁免
    expect(fake.kills).toEqual([]);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    await pumping;
  });
});

// ============================================================================
// ② 豁免顺延上限
// ============================================================================

describe('runtime：豁免顺延上限（连续 ≤2 次 / 顺延总时长 ≤ 窗口 × 2）', () => {
  test('R2：分级快照一直有产出型子进程 ⇒ 连豁到顶也顺延，扛到墙钟兜底', async () => {
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      suspendedChildren: 0,
    });
    // R2（task_1798363695469_36）：活跃子进程在场 ⇒ 静默超帽（连豁上限 / 静默预算）
    //   一律顺延不收尸 —— 唯一兜底是 spawn 的 timeoutMs 墙钟。连豁上限的「无子进程
    //   形态照样第 3 拍强收」由 idle-lane-budget / busy-deferral ⑧ 钉死。
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424252 });
    const lines: string[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      logger: (line) => lines.push(line),
    });

    jest.useFakeTimers();
    const timeoutMs = 240; // 墙钟上界：8 个整窗 —— 最终兜底。
    const pumping = collect(
      transport.spawn('一直有活子代理', { timeoutMs, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是连豁上限 / R2 顺延本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(60); // 前两个整窗：豁免顺延
    expect(fake.kills).toEqual([]);

    // 第 3 个整窗起连豁上限到顶：R2 起活跃子进程在场 ⇒ 顺延不收尸，一路硬扛到墙钟。
    await jest.advanceTimersByTimeAsync(180);
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(lines.some((line) => line.includes('活跃子进程在场'))).toBe(true);

    const events = await pumping;
    // 终局是墙钟兜底的 timeout，不是 idle_timeout（判死只推迟不取消）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
  });

  test('有输出活动打断：连续豁免计数归零（重新从 0 数）', async () => {
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 1,
      productiveChildren: 1,
      suspendedChildren: 0,
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424253 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('间歇出声', { timeoutMs: 5_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(60); // 连续豁免 2 次
    expect(fake.kills).toEqual([]);

    // worker 出声 ⇒ 连续性被打断（计数归零）⇒ 再豁免 2 次也不该被杀。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    fake.close(0);
    await pumping;
  });
});

// ============================================================================
// ③ 进程树收割：判死后零残留
// ============================================================================
describe('proc-reaper：判死后进程组零残留', () => {
  (onLinux ? test : test.skip)('脱离进程组的孙进程（setsid）也被逐个点名收割 ⇒ 零残留', async () => {
    // 复刻 G2 canary 的形状：孙进程 **自成一个会话**（setsid）⇒ 组信号（kill(-pgid)）打不到它，
    //   只能靠 /proc 的 ppid 树逐个点名。
    const child = spawn('sh', ['-c', 'setsid sleep 30 & echo $!; wait'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true, // 自成一个进程组（复刻生产：spawn 时 detached）
    });
    const grandchildPid = await new Promise<number>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('没读到孙进程 pid')), 5_000);
      child.stdout?.on('data', (chunk: Buffer | string) => {
        buffer += chunk.toString();
        const line = (buffer.split('\n')[0] ?? '').trim();
        if (/^\d+$/.test(line)) {
          clearTimeout(timer);
          resolve(Number(line));
        }
      });
      child.once('error', reject);
    });

    // 前置断言：孙进程此刻确实活着（否则这条用例会空转 —— setsid 若 fork 过就抓错了 pid）。
    expect(isProcessAlive(PROC_ROOT, grandchildPid)).toBe(true);

    const report = await reapProcessTree(child.pid as number);

    expect(report.zeroResidue).toBe(true);
    expect(report.survivors).toBe(0);
    expect(report.descendants).toBeGreaterThanOrEqual(1);
    // 孙进程真的死了（僵尸不算活）。
    expect(isProcessAlive(PROC_ROOT, grandchildPid)).toBe(false);
  }, 20_000);

  test('收割后根进程也不在了', async () => {
    const child = spawn('sh', ['-c', 'sleep 30'], { stdio: 'ignore', detached: true });
    await waitSpawned(child);
    const rootPid = child.pid as number;

    const report = await reapProcessTree(rootPid);

    expect(report.zeroResidue).toBe(true);
    expect(isProcessAlive(PROC_ROOT, rootPid)).toBe(false);
  }, 20_000);
});

// ============================================================================
// 端到端（真进程 + 真探测口）：复刻 G2 canary 的形状
// ============================================================================

describe('端到端：静默 + 挂起型子进程 ⇒ 按时判死 + 进程组零残留', () => {
  (onLinux ? test : test.skip)('真工厂 + 真探测口：idle 到点照杀，杀完进程组零残留', async () => {
    // 真工厂（node-process.ts）拉起一只「静默且挂着挂起型子进程」的 sh：
    //   `setsid sleep 600` —— 自成会话（组信号打不到它），正是 canary 残留的那只。
    const realFactory = createNodeProcessFactory();
    const factory: ProcessFactory = (_command, _args, options) =>
      realFactory('sh', ['-c', 'setsid sleep 600 & wait'], options);
    const reaps: ReapReport[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory,
      childProcessActivityProbe: createProcChildProcessActivityProbe(),
    });

    const startedAt = Date.now();
    const events = await collect(
      transport.spawn('静默 + 挂起型子进程', {
        timeoutMs: 20_000,
        idleTimeoutMs: 1_000,
        onProcessReaped: (report) => reaps.push(report),
      })
    );

    // ① 判死：第一个 idle 整窗就杀（挂起型子进程**不算**活性证据 ⇒ 不豁免顺延）。
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    // canary 口径：90s 预期实跑 364s ⇒ 这里必须是「≈1 个空闲窗口 + 收割耗时」。
    // 阈值 2.5 个窗口（2.5s）：旧口径会一路顺延到静默预算顶（4 × 窗口 = 4s）⇒ 这条断言能抓住回归。
    expect(Date.now() - startedAt).toBeLessThan(2_500);

    // ② 收割结算：判死回执**之后**进程组零残留（含那只 setsid 的 sleep 600）。
    expect(reaps).toHaveLength(1);
    expect(reaps[0]!.zeroResidue).toBe(true);
    expect(reaps[0]!.survivors).toBe(0);
    expect(reaps[0]!.descendants).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
