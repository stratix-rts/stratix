/** Node 侧任务结果投影：SQLite + git/worktree registry + 现场 + Atlas 编排，即时读不写。 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { deriveGoalTitle, taskResultTiming } from '@stratix-rts/task-engine';

import type { CoreStore } from '../../core/store';
import { taskQueueReasonOf, type TaskQueueReasonResult } from '../../core/task';
import { isTerminalTaskStatus } from '../../core/task/machine';
import { DEFAULT_INSTANCE_ID, type CharacterTask, type TaskStatus } from '../../core/types';

import type { AtlasCopilotService } from './atlas-copilot-service';
import type { AtlasJointDebugService, AtlasJointDebugState, AtlasJointDebugStage } from './atlas-joint-debug-service';
import type { EvalOptimizeLoopReader } from './eval-optimize-loop';
import { projectTaskResultEvaluation } from './eval-optimize-loop';
import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import {
  countTasksByInstance,
  countTerminalTasks,
  listActiveTasksAcrossInstances,
  listTaskPage,
  loadTaskById,
  type PersistedTaskRecord,
  type TaskPageCursor,
} from './persistence/task-record-dao';
import { parseTaskArtifacts, parseTaskArtifactsJson } from './task-artifacts';
import { readPendingContractQuestionIn } from './dispatch-contract-question-node';
import type { TaskDeliveryAudit } from './task-delivery';
import { readTaskDeliveryAudit } from './task-delivery-node';
import { markTaskEnvelopeRead } from './task-envelope-read';
import {
  EMPTY_TASK_RESULT_CHANGES,
  taskFailureCode,
  taskVerificationCounts,
  type TaskAggregateSummary,
  type TaskInstanceAggregate,
  type TaskInstanceAggregateEntry,
  type TaskResultChanges,
  type TaskResultEnvelope,
  type TaskResultFile,
  type TaskResultG2,
  type TaskResultRelation,
  type TaskResultListPage,
  type TaskResultSegment,
  type TaskResultService,
  type TaskResultVerification,
  type TaskWaitResult,
} from './task-result';
import { taskShellLedger } from './task-shell-ledger';
import { readTaskWorkspaceRegistry, type TaskWorkspaceRegistryEntry } from './task-workspace-lifecycle-node';

export interface NodeTaskResultServiceOptions {
  readonly db: SqliteDatabaseLike;
  readonly dataDir: string;
  readonly store: CoreStore;
  readonly copilot?: Pick<AtlasCopilotService, 'taskRelation'> | null;
  readonly jointDebug?: Pick<AtlasJointDebugService, 'list' | 'get'> | null;
  readonly evaluationLoops?: EvalOptimizeLoopReader | null;
}

type TaskResultRecord = PersistedTaskRecord & {
  readonly referenceFiles?: readonly string[];
};

/**
 * 聚合视图里**每个实例**最多带几条任务摘要（@since task_1797322410195_8）。
 *
 * why 要封顶：副本数会变（人加副本）—— 不封顶的话回执体积随副本数线性膨胀，
 *   而聚合视图是**每次调用都要看**的调度面（perf：回执体积必须有界）。
 * 超出部分不报错、不截断计数 —— 只是摘要里少列几条（计数与明细读口仍在）。
 */
const MAX_AGGREGATE_TASKS_PER_INSTANCE = 5;

type NodeTaskResultEnvelope = TaskResultEnvelope & {
  readonly outOfScopeFiles?: readonly string[];
  /** 写域外**未跟踪**文件单列（R2 修面）；来自 settle 采集，仅非空时写键。 */
  readonly outOfScopeUntracked?: readonly string[];
};

function fromCore(task: CharacterTask): TaskResultRecord {
  return {
    id: task.id,
    characterId: task.characterId,
    prompt: task.prompt,
    status: task.status,
    output: task.output,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    ...(task.plan ? { plan: task.plan } : {}),
    ...(task.missionId !== undefined ? { missionId: task.missionId } : {}),
    ...(task.instanceId !== undefined ? { instanceId: task.instanceId } : {}),
    ...(task.timeoutMs !== undefined ? { timeoutMs: task.timeoutMs } : {}),
    ...(task.idleTimeoutMs !== undefined ? { idleTimeoutMs: task.idleTimeoutMs } : {}),
    ...(task.maxOutputEvents !== undefined ? { maxOutputEvents: task.maxOutputEvents } : {}),
    ...(task.idempotencyKey !== undefined ? { idempotencyKey: task.idempotencyKey } : {}),
    ...(task.driver !== undefined ? { driver: task.driver } : {}),
    // 任务来源（push / pull）：排队原因判定要分车道（依赖那道闸只对拉取式成立）。
    ...(task.source !== undefined ? { source: task.source } : {}),
    ...(task.workspace !== undefined ? { workspace: task.workspace } : {}),
    ...(task.referenceFiles !== undefined ? { referenceFiles: task.referenceFiles } : {}),
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function existingPath(target: string | null | undefined): Promise<string | null> {
  return target && await exists(target) ? target : null;
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function parseNumstat(text: string): TaskResultFile[] {
  return text.split(/\r?\n/).flatMap((line): TaskResultFile[] => {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
    if (!match) return [];
    return [{
      path: match[3]!,
      added: match[1] === '-' ? null : Number(match[1]),
      removed: match[2] === '-' ? null : Number(match[2]),
    }];
  });
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

async function readIfExists(target: string): Promise<string | null> {
  try {
    return await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function fallbackChanges(record: PersistedTaskRecord): TaskResultChanges {
  const artifacts = parseTaskArtifactsJson(record.artifacts);
  if (!artifacts) return EMPTY_TASK_RESULT_CHANGES;
  return {
    files: artifacts.files.map((file) => ({
      path: file.path,
      added: file.added ?? null,
      removed: file.removed ?? null,
    })),
    untracked: [],
  };
}

async function workspaceChanges(
  entry: TaskWorkspaceRegistryEntry | null,
  record: PersistedTaskRecord,
  rescueDir: string | null,
): Promise<{ readonly changes: TaskResultChanges; readonly headCommit: string | null; readonly wipCommit: string | null }> {
  if (!entry && !rescueDir) return { changes: fallbackChanges(record), headCommit: null, wipCommit: null };
  if (entry && await exists(entry.directory)) {
    try {
      const [numstat, untracked, head, subject] = await Promise.all([
        git(entry.directory, ['diff', '--numstat', entry.baseCommit]),
        git(entry.directory, ['ls-files', '--others', '--exclude-standard']),
        git(entry.directory, ['rev-parse', 'HEAD']),
        git(entry.directory, ['show', '-s', '--format=%s', 'HEAD']),
      ]);
      const headCommit = head.trim();
      return {
        changes: { files: parseNumstat(numstat), untracked: lines(untracked) },
        headCommit,
        wipCommit: subject.trim() === `chore(stratix): WIP ${entry.taskId}` ? headCommit : null,
      };
    } catch {
      // 目录被外部移动/损坏时改读既有现场；不能让一个坏 worktree 把任务历史变成 500。
    }
  }

  let changes = fallbackChanges(record);
  let wipCommit: string | null = null;
  if (rescueDir) {
    const [workspaceDiff, uncommittedDiff, untracked, commit] = await Promise.all([
      readIfExists(path.join(rescueDir, 'workspace.diff')),
      readIfExists(path.join(rescueDir, 'uncommitted.diff')),
      readIfExists(path.join(rescueDir, 'untracked.txt')),
      readIfExists(path.join(rescueDir, 'commit.txt')),
    ]);
    const diff = workspaceDiff ?? uncommittedDiff;
    if (diff !== null) {
      const parsed = parseTaskArtifacts(diff);
      changes = {
        files: parsed.files.map((file) => ({
          path: file.path,
          added: file.added ?? null,
          removed: file.removed ?? null,
        })),
        untracked: untracked === null ? [] : lines(untracked),
      };
    }
    const subject = commit?.split(/\r?\n/)[1]?.trim() ?? '';
    if (entry && subject.endsWith(` chore(stratix): WIP ${entry.taskId}`)) wipCommit = entry.headCommit ?? null;
  }
  return { changes, headCommit: entry?.headCommit ?? null, wipCommit };
}

function jointRelation(
  state: AtlasJointDebugState,
  selected: AtlasJointDebugStage,
): TaskResultRelation {
  const previous = selected.index > 0 ? state.stages[selected.index - 1] : null;
  const segments: TaskResultSegment[] = state.stages.map((stage) => ({
    source: 'joint_debug',
    requestId: state.orchestrationId,
    segmentId: stage.stageId,
    instanceId: stage.instanceId,
    characterId: stage.characterId,
    taskId: stage.taskId,
    status: stage.status,
    summary: stage.summary,
    dependsOnTaskId: stage.index > 0 ? state.stages[stage.index - 1]?.taskId ?? null : null,
  }));
  return { dependsOn: previous?.taskId ? [previous.taskId] : [], segments };
}

function jointFile(dataDir: string, orchestrationId: string): string {
  return path.join(dataDir, 'atlas-joint-debug', `${orchestrationId}.json`);
}

function encodeCursor(view: string, instanceId: string | undefined, driver: string | undefined, cursor: TaskPageCursor): string {
  return Buffer.from(JSON.stringify({
    v: view,
    i: instanceId ?? null,
    d: driver ?? null,
    a: cursor.activityAt,
    t: cursor.id,
  }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string, view: string, instanceId: string | undefined, driver: string | undefined): TaskPageCursor {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new Error('bad cursor');
  }
  if (!value || typeof value !== 'object') throw new Error('bad cursor');
  const cursor = value as { v?: unknown; i?: unknown; d?: unknown; a?: unknown; t?: unknown };
  if (cursor.v !== view || cursor.i !== (instanceId ?? null) || cursor.d !== (driver ?? null)
    || typeof cursor.a !== 'number' || !Number.isSafeInteger(cursor.a) || cursor.a < 0
    || typeof cursor.t !== 'string' || cursor.t.length === 0) {
    throw new Error('bad cursor');
  }
  return { activityAt: cursor.a, id: cursor.t };
}

/**
 * 交付审计 → 信封里的 g2 段（@since task_279：g2 与 postMortem 共用这一份投影）。
 *
 * why 抽出来：验尸门禁的审计与 G2 的审计**同形**（同一份执行器写出来的），
 *   两处各抄一遍字段映射 ⇒ 以后加字段必漏一处 ⇒ 信封两段悄悄漂移。
 */
function projectDeliveryAudit(
  audit: TaskDeliveryAudit & {
    readonly referenceFiles?: readonly string[];
    readonly observed_untracked?: readonly string[];
  },
): TaskResultG2 {
  return {
    status: audit.status,
    failureCode: audit.failureCode,
    baseCommit: audit.baseCommit,
    headCommit: audit.headCommit,
    changes: audit.changes,
    verification: audit.verification,
    auditPath: audit.auditPath,
    ...(audit.referenceFiles !== undefined ? { referenceFiles: audit.referenceFiles } : {}),
    ...(audit.observed_untracked !== undefined
      ? { observed_untracked: audit.observed_untracked.length }
      : {}),
  };
}

/**
 * 终态保真的相位裁决（@since task_1797645446676_17）——
 *   「**库里已是终态、core 还停在活态**」时，**以库里的终态为准**。
 *
 * why 需要这一条（core 相位优先有个盲区）：
 *   core 相位优先是既有口径（core 是世界态真相源），但它假设「core 一定收到了终态迁移」。
 *   这个假设在两种形态下不成立：
 *     ① 进程在**落库之后、回报 core 之前**死掉（收尾写到一半就没了）；
 *     ② 对账通道已把行判死（`reconciled_after_restart` 那一族），core 那侧还没收到迁移。
 *   这两种形态下 core 仍是 running ⇒ 看板卡与 agent list 会一直显示「进行中 / 执行中」——
 *   **任务明明已经收尾，状态行却永远停在等待**（残留的孤儿进程让这个窗口更容易被拖到几十小时）。
 *
 * why 终态优先是安全的（不是"库永远对"）：
 *   task-engine 的状态机**终态不可迁出**（`applyTaskAction`：终态一律 reject）⇒
 *   库里已是终态 ⇒ 这条任务不会被重新拉起来 ⇒ core 的活态只可能是**陈旧**的，不是更新的。
 *   反向（core 终态、库里还是活态）不在本裁决范围内 —— 那仍由 core 相位优先处理。
 *
 * 口径：
 *   - 两边都是终态 ⇒ 取 core 的（core 更细：它知道失败分类与收尾时刻）；
 *   - 库里终态 + core 活态 ⇒ 取库里的终态（终态保真）；
 *   - 其余 ⇒ 取 core 的活态（既有口径逐字不变）。
 */
export function resolveEnvelopePhase(input: {
  readonly persistedStatus: TaskStatus | null;
  readonly coreStatus: TaskStatus;
}): { readonly status: TaskStatus; readonly terminalFromPersisted: boolean } {
  const persistedTerminal = input.persistedStatus !== null && isTerminalTaskStatus(input.persistedStatus);
  const coreTerminal = isTerminalTaskStatus(input.coreStatus);
  if (persistedTerminal && !coreTerminal) {
    return { status: input.persistedStatus as TaskStatus, terminalFromPersisted: true };
  }
  return { status: input.coreStatus, terminalFromPersisted: false };
}

export function createNodeTaskResultService(options: NodeTaskResultServiceOptions): TaskResultService {
  const record = (taskId: string): TaskResultRecord | null => {
    const persisted = loadTaskById(options.db, taskId);
    const current = (options.store.getState().tasks ?? []).find((task) => task.id === taskId);
    if (!current) return persisted;
    // core 相位优先；SQLite 全文/成果物补充 core 的有界摘要。
    const merged: TaskResultRecord = {
      ...persisted,
      ...fromCore(current),
      ...(persisted?.output ? { output: persisted.output } : {}),
    };
    // —— 终态保真（@since task_1797645446676_17）——
    //   库里已是终态、core 还停在活态 ⇒ 以库里的终态为准（见 resolveEnvelopePhase 的口径）。
    const phase = resolveEnvelopePhase({
      persistedStatus: persisted?.status ?? null,
      coreStatus: current.status,
    });
    return {
      ...merged,
      status: phase.status,
      endedAt: phase.terminalFromPersisted ? persisted?.endedAt ?? merged.endedAt : merged.endedAt,
    };
  };

  const context = async (taskId: string): Promise<{
    relation: TaskResultRelation;
    joint: { state: AtlasJointDebugState; stage: AtlasJointDebugStage } | null;
  }> => {
    const fromCopilot = options.copilot?.taskRelation?.(taskId);
    if (fromCopilot) return { relation: fromCopilot, joint: null };
    for (const summary of options.jointDebug?.list() ?? []) {
      const state = options.jointDebug?.get(summary.orchestrationId);
      if (!state) continue;
      const stage = state.stages.find((item) => item.taskId === taskId);
      if (stage) return { relation: jointRelation(state, stage), joint: { state, stage } };
    }
    return { relation: { dependsOn: [], segments: [] }, joint: null };
  };

  /**
   * 排队原因投影（@since task_1797177269497_6）：queued 的任务**为什么还在排队**。
   *
   * why 与出队守门共用一份判据（core/task/queue-reason.ts）：守门说「角色忙」、
   *   读口说「不知道在等谁」，副驾就只能靠猜 —— 两边必须是同一个答案。
   * why 只投影、不新建持久状态：这里只读世界态与账本行，一个字节都不写。
   */
  const queueInfoOf = (task: TaskResultRecord): TaskQueueReasonResult | null => {
    if (task.status !== 'queued') return null;
    const state = options.store.getState();
    return taskQueueReasonOf({
      subject: task,
      tasks: state.tasks ?? [],
      missions: state.missions ?? [],
      activeInstanceId: state.activeInstanceId,
      now: Date.now(),
    });
  };

  const project = async (
    taskId: string,
    projection: { readonly includeGoalPrompt: boolean },
    workspaceEntry?: TaskWorkspaceRegistryEntry | null,
  ): Promise<NodeTaskResultEnvelope | null> => {
    const task = record(taskId);
    if (!task) return null;
    const [registry, related] = await Promise.all([
      workspaceEntry === undefined ? readTaskWorkspaceRegistry(options.dataDir) : null,
      context(taskId),
    ]);
    const evaluationState = options.evaluationLoops?.getForTask(taskId) ?? null;
    const evaluationAttempt = evaluationState?.attempts[evaluationState.attempts.length - 1] ?? null;
    const entry = workspaceEntry === undefined
      ? registry?.find((item) => item.taskId === taskId) ?? null
      : workspaceEntry;
    const registryDelivery = entry?.deliveryAudit ?? null;
    const deliveryAudit: (TaskDeliveryAudit & { readonly referenceFiles?: readonly string[] }) | null = registryDelivery
      ? await readTaskDeliveryAudit(registryDelivery.auditPath) ?? registryDelivery
      : null;
    // 验尸门禁（@since task_279）：失败任务对**现场保存提交**跑的同一份门禁，读它的审计文件。
    //   与 g2 分开读：G2 没跑 ⇒ g2 仍是 null（验尸不许冒充 G2）。
    //   批量视图与单条读口**同形**（task_267 契约：除 goalPrompt 外逐字段一致）⇒ 不再分叉投影。
    //   IO 有界：post-mortem.json 只可能出现在**失败**任务上 ⇒ 只在 failed 上读这个文件；
    //   其它状态直接 null（一页最多 100 条，不对每条都白读一次）。
    const postMortemAudit = task.status === 'failed'
      ? await readTaskDeliveryAudit(
        path.join(options.dataDir, 'task-artifacts', task.id, 'post-mortem.json'),
      )
      : null;
    const rescueDir = await existingPath(
      entry?.artifactDirectory ?? path.join(options.dataDir, 'task-artifacts', task.id),
    );
    const workspace = await workspaceChanges(entry, task, rescueDir);
    // 未裁决合同提问（@since task_1797841297758_5）：**实时**读工作区的提问文件现场 ——
    //   只看文件在不在，不做 status 过滤（任务跑着时 worker 也可能已经把问题写下了，
    //   派单方恰恰要在这时看到）。读口不炸：一切异常在 readPendingContractQuestionIn
    //   内折叠成空数组 + warning；工作区已回收 / 目录不在 ⇒ 这里的 read 直接 ENOENT ⇒ 空数组。
    //   warning 不进信封（细目只走 stratix_task_status 的 pending_questions_warning）。
    //   **恒写键**（空数组兜底）：批量视图与单条读口走同一个 project() ⇒ task_267 契约
    //   「除 goalPrompt 外逐字段一致」自动保住。
    const pendingQuestions = entry
      && entry.state !== 'recycled' && entry.state !== 'reclaimed'
      ? (await readPendingContractQuestionIn(entry.directory, task.id)).questions
      : [];
    const diffPath = rescueDir
      ? await existingPath(path.join(rescueDir, 'workspace.diff'))
        ?? await existingPath(path.join(rescueDir, 'uncommitted.diff'))
      : null;
    const sessionLogPath = rescueDir ? await existingPath(path.join(rescueDir, 'session.log')) : null;
    const stageVerification = related.joint?.stage.verification ?? [];
    const evaluationVerification = evaluationAttempt?.verification ?? [];
    const deliveryVerification = (deliveryAudit?.verification ?? [])
      .filter((item) => (item as { kind?: string }).kind !== 'builtin-whitespace');
    const selectedVerification = deliveryVerification.find((item) => item.exitCode !== 0 || item.timedOut)
      ?? deliveryVerification[deliveryVerification.length - 1]
      ?? evaluationVerification.find((item) => item.status === 'failed' || item.exitCode !== 0)
      ?? evaluationVerification[evaluationVerification.length - 1]
      ?? stageVerification.find((item) => item.status === 'failed' || item.exitCode !== 0)
      ?? stageVerification[stageVerification.length - 1]
      ?? null;
    const verificationText = selectedVerification
      ? `${selectedVerification.stdout}\n${selectedVerification.stderr}`
      : task.output;
    const counts = taskVerificationCounts(verificationText);
    const evaluationLogPath = evaluationState
      ? await existingPath(path.join(options.dataDir, 'eval-optimize-loops', `${evaluationState.loopId}.json`))
      : null;
    const verification: TaskResultVerification = {
      command: selectedVerification?.command ?? null,
      exitCode: selectedVerification?.exitCode ?? null,
      ...counts,
      logPath: deliveryAudit?.auditPath ?? evaluationLogPath ?? (related.joint
        ? await existingPath(jointFile(options.dataDir, related.joint.state.orchestrationId))
        : sessionLogPath),
    };
    const dependencies = related.relation.dependsOn.map((id) => record(id));
    const blocker = dependencies.find((item) => item?.status === 'failed' || item?.status === 'cancelled');
    const reportPath = related.joint?.stage.integrationReport
      ? await existingPath(related.joint.stage.integrationReport.reportMarkdownPath)
      : null;
    const referenceFiles = task.referenceFiles ?? deliveryAudit?.referenceFiles ?? entry?.referenceFiles ?? [];
    const changes = evaluationAttempt?.diff?.changes ?? workspace.changes;
    const queueInfo = queueInfoOf(task);
    // —— 残留进程附注（@since task_1797645446676_17）——
    //   只在**有**结算记录时给这个键（其余任务连键都不出现）——
    //   附注是「收尾时还有几条进程没被收掉」的留痕，**不改写相位**（status 仍在上头）。
    const shellAnnotation = taskShellLedger.annotationFor(task.id);
    return {
      taskId: task.id,
      characterId: task.characterId,
      instanceId: task.instanceId ?? null,
      driver: task.driver ?? null,
      status: task.status,
      failureCode: taskFailureCode(task),
      reason: task.status === 'failed' ? task.output.split('\n', 1)[0] : null,
      changedFileCount: changes.files.length + changes.untracked.length,
      allowEmptyDelivery: task.workspace?.delivery?.allowEmptyDelivery ?? entry?.delivery?.allowEmptyDelivery ?? false,
      timing: taskResultTiming(task),
      // 排队原因（@since task_1797177269497_6）：**只对 queued 任务给出**（其余相位不带这些键）。
      //   五个键成组出现 —— 排队任务的原因、占着谁、缺什么、等了多久，一次给全，
      //   消费方不必按 reason 再猜该看哪个键。
      ...(queueInfo ? {
        queueReason: queueInfo.reason,
        blockingTaskId: queueInfo.blockingTaskId,
        queueWaitMs: queueInfo.queueWaitMs,
        missingDependencyIds: queueInfo.missingDependencyIds,
        missingInstanceId: queueInfo.missingInstanceId,
      } : {}),
      referenceFiles,
      // 残留进程附注（@since task_1797645446676_17）：有记录才带这个键。
      ...(shellAnnotation ? { shells: shellAnnotation } : {}),
      workspace: entry ? {
        path: entry.directory,
        branch: entry.branch,
        baseCommit: entry.baseCommit,
        headCommit: workspace.headCommit,
        wipCommit: workspace.wipCommit,
      } : evaluationState ? {
        path: evaluationState.workspace.cwd,
        branch: evaluationState.workspace.branch,
        baseCommit: evaluationState.workspace.baseCommit,
        headCommit: evaluationAttempt?.diff?.headCommit ?? null,
        wipCommit: null,
      } : null,
      changes,
      ...(entry?.outOfScopeFiles !== undefined ? { outOfScopeFiles: entry.outOfScopeFiles } : {}),
      ...(entry?.outOfScopeUntracked !== undefined
        ? { outOfScopeUntracked: entry.outOfScopeUntracked }
        : {}),
      ...(deliveryAudit?.untrackedNotCommitted !== undefined
        ? { untrackedNotCommitted: deliveryAudit.untrackedNotCommitted }
        : {}),
      verification,
      writeScope: deliveryAudit ? {
        status: deliveryAudit.writeScope.status,
        allowedPaths: deliveryAudit.writeScope.allowedPaths,
        forbiddenPaths: deliveryAudit.writeScope.forbiddenPaths,
        violations: deliveryAudit.writeScope.violations,
        auditPath: deliveryAudit.auditPath,
      } : null,
      // reviewDelivery 先于 settle：若 settle 落下 WIP，g2.headCommit 指向这份 diff 的最终落盘提交。
      g2: deliveryAudit ? {
        ...projectDeliveryAudit(deliveryAudit),
        headCommit: workspace.wipCommit ?? deliveryAudit.headCommit,
      } : null,
      // 验尸门禁（@since task_279）：与 g2 同形；没跑 / 没有审计文件 ⇒ null。
      //   **恒有**这个键（批量视图也带）：task_267 契约要求列表与单条除 goalPrompt 外逐字段一致。
      postMortem: postMortemAudit ? projectDeliveryAudit(postMortemAudit) : null,
      artifacts: { reportPath, rescueDir, diffPath, sessionLogPath },
      dependsOn: related.relation.dependsOn,
      blockedBy: blocker ? { taskId: blocker.id, status: blocker.status, summary: blocker.output } : null,
      segments: related.relation.segments,
      evaluation: evaluationState ? projectTaskResultEvaluation(evaluationState) : null,
      // task_267：库行里的需求全文与起止时间带出信封 —— 看板不再只依赖有界的 WorldState 快照。
      goalTitle: task.prompt.trim().length > 0 ? deriveGoalTitle(task.prompt) : null,
      createdAt: task.createdAt ?? null,
      startedAt: task.startedAt ?? null,
      endedAt: task.endedAt ?? null,
      // 需求全文只走单条读口：批量视图不带这个字段（列表体积不膨胀）。
      ...(projection.includeGoalPrompt
        ? { goalPrompt: task.prompt.trim().length > 0 ? task.prompt : null }
        : {}),
      // 未裁决合同提问（@since task_1797841297758_5）：**恒有**这个键（空数组兜底）——
      //   消费方 `length === 0` 即「没有待裁决提问」，不用判 undefined。
      pendingQuestions,
    };
  };

  /**
   * 单条读口：读到**终态**任务的结果信封 ⇒ 记一笔「结果信封已被读走」。
   *
   * why（@since task_1797157995728_13）：工作区回收的判据之一是「信封已被读走」——
   *   没人读走结果就把工作区删了，等于提前清掉还没人验收的现场。
   *   标记落在 task-artifacts/<taskId>/envelope-read.json（极小的计数文件）。
   *
   * why 只在**单条**读口记：批量列表（stratix_task_list）一次读一页（最多 100 条），
   *   逐条落标记会把只读路径变成 N 次写盘；单条读口才是「有人真的取走了这份结果」的语义。
   *
   * why 标记写失败不抛：读口是只读路径，写不进去不该把信封拖挂（照旧返回信封）。
   */
  const get = async (taskId: string): Promise<TaskResultEnvelope | null> => {
    const envelope = await project(taskId, { includeGoalPrompt: true });
    if (envelope && isTerminalTaskStatus(envelope.status)) {
      await markTaskEnvelopeRead(options.dataDir, taskId);
    }
    return envelope;
  };

  return {
    get,

    /**
     * 任务库里的终态任务数（task_281）：数**持久层任务库**，不是世界态内存集合 ——
     *   后者在重启后清零 ⇒ 老用户会被数成新用户（真机事故）。
     * 读抛错 ⇒ null（不编 0）：计数是附加信息，读不到不该把整个读取拖挂。
     */
    async countTerminal(): Promise<number | null> {
      try {
        return countTerminalTasks(options.db);
      } catch {
        return null;
      }
    },

    /**
     * 跨副本聚合视图（@since task_1797322410195_8 · mission_1797235013353_49）：
     * 按项目实例分组，给在办 / 就绪 / 终态三档计数 + 在办任务摘要。
     *
     * why 计数与摘要在**库里**取（不在世界态里数）：世界态一次只装一本副本的实体
     *   （状态层纪律）⇒ 跨副本的账只能从持久层数（库里有 instance_id 列 + 历史全留）。
     *
     * why 实例清单 = 库里出现过的 ∪ 世界态登记的：登记了但一条任务都没有的那本副本
     *   也要出现在调度面上（副驾要知道「这本现在空着」）—— 只报有任务的那几本会骗人。
     */
    async aggregate(filter): Promise<TaskInstanceAggregate> {
      const limit = Math.max(1, Math.min(filter?.limit ?? 50, 200));
      const driver = filter?.driver;
      const counts = countTasksByInstance(options.db, driver);
      const active = listActiveTasksAcrossInstances(options.db, limit, driver);
      const summaries = new Map<string, TaskAggregateSummary[]>();
      for (const record of active) {
        // 副本归属：行上的 instance_id 为 NULL（旧行）⇒ 默认沙盒（COALESCE 口径，与落库层同一把尺子）。
        const instanceId = record.instanceId ?? DEFAULT_INSTANCE_ID;
        const bucket = summaries.get(instanceId) ?? [];
        if (bucket.length >= MAX_AGGREGATE_TASKS_PER_INSTANCE) continue;
        bucket.push({
          taskId: record.id,
          characterId: record.characterId,
          status: record.status,
          missionId: record.missionId ?? null,
          title: record.prompt.trim().length > 0 ? deriveGoalTitle(record.prompt) : null,
          createdAt: record.createdAt ?? null,
          startedAt: record.startedAt ?? null,
          endedAt: record.endedAt ?? null,
        });
        summaries.set(instanceId, bucket);
      }
      // 大厅登记的实例清单（世界态的注册表投影）—— 空的也要列出来。
      const titles = new Map<string, string>();
      for (const instance of options.store.getState().projectInstances ?? []) {
        titles.set(instance.instanceId, instance.title);
      }
      const instanceIds = new Set<string>(counts.map((item) => item.instanceId));
      for (const instanceId of titles.keys()) instanceIds.add(instanceId);
      const instances: TaskInstanceAggregateEntry[] = [...instanceIds]
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        .map((instanceId) => {
          const count = counts.find((item) => item.instanceId === instanceId);
          return {
            instanceId,
            title: titles.get(instanceId) ?? null,
            inFlight: count?.inFlight ?? 0,
            ready: count?.ready ?? 0,
            terminal: count?.terminal ?? 0,
            tasks: summaries.get(instanceId) ?? [],
          };
        });
      return {
        instances,
        totals: {
          instances: instances.length,
          inFlight: instances.reduce((sum, item) => sum + item.inFlight, 0),
          ready: instances.reduce((sum, item) => sum + item.ready, 0),
          terminal: instances.reduce((sum, item) => sum + item.terminal, 0),
        },
      };
    },

    async list(filter): Promise<TaskResultListPage> {
      const limit = Math.max(1, Math.min(filter.limit ?? 20, 100));
      const cursor = filter.cursor ? decodeCursor(filter.cursor, filter.view, filter.instanceId, filter.driver) : undefined;
      const page = listTaskPage(options.db, {
        view: filter.view,
        ...(filter.instanceId !== undefined ? { instanceId: filter.instanceId } : {}),
        ...(filter.driver !== undefined ? { driver: filter.driver } : {}),
        ...(cursor ? { cursor } : {}),
        limit,
      });
      const registry = await readTaskWorkspaceRegistry(options.dataDir);
      const workspaceEntries = new Map(registry.map((entry) => [entry.taskId, entry]));
      const tasks: TaskResultEnvelope[] = [];
      for (const item of page.tasks) {
        const result = await project(
          item.id,
          { includeGoalPrompt: false },
          workspaceEntries.get(item.id) ?? null,
        );
        if (result) tasks.push(result);
      }
      return {
        tasks,
        nextCursor: page.nextCursor ? encodeCursor(filter.view, filter.instanceId, filter.driver, page.nextCursor) : null,
      };
    },

    async wait(taskId, timeoutMs): Promise<TaskWaitResult | null> {
      const initial = record(taskId);
      if (!initial) return null;
      if (isTerminalTaskStatus(initial.status) || timeoutMs === 0) {
        const result = await get(taskId);
        return result ? { result, timedOut: !isTerminalTaskStatus(result.status) } : null;
      }
      return new Promise<TaskWaitResult | null>((resolve, reject) => {
        let settled = false;
        let checking = false;
        let unsubscribe: (() => void) | null = null;
        let poll: NodeJS.Timeout | null = null;
        let deadline: NodeJS.Timeout | null = null;
        const cleanup = (): void => {
          unsubscribe?.();
          if (poll) clearInterval(poll);
          if (deadline) clearTimeout(deadline);
        };
        const finish = async (terminalOnly: boolean): Promise<void> => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            const result = await get(taskId);
            resolve(result ? { result, timedOut: !terminalOnly && !isTerminalTaskStatus(result.status) } : null);
          } catch (error) {
            reject(error);
          }
        };
        const check = async (): Promise<void> => {
          if (settled || checking) return;
          checking = true;
          try {
            const current = record(taskId);
            if (!current) await finish(true);
            else if (isTerminalTaskStatus(current.status)) await finish(true);
          } catch (error) {
            if (!settled) {
              settled = true;
              cleanup();
              reject(error);
            }
          } finally {
            checking = false;
          }
        };
        unsubscribe = options.store.subscribe(() => { void check(); });
        poll = setInterval(() => { void check(); }, 100);
        deadline = setTimeout(() => { void finish(false); }, timeoutMs);
        void check(); // 关闭初次读取与订阅之间的终态竞态。
      });
    },
  };
}
