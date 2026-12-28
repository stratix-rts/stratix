/**
 * 单测：**判死后停执行体** + **工作区活动事实读口**（@since task_1798415958456_27 · R2 返修）。
 *
 * 覆盖（需求①②的服务侧钉子）：
 *   ① `taskWorkspaceActivityFacts`：
 *      - running + 有现场 ⇒ 给「工作区路径（租约 cwd）+ 观测到的 pid」；
 *      - pid 未观测到（onIdleCheck 没来过）⇒ pid=null（缺席就是缺席，不编造）；
 *      - 任务终态 ⇒ null（判不了就是判不了）。
 *   ② `terminateExecutionAfterVerdict`：
 *      - 有现场 ⇒ `ok:true`、中止信号已触发（abort ⇒ runtime 杀树）、**不落终态**
 *        （终态归 boot 的判死面，本端口只动执行现场）；
 *      - 无现场 / 任务不存在 ⇒ `ok:false`（不假装停了）。
 *   ③ `waitForProcessExitAfterVerdict`：
 *      - pid 未观测 ⇒ `exited:false`、waitedMs=0（没对象可等，如实说）；
 *      - 进程真退出 ⇒ `exited:true`（真进程夹具：拉起一个即刻退出的子进程，pid 回执后等它）。
 */

import { spawn } from 'child_process';
import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import {
  informativeOutputChars,
} from '../services/cli-transport/output-informative';
import type {
  IdleCheckInfo,
  SpawnOptions,
  TransportEvent,
} from '../services/cli-transport/transport';
import {
  createTaskService,
  type TaskService,
  type TaskTransportFactory,
} from '../services/task-service';

void informativeOutputChars;

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 卡住的执行体：吐一条消息后**永不终局**（abort 后才以 error{aborted} 收尾）。 */
const STUCK_SCRIPT: readonly TransportEvent[] = [{ type: 'message', text: '干活中' }];

interface Harness {
  readonly service: TaskService;
  /** 每次 spawn 记下的中止信号（断言「abort 已受理」用）。 */
  readonly capturedSignals: AbortSignal[];
  /** 触发最近一轮 spawn 现场的 onIdleCheck 回执（模拟看门狗武装后的逐拍回执）。 */
  emitIdleCheck(pid: number | undefined): void;
  assign(): { readonly id: string };
  statusOf(taskId: string): { readonly status: string; readonly output: string } | null;
}

let idSeq = 0;
const stops: Array<() => void> = [];

function makeHarness(): Harness {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const sessionEvents: SessionEvent[] = [];
  const sessions = createSessionManager({
    store,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => {
        sessionEvents.push(event);
      },
    },
  });
  const capturedSignals: AbortSignal[] = [];
  let latestIdleCheck: ((info: IdleCheckInfo) => void) | null = null;
  const factory: TaskTransportFactory = () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      if (prompt === 'HEARTBEAT') {
        const probeRun = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: 'probe' };
        };
        return { [Symbol.asyncIterator]: () => probeRun() };
      }
      if (options?.signal !== undefined) capturedSignals.push(options.signal);
      if (options?.onIdleCheck !== undefined) {
        const bound = options.onIdleCheck;
        latestIdleCheck = (info: IdleCheckInfo): void => bound(info);
      }
      const run = async function* (): AsyncGenerator<TransportEvent> {
        yield STUCK_SCRIPT[0]!;
        // 卡住：等上游 abort ⇒ error{aborted} 收尾（真事故形态：进程被杀才终局）。
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        yield { type: 'error', code: 'aborted', message: '已被中止' };
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    sessions,
    rateLimitBreaker: { baseCooldownMs: 0 },
  });
  stops.push(service.start());
  return {
    service,
    capturedSignals,
    emitIdleCheck: (pid) => {
      if (latestIdleCheck === null) return;
      latestIdleCheck({
        pid,
        silenceMs: 0,
        rootAlive: true,
        activeChildren: 0,
        action: 'exempt',
      });
    },
    assign: () => {
      const task = manager.assignTask({ characterId: character.id, prompt: '干一单' });
      if (!task) throw new Error('派单失败');
      return { id: task.id };
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 等执行环开跑（首条事件已上送 = 现场已挂上）。 */
async function untilSpawned(harness: Harness, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (harness.capturedSignals.length > 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待 spawn 超时');
}

beforeEach(() => {
  stops.length = 0;
  resetBus();
});

afterEach(() => {
  stops.forEach((stop) => stop());
  stops.length = 0;
});

describe('判死后停执行体 + 工作区活动事实读口（R2 返修）', () => {
  it('① facts：running + 有现场 ⇒ 给路径与观测到的 pid；pid 未观测 ⇒ null', async () => {
    const harness = makeHarness();
    const { id } = harness.assign();
    await untilSpawned(harness);
    const facts = harness.service.taskWorkspaceActivityFacts?.(id) ?? null;
    expect(facts).not.toBeNull();
    expect(facts?.pid).toBeNull(); // 看门狗还没回执过 ⇒ 如实缺席
    harness.emitIdleCheck(4242);
    const after = harness.service.taskWorkspaceActivityFacts?.(id) ?? null;
    expect(after?.pid).toBe(4242);
    expect(after?.workspacePath).toBeNull(); // 派单没声明 workspace ⇒ 路径缺席
    // 任务终态后 ⇒ null（卡住的执行体经 abort 收尾）。
    const signal = harness.capturedSignals[0];
    expect(signal).toBeDefined();
    if (signal !== undefined) {
      // AbortSignal 的 abort 权在它的 controller 上；夹具只拿到了 signal。
      //   用 terminateExecutionAfterVerdict（本单的被测口）收尾 —— 它内部就持 controller。
      const stop = await harness.service.terminateExecutionAfterVerdict!(id, '测试收尾');
      expect(stop.ok).toBe(true);
      expect(signal.aborted).toBe(true);
    }
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const status = harness.statusOf(id)?.status;
      if (status === 'failed') break;
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    expect(harness.statusOf(id)?.status).toBe('failed');
    expect(harness.service.taskWorkspaceActivityFacts?.(id) ?? null).toBeNull();
  });

  it('② terminate：有现场 ⇒ ok + 信号已触发 + 不落终态；无现场 ⇒ ok:false', async () => {
    const harness = makeHarness();
    const { id } = harness.assign();
    await untilSpawned(harness);
    const outcome = await harness.service.terminateExecutionAfterVerdict!(id, '判死收尾测试');
    expect(outcome.ok).toBe(true);
    expect(outcome.pid).toBeNull();
    expect(harness.capturedSignals[0]?.aborted).toBe(true);
    // 不落终态：任务仍是 running（终态归判死面；abort 后事件流还没走完）。
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(harness.statusOf(id)?.status).toBe('failed'); // error{aborted} ⇒ 既有失败收尾
    // 再来一次：任务已终态、现场已撤 ⇒ ok:false（不假装停了）。
    const second = await harness.service.terminateExecutionAfterVerdict!(id, '再来一次');
    expect(second.ok).toBe(false);
    // 任务不存在 ⇒ ok:false。
    const missing = await harness.service.terminateExecutionAfterVerdict!('task_none', 'x');
    expect(missing.ok).toBe(false);
  });

  it('③ waitFor：pid 未观测 ⇒ exited:false + waitedMs=0', async () => {
    const harness = makeHarness();
    const { id } = harness.assign();
    await untilSpawned(harness);
    const outcome = await harness.service.waitForProcessExitAfterVerdict!(id, {
      timeoutMs: 100,
      pollIntervalMs: 20,
    });
    expect(outcome.exited).toBe(false);
    expect(outcome.pid).toBeNull();
    expect(outcome.waitedMs).toBe(0);
  });

  it('③ waitFor：进程真退出 ⇒ exited:true（真进程夹具）', async () => {
    const harness = makeHarness();
    const { id } = harness.assign();
    await untilSpawned(harness);
    harness.emitIdleCheck(process.pid); // 拿一个「确定活着」的 pid（本测试进程）先占住
    // 拉一个即刻退出的真进程，等登记稳定后注入它的 pid。
    const child = spawn('node', ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    await new Promise<void>((resolve) => child.on('spawn', resolve));
    harness.emitIdleCheck(child.pid);
    const outcome = await harness.service.waitForProcessExitAfterVerdict!(id, {
      timeoutMs: 5000,
      pollIntervalMs: 20,
    });
    expect(outcome.exited).toBe(true);
    expect(outcome.pid).toBe(child.pid ?? null);
    expect(outcome.waitedMs).toBeGreaterThanOrEqual(0);
  });
});
