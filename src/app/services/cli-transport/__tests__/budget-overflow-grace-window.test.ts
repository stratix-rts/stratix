/**
 * 单测：输出预算的**未成形宽限窗**（@since task_1798366434405_50 · mission_1798359647229_41）。
 *
 * 背景（R1 事故 task_1798354347777_3）：dsh 车道 worker 跑 64 分钟，输出事件到预算 1000 被直接判死 ——
 *   实现 + 测试完整，但战报（纯文件落盘、未 commit）没来得及写：HEAD 未动 ⇒ 成形探针判「未成形」
 *   ⇒ 即刻 SIGTERM，worker 被剥夺收尾机会。
 *   ⇒ 修复口径：预算到顶 + 探针**明确判未成形** + 配了 `budgetOverflowGraceMs` ⇒ 不即刻击杀：
 *     停输入 + 停 idle 判死，开一个**有限**宽限窗让 worker 落盘收尾；窗内自然退出 ⇒ 照常走回执链；
 *     窗满仍在跑且 HEAD 仍未前移 ⇒ 照旧 `output_budget_exceeded`；窗内 HEAD 前移 ⇒ 优雅 complete。
 *
 * 门禁（本套件钉住的几条）：
 *   ① 窗内退出照常回执（exit 0 ⇒ 普通 done，不带标记，零 killTree）；窗满照旧 output_budget_exceeded；
 *   ② 窗内 HEAD 前移 ⇒ 与既有成形豁免同款优雅 complete（done 带 budgetGracefulComplete 标记，不重复击杀）；
 *   ③ fail-closed 边界：判不了（null / 抛错 / 探针缺席 / 无工作区）**不开窗**，即刻击杀逐字不变；
 *      宽限窗缺省 / 0 ⇒ 未成形即刻击杀（传输层零变更钉子）；
 *   ④ 墙钟不让渡：窗内到点照旧 timeout 收尸（不悬死、不被翻成 done）；
 *   ⑤ idle 在窗内停判：窗内静默不判死（含窗内继续刷屏的输出活动拍），窗满仍是 output_budget_exceeded。
 *
 * 手法与 budget-overflow-graceful.test.ts 同源：假工厂 + 真实 claude-code adapter 解析形态（jsonl），
 *   假探针注入（不碰真仓）。窗长压到百毫秒级，用例不真等 60s。
 */

import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import type { DeliveryFormProbe, SpawnOptions, TransportEvent } from '../transport';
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

/** 工作区段（挂载任务的租约形状，同 budget-overflow-graceful 套件）。 */
const WORKSPACE = {
  path: '/tmp/stratix-test-workspaces/task_x/worktree',
  branch: 'stratix/task_x',
  baseCommit: 'b'.repeat(40),
};

/** 真机形状的 init 前导行（→ session 事件，计入预算）。 */
function initLine(sessionId = 'sess-grace-window'): string {
  return JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId });
}

/** 一条会产出 message 事件的 assistant 行。 */
function assistantLine(text: string): string {
  return JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text }] },
  });
}

/** 可变 verdict 的假探针（测试中途翻面：模拟 worker 在窗内补了 commit）。 */
function mutableProbe(initial: boolean | null): {
  probe: DeliveryFormProbe;
  calls: Array<{ workspacePath: string; baseline: string }>;
  set(next: boolean | null): void;
} {
  let verdict = initial;
  const calls: Array<{ workspacePath: string; baseline: string }> = [];
  return {
    probe: async (input) => {
      calls.push({ ...input });
      return verdict;
    },
    calls,
    set: (next) => {
      verdict = next;
    },
  };
}

interface Run {
  readonly events: TransportEvent[];
  readonly done: Extract<TransportEvent, { type: 'done' }> | undefined;
  readonly error: Extract<TransportEvent, { type: 'error' }> | undefined;
}

function terminal(events: TransportEvent[]): Run {
  return {
    events,
    done: events.find((event) => event.type === 'done') as
      | Extract<TransportEvent, { type: 'done' }>
      | undefined,
    error: events.find((event) => event.type === 'error') as
      | Extract<TransportEvent, { type: 'error' }>
      | undefined,
  };
}

/** 造一个带宽限窗的 transport 并把预算顶到超（init + 一条 message 进预算，第二条触发裁决）。 */
async function overrun(
  probe: DeliveryFormProbe | undefined,
  options: Pick<SpawnOptions, 'maxOutputEvents' | 'budgetOverflowGraceMs' | 'timeoutMs' | 'idleTimeoutMs'>
): Promise<{
  fake: ReturnType<typeof createFakeProcessFactory>;
  lines: string[];
  promise: Promise<TransportEvent[]>;
}> {
  const lines: string[] = [];
  const fake = createFakeProcessFactory({ autoClose: false });
  const transport = createCliTransport(createClaudeAdapter(), {
    factory: fake.factory,
    logger: (line) => lines.push(line),
    ...(probe !== undefined ? { deliveryFormProbe: probe } : {}),
  });
  const stream = transport.spawn('干活', {
    timeoutMs: 10_000,
    workspace: WORKSPACE,
    ...options,
  });
  const promise = collect(stream);
  await waitFor(() => fake.calls.length === 1);
  fake.pushStdout(initLine());
  fake.pushStdout(assistantLine('预算内'));
  await delay(5);
  fake.pushStdout(assistantLine('超预算（触发裁决）'));
  return { fake, lines, promise };
}

const WINDOW_MS = 200;

describe('输出预算的未成形宽限窗（task_1798366434405_50 · mission_1798359647229_41）', () => {
  test('①a 未成形 + 窗内进程退出 ⇒ 照常回执：普通 done（不带标记），零 killTree', async () => {
    const probe = mutableProbe(false);
    const { fake, lines, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: WINDOW_MS,
    });
    await waitFor(() => lines.some((line) => line.includes('进入未成形宽限窗')));
    // 开窗那一拍：没有击杀。
    expect(fake.kills).toEqual([]);

    fake.close(0); // worker 写完战报自然退出（exit 0，HEAD 仍未前移）
    const run = terminal(await promise);

    expect(run.error).toBeUndefined();
    if (run.done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(run.events)}`);
    expect(run.done.exitCode).toBe(0);
    // 照常走回执链：普通 done，不带优雅标记（成形判据没成立）。
    expect(run.done.budgetGracefulComplete).toBeUndefined();
    // 停输入：预算内 2 条（session + 1 message）上送 + 终局 done；超预算那条刷屏不再上送。
    expect(run.events).toHaveLength(3);
    expect(fake.kills).toEqual([]);
    // 审计留痕：宽限窗内退出这件事在日志里可循。
    expect(lines.some((line) => line.includes('budget_overflow_grace_window') && line.includes('未杀树'))).toBe(true);
  });

  test('①b 未成形 + 窗满仍在跑（HEAD 仍未前移）⇒ 照旧 output_budget_exceeded + killTree', async () => {
    const probe = mutableProbe(false);
    const { fake, lines, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: WINDOW_MS,
    });
    await waitFor(() => lines.some((line) => line.includes('进入未成形宽限窗')));
    // 窗内：不即刻杀（改动前这一拍就已经 SIGTERM 了）。
    expect(fake.kills).toEqual([]);
    // 不 close：进程悬挂不退 ⇒ 窗满必须收尸。
    await waitFor(() => fake.kills.length > 0);
    fake.close(143);

    const run = terminal(await promise);
    if (run.error?.type !== 'error') throw new Error(`没有 error 终局：${JSON.stringify(run.events)}`);
    expect(run.error.code).toBe('output_budget_exceeded');
    expect(run.error.message).toContain('输出事件数超过预算 2');
    // 失败终局只有一条 error，不补 done。
    expect(run.done).toBeUndefined();
    expect(lines.some((line) => line.includes('宽限窗') && line.includes('照旧击杀'))).toBe(true);
    // 探针问了两次：开窗裁决一次 + 窗满复核一次（不多问、不少问）。
    expect(probe.calls).toHaveLength(2);
  });

  test('②a 窗内 HEAD 前移 + 窗满仍在跑 ⇒ 转优雅 complete：不重复击杀，done 带标记', async () => {
    const probe = mutableProbe(false);
    const { fake, lines, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: WINDOW_MS,
    });
    await waitFor(() => lines.some((line) => line.includes('进入未成形宽限窗')));
    // worker 在窗内补了 commit ⇒ 探针翻面。
    probe.set(true);
    // 不 close：进程还在跑（收尾中）⇒ 窗满时探到成形 ⇒ 优雅收尾，等它自然退出。
    await waitFor(() => lines.some((line) => line.includes('宽限窗到期时工作区 HEAD 已前移')));
    expect(fake.kills).toEqual([]);
    fake.close(0);

    const run = terminal(await promise);
    expect(run.error).toBeUndefined();
    if (run.done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(run.events)}`);
    // 与既有成形豁免**同款**回执面：标记形状逐字相同。
    expect(run.done.budgetGracefulComplete).toEqual({
      eventsSeen: 2,
      budget: 2,
      deliveryEvidence: 'workspace-head-advanced',
    });
    expect(fake.kills).toEqual([]);
  });

  test('②b 窗内 HEAD 前移 + 窗内退出 ⇒ done 带优雅标记（超预算收尾可审计）', async () => {
    const probe = mutableProbe(false);
    const { fake, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: WINDOW_MS,
    });
    // 首次裁决判未成形（开窗）之后才翻面：模拟「裁决时没 commit，退出前 commit 了」。
    await waitFor(() => probe.calls.length === 1);
    probe.set(true);
    fake.close(0);

    const run = terminal(await promise);
    expect(run.error).toBeUndefined();
    if (run.done?.type !== 'done') throw new Error(`终局不是 done：${JSON.stringify(run.events)}`);
    expect(run.done.budgetGracefulComplete).toEqual({
      eventsSeen: 2,
      budget: 2,
      deliveryEvidence: 'workspace-head-advanced',
    });
    expect(fake.kills).toEqual([]);
  });

  test('③a fail-closed 边界：判不了（null / 抛错 / 探针缺席 / 无工作区）配了宽限窗也**不开窗**，即刻击杀', async () => {
    const probes: Array<{ label: string; probe: DeliveryFormProbe | undefined; workspace?: typeof WORKSPACE }> = [
      { label: '探针交 null', probe: async () => null, workspace: WORKSPACE },
      {
        label: '探针抛错',
        probe: async () => {
          throw new Error('探针炸了');
        },
        workspace: WORKSPACE,
      },
      { label: '探针缺席', probe: undefined, workspace: WORKSPACE },
      // 无挂载工作区：没有成形事实可问 ⇒ 不开窗（探针恒 true 也杀：证明根本没问到）。
      { label: '无挂载工作区', probe: async () => false, workspace: undefined },
    ];
    for (const { label, probe, workspace } of probes) {
      const lines: string[] = [];
      const fake = createFakeProcessFactory({ autoClose: false });
      const transport = createCliTransport(createClaudeAdapter(), {
        factory: fake.factory,
        logger: (line) => lines.push(line),
        ...(probe !== undefined ? { deliveryFormProbe: probe } : {}),
      });
      const promise = collect(
        transport.spawn('干活', {
          timeoutMs: 10_000,
          maxOutputEvents: 1,
          budgetOverflowGraceMs: WINDOW_MS,
          ...(workspace !== undefined ? { workspace } : {}),
        })
      );
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(initLine());
      await delay(5);
      fake.pushStdout(assistantLine('超预算'));
      // 即刻击杀：远早于窗长（窗长 200ms，这里 100ms 内必须已经杀）。
      await waitFor(() => fake.kills.length > 0, 100);
      fake.close(143);
      const run = terminal(await promise);
      if (run.error?.type !== 'error') throw new Error(`[${label}] 没有 error 终局：${JSON.stringify(run.events)}`);
      expect([label, run.error.code]).toEqual([label, 'output_budget_exceeded']);
      expect(lines.some((line) => line.includes('进入未成形宽限窗'))).toBe(false);
    }
  });

  test('③b 宽限窗缺省 / 0 ⇒ 未成形即刻击杀（传输层缺省零变更钉子）', async () => {
    for (const grace of [undefined, 0, -1]) {
      const fake = createFakeProcessFactory({ autoClose: false });
      const lines: string[] = [];
      const transport = createCliTransport(createClaudeAdapter(), {
        factory: fake.factory,
        logger: (line) => lines.push(line),
        deliveryFormProbe: async () => false,
      });
      const promise = collect(
        transport.spawn('干活', {
          timeoutMs: 10_000,
          maxOutputEvents: 1,
          workspace: WORKSPACE,
          ...(grace !== undefined ? { budgetOverflowGraceMs: grace } : {}),
        })
      );
      await waitFor(() => fake.calls.length === 1);
      fake.pushStdout(initLine());
      await delay(5);
      fake.pushStdout(assistantLine('超预算'));
      await waitFor(() => fake.kills.length > 0, 100);
      fake.close(143);
      const run = terminal(await promise);
      expect(run.error?.type === 'error' ? run.error.code : null).toBe('output_budget_exceeded');
      expect(lines.some((line) => line.includes('进入未成形宽限窗'))).toBe(false);
    }
  });

  test('④ 墙钟不让渡：窗内墙钟到点 ⇒ 照旧 timeout 收尸（error timeout，不悬死、不翻 done）', async () => {
    const probe = mutableProbe(false);
    const { fake, lines, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: 60_000, // 窗远长于墙钟：墙钟先到
      timeoutMs: 150,
    });
    await waitFor(() => lines.some((line) => line.includes('进入未成形宽限窗')));
    expect(fake.kills).toEqual([]);
    // 不 close：墙钟 150ms 到点必须收尸。
    await waitFor(() => fake.kills.length > 0);
    fake.close(143);

    const run = terminal(await promise);
    if (run.error?.type !== 'error') throw new Error(`没有 error 终局：${JSON.stringify(run.events)}`);
    expect(run.error.code).toBe('timeout');
    expect(run.done).toBeUndefined();
  });

  test('⑤ idle 在窗内停判：窗内静默 + 继续刷屏都不判死；窗满仍是 output_budget_exceeded', async () => {
    const probe = mutableProbe(false);
    const { fake, lines, promise } = await overrun(probe.probe, {
      maxOutputEvents: 2,
      budgetOverflowGraceMs: 400,
      idleTimeoutMs: 60, // 远短于窗：若 idle 没停，窗内必然先判 idle_timeout
    });
    await waitFor(() => lines.some((line) => line.includes('进入未成形宽限窗')));
    // 窗内 worker 还在刷屏（产出被停输入挡住，但输出活动拍会打 restartIdleWindow）。
    fake.pushStdout(assistantLine('窗内刷屏 1'));
    await delay(150);
    fake.pushStdout(assistantLine('窗内刷屏 2'));
    await delay(150);
    // 窗已过大半：一次杀都没有（idle 60ms 一拍早就该杀 ⇒ 证明窗内 idle 停判）。
    expect(fake.kills).toEqual([]);
    expect(probe.calls).toHaveLength(1); // 窗未满：不重复问探针
    // 停输入：窗内刷屏不上送（事件数仍是预算内 2 条，此刻流还没收尾）。
    await waitFor(() => fake.kills.length > 0); // 窗满 ⇒ 收尸
    fake.close(143);

    const run = terminal(await promise);
    if (run.error?.type !== 'error') throw new Error(`没有 error 终局：${JSON.stringify(run.events)}`);
    expect(run.error.code).toBe('output_budget_exceeded'); // 不是 idle_timeout
    expect(run.events.filter((event) => event.type === 'message')).toHaveLength(1);
  });
});
