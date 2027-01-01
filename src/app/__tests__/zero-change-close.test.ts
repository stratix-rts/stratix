import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport';
import type { TaskDeliveryReview } from '../services/task-delivery';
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
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-zero-change',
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

const MISSION_ID = 'mission_zero_change';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly events?: readonly TransportEvent[];
  /**
   * 豁免剔除前原始清单（@since task_1798358468023_17）：G2 枚举点确有 sideEffectExemptPaths
   * 命中时才写键（形状不变纪律）—— 与真实审计同形，缺省不出键。
   */
  readonly preExemptionChanges?: readonly string[];
  /** 枚举点实际剔除的豁免命中条目（留痕键，确有命中才写）。 */
  readonly sideEffectExclusions?: readonly string[];
  /** 旧式 G2 审计单列的合同外未跟踪文件；它们不构成合同内交付物。 */
  readonly observedUntracked?: readonly string[];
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
      title: '零改动交付门禁',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const missionReports: TaskPersistRecord[] = [];
  const heldReports: TaskPersistRecord[] = [];
  const workspaceSettlements: TaskWorkspaceSettleInput[] = [];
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
      branch: input.workspace.branch ?? 'stratix/zero-change',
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
          // 豁免留痕两键按真实审计形状条件写出（@since task_1798358468023_17）。
          ...(options.sideEffectExclusions !== undefined
            ? { sideEffectExclusions: options.sideEffectExclusions }
            : {}),
          ...(options.preExemptionChanges !== undefined
            ? { preExemptionChanges: options.preExemptionChanges }
            : {}),
          ...(options.observedUntracked !== undefined
            ? { observed_untracked: options.observedUntracked }
            : {}),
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
      settle: async (settleInput: TaskWorkspaceSettleInput) => {
        workspaceSettlements.push(settleInput);
        return {
          directory: '/tmp/fake-worktree',
          branch: 'stratix/zero-change',
          headCommit: options.headCommit,
          retained: true,
          artifactDirectory: '/tmp/fake-artifacts',
        };
      },
    }),
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: (record) => settled.push(record),
    onMissionSettled: (record) => {
      missionReports.push(record);
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    onMissionInfrastructureFailure: (record) => heldReports.push(record),
    // 编组写入面（@since task_1797854573942_16）：交付状态维的两条写面都走它 ——
    //   零交付 ⇒ 相位回 pending（可再次确认重派）；快照已成形 ⇒ 相位落待复核。
    //   缺了这张面，零交付的失败只能留痕（不连坐），编组相位不动。
    missionReassign: missionManager,
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, settled, missionReports, heldReports, workspaceSettlements, stop };
}

function assignWorkspaceTask(
  manager: ReturnType<typeof createTaskManager>,
  missionId?: string,
  allowEmptyDelivery?: boolean,
) {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '交付一份报告',
    ...(missionId === undefined ? {} : { missionId }),
    workspace: {
      branch: 'stratix/zero-change',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
        ...(allowEmptyDelivery !== undefined ? { allowEmptyDelivery } : {}),
      },
    },
  });
  expect(task).not.toBeNull();
  return task!;
}

afterEach(() => resetBus());

describe('挂单任务的零改动 completed 不得触发编组收尾', () => {
  it.each([
    { scenario: '没有任何提交', headCommit: BASE_COMMIT },
    { scenario: '全部提交都是空提交', headCommit: 'empty-commit' },
  ])('$scenario ⇒ failed/zero_change，编组回 pending（可再次确认重派），不连坐', async ({ headCommit }) => {
    const h = makeHarness({ headCommit, changes: [] });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零改动交付：相对基线没有非空合并 diff');
      expect(stored?.output).toContain('零交付一律失败');
      expect(stored?.output).toContain('重派');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('zero_change');
      // @since task_1797854573942_16（交付状态维）：零交付 ⇒ 编组**回 pending**（可再次确认重派），
      //   不是连坐 cancelled、也不是留在原相位 —— 没有交付物就没有可复核的东西。
      expect(h.store.getState().missions[0]?.phase).toBe('pending');
      expect(h.missionReports).toHaveLength(0);
      expect(h.heldReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['failed']);
      expect(h.settled.at(-1)).toMatchObject({ id: task.id, status: 'failed' });
    } finally {
      h.stop();
    }
  });

  it('exit 0 + 零会话事件 + 双路零字节 ⇒ cli_error，并带 cwd/PATH 尾部/存活时长', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      events: [{
        type: 'done',
        exitCode: 0,
        text: null,
        sessionId: null,
        silentExit: {
          cwd: '/tmp/task-worktree',
          pathValue: '/usr/bin:/mise/node/23.11.1/bin:/mise/node/26.14.0/bin:/bin',
          lifetimeMs: 42,
        },
      }],
    });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('CLI 报错：静默退出（exit=0，stdout=0B，stderr=0B，无会话事件）');
      expect(stored?.output).toContain('cwd=/tmp/task-worktree');
      expect(stored?.output).toContain('PATH尾部=/mise/node/23.11.1/bin:/mise/node/26.14.0/bin:/bin');
      expect(stored?.output).toContain('存活时长=42ms');
      expect(stored?.output).not.toContain('零改动交付');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('cli_error');
      // @since task_1797854573942_16（交付状态维）：cli_error + 零交付 ⇒ 同属「零交付」那一档 ⇒
      //   编组回 pending（可再次确认重派），不连坐 cancelled。
      expect(h.store.getState().missions[0]?.phase).toBe('pending');
      expect(h.heldReports).toHaveLength(0);
      expect(h.missionReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['failed']);
    } finally {
      h.stop();
    }
  });

  it('挂单且有非空合并 diff ⇒ completed，编组照常进入 awaiting_review', async () => {
    const h = makeHarness({ headCommit: 'delivery-commit', changes: ['reports/delivery.md'] });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(h.missionReports.map((record) => record.status)).toEqual(['completed']);
      expect(h.heldReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('不挂单且未声明空交付开关，零改动 ⇒ failed/zero_change，不进入编组 hold 分支', async () => {
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [] });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(stored?.output).toContain('零交付一律失败');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('zero_change');
      expect(h.store.getState().missions[0]?.phase).toBe('running');
      expect(h.missionReports).toHaveLength(0);
      expect(h.heldReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['failed']);
    } finally {
      h.stop();
    }
  });

  it.each([
    { scenario: 'HEAD 停在基点（task_1798581425576_11 历史形状）', headCommit: BASE_COMMIT },
    { scenario: 'HEAD 前进但只有空提交', headCommit: 'empty-commit' },
  ])('$scenario + 仅合同外未跟踪报告 ⇒ failed/zero_change，不冒充合同内交付', async ({ headCommit }) => {
    const report = 'reports/weak-model/task_task_1798581425576_11.md';
    const h = makeHarness({
      headCommit,
      changes: [report],
      observedUntracked: [report],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('zero_change');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['failed']);
      expect(h.settled.at(-1)).toMatchObject({ id: task.id, status: 'failed' });
    } finally {
      h.stop();
    }
  });

  it('同形旧式 G2 审计 + allowEmptyDelivery=true ⇒ 只读探针豁免保留', async () => {
    const report = 'reports/weak-model/task_task_1798581425576_11.md';
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [report],
      observedUntracked: [report],
    });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID, true);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('合同内提交与合同外未跟踪报告并存 ⇒ 合同内实现仍算交付，completed', async () => {
    const report = 'reports/weak-model/task_task_1798581425576_11.md';
    const h = makeHarness({
      headCommit: 'delivery-commit',
      changes: ['reports/implementation.md', report],
      observedUntracked: [report],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('只读任务显式 allowEmptyDelivery=true，挂单零改动 ⇒ completed，编组照常待复核', async () => {
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [] });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID, true);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('completed');
      expect(stored?.workspace?.delivery?.allowEmptyDelivery).toBe(true);
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(h.missionReports.map((record) => record.status)).toEqual(['completed']);
      expect(h.heldReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('空提交与非空提交混合 ⇒ 按合并 diff 判定，completed 行为不变', async () => {
    const h = makeHarness({
      headCommit: 'empty-and-nonempty-commits',
      changes: ['reports/mixed.md'],
    });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(h.heldReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  // ── 内容级判空看豁免剔除前原始清单（@since task_1798358468023_17 · 事故 task_1798357579116_14）────
  //
  // 事故：派单合同把唯一交付路径（战报）误登记进 sideEffectExemptPaths ⇒ G2 枚举点把战报从
  //   changes 剔除 ⇒ changes=[] ⇒ completed 零改动门见空判零 ⇒ 任务 failed/zero_change、
  //   编组延后；同一次审计的 workspace.diff（13808 字节）完整含战报 diff。
  // 修复口径：枚举点保留剔除前原始清单（审计 preExemptionChanges），零改动门吃原始清单；
  //   写范围审计继续吃剔除后清单（豁免语义不放宽也不收紧）。
  it('豁免登记 = 唯一交付路径 + worker 正常提交 ⇒ 不得判 zero_change（completed，编组照常待复核）', async () => {
    const report = 'reports/weak-model/task_1798357579116_14.md';
    const h = makeHarness({
      headCommit: '98c7af35',
      changes: [],
      sideEffectExclusions: [report],
      preExemptionChanges: [report],
    });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('completed');
      expect(stored?.output).not.toContain('零改动交付');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).not.toBe('zero_change');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
      expect(h.missionReports.map((record) => record.status)).toEqual(['completed']);
      expect(h.heldReports).toHaveLength(0);
      expect(h.workspaceSettlements.map((input) => input.outcome)).toEqual(['completed']);
    } finally {
      h.stop();
    }
  });

  it('豁免前清单也为空 ⇒ 零改动判定逐字不变（failed/zero_change）', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      sideEffectExclusions: [],
      preExemptionChanges: [],
    });
    try {
      const task = assignWorkspaceTask(h.manager, MISSION_ID);
      await flush();

      const stored = h.store.getState().tasks?.find((item) => item.id === task.id);
      expect(stored?.status).toBe('failed');
      expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('zero_change');
      expect(h.store.getState().missions[0]?.phase).toBe('pending');
    } finally {
      h.stop();
    }
  });
});
