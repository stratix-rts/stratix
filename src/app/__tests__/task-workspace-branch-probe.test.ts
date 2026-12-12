/**
 * 文件职责：**分支可用性探针**（task_1797096446632_29；R2 判据修正 task_1797100435829_3）的真 git 单测。
 * 输入：临时 git 仓库（真 init / 真分支 / 真 worktree）+ 临时 dataDir（工作区登记处）。
 * 输出：jest 断言。
 * 判据（R2）：**分支已存在 ⇒ 不可用**（refs/heads 可 verify 即算），唯一例外是
 *   GC reclaimed 且目录已删 —— 创建路径会接回该分支，而不是再次 `worktree add -b`。
 * 禁止事项：
 *   1. 不打桩 git —— 判据（refs/heads/<branch> 存在与否、`git worktree list` 的归属）必须真跑一遍；
 *   2. 不在探针里写任何东西 —— 探完仓库状态不变（只读铁律）。
 */

import { execFile } from 'child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  probeBranchAvailability,
  type TaskWorkspaceRegistryEntry,
} from '../services/task-workspace-lifecycle-node';

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stratix-branch-probe-'));
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.name', 'Stratix']);
  await git(dir, ['config', 'user.email', 'stratix@localhost']);
  await writeFile(path.join(dir, 'README.md'), '# probe\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

/** 写一份工作区登记处（谁占着哪个分支）。 */
async function writeRegistry(dataDir: string, entries: readonly TaskWorkspaceRegistryEntry[]): Promise<void> {
  const dir = path.join(dataDir, 'task-workspaces');
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: entries }, null, 2)}\n`,
    'utf8'
  );
}

describe('probeBranchAvailability（真 git）', () => {
  const temps: string[] = [];

  afterEach(async () => {
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('分支不存在 ⇒ 放行（available=true、无理由）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    const probe = await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/never_existed' });
    expect(probe.exists).toBe(false);
    expect(probe.available).toBe(true);
    expect(probe.reason).toBeNull();
    expect(probe.occupiedByTaskId).toBeNull();
  });

  it('分支已存在但没有 worktree ⇒ 拒（available=false，带原因）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    await git(repo, ['branch', 'stratix/taken']);
    const probe = await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/taken' });
    expect(probe.exists).toBe(true);
    expect(probe.worktreePath).toBeNull();
    expect(probe.available).toBe(false);
    expect(probe.reason).toContain('stratix/taken');
  });

  it('R2：分支已存在 + 挂着活 worktree + 无归属 ⇒ 仍拒（创建路径从不复用既有分支）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    await git(repo, ['branch', 'stratix/shared']);
    const worktree = path.join(repo, '.worktrees', 'shared');
    await git(repo, ['worktree', 'add', '-q', worktree, 'stratix/shared']);
    const probe = await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/shared' });
    expect(probe.exists).toBe(true);
    expect(probe.worktreePath).toBe(worktree);
    expect(probe.occupiedByTaskId).toBeNull();
    expect(probe.reusable).toBe(true);
    // 旧口径（reusable=true ⇒ 放行）是虚构判据：真机事故 2026-12-13 02:1x 放行 ⇒ 创建相位秒败。
    expect(probe.available).toBe(false);
    expect(probe.reason).toContain('stratix/shared');
  });

  it('R2：分支已存在 + 仅 retained 占用 ⇒ 拒（保留态的工作区同样占着这个分支）', async () => {
    const repo = await makeRepo();
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-branch-probe-data-'));
    temps.push(repo, dataDir);
    await git(repo, ['branch', 'stratix/kept']);
    const worktree = path.join(repo, '.worktrees', 'kept');
    await git(repo, ['worktree', 'add', '-q', worktree, 'stratix/kept']);
    await writeRegistry(dataDir, [{
      taskId: 'task_retained',
      sourceRoot: repo,
      directory: worktree,
      branch: 'stratix/kept',
      baseRef: 'HEAD',
      baseCommit: 'abc123',
      retainRequested: true,
      state: 'retained',
      createdAt: new Date(0).toISOString(),
      endedAt: new Date(1000).toISOString(),
    }]);

    const probe = await probeBranchAvailability({
      sourceCwd: repo,
      branch: 'stratix/kept',
      dataDir,
    });
    expect(probe.exists).toBe(true);
    expect(probe.available).toBe(false);
    // 占用者不再只数 active —— 任何 state 都算「有归属」。
    expect(probe.occupiedByTaskId).toBe('task_retained');
    expect(probe.occupiedByTaskState).toBe('retained');
    expect(probe.reason).toContain('task_retained');
    expect(probe.reason).toContain('state=retained');
  });

  it('该分支被在办任务的工作区占用 ⇒ 拒，且说清占用者', async () => {
    const repo = await makeRepo();
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-branch-probe-data-'));
    temps.push(repo, dataDir);
    await git(repo, ['branch', 'stratix/busy']);
    const worktree = path.join(repo, '.worktrees', 'busy');
    await git(repo, ['worktree', 'add', '-q', worktree, 'stratix/busy']);
    await writeRegistry(dataDir, [{
      taskId: 'task_r5',
      sourceRoot: repo,
      directory: worktree,
      branch: 'stratix/busy',
      baseRef: 'HEAD',
      baseCommit: 'abc123',
      retainRequested: true,
      state: 'active',
      createdAt: new Date(0).toISOString(),
    }]);

    const probe = await probeBranchAvailability({
      sourceCwd: repo,
      branch: 'stratix/busy',
      dataDir,
    });
    expect(probe.exists).toBe(true);
    expect(probe.available).toBe(false);
    expect(probe.occupiedByTaskId).toBe('task_r5');
    expect(probe.occupiedByTaskState).toBe('active');
    expect(probe.reason).toContain('task_r5');
  });

  it('回收态（recycled）的登记同样算「有归属」（任何 state 都算）', async () => {
    const repo = await makeRepo();
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-branch-probe-data-'));
    temps.push(repo, dataDir);
    await git(repo, ['branch', 'stratix/recycled']);
    await writeRegistry(dataDir, [{
      taskId: 'task_recycled',
      sourceRoot: repo,
      directory: path.join(dataDir, 'task-workspaces', 'task_recycled', 'worktree'),
      branch: 'stratix/recycled',
      baseRef: 'HEAD',
      baseCommit: 'abc123',
      retainRequested: false,
      state: 'recycled',
      createdAt: new Date(0).toISOString(),
      endedAt: new Date(1000).toISOString(),
    }]);

    const probe = await probeBranchAvailability({
      sourceCwd: repo,
      branch: 'stratix/recycled',
      dataDir,
    });
    expect(probe.exists).toBe(true);
    expect(probe.available).toBe(false);
    expect(probe.occupiedByTaskId).toBe('task_recycled');
    expect(probe.occupiedByTaskState).toBe('recycled');
  });

  it('探针只读：探完仓库状态不变（没有新建分支 / worktree）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    const before = await git(repo, ['worktree', 'list', '--porcelain']);
    const branchesBefore = await git(repo, ['branch', '--format=%(refname)']);
    await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/touched' });
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).toBe(before);
    expect(await git(repo, ['branch', '--format=%(refname)'])).toBe(branchesBefore);
  });
});
