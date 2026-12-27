/**
 * 文件职责：WIP 快照 × 物化拥有面归一化（@since task_1797788719833_63）的**端到端**钉子回归。
 *
 * 事故实证链（task_1798366969699_57 · 2026-12-27）：R1 被 systemd-oomd 中途击杀 ⇒ 父会话人工
 *   代落快照（50605c1e，`git add -A` 形态）把 `scripts/repo-split/dev-fallback-manifest.json`
 *   的 637 行物化伪影一起提交进了 WIP 提交树 ⇒ m89-R2 继承 ⇒ 44446983 plumbing 换 blob 清理。
 *
 * 与既有钉子的分工（不重复钉）：
 *   - materialized-owned-files.test.ts ⑤ 钉的是收尾快照的**合同腿**（settle 带 allowedPaths ⇒
 *     暂存范围收敛）；本文件补**代落腿**（settle 无 allowedPaths ⇒ 收全部改动的 `add -A`）——
 *     恰是 50605c1e 事故的暂存形态。
 *   - revive-wip-snapshot.test.ts 第 9 例钉的是复活链，但清单是**手搓摘要**冒充物化输出；
 *     本文件改用**真物化脚本**（scripts/sync-dev-fallback.mjs 副本按自身位置把工区当仓根真跑）。
 *
 * 断言口径（SPEC 原文）：快照后提交树相对基点，物化清单**零 diff**；真 worker 改动照常入树。
 *
 * why 真 git + 真脚本：判据是 git 自己认不认（diff / porcelain / show），mock 出来的 git
 *   证明不了提交树的形状（与 revive-wip-snapshot.test.ts 同一纪律）。
 *
 * @since task_1798383379391_13
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskArtifactRescue } from '../../../app/services/task-artifact-rescue';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../../app/services/task-workspace-lifecycle';
import {
  MATERIALIZED_OWNED_MANIFEST_PATH,
  createNodeTaskWorkspaceLifecycle,
  wipCommitSubject,
} from '../../../app/services/task-workspace-lifecycle-node';
import { withReviveWipSnapshotLifecycle } from '../revive-wip-snapshot';

const MATERIALIZER_SOURCE = path.resolve(__dirname, '../../../../scripts/sync-dev-fallback.mjs');

let temporaries: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const target = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaries.push(target);
  return target;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

/** 快照后提交树相对基点的逐文件点名（SPEC 口径）。 */
function committedSince(cwd: string, base: string): string[] {
  return git(cwd, 'diff', '--name-only', '--no-renames', `${base}..HEAD`)
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * 造一个「像主仓」的仓：物化清单是**已跟踪**文件（基点形态）、物化脚本随仓提交
 * （脚本按自身位置推仓根 ⇒ 复制到哪就是哪）、忽略规则与主仓同形（无尾斜杠目录条目）。
 */
async function makeRepo(prefix: string): Promise<string> {
  const repo = await tempDir(prefix);
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'wip-snapshot-normalization@example.invalid');
  git(repo, 'config', 'user.name', 'Wip Snapshot Normalization Test');
  await fs.mkdir(path.join(repo, 'scripts', 'repo-split'), { recursive: true });
  await fs.writeFile(
    path.join(repo, '.gitignore'),
    'node_modules/\n/.dev-fallback/\n/src/electron\n/src/hud\n/src/world\n/src/spike\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(repo, MATERIALIZED_OWNED_MANIFEST_PATH),
    `${JSON.stringify({ schemaVersion: 1, worldRoot: '../stratix-world', files: [], worldCommit: 'base', fileCount: 0 }, null, 2)}\n`,
    'utf8',
  );
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await fs.copyFile(MATERIALIZER_SOURCE, path.join(repo, 'scripts', 'sync-dev-fallback.mjs'));
  git(repo, 'add', '.gitignore', 'tracked.txt', MATERIALIZED_OWNED_MANIFEST_PATH, 'scripts/sync-dev-fallback.mjs');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

/** 造一个假的 stratix-world 仓（四面各一份 tracked 源文件；物化脚本按面判目标在位）。 */
async function makeWorldRepo(): Promise<string> {
  const world = await tempDir('wip-snapshot-normalization-world-');
  git(world, 'init');
  git(world, 'config', 'user.email', 'wip-snapshot-normalization@example.invalid');
  git(world, 'config', 'user.name', 'Wip Snapshot Normalization Test');
  for (const [face, body] of [
    ['electron', 'export const electronFace = 1;\n'],
    ['hud', 'export const hello = 1;\n'],
    ['world', 'export const worldFace = 1;\n'],
    ['spike', 'export const spikeFace = 1;\n'],
  ] as const) {
    await fs.mkdir(path.join(world, 'src', face), { recursive: true });
    await fs.writeFile(path.join(world, 'src', face, 'hello.ts'), body, 'utf8');
  }
  git(world, 'add', '.');
  git(world, 'commit', '-m', 'world');
  return world;
}

/** 真跑一次物化脚本（落点在 worktree ⇒ 脚本把该 worktree 当仓根改写本机形态清单）。 */
function runMaterializer(root: string, world: string): string {
  return execFileSync('node', [path.join(root, 'scripts', 'sync-dev-fallback.mjs'), '--world', world], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

afterEach(async () => {
  for (const target of temporaries.splice(0, temporaries.length)) {
    await fs.rm(target, { recursive: true, force: true });
  }
});

describe('WIP 快照 × 物化拥有面归一化 —— 提交树相对基点零 diff（@since task_1798383379391_13）', () => {
  it('收尾快照（代落 add -A 腿，settle 无 allowedPaths）：物化伪影零 diff、真改动照常入树', async () => {
    const repo = await makeRepo('wip-norm-settle-repo-');
    const world = await makeWorldRepo();
    const dataDir = await tempDir('wip-norm-settle-data-');
    const rescue: TaskArtifactRescue = async (input) => ({
      directory: path.join(dataDir, 'task-artifacts', input.taskId),
      changes: 0,
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: rescue });
    const lease = await lifecycle.prepare({
      taskId: 'wip_materialized_settle',
      sourceCwd: repo,
      workspace: { retain: true },
    });

    // 托管工区里真跑物化 ⇒ 清单改写为本机形态；再压一处真 worker 改动。
    runMaterializer(lease.cwd, world);
    await fs.writeFile(path.join(lease.cwd, 'tracked.txt'), 'worker change\n', 'utf8');
    // 归一化之前的现场：伪影在 porcelain 上确有改动（快照口要负责把它藏住）。
    expect(git(lease.cwd, 'status', '--porcelain').trim()).not.toBe('');

    // 50605c1e 代落形态：settle 不带 allowedPaths ⇒ 收尾走「收全部改动」的 add -A 腿。
    const settlement = await lease.settle({ outcome: 'completed', sessionLog: 'unused' });

    // 快照后提交树相对基点：物化清单零 diff；真改动照常入树。
    const committed = committedSince(lease.cwd, lease.baseCommit);
    expect(committed).toContain('tracked.txt');
    expect(committed).not.toContain(MATERIALIZED_OWNED_MANIFEST_PATH);
    // 范围外清单也不该点名物化清单（无 allowedPaths ⇒ 无写范围审计可判）。
    expect(settlement.outOfScopeFiles ?? []).not.toContain(MATERIALIZED_OWNED_MANIFEST_PATH);
    // skip-worktree 隐形 ⇒ 提交后工作区回干净（伪影留在盘上但不脏 git）。
    expect(git(lease.cwd, 'status', '--porcelain').trim()).toBe('');
  });

  it('复活前快照（真物化脚本）：物化伪影零 diff、真改动入 WIP 提交', async () => {
    const repo = await makeRepo('wip-norm-revive-repo-');
    const world = await makeWorldRepo();
    // linked worktree：复活快照的真实落点就是托管 worktree（出生含基点全部内容）。
    const worktree = `${repo}-wt`;
    git(repo, 'worktree', 'add', '-q', '-b', 'stratix/wip_norm_revive', worktree);
    temporaries.push(worktree);

    // worktree 里真跑物化（脚本按自身位置把 worktree 当仓根）+ 真 worker 改动。
    runMaterializer(worktree, world);
    await fs.writeFile(path.join(worktree, 'tracked.txt'), 'dirty\n', 'utf8');
    const before = git(worktree, 'rev-parse', 'HEAD').trim();

    const ref: TaskWorkspaceLeaseRef = {
      taskId: 'wip_materialized_revive',
      directory: worktree,
      branch: 'stratix/wip_norm_revive',
      baseCommit: before,
      executionEnvironment: { dataDir: '/tmp/data', logDir: '/tmp/logs' },
    };
    const base: TaskWorkspaceLifecycle = {
      prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
        throw new Error(`prepare 不该被复活链调用（${input.taskId}）`);
      },
      restore: async (wanted) => ({
        cwd: worktree,
        branch: wanted.branch,
        baseCommit: wanted.baseCommit,
        executionEnvironment: wanted.executionEnvironment,
        reviewDelivery: async () => null,
        settle: async () => ({
          directory: worktree,
          branch: wanted.branch,
          headCommit: git(worktree, 'rev-parse', 'HEAD').trim(),
          retained: true,
          artifactDirectory: null,
        }),
      }),
    };
    const lifecycle = withReviveWipSnapshotLifecycle(base);
    const lease = await lifecycle.restore!(ref);

    // 快照提交主题锚定任务 id（续 WIP 基点解析的单一事实源）。
    expect(git(worktree, 'show', '-s', '--format=%s', 'HEAD').trim()).toBe(wipCommitSubject(ref.taskId));
    // 提交树相对基点：物化清单零 diff；真改动入册。
    const committed = committedSince(worktree, before);
    expect(committed).toContain('tracked.txt');
    expect(committed).not.toContain(MATERIALIZED_OWNED_MANIFEST_PATH);
    // 工作区回干净；租约照常返回（复活续跑继续）。
    expect(git(worktree, 'status', '--porcelain').trim()).toBe('');
    expect(lease?.cwd).toBe(worktree);
  });
});
