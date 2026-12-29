/**
 * 单测：**判死连清**（@since task_1798514396126_81）。
 *
 * 三钉（全部走服务内既有通路，不造第二套机制）：
 *   ① 判死后连清 worker 组：外部判死（failTask 直落终态，不经过 runTask 收尾协程）⇒
 *      服务在 task.failed 拍调判死撤组口（verdictCgroupSweep 端口，测试注入假件——
 *      绝不碰真 /sys/fs/cgroup）；一任务一次（重复终态事件不重复撤）。
 *   ② 槽释放自动补拉：判死卡死的执行槽有界等待执行环自己的收尾兑现；等到界仍卡 ⇒
 *      兜底 releaseBusy + pump（幂等；挂单占位尊重 releaseBusy 既有闸）。
 *      正常路径（执行环自己收尾）不插手 —— 零回退钉。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type {
  IdleCheckInfo,
  SpawnOptions,
  TransportEvent,
} from '../services/cli-transport/transport';
import {
  createTaskService,
  type CgroupVerdictSweepOutcome,
  type TaskService,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具（同 verdict-stop-after-fail.test.ts 的 makeHarness 形状）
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

interface Harness {
  readonly service: TaskService;
  /** core 任务域写入面（外部判死 / 正常完成的直发口 —— 网关判死路径用的同一面）。 */
  readonly manager: ReturnType<typeof createTaskManager>;
  /** 每次 spawn 记下的中止信号。 */
  readonly capturedSignals: AbortSignal[];
  /** 判死撤组口的调用账（taskId 逐条）与应答（用例改写 reply）。 */
  readonly sweep: { calls: string[]; reply: CgroupVerdictSweepOutcome };
  /** 派单（busy 占住后立即返回）。 */
  assign(): { readonly id: string };
  /** 世界态里那条任务。 */
  taskOf(taskId: string): { readonly id: string; readonly characterId: string; readonly status: string } | null;
}

let idSeq = 0;
const stops: Array<() => void> = [];

/** 卡住的执行体：吐一条消息后**永不终局**（abort 后才以 error{aborted} 收尾）。 */
function makeStuckFactory(
  capturedSignals: AbortSignal[]
): TaskTransportFactory {
  return () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      if (prompt === 'HEARTBEAT') {
        const probeRun = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: 'probe' };
        };
        return { [Symbol.asyncIterator]: () => probeRun() };
      }
      if (options?.signal !== undefined) capturedSignals.push(options.signal);
      const run = async function* (): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text: '干活中' };
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        yield { type: 'error', code: 'aborted', message: '已被中止' };
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
}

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
  const sweep: { calls: string[]; reply: CgroupVerdictSweepOutcome } = {
    calls: [],
    reply: { removed: true, reason: null },
  };
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: makeStuckFactory(capturedSignals),
    taskManager: manager,
    sessions,
    rateLimitBreaker: { baseCooldownMs: 0 },
    verdictCgroupSweep: (taskId) => {
      sweep.calls.push(taskId);
      return Promise.resolve(sweep.reply);
    },
  });
  stops.push(service.start());
  return {
    service,
    manager,
    capturedSignals,
    sweep,
    assign: () => {
      const task = manager.assignTask({ characterId: character.id, prompt: '干一单' });
      if (!task) throw new Error('派单失败');
      return { id: task.id };
    },
    taskOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found
        ? { id: found.id, characterId: found.characterId, status: found.status }
        : null;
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

// ============================================================================
// ① 判死后连清 worker 组
// ============================================================================

describe('判死连清（task_1798514396126_81）', () => {
  it('① 外部判死落终态 ⇒ 撤组口按任务号被调（一任务一次）', async () => {
    const harness = makeHarness();
    const { manager } = harness;
    const { id } = harness.assign();
    await untilSpawned(harness);
    expect(harness.sweep.calls).toEqual([]); // 没判死就不撤

    // —— 外部判死：绕过服务收尾协程，直落 failed 终态（网关失联判死的形态）——
    const ok = manager.failTask(id, '失联判死（外部直发）');
    expect(ok).not.toBeNull();
    expect(harness.taskOf(id)?.status).toBe('failed');
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(harness.sweep.calls).toEqual([id]);

    // —— 重复终态事件（外部判死路径重发）不重复撤 ——
    manager.failTask(id, '同一条的第二次判死');
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(harness.sweep.calls).toEqual([id]);
  });

  it('①b 撤组口如实透传失败档（非空残留 / 探测不可用只留痕、不打死终态链）', async () => {
    const harness = makeHarness();
    const { manager } = harness;
    const { id } = harness.assign();
    await untilSpawned(harness);
    harness.sweep.reply = { removed: false, reason: '组 /x/stratix-worker-1 非空残留' };
    const ok = manager.failTask(id, '失联判死（外部直发）');
    expect(ok).not.toBeNull();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(harness.sweep.calls).toEqual([id]);
    // 终态链不被撤组结果绑架：任务照常落 failed。
    expect(harness.taskOf(id)?.status).toBe('failed');
  });

  // ==========================================================================
  // ② 槽释放自动补拉
  // ==========================================================================

  it('② 外部判死卡死的槽 ⇒ 兜底释放并续泵下一条', async () => {
    const harness = makeHarness();
    const { manager } = harness;
    const first = harness.assign();
    await untilSpawned(harness);
    // 同角色再排一条：停在队列（并发 1）。
    const second = harness.assign();

    // 外部判死第一条：终态落地，但执行环收尾协程被卡（运行中任务外部 fail 的真事故形态）。
    expect(manager.failTask(first.id, '失联判死（外部直发）')).not.toBeNull();
    expect(harness.taskOf(first.id)?.status).toBe('failed');

    // 到界（>2s 有界等待）后槽被兜底释放，下一条被泵起。
    await new Promise<void>((resolve) => setTimeout(resolve, 2600));
    expect(harness.taskOf(second.id)?.status).not.toBe('queued');
    expect(harness.capturedSignals.length).toBeGreaterThan(1); // 第二条已 spawn
  }, 15000);

  it('②b 既有失败链自己放槽（受控停止）⇒ 补拉让路不重复动作', async () => {
    const harness = makeHarness();
    const first = harness.assign();
    await untilSpawned(harness);
    const second = harness.assign();

    // —— 既有失败链路：中止受理（服务自己的停止链）——
    //   abort ⇒ 桩 transport 以 error{aborted} 收尾 ⇒ runTask 收尾协程自己 releaseBusy + pump。
    const stopped = await harness.service.stopTask(first.id, '既有停止链的受控停止');
    expect(stopped).toMatchObject({ ok: true });

    // 既有链自己放槽 ⇒ 第二条**不用等** 2s 有界等待就被泵起（补拉只在等到界才出手）。
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    expect(harness.taskOf(first.id)?.status).toBe('failed');
    expect(harness.taskOf(second.id)?.status).not.toBe('queued');
    expect(harness.capturedSignals.length).toBeGreaterThan(1);
    // 撤组账只在终态拍记一笔（一任务一次）。
    expect(harness.sweep.calls).toEqual([first.id]);
  }, 15000);
});
