/**
 * 文件职责：**运营死因连坐改道**（mission_1797729295653_32）的 app 侧单测。
 *
 * 输入：真 store + 真 task manager + 真 mission manager（失败要走真实状态机）+ 假 transport。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 —— 任务相位、失败分类码、编组任务相位都要真过一遍；
 *   2. 不断言「别的口径」—— 本单只钉运营死因这一档（其余失败码走既有路径，见用例三）。
 *
 * 口径（判据在 @stratix-rts/task-engine + core 的交付状态维）：
 *   - 运营死因（spawn_failed 车道拉起失败 / output_budget_exceeded 输出预算耗尽 /
 *     timeout 墙钟截断）+ 编组下没有别的在办挂载任务 ⇒ 编组回 `pending`（可再次 confirm 重派）；
 *   - 还有在跑的兄弟任务 ⇒ 相位不动；
 *   - 零交付（这次失败没留下任何交付物）的**其余**失败码 ⇒ 同样回 `pending`
 *     （交付状态维 · task_1797854573942_16 R2：没有可复核的东西 ⇒ 连坐是误伤）。
 *   - **第四类运营死因**（上游限流 `rate_limited`，@since task_1797879747092_6）⇒ 回 `pending`：
 *     有托管工作区（零交付）/ 没有托管工作区（事实判不了）**两种形态都不连坐** `cancelled`。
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
      // 结算落点 = 登记基点 ⇒ **零交付**（这次失败没留下任何交付物）。
      // why 这么写（@since task_1797858479300_30）：交付状态维（R2）看的是「结算落下的 head
      //   提交 vs 登记基点」—— 假工作区从头到尾没长出过任何提交 ⇒ 交付状态 = `none`
      //   （零交付），而不是「有一个快照」。此前夹具写的 `head-commit-1` ≠ `base-commit-1`
      //   会被读成「快照已成形」，那是夹具的偶然取值、不是这些场景的事实（车道拉起失败 /
      //   墙钟截断 / 输出预算耗尽这三个场景在真机上恰恰都没留下交付物）。
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/fake',
        headCommit: 'base-commit-1',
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

  it('上游限流（rate_limited，第四类运营死因）⇒ 编组回 pending（不是 cancelled）+ 留痕指名上游限流', async () => {
    // 真机形态（2026-12-21 夜 CC 计划级 429）：CLI 报「CLI 触发上游限流：429 已达到 Token Plan
    //   用量上限（2056）」⇒ 归因在**上游容量**，不在「这单做砸了」⇒ 编组不连坐 cancelled，
    //   回 pending 等父会话改派（不自动换车道）。
    const h = makeHarness({
      transportError: {
        code: 'rate_limited',
        message: 'CLI 触发上游限流：429 已达到 Token Plan 用量上限（2056）',
      },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_rate_limited', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('rate_limited');

    const mission = h.store.getState().missions?.[0];
    // 相位回 pending（**不是** cancelled）—— 可再次 confirm 重派。
    expect(mission?.phase).toBe('pending');
    // brief / units / labels 原样保留。
    expect(mission?.brief?.requirements).toBe('需求');
    // **没有**走连坐回报口（那一路会把编组打成 cancelled）。
    expect(h.settled).toHaveLength(0);
    // 留痕：事件名 + 死因指名「上游限流」（文案与死因必须对上）。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('上游限流'))).toBe(true);
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('rate_limited'))).toBe(true);
    // Notice 说清「运营死因改道」与「回 pending 可再次确认重派」。
    expect(h.notices.some((text) => text.includes('运营死因改道'))).toBe(true);
    expect(h.notices.some((text) => text.includes('上游限流'))).toBe(true);
    expect(h.notices.some((text) => text.includes('pending'))).toBe(true);

    // pending 后可再次 confirm ⇒ 回到 running（改派决策留父会话，系统不自动换车道）。
    const confirmed = h.missionManager.decideMission(MISSION_ID, 'accept');
    expect(confirmed?.phase).toBe('running');
  });

  it('上游限流（rate_limited）**没有托管工作区**（事实拿不到）⇒ 仍回 pending（不是 cancelled）', async () => {
    // 真机形态之二：429 限流失败的任务压根没有托管工作区 ⇒ 拿不到「这次失败留下了什么」
    //   （交付状态判不了）⇒ 旧口径落 abort ⇒ 连坐烧成 cancelled 墓碑（真机 6 条编组全部如此）。
    //   第四类归运营死因 ⇒ 事实判不了也**不连坐**，回 pending 可重派。
    const h = makeHarness({
      transportError: {
        code: 'rate_limited',
        message: 'CLI 触发上游限流：429 已达到 Token Plan 用量上限（2056）',
      },
    });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '没有托管工作区，被上游限流',
      missionId: MISSION_ID,
    });
    expect(task).not.toBeNull();
    await flush();

    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('rate_limited');
    const mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    expect(h.settled).toHaveLength(0);
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);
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

  it('非运营死因（cli_error）但**零交付** ⇒ 回 pending（零交付改道，不连坐）', async () => {
    // 行为变更（@since task_1797858479300_30，交付状态维 R2）：本用例原来钉的是
    //   「非运营死因 ⇒ 既有路径照旧（走连坐回报口、不改道）」—— 交付状态维补上以后，
    //   **零交付**的失败（这次失败没留下任何交付物）不再连坐烧掉编组：
    //   没有可复核的东西 ⇒ 回 `pending` 可再次重派（R1 的定性：判据新分支，不是 worker 的错）。
    //   连坐只剩两类：门禁红 / 人为否决（⓿ 档）与「事实拿不到」的既有兜底。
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
    // 相位回 pending（**不是** cancelled）—— 可再次 confirm 重派。
    expect(mission?.phase).toBe('pending');
    // **没有**走连坐回报口（那一路会把编组打成 cancelled）。
    expect(h.settled.map((record) => record.id)).not.toContain(task!.id);
    expect(h.infraFailures).toHaveLength(0);
    // 留痕：零交付改道（事件名 mission_deferred）+ 检查点指名触发任务。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);
    expect(mission?.checkpoints?.some((cp) => cp.note.includes(task!.id))).toBe(true);
    // Notice 说清「零交付改道」与「回 pending」。
    expect(h.notices.some((text) => text.includes('零交付改道'))).toBe(true);
    expect(h.notices.some((text) => text.includes('pending'))).toBe(true);
  });
});
