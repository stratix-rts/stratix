/**
 * Atlas 跨项目联调三段式编排（task_176）。
 *
 * 产出段与消费段只通过 task_175 的只读契约信封交接；编排器不会读取或转发来源任务的
 * 输出、会话、persona 或项目快照。两段各自的真实命令验证通过后，才推进到下一段。
 * 集成段复用 IntegrationPipeline，在独立 worktree 合并并测试；失败报告完整留在编排
 * 状态中，同时只把失败命令、原始输出与报告路径送回显式配置的返修项目。
 */

import type {
  AtlasContractInjectionResult,
  AtlasProjectContractSnapshot,
} from '../../core/project/atlas-collaboration';
import {
  evaluateAtlasTaskDependency,
  renderAtlasTaskDependencyPrompt,
} from '../../core/project/atlas-task-dependency';
import { DEFAULT_TASK_DRIVER, type TaskManager } from '../../core/task';
import type {
  CharacterTask,
  ProjectInstanceId,
  TaskStatus,
} from '../../core/types';

import type { AtlasCollaborationService } from './atlas-collaboration-service';
import type {
  IntegrationConflictStrategy,
  IntegrationPipeline,
  IntegrationPipelineReport,
} from './integration-pipeline';
import type { InstanceRegistry } from './persistence/instance-loader';

export type AtlasJointDebugStageKind = 'produce' | 'consume' | 'integrate';
export type AtlasJointDebugStageStatus = TaskStatus | 'blocked';
export type AtlasJointDebugStatus = 'running' | 'completed' | 'failed';

export interface AtlasJointDebugVerificationRecord {
  readonly command: string;
  readonly status: 'passed' | 'failed';
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface AtlasJointDebugVerifierInput {
  readonly cwd: string;
  readonly commands: readonly string[];
}

export interface AtlasJointDebugVerifier {
  run(input: AtlasJointDebugVerifierInput): Promise<readonly AtlasJointDebugVerificationRecord[]>;
}

export interface AtlasJointDebugProjectStageInput {
  readonly instanceId: ProjectInstanceId;
  readonly characterId: string;
  /** 本项目自己的工作指令；绝不会被拼进另一个项目的任务。 */
  readonly prompt: string;
  /** 任务完成后由编排器真实执行；任何非零退出都阻断后续阶段。 */
  readonly verificationCommands: readonly string[];
  /** 缺省为该实例注册路径。 */
  readonly verificationCwd?: string;
}

export interface AtlasJointDebugProducerInput extends AtlasJointDebugProjectStageInput {
  /** 相对来源项目 `.stratix/contracts/` 的路径。 */
  readonly contractPath: string;
  /** 唯一随契约进入消费段的来源变更摘要，不是来源任务输出。 */
  readonly changeSummary: string;
}

export interface AtlasJointDebugIntegrationBranch {
  readonly name: string;
  readonly repairInstanceId: ProjectInstanceId;
}

export interface AtlasJointDebugIntegrationTest {
  readonly command: string;
  readonly repairInstanceId: ProjectInstanceId;
}

export interface AtlasJointDebugIntegrationInput {
  readonly sourceCwd: string;
  readonly dataDir: string;
  readonly baseRef?: string;
  readonly integrationBranch?: string;
  readonly branches: readonly AtlasJointDebugIntegrationBranch[];
  readonly testCommands: readonly AtlasJointDebugIntegrationTest[];
  readonly conflictResolutions?: Readonly<Record<string, IntegrationConflictStrategy>>;
  /** 管线在进入某条分支/测试前失败时的明确返修归属。 */
  readonly fallbackRepairInstanceId: ProjectInstanceId;
}

export interface AtlasJointDebugStartInput {
  readonly title?: string;
  readonly driver?: string;
  readonly producer: AtlasJointDebugProducerInput;
  readonly consumer: AtlasJointDebugProjectStageInput;
  readonly integration: AtlasJointDebugIntegrationInput;
}

export interface AtlasJointDebugRepair {
  readonly instanceId: ProjectInstanceId;
  readonly projectName: string;
  readonly characterId: string;
  readonly taskId: string | null;
  readonly summary: string;
  readonly reportJsonPath: string;
  readonly reportMarkdownPath: string;
  readonly worktree: string;
}

export interface AtlasJointDebugStage {
  readonly stageId: string;
  readonly index: 0 | 1 | 2;
  readonly kind: AtlasJointDebugStageKind;
  readonly label: string;
  readonly instanceId: ProjectInstanceId | null;
  readonly projectName: string;
  readonly characterId: string | null;
  readonly taskId: string | null;
  readonly status: AtlasJointDebugStageStatus;
  readonly summary: string;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly verification: readonly AtlasJointDebugVerificationRecord[];
  readonly contract: AtlasProjectContractSnapshot | null;
  readonly integrationReport: IntegrationPipelineReport | null;
  readonly repair: AtlasJointDebugRepair | null;
}

export interface AtlasJointDebugTransition {
  readonly at: number;
  readonly stage: AtlasJointDebugStageKind;
  readonly from: AtlasJointDebugStageStatus | null;
  readonly to: AtlasJointDebugStageStatus;
  readonly detail: string;
}

/** 完整可审计状态；integrationReport 保留管线原始 stdout/stderr，不做摘要替代。 */
export interface AtlasJointDebugState {
  readonly version: 1;
  readonly orchestrationId: string;
  readonly title: string;
  /** 老编排记录可缺省；读取时按 ui-copilot 处理。 */
  readonly driver?: string;
  readonly status: AtlasJointDebugStatus;
  readonly currentStageIndex: 0 | 1 | 2;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly producer: AtlasJointDebugProducerInput;
  readonly consumer: AtlasJointDebugProjectStageInput;
  readonly integration: AtlasJointDebugIntegrationInput;
  readonly stages: readonly [AtlasJointDebugStage, AtlasJointDebugStage, AtlasJointDebugStage];
  readonly transitions: readonly AtlasJointDebugTransition[];
}

export interface AtlasJointDebugMapStage {
  readonly stageId: string;
  readonly kind: AtlasJointDebugStageKind;
  readonly label: string;
  readonly instanceId: ProjectInstanceId | null;
  readonly projectName: string;
  readonly status: AtlasJointDebugStageStatus;
  readonly taskId: string | null;
  readonly repairInstanceId: ProjectInstanceId | null;
  readonly summary: string;
}

/** 全局地图只读这一份分段摘要，不拿到任何项目任务 prompt 或完整集成输出。 */
export interface AtlasJointDebugMapEntry {
  readonly orchestrationId: string;
  readonly title: string;
  readonly status: AtlasJointDebugStatus;
  readonly currentStageIndex: 0 | 1 | 2;
  readonly currentStage: AtlasJointDebugStageKind;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly stages: readonly AtlasJointDebugMapStage[];
}

export interface AtlasJointDebugStore {
  save(state: AtlasJointDebugState): void;
  get(orchestrationId: string): AtlasJointDebugState | null;
  list(): readonly AtlasJointDebugState[];
}

export function createMemoryAtlasJointDebugStore(
  initial: readonly AtlasJointDebugState[] = [],
): AtlasJointDebugStore {
  const states = new Map(initial.map((state) => [state.orchestrationId, clone(state)]));
  return {
    save(state): void {
      states.set(state.orchestrationId, clone(state));
    },
    get(orchestrationId): AtlasJointDebugState | null {
      const state = states.get(orchestrationId);
      return state ? clone(state) : null;
    },
    list(): readonly AtlasJointDebugState[] {
      return [...states.values()]
        .sort((a, b) => b.createdAt - a.createdAt || a.orchestrationId.localeCompare(b.orchestrationId))
        .map(clone);
    },
  };
}

export interface AtlasJointDebugServiceOptions {
  readonly registry: InstanceRegistry;
  readonly tasks: Pick<TaskManager, 'assignTask'>;
  /** 按任务 id 的窄读口；生产从当前 WorldState 或 SQLite 读取，不装载来源项目上下文。 */
  readonly getTask: (taskId: string) => CharacterTask | null;
  readonly listCharacters: (instanceId: string) => readonly { readonly id: string }[];
  readonly collaboration: AtlasCollaborationService;
  readonly verifier: AtlasJointDebugVerifier;
  readonly integrationPipeline: IntegrationPipeline;
  readonly store?: AtlasJointDebugStore;
  readonly now?: () => number;
}

export interface AtlasJointDebugService {
  start(input: AtlasJointDebugStartInput): Promise<AtlasJointDebugState>;
  /** 读取当前段终态并最多推进一段；调用方轮询即可驱动整条串行链。 */
  advance(orchestrationId: string): Promise<AtlasJointDebugState | null>;
  advanceAll(): Promise<readonly AtlasJointDebugState[]>;
  get(orchestrationId: string): AtlasJointDebugState | null;
  list(): readonly AtlasJointDebugMapEntry[];
}

const MAX_REPAIR_EVIDENCE_LENGTH = 12_000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  return trimmed;
}

function commands(value: readonly string[], label: string): string[] {
  if (value.length === 0 || value.some((command) => !command.trim())) {
    throw new Error(`${label}至少要有一条非空命令`);
  }
  return value.map((command) => command.trim());
}

function verificationFailure(
  records: readonly AtlasJointDebugVerificationRecord[],
): AtlasJointDebugVerificationRecord | null {
  return records.find((record) => record.status !== 'passed' || record.exitCode !== 0) ?? null;
}

function stageLabel(kind: AtlasJointDebugStageKind): string {
  switch (kind) {
    case 'produce': return '产出段';
    case 'consume': return '消费段';
    case 'integrate': return '集成段';
  }
}

function taskSummary(task: CharacterTask): string {
  switch (task.status) {
    case 'queued': return '任务已排队';
    case 'running': return '任务执行中';
    case 'awaiting_approval': return '等待计划批准';
    case 'completed': return '任务已完成，等待编排验证';
    case 'failed': return task.output || '任务失败';
    case 'cancelled': return task.output || '任务已取消';
  }
}

function mapEntry(state: AtlasJointDebugState): AtlasJointDebugMapEntry {
  return {
    orchestrationId: state.orchestrationId,
    title: state.title,
    status: state.status,
    currentStageIndex: state.currentStageIndex,
    currentStage: state.stages[state.currentStageIndex].kind,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    stages: state.stages.map((stage) => ({
      stageId: stage.stageId,
      kind: stage.kind,
      label: stage.label,
      instanceId: stage.instanceId,
      projectName: stage.projectName,
      status: stage.status,
      taskId: stage.taskId,
      repairInstanceId: stage.repair?.instanceId ?? null,
      summary: stage.summary,
    })),
  };
}

function failedIntegrationReport(
  orchestrationId: string,
  input: AtlasJointDebugIntegrationInput,
  startedAt: string,
  error: unknown,
): IntegrationPipelineReport {
  const integrationBranch = input.integrationBranch ?? `stratix/integration/${orchestrationId}`;
  return {
    version: 1,
    integrationId: orchestrationId,
    status: 'failed',
    startedAt,
    endedAt: new Date().toISOString(),
    sourceRoot: null,
    sourceBefore: null,
    sourceAfter: null,
    sourceUnchanged: null,
    baseRef: input.baseRef ?? 'HEAD',
    baseCommit: null,
    integrationBranch,
    headCommit: null,
    worktree: `${input.dataDir}/integration-worktrees/${orchestrationId}/worktree`,
    merges: input.branches.map((branch) => ({
      branch: branch.name,
      status: 'skipped',
      resolution: '管线入口异常，未执行',
    })),
    tests: [],
    errors: [describe(error)],
    remainingRisks: ['管线抛出异常；完整错误已保存在编排状态中，不得宣告集成通过'],
    reportJsonPath: `${input.dataDir}/integration-reports/${orchestrationId}/report.json`,
    reportMarkdownPath: `${input.dataDir}/integration-reports/${orchestrationId}/report.md`,
  };
}

function repairInstanceId(
  state: AtlasJointDebugState,
  report: IntegrationPipelineReport,
): ProjectInstanceId {
  if (report.status === 'test_failed') {
    const failedIndex = report.tests.findIndex((test) => test.status === 'failed');
    const configured = state.integration.testCommands[failedIndex];
    if (configured) return configured.repairInstanceId;
  }
  const failedMerge = report.merges.find((merge) => merge.status === 'conflict' || merge.status === 'failed');
  if (failedMerge) {
    const configured = state.integration.branches.find((branch) => branch.name === failedMerge.branch);
    if (configured) return configured.repairInstanceId;
  }
  return state.integration.fallbackRepairInstanceId;
}

function repairEvidence(report: IntegrationPipelineReport): string {
  const sections = [
    `integrationStatus: ${report.status}`,
    `worktree: ${report.worktree}`,
    `reportJsonPath: ${report.reportJsonPath}`,
    `reportMarkdownPath: ${report.reportMarkdownPath}`,
    `errors:\n${report.errors.join('\n') || '(none)'}`,
  ];
  for (const merge of report.merges) {
    if (merge.status !== 'conflict' && merge.status !== 'failed') continue;
    sections.push([
      `failedMerge: ${merge.branch} (${merge.status})`,
      merge.conflictFiles?.length ? `conflictFiles: ${merge.conflictFiles.join(', ')}` : '',
      merge.resolution ?? '',
      merge.output ?? '',
      merge.conflictStatus ?? '',
    ].filter(Boolean).join('\n'));
  }
  for (const test of report.tests) {
    if (test.status !== 'failed') continue;
    sections.push([
      `failedTest: ${test.command}`,
      `exitCode: ${test.exitCode}; timedOut: ${test.timedOut}`,
      '--- STDOUT BEGIN ---', test.stdout, '--- STDOUT END ---',
      '--- STDERR BEGIN ---', test.stderr, '--- STDERR END ---',
    ].join('\n'));
  }
  const evidence = sections.join('\n\n');
  return evidence.length <= MAX_REPAIR_EVIDENCE_LENGTH
    ? evidence
    : `${evidence.slice(0, MAX_REPAIR_EVIDENCE_LENGTH)}\n[证据过长已截断；完整现场见上述 report.json]`;
}

export function createAtlasJointDebugService(
  options: AtlasJointDebugServiceOptions,
): AtlasJointDebugService {
  const now = options.now ?? Date.now;
  const store = options.store ?? createMemoryAtlasJointDebugStore();
  const advances = new Map<string, Promise<AtlasJointDebugState | null>>();
  let sequence = 0;

  const persist = (
    state: AtlasJointDebugState,
    transition?: AtlasJointDebugTransition,
  ): AtlasJointDebugState => {
    const saved: AtlasJointDebugState = {
      ...state,
      updatedAt: now(),
      transitions: transition ? [...state.transitions, transition] : state.transitions,
    };
    store.save(saved);
    return saved;
  };

  const replaceStage = (
    state: AtlasJointDebugState,
    index: 0 | 1 | 2,
    patch: Partial<AtlasJointDebugStage>,
    detail?: string,
  ): AtlasJointDebugState => {
    const previous = state.stages[index];
    const next: AtlasJointDebugStage = { ...previous, ...patch };
    const stages = state.stages.map((stage, stageIndex) => stageIndex === index ? next : stage) as unknown as AtlasJointDebugState['stages'];
    const statusChanged = previous.status !== next.status;
    return persist(
      { ...state, stages },
      statusChanged || detail
        ? {
            at: now(),
            stage: next.kind,
            from: previous.status,
            to: next.status,
            detail: detail ?? `status=${next.status}`,
          }
        : undefined,
    );
  };

  const projectName = (instanceId: ProjectInstanceId): string => {
    return options.registry.get(instanceId)?.title || instanceId;
  };

  const validateProject = (
    input: AtlasJointDebugProjectStageInput,
    label: string,
  ): void => {
    const instance = options.registry.get(input.instanceId);
    if (!instance || instance.archived || instance.status === 'archived' || instance.status === 'missing') {
      throw new Error(`${label}项目不存在、已归档或目录缺失：${input.instanceId}`);
    }
    nonEmpty(input.prompt, `${label}工作指令`);
    commands(input.verificationCommands, `${label}验证`);
    if (!options.listCharacters(input.instanceId).some((character) => character.id === input.characterId)) {
      throw new Error(`${label}承接 Agent 不属于该项目：${input.characterId}`);
    }
  };

  const validate = (input: AtlasJointDebugStartInput): void => {
    if (input.producer.instanceId === input.consumer.instanceId) {
      throw new Error('产出项目与消费项目必须是不同实例');
    }
    validateProject(input.producer, '产出段');
    validateProject(input.consumer, '消费段');
    nonEmpty(input.producer.contractPath, '契约路径');
    nonEmpty(input.producer.changeSummary, '变更摘要');
    nonEmpty(input.integration.sourceCwd, '集成源检出');
    nonEmpty(input.integration.dataDir, '集成数据目录');
    if (input.integration.branches.length === 0) throw new Error('集成段至少需要一个任务分支');
    if (new Set(input.integration.branches.map((branch) => branch.name)).size !== input.integration.branches.length) {
      throw new Error('集成分支不能重复');
    }
    for (const branch of input.integration.branches) nonEmpty(branch.name, '集成分支');
    commands(input.integration.testCommands.map((test) => test.command), '集成测试');
    const participants = new Set([input.producer.instanceId, input.consumer.instanceId]);
    const repairTargets = [
      input.integration.fallbackRepairInstanceId,
      ...input.integration.branches.map((branch) => branch.repairInstanceId),
      ...input.integration.testCommands.map((test) => test.repairInstanceId),
    ];
    if (repairTargets.some((instanceId) => !participants.has(instanceId))) {
      throw new Error('所有返修归属都必须显式指向产出项目或消费项目');
    }
  };

  const failTaskStage = (
    state: AtlasJointDebugState,
    index: 0 | 1,
    task: CharacterTask,
  ): AtlasJointDebugState => {
    return replaceStage({
      ...state,
      status: 'failed',
      currentStageIndex: index,
    }, index, {
      status: task.status,
      summary: taskSummary(task),
      endedAt: now(),
    }, `task=${task.id}; status=${task.status}; 后续阶段保持 blocked`);
  };

  const verifyCurrentStage = async (
    state: AtlasJointDebugState,
    index: 0 | 1,
  ): Promise<{ readonly state: AtlasJointDebugState; readonly passed: boolean }> => {
    const input = index === 0 ? state.producer : state.consumer;
    const instance = options.registry.get(input.instanceId);
    if (!instance) throw new Error(`验证项目已不在注册表：${input.instanceId}`);
    let current = replaceStage(state, index, {
      status: 'running',
      summary: '任务已完成，正在执行项目内验证',
    }, '开始执行真实验证命令；来源任务输出不进入下一项目');
    let records: readonly AtlasJointDebugVerificationRecord[];
    try {
      records = await options.verifier.run({
        cwd: input.verificationCwd ?? instance.path,
        commands: input.verificationCommands,
      });
    } catch (error) {
      current = replaceStage({ ...current, status: 'failed' }, index, {
        status: 'failed',
        summary: `验证执行失败：${describe(error)}`,
        endedAt: now(),
      });
      return { state: current, passed: false };
    }
    const failed = verificationFailure(records);
    if (records.length !== input.verificationCommands.length || failed) {
      const summary = failed
        ? `验证失败（exit=${failed.exitCode}）：${failed.command}`
        : '验证器未返回全部命令结果，拒绝推进';
      current = replaceStage({ ...current, status: 'failed' }, index, {
        status: 'failed',
        summary,
        verification: records,
        endedAt: now(),
      });
      return { state: current, passed: false };
    }
    current = replaceStage(current, index, { verification: records });
    return { state: current, passed: true };
  };

  const advanceProducer = async (state: AtlasJointDebugState): Promise<AtlasJointDebugState> => {
    const stage = state.stages[0];
    if (!stage.taskId) return state;
    const task = options.getTask(stage.taskId);
    if (!task) return replaceStage(state, 0, { summary: '任务状态暂不可读，保持产出段' });
    const dependency = evaluateAtlasTaskDependency(task);
    if (dependency.kind === 'blocked') return failTaskStage(state, 0, task);
    if (dependency.kind === 'wait') {
      return replaceStage(state, 0, { status: task.status, summary: taskSummary(task) });
    }

    const verified = await verifyCurrentStage({ ...state, currentStageIndex: 0 }, 0);
    if (!verified.passed) return verified.state;
    const completedProduce = replaceStage(verified.state, 0, {
      status: 'completed',
      summary: `契约 ${state.producer.contractPath} 已产出，${stage.verification.length || state.producer.verificationCommands.length} 项验证通过`,
      verification: verified.state.stages[0].verification,
      endedAt: now(),
    }, '产出任务与全部验证通过，允许注入唯一契约快照');

    const changeEnvelope = renderAtlasTaskDependencyPrompt({
      sourceTaskId: task.id,
      sourceInstanceId: state.producer.instanceId,
      sourceStatus: 'completed',
      // task_176 的显式变更摘要而非 task.output：来源执行全文/上下文仍不跨项目。
      summary: state.producer.changeSummary.trim(),
    }, [
      `orchestrationId: ${state.orchestrationId}`,
      '--- PRODUCER VERIFICATION (PASSED) ---',
      ...completedProduce.stages[0].verification.map((record) =>
        `PASS exit=${record.exitCode} command=${record.command}`),
      '',
      state.consumer.prompt.trim(),
    ].join('\n'));
    let injected: AtlasContractInjectionResult;
    try {
      injected = options.collaboration.injectContract({
        sourceInstanceId: state.producer.instanceId,
        targetInstanceId: state.consumer.instanceId,
        targetCharacterId: state.consumer.characterId,
        contractPath: state.producer.contractPath,
        prompt: changeEnvelope,
        driver: state.driver ?? DEFAULT_TASK_DRIVER,
      });
    } catch (error) {
      injected = { ok: false, code: 'invalid-input', error: describe(error) };
    }
    if (!injected.ok) {
      return replaceStage({
        ...completedProduce,
        status: 'failed',
        currentStageIndex: 1,
      }, 1, {
        status: 'failed',
        summary: `契约注入失败：${injected.error}`,
        endedAt: now(),
      }, '消费段未创建任务，集成段保持 blocked');
    }
    return replaceStage({
      ...completedProduce,
      currentStageIndex: 1,
    }, 1, {
      status: injected.task.status,
      taskId: injected.task.id,
      summary: '只读契约、变更摘要与通过验证已注入，等待消费任务',
      contract: injected.contract,
      startedAt: injected.task.createdAt,
    }, `consumerTask=${injected.task.id}; 未传递来源任务输出或项目上下文`);
  };

  const runIntegration = async (state: AtlasJointDebugState): Promise<AtlasJointDebugState> => {
    const startedAt = new Date(now()).toISOString();
    const current = replaceStage({ ...state, currentStageIndex: 2 }, 2, {
      status: 'running',
      summary: '独立集成 worktree 正在合并并执行跨项目测试',
      startedAt: now(),
    });
    let report: IntegrationPipelineReport;
    try {
      report = await options.integrationPipeline.run({
        integrationId: state.orchestrationId,
        sourceCwd: state.integration.sourceCwd,
        dataDir: state.integration.dataDir,
        ...(state.integration.baseRef ? { baseRef: state.integration.baseRef } : {}),
        ...(state.integration.integrationBranch ? { integrationBranch: state.integration.integrationBranch } : {}),
        branches: state.integration.branches.map((branch) => branch.name),
        testCommands: state.integration.testCommands.map((test) => test.command),
        ...(state.integration.conflictResolutions
          ? { conflictResolutions: state.integration.conflictResolutions }
          : {}),
      });
    } catch (error) {
      report = failedIntegrationReport(state.orchestrationId, state.integration, startedAt, error);
    }
    if (report.status === 'succeeded') {
      return replaceStage({ ...current, status: 'completed' }, 2, {
        status: 'completed',
        summary: `独立集成通过：${report.tests.length} 条测试全部成功`,
        integrationReport: report,
        endedAt: now(),
      }, `integration=${report.status}; worktree=${report.worktree}`);
    }

    const targetId = repairInstanceId(current, report);
    const target = targetId === state.producer.instanceId ? state.producer : state.consumer;
    const prompt = [
      '[ATLAS_JOINT_INTEGRATION_FAILURE]',
      '这是独立集成工作区的失败现场，不是另一项目的全量上下文。请只修复本项目责任范围内的问题。',
      `orchestrationId: ${state.orchestrationId}`,
      `repairInstanceId: ${targetId}`,
      repairEvidence(report),
      '[/ATLAS_JOINT_INTEGRATION_FAILURE]',
    ].join('\n\n');
    let repairTask: CharacterTask | null = null;
    let assignmentError = '';
    try {
      repairTask = options.tasks.assignTask({
        characterId: target.characterId,
        prompt,
        driver: state.driver ?? DEFAULT_TASK_DRIVER,
      });
      if (!repairTask) assignmentError = '返修任务被 core 拒绝';
    } catch (error) {
      assignmentError = describe(error);
    }
    const repair: AtlasJointDebugRepair = {
      instanceId: targetId,
      projectName: projectName(targetId),
      characterId: target.characterId,
      taskId: repairTask?.id ?? null,
      summary: repairTask
        ? `失败现场已送返 ${projectName(targetId)}，返修任务 ${repairTask.id}`
        : `返修项目 ${projectName(targetId)} 已定位，但返修任务创建失败：${assignmentError}`,
      reportJsonPath: report.reportJsonPath,
      reportMarkdownPath: report.reportMarkdownPath,
      worktree: report.worktree,
    };
    return replaceStage({ ...current, status: 'failed' }, 2, {
      status: 'failed',
      summary: repair.summary,
      integrationReport: report,
      repair,
      endedAt: now(),
    }, `integration=${report.status}; repairInstance=${targetId}; repairTask=${repair.taskId ?? 'none'}`);
  };

  const advanceConsumer = async (state: AtlasJointDebugState): Promise<AtlasJointDebugState> => {
    const stage = state.stages[1];
    if (!stage.taskId) return state;
    const task = options.getTask(stage.taskId);
    if (!task) return replaceStage(state, 1, { summary: '任务状态暂不可读，保持消费段' });
    const dependency = evaluateAtlasTaskDependency(task);
    if (dependency.kind === 'blocked') return failTaskStage(state, 1, task);
    if (dependency.kind === 'wait') {
      return replaceStage(state, 1, { status: task.status, summary: taskSummary(task) });
    }
    const verified = await verifyCurrentStage({ ...state, currentStageIndex: 1 }, 1);
    if (!verified.passed) return verified.state;
    const completedConsume = replaceStage(verified.state, 1, {
      status: 'completed',
      summary: `契约消费完成，${verified.state.stages[1].verification.length} 项项目内自测通过`,
      verification: verified.state.stages[1].verification,
      endedAt: now(),
    }, '消费任务与全部自测通过，允许进入独立集成工作区');
    return runIntegration(completedConsume);
  };

  const advanceNow = async (orchestrationId: string): Promise<AtlasJointDebugState | null> => {
    const state = store.get(orchestrationId);
    if (!state || state.status !== 'running') return state;
    if (state.currentStageIndex === 0) return advanceProducer(state);
    if (state.currentStageIndex === 1) return advanceConsumer(state);
    // 集成 run 单次 await 到终态；进程中途崩溃留下的 running 不盲目重建同名集成分支。
    return state;
  };

  const start = async (input: AtlasJointDebugStartInput): Promise<AtlasJointDebugState> => {
    validate(input);
    const createdAt = now();
    const orchestrationId = `atlas_joint_${createdAt}_${++sequence}`;
    const makeStage = (
      index: 0 | 1 | 2,
      kind: AtlasJointDebugStageKind,
      instanceId: ProjectInstanceId | null,
      name: string,
      characterId: string | null,
    ): AtlasJointDebugStage => ({
      stageId: `${orchestrationId}_${kind}`,
      index,
      kind,
      label: stageLabel(kind),
      instanceId,
      projectName: name,
      characterId,
      taskId: null,
      status: index === 0 ? 'queued' : 'blocked',
      summary: index === 0 ? '准备派出产出任务' : '前序阶段未完成，禁止进入',
      startedAt: null,
      endedAt: null,
      verification: [],
      contract: null,
      integrationReport: null,
      repair: null,
    });
    let state: AtlasJointDebugState = {
      version: 1,
      orchestrationId,
      title: input.title?.trim() || `${projectName(input.producer.instanceId)} → ${projectName(input.consumer.instanceId)} 联调`,
      driver: input.driver ?? DEFAULT_TASK_DRIVER,
      status: 'running',
      currentStageIndex: 0,
      createdAt,
      updatedAt: createdAt,
      producer: clone(input.producer),
      consumer: clone(input.consumer),
      integration: clone(input.integration),
      stages: [
        makeStage(0, 'produce', input.producer.instanceId, projectName(input.producer.instanceId), input.producer.characterId),
        makeStage(1, 'consume', input.consumer.instanceId, projectName(input.consumer.instanceId), input.consumer.characterId),
        makeStage(2, 'integrate', null, '独立集成工作区', null),
      ],
      transitions: [],
    };
    state = persist(state, {
      at: now(), stage: 'produce', from: null, to: 'queued', detail: '三段计划落库；只解锁产出段',
    });
    const producerPrompt = [
      '[ATLAS_JOINT_PRODUCE]',
      `orchestrationId: ${orchestrationId}`,
      `contractPath: ${input.producer.contractPath}`,
      '完成本项目改动并产出上述只读契约；项目内验证由编排器随后真实执行。',
      '[/ATLAS_JOINT_PRODUCE]',
      '',
      input.producer.prompt.trim(),
    ].join('\n');
    let task: CharacterTask | null = null;
    try {
      task = options.tasks.assignTask({
        characterId: input.producer.characterId,
        prompt: producerPrompt,
        driver: input.driver ?? DEFAULT_TASK_DRIVER,
      });
    } catch (error) {
      state = replaceStage({ ...state, status: 'failed' }, 0, {
        status: 'failed', summary: `产出任务派发失败：${describe(error)}`, endedAt: now(),
      });
      return state;
    }
    if (!task) {
      return replaceStage({ ...state, status: 'failed' }, 0, {
        status: 'failed', summary: '产出任务被 core 拒绝，后续阶段未解锁', endedAt: now(),
      });
    }
    return replaceStage(state, 0, {
      status: task.status,
      taskId: task.id,
      summary: '产出任务已排队；消费段与集成段尚未派单',
      startedAt: task.createdAt,
    }, `producerTask=${task.id}`);
  };

  const advance = (orchestrationId: string): Promise<AtlasJointDebugState | null> => {
    const previous = advances.get(orchestrationId) ?? Promise.resolve(null);
    const next = previous.then(() => advanceNow(orchestrationId));
    advances.set(orchestrationId, next);
    void next.finally(() => {
      if (advances.get(orchestrationId) === next) advances.delete(orchestrationId);
    }).catch(() => undefined);
    return next;
  };

  return {
    start,
    advance,
    async advanceAll(): Promise<readonly AtlasJointDebugState[]> {
      const output: AtlasJointDebugState[] = [];
      for (const item of store.list()) {
        if (item.status !== 'running') continue;
        const advanced = await advance(item.orchestrationId);
        if (advanced) output.push(advanced);
      }
      return output;
    },
    get: (orchestrationId) => store.get(orchestrationId),
    list: () => store.list().map(mapEntry),
  };
}
