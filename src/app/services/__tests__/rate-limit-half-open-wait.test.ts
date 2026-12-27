/**
 * 守卫测试：half-open 期间并发 assign 不再烧单（@since task_1797270673953_105）。
 *
 * 事故事实（mission_147 → mission_172）：
 *   熔断冷却刚过 ⇒ 一波 4 单并发 assign：1 路占住 half-open 的唯一试通名额，
 *   另外 3 路被判「快速失败」—— **零工作**（进程压根没拉起，session.log 记的是
 *   「未拉起进程（熔断快速失败）」）⇒ 三张编组任务被连坐收尾。
 *
 * 本单钉三条：
 *   ① half-open 期间并发的那一路：**不落 failed**（原地等通道恢复）+ **不连坐编组任务**，
 *      通道恢复后**自动续跑**；
 *   ② 熔断闭合后的正常 assign：**零变更**（照常拉起进程、照常完成）；
 *   ③ 真失败（worker 跑了活但失败）：连坐语义**零变更**（failed + 编组任务照旧收尾）。
 */

import { missionDispositionForTaskFailure, taskFailureCode } from '@stratix-rts/task-engine';

import { resetBus } from '../../../core/bus';
import { createSessionManager, type SessionEvent } from '../../../core/session';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../cli-transport/transport';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../task-service';

type Script = () => AsyncIterable<TransportEvent>;

interface Harness {
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  /** 真实 transport 的 spawn 次数（等待放行的那一路**只在真放行时**才计入）。 */
  readonly calls: { readonly prompt: string; readonly options?: SpawnOptions }[];
  /** 任务终态回报。 */
  readonly settled: TaskPersistRecord[];
  /** 编组任务收尾回报（连坐走这个口）。 */
  readonly missionSettled: TaskPersistRecord[];
  /** 会话域写入面。 */
  readonly sessionEvents: SessionEvent[];
  assign(prompt: string, characterId?: string, missionId?: string): CharacterTask;
  statusOf(taskId: string): { status: string; output: string } | null;
}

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

/** 同 kind 的第二个角色（每角色并发 1，不同角色才可能并发 —— 事故里正是 4 个角色一起 assign）。 */
const sibling: CharacterView = { ...character, id: 'ch-2', name: '贝塔' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const RATE_LIMIT_EVENT: TransportEvent = {
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
};

const DONE_EVENT: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

/** 挂起脚本：进入即挂起，等 release 才吐终态事件（造「同 kind 并发」窗口）。 */
function gated(
  final: TransportEvent = DONE_EVENT,
): { script: Script; entered: Promise<void>; release: () => void } {
  let resolveEntered = (): void => { /* 占位 */ };
  const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
  let resolveRelease = (): void => { /* 占位 */ };
  const released = new Promise<void>((resolve) => { resolveRelease = resolve; });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    resolveEntered();
    await released;
    yield final;
  };
  return { script, entered, release: () => resolveRelease() };
}

/** 一次性吐完的脚本。 */
function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

function makeHarness(scripts: Script[], now: () => number): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character, sibling],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const calls: { prompt: string; options?: SpawnOptions }[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return script();
    },
  });
  const settled: TaskPersistRecord[] = [];
  const missionSettled: TaskPersistRecord[] = [];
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
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    onTaskSettled: (record) => settled.push(record),
    onMissionSettled: (record) => missionSettled.push(record),
    // 冷却压到 1s（可控时钟，不真睡）。
    rateLimitBreaker: { now, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
    sessions,
  });
  service.start();

  return {
    manager,
    store,
    calls,
    settled,
    missionSettled,
    sessionEvents,
    assign: (prompt, characterId = 'ch-1', missionId = 'm-1') => {
      const task = manager.assignTask({ characterId, prompt, missionId });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 等一个条件成立（真等待；最多 5s）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

/** 让事件循环跑几拍。 */
async function tick(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe('熔断 half-open：并发那一路不再烧单（task_1797270673953_105）', () => {
  test('① 试通位被占的那一路不落 failed、不连坐编组任务；通道恢复后自动续跑', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const probe = gated();
    const harness = makeHarness(
      [scripted(RATE_LIMIT_EVENT), probe.script, scripted(DONE_EVENT)],
      now,
    );

    // ① 第一路撞真 429 → failed（真失败照旧连坐：这是③的基线）。
    const first = harness.assign('跑一个', 'ch-1', 'm-first');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.missionSettled.filter((record) => record.status === 'failed')).toHaveLength(1);

    // ② 冷却到期 → half-open：第二路占住唯一的试通名额（进程挂着不返回）。
    at += 2_000;
    const probing = harness.assign('试通一下', 'ch-1', 'm-probe');
    await tick();
    await probe.entered;
    expect(harness.calls).toHaveLength(2);

    // ③ 同 kind 的并发另一路（ch-2）：试通位被占 ⇒ **不判死**（原地等）。
    const concurrent = harness.assign('插队', 'ch-2', 'm-concurrent');
    await tick();
    expect(harness.calls).toHaveLength(2); // ← 仍然没有多拉起进程
    expect(harness.statusOf(concurrent.id)?.status).not.toBe('failed');
    expect(harness.statusOf(concurrent.id)?.status).toBe('running');
    // 没有 failed 回报 ⇒ 编组任务**不被连坐**（连坐走 onMissionSettled 的 failed 分支）。
    expect(
      harness.missionSettled.filter((record) => record.status === 'failed').map((record) => record.id),
    ).toEqual([first.id]);

    // ④ 试通成功 → 通道恢复 → 等着的那一路**自动续跑**（照常拉起进程并完成）。
    probe.release();
    await waitFor(() => harness.statusOf(concurrent.id)?.status === 'completed');
    expect(harness.calls).toHaveLength(3);
    expect(harness.statusOf(concurrent.id)?.status).toBe('completed');
    expect(harness.statusOf(probing.id)?.status).toBe('completed');
    // 编组任务照常收尾（completed —— 不是 failed 的连坐）。
    expect(
      harness.missionSettled.filter((record) => record.id === concurrent.id).map((r) => r.status),
    ).toEqual(['completed']);
  });

  test('② 熔断闭合后的正常 assign：零变更（照常拉起进程、照常完成）', async () => {
    const at = 5_000_000;
    const harness = makeHarness([scripted(DONE_EVENT)], () => at);

    const task = harness.assign('正常跑一个', 'ch-1', 'm-normal');
    await waitFor(() => harness.statusOf(task.id)?.status === 'completed');
    expect(harness.calls).toHaveLength(1);
    expect(harness.statusOf(task.id)?.status).toBe('completed');
  });

  test('③ 真失败（worker 跑了活但失败）：连坐语义零变更', async () => {
    const at = 5_000_000;
    const harness = makeHarness(
      [scripted({ type: 'error', message: 'CLI 崩了', code: 'cli_error' })],
      () => at,
    );

    const task = harness.assign('跑砸了', 'ch-1', 'm-real-failure');
    await waitFor(() => harness.statusOf(task.id)?.status === 'failed');
    expect(harness.statusOf(task.id)?.status).toBe('failed');

    // 编组处置口径：真失败 ⇒ abort（编组任务照旧被连坐收尾）—— 与本单之前逐字一致。
    const record = harness.missionSettled.find((item) => item.id === task.id);
    expect(record?.status).toBe('failed');
    const failureCode = taskFailureCode({ status: record?.status ?? 'failed', output: record?.output ?? '' });
    expect(failureCode).not.toBeNull();
    expect(missionDispositionForTaskFailure(failureCode)).toBe('abort');
  });
});
