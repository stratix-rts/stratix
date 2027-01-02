/**
 * 文件职责：service 进程侧任务执行环（service-split A2 / task_078）的单测 —— 覆盖验收要求的
 *   三条路径 + 一条全链集成：
 *   ① 出队顺序 —— 同一角色的多条任务按 FIFO 依次出队；
 *   ② 并发 1 —— 同一角色同一时刻只有一轮在跑（后一条排队等着）；
 *   ③ 终态回报 —— completed 落状态 + 回流回调带全文 + exp.gained 发出；
 *   ④ 集成 —— fake CLI adapter（echo 型测试替身）跑通 assign → queued → running → completed，
 *      全程在 service 进程内：**子进程由 cli-transport 的 node-process 工厂直接拉起**
 *      （echo 输出里带 ppid —— 断言它就是本进程，证明没有中间一跳的 IPC 链路）。
 *   ⑤ PID namespace 装配（task_244_02）—— 默认真实工厂带 `pidNamespace: true`，
 *      显式注入的 fake transport 原样不受影响。
 *   ⑥ 受控停止在跑的任务（task_252）—— 脚本化 transport 挂起 → stopTask → AbortSignal 触发
 *      → 传输层收尾（aborted）→ 终态 failed（既有六态）→ 角色占位释放 → 队列下一条接着跑；
 *      失败现场（worktree diff / 会话 log）落盘保留。
 *   ⑦ steer 不拉第二个写者（task_1798483731413_34 · 双写者防损）—— 首轮 spawn 不回报会话
 *      事件（模拟 openclaw 网关形态）但经 `onLaunchSessionId` 回执拉起会话 ⇒ steer 判定
 *      验到活写者 ⇒ 续轮 resume 接手同一会话（sessionId 相同）；回执缺席 ⇒ 仍 restart。
 * 输入：无（自足单测；store 用 createStore() 隔离世界态，总线用 resetBus() 隔离订阅）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 引入渲染层 / Electron 依赖 —— 被测链路必须能脱离渲染进程跑；
 *   2. 直接改 store 来"造"任务状态 —— 任务必须经 manager.assignTask 落地（真实通路）；
 *   3. 用真 CLI（claude / codex …）跑测试 —— 用 echo 型 fake adapter 代替（任务明确允许的测试替身）。
 */

import { emitCommand, onWorldEvent, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID, type CharacterTask, type CharacterView, type ExpSource, type WorldEvent } from '../../../core/types';
import { usageDayKey, type UsageEvent } from '../../../core/usage/usage-extract';
import { createCliTransport } from '../../../app/services/cli-transport/runtime';
import { createNodeProcessFactory } from '../../../app/services/cli-transport/node-process';
import { createOpenclawAdapter } from '../../../app/services/cli-transport/adapters/openclaw';
import type { CliAdapter, SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { createNodeRateLimitBreakerPersistence } from '../../../app/services/rate-limit-breaker-store-node';
import type { TaskPersistRecord, TaskTransportFactory } from '../../../app/services/task-service';
import { createUsageLedger, usageDayFile } from '../../../app/services/usage-ledger-node';
import {
  createUsageLedgerReader,
  summarizeUsageByDimensions,
  summarizeUsageEstimates,
} from '../../../app/services/usage-reading';
import { createFakeProcessFactory } from '../../../app/__tests__/helpers/fake-process';
import { existsSync } from 'fs';
import { execFile } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { createStratixService, type StratixService } from '../stratix-service';
import { createNodeCliTransportFactory, createServiceTaskExecution } from '../task-execution';

// node-process 打桩：**只记调用，不换行为** —— 委托回真实实现。
// why 不是整块替换成假工厂：本文件里另有一条用例会真的拉起 node 子进程（集成用例），
//   换成不 spawn 的假工厂那条就废了。这里做成「记调用 + 转发真实现」，
//   既能断言「真实工厂是被怎么造出来的」，又不影响既有集成用例。
jest.mock('../../../app/services/cli-transport/node-process', () => {
  const actual = jest.requireActual('../../../app/services/cli-transport/node-process');
  return {
    ...actual,
    createNodeProcessFactory: jest.fn((options?: unknown) =>
      actual.createNodeProcessFactory(options)
    ),
  };
});

const createNodeProcessFactoryMock = createNodeProcessFactory as unknown as jest.Mock;

// ============================================================================
// 夹具
// ============================================================================

/** 一次 spawn 的记账（prompt = 执行环拼装后的完整指令）。 */
interface SpawnRecord {
  readonly prompt: string;
}

/** spawn 脚本：按 prompt 产出一条事件流。 */
type SpawnScript = (prompt: string) => AsyncGenerator<TransportEvent>;

/** echo 型脚本：把 prompt 原样吐回来，然后收尾。 */
async function* echoScript(prompt: string): AsyncGenerator<TransportEvent> {
  yield { type: 'message', text: `echo:${prompt}` };
  yield { type: 'done', exitCode: 0, text: `echo:${prompt}`, sessionId: null };
}

/**
 * 挂起脚本：吐一条 message 后**卡住**，等外部 release 才收尾 —— 用来把执行「钉在半路」
 * 验并发纪律（同一角色不该有第二轮在跑）。
 */
function gatedScript(): { script: SpawnScript; release: () => void } {
  let resolveRelease: () => void = () => { /* 占位（构造时立刻被替换） */ };
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const script: SpawnScript = async function* (prompt: string): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: `echo:${prompt}` };
    await released;
    yield { type: 'done', exitCode: 0, text: `echo:${prompt}`, sessionId: null };
  };
  return { script, release: () => resolveRelease() };
}

/** 打桩 transport 工厂：记下每次 spawn 的 prompt，按脚本吐事件。 */
function makeFactory(script: SpawnScript): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  const factory: TaskTransportFactory = () => ({
    spawn: (prompt: string): AsyncIterable<TransportEvent> => {
      calls.push({ prompt });
      const run = script(prompt);
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  return { factory, calls };
}

interface Harness {
  readonly service: StratixService;
  readonly store: CoreStore;
  readonly characterId: string;
  readonly calls: SpawnRecord[];
  /** 终态回流记录（onTaskSettled 收到的，带全文输出）。 */
  readonly settled: TaskPersistRecord[];
  /** 经验事件（exp.gained）记账。 */
  readonly exps: Array<{ characterId: string; source: ExpSource; amount: number }>;
  /** 总线上看到的任务生命周期事件类型（queued / started / completed ...）。 */
  readonly events: WorldEvent[];
  assign(prompt: string): CharacterTask;
}

interface HarnessOptions {
  readonly script?: SpawnScript;
  /** transport 工厂覆盖（集成测用真 node-process 工厂 + echo adapter）。 */
  readonly createTransport?: TaskTransportFactory;
}

/** 起一个 service（执行环已接）+ 一个在档角色 + 一条「已装 claude-code」的检出记录。 */
function makeHarness(options: HarnessOptions = {}): Harness {
  const store = createStore();
  const { factory, calls } = makeFactory(options.script ?? echoScript);
  const settled: TaskPersistRecord[] = [];
  const exps: Array<{ characterId: string; source: ExpSource; amount: number }> = [];
  const events: WorldEvent[] = [];

  const off = onWorldEvent((event) => {
    events.push(event);
    if (event.type === 'exp.gained') {
      exps.push({ characterId: event.characterId, source: event.source, amount: event.amount });
    }
  });

  const service = createStratixService({
    store,
    taskExecution: {
      createTransport: options.createTransport ?? factory,
      onTaskSettled: (record) => settled.push(record),
    },
  });

  const created = service.character.createCharacter({
    name: '阿尔法',
    agentKind: 'claude-code',
    skinId: 'skin-default',
    persona: '冷静的战术分析师。',
  });
  if (!created.ok) throw new Error(`建档失败：${created.code}`);
  const characterId = created.character.id;

  // 出队守门读 WorldState.detectedAgents（真相源 = store）。生产里由探测器写入
  // （service 侧的探测接线归 A4），这里直接写「已装」这一条 —— 走的是真实写入口。
  store.setDetectedAgents([
    { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
  ]);

  return {
    service,
    store,
    characterId,
    calls,
    settled,
    exps,
    events,
    assign: (prompt: string): CharacterTask => {
      const task = service.task.assignTask({ characterId, prompt });
      if (!task) throw new Error('派发失败');
      return task;
    },
  };
}

/** 等条件成立（执行环是 fire-and-forget 的异步链路，只能靠条件轮询推进）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** 让微任务跑几拍（纯微任务链路用；真实子进程那侧用 waitFor）。 */
async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

// ============================================================================
// 用例
// ============================================================================

describe('service 侧任务执行环（service-split A2）', () => {
  let stops: Array<() => void> = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    resetBus();
  });

  it('出队顺序：同一角色的多条任务按 FIFO 依次出队', async () => {
    const h = makeHarness();
    stops.push(() => h.service.stop());

    h.assign('任务甲');
    h.assign('任务乙');
    h.assign('任务丙');

    await waitFor(() => h.calls.length === 3, '三条任务都出过队');

    expect(h.calls[0]?.prompt).toContain('任务甲');
    expect(h.calls[1]?.prompt).toContain('任务乙');
    expect(h.calls[2]?.prompt).toContain('任务丙');
  });

  it('并发 1：同一角色同时只有一轮在跑（后一条排队等着）', async () => {
    const gated = gatedScript();
    const h = makeHarness({ script: gated.script });
    stops.push(() => h.service.stop());

    h.assign('第一条');
    h.assign('第二条');
    await flush();

    // 第一条还卡在半路 —— 第二条不许出队（busy 未释放）。
    expect(h.calls).toHaveLength(1);
    expect(h.service.taskService?.isBusy(h.characterId)).toBe(true);
    expect(h.service.taskService?.queueLength(h.characterId)).toBe(1);

    gated.release();
    await waitFor(() => h.calls.length === 2, '第一条收尾后第二条出队');

    expect(h.calls[1]?.prompt).toContain('第二条');
  });

  it('终态回报：completed 落状态 + 回流回调带全文 + exp.gained 发出', async () => {
    const h = makeHarness();
    stops.push(() => h.service.stop());

    const task = h.assign('把仓库理一理');

    await waitFor(() => h.settled.length === 1, '任务收尾');

    // 状态：completed（状态里只有摘要）。
    const stored = (h.store.getState().tasks ?? []).find((item) => item.id === task.id);
    expect(stored?.status).toBe('completed');
    expect(stored?.output).toContain('echo:');

    // 回流：带**全文**输出（库里存全文，状态里只存摘要 —— 口径与渲染侧一致）。
    expect(h.settled[0]?.status).toBe('completed');
    expect(h.settled[0]?.output).toContain('把仓库理一理');

    // 经验：完成也发（"做过就有收获"）。
    expect(h.exps).toEqual([
      { characterId: h.characterId, source: 'task_completed', amount: expect.any(Number) },
    ]);
  });

  it('集成：echo 型 fake adapter 跑通 assign → queued → running → completed（service 进程内直连，无 IPC）', async () => {
    // echo adapter：真 adapter 形状（拼参数 + 解析），但二进制换成本进程自己（node）。
    // 走的是**真的** node-process 工厂 —— 子进程由 service 进程直接拉起，不是经某个 IPC 桥。
    const echoAdapter: CliAdapter = {
      kind: 'claude-code',
      binary: process.execPath,
      outputMode: 'text',
      buildArgs: (prompt: string) => [
        '-e',
        `process.stdout.write(${JSON.stringify(`echo:${prompt}`)} + '|ppid:' + process.ppid)`,
      ],
      parseLine: () => [],
    };
    const createTransport: TaskTransportFactory = () =>
      createCliTransport(echoAdapter, { factory: createNodeProcessFactory() });

    const h = makeHarness({ createTransport });
    stops.push(() => h.service.stop());

    const task = h.assign('在 service 进程里干活');

    await waitFor(() => h.settled.length === 1, '任务跑完', 15000);

    // 全链事件（queued → started → completed 都在总线上过了一遍）。
    const types = h.events.map((event) => event.type);
    expect(types).toContain('task.queued');
    expect(types).toContain('task.started');
    expect(types).toContain('task.completed');

    // 终态：状态落 completed，回流带全文。
    const stored = (h.store.getState().tasks ?? []).find((item) => item.id === task.id);
    expect(stored?.status).toBe('completed');
    expect(h.settled[0]?.status).toBe('completed');
    expect(h.settled[0]?.output).toContain('在 service 进程里干活');

    // 子进程的父进程 = 本进程（测试进程）—— 没有中间一跳（Electron main / IPC 桥）。
    expect(h.settled[0]?.output).toContain(`|ppid:${process.pid}`);
  });

  it('M0 端口接线：项目契约块进 prompt、cwd 进 spawn 选项（组合根给的端口落得了地）', async () => {
    // why 有这条：M0 的两个端口（cwdProvider / provideProjectContext）一直挂在 task-service 上，
    //   但本模块的装配处曾没往下传 ⇒ 组合根即使给了也落不了地（M0-08 端到端验收时暴露）。
    //   这里钉住「端口能穿过 service 组合根抵达派发链」—— 端到端脚本（M0-08）验的是整条链。
    const calls: Array<{ prompt: string; cwd: string | undefined }> = [];
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        calls.push({ prompt, cwd: options?.cwd });
        return {
          [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
            yield { type: 'message', text: 'ok' };
            yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
          },
        };
      },
    });

    const store = createStore();
    const service = createStratixService({
      store,
      taskExecution: {
        createTransport,
        cwdProvider: () => '/tmp/m0-instance-root',
        provideProjectContext: () => ({ projectName: '雨林哨站' }),
      },
    });
    stops.push(() => service.stop());

    const created = service.character.createCharacter({
      name: '伽马',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '冷静的战术分析师。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);
    service.task.assignTask({ characterId: created.character.id, prompt: '汇报项目概况' });

    await waitFor(() => calls.length === 1, '派发出队');

    // cwd：派发链的唯一取值点给的就是它（M0-02）。
    expect(calls[0]?.cwd).toBe('/tmp/m0-instance-root');
    // 项目契约块：进了 prompt，且是独立标签（M0-06）。
    expect(calls[0]?.prompt).toContain('<stratix-project>');
    expect(calls[0]?.prompt).toContain('雨林哨站');
  });

  it('未接执行环时：任务只落 queued（不假装有人在执行）', async () => {
    const store = createStore();
    const warnings: string[] = [];
    const service = createStratixService({
      store,
      logger: (line) => warnings.push(line),
    });
    stops.push(() => service.stop());

    const created = service.character.createCharacter({
      name: '贝塔',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);

    const task = service.task.assignTask({ characterId: created.character.id, prompt: '没人跑' });

    expect(task?.status).toBe('queued');
    expect(service.taskService).toBeNull();
    expect(warnings.some((line) => line.includes('未接任务执行环'))).toBe(true);
  });
});

// ============================================================================
// PID namespace 隔离的装配（task_244_02）
// ============================================================================

/**
 * 证明两件事：
 *   ① 默认真实工厂带 `pidNamespace: true`（service worker 的 CLI 一律关进独立 PID ns）；
 *   ② 显式注入的 fake transport **原样不变**（单测 / e2e 剧本那条路不受影响）。
 * 禁止事项：
 *   1. 真拉 CLI / 真起 bwrap —— 那是集成测的活（app/__tests__/pid-namespace-process.test.ts）；
 *   2. 改产品代码来迁就测试。
 */
describe('service 侧 PID namespace 隔离的装配（task_244_02）', () => {
  beforeEach(() => {
    resetBus();
    createNodeProcessFactoryMock.mockClear();
  });

  afterEach(() => {
    resetBus();
  });

  it('默认真实工厂带 pidNamespace=true（service worker 的 CLI 默认关进独立 PID ns）', () => {
    const transport = createNodeCliTransportFactory()('claude-code');

    expect(createNodeProcessFactoryMock).toHaveBeenCalledTimes(1);
    expect(createNodeProcessFactoryMock).toHaveBeenCalledWith({ pidNamespace: true });
    expect(typeof transport.spawn).toBe('function');
  });

  it('自定义 agent 仍走「不支持」那条路（不碰真实工厂）', () => {
    const transport = createNodeCliTransportFactory()('custom:whatever' as never);

    expect(createNodeProcessFactoryMock).not.toHaveBeenCalled();
    expect(typeof transport.spawn).toBe('function');
  });

  it('显式注入的 fake transport 原样生效：走 fake 那一路，真实工厂一次都不造', async () => {
    const store = createStore();
    const prompts: string[] = [];
    const fakeTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string) => {
        prompts.push(prompt);
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<never> {
            yield { type: 'message', text: 'fake' } as never;
            yield { type: 'done', exitCode: 0, text: 'fake', sessionId: null } as never;
          },
        };
      },
    });

    const service = createStratixService({
      store,
      taskExecution: { createTransport: fakeTransport },
    });
    try {
      const created = service.character.createCharacter({
        name: '阿尔法',
        agentKind: 'claude-code',
        skinId: 'skin-default',
        persona: '冷静的战术分析师。',
      });
      if (!created.ok) throw new Error(`建档失败：${created.code}`);
      store.setDetectedAgents([
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ]);

      const task = service.task.assignTask({ characterId: created.character.id, prompt: '跑一轮' });
      if (!task) throw new Error('派发失败');

      await waitFor(() => prompts.length === 1, 'fake transport 被调用一次');

      expect(prompts[0]).toContain('跑一轮');
      expect(createNodeProcessFactoryMock).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });
});

// ============================================================================
// 审批续段的跨重启持久化接线（task_249 / AGENT-AUTOLOOP P0-1）
// ============================================================================

/**
 * 生产接线的验收：**不是"定义未接线"**。
 *
 * why 这条要单独钉：组合根里少一行 `continuationStore` 装配，功能就整体不存在
 *   （源码在、单测在，生产不落盘）—— 正是首轮返修踩的坑。
 *   这里直接验**落盘产物**（<dataDir>/task-continuations/<taskId>.json）与
 *   **跨实例续发**（重建执行环后批准仍能续发）。
 */
describe('service 执行环的审批续段持久化接线（task_249）', () => {
  const temps: string[] = [];
  let seq = 0;

  const planCharacter: CharacterView = {
    id: 'ch-plan',
    name: '参谋长',
    persona: '严谨的参谋长。\n# 行为规则 RULES\n- 先出计划，经批准后再执行',
    level: 1,
    experience: 0,
    agentKind: 'claude-code',
    skinId: null,
    externalSessionId: null,
  };

  beforeEach(() => {
    resetBus();
    seq = 0;
  });

  afterEach(async () => {
    resetBus();
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('组合根缺省接真实 Node store：挂起落盘，重建执行环后批准仍能续发', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-continuation-'));
    temps.push(dataDir);
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [planCharacter],
      detectedAgents: [
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    const manager = createTaskManager({
      store,
      now: () => 1_700_000_000_000,
      createId: (prefix) => `${prefix}_${++seq}`,
    });

    const prompts: string[] = [];
    let index = 0;
    const scripts: SpawnScript[] = [
      async function* planRound(): AsyncGenerator<TransportEvent> {
        yield { type: 'session', sessionId: 'svc-plan-session' };
        yield { type: 'message', text: '计划\nPLAN_WAIT\n' };
        yield { type: 'done', exitCode: 0, text: '计划\nPLAN_WAIT\n', sessionId: 'svc-plan-session' };
      },
      async function* continuation(): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text: '续段完成' };
        yield { type: 'done', exitCode: 0, text: '续段完成', sessionId: 'svc-plan-session' };
      },
    ];
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string): AsyncIterable<TransportEvent> => {
        prompts.push(prompt);
        const script = scripts[Math.min(index, scripts.length - 1)];
        index += 1;
        return { [Symbol.asyncIterator]: () => script(prompt) };
      },
    });

    // 执行环 A：跑计划轮 → 挂起
    const first = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport });
    const stopFirst = first.start();
    const task = manager.assignTask({ characterId: 'ch-plan', prompt: '重构登录模块' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'awaiting_approval',
      '计划轮挂起'
    );

    // 挂起的同一拍：续段上下文已落盘（真实 Node store，不是只定义未接线）
    const recordPath = path.join(dataDir, 'task-continuations', `${task.id}.json`);
    expect(existsSync(recordPath)).toBe(true);
    stopFirst();

    // 执行环 B（模拟重启）：同一 dataDir ⇒ 同一份持久记录
    const second = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport });
    const stopSecond = second.start();
    try {
      expect(second.isBusy('ch-plan')).toBe(true); // 恢复出来的挂单仍占着角色

      manager.approveTask(task.id);
      await waitFor(() => prompts.length === 2, '恢复后的续段发出');

      // 续段只发一次，且用的是短续段（有 session）
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toBe('计划已批准，按计划执行。');
      await waitFor(
        () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
        '续段收尾'
      );
      // 记录被消费（批准即用掉凭据 ⇒ 中途崩溃不二次续发）
      expect(existsSync(recordPath)).toBe(false);
    } finally {
      stopSecond();
    }
  });
});

// ============================================================================
// transport 实耗的生产组合根接线：真 parser / runtime / JSONL / reader
// ============================================================================

describe('service 执行环的 transport 实耗落账接线', () => {
  const temps: string[] = [];
  let seq = 0;

  const poolCharacter: CharacterView = {
    id: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    name: '待领池',
    persona: '拉取式任务待领池。',
    level: 1,
    experience: 0,
    agentKind: 'openclaw',
    skinId: null,
    externalSessionId: null,
  };

  beforeEach(() => {
    resetBus();
    seq = 0;
  });

  afterEach(async () => {
    resetBus();
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function runGatewayPull(options: {
    readonly dataDir: string;
    readonly agentMeta: Record<string, unknown>;
    readonly onPullRoundUsage?: (event: UsageEvent) => void;
  }): Promise<string> {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [poolCharacter],
      detectedAgents: [
        { kind: 'openclaw', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    const manager = createTaskManager({
      store,
      now: () => 1_700_000_000_000,
      createId: (prefix) => `${prefix}_${++seq}`,
    });
    const service = createServiceTaskExecution({
      store,
      taskManager: manager,
      dataDir: options.dataDir,
      createTransport: () => {
        const fake = createFakeProcessFactory({
          stdout: [JSON.stringify({
            runId: 'run-pull-usage',
            status: 'ok',
            result: {
              payloads: [{ text: '回合输出' }],
              meta: { agentMeta: options.agentMeta, aborted: false },
            },
          })],
        });
        return createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
      },
      ...(options.onPullRoundUsage === undefined ? {} : { onPullRoundUsage: options.onPullRoundUsage }),
    });
    const stop = service.start();
    try {
      const task = manager.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: '# 拉取式实耗验收\n\n跑一轮。',
        source: 'pull',
        labels: { kind: 'code' },
      });
      if (!task) throw new Error('拉取式任务入队失败');
      const claim = await service.claimPullTask({ workerId: 'worker-usage' });
      if (!claim.ok) throw new Error(`拉取式任务认领失败：${claim.code}`);
      expect(await service.runPullTaskRound({ taskId: task.id })).toMatchObject({ ok: true });
      return task.id;
    } finally {
      stop();
    }
  }

  async function runGatewayDirect(options: {
    readonly dataDir: string;
    readonly agentMeta: Record<string, unknown>;
  }): Promise<string> {
    const directCharacter: CharacterView = {
      id: 'ch-direct-usage',
      name: '直接派单用量角色',
      persona: '验证直接派单实耗。',
      level: 1,
      experience: 0,
      agentKind: 'openclaw',
      skinId: null,
      externalSessionId: null,
    };
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [directCharacter],
      detectedAgents: [
        { kind: 'openclaw', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    const manager = createTaskManager({
      store,
      now: () => 1_700_000_000_000,
      createId: (prefix) => `${prefix}_${++seq}`,
    });
    const service = createServiceTaskExecution({
      store,
      taskManager: manager,
      dataDir: options.dataDir,
      createTransport: () => {
        const fake = createFakeProcessFactory({
          stdout: [JSON.stringify({
            runId: 'run-direct-usage',
            status: 'ok',
            result: {
              payloads: [{ text: '直接任务输出' }],
              meta: { agentMeta: options.agentMeta, aborted: false },
            },
          })],
        });
        return createCliTransport(createOpenclawAdapter(), { factory: fake.factory });
      },
    });
    const stop = service.start();
    try {
      const task = manager.assignTask({ characterId: directCharacter.id, prompt: '# 直接派单实耗验收\n\n跑一轮。' });
      if (!task) throw new Error('直接派单任务入队失败');
      await waitFor(
        () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
        '直接派单任务完成',
      );
      return task.id;
    } finally {
      stop();
    }
  }

  function estimateFor(taskId: string): UsageEvent {
    return {
      taskId,
      round: 0,
      inputTokens: 0,
      outputTokens: 0,
      at: Date.now(),
      estimate: {
        subagentCount: 1,
        countSource: 'explicit',
        cachedHitUnitTokens: 7_000,
        cacheMissUnitTokens: 98_000,
        estimatedCachedHitTokens: 7_000,
        estimatedCacheMissTokens: 98_000,
        estimatedTotalTokens: 98_000,
      },
    };
  }

  it('缺省 onPullRoundUsage：pull done 真写当日 JSONL，reader / aggregator 读到 actual_found=true', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-pull-usage-'));
    temps.push(dataDir);
    const taskId = await runGatewayPull({
      dataDir,
      agentMeta: {
        sessionId: 'sess-pull-usage',
        model: 'glm-5.3-flash',
        usage: { input: 120, output: 40, total: 160, cacheRead: 80, cacheWrite: 500 },
      },
    });

    const ledger = createUsageLedger({ dataDir });
    const actualEvents = ledger.readAll();
    expect(actualEvents).toEqual([
      {
        taskId,
        round: 1,
        inputTokens: 120,
        cachedTokens: 80,
        outputTokens: 40,
        model: 'glm-5.3-flash',
        at: expect.any(Number),
      },
    ]);
    const actual = actualEvents[0];
    if (!actual) throw new Error('实耗事件未落账');
    const raw = await readFile(usageDayFile(dataDir, usageDayKey(actual.at)), 'utf8');
    const rawEvents = raw.trim().split('\n').map((line) => JSON.parse(line) as UsageEvent);
    expect(rawEvents).toHaveLength(1);
    expect(rawEvents[0]).toMatchObject({
      taskId,
      inputTokens: 120,
      cachedTokens: 80,
      outputTokens: 40,
      model: 'glm-5.3-flash',
    });
    expect(rawEvents[0]?.estimate).toBeUndefined();

    ledger.append(estimateFor(taskId));
    const { events } = await createUsageLedgerReader({ dataDir }).readUsageLedger();
    expect(events).toHaveLength(2);
    expect(summarizeUsageByDimensions(events).count).toBe(1);
    expect(summarizeUsageEstimates(events).items).toEqual([
      expect.objectContaining({ taskId, actualFound: true, actualTotalTokens: 240 }),
    ]);
  });

  it('直接派单 done：真写当日 JSONL 且只有一条非 estimate，reader 读到 actual_found=true', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-direct-usage-'));
    temps.push(dataDir);
    const taskId = await runGatewayDirect({
      dataDir,
      agentMeta: {
        sessionId: 'sess-direct-usage',
        model: 'openclaw/qwen3-coder-plus',
        usage: { input: 117_688, output: 2_721, total: 120_409, cacheRead: 98_000 },
      },
    });

    const ledger = createUsageLedger({ dataDir });
    expect(ledger.readAll()).toEqual([{
      taskId,
      round: 0,
      inputTokens: 117_688,
      cachedTokens: 98_000,
      outputTokens: 2_721,
      model: 'openclaw/qwen3-coder-plus',
      at: expect.any(Number),
    }]);
    const actual = ledger.readAll()[0];
    if (!actual) throw new Error('直接派单实耗事件未落账');
    const raw = await readFile(usageDayFile(dataDir, usageDayKey(actual.at)), 'utf8');
    const rawEvents = raw.trim().split('\n').map((line) => JSON.parse(line) as UsageEvent);
    expect(rawEvents).toHaveLength(1);
    expect(rawEvents[0]?.estimate).toBeUndefined();

    ledger.append(estimateFor(taskId));
    const { events } = await createUsageLedgerReader({ dataDir }).readUsageLedger();
    expect(events).toHaveLength(2);
    expect(summarizeUsageByDimensions(events).count).toBe(1);
    expect(summarizeUsageEstimates(events).items).toEqual([
      expect.objectContaining({ taskId, actualFound: true, actualTotalTokens: 218_409 }),
    ]);
  });

  it('显式注入 onPullRoundUsage：只进观察口，缺省 JSONL 不写、不双写', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-pull-usage-injected-'));
    temps.push(dataDir);
    const observed: UsageEvent[] = [];
    const taskId = await runGatewayPull({
      dataDir,
      agentMeta: {
        sessionId: 'sess-pull-injected',
        model: 'provider/actual-injected',
        usage: { input: 7, output: 3, total: 10, cacheRead: 2 },
      },
      onPullRoundUsage: (event) => observed.push(event),
    });

    expect(observed).toEqual([
      {
        taskId,
        round: 1,
        inputTokens: 7,
        cachedTokens: 2,
        outputTokens: 3,
        model: 'provider/actual-injected',
        at: expect.any(Number),
      },
    ]);
    expect(createUsageLedger({ dataDir }).readAll()).toEqual([]);
  });

  it('cached-only 与无 usage：不写非 estimate 实耗，读面保持 actual_found=false', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-pull-usage-unknown-'));
    temps.push(dataDir);
    const cachedOnlyTask = await runGatewayPull({
      dataDir,
      agentMeta: { sessionId: 'sess-cached-only', model: 'provider/actual-cached-only', usage: { cacheRead: 80 } },
    });
    const noUsageTask = await runGatewayPull({
      dataDir,
      agentMeta: { sessionId: 'sess-no-usage', model: 'provider/actual-no-usage' },
    });

    const ledger = createUsageLedger({ dataDir });
    expect(ledger.readAll()).toEqual([]);
    ledger.append(estimateFor(cachedOnlyTask));
    ledger.append(estimateFor(noUsageTask));
    const { events } = await createUsageLedgerReader({ dataDir }).readUsageLedger();
    expect(events.every((event) => event.estimate !== undefined)).toBe(true);
    expect(summarizeUsageByDimensions(events).count).toBe(0);
    expect(summarizeUsageEstimates(events).items).toEqual([
      expect.objectContaining({ taskId: cachedOnlyTask, actualFound: false, actualTotalTokens: 0 }),
      expect.objectContaining({ taskId: noUsageTask, actualFound: false, actualTotalTokens: 0 }),
    ]);
  });
});

// ============================================================================
// 限流熔断状态的跨重启持久化接线（task_1796755150215_15）
// ============================================================================

/**
 * 生产接线的验收：**不是"定义未接线"**（与上面审批续段那条同一纪律）。
 *
 * 事故背景：发版重启后 `/api/rate-limit/channels` 回 `channels: []` —— 熔断器只有内存态，
 *   冷却保护随重启消失，再派给该通道的任务照常 spawn ⇒ 立刻 429 ⇒ failed。
 * 这里直接验**落盘产物**（<dataDir>/rate-limit-breaker.json）与**跨实例拦截**
 *   （重建执行环后同通道的任务零 spawn 快速失败）。
 */
describe('service 执行环的限流熔断持久化接线（task_1796755150215_15）', () => {
  const temps: string[] = [];

  const rateLimitCharacter: CharacterView = {
    id: 'ch-rate-limit',
    name: '限流角色',
    persona: '冷静的战术分析师。',
    level: 1,
    experience: 0,
    agentKind: 'claude-code',
    skinId: null,
    externalSessionId: null,
  };

  beforeEach(() => {
    resetBus();
  });

  afterEach(async () => {
    resetBus();
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('组合根缺省接真实 Node 持久化：额度耗尽落盘，重建执行环（模拟重启）后同通道零 spawn 快速失败', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-service-rate-limit-'));
    temps.push(dataDir);
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [rateLimitCharacter],
      detectedAgents: [
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    let seq = 0;
    const manager = createTaskManager({
      store,
      now: () => 1_700_000_000_000,
      createId: (prefix) => `${prefix}_rl_${++seq}`,
    });

    const prompts: string[] = [];
    let quotaExhausted = true;
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string): AsyncIterable<TransportEvent> => {
        prompts.push(prompt);
        return {
          [Symbol.asyncIterator]: () =>
            (async function* run(): AsyncGenerator<TransportEvent> {
              // 真被 spawn 就会成功 —— 重启后的「被拒」才解释得通零 spawn。
              if (quotaExhausted) {
                yield {
                  type: 'error',
                  message: '上游配额耗尽（Token Plan 用量上限）',
                  code: 'rate_limited',
                  rateLimitKind: 'quota_exhausted',
                };
              } else {
                yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
              }
            })(),
        };
      },
    });

    // 执行环 A：撞额度耗尽 ⇒ 熔断开启 + 落盘（真实 Node 实现，不是只定义未接线）。
    const first = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport });
    const stopFirst = first.start();
    const firstTask = manager.assignTask({ characterId: 'ch-rate-limit', prompt: '跑一个' });
    if (!firstTask) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === firstTask.id)?.status === 'failed',
      '额度耗尽失败'
    );
    expect(prompts).toHaveLength(1);
    expect(existsSync(path.join(dataDir, 'rate-limit-breaker.json'))).toBe(true);
    const persisted = createNodeRateLimitBreakerPersistence({ dataDir }).load();
    expect(persisted?.channels).toHaveLength(1);
    expect(persisted?.channels[0]).toMatchObject({
      key: 'claude-code',
      status: 'open',
      quotaFailures: 1,
      lastKind: 'quota_exhausted',
    });
    stopFirst();

    // 执行环 B（模拟发版重启）：同一 dataDir ⇒ 熔断态从快照恢复，冷却保护还在。
    quotaExhausted = false;
    const second = createServiceTaskExecution({ store, taskManager: manager, dataDir, createTransport });
    const stopSecond = second.start();
    try {
      const restored = second.rateLimitSnapshot().channels[0];
      expect(restored?.key).toBe('claude-code');
      expect(restored?.view).toMatchObject({
        status: 'open',
        lastKind: 'quota_exhausted',
        restored: true,
      });

      const secondTask = manager.assignTask({ characterId: 'ch-rate-limit', prompt: '重启后再跑一个' });
      if (!secondTask) throw new Error('派发失败');
      await waitFor(
        () => store.getState().tasks?.find((item) => item.id === secondTask.id)?.status === 'failed',
        '恢复的冷却拦住新任务'
      );
      // 恢复来的冷却把新任务拦在 spawn 之前（transport 一次都没被调）。
      expect(prompts).toHaveLength(1);
    } finally {
      stopSecond();
    }
  });
});

// ============================================================================
// service 侧执行环的受控停止（task_252）
// ============================================================================

/**
 * 受控停止在跑的任务（task_252）—— service 侧端到端。
 *
 * 事故背景：外部 driver 只能取消 queued 任务；running 的活儿既没有 stop 入口，
 *   也没有中断口（`stratix_session_interrupt` 对 task_run 只回 unsupported_kind），
 *   driver 只能等硬超时。本用例钉住那条**唯一**的停止链：
 *
 *   脚本化 transport 挂起 → stopTask → AbortSignal 触发 → 传输层收尾（error{aborted}）
 *     → 既有失败收尾路径 → 终态 failed（六态之一，不新增第七态）
 *     → 角色占位释放 → 队列下一条接着跑 → 失败现场（worktree diff / 会话 log）落盘保留。
 *
 * 纪律：
 *   1. 断言**真实后果**（信号真的触发了、进程真的收尾了、队列真的续跑了、现场真的落盘了），
 *      不只看 stopTask 的返回值；
 *   2. 不新增错误码 / 不新增状态 —— 终态就是 failed，原因前缀沿用既有的「已中断：」。
 */
describe('service 侧执行环的受控停止（task_252）', () => {
  const temps: string[] = [];
  let stops: Array<() => void> = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(async () => {
    stops.forEach((stop) => stop());
    resetBus();
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** 造一个带未提交改动的真 git 检出（现场要能被救下来 ⇒ 得是真 git 目录）。 */
  async function makeRepoWithChange(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stratix-stop-repo-'));
    temps.push(dir);
    const git = async (...args: string[]): Promise<void> => {
      await new Promise<void>((resolve, reject) => {
        execFile('git', args, { cwd: dir }, (error) =>
          error ? reject(error) : resolve()
        );
      });
    };
    await git('init', '-q');
    await git('config', 'user.email', 'test@example.invalid');
    await git('config', 'user.name', 'Stratix Test');
    await writeFile(path.join(dir, 'README.md'), '# 现场\n', 'utf8');
    await git('add', '.');
    await git('commit', '-qm', 'init');
    // 留一处未提交改动 —— 受控停止后现场（diff/log）要能被保存下来。
    await writeFile(path.join(dir, 'README.md'), '# 现场\n未提交的改动\n', 'utf8');
    return dir;
  }

  it('挂起中的任务被受控停止：AbortSignal 触发 → aborted 收尾 → 终态 failed → 队列下一条接着跑（现场保留）', async () => {
    const repo = await makeRepoWithChange();
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-stop-data-'));
    temps.push(dataDir);

    const store = createStore();
    const settled: TaskPersistRecord[] = [];
    const calls: Array<{ prompt: string; aborted: boolean }> = [];
    let round = 0;

    // 脚本化 transport：第一轮挂起（等 AbortSignal），第二轮正常收尾。
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        const index = round;
        round += 1;
        const record = { prompt, aborted: false };
        calls.push(record);
        return {
          [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
            yield { type: 'message', text: `第${index + 1}轮开工` };
            if (index === 0) {
              const signal = options?.signal;
              if (!signal) {
                yield { type: 'error', message: '缺少 AbortSignal', code: 'cli_error' };
                return;
              }
              await new Promise<void>((resolve) => {
                if (signal.aborted) {
                  resolve();
                  return;
                }
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
              record.aborted = true;
              // 传输层的既有语义：被取消 ⇒ error{aborted}（进程已终止）。
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            yield { type: 'done', exitCode: 0, text: '第2轮干完了', sessionId: null };
          },
        };
      },
    });

    const service = createStratixService({
      store,
      taskExecution: {
        createTransport,
        dataDir,
        cwdProvider: () => repo,
        onTaskSettled: (record) => settled.push(record),
      },
    });
    stops.push(() => service.stop());

    const created = service.character.createCharacter({
      name: '德尔塔',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '冷静的战术分析师。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    const characterId = created.character.id;
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);

    const taskService = service.taskService;
    if (!taskService) throw new Error('执行环没接上');

    // 第一条：挂起中；第二条：排队等着（角色占位未释放前不许出队）。
    const first = service.task.assignTask({ characterId, prompt: '跑很久的活' });
    const second = service.task.assignTask({ characterId, prompt: '下一件事' });
    if (!first || !second) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === first.id)?.status === 'running',
      '第一条进入 running'
    );
    expect(store.getState().tasks?.find((item) => item.id === second.id)?.status).toBe('queued');
    expect(calls).toHaveLength(1);

    // 停止：走唯一权威入口（app 层 TaskService.stopTask）。
    const outcome = await taskService.stopTask(first.id, '任务已被 driver「external:mcp」请求停止');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('应当停止成功');
    expect(outcome.previousStatus).toBe('running');
    expect(outcome.idempotent).toBe(false);

    // 传输层真被中断了（AbortSignal 真的触发了 ⇒ 挂起的脚本被唤醒收尾）。
    await waitFor(() => calls[0]?.aborted === true, 'AbortSignal 触发');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === first.id)?.status === 'failed',
      '第一条收尾为 failed'
    );

    // 终态：既有六态里的 failed；失败原因沿用既有「已中断：」前缀（信封 failureCode 仍是 aborted）。
    const stored = store.getState().tasks?.find((item) => item.id === first.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    expect(stored?.output).toContain('任务已被 driver「external:mcp」请求停止');

    // 回流：带全文（log 现场没被吞）。
    const failedRecord = settled.find((record) => record.id === first.id);
    expect(failedRecord?.status).toBe('failed');
    expect(failedRecord?.output).toContain('已中断：');

    // 失败现场落盘保留（worktree diff + 会话 log）。
    const artifactDir = path.join(dataDir, 'task-artifacts', first.id);
    expect(existsSync(path.join(artifactDir, 'uncommitted.diff'))).toBe(true);
    expect(existsSync(path.join(artifactDir, 'session.log'))).toBe(true);

    // 角色占位释放 → 队列下一条接着跑。
    await waitFor(() => calls.length === 2, '第二条出队');
    expect(calls[1]?.prompt).toContain('下一件事');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === second.id)?.status === 'completed',
      '第二条收尾'
    );
    expect(taskService.isBusy(characterId)).toBe(false);
  });

  it('重复停止幂等：第二次不二次收尾（只 settle 一次）', async () => {
    const store = createStore();
    const settled: TaskPersistRecord[] = [];
    const calls: Array<{ aborted: boolean }> = [];
    let round = 0;

    const createTransport: TaskTransportFactory = () => ({
      spawn: (_prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        const index = round;
        round += 1;
        const record = { aborted: false };
        calls.push(record);
        return {
          [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
            yield { type: 'message', text: '开工了' };
            if (index === 0) {
              const signal = options?.signal;
              await new Promise<void>((resolve) => {
                if (!signal) {
                  resolve();
                  return;
                }
                if (signal.aborted) {
                  resolve();
                  return;
                }
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
              record.aborted = true;
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
          },
        };
      },
    });

    const service = createStratixService({
      store,
      taskExecution: { createTransport, onTaskSettled: (record) => settled.push(record) },
    });
    stops.push(() => service.stop());

    const created = service.character.createCharacter({
      name: '艾普西龙',
      agentKind: 'claude-code',
      skinId: 'skin-default',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);

    const taskService = service.taskService;
    if (!taskService) throw new Error('执行环没接上');

    const task = service.task.assignTask({ characterId: created.character.id, prompt: '跑很久的活' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'running',
      '任务进入 running'
    );

    const first = await taskService.stopTask(task.id, '停');
    expect(first.ok).toBe(true);
    const second = await taskService.stopTask(task.id, '停');
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('应当停止成功');
    expect(second.idempotent).toBe(true);

    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'failed',
      '任务收尾'
    );
    // 只 settle 一次（没有第二条 failed 回流）。
    expect(settled.filter((record) => record.id === task.id)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });
});

// ============================================================================
// HUD / world-sync 的 task.steer 接线（mission_1797017966689_24 · R1）
// ============================================================================

/**
 * 钉住组合根注入点：createStratixService 把执行环的 steerTask 作为 `taskSteer` 端口传给 core
 *   runtime ⇒ 经总线 `emitCommand` 发的 `task.steer`（world-sync / HUD 的同一条入口）真的抵达执行环。
 * 三条用例：
 *   a. 带执行环：追加指令真达执行环 —— 当前轮 abort 收尾、transport 第二轮被拉起、追加指令进续轮
 *      prompt，任务状态全程 running（追加指令不新增状态词）；
 *   b. 带执行环：对已终态任务追加 ⇒ 拒绝面收尾不炸（无 unhandled rejection），warn + Notice 可达
 *      （不许吞成无声失败）；
 *   c. 不带执行环：`task.steer` 走 onUnhandled（与 session.resume / pipeline.start 同一口径，
 *      不假装追加成功），store 里任务状态纹丝不动。
 */
describe('HUD task.steer 接线（mission_1797017966689_24 · R1）：组合根把 taskSteer 端口传给 core runtime', () => {
  let stops: Array<() => void> = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    resetBus();
  });

  /** 建一个在档角色 + 「已装 claude-code」检出记录（照本文件既有夹具的构造风格）。 */
  function registerCharacter(store: CoreStore, service: StratixService, name: string): string {
    const created = service.character.createCharacter({
      name,
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '冷静的战术分析师。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);
    return created.character.id;
  }

  it('带执行环：task.steer 经总线真达执行环 —— 当前轮 abort 收尾、续轮拉起、指令进续轮 prompt、全程 running', async () => {
    const store = createStore();
    const calls: Array<{ prompt: string; aborted: boolean }> = [];
    let round = 0;
    // 续轮门照本文件 gatedScript 的惯例**预先建好**：续轮只在 steer 之后被拉起、release 总在续轮
    //   拉起之后才调 ⇒ 生成器直接 await，不用判「已释放」。不带初值的可空声明：TS 的收窄
    //   穿不进 Promise 执行器里的赋值，`= null` 初始化会把后面 `?.()` 收窄成 never。
    let releaseContinuation: () => void = () => { /* 占位（构造时立刻被替换，照 gatedScript 的惯例） */ };
    const continuationGate = new Promise<void>((resolve) => {
      releaseContinuation = resolve;
    });

    // 脚本化 transport（照受控停止那两条用例的风格）：第一轮钉在半路等 AbortSignal（steer 会中止它），
    //   续轮也钉在半路（等外部 release）—— 好在「追加指令期间」这个窗口里断言状态仍是 running。
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        const index = round;
        round += 1;
        const record = { prompt, aborted: false };
        calls.push(record);
        return {
          [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
            yield { type: 'message', text: `第${index + 1}轮开工` };
            if (index === 0) {
              const signal = options?.signal;
              await new Promise<void>((resolve) => {
                if (!signal || signal.aborted) {
                  resolve();
                  return;
                }
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
              record.aborted = true;
              // 传输层的既有语义：被取消 ⇒ error{aborted}（进程已终止）。
              yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
              return;
            }
            await continuationGate;
            yield { type: 'done', exitCode: 0, text: '续轮干完了', sessionId: null };
          },
        };
      },
    });

    const service = createStratixService({
      store,
      taskExecution: { createTransport },
    });
    stops.push(() => service.stop());
    const characterId = registerCharacter(store, service, '欧米伽');

    const task = service.task.assignTask({ characterId, prompt: '原始任务' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'running',
      '第一轮进入 running'
    );
    expect(calls).toHaveLength(1);

    // 经 core bus 发 task.steer（world-sync / HUD 的同一条入口）—— 组合根注入的 taskSteer 端口接住它。
    emitCommand({ type: 'task.steer', taskId: task.id, instruction: '改成往东', by: 'xunji' });

    // 当前轮被 abort 收尾，续轮真的被拉起；追加指令进了续轮 prompt。
    await waitFor(() => calls.length === 2, '续轮被拉起');
    expect(calls[0]?.aborted).toBe(true);
    expect(calls[1]?.prompt).toContain('改成往东');

    // 全程 running：追加指令期间任务状态不变（续轮还钉在半路 ⇒ 状态必是 running）。
    expect(store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('running');

    // 续轮收尾 ⇒ completed（追加指令不算失败相位 —— 状态机没有新增状态词）。
    releaseContinuation();
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
      '续轮收尾'
    );
  });

  it('带执行环：对已终态任务发 task.steer ⇒ 收尾路径不炸（无 unhandled rejection），warn + Notice 可达', async () => {
    const store = createStore();
    const logLines: string[] = [];
    const createTransport: TaskTransportFactory = () => ({
      spawn: (_prompt: string): AsyncIterable<TransportEvent> => ({
        [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: '干完了' };
          yield { type: 'done', exitCode: 0, text: '干完了', sessionId: null };
        },
      }),
    });

    const service = createStratixService({
      store,
      logger: (line) => logLines.push(line),
      taskExecution: { createTransport },
    });
    stops.push(() => service.stop());
    const characterId = registerCharacter(store, service, '贝塔二号');

    const task = service.task.assignTask({ characterId, prompt: '跑完就算' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
      '任务先收尾到终态'
    );

    // 盯住未接住的 rejection：steerTask 的契约是「失败面装进 code 不抛」，这里钉住收尾路径不炸。
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    try {
      emitCommand({ type: 'task.steer', taskId: task.id, instruction: '还追加吗', by: 'xunji' });
      // warn 反馈可达（logger 一行带 code+message）—— 不许吞成无声失败。
      await waitFor(
        () => logLines.some((line) => line.includes('task.steer 未受理（not-running）')),
        'warn 反馈可达'
      );
      await flush(50);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
    expect(rejections).toHaveLength(0);

    // Notice：拒因 code 与 message 都在文案里（照 mission-report 的留痕惯例：warn 级、带来源）。
    const steerNotice = (store.getState().notices ?? []).find((notice) =>
      notice.text.includes('追加指令未受理')
    );
    expect(steerNotice?.level).toBe('warn');
    expect(steerNotice?.text).toContain('not-running');
    expect(steerNotice?.source).toBe('service/stratix-service');
  });

  it('不带执行环：task.steer 走 onUnhandled（不假装追加成功），任务状态纹丝不动', async () => {
    const store = createStore();
    const unhandled: Array<{ channel: string; type: string }> = [];
    const service = createStratixService({
      store,
      onUnhandled: (channel, payload) => {
        unhandled.push({ channel, type: payload.type });
      },
    });
    stops.push(() => service.stop());
    const characterId = registerCharacter(store, service, '没人跑的活');

    const task = service.task.assignTask({ characterId, prompt: '没人跑的活' });
    if (!task) throw new Error('派发失败');
    expect(service.taskService).toBeNull();

    emitCommand({ type: 'task.steer', taskId: task.id, instruction: '追加一句', by: 'xunji' });
    await flush();

    // 端口缺席 ⇒ 命令没人接管 ⇒ onUnhandled 收到它（与 session.resume / pipeline.start 同一口径）。
    expect(unhandled).toContainEqual({ channel: 'command', type: 'task.steer' });
    // 状态纹丝不动：仍是 queued（没有执行环 ⇒ 也不会有人把它跑起来）。
    expect(store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('queued');
  });
});

describe('steer 不拉第二个写者（task_1798483731413_34 · 双写者防损）：拉起会话台账是 steer 判定的第②级证据', () => {
  let stops: Array<() => void> = [];

  beforeEach(() => {
    resetBus();
    stops = [];
  });

  afterEach(() => {
    stops.forEach((stop) => stop());
    resetBus();
  });

  /** 建一个在档角色 + 「已装 claude-code」检出记录（照上方 HUD describe 的同名夹具）。 */
  function registerCharacter(store: CoreStore, service: StratixService, name: string): string {
    const created = service.character.createCharacter({
      name,
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '冷静的战术分析师。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);
    return created.character.id;
  }

  /** 一次 spawn 的记账：sessionId = 该轮 spawn options 里的续接会话 id（resume 与否的直接证据）。 */
  type SpawnCall = { prompt: string; sessionId: string | null | undefined; aborted: boolean };

  /**
   * 脚本化 transport（照上方 task.steer 用例的同款骨架）：首轮钉在半路等 AbortSignal
   * （steer 会中止它），续轮钉在半路等外部 release。返回续轮的释放函数（收尾用）。
   * `launchSessionId` 非空 ⇒ 首轮 spawn 开头就调 `options.onLaunchSessionId(id)`（模拟
   *   runtime 在 prepare 之后回执「生效的独占会话」）；**全程不 yield session 事件**
   *   （模拟 openclaw 网关形态：运行中不回报会话 id —— 事故里的实证边界）。
   */
  function scriptedTwoRoundTransport(
    calls: SpawnCall[],
    launchSessionId: string | null
  ): { factory: TaskTransportFactory; releaseContinuation: () => void } {
    let releaseContinuation: () => void = () => { /* 占位（构造时立刻被替换，照既有 gatedScript 惯例） */ };
    const continuationGate = new Promise<void>((resolve) => {
      releaseContinuation = resolve;
    });
    const factory: TaskTransportFactory = () => ({
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        const record: SpawnCall = { prompt, sessionId: options?.sessionId, aborted: false };
        calls.push(record);
        return {
          [Symbol.asyncIterator]: () =>
            (async function* run(): AsyncGenerator<TransportEvent> {
              if (calls.length === 1) {
                // 首轮：runtime prepare 后的回执（模拟）—— 有 id 才喂，null = 无独占会话不挂。
                if (launchSessionId !== null) options?.onLaunchSessionId?.(launchSessionId);
                const signal = options?.signal;
                await new Promise<void>((resolve) => {
                  if (!signal || signal.aborted) {
                    resolve();
                    return;
                  }
                  signal.addEventListener('abort', () => resolve(), { once: true });
                });
                record.aborted = true;
                yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
                return;
              }
              await continuationGate;
              yield { type: 'done', exitCode: 0, text: '续轮干完了', sessionId: null };
            })(),
        };
      },
    });
    return { factory, releaseContinuation };
  }

  it('首轮不回报会话事件但 onLaunchSessionId 回执了活写者 ⇒ steer 判 resume，续轮带同一 sessionId（不拉第二个写者）', async () => {
    const store = createStore();
    const calls: SpawnCall[] = [];
    const { factory: createTransport, releaseContinuation } = scriptedTwoRoundTransport(calls, 'sess-live-1');

    const service = createStratixService({ store, taskExecution: { createTransport } });
    stops.push(() => service.stop());
    const characterId = registerCharacter(store, service, '双写者防损甲');

    const task = service.task.assignTask({ characterId, prompt: '原始合同' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'running',
      '首轮进入 running'
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sessionId).toBeNull(); // 首轮本就无续接 id

    // 事故口径（task_1798466215231_11）：service 重启 / 网关形态运行中 ⇒ 会话事件从不回报，
    //   旧判定只看回报侧台账 ⇒ 误判 restart 重发原合同 ⇒ 同一 worktree 第二个写者。
    emitCommand({ type: 'task.steer', taskId: task.id, instruction: '改成往东', by: 'xunji' });
    await waitFor(() => calls.length === 2, '续轮被拉起');

    expect(calls[0]?.aborted).toBe(true); // 当前轮照旧被中止（resume 语义 = 中止后接手）
    // 判定翻案的关键一行：续轮 resume **同一**会话 —— 接手，不是双写。
    expect(calls[1]?.sessionId).toBe('sess-live-1');
    expect(calls[1]?.prompt).toContain('改成往东');

    // 续轮收尾 ⇒ completed（追加指令不算失败相位 —— 状态机没有新增状态词）。
    releaseContinuation();
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
      '续轮收尾'
    );
  });

  it('回执缺席（null/不挂）⇒ steer 仍 restart：续轮 sessionId 为 null（既有行为逐字不变）', async () => {
    const store = createStore();
    const calls: SpawnCall[] = [];
    const { factory: createTransport, releaseContinuation } = scriptedTwoRoundTransport(calls, null);

    const service = createStratixService({ store, taskExecution: { createTransport } });
    stops.push(() => service.stop());
    const characterId = registerCharacter(store, service, '双写者防损乙');

    const task = service.task.assignTask({ characterId, prompt: '原始合同' });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'running',
      '首轮进入 running'
    );
    expect(calls).toHaveLength(1);

    emitCommand({ type: 'task.steer', taskId: task.id, instruction: '改成往西', by: 'xunji' });
    await waitFor(() => calls.length === 2, '续轮被拉起');

    // 两级台账都验不出活写者 ⇒ 维持 restart 既有行为：重发原合同、不带会话 id。
    expect(calls[1]?.sessionId).toBeNull();
    expect(calls[1]?.prompt).toContain('改成往西');

    releaseContinuation();
    await waitFor(
      () => store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed',
      '续轮收尾'
    );
  });
});
