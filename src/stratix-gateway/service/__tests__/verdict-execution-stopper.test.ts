/**
 * 单测：**判死后停执行体**节点（{@link createVerdictExecutionStopper}，@since task_1798442887934_48 ·
 *   R3 返修 · 需求②「判死后进程真停 + 留痕」的验收钉子③）。
 *
 * 背景（真机 task_1798406627999_3）：失联探测判 idle_timeout 落 failed 之后，执行体进程没人去停
 *   —— 又跑了 2.5 分钟并改写工作区 ⇒ 宣判时快照 ≠ 最终工作区。B R2（task_1798415958456_27）在
 *   boot 的 failTask 包装层接了「终态落地之后受理一次中止 + 按 proc 事实等退出 + 留痕」，
 *   R3 把这段闭包收进 process-death-watchdog.ts（等待预算可注入 ⇒ 残留分支可测）。
 *
 * 这里钉的是**节点的留痕契约**（组合根接线另见 boot-lost-contact-verdict-stop.test.ts）：
 *   ① 时序：先 terminate 后 wait（顺序铁律：没受理中止就等退出 = 等一个没被杀的进程）；
 *      且**同步返回不挡调用方**（判死面跑在探测器直投路径上，不许被收尾拖住）；
 *   ② 进程**残留**场景（ok + 到界仍活着 + pid 在）⇒ 留痕「宣判后仍有写入 … 不伪造已停」；
 *   ③ pid **没观测到**（ok + exited:false + pid=null）⇒ 留痕「无从确认」，**不许**说成「仍在写入」；
 *   ④ 等到了退出 ⇒ 留痕带 pid 与执行环的 detail，不带「仍在写入」措辞；
 *   ⑤ 没有执行现场（ok:false）/ 没有执行环端口 / 没接等退出端口 / 收尾抛错 ⇒ 四种都如实留痕，
 *      一个都不抛到调用方（判死终态已落地，收尾失败不改裁决）；
 *   ⑥ 等待预算透传：注入值原样抵达 wait；缺省 = 10_000 / 200。
 *
 * 输入：两函数的替身（terminate / wait）+ 记账日志口。输出：jest 断言。
 * 禁止事项：不 mock 本节点本体（验的就是它的时序与措辞）；不起真进程（proc 事实的判定归
 *   task-service 的 waitForProcessExitAfterVerdict，已由 src/app/__tests__/verdict-stop-after-fail.test.ts 钉）。
 */

import {
  createVerdictExecutionStopper,
  VERDICT_STOP_LOG_PREFIX,
  VERDICT_STOP_WAIT_POLL_MS_DEFAULT,
  VERDICT_STOP_WAIT_TIMEOUT_MS_DEFAULT,
  type VerdictStopExecutionPort,
} from '../process-death-watchdog';

/** 微任务冲刷：把节点内部的 async 链推到下一个真正等外部事件的挂起点。 */
async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function makePort(overrides: Partial<VerdictStopExecutionPort> = {}): {
  readonly port: VerdictStopExecutionPort;
  readonly calls: string[];
  readonly waitOptions: unknown[];
} {
  const calls: string[] = [];
  const waitOptions: unknown[] = [];
  const port: VerdictStopExecutionPort = {
    terminateExecutionAfterVerdict: async (taskId, reason) => {
      calls.push(`terminate:${taskId}:${reason}`);
      return { ok: true, pid: 4242, detail: '已受理中止（夹具）' };
    },
    waitForProcessExitAfterVerdict: async (taskId, options) => {
      calls.push(`wait:${taskId}`);
      waitOptions.push(options ?? null);
      return { exited: true, pid: 4242, waitedMs: 12, detail: '进程 4242 已退出（等了 12ms）' };
    },
    ...overrides,
  };
  return { port, calls, waitOptions };
}

describe('判死后停执行体节点（createVerdictExecutionStopper · 需求② · 验收③）', () => {
  it('① 时序：先 terminate 后 wait；同步返回不挡调用方（terminate 未决时 wait 不得先跑）', async () => {
    const lines: string[] = [];
    const { port, calls } = makePort({
      // terminate 悬着不放（模拟执行环受理慢）⇒ 节点必须在调用当拍就返回。
      terminateExecutionAfterVerdict: (taskId, reason) =>
        new Promise((resolve) => {
          calls.push(`terminate:${taskId}:${reason}`);
          setTimeout(
            () => resolve({ ok: true, pid: 4242, detail: '已受理中止（延迟）' }),
            30
          );
        }),
    });
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });

    // 调用当拍：同步返回 undefined、已发起受理、还没等退出、还没留痕 —— 直投路径没被拖住。
    expect(stop('task_verdict_1', '失联探测判定 timeout')).toBeUndefined();
    expect(calls).toEqual(['terminate:task_verdict_1:失联判死收尾：失联探测判定 timeout']);
    expect(lines).toHaveLength(0);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toEqual([
      'terminate:task_verdict_1:失联判死收尾：失联探测判定 timeout',
      'wait:task_verdict_1',
    ]);
    expect(lines).toHaveLength(1);
  });

  it('② 进程残留（ok + 到界仍活着 + pid 在）⇒ 留痕「宣判后仍有写入 … 不伪造已停」', async () => {
    const lines: string[] = [];
    const { port, calls } = makePort({
      waitForProcessExitAfterVerdict: async (taskId) => {
        calls.push(`wait:${taskId}`);
        return {
          exited: false,
          pid: 4242,
          waitedMs: 10_000,
          detail: '进程 4242 到界（10000ms）仍存活 —— 宣判后仍有写入',
        };
      },
    });
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });
    stop('task_verdict_2', '失联探测判定 timeout');
    await flushMicrotasks();

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.startsWith(`${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_2：`)).toBe(true);
    expect(line).toContain('判死停执行体（pid=4242）');
    expect(line).toContain('宣判后仍有写入，按最终工作区留 WIP');
    expect(line).toContain('不伪造已停');
    expect(calls).toEqual([
      'terminate:task_verdict_2:失联判死收尾：失联探测判定 timeout',
      'wait:task_verdict_2',
    ]);
  });

  it('③ pid 没观测到（ok + exited:false + pid=null）⇒ 留痕「无从确认」，不许说成「仍在写入」', async () => {
    const lines: string[] = [];
    const { port } = makePort({
      terminateExecutionAfterVerdict: async () => ({ ok: true, pid: null, detail: '已受理中止（pid 未观测）' }),
      waitForProcessExitAfterVerdict: async () => ({
        exited: false,
        pid: null,
        waitedMs: 0,
        detail: '未观测到本轮主进程 pid，无从等待',
      }),
    });
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });
    stop('task_verdict_3', 'x');
    await flushMicrotasks();

    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toContain('判死停执行体（pid=null）');
    expect(line).toContain('未观测到主进程 pid，退出与否无从确认');
    expect(line).toContain('不伪造已停');
    // 没观测到 ≠ 仍在写入：残留措辞只许出现在②那种「pid 在、到界仍活」的回执上。
    expect(line).not.toContain('宣判后仍有写入');
  });

  it('④ 等到了退出 ⇒ 留痕带 pid 与执行环 detail，不带残留措辞', async () => {
    const lines: string[] = [];
    const { port } = makePort();
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });
    stop('task_verdict_4', 'x');
    await flushMicrotasks();

    expect(lines).toEqual([
      `${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_4：判死停执行体（pid=4242）—— 进程 4242 已退出（等了 12ms）`,
    ]);
    expect(lines[0]).not.toContain('宣判后仍有写入');
  });

  it('⑤a 没有执行现场（ok:false）⇒ 留痕执行环的 detail；不进入等待', async () => {
    const lines: string[] = [];
    let terminateCalls = 0;
    const { port, calls } = makePort({
      terminateExecutionAfterVerdict: async () => {
        terminateCalls += 1;
        return {
          ok: false,
          pid: null,
          detail: '任务「task_verdict_5」在本进程没有执行现场（可能已收尾）——不假装停了',
        };
      },
    });
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });
    stop('task_verdict_5', 'x');
    await flushMicrotasks();

    expect(lines).toEqual([
      `${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_5：任务「task_verdict_5」在本进程没有执行现场（可能已收尾）——不假装停了`,
    ]);
    // 受理了一次（如实回 ok:false），没进入等待（没对象可等）。
    expect(terminateCalls).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it('⑤b 没有执行环端口（null / 没接 terminate）⇒ 留痕「无从停执行体」', async () => {
    const lines: string[] = [];
    const stopForNull = createVerdictExecutionStopper({
      executionPort: () => null,
      logger: (line) => lines.push(line),
    });
    stopForNull('task_verdict_6a', 'x');
    await flushMicrotasks();
    const stopForBare = createVerdictExecutionStopper({
      executionPort: () => ({}),
      logger: (line) => lines.push(line),
    });
    stopForBare('task_verdict_6b', 'x');
    await flushMicrotasks();

    expect(lines).toEqual([
      `${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_6a：本进程没有执行环端口，无从停执行体——不假装停了`,
      `${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_6b：本进程没有执行环端口，无从停执行体——不假装停了`,
    ]);
  });

  it('⑤c 受理了中止但宿主没接等退出端口 ⇒ 留痕「退出与否无从确认」（不说成已停）', async () => {
    const lines: string[] = [];
    const { port } = makePort();
    const stop = createVerdictExecutionStopper({
      executionPort: () => ({ terminateExecutionAfterVerdict: port.terminateExecutionAfterVerdict }),
      logger: (line) => lines.push(line),
    });
    stop('task_verdict_7', 'x');
    await flushMicrotasks();

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('判死停执行体（pid=4242）');
    expect(lines[0]).toContain('没有等退出端口，退出与否无从确认');
    expect(lines[0]).toContain('不伪造已停');
  });

  it('⑤d 收尾抛错 ⇒ 只留痕「不影响裁决」，不抛到调用方', async () => {
    const lines: string[] = [];
    const { port } = makePort({
      terminateExecutionAfterVerdict: async () => {
        throw new Error('执行环炸了');
      },
    });
    const stop = createVerdictExecutionStopper({
      executionPort: () => port,
      logger: (line) => lines.push(line),
    });
    expect(() => stop('task_verdict_8', 'x')).not.toThrow();
    await flushMicrotasks();

    expect(lines).toEqual([
      `${VERDICT_STOP_LOG_PREFIX} 任务 task_verdict_8：判死收尾异常（判死终态已落地，不影响裁决）：执行环炸了`,
    ]);
  });

  it('⑥ 等待预算透传：注入值原样抵达 wait；缺省 = 10_000 / 200', async () => {
    const lines: string[] = [];
    const injected = makePort();
    const stopInjected = createVerdictExecutionStopper({
      executionPort: () => injected.port,
      logger: (line) => lines.push(line),
      waitTimeoutMs: 250,
      waitPollIntervalMs: 40,
    });
    stopInjected('task_verdict_9a', 'x');
    await flushMicrotasks();
    expect(injected.waitOptions).toEqual([{ timeoutMs: 250, pollIntervalMs: 40 }]);

    const defaulted = makePort();
    const stopDefault = createVerdictExecutionStopper({
      executionPort: () => defaulted.port,
      logger: (line) => lines.push(line),
    });
    stopDefault('task_verdict_9b', 'x');
    await flushMicrotasks();
    expect(VERDICT_STOP_WAIT_TIMEOUT_MS_DEFAULT).toBe(10_000);
    expect(VERDICT_STOP_WAIT_POLL_MS_DEFAULT).toBe(200);
    expect(defaulted.waitOptions).toEqual([{ timeoutMs: 10_000, pollIntervalMs: 200 }]);
  });
});
