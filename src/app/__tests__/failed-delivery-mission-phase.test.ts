/**
 * 文件职责：failed 任务的编组相位（**交付状态维**）在**生产路径**上的契约测试
 *   （@since task_1797854573942_16）。
 *
 * what：钉住三态里的前两态（app 侧 task-service → 编组写入面这条真路）：
 *   - **零交付 failed**（含零改动交付）⇒ 编组**回 pending**（可再次确认重派），
 *     不连坐 cancelled（真机 R1：dsh 车道凭据缺失 ⇒ nonzero_exit 零快照 ⇒ 编组被烧成墓碑）；
 *   - **快照已成形 failed** ⇒ 编组**落 awaiting_review**（待复核，不连坐 cancelled），
 *     交付可经 `stratix_delivery_merge merge_failed=true` 原生并回（真机 m35）。
 *
 * 输入：真实 core store + task manager + mission manager（不打桩）+ 替身 transport / 工作区租约。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 编组写入面 —— 相位裁决必须真过一遍 core 状态机；
 *   2. 不用「上报了失败回报」当作「编组被连坐」—— 断言落在**编组相位**上；
 *   3. 不断言 worker 的错 —— 这两态都是**判据分支**，不是 worker 的锅。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport';
import type { TaskDeliveryReview } from '../services/task-delivery';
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
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-delivery-state',
  name: '衡镜',
  persona: '按交付合同验收。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_delivery_state';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  /** 收尾落下的 head 提交（与登记基点相等 ⇒ 零交付；不等 ⇒ 快照已成形）。 */
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly events?: readonly TransportEvent[];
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
      title: '交付状态维的编组',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const missionReports: TaskPersistRecord[] = [];
  const heldReports: TaskPersistRecord[] = [];
  const defaultEvents: readonly TransportEvent[] = [
    { type: 'message', text: '执行完毕' },
    { type: 'done', exitCode: 0, text: '执行完毕', sessionId: null },
  ];
  const createTransport: TaskTransportFactory = () => ({
    spawn: async function* spawn() {
      yield* options.events ?? defaultEvents;
    },
  });
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/delivery-state',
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
          headCommit: options.headCommit,
          changes: options.changes,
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
      settle: async (settleInput: TaskWorkspaceSettleInput) => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/delivery-state',
        headCommit: options.headCommit,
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
    // 组合根那一侧的连坐语义（gateway 的 failed 分支）：**真取消** ——
    //   这样「误连坐 cancelled」在测试里是真的会红，不是靠注释保证。
    onMissionSettled: (record) => {
      missionReports.push(record);
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') missionManager.cancelMission(record.missionId);
    },
    onMissionInfrastructureFailure: (record) => heldReports.push(record),
    // 编组写入面（真实 manager）：交付状态维的两条写面（回 pending / 落待复核）都走它。
    missionReassign: missionManager,
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, missionReports, heldReports, stop };
}

function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>): ReturnType<typeof manager.assignTask> {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/delivery-state',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return task;
}

afterEach(() => resetBus());

describe('failed 任务的编组相位（交付状态维 · 生产路径）', () => {
  it('零交付 failed（nonzero_exit + 零快照）⇒ 编组回 pending（可再次确认重派），不连坐 cancelled', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      events: [{ type: 'error', message: 'exit 1', code: 'nonzero_exit' }],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(h.store.getState().missions[0]?.phase).toBe('pending');
      // 连坐那条路没走（真取消的替身一次都没被叫到）。
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('零改动交付（zero_change + 零快照）⇒ 编组回 pending（补交非空交付物后可重派）', async () => {
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [] });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task!.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零改动交付');
      expect(h.store.getState().missions[0]?.phase).toBe('pending');
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('快照已成形 failed（nonzero_exit + 有提交）⇒ 编组落 awaiting_review（不连坐 cancelled）', async () => {
    const h = makeHarness({
      headCommit: 'snapshot-commit',
      changes: [],
      events: [{ type: 'error', message: 'exit 1', code: 'nonzero_exit' }],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      // 连坐那条路没走。
      expect(h.missionReports).toHaveLength(0);
      // 留痕指名**哪一笔**交付快照（审计链不许只说「有交付」）。
      const checkpoints = h.store.getState().missions[0]?.checkpoints ?? [];
      expect(checkpoints.some((entry) => entry.note.includes('snapshot-commit'))).toBe(true);
    } finally {
      h.stop();
    }
  });

  it('墙钟判死 × 快照有无（m5-R1 / m35 两态）：零交付 ⇒ 回 pending；快照成形 ⇒ 落待复核', async () => {
    // 墙钟到点的前缀即判据（runtime 文案「墙钟超时，…」⇒ 任务级前缀「墙钟超时：」）。
    const wallClockEvent = {
      type: 'error' as const,
      message: '墙钟超时，已终止进程',
      code: 'timeout' as const,
    };
    const zero = makeHarness({ headCommit: BASE_COMMIT, changes: [], events: [wallClockEvent] });
    try {
      const task = assignWorkspaceTask(zero.manager);
      await flush();

      expect(zero.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(zero.store.getState().missions[0]?.phase).toBe('pending');
      expect(zero.missionReports).toHaveLength(0);
    } finally {
      zero.stop();
    }

    const formed = makeHarness({
      headCommit: 'snapshot-commit',
      changes: [],
      events: [wallClockEvent],
    });
    try {
      const task = assignWorkspaceTask(formed.manager);
      await flush();

      expect(formed.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(formed.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(formed.missionReports).toHaveLength(0);
    } finally {
      formed.stop();
    }
  });
});
