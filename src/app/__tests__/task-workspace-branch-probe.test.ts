/**
 * 文件职责：**分支可用性探针**（task_1797096446632_29）的真 git 单测。
 * 输入：临时 git 仓库（真 init / 真分支 / 真 worktree）+ 临时 dataDir（工作区登记处）。
 * 输出：jest 断言。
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

  it('分支不存在 ⇒ 存在=false、无理由（可用）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    const probe = await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/never_existed' });
    expect(probe.exists).toBe(false);
    expect(probe.reusable).toBe(false);
    expect(probe.reason).toBeNull();
  });

  it('分支已存在但没有 worktree ⇒ 拒绝面（可复用=false，带原因）', async () => {
    const repo = await makeRepo();
    temps.push(repo);
    await git(repo, ['branch', 'stratix/taken']);
    const probe = await probeBranchAvailability({ sourceCwd: repo, branch: 'stratix/taken' });
    expect(probe.exists).toBe(true);
    expect(probe.worktreePath).toBeNull();
    expect(probe.reusable).toBe(false);
    expect(probe.reason).toContain('stratix/taken');
  });

  it('分支上挂着活着的 worktree 且无主 ⇒ 可复用（放行面）', async () => {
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
    expect(probe.reason).toBeNull();
  });

  it('该分支被在办任务的工作区占用 ⇒ 说清占用者（拒绝面）', async () => {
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
    expect(probe.occupiedByTaskId).toBe('task_r5');
    expect(probe.reusable).toBe(false);
    expect(probe.reason).toContain('task_r5');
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
