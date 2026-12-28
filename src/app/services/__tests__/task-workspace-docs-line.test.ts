/**
 * docs 线 worktree 物化钉子（lifecycle 侧 · @since task_1798415991026_31 · target_repo 派单面支持 docs 线承接）。
 *
 * 钉的是**物化事实**：文档单的 worktree 与 world 线走同一条 prepare（物化位置 = <dataDir>/task-workspaces/<id>/worktree），
 *   基点钉 docs/product-atlas 时：
 *   ① worktree 的 HEAD 就是该分支 tip（`git rev-parse HEAD` == docs tip；**不是** master 的头）；
 *   ② 它在仓 `.git/worktrees/` 注册（`git worktree list --porcelain` 认得；与真机 /home/hotjp/Work/stratix-docs
 *      是主仓 linked worktree 同一机制）；
 *   ③ 租约 baseCommit = docs tip（交付门禁 G2 的差量基点由此而来）；
 *   ④ 缺省基点（不给 base_ref）仍是 HEAD = master 头 —— docs 缺省基点由**受理面**替文档单钉（mcp/tools/task.ts，
 *      见 task-target-repo.test.ts），lifecycle 自己不认 target_repo（零行为变化）。
 *
 * 夹具纪律：真实 git 仓 + 真实 worktree（makeRepo 手法照 task-workspace-world-path.test.ts），
 *   全在 mkdtemp 临时目录里造、跑完即清（合同：真机 docs 线只许只读探测，不许物化留残留）。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { DOCS_LINE_BRANCH } from '../../../core/dispatch/target-repo';
import { createNodeTaskWorkspaceLifecycle } from '../task-workspace-lifecycle-node';

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function gitExit(cwd: string, ...args: string[]): number {
  try {
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 128;
  }
}

/**
 * 最小可派工检出仓 + docs 线分支：
 *   master（A · tracked.txt）── docs/product-atlas（C · docs/c.md）
 * 返回 { repo, master, docsTip }。
 */
async function makeRepoWithDocsLine(dir: string): Promise<{ repo: string; master: string; docsTip: string }> {
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'master');
  git(dir, 'config', 'user.email', 'docs-line-test@example.invalid');
  git(dir, 'config', 'user.name', 'Docs Line Test');
  await writeFile(path.join(dir, 'tracked.txt'), 'base\n', 'utf8');
  git(dir, 'add', 'tracked.txt');
  git(dir, 'commit', '-q', '-m', 'A');
  const master = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', DOCS_LINE_BRANCH);
  await mkdir(path.join(dir, 'docs'), { recursive: true });
  await writeFile(path.join(dir, 'docs', 'c.md'), 'c\n', 'utf8');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'C on docs line');
  const docsTip = git(dir, 'rev-parse', 'HEAD');
  // 检出切回 master：模拟派单根（主检出）停在 master 上，docs 线只是同仓的另一条分支。
  git(dir, 'checkout', '-q', 'master');
  // 工作区里的 docs/c.md 是分支切走后留下的未跟踪文件 —— 删掉，保持检出干净。
  await rm(path.join(dir, 'docs'), { recursive: true, force: true });
  return { repo: dir, master, docsTip };
}

let seq = 0;

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('task-workspace lifecycle：docs 线 worktree 物化（@since task_1798415991026_31）', () => {
  test('① 基点钉 docs/product-atlas ⇒ worktree HEAD = docs tip、租约 baseCommit = docs tip、在 .git/worktrees 注册', async () => {
    const root = await tempDir('stratix-docs-line-lifecycle-');
    const { repo, master, docsTip } = await makeRepoWithDocsLine(path.join(root, 'checkout'));
    const dataDir = await tempDir('stratix-docs-line-lifecycle-data-');
    const taskId = `task_docs_prepare_${++seq}`;
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: async () => null });

    const lease = await lifecycle.prepare({
      taskId,
      sourceCwd: repo,
      workspace: { branch: `stratix/${taskId}`, baseRef: DOCS_LINE_BRANCH, retain: true },
    });

    // 物化位置与 world 同机制：<dataDir>/task-workspaces/<id>/worktree。
    expect(lease.cwd).toBe(path.join(dataDir, 'task-workspaces', taskId, 'worktree'));
    expect(lease.branch).toBe(`stratix/${taskId}`);
    // ① worktree HEAD 就是 docs tip（不是 master 头）。
    expect(git(lease.cwd, 'rev-parse', 'HEAD')).toBe(docsTip);
    expect(git(lease.cwd, 'rev-parse', 'HEAD')).not.toBe(master);
    expect(git(lease.cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(`stratix/${taskId}`);
    // ③ 租约基点 = docs tip（G2 差量基点）。
    expect(lease.baseCommit).toBe(docsTip);
    // ② 在仓 .git/worktrees/ 注册（git 自己认得这条 linked worktree；admin 目录名按路径 basename 起，
    //   不假定为任务号 —— 只认 gitdir 文件指向本 worktree 的 .git）。
    const porcelain = git(repo, 'worktree', 'list', '--porcelain');
    expect(porcelain).toContain(`worktree ${lease.cwd}`);
    expect(porcelain).toContain(`branch refs/heads/stratix/${taskId}`);
    const registered = execFileSync('ls', [path.join(repo, '.git', 'worktrees')], { encoding: 'utf8' }).trim().split('\n');
    expect(registered).toHaveLength(1);
    const gitdirFile = path.join(repo, '.git', 'worktrees', registered[0] as string, 'gitdir');
    expect(execFileSync('cat', [gitdirFile], { encoding: 'utf8' }).trim()).toBe(path.join(lease.cwd, '.git'));
    // 文档面文件在 worktree 里（从 docs 线分支长出来），master 系的 HEAD 没有它。
    expect(execFileSync('test', ['-f', path.join(lease.cwd, 'docs', 'c.md')], { encoding: 'utf8', stdio: 'pipe' })).toBe('');
    expect(gitExit(lease.cwd, 'merge-base', '--is-ancestor', master, 'HEAD')).toBe(0);
  });

  test('② 缺省基点（不给 base_ref）仍是 HEAD = master 头 —— lifecycle 不认 target_repo，零行为变化', async () => {
    const root = await tempDir('stratix-docs-line-lifecycle-');
    const { repo, master, docsTip } = await makeRepoWithDocsLine(path.join(root, 'checkout'));
    const dataDir = await tempDir('stratix-docs-line-lifecycle-data-');
    const taskId = `task_docs_default_${++seq}`;
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: async () => null });

    const lease = await lifecycle.prepare({
      taskId,
      sourceCwd: repo,
      workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.baseCommit).toBe(master);
    expect(git(lease.cwd, 'rev-parse', 'HEAD')).not.toBe(docsTip);
  });
});
