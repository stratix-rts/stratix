/**
 * 文件职责：**工作区创建失败 ⇒ 编组任务不被连带取消**（task_1797096446632_29）的 app 侧单测。
 * 输入：真 store + 真 task manager（失败要走真实状态机）+ 假的 worktree 托管器（prepare 抛错）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 —— 任务相位、失败分类码、编组任务相位都要真过一遍；
 *   2. 普通 worker 失败仍走 onMissionSettled，由 noteTaskFailure 记检查点并保持 running。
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
  id: 'ch-ws',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_ws_hold';

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly store: CoreStore;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly settled: TaskPersistRecord[];
  readonly infraFailures: TaskPersistRecord[];
  readonly notices: string[];
  readonly spawnCalls: number;
}

function makeHarness(options: {
  readonly prepareFails: boolean;
  readonly transportFails?: boolean;
  /** transport 报的传输层错误（缺省 = 既有的 cli_error 形态）。 */
  readonly transportError?: { readonly code: string; readonly message: string };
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
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const infraFailures: TaskPersistRecord[] = [];
  const notices: string[] = [];
  let spawnCalls = 0;
  const transportError = options.transportError
    ?? { code: 'cli_error', message: 'CLI 报错：worker 崩了' };
  const createTransport: TaskTransportFactory = () => ({
    spawn: (): AsyncIterable<never> => ({
      [Symbol.asyncIterator]: () =>
        (async function* run(): AsyncGenerator<never> {
          spawnCalls += 1;
          yield {
            type: 'error',
            message: transportError.message,
            code: transportError.code,
          } as never;
        })(),
    }),
  });
  const lifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
      if (options.prepareFails) {
        throw new Error("fatal: a branch named 'stratix/task_x' already exists");
      }
      return {
        cwd: '/tmp/fake-worktree',
        branch: input.workspace.branch ?? 'stratix/fake',
        baseCommit: 'base-commit-1',
        executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
        reviewDelivery: async () => null,
        // 结算落点 = 登记基点 ⇒ **零交付**（这次失败没留下任何交付物）。
        // why 这么写（@since task_1797858479300_30）：交付状态维（R2）看的是「结算落下的 head
        //   提交 vs 登记基点」—— 假工作区从头到尾没长出过任何提交 ⇒ 交付状态 = `none`。
        //   此前夹具写的 `head-commit-1` ≠ `base-commit-1` 会被读成「快照已成形」，
        //   那是夹具的偶然取值、不是这些场景的事实（车道压根没起来 ⇒ 一步没跑 ⇒ 零交付）。
        settle: async () => ({
          directory: '/tmp/fake-worktree',
          branch: 'stratix/fake',
          headCommit: 'base-commit-1',
          retained: true,
          artifactDirectory: '/tmp/fake-artifacts',
        }),
      };
    },
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: () => undefined,
    onMissionSettled: (record) => {
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    onMissionInfrastructureFailure: (record) => infraFailures.push(record),
    pushNotice: (notice) => {
      notices.push(notice.text);
      store.pushNotice(notice);
    },
    workspaceLifecycle: lifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  service.start();
  return { store, manager, missionManager, settled, infraFailures, notices, spawnCalls };
}

describe('工作区创建失败 ⇒ 编组任务不被连带取消（task_1797096446632_29）', () => {
  it('任务如实 failed（带分类码 workspace_unavailable）+ 编组任务留在原相位 + 留痕', async () => {
    const h = makeHarness({ prepareFails: true });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在工作区里干活',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_x', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    // 任务如实落 failed（相位词表不变），失败原因带人话前缀。
    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output?.startsWith('隔离工作区创建失败：')).toBe(true);
    // 分类码可辨（下游据此判「非 worker 过错」）。
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' }))
      .toBe('workspace_unavailable');
    // worker 一步没跑（工作区都没建起来 ⇒ 压根没进 transport）。
    expect(h.spawnCalls).toBe(0);

    // 编组任务**没有被连带取消**（留在 running，可重派）。
    expect(h.store.getState().missions?.[0]?.phase).toBe('running');
    // 留痕：基础设施失败端口收到这条终态 + Notice 写明「不连带中止」。
    expect(h.infraFailures.map((record) => record.id)).toContain(task!.id);
    expect(h.notices.some((text) => text.includes('不连带中止'))).toBe(true);
  });

  it('车道拉起失败（spawn_failed）⇒ 编组任务留在原相位 + 留痕（task_1797691693486_44）', async () => {
    // 真机形状：R2 task_1797679298001_10（native-preflight 在拉起前拦下 better-sqlite3 ABI 失配，
    //   死亡来源链 cat=spawn_failed）⇒ 车道起不来，不是这单做砸了
    //   ⇒ 编组任务**不**被连带取消（可对同一编组任务重派）。
    const h = makeHarness({
      prepareFails: false,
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

    // 任务如实落 failed，失败原因带「CLI 拉起失败：」人话前缀 ⇒ 分类码可辨。
    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output?.startsWith('CLI 拉起失败：')).toBe(true);
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('spawn_failed');

    // 编组任务**没有被连带取消**（留在 running，可对同一编组任务重派）。
    expect(h.store.getState().missions?.[0]?.phase).toBe('running');
    // 留痕：改道没落地（夹具没接编组写面 ⇒ deferMission 落不了地）⇒ 交给**下游回报面**按同一条
    //   判据裁决 —— 编组履历上留下失败检查点（可重派），可重派失败端口不再收这一条
    //   （两条留痕不许重复：谁接手谁留）。
    //   行为变更（@since task_1797858479300_30）：本用例原来钉的是「可重派失败端口收到这条终态」，
    //   那是**改道没落地**时的兜底留痕通道；交付状态维（R2）落地后，改道类失败（运营死因 /
    //   零交付）先走改道写面，写面没落地才交给回报面。
    expect(h.store.getState().missions?.[0]?.checkpoints?.some((cp) => cp.note.includes(task!.id)))
      .toBe(true);
    expect(h.infraFailures).toHaveLength(0);
    // Notice 写明「车道拉起失败 / 可对同一编组任务重派」。
    expect(h.notices.some((text) => text.includes('车道拉起失败'))).toBe(true);
    expect(h.notices.some((text) => text.includes('可对同一编组任务重派'))).toBe(true);
  });

  it('普通 worker 失败走 onMissionSettled：保持 running + 失败检查点（mission_1796617843257_126）', async () => {
    const h = makeHarness({ prepareFails: false });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '正常工作区，干砸了',
      missionId: MISSION_ID,
      workspace: { branch: 'stratix/task_y', retain: true },
    });
    expect(task).not.toBeNull();
    await flush();

    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    const mission = h.store.getState().missions?.[0];
    expect(stored?.status).toBe('failed');
    expect(h.infraFailures).toHaveLength(0);
    expect(mission?.phase).toBe('running');
    expect(mission?.checkpoints?.[0].note).toContain(task!.id);
    expect(mission?.checkpoints?.[0].note).toContain('worker 崩了');
  });
});
