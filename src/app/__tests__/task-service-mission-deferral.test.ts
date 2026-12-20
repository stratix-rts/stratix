/**
 * 文件职责：**运营死因连坐改道**（mission_1797729295653_32）的 app 侧单测。
 *
 * 输入：真 store + 真 task manager + 真 mission manager（失败要走真实状态机）+ 假 transport。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 —— 任务相位、失败分类码、编组任务相位都要真过一遍；
 *   2. 不断言「别的口径」—— 本单只钉运营死因这一档（其余失败码走既有路径，见用例三）。
 *
 * 口径（判据在 @stratix/task-engine）：
 *   - 运营死因（spawn_failed 车道拉起失败 / output_budget_exceeded 输出预算耗尽 /
 *     timeout 墙钟截断）+ 编组下没有别的在办挂载任务 ⇒ 编组回 `pending`（可再次 confirm 重派）；
 *   - 还有在跑的兄弟任务 ⇒ 相位不动；
 *   - 其余失败码 ⇒ 既有路径照旧。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type {
  CharacterView,
  DetectedAgent,
  WorldState,
} from '../../core/types';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-defer',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const SECOND_CHARACTER: CharacterView = {
  ...CHARACTER,
  id: 'ch-defer-2',
  name: '贝塔',
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_defer';

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly store: CoreStore;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly settled: TaskPersistRecord[];
  readonly infraFailures: TaskPersistRecord[];
  readonly notices: string[];
}

/**
 * @param options.transportError 传输层错误码（缺省 = cli_error）。
 * @param options.siblingRunningTask 预置一条**在跑**的兄弟挂载任务（挡改道用）。
 */
function makeHarness(options: {
  readonly transportError?: { readonly code: string; readonly message: string };
  readonly siblingRunningTask?: boolean;
}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: '带编组的任务',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
      brief: { requirements: '需求', acceptance: '验收', deliverables: '交付物', constraints: '约束' },
      labels: ['lang:zh'],
    }],
    // 兄弟任务：同编组下另一条**还在跑**的挂载任务（运营死因改道时它挡路）。
    tasks: options.siblingRunningTask
      ? [{
        id: 'task_sibling_running',
        characterId: SECOND_CHARACTER.id,
        prompt: '一直在跑',
        status: 'running',
        createdAt: 1,
        startedAt: 1,
        endedAt: null,
        output: '',
        missionId: MISSION_ID,
      }]
      : [],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const infraFailures: TaskPersistRecord[] = [];
  const notices: string[] = [];
  const transportError = options.transportError
    ?? { code: 'cli_error', message: 'CLI 报错：worker 崩了' };
  const createTransport: TaskTransportFactory = () => ({
    spawn: (): AsyncIterable<never> => ({
      [Symbol.asyncIterator]: () =>
        (async function* run(): AsyncGenerator<never> {
          yield {
            type: 'error',
            message: transportError.message,
            code: transportError.code,
          } as never;
        })(),
    }),
  });
  const lifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/fake',
      baseCommit: 'base-commit-1',
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async () => null,
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/fake',
        headCommit: 'head-commit-1',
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
    onTaskSettled: () => undefined,
    onMissionSettled: (record) => {
      settled.push(record);
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    onMissionInfrastructureFailure: (record) => infraFailures.push(record),
    // 编组域写面（真实 manager —— 含 deferMission）。
    missionReassign: missionManager,
    pushNotice: (notice) => {
      notices.push(notice.text);
      store.pushNotice(notice);
    },
    workspaceLifecycle: lifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  service.start();
  return { store, manager, missionManager, settled, infraFailures, notices };
}

describe('运营死因连坐改道（mission_1797729295653_32）', () => {
  it('车道拉起失败（spawn_failed）⇒ 编组回 pending（不是 cancelled）+ mission_deferred 留痕', async () => {
    const h = makeHarness({
      transportError: { code: 'spawn_failed', message: '车道起不来：npx: command not found' },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_spawn', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    // 任务如实落 failed，失败分类码可辨。
    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('spawn_failed');

    const mission = h.store.getState().missions?.[0];
    // 相位回 pending（**不是** cancelled）—— 可再次 confirm 重派。
    expect(mission?.phase).toBe('pending');
    // brief / units / labels 原样保留。
    expect(mission?.brief?.requirements).toBe('需求');
    expect(mission?.labels).toEqual(['lang:zh']);
    // 留痕：检查点里记 mission_deferred 事件名。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);
    // **没有**走连坐回报口（那一路会把编组打成 cancelled）。
    expect(h.settled).toHaveLength(0);
    // Notice 说清「回 pending 可再次确认重派」。
    expect(h.notices.some((text) => text.includes('运营死因改道'))).toBe(true);
    expect(h.notices.some((text) => text.includes('pending'))).toBe(true);

    // pending 后可再次 confirm ⇒ 回到 running（可继续派活）。
    const confirmed = h.missionManager.decideMission(MISSION_ID, 'accept');
    expect(confirmed?.phase).toBe('running');
  });

  it('墙钟截断（timeout）⇒ 编组回 pending（误配预算/时序不是这单做砸了）', async () => {
    const h = makeHarness({
      transportError: { code: 'timeout', message: '执行超时：3600s 墙钟到点' },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '干到墙钟到点',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_timeout', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('timeout');
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');
    expect(h.settled).toHaveLength(0);
  });

  it('输出预算耗尽（output_budget_exceeded）⇒ 编组回 pending', async () => {
    const h = makeHarness({
      transportError: { code: 'output_budget_exceeded', message: '输出预算耗尽：预算 60 打满' },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '输出超预算',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_budget', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' }))
      .toBe('output_budget_exceeded');
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');
    expect(h.settled).toHaveLength(0);
  });

  it('编组下还有在跑的兄弟任务 ⇒ 相位不动（只留痕，不连坐）', async () => {
    const h = makeHarness({
      transportError: { code: 'spawn_failed', message: '车道起不来：npx: command not found' },
      siblingRunningTask: true,
    });
    // 兄弟任务确实在跑（夹具预置）。
    expect(h.store.getState().tasks!.find((item) => item.id === 'task_sibling_running')?.status)
      .toBe('running');

    // 再派一条运营死因失败的任务。
    const failed = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_spawn2', retain: true },
    });
    expect(failed).not.toBeNull();
    await flush();

    const mission = h.store.getState().missions?.[0];
    // 相位**不动**（兄弟任务还在跑 ⇒ 编组不能退回待确认）。
    expect(mission?.phase).toBe('running');
    // 不连坐：没走连坐回报口。
    expect(h.settled).toHaveLength(0);
    // 留痕：写明「未改道」与挡路的兄弟任务。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('未改道'))).toBe(true);
  });

  it('非运营死因（cli_error）⇒ 既有路径照旧（走连坐回报口，不改道）', async () => {
    const h = makeHarness({
      transportError: { code: 'cli_error', message: 'CLI 报错：worker 崩了' },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '正常工作区，干砸了',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_y', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    const mission = h.store.getState().missions?.[0];
    // 仍走 onMissionSettled（由组合根记失败检查点并保持 running）。
    expect(h.settled.map((record) => record.id)).toContain(task!.id);
    expect(mission?.phase).toBe('running');
    expect(mission?.checkpoints?.[0].note).toContain(task!.id);
    expect(h.infraFailures).toHaveLength(0);
    // 没有改道留痕（这一档没发生）。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(false);
  });
});
