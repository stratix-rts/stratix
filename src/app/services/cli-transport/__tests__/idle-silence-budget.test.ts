/**
 * 单测：静默型 worker 超 idle_timeout_ms 必判死 —— 豁免预算（@since task_1797213020364_51）。
 *
 * 背景（事故 _29 / R1）：委派型 worker 静默等待子代理时，子进程活跃豁免（
 * task_1797063003098_3）把「有活子进程的静默」整窗顺延 —— 顺延是 `noteOutputActivity()`
 * 的整窗重启，但无输出的静默**不走**它 ⇒ 预算永不重置 ⇒ jest 这类常驻 worker 让顺延
 * 无界，`idle_timeout_ms` 名存实亡（真机：静默 60 分钟靠 wall-clock 才收尸）。
 *
 * 修复口径（runtime.ts 的 `IDLE_EXEMPTION_SILENCE_FACTOR`）：到点豁免裁决时按
 *   「当前时刻 − 最近一次输出」对账，静默累计 ≥ `idleTimeoutMs × 4` ⇒ 停止顺延，
 *   按**真静默**收尸（`terminate('idle_timeout')`，终态码不变）。预算内照旧放行。
 *   真机量级：core 缺省窗口 180s ⇒ 预算 720s（12 分钟）；短窗（50ms）压测时 200ms。
 *
 * 覆盖两块（合同两条路径）：
 *   ① 静默在预算内：多个整窗的顺延**都必须放行**（不提前判死 —— 豁免的宽限仍是真宽限）；
 *   ② 静默撞上预算（4 × idleTimeoutMs）：停止顺延、判死，终态 error{code:'idle_timeout'}。
 *
 * R2 增补（@since task_1798363695469_36）：**活跃子进程在场 ⇒ 静默超帽不判死** ——
 *   预算到顶的「必杀」只对**零子进程**形态成立（R2 只分流「有活跃子进程」一档）；
 *   有子进程的静默超帽一律顺延，唯一兜底是 spawn 的 timeoutMs 墙钟。
 *   因此 ② 的夹具改为「零子进程 + ②级判活」—— 预算机制本身（账只增不清、到顶收尸）
 *   在这一形态上逐字钉死；「有子进程 ⇒ 超帽顺延」由 idle-busy-deferral.test.ts ⑥⑦ 钉死。
 *
 * 手法与 idle-child-activity.test.ts 同源：假工厂 + 注入恒「有活子进程」的探测口，
 *   短窗（50ms）把分钟级的真机口径压进 jest 的 15s 预算。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport, IDLE_EXEMPTION_SILENCE_FACTOR } from '../runtime';
import type {
  ChildProcessActivityProbe,
  SessionEventLivenessProbe,
  TransportEvent,
} from '../transport';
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
 * 一行**真实产出**（claude 的 assistant 文本 ⇒ 上送 `message` 事件 ⇒ 计入整轮产出计数）。
 *
 * why 需要它（@since task_1797807603173_21）：零输出硬顶的判据是「整轮有没有产出过」——
 *   **零输出**的 run 到点即判死（不进豁免顺延）；下面这两条用例钉的是**静默预算机制本身**
 *   （预算内顺延 / 撞预算判死），所以夹具必须先产出一行，让硬顶不生效、既有预算语义**逐字不变**地跑。
 */
const ASSISTANT_LINE = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '开工了' }] },
});

describe('runtime：静默豁免预算 —— 超 idle_timeout_ms 必判死（task_1797213020364_51）', () => {
  test('① 静默 + 活子进程：预算内顺延放行，不提前判死', async () => {
    const probe: ChildProcessActivityProbe = () => ({ rootAlive: true, activeChildren: 1 });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424260 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });

    const pumping = collect(transport.spawn('子代理长推理中', { timeoutMs: 5_000, idleTimeoutMs: 50 }));
    await waitFor(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 下面验的是静默预算本身）。
    fake.pushStdout(ASSISTANT_LINE);
    await delay(20);

    // 100ms 静默 = 2 个整窗的到点（预算 = 4 × 50 = 200ms）—— 每一次都必须放行。
    // 与预算的余量（200 − 100 = 100ms）同时是 CI 抖动的容差：慢机器上也不许误杀。
    await delay(100);
    expect(fake.kills).toEqual([]);

    // 子代理交卷 → 正常收尾，全程无 idle_timeout。
    fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
    fake.close(0);
    const events: readonly TransportEvent[] = await pumping;
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('② 零子进程：顺延只重启计时窗、不清静默账 —— 豁免类封顶到顶照样判死 idle_timeout', async () => {
    let probes = 0;
    const probe: ChildProcessActivityProbe = () => {
      probes += 1;
      // 名下**零子进程**（①级判死）⇒ R2 不分流这一形态，预算到顶照旧收尸
      //   （「有子进程 ⇒ 超帽顺延」的反面钉子：预算机制没有因此失效）。
      return { rootAlive: true, activeChildren: 0, productiveChildren: 0 };
    };
    // ②级判活：会话事件流一直在写 ⇒ 探活判活 ⇒ 走豁免顺延路径（而不是双条件真静默
    //   第一拍收尸）—— 预算机制（账只增不清、到顶收尸）在这一形态上逐字可验。
    const sessionEventProbe: SessionEventLivenessProbe = () => ({
      lastEventAtMs: Date.now(),
      source: 'test-session-events',
    });
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424261 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
      sessionEventLivenessProbe: sessionEventProbe,
    });

    const windowMs = 50;
    const budgetMs = windowMs * IDLE_EXEMPTION_SILENCE_FACTOR;
    const startedAt = Date.now();
    const pumping = collect(transport.spawn('永沉的子代理', { timeoutMs: 5_000, idleTimeoutMs: windowMs }));
    await waitFor(() => fake.calls.length === 1);
    // 先产出一行（整轮产出计数 = 1 ⇒ 零输出硬顶不生效 ⇒ 静默账从这一刻起算）。
    fake.pushStdout(ASSISTANT_LINE);
    await delay(20);

    // 静默期无任何输出 ⇒ 账只增不清；封顶到顶的那次到点裁决必须动手。
    await waitFor(() => fake.kills.length > 0, 2_500);
    const elapsed = Date.now() - startedAt;
    // 不许提前：至少 3 个整窗的顺延之后才收尸（−5ms = 计时取样偏差的容差）——
    //   首拍就杀说明静默账被顺延清掉了（旧事故形态），本断言钉住它没有。
    expect(elapsed).toBeGreaterThanOrEqual(windowMs * 3 - 5);
    // 豁免路径真的被走过：至少 3 次到点裁决（2 次顺延 + 收尸那次），不是第一拍就杀。
    expect(probes).toBeGreaterThanOrEqual(3);

    const events: readonly TransportEvent[] = await pumping;
    // 终局是 idle_timeout（前面那条 assistant 产出事件在它之前）。
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'idle_timeout' });
    // 终态文案沿用既有 idle 口径（真静默收尸 = 同一句人话，不另造码）。
    expect((events.at(-1) as { readonly message?: string }).message ?? '').toContain('无输出');
    // 预算口径留证：封顶判定仍按 4 × 窗的静默预算组装（R2 起它在有子进程形态上
    //   只作顺延记账、不再独立必杀 —— 那 = 顺延到墙钟，见 idle-busy-deferral ⑥⑦；
    //   「预算到顶独立必杀」的纯形态由 lane-budget 的零子进程用例钉住）。
    expect(IDLE_EXEMPTION_SILENCE_FACTOR).toBe(4);
    expect(budgetMs).toBe(windowMs * 4);
  });
});
