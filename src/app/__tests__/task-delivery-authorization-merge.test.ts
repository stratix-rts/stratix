/**
 * 缺陷一复现：结算前已受理的补授权进不了交付核对合同快照（@since task_1798292085197_5）。
 *
 * 现场（task_1798285067365_129 · mission_1798291092021_169）：
 *   运行中父会话经 `stratix_task_steer` 给 `docs/MCP-SPEC.md` 补授权 —— 审计落账
 *   （`path-authorizations.jsonl`）与墙钟续期都正常；但 settle 生成的交付核对合同快照
 *   `delivery.json` 的 allowedPaths 只含更早那笔授权 ⇒ 核对判 write_scope_violation
 *   ⇒ 一单全绿的交付被判死 ⇒ 编组任务连坐 cancelled。
 *
 * 本套件钉住修面后的口径：
 *   ① 账上已受理的增量授权 ⇒ 交付核对**不误报** write_scope_violation（放行）；
 *   ② 账上**没有**这笔授权 ⇒ 照旧判越界（门禁不放宽）；
 *   ③ 账上授权了但落在 forbiddenPaths 里 ⇒ 照旧判越界（forbidden 仍优先）；
 *   ④ 补授权既放行也入册：收尾 WIP 快照把补授权进来的文件**收进交付**（否则
 *      「门禁放行但文件不在交付里」= 换个形状的丢件）。
 *
 * why 直接用租约（而不是整套 task-service 装配）：交付核对（reviewDelivery）就是
 *   G2 交付门禁的执行器，缺陷就发生在「合同快照取哪份」这一层；用租约能把这条链
 *   单独钉住，不必把执行环、传输层一起拖进来。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createTaskPathAuthorizationService } from '../../stratix-gateway/service/task-path-authorization';
import { createStore } from '../../core/store';
import type { CharacterTask } from '../../core/types';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { createNodeTaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle-node';

const temps: string[] = [];

afterAll(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-auth-merge-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'auth-merge@example.invalid');
  git(repo, 'config', 'user.name', 'Auth Merge');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
  // tracked.txt 在合同内；outside.txt / earlier.txt 已入基点但**不在合同内**（= 表外文件）。
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await writeFile(path.join(repo, 'outside.txt'), 'base\n', 'utf8');
  await writeFile(path.join(repo, 'earlier.txt'), 'base\n', 'utf8');
  git(repo, 'add', '.gitignore', 'tracked.txt', 'outside.txt', 'earlier.txt');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

/**
 * 写一条「已受理的补授权」审计行 —— 形状逐字对齐组合根写的那份
 * （`src/stratix-gateway/service/task-path-authorization.ts`）。
 *
 * why 直接写账而不是调授权服务：缺陷的现场形状就是「**账上有、合同快照上没有**」。
 * 走授权服务会把合同快照一并改掉 ⇒ 缺陷根本复现不出来。
 */
async function writeAcceptedAuthorization(
  dataDir: string,
  taskId: string,
  addedPaths: readonly string[],
): Promise<void> {
  const directory = path.join(dataDir, 'task-artifacts', taskId);
  await mkdir(directory, { recursive: true });
  const line = JSON.stringify({
    version: 1,
    taskId,
    at: 1_798_289_681_078,
    by: 'external:xunji',
    reason: 'MCP-SPEC 工具表属交付完整性的一部分，SPEC 漏授权，增量补该路由文件',
    addedPaths: [...addedPaths],
    allowedPaths: ['tracked.txt', ...addedPaths],
    forbiddenPaths: [],
    workspace: { path: '', branch: '', baseCommit: '' },
    previousG2: null,
    g2: null,
    timeoutRenewal: {
      status: 'skipped',
      code: 'not-running',
      addedMs: null,
      requestedMs: null,
      oldDeadlineAt: null,
      newDeadlineAt: null,
      clamped: false,
      message: null,
    },
  });
  await writeFile(path.join(directory, 'path-authorizations.jsonl'), `${line}\n`, 'utf8');
}

async function prepareLease(dataDir: string, repo: string, taskId: string, forbiddenPaths: readonly string[] = []) {
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: {
      baseRef: 'HEAD',
      branch: `agent/${taskId}`,
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [...forbiddenPaths],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  // worker 改了表外文件（**已跟踪**文件的改动 ⇒ 走 committed 腿：照旧该判越界）。
  await writeFile(path.join(lease.cwd, 'outside.txt'), 'worker delivery\n', 'utf8');
  return lease;
}

test('缺陷一：账上已受理的补授权 ⇒ 交付核对不误报 write_scope_violation（放行）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-data-');
  const taskId = 'task_auth_merge_granted';
  const lease = await prepareLease(dataDir, repo, taskId);

  // 运行中父会话补授权（受理事实已落账；合同快照此刻还没跟上 —— task_129 的现场形状）。
  await writeAcceptedAuthorization(dataDir, taskId, ['outside.txt']);

  const review = await lease.reviewDelivery();

  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(review!.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
  expect(review!.audit.writeScope.allowedPaths).toContain('outside.txt');
  // 落盘的合同快照同样含补授权（父会话复核看的就是这份文件）。
  const audit = JSON.parse(await readFile(review!.auditPath, 'utf8')) as {
    failureCode: string | null;
    writeScope: { allowedPaths: string[]; violations: string[] };
  };
  expect(audit.failureCode).toBeNull();
  expect(audit.writeScope.violations).toEqual([]);
  expect(audit.writeScope.allowedPaths).toContain('outside.txt');
});

test('对照：账上没有这笔授权 ⇒ 照旧判 write_scope_violation（门禁不放宽）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-control-data-');
  const taskId = 'task_auth_merge_control';
  const lease = await prepareLease(dataDir, repo, taskId);

  const review = await lease.reviewDelivery();

  expect(review).toMatchObject({ status: 'failed', failureCode: 'write_scope_violation' });
  expect(review!.audit.writeScope).toMatchObject({
    status: 'failed',
    violations: ['outside.txt'],
  });
});

test('forbidden 仍优先：账上授权的路径落在 forbiddenPaths 里 ⇒ 照旧判越界', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-forbidden-data-');
  const taskId = 'task_auth_merge_forbidden';
  const lease = await prepareLease(dataDir, repo, taskId, ['outside.txt']);

  await writeAcceptedAuthorization(dataDir, taskId, ['outside.txt']);

  const review = await lease.reviewDelivery();

  expect(review).toMatchObject({ status: 'failed', failureCode: 'write_scope_violation' });
  expect(review!.audit.writeScope.violations).toEqual(['outside.txt']);
});

test('坏行不当作授权：账里一行 JSON 坏了 ⇒ 那笔授权不算，门禁照旧判死', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-badline-data-');
  const taskId = 'task_auth_merge_badline';
  const lease = await prepareLease(dataDir, repo, taskId);

  const directory = path.join(dataDir, 'task-artifacts', taskId);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, 'path-authorizations.jsonl'),
    '{ 这行不是 JSON\n',
    'utf8',
  );

  const review = await lease.reviewDelivery();

  expect(review).toMatchObject({ status: 'failed', failureCode: 'write_scope_violation' });
  expect(review!.audit.writeScope.violations).toEqual(['outside.txt']);
});

test('既放行也入册：补授权进来的文件进收尾 WIP 快照（不进交付等于换个形状丢件）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-wip-data-');
  const taskId = 'task_auth_merge_wip';
  const lease = await prepareLease(dataDir, repo, taskId);

  await writeAcceptedAuthorization(dataDir, taskId, ['outside.txt']);

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.outOfScopeFiles ?? []).toEqual([]);
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toContain('outside.txt');
});

test('缺陷一（settle 后那一路）：failed 单补授权后的交付复验认账上已受理的前几笔增量', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-auth-merge-recheck-data-');
  const taskId = 'task_auth_merge_recheck';
  const lease = await prepareLease(dataDir, repo, taskId);
  // 运行中**更早**那笔补授权放行过 earlier.txt（账上有），但任务记录那份合同没跟上。
  await writeFile(path.join(lease.cwd, 'earlier.txt'), 'earlier delivery\n', 'utf8');
  await writeAcceptedAuthorization(dataDir, taskId, ['earlier.txt']);

  // 结算时的交付核对：earlier.txt 已被账上那笔补授权放行（租约层已并入生效合同），
  // outside.txt 还没 ⇒ 判越界（failed 单的前置条件）。
  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'failed', failureCode: 'write_scope_violation' });
  expect(review!.audit.writeScope.violations).toEqual(['outside.txt']);

  // 任务记录里那份合同**没跟上**前几笔补授权（= task_129 的现场形状）。
  const task: CharacterTask = {
    id: taskId,
    characterId: 'ch-1',
    prompt: 'failed 单补授权复验',
    status: 'failed',
    createdAt: 1,
    startedAt: 2,
    endedAt: 3,
    output: '',
    driver: 'external:mcp',
    workspace: {
      baseRef: 'HEAD',
      branch: `agent/${taskId}`,
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  };
  const store = createStore({ tasks: [task] });
  const authorization = createTaskPathAuthorizationService({
    dataDir,
    store,
    persistTask: () => undefined,
  });

  // 父会话给 outside.txt 补授权（failed 且失败码是 write_scope_violation ⇒ 可补授权）。
  const outcome = await authorization.authorize({
    taskId,
    allowedPaths: ['outside.txt'],
    reason: 'SPEC 漏授权补交',
    by: 'external:xunji',
  });
  if (!outcome.ok) throw new Error(`补授权未受理：${outcome.code}`);

  // 复验不误报：earlier.txt（前几笔补授权放行过）与 outside.txt（本笔放行）都在合同内。
  expect(outcome.g2).toMatchObject({ status: 'passed', failureCode: null, violations: [] });
  expect(outcome.allowedPaths).toEqual(expect.arrayContaining(['earlier.txt', 'outside.txt']));
});
