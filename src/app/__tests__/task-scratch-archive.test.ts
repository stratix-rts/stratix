/**
 * 缺陷二复现：settle 清理 scratch 前未归档非 git 交付物（@since task_1798292085197_5）。
 *
 * 现场（mission_1798291092021_169）：
 *   settle 成功或 failed 后清空 `.stratix-scratch/`，其中**非 git 交付物**
 *   （world-side.patch / WORLD-HANDOFF.md / world-mirror/）既不进 git、也不进 WIP 快照
 *   ⇒ 直接丢失 ⇒ 下游拿不到补丁与交接件，被迫 R3 重做一遍。
 *
 * 本套件钉住修面后的口径：
 *   ① completed 结算 ⇒ 归档副本落在 `<dataDir>/task-artifacts/<taskId>/scratch-archive/`，
 *      工作区里那份照样清空（scratch 不入交付这条既有纪律不动）；
 *   ② failed 结算 ⇒ 同样归档（失败路径不许丢证据）；
 *   ③ scratch 压根没产生 ⇒ 零写返回（不是失败）。
 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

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
  const repo = await tempDir('stratix-scratch-archive-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'scratch-archive@example.invalid');
  git(repo, 'config', 'user.name', 'Scratch Archive');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, 'add', '.gitignore', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

/** 往 scratch 里放三样非 git 交付物（补丁 / 交接件 / 镜像目录）。 */
async function seedScratch(workspace: string): Promise<void> {
  await mkdir(path.join(workspace, '.stratix-scratch', 'world-mirror'), { recursive: true });
  await writeFile(
    path.join(workspace, '.stratix-scratch', 'world-side.patch'),
    'diff --git a/world.ts b/world.ts\n',
    'utf8',
  );
  await writeFile(
    path.join(workspace, '.stratix-scratch', 'WORLD-HANDOFF.md'),
    '# 交接\n',
    'utf8',
  );
  await writeFile(
    path.join(workspace, '.stratix-scratch', 'world-mirror', 'notes.md'),
    'mirror notes\n',
    'utf8',
  );
}

async function prepareLease(dataDir: string, repo: string, taskId: string) {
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
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'legit delivery\n', 'utf8');
  await seedScratch(lease.cwd);
  return lease;
}

test('缺陷二：completed 结算 ⇒ scratch 全量副本归档进 task-artifacts，工作区那份照旧清空', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-scratch-archive-data-');
  const taskId = 'task_scratch_archive_completed';
  const lease = await prepareLease(dataDir, repo, taskId);

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  const archive = path.join(dataDir, 'task-artifacts', taskId, 'scratch-archive');
  expect(existsSync(path.join(archive, 'world-side.patch'))).toBe(true);
  expect(existsSync(path.join(archive, 'WORLD-HANDOFF.md'))).toBe(true);
  expect(existsSync(path.join(archive, 'world-mirror', 'notes.md'))).toBe(true);
  // 副本内容与原件一致（不是空壳目录）。
  expect(await readFile(path.join(archive, 'world-side.patch'), 'utf8'))
    .toBe('diff --git a/world.ts b/world.ts\n');
  expect(await readFile(path.join(archive, 'world-mirror', 'notes.md'), 'utf8')).toBe('mirror notes\n');
  // 工作区里那份照旧清空（scratch「不入交付」这条既有纪律不动）。
  expect(existsSync(path.join(lease.cwd, '.stratix-scratch'))).toBe(false);
  // WIP 快照不含 scratch（归档是归档，不改交付口径）。
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
});

test('缺陷二：failed 结算 ⇒ 同样归档（失败路径不许丢证据）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-scratch-archive-failed-data-');
  const taskId = 'task_scratch_archive_failed';
  const lease = await prepareLease(dataDir, repo, taskId);

  const settlement = await lease.settle({ outcome: 'failed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  const archive = path.join(dataDir, 'task-artifacts', taskId, 'scratch-archive');
  expect(existsSync(path.join(archive, 'world-side.patch'))).toBe(true);
  expect(existsSync(path.join(archive, 'WORLD-HANDOFF.md'))).toBe(true);
  expect(existsSync(path.join(archive, 'world-mirror', 'notes.md'))).toBe(true);
  expect(existsSync(path.join(lease.cwd, '.stratix-scratch'))).toBe(false);
});

test('scratch 压根没产生 ⇒ 零写返回（不是失败，也不留空目录）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-scratch-archive-empty-data-');
  const taskId = 'task_scratch_archive_empty';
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
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(existsSync(path.join(dataDir, 'task-artifacts', taskId, 'scratch-archive'))).toBe(false);
});
