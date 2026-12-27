import {
  isMissionUnlocked,
  normalizeTaskDeliveryContract,
  type MissionPriority,
} from '@stratix-rts/task-engine';

import type { MissionManager } from '../../core/mission';
import { scopeOf } from '../../core/project/entity-scope';
import type { TaskManager } from '../../core/task';
import type { WorldState } from '../../core/types';

import type {
  EvalOptimizeLoopService,
  EvalOptimizeLoopState,
  EvalOptimizeWorkspace,
} from './eval-optimize-loop';
import { TEAM_PLAN_EVALUATION_TASK_PREFIX, type TaskService } from './task-service';
import type { TeamPlan, TeamPlanService } from './team-plan';

export const MAX_TEAM_PLAN_EXECUTION_JOURNALS = 64;
const MAX_EXECUTION_ERROR_LENGTH = 2_000;
const TEAM_PLAN_EVALUATION_FORBIDDEN_PATHS = ['.long-run-agent', 'package-lock.json'] as const;

export interface TeamPlanExecuteInput {
  readonly confirmed: true;
  readonly instanceId: string;
  readonly driverId: string;
  readonly idempotencyKey: string;
  readonly allowedPaths: readonly string[];
}

export type TeamPlanExecutionErrorCode =
  | 'not-found'
  | 'bad-confirmation'
  | 'plan-not-draft'
  | 'plan-instance-mismatch'
  | 'inactive-instance'
  | 'no-active-driver'
  | 'driver-mismatch'
  | 'missing-character'
  | 'execution-unavailable'
  | 'execution-in-progress'
  | 'idempotency-key-conflict'
  | 'write-scope-conflict'
  | 'invalid-delivery-contract'
  | 'journal-capacity-exceeded';

export class TeamPlanExecutionError extends Error {
  constructor(readonly code: TeamPlanExecutionErrorCode, message: string) {
    super(message);
    this.name = 'TeamPlanExecutionError';
  }
}

export interface TeamPlanExecutionStepResult {
  readonly key: string;
  readonly executed: boolean;
  readonly entityIds: readonly string[];
}

export interface TeamPlanExecutionResult {
  readonly planId: string;
  readonly instanceId: string;
  readonly idempotencyKey: string;
  readonly status: 'succeeded' | 'failed';
  readonly steps: readonly TeamPlanExecutionStepResult[];
  readonly parentMissionId: string | null;
  readonly childMissionIds: Readonly<Record<string, string>>;
  readonly taskId: string | null;
  readonly workspace: EvalOptimizeWorkspace | null;
  readonly evaluation: { readonly loopId: string; readonly status: string } | null;
  readonly resumeFrom: string | null;
  readonly failedStep: string | null;
  readonly failedKey: string | null;
  readonly error: string | null;
  readonly journalPersistence: 'memory-only';
}

interface ExecutionJournalStep {
  readonly key: string;
  executed: boolean;
  entityIds: string[];
}

interface ExecutionJournal {
  readonly planId: string;
  readonly idempotencyKey: string;
  readonly allowedPaths: readonly string[];
  readonly steps: ExecutionJournalStep[];
  readonly ids: Record<string, string>;
  taskId: string | null;
  workspace: EvalOptimizeWorkspace | null;
  evaluation: { loopId: string; status: string } | null;
  failedStep: string | null;
  failedKey: string | null;
  error: string | null;
  succeeded: boolean;
}

export interface TeamPlanExecutionServiceOptions {
  readonly plans: Pick<TeamPlanService, 'get'>;
  readonly missions: Pick<MissionManager, 'createMission' | 'decomposeMission' | 'decideMission'>;
  readonly tasks: Pick<TaskManager, 'assignTask'>;
  readonly taskService: Pick<
    TaskService,
    'prepareEvaluationWorkspace' | 'startEvaluationTask' | 'settleEvaluationTask'
  > | null;
  readonly evaluations: Pick<EvalOptimizeLoopService, 'start' | 'getForTask' | 'subscribe'>;
  readonly getState: () => Pick<WorldState, 'activeInstanceId' | 'characters' | 'units' | 'missions' | 'tasks'>;
  readonly getActiveDriver: (instanceId: string) => string | null;
}

export interface TeamPlanExecutionService {
  execute(planId: string, input: TeamPlanExecuteInput): Promise<TeamPlanExecutionResult>;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length <= MAX_EXECUTION_ERROR_LENGTH
    ? message
    : `${message.slice(0, MAX_EXECUTION_ERROR_LENGTH)}…`;
}

function evaluationBody(plan: TeamPlan): Record<string, unknown> {
  const step = plan.creationSteps.find((item) => item.key === 'start-evaluation');
  const body = step?.payload.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('团队计划缺 evaluation.start 请求体');
  }
  return body as Record<string, unknown>;
}

function evaluationTaskOutput(state: EvalOptimizeLoopState): string {
  const attempt = state.attempts[state.attempts.length - 1];
  const lines = [
    `TeamPlan evaluation ${state.loopId}: ${state.status}`,
    attempt?.implementation ? `实施摘要：${attempt.implementation.summary}` : null,
    attempt?.review ? `复核摘要：${attempt.review.summary}` : null,
    state.humanAction ? `人工处理：${state.humanAction.summary}` : null,
    state.status === 'halted' ? state.audit[state.audit.length - 1]?.summary ?? 'evaluation 已停止' : null,
  ];
  return lines.filter((line): line is string => Boolean(line)).join('\n');
}

export function createTeamPlanExecutionService(
  options: TeamPlanExecutionServiceOptions,
): TeamPlanExecutionService {
  const journals = new Map<string, ExecutionJournal>();
  const flights = new Map<string, {
    readonly idempotencyKey: string;
    readonly allowedPaths: readonly string[];
    readonly promise: Promise<TeamPlanExecutionResult>;
  }>();

  options.evaluations.subscribe((state) => {
    const journal = [...journals.values()].find((item) => item.taskId === state.taskId);
    if (!journal) return;
    journal.evaluation = { loopId: state.loopId, status: state.status };
    if (state.status !== 'completed' && state.status !== 'needs_human' && state.status !== 'halted') return;
    const taskId = journal.taskId;
    if (!taskId || !options.taskService) return;
    void options.taskService.settleEvaluationTask(
      taskId,
      state.status === 'completed' ? 'completed' : 'failed',
      evaluationTaskOutput(state),
    ).catch(() => undefined);
  });

  const resultOf = (journal: ExecutionJournal): TeamPlanExecutionResult => {
    const childMissionIds: Record<string, string> = {};
    for (const [key, id] of Object.entries(journal.ids)) {
      if (key.startsWith('child:')) childMissionIds[key.slice('child:'.length)] = id;
    }
    const blockedConfirm = journal.steps.find((step) =>
      !step.executed && step.key.startsWith('confirm:') && step.entityIds.length > 0,
    );
    return clone({
      planId: journal.planId,
      instanceId: options.plans.get(journal.planId)?.instanceId ?? '',
      idempotencyKey: journal.idempotencyKey,
      status: journal.succeeded ? 'succeeded' : 'failed',
      steps: journal.steps,
      parentMissionId: journal.ids['parent-mission'] ?? null,
      childMissionIds,
      taskId: journal.taskId,
      workspace: journal.workspace,
      evaluation: journal.evaluation,
      resumeFrom: journal.failedStep ?? blockedConfirm?.key ?? null,
      failedStep: journal.failedStep,
      failedKey: journal.failedKey,
      error: journal.error,
      journalPersistence: 'memory-only',
    });
  };

  const preflight = (planId: string, input: TeamPlanExecuteInput): TeamPlan => {
    const plan = options.plans.get(planId);
    if (!plan) throw new TeamPlanExecutionError('not-found', `团队计划 ${planId} 不存在`);
    if (input.confirmed !== true) {
      throw new TeamPlanExecutionError('bad-confirmation', '执行团队计划必须显式 confirmed=true');
    }
    if (plan.status !== 'draft') {
      throw new TeamPlanExecutionError('plan-not-draft', `团队计划 ${planId} 不是草稿，拒绝重复执行`);
    }
    if (input.instanceId !== plan.instanceId) {
      throw new TeamPlanExecutionError('plan-instance-mismatch',
        `计划 ${planId} 属于副本 ${plan.instanceId}，不能按 ${input.instanceId} 执行`);
    }
    if (options.getState().activeInstanceId !== plan.instanceId) {
      throw new TeamPlanExecutionError('inactive-instance',
        `计划副本 ${plan.instanceId} 不是当前活跃副本，拒绝跨副本执行`);
    }
    const activeDriver = options.getActiveDriver(plan.instanceId)?.trim() ?? '';
    if (!activeDriver) throw new TeamPlanExecutionError('no-active-driver', '当前副本没有活跃 driver');
    if (activeDriver !== plan.activeDriver || input.driverId !== plan.activeDriver) {
      throw new TeamPlanExecutionError('driver-mismatch',
        `当前活跃 driver 与确认者必须都是计划确认的 ${plan.activeDriver}`);
    }
    const state = options.getState();
    for (const member of [plan.lead, plan.implementer, plan.reviewer]) {
      const character = state.characters.find((item) => item.id === member.characterId);
      const unit = state.units.find((item) => item.id === member.unitId);
      if (!character || !unit || scopeOf(character.instanceId) !== scopeOf(plan.instanceId)
        || unit.characterId !== character.id) {
        throw new TeamPlanExecutionError('missing-character',
          `计划角色 ${member.characterId} 或单位 ${member.unitId} 已不在当前副本名册`);
      }
    }
    if (!options.taskService) {
      throw new TeamPlanExecutionError('execution-unavailable', '任务执行环未接入，无法创建真实隔离 worktree');
    }
    return plan;
  };

  const fail = (journal: ExecutionJournal, step: string, key: string | null, error: unknown): TeamPlanExecutionResult => {
    journal.failedStep = step;
    journal.failedKey = key;
    journal.error = describe(error);
    journal.succeeded = false;
    return resultOf(journal);
  };

  const run = async (plan: TeamPlan, journal: ExecutionJournal): Promise<TeamPlanExecutionResult> => {
    journal.failedStep = null;
    journal.failedKey = null;
    journal.error = null;
    const step = (key: string): ExecutionJournalStep => journal.steps.find((item) => item.key === key)!;
    let currentStep = journal.steps.find((item) => !item.executed)?.key ?? 'start-evaluation';
    let currentKey: string | null = null;
    try {
      currentStep = 'create-parent';
      if (!step('create-parent').executed) {
        const payload = plan.creationSteps.find((item) => item.key === 'create-parent')!.payload;
        const created = options.missions.createMission({
          title: String(payload.title),
          unitIds: [],
          brief: plan.parentMission.brief,
          priority: payload.priority as MissionPriority,
        });
        if (!created) throw new Error('core 拒绝创建父 Mission');
        journal.ids['parent-mission'] = created.id;
        step('create-parent').executed = true;
        step('create-parent').entityIds = [created.id];
      }
      const parentId = journal.ids['parent-mission'];
      const parent = options.getState().missions.find((mission) => mission.id === parentId);
      if (!parent) throw new Error(`父 Mission ${parentId} 无法从 core 读回`);

      currentStep = 'decompose-children';
      if (!step('decompose-children').executed) {
        const decomposed = options.missions.decomposeMission(parent.id, plan.subtasks.map((subtask) => ({
          key: subtask.key,
          title: subtask.title,
          unitIds: subtask.unitIds,
          brief: subtask.brief,
          dependsOnKeys: subtask.dependsOnKeys,
          instanceId: subtask.instanceId,
        })));
        if (!decomposed) throw new Error('core 拒绝拆解父 Mission');
        const readback = options.getState().missions.find((mission) => mission.id === parent.id);
        for (const child of readback?.decomposition?.children ?? []) {
          journal.ids[`child:${child.key}`] = child.missionId;
        }
        if (plan.subtasks.some((subtask) => !journal.ids[`child:${subtask.key}`])) {
          throw new Error('父 Mission decomposition 回执缺少 child key → mission id 映射');
        }
        step('decompose-children').executed = true;
        step('decompose-children').entityIds = plan.subtasks.map((subtask) => journal.ids[`child:${subtask.key}`]!);
      }

      for (const subtask of plan.subtasks) {
        const key = `confirm:${subtask.key}`;
        currentStep = key;
        currentKey = subtask.key;
        const confirmation = step(key);
        if (confirmation.executed) continue;
        const missionId = journal.ids[`child:${subtask.key}`];
        const mission = options.getState().missions.find((item) => item.id === missionId);
        if (!mission) throw new Error(`子 Mission ${missionId} 无法从 core 读回`);
        confirmation.entityIds = [mission.id];
        if (mission.phase !== 'pending' || !isMissionUnlocked(mission, options.getState().missions)) continue;
        const confirmed = options.missions.decideMission(mission.id, 'accept');
        if (!confirmed) throw new Error(`core 拒绝确认子 Mission ${subtask.key}`);
        confirmation.executed = true;
      }

      currentStep = 'create-implementation-task';
      currentKey = 'implement';
      const evaluation = evaluationBody(plan);
      const prompt = String(evaluation.prompt ?? '');
      if (!prompt) throw new Error('团队计划 evaluation prompt 为空');
      if (!step('create-implementation-task').executed) {
        const assigned = options.tasks.assignTask({
          characterId: plan.implementer.characterId,
          targetCharacterId: plan.implementer.characterId,
          prompt,
          missionId: journal.ids['child:implement'],
          maxOutputEvents: plan.guardrails.maxOutputEvents,
          idempotencyKey: `${TEAM_PLAN_EVALUATION_TASK_PREFIX}${plan.planId}:${journal.idempotencyKey}`,
          driver: plan.activeDriver,
          workspace: {
            branch: `stratix/team-plan-${plan.planId}`,
            retain: true,
            delivery: {
              allowedPaths: [...journal.allowedPaths],
              forbiddenPaths: [...TEAM_PLAN_EVALUATION_FORBIDDEN_PATHS],
              verificationCommands: plan.guardrails.verificationCommands,
            },
          },
        });
        const task = assigned && options.getState().tasks?.find((item) => item.id === assigned.id);
        if (!task || scopeOf(task.instanceId) !== scopeOf(plan.instanceId)
          || task.missionId !== journal.ids['child:implement'] || !task.workspace) {
          throw new Error('实施 CharacterTask 未由 core 创建或档案字段不一致');
        }
        journal.taskId = task.id;
        step('create-implementation-task').executed = true;
        step('create-implementation-task').entityIds = [task.id];
      }
      const taskId = journal.taskId;
      const task = taskId ? options.getState().tasks?.find((item) => item.id === taskId) : null;
      if (!task || scopeOf(task.instanceId) !== scopeOf(plan.instanceId)) {
        throw new Error(`实施 CharacterTask ${taskId ?? '(missing)'} 无法从 core 读回`);
      }

      currentStep = 'prepare-workspace';
      if (!step('prepare-workspace').executed) {
        const lease = await options.taskService!.prepareEvaluationWorkspace(task.id);
        journal.workspace = { cwd: lease.cwd, branch: lease.branch, baseCommit: lease.baseCommit };
        step('prepare-workspace').executed = true;
      }
      const workspace = journal.workspace;
      if (!workspace) throw new Error('真实 worktree 租约缺少 cwd / branch / baseCommit');

      currentStep = 'start-evaluation';
      currentKey = null;
      if (!step('start-evaluation').executed) {
        try {
          await options.taskService!.startEvaluationTask(task.id);
          const existing = options.evaluations.getForTask(task.id);
          const started = existing ?? await options.evaluations.start({
            taskId: task.id,
            instanceId: plan.instanceId,
            prompt,
            implementerId: String(evaluation.implementerId),
            reviewerId: String(evaluation.reviewerId),
            workspace,
            verificationCommands: plan.guardrails.verificationCommands,
            maxAttempts: plan.guardrails.maxAttempts,
            timeoutMs: plan.guardrails.timeoutMs,
            maxOutputEvents: plan.guardrails.maxOutputEvents,
          });
          journal.evaluation = { loopId: started.loopId, status: started.status };
          step('start-evaluation').executed = true;
          step('start-evaluation').entityIds = [started.loopId];
        } catch (error) {
          await options.taskService!.settleEvaluationTask(
            task.id,
            'failed',
            `evaluation 启动失败：${describe(error)}`,
          ).catch(() => undefined);
          throw error;
        }
      }
      journal.succeeded = true;
      return resultOf(journal);
    } catch (error) {
      return fail(journal, currentStep, currentKey, error);
    }
  };

  return {
    execute(planId, input): Promise<TeamPlanExecutionResult> {
      const plan = preflight(planId, input);
      let allowedPaths: readonly string[];
      try {
        if (!Array.isArray(input.allowedPaths) || input.allowedPaths.some((path) => typeof path !== 'string')) {
          throw new Error('allowedPaths 必须是字符串数组');
        }
        allowedPaths = normalizeTaskDeliveryContract({
          allowedPaths: [...input.allowedPaths],
          forbiddenPaths: [...TEAM_PLAN_EVALUATION_FORBIDDEN_PATHS],
          verificationCommands: plan.guardrails.verificationCommands,
        }).allowedPaths;
      } catch (error) {
        throw new TeamPlanExecutionError('invalid-delivery-contract', describe(error));
      }
      const sameScope = (left: readonly string[]): boolean =>
        JSON.stringify(left) === JSON.stringify(allowedPaths);
      const flight = flights.get(planId);
      if (flight) {
        if (flight.idempotencyKey !== input.idempotencyKey) {
          throw new TeamPlanExecutionError('execution-in-progress', `团队计划 ${planId} 正在执行`);
        }
        if (!sameScope(flight.allowedPaths)) {
          throw new TeamPlanExecutionError('write-scope-conflict', '同一幂等键的 allowedPaths 必须一致');
        }
        return flight.promise;
      }
      let journal = journals.get(planId);
      if (journal && journal.idempotencyKey !== input.idempotencyKey) {
        throw new TeamPlanExecutionError('idempotency-key-conflict',
          `团队计划 ${planId} 已使用另一个幂等键，拒绝重复创建实体`);
      }
      if (journal && !sameScope(journal.allowedPaths)) {
        throw new TeamPlanExecutionError('write-scope-conflict', '同一幂等键的 allowedPaths 必须一致');
      }
      if (!journal) {
        if (journals.size >= MAX_TEAM_PLAN_EXECUTION_JOURNALS) {
          throw new TeamPlanExecutionError('journal-capacity-exceeded', '进程内执行 journal 已达上限');
        }
        const keys = [
          ...plan.creationSteps.filter((item) => item.key !== 'start-evaluation').map((item) => item.key),
          'create-implementation-task',
          'prepare-workspace',
          'start-evaluation',
        ];
        journal = {
          planId,
          idempotencyKey: input.idempotencyKey,
          allowedPaths,
          steps: keys.map((key) => ({ key, executed: false, entityIds: [] })),
          ids: {},
          taskId: null,
          workspace: null,
          evaluation: null,
          failedStep: null,
          failedKey: null,
          error: null,
          succeeded: false,
        };
        journals.set(planId, journal);
      }
      if (journal.succeeded) return Promise.resolve(resultOf(journal));
      const promise = run(plan, journal).finally(() => flights.delete(planId));
      flights.set(planId, { idempotencyKey: input.idempotencyKey, allowedPaths, promise });
      return promise;
    },
  };
}
