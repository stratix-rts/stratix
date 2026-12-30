import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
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
  // 写范围越界归因（@since task_1798039631194_26 · mission_1798039631194_26）：
  //   越界路径与**触发判罚的那组验收命令**钉在同一处，验尸按图索骥 —— 不用再翻
  //   writeScope.violations 和 verificationCommands 两处对账。
  expect(review!.audit).toMatchObject({
    writeScopeAttribution: {
      violations: ['outside.txt'],
      relatedVerificationCommands: ALL_COMMANDS,
    },
  });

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
  // R2 修面（task_1797829760952_20）：untracked 合同外文件改单列留痕、不再判死 ⇒
  // 本测试的「越界照判」改走 committed 腿（worker 自行提交越界）；untracked 形态由
  // 「验尸：WIP 上的 untracked 合同外文件单列」新测试守护。
  git(fixture.lease.cwd, 'add', 'outside.txt');
  git(fixture.lease.cwd, 'commit', '-m', 'worker committed out of scope');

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
  // 形状不变纪律（@since task_1798039631194_26）：归因键只在**确有越界**时出现，
  //   干净树（writeScope passed）不写 ⇒ 审计消费方零回归。
  expect(review!.audit).not.toHaveProperty('writeScopeAttribution');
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

test('脚手架临时目录豁免：scratch 内未跟踪文件不判越界，合同外其余路径照旧判死', async () => {
  // 越界组：合同内改动 + scratch 脚手架（含子目录）+ 合同外裸文件 ⇒ 只拒裸文件。
  const fixture = await makeFixture('task_scope_scratch', PASSING_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'compliant change\n', 'utf8');
  await mkdir(path.join(fixture.lease.cwd, '.stratix-scratch', 'probe'), { recursive: true });
  await writeFile(path.join(fixture.lease.cwd, '.stratix-scratch/probe/run.log'), 'scaffold\n', 'utf8');
  await writeFile(path.join(fixture.lease.cwd, 'foo.txt'), 'bare violation\n', 'utf8');
  // R2 修面（task_1797829760952_20）：untracked 合同外文件改单列不判死 ⇒
  // 「合同外裸文件照旧判死」改走 committed 腿；scratch 脚手架保持 untracked。
  git(fixture.lease.cwd, 'add', 'foo.txt');
  git(fixture.lease.cwd, 'commit', '-m', 'bare violation');

  const review = await fixture.lease.reviewDelivery();
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: {
      changes: ['.stratix-scratch/probe/run.log', 'allowed.txt', 'foo.txt'],
      writeScope: { status: 'failed', violations: ['foo.txt'] },
    },
  });
  expect(review!.audit).toMatchObject({ scratchExclusions: ['.stratix-scratch/probe/run.log'] });
  // committed 腿不单列；scratch 在枚举点剔除，也不进 observed_untracked。
  expect(review!.audit).not.toHaveProperty('observed_untracked');

  // 放行组（独立夹具；reviewDelivery 在 lease 上是幂等记忆的，不能二次调用）：
  // 只留 scratch + 合同内改动 ⇒ 通过，scratch 不进 changes、不送审。
  const cleanFixture = await makeFixture('task_scope_scratch_clean', PASSING_COMMANDS);
  await writeFile(path.join(cleanFixture.lease.cwd, 'allowed.txt'), 'compliant change\n', 'utf8');
  await mkdir(path.join(cleanFixture.lease.cwd, '.stratix-scratch'), { recursive: true });
  await writeFile(path.join(cleanFixture.lease.cwd, '.stratix-scratch/run.log'), 'scaffold\n', 'utf8');

  const cleanReview = await cleanFixture.lease.reviewDelivery();
  expect(cleanReview).toMatchObject({
    status: 'passed',
    failureCode: null,
    audit: { changes: ['.stratix-scratch/run.log', 'allowed.txt'] },
  });
  // 排除即留痕（两腿合并）：放行组也有 scratch 排除 ⇒ 照写 scratchExclusions 键，
  // 父会话复核时看得见豁免了什么；真正无 scratch 的树依旧不写该键（形状不变）。
  expect(cleanReview!.audit).toMatchObject({ scratchExclusions: ['.stratix-scratch/run.log'] });
  // 放行树不写越界归因键（形状不变纪律，同干净树用例）。
  expect(cleanReview!.audit).not.toHaveProperty('writeScopeAttribution');
});

/**
 * 偶发红自动复跑（mission_1796730330096_11 · P2）：合同命令首跑红 ⇒ 同环境自动复跑一次；
 * 复跑绿 ⇒ 任务照常 completed，但两次运行证据都留在交付审计里（父会话可查）。
 */
function flakyVerificationCommand(counterPath: string): string {
  const counter = JSON.stringify(counterPath);
  const code = [
    "const fs=require('fs');",
    `fs.appendFileSync(${counter},'x');`,
    `const n=fs.readFileSync(${counter},'utf8').length;`,
    'process.exit(n>1?0:1);',
  ].join('');
  return `node -e ${JSON.stringify(code)}`;
}

interface RerunRecord {
  readonly exitCode?: number;
  readonly rerun?: { readonly exitCode?: number };
}

test('合同命令偶发红：自动复跑一次；复跑绿 ⇒ 任务 completed，两次运行证据都进审计', async () => {
  const counterDir = await temp('stratix-flaky-counter-');
  const counterPath = path.join(counterDir, 'counter');
  const fixture = await makeFixture('task_scope_flaky_rerun', [flakyVerificationCommand(counterPath)]);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'allowed change\n', 'utf8');
  git(fixture.lease.cwd, 'add', '-A');
  git(fixture.lease.cwd, 'commit', '-m', 'compliant delivery');

  const review = await fixture.lease.reviewDelivery();
  expect(review?.status).toBe('passed');
  expect(review?.failureCode).toBeNull();

  // 复跑最多一次：命令总共跑了 2 次。
  expect((await readFile(counterPath, 'utf8')).length).toBe(2);

  const contractRecords = contractVerification(review!.audit.verification) as readonly RerunRecord[];
  expect(contractRecords).toHaveLength(1);
  // 首跑红（证据留着），判定取第二次（绿）。
  expect(contractRecords[0]?.exitCode).toBe(1);
  expect(contractRecords[0]?.rerun?.exitCode).toBe(0);

  await fixture.lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  const envelope = await readEnvelope(fixture, 'completed');
  expect(envelope?.status).toBe('completed');
  // 两次运行证据都随审计进信封。
  const envelopeRecords = contractVerification(envelope?.g2?.verification ?? []) as readonly RerunRecord[];
  expect(envelopeRecords[0]?.exitCode).toBe(1);
  expect(envelopeRecords[0]?.rerun?.exitCode).toBe(0);
});

test('G2 越界 untracked：判写范围违规（不再单列后放行），清单逐条点名', async () => {
  const fixture = await makeFixture('task_scope_untracked_envelope', PASSING_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'compliant change\n', 'utf8');
  // 范围外交接文件：保持 untracked（**不 add**）—— 越界未提交必须判失败
  // （@since task_1798636931699_8 · 事故 task_1798591671078_5：此前单列后放行 ⇒
  //   交付看着干净、实际货没进任何提交 ⇒ 空壳交付被当成完成）。
  await writeFile(path.join(fixture.lease.cwd, 'handoff-only.md'), 'not part of delivery\n', 'utf8');

  const review = await fixture.lease.reviewDelivery();
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: {
      changes: ['allowed.txt', 'handoff-only.md'],
      writeScope: { status: 'failed', violations: ['handoff-only.md'] },
    },
  });
  // 单列留痕仍在（父会话复核看得见留下了什么）；但**不再**因此放行。
  expect(review!.audit.observed_untracked).toEqual(['handoff-only.md']);
  // 不吞产物：文件仍在盘上，且**没有**被自动 git add。
  expect(existsSync(path.join(fixture.lease.cwd, 'handoff-only.md'))).toBe(true);
  expect(git(fixture.lease.cwd, 'diff', '--cached', '--name-only')).toBe('');

  const settlement = await fixture.lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
  // settlement：untracked 腿单列 outOfScopeUntracked（范围外交接保留语义不变）。
  expect(settlement.outOfScopeUntracked).toEqual(['handoff-only.md']);
  expect(settlement.outOfScopeFiles).toBeUndefined();

  const envelope = await readEnvelope(fixture, 'failed');
  expect(envelope?.status).toBe('failed');
  // 信封只投影计数（明细走 workspace / registry），且仅审计带键时才出现。
  expect(envelope?.g2?.observed_untracked).toBe(1);
  expect(envelope?.g2).toMatchObject({ observed_untracked: 1, failureCode: 'write_scope_violation' });
  expect(Object.keys(envelope?.g2 ?? {})).toEqual([
    'status', 'failureCode', 'baseCommit', 'headCommit', 'changes', 'verification', 'auditPath', 'observed_untracked',
  ]);
  // 明细走 envelope 顶层的 registry 投影（workspace 段类型由 packages/task-engine 拥有，保持最小面）。
  expect(envelope?.outOfScopeUntracked).toEqual(['handoff-only.md']);
});

test('验尸：WIP 上的越界 untracked 同样判写范围违规（不再单列后放行）', async () => {
  const fixture = await makeFixture('task_scope_untracked_pm', PASSING_COMMANDS);
  await writeFile(path.join(fixture.lease.cwd, 'allowed.txt'), 'uncommitted allowed\n', 'utf8');
  await writeFile(path.join(fixture.lease.cwd, 'handoff-only.md'), 'untracked handoff\n', 'utf8');

  const settlement = await fixture.lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
  // 现场保存提交非空（WIP 收了合同内 allowed.txt）⇒ 验尸门禁触发。
  expect(settlement.headCommit).not.toBe(fixture.baseCommit);
  const review = await fixture.lease.postMortem!();
  expect(review).toMatchObject({
    status: 'failed',
    failureCode: 'write_scope_violation',
    audit: {
      headCommit: settlement.headCommit,
      writeScope: { status: 'failed', violations: ['handoff-only.md'] },
    },
  });
  expect(review!.audit.observed_untracked).toEqual(['handoff-only.md']);

  const envelope = await readEnvelope(fixture, 'failed');
  // 没跑过 G2 ⇒ g2 仍是 null（验尸不许冒充 G2），验尸结果自带计数投影。
  expect(envelope?.g2).toBeNull();
  expect(envelope?.postMortem).toMatchObject({
    status: 'failed', failureCode: 'write_scope_violation', observed_untracked: 1,
  });
});
