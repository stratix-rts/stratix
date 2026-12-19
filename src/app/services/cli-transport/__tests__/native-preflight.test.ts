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
 *   ⑥ 探测器**依赖注入**（测试注入假探针，不依赖真机 npx 缓存状态与真 node）。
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
  type NativeNodeRunInput,
  type NativeNodeRunOutput,
  type NativeNodeRuntime,
  type NativePreflightProbe,
  type NativePreflightProbeResult,
} from '../native-preflight';
import { createMinimaxAdapter } from '../adapters/minimax';
import { createClaudeAdapter } from '../adapters/claude';
import { createCliTransport } from '../runtime';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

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

/** 造一个假的 runNode（返回指定 payload；记录被探了哪些文件）。 */
function fakeNodeRunner(
  payload: (files: readonly string[]) => NativeNodeRunOutput
): { readonly run: (input: NativeNodeRunInput) => NativeNodeRunOutput; readonly seen: string[][] } {
  const seen: string[][] = [];
  return {
    seen,
    run: (input) => {
      seen.push([...input.files]);
      return payload(input.files);
    },
  };
}

/** 探测脚本的输出（标记 + JSON）。 */
function probePayload(
  files: readonly string[],
  results: ReadonlyArray<{ readonly file: string; readonly ok: boolean; readonly message?: string }>
): string {
  return (
    'STRATIX_NATIVE_PROBE_JSON:' +
    JSON.stringify({ version: 'v26.14.0', abi: '147', results })
  );
}

describe('native preflight：生产探测器（注入假 runNode）', () => {
  test('确证 ABI 失配 ⇒ blocked，reason 含可行动指引（rebuild 命令 + 目标 node + 两个 ABI 数字）', () => {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const message =
      `The module '${nativeFile}' was compiled against a different Node.js version using ` +
      'NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147.';
    const runner = fakeNodeRunner((files) =>
      ({
        stdout: probePayload(files, files.map((file) => ({ file, ok: false, message }))),
        stderr: '',
        status: 1,
      })
    );
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'npx',
        args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: '/usr/bin' },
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
  });

  test('全部加载得了 ⇒ ok，且零注入零告警（reason 为空）', () => {
    const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const runner = fakeNodeRunner((files) =>
      ({
        stdout: probePayload(files, files.map((file) => ({ file, ok: true }))),
        stderr: '',
        status: 0,
      })
    );
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: { binary: 'npx', args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'] },
      env: { PATH: '/usr/bin' },
    });

    expect(result).toEqual({ kind: 'ok', reason: '' });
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
    const runner = fakeNodeRunner((files) => ({
      stdout: probePayload(files, []),
      stderr: '',
      status: 0,
    }));
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({ command: { binary: 'npx', args: ['-y', 'pkg'] }, env: { PATH: '/usr/bin' } });

    expect(result.kind).toBe('ok');
    expect(runner.seen).toHaveLength(0);
  });

  test('探测器自身跑不出来（输出不成 JSON）⇒ 放行（探不了 ≠ 坏了）', () => {
    const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const runner = fakeNodeRunner(() => ({ stdout: 'boom', stderr: '', status: 1 }));
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: { binary: 'npx', args: ['-y', '-p', '@minimax-ai/code@0.8.3', 'mcode'] },
      env: { PATH: '/usr/bin' },
    });

    expect(result.kind).toBe('ok');
  });

  test('npx 包根在缓存里找不到 ⇒ unknown（判不准 ⇒ 放行 + 一行 warning）', () => {
    const cacheDir = tempRoot('stratix-native-miss-');
    const probe = createNativePreflightProbe({ runNode: fakeNodeRunner(() => ({
      stdout: '',
      stderr: '',
      status: 0,
    })).run, npmCacheDir: cacheDir });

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
// 多腿覆盖回归（task_1797679788322_16）：同一条 mcode 命令里活着两颗 node
//   —— mise exec 钉版腿（exec 层解析 npx/npm）+ `#!/usr/bin/env node` shebang 的 PATH 扫描腿。
//   黑盒 hook 实测（沙箱内复现）：直命令真二进制落钉版（147），shebang 腿沿 PATH 落
//   openclaw node-v24.22.1（137）⇒ 只探一条腿必然假放行。三连组合（147崩/137拦/147放行再崩）
//   逐形态钉住；双腿对齐 ⇒ ok（dsh 等单腿对齐通道不受多腿化影响）。
// ============================================================================

describe('native preflight：多腿覆盖（task_1797679788322_16 三连回归）', () => {
  /** 造 node 的 ABI 失配原文（compiled = 模块编于，required = 当前 node 要求）。 */
  function abiMessage(file: string, compiled: number, required: number): string {
    return (
      `The module '${file}' was compiled against a different Node.js version using ` +
      `NODE_MODULE_VERSION ${compiled}. This version of Node.js requires NODE_MODULE_VERSION ${required}.`
    );
  }

  /** 探测脚本输出（自定义该腿实测的 node 版本 / ABI —— 两颗腿各报各的）。 */
  function legPayload(
    files: readonly string[],
    results: ReadonlyArray<{ readonly file: string; readonly ok: boolean; readonly message?: string }>,
    version: string,
    abi: string
  ): string {
    return 'STRATIX_NATIVE_PROBE_JSON:' + JSON.stringify({ version, abi, results });
  }

  /** 按腿应答的假 runNode：mise 腿 / PATH 腿各给一份 payload（并记录每腿各被探了哪些文件）。 */
  function twoLegRunner(legs: {
    readonly mise: (files: readonly string[]) => NativeNodeRunOutput;
    readonly path: (files: readonly string[]) => NativeNodeRunOutput;
  }): {
    readonly run: (input: NativeNodeRunInput) => NativeNodeRunOutput;
    readonly seenMise: string[][];
    readonly seenPath: string[][];
  } {
    const seenMise: string[][] = [];
    const seenPath: string[][] = [];
    return {
      seenMise,
      seenPath,
      run: (input) => {
        if (input.runtime.kind === 'mise') {
          seenMise.push([...input.files]);
          return legs.mise(input.files);
        }
        seenPath.push([...input.files]);
        return legs.path(input.files);
      },
    };
  }

  test('三连①（147 崩形态）：模块编于 137、双腿实测都 147 ⇒ blocked，双腿指引各按各的口径重编到 147', () => {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const message = abiMessage(nativeFile, 137, 147);
    const pathDir = tempRoot('stratix-native-leg-a-');
    fs.writeFileSync(path.join(pathDir, 'node'), '#!/bin/sh\n');
    fs.chmodSync(path.join(pathDir, 'node'), 0o755);
    const runner = twoLegRunner({
      mise: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: false, message })), 'v26.14.0', '147'),
        stderr: '',
        status: 1,
      }),
      path: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: false, message })), 'v26.14.0', '147'),
        stderr: '',
        status: 1,
      }),
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'mise',
        args: ['exec', 'node@26.14.0', '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: `${pathDir}:/usr/bin` },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    expect(runner.seenMise.length).toBeGreaterThan(0);
    expect(runner.seenPath.length).toBeGreaterThan(0);
    // 多腿指引：两颗 node 都列出来，各按各的 rebuild 口径。
    expect(result.reason).toContain('2 颗不同的 node');
    expect(result.reason).toContain('mise exec node@26.14.0 -- npm rebuild better-sqlite3');
    expect(result.reason).toContain(`env PATH="${pathDir}:$PATH" npm rebuild better-sqlite3`);
    // 两个 ABI 数字 + 每腿实测版本都在指引里。
    expect(result.reason).toContain('NODE_MODULE_VERSION 137');
    expect(result.reason).toContain('NODE_MODULE_VERSION 147');
    expect(result.reason).toContain('v26.14.0');
  });

  test('三连②（137 拦形态）：模块编于 137、mise 腿 147 / PATH 腿 137 ⇒ mise 腿失配 ⇒ blocked（旧单腿探 PATH 腿会假放行）', () => {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const message = abiMessage(nativeFile, 137, 147);
    const pathDir = tempRoot('stratix-native-leg-b-');
    const nodeBinary = path.join(pathDir, 'node');
    fs.writeFileSync(nodeBinary, '#!/bin/sh\n');
    fs.chmodSync(nodeBinary, 0o755);
    const runner = twoLegRunner({
      // mise 腿（147）：加载 137 的模块 ⇒ 失配。
      mise: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: false, message })), 'v26.14.0', '147'),
        stderr: '',
        status: 1,
      }),
      // PATH 腿（137）：模块就是编于 137 ⇒ 这条腿加载得了。
      path: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: true })), 'v24.22.1', '137'),
        stderr: '',
        status: 0,
      }),
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'mise',
        args: ['exec', 'node@26.14.0', '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: `${pathDir}:/usr/bin` },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // 失配腿标出来（mise 腿）；PATH 腿实测 137 也逐腿写全。
    expect(result.reason).toContain(
      'mise exec node@26.14.0 腿（实测 v26.14.0 / NODE_MODULE_VERSION 147）（本次失配的腿）'
    );
    expect(result.reason).toContain(`PATH node ${nodeBinary} 腿（实测 v24.22.1 / NODE_MODULE_VERSION 137）`);
    expect(result.reason).toContain('mise exec node@26.14.0 -- npm rebuild better-sqlite3');
  });

  test('三连③（147 放行再崩形态）：模块编于 147、mise 腿 147 / PATH 腿 137 ⇒ PATH 腿失配 ⇒ blocked（R2 类假放行现被拦）', () => {
    const { cacheDir, nativeFile } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const message = abiMessage(nativeFile, 147, 137);
    const pathDir = tempRoot('stratix-native-leg-c-');
    const nodeBinary = path.join(pathDir, 'node');
    fs.writeFileSync(nodeBinary, '#!/bin/sh\n');
    fs.chmodSync(nodeBinary, 0o755);
    const runner = twoLegRunner({
      // mise 腿（147）：模块编于 147 ⇒ 这条腿加载得了（R2 探针只看这条 ⇒ 假放行）。
      mise: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: true })), 'v26.14.0', '147'),
        stderr: '',
        status: 0,
      }),
      // PATH 腿（137）：加载 147 的模块 ⇒ 失配（真机 147 崩的正是这条腿）。
      path: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: false, message })), 'v24.22.1', '137'),
        stderr: '',
        status: 1,
      }),
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'mise',
        args: ['exec', 'node@26.14.0', '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: `${pathDir}:/usr/bin` },
    });

    expect(result.kind).toBe('blocked');
    if (result.kind !== 'blocked') throw new Error('不是 blocked');
    // 失配的是 PATH 腿 ⇒ 指引按 PATH 腿口径给（顶 PATH 重编到 137），不再一律 mise 前缀。
    expect(result.reason).toContain(
      `PATH node ${nodeBinary} 腿（实测 v24.22.1 / NODE_MODULE_VERSION 137）（本次失配的腿）`
    );
    expect(result.reason).toContain(`env PATH="${pathDir}:$PATH" npm rebuild better-sqlite3`);
  });

  test('双腿都对齐（模块编于 137、双腿实测都 137）⇒ ok 零注入（dsh 等对齐通道不受多腿化影响）', () => {
    const { cacheDir } = fakeNpxCache('@minimax-ai/code@0.8.3');
    const pathDir = tempRoot('stratix-native-leg-d-');
    fs.writeFileSync(path.join(pathDir, 'node'), '#!/bin/sh\n');
    fs.chmodSync(path.join(pathDir, 'node'), 0o755);
    const runner = twoLegRunner({
      mise: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: true })), 'v24.22.1', '137'),
        stderr: '',
        status: 0,
      }),
      path: (files) => ({
        stdout: legPayload(files, files.map((file) => ({ file, ok: true })), 'v24.22.1', '137'),
        stderr: '',
        status: 0,
      }),
    });
    const probe = createNativePreflightProbe({ runNode: runner.run, npmCacheDir: cacheDir });

    const result = probe({
      command: {
        binary: 'mise',
        args: ['exec', 'node@26.14.0', '--', 'npx', '-y', '-p', '@minimax-ai/code@0.8.3', 'mcode', 'exec', 'hi'],
      },
      env: { PATH: `${pathDir}:/usr/bin` },
    });

    expect(result).toEqual({ kind: 'ok', reason: '' });
    expect(runner.seenMise.length).toBeGreaterThan(0);
    expect(runner.seenPath.length).toBeGreaterThan(0);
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
