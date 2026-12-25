/**
 * 守卫测试：**静默思考期宽限**（@since task_1798219418614_44 · R2 · 续 task_1798216534317_33）。
 *
 * ============ 钉住的几条 ============
 *   ① 思考期内（首个真实输出还没到）⇒ idle 看门狗**不计时** ⇒ 静默 15 分钟**不判死**
 *      （模型在读源码摸底，那段静默不是「挂死」）；
 *   ② 思考期**绝对有界**：上限到点仍无输出 ⇒ 按既有口径**立即裁决**
 *      （真挂死照旧收尸 —— 判死能力从不让渡）；
 *   ③ 首个真实输出一到 ⇒ 思考期**立即结束** ⇒ idle 窗口从**那一刻**起算
 *      （摸底期的静默不占产出后的静默预算）；
 *   ④ **新键缺省不传 ⇒ 既有判死行为逐字不变**（用既有夹具回归：无 thinkingGraceMs 时，
 *      idle 窗口到点照杀、回执形状不变）。
 *
 * 手法：假工厂 + fake timers（确定性时序，不真起进程树）。
 * why 数字取真机口径：思考期缺省 900s（15 分钟，DEFAULT_THINKING_GRACE_MS）、
 *   idle 窗口取 180s（生产缺省档）—— 用真机量级钉住「思考期内不判死」这条口径。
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

/** 生产缺省：思考期上限 15 分钟（DEFAULT_THINKING_GRACE_MS）。 */
const THINKING_CAP_MS = 900_000;
/** 生产缺省档的 idle 窗口（180s）。 */
const IDLE_WINDOW_MS = 180_000;

describe('runtime：静默思考期 —— 模型在想 ≠ 挂死', () => {
  test('① 思考期内静默 15 分钟不判死（idle 窗不计时）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424280 });
    const checks: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('摸底中（还没吐流式输出）', {
        timeoutMs: 3_600_000,
        idleTimeoutMs: IDLE_WINDOW_MS,
        thinkingGraceMs: THINKING_CAP_MS,
        onIdleCheck: (info) => checks.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // idle 窗口（180s）到点：**思考期内不判死**（这一拍若按旧口径早就被收尸了）。
    await jest.advanceTimersByTimeAsync(IDLE_WINDOW_MS);
    expect(fake.kills).toEqual([]);
    expect(checks).toHaveLength(0);

    // 一直静默到思考期上限前一刻 ⇒ 仍然不判死（上限是唯一的收尸点）。
    await jest.advanceTimersByTimeAsync(THINKING_CAP_MS - IDLE_WINDOW_MS - 1);
    expect(fake.kills).toEqual([]);
    expect(checks).toHaveLength(0);

    // 收尾（让事件流 settle；上限到点后的裁决由 ② 单独钉）。
    await jest.advanceTimersByTimeAsync(1);
    await pumping;
  });

  test('② 思考期上限到点仍无输出 ⇒ 按既有口径立即裁决（真挂死照旧收尸）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424281 });
    const checks: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('摸底到上限还是没输出', {
        timeoutMs: 3_600_000,
        idleTimeoutMs: IDLE_WINDOW_MS,
        thinkingGraceMs: THINKING_CAP_MS,
        onIdleCheck: (info) => checks.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 思考期上限到点（900s）⇒ **立即**裁决（不再等一个 idle 窗口）。
    await jest.advanceTimersByTimeAsync(THINKING_CAP_MS);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('③ 首个真实输出一到 ⇒ 思考期结束，idle 窗口从那一刻起算', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424282 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('先想后说', {
        timeoutMs: 3_600_000,
        idleTimeoutMs: 30,
        thinkingGraceMs: THINKING_CAP_MS,
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 摸底期（thinkingGraceMs 内）静默不计时：连 idle 窗口都过了也不判死。
    await jest.advanceTimersByTimeAsync(100);
    expect(fake.kills).toEqual([]);

    // 首个真实输出（任何非空 stdout 行）⇒ 思考期结束。
    await jest.advanceTimersByTimeAsync(10);
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    // 之后的静默按**既有** idle 窗口判死（30ms 后到点）—— 思考期不再生效。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('④ 新键缺省不传 ⇒ 既有判死行为逐字不变（既有夹具回归）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424283 });
    const checks: IdleCheckInfo[] = [];
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: deadTree,
    });

    // 注意：**不带** thinkingGraceMs（传输层缺省 = 不启用）。
    const events = await collect(
      transport.spawn('没配思考期', {
        timeoutMs: 5_000,
        idleTimeoutMs: 25,
        onIdleCheck: (info) => checks.push(info),
      })
    );

    expect(fake.kills).toEqual(['SIGTERM']);
    expect(events[0]).toMatchObject({ type: 'error', code: 'idle_timeout' });
    // 回执形状与本单之前逐字一致（没有 warming / 没有思考期相关段）。
    expect(checks[0]?.warming).toBeUndefined();
    expect(checks[0]?.action).toBe('kill');
  });
});
