/**
 * 文件职责：**续 WIP 派单的工作区生命周期**（@since task_1797841741629_8）——
 *   从上一轮的 WIP 快照提交起建新工作区时，**交付门禁 G2 的有效基点 = 那笔 WIP 提交**，
 *   上一轮那批改动**已经在基点里**（不是压在上面）⇒ 不进本轮写范围审计。
 *
 * why 在 app 层钉这条：基点是「登记处 → WIP 提交 → 新工作区 → G2 审计」这条链的末端产物，
 *   只在工具层断言「base_ref 回显成那笔提交」证不到「G2 真按它判」。
 *
 * 输入：真 git 仓（tmp 目录）+ 真工作区生命周期（createNodeTaskWorkspaceLifecycle）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 git —— 基点解析、worktree 建出、WIP 提交、G2 审计都要真跑一遍。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createNodeTaskArtifactRescue } from '../task-artifact-rescue-node';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
  wipCommitSubject,
} from '../task-workspace-lifecycle-node';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

async function makeRepo(): Promise<string> {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'continue-wip-repo-'));
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'continue-wip@example.invalid');
  git(repo, 'config', 'user.name', 'Continue Wip');
  await fs.mkdir(path.join(repo, 'src'), { recursive: true });
  await fs.writeFile(path.join(repo, 'src', 'base.ts'), 'export const base = 1;\n', 'utf8');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

describe('续 WIP 派单：工作区基点 = 上一轮的 WIP 快照提交（task_1797841741629_8）', () => {
  const temps: string[] = [];

  afterEach(async () => {
    for (const dir of temps.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('从 WIP 提交起建的新工作区：基点 = 那笔 WIP 提交、分支独立、上一轮改动已在基点里；G2 按该基点判（只审本轮改动）', async () => {
    const repo = await makeRepo();
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'continue-wip-data-'));
    temps.push(repo, dataDir);
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    });

    // ── 第一轮：干一点活，收尾落成 WIP 快照提交 ──
    const first = await lifecycle.prepare({
      taskId: 'task_prev',
      sourceCwd: repo,
      workspace: {
        delivery: {
          allowedPaths: ['src'],
          forbiddenPaths: [],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
      },
    });
    await fs.writeFile(path.join(first.cwd, 'src', 'prev.ts'), 'export const prev = 1;\n', 'utf8');
    const settled = await first.settle({ outcome: 'completed', sessionLog: '' });
    expect(settled.headCommit).not.toBe(first.baseCommit);
    // 收尾提交的主题就是 WIP 快照主题（解析口与收尾口逐字一致）。
    expect(git(first.cwd, 'show', '-s', '--format=%s', 'HEAD')).toBe(wipCommitSubject('task_prev'));
    const wipCommit = settled.headCommit;

    // ── 第二轮：基点 = 那笔 WIP 提交（续接），分支是新任务自己的 ──
    const second = await lifecycle.prepare({
      taskId: 'task_next',
      sourceCwd: repo,
      workspace: {
        baseRef: wipCommit,
        delivery: {
          allowedPaths: ['src'],
          forbiddenPaths: [],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
      },
    });
    // 基点 = WIP 提交（登记处与租约同一份事实）。
    expect(second.baseCommit).toBe(wipCommit);
    // 分支独立：不复用上一轮的分支。
    expect(second.branch).toBe('stratix/task_next');
    expect(second.branch).not.toBe(first.branch);
    // 上一轮那批改动**已经在工作区里**（续接拿到的是现场，不是要重打一遍）。
    await expect(fs.readFile(path.join(second.cwd, 'src', 'prev.ts'), 'utf8')).resolves.toContain('prev');

    // ── 第二轮再干一点活，跑交付门禁 G2 ──
    await fs.writeFile(path.join(second.cwd, 'src', 'next.ts'), 'export const next = 2;\n', 'utf8');
    git(second.cwd, 'add', 'src/next.ts');
    git(second.cwd, 'commit', '-m', 'next delivery');
    const review = await second.reviewDelivery();
    expect(review).not.toBeNull();
    const audit = review!.audit;
    // **G2 有效基点 = 那笔 WIP 提交**（不是原始基点、也不是 master）。
    expect(audit.baseCommit).toBe(wipCommit);
    // 交付通过：上一轮的改动在基点里 ⇒ 不算本轮的越界；本轮改动落在写范围内。
    expect(audit.status).toBe('passed');
    expect(audit.writeScope.status).toBe('passed');
    expect(audit.writeScope.violations).toEqual([]);
    // 审计的改动清单只含本轮那一个文件 —— 上一轮那批已经在基点里。
    expect(audit.changes).toContain('src/next.ts');
    expect(audit.changes).not.toContain('src/prev.ts');

    // 登记处两条：上一轮留着收尾提交，这一轮记着续接来的基点。
    const registry = await readTaskWorkspaceRegistry(dataDir);
    const prev = registry.find((entry) => entry.taskId === 'task_prev');
    const next = registry.find((entry) => entry.taskId === 'task_next');
    expect(prev?.headCommit).toBe(wipCommit);
    expect(next?.baseCommit).toBe(wipCommit);
    expect(next?.branch).toBe('stratix/task_next');
  });
});
