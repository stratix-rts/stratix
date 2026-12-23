/**
 * 文件职责：**零运行事件终局的死因护栏**（@since task_1798051043267_16 · R2 引入；
 * @since task_1798054656838_27 · R3 返修：重建 R2 全部交付 + 触发条件再收窄 + spawn 留痕）。
 *
 * 事故（2026-12-24 01:32-01:46 真机三案）：dsh 车道 run 会话起跑后零模型输出事件、零 diff，
 *   门禁只落 zero_change / verification_failed **泛码** —— 真正的死因（CLI 压根没跑起来 /
 *   退出码 / stderr / 被吞掉的解析异常）没人知道。
 *
 * 本文件钉三件事：
 *   ① **异常终局带死因**：transport 给出 terminalEvidence（零运行事件）时，任务失败原因
 *      必须**点名**根因（退出码 / stderr / 被吞的解析异常），不得只落泛码；
 *   ② **触发条件只挂异常形态**（R3 收窄）：只有「有输出 且 零运行事件 且 **零 message 投递**」
 *      才挂 terminalEvidence —— text 模式「整段收」（message 已投递）是**合法完结路径**，
 *      形状必须与改动前逐字一致（既有用例 cli-transport-claude-retry-diagnosis.test.ts:1022
 *      逐字钉住那个形状 ⇒ 本单**禁改**既有用例，只能收窄触发条件）；
 *   ③ **既有门禁语义零改动**：分类码仍是 zero_change（编组照旧回 pending、可重派），
 *      正常轮（产出过运行事件）的失败原因**逐字不变**；
 *   ④ **spawn 留痕**（R3 新增）：留痕行里有本轮 argv 摘要 / 退出码 / 存活时长，
 *      但**一个字都不许**出现 prompt 正文与凭据。
 */
import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import {
  createClaudeAdapter,
  createCliTransport,
  createKimiAdapter,
  type TransportEvent,
} from '../services/cli-transport';
import { formatSpawnTrace } from '../services/cli-transport/runtime';
import type { TaskDeliveryReview } from '../services/task-delivery';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  zeroEventTerminalCauseText,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';
import { collect, createFakeProcessFactory } from './helpers/fake-process';

const CHARACTER: CharacterView = {
  id: 'ch-zero-event',
  name: '试锋',
  persona: '按交付合同干活。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_zero_event';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

/** done 事件的窄化类型（带 terminalEvidence 那个变体）。 */
type DoneEvent = Extract<TransportEvent, { type: 'done' }>;

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

/** 等任务落到终态（真传输层那条路要走真实的异步流 ⇒ 微任务轮询不够）。 */
async function waitForSettled(store: CoreStore, taskId: string): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    const task = store.getState().tasks?.find((item) => item.id === taskId);
    if (task !== undefined && (task.status === 'failed' || task.status === 'completed')) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

interface HarnessOptions {
  /** 直接上送的合成事件流（R2 那几例用）。 */
  readonly events?: readonly TransportEvent[];
  /** 真传输层（R3 的端到端那例用）。 */
  readonly createTransport?: TaskTransportFactory;
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: '零运行事件终局死因护栏',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const createTransport: TaskTransportFactory = options.createTransport ?? (() => ({
    spawn: async function* spawn() {
      yield* options.events ?? [];
    },
  }));
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/zero-event',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async (): Promise<TaskDeliveryReview> => ({
        status: 'passed',
        failureCode: null,
        auditPath: AUDIT_PATH,
        audit: {
          version: 1,
          taskId: input.taskId,
          status: 'passed',
          failureCode: null,
          baseCommit: BASE_COMMIT,
          headCommit: BASE_COMMIT,
          changes: [],
          verificationCommands: ['npm test'],
          verification: [{
            command: 'npm test',
            cwd: '/tmp/fake-worktree',
            exitCode: 0,
            timedOut: false,
            durationMs: 1,
            stdout: '1 passed',
            stderr: '',
          }],
          writeScope: {
            status: 'passed',
            allowedPaths: ['reports'],
            forbiddenPaths: [],
            violations: [],
          },
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-13T00:00:00.000Z',
          endedAt: '2026-12-13T00:00:00.001Z',
        },
      }),
      settle: async (_settleInput: TaskWorkspaceSettleInput) => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/zero-event',
        headCommit: BASE_COMMIT,
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: (record) => settled.push(record),
    onMissionSettled: (record) => {
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    onMissionInfrastructureFailure: () => undefined,
    missionReassign: missionManager,
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, settled, stop };
}

function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/zero-event',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return task!;
}

afterEach(() => resetBus());

describe('零运行事件终局 ⇒ 失败原因必须带具体死因（不得只落泛码）', () => {
  it('① CLI 一条运行事件都没产出就终局 ⇒ 原因点名根因（退出码 / stderr / 存活时长 / cwd）', async () => {
    const h = makeHarness({
      events: [{
        type: 'done',
        exitCode: 127,
        text: null,
        sessionId: null,
        terminalEvidence: {
          parsedEventCount: 0,
          exitCode: 127,
          stderrTail: 'sh: 行 1: @deepseek-ai/dsh: 没有那个文件或目录',
          lifetimeMs: 77,
          cwd: '/tmp/fake-worktree',
        },
      }],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      const output = stored?.output ?? '';
      // 零 diff 这条既有判据仍在（门禁语义零放宽）……
      expect(output).toContain('零改动交付：相对基线没有非空合并 diff');
      // ……但**根因**必须被点名（不得只落 zero_change 泛码）。
      expect(output).toContain('根因：');
      expect(output).toContain('CLI 未产出任何运行事件即终局');
      expect(output).toContain('exit=127');
      expect(output).toContain('存活=77ms');
      expect(output).toContain('cwd=/tmp/fake-worktree');
      expect(output).toContain('sh: 行 1: @deepseek-ai/dsh: 没有那个文件或目录');
      // 分类码不变 ⇒ 编组照旧回 pending（可重派）⇒ 既有门禁语义零改动。
      expect(taskFailureCode({ status: 'failed', output })).toBe('zero_change');
    } finally {
      h.stop();
    }
  });

  it('② 解析异常被吞（输出到了但一行都没解析出来）⇒ 原因点名被吞的条数与首条原因', async () => {
    const h = makeHarness({
      events: [{
        type: 'done',
        exitCode: 0,
        text: null,
        sessionId: null,
        terminalEvidence: {
          parsedEventCount: 0,
          exitCode: 0,
          stderrTail: '',
          lifetimeMs: 1200,
          cwd: '/tmp/fake-worktree',
          swallowedParseCount: 3,
          swallowedParseFirst: 'Unexpected token }',
        },
      }],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const output = h.store.getState().tasks?.find((item) => item.id === task.id)?.output ?? '';
      expect(output).toContain('解析异常被吞 3 条');
      expect(output).toContain('首条=Unexpected token }');
      expect(output).toContain('CLI 未产出任何运行事件即终局');
    } finally {
      h.stop();
    }
  });

  it('③ 正常轮（产出过运行事件）⇒ 失败原因逐字不变（没有证据就不许加根因）', async () => {
    const h = makeHarness({
      events: [
        { type: 'message', text: '执行完毕' },
        { type: 'done', exitCode: 0, text: '执行完毕', sessionId: null },
      ],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const output = h.store.getState().tasks?.find((item) => item.id === task.id)?.output ?? '';
      expect(output).toContain('零改动交付：相对基线没有非空合并 diff');
      expect(output).not.toContain('根因：');
      expect(output).not.toContain('CLI 未产出任何运行事件即终局');
    } finally {
      h.stop();
    }
  });
});

describe('死因文案口径（zeroEventTerminalCauseText）', () => {
  it('零证据（无 stderr / 无被吞异常）⇒ 只给四项事实，不编造', () => {
    const text = zeroEventTerminalCauseText({
      parsedEventCount: 0,
      exitCode: 0,
      stderrTail: '   ',
      lifetimeMs: 5,
      cwd: null,
    });
    expect(text).toContain('CLI 未产出任何运行事件即终局');
    expect(text).toContain('exit=0');
    expect(text).toContain('cwd=<未设置>');
    expect(text).not.toContain('stderr=');
    expect(text).not.toContain('解析异常被吞');
  });
});

// ============================================================================
// R3：触发条件再收窄（@since task_1798054656838_27）
// ============================================================================

describe('R3 · 终局证据的触发条件（收窄后）', () => {
  it('④ 纯 stderr 噪声 + 零运行事件 + 零 message ⇒ done 带 terminalEvidence（异常形态）', async () => {
    // 真机事故形状：exit 0 + 秒收尾 + 零事件，stderr 上只有噪声（npm / sh 的告警）。
    const fake = createFakeProcessFactory({
      stderr: ['sh: 行 1: @deepseek-ai/dsh: 没有那个文件或目录'],
    });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events.map((event) => event.type)).toEqual(['done']);
    const done = events[0] as DoneEvent;
    expect(done.exitCode).toBe(0);
    expect(done.terminalEvidence).toBeDefined();
    expect(done.terminalEvidence?.parsedEventCount).toBe(0);
    expect(done.terminalEvidence?.stderrTail).toContain('没有那个文件或目录');
    expect(done.terminalEvidence?.lifetimeMs).toBeGreaterThanOrEqual(0);
    // 本轮没给 cwd ⇒ 证据里如实是 null（不编造）。
    expect(done.terminalEvidence?.cwd).toBeNull();
  });

  it('⑤ 正常 text 完结（整段收，message 已投递）⇒ done 形状**不带** terminalEvidence', async () => {
    // R2 的触发条件过宽：text 模式整段收（有字节 + 零运行事件）被误判成异常形态。
    // R3 收窄：message 已投递 ⇒ 合法完结路径 ⇒ 不许挂证据（既有用例 :1022 钉住这个形状）。
    const fake = createFakeProcessFactory({ stdout: ['pong'] });
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    expect(events.map((event) => event.type)).toEqual(['message', 'done']);
    expect(events[0]).toEqual({ type: 'message', text: 'pong' });
    const done = events[1] as DoneEvent;
    expect(done.terminalEvidence).toBeUndefined();
    // 形状逐字不变（与改动前同形）：type / exitCode / text / sessionId 四个键齐、且**没有**第五个键。
    expect(Object.keys(done).sort()).toEqual(['exitCode', 'sessionId', 'text', 'type']);
  });

  it('⑥ 双零字节（exit 0 且 stdout/stderr 都没有）⇒ 不带 terminalEvidence（既有形状契约）', async () => {
    // 这一档**早就有** dsh 专属的 silentExit 判据管着 ⇒ done 形状是既有契约
    // （既有用例 cli-transport.test.ts:447 逐字断言）⇒ 证据不许挂上去。
    const fake = createFakeProcessFactory();
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const events = await collect(transport.spawn('你好'));

    expect(events).toEqual([{ type: 'done', exitCode: 0, text: null, sessionId: null }]);
  });

  it('⑦ 端到端：纯 stderr 噪声 ⇒ 失败原因里点名具体死因（不再是泛码）', async () => {
    const fake = createFakeProcessFactory({
      stderr: ['sh: 行 1: @deepseek-ai/dsh: 没有那个文件或目录'],
    });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
    const h = makeHarness({ createTransport: () => transport });
    try {
      const task = assignWorkspaceTask(h.manager);
      await waitForSettled(h.store, task.id);

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      const output = stored?.output ?? '';
      expect(output).toContain('根因：');
      expect(output).toContain('CLI 未产出任何运行事件即终局');
      expect(output).toContain('exit=0');
      expect(output).toContain('没有那个文件或目录');
      // 分类码不变 ⇒ 编组照旧回 pending（可重派）⇒ 既有门禁语义零放宽。
      expect(taskFailureCode({ status: 'failed', output })).toBe('zero_change');
    } finally {
      h.stop();
    }
  });
});

// ============================================================================
// R3：spawn 留痕（@since task_1798054656838_27）
// ============================================================================

describe('R3 · spawn 留痕（argv 摘要 + 退出码 + 存活时长；prompt 正文与凭据一个字都不许出现）', () => {
  it('⑧ 留痕行脱敏：prompt 正文与凭据值都不出现，argv 的形状与退出码都在', () => {
    const prompt = '请把仓库里的 TODO 全部改掉';
    const line = formatSpawnTrace({
      kind: 'dsh',
      binary: 'npx',
      args: [
        '-y',
        '@deepseek-ai/dsh',
        '--profile',
        'headless',
        '--api-key',
        'sk-super-secret-value',
        '--json',
        prompt,
      ],
      prompt,
      exitCode: 127,
      lifetimeMs: 77,
      cwd: '/tmp/fake-worktree',
    });

    expect(line).toContain('spawn_trace');
    expect(line).toContain('kind=dsh');
    expect(line).toContain('@deepseek-ai/dsh');
    expect(line).toContain('exit=127');
    expect(line).toContain('存活=77ms');
    expect(line).toContain('cwd=/tmp/fake-worktree');
    // 硬约束：prompt 正文与凭据一个字都不许进日志。
    expect(line).not.toContain(prompt);
    expect(line).not.toContain('sk-super-secret-value');
    expect(line).toContain('<prompt 正文省略>');
    expect(line).toContain('<凭据省略>');
  });

  it('⑨ 死亡轮（CLI 一个运行事件都没产出）⇒ 恰好一行 spawn_trace（argv 摘要 + 退出码 + 存活时长）', async () => {
    const lines: string[] = [];
    const fake = createFakeProcessFactory({ stderr: ['sh: 行 1: @deepseek-ai/dsh: 没有那个文件或目录'] });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('请把仓库里的 TODO 全部改掉'));

    const traces = lines.filter((line) => line.includes('spawn_trace'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toContain('exit=0');
    expect(traces[0]).toContain('存活=');
    expect(traces[0]).toContain('kind=claude-code');
    expect(traces[0]).not.toContain('请把仓库里的 TODO 全部改掉');
  });

  it('⑩ 正常轮（产出过运行事件 / 投递过 message）⇒ 不打 spawn_trace（日志不刷屏）', async () => {
    const lines: string[] = [];
    const fake = createFakeProcessFactory({ stdout: ['pong'] });
    const transport = createCliTransport(createKimiAdapter({ streamJson: false }), {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('回复 pong'));

    expect(lines.filter((line) => line.includes('spawn_trace'))).toEqual([]);
  });
});
