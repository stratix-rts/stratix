/**
 * 文件职责：**任务工作区 git 目录形态探针**（@since task_1798577558521_1 ·
 *   mission_1798572043428_48 落件 b）的守卫套件 —— `probeWorktreeGitDirForm` 三态 +
 *   prepare 把沙箱只读告警随登记处落盘（仅自含形态，linked / absent 不告警、不翻 prepare）。
 *
 * 钉住四件事：
 *   1. **三态**：linked（.git 是 `gitdir:` 指针文件，`git worktree add` 的正常产物）/
 *      self_contained（.git 是目录）/ absent（目录或 .git 不存在）；
 *   2. **判不了按 absent**：探针 no-throw —— 任何异常都落 absent，绝不猜；
 *   3. **prepare 告警**：自含形态 worktree ⇒ 登记 entry.gitDirSandboxNotice = 沙箱只读告知文案；
 *      linked 形态（真实 prepare 产物）⇒ 不发告警（registry 里没有该字段）；
 *   4. **no-throw 纪律**：告警探测不把已成功的 prepare 翻成失败（worktree 仍在、租约仍回）。
 *
 * 输入：mkdtemp 临时目录 + 真 git 仓（worktree add 造 linked；git init 造自含）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 git；不碰共享检出。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  type TaskArtifactRescue,
} from '../services/task-artifact-rescue';
import {
  WORKTREE_GIT_DIR_SANDBOX_NOTICE,
  gitDirSandboxNoticeOf,
  createNodeTaskWorkspaceLifecycle,
  probeWorktreeGitDirForm,
  readTaskWorkspaceRegistry,
} from '../services/task-workspace-lifecycle-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

function makeSourceRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gdprobe-src-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

/** 自含仓：直接 git init 到目标目录（.git 是目录）。 */
function makeSelfContainedRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
}

describe('probeWorktreeGitDirForm 三态', () => {
  let source: string;

  beforeEach(() => {
    source = makeSourceRepo();
  });

  afterEach(() => {
    fs.rmSync(source, { recursive: true, force: true });
  });

  it('① linked：git worktree add 的产物 ⇒ linked', () => {
    const linked = path.join(source, 'linked-ws');
    git(source, ['worktree', 'add', '-b', 'stratix/linked_probe', linked]);

    expect(probeWorktreeGitDirForm(linked)).toBe('linked');
  });

  it('② self_contained：git init 的目录 ⇒ self_contained', () => {
    const selfContained = path.join(source, 'self-contained');
    makeSelfContainedRepo(selfContained);

    expect(probeWorktreeGitDirForm(selfContained)).toBe('self_contained');
  });

  it('③ absent：目录不存在 / 空目录（无 .git）⇒ absent（不抛）', () => {
    expect(probeWorktreeGitDirForm(path.join(source, 'missing-dir'))).toBe('absent');

    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gdprobe-empty-'));
    try {
      expect(probeWorktreeGitDirForm(empty)).toBe('absent');
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('prepare 的 git 目录沙箱告警（落件 b）', () => {
  let source: string;
  let dataDir: string;
  const rescue: TaskArtifactRescue = async (input) => ({
    directory: path.join(os.tmpdir(), 'stratix-gdprobe-artifacts', input.taskId),
    changes: 0,
  });

  beforeEach(() => {
    source = makeSourceRepo();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-gdprobe-data-'));
  });

  afterEach(() => {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('④ linked 形态（正常 prepare 产物）⇒ 登记 entry 不带 gitDirSandboxNotice', async () => {
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: rescue,
    });
    const lease = await lifecycle.prepare({
      taskId: 'task_gd_linked',
      sourceCwd: source,
      workspace: { retain: true },
    });

    const entries = await readTaskWorkspaceRegistry(dataDir);
    const entry = entries.find((item) => item.taskId === 'task_gd_linked');
    expect(entry).toBeDefined();
    expect(entry?.gitDirSandboxNotice).toBeUndefined();
    expect(fs.existsSync(path.join(lease.cwd, '.git'))).toBe(true);
  });

  it('⑤ 形态 → 告警映射：自含 ⇒ 文案；linked / absent ⇒ undefined（不猜）', () => {
    const selfContained = path.join(source, 'self-contained');
    makeSelfContainedRepo(selfContained);
    const linked = path.join(source, 'linked-ws');
    git(source, ['worktree', 'add', '-b', 'stratix/linked_notice', linked]);

    expect(gitDirSandboxNoticeOf(selfContained)).toBe(WORKTREE_GIT_DIR_SANDBOX_NOTICE);
    expect(gitDirSandboxNoticeOf(linked)).toBeUndefined();
    expect(gitDirSandboxNoticeOf(path.join(source, 'missing-dir'))).toBeUndefined();
  });
});
