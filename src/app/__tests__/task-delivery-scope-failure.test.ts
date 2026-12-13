import { execFileSync } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createStore } from '../../core/store';
import { Database } from '@/stratix-database/sqlite-adapter';
import {
  ensureCharacterTasksTable,
  upsertTask,
} from '../services/persistence/task-record-dao';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { createNodeTaskResultService } from '../services/task-result-node';
import type { TaskWorkspaceLease } from '../services/task-workspace-lifecycle';
import { createNodeTaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle-node';

const temps: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function nodeCommand(code: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(code)}`;
}

const ALL_COMMANDS = [
  nodeCommand("console.log('first command ran')"),
  nodeCommand("console.error('middle command failed'); process.exit(7)"),
  nodeCommand("console.log('last command still ran')"),
];

const PASSING_COMMANDS = [
  nodeCommand("console.log('clean first')"),
  nodeCommand("console.log('clean last')"),
];

function contractVerification<T>(records: readonly T[]): T[] {
  return records.filter((record) => {
    const kind = (record as { kind?: string }).kind;
    return kind === undefined || kind === 'contract';
  });
}

function expectBuiltinWhitespace(records: readonly unknown[]): void {
  expect(records.filter((record) => (record as { kind?: string }).kind === 'builtin-whitespace')).toEqual([
    expect.objectContaining({ kind: 'builtin-whitespace', locations: expect.any(Array) }),
  ]);
}

interface Fixture {
  readonly taskId: string;
  readonly dataDir: string;
  readonly baseCommit: string;
  readonly lease: TaskWorkspaceLease;
}

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

async function makeFixture(taskId: string, verificationCommands: readonly string[]): Promise<Fixture> {
  const repo = await temp('stratix-scope-postmortem-repo-');
  const dataDir = await temp('stratix-scope-postmortem-data-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'scope-postmortem@example.invalid');
  git(repo, 'config', 'user.name', 'Scope Post Mortem Test');
  await writeFile(path.join(repo, 'allowed.txt'), 'base\n', 'utf8');
  git(repo, 'add', 'allowed.txt');
  git(repo, 'commit', '-m', 'base');
  const baseCommit = git(repo, 'rev-parse', 'HEAD');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: {
      branch: `stratix/${taskId}`,
      retain: true,
      delivery: {
        allowedPaths: ['allowed.txt'],
        forbiddenPaths: [],
        verificationCommands,
      },
    },
  });
  return { taskId, dataDir, baseCommit, lease };
}

async function readEnvelope(fixture: Fixture, status: 'completed' | 'failed') {
  const db = new Database(path.join(fixture.dataDir, 'tasks.sqlite'));
  await db.initialize();
  try {
    ensureCharacterTasksTable(db);
    upsertTask(db, {
      id: fixture.taskId,
      characterId: 'ch_scope',
      prompt: '写范围失败仍保留全部验收证据',
      status,
      output: status === 'failed' ? '写范围越界：outside.txt' : 'done',
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
      instanceId: 'wsp_sandbox',
    });
    return await createNodeTaskResultService({ db, dataDir: fixture.dataDir, store: createStore() })
      .get(fixture.taskId);
  } finally {
    db.close();
  }
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('worker 自行提交且越界：任务仍 failed，全部合同命令逐条进入结果信封并带退出码与日志路径', async () => {
  const fixture = await makeFixture('task_scope_committed', ALL_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'allowed change\n', 'utf8');
  await writeFile(path.join(fixture.lease.cwd, 'outside.txt'), 'scope violation\n', 'utf8');
  git(fixture.lease.cwd, 'add', '-A');
  git(fixture.lease.cwd, 'commit', '-m', 'worker delivery');
  const workerHead = git(fixture.lease.cwd, 'rev-parse', 'HEAD');

  const review = await fixture.lease.reviewDelivery();
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: {
      headCommit: workerHead,
      changes: ['allowed.txt', 'outside.txt'],
      writeScope: { status: 'failed', violations: ['outside.txt'] },
    },
  });
  expect(contractVerification(review!.audit.verification).map((record) => record.exitCode)).toEqual([0, 7, 0]);
  expectBuiltinWhitespace(review!.audit.verification);
  expect(review!.audit).not.toHaveProperty('typeCouplingSweep');

  const settlement = await fixture.lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
  expect(settlement.headCommit).toBe(workerHead);
  const envelope = await readEnvelope(fixture, 'failed');
  expect(envelope).toMatchObject({
    status: 'failed',
    workspace: { headCommit: workerHead, wipCommit: null },
    g2: {
      status: 'failed',
      failureCode: 'write_scope_violation',
      headCommit: workerHead,
      auditPath: review!.auditPath,
    },
  });
  expect(envelope?.g2?.verification).toEqual(review!.audit.verification);
  expect(envelope?.g2?.verification.map((record) => record.exitCode)).toEqual([0, 7, 0, 0]);
  for (const record of envelope?.g2?.verification ?? []) {
    expect(record).toMatchObject({ cwd: fixture.lease.cwd, logPath: review!.auditPath });
  }
  const persisted = JSON.parse(await readFile(review!.auditPath, 'utf8')) as { verification: unknown };
  expect(persisted.verification).toEqual(envelope?.g2?.verification);
});

test('G2 提交头为空时走现场保存提交：postMortem 对 WIP 全量执行并落结果信封', async () => {
  const fixture = await makeFixture('task_scope_wip', ALL_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'uncommitted allowed\n', 'utf8');
  await writeFile(path.join(fixture.lease.cwd, 'outside.txt'), 'uncommitted violation\n', 'utf8');

  const settlement = await fixture.lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
  expect(settlement.headCommit).not.toBe(fixture.baseCommit);
  expect(git(fixture.lease.cwd, 'show', '-s', '--format=%s', 'HEAD'))
    .toBe(`chore(stratix): WIP ${fixture.taskId}`);
  const review = await fixture.lease.postMortem!();
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: { headCommit: settlement.headCommit },
  });
  expect(contractVerification(review!.audit.verification).map((record) => record.exitCode)).toEqual([0, 7, 0]);
  expectBuiltinWhitespace(review!.audit.verification);
  expect(review!.audit).not.toHaveProperty('typeCouplingSweep');

  const envelope = await readEnvelope(fixture, 'failed');
  expect(envelope?.g2).toBeNull();
  expect(envelope).toMatchObject({
    status: 'failed',
    workspace: { headCommit: settlement.headCommit, wipCommit: settlement.headCommit },
    postMortem: {
      status: 'failed',
      failureCode: 'write_scope_violation',
      headCommit: settlement.headCommit,
      auditPath: review!.auditPath,
    },
  });
  expect(envelope?.postMortem?.verification).toEqual(review!.audit.verification);
  expect(envelope?.postMortem?.verification.map((record) => record.exitCode)).toEqual([0, 7, 0, 0]);
  for (const record of envelope?.postMortem?.verification ?? []) {
    expect(record).toMatchObject({ cwd: fixture.lease.cwd, logPath: review!.auditPath });
  }
});

test('干净且合规的树行为与信封形状不变：不补失败专用字段，不触发类型耦合扫', async () => {
  const fixture = await makeFixture('task_scope_clean', PASSING_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'clean compliant change\n', 'utf8');
  git(fixture.lease.cwd, 'add', 'allowed.txt');
  git(fixture.lease.cwd, 'commit', '-m', 'compliant delivery');
  const workerHead = git(fixture.lease.cwd, 'rev-parse', 'HEAD');

  const review = await fixture.lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(Object.keys(review!.audit)).toEqual([
    'version', 'taskId', 'status', 'failureCode', 'baseCommit', 'headCommit', 'changes',
    'verificationCommands', 'verification', 'writeScope', 'auditPath', 'startedAt', 'endedAt',
  ]);
  expect(contractVerification(review!.audit.verification)).toHaveLength(2);
  for (const record of contractVerification(review!.audit.verification)) {
    expect(Object.keys(record)).toEqual([
      'command', 'cwd', 'exitCode', 'timedOut', 'durationMs', 'stdout', 'stderr',
    ]);
    expect(record).not.toHaveProperty('logPath');
    expect(record).not.toHaveProperty('kind');
  }
  expectBuiltinWhitespace(review!.audit.verification);

  await fixture.lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  const envelope = await readEnvelope(fixture, 'completed');
  expect(envelope?.status).toBe('completed');
  expect(Object.keys(envelope?.g2 ?? {})).toEqual([
    'status', 'failureCode', 'baseCommit', 'headCommit', 'changes', 'verification', 'auditPath',
  ]);
  expect(envelope?.g2).toMatchObject({ headCommit: workerHead, changes: ['allowed.txt'] });
  expect(envelope?.g2?.verification).toEqual(review!.audit.verification);
  expect(envelope?.postMortem).toBeNull();
});
