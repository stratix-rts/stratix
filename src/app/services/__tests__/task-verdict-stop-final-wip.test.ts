/**
 * 单测：**判死后 WIP 快照以最终工作区为准**（@since task_1798442887934_48 · R3 返修 ·
 *   需求②「判死后进程真停 + 留痕」的验收钉子③，执行环侧）。
 *
 * 事故形状（真机 task_1798406627999_3）：失联探测判 idle_timeout ⇒ 任务落 failed ⇒ 执行体进程
 *   **没人去停**，又跑了 2.5 分钟并改写工作区 ⇒ 宣判那一拍的快照 ≠ 最终工作区。
 * 修法（B R2 task_1798415958456_27）：判死面落终态**之后**受理一次中止（`terminateExecutionAfterVerdict`
 *   ⇒ runtime 杀整棵树 + 收割 ⇒ 终局 error 事件）；abort 后的收尾由**既有失败链**接管 ——
 *   `failTaskWithRescue` 先 `settleTaskWorkspace`（WIP 快照按**此刻**工作区落）再 `manager.failTask`
 *   （对已终态任务返回 null，历史不改写）。
 *
 * 这里钉三件事（真 store + 真 task manager + 假 transport + 假租约）：
 *   ① **时序**：判死（core 直落 failed）→ 进程临终写入 → 终局 error → `settle` —— WIP 快照采样
 *      发生在临终写入**之后**（快照里有 late.txt），不是宣判那一拍（那一拍工作区只有 early.txt）；
 *   ② **历史不改写**：abort 后的失败链不改判死原因（output 仍以 `空闲超时：` 开头 ⇒ idle_timeout 码）；
 *   ③ **只结算一次**：租约 settle 恰一次、outcome=failed（不因「判死 + 中止」两条路而双结算）。
 *
 * 禁止事项：不 mock 状态机 / 失败链（验的就是它们与判死面的时序）；不起真进程（进程真停的 proc
 *   事实判定归 waitForProcessExitAfterVerdict，已由 src/app/__tests__/verdict-stop-after-fail.test.ts 钉；
 *   组合根接线与留痕措辞归 boot-lost-contact-verdict-stop / verdict-execution-stopper 两组单测）。
 */

import { resetBus } from '../../../core/bus';
import { createSessionManager } from '../../../core/session';
import { createTaskManager } from '../../../core/task';
import { createStore } from '../../../core/store';
import type { CharacterView, DetectedAgent } from '../../../core/types';
import type { IdleCheckInfo, SpawnOptions, TransportEvent } from '../cli-transport/transport';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../task-workspace-lifecycle';
import {
  createTaskService,
  type TaskService,
  type TaskTransportFactory,
} from '../task-service';

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-verdict-wip',
  name: '照野',
  persona: '先量再画。',
  level: 6,
  experience: 1570,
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

/** 判死面（boot 的 orphanTaskWriter）写进 failed.output 的原因：前缀即 idle_timeout 分类码判据。 */
const VERDICT_REASON =
  '空闲超时：失联探测判定 timeout（最后活动=1，判定时刻=2，任务=<id>）';

interface Harness {
  readonly service: TaskService;
  readonly timeline: string[];
  /** 假工作区里的文件（settle 采样时读到的那一份）。 */
  readonly workspaceFiles: string[];
  /** 租约 settle 的每次调用记录（outcome + 当时读到的工作区文件）。 */
  readonly settleCalls: ReadonlyArray<{ readonly outcome: string; readonly files: readonly string[] }>;
  readonly spawned: () => boolean;
  assign(): { readonly id: string };
  failFromVerdict(taskId: string): unknown;
  taskOf(taskId: string): { readonly status: string; readonly output: string } | null;
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${what}`);
    await delay(10);
  }
}

const stops: Array<() => void> = [];

function makeHarness(): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const sessions = createSessionManager({
    store,
    persist: { persistSession: () => undefined, persistEvent: () => undefined },
  });

  const timeline: string[] = [];
  const workspaceFiles: string[] = [];
  const settleCalls: Array<{ outcome: string; files: string[] }> = [];
  let spawnCount = 0;

  /**
   * 假执行体：吐一条消息后**永不终局**，直到收到 abort —— 收到后先做一次「临终写入」
   * （真机形状：worker 在被判死之后还在改工作区），再以 error{aborted} 收尾
   * （= runtime 杀树 + 收割之后才产出终局事件的时序）。
   */
  const factory: TaskTransportFactory = () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      if (prompt === 'HEARTBEAT') {
        const probeRun = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: 'probe' };
        };
        return { [Symbol.asyncIterator]: () => probeRun() };
      }
      spawnCount += 1;
      if (options?.onIdleCheck !== undefined) {
        // 看门狗回执：pid 未观测（夹具没有真进程）—— 不编造 pid。
        options.onIdleCheck({
          pid: undefined,
          silenceMs: 0,
          rootAlive: true,
          activeChildren: 0,
          action: 'exempt',
        } satisfies IdleCheckInfo);
      }
      const signal = options?.signal ?? null;
      const run = async function* (): AsyncGenerator<TransportEvent> {
        timeline.push('spawn');
        workspaceFiles.push('early.txt'); // 开工那一刻的改动（宣判前就在）。
        yield { type: 'message', text: '干活中' };
        await new Promise<void>((resolve) => {
          if (signal === null) {
            resolve();
            return;
          }
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        timeline.push('final-write');
        workspaceFiles.push('late.txt'); // 临终写入（宣判之后、终局事件之前）。
        yield { type: 'error', code: 'aborted', message: '已被中止' };
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });

  /**
   * 假租约：settle 采样**此刻**的工作区文件并记账 —— 「WIP 快照以最终工作区为准」就看这份采样
   * 里有没有 late.txt。headCommit 随采样结果变化（含 late.txt ⇒ wip-final），便于一眼分辨。
   */
  const lifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/fake',
      baseCommit: 'base-commit-1',
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async () => null,
      settle: async ({ outcome }) => {
        const files = [...workspaceFiles];
        settleCalls.push({ outcome, files });
        timeline.push(`settle:${outcome}`);
        return {
          directory: '/tmp/fake-worktree',
          branch: input.workspace.branch ?? 'stratix/fake',
          headCommit: files.includes('late.txt') ? 'wip-final' : 'wip-stale',
          retained: true,
          artifactDirectory: null,
        };
      },
    }),
  };

  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    sessions,
    persistTask: () => undefined,
    onTaskSettled: () => undefined,
    rateLimitBreaker: { baseCooldownMs: 0 },
    workspaceLifecycle: lifecycle,
    cwdProvider: () => '/tmp/project-root',
    logger: () => { /* 静默 */ },
  });
  stops.push(service.start());

  return {
    service,
    timeline,
    workspaceFiles,
    settleCalls,
    spawned: () => spawnCount > 0,
    assign: () => {
      const task = manager.assignTask({
        characterId: character.id,
        prompt: '在工作区里干活直到被判死',
        workspace: { branch: 'stratix/task_verdict_wip', retain: true },
      });
      if (!task) throw new Error('派单失败');
      return { id: task.id };
    },
    failFromVerdict: (taskId) =>
      manager.failTask(taskId, VERDICT_REASON.replace('<id>', taskId)),
    taskOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output ?? '' } : null;
    },
  };
}

beforeEach(() => {
  stops.length = 0;
  resetBus();
});

afterEach(() => {
  stops.forEach((stop) => stop());
  stops.length = 0;
  resetBus();
});

// ============================================================================
// 验收③（执行环侧）：判死后 WIP 快照以最终工作区为准
// ============================================================================

describe('判死后 WIP 快照以最终工作区为准（需求② · 验收③ · 执行环侧）', () => {
  it('判死落 failed ⇒ 受理中止 ⇒ 临终写入 ⇒ 终局 error ⇒ settle：快照含临终写入，且判死原因不被改写', async () => {
    const h = makeHarness();
    const { id } = h.assign();
    await waitFor(() => h.spawned() && h.timeline.includes('spawn'), '执行体拉起');

    // —— 判死面（boot 的 orphanTaskWriter 同款）：core 直落 failed，此刻执行体还在跑 ——
    expect(h.failFromVerdict(id)).not.toBeNull();
    expect(h.taskOf(id)?.status).toBe('failed');
    h.timeline.push('verdict:failed');
    // 宣判这一拍：工作区只有开工改动，且**还没有**结算（快照没落）。
    expect(h.workspaceFiles).toEqual(['early.txt']);
    expect(h.settleCalls).toHaveLength(0);

    // —— 判死收尾：受理一次中止（abort ⇒ runtime 杀树 ⇒ 终局 error）——
    const stop = await h.service.terminateExecutionAfterVerdict!(id, '失联判死收尾：失联探测判定 timeout');
    expect(stop.ok).toBe(true);

    await waitFor(() => h.settleCalls.length > 0, '租约结算落地');

    // ① 时序：spawn → 判死 → 临终写入 → settle；WIP 快照采样在临终写入**之后**。
    expect(h.timeline).toEqual(['spawn', 'verdict:failed', 'final-write', 'settle:failed']);
    // ③ 只结算一次、outcome=failed。
    expect(h.settleCalls).toEqual([{ outcome: 'failed', files: ['early.txt', 'late.txt'] }]);
    // ② 历史不改写：abort 后的失败链对已终态任务 manager.failTask 返回 null ⇒ 判死原因原样。
    const settledTask = h.taskOf(id);
    expect(settledTask?.status).toBe('failed');
    expect(settledTask?.output.startsWith('空闲超时：')).toBe(true);
    expect(settledTask?.output).toContain('失联探测判定 timeout');
  });

  it('对照：只判死不停进程 ⇒ 不结算；停了才结算 —— 证明上例的 settle 由中止链触发，不是「判死即落」', async () => {
    const h = makeHarness();
    const { id } = h.assign();
    await waitFor(() => h.spawned() && h.timeline.includes('spawn'), '执行体拉起');

    expect(h.failFromVerdict(id)).not.toBeNull();
    // 进程没被停 ⇒ 终局事件永不到来 ⇒ 失败链不跑 ⇒ 租约不结算（这正是事故里
    //   「判死」与「进程还在跑」并存、快照悬空的形状）。
    await delay(150);
    expect(h.settleCalls).toHaveLength(0);
    expect(h.timeline).toEqual(['spawn']);

    // 补上「停执行体」这一步 ⇒ 同一条链立刻走完：临终写入 → 结算（含 late.txt）。
    expect((await h.service.terminateExecutionAfterVerdict!(id, '对照收尾')).ok).toBe(true);
    await waitFor(() => h.settleCalls.length > 0, '停执行体后结算落地');
    expect(h.timeline).toEqual(['spawn', 'final-write', 'settle:failed']);
    expect(h.settleCalls).toEqual([{ outcome: 'failed', files: ['early.txt', 'late.txt'] }]);
  });
});
