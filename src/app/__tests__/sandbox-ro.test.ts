/**
 * 文件职责：沙箱收紧「只读根 + 最小可写集」（SAC B06b）的单测 ——
 *   ① 构造器的 argv 形状（ro-bind 位置与顺序、白名单逐项、开关关时逐字不变、幂等）；
 *   ② 缺省白名单的推导（任务 worktree / `<dataDir>/tmp` / `/tmp` / worktree 的 git 目录）；
 *   ③ **真 bwrap** 冒烟（环境探测：本机没有 bwrap 就 skip 并注明）：沙箱内写 /etc/passwd 失败、
 *      写 worktree 内的文件成功；
 * 输入：临时目录（假 worktree + 假 .git 文件）+ 真 bwrap（冒烟那组）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 删 / 放宽既有断言来变绿 —— 本文件只新增断言；
 *   2. 依赖 bwrap 存在 —— 冒烟那组按环境探测 skip（唯一允许的 skip，且注明原因）。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  buildPidNamespaceInvocation,
  defaultSandboxWritableDirs,
  isPidNamespaceInvocation,
  parseSandboxRoSwitch,
  PID_NAMESPACE_BWRAP_ARGS,
  PID_NAMESPACE_BWRAP_BINARY,
  PID_NAMESPACE_GUARD_ARGV0,
  readHostPidNamespace,
  resolveWorktreeGitDirs,
  SANDBOX_RO_ENV_VAR,
} from '../services/cli-transport/pid-namespace-command';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const childProcessModule = require('child_process') as typeof import('child_process');

/** 临时根落在真正的系统 `/tmp`。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, prefix));
  roots.push(dir);
  return dir;
}

/** 从包裹后的 argv 里把「内层原命令 + 原 argv」摘出来。 */
function innerInvocation(args: readonly string[]): { command: string; args: string[] } {
  const guardIndex = args.indexOf(PID_NAMESPACE_GUARD_ARGV0);
  if (guardIndex === -1) throw new Error('包裹后的 argv 里找不到守卫标记');
  const commandIndex = guardIndex + 2;
  return { command: args[commandIndex] as string, args: [...args.slice(commandIndex + 1)] };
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

/** 本机有没有 bwrap（环境探测；没有 ⇒ 冒烟那组 skip）。 */
function bwrapAvailable(): boolean {
  const result = spawnSync('bwrap', ['--version'], { encoding: 'utf-8' });
  return result.status === 0;
}

// ============================================================================
// 1. 构造器：argv 形状
// ============================================================================

describe('沙箱收紧：构造器 argv 形状（SAC B06b）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('不传沙箱选项 ⇒ argv 与本单之前逐字不变（--bind / / 的旧形态）', () => {
    const invocation = buildPidNamespaceInvocation('openclaw', ['agent', 'exec'], 'pid:[4026531836]');

    expect(invocation.command).toBe(PID_NAMESPACE_BWRAP_BINARY);
    expect(invocation.args.slice(0, PID_NAMESPACE_BWRAP_ARGS.length)).toEqual([
      ...PID_NAMESPACE_BWRAP_ARGS,
    ]);
    // 旧形态的关键标记：整根可写。
    expect(invocation.args).toContain('--bind');
    expect(invocation.args).not.toContain('--ro-bind');
    expect(invocation.args[invocation.args.indexOf('--bind') + 1]).toBe('/');
  });

  test('roRoot 开启 ⇒ 根换成 --ro-bind / /，且顺序固定（命名空间 → 根 → 白名单 → proc/dev → 守卫）', () => {
    const invocation = buildPidNamespaceInvocation('openclaw', ['agent', 'exec'], 'pid:[4026531836]', {
      roRoot: true,
      writableDirs: ['/tmp'],
    });

    const args = invocation.args;
    // 根是只读的。
    expect(args[args.indexOf('--ro-bind') + 1]).toBe('/');
    expect(args[args.indexOf('--ro-bind') + 2]).toBe('/');
    // 不存在「把整根挂成可写」的那条 bind。
    expect(args.some((arg, index) => arg === '--bind' && args[index + 1] === '/')).toBe(false);
    // 顺序：三个 unshare 在最前，--ro-bind 紧随其后。
    expect(args.slice(0, 3)).toEqual(['--unshare-pid', '--unshare-uts', '--unshare-ipc']);
    expect(args[3]).toBe('--ro-bind');
    // 白名单的 bind 落在根之后、--proc 之前。
    expect(args.indexOf('--bind')).toBeGreaterThan(args.indexOf('--ro-bind'));
    expect(args.indexOf('--bind')).toBeLessThan(args.indexOf('--proc'));
    // 尾部与旧形态一致（proc / dev / 父子绑定 / 守卫）。
    expect(args.slice(args.indexOf('--proc'))).toEqual([
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--die-with-parent',
      '--',
      '/bin/sh',
      '-c',
      expect.any(String),
      PID_NAMESPACE_GUARD_ARGV0,
      'pid:[4026531836]',
      'openclaw',
      'agent',
      'exec',
    ]);
    // 原 argv 一个字节都不丢不改。
    expect(innerInvocation(args)).toEqual({ command: 'openclaw', args: ['agent', 'exec'] });
  });

  test('白名单逐项：每个目录一对 --bind <dir> <dir>，顺序与给定顺序一致', () => {
    const worktree = tempDir('stratix-sandbox-wt-');
    const other = tempDir('stratix-sandbox-other-');
    const invocation = buildPidNamespaceInvocation('bash', ['-lc', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: [worktree, other],
    });

    const args = invocation.args;
    const first = args.indexOf('--bind');
    expect(args[first + 1]).toBe(worktree);
    expect(args[first + 2]).toBe(worktree);
    const second = args.indexOf('--bind', first + 1);
    expect(args[second + 1]).toBe(other);
    expect(args[second + 2]).toBe(other);
    expect(boundDirs(args)).toEqual([worktree, other]);
  });

  test('白名单里的 /proc、/dev 被剔掉（那两处归 bwrap 自己管，盖掉会伤守卫）', () => {
    const invocation = buildPidNamespaceInvocation('bash', [], 'pid:[1]', {
      roRoot: true,
      writableDirs: ['/proc', '/proc/self', '/dev', '/tmp'],
    });

    expect(boundDirs(invocation.args)).toEqual(['/tmp']);
  });

  test('幂等：已经是本构造器形状的 argv 再裹一次 ⇒ 原样透传（不裹第二层 bwrap）', () => {
    const first = buildPidNamespaceInvocation('openclaw', ['agent'], 'pid:[1]', {
      roRoot: true,
      writableDirs: ['/tmp'],
    });
    const second = buildPidNamespaceInvocation(first.command, first.args, 'pid:[2]');

    expect(second.command).toBe(first.command);
    expect(second.args).toEqual([...first.args]);
    expect(isPidNamespaceInvocation(first.args)).toBe(true);
    expect(isPidNamespaceInvocation(['--bind', '/', '/'])).toBe(false);
  });

  test('开关解析：1 开 / 0 关 / 没设开（缺省开）/ 其它按关并带告警文案', () => {
    expect(parseSandboxRoSwitch('1')).toEqual({ enabled: true });
    expect(parseSandboxRoSwitch('0')).toEqual({ enabled: false });
    expect(parseSandboxRoSwitch(undefined)).toEqual({ enabled: true });
    expect(parseSandboxRoSwitch('')).toEqual({ enabled: true });
    const invalid = parseSandboxRoSwitch('yes');
    expect(invalid.enabled).toBe(false);
    expect(invalid.error).toContain(SANDBOX_RO_ENV_VAR);
    // 告警文案不回显取值。
    expect(invalid.error).not.toContain('yes');
  });
});

// ============================================================================
// 2. 缺省白名单的推导
// ============================================================================

describe('沙箱收紧：缺省白名单（SAC B06b）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('链接 worktree 形态：.git 是文件 ⇒ 解析出 git 目录与公共 git 目录', () => {
    const root = tempDir('stratix-sandbox-git-');
    const mainGit = path.join(root, 'main', '.git');
    const worktrees = path.join(mainGit, 'worktrees');
    const worktree = path.join(root, 'wt');
    fs.mkdirSync(worktrees, { recursive: true });
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(worktrees, 'wt1')}\n`, 'utf8');

    expect(resolveWorktreeGitDirs(worktree)).toEqual([
      path.join(worktrees, 'wt1'),
      mainGit,
    ]);
  });

  test('普通仓形态：.git 是目录 ⇒ 就是它', () => {
    const worktree = tempDir('stratix-sandbox-plain-');
    fs.mkdirSync(path.join(worktree, '.git'), { recursive: true });

    expect(resolveWorktreeGitDirs(worktree)).toEqual([path.join(worktree, '.git')]);
  });

  test('缺省白名单 = 任务 worktree + <dataDir>/tmp + /tmp + worktree 的 git 目录', () => {
    const dataDir = tempDir('stratix-sandbox-data-');
    const worktree = path.join(dataDir, 'task-workspaces', 't1', 'worktree');
    fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
    fs.mkdirSync(worktree, { recursive: true });
    const mainGit = path.join(dataDir, 'main', '.git');
    const worktrees = path.join(mainGit, 'worktrees');
    fs.mkdirSync(path.join(worktrees, 'wt1'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(worktrees, 'wt1')}\n`, 'utf8');

    expect(defaultSandboxWritableDirs({ worktreePath: worktree, dataDir })).toEqual([
      worktree,
      path.join(dataDir, 'tmp'),
      '/tmp',
      path.join(worktrees, 'wt1'),
      mainGit,
    ]);
  });

  test('不存在的目录不进白名单（bwrap 碰到不存在的 bind 源会整体起不来）', () => {
    const dataDir = tempDir('stratix-sandbox-missing-');
    const missing = path.join(dataDir, 'not-there');

    expect(defaultSandboxWritableDirs({ worktreePath: missing, dataDir })).not.toContain(missing);
  });
});

// ============================================================================
// 3. 真 bwrap 冒烟（环境探测）
// ============================================================================

describe('沙箱收紧：真 bwrap 冒烟（环境探测）', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const available = bwrapAvailable();

  if (!available) {
    // 环境探测：本机没有 bwrap ⇒ 跳过（唯一允许的 skip，原因写在这里）。
    test.skip('本机没有 bwrap（bwrap --version 失败）⇒ 跳过真沙箱冒烟', () => {
      expect(available).toBe(false);
    });
    return;
  }

  test('沙箱内：写 /etc/passwd 失败、写 worktree 内的文件成功', () => {
    const worktree = tempDir('stratix-sandbox-real-');
    const invocation = buildPidNamespaceInvocation(
      '/bin/sh',
      [
        '-c',
        [
          'echo probe > /etc/passwd 2>/dev/null; echo "etc_rc=$?"',
          `echo probe > ${worktree}/ok.txt 2>/dev/null; echo "wt_rc=$?"`,
          'echo probe > /usr/stratix-sandbox-probe 2>/dev/null; echo "usr_rc=$?"',
        ].join('; '),
      ],
      readHostPidNamespace(),
      { roRoot: true, writableDirs: [worktree, '/tmp'] }
    );

    const result = spawnSync(invocation.command, [...invocation.args], {
      encoding: 'utf-8',
      timeout: 30_000,
    });

    expect(result.status).toBe(0);
    // /etc 与 /usr 是只读根的一部分 ⇒ 写不进去。
    expect(result.stdout).toContain('etc_rc=1');
    expect(result.stdout).toContain('usr_rc=1');
    // worktree 在白名单里 ⇒ 写得进去。
    expect(result.stdout).toContain('wt_rc=0');
    expect(fs.existsSync(path.join(worktree, 'ok.txt'))).toBe(true);
  });
});
