/**
 * 文件职责：**复活前 WIP 快照**（revive WIP snapshot · @since task_1798371242031_11）的钉子回归 ——
 *
 * 复活链（重启 → 开机对账转 queued + restartResume 标记 → task-service 续跑 restore → spawn）
 * 找回租约后、spawn 前，压着脏改动的托管工作区必须先落一条 WIP 快照提交
 * （主题 = `chore(stratix): WIP <taskId>`，锚定任务 id），干净工作区零提交。
 *
 * 事故实证（task_1798366969699_57 · 2026-12-27）：R1 被 systemd-oomd 中途击杀，复活 run 只
 *   restore + spawn，脏改动没先入册 —— 续 WIP 基点解析无账可查，continue-from 链断头，
 *   只能父会话人工代落快照兜底。
 *
 * 覆盖口径：
 *   ① dirty ⇒ HEAD 多一条 WIP 提交，**全部脏改动**（已跟踪修改 + 删除 + 新增 + untracked）都在提交里；
 *   ② clean ⇒ 零新提交（HEAD 逐字不变）；
 *   ③ 提交主题逐字 = `wipCommitSubject(taskId)`（续 WIP 基点解析按主题认提交，单一事实源）；
 *   ④ 提交身份 = Stratix（与收尾快照同款），工作区状态提交后回干净；
 *   ⑤ 失败 fail-open：git 没跑成 ⇒ 租约照常返回、不抛错、只留日志（复活续跑不被快照卡死）；
 *   ⑥ 竞态脏消失 ⇒ 不产空提交；
 *   ⑦ restore 返回 null 原样透传（登记不一致 = 复活本就失败，不追加动作）；
 *   ⑧ prepare 逐字透传（首轮装配链零行为差异）；
 *   ⑨ 依赖面伪影：脏清单混入 node_modules ⇒ 跳过快照不硬写。
 *
 * why 真 git：判脏与入册的真判据是 git 自己认不认（porcelain / commit / ls-files），
 *   mock 出来的 git 证明不了任何事（与 credential-preset.test.ts 同一纪律）。
 */

import { execFileSync } from 'child_process';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../../app/services/task-workspace-lifecycle';
import {
  computeMaterializationDigest,
  wipCommitSubject,
} from '../../../app/services/task-workspace-lifecycle-node';
import {
  continuationCoverageVerdict,
  withReviveWipSnapshotBeforeSpawn,
  withReviveWipSnapshotLifecycle,
  type ReviveSnapshotTransport,
} from '../revive-wip-snapshot';
import { launchSessionTaskIdOf } from '../task-execution';

interface RepoFixture {
  readonly repo: string;
  readonly worktree: string;
  cleanup: () => Promise<void>;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/** 真仓库 + linked worktree（复活快照的真实落点就是托管 worktree）。 */
async function makeRepoWithWorktree(prefix: string): Promise<RepoFixture> {
  const base = await mkdtemp(path.join(os.tmpdir(), prefix));
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'wt');
  await mkdir(repo, { recursive: true });
  git(repo, ['init', '-q', '.']);
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.stratix-scratch/\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, ['add', '.gitignore', 'tracked.txt']);
  git(repo, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'init']);
  const baseCommit = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['worktree', 'add', '-q', '-b', 'stratix/task_revive_test', worktree]);
  return {
    repo,
    worktree,
    cleanup: async () => {
      await rm(base, { recursive: true, force: true });
    },
  };
}

function leaseRefOf(taskId: string, directory: string, baseCommit: string): TaskWorkspaceLeaseRef {
  return {
    taskId,
    directory,
    branch: 'stratix/task_revive_test',
    baseCommit,
    executionEnvironment: { dataDir: '/tmp/data', logDir: '/tmp/logs' },
  };
}

/** 假 base：restore 返回指向真 worktree 的租约（登记处找回同租约的形态）。 */
function fakeLifecycle(directory: string, baseCommit: string): TaskWorkspaceLifecycle {
  return {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
      throw new Error(`prepare 不该被复活链调用（${input.taskId}）`);
    },
    restore: async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => ({
      cwd: directory,
      branch: ref.branch,
      baseCommit: ref.baseCommit,
      executionEnvironment: ref.executionEnvironment,
      reviewDelivery: async () => null,
      settle: async () => ({
        directory,
        branch: ref.branch,
        headCommit: git(directory, ['rev-parse', 'HEAD']).trim(),
        retained: true,
        artifactDirectory: null,
      }),
    }),
  };
}

describe('复活前 WIP 快照 —— restore 接缝', () => {
  it('★ dirty ⇒ HEAD 多一条含全部脏改动的 WIP 快照提交（含 untracked 与删除）', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-dirty-');
    try {
      // 脏现场四形态：新增（先提交）、工作树删除（留未提交删除态）、修改、untracked。
      await writeFile(path.join(fixture.worktree, 'removed-later.txt'), 'gone\n', 'utf8');
      git(fixture.worktree, ['add', 'removed-later.txt']);
      git(fixture.worktree, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'add removable']);
      await rm(path.join(fixture.worktree, 'removed-later.txt'));
      // 采样基线放在**全部预置提交之后**：快照的父提交 = 造脏前的最后一个提交。
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      await writeFile(path.join(fixture.worktree, 'fresh.txt'), 'untracked\n', 'utf8');
      await mkdir(path.join(fixture.worktree, 'nested'), { recursive: true });
      await writeFile(path.join(fixture.worktree, 'nested', 'deeper.txt'), 'nested\n', 'utf8');
      expect(git(fixture.worktree, ['status', '--porcelain']).trim()).not.toBe('');
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before));
      const lease = await lifecycle.restore!(ref);

      // 快照提交主题逐字 = 单一事实源（锚定任务 id）。
      const subject = git(fixture.worktree, ['show', '-s', '--format=%s', 'HEAD']).trim();
      expect(subject).toBe(wipCommitSubject('task_1798371242031_11'));
      // 提交作者是 Stratix（与收尾快照同款身份）。
      expect(git(fixture.worktree, ['show', '-s', '--format=%an', 'HEAD']).trim()).toBe('Stratix');
      // 全部脏改动入册：修改 + 删除 + untracked + 嵌套 untracked。
      const committed = git(fixture.worktree, ['show', '--name-status', '--format=', 'HEAD']).trim();
      expect(committed).toContain('M\ttracked.txt');
      expect(committed).toContain('D\tremoved-later.txt');
      expect(committed).toContain('A\tfresh.txt');
      expect(committed).toContain('A\tnested/deeper.txt');
      // 快照提交在原 HEAD 之上（历史没有被改写）。
      expect(git(fixture.worktree, ['rev-parse', 'HEAD~1']).trim()).toBe(before);
      // 提交后工作区回干净；租约照常返回（续跑继续）。
      expect(git(fixture.worktree, ['status', '--porcelain']).trim()).toBe('');
      expect(lease?.cwd).toBe(fixture.worktree);
    } finally {
      await fixture.cleanup();
    }
  });

  it('clean ⇒ 零新提交（HEAD 逐字不变）', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-clean-');
    try {
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before));
      const lease = await lifecycle.restore!(ref);
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
      expect(lease?.cwd).toBe(fixture.worktree);
    } finally {
      await fixture.cleanup();
    }
  });

  it('git 没跑成 ⇒ fail-open：租约照常返回，只留日志，不抛错', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-failopen-');
    try {
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const lines: string[] = [];
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before), {
        logger: (line) => lines.push(line),
        gitRunner: async () => ({ status: null, stdout: '' }),
      });
      const lease = await lifecycle.restore!(ref);
      expect(lease?.cwd).toBe(fixture.worktree);
      expect(lines.join('\n')).toContain('复活前 WIP 快照失败');
      // HEAD 未动（快照没落成）。
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
    } finally {
      await fixture.cleanup();
    }
  });

  it('竞态脏消失（判脏后暂存清零）⇒ 不产空提交', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-race-');
    try {
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      // status 报脏（第一腿），add -A 之后 diff --cached --quiet 返回 0（暂存清零）。
      let statusCalls = 0;
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before), {
        gitRunner: async (args) => {
          if (args[0] === 'status') {
            statusCalls += 1;
            return { status: 0, stdout: ' M tracked.txt\0' };
          }
          if (args[0] === 'diff' && args.includes('--cached')) return { status: 0, stdout: '' };
          return { status: 0, stdout: '' };
        },
      });
      await lifecycle.restore!(ref);
      expect(statusCalls).toBe(1);
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
    } finally {
      await fixture.cleanup();
    }
  });

  it('restore 返回 null 原样透传（不追加动作）', async () => {
    const base: TaskWorkspaceLifecycle = {
      prepare: async () => {
        throw new Error('prepare 不该被调');
      },
      restore: async () => null,
    };
    const lifecycle = withReviveWipSnapshotLifecycle(base);
    await expect(lifecycle.restore!(leaseRefOf('task_x', '/tmp/whatever', 'head'))).resolves.toBeNull();
  });

  it('prepare 逐字透传（首轮装配链零行为差异）', async () => {
    const probe: TaskWorkspaceLease = {
      cwd: '/tmp/whatever',
      branch: 'stratix/probe',
      baseCommit: 'head',
      executionEnvironment: {},
      reviewDelivery: async () => null,
      settle: async () => ({
        directory: '/tmp/whatever',
        branch: 'stratix/probe',
        headCommit: 'head',
        retained: true,
        artifactDirectory: null,
      }),
    };
    const base: TaskWorkspaceLifecycle = {
      prepare: async () => probe,
    };
    const lifecycle = withReviveWipSnapshotLifecycle(base);
    await expect(lifecycle.prepare({
      taskId: 'task_x',
      sourceCwd: '/tmp',
      workspace: {},
    })).resolves.toBe(probe);
    // base 没有 restore ⇒ 包裹器也不带 restore（形状不变纪律）。
    expect(lifecycle.restore).toBeUndefined();
  });

  it('被 .gitignore 忽略的路径不进复活快照（node_modules 软链 / scratch 不误入册）', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-ignored-');
    try {
      // node_modules 软链指向共享检出（工作区开工的既有形态）+ scratch 目录。
      await symlink('/tmp/stratix-shared-modules-nonexistent', path.join(fixture.worktree, 'node_modules'));
      await mkdir(path.join(fixture.worktree, '.stratix-scratch'), { recursive: true });
      await writeFile(path.join(fixture.worktree, '.stratix-scratch', 'q.json'), '{}\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before));
      await lifecycle.restore!(ref);
      // 全被忽略 ⇒ porcelain 判净 ⇒ 零提交。
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
    } finally {
      await fixture.cleanup();
    }
  });

  it('脏清单混入 node_modules 依赖面 ⇒ 跳过快照不硬写', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-depdirty-');
    try {
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const lines: string[] = [];
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      let addCalled = false;
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before), {
        logger: (line) => lines.push(line),
        gitRunner: async (args) => {
          if (args[0] === 'status') return { status: 0, stdout: ' M node_modules/one/package.json\0' };
          if (args[0] === 'add') {
            addCalled = true;
            return { status: 0, stdout: '' };
          }
          return { status: 0, stdout: '' };
        },
      });
      await lifecycle.restore!(ref);
      expect(addCalled).toBe(false);
      expect(lines.join('\n')).toContain('复活快照跳过');
    } finally {
      await fixture.cleanup();
    }
  });

  it('物化清单摘要恒等（纯物化改写）⇒ 对 git 隐形、不进复活快照', async () => {
    const fixture = await makeRepoWithWorktree('stratix-revive-wip-materialized-');
    try {
      // 把物化清单提交进基点（tracked），随后以「本机形态」重写它 —— 摘要保持恒等（纯物化改写）。
      const manifestBody = (worldRoot: string): string => JSON.stringify({
        worldRoot,
        ownedTrackedFiles: ['scripts/repo-split/dev-fallback-manifest.json'],
        materializationDigest: '',
      }, null, 2) + '\n';
      await mkdir(path.join(fixture.worktree, 'scripts', 'repo-split'), { recursive: true });
      await writeFile(path.join(fixture.worktree, 'scripts', 'repo-split', 'dev-fallback-manifest.json'), manifestBody('stratix-world'), 'utf8');
      git(fixture.worktree, ['add', 'scripts/repo-split/dev-fallback-manifest.json']);
      git(fixture.worktree, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'add manifest']);
      // 本机形态重写 + 带上自校验摘要（与写入端同算法）。
      const localForm = manifestBody('/home/hotjp/Work/stratix-world');
      const manifestPath = path.join(fixture.worktree, 'scripts', 'repo-split', 'dev-fallback-manifest.json');
      const digest = computeMaterializationDigest(JSON.parse(localForm) as Record<string, unknown>);
      const withDigest = JSON.stringify({ ...JSON.parse(localForm), materializationDigest: digest }, null, 2) + '\n';
      await writeFile(manifestPath, withDigest, 'utf8');
      // 另压一处真脏改：快照该收的是它，不是清单伪影。
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const ref = leaseRefOf('task_1798371242031_11', fixture.worktree, before);
      const lifecycle = withReviveWipSnapshotLifecycle(fakeLifecycle(fixture.worktree, before));
      await lifecycle.restore!(ref);
      const committed = git(fixture.worktree, ['show', '--name-status', '--format=', 'HEAD']).trim();
      // 真 worker 改动入册；物化伪影被 skip-worktree 藏住，不在提交里。
      expect(committed).toContain('M\ttracked.txt');

      expect(committed).not.toContain('dev-fallback-manifest.json');
      // 工作树文件仍是本机形态（skip-worktree 不动内容），但 git 判净。
      expect(await readFile(manifestPath, 'utf8')).toBe(withDigest);
      expect(git(fixture.worktree, ['status', '--porcelain']).trim()).toBe('');
    } finally {
      await fixture.cleanup();
    }
  });
});

// ============================================================================
// 进程内续跑缝（spawn 缝）—— 续跑前 WIP 快照
// ============================================================================

/**
 * 真仓 + **真形状**的任务工作区（`<base>/task-workspaces/<taskId>/worktree`）——
 * spawn 缝按这个形状反解任务号（事实源 = task-execution.ts 的 launchSessionTaskIdOf）。
 */
async function makeRepoWithTaskWorktree(prefix: string, taskId: string): Promise<RepoFixture> {
  const base = await mkdtemp(path.join(os.tmpdir(), prefix));
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'task-workspaces', taskId, 'worktree');
  await mkdir(repo, { recursive: true });
  git(repo, ['init', '-q', '.']);
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.stratix-scratch/\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, ['add', '.gitignore', 'tracked.txt']);
  git(repo, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'init']);
  const baseCommit = git(repo, ['rev-parse', 'HEAD']).trim();
  await mkdir(path.dirname(worktree), { recursive: true });
  git(repo, ['worktree', 'add', '-q', '-b', `stratix/${taskId}`, worktree]);
  return {
    repo,
    worktree,
    cleanup: async () => {
      await rm(base, { recursive: true, force: true });
    },
  };
}

/** 假 transport：逐字吐出给定事件流（快照层不许改事件面 ⇒ 事件逐字透传可被钉住）。 */
function fakeTransport(events: readonly TransportEvent[]): ReviveSnapshotTransport {
  return {
    spawn: (): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        for (const event of events) yield event;
      },
    }),
  };
}

const DONE_EVENT: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

describe('进程内续跑缝（spawn 缝）—— 续跑前 WIP 快照', () => {
  it('★ 进程内续跑遇脏工作区 ⇒ 必产 WIP 快照提交（主题逐字 = chore(stratix): WIP <taskId>）', async () => {
    const taskId = 'task_1798465944196_9';
    const fixture = await makeRepoWithTaskWorktree('stratix-revive-wip-spawn-dirty-', taskId);
    try {
      // 前一轮压着的脏改动：已跟踪修改 + 未跟踪新文件（正是「裸暴露给续跑 worker」的形态）。
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      await writeFile(path.join(fixture.worktree, 'fresh.txt'), 'untracked\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const wrapped = withReviveWipSnapshotBeforeSpawn(fakeTransport([DONE_EVENT]), {
        taskIdOf: launchSessionTaskIdOf,
      });
      const seen: TransportEvent[] = [];
      for await (const event of wrapped.spawn('prompt', {
        workspace: { path: fixture.worktree, branch: `stratix/${taskId}`, baseCommit: before },
      })) {
        seen.push(event);
      }
      // 提交主题逐字 = 单一事实源（续 WIP 基点解析按主题认提交）。
      expect(git(fixture.worktree, ['show', '-s', '--format=%s', 'HEAD']).trim())
        .toBe(wipCommitSubject(taskId));
      // 提交身份 = Stratix（与收尾快照同款身份 ⇒ 交付血统双特征齐）。
      expect(git(fixture.worktree, ['show', '-s', '--format=%an', 'HEAD']).trim()).toBe('Stratix');
      // 全部脏改动入册（含 untracked）。
      const committed = git(fixture.worktree, ['show', '--name-status', '--format=', 'HEAD']).trim();
      expect(committed).toContain('M\ttracked.txt');
      expect(committed).toContain('A\tfresh.txt');
      // 快照提交在原 HEAD 之上（历史没被改写）；工作区随之回干净。
      expect(git(fixture.worktree, ['rev-parse', 'HEAD~1']).trim()).toBe(before);
      expect(git(fixture.worktree, ['status', '--porcelain']).trim()).toBe('');
      // 事件流逐字透传（快照是前置闸，不改事件面）。
      expect(seen).toEqual([DONE_EVENT]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('进程内续跑遇干净工作区 ⇒ 零空提交（HEAD 逐字不变）', async () => {
    const taskId = 'task_1798465944196_9';
    const fixture = await makeRepoWithTaskWorktree('stratix-revive-wip-spawn-clean-', taskId);
    try {
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const wrapped = withReviveWipSnapshotBeforeSpawn(fakeTransport([DONE_EVENT]), {
        taskIdOf: launchSessionTaskIdOf,
      });
      const seen: TransportEvent[] = [];
      for await (const event of wrapped.spawn('prompt', {
        workspace: { path: fixture.worktree, branch: `stratix/${taskId}`, baseCommit: before },
      })) {
        seen.push(event);
      }
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
      expect(seen).toEqual([DONE_EVENT]);
    } finally {
      await fixture.cleanup();
    }
  });

  it('快照失败（git 没跑成）⇒ fail-open：spawn 照常发生、事件流逐字透传，只留日志', async () => {
    const taskId = 'task_1798465944196_9';
    const fixture = await makeRepoWithTaskWorktree('stratix-revive-wip-spawn-failopen-', taskId);
    try {
      await writeFile(path.join(fixture.worktree, 'tracked.txt'), 'dirty\n', 'utf8');
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const lines: string[] = [];
      const wrapped = withReviveWipSnapshotBeforeSpawn(fakeTransport([DONE_EVENT]), {
        logger: (line) => lines.push(line),
        gitRunner: async () => ({ status: null, stdout: '' }),
        taskIdOf: launchSessionTaskIdOf,
      });
      const seen: TransportEvent[] = [];
      for await (const event of wrapped.spawn('prompt', {
        workspace: { path: fixture.worktree, branch: `stratix/${taskId}`, baseCommit: before },
      })) {
        seen.push(event);
      }
      // 续跑照常发生（快照不卡死执行面）。
      expect(seen).toEqual([DONE_EVENT]);
      expect(lines.join('\n')).toContain('续跑前 WIP 快照失败');
      // HEAD 未动（快照没落成）。
      expect(git(fixture.worktree, ['rev-parse', 'HEAD']).trim()).toBe(before);
    } finally {
      await fixture.cleanup();
    }
  });

  it('没有托管工作区的轮次（聊天道 / 预热 ping）⇒ 零动作、零 git 调用', async () => {
    let gitCalls = 0;
    const wrapped = withReviveWipSnapshotBeforeSpawn(fakeTransport([DONE_EVENT]), {
      gitRunner: async () => {
        gitCalls += 1;
        return { status: 0, stdout: '' };
      },
      taskIdOf: launchSessionTaskIdOf,
    });
    const seen: TransportEvent[] = [];
    for await (const event of wrapped.spawn('prompt')) {
      seen.push(event);
    }
    expect(gitCalls).toBe(0);
    expect(seen).toEqual([DONE_EVENT]);
  });

  it('工作区路径形状对不上 ⇒ 零动作（fail closed：宁可不登记，也不张冠李戴）', async () => {
    let gitCalls = 0;
    const wrapped = withReviveWipSnapshotBeforeSpawn(fakeTransport([DONE_EVENT]), {
      gitRunner: async () => {
        gitCalls += 1;
        return { status: 0, stdout: '' };
      },
      taskIdOf: launchSessionTaskIdOf,
    });
    const seen: TransportEvent[] = [];
    for await (const event of wrapped.spawn('prompt', {
      workspace: { path: '/tmp/not-a-task-worktree', branch: 'stratix/x', baseCommit: 'head' },
    })) {
      seen.push(event);
    }
    expect(gitCalls).toBe(0);
    expect(seen).toEqual([DONE_EVENT]);
  });
});

// ============================================================================
// 续跑覆盖口径（判定口径成立性回归钉）
// ============================================================================

describe('续跑覆盖口径 —— 判定口径成立性回归钉', () => {
  it('服务重启过 ⇒ 已被覆盖（复活链必经 restore 接缝）', () => {
    const assessment = continuationCoverageVerdict({
      serviceRestarted: true,
      stratixSpawnObserved: false,
      workspaceOutcomeObserved: true,
    });
    expect(assessment.verdict).toBe('spawn-seam-covered');
    expect(assessment.fallback).toBeNull();
  });

  it('Stratix 侧观测到新的 spawn ⇒ 已被覆盖（续跑重新经过 spawn 接缝）', () => {
    const assessment = continuationCoverageVerdict({
      serviceRestarted: false,
      stratixSpawnObserved: true,
      workspaceOutcomeObserved: true,
    });
    expect(assessment.verdict).toBe('spawn-seam-covered');
    expect(assessment.fallback).toBeNull();
  });

  it('服务未重启 + Stratix 侧零新 spawn ⇒ 入口在不可达层 ⇒ 兜底口径 = hold（收尾审计不放宽）', () => {
    const assessment = continuationCoverageVerdict({
      serviceRestarted: false,
      stratixSpawnObserved: false,
      workspaceOutcomeObserved: true,
    });
    expect(assessment.verdict).toBe('external-unreachable');
    // 兜底口径写死 = hold（不给「看起来覆盖了」的错觉）。
    expect(assessment.fallback).toBe('hold');
    // 依据里必须写明三件事：不可达层、收尾审计不放宽、失联判死不连坐。
    expect(assessment.reason).toContain('不可达层');
    expect(assessment.reason).toContain('收尾审计不放宽');
    expect(assessment.reason).toContain('hold');
  });

  it('事实缺项（没有成果提交可观测）⇒ 结论不漂：仍是不可达 + hold', () => {
    const assessment = continuationCoverageVerdict({
      serviceRestarted: false,
      stratixSpawnObserved: false,
      workspaceOutcomeObserved: false,
    });
    expect(assessment.verdict).toBe('external-unreachable');
    expect(assessment.fallback).toBe('hold');
  });
});
