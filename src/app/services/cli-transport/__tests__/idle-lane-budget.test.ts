/**
 * 守卫测试：**车道画像 —— 豁免顺延总时长预算**（@since task_1797493732943_7 · mission_1797493396654_6）。
 *
 * ============ 钉住的三条（brief §2 D2）============
 *   ① **缓冲型通道 + 进程树活 ⇒ 顺延不杀**：命中车道画像的 spawn 走**车道体制**
 *     （唯一封顶 = 顺延总时长预算）—— 缺省体制里第 3 拍强收的连豁上限与 4×窗静默预算
 *     都不在车道体制内生效。
 *     R2（task_1798363695469_36）叠加口径：**活跃子进程在场 ⇒ 静默超帽一律顺延**
 *     —— 车道预算到顶也不再杀有子进程的 run（唯一兜底是 spawn 的 timeoutMs 墙钟）；
 *   ② **零子进程 + 车道预算到顶仍必杀**（红线不松）：R2 只分流「有活跃子进程」一档，
 *     名下没子进程的 run 封顶到点照发 idle_timeout —— 判死只推迟不取消；
 *   ③ **无车道画像 ⇒ 缺省行为逐字节不变**：不注入 `laneIdleProfileFor`（或钩子给不出
 *     预算）时，既有豁免封顶（静默预算 4×窗 + 连豁上限 2 次 / 顺延 2×窗）原样生效 ——
 *     同一夹具在缺省体制下第 3 拍强收（与 idle-liveness-probe.test.ts 的口径互为印证）。
 *
 * 手法：假工厂 + 注入探针（确定性时序，不真起进程树）—— ①级探针给
 *   `productiveChildren: 1`（进程树判活）模拟「缓冲型通道里 CLI 树还在」的形态。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type {
  ChildProcessActivityProbe,
  IdleCheckInfo,
  SessionEventLivenessProbe,
  TransportEvent,
  WorkspaceGitActivity,
} from '../transport';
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

/**
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这条用例钉的是**缺省体制的连豁上限**
 *   （第 3 拍强收），所以夹具必须先产出一行，让硬顶不生效、连豁上限**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

// ============================================================================
// ① 车道体制：预算内顺延不杀（进程树活 + 连豁上限不再先到）
// ============================================================================

describe('runtime：车道豁免预算 —— 预算内顺延不杀', () => {
  test('进程树判活 + 大预算：跨过缺省体制的连豁上限（第 3 拍）仍不杀（R2：预算到顶也不杀有子进程的 run）', async () => {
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

    // 再跨过静默预算（4×窗 = 120ms）与车道预算（300ms）也照样不杀 ——
    //   车道体制里它不是封顶；R2 起预算到顶也不再收「有活跃子进程」的 run。
    await jest.advanceTimersByTimeAsync(210);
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
  test('零子进程 + 顺延总时长到车道预算：②级判活的静默照发 idle_timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
    // 名下**零子进程**（①级判死），活性证据只剩②级会话事件流 —— R2 只分流
    //   「有活跃子进程」一档，这一形态封顶到顶照样必杀（红线不松）。
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-events',
    });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      sessionEventLivenessProbe: sessionEventProbe,
      laneIdleProfileFor: () => 60, // 预算 = 2 × 窗口
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('预算到顶必收', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是车道预算封顶本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 第 1、2 拍：豁免记账 0ms / 30ms，都 < 60ms 预算 ⇒ 顺延。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 第 3 拍：顺延总时长 60ms ≥ 预算 60ms ⇒ 必杀（哪怕进程树判活）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    // 事件流 = 夹具产出的一行 + 终局 idle_timeout。
    expect(events).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ③ 无车道画像 ⇒ 缺省行为逐字节不变
// ============================================================================

describe('runtime：无车道画像 —— 缺省豁免封顶逐字不变', () => {
  test('零子进程 + ②级判活：缺省体制下第 3 拍强收（连豁上限 2 —— R2 不拦无子进程形态）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424272 });
    // 名下零子进程（①级判死），活性证据只剩②级会话事件流 —— R2 只分流「有活跃
    //   子进程」一档，这一形态的缺省封顶（连豁上限）逐字不变。
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-events',
    });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      sessionEventLivenessProbe: sessionEventProbe,
      // 不注入 laneIdleProfileFor —— 与本单之前完全相同的装配。
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('缺省体制口径', { timeoutMs: 60_000, idleTimeoutMs: 30 })
    );
    await spinUntil(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 连豁上限照旧生效）。
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);

    // 前两拍顺延（豁免 1、2）。
    await jest.advanceTimersByTimeAsync(60);
    expect(fake.kills).toEqual([]);

    // 第 3 拍：capApplies=true（②级判活），连豁 2 次到上限 ⇒ 强收 —— 无子进程形态
    //   的既有封顶逐字不变（有子进程的形态 R2 起一律顺延，见 ① 与 busy-deferral 套件）。
    await jest.advanceTimersByTimeAsync(30);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    // 终局是 idle_timeout（前面那条 assistant 产出事件在它之前）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });

  test('钩子给不出预算（undefined / 非法值 / 抛错）⇒ 回落缺省体制，不崩 spawn', async () => {
    // 缺省体制口径的形态：零子进程（①级判死）+ ②级判活 + 有产出 ⇒ 既有封顶照旧生效
    //   （连豁 2 次 → 第 3 拍强收）—— R2 不拦这一形态（活跃子进程不在场）。
    const probe: ChildProcessActivityProbe = () => ({
      rootAlive: true,
      activeChildren: 0,
      productiveChildren: 0,
    });
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-events',
    });
    for (const profile of [undefined, null, 0, -5, Number.NaN] as const) {
      const fake = createFakeProcessFactory({ autoClose: false, pid: 424273 });
      const transport = createCliTransport(createClaudeAdapter(), {
        factory: fake.factory,
        childProcessActivityProbe: probe,
        sessionEventLivenessProbe: sessionEventProbe,
        laneIdleProfileFor: () => profile as number | undefined,
      });
      jest.useFakeTimers();
      const pumping = collect(
        transport.spawn('非法预算回落', { timeoutMs: 5_000, idleTimeoutMs: 25 })
      );
      await spinUntil(() => fake.calls.length === 1);
      fake.pushStdout(ASSISTANT_LINE);
      await jest.advanceTimersByTimeAsync(0);
      // 缺省体制：探活判活（②级）⇒ 连豁上限（2 次）第 3 拍强收 —— 回落语义逐字不变。
      await jest.advanceTimersByTimeAsync(75);
      expect(fake.kills).toEqual(['SIGTERM']);
      const events: readonly TransportEvent[] = await pumping;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
      jest.useRealTimers();
    }

    // 钩子抛错：按「没有车道画像」处理，spawn 链照常走完。
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424274 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      sessionEventLivenessProbe: sessionEventProbe,
      laneIdleProfileFor: () => {
        throw new Error('车道表炸了');
      },
    });
    jest.useFakeTimers();
    const pumping = collect(transport.spawn('钩子炸了', { timeoutMs: 5_000, idleTimeoutMs: 25 }));
    await spinUntil(() => fake.calls.length === 1);
    fake.pushStdout(ASSISTANT_LINE);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(75);
    expect(fake.kills).toEqual(['SIGTERM']);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
  });
});

// ============================================================================
// ④ 陈旧提交分支：**转入探活裁决**，分支本身不产生 terminate
// ============================================================================

/** 工作区段（挂载任务的租约原样带下来）—— 基点 = 派单时那一个提交。 */
const WORKSPACE = {
  path: '/tmp/stratix-task-workspaces/task_stale_commit/worktree',
  branch: 'stratix/task_stale_commit',
  baseCommit: 'a'.repeat(40),
};

describe('runtime：陈旧提交分支 —— 转入探活裁决，不在分支上杀', () => {
  test('提交已陈旧：分支不产生 terminate，落入探活裁决后由探活结论裁决生死', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424275 });
    const logs: string[] = [];
    const receipts: IdleCheckInfo[] = [];
    // git 探针恒答「同一个新提交」：worker 提交过一块之后就卡住不动了 ⇒ 提交会变陈旧。
    const gitProbe = (): WorkspaceGitActivity => ({
      workspacePath: WORKSPACE.path,
      head: 'b'.repeat(40),
      baseline: WORKSPACE.baseCommit,
      hasNewCommit: true,
    });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: productiveTreeProbe, // ①级探活判活（进程树有产出型子进程）
      workspaceGitActivityProbe: () => gitProbe(),
      // 车道体制：豁免预算 300ms（远大于 4×窗 = 120ms 的陈旧门槛）——
      //   缺省体制在静默撞 4×窗时会**当场**判死 ⇒ 陈旧分支与判死会混在同一拍里，分不开；
      //   车道体制里静默预算不参与裁决 ⇒ 陈旧分支那一拍的死活只由探活结论说了算。
      laneIdleProfileFor: () => 300,
      logger: (line) => {
        logs.push(line);
      },
    });

    jest.useFakeTimers();
    const pumping = collect(
      transport.spawn('提交完就卡住', {
        timeoutMs: 60_000,
        idleTimeoutMs: 30,
        workspace: WORKSPACE,
        onIdleCheck: (info) => receipts.push(info),
      })
    );
    await spinUntil(() => fake.calls.length === 1);

    // 拍表（窗口 30ms / 陈旧门槛 = 4×窗 = 120ms / 车道预算 300ms）：
    //   t=30   第 1 拍：HEAD 相对派单基点前移 ⇒ 新提交 ⇒ 豁免顺延 + **静默窗归零**（lastOutputAt = 30）
    //   t=60   第 2 拍：静默 30ms < 120ms ⇒ 提交仍在新鲜期 ⇒ 继续豁免
    //   t=90   第 3 拍：静默 60ms < 120ms ⇒ 继续豁免
    //   t=120  第 4 拍：静默 90ms < 120ms ⇒ 继续豁免
    //   t=150  第 5 拍：静默 120ms ≥ 120ms ⇒ **提交已陈旧** ⇒ 走陈旧提交分支
    await jest.advanceTimersByTimeAsync(150);

    // —— 守卫 ①：陈旧提交分支**不产生 terminate**（此刻一刀都没砍）——
    expect(fake.kills).toEqual([]);
    expect(receipts.some((receipt) => receipt.action === 'kill')).toBe(false);

    // —— 守卫 ②：日志语义与实际行为一致 ——
    //   文案说「转入探活裁决」，不再说「按真静默收尸」（日志语义不许跑在裁决语义前面）。
    const staleLines = logs.filter((line) => line.includes('已陈旧'));
    expect(staleLines.length).toBeGreaterThanOrEqual(1);
    expect(staleLines[0]).toContain('转入探活裁决');
    expect(staleLines[0]).not.toContain('收尸');

    // —— 守卫 ③：确实**落进了探活裁决**（同一拍里陈旧日志之后跟着探活结论 + 顺延）——
    const staleIndex = logs.indexOf(staleLines[0]!);
    expect(logs.slice(staleIndex + 1).some((line) => line.includes('顺延等待'))).toBe(true);
    expect(receipts.at(-1)).toMatchObject({ action: 'exempt' });

    // —— 守卫 ④：杀的能力从不让渡，但兜底换挡 —— R2（task_1798363695469_36）起
    //   活跃子进程在场 ⇒ 各体制预算到顶也一律顺延；本形态 productiveTreeProbe 名下
    //   有产出型子进程 ⇒ 车道预算 / 静默预算 / 连豁上限全都只顺延不杀，
    //   唯一兜底是 spawn 的 timeoutMs 墙钟（终局分类 timeout，判死只推迟不取消）。
    await jest.advanceTimersByTimeAsync(60_000 - 150);
    expect(fake.kills).toEqual(['SIGTERM']);

    const events: readonly TransportEvent[] = await pumping;
    expect(events[0]).toMatchObject({ type: 'error', code: 'timeout' });
  });
});
