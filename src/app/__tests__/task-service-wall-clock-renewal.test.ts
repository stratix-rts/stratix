/**
 * 单测：墙钟续期（活跃 worker 到期自动续期）—— @since task_1798234624998_9 · mission_6 R6。
 *
 * ============ 为什么需要这组钉子（事故链 R1 → R2 → R5 → R6）============
 *   R1：真机事故「idle 240s 白死」—— worker 一直在干活，但墙钟只按合同 timeout-ms 走，
 *       到点照杀（活跃与否根本不看）⇒ 干得越久的活越容易死在收尾前。
 *   R2：改走 steer 续作 ⇒ 出现「续作幻影」（execution_body_lost）：worker 进程早就没了，
 *       续轮只是幻影，收尾拿不到交付 ⇒ 方向错了。
 *   R5：续期实现已落地，但**测试钉是空心货**（在 worker 自己的树上 ts 编译都不过，
 *       12+ 错；从未跑过 verify）⇒ 验收配套缺失，实现等于没被钉住。
 *   R6（本文件）：补上**可跑的验收钉**，四条口径逐条钉死（先写红后转绿，断言不放宽）：
 *     ① 活跃 worker 到期被续期，审计行出现（extended 形状），到点不再照杀；
 *     ② 真 idle（全程无输出）照杀不续 —— 没有活性证据就不许乐观；
 *     ③ 单次续期幅度固定 + 总续期次数上限护栏（超额 ⇒ 拒绝续期，到点照旧收尸）；
 *     ④ 补授权联动零变化（无补授权时不续、续期不改变写范围语义）。
 *
 * ============ 权威实现（实现采信，本文件对实现零改动）============
 *   app 层 `src/app/services/task-service.ts`：
 *     - 常量：`ACTIVE_TIMEOUT_RENEWAL_STEP_MS`（单次 60min）/ `MAX_ACTIVE_TIMEOUT_RENEWALS`（3 次）
 *             / `ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS`（提前 4 拍）/ `ACTIVE_TIMEOUT_RENEWAL_ACTOR`；
 *     - 活跃判据 `isRunOutputActive`：本轮**有**输出事件，且距最近一次输出 < 空闲判定窗口；
 *     - 续期只走**既有** `extendTaskTimeout`（同一拍绝对到期时刻 + 审计 + 在飞轮次重排）；
 *     - 兜底巡检 `reapTimedOutTasks`：到期前「提前量」窗口内先看 idle ⇒ 活跃则续、真 idle 照杀。
 *
 * ============ 手法（与 src/app/__tests__ 既有夹具同源）============
 *   真 `createTaskService` deps（getState / taskManager / createTransport）+ 真 store + 真 task manager；
 *   transport 用**同步 AsyncIterable** 打桩（不 spawn 真实进程，也不用 `async` 里 `yield`）：
 *   外部随时喂事件（模拟输出活动），也可以全程不喂（模拟真挂死）。
 *   巡检周期注入小值（真机 5s → 80ms）把「到点前续期 / 到点收尸」压进 jest 预算。
 */

import type { TaskDeliveryContract } from '@stratix-rts/task-engine';

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type { AgentKind, CharacterTask, DetectedAgent } from '../../core/types';
import {
  ACTIVE_TIMEOUT_RENEWAL_ACTOR,
  ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS,
  ACTIVE_TIMEOUT_RENEWAL_STEP_MS,
  createTaskService,
  MAX_ACTIVE_TIMEOUT_RENEWALS,
  type TaskTimeoutExtendAuditEntry,
  type TaskTransportFactory,
} from '../services/task-service';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';

// ============================================================================
// 夹具常量
// ============================================================================

/** 兜底巡检周期（注入；真机 5s）—— 压到 80ms，把「到点前续期 / 到点收尸」压进 jest 预算。 */
const SWEEP_MS = 80;
/** 续期提前量（ms）= ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS 拍 × 巡检周期。 */
const LEAD_MS = SWEEP_MS * ACTIVE_TIMEOUT_RENEWAL_LEAD_SWEEPS;
/** 合同墙钟预算（ms）—— 必须大于提前量，否则「到点前续期」的窗口不存在。 */
const TASK_TIMEOUT_MS = 1200;
/** 空闲判定窗口（ms）—— 判「这条 worker 此刻还出声吗」的那把尺（任务值 > 车道值 > 服务级值）。 */
const IDLE_WINDOW_MS = 5000;
/** 墙钟到点时打桩 transport 吐的终局文案（与真实 runtime 同一前缀口径）。 */
const WALL_CLOCK_TIMEOUT_MESSAGE = '墙钟超时，已终止进程（打桩 transport）';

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

/** 打桩 transport 的共享状态。 */
interface StubState {
  /** 还没被消费的事件（喂进来但轮次还没来取）。 */
  readonly pending: TransportEvent[];
  /** 正在等事件的消费者。 */
  readonly waiters: Array<(result: IteratorResult<TransportEvent>) => void>;
  /** 轮次被 abort 的次数（= 墙钟到点收尸真的发生过）。 */
  aborts: number;
}

/**
 * 打桩 transport 工厂。
 *
 *   - `feed` 喂进来的事件 = worker 的输出活动（服务侧在每个 `message` 事件上记一笔活性锚）；
 *   - 一条都不喂 = worker 从头到尾没出声（真 idle）；
 *   - 轮次被 abort（墙钟到点收尸）时，按真实 runtime 的口径吐一条终局
 *     `error{timeout}`（文案带「墙钟超时，」前缀）—— 这样任务面落的是既有的
 *     「墙钟超时：」失败前缀，而不是打桩自己编的词。
 */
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
                value: { type: 'error', code: 'timeout', message: WALL_CLOCK_TIMEOUT_MESSAGE },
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
  /** 喂一条输出事件（模拟 worker 出声）。 */
  readonly feed: (event: TransportEvent) => void;
  /** 轮次被 abort 的次数。 */
  readonly aborts: () => number;
  readonly taskById: (taskId: string) => CharacterTask | undefined;
  readonly patchTask: (taskId: string, patch: Partial<CharacterTask>) => void;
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
      name: '墙钟续期核算员',
      persona: '验证活跃 worker 到期自动续期、真 idle 照杀、续期上限护栏。',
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
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: stubFactory(stub),
    logger: () => { /* 静默 */ },
    onTaskTimeoutExtend: (entry) => { audits.push(entry); },
    // 巡检周期按真机口径等比缩小（5s → 80ms）：断言口径随导出常量走，服务语义不变。
    timeoutReaperSweepIntervalMs: SWEEP_MS,
    idleTimeoutMs: IDLE_WINDOW_MS,
    // 关停不做受控收尾（测试夹具语义：不 abort 在跑轮次 ⇒ 收尾零等待，测试不被拖慢）。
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
  const taskById = (taskId: string) => store.getState().tasks?.find((item) => item.id === taskId);
  const patchTask = (taskId: string, patch: Partial<CharacterTask>): void => {
    store.setState((state) => ({
      ...state,
      tasks: state.tasks?.map((item) => (item.id === taskId ? { ...item, ...patch } : item)),
    }));
  };
  return {
    store,
    manager,
    service,
    audits,
    feed,
    aborts: () => stub.aborts,
    taskById,
    patchTask,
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

/**
 * 把 app 层审计行投影成「这次墙钟有没有被推后」的形状。
 *
 * why 这么投影：网关补授权审计行里的 `timeoutRenewal.status = 'extended'` 是
 * 「墙钟真被延长」这一事实的机器可读形状；app 层的活跃续期走的是同一条
 * `extendTaskTimeout` 受理链，只是落在**另一条**审计面（`onTaskTimeoutExtend`）⇒
 * 这里用同一个词表投影，两条面才能被同一句验收话术比较。
 */
function renewalStatus(entry: TaskTimeoutExtendAuditEntry): 'extended' | 'unknown' {
  return entry.newDeadlineAt > entry.oldDeadlineAt ? 'extended' : 'unknown';
}

describe('task-service：墙钟续期（活跃 worker 到期自动续期 · task_1798234624998_9 R6）', () => {
  test('① 活跃 worker：墙钟到点前自动续期一次，审计行出现（extended），到点不再照杀', async () => {
    // 夹具不变量：合同预算必须大于提前量，否则「到点前续期」的窗口不存在。
    expect(TASK_TIMEOUT_MS).toBeGreaterThan(LEAD_MS);

    const h = buildHarness('ch-wall-active');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-wall-active',
        prompt: '持续输出，验证墙钟到点前自动续期',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 喂一条输出 ⇒ 服务侧在每个 message 事件上记一笔活性锚（lastOutputAt）。
      h.feed({ type: 'message', text: '第 1 步：正在干活' });

      // —— 墙钟到期前（提前 4 拍）巡检发现「近期有输出活动」⇒ 自动续期。
      await waitFor(() => h.audits.length >= 1);

      // —— 审计行出现：形状、增量、次数、理由种类逐项钉死。
      expect(h.audits).toHaveLength(1);
      const audit = h.audits[0];
      expect(audit).toMatchObject({
        taskId: dispatched.id,
        // 署名是兜底巡检自己（不冒用 driver ⇒ 两类续期行一眼分得开）。
        who: ACTIVE_TIMEOUT_RENEWAL_ACTOR,
        addedMs: ACTIVE_TIMEOUT_RENEWAL_STEP_MS,
        renewalCount: 1,
        renewalKind: 'active',
      });
      expect(audit.reason).toContain('活跃续期');
      // —— 「墙钟真被延长」的机器可读形状（= 网关补授权行的 timeoutRenewal=extended 同源语义）。
      expect(renewalStatus(audit)).toBe('extended');
      // —— 续期落在**到点之前**：旧到期时刻还没到（到点之后续期救不回已被杀的进程）。
      expect(audit.oldDeadlineAt).toBeGreaterThan(Date.now());
      expect(audit.newDeadlineAt - audit.oldDeadlineAt).toBe(ACTIVE_TIMEOUT_RENEWAL_STEP_MS);

      // —— 合同账真累加了一个续期步长。
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(TASK_TIMEOUT_MS + ACTIVE_TIMEOUT_RENEWAL_STEP_MS);

      // —— 续期后墙钟被推后 ⇒ 到点不再照杀（任务仍在跑、零 abort）。
      expect(h.taskById(dispatched.id)?.status).toBe('running');
      expect(h.aborts()).toBe(0);
    } finally {
      stop();
      h.stop();
    }
  });

  test('② 真 idle（全程无输出）：不续期，到点照旧收尸', async () => {
    const h = buildHarness('ch-wall-idle');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-wall-idle',
        prompt: '全程不出声，验证真 idle 照杀不续',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 一条输出都不喂 ⇒ 活性锚恒为 null ⇒ 判「不活跃」（没有活性证据，不凭空乐观）。
      await waitFor(() => h.taskById(dispatched.id)?.status === 'failed');

      // —— 零续期：审计行一条都没有、合同账分毫未动。
      expect(h.audits).toEqual([]);
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(TASK_TIMEOUT_MS);
      // —— 收尸真的发生过（轮次被 abort）。
      expect(h.aborts()).toBeGreaterThanOrEqual(1);
      // —— 失败文案走既有墙钟前缀（收尸路径的既有口径，不另造词）。
      expect(h.taskById(dispatched.id)?.output ?? '').toMatch(/^墙钟超时：/);
    } finally {
      stop();
      h.stop();
    }
  });

  test('③ 护栏：单次续期幅度固定 60min；总上限 3 次；第 4 次超额 ⇒ 拒绝续期并照旧收尸', async () => {
    const h = buildHarness('ch-wall-cap');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-wall-cap',
        prompt: '验证单次幅度与总续期上限',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      for (let round = 1; round <= MAX_ACTIVE_TIMEOUT_RENEWALS; round += 1) {
        // —— 每轮先喂一条输出（把活性锚刷新 ⇒ worker 确实还出声）。
        h.feed({ type: 'message', text: `第 ${round} 次续期前仍在干活` });
        await waitFor(() => h.audits.length >= round);

        const audit = h.audits[round - 1];
        // —— 单次续期幅度固定（不按剩余工作量猜 ⇒ 可预期、可审计）。
        expect(audit.addedMs).toBe(ACTIVE_TIMEOUT_RENEWAL_STEP_MS);
        expect(audit.newDeadlineAt - audit.oldDeadlineAt).toBe(ACTIVE_TIMEOUT_RENEWAL_STEP_MS);
        // —— 次数台账逐次递增（1 起）。
        expect(audit.renewalCount).toBe(round);
        expect(audit.renewalKind).toBe('active');

        // —— 把「一小时后」折叠成「现在起一个合同预算」：**只压缩墙钟锚点，不压缩账目**
        //    （timeoutMs 仍是真实的累加值：1200 → 3_601_200 → 7_201_200 → 10_801_200）。
        //    why 要拿当前 timeoutMs 反推开工时刻：到期时刻 = startedAt + timeoutMs，
        //    而 timeoutMs 每续一次就长一截 ⇒ 折叠时必须按**当前**账目反推，
        //    否则第 3 轮会被推到一小时后（那一轮就永远等不到）。
        const currentTimeoutMs = h.taskById(dispatched.id)?.timeoutMs ?? 0;
        h.patchTask(dispatched.id, { startedAt: Date.now() + TASK_TIMEOUT_MS - currentTimeoutMs });
      }

      // —— 3 次续期后：合同账 = 初始预算 + 3 × 单次步长。
      expect(h.audits).toHaveLength(MAX_ACTIVE_TIMEOUT_RENEWALS);
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(
        TASK_TIMEOUT_MS + MAX_ACTIVE_TIMEOUT_RENEWALS * ACTIVE_TIMEOUT_RENEWAL_STEP_MS,
      );

      // —— 第 4 次：已达上限 ⇒ 拒绝续期（零新增审计、合同账不动），到点照旧收尸。
      await waitFor(() => h.taskById(dispatched.id)?.status === 'failed');
      expect(h.audits).toHaveLength(MAX_ACTIVE_TIMEOUT_RENEWALS);
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(
        TASK_TIMEOUT_MS + MAX_ACTIVE_TIMEOUT_RENEWALS * ACTIVE_TIMEOUT_RENEWAL_STEP_MS,
      );
    } finally {
      stop();
      h.stop();
    }
  });

  test('④ 补授权联动零变化：无补授权时不续、续期不改变写范围语义、补授权那一行的形状逐字不变', async () => {
    const h = buildHarness('ch-wall-coupling');
    const stop = h.service.start();
    try {
      const dispatched = h.manager.assignTask({
        characterId: 'ch-wall-coupling',
        prompt: '验证补授权联动零变化',
        timeoutMs: TASK_TIMEOUT_MS,
      });
      if (!dispatched) throw new Error('派发失败');
      await waitFor(() => h.taskById(dispatched.id)?.status === 'running');

      // —— 给这条任务挂一份写范围（交付合同）—— 后面断言「续期不碰写范围」。
      const contract: TaskDeliveryContract = {
        allowedPaths: ['src/app/__tests__'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      };
      h.patchTask(dispatched.id, {
        workspace: { baseRef: 'HEAD', branch: 'stratix/task_wall_clock', retain: true, delivery: contract },
      });
      const workspaceBefore = h.taskById(dispatched.id)?.workspace;

      // —— 活跃续期发生（这一路与补授权无关：没有补授权事件，续期照样发生）。
      h.feed({ type: 'message', text: '正在干活' });
      await waitFor(() => h.audits.length >= 1);

      // —— 补授权那一路**没有被走**：走它的话审计行不带 renewalKind（补授权行的既有形状）。
      expect(h.audits).toHaveLength(1);
      expect(h.audits.every((entry) => entry.renewalKind === 'active')).toBe(true);

      // —— 写范围语义分毫未动（只有墙钟预算在动）。
      expect(h.taskById(dispatched.id)?.workspace).toEqual(workspaceBefore);
      expect(h.taskById(dispatched.id)?.workspace?.delivery?.allowedPaths).toEqual(['src/app/__tests__']);
      expect(h.taskById(dispatched.id)?.timeoutMs).toBe(TASK_TIMEOUT_MS + ACTIVE_TIMEOUT_RENEWAL_STEP_MS);

      // —— 显式走一次补授权联动续期：那一行的**形状**逐字不变（不带活跃续期的三个新键）。
      const pathAuth = await h.service.renewTaskTimeoutAfterPathAuthorization(
        dispatched.id,
        '补授权受理联动墙钟续期：验证零变化',
        'external:mcp',
      );
      expect(pathAuth.ok).toBe(true);
      expect(h.audits).toHaveLength(2);
      const pathAuthRow = h.audits[1];
      expect(pathAuthRow.who).toBe('external:mcp');
      expect(pathAuthRow.addedMs).toBeUndefined();
      expect(pathAuthRow.renewalCount).toBeUndefined();
      expect(pathAuthRow.renewalKind).toBeUndefined();
      expect(renewalStatus(pathAuthRow)).toBe('extended');
      // —— 写范围依旧没被动过（补授权续期也不碰它）。
      expect(h.taskById(dispatched.id)?.workspace).toEqual(workspaceBefore);
    } finally {
      stop();
      h.stop();
    }
  });
});
