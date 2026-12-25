/**
 * 凭据预置（网关侧）—— @since task_1798201285815_37 · mission_1798090688666_26
 *
 * 覆盖 SPEC 的四条验收：
 *   ① 复制成功 + 权限 0600 断言；
 *   ② 复制失败 fail-fast（任务不派出）；
 *   ③ 越权 dest 拒绝；
 *   ④ 交付 commit 零凭据文件（.git/info/exclude 生效断言）。
 *
 * why 值不进合同：合同面只允许 {source, dest} 两个引用，出现 value/secret 这类键直接拒收
 *   （用例：parseTaskCredentialPresets 拒收未知键）。
 *
 * why 用真 git 仓库而不是假 git：排除这件事的真判据是 **git 自己认不认这个模式**
 *   （`git check-ignore` / `git add -A` 之后 ls-files 里有没有凭据文件），
 *   mock 出来的 git 证明不了任何事。
 */

import { execFileSync } from 'child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import type { TaskWorkspaceLease, TaskWorkspaceLifecycle } from '../../app/services/task-workspace-lifecycle';
import {
  applyCredentialPresets,
  readContractCredentialPresets,
  withCredentialPresetLifecycle,
} from '../agent/AgentOrchestrationService';
import { parseTaskCredentialPresets } from '../mcp/types';

async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/** 建一个真仓库 + 一个 linked worktree（凭据预置的真实落点）。 */
async function makeRepoWithWorktree(prefix: string): Promise<{
  repo: string;
  worktree: string;
  cleanup: () => Promise<void>;
}> {
  const base = await makeTempDir(prefix);
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'wt');
  await mkdir(repo, { recursive: true });
  git(repo, ['init', '-q', '.']);
  await writeFile(path.join(repo, 'README.md'), '# repo\n', 'utf8');
  git(repo, ['add', 'README.md']);
  git(repo, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'init']);
  git(repo, ['worktree', 'add', '-q', '-b', 'feat/credential-preset', worktree]);
  return {
    repo,
    worktree,
    cleanup: async () => {
      await rm(base, { recursive: true, force: true });
    },
  };
}

/** 建一份「凭据源」（文件 + 目录树），内容是假的令牌（**不是真凭据**）。 */
async function makeCredentialSource(prefix: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await makeTempDir(prefix);
  await mkdir(path.join(dir, 'nested'), { recursive: true });
  await writeFile(path.join(dir, 'token.json'), '{"token":"fake-for-test"}\n', 'utf8');
  await writeFile(path.join(dir, 'nested', 'cookie.txt'), 'fake-cookie\n', 'utf8');
  return { dir, cleanup: async () => { await rm(dir, { recursive: true, force: true }); } };
}

describe('凭据预置 —— 合同面（值不进合同）', () => {
  it('缺省 = 不预置（零行为差异）', () => {
    expect(parseTaskCredentialPresets(undefined)).toEqual({ ok: true, presets: [] });
    expect(parseTaskCredentialPresets(null)).toEqual({ ok: true, presets: [] });
  });

  it('正常条目被归一化', () => {
    const parsed = parseTaskCredentialPresets([{ source: '/home/u/.kling', dest: '.kling-home' }]);
    expect(parsed).toEqual({ ok: true, presets: [{ source: '/home/u/.kling', dest: '.kling-home' }] });
  });

  it('★ 值不进合同：出现 value / secret 之类键直接拒收', () => {
    const parsed = parseTaskCredentialPresets([
      { source: '/home/u/.kling', dest: '.kling-home', value: 'sk-real-token' },
    ]);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.error).toContain('值不进合同');
  });

  it('source 必须是主机绝对路径', () => {
    const parsed = parseTaskCredentialPresets([{ source: '~/.kling', dest: '.kling-home' }]);
    expect(parsed.ok).toBe(false);
  });

  it('source 也接受 file 型 SecretRef 引用（env / exec / store 不指向路径 ⇒ 拒收）', () => {
    const file = parseTaskCredentialPresets([{ source: { kind: 'file', path: '/home/u/.kling/token' }, dest: '.kling-home/token' }]);
    expect(file.ok).toBe(true);
    for (const kind of ['env', 'exec', 'store']) {
      const parsed = parseTaskCredentialPresets([{ source: { kind, path: '/x' }, dest: '.kling-home' }]);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? '' : parsed.error).toContain('file 型 SecretRef');
    }
  });

  it('dest 必须能落在 worktree 内（禁绝对路径 / .. / .git 段）', () => {
    for (const dest of ['/etc/passwd', '../escape', 'a/../../escape', '.git/config']) {
      const parsed = parseTaskCredentialPresets([{ source: '/home/u/.kling', dest }]);
      expect(parsed.ok).toBe(false);
    }
  });

  it('合同面读法：workspace.credentials 是鸭子类型地读出来的', () => {
    expect(readContractCredentialPresets({ credentials: [{ source: '/a', dest: 'b' }] })).toEqual([
      { source: '/a', dest: 'b' },
    ]);
    expect(readContractCredentialPresets({})).toEqual([]);
    expect(readContractCredentialPresets(undefined)).toEqual([]);
  });

  it('合同形状非法 ⇒ 抛错（fail-fast，任务不派出）', () => {
    expect(() => readContractCredentialPresets({ credentials: [{ source: '/a', dest: 'b', value: 'x' }] }))
      .toThrow(/凭据预置合同非法/);
  });
});

describe('凭据预置 —— 复制与权限', () => {
  it('复制成功：文件 0600、目录 0700（目录树整棵复制）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-');
    const source = await makeCredentialSource('credential-source-');
    try {
      const application = await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: source.dir, dest: '.kling-home' }],
      });

      expect(application.applied).toHaveLength(1);
      expect(application.applied[0].kind).toBe('directory');
      expect(application.applied[0].dest).toBe('.kling-home');
      // 值不落结果里（只有引用与落点）。
      expect(JSON.stringify(application)).not.toContain('fake-for-test');

      const fileMode = (await stat(path.join(worktree, '.kling-home', 'token.json'))).mode & 0o777;
      const nestedMode = (await stat(path.join(worktree, '.kling-home', 'nested', 'cookie.txt'))).mode & 0o777;
      const dirMode = (await stat(path.join(worktree, '.kling-home'))).mode & 0o777;
      expect(fileMode).toBe(0o600);
      expect(nestedMode).toBe(0o600);
      expect(dirMode).toBe(0o700);
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('单文件凭据同样 0600', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-file-');
    const source = await makeCredentialSource('credential-source-file-');
    try {
      await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: path.join(source.dir, 'token.json'), dest: '.kling-home/token.json' }],
      });
      const mode = (await stat(path.join(worktree, '.kling-home', 'token.json'))).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('file 型 SecretRef 形状的 source 也走得通（同一个复制引擎）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-secretref-');
    const source = await makeCredentialSource('credential-source-secretref-');
    try {
      await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{
          source: { kind: 'file', path: path.join(source.dir, 'token.json') },
          dest: '.kling-home/token.json',
        }],
      });
      const mode = (await stat(path.join(worktree, '.kling-home', 'token.json'))).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('★ 复制失败 fail-fast：源不存在 ⇒ 抛错（任务不派出）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-missing-');
    try {
      await expect(applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: '/nonexistent/credential-source', dest: '.kling-home' }],
      })).rejects.toThrow(/fail-fast/);
    } finally {
      await cleanup();
    }
  });

  it('★ 越权 dest 拒绝：逃出 worktree 一律拒（且不落任何文件）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-escape-');
    const source = await makeCredentialSource('credential-source-escape-');
    try {
      for (const dest of ['../escaped', '/tmp/escaped']) {
        await expect(applyCredentialPresets({
          worktreeDirectory: worktree,
          presets: [{ source: source.dir, dest }],
        })).rejects.toThrow(/凭据预置被拒/);
      }
      await expect(readFile(path.join(worktree, '..', 'escaped', 'token.json'), 'utf8')).rejects.toThrow();
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('空清单 = 零行为差异（不碰文件系统、不碰 git）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-empty-');
    try {
      const application = await applyCredentialPresets({ worktreeDirectory: worktree, presets: [] });
      expect(application).toEqual({ applied: [], excludeFile: null });
      const exclude = path.join(worktree, '.git', 'info', 'exclude');
      await expect(readFile(exclude, 'utf8')).rejects.toThrow();
    } finally {
      await cleanup();
    }
  });
});

describe('凭据预置 —— git 排除（交付 commit 零凭据文件）', () => {
  it('★ 预置目录写进 git 真正认的 exclude 文件；git add -A 之后凭据文件不在索引里', async () => {
    const { repo, worktree, cleanup } = await makeRepoWithWorktree('credential-preset-exclude-');
    const source = await makeCredentialSource('credential-source-exclude-');
    try {
      const application = await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: source.dir, dest: '.kling-home' }],
      });
      expect(application.excludeFile).not.toBeNull();
      expect(application.excludeFile).toContain(path.join('info', 'exclude'));
      // 模式落在 exclude 文件里。
      const excludeText = await readFile(application.excludeFile as string, 'utf8');
      expect(excludeText).toContain('/.kling-home/');
      // git 自己认这个模式（判据 = check-ignore 的来源行）。
      const checkIgnore = git(worktree, ['check-ignore', '-v', '.kling-home/token.json']);
      expect(checkIgnore).toContain('info/exclude');
      // 交付面：git add -A 之后索引里没有凭据文件；status 也是干净的。
      git(worktree, ['add', '-A']);
      const tracked = git(worktree, ['ls-files']).split('\n').filter((line) => line.length > 0);
      expect(tracked).not.toContain('.kling-home/token.json');
      expect(tracked).not.toContain('.kling-home/nested/cookie.txt');
      expect(git(worktree, ['status', '--porcelain']).trim()).toBe('');
      // exclude 文件落在共用 git 目录里（worktree 的 .git 是文件，git 只认共用那一份）。
      expect(application.excludeFile?.startsWith(repo)).toBe(true);
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('排除是幂等的（重复预置不重复写模式）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-idempotent-');
    const source = await makeCredentialSource('credential-source-idempotent-');
    try {
      const first = await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: source.dir, dest: '.kling-home' }],
      });
      const second = await applyCredentialPresets({
        worktreeDirectory: worktree,
        presets: [{ source: source.dir, dest: '.kling-home' }],
      });
      expect(second.excludeFile).toBe(first.excludeFile);
      const excludeText = await readFile(second.excludeFile as string, 'utf8');
      expect(excludeText.split('\n').filter((line) => line.trim() === '/.kling-home/')).toHaveLength(1);
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });
});

describe('凭据预置 —— 接线（worktree 准备相位）', () => {
  function fakeLifecycle(directory: string): TaskWorkspaceLifecycle {
    return {
      prepare: async (): Promise<TaskWorkspaceLease> => ({
        cwd: directory,
        branch: 'stratix/test',
        baseCommit: 'HEAD',
        executionEnvironment: { dataDir: '/tmp/data', logDir: '/tmp/logs' },
        reviewDelivery: async () => null,
        settle: async () => ({
          directory,
          branch: 'stratix/test',
          headCommit: 'HEAD',
          retained: true,
          artifactDirectory: null,
        }),
      }),
    };
  }

  it('prepare 之后凭据已就位（worker 看得见之前就备好了）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-wiring-');
    const source = await makeCredentialSource('credential-source-wiring-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await lifecycle.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: {
          credentials: [{ source: source.dir, dest: '.kling-home' }],
        } as never,
      });
      const content = await readFile(path.join(worktree, '.kling-home', 'token.json'), 'utf8');
      expect(content).toContain('fake-for-test');
    } finally {
      await source.cleanup();
      await cleanup();
    }
  });

  it('★ 复制失败 ⇒ prepare 失败（任务不派出）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-wiring-fail-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await expect(lifecycle.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: {
          credentials: [{ source: '/nonexistent/source', dest: '.kling-home' }],
        } as never,
      })).rejects.toThrow(/fail-fast/);
    } finally {
      await cleanup();
    }
  });

  it('不带 credentials 的派单行为零差异（prepare 原样通过）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('credential-preset-wiring-zero-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      const lease = await lifecycle.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: {},
      });
      expect(lease.cwd).toBe(worktree);
    } finally {
      await cleanup();
    }
  });

  it('托管器的 restore 接缝原样透传（包裹不吞掉恢复能力）', () => {
    const restore = async () => null;
    const withRestore = withCredentialPresetLifecycle({
      ...fakeLifecycle('/tmp/whatever'),
      restore,
    });
    expect(withRestore.restore).toBe(restore);
    const withoutRestore = withCredentialPresetLifecycle(fakeLifecycle('/tmp/whatever'));
    expect(withoutRestore.restore).toBeUndefined();
  });
});
