import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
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
import type { TaskWorkspaceLease } from '../services/task-workspace-lifecycle';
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

function lease(taskId: string): TaskWorkspaceLease {
  return {
    cwd: `/real/worktrees/${taskId}`,
    branch: `stratix/${taskId}`,
    baseCommit: 'a'.repeat(40),
    executionEnvironment: {},
    reviewDelivery: async () => null,
    settle: async () => ({
      directory: `/real/worktrees/${taskId}`,
      branch: `stratix/${taskId}`,
      headCommit: 'b'.repeat(40),
      retained: true,
      artifactDirectory: null,
    }),
  };
}

interface HarnessOptions {
  readonly activeDriver?: string | null;
  readonly activeInstanceId?: string | null;
  readonly omitImplementer?: boolean;
  readonly failWorkspaceOnce?: boolean;
  readonly holdImplementation?: boolean;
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
  const ordinarySpawns: string[] = [];
  const prepared: string[] = [];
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
    cwdProvider: () => '/real/project',
    workspaceLifecycle: {
      prepare: async (input) => {
        prepared.push(input.taskId);
        if (workspaceFailures > 0) {
          workspaceFailures -= 1;
          throw new Error('controlled worktree failure');
        }
        return lease(input.taskId);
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
    ordinarySpawns,
    prepared,
    implementationRuns,
    input: { confirmed: true as const, instanceId: INSTANCE, driverId: DRIVER, idempotencyKey: 'request_once' },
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
      status: 'queued',
      idempotencyKey: `${TEAM_PLAN_EVALUATION_TASK_PREFIX}team_plan_execution:request_once`,
    });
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

    const resumed = await harness.execution.execute('team_plan_execution', harness.input);
    expect(resumed.status).toBe('succeeded');
    expect(resumed.parentMissionId).toBe(failed.parentMissionId);
    expect(resumed.childMissionIds).toEqual(failed.childMissionIds);
    expect(resumed.taskId).toBe(failed.taskId);
    expect(harness.store.getState().missions).toHaveLength(5);
    expect(harness.store.getState().tasks).toHaveLength(1);
    expect(harness.evaluations.list()).toHaveLength(1);
    expect(harness.prepared).toEqual([failed.taskId, failed.taskId]);
    expect(harness.implementationRuns).toHaveLength(1);
    expect(harness.ordinarySpawns).toHaveLength(0);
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
