/** task_182：真实 SQLite + git worktree + HTTP 的结果信封/批量/等待验收。 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import express from 'express';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';

import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import { Database } from '@/stratix-database/sqlite-adapter';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';
import type { SqliteDatabaseLike } from '../services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  loadTaskByIdempotencyKey,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { toCharacterTask } from '../services/persistence/instance-loader-node';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { createNodeTaskResultService } from '../services/task-result-node';
import { taskFailureCode } from '../services/task-result';
import type { TaskResultEnvelope } from '../services/task-result';
import { deriveGoalTitle } from '@stratix-rts/task-engine';
import { createNodeTaskWorkspaceLifecycle, readTaskWorkspaceRegistry } from '../services/task-workspace-lifecycle-node';
import type { EvalOptimizeLoopState } from '../services/eval-optimize-loop';

const temps: string[] = [];

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function task(patch: Partial<PersistedTaskRecord> & Pick<PersistedTaskRecord, 'id'>): PersistedTaskRecord {
  return {
    characterId: 'ch_1', prompt: `prompt ${patch.id}`, status: 'queued', output: '',
    createdAt: 1000, startedAt: null, endedAt: null, instanceId: 'wsp_a', ...patch,
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('结果信封与真实 SQLite/worktree/现场逐项一致，wip/diff/log 可定位', async () => {
  const repo = await temp('stratix-result-repo-');
  const dataDir = await temp('stratix-result-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'result@example.invalid');
  git(repo, 'config', 'user.name', 'Result Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'old\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  const baseCommit = git(repo, 'rev-parse', 'HEAD').trim();

  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({ taskId: 'task_real', sourceCwd: repo, workspace: { retain: true } });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'new\nsecond\n', 'utf8');
  await writeFile(path.join(lease.cwd, 'new.txt'), 'created\n', 'utf8');

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  const output = ' implemented\nTests: 2 passed, 1 skipped\n';
  upsertTask(db, task({
    id: 'task_real', status: 'completed', output, startedAt: 1001, endedAt: 1002,
  }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  const result = await service.get('task_real');

  expect(result).toMatchObject({
    taskId: 'task_real', characterId: 'ch_1', instanceId: 'wsp_a', status: 'completed', failureCode: null,
    changedFileCount: 2, allowEmptyDelivery: false,
    workspace: {
      path: lease.cwd, branch: lease.branch, baseCommit,
      headCommit: settlement.headCommit, wipCommit: settlement.headCommit,
    },
    verification: {
      command: null, exitCode: null, passed: 2, failed: null, skipped: 1,
      logPath: path.join(settlement.artifactDirectory!, 'session.log'),
    },
    artifacts: {
      reportPath: null, rescueDir: settlement.artifactDirectory,
      diffPath: path.join(settlement.artifactDirectory!, 'workspace.diff'),
      sessionLogPath: path.join(settlement.artifactDirectory!, 'session.log'),
    },
    dependsOn: [], blockedBy: null, segments: [],
  });
  expect(result?.changes.files).toEqual(expect.arrayContaining([
    { path: 'tracked.txt', added: 2, removed: 1 },
    { path: 'new.txt', added: 1, removed: 0 },
  ]));
  expect(result?.changes.untracked).toEqual([]); // 既有 settle 已把 untracked 一并纳入 WIP。
  await expect(readFile(result!.artifacts.diffPath!, 'utf8')).resolves.toContain('+second');
  await expect(readFile(result!.artifacts.sessionLogPath!, 'utf8')).resolves.toContain('completed');
  db.close();
});

test('G2 scope/verification/audit 在结果服务重新构造后仍从持久证据读回', async () => {
  const repo = await temp('stratix-result-g2-repo-');
  const dataDir = await temp('stratix-result-g2-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'g2@example.invalid');
  git(repo, 'config', 'user.name', 'G2 Result Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'old\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const persistedVerificationCommand =
    'node -e "console.log(\'persisted verification\'); console.log(\'Test Suites: 59 passed, 59 total\'); console.log(\'Tests:       833 passed, 833 total\')"';
  const lease = await lifecycle.prepare({
    taskId: 'task_g2', sourceCwd: repo, workspace: {
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt', 'new-dir'], forbiddenPaths: ['new-dir/blocked.txt'],
        verificationCommands: [persistedVerificationCommand],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'new\n', 'utf8');
  await mkdir(path.join(lease.cwd, 'new-dir'));
  await writeFile(path.join(lease.cwd, 'new-dir', 'untracked.txt'), 'new file\n', 'utf8');
  const review = await lease.reviewDelivery();
  // 未提交实现（@since task_1798636931699_8 · 事故 task_1798591671078_5）：
  //   合同内的 new-dir/untracked.txt 没进任何提交 ⇒ 交付是空壳 ⇒ 门禁判失败
  //   （分类码 untracked_not_committed；不是越界 —— 写范围没破）。
  expect(review?.status).toBe('failed');
  expect(review?.failureCode).toBe('untracked_not_committed');
  expect(review?.audit.untrackedNotCommitted).toEqual(['new-dir/untracked.txt']);
  expect(review?.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
  expect(review?.audit.headCommit).toBe(lease.baseCommit);
  await writeFile(path.join(lease.cwd, 'handoff-only.md'), 'not part of the WIP snapshot\n', 'utf8');
  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  expect(settlement.headCommit).not.toBe(lease.baseCommit);
  // R2 修面（task_1797829760952_20）：untracked 合同外文件单列 outOfScopeUntracked，
  // 不再混进 outOfScopeFiles（tracked 腿语义不变）。
  expect(settlement.outOfScopeUntracked).toEqual(['handoff-only.md']);
  expect(settlement.outOfScopeFiles).toBeUndefined();

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  // 前缀即判据：失败原因首句前缀 ⇒ 分类码自动对（'交付存在未提交实现：…'）。
  upsertTask(db, task({
    id: 'task_g2', status: 'failed',
    output: '交付存在未提交实现：交付工作区里还有 1 个文件没进任何提交（new-dir/untracked.txt）',
    endedAt: 2,
  }));
  const first = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const beforeRestart = await first.get('task_g2');
  const reconstructed = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const afterRestart = await reconstructed.get('task_g2');
  const persistedStdout =
    'persisted verification\nTest Suites: 59 passed, 59 total\nTests:       833 passed, 833 total\n';
  expect(afterRestart).toMatchObject({
    status: 'failed', failureCode: 'untracked_not_committed',
    outOfScopeUntracked: ['handoff-only.md'],
    untrackedNotCommitted: ['new-dir/untracked.txt'],
    writeScope: {
      status: 'passed', allowedPaths: ['tracked.txt', 'new-dir'],
      forbiddenPaths: ['new-dir/blocked.txt'], violations: [], auditPath: review!.auditPath,
    },
    g2: {
      status: 'failed', failureCode: 'untracked_not_committed',
      baseCommit: lease.baseCommit, headCommit: settlement.headCommit,
      changes: ['new-dir/untracked.txt', 'tracked.txt'], auditPath: review!.auditPath,
      verification: [
        { cwd: lease.cwd, exitCode: 0, timedOut: false, stdout: persistedStdout, stderr: '' },
        { command: expect.stringMatching(/^git diff --check /), kind: 'builtin-whitespace', exitCode: 0 },
      ],
    },
    verification: {
      command: persistedVerificationCommand, exitCode: 0,
      passed: 833, failed: null, skipped: null,
      logPath: review!.auditPath,
    },
  });
  // 同一 G2 命令、同一日志：顶层计数与所选 record 同源（833 而非 59+833=892）。
  expect(afterRestart?.verification.passed).toBe(833);
  expect(afterRestart?.verification.command).toBe(afterRestart?.g2?.verification[0]?.command);
  expect(afterRestart?.g2).toEqual(beforeRestart?.g2);
  await expect(readFile(afterRestart!.g2!.auditPath, 'utf8')).resolves.toContain('persisted verification');
  db.close();
});

test('G2 headCommit 在工作区回收后仍回填最终 WIP 提交，baseCommit 不变', async () => {
  const repo = await temp('stratix-result-g2-recycled-repo-');
  const dataDir = await temp('stratix-result-g2-recycled-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'g2-recycled@example.invalid');
  git(repo, 'config', 'user.name', 'G2 Recycled Result Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'old\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_g2_recycled', sourceCwd: repo, workspace: {
      retain: false,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'new\n', 'utf8');
  const review = await lease.reviewDelivery();
  expect(review?.audit.headCommit).toBe(lease.baseCommit);
  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  expect(settlement.retained).toBe(false);
  expect(settlement.headCommit).not.toBe(lease.baseCommit);
  expect(existsSync(lease.cwd)).toBe(false);

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_g2_recycled', status: 'completed', output: 'done', endedAt: 2 }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const result = await service.get('task_g2_recycled');

  expect(result).toMatchObject({
    workspace: {
      baseCommit: lease.baseCommit, headCommit: settlement.headCommit, wipCommit: settlement.headCommit,
    },
    g2: {
      baseCommit: lease.baseCommit, headCommit: settlement.headCommit, changes: ['tracked.txt'],
    },
    artifacts: { rescueDir: settlement.artifactDirectory },
  });
  expect(result?.g2?.headCommit).not.toBe(review!.audit.headCommit);
  await expect(readFile(path.join(settlement.artifactDirectory!, 'commit.txt'), 'utf8'))
    .resolves.toContain('chore(stratix): WIP task_g2_recycled');
  db.close();
});

test('referenceFiles 写入交付审计，结果信封单条与批量逐字段一致（除 goalPrompt）', async () => {
  const repo = await temp('stratix-result-reference-files-repo-');
  const dataDir = await temp('stratix-result-reference-files-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'reference-files@example.invalid');
  git(repo, 'config', 'user.name', 'Reference Files Result Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  const referenceFiles = [
    '/data/task-artifacts/task_reference/a.png',
    '/data/textures/b.webp',
  ] as const;
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_reference', sourceCwd: repo, referenceFiles,
    workspace: {
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  const review = await lease.reviewDelivery();
  expect(review?.audit.referenceFiles).toEqual(referenceFiles);
  const auditDocument = JSON.parse(await readFile(review!.auditPath, 'utf8')) as {
    referenceFiles?: readonly string[];
  };
  expect(auditDocument.referenceFiles).toEqual(referenceFiles);
  const [registryEntry] = await readTaskWorkspaceRegistry(dataDir);
  expect(registryEntry.referenceFiles).toEqual(referenceFiles);
  expect(registryEntry.deliveryAudit?.referenceFiles).toEqual(referenceFiles);

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_reference', status: 'completed', output: 'done', endedAt: 2 }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const single = await service.get('task_reference');
  const page = await service.list({ view: 'done' });
  const listed = page.tasks.find((item) => item.taskId === 'task_reference');

  expect(single).toMatchObject({ referenceFiles, g2: { referenceFiles } });
  expect(listed).toMatchObject({ referenceFiles, g2: { referenceFiles } });
  expect({ ...listed, goalPrompt: single?.goalPrompt }).toEqual(single);
  db.close();
});

test('零改动失败与显式空交付完成都投影 changedFileCount=0 和合同开关', async () => {
  const fixtures = [{
    taskId: 'task_empty_failed', status: 'failed', allowEmptyDelivery: false,
    output: '零改动交付：相对基线没有非空合并 diff', failureCode: 'zero_change',
  }, {
    taskId: 'task_empty_completed', status: 'completed', allowEmptyDelivery: true,
    output: '只读调研完成', failureCode: null,
  }] as const;

  for (const fixture of fixtures) {
    const repo = await temp(`stratix-result-${fixture.taskId}-repo-`);
    const dataDir = await temp(`stratix-result-${fixture.taskId}-data-`);
    git(repo, 'init');
    git(repo, 'config', 'user.email', 'empty@example.invalid');
    git(repo, 'config', 'user.name', 'Empty Result Test');
    await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
    git(repo, 'add', 'tracked.txt');
    git(repo, 'commit', '-m', 'base');
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    });
    const workspace = {
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
        allowEmptyDelivery: fixture.allowEmptyDelivery,
      },
    };
    const lease = await lifecycle.prepare({ taskId: fixture.taskId, sourceCwd: repo, workspace });
    const review = await lease.reviewDelivery();
    expect(review?.audit.changes).toEqual([]);
    await lease.settle({ outcome: fixture.status, sessionLog: '{"type":"done"}\n' });

    const db = new Database(path.join(dataDir, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    upsertTask(db, task({
      id: fixture.taskId, status: fixture.status, output: fixture.output, endedAt: 2,
    }));
    const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
    const result = await service.get(fixture.taskId);
    expect(result).toMatchObject({
      status: fixture.status,
      failureCode: fixture.failureCode,
      changedFileCount: 0,
      allowEmptyDelivery: fixture.allowEmptyDelivery,
      changes: { files: [], untracked: [] },
    });
    db.close();
  }
});

test('G2 失败优先选择不变：顶层计数只取所选 record 自己的日志，最后一条成功日志不串数', async () => {
  const repo = await temp('stratix-result-priority-repo-');
  const dataDir = await temp('stratix-result-priority-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'priority@example.invalid');
  git(repo, 'config', 'user.name', 'Priority Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'old\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  const failedCommand = 'node -e "console.error(\'Tests: 2 failed, 3 passed, 5 total\'); process.exit(1)"';
  const jestCommand =
    'node -e "console.log(\'Test Suites: 59 passed, 59 total\'); console.log(\'Tests:       833 passed, 833 total\')"';
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_priority', sourceCwd: repo, workspace: {
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: [failedCommand, jestCommand],
      },
    },
  });
  const review = await lease.reviewDelivery();
  expect(review?.status).toBe('failed');
  expect(review?.failureCode).toBe('verification_failed');
  await lease.settle({ outcome: 'failed', sessionLog: '{"type":"completed"}\n' });

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_priority', status: 'failed', output: '交付验证失败：exit=1', endedAt: 2 }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const result = await service.get('task_priority');
  expect(result).toMatchObject({
    status: 'failed',
    verification: {
      command: failedCommand, exitCode: 1,
      passed: 3, failed: 2, skipped: null,
      logPath: review!.auditPath,
    },
    g2: {
      status: 'failed', failureCode: 'verification_failed',
      verification: [
        { command: failedCommand, exitCode: 1, stdout: '', stderr: 'Tests: 2 failed, 3 passed, 5 total\n' },
        { command: jestCommand, exitCode: 0, stdout: 'Test Suites: 59 passed, 59 total\nTests:       833 passed, 833 total\n' },
        { command: expect.stringMatching(/^git diff --check /), kind: 'builtin-whitespace', exitCode: 0 },
      ],
    },
  });
  // 失败 record 排在第一条：顶层计数来自它自己的日志（passed=3/failed=2），
  // 而不是"最后一条"成功日志里的 833 —— 选择语义与计数同源性同时被钉住。
  expect(result?.verification.passed).toBe(3);
  expect(result?.verification.failed).toBe(2);
  db.close();
});

test('G2 失败文案投影稳定 failureCode', () => {
  expect(taskFailureCode(task({ id: 'scope', status: 'failed', output: '写范围越界：src/no.ts' }))).toBe('write_scope_violation');
  expect(taskFailureCode(task({ id: 'verify', status: 'failed', output: '交付验证失败：exit=1' }))).toBe('verification_failed');
  expect(taskFailureCode(task({ id: 'evidence', status: 'failed', output: '交付证据不完整：missing' }))).toBe('delivery_evidence_incomplete');
  expect(taskFailureCode(task({ id: 'zero', status: 'failed', output: '零改动交付：没有非空合并 diff' }))).toBe('zero_change');
  expect(taskFailureCode(task({
    id: 'turn-end', status: 'failed', output: '回合提前结束：worker 无提交无报告，CLI 正常回执',
  }))).toBe('turn_ended_without_delivery');
});

test('自循环审计进入同一结果信封：worktree/diff/真实验证/轮次与副驾合并确认可回看', async () => {
  const dataDir = await temp('stratix-result-eval-');
  const cwd = path.join(dataDir, 'worktree');
  const auditDir = path.join(dataDir, 'eval-optimize-loops');
  await mkdir(auditDir, { recursive: true });
  await writeFile(path.join(auditDir, 'eval_result.json'), '{"audit":true}\n');
  const evaluation: EvalOptimizeLoopState = {
    version: 1, loopId: 'eval_result', taskId: 'task_eval', prompt: 'fix',
    implementerId: 'worker', reviewerId: 'reviewer',
    workspace: { cwd, branch: 'stratix/task_eval', baseCommit: 'a'.repeat(40) },
    verificationCommands: ['npm test'], status: 'completed', currentAttempt: 1, maxAttempts: 3,
    createdAt: 1, updatedAt: 2, endedAt: 2,
    budget: { timeoutMs: 1000, deadlineAt: 1001, maxOutputEvents: 4, usedOutputEvents: 2, maxCostUnits: null, usedCostUnits: 0 },
    attempts: [{
      attempt: 1, status: 'passed', startedAt: 1, endedAt: 2,
      implementation: { summary: 'fixed', claimedCompleted: true, usage: { outputEvents: 1 } },
      verification: [{ command: 'npm test', status: 'passed', exitCode: 0, timedOut: false, durationMs: 5, stdout: 'Tests: 3 passed, 0 failed', stderr: '' }],
      diff: {
        baseCommit: 'a'.repeat(40), headCommit: 'b'.repeat(40), patch: 'diff --git a/a.ts b/a.ts', truncated: false,
        changes: { files: [{ path: 'a.ts', added: 2, removed: 1 }], untracked: [] },
      },
      review: { reviewerId: 'reviewer', decision: 'pass', effectiveDecision: 'pass', summary: 'verified', differences: [], usage: { outputEvents: 1 } },
      failureReason: null, reworkPrompt: null,
    }],
    humanAction: null,
    instanceId: 'wsp_a',
    driverAction: null,
    confirmations: [{
      driverId: 'ui-copilot', decision: 'approve_merge', summary: '证据充分，授权合并',
      reason: 'merge_confirmation', decidedAt: 2,
    }],
    audit: [],
  };
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_eval', status: 'completed', output: 'agent claimed done', endedAt: 2 }));
  const service = createNodeTaskResultService({
    db, dataDir, store: createStore(),
    evaluationLoops: {
      get: (loopId) => loopId === evaluation.loopId ? evaluation : null,
      getForTask: (taskId) => taskId === evaluation.taskId ? evaluation : null,
      list: () => [evaluation],
    },
  });
  const envelope = await service.get('task_eval');
  expect(envelope).toMatchObject({
    workspace: { path: cwd, branch: 'stratix/task_eval', headCommit: 'b'.repeat(40) },
    changes: { files: [{ path: 'a.ts', added: 2, removed: 1 }] },
    verification: { command: 'npm test', exitCode: 0, passed: 3, failed: 0, logPath: path.join(auditDir, 'eval_result.json') },
    evaluation: {
      loopId: 'eval_result', status: 'completed', implementerId: 'worker', reviewerId: 'reviewer',
      attempts: [{ verification: [{ exitCode: 0 }], review: { effectiveDecision: 'pass' } }],
      humanAction: null,
      driverAction: null,
      confirmations: [{ driverId: 'ui-copilot', decision: 'approve_merge', reason: 'merge_confirmation' }],
    },
  });
  db.close();
});

test('批量 HTTP 按状态与实例过滤，keyset 游标翻页无重漏且防串视图', async () => {
  const dataDir = await temp('stratix-result-list-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  const rows = [
    task({ id: 'task_a1', status: 'completed', output: 'ok', createdAt: 100, endedAt: 500, driver: 'xunji:main' }),
    task({ id: 'task_a2', status: 'completed', output: 'ok', createdAt: 200, endedAt: 400, driver: 'xunji:main' }),
    task({ id: 'task_a3', status: 'completed', output: 'ok', createdAt: 300, endedAt: 300, driver: 'ui-copilot' }),
    task({ id: 'task_b1', status: 'completed', output: 'ok', createdAt: 400, endedAt: 600, instanceId: 'wsp_b' }),
    task({ id: 'task_running', status: 'running', createdAt: 500, startedAt: 700 }),
    task({ id: 'task_failed', status: 'failed', output: '空闲超时：没有输出', createdAt: 600, endedAt: 800 }),
  ];
  rows.forEach((row) => upsertTask(db, row));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const app = express();
  app.use('/api/tasks', createTaskResultRoutes(service));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks`;
  try {
    const firstResponse = await fetch(`${base}?view=done&instance=wsp_a&limit=2`);
    const first = await firstResponse.json() as { data: { tasks: Array<{ taskId: string }>; nextCursor: string } };
    expect(firstResponse.status).toBe(200);
    expect(first.data.tasks.map((item) => item.taskId)).toEqual(['task_a1', 'task_a2']);
    const second = await (await fetch(
      `${base}?view=done&instance=wsp_a&limit=2&cursor=${encodeURIComponent(first.data.nextCursor)}`,
    )).json() as { data: { tasks: Array<{ taskId: string }>; nextCursor: string | null } };
    expect(second.data.tasks.map((item) => item.taskId)).toEqual(['task_a3']);
    expect(second.data.nextCursor).toBeNull();
    expect([...first.data.tasks, ...second.data.tasks].map((item) => item.taskId)).not.toContain('task_b1');
    expect((await service.get('task_a1'))?.driver).toBe('xunji:main');
    const byDriver = await (await fetch(
      `${base}?view=done&instance=wsp_a&driver=${encodeURIComponent('xunji:main')}`,
    )).json() as { data: { tasks: Array<{ taskId: string; driver: string }> } };
    expect(byDriver.data.tasks.map((item) => item.taskId)).toEqual(['task_a1', 'task_a2']);
    expect(byDriver.data.tasks.every((item) => item.driver === 'xunji:main')).toBe(true);

    const active = await (await fetch(`${base}?view=active&instance=wsp_a`)).json() as {
      data: { tasks: Array<{ taskId: string }> };
    };
    expect(active.data.tasks.map((item) => item.taskId)).toEqual(['task_running']);
    const failed = await service.get('task_failed');
    expect(failed).toMatchObject({ status: 'failed', failureCode: 'idle_timeout' });
    const mismatch = await fetch(
      `${base}?view=active&instance=wsp_a&cursor=${encodeURIComponent(first.data.nextCursor)}`,
    );
    expect(mismatch.status).toBe(400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

test('wait 在 core 真实终态到来时立即返回；预算耗尽只报 timedOut，不改任务相位', async () => {
  const dataDir = await temp('stratix-result-wait-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_wait' }));
  const store = createStore({
    // 库行 → core 任务视图（task-214 起两条形状不同：成果物在库里是 JSON 串、在契约面是结构化对象）。
    tasks: [toCharacterTask(task({ id: 'task_wait' }))],
    characters: [{ id: 'ch_1', name: 'One', persona: '', level: 1, experience: 0 }],
  });
  const manager = createTaskManager({ store, now: () => 2000 });
  const service = createNodeTaskResultService({ db, dataDir, store });
  const started = Date.now();
  const waiting = service.wait('task_wait', 2000);
  setTimeout(() => {
    manager.startTask('task_wait');
    manager.completeTask('task_wait', 'done');
  }, 20);
  const completed = await waiting;
  expect(completed).toMatchObject({ timedOut: false, result: { taskId: 'task_wait', status: 'completed' } });
  expect(Date.now() - started).toBeLessThan(1000);

  upsertTask(db, task({ id: 'task_timeout' }));
  store.setState((state) => ({
    ...state,
    tasks: [...(state.tasks ?? []), toCharacterTask(task({ id: 'task_timeout' }))],
  }));
  const timeout = await service.wait('task_timeout', 20);
  expect(timeout).toMatchObject({ timedOut: true, result: { status: 'queued' } });
  expect(store.getState().tasks?.find((item) => item.id === 'task_timeout')?.status).toBe('queued');
  db.close();
});

test('countTerminal：数的是任务库里的终态条数；读抛错 ⇒ 回 null（不编 0）', async () => {
  const dataDir = await temp('stratix-result-count-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_c1', status: 'completed', output: 'ok', endedAt: 2 }));
  upsertTask(db, task({ id: 'task_c2', status: 'failed', output: 'boom', endedAt: 3 }));
  upsertTask(db, task({ id: 'task_c3', status: 'cancelled', output: 'stopped', endedAt: 4 }));
  upsertTask(db, task({ id: 'task_c4', status: 'running' }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  // 终态三条（completed/failed/cancelled），running 不算。
  expect(await service.countTerminal?.()).toBe(3);
  db.close();

  // 库读不出来 ⇒ null（不编 0，也不把错误往上抛）。
  const broken = {
    prepare: () => { throw new Error('库读不出来'); },
    exec: () => { throw new Error('库读不出来'); },
  } as unknown as SqliteDatabaseLike;
  const brokenService = createNodeTaskResultService({
    db: broken, dataDir, store: createStore(),
  });
  expect(await brokenService.countTerminal?.()).toBeNull();
});

test('idempotency_key 有 SQLite 唯一约束且可反查首次 task id', async () => {
  const dataDir = await temp('stratix-result-key-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  upsertTask(db, task({ id: 'task_first', idempotencyKey: 'dispatch-1' }));
  expect(loadTaskByIdempotencyKey(db, 'dispatch-1')?.id).toBe('task_first');
  expect(() => upsertTask(db, task({ id: 'task_second', idempotencyKey: 'dispatch-1' }))).toThrow(/UNIQUE/);
  expect(loadTaskByIdempotencyKey(db, 'dispatch-1')?.id).toBe('task_first');
  db.close();
});

test('信封带出目标标题与起止时间；批量视图带标题与时间但不带需求全文', async () => {
  const dataDir = await temp('stratix-result-goal-');
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  const prompt = '## 目标：补齐看板单测\n正文另起一行';
  upsertTask(db, task({
    id: 'task_goal', status: 'completed', output: 'worker 自述 16:10–16:30', prompt,
    createdAt: 100, startedAt: 200, endedAt: 300,
  }));
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const app = express();
  app.use('/api/tasks', createTaskResultRoutes(service));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks`;
  try {
    // 单条读口：目标标题按包里的规则推导，起止时间与需求全文都如实带出。
    const singleResponse = await fetch(`${base}/task_goal/result`);
    const single = await singleResponse.json() as { data: TaskResultEnvelope };
    expect(singleResponse.status).toBe(200);
    expect(single.data.goalTitle).toBe(deriveGoalTitle(prompt));
    expect(single.data.goalTitle).toBe('目标：补齐看板单测');
    expect(single.data.createdAt).toBe(100);
    expect(single.data.startedAt).toBe(200);
    expect(single.data.endedAt).toBe(300);
    expect(single.data.timing).toEqual({
      queuedAt: 100, startedAt: 200, completedAt: 300, durationMs: 100,
    });
    expect(single.data.goalPrompt).toBe(prompt);

    // 批量视图：带标题与三个时间，但**不带**需求全文（字段不出现，不是 undefined 占位）。
    const batch = await (await fetch(`${base}?view=done`)).json() as {
      data: { tasks: Array<Record<string, unknown>> };
    };
    const item = batch.data.tasks[0]!;
    expect(item.taskId).toBe('task_goal');
    expect(item.goalTitle).toBe('目标：补齐看板单测');
    expect(item.createdAt).toBe(100);
    expect(item.startedAt).toBe(200);
    expect(item.endedAt).toBe(300);
    expect(item.timing).toEqual({
      queuedAt: 100, startedAt: 200, completedAt: 300, durationMs: 100,
    });
    expect('goalPrompt' in item).toBe(false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});
