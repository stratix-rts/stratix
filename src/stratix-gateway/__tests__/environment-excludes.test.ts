/**
 * prepWorkspace 环境产物排除 —— @since task_1798573079346_1 · mission_1798572022726_45
 *
 * 覆盖 SPEC 的三组验收：
 *   ① 环境产物物化后 `git add -A` 不进索引（ls-files 断言）；
 *   ② 交付审计不因 exclude 条目报越界（审计面可见：untracked 枚举走
 *      `git ls-files --others --exclude-standard`，git 自己认 exclude ⇒
 *      产物根本不进枚举 ⇒ 不会被卷进 writeScope 判定 —— 用真审计器钉）；
 *   ③ 合同扩展键生效：追加条目后新噪声文件也被排除；未知键拒收。
 *
 * why 用真 git 仓库而不是 mock git：排除的真判据是「git 自己认不认这个模式」
 *   （`git check-ignore` / `git add -A` 之后 `ls-files` 里没有该文件），
 *   mock git 证明不了任何事（与 credential-preset.test.ts 同一钉法）。
 *
 * why 审计用例跑真 reviewer：createNodeTaskDeliveryReviewer 的 untracked 枚举腿
 *   就是交付审计的事实源（G2 同一把尺）—— mock 它等于没钉。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../../app/services/task-delivery-node';
import type { TaskDeliveryContract } from '../../core/types';
import {
  applyEnvironmentExcludes,
  readContractEnvironmentExcludes,
  withCredentialPresetLifecycle,
} from '../agent/AgentOrchestrationService';
import { parseTaskEnvironmentExcludes } from '../mcp/types';

/** prepWorkspace 缺省清单的四类产物（与 AgentOrchestrationService 内置清单逐字对齐）。 */
const DEFAULT_PRODUCTS: ReadonlyArray<{ readonly path: string; readonly ignorePattern: string }> = [
  // why node_modules 的断言模式不带尾斜杠：它以软链形态物化，git 对「软链之后」的
  // 路径不展开 —— 尾斜杠（目录）模式撞不上软链本体；无尾斜杠模式盖住本体。
  { path: 'node_modules', ignorePattern: '/node_modules' },
  { path: 'scripts/repo-split/dev-fallback-manifest.json', ignorePattern: '/scripts/repo-split/dev-fallback-manifest.json' },
  { path: '.git-local', ignorePattern: '/.git-local/' },
  { path: '.stratix-scratch', ignorePattern: '/.stratix-scratch/' },
];

async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/** 建一个真仓库 + 一个 linked worktree（prepWorkspace 排除的真实落点）。 */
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
  git(repo, ['worktree', 'add', '-q', '-b', 'feat/env-excludes', worktree]);
  return {
    repo,
    worktree,
    cleanup: async () => {
      await rm(base, { recursive: true, force: true });
    },
  };
}

/** 在 worktree 里物化四类默认环境产物（模拟验收链的真实噪声现场）。 */
async function materializeDefaultProducts(worktree: string): Promise<void> {
  await mkdir(path.join(worktree, 'node_modules', 'some-pkg'), { recursive: true });
  await writeFile(path.join(worktree, 'node_modules', 'some-pkg', 'index.js'), 'x\n', 'utf8');
  await mkdir(path.join(worktree, 'scripts', 'repo-split'), { recursive: true });
  await writeFile(
    path.join(worktree, 'scripts', 'repo-split', 'dev-fallback-manifest.json'),
    '{"materialized":true}\n',
    'utf8',
  );
  await mkdir(path.join(worktree, '.git-local'), { recursive: true });
  await writeFile(path.join(worktree, '.git-local', 'migrated-ref'), 'ref\n', 'utf8');
  await mkdir(path.join(worktree, '.stratix-scratch'), { recursive: true });
  await writeFile(path.join(worktree, '.stratix-scratch', 'probe.txt'), 'probe\n', 'utf8');
}

describe('环境产物排除 —— 合同面（parseTaskEnvironmentExcludes）', () => {
  it('缺省 = 不追加（只用内置缺省清单，行为零差异）', () => {
    expect(parseTaskEnvironmentExcludes(undefined)).toEqual({ ok: true, excludes: [] });
    expect(parseTaskEnvironmentExcludes(null)).toEqual({ ok: true, excludes: [] });
    expect(readContractEnvironmentExcludes({})).toEqual([]);
    expect(readContractEnvironmentExcludes(undefined)).toEqual([]);
  });

  it('正常条目被归一化（trim + 折叠冗余段）', () => {
    const parsed = parseTaskEnvironmentExcludes([{ pattern: ' tmp/noise/ ' }]);
    expect(parsed).toEqual({ ok: true, excludes: ['tmp/noise'] });
  });

  it('★ 未知键拒收（照 parseTaskCredentialPresets 范式）', () => {
    const parsed = parseTaskEnvironmentExcludes([{ pattern: 'tmp/x', value: 'boom' }]);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.error).toContain('未知键');
    expect(() => readContractEnvironmentExcludes({ environment_excludes: [{ pattern: 'tmp/x', value: 'boom' }] }))
      .toThrow(/环境产物排除合同非法/);
  });

  it('禁用形状拒收：绝对路径 / .. 段 / .git 段 / 反斜杠 / 空串', () => {
    for (const pattern of ['/etc/passwd', '../escape', 'a/../../escape', '.git/config', 'a\\b', '   ']) {
      const parsed = parseTaskEnvironmentExcludes([{ pattern }]);
      expect(parsed.ok).toBe(false);
    }
  });

  it('同名条目按合同面去重', () => {
    const parsed = parseTaskEnvironmentExcludes([{ pattern: 'tmp/x' }, { pattern: ' tmp/x/ ' }]);
    expect(parsed).toEqual({ ok: true, excludes: ['tmp/x'] });
  });

  it('超上限拒收', () => {
    const raw = Array.from({ length: 33 }, (_, index) => ({ pattern: `tmp/n${index}` }));
    expect(parseTaskEnvironmentExcludes(raw).ok).toBe(false);
  });
});

describe('环境产物排除 —— git 排除（git add -A 不进索引）', () => {
  it('★ 缺省清单四类产物物化后，git add -A 之后索引里一条都没有', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-default-');
    try {
      await materializeDefaultProducts(worktree);
      const application = await applyEnvironmentExcludes({ worktreeDirectory: worktree });
      expect(application.excludeFile).toContain(path.join('info', 'exclude'));
      // 四条缺省模式都在 exclude 文件里（node_modules 不带尾斜杠盖软链本体，其余目录带尾斜杠）。
      const excludeText = await readFile(application.excludeFile, 'utf8');
      expect(excludeText).toContain('/node_modules');
      expect(excludeText).toContain('/scripts/repo-split/dev-fallback-manifest.json');
      expect(excludeText).toContain('/.git-local/');
      expect(excludeText).toContain('/.stratix-scratch/');
      // git 自己认这些模式（判据 = check-ignore 的来源行）。
      for (const product of DEFAULT_PRODUCTS) {
        if (product.path === 'node_modules') {
          // 软链形态（共享检出软链家族的真实物化形态）：真实目录换成软链，链本体被无尾斜杠模式命中。
          await rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
          await symlink('/nonexistent/env-excludes-target', path.join(worktree, 'node_modules'), 'dir');
        }
        const checkIgnore = git(worktree, ['check-ignore', '-v', product.path]);
        expect(checkIgnore).toContain('info/exclude');
      }
      // 交付面：git add -A 之后索引里没有环境产物；status 也是干净的。
      git(worktree, ['add', '-A']);
      const tracked = git(worktree, ['ls-files']).split('\n').filter((line) => line.length > 0);
      expect(tracked).toEqual(['README.md']);
      expect(git(worktree, ['status', '--porcelain']).trim()).toBe('');
      // exclude 落点在共用 git 目录（worktree 的 .git 是文件，git 只认共用那一份）。
      expect(application.excludeFile.startsWith(worktree)).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('已存在的 exclude 内容追加不覆盖；重复 prep 幂等（不重复写行）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-idempotent-');
    try {
      // exclude 落点在**主检出**的共用 git 目录（worktree 的 .git 是文件，git 只认共用那一份）。
      const excludeFile = path.join(worktree, '..', 'repo', '.git', 'info', 'exclude');
      await mkdir(path.dirname(excludeFile), { recursive: true });
      await writeFile(excludeFile, '# 手写条目\nmy-manual-entry\n', 'utf8');
      const first = await applyEnvironmentExcludes({ worktreeDirectory: worktree });
      const second = await applyEnvironmentExcludes({ worktreeDirectory: worktree, excludes: ['tmp/noise'] });
      expect(second.excludeFile).toBe(first.excludeFile);
      const text = await readFile(excludeFile, 'utf8');
      expect(text).toContain('my-manual-entry');
      expect(text.split('\n').filter((line) => line.trim() === '/node_modules')).toHaveLength(1);
      expect(text.split('\n').filter((line) => line.trim() === '/tmp/noise')).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it('主检出直用（.git 是目录）同样生效', async () => {
    const base = await makeTempDir('env-excludes-main-');
    const repo = path.join(base, 'repo');
    try {
      await mkdir(repo, { recursive: true });
      git(repo, ['init', '-q', '.']);
      await writeFile(path.join(repo, 'README.md'), '# repo\n', 'utf8');
      git(repo, ['add', 'README.md']);
      git(repo, ['-c', 'user.email=w@e.invalid', '-c', 'user.name=w', 'commit', '-q', '-m', 'init']);
      await applyEnvironmentExcludes({ worktreeDirectory: repo });
      const checkIgnore = git(repo, ['check-ignore', '-v', 'node_modules']);
      expect(checkIgnore).toContain('info/exclude');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe('环境产物排除 —— 合同扩展键生效（追加条目 + 未知键拒收）', () => {
  it('★ 合同追加条目后，新噪声文件也被 git 排除（add -A 不进索引）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-contract-');
    try {
      const excludes = readContractEnvironmentExcludes({
        environment_excludes: [{ pattern: 'tmp/generated/' }],
      });
      await applyEnvironmentExcludes({ worktreeDirectory: worktree, excludes });
      await mkdir(path.join(worktree, 'tmp', 'generated'), { recursive: true });
      await writeFile(path.join(worktree, 'tmp', 'generated', 'noise.txt'), 'noise\n', 'utf8');
      git(worktree, ['add', '-A']);
      const tracked = git(worktree, ['ls-files']).split('\n').filter((line) => line.length > 0);
      expect(tracked).toEqual(['README.md']);
      expect(tracked).not.toContain('tmp/generated/noise.txt');
    } finally {
      await cleanup();
    }
  });
});

describe('环境产物排除 —— 交付审计不因 exclude 条目报越界（真 reviewer）', () => {
  function contract(allowedPaths: readonly string[]): TaskDeliveryContract {
    return { allowedPaths, forbiddenPaths: [], verificationCommands: ['git rev-parse HEAD'] };
  }

  it('★ 缺省清单产物物化后，G2 审计的 changes / writeScope 不含产物（越界零误伤）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-audit-');
    try {
      await materializeDefaultProducts(worktree);
      await applyEnvironmentExcludes({ worktreeDirectory: worktree });
      const reviewer = createNodeTaskDeliveryReviewer({ logger: () => undefined });
      // node_modules 以软链形态物化（共享检出软链家族的真实形态）：真实目录会撞
      // node_modules_real_directory 门禁（那是另一条真实闸，不是本单钉的越界面）。
      await rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
      await symlink('/nonexistent/env-excludes-target', path.join(worktree, 'node_modules'), 'dir');
      const review = await reviewer({
        taskId: 'task_test',
        cwd: worktree,
        baseCommit: git(worktree, ['rev-parse', 'HEAD']).trim(),
        contract: contract(['src']),
        auditPath: path.join(worktree, '.stratix-scratch', 'audit.json'),
      });
      expect(['completed', 'passed']).toContain(review.status);
      const changes = review.audit.changes;
      // 合同外的环境产物一条都不进 changes（被 git 排除 ⇒ 枚举腿看不见）。
      for (const product of DEFAULT_PRODUCTS) {
        expect(changes).not.toContain(product.path);
        expect(changes.some((entry) => entry.startsWith(`${product.path}/`))).toBe(false);
      }
      expect(review.audit.writeScope.violations).toEqual([]);
      // 留痕面：.stratix-scratch 是枚举点既有整目录豁免 —— 产物没进 untracked 枚举
      // （被 exclude 挡在枚举腿外）⇒ 连既有豁免都零命中，不得出现 scratch 留痕键。
      expect(
        (review.audit as { readonly scratchExclusions?: readonly string[] }).scratchExclusions,
      ).toBeUndefined();
    } finally {
      await cleanup();
    }
  });

  it('对照腿：不写 exclude 时同批产物会被枚举成越界（排除是本单生效的原因）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-audit-ctl-');
    try {
      await materializeDefaultProducts(worktree);
      // .stratix-scratch 是审计枚举点的既有整目录豁免，对照腿用它之外的两类产物。
      const reviewer = createNodeTaskDeliveryReviewer({ logger: () => undefined });
      const review = await reviewer({
        taskId: 'task_test',
        cwd: worktree,
        baseCommit: git(worktree, ['rev-parse', 'HEAD']).trim(),
        contract: contract(['src']),
        auditPath: path.join(worktree, '.stratix-scratch', 'audit.json'),
      });
      expect(review.audit.changes).toContain('scripts/repo-split/dev-fallback-manifest.json');
      // node_modules 以目录形态物化时 git 折叠成「目录内文件」条目（.git-local 同形）——
      // 关键判据：产物没写 exclude 时**确实进 changes**（排除是本单生效的原因）。
      expect(review.audit.changes.some((entry) => entry.startsWith('node_modules/'))).toBe(true);
      expect(review.audit.changes.some((entry) => entry.startsWith('.git-local/'))).toBe(true);
    } finally {
      await cleanup();
    }
  });
});

describe('环境产物排除 —— 接线（worktree 准备相位，与凭据预置同生命周期）', () => {
  function fakeLifecycle(directory: string): import('../../app/services/task-workspace-lifecycle').TaskWorkspaceLifecycle {
    return {
      prepare: async () => ({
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

  it('prepare 之后排除已生效（worker 开跑前缺省清单已在 exclude 里）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-wiring-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await lifecycle.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: {},
      });
      const checkIgnore = git(worktree, ['check-ignore', '-v', 'node_modules']);
      expect(checkIgnore).toContain('info/exclude');
    } finally {
      await cleanup();
    }
  });

  it('合同追加键随同一道闸生效；形状非法 ⇒ prepare 失败（fail-fast，任务不派出）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-wiring-contract-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await lifecycle.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: { environment_excludes: [{ pattern: 'tmp/generated/' }] } as never,
      });
      const checkIgnore = git(worktree, ['check-ignore', '-v', 'tmp/generated/noise.txt']);
      expect(checkIgnore).toContain('info/exclude');

      const bad = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await expect(bad.prepare({
        taskId: 'task_test',
        sourceCwd: worktree,
        workspace: { environment_excludes: [{ pattern: 'tmp/x', value: 'boom' }] } as never,
      })).rejects.toThrow(/环境产物排除合同非法/);
    } finally {
      await cleanup();
    }
  });

  it('排除写不进去 ⇒ 抛错（fail-fast，与凭据预置同一铁律）', async () => {
    const base = await makeTempDir('env-excludes-readonly-');
    const fake = path.join(base, 'not-a-worktree');
    await mkdir(fake, { recursive: true });
    try {
      // 不是 git 工作区（缺 .git）⇒ 落点解析抛错。
      await expect(applyEnvironmentExcludes({ worktreeDirectory: fake })).rejects.toThrow();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('node_modules 软链形态照常覆盖（排除模式先于软链物化写入）', async () => {
    const { worktree, cleanup } = await makeRepoWithWorktree('env-excludes-symlink-');
    try {
      const lifecycle = withCredentialPresetLifecycle(fakeLifecycle(worktree));
      await lifecycle.prepare({ taskId: 'task_test', sourceCwd: worktree, workspace: {} });
      // 模拟托管器随后物化的 node_modules 软链：排除模式照旧命中。
      await symlink('/nonexistent/target', path.join(worktree, 'node_modules'), 'dir');
      const checkIgnore = git(worktree, ['check-ignore', '-v', 'node_modules']);
      expect(checkIgnore).toContain('info/exclude');
    } finally {
      await cleanup();
    }
  });
});
