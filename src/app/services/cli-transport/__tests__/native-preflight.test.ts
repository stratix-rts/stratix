/**
 * 单测：**worker 通道 native 依赖 preflight**（app/services/cli-transport/native-preflight.ts，
 * @since task_1797326082335_28 / mission_1797324320647_30）。
 *
 * 覆盖派单第 2 步的六条行为钉子（逐条对应）：
 *   ① 探测时机 —— spawn 前、**仅任务执行路径**；普通聊天路径零影响；
 *   ② 探测对象 —— 该次 spawn 实际用的 CLI 命令 ⇒ 包根 + **runner 实际会用的 node**；
 *   ③ 失配 ⇒ blocked（快速失败、零副作用、可行动 reason、失败码仍由 runtime 决定）；
 *   ④ ok ⇒ 零开销（不注入 env、不产生 warning、组装结果逐字不变）；
 *   ⑤ 探测器自身异常 ≠ 失配（fail-open 放行 + 一行 warning；确证失配必须拦）；
 *   ⑥ 探测器**依赖注入**（测试注入假探针，不依赖真机 npx 缓存状态与真 node）；
 *   ⑦ **探测面一致性**（@since task_1797770011520_7）：探针判的那颗 node（探测面）
 *     与 CLI 进程实际会用的那颗 node（真实 exec 面）**同源**；两腿不是同一颗 ⇒ 拦；
 *     **ABI 判定只认真实 exec 面那颗**（不认探测侧的另一个）；报告打印双方路径与版本。
 *
 * 边界：本文件只写临时目录 + 假探针；不碰真机 npx 缓存、不拉起真 node。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { resolveSpawnEnv } from '../spawn-env';
import {
  collectNativeCandidates,
  createNativePreflightProbe,
  findNpxInvocation,
  isAbiMismatch,
  matchNpxCacheDirs,
  moduleNameFromPath,
  parseAbiNumbers,
  parseNpxPackageSpecs,
  readNpxCacheEntries,
  resolveRequestedPackageSpec,
  resolveRunnerNodeRuntime,
  resolveRunnerNodeRuntimes,
  type NativePreflightProbe,
  type NativePreflightProbeResult,
} from '../native-preflight';
import { createMinimaxAdapter } from '../adapters/minimax';
import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';
import {
  createStubNodeRunner,
  stubAbiMismatchMessage,
  type StubNodeLeg,
} from '../../../__tests__/helpers/native-preflight-stub';
import type { NativeNodeRunner } from '../native-preflight';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempRoot(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

/**
 * 造一个**可写**的假 HOME（状态目录压根不存在 ⇒ mise 预检落在最近祖先 ⇒ 可写 ⇒ ok 分支）。
 * why 需要它：本文件只测 native 那道闸；mise 那道闸在真机上（本机 HOME 只读）会先 blocked
 *   ⇒ 不隔离的话，native 的结论根本轮不到断言。
 */
function writableHome(): string {
  return tempRoot('stratix-native-home-');
}

/**
 * 把 mise 相关的宿主环境变量清干净。
 * why：本机 XDG_STATE_HOME 指向只读根 ⇒ mise 那道闸会先 blocked ⇒ native 那道闸轮不到断言。
 */
function withCleanMiseEnv<T>(run: () => T): T {
  const saved = {
    state: process.env.MISE_STATE_DIR,
    xdg: process.env.XDG_STATE_HOME,
  };
  delete process.env.MISE_STATE_DIR;
  delete process.env.XDG_STATE_HOME;
  try {
    return run();
  } finally {
    if (saved.state !== undefined) process.env.MISE_STATE_DIR = saved.state;
    if (saved.xdg !== undefined) process.env.XDG_STATE_HOME = saved.xdg;
  }
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// ② 探测对象：命令 → 包根 / runner node 的解析链
// ============================================================================

describe('native preflight：命令 → 包根（考据链）', () => {
  test('minimax 的命令行：mise 启动器后面的 npx -p 包规格被认出来', () => {
    const argv = ['mise', 'exec', 'node@26.14.0', '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'];
    expect(findNpxInvocation(argv)).toEqual({ start: 4 });
    expect(resolveRequestedPackageSpec(argv)).toBe('@minimax-ai/code@0.8.3');
  });

  test('dsh 的命令行：npx -y <包名> 的位置参数被认成包规格（不是 bin 名）', () => {
    const argv = ['npx', '-y', '@deepseek-ai/dsh', '--profile', 'headless', '--json', '任务正文'];
    expect(resolveRequestedPackageSpec(argv)).toBe('@deepseek-ai/dsh');
  });

  test('dsh 硬化后的命令行：npx -y --package <包> dsh … ⇒ 包规格仍是包名（dsh 是 bin 名不是包规格）', () => {
    // @since task_1798056818932_30：dsh adapter 的 npx 形态已硬化成
    //   `npx -y --package @deepseek-ai/dsh dsh --profile headless --json "<task>"`
    //   （包名走 --package、CLI 本体名 dsh 做 command —— npm exec 拿首个位置参数当命令）。
    // 预检要仍认得出「要装的包」= @deepseek-ai/dsh，而不是把 command 段的 dsh 当包规格。
    const argv = ['npx', '-y', '--package', '@deepseek-ai/dsh', 'dsh', '--profile', 'headless', '--json', '任务正文'];
    expect(resolveRequestedPackageSpec(argv)).toBe('@deepseek-ai/dsh');
    const invocation = findNpxInvocation(argv);
    expect(invocation).not.toBeNull();
    expect(parseNpxPackageSpecs(argv, invocation?.start ?? 0)).toEqual({
      specs: ['@deepseek-ai/dsh'],
      packageArg: null,
    });
  });

  test('有 -p 时第一个位置参数是 bin 名 ⇒ 不当包规格', () => {
    const argv = ['npx', '-y', '-p', 'pkg@1.0.0', 'thebin', 'arg'];
    const invocation = findNpxInvocation(argv);
    expect(invocation).not.toBeNull();
    expect(parseNpxPackageSpecs(argv, invocation?.start ?? 0)).toEqual({
      specs: ['pkg@1.0.0'],
      packageArg: null,
    });
  });

  test('不是 npx 调用 ⇒ 没有包规格（普通 CLI 走「证明不了就不探」那条路）', () => {
    expect(resolveRequestedPackageSpec(['claude', '--print', 'hi'])).toBeNull();
    expect(findNpxInvocation(['claude', '--print', 'hi'])).toBeNull();
  });

  test('npx 缓存目录按规格逐字匹配；匹配到多个 ⇒ 不猜（返回空）', () => {
    const entries = readNpxCacheEntries('/nonexistent-npm-cache');
    expect(entries).toEqual([]);
    const fake = [
      { dir: '/cache/a', packages: ['@minimax-ai/code@0.8.3'] },
      { dir: '/cache/b', packages: ['@minimax-ai/code@0.8.3'] },
      { dir: '/cache/c', packages: ['@deepseek-ai/dsh'] },
    ];
    expect(matchNpxCacheDirs(fake, '@deepseek-ai/dsh')).toEqual(['/cache/c']);
    // 同规格两个缓存目录 ⇒ 判不准 ⇒ 不猜（空 ⇒ 上层按 unknown 放行）。
    expect(matchNpxCacheDirs(fake, '@minimax-ai/code@0.8.3')).toEqual([]);
  });

  test('原生模块候选只取 build/Release（node-gyp 产物）；prebuilds/ 与别的平台变体不取', () => {
    const root = tempRoot('stratix-native-candidates-');
    const pkg = path.join(root, 'node_modules', 'better-sqlite3');
    fs.mkdirSync(path.join(pkg, 'build', 'Release'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'build', 'Release', 'better_sqlite3.node'), '');
    const other = path.join(root, 'node_modules', 'sharp');
    fs.mkdirSync(path.join(other, 'prebuilds', 'linux-x64'), { recursive: true });
    fs.writeFileSync(path.join(other, 'prebuilds', 'linux-x64', 'sharp.node'), '');
    fs.mkdirSync(path.join(other, 'build', 'Debug'), { recursive: true });
    fs.writeFileSync(path.join(other, 'build', 'Debug', 'sharp.node'), '');

    const candidates = collectNativeCandidates(path.join(root, 'node_modules'));

    expect(candidates).toContain(path.join(pkg, 'build', 'Release', 'better_sqlite3.node'));
    expect(candidates).toContain(path.join(other, 'build', 'Debug', 'sharp.node'));
    // prebuilds/ 是 napi 多 ABI 目录（加载器按 ABI 自选）⇒ 不取（否则必误伤）。
    expect(candidates).not.toContain(path.join(other, 'prebuilds', 'linux-x64', 'sharp.node'));
  });

  test('从 .node 路径反推包名（scoped 也认）', () => {
    expect(moduleNameFromPath('/c/node_modules/better-sqlite3/build/Release/x.node')).toBe(
      'better-sqlite3'
    );
    expect(moduleNameFromPath('/c/node_modules/@scope/pkg/build/Release/x.node')).toBe('@scope/pkg');
  });
});

describe('native preflight：runner node 的解析链（绝不用 shell 默认 node）', () => {
  test('mise 钉版 ⇒ 用那个版本（与工作目录无关）', () => {
    const argv = ['mise', 'exec', 'node@26.14.0', '--', 'npx', '-y', '-p', 'pkg', 'bin'];
    const runtime = resolveRunnerNodeRuntime(argv, { PATH: '/usr/bin' });
    expect(runtime).toEqual({ kind: 'mise', version: '26.14.0', miseBinary: '/usr/bin/mise' });
  });

  test('mise 调用没钉版本 ⇒ 判不准（取决于工作目录里的 .mise.toml）⇒ null', () => {
    const argv = ['mise', 'exec', '--', 'npx', '-y', '-p', 'pkg', 'bin'];
    expect(resolveRunnerNodeRuntime(argv, { PATH: '/usr/bin' })).toBeNull();
  });

  test('非 mise 调用 ⇒ 用子进程 PATH 上的 node（dsh 通道把 mise global node 顶到 PATH 最前）', () => {
    const dir = tempRoot('stratix-native-path-');
    const nodePath = path.join(dir, 'node');
    fs.writeFileSync(nodePath, '#!/bin/sh\n');
    fs.chmodSync(nodePath, 0o755);
    const runtime = resolveRunnerNodeRuntime(['npx', '-y', 'pkg'], { PATH: dir });
    expect(runtime).toEqual({ kind: 'path', binary: nodePath });
  });

  test('PATH 上没有 node ⇒ 判不准 ⇒ null', () => {
    expect(resolveRunnerNodeRuntime(['npx', '-y', 'pkg'], { PATH: '/nonexistent' })).toBeNull();
  });

  // ---- task_1797679788322_16 多腿口径（探针要覆盖全部候选 node 腿）----

  test('多腿：mise 钉版 + PATH 有 node ⇒ 双腿（钉版腿在前，PATH 腿在后）', () => {
    const dir = tempRoot('stratix-native-path2-');
    const nodePath = path.join(dir, 'node');
    fs.writeFileSync(nodePath, '#!/bin/sh\n');
    fs.chmodSync(nodePath, 0o755);
    const misePath = path.join(dir, 'mise');
    fs.writeFileSync(misePath, '#!/bin/sh\n');
    fs.chmodSync(misePath, 0o755);
    const argv = ['mise', 'exec', 'node@26.14.0', '--', 'npx', '-y', '-p', 'pkg', 'bin'];
    expect(resolveRunnerNodeRuntimes(argv, { PATH: dir })).toEqual([
      { kind: 'mise', version: '26.14.0', miseBinary: misePath },
      { kind: 'path', binary: nodePath },
    ]);
  });

  test('多腿：非 mise 调用 ⇒ 只有 PATH 腿（dsh / claude-code 通道的单腿口径不变）', () => {
    const dir = tempRoot('stratix-native-path3-');
    const nodePath = path.join(dir, 'node');
    fs.writeFileSync(nodePath, '#!/bin/sh\n');
    fs.chmodSync(nodePath, 0o755);
    expect(resolveRunnerNodeRuntimes(['npx', '-y', 'pkg'], { PATH: dir })).toEqual([
      { kind: 'path', binary: nodePath },
    ]);
  });

  test('多腿：mise 调用没钉版本 ⇒ 空数组（钉版腿判不准 ⇒ 上层按 unknown 放行，与旧行为一致）', () => {
    const argv = ['mise', 'exec', '--', 'npx', '-y', '-p', 'pkg', 'bin'];
    expect(resolveRunnerNodeRuntimes(argv, { PATH: '/usr/bin' })).toEqual([]);
  });

  test('多腿：mise 钉版但 mise 不在 PATH ⇒ 空数组（判不准 ⇒ unknown 放行，与旧口径一致）', () => {
    const argv = ['mise', 'exec', 'node@26.14.0', '--', 'npx', '-y', 'pkg'];
    expect(resolveRunnerNodeRuntimes(argv, { PATH: '/nonexistent' })).toEqual([]);
  });

  test('多腿：非 mise 且 PATH 上没 node ⇒ 空数组（unknown 放行）', () => {
    expect(resolveRunnerNodeRuntimes(['npx', '-y', 'pkg'], { PATH: '/nonexistent' })).toEqual([]);
  });
});

// ============================================================================
// ABI 失配的判据
// ============================================================================

describe('native preflight：ABI 失配判据', () => {
  const abiMessage =
    "The module '/x/better_sqlite3.node' was compiled against a different Node.js version using " +
    'NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147.';

  test('node 的 ABI 失配原文 ⇒ 认得出来，并取得到两个 ABI 数字', () => {
    expect(isAbiMismatch(abiMessage)).toBe(true);
    expect(parseAbiNumbers(abiMessage)).toEqual({ compiledAbi: 137, requiredAbi: 147 });
  });

  test('别的加载错误（缺共享库 / 不是 ELF）⇒ 不算失配', () => {
    expect(isAbiMismatch('invalid ELF header')).toBe(false);
    expect(isAbiMismatch('libsqlite3.so: cannot open shared object file')).toBe(false);
  });
});

// ============================================================================
// 生产探测器（注入假 runNode ⇒ 不依赖真 node / 真机 npx 缓存）
// ============================================================================

/** 造一个假的 npx 缓存（含一个空的 .node 文件 —— 探测靠注入的 runNode 判，不真 load）。 */
function fakeNpxCache(spec: string): { readonly cacheDir: string; readonly nativeFile: string } {
  const cacheDir = tempRoot('stratix-native-cache-');
  const dir = path.join(cacheDir, '_npx', 'hashhashhash');
  const nativeFile = path.join(dir, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  fs.mkdirSync(path.dirname(nativeFile), { recursive: true });
  fs.writeFileSync(nativeFile, '');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ dependencies: { pkg: '^1.0.0' }, _npx: { packages: [spec] } }),
    'utf-8'
  );
  return { cacheDir, nativeFile };
}

/**
 * 造一条**假的 PATH**（里面只有一颗假 node）—— 让「真实 exec 腿」的解析在测试里是确定的。
 *
 * why：真实 exec 腿 = **CLI 进程看到的 PATH** 里第一个 node ⇒ 测试必须自造 PATH
 *   （本机 /usr/bin 有没有 node 因机器而异 ⇒ 不能拿它当基准）。
 */
function fakePathWithNode(prefix: string): { readonly dir: string; readonly nodeBinary: string } {
  const dir = tempRoot(prefix);
  const nodeBinary = path.join(dir, 'node');
  fs.writeFileSync(nodeBinary, '#!/bin/sh\n');
  fs.chmodSync(nodeBinary, 0o755);
  return { dir, nodeBinary };
}

describe('native preflight：生产探测器（注入假 runNode）', () => {
  test('确证 ABI 失配 ⇒ blocked，reason 含可行动指引（rebuild 命令 + 目标 node + 两个 ABI 数字）', () => {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const message = stubAbiMismatchMessage(nativeFile, 137, 147);
    // 真实 exec 腿 = CLI 进程看到的 PATH 里第一个 node ⇒ 测试自造 PATH（不依赖本机 /usr/bin）。
    const { dir: execPathDir, nodeBinary } = fakePathWithNode('stratix-native-exec-');
    const runner = createStubNodeRunner({
      paths: {
        [nodeBinary]: {
          version: 'v26.14.0',
          abi: '147',
          failures: [{ file: nativeFile, message }],
        },
      },
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'npx',
        args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: execPathDir },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // 可行动指引：确切 rebuild 命令 + 目标 node 版本 + 两个 ABI 数字。
    expect(result.reason).toContain('npm rebuild better-sqlite3');
    expect(result.reason).toContain('NODE_MODULE_VERSION 137');
    expect(result.reason).toContain('NODE_MODULE_VERSION 147');
    expect(result.reason).toContain('v26.14.0');
    // 留证行（带它 ⇒ core 放行 2000 档，而不是拦腰截成 200 档）。
    expect(result.reason).toContain('上游原文：');
    // 失败码归类不改（本模块只出 reason）。
    expect(result.reason).toContain('ABI 失配');
    // 目标 node = **真实 exec 路径**那颗（判据只认它；指引的 ABI 也跟它走）。
    expect(result.reason).toContain(nodeBinary);
    expect(result.reason).toContain(`env PATH="${execPathDir}:$PATH" npm rebuild better-sqlite3`);
  });

  test('全部加载得了 ⇒ ok，且零注入零告警（reason 为空）', () => {
    const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const { dir: execPathDir, nodeBinary } = fakePathWithNode('stratix-native-ok-');
    const runner = createStubNodeRunner({
      paths: { [nodeBinary]: { version: 'v26.14.0', abi: '147' } },
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: { binary: 'npx', args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'] },
      env: { PATH: execPathDir },
    });

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('不是 ok');
    expect(result.reason).toBe('');
    // 报告打印**双方**路径与版本（探测面 ⇄ 真实 exec 面）。
    expect(result.report).toContain(nodeBinary);
    expect(result.report).toContain('v26.14.0');
    expect(result.report).toContain('NODE_MODULE_VERSION 147');
  });

  test('包根里没有原生模块 ⇒ ok 且**一个进程都不 spawn**（零开销）', () => {
    const cacheDir = tempRoot('stratix-native-empty-');
    const dir = path.join(cacheDir, '_npx', 'hash');
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ _npx: { packages: ['pkg'] } }),
      'utf-8'
    );
    const runner = createStubNodeRunner({});
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({ command: { binary: 'npx', args: ['-y', 'pkg'] }, env: { PATH: '/usr/bin' } });

    expect(result.kind).toBe('ok');
    // 零进程：mise 腿一次没跑、任何路径腿一次没跑。
    expect(runner.seen.mise).toHaveLength(0);
    expect(Object.keys(runner.seen.paths)).toHaveLength(0);
  });

  test('探测器自身跑不出来（输出不成 JSON）⇒ 放行（探不了 ≠ 坏了）', () => {
    const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const runner = { run: () => ({ stdout: 'boom', stderr: '', status: 1 }) };
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: { binary: 'npx', args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode'] },
      env: { PATH: '/usr/bin' },
    });

    expect(result.kind).toBe('ok');
  });

  test('npx 包根在缓存里找不到 ⇒ unknown（判不准 ⇒ 放行 + 一行 warning）', () => {
    const cacheDir = tempRoot('stratix-native-miss-');
    const probe = createNativePreflightProbe({
      runNode: createStubNodeRunner({}).run,
      npmCacheDir: cacheDir,
    });

    const result = probe({
      command: { binary: 'npx', args: ['-y', '-p', '@nobody/pkg', 'bin'] },
      env: { PATH: '/usr/bin' },
    });

    expect(result.kind).toBe('unknown');
    if (result.kind !== 'unknown') throw new Error('不是 unknown');
    expect(result.reason).toContain('放行');
  });
});

// ============================================================================
// 探测面一致性回归（@since task_1797770011520_7 · mission_1797749809583_5）
//   —— 探测面（探针实测的那颗 node）⇄ 真实 exec 面（CLI 进程实际会用的那颗 node）。
//   真机实证（reports/ops/preflight-probe-vs-exec-node.md §二 / minimax-node-legs-unified.md §三）：
//   mise 会**改写**子进程 PATH ⇒ spawn env 的 PATH ≠ CLI 进程看到的 PATH ⇒ 探针可能探的是
//   **另一颗** node ⇒ 探测绿、实跑崩。
//   ⇒ 本块钉住四件事：两腿一致 = 过 / 两腿不一致 = 拦（fail-loud）/ ABI 判定只认真实 exec 面 /
//      报告打印双方路径与版本。
// ============================================================================

describe('native preflight：探测面一致性（探测面 ⇄ 真实 exec 面）', () => {
  /** 造一条假的 node 可执行文件（PATH 扫描用）。 */
  function fakeNodeIn(dir: string): string {
    const binary = path.join(dir, 'node');
    fs.writeFileSync(binary, '#!/bin/sh\n');
    fs.chmodSync(binary, 0o755);
    return binary;
  }

  /**
   * 造一个 **mise 形态**的派单场景（三条腿各自可独立 ⇒ 刻意不一致就是本单要拦的形态）。
   *
   * 三条腿：
   *   · **钉版腿** = mise exec 层解析的那颗（探测侧；rebuild 指引跑在它上面）；
   *   · **真实 exec 腿** = CLI 进程看到的 PATH（**内层 PATH**）里第一个 node；
   *   · **spawn env PATH 腿** = 环境对外声明的那颗（探针 v1 用的就是它 ⇒ 老病灶）。
   *
   * @param legs 各腿身份（省略 = 与真实 exec 腿同一颗 ⇒ 一致）
   */
  function miseScenario(legs: {
    readonly pinned?: { readonly version: string; readonly abi: string };
    readonly exec?: { readonly version: string; readonly abi: string };
    readonly advertised?: { readonly version: string; readonly abi: string };
    /** 原生模块的「编译期 ABI」（给了 = 真实 exec 腿加载不了它 ⇒ ABI 失配形态）。 */
    readonly compiledAbi?: number;
  }) {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    // 内层 PATH（mise 改写过的）—— CLI 进程真正看到的那份 ⇒ 真实 exec 腿从这儿解析。
    const innerDir = tempRoot('stratix-native-inner-');
    const execBinary = fakeNodeIn(innerDir);
    // 钉版腿（mise exec 层解析的那颗）：另一份目录 ⇒ 路径不同、版本可比。
    const pinnedDir = tempRoot('stratix-native-pinned-');
    const pinnedBinary = fakeNodeIn(pinnedDir);
    // spawn env 的 PATH（环境对外声明的那份）：还要放一个假 mise（否则没有 mise 腿）。
    const outerDir = tempRoot('stratix-native-outer-');
    const advertisedBinary = fakeNodeIn(outerDir);
    const miseBinary = path.join(outerDir, 'mise');
    fs.writeFileSync(miseBinary, '#!/bin/sh\n');
    fs.chmodSync(miseBinary, 0o755);
    const execLeg = legs.exec ?? { version: 'v26.14.0', abi: '147' };
    const pinnedLeg = legs.pinned ?? execLeg;
    const advertisedLeg = legs.advertised ?? execLeg;
    const failures =
      legs.compiledAbi === undefined
        ? []
        : [
            {
              file: nativeFile,
              message: stubAbiMismatchMessage(nativeFile, legs.compiledAbi, Number(execLeg.abi)),
            },
          ];
    const runner = createStubNodeRunner({
      mise: {
        version: pinnedLeg.version,
        abi: pinnedLeg.abi,
        execPath: pinnedBinary,
        path: innerDir,
      },
      paths: {
        [execBinary]: {
          version: execLeg.version,
          abi: execLeg.abi,
          execPath: execBinary,
          failures,
        },
        [advertisedBinary]: {
          version: advertisedLeg.version,
          abi: advertisedLeg.abi,
          execPath: advertisedBinary,
        },
      },
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });
    return {
      probe,
      nativeFile,
      execBinary,
      pinnedBinary,
      advertisedBinary,
      innerDir,
      outerDir,
      seen: runner.seen,
    };
  }

  /** 这次 spawn 的命令行（mise 形态 = mcode 车道的真实形态）。 */
  function miseCommand() {
    return {
      binary: 'mise',
      args: [
        'exec',
        'node@26.14.0',
        '--',
        'npx',
        '-y',
        '-p',
        '@minimax-ai/code@0.8.3',
        'mcode',
        'exec',
        'hi',
      ],
    };
  }

  test('ABI 失配（模块编于 137、真实 exec 腿要 147）⇒ blocked，判据与指引都跟**真实 exec 腿**走', () => {
    const scenario = miseScenario({ compiledAbi: 137 });
    const result = scenario.probe({
      command: miseCommand(),
      env: { PATH: scenario.outerDir },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // 目标 node = 真实 exec 腿（路径 + 实测版本都在指引里）。
    expect(result.reason).toContain(scenario.execBinary);
    expect(result.reason).toContain('v26.14.0');
    expect(result.reason).toContain('NODE_MODULE_VERSION 137');
    expect(result.reason).toContain('NODE_MODULE_VERSION 147');
    // rebuild 口径：真实 exec 腿 == 钉版腿 ⇒ 走 mise 口径（产物 ABI = 钉版 ABI = 实跑 ABI）。
    expect(result.reason).toContain('mise exec node@26.14.0 -- npm rebuild better-sqlite3');
    // 内层 PATH 是**观测**来的（真跑了一次 mise 腿），不是推的。
    expect(scenario.seen.mise.length).toBeGreaterThan(0);
  });

  test('钉版腿与真实 exec 腿不是同一颗 node ⇒ 拦（fail-loud：双方各是什么、差在哪、怎么对齐）', () => {
    const scenario = miseScenario({
      pinned: { version: 'v26.14.0', abi: '147' },
      exec: { version: 'v24.22.1', abi: '137' },
    });
    const result = scenario.probe({
      command: miseCommand(),
      env: { PATH: scenario.outerDir },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // 双方各是什么（路径 + 实测版本/ABI）。
    expect(result.reason).toContain(scenario.execBinary);
    expect(result.reason).toContain('v24.22.1');
    expect(result.reason).toContain('NODE_MODULE_VERSION 137');
    expect(result.reason).toContain(scenario.pinnedBinary);
    expect(result.reason).toContain('v26.14.0');
    // 差在哪 + 怎么对齐（缺任一样，用户都只能猜 ⇒ 钉死三样都在）。
    expect(result.reason).toContain('差在哪');
    expect(result.reason).toContain('怎么对齐');
    expect(result.reason).toContain('MISE_ACTIVATE_AGGRESSIVE');
  });

  test('spawn env PATH 腿与真实 exec 腿不是同一颗 ⇒ 拦（这正是「探测绿、实跑崩」的老病灶）', () => {
    // 探针 v1 探的就是 spawn env 的 PATH 腿 ⇒ 它绿、实跑崩 ⇒ 本单必须拦住这个形态。
    const scenario = miseScenario({
      exec: { version: 'v24.22.1', abi: '137' },
      advertised: { version: 'v26.14.0', abi: '147' },
    });
    const result = scenario.probe({
      command: miseCommand(),
      env: { PATH: scenario.outerDir },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    expect(result.reason).toContain(scenario.execBinary);
    expect(result.reason).toContain(scenario.advertisedBinary);
    expect(result.reason).toContain('差在哪');
    expect(result.reason).toContain('怎么对齐');
  });

  test('两条腿是同一颗 node ⇒ ok（零注入零告警），且报告打印**双方**路径与版本', () => {
    const scenario = miseScenario({});
    const result = scenario.probe({
      command: miseCommand(),
      env: { PATH: scenario.outerDir },
    });

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('不是 ok');
    expect(result.reason).toBe('');
    // 报告：探测面（钉版腿）⇄ 真实 exec 面 ⇒ **双方路径与版本**都在。
    expect(result.report).toContain(scenario.execBinary);
    expect(result.report).toContain(scenario.pinnedBinary);
    expect(result.report).toContain('v26.14.0');
    expect(result.report).toContain('NODE_MODULE_VERSION 147');
    // 内层 PATH 是**观测**来的（真跑了一次 mise 腿），不是推的。
    expect(scenario.seen.mise.length).toBeGreaterThan(0);
  });
});

// ============================================================================
// ①③④⑤⑥ spawn-env 预检链上的接线（注入假探针）
// ============================================================================

/** 造一个假探针（记录被调了几次、拿到什么入参）。 */
function fakeProbe(result: NativePreflightProbeResult): {
  readonly probe: NativePreflightProbe;
  readonly calls: number;
} {
  const state = { calls: 0 };
  return {
    get calls() {
      return state.calls;
    },
    probe: (input) => {
      state.calls += 1;
      void input;
      return result;
    },
  };
}

describe('native preflight：spawn-env 预检链接线', () => {
  test('④ ok ⇒ 零注入零告警：组装结果与「不装这道预检」逐字一致', () => {
    const probe = fakeProbe({ kind: 'ok', reason: '' });
    const home = writableHome();
    const { without, with_ } = withCleanMiseEnv(() => ({
      without: resolveSpawnEnv(undefined, { homeDir: home, preflight: true }),
      with_: resolveSpawnEnv(undefined, {
        homeDir: home,
        preflight: true,
        nativePreflight: { probe: probe.probe, command: { binary: 'npx', args: [] } },
      }),
    }));

    expect(with_.env).toEqual(without.env);
    expect(with_.warnings).toEqual([]);
    expect(with_.blocked).toBeUndefined();
    expect(probe.calls).toBe(1);
  });

  test('③ blocked ⇒ 组装结果带 blocked（调用方 spawn 前快速失败）', () => {
    const probe = fakeProbe({ kind: 'blocked', reason: 'native ABI 失配：修复：npm rebuild x' });
    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, {
        homeDir: writableHome(),
        preflight: true,
        nativePreflight: { probe: probe.probe, command: { binary: 'npx', args: [] } },
      })
    );

    expect(assembly.blocked).toEqual({ reason: 'native ABI 失配：修复：npm rebuild x' });
  });

  test('⑤ unknown ⇒ 放行（不 blocked）+ 恰好一行 warning', () => {
    const probe = fakeProbe({ kind: 'unknown', reason: 'native 依赖预检未完成（放行）：判不准包根' });
    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, {
        homeDir: writableHome(),
        preflight: true,
        nativePreflight: { probe: probe.probe, command: { binary: 'npx', args: [] } },
      })
    );

    expect(assembly.blocked).toBeUndefined();
    expect(assembly.warnings).toHaveLength(1);
    expect(assembly.warnings[0]).toContain('放行');
  });

  test('⑤ 探测器自己抛错 ⇒ 放行 + 恰好一行 warning（探不了 ≠ 坏了）', () => {
    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, {
        homeDir: writableHome(),
        preflight: true,
        nativePreflight: {
          probe: () => {
            throw new Error('probe 炸了');
          },
          command: { binary: 'npx', args: [] },
        },
      })
    );

    expect(assembly.blocked).toBeUndefined();
    expect(assembly.warnings).toHaveLength(1);
    expect(assembly.warnings[0]).toContain('probe 炸了');
  });

  test('① 预检缺省不启用 ⇒ 探针一次都不被调（普通聊天路径零影响）', () => {
    const probe = fakeProbe({ kind: 'blocked', reason: '不该走到这里' });
    const assembly = resolveSpawnEnv(undefined, {
      nativePreflight: { probe: probe.probe, command: { binary: 'npx', args: [] } },
    });

    expect(probe.calls).toBe(0);
    expect(assembly.blocked).toBeUndefined();
  });

  /**
   * ① 既有 mise 预检的结论一字不动：tracked-configs「存在但非目录」⇒ mise 那道闸
   *   判 blocked（ENOTDIR），native 层就算探成 ok 也**不吞** mise 的结论。
   *
   * why 必须包 withCleanMiseEnv（R2 返修 · task_1797615747245_21）：`resolveSpawnEnv`
   *   按 mise 官方目录链解析状态目录 —— `MISE_STATE_DIR` → `XDG_STATE_HOME`/mise → home，
   *   **显式 env 赢过测试传入的 homeDir**。不隔离的话，这颗钉探的是**宿主**的
   *   tracked-configs（可写 ⇒ ok ⇒ blocked 不触发），根本轮不到钉子自己造的非目录
   *   ⇒ 门禁复跑红钉（468 行 `blocked` 未定义）的根因。同文件其它预检钉
   *   （382/399/412/426 行）与姊妹钉文件（mise-tracked-configs.test.ts）都包了，唯独这颗漏了。
   */
  test('① 既有 mise 预检的结论一字不动（tracked-configs 非目录 ⇒ 仍 blocked；native 层放行不吞 mise 结论）', () => {
    const home = tempRoot('stratix-native-home-');
    const stateDir = path.join(home, '.local', 'state', 'mise');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'tracked-configs'), 'not a directory\n');

    const probe = fakeProbe({ kind: 'ok', reason: '' });
    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, {
        homeDir: home,
        fallbackDirs: [],
        preflight: true,
        nativePreflight: { probe: probe.probe, command: { binary: 'npx', args: [] } },
      })
    );

    expect(assembly.blocked).toBeDefined();
    expect(assembly.blocked?.reason).toContain('tracked-configs');
  });
});

// ============================================================================
// ①③ runtime 接线（任务执行路径才探；blocked ⇒ 不拉起子进程）
// ============================================================================

describe('native preflight：runtime 接线', () => {
  test('① 普通聊天（无 executionEnvironment）⇒ 探针不被调', async () => {
    const probe = fakeProbe({ kind: 'blocked', reason: '不该走到这里' });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      nativePreflightProbe: probe.probe,
    });

    await collect(transport.spawn('列目录'));

    expect(probe.calls).toBe(0);
    expect(fake.calls).toHaveLength(1);
  });

  test('① 任务执行路径 ⇒ 探针被调一次，且拿到的是这次 spawn 的真实命令行', async () => {
    const seen: string[][] = [];
    const probe: NativePreflightProbe = (input) => {
      seen.push([input.command.binary, ...input.command.args]);
      return { kind: 'ok', reason: '' };
    };
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      nativePreflightProbe: probe,
    });

    await collect(transport.spawn('列目录', { executionEnvironment: { dataDir: '/tmp/x' } }));

    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toBe('mise');
    expect(seen[0]).toContain('npx');
    expect(seen[0]).toContain('@minimax-ai/code@0.8.3');
    // 真实 spawn 照旧发生（预检放行 ⇒ 行为与今天逐字一致）。
    expect(fake.calls).toHaveLength(1);
  });

  test('③ blocked ⇒ 拉起前快速失败：不 spawn 子进程，失败码沿用 spawn_failed', async () => {
    const probe = fakeProbe({ kind: 'blocked', reason: 'worker native 依赖 ABI 失配：修复：npm rebuild x' });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      nativePreflightProbe: probe.probe,
    });

    const events = await collect(
      transport.spawn('列目录', { executionEnvironment: { dataDir: '/tmp/x' } })
    );

    expect(fake.calls).toHaveLength(0);
    const failure = events.find((event) => event.type === 'error');
    expect(failure).toBeDefined();
    if (failure?.type !== 'error') throw new Error('没有 error 事件');
    expect(failure.code).toBe('spawn_failed');
    expect(failure.message).toContain('ABI 失配');
  });

  test('③ blocked ⇒ 零副作用：工作区里不落任何产物', async () => {
    const probe = fakeProbe({ kind: 'blocked', reason: 'native ABI 失配' });
    const dataDir = tempRoot('stratix-native-data-');
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createMinimaxAdapter(), {
      factory: fake.factory,
      nativePreflightProbe: probe.probe,
    });

    await collect(transport.spawn('列目录', { executionEnvironment: { dataDir } }));

    // 子进程没起来 ⇒ 没有 CLI 产物；dataDir 里最多只有 mise 那道闸自己建的兜底状态目录。
    expect(fs.readdirSync(dataDir).filter((name) => name !== 'mise-state')).toEqual([]);
  });
});

// ============================================================================
// 跑腿 env 同源（@since task_1797821517227_1 · 12-21 真机复发）
//   —— 探针的**每一次跑腿**（mise 观测腿 / 加载腿）都必须带上这次 spawn 的最终 env。
//   12-21 实证（task_1797792104028_4）：defaultNodeRunner 不传 env ⇒ mise 观测腿继承
//   gateway 进程 env ⇒ 观测出的「内层 PATH」不是 CLI 进程将看到的那份 ⇒ exec 腿解析成
//   openclaw node-v24.22.1/137，而 spawn env PATH 腿是钉版 26.14.0/147 ⇒ 双腿漂移 blocked。
//   两态钉子：「双腿一致 ⇒ 放行」「漂移 ⇒ blocked 照旧（不放宽）」，另加「env 未灌」回归钉。
// ============================================================================

describe('native preflight：跑腿 env 同源（12-21 双腿漂移复发的根因）', () => {
  /** 复用上块的假 node 造法。 */
  function fakeNodeIn(dir: string): string {
    const binary = path.join(dir, 'node');
    fs.writeFileSync(binary, '#!/bin/sh\n');
    fs.chmodSync(binary, 0o755);
    return binary;
  }

  /**
   * 造一个「env 分岔」场景：同一份 spawn env PATH 有两种观测结果 ——
   *   - **带 spawn env**（含 MISE_ACTIVATE_AGGRESSIVE=1）跑观测腿 ⇒ mise 内层 PATH 首位
   *     就是钉版 bin 目录 ⇒ exec 腿 = 钉版 node（双腿一致，这是修好后的真实形态）；
   *   - **不带 spawn env**（= 12-21 的 bug：继承 gateway env）跑观测腿 ⇒ 内层 PATH 不含
 *     钉版目录 ⇒ exec 腿 = 外来 node（双腿漂移）。
   */
  function envSplitScenario() {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    // spawn env PATH：首位 = 钉版 bin 目录（adapter.prepare 垫的），后面是外来 node。
    const pinnedDir = tempRoot('stratix-legs-pinned-');
    const pinnedBinary = fakeNodeIn(pinnedDir);
    const foreignDir = tempRoot('stratix-legs-foreign-');
    const foreignBinary = fakeNodeIn(foreignDir);
    const spawnPath = `${pinnedDir}${path.delimiter}${foreignDir}`;
    // 假 mise 放在 foreignDir：两条 PATH（spawn env / gateway）都包含它 ⇒ 两个场景都解析得到 mise 腿。
    const miseBinary = path.join(foreignDir, 'mise');
    fs.writeFileSync(miseBinary, '#!/bin/sh\n');
    fs.chmodSync(miseBinary, 0o755);
    // gateway env PATH：没有钉版目录（12-21 形态）。
    const gatewayPath = `${foreignDir}${path.delimiter}/usr/bin`;

    const okLeg: StubNodeLeg = {
      version: 'v26.14.0',
      abi: '147',
      execPath: pinnedBinary,
    };
    // 带 spawn env（内层 PATH 首位 = 钉版 bin）⇒ mise 观测腿如实回报它看到的 PATH。
    const withSpawnEnvLeg: StubNodeLeg = { ...okLeg, path: spawnPath };
    // 不带 spawn env（gateway env）⇒ mise 按 gateway env 改写 ⇒ 内层 PATH 里没有钉版目录
    //   （第一段被 mise 摘掉、插回原位 ⇒ 解析落外来 node —— 12-21 的实际形态）。
    const withoutSpawnEnvLeg: StubNodeLeg = { ...okLeg, path: foreignDir };

    const runner = createStubNodeRunner({
      mise: okLeg,
      miseByEnvPath: {
        [spawnPath]: withSpawnEnvLeg,
        [gatewayPath]: withoutSpawnEnvLeg,
      },
      paths: {
        [pinnedBinary]: { ...okLeg, execPath: pinnedBinary },
        [foreignBinary]: { version: 'v24.22.1', abi: '137', execPath: foreignBinary },
      },
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });
    return {
      probe,
      runner,
      nativeFile,
      pinnedBinary,
      foreignBinary,
      spawnPath,
      gatewayPath,
      command: {
        binary: 'mise',
        args: [
          'exec',
          'node@26.14.0',
          '--',
          'npx',
          '-y',
          '-p',
          '@minimax-ai/code@0.8.3',
          'mcode',
          'exec',
          'hi',
        ],
      },
    };
  }

  test('双腿一致（spawn env 灌进跑腿）⇒ ok 放行（零注入零告警）', () => {
    const scenario = envSplitScenario();
    const result = scenario.probe({
      command: scenario.command,
      env: { PATH: scenario.spawnPath, MISE_ACTIVATE_AGGRESSIVE: '1' },
    });

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('不是 ok');
    expect(result.reason).toBe('');
    // 观测腿拿到的 env.PATH 逐字 = spawn env 的 PATH（同源的证据）。
    expect(scenario.runner.seen.miseEnvPaths[0]).toBe(scenario.spawnPath);
    // 观测腿拿到的 env 带 spawn env 的开关（mise 改写内层 PATH 的依据也是它）。
    expect(scenario.runner.seen.miseEnvs[0]?.MISE_ACTIVATE_AGGRESSIVE).toBe('1');
    // 报告里 exec 腿与钉版腿是同一颗（路径一致）。
    expect(result.report).toContain(scenario.pinnedBinary);
  });

  test('双腿漂移（观测腿没拿到 spawn env ⇒ exec 腿落外来 node）⇒ blocked 照旧（不放宽）', () => {
    const scenario = envSplitScenario();
    // 12-21 的 bug 形态：观测腿只拿到 gateway env（没有钉版目录、没有开关）⇒
    //   mise 观测出的内层 PATH = 外来目录 ⇒ exec 腿 = 外来 node（v24.22.1/137）。
    const result = scenario.probe({
      command: scenario.command,
      env: { PATH: scenario.gatewayPath },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // fail-loud 三样都在：双方各是什么 / 差在哪 / 怎么对齐。
    expect(result.reason).toContain('v24.22.1');
    expect(result.reason).toContain('NODE_MODULE_VERSION 137');
    expect(result.reason).toContain('v26.14.0');
    expect(result.reason).toContain('NODE_MODULE_VERSION 147');
    expect(result.reason).toContain('差在哪');
    expect(result.reason).toContain('怎么对齐');
    expect(result.reason).toContain('MISE_ACTIVATE_AGGRESSIVE');
  });

  test('回归钉：观测腿与加载腿的跑腿 env 必须就是 spawn env（缺省继承 gateway env ⇒ 必现漂移）', () => {
    const scenario = envSplitScenario();
    // 用修好后的生产形态（spawn env 灌进探测）跑一次；
    const spawnEnv = { PATH: scenario.spawnPath, MISE_ACTIVATE_AGGRESSIVE: '1' };
    scenario.probe({ command: scenario.command, env: spawnEnv });
    // 观测腿每次跑的 env.PATH 都必须逐字等于 spawn env 的 PATH（不许有 gateway env 的跑法）。
    expect(scenario.runner.seen.miseEnvPaths.length).toBeGreaterThan(0);
    for (const observed of scenario.runner.seen.miseEnvPaths) {
      expect(observed).toBe(scenario.spawnPath);
    }
    // 完整 env 里带 spawn env 独有的键（ = env 整体被灌进去了，不只是 PATH）。
    expect(scenario.runner.seen.miseEnvs[0]?.MISE_ACTIVATE_AGGRESSIVE).toBe('1');
  });
});
