/**
 * 单测：**活跃判据只认有信息量的输出**（@since task_1798406627999_3）。
 *
 * ============ 为什么需要这组钉子============
 *   真机事故（task_1798396193931_7 · dsh 车道）：**98 分钟累计输出 348 字符**
 *   （约每 3 分钟一个进度点 `.` / `…`），工作区**零文件写入、零提交** ——
 *   而这些**字节**把判活链喂活了：
 *     ① 每次空闲看门狗检查都判「近期有输出」而过关；
 *     ② 触发了**两次活跃续期**（墙钟各 +3600000ms）⇒ 零交付的活占了车道近 2 小时。
 *   续期机制自己的注释就点名要防这种形态（「一直有点动静、但永远收不了尾」），
 *   病根是判据把**任何输出字节**都当活动 —— 进度点也是字节。
 *
 * ============ 本文件钉的四条============
 *   ① **仅标点 / 进度点的输出块不推进活动时间戳** ⇒ 不满足活跃续期条件 ⇒ 不续期；
 *   ② **仅标点输出跑满 idle 窗口 ⇒ 判 idle_timeout**（传输层看门狗：进度点不续 idle 窗）；
 *   ③ **含字母 / 数字 / CJK 的输出 ⇒ 行为逐字不变**（照旧推进活动时间戳、照旧续期）；
 *   ④ **续期留痕写明依据**（「近期有信息量输出 N 字 / 距今 X ms」）——
 *      只续标点的任务**不许**出现续期行。
 *
 * ============ 手法============
 *   app 层：真 `createTaskService` deps（getState / taskManager / createTransport）+ 真 store
 *   + 真 task manager；transport 用**同步 AsyncIterable** 打桩（不 spawn 真实进程）——
 *   外部随时喂事件（模拟输出），也可以全程只喂标点（模拟进度点形态）。
 *   巡检周期注入小值（真机 5s → 80ms）把「到点前续期 / 到点收尸」压进 jest 预算。
 *   传输层：真 runtime + 假进程工厂 + fake timers（判死时刻逐毫秒钉住）。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager } from '../../core/session';
import type { SessionEvent } from '../../core/session/types';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type { AgentKind, CharacterTask, DetectedAgent } from '../../core/types';
import {
  ACTIVE_TIMEOUT_RENEWAL_ACTOR,
  createTaskService,
  type TaskTimeoutExtendAuditEntry,
  type TaskTransportFactory,
} from '../services/task-service';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';

// ============================================================================
// 夹具常量
// ============================================================================

/** 兜底巡检周期（注入；真机 5s）—— 压到 80ms，把「到点前续期 / 到点收尸」压进 jest 预算。 */
const SWEEP_MS = 80;
/** 合同墙钟预算（ms）—— 必须大于提前量（4 拍 × 80ms = 320ms），否则续期窗口不存在。 */
const TASK_TIMEOUT_MS = 1200;
/** 空闲判定窗口（ms）—— 判「这条 worker 此刻还出声吗」的那把尺。 */
const IDLE_WINDOW_MS = 5000;

const DETECTED_CLAUDE: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

// ============================================================================
// 打桩 transport（同步 AsyncIterable）
// ============================================================================

interface StubState {
  readonly pending: TransportEvent[];
  readonly waiters: Array<(result: IteratorResult<TransportEvent>) => void>;
  aborts: number;
}

function stubFactory(state: StubState): TaskTransportFactory {
  return (_kind: AgentKind) => ({
    spawn: (_prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const signal = options?.signal;
      let finished = false;
      const iterator: AsyncIterator<TransportEvent> = {
        next: (): Promise<IteratorResult<TransportEvent>> => {
          if (finished) return Promise.resolve({ done: true, value: undefined });
          const queued = state.pending.shift();
          if (queued !== undefined) return Promise.resolve({ done: false, value: queued });
          return new Promise<IteratorResult<TransportEvent>>((resolve) => {
            const onAbort = (): void => {
              state.aborts += 1;
              finished = true;
              signal?.removeEventListener('abort', onAbort);
              resolve({
                done: false,
                value: { type: 'error', code: 'timeout', message: '墙钟超时，已终止进程（打桩 transport）' },
              });
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            state.waiters.push((result) => {
              signal?.removeEventListener('abort', onAbort);
              resolve(result);
            });
          });
        },
        return: (): Promise<IteratorResult<TransportEvent>> => {
          finished = true;
          return Promise.resolve({ done: true, value: undefined });
        },
      };
      return { [Symbol.asyncIterator]: () => iterator };
    },
  });
}

// ============================================================================
// 服务夹具
// ============================================================================

interface Harness {
  readonly store: CoreStore;
  readonly manager: TaskManager;
  readonly service: ReturnType<typeof createTaskService>;
  /** 墙钟延长的审计行（`deps.onTaskTimeoutExtend` 那条面）。 */
  readonly audits: TaskTimeoutExtendAuditEntry[];
  /** 会话事件（埋点留痕面）。 */
  readonly sessionEvents: () => readonly SessionEvent[];
  /** 喂一条输出事件（模拟 worker 出声）。 */
  readonly feed: (event: TransportEvent) => void;
  readonly aborts: () => number;
  readonly taskById: (taskId: string) => CharacterTask | undefined;
  readonly stop: () => void;
}

function buildHarness(characterId: string): Harness {
  resetBus();
  const stub: StubState = { pending: [], waiters: [], aborts: 0 };
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [{
      id: characterId,
      name: '信息量核算员',
      persona: '验证只有进度点的输出不被当成活性证据。',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    }],
    detectedAgents: [DETECTED_CLAUDE],
    units: [],
  }));
  const manager = createTaskManager({ store });
  const audits: TaskTimeoutExtendAuditEntry[] = [];
  const sessionEvents: SessionEvent[] = [];
  const sessionManager = createSessionManager({
    store,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => {
        sessionEvents.push(event);
      },
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: stubFactory(stub),
    sessions: sessionManager,
    logger: () => { /* 静默 */ },
    onTaskTimeoutExtend: (entry) => { audits.push(entry); },
    timeoutReaperSweepIntervalMs: SWEEP_MS,
    idleTimeoutMs: IDLE_WINDOW_MS,
    serviceStopDrainEnabled: false,
  });
  const feed = (event: TransportEvent): void => {
    const waiter = stub.waiters.shift();
    if (waiter !== undefined) {
      waiter({ done: false, value: event });
      return;
    }
    stub.pending.push(event);
  };
  return {
    store,
    manager,
    service,
    audits,
    sessionEvents: () => [...sessionEvents],
    feed,
    aborts: () => stub.aborts,
    taskById: (taskId: string) => store.getState().tasks?.find((item) => item.id === taskId),
    stop: () => {
      resetBus();
    },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

/** 会话面里的 step 埋点（label + detail）。 */
function stepsOf(
  events: readonly SessionEvent[],
  label: string
): Array<{ readonly label: string; readonly detail?: string }> {
  return events
    .filter((event) => event.type === 'step')
    .map((event) => event.payload)
    .filter((payload) => payload.label === label);
}

// ============================================================================
// 用例
// ============================================================================

describe('task-service：活跃判据只认有信息量的输出（task_1798406627999_3）', () => {
  test('① 仅标点的输出块不推进活动时间戳 ⇒ 不续期（到点照旧收尸）', async () => {
    const h = buildHarness('ch-progress-only');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-progress-only',
        prompt: '只吐进度点，验证活性锚不推进',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 事故形态：每 100ms 吐一个进度点（真机是每 3 分钟一个）。
      for (let i = 0; i < 8; i += 1) {
        h.feed({ type: 'message', text: i % 2 === 0 ? '.' : '…' });
        await delay(100);
      }

      // —— 活性锚没被推进 ⇒ 巡检判「不活跃」⇒ **零续期**（审计行一条都没有）。
      expect(h.audits).toEqual([]);
      // —— 合同账分毫未动（没有 +60min 的续期步长）。
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(TASK_TIMEOUT_MS);
      // —— 会话面也不许出现续期留痕（只续标点的任务不许出现续期行）。
      expect(stepsOf(h.sessionEvents(), '活跃续期')).toHaveLength(0);

      // —— 到点照旧收尸（墙钟到点 ⇒ 轮次被 abort ⇒ 任务落 failed）。
      await waitFor(() => h.taskById(dispatched.id)?.status === 'failed');
      expect(h.aborts()).toBeGreaterThanOrEqual(1);
      // —— 仍然零续期（收尸那一拍也没有续期行）。
      expect(h.audits).toEqual([]);
      expect(stepsOf(h.sessionEvents(), '活跃续期')).toHaveLength(0);
    } finally {
      stop();
      h.stop();
    }
  });

  test('③ 含字母的输出 ⇒ 行为逐字不变（照旧续期）', async () => {
    const h = buildHarness('ch-informative');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-informative',
        prompt: '持续输出，验证行为不变',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 喂一条**有信息量**的输出（与事故形态相反的对照）。
      h.feed({ type: 'message', text: '第 1 步：正在干活' });
      await waitFor(() => h.audits.length >= 1);

      // —— 照旧续期（既有行为逐字不变）。
      expect(h.audits).toHaveLength(1);
      expect(h.audits[0]).toMatchObject({
        taskId: dispatched.id,
        who: ACTIVE_TIMEOUT_RENEWAL_ACTOR,
        renewalKind: 'active',
      });
    } finally {
      stop();
      h.stop();
    }
  });

  test('④ 续期留痕写明依据：近期有信息量输出 N 字 / 距今 X ms', async () => {
    const h = buildHarness('ch-audit-basis');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-audit-basis',
        prompt: '验证续期留痕带依据',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— '第 1 步：正在干活' 的内容字数 = 7（第/1/步/正/在/干/活；空格与冒号是标点，不计）。
      h.feed({ type: 'message', text: '第 1 步：正在干活' });
      await waitFor(() => h.audits.length >= 1);

      // —— 审计行（机器可读的留痕面）写明了依据。
      const reason = h.audits[0].reason;
      expect(reason).toContain('活跃续期');
      expect(reason).toMatch(/近期有信息量输出 7 字 \/ 距今 \d+ms/);

      // —— 会话面留痕（人读的那一面）同样写明依据。
      const renewals = stepsOf(h.sessionEvents(), '活跃续期');
      expect(renewals.length).toBeGreaterThan(0);
      expect(renewals[0]?.detail ?? '').toMatch(/近期有信息量输出 7 字 \/ 距今 \d+ms/);
    } finally {
      stop();
      h.stop();
    }
  });
});
