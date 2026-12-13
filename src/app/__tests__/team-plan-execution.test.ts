import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, UnitView } from '../../core/types';
import {
  createEvalOptimizeLoopService,
  type EvalOptimizeImplementInput,
} from '../services/eval-optimize-loop';
import {
  createTaskService,
  TEAM_PLAN_EVALUATION_TASK_PREFIX,
} from '../services/task-service';
import type { TaskDeliveryReview } from '../services/task-delivery';
import type { TaskPersistRecord } from '../services/task-service';
import type { TaskWorkspaceLease, TaskWorkspaceSettleInput } from '../services/task-workspace-lifecycle';
import { createTeamPlanService } from '../services/team-plan';
import {
  createTeamPlanExecutionService,
  TeamPlanExecutionError,
} from '../services/team-plan-execution';

const INSTANCE = 'wsp_execution';
const DRIVER = 'external:claude-code';

function character(id: string, name: string, instanceId = INSTANCE): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'claude-code', instanceId };
}

function unit(id: string, characterId: string): UnitView {
  return { id, name: id, status: 'idle', missionId: null, power: 1, characterId };
}

function deliveryReview(taskId: string, failureCode: 'write_scope_violation' | 'verification_failed' | null = null): TaskDeliveryReview {
  const failed = failureCode !== null;
  return {
    status: failed ? 'failed' : 'passed',
    failureCode,
    auditPath: `/real/artifacts/${taskId}/delivery.json`,
    audit: {
      version: 1,
      taskId,
      status: failed ? 'failed' : 'passed',
      failureCode,
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      changes: failed && failureCode === 'write_scope_violation' ? ['.long-run-agent/forbidden'] : ['src/app/result.ts'],
      verificationCommands: ['git diff --check'],
      verification: [{
        command: 'git diff --check', cwd: `/real/worktrees/${taskId}`,
        exitCode: failureCode === 'verification_failed' ? 1 : 0,
        timedOut: false, durationMs: 1, stdout: failed ? '' : 'ok', stderr: failed ? 'failed' : '',
      }],
      writeScope: {
        status: failureCode === 'write_scope_violation' ? 'failed' : 'passed',
        allowedPaths: ['src/app'], forbiddenPaths: ['.long-run-agent', 'package-lock.json'],
        violations: failureCode === 'write_scope_violation' ? ['.long-run-agent/forbidden'] : [],
      },
      auditPath: `/real/artifacts/${taskId}/delivery.json`,
      startedAt: '2026-12-06T00:00:00.000Z', endedAt: '2026-12-06T00:00:01.000Z',
    },
  };
}

function lease(taskId: string): TaskWorkspaceLease {
  return {
    cwd: `/real/worktrees/${taskId}`,
    branch: `stratix/${taskId}`,
    baseCommit: 'a'.repeat(40),
    executionEnvironment: {},
    reviewDelivery: async () => deliveryReview(taskId),
    settle: async () => ({
      directory: `/real/worktrees/${taskId}`,
      branch: `stratix/${taskId}`,
      headCommit: 'b'.repeat(40),
      retained: true,
      artifactDirectory: `/real/artifacts/${taskId}`,
    }),
  };
}

interface HarnessOptions {
  readonly activeDriver?: string | null;
  readonly activeInstanceId?: string | null;
  readonly omitImplementer?: boolean;
  readonly failWorkspaceOnce?: boolean;
  readonly holdImplementation?: boolean;
  readonly failImplementation?: boolean;
  readonly invalidEvaluationId?: boolean;
  readonly deliveryFailure?: 'write_scope_violation' | 'verification_failed';
  readonly withSessions?: boolean;
}

function makeHarness(overrides: HarnessOptions = {}) {
  resetBus();
  const characters = [
    character('char_lead', '主控'),
    ...(overrides.omitImplementer ? [] : [character('char_worker', '工人')]),
  ];
  const units = [
    unit('unit_lead', 'char_lead'),
    ...(overrides.omitImplementer ? [] : [unit('unit_worker', 'char_worker')]),
  ];
  const store = createStore({
    activeInstanceId: overrides.activeInstanceId === undefined ? INSTANCE : overrides.activeInstanceId,
    characters,
    units,
  });
  let missionSequence = 0;
  let taskSequence = 0;
  const missions = createMissionManager({
    store,
    createId: () => `mission_real_${++missionSequence}`,
  });
  const tasks = createTaskManager({
    store,
    createId: () => `task_real_${++taskSequence}`,
  });
  const sessionEvents: SessionEvent[] = [];
  let sessionSequence = 0;
  const sessions = overrides.withSessions ? createSessionManager({
    store,
    createId: (prefix) => `${prefix}_${++sessionSequence}`,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => { sessionEvents.push(event); },
    },
  }) : undefined;
  const ordinarySpawns: string[] = [];
  const prepared: string[] = [];
  const reviewed: string[] = [];
  const deliveryReviews: TaskDeliveryReview[] = [];
  const workspaceSettlements: TaskWorkspaceSettleInput[] = [];
  const activeWorktrees = new Set<string>();
  const persisted: TaskPersistRecord[] = [];
  const settledTasks: TaskPersistRecord[] = [];
  const settledMissions: TaskPersistRecord[] = [];
  let workspaceFailures = overrides.failWorkspaceOnce ? 1 : 0;
  const taskService = createTaskService({
    getState: () => store.getState(),
    taskManager: tasks,
    createTransport: () => ({
      spawn: async function* () {
        ordinarySpawns.push('spawn');
        yield { type: 'done' as const, exitCode: 0, text: null, sessionId: null };
      },
    }),
    persistTask: (record) => persisted.push(record),
    onTaskSettled: (record) => settledTasks.push(record),
    onMissionSettled: (record) => {
      settledMissions.push(record);
      if (!record.missionId) return;
      // completed 落待复核；failed 记检查点并保持 running（mission_1796617843257_126）。
      if (record.status === 'completed') missions.settleMission(record.missionId);
      else missions.noteTaskFailure(record.missionId, record.id, record.output);
    },
    ...(sessions ? { sessions } : {}),
    cwdProvider: () => '/real/project',
    workspaceLifecycle: {
      prepare: async (input) => {
        prepared.push(input.taskId);
        if (workspaceFailures > 0) {
          workspaceFailures -= 1;
          throw new Error('controlled worktree failure');
        }
        const created = lease(input.taskId);
        activeWorktrees.add(input.taskId);
        return {
          ...created,
          reviewDelivery: async () => {
            reviewed.push(input.taskId);
            const review = overrides.deliveryFailure
              ? deliveryReview(input.taskId, overrides.deliveryFailure)
              : await created.reviewDelivery();
            if (review) deliveryReviews.push(review);
            return review;
          },
          settle: async (settleInput) => {
            workspaceSettlements.push(settleInput);
            activeWorktrees.delete(input.taskId);
            return created.settle(settleInput);
          },
        };
      },
    },
  });
  const stopTasks = taskService.start();
  let releaseImplementation: (() => void) | null = null;
  const implementationRuns: EvalOptimizeImplementInput[] = [];
  const evaluations = createEvalOptimizeLoopService({
    implementer: {
      run: async (input) => {
        implementationRuns.push(input);
        if (overrides.failImplementation) throw new Error('controlled implementation failure');
        if (overrides.holdImplementation) {
          await new Promise<void>((resolve) => { releaseImplementation = resolve; });
        }
        return { summary: 'implemented', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
    reviewer: {
      review: async (input) => ({
        reviewerId: input.reviewerId,
        decision: 'pass',
        summary: 'reviewed',
        differences: [],
        usage: { outputEvents: 1 },
      }),
    },
    verifier: {
      run: async (input) => input.commands.map((command) => ({
        command,
        status: 'passed' as const,
        exitCode: 0,
        timedOut: false,
        durationMs: 1,
        stdout: 'ok',
        stderr: '',
      })),
    },
    diffReader: {
      capture: async (input) => ({
        baseCommit: input.baseCommit,
        headCommit: 'b'.repeat(40),
        patch: 'diff',
        truncated: false,
        changes: { files: [], untracked: [] },
      }),
    },
    getActiveDriver: () => overrides.activeDriver === undefined ? DRIVER : overrides.activeDriver,
    ...(overrides.invalidEvaluationId ? { createId: () => 'invalid/evaluation-id' } : {}),
  });
  const plans = createTeamPlanService({
    resolveContext: () => ({
      characters: store.getState().characters,
      units: store.getState().units,
      activeDriver: DRIVER,
    }),
    createPlanId: () => 'team_plan_execution',
  });
  const execution = createTeamPlanExecutionService({
    plans,
    missions,
    tasks,
    taskService,
    evaluations,
    getState: () => store.getState(),
    getActiveDriver: () => overrides.activeDriver === undefined ? DRIVER : overrides.activeDriver,
  });
  return {
    store,
    plans,
    execution,
    evaluations,
    taskService,
    ordinarySpawns,
    prepared,
    reviewed,
    deliveryReviews,
    workspaceSettlements,
    activeWorktrees,
    persisted,
    settledTasks,
    settledMissions,
    sessionEvents,
    implementationRuns,
    input: {
      confirmed: true as const,
      instanceId: INSTANCE,
      driverId: DRIVER,
      idempotencyKey: 'request_once',
      allowedPaths: ['src/app'],
    },
    createPlan: () => plans.create({
      goal: '交付真实团队计划执行链',
      instanceId: INSTANCE,
      leadCharacterId: 'char_lead',
      verificationCommands: ['git diff --check'],
    }),
    releaseImplementation: () => releaseImplementation?.(),
    close: () => stopTasks(),
  };
}

afterEach(() => resetBus());

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test('真实 core 全链只执行一次，子 DAG / CharacterTask / worktree / evaluation 均可读回且不双跑', async () => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    const result = await harness.execution.execute('team_plan_execution', harness.input);
    expect(result.status).toBe('succeeded');
    expect(result.journalPersistence).toBe('memory-only');
    expect(result.parentMissionId).toBe('mission_real_1');
    const parent = harness.store.getState().missions.find((mission) => mission.id === result.parentMissionId)!;
    const receiptMapping = Object.fromEntries(
      parent.decomposition?.children.map((child) => [child.key, child.missionId]) ?? [],
    );
    expect(result.childMissionIds).toEqual(receiptMapping);
    expect(Object.keys(receiptMapping)).toEqual(['implement', 'verify', 'review', 'driver-confirm']);
    expect(parent.decomposition?.children).toHaveLength(4);
    const implementId = result.childMissionIds.implement!;
    expect(harness.store.getState().missions.find((mission) => mission.id === implementId)?.phase).toBe('running');
    for (const key of ['verify', 'review', 'driver-confirm']) {
      const id = result.childMissionIds[key]!;
      expect(harness.store.getState().missions.find((mission) => mission.id === id)?.phase).toBe('pending');
      expect(result.steps.find((step) => step.key === `confirm:${key}`)?.executed).toBe(false);
    }
    const task = harness.store.getState().tasks?.find((item) => item.id === result.taskId)!;
    expect(task).toMatchObject({
      characterId: 'char_worker',
      missionId: implementId,
      instanceId: INSTANCE,
      status: 'running',
      idempotencyKey: `${TEAM_PLAN_EVALUATION_TASK_PREFIX}team_plan_execution:request_once`,
      workspace: {
        delivery: {
          allowedPaths: ['src/app'],
          forbiddenPaths: ['.long-run-agent', 'package-lock.json'],
          verificationCommands: ['git diff --check'],
        },
      },
    });
    expect(harness.activeWorktrees.has(task.id)).toBe(true);
    expect(harness.reviewed).toHaveLength(0);
    expect(harness.workspaceSettlements).toHaveLength(0);
    expect(result.workspace).toEqual({
      cwd: `/real/worktrees/${task.id}`,
      branch: `stratix/${task.id}`,
      baseCommit: 'a'.repeat(40),
    });
    const evaluation = harness.evaluations.getForTask(task.id)!;
    expect(evaluation).toMatchObject({
      taskId: task.id,
      instanceId: INSTANCE,
      workspace: result.workspace,
      status: 'needs_driver',
      currentAttempt: 1,
    });
    expect(result.evaluation).toEqual({ loopId: evaluation.loopId, status: 'needs_driver' });
    expect(harness.implementationRuns).toHaveLength(1);
    expect(harness.implementationRuns[0]).toMatchObject({ taskId: task.id, workspace: result.workspace });
    expect(harness.ordinarySpawns).toHaveLength(0);
    expect(harness.prepared).toEqual([task.id]);

    const repeated = await harness.execution.execute('team_plan_execution', harness.input);
    expect(repeated).toEqual(result);
    expect(harness.store.getState().missions).toHaveLength(5);
    expect(harness.store.getState().tasks).toHaveLength(1);
    expect(harness.evaluations.list()).toHaveLength(1);
    expect(harness.implementationRuns).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('driver approve_merge 后真实 G2 与租约收尾一次，CharacterTask/Mission 与交付证据闭环', async () => {
  const harness = makeHarness({ withSessions: true });
  try {
    harness.createPlan();
    const started = await harness.execution.execute('team_plan_execution', harness.input);
    const taskId = started.taskId!;
    const evaluation = harness.evaluations.getForTask(taskId)!;
    const completed = await harness.evaluations.decide(evaluation.loopId, {
      driverId: DRIVER,
      decision: 'approve_merge',
      summary: '真实验证与复核通过，批准交付',
    });
    expect(completed.status).toBe('completed');
    await Promise.all([
      harness.taskService.settleEvaluationTask(taskId, 'completed', 'duplicate terminal notification'),
      harness.taskService.settleEvaluationTask(taskId, 'completed', 'duplicate terminal notification'),
    ]);
    await flush();

    const task = harness.store.getState().tasks?.find((item) => item.id === taskId)!;
    expect(task.status).toBe('completed');
    expect(task.output).toContain(`commit ${'b'.repeat(40)}`);
    expect(task.output).toContain(`/real/artifacts/${taskId}`);
    expect(harness.reviewed).toEqual([taskId]);
    expect(harness.workspaceSettlements).toHaveLength(1);
    expect(harness.workspaceSettlements[0]?.outcome).toBe('completed');
    expect(harness.workspaceSettlements[0]?.sessionLog).toContain('output_tail');
    expect(harness.workspaceSettlements[0]?.sessionLog).toContain('completed');
    expect(harness.activeWorktrees.size).toBe(0);
    expect(harness.settledTasks).toHaveLength(1);
    expect(harness.settledTasks[0]).toMatchObject({ id: taskId, status: 'completed' });
    expect(harness.deliveryReviews).toEqual([
      expect.objectContaining({
        status: 'passed',
        auditPath: `/real/artifacts/${taskId}/delivery.json`,
        audit: expect.objectContaining({ headCommit: 'b'.repeat(40), changes: ['src/app/result.ts'] }),
      }),
    ]);
    expect(harness.settledMissions).toEqual([
      expect.objectContaining({ id: taskId, missionId: started.childMissionIds.implement, status: 'completed' }),
    ]);
    // @since task_1797009318241_10：任务完成只把编组任务推到待复核，关单是复核后的显式动作。
    expect(harness.store.getState().missions.find((mission) => mission.id === started.childMissionIds.implement)?.phase)
      .toBe('awaiting_review');
    const taskSession = harness.store.getState().sessions?.find((session) =>
      session.kind === 'task_run' && session.refId === taskId);
    const missionSession = harness.store.getState().sessions?.find((session) =>
      session.kind === 'mission_run' && session.refId === started.childMissionIds.implement);
    expect(taskSession?.status).toBe('closed');
    expect(missionSession?.status).toBe('closed');
    expect(harness.sessionEvents.filter((event) => event.sessionId === taskSession?.id).map((event) => event.type))
      .toEqual(['created', 'task_started', 'step', 'step', 'output_tail', 'completed', 'closed']);
    expect(harness.sessionEvents.filter((event) => event.sessionId === missionSession?.id).map((event) => event.type))
      .toEqual(['created', 'closed']);
    expect(harness.persisted.filter((record) => record.id === taskId && record.status === 'completed')).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
    expect(harness.implementationRuns).toHaveLength(1);
  } finally {
    harness.close();
  }
});

test('needs_human 由 persist 订阅驱动失败收尾，保留 evaluation 证据且普通 implementer 仍为零', async () => {
  const harness = makeHarness({ failImplementation: true });
  try {
    harness.createPlan();
    const result = await harness.execution.execute('team_plan_execution', harness.input);
    expect(result.evaluation?.status).toBe('needs_human');
    await flush();
    const task = harness.store.getState().tasks?.find((item) => item.id === result.taskId)!;
    expect(task.status).toBe('failed');
    expect(task.output).toContain('controlled implementation failure');
    expect(harness.evaluations.getForTask(task.id)?.humanAction?.reason).toBe('implementation_failed');
    expect(harness.workspaceSettlements).toEqual([
      { outcome: 'failed', sessionLog: '', allowedPaths: ['src/app'] },
    ]);
    expect(harness.reviewed).toHaveLength(0);
    expect(harness.activeWorktrees.size).toBe(0);
    expect(harness.settledTasks).toEqual([expect.objectContaining({ id: task.id, status: 'failed' })]);
    expect(harness.settledMissions).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('halted 同样经订阅 settle 为 CharacterTask failed，不遗留 active worktree', async () => {
  const harness = makeHarness({ holdImplementation: true });
  try {
    harness.createPlan();
    const starting = harness.execution.execute('team_plan_execution', harness.input);
    await flush();
    const task = harness.store.getState().tasks?.[0]!;
    expect(task.status).toBe('running');
    expect(harness.activeWorktrees.has(task.id)).toBe(true);
    expect(harness.evaluations.haltForTask(task.id)?.status).toBe('halted');
    const result = await starting;
    expect(result.evaluation?.status).toBe('halted');
    await flush();
    expect(harness.store.getState().tasks?.[0]?.status).toBe('failed');
    expect(harness.store.getState().tasks?.[0]?.output).toContain('用户一键 halt');
    expect(harness.workspaceSettlements).toEqual([
      { outcome: 'failed', sessionLog: '', allowedPaths: ['src/app'] },
    ]);
    expect(harness.activeWorktrees.size).toBe(0);
    expect(harness.settledTasks).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.releaseImplementation();
    harness.close();
  }
});

test.each(['write_scope_violation', 'verification_failed'] as const)('evaluation completed 但 G2 %s 时 CharacterTask 必须 failed', async (deliveryFailure) => {
  const harness = makeHarness({ deliveryFailure });
  try {
    harness.createPlan();
    const result = await harness.execution.execute('team_plan_execution', harness.input);
    const evaluation = harness.evaluations.getForTask(result.taskId!)!;
    await harness.evaluations.decide(evaluation.loopId, {
      driverId: DRIVER, decision: 'approve_merge', summary: '批准进入交付门',
    });
    await flush();
    const task = harness.store.getState().tasks?.find((item) => item.id === result.taskId)!;
    expect(task.status).toBe('failed');
    expect(task.output).toContain(deliveryFailure === 'write_scope_violation' ? '写范围越界' : '交付验证失败');
    expect(harness.reviewed).toEqual([task.id]);
    expect(harness.workspaceSettlements).toEqual([
      { outcome: 'failed', sessionLog: '', allowedPaths: ['src/app'] },
    ]);
    expect(harness.settledTasks).toEqual([expect.objectContaining({ id: task.id, status: 'failed' })]);
    expect(harness.activeWorktrees.size).toBe(0);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('evaluation 启动失败走失败 rescue/settle，不留 running 或 active 租约', async () => {
  const harness = makeHarness({ invalidEvaluationId: true });
  try {
    harness.createPlan();
    const result = await harness.execution.execute('team_plan_execution', harness.input);
    expect(result).toMatchObject({ status: 'failed', failedStep: 'start-evaluation' });
    await flush();
    expect(harness.store.getState().tasks?.[0]).toMatchObject({ status: 'failed' });
    expect(harness.store.getState().tasks?.[0]?.output).toContain('evaluation 启动失败');
    expect(harness.workspaceSettlements).toEqual([
      { outcome: 'failed', sessionLog: '', allowedPaths: ['src/app'] },
    ]);
    expect(harness.activeWorktrees.size).toBe(0);
    expect(harness.evaluations.list()).toHaveLength(0);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('并发 execute 共享 single-flight，完成时不重复创建任何实体或 implementer', async () => {
  const harness = makeHarness({ holdImplementation: true });
  try {
    harness.createPlan();
    const first = harness.execution.execute('team_plan_execution', harness.input);
    const second = harness.execution.execute('team_plan_execution', harness.input);
    expect(second).toBe(first);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.implementationRuns).toHaveLength(1);
    harness.releaseImplementation();
    const [left, right] = await Promise.all([first, second]);
    expect(left).toEqual(right);
    expect(harness.store.getState().missions).toHaveLength(5);
    expect(harness.store.getState().tasks).toHaveLength(1);
    expect(harness.evaluations.list()).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.releaseImplementation();
    harness.close();
  }
});

test('阶段失败保留真实上游进度，同幂等键恢复不重复创建父/子 Mission 或 CharacterTask', async () => {
  const harness = makeHarness({ failWorkspaceOnce: true });
  try {
    harness.createPlan();
    const failed = await harness.execution.execute('team_plan_execution', harness.input);
    expect(failed).toMatchObject({
      status: 'failed',
      failedStep: 'prepare-workspace',
      failedKey: 'implement',
      error: 'controlled worktree failure',
    });
    expect(failed.parentMissionId).toBeTruthy();
    expect(failed.taskId).toBeTruthy();
    expect(failed.steps.find((step) => step.key === 'decompose-children')?.executed).toBe(true);
    expect(harness.evaluations.list()).toHaveLength(0);
    expect(harness.ordinarySpawns).toHaveLength(0);
    expect(harness.store.getState().tasks?.[0]?.status).toBe('queued');
    expect(harness.workspaceSettlements).toHaveLength(0);

    const resumed = await harness.execution.execute('team_plan_execution', harness.input);
    expect(resumed.status).toBe('succeeded');
    expect(resumed.parentMissionId).toBe(failed.parentMissionId);
    expect(resumed.childMissionIds).toEqual(failed.childMissionIds);
    expect(resumed.taskId).toBe(failed.taskId);
    expect(harness.store.getState().missions).toHaveLength(5);
    expect(harness.store.getState().tasks).toHaveLength(1);
    expect(harness.evaluations.list()).toHaveLength(1);
    expect(harness.prepared).toEqual([failed.taskId, failed.taskId]);
    expect(harness.store.getState().tasks?.[0]?.status).toBe('running');
    expect(harness.activeWorktrees.has(failed.taskId!)).toBe(true);
    expect(harness.implementationRuns).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test.each([
  { allowedPaths: [] as string[] },
  { allowedPaths: ['.'] },
  { allowedPaths: ['../outside'] },
  { allowedPaths: ['/absolute/path'] },
  { allowedPaths: ['src\\app'] },
])('非法 allowedPaths $allowedPaths 在任何 core 写入前拒绝', async ({ allowedPaths }) => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_execution', {
      ...harness.input,
      allowedPaths,
    }))).rejects.toMatchObject({ code: 'invalid-delivery-contract' });
    expect(harness.store.getState().missions).toHaveLength(0);
    expect(harness.store.getState().tasks).toHaveLength(0);
    expect(harness.prepared).toHaveLength(0);
    expect(harness.evaluations.list()).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('绕过 HTTP 直接调用 service 时，非数组 allowedPaths 也在 core 零写入前拒绝', async () => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_execution', {
      ...harness.input,
      allowedPaths: 'src/app' as unknown as string[],
    }))).rejects.toMatchObject({ code: 'invalid-delivery-contract' });
    expect(harness.store.getState().missions).toHaveLength(0);
    expect(harness.store.getState().tasks).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('同一计划 journal 绑定首次写范围，同键冲突不重复创建任何实体', async () => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    const first = await harness.execution.execute('team_plan_execution', harness.input);
    await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_execution', {
      ...harness.input,
      allowedPaths: ['src/other'],
    }))).rejects.toMatchObject({ code: 'write-scope-conflict' });
    const repeated = await harness.execution.execute('team_plan_execution', harness.input);
    expect(repeated).toEqual(first);
    expect(harness.store.getState().missions).toHaveLength(5);
    expect(harness.store.getState().tasks).toHaveLength(1);
    expect(harness.evaluations.list()).toHaveLength(1);
    expect(harness.prepared).toEqual([first.taskId]);
    expect(harness.implementationRuns).toHaveLength(1);
  } finally {
    harness.close();
  }
});

test.each([
  ['no-active-driver', { activeDriver: null }],
  ['inactive-instance', { activeInstanceId: 'wsp_other' }],
  ['inactive-instance', { activeInstanceId: null }],
] as const)('%s 在写 core 前真实拒绝', async (code, overrides) => {
  const harness = makeHarness(overrides);
  try {
    harness.createPlan();
    let rejection: unknown;
    try {
      await harness.execution.execute('team_plan_execution', harness.input);
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toBeInstanceOf(TeamPlanExecutionError);
    expect((rejection as TeamPlanExecutionError).code).toBe(code);
    expect(harness.store.getState().missions).toHaveLength(0);
    expect(harness.store.getState().tasks).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('计划生成后缺实施角色，执行在写 core 前真实拒绝', async () => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    harness.store.setState((state) => ({
      ...state,
      characters: state.characters.filter((item) => item.id !== 'char_worker'),
      units: state.units.filter((item) => item.id !== 'unit_worker'),
    }));
    await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_execution', harness.input)))
      .rejects.toMatchObject({ code: 'missing-character' });
    expect(harness.store.getState().missions).toHaveLength(0);
    expect(harness.store.getState().tasks).toHaveLength(0);
  } finally {
    harness.close();
  }
});

test('计划副本不匹配与确认 driver 不符均拒绝，未知计划 404 语义由 API 映射', async () => {
  const harness = makeHarness();
  try {
    harness.createPlan();
    for (const [input, code] of [
      [{ ...harness.input, instanceId: 'wsp_other' }, 'plan-instance-mismatch'],
      [{ ...harness.input, driverId: 'external:other' }, 'driver-mismatch'],
    ] as const) {
      await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_execution', input)))
        .rejects.toMatchObject({ code });
    }
    await expect(Promise.resolve().then(() => harness.execution.execute('team_plan_missing', harness.input)))
      .rejects.toMatchObject({ code: 'not-found' });
    expect(harness.store.getState().missions).toHaveLength(0);
  } finally {
    harness.close();
  }
});
