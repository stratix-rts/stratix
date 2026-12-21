/**
 * 单测：输出预算的**交付成形豁免**（@since task_1797817991848_18 · mission_1797817978810_17）。
 *
 * 背景（同日三单实证）：worker 的交付 commit 已完整成形，之后的过程刷屏把输出事件数
 *   顶到预算 ⇒ `admitOutputEvent` 按 `output_budget_exceeded` 杀树 ⇒ 终局 error，
 *   父会话只能走 failed 收割手工并回（交付明明已经完成）。
 *   ⇒ 修复口径：预算击杀前问一次「交付是否已成形」（挂载工作区 HEAD 相对派单基点已前移）——
 *     成形 ⇒ 不杀树，转优雅收尾：停输入（后续产出类事件不再上送），等进程自然退出，
 *     照现行回执链补 done（带 `budgetGracefulComplete` 标记）。
 *
 * 门禁（本套件反复钉住的两条红线）：
 *   1. **未成形 / 判不了照杀**（fail closed）：探针交 false / null / 抛错 / 缺席 /
 *      没挂工作区 ⇒ 击杀语义与改动前逐字一致（error + killTree）；
 *   2. **成形但进程悬挂**：优雅收尾绝不制造「永不退出」的悬死形态 —— 既有墙钟照旧
 *      到点收尸（killTree 照发），终局分类仍由优雅账本判 done（交付已成形）。
 *
 * 手法与同目录 quota-probe-jsonl-budget.test.ts 同源：假工厂 + 真实 claude-code adapter
 *   解析形态（jsonl），假探针注入（不碰真仓）。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createDeliveryFormProbe } from '../delivery-form-probe';
import { createCliTransport } from '../runtime';
import type { DeliveryFormProbe, TransportEvent } from '../transport';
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

/** 工作区段（挂载任务的租约形状，同 idle-workspace-git-activity 套件）。 */
const WORKSPACE = {
  path: '/tmp/stratix-test-workspaces/task_x/worktree',
  branch: 'stratix/task_x',
  baseCommit: 'b'.repeat(40),
};

/** 真机形状的 init 前导行（→ session 事件，计入预算，同 quota 套件口径）。 */
function initLine(sessionId = 'sess-graceful'): string {
  return JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId });
}

/** 一条会产出 message 事件的 assistant 行（真实产出的最小形状）。 */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  });
}

describe('输出预算的交付成形豁免（task_1797817991848_18 · mission_1797817978810_17）', () => {
  test('态A：交付已成形 + 超预算 ⇒ 不杀树，优雅收尾补 done（带标记）', async () => {
    const loggerLines: string[] = [];
    const fake = createFakeProcessFactory({ autoClose: false });
    const probeCalls: Array<{ workspacePath: string; baseline: string }> = [];
    const probe: DeliveryFormProbe = async (input) => {
      probeCalls.push({ ...input });
      return true;
    };
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      logger: (line) => loggerLines.push(line),
      deliveryFormProbe: probe,
    });

    const stream = transport.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 3,
      workspace: WORKSPACE,
    });
    const eventsPromise = collect(stream);
    await waitFor(() => fake.calls.length === 1);

    // 3 条预算内事件（init + 两条 message），第 4 条触发超预算裁决。
    fake.pushStdout(initLine());
    fake.pushStdout(assistantLine('第一段'));
    fake.pushStdout(assistantLine('第二段'));
    await delay(5);
    fake.pushStdout(assistantLine('过程刷屏 1'));
    await delay(5);
    fake.pushStdout(assistantLine('过程刷屏 2'));
    await delay(30); // 给异步探针裁决留一拍
    fake.close(0); // 进程自然退出（优雅收尾成立 ⇒ 没人杀它）

    const events: TransportEvent[] = await eventsPromise;

    // 探针被问过，且拿到的就是挂载工作区段（路径 + 派单基点，不猜、不自己解析）。
    expect(probeCalls).toEqual([{ workspacePath: WORKSPACE.path, baseline: WORKSPACE.baseCommit }]);
    // 无 error 事件；终局 done 且带优雅标记。
    expect(events.some((event) => event.type === 'error')).toBe(false);
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(events)}`);
    expect(done.exitCode).toBe(0);
    expect(done.budgetGracefulComplete).toEqual({
      eventsSeen: 3,
      budget: 3,
      deliveryEvidence: 'workspace-head-advanced',
    });
    // 停输入：预算内 4 条（session + 3 message）上送，超预算的刷屏不再上送。
    expect(events).toHaveLength(4);
    // 未杀树：killTree 一次都没被调。
    expect(fake.kills).toEqual([]);
    // 回执可识别标记进日志（回执面 / 审计面可循）。
    expect(loggerLines.some((line) => line.includes('budget_overflow_graceful'))).toBe(true);
  });

  test('态B：未成形（探针交 false）+ 超预算 ⇒ 击杀语义逐字不变（error + killTree）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      deliveryFormProbe: async () => false,
    });

    const stream = transport.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 2,
      workspace: WORKSPACE,
    });
    const eventsPromise = collect(stream);
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    fake.pushStdout(assistantLine('预算内'));
    await delay(5);
    fake.pushStdout(assistantLine('超预算'));
    await waitFor(() => fake.kills.length > 0);
    fake.close(143);

    const events: TransportEvent[] = await eventsPromise;
    const error = events.find((event) => event.type === 'error');
    if (error?.type !== 'error') throw new Error(`没有 error 终局：${JSON.stringify(events)}`);
    expect(error.code).toBe('output_budget_exceeded');
    expect(error.message).toContain('输出事件数超过预算 2');
    // killTree 被调（现行击杀语义没被放宽）。
    expect(fake.kills.length).toBeGreaterThanOrEqual(1);
    // 不补 done：失败终局只有一条 error。
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('态B 变体：判不了（null / 探针缺席 / 无挂载工作区）⇒ 照杀（fail closed）', async () => {
    // ① 探针交 null（探测失败 = 判不了）⇒ 照杀。
    const killNull = createFakeProcessFactory({ autoClose: false });
    const transportNull = createCliTransport(createClaudeAdapter(), {
      factory: killNull.factory,
      deliveryFormProbe: async () => null,
    });
    const nullStream = transportNull.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 1,
      workspace: WORKSPACE,
    });
    const nullPromise = collect(nullStream);
    await waitFor(() => killNull.calls.length === 1);
    killNull.pushStdout(initLine());
    await delay(5);
    killNull.pushStdout(assistantLine('第一条'));
    await waitFor(() => killNull.kills.length > 0);
    killNull.close(143);
    const nullEvents: TransportEvent[] = await nullPromise;
    const nullError = nullEvents.find((event) => event.type === 'error');
    expect(nullError?.type).toBe('error');
    if (nullError?.type === 'error') expect(nullError.code).toBe('output_budget_exceeded');
    expect(nullEvents.some((event) => event.type === 'done')).toBe(false);

    // ② 探针缺席（runtime 缺省体制）⇒ 照杀（增强缺席 = 零行为变更）。
    const killNoProbe = createFakeProcessFactory({ autoClose: false });
    const transportNoProbe = createCliTransport(createClaudeAdapter(), {
      factory: killNoProbe.factory,
    });
    const noProbeStream = transportNoProbe.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 1,
      workspace: WORKSPACE,
    });
    const noProbePromise = collect(noProbeStream);
    await waitFor(() => killNoProbe.calls.length === 1);
    killNoProbe.pushStdout(assistantLine('第一条'));
    await delay(5);
    killNoProbe.pushStdout(assistantLine('第二条（超预算）'));
    await waitFor(() => killNoProbe.kills.length > 0);
    killNoProbe.close(143);
    const noProbeEvents: TransportEvent[] = await noProbePromise;
    const noProbeError = noProbeEvents.find((event) => event.type === 'error');
    if (noProbeError?.type === 'error') expect(noProbeError.code).toBe('output_budget_exceeded');
    expect(noProbeEvents.some((event) => event.type === 'done')).toBe(false);

    // ③ 没挂载工作区（普通聊天）⇒ 根本没有成形事实可问 ⇒ 照杀。
    //    探针恒 true 也杀：证明本形态**根本不问探针**（问到了就会豁免）。
    const killNoWs = createFakeProcessFactory({ autoClose: false });
    const transportNoWs = createCliTransport(createClaudeAdapter(), {
      factory: killNoWs.factory,
      deliveryFormProbe: async () => true,
    });
    const noWsStream = transportNoWs.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 1,
    });
    const noWsPromise = collect(noWsStream);
    await waitFor(() => killNoWs.calls.length === 1);
    killNoWs.pushStdout(assistantLine('第一条'));
    await delay(5);
    killNoWs.pushStdout(assistantLine('第二条（超预算）'));
    await waitFor(() => killNoWs.kills.length > 0);
    killNoWs.close(143);
    const noWsEvents: TransportEvent[] = await noWsPromise;
    const noWsError = noWsEvents.find((event) => event.type === 'error');
    if (noWsError?.type === 'error') expect(noWsError.code).toBe('output_budget_exceeded');
    expect(noWsEvents.some((event) => event.type === 'done')).toBe(false);
  });

  test('态C：交付成形 + 未超预算 ⇒ 普通 done（不带标记，行为零变化）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      deliveryFormProbe: async () => true,
    });

    const stream = transport.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 10,
      workspace: WORKSPACE,
    });
    const eventsPromise = collect(stream);
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    fake.pushStdout(assistantLine('一段'));
    fake.pushStdout(assistantLine('二段'));
    await delay(5);
    fake.close(0);

    const events: TransportEvent[] = await eventsPromise;
    expect(events.some((event) => event.type === 'error')).toBe(false);
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(events)}`);
    expect(fake.kills).toEqual([]);
    // 完全照旧：普通 done 不带优雅标记。
    expect(done.budgetGracefulComplete).toBeUndefined();
  });

  test('态A 边界：优雅收尾成立后进程悬挂 ⇒ 墙钟照旧收尸，终局仍判 done（不悬死）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      deliveryFormProbe: async () => true,
    });

    const stream = transport.spawn('干活', {
      timeoutMs: 150,
      maxOutputEvents: 1,
      workspace: WORKSPACE,
    });
    const eventsPromise = collect(stream);
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    await delay(5);
    fake.pushStdout(assistantLine('唯一一条'));
    await delay(5);
    fake.pushStdout(assistantLine('超预算（成形 ⇒ 优雅收尾）'));
    // 不 close：进程悬挂不退 —— 墙钟 150ms 到点必须收尸。
    await waitFor(() => fake.kills.length > 0);
    fake.close(143);

    const events: TransportEvent[] = await eventsPromise;
    // 看门狗的牙还在（killTree 照发），但终局由优雅账本判 done（交付已成形）。
    expect(fake.kills.length).toBeGreaterThanOrEqual(1);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(events)}`);
    expect(done.budgetGracefulComplete).toEqual({
      eventsSeen: 1,
      budget: 1,
      deliveryEvidence: 'workspace-head-advanced',
    });
  });

  test('态A 边界：探针抛错 ⇒ 判不了 ⇒ 照杀（fail closed，不崩）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      deliveryFormProbe: async () => {
        throw new Error('探针炸了');
      },
    });

    const stream = transport.spawn('干活', {
      timeoutMs: 10_000,
      maxOutputEvents: 1,
      workspace: WORKSPACE,
    });
    const eventsPromise = collect(stream);
    await waitFor(() => fake.calls.length === 1);

    fake.pushStdout(initLine());
    await delay(5);
    fake.pushStdout(assistantLine('第一条'));
    await waitFor(() => fake.kills.length > 0);
    fake.close(143);

    const events: TransportEvent[] = await eventsPromise;
    const error = events.find((event) => event.type === 'error');
    if (error?.type !== 'error') throw new Error(`没有 error 终局：${JSON.stringify(events)}`);
    expect(error.code).toBe('output_budget_exceeded');
    expect(fake.kills.length).toBeGreaterThanOrEqual(1);
  });
});

describe('交付成形探针（生产实现）：只报事实，判不了交 null（task_1797817991848_18）', () => {
  /** 造一个受控假 git 运行口的探针。 */
  function probeWith(result: { status: number | null; stdout: string }): DeliveryFormProbe {
    return createDeliveryFormProbe({ gitRunner: () => result });
  }

  test('HEAD 相对基点已前移 ⇒ true；同一提交 ⇒ false', async () => {
    const head = 'c'.repeat(40);
    const formed = probeWith({ status: 0, stdout: `${head}\n` });
    await expect(formed({ workspacePath: '/ws', baseline: 'b'.repeat(40) })).resolves.toBe(true);
    await expect(formed({ workspacePath: '/ws', baseline: head })).resolves.toBe(false);
  });

  test('基点缺失 ⇒ null（没有可比对的锚，不编造结论）', async () => {
    const formed = probeWith({ status: 0, stdout: `${'c'.repeat(40)}\n` });
    await expect(formed({ workspacePath: '/ws', baseline: '   ' })).resolves.toBeNull();
  });

  test('git 非零退出（非仓库 / git 缺失 / 目录不存在）⇒ null', async () => {
    const formed = probeWith({ status: 128, stdout: '' });
    await expect(formed({ workspacePath: '/ws', baseline: 'b'.repeat(40) })).resolves.toBeNull();
  });

  test('超时被杀（status null）⇒ null；空输出 ⇒ null', async () => {
    const timeout = probeWith({ status: null, stdout: '' });
    await expect(timeout({ workspacePath: '/ws', baseline: 'b'.repeat(40) })).resolves.toBeNull();
    const empty = probeWith({ status: 0, stdout: '  \n' });
    await expect(empty({ workspacePath: '/ws', baseline: 'b'.repeat(40) })).resolves.toBeNull();
  });
});
