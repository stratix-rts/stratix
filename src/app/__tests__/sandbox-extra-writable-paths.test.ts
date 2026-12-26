/**
 * 文件职责：**附加可写仓路径**（@since task_1797877158370_79）的契约守卫。
 *
 * 事故背景（task_1797865668123_59 · m97，工作区即 world 仓）：worker 沙箱 `bwrap --ro-bind / /`
 *   只把 stratix 任务工作树、execution/{data,logs}、/tmp 等列入可写 ⇒ world 仓
 *   （/home/hotjp/Work/stratix-world）落在**只读根**里 ⇒ `git switch -c` 写 .git/refs 撞
 *   EROFS（只读文件系统）⇒ 任何交付都落不下；worker 连提两问阻塞，父会话只能手工把 world 仓
 *   克隆进 execution/data/world-clone 才解堵。
 *
 * 本单的口径（缺省零回归）：
 *   ① **不带**该字段 ⇒ bwrap bind 清单与本单之前**逐字相同**；
 *   ② **带**该字段 ⇒ 清单末尾**多一条** rw bind（附加可写仓）；
 *   ③ 路径不合法（相对 / ".." / ".git" / "/" / \/proc·\/dev 之下）⇒ 派单面零副作用拒收、
 *      沙箱面不给洞（纵深防御）。
 *
 * 覆盖四块：
 *   ① 白名单清单（结构）：带字段多一条 / 不带逐字相同；
 *   ② bwrap argv（形状）：每个可写目录一对 `--bind <dir> <dir>`；
 *   ③ 路径校验尺（纯函数向量）：合法收 / 非法拒；
 *   ④ 真 bwrap 冒烟（环境探测）：附加可写仓里 `git switch -c` 成功（m97 事故复现），
 *      不点名的仓仍然只读。
 *
 * 边界：只用临时目录 —— **绝不写真检出、绝不写真实 world 仓**。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  buildPidNamespaceInvocation,
  readHostPidNamespace,
} from '../services/cli-transport/pid-namespace-command';
import {
  buildSandboxWhitelist,
  checkExtraWritablePath,
  resolveExtraWritableGitDirs,
} from '../services/cli-transport/sandbox-whitelist';
import { detectSandboxAvailability } from '../services/cli-transport/sandbox-availability';

/** 临时根落在真正的系统 `/tmp`。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, prefix));
  roots.push(dir);
  return dir;
}

/**
 * **不在 `/tmp` 下**的临时根。
 * why：`/tmp` 恒在沙箱白名单里 ⇒ 放在它下面的东西在沙箱内**可写** ——
 *   「未点名的仓仍然只读」这类断言只有在它们**不在 /tmp 下**时才测得出来
 *   （与 sandbox-whitelist.test.ts 的同名 helper 同款理由）。
 */
function outsideTmpDir(prefix: string): string {
  const preferred = fs.existsSync('/var/tmp') ? '/var/tmp' : os.homedir();
  let base = preferred;
  try {
    const dir = fs.mkdtempSync(path.join(base, prefix));
    roots.push(dir);
    return dir;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EROFS' && code !== 'EACCES' && code !== 'EPERM') throw error;
    base = process.cwd();
  }
  const dir = fs.mkdtempSync(path.join(base, prefix));
  roots.push(dir);
  return dir;
}

/** 造一个任务工作区布局（真机同形：`<root>/task-workspaces/<id>/{worktree,execution/data,execution/logs}`）。 */
function taskWorkspaceLayout(prefix: string): {
  readonly root: string;
  readonly worktree: string;
  readonly dataDir: string;
  readonly logDir: string;
} {
  const root = tempDir(prefix);
  const worktree = path.join(root, 'task-workspaces', 't1', 'worktree');
  const dataDir = path.join(root, 'task-workspaces', 't1', 'execution', 'data');
  const logDir = path.join(root, 'task-workspaces', 't1', 'execution', 'logs');
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  return { root, worktree, dataDir, logDir };
}

/** 白名单的**基线输入**（不带附加可写仓 —— 那是本单引入前的形状）。 */
function baseInput(layout: ReturnType<typeof taskWorkspaceLayout>): {
  readonly workspacePath: string;
  readonly executionDirs: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
} {
  return {
    workspacePath: layout.worktree,
    executionDirs: [layout.dataDir, layout.logDir],
    env: {},
    // 主目录指向一个空的临时目录 ⇒ 缓存类条目（~/.npm 等）不存在 ⇒ 清单只含确定项。
    homeDir: tempDir('stratix-ro-home-'),
  };
}

/** argv 里所有 `--bind <dir>` 的目录（成对出现时只取一次源）。 */
function boundDirs(args: readonly string[]): string[] {
  const dirs: string[] = [];
  args.forEach((arg, index) => {
    if (arg !== '--bind') return;
    const dir = args[index + 1];
    if (dir === undefined) return;
    if (!dirs.includes(dir)) dirs.push(dir);
  });
  return dirs;
}

/**
 * 造一个**链接 worktree**（R4 同形）：主检出 + `git worktree add -b probe <主检出>/worktrees/wt`。
 * `.git` 在 worktree 里是**文件**（`gitdir: <主检出>/.git/worktrees/wt`），objects/refs 在主检出的 `.git/` 里。
 */
function makeLinkedWorktree(prefix: string, base: (prefix: string) => string): {
  readonly repo: string;
  readonly worktree: string;
  readonly gitDir: string;
  readonly commonGitDir: string;
} {
  const repo = base(prefix);
  const git = (args: readonly string[]): void => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr}`);
  };
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n', 'utf8');
  git(['add', 'README.md']);
  git(['-c', 'user.email=probe@example.com', '-c', 'user.name=probe', 'commit', '-q', '-m', 'init']);
  const worktree = path.join(repo, 'worktrees', 'wt');
  git(['worktree', 'add', '-q', '-b', 'probe', worktree]);
  return {
    repo,
    worktree,
    gitDir: path.join(repo, '.git', 'worktrees', 'wt'),
    commonGitDir: path.join(repo, '.git'),
  };
}

// ============================================================================
// ① 白名单清单（结构）
// ============================================================================

describe('附加可写仓路径：白名单清单（带字段多一条 / 不带逐字相同）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('不带该字段 ⇒ 清单与「显式给空数组」**逐字相同**（新增输入项不扰动既有清单）', () => {
    const layout = taskWorkspaceLayout('stratix-rw-base-');
    const base = baseInput(layout);

    const without = buildSandboxWhitelist(base);
    const withEmpty = buildSandboxWhitelist({ ...base, extraWritableDirs: [] });

    expect(withEmpty).toEqual(without);
  });

  test('带该字段 ⇒ 清单末尾**多一条**可写洞，其余条目一字不动', () => {
    const layout = taskWorkspaceLayout('stratix-rw-one-');
    const base = baseInput(layout);
    const world = tempDir('stratix-rw-world-');

    const without = buildSandboxWhitelist(base);
    const withWorld = buildSandboxWhitelist({ ...base, extraWritableDirs: [world] });

    // 只多一条，且就在末尾（既有条目逐字不动）。
    expect(withWorld).toEqual([...without, world]);
    expect(withWorld.length).toBe(without.length + 1);
  });

  test('bwrap argv：每个可写目录一对 --bind <dir> <dir>；带字段 ⇒ 多一对', () => {
    const layout = taskWorkspaceLayout('stratix-rw-argv-');
    const base = baseInput(layout);
    const world = tempDir('stratix-rw-argv-world-');

    const without = buildPidNamespaceInvocation('bash', ['-lc', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: buildSandboxWhitelist(base),
    });
    const withWorld = buildPidNamespaceInvocation('bash', ['-lc', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: buildSandboxWhitelist({ ...base, extraWritableDirs: [world] }),
    });

    expect(boundDirs(withWorld.args)).toEqual([...boundDirs(without.args), world]);
    // 每个洞的源与目标是同一个路径（--bind <dir> <dir>）。
    const worldIndex = withWorld.args.indexOf(world);
    expect(withWorld.args[worldIndex - 1]).toBe('--bind');
    expect(withWorld.args[worldIndex + 1]).toBe(world);
  });

  test('不存在的路径不给洞（bwrap 碰到不存在的 bind 源会整体起不来）', () => {
    const layout = taskWorkspaceLayout('stratix-rw-missing-');
    const base = baseInput(layout);
    const missing = path.join(layout.root, 'not-there');

    const without = buildSandboxWhitelist(base);
    const withMissing = buildSandboxWhitelist({ ...base, extraWritableDirs: [missing] });

    expect(withMissing).toEqual(without);
    expect(withMissing).not.toContain(missing);
  });

  test('非法路径不给洞（纵深防御：派单面已零副作用拒收，这里再挡一次）', () => {
    const layout = taskWorkspaceLayout('stratix-rw-illegal-');
    const base = baseInput(layout);

    const without = buildSandboxWhitelist(base);
    const withIllegal = buildSandboxWhitelist({
      ...base,
      extraWritableDirs: ['relative/path', '/home/user/../etc', '/home/user/repo/.git', '/', '/proc/self'],
    });

    expect(withIllegal).toEqual(without);
  });
});

// ============================================================================
// ② 路径校验尺（纯函数向量）
// ============================================================================

describe('附加可写仓路径：校验尺（同一把尺，派单面与沙箱面共用）', () => {
  test('合法绝对路径收（尾斜杠归一）', () => {
    expect(checkExtraWritablePath('/home/user/Work/stratix-world')).toEqual({
      ok: true,
      path: '/home/user/Work/stratix-world',
    });
    expect(checkExtraWritablePath('/home/user/Work/stratix-world/')).toEqual({
      ok: true,
      path: '/home/user/Work/stratix-world',
    });
    expect(checkExtraWritablePath('  /home/user/Work/stratix-world  ')).toEqual({
      ok: true,
      path: '/home/user/Work/stratix-world',
    });
  });

  test('非法路径逐条拒（相对 / .. / .git / 根 / /proc·/dev / 空 / 反斜杠）', () => {
    const rejected = [
      'relative/path',
      './relative',
      '/home/user/../etc',
      '/home/user/repo/.git',
      '/home/user/repo/.git/refs',
      '/',
      '/proc',
      '/proc/self',
      '/dev',
      '',
      '   ',
      '/home/user\\repo',
    ];
    for (const candidate of rejected) {
      const result = checkExtraWritablePath(candidate);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason.length).toBeGreaterThan(0);
    }
  });
});

// ============================================================================
// ②' 链接 worktree 的 git 目录（task_1798293693153_11 · R4 事故 · mission_35）
// ============================================================================

describe('附加可写仓路径：链接 worktree 的 git 目录（R4 事故）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('点名链接 worktree ⇒ 清单在它之后多两条：gitdir + 公共 gitdir；主检出本身不进清单', () => {
    const layout = taskWorkspaceLayout('stratix-rw-wt-');
    const base = baseInput(layout);
    const linked = makeLinkedWorktree('stratix-rw-wt-repo-', tempDir);
    // 夹具自证：与 r4-board-m1 同形（`.git` 是文件）。
    expect(fs.statSync(path.join(linked.worktree, '.git')).isFile()).toBe(true);

    const without = buildSandboxWhitelist(base);
    const withWt = buildSandboxWhitelist({ ...base, extraWritableDirs: [linked.worktree] });

    expect(withWt).toEqual([...without, linked.worktree, linked.gitDir, linked.commonGitDir]);
    // 主检出的工作树不放开（只带出 .git 下的目录）。
    expect(withWt).not.toContain(linked.repo);

    // bwrap argv：三个洞各一对 --bind <dir> <dir>。
    const invocation = buildPidNamespaceInvocation('/bin/sh', ['-c', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: withWt,
    });
    expect(boundDirs(invocation.args)).toEqual([...without, linked.worktree, linked.gitDir, linked.commonGitDir]);
  });

  test('点名普通仓 / 主检出（.git 是目录）⇒ 不另开 .git（父 bind 已覆盖）', () => {
    const layout = taskWorkspaceLayout('stratix-rw-plain-');
    const base = baseInput(layout);
    const repo = tempDir('stratix-rw-plain-repo-');
    spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);

    const without = buildSandboxWhitelist(base);
    expect(buildSandboxWhitelist({ ...base, extraWritableDirs: [repo] })).toEqual([...without, repo]);
  });

  test('resolveExtraWritableGitDirs 纯向量：无 .git ⇒ 空；同仓两个 worktree ⇒ 公共 gitdir 只出一次；gitdir 目录没了 ⇒ 不给那个洞', () => {
    const plain = tempDir('stratix-rw-vec-plain-');
    expect(resolveExtraWritableGitDirs([plain])).toEqual([]);

    const linked = makeLinkedWorktree('stratix-rw-vec-repo-', tempDir);
    expect(resolveExtraWritableGitDirs([linked.worktree])).toEqual([linked.gitDir, linked.commonGitDir]);

    const second = path.join(linked.repo, 'worktrees', 'wt2');
    const added = spawnSync('git', ['-C', linked.repo, 'worktree', 'add', '-q', '-b', 'probe2', second], {
      encoding: 'utf-8',
    });
    expect(added.status).toBe(0);
    expect(resolveExtraWritableGitDirs([linked.worktree, second])).toEqual([
      linked.gitDir,
      linked.commonGitDir,
      path.join(linked.repo, '.git', 'worktrees', 'wt2'),
    ]);

    // 陈旧 worktree：`.git` 文件还在、gitdir 目录没了 ⇒ 那个洞不给（bwrap 碰到坏 bind 源整体起不来）。
    fs.rmSync(linked.gitDir, { recursive: true, force: true });
    expect(resolveExtraWritableGitDirs([linked.worktree])).toEqual([linked.commonGitDir]);
  });
});

// ============================================================================
// ③ 真 bwrap 冒烟（环境探测；m97 事故复现）
// ============================================================================

describe('附加可写仓路径：真 bwrap 冒烟（m97 事故复现）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const available = detectSandboxAvailability().available;

  if (!available) {
    // 环境探测：本机没有 bwrap ⇒ 跳过（唯一允许的 skip，原因写在这里）。
    test.skip('本机没有 bwrap（bwrap --version 失败）⇒ 跳过真沙箱冒烟', () => {
      expect(available).toBe(false);
    });
    return;
  }

  /** 造一个真 git 仓（有一个提交）—— 复现 m97 的 `git switch -c` 写 refs 场景。 */
  function makeGitRepo(prefix: string): string {
    // 不在 /tmp 下：/tmp 恒在白名单里 ⇒ 放它下面就测不出「只读根」那一半了。
    const repo = outsideTmpDir(prefix);
    const git = (args: readonly string[]): number =>
      spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' }).status ?? 1;
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'probe\n', 'utf8');
    git(['add', 'README.md']);
    git(['-c', 'user.email=probe@example.com', '-c', 'user.name=probe', 'commit', '-q', '-m', 'init']);
    return repo;
  }

  /** 在沙箱里跑一条命令，回落退出码与输出。 */
  function runInSandbox(script: string, writableDirs: readonly string[]): {
    readonly status: number | null;
    readonly stdout: string;
  } {
    const invocation = buildPidNamespaceInvocation('/bin/sh', ['-c', script], readHostPidNamespace(), {
      roRoot: true,
      writableDirs,
    });
    const result = spawnSync(invocation.command, [...invocation.args], {
      encoding: 'utf-8',
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout };
  }

  test('附加可写仓：git switch -c 成功（refs 可写）；不点名 ⇒ 同样的命令撞只读根失败', () => {
    const layout = taskWorkspaceLayout('stratix-rw-real-');
    const base = baseInput(layout);
    const world = makeGitRepo('stratix-rw-real-world-');

    // ① 不点名 world 仓 ⇒ `git switch -c` 写 .git/refs 撞 EROFS（m97 事故原样）。
    const denied = runInSandbox(
      `git -C ${world} switch -c probe-denied >/dev/null 2>&1; echo "rc=$?"`,
      buildSandboxWhitelist(base),
    );
    expect(denied.stdout).toContain('rc=');
    expect(denied.stdout).not.toContain('rc=0');

    // ② 点名（附加可写仓）⇒ 同一个命令成功（refs 可写）。
    const allowed = runInSandbox(
      `git -C ${world} switch -c probe-allowed >/dev/null 2>&1; echo "rc=$?"`,
      buildSandboxWhitelist({ ...base, extraWritableDirs: [world] }),
    );
    expect(allowed.stdout).toContain('rc=0');
  });

  test('附加可写仓：仓内可写文件；仓外（未点名）仍然只读', () => {
    const layout = taskWorkspaceLayout('stratix-rw-real2-');
    const base = baseInput(layout);
    const world = outsideTmpDir('stratix-rw-real2-world-');
    const outside = outsideTmpDir('stratix-rw-real2-outside-');

    const result = runInSandbox(
      [
        `echo ok > ${world}/probe.txt 2>/dev/null; echo "world_rc=$?"`,
        `echo ok > ${outside}/probe.txt 2>/dev/null; echo "outside_rc=$?"`,
      ].join('; '),
      buildSandboxWhitelist({ ...base, extraWritableDirs: [world] }),
    );

    expect(result.stdout).toContain('world_rc=0');
    expect(result.stdout).toContain('outside_rc=1');
    expect(fs.existsSync(path.join(world, 'probe.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outside, 'probe.txt'))).toBe(false);
  });

  test('链接 worktree（R4 原样）：洞只开 worktree 目录 ⇒ git add/commit 撞 EROFS；点名进白名单 ⇒ commit 成功，主检出工作树仍只读', () => {
    const layout = taskWorkspaceLayout('stratix-rw-real-wt-');
    const base = baseInput(layout);
    // 不在 /tmp 下：/tmp 恒在白名单里 ⇒ 放它下面就测不出只读根那一半。
    const linked = makeLinkedWorktree('stratix-rw-real-wt-repo-', outsideTmpDir);
    const script = [
      `cd ${linked.worktree}`,
      `echo change > README.md`,
      `git add README.md >/dev/null 2>&1; echo "rc_add=$?"`,
      `git -c user.email=probe@example.com -c user.name=probe commit -q -m probe >/dev/null 2>&1; echo "rc_commit=$?"`,
      // 公共 .git 放开了 ≠ 主检出放开了：主检出的工作树文件必须仍然只读。
      `echo x > ${linked.repo}/README.md 2>/dev/null; echo "rc_main_write=$?"`,
    ].join('; ');

    // ① 事故原样：洞只开 worktree 目录（= 修法前的清单形状）⇒ index.lock 撞只读根。
    const denied = runInSandbox(script, [...buildSandboxWhitelist(base), linked.worktree]);
    expect(denied.stdout).toContain('rc_add=128');
    expect(denied.stdout).toContain('rc_commit=128');

    // ② 修法后：点名 worktree 目录进 extraWritableDirs ⇒ 清单自动带出 git 目录 ⇒ commit 落分支。
    const allowed = runInSandbox(
      script,
      buildSandboxWhitelist({ ...base, extraWritableDirs: [linked.worktree] }),
    );
    expect(allowed.stdout).toContain('rc_add=0');
    expect(allowed.stdout).toContain('rc_commit=0');
    expect(allowed.stdout).toContain('rc_main_write=1');
    // 提交真的落在 worktree 的分支上；主检出的 main 与工作树文件都没被动。
    const log = spawnSync('git', ['-C', linked.worktree, 'log', '--oneline', '-1'], { encoding: 'utf-8' });
    expect(log.stdout).toContain('probe');
    const mainLog = spawnSync('git', ['-C', linked.repo, 'log', '--oneline', '-1', 'main'], { encoding: 'utf-8' });
    expect(mainLog.stdout).toContain('init');
    expect(fs.readFileSync(path.join(linked.repo, 'README.md'), 'utf8')).toBe('base\n');
  });
});
