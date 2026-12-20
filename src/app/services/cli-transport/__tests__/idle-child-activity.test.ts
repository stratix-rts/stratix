/**
 * 单测：空闲看门狗的「子进程活跃豁免」（@since task_1797063003098_3）。
 *
 * 背景（周报聚合任务连续两轮被 idle_timeout 误杀）：委派型 worker 委派子代理后
 *   主进程 stdout 静默等待，旧判定只看输出流 ⇒ 把「有活跃子进程的静默」当挂死杀掉。
 *   修复口径：空闲**到点时**先对主进程的进程树拍快照 ——
 *   `rootAlive && activeChildren > 0` ⇒ 有活 progeny 的静默：顺延，不杀；
 *   其余（没 pid / 探测不到 / 根已死 / 无活跃子进程）⇒ 照杀。
 *
 * 覆盖四块：
 *   1. 主进程静默但子进程活跃 → 不杀（合同指定的两条路径之一）；
 *   2. 全静默 → 到点照杀（合同指定的另一条路径，也是门禁：行为与改动前一致）；
 *   3. 缺省探测口（不注入）⇒ 恒不豁免 —— 增强**缺席**时行为与改动前逐字一致；
 *   4. 子进程退干净后的下一个周期 → 到点照杀（豁免不许变成无限续命）。
 *
 * 假 stdout 流与假工厂见 helpers/fake-process.ts（本单给它加了可选 pid 上报）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import {
  createProcChildProcessActivityProbe,
  PROC_ROOT,
} from '../proc-activity';
import type { ChildProcessActivityProbe, IdleCheckInfo } from '../transport';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

/**
 * 微任务冲刷：把 promise 链推到下一个「真正在等外部事件」的挂起点。
 * why 不用 delay / waitFor：假定时器开着时它们背后的 setTimeout 永远不来；
 *   而 promise 的微任务不被假定时器接管 —— 空转几圈必到 factory / 事件泵就位，
 *   全程不碰真实时钟（负载抖动修复：确定性时序的配套口）。
 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

afterEach(() => {
  jest.useRealTimers(); // 假定时器不外泄：/proc 真实探测那组用例依赖真时钟
});

/**
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这几条用例钉的是**豁免机制本身**
 *   （子进程活 ⇒ 顺延），所以夹具必须先产出一行，让硬顶不生效、现行豁免语义**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

describe('runtime：空闲看门狗的子进程活跃豁免（task_1797063003098_3）', () => {
  test('主进程静默但子进程活跃：超过 idle 阈值也不杀，顺延等待（合同路径①）', async () => {
    // 根活着、名下挂着 1 个「子代理」子进程 —— 快照每次都这么答。
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 1 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424242 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    // 确定性时序（负载抖动修复）：假定时器接管 idle 看门狗的 setTimeout ——
    //   判定周期由测试推进，不再与真实时钟赛跑，高负载下的取数漂移抢不了跑。
    // 断言语义逐字保留：90ms 静默（> 30ms 阈值）内零 kill；出声 + 退出 ⇒ done 收尾。
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('等子代理回报', { timeoutMs: 5_000, idleTimeoutMs: 30 }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是现行豁免语义）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 静默横跨多个 idle 周期（90ms >> 30ms）：每一次到点都被快照豁免、顺延。
    await jest.advanceTimersByTimeAsync(90);
    expect(fake.kills).toEqual([]); // 一次都没杀

    // 子进程退干净 + 主进程出声 ⇒ 正常收尾，仍然是 done 不是 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events = await pumping;

    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('全静默：到点照杀，错误码与文案与改动前逐字一致（合同路径② · 门禁钉子）', async () => {
    // 根活着但没有子进程 —— 这就是「真静默」，必须按时杀。
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424243 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    const events = await collect(transport.spawn('真挂死', { timeoutMs: 5_000, idleTimeoutMs: 25 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'idle_timeout',
      message: '连续 25ms 无输出，已终止进程',
    });
  });

  test('缺省探测口（不注入）：快照答「根已死」⇒ 不豁免，照杀（增强缺席 = 零行为变更）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424244 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('没有探测口', { timeoutMs: 5_000, idleTimeoutMs: 25 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('句柄没带 pid：无法取证 ⇒ 照杀（fail closed，不猜）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 3 });
    const fake = createFakeProcessFactory({ autoClose: false }); // 不传 pid
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    const events = await collect(transport.spawn('没有 pid', { timeoutMs: 5_000, idleTimeoutMs: 25 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('子进程退干净：下一个 idle 周期到点照杀（豁免不是无限续命）', async () => {
    let children = 2;
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: children });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424245 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    // 确定性时序（负载抖动修复）：同合同路径① —— 看门狗的判定周期由假时钟推进，
    //   「顺延两拍放行 → 子进程归零后下一拍必杀」不再取决于真实调度快慢。
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('子代理收工', { timeoutMs: 5_000, idleTimeoutMs: 30 }));
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    await jest.advanceTimersByTimeAsync(70); // 前两个周期有子进程 ⇒ 顺延
    expect(fake.kills).toEqual([]);

    children = 0; // 子代理全部退出，主进程继续静默
    await jest.advanceTimersByTimeAsync(30); // 下一个周期必须杀
    expect(fake.kills).toEqual(['SIGTERM']);
    const events = await pumping;

    // 终局是 idle_timeout（前面那条 assistant 产出事件在它之前 —— 产出计数正是它顶掉硬顶的原因）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('探测口抛错：按「真静默」照杀（fail closed，绝不因探测挂掉而漏杀）', async () => {
    const probe: ChildProcessActivityProbe = () => {
      throw new Error('/proc 爆了');
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424246 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    const events = await collect(transport.spawn('探测口坏', { timeoutMs: 5_000, idleTimeoutMs: 25 }));

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// /proc 仅 Linux 存在（部署口径写死，其余平台探测口交 null）：真快照断言只在 Linux 跑。
const onLinux = process.platform === 'linux';

describe('proc-activity：/proc 进程树快照（真实实现）', () => {
  (onLinux ? test : test.skip)('对着本测试进程自己拍快照：根活着、无子进程（jest 主进程没有孩子）', () => {
    const probe = createProcChildProcessActivityProbe();
    const snapshot = probe(process.pid);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.rootAlive).toBe(true);
    expect(snapshot?.activeChildren).toBe(0);
  });

  (onLinux ? test : test.skip)('对不存在的 pid：根已死 ⇒ 不豁免（照杀口径）', () => {
    const probe = createProcChildProcessActivityProbe();
    const snapshot = probe(4_000_000_000); // pid 上限内的空号
    expect(snapshot).toEqual({ rootAlive: false, activeChildren: 0 });
  });

  test('非 Linux 平台：探测不了 ⇒ null（合同：仅 Linux 本机部署）', () => {
    // 不 monkey-patch process.platform（污染全局）：直接验证「非法 pid 同样交 null」
    // 的 fail-closed 形状 —— 真平台分派在生产只可能是 linux（部署口径写死）。
    const probe = createProcChildProcessActivityProbe();
    expect(probe(0)).toBeNull();
    expect(probe(-1)).toBeNull();
    expect(probe(Number.NaN)).toBeNull();
  });

  (onLinux ? test : test.skip)('活子进程计数：spawn 一只 sleep 子进程后快照立刻数到它，退出后归零', async () => {
    const { spawn } = await import('child_process');
    const child = spawn('sleep', ['0.4'], { stdio: 'ignore' });
    // 等进程真正起来（uv_spawn 是异步的 —— 不等就有可能 /proc 里还没这一条）。
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error) => reject(error));
    });
    const probe = createProcChildProcessActivityProbe();
    try {
      const during = probe(process.pid);
      expect(during?.rootAlive).toBe(true);
      expect(during?.activeChildren).toBeGreaterThanOrEqual(1);
    } finally {
      child.kill('SIGKILL');
    }
    // 子进程退出并收割后，同一把探测口必须数到 0（僵尸不数 —— 否则会放宽门禁）。
    await new Promise((resolve) => child.once('exit', resolve));
    await waitFor(() => probe(process.pid)?.activeChildren === 0, 2000);
    expect(probe(process.pid)?.activeChildren).toBe(0);
    expect(PROC_ROOT).toBe('/proc');
  });
});

// ============================================================================
// 空闲看门狗的取证回执（@since task_1797232279463_33）
// ============================================================================

/**
 * why 需要（真机事故 2026-12-14 14:38–15:05，task_1797229384787_24）：
 *   看门狗的裁决此前只落在传输层日志行里 —— 任务会话面（task_run session）**看不到**它
 *   ⇒ 运维在会话面只看得到「零会话事件」，分不清「worker 在等子代理」与「worker 挂死」
 *   ⇒ 干着活看起来像挂死。
 * 口径：**只报事实，不改裁决** —— 钩子抛错被 runtime 吞掉（观测坏了绝不能把看门狗带崩）。
 */
describe('runtime：空闲看门狗的取证回执钩子 onIdleCheck（task_1797232279463_33）', () => {
  test('豁免顺延 ⇒ 回执 action=exempt，带静默时长与活跃子进程数', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 1 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424245 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });
    const receipts: IdleCheckInfo[] = [];
    // 确定性时序（负载抖动修复）：首个判定周期由假时钟推进到点 ——
    //   回执的内容与顺序不再看真实调度脸色（30ms 窗口在重负载下会被取数漂移挤爆）。
    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('等子代理', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 回执仍是 exempt）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(25); // 首个 idle 周期到点

    expect(receipts).toHaveLength(1); // 恰好一次到点裁决（预算 4 × 25ms 未到顶）

    expect(receipts[0]).toMatchObject({
      pid: 424245,
      rootAlive: true,
      activeChildren: 1,
      action: 'exempt',
    });
    // 静默时长 = 看门狗的计时基准（距最近一次输出活动）。
    expect(receipts[0]!.silenceMs).toBeGreaterThanOrEqual(25);

    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    await pumping;
  });

  test('真静默判死 ⇒ 回执 action=kill；钩子抛错**不改裁决**（照杀）', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 0 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424246 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });
    const receipts: IdleCheckInfo[] = [];
    const events = await collect(
      transport.spawn('真挂死', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        onIdleCheck: (info) => {
          receipts.push(info);
          throw new Error('观测钩子坏了');
        },
      })
    );

    expect(receipts[0]).toMatchObject({ action: 'kill', rootAlive: true, activeChildren: 0 });
    // 钩子抛错不许改裁决：仍然照杀。
    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});
