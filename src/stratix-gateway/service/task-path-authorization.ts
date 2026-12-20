import { promises as fs } from 'fs';
import path from 'path';

import {
  supplementTaskAllowedPaths,
  type TaskDeliveryFailureCode,
  type TaskDeliveryReview,
} from '@stratix/task-engine';

import { createNodeTaskDeliveryReviewer } from '../../app/services/task-delivery-node';
import type {
  NodeTaskDeliveryReviewer,
  TaskWorkspaceRegistryEntry,
} from '../../app/services/task-workspace-lifecycle-node';
import {
  normalizeMaterializedOwnedFiles,
  readTaskWorkspaceRegistry,
} from '../../app/services/task-workspace-lifecycle-node';
import type { CoreStore } from '../../core/store';
import type { CharacterTask, TaskStatus } from '../../core/types';

export interface TaskPathAuthorizationInput {
  readonly taskId: string;
  readonly allowedPaths: readonly string[];
  readonly reason: string;
  readonly by: string;
}

export interface TaskPathAuthorizationG2 {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly violations: readonly string[];
  readonly auditPath: string;
}

export type TaskPathAuthorizationOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      readonly taskStatus: TaskStatus;
      readonly addedPaths: readonly string[];
      readonly allowedPaths: readonly string[];
      readonly forbiddenPaths: readonly string[];
      readonly at: number;
      readonly auditPath: string;
      readonly workspace: {
        readonly path: string;
        readonly branch: string;
        readonly baseCommit: string;
      };
      readonly g2: TaskPathAuthorizationG2 | null;
    }
  | {
      readonly ok: false;
      readonly code:
        | 'not-found'
        | 'not-authorizable'
        | 'invalid-paths'
        | 'workspace-unavailable'
        | 'not-write-scope-violation';
      readonly message: string;
    };

export interface TaskPathAuthorizationService {
  authorize(input: TaskPathAuthorizationInput): Promise<TaskPathAuthorizationOutcome>;
}

export interface TaskPathAuthorizationServiceOptions {
  readonly dataDir: string;
  readonly store: CoreStore;
  readonly persistTask: (task: CharacterTask) => void;
  readonly reviewDelivery?: NodeTaskDeliveryReviewer;
  readonly now?: () => number;
}

interface RegistryFile {
  readonly version: 1;
  readonly tasks: readonly TaskWorkspaceRegistryEntry[];
}

function registryPath(dataDir: string): string {
  return path.join(dataDir, 'task-workspaces', 'registry.json');
}

function authorizationAuditPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, 'path-authorizations.jsonl');
}

async function writeRegistry(dataDir: string, tasks: readonly TaskWorkspaceRegistryEntry[]): Promise<void> {
  const target = registryPath(dataDir);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  const registry: RegistryFile = { version: 1, tasks };
  await fs.writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, target);
}

async function appendAudit(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

function projectG2(review: TaskDeliveryReview): TaskPathAuthorizationG2 {
  return {
    status: review.status,
    failureCode: review.failureCode,
    violations: review.audit.writeScope.violations,
    auditPath: review.auditPath,
  };
}

export function createTaskPathAuthorizationService(
  options: TaskPathAuthorizationServiceOptions,
): TaskPathAuthorizationService {
  const reviewDelivery = options.reviewDelivery ?? createNodeTaskDeliveryReviewer();
  const now = options.now ?? Date.now;
  let mutations: Promise<void> = Promise.resolve();

  const authorizeNow = async (
    input: TaskPathAuthorizationInput,
  ): Promise<TaskPathAuthorizationOutcome> => {
    const state = options.store.getState();
    const task = state.tasks?.find((item) => item.id === input.taskId);
    if (!task) return { ok: false, code: 'not-found', message: `任务「${input.taskId}」不存在` };

    const registry = await readTaskWorkspaceRegistry(options.dataDir);
    const entry = registry.find((item) => item.taskId === input.taskId);
    if (!entry || !entry.delivery || !task.workspace?.delivery) {
      return {
        ok: false,
        code: 'workspace-unavailable',
        message: `任务「${input.taskId}」没有可补授权的托管工作区交付合同`,
      };
    }

    const missionAwaitingReview = task.missionId
      ? state.missions?.some((mission) => mission.id === task.missionId && mission.phase === 'awaiting_review')
      : false;
    if (task.status !== 'running' && !missionAwaitingReview && task.status !== 'failed') {
      return {
        ok: false,
        code: 'not-authorizable',
        message: `任务「${input.taskId}」当前是 ${task.status} 相位，只有 running、编组待复核或 G2 写范围失败的交付能补授权`,
      };
    }
    if (task.status === 'failed' && entry.deliveryAudit?.failureCode !== 'write_scope_violation') {
      return {
        ok: false,
        code: 'not-write-scope-violation',
        message: `任务「${input.taskId}」不是 G2 写范围越界失败，不能用补授权改写其它失败`,
      };
    }

    let supplemented: ReturnType<typeof supplementTaskAllowedPaths>;
    try {
      supplemented = supplementTaskAllowedPaths(task.workspace.delivery, input.allowedPaths);
    } catch (error) {
      return {
        ok: false,
        code: 'invalid-paths',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const at = now();
    const nextTask: CharacterTask = {
      ...task,
      workspace: { ...task.workspace, delivery: supplemented.contract },
    };
    options.store.setState((current) => ({
      ...current,
      tasks: current.tasks?.map((item) => item.id === task.id ? nextTask : item),
    }));
    options.persistTask(nextTask);

    const contract = supplemented.contract;
    let nextEntry: TaskWorkspaceRegistryEntry = { ...entry, delivery: contract };
    await writeRegistry(
      options.dataDir,
      registry.map((item) => item.taskId === entry.taskId ? nextEntry : item),
    );

    let review: TaskDeliveryReview | null = null;
    if (entry.deliveryAudit) {
      // 物化拥有面归一化（@since task_1797788719833_63）：补授权后重跑复核前先把
      //   「物化纯改写」对 git 隐形、把「worker 有意改动」恢复可见 ——
      //   否则被授权的路径仍可能藏在 skip-worktree 里（补授权形同无效）。
      await normalizeMaterializedOwnedFiles({ directory: entry.directory });
      const auditPath = path.join(options.dataDir, 'task-artifacts', task.id, 'delivery-recheck.json');
      review = await reviewDelivery({
        taskId: task.id,
        cwd: entry.directory,
        baseCommit: entry.baseCommit,
        contract,
        auditPath,
        executionEnvironment: {},
      });
      nextEntry = { ...nextEntry, deliveryAudit: review.audit };
      const latest = await readTaskWorkspaceRegistry(options.dataDir);
      await writeRegistry(
        options.dataDir,
        latest.map((item) => item.taskId === entry.taskId ? nextEntry : item),
      );
    }

    const auditPath = authorizationAuditPath(options.dataDir, task.id);
    await appendAudit(auditPath, {
      version: 1,
      taskId: task.id,
      at,
      by: input.by,
      reason: input.reason,
      addedPaths: supplemented.addedPaths,
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths,
      workspace: { path: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
      previousG2: entry.deliveryAudit ? projectG2({
        status: entry.deliveryAudit.status,
        failureCode: entry.deliveryAudit.failureCode,
        auditPath: entry.deliveryAudit.auditPath,
        audit: entry.deliveryAudit,
      }) : null,
      g2: review ? projectG2(review) : null,
    });

    return {
      ok: true,
      taskId: task.id,
      taskStatus: task.status,
      addedPaths: supplemented.addedPaths,
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths,
      at,
      auditPath,
      workspace: { path: entry.directory, branch: entry.branch, baseCommit: entry.baseCommit },
      g2: review ? projectG2(review) : null,
    };
  };

  return {
    authorize(input: TaskPathAuthorizationInput): Promise<TaskPathAuthorizationOutcome> {
      const result = mutations.then(() => authorizeNow(input), () => authorizeNow(input));
      mutations = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}
