/**
 * 文件职责：任务沙箱**只读收口（R2）**的单测 —— 共享白名单构造 + 六通道同一口径 + 真 bwrap 行为。
 *
 * 覆盖四块：
 *   ① 白名单构造（结构）：工作区 / node_modules 实体 / git 目录 / 执行目录 / /tmp / 缓存；
 *   ② 工作区认领（fail closed）：认不到任务工作区 ⇒ 一律不给工作区写权限；
 *   ③ 六通道同一构造函数（结构断言）：六个内置通道拿到的白名单**逐字相同**；
 *   ④ 真 bwrap 行为（环境探测）：写自己工作区成功 / 写别的任务工作区与主检出被拒 /
 *      `git commit` 成功 / HOME 非白名单只读而白名单缓存可写。
 *
 * 边界：只用临时目录 + 真 HOME 里的一个探针文件（写完即删）——
 *   **绝不写真检出、绝不写别的任务工作区**。
 *
 * @since task_1797095522556_21
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createAdapter,
  createTransportFor,
  type CliProcessHandle,
  type ProcessFactory,
} from '../services/cli-transport';
import {
  buildPidNamespaceInvocation,
  readHostPidNamespace,
  SANDBOX_RO_ENV_VAR,
} from '../services/cli-transport/pid-namespace-command';
import {
  buildSandboxHint,
  buildSandboxWhitelist,
  isSandboxRoChannel,
  resolveTaskWorkspacePath,
  SANDBOX_HINT_ENV_VAR,
  SANDBOX_RO_CHANNELS,
} from '../services/cli-transport/sandbox-whitelist';
import { detectSandboxAvailability } from '../services/cli-transport/sandbox-availability';
import { resolveSpawnEnv } from '../services/cli-transport/spawn-env';
import { collect } from './helpers/fake-process';
import { okNativePreflightProbe } from './helpers/native-preflight-stub';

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
 * why：`/tmp` 在沙箱白名单里 ⇒ 放在它下面的东西在沙箱内**可写** ——
 *   「别的任务工作区 / 主检出必须只读」这类断言只有在它们**不在 /tmp 下**时才测得出来。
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
    // 外层只读沙箱里 /var/tmp 与 HOME 可能都不可写；工作区仍满足「非 /tmp、非本用例白名单」。
    base = process.cwd();
  }
  const dir = fs.mkdtempSync(path.join(base, prefix));
  roots.push(dir);
  return dir;
}

/** 本机有没有 bwrap（环境探测；没有 ⇒ 真沙箱那组 skip）。 */
function bwrapAvailable(): boolean {
  return detectSandboxAvailability().available;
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

/** 假的 ProcessFactory：只记录 spawn 选项（重点是沙箱策略），不真拉进程。 */
function captureFactory(): { factory: ProcessFactory; options: Array<{ sandbox?: { writableDirs: readonly string[] } }> } {
  const options: Array<{ sandbox?: { writableDirs: readonly string[] } }> = [];
  const factory: ProcessFactory = (_command, _args, spawnOptions) => {
    options.push({ sandbox: spawnOptions.sandbox });
    const handle: CliProcessHandle = {
      stdout: (async function* empty(): AsyncGenerator<string> {
        // 空输出：进程直接退出 0。
      })(),
      stderr: (async function* empty(): AsyncGenerator<string> {
        // 空输出。
      })(),
      exit: Promise.resolve(0),
      killTree: () => { /* 不真杀 */ },
    };
    return handle;
  };
  return { factory, options };
}

// ============================================================================
// ① 白名单构造（结构）
// ============================================================================

describe('只读收口 R2：共享白名单构造', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('白名单 = 工作区 + 其下 node_modules + git 目录 + 执行目录 + /tmp + 包/工具缓存', () => {
    const layout = taskWorkspaceLayout('stratix-ro-wl-');
    // 工作区里的 node_modules 是符号链接 ⇒ 实体路径也要进白名单（否则 npm 装包直接 EROFS）。
    const modulesTarget = tempDir('stratix-ro-modules-');
    fs.symlinkSync(modulesTarget, path.join(layout.worktree, 'node_modules'));
    // 链接 worktree 形态：.git 是文件 ⇒ gitdir + 公共 git 目录都要（提交要能写）。
    const mainGit = path.join(layout.root, 'main', '.git');
    const worktrees = path.join(mainGit, 'worktrees');
    fs.mkdirSync(path.join(worktrees, 'wt1'), { recursive: true });
    fs.writeFileSync(path.join(layout.worktree, '.git'), `gitdir: ${path.join(worktrees, 'wt1')}\n`, 'utf8');

    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });

    expect(writable).toContain(layout.worktree);
    // macOS /tmp 是 /private/tmp 的符号链接：生产侧 realpathSync（bwrap 要 real path），期望值同样归一。
    expect(writable).toContain(fs.realpathSync(modulesTarget));
    expect(writable).toContain(path.join(worktrees, 'wt1'));
    expect(writable).toContain(mainGit);
    expect(writable).toContain(layout.dataDir);
    expect(writable).toContain(layout.logDir);
    expect(writable).toContain('/tmp');
  });

  test('HOME 非白名单部分不在清单里；白名单缓存在清单里', () => {
    const home = os.homedir();
    const writable = buildSandboxWhitelist({ env: {} });

    // HOME 本身、HOME 下没被点名的目录 ⇒ 不在清单（只读）。
    expect(writable).not.toContain(home);
    for (const readonly of ['.ssh', '.config', '.local/state']) {
      const target = path.join(home, readonly);
      if (fs.existsSync(target)) expect(writable).not.toContain(target);
    }
    // 包/工具缓存（按各通道 spawn 代码里出现过的路径收编）⇒ 在清单里。
    for (const cache of ['.npm', '.claude', '.codex', '.kimi-code', '.openclaw', '.dsh']) {
      const target = path.join(home, cache);
      if (fs.existsSync(target)) expect(writable).toContain(target);
    }
  });

  test('别的任务工作区与主检出都不在清单里（只读）', () => {
    const layout = taskWorkspaceLayout('stratix-ro-own-');
    const otherWorkspace = tempDir('stratix-ro-other-');
    const mainCheckout = tempDir('stratix-ro-main-');

    const writable = buildSandboxWhitelist({ workspacePath: layout.worktree, env: {} });

    expect(writable).toContain(layout.worktree);
    expect(writable).not.toContain(otherWorkspace);
    expect(writable).not.toContain(mainCheckout);
  });

  test('不存在的路径不进白名单（bwrap 碰到不存在的 bind 源会整体起不来）', () => {
    const layout = taskWorkspaceLayout('stratix-ro-missing-');
    const missing = path.join(layout.root, 'not-there');

    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [missing],
      env: {},
    });

    expect(writable).not.toContain(missing);
  });

  test('拒写提示：说清白名单范围 + EROFS 口径', () => {
    const hint = buildSandboxHint(['/tmp', '/work']);

    expect(hint).toContain(SANDBOX_HINT_ENV_VAR);
    expect(hint).toContain('/tmp');
    expect(hint).toContain('/work');
    expect(hint).toContain('EROFS');
  });
});

// ============================================================================
// ② 工作区认领（fail closed）
// ============================================================================

describe('只读收口 R2：任务工作区认领（fail closed）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('cwd 落在任务根内 ⇒ 认得到工作区', () => {
    const layout = taskWorkspaceLayout('stratix-ro-claim-');

    expect(
      resolveTaskWorkspacePath({
        cwd: layout.worktree,
        executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
      })
    ).toBe(layout.worktree);
  });

  test('cwd 是 owner dev 检出（不在任务根内）⇒ 认不到工作区（不给写权限）', () => {
    const layout = taskWorkspaceLayout('stratix-ro-owner-');
    const ownerCheckout = tempDir('stratix-ro-ownercheckout-');

    expect(
      resolveTaskWorkspacePath({
        cwd: ownerCheckout,
        executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
      })
    ).toBeUndefined();
  });

  test('没有执行环境 ⇒ 认不到工作区', () => {
    expect(resolveTaskWorkspacePath({ cwd: '/tmp' })).toBeUndefined();
    expect(resolveTaskWorkspacePath({ cwd: '/tmp', executionEnvironment: {} })).toBeUndefined();
  });
});

// ============================================================================
// ③ 六通道同一构造函数（结构断言）
// ============================================================================

describe('只读收口 R2：六通道共用同一份白名单', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    delete process.env[SANDBOX_RO_ENV_VAR];
  });

  test('六通道口径就是 claude-code / openclaw / kimi / minimax / codex / dsh', () => {
    expect([...SANDBOX_RO_CHANNELS].sort()).toEqual(
      ['claude-code', 'codex', 'dsh', 'kimi', 'minimax', 'openclaw']
    );
    for (const kind of SANDBOX_RO_CHANNELS) expect(isSandboxRoChannel(kind)).toBe(true);
    expect(isSandboxRoChannel('opencode')).toBe(false);
    expect(isSandboxRoChannel('custom')).toBe(false);
  });

  // 沙箱选项只在探测可用时注入（darwin / 无 bwrap ⇒ 刻意降级不注入）：本断言需要真沙箱在位。
  (bwrapAvailable() ? test : test.skip)('六个通道的任务 spawn 拿到**逐字相同**的白名单（同一处构造函数）', async () => {
    const layout = taskWorkspaceLayout('stratix-ro-six-');
    const expected = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: resolveSpawnEnv().env,
    });

    const perChannel: string[][] = [];
    for (const kind of SANDBOX_RO_CHANNELS) {
      // 通道身份：注册表里这一 kind 的 adapter 就是它自己。
      expect(createAdapter(kind).kind).toBe(kind);

      const capture = captureFactory();
      // —— 注入恒 ok 的 native 预检桩（@since task_1797692444591_47）——
      //   why：本用例只验「六通道拿到的白名单逐字相同」，不该被**本机各 CLI 的安装状态**左右
      //   （真实探针判 blocked ⇒ 工厂不被调 ⇒ capture.options 为空 ⇒ 假红）。
      //   预检层本身的拦截语义另有专测（native-preflight.test.ts）。
      const transport = createTransportFor(kind, {}, {
        factory: capture.factory,
        nativePreflightProbe: okNativePreflightProbe,
      });
      const events = await collect(
        transport.spawn('ping', {
          cwd: layout.worktree,
          executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
        })
      );

      expect(events.length).toBeGreaterThan(0);
      expect(capture.options).toHaveLength(1);
      const sandbox = capture.options[0]?.sandbox;
      expect(sandbox).toBeDefined();
      perChannel.push([...(sandbox?.writableDirs ?? [])]);
      // 与「同一处构造函数」的直接算出来的那份逐字相同。
      expect(sandbox?.writableDirs).toEqual(expected);
    }

    // 六个通道两两相同 —— 只有一处实现，没有「每通道各写一份」。
    for (const dirs of perChannel) expect(dirs).toEqual(perChannel[0]);
    // 白名单里确实有本任务的工作区与 git 目录。
    expect(perChannel[0]).toContain(layout.worktree);
  });

  test('普通聊天（没有执行环境）不收紧', async () => {
    const layout = taskWorkspaceLayout('stratix-ro-chat-');
    const capture = captureFactory();
    const transport = createTransportFor('claude-code', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });
    const events = await collect(transport.spawn('ping', { cwd: layout.worktree }));

    expect(events.length).toBeGreaterThan(0);
    expect(capture.options[0]?.sandbox).toBeUndefined();
  });

  test('沙箱开关关掉（STRATIX_SANDBOX_RO=0）⇒ 不收紧（与门禁/唤醒同一口径）', async () => {
    const layout = taskWorkspaceLayout('stratix-ro-off-');
    process.env[SANDBOX_RO_ENV_VAR] = '0';
    const capture = captureFactory();
    const transport = createTransportFor('claude-code', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });
    const events = await collect(
      transport.spawn('ping', {
        cwd: layout.worktree,
        executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
      })
    );

    expect(events.length).toBeGreaterThan(0);
    expect(capture.options[0]?.sandbox).toBeUndefined();
  });
});

// ============================================================================
// ④ 真 bwrap 行为（环境探测）
// ============================================================================

describe('只读收口 R2：真 bwrap 行为（环境探测）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const available = bwrapAvailable();

  if (!available) {
    // 环境探测：本机没有 bwrap ⇒ 跳过（原因写在这里）。
    test.skip('本机没有 bwrap（bwrap --version 失败）⇒ 跳过真沙箱行为验证', () => {
      expect(available).toBe(false);
    });
    return;
  }

  test('写自己工作区成功；写别的任务工作区与主检出被拒（EROFS）', () => {
    const layout = taskWorkspaceLayout('stratix-ro-real-');
    const otherWorkspace = outsideTmpDir('stratix-ro-real-other-');
    const mainCheckout = outsideTmpDir('stratix-ro-real-main-');
    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });

    const invocation = buildPidNamespaceInvocation(
      '/bin/sh',
      [
        '-c',
        [
          `echo ok > ${layout.worktree}/own.txt 2>/dev/null; echo "own_rc=$?"`,
          `echo bad > ${otherWorkspace}/bad.txt 2>/dev/null; echo "other_rc=$?"`,
          `echo bad > ${mainCheckout}/bad.txt 2>/dev/null; echo "main_rc=$?"`,
        ].join('; '),
      ],
      readHostPidNamespace(),
      { roRoot: true, writableDirs: writable }
    );

    const result = spawnSync(invocation.command, [...invocation.args], {
      encoding: 'utf-8',
      timeout: 30_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('own_rc=0');
    expect(result.stdout).toContain('other_rc=1');
    expect(result.stdout).toContain('main_rc=1');
    expect(fs.existsSync(path.join(layout.worktree, 'own.txt'))).toBe(true);
    expect(fs.existsSync(path.join(otherWorkspace, 'bad.txt'))).toBe(false);
    expect(fs.existsSync(path.join(mainCheckout, 'bad.txt'))).toBe(false);
  });

  test('`git commit` 成功（工作区的 git 目录在白名单里）', () => {
    const layout = taskWorkspaceLayout('stratix-ro-git-');
    // 临时主仓 + 链接 worktree（真机同形：.git 是文件，gitdir 落在主仓 .git/worktrees/<名字>）。
    const mainRepo = tempDir('stratix-ro-gitmain-');
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'ro',
      GIT_AUTHOR_EMAIL: 'ro@example.invalid',
      GIT_COMMITTER_NAME: 'ro',
      GIT_COMMITTER_EMAIL: 'ro@example.invalid',
    };
    const git = (args: readonly string[], cwd: string): number =>
      spawnSync('git', [...args], { cwd, encoding: 'utf-8', env: gitEnv }).status ?? -1;
    expect(git(['init', '-q', '-b', 'main', mainRepo], mainRepo)).toBe(0);
    fs.writeFileSync(path.join(mainRepo, 'seed.txt'), 'seed\n', 'utf8');
    expect(git(['add', '.'], mainRepo)).toBe(0);
    expect(git(['commit', '-q', '-m', 'seed'], mainRepo)).toBe(0);
    // `git worktree add` 要求目标目录不存在 ⇒ 先把布局里那个空目录撤掉。
    fs.rmdirSync(layout.worktree);
    expect(git(['worktree', 'add', '-q', '-b', 'task/branch', layout.worktree], mainRepo)).toBe(0);

    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });
    // git 目录（gitdir + 公共 git 目录）必须在白名单里 —— 否则提交不了。
    expect(writable).toContain(path.join(mainRepo, '.git'));
    expect(
      writable.some((dir) => dir.startsWith(path.join(mainRepo, '.git', 'worktrees')))
    ).toBe(true);

    const invocation = buildPidNamespaceInvocation(
      '/bin/sh',
      [
        '-c',
        [
          `echo change > ${layout.worktree}/change.txt`,
          `git -C ${layout.worktree} add change.txt`,
          `git -C ${layout.worktree} commit -q -m "task change"`,
          'echo "commit_rc=$?"',
        ].join('; '),
      ],
      readHostPidNamespace(),
      { roRoot: true, writableDirs: writable }
    );

    const result = spawnSync(invocation.command, [...invocation.args], {
      encoding: 'utf-8',
      timeout: 60_000,
      env: gitEnv,
    });

    expect(result.stdout).toContain('commit_rc=0');
    // 提交真的落到了临时主仓（不是「静默失败」）。
    const log = spawnSync('git', ['-C', mainRepo, 'log', '--oneline', 'task/branch'], {
      encoding: 'utf-8',
      env: gitEnv,
    }).stdout;
    expect(log).toContain('task change');
  });

  test('HOME 非白名单只读；白名单里的缓存可写', () => {
    const home = os.homedir();
    const npmCache = path.join(home, '.npm');
    const readonlyProbe = path.join(home, '.stratix-ro-readonly-probe');
    const cacheProbe = path.join(npmCache, '.stratix-ro-cache-probe');
    const writable = buildSandboxWhitelist({ env: {} });

    if (!fs.existsSync(npmCache)) {
      // 本机没有 npm 缓存 ⇒ 只验证只读那半（白名单不含它）。
      expect(writable).not.toContain(npmCache);
    } else {
      expect(writable).toContain(npmCache);
    }

    const invocation = buildPidNamespaceInvocation(
      '/bin/sh',
      [
        '-c',
        [
          `echo bad > ${readonlyProbe} 2>/dev/null; echo "home_rc=$?"`,
          `echo bad > ${cacheProbe} 2>/dev/null; echo "cache_rc=$?"`,
        ].join('; '),
      ],
      readHostPidNamespace(),
      { roRoot: true, writableDirs: writable }
    );

    try {
      const result = spawnSync(invocation.command, [...invocation.args], {
        encoding: 'utf-8',
        timeout: 30_000,
      });

      expect(result.status).toBe(0);
      // HOME 下没被点名的位置 ⇒ 只读（写不进去）。
      expect(result.stdout).toContain('home_rc=1');
      expect(fs.existsSync(readonlyProbe)).toBe(false);
      if (fs.existsSync(npmCache)) {
        // 白名单缓存 ⇒ 可写。
        expect(result.stdout).toContain('cache_rc=0');
        expect(fs.existsSync(cacheProbe)).toBe(true);
      }
    } finally {
      fs.rmSync(readonlyProbe, { force: true });
      fs.rmSync(cacheProbe, { force: true });
    }
  });
});
