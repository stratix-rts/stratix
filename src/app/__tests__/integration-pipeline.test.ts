/** task_167：真实 git 仓库里的串行受控集成管线验收。 */

import { execFileSync, spawnSync } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeIntegrationPipeline } from '../services/integration-pipeline-node';
import type { IntegrationPipelineInput, IntegrationPipelineReport } from '../services/integration-pipeline';

const temps: string[] = [];
let sequence = 0;

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-integration-repo-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'integration-test@example.invalid');
  git(repo, 'config', 'user.name', 'Integration Test');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
  await writeFile(path.join(repo, 'shared.txt'), 'base\n', 'utf8');
  git(repo, 'add', '.gitignore', 'shared.txt');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

async function branchWithChange(
  repo: string,
  branch: string,
  file: string,
  content: string
): Promise<void> {
  git(repo, 'checkout', '-b', branch, 'main');
  await writeFile(path.join(repo, file), content, 'utf8');
  git(repo, 'add', file);
  git(repo, 'commit', '-m', `change ${branch}`);
  git(repo, 'checkout', 'main');
}

async function runPipeline(
  repo: string,
  dataDir: string,
  branches: readonly string[],
  testCommands: readonly string[],
  conflictResolutions?: IntegrationPipelineInput['conflictResolutions']
): Promise<IntegrationPipelineReport> {
  return createNodeIntegrationPipeline({ testTimeoutMs: 10_000 }).run({
    integrationId: `acceptance-${++sequence}`,
    sourceCwd: repo,
    dataDir,
    baseRef: 'main',
    branches,
    testCommands,
    ...(conflictResolutions ? { conflictResolutions } : {}),
  });
}

function nodeCommand(source: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(source)}`;
}

function expectMainUnchanged(repo: string, head: string, status: string): void {
  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(git(repo, 'status', '--porcelain=v1', '--untracked-files=all')).toBe(status);
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('两个分支改同一文件：第二个冲突立即停住，abort 后无 MERGE_HEAD/半成品提交，测试不运行', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-integration-data-');
  await branchWithChange(repo, 'task/one', 'shared.txt', 'from one\n');
  await branchWithChange(repo, 'task/two', 'shared.txt', 'from two\n');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain=v1', '--untracked-files=all');

  const report = await runPipeline(repo, dataDir, ['task/one', 'task/two'], [
    nodeCommand("throw new Error('冲突后不得运行测试')"),
  ]);

  expect(report.status).toBe('conflict');
  expect(report.merges.map((merge) => merge.status)).toEqual(['merged', 'conflict']);
  expect(report.merges[1].conflictFiles).toEqual(['shared.txt']);
  expect(report.merges[1].resolution).toContain('git merge --abort 已复核');
  expect(report.merges[1].headAfter).toBe(report.merges[1].headBefore);
  expect(report.tests).toHaveLength(0);
  expect(report.sourceUnchanged).toBe(true);
  expect(git(report.worktree, 'status', '--porcelain=v1', '--untracked-files=all')).toBe('');
  expect(git(report.worktree, 'rev-parse', 'HEAD').trim()).toBe(report.merges[0].headAfter);
  expect(git(report.worktree, 'show', 'HEAD:shared.txt')).toBe('from one\n');
  expect(spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], {
    cwd: report.worktree, encoding: 'utf8',
  }).status).not.toBe(0);
  // 冲突分支没有产生 merge commit；只有前序完整的 --no-ff 提交保留作审计。
  expect(git(report.worktree, 'rev-list', '--count', 'HEAD').trim()).toBe('3');

  const markdown = await readFile(report.reportMarkdownPath, 'utf8');
  expect(markdown).toContain('冲突点：shared.txt');
  expect(markdown).toContain('未提供完整显式解决方式');
  expect(markdown).toContain('（未执行；合并段未全部成功或入口提前失败）');
  const json = JSON.parse(await readFile(report.reportJsonPath, 'utf8')) as IntegrationPipelineReport;
  expect(json.status).toBe('conflict');
  expectMainUnchanged(repo, mainHead, mainStatus);
});

test('无冲突：按声明顺序自动合并两条分支，测试读取合并结果并留下真实 stdout 证据', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-integration-data-');
  await branchWithChange(repo, 'task/one', 'one.txt', 'one\n');
  await branchWithChange(repo, 'task/two', 'two.txt', 'two\n');
  // 非空主工作区同样只能读：本地未跟踪文件不能被集成入口清理、提交或移动。
  await writeFile(path.join(repo, 'local.untracked'), 'keep me\n', 'utf8');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain=v1', '--untracked-files=all');
  expect(mainStatus).toContain('local.untracked');
  const command = nodeCommand(
    "const fs=require('fs');" +
    "if(fs.readFileSync('one.txt','utf8')!=='one\\n')throw new Error('one missing');" +
    "if(fs.readFileSync('two.txt','utf8')!=='two\\n')throw new Error('two missing');" +
    "console.log('integration tests: 2 files verified');"
  );

  const report = await runPipeline(repo, dataDir, ['task/one', 'task/two'], [command]);

  expect(report.status).toBe('succeeded');
  expect(report.merges.map((merge) => merge.branch)).toEqual(['task/one', 'task/two']);
  expect(report.merges.every((merge) => merge.status === 'merged')).toBe(true);
  expect(report.tests).toHaveLength(1);
  expect(report.tests[0]).toMatchObject({ status: 'passed', exitCode: 0, timedOut: false });
  expect(report.tests[0].stdout).toContain('integration tests: 2 files verified');
  expect(git(report.worktree, 'branch', '--show-current').trim()).toBe(report.integrationBranch);
  expect(git(report.worktree, 'rev-list', '--count', 'HEAD').trim()).toBe('5');
  expect(report.headCommit).not.toBe(mainHead);
  expect(report.sourceUnchanged).toBe(true);
  const markdown = await readFile(report.reportMarkdownPath, 'utf8');
  expect(markdown).toContain('integration tests: 2 files verified');
  expect(markdown).toContain('主检出保持不变：是');
  expectMainUnchanged(repo, mainHead, mainStatus);
  await expect(readFile(path.join(repo, 'local.untracked'), 'utf8')).resolves.toBe('keep me\n');
});

test('集成测试失败：如实返回 exit code/输出，不执行后续测试，也不推进主检出', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-integration-data-');
  await branchWithChange(repo, 'task/one', 'one.txt', 'one\n');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain=v1', '--untracked-files=all');

  const report = await runPipeline(repo, dataDir, ['task/one'], [
    nodeCommand("console.error('integration boom');process.exit(7)"),
    nodeCommand("throw new Error('失败后不得继续')"),
  ]);

  expect(report.status).toBe('test_failed');
  expect(report.merges.map((merge) => merge.status)).toEqual(['merged']);
  expect(report.tests).toHaveLength(1);
  expect(report.tests[0]).toMatchObject({ status: 'failed', exitCode: 7 });
  expect(report.tests[0].stderr).toContain('integration boom');
  expect(report.remainingRisks.join('\n')).toContain('不得合入目标分支');
  expect(report.sourceUnchanged).toBe(true);
  expectMainUnchanged(repo, mainHead, mainStatus);
});

test('同一 dataDir 的第二个进程在锁持有期间失败，不能并行进入合并段', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-integration-data-');
  await branchWithChange(repo, 'task/one', 'one.txt', 'one\n');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain=v1', '--untracked-files=all');
  const firstPromise = runPipeline(repo, dataDir, ['task/one'], [
    nodeCommand("setTimeout(()=>console.log('first finished'),300)"),
  ]);
  let locked = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await readFile(path.join(dataDir, 'integration-pipeline.lock', 'owner.json'), 'utf8');
      locked = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  expect(locked).toBe(true);

  const second = await runPipeline(repo, dataDir, ['task/one'], [nodeCommand("console.log('second')")]);
  expect(second.status).toBe('failed');
  expect(second.errors.join('\n')).toContain('集成管线已被其他进程占用');
  expect(second.tests).toHaveLength(0);
  expect(second.merges[0].status).toBe('skipped');
  const first = await firstPromise;
  expect(first.status).toBe('succeeded');
  expect(first.tests[0].stdout).toContain('first finished');
  expectMainUnchanged(repo, mainHead, mainStatus);
});

test('显式逐文件 theirs 解决：生成完整 merge commit，随后运行集成测试并记录解决方式', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-integration-data-');
  await branchWithChange(repo, 'task/one', 'shared.txt', 'from one\n');
  await branchWithChange(repo, 'task/two', 'shared.txt', 'from two\n');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain=v1', '--untracked-files=all');
  const command = nodeCommand(
    "const fs=require('fs');if(fs.readFileSync('shared.txt','utf8')!=='from two\\n')" +
    "throw new Error('theirs resolution missing');console.log('resolved content verified');"
  );

  const report = await runPipeline(
    repo, dataDir, ['task/one', 'task/two'], [command], { 'shared.txt': 'theirs' }
  );

  expect(report.status).toBe('succeeded');
  expect(report.merges.map((merge) => merge.status)).toEqual(['merged', 'merged']);
  expect(report.merges[1].resolution).toContain('shared.txt=theirs');
  expect(report.merges[1].conflictFiles).toEqual(['shared.txt']);
  expect(report.tests[0].stdout).toContain('resolved content verified');
  expect(git(report.worktree, 'show', 'HEAD:shared.txt')).toBe('from two\n');
  expect(git(report.worktree, 'rev-list', '--parents', '-1', 'HEAD').trim().split(/\s+/)).toHaveLength(3);
  expect(report.sourceUnchanged).toBe(true);
  expectMainUnchanged(repo, mainHead, mainStatus);
});
