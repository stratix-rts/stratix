import { resetBus } from '../../../../core/bus';
import { createStore } from '../../../../core/store';
import { createTaskManager } from '../../../../core/task';
import { createTaskService } from '../../task-service';
import { createClaudeAdapter } from '../adapters/claude';
import { createNodeProcessFactory } from '../node-process';
import { createCliTransport } from '../runtime';
import type { ChildProcessActivityProbe, CliProcessHandle, TransportEvent } from '../transport';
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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('cli-transport：会话静默三症状（task_1797069712533_30）', () => {
  test('① 消费方背压不阻塞 stdout 泵，排队期间的事件与终态一条不丢', async () => {
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'backpressure-1' }),
      ...['一', '二', '三'].map((text) => JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text }] },
      })),
      JSON.stringify({ type: 'result', is_error: false }),
    ];
    const adapter = createClaudeAdapter();
    let parsed = 0;
    const fake = createFakeProcessFactory({ stdout: lines });
    const transport = createCliTransport({
      ...adapter,
      parseLine(line: string): readonly TransportEvent[] {
        parsed += 1;
        return adapter.parseLine(line);
      },
    }, { factory: fake.factory });

    const iterator = transport.spawn('慢消费者')[Symbol.asyncIterator]();
    try {
      expect(await iterator.next()).toMatchObject({
        done: false,
        value: { type: 'session', sessionId: 'backpressure-1' },
      });

      // 不取第二条事件，后台仍应读空 stdout 并结算进程；随后逐条取回，不许缺项。
      await waitFor(() => parsed === lines.length, 500);
      const rest: TransportEvent[] = [];
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
        rest.push(next.value);
      }
      expect(rest.filter((event) => event.type === 'message')).toEqual([
        { type: 'message', text: '一' },
        { type: 'message', text: '二' },
        { type: 'message', text: '三' },
      ]);
      expect(rest.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
    } finally {
      await iterator.return?.();
    }

    const drainingFake = createFakeProcessFactory({ autoClose: false });
    const drainingTransport = createCliTransport(createClaudeAdapter(), { factory: drainingFake.factory });
    const draining = collect(drainingTransport.spawn('退出后持续排干'));
    await waitFor(() => drainingFake.calls.length === 1);
    drainingFake.exit(0);
    for (let index = 0; index < 6; index += 1) {
      drainingFake.pushStdout(JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: `排干 ${index}` }] },
      }));
      await delay(60);
    }
    drainingFake.close(0);
    const drainedEvents = await draining;
    expect(drainedEvents.filter((event) => event.type === 'message')).toHaveLength(6);
    expect(drainedEvents.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('② 退出码已落地但 stdout/stderr 仍被占住：有限时间归 nonzero_exit，不拖成 timeout', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424250 });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const pumping = collect(transport.spawn('worker 退出但管道未关', { timeoutMs: 500 }));
    await waitFor(() => fake.calls.length === 1);

    fake.exit(137);
    const events = await pumping;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    expect(events[0]).not.toMatchObject({ code: 'timeout' });
  });

  test('③ idle 顺延重新计时；子进程退净与探测抛错都在下一周期照杀', async () => {
    let activeChildren = 1;
    let probes = 0;
    const probe: ChildProcessActivityProbe = () => {
      probes += 1;
      return { rootAlive: true, activeChildren };
    };
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424251 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      childProcessActivityProbe: probe,
    });
    const pumping = collect(transport.spawn('顺延后子代理退净', { timeoutMs: 500, idleTimeoutMs: 40 }));

    // 先产出一行真实产出（@since task_1797807603173_21 零输出硬顶）：整轮**零输出**的 run
    //   到点即判死（不进豁免顺延）—— 本用例钉的是「顺延重新计时 + 下一周期照杀」，
    //   所以夹具必须先产出一行，让硬顶不生效、顺延语义**逐字不变**地跑。
    fake.pushStdout(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: '开工了' }] },
      })
    );

    await waitFor(() => probes >= 1);
    await delay(20);
    expect(fake.kills).toEqual([]);
    activeChildren = 0;
    await waitFor(() => fake.kills.length > 0);
    // 终局是 idle_timeout（前面那条 assistant 产出事件在它之前）。
    expect((await pumping).at(-1)).toEqual(
      expect.objectContaining({ type: 'error', code: 'idle_timeout' })
    );

    const throwingFake = createFakeProcessFactory({ autoClose: false, pid: 424252 });
    const throwingTransport = createCliTransport(createClaudeAdapter(), {
      factory: throwingFake.factory,
      childProcessActivityProbe: () => { throw new Error('probe failed'); },
    });
    const events = await collect(
      throwingTransport.spawn('探测抛错', { timeoutMs: 500, idleTimeoutMs: 20 })
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', code: 'idle_timeout' })]);
  });

  test('④ 真机：SIGKILL 长任务 worker，任务归 failed 且留下退出审计', async () => {
    resetBus();
    const realFactory = createNodeProcessFactory();
    const audit: string[] = [];
    let handle: CliProcessHandle | undefined;
    let childPid = 0;
    let stop: (() => void) | undefined;
    const workerScript = `
      const { spawn } = require('child_process');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: ['ignore', 'inherit', 'inherit']
      });
      console.log(JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: String(child.pid) }] }
      }));
      setInterval(() => {}, 1000);
    `;
    const adapter = createClaudeAdapter();
    const transport = createCliTransport({
      ...adapter,
      parseLine(line: string): readonly TransportEvent[] {
        const events = adapter.parseLine(line);
        for (const event of events) {
          if (event.type === 'message') childPid = Number(event.text);
        }
        return events;
      },
    }, {
      factory: (_command, _args, options) => {
        handle = realFactory(process.execPath, ['-e', workerScript], options);
        return handle;
      },
      logger: (line) => audit.push(line),
    });
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [{
        id: 'ch-silence',
        name: '静默复现员',
        persona: '验证长任务死亡收尾。',
        level: 1,
        experience: 0,
        agentKind: 'claude-code',
        skinId: null,
        externalSessionId: null,
      }],
      detectedAgents: [
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    const manager = createTaskManager({ store });
    const service = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: () => transport,
      logger: (line) => audit.push(line),
      onTransportError: (_kind, code) => audit.push(`[audit] transport=${code}`),
    });

    try {
      stop = service.start();
      const task = manager.assignTask({
        characterId: 'ch-silence',
        prompt: '跑一条长任务，期间 worker 会被杀死',
        timeoutMs: 1000,
      });
      if (!task) throw new Error('派发失败');
      const current = () => store.getState().tasks?.find((item) => item.id === task.id);
      await waitFor(() => current()?.status === 'running' && childPid > 0 && handle?.pid !== undefined);

      process.kill(handle!.pid!, 'SIGKILL');

      await waitFor(() => current()?.status === 'failed');
      expect(current()?.output).toContain('137');
      expect(current()?.output).not.toContain('调用超时');
      expect(audit).toContain('[audit] transport=nonzero_exit');
      expect(audit.some((line) => line.includes('进程退出') && line.includes('137'))).toBe(true);
      await waitFor(() => !isAlive(childPid));
    } finally {
      stop?.();
      resetBus();
      if (handle?.pid && isAlive(handle.pid)) handle.killTree('SIGKILL');
      if (childPid > 0 && isAlive(childPid)) {
        try { process.kill(childPid, 'SIGKILL'); } catch { /* 已退出 */ }
      }
    }
  }, 10000);
});
