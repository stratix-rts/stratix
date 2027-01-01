/**
 * 文件职责：**mise 状态与缓存目录的沙箱感知重定向**回归
 * （state @since task_1798792828100_12 · R3；cache @since task_1798798029821_10）。
 *
 * ============ 这条回归钉的是什么 ============
 * 真机事故（task_1798789942975_7 · 试墨 / mcode 0.8.3）：worker 在**只读根**沙箱里跑，
 *   stderr 第一行是
 *     `mise WARN  tracking config: failed to ln -sf <worktree>/.mise.toml
 *       ~/.local/state/mise/tracked-configs/<hash>: Read-only file system (os error 30)`
 *   —— mise 每次加载 .mise.toml 都要在**状态目录**下建一条 tracked-configs 软链；
 *   沙箱内状态目录只读 ⇒ 这条链必然建不出来。
 *
 * 根因（不是「mise 的问题」，是**尺用错了**）：宿主预检（resolveSpawnEnv →
 *   preflightMiseTrackedConfigs）跑在**网关宿主进程**里，用宿主 fs.accessSync(W_OK)
 *   判「状态目录可写」⇒ 宿主可写 ⇒ kind=ok ⇒ **零注入**；而子进程跑在 bwrap 的
 *   `--ro-bind / /` 里 ⇒ 同一路径**只读** ⇒ EROFS。
 *   ⇒ 决定 EROFS 的那把尺是「**沙箱里**能不能写」，不是「宿主能不能写」。
 *
 * ============ 本文件覆盖三块 ============
 *   ① 纯函数口径（mise-tracked-configs.ts / spawn-env.ts）：
 *      非沙箱零变化 / 已在沙箱可写洞内则保留 / 不在洞内则重定向 / 洞外备选不采信，
 *      cache 另覆盖 MISE_CACHE_DIR → XDG_CACHE_HOME/mise → ~/.cache/mise 的官方优先级；
 *   ② **生产接线**（runtime.ts → spawn-env.ts → mise-tracked-configs.ts）：
 *      任务 spawn 的真实 env 里 MISE_STATE_DIR 指向 <dataDir>/mise-state，
 *      MISE_CACHE_DIR 指向 <dataDir>/mise-cache；
 *   ③ **真 bwrap 旧红 → 修后绿**（环境探测：无 bwrap 才允许 skip）：
 *      造只读根 + 任务可写 dataDir + 含 .mise.toml 的临时 worktree，
 *      经**与生产相同**的 runtime/env + 沙箱装配跑 `mise config ls`：
 *        · 旧实现（宿主预检口径）⇒ stderr 出现 tracked-configs EROFS；
 *        · 修后 ⇒ exit 0、stderr 无该 WARN、tracked-configs 真落在 <dataDir>/mise-state。
 *
 * ============ 「宿主可写 / 沙箱只读」这一对关系怎么造的 ============
 * 真机形态：网关**宿主**的 `~/.local/state/mise` 可写（宿主预检判 ok ⇒ 零注入），
 * 而**沙箱内**同一条路径只读（bwrap 的 `--ro-bind / /`）⇒ EROFS。
 * 本用例要复现这一对 ⇒ 状态目录必须满足「宿主可写」且「不在本轮沙箱可写洞内」：
 *   - 沙箱可写洞由**生产构造器**（buildSandboxWhitelist）算 ⇒ 它含真实 HOME 下的
 *     工具缓存（~/.npm、~/.local/share/mise、~/.claude …）⇒ 状态目录不能落在那里；
 *   - ⇒ 本用例把 `os.homedir()` 换成**假 HOME**（jest 的 process.env 是副本 ⇒ 改
 *     process.env.HOME 不会改 os.homedir() ⇒ 必须直接 mock 那一处）；
 *   - ⇒ 状态目录落在「真实 HOME 下、但不在白名单里」的位置（首选 ~/.local/state，
 *     退路 ~/.local/share/mise 下的临时目录）⇒ 宿主可写 + 沙箱只读 ✓。
 *
 * ============ 边界 ============
 *   - 只写临时目录 + 一次性探针目录；cache 真机对照另用本任务 .stratix-scratch
 *     下的受控空 HOME（宿主可写、测试沙箱只读，写完即删）；
 *   - 绝不改主检出、不改真实 mise 状态/缓存目录、不开新 rw 洞（白名单是生产构造器算的那份）；
 *   - 宿主那个状态/缓存目录**只读断言**（不许被写入 tracked-configs / bin_paths）。
 *
 * @since task_1798792828100_12
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { applyMiseSandboxRemediation, resolveSpawnEnv } from '../spawn-env';
import {
  isInsideWritableDir,
  resolveMiseCacheDir,
  resolveMiseFallbackDirs,
  resolveMiseSandboxCacheDir,
  resolveMiseSandboxStateDir,
  resolveMiseStateDir,
  MISE_CACHE_DIR_ENV_VAR,
  MISE_STATE_DIR_ENV_VAR,
} from '../mise-tracked-configs';
import {
  buildPidNamespaceInvocation,
  readHostPidNamespace,
} from '../pid-namespace-command';
import { buildSandboxWhitelist } from '../sandbox-whitelist';
import { detectSandboxAvailability } from '../sandbox-availability';
import { createTransportFor, type CliProcessHandle, type ProcessFactory } from '../index';
import { collect } from '../../../__tests__/helpers/fake-process';
import { okNativePreflightProbe } from '../../../__tests__/helpers/native-preflight-stub';

/**
 * **真实** HOME（模块加载时取；本文件后面会把 os.homedir() mock 成假 HOME ⇒
 * 这个常量是唯一的「真实 HOME」真相源）。
 */
const REAL_HOME = os.homedir();

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempRoot(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

/** 宿主可写、但不在这组测试的沙箱 rw 洞里的受控目录（用完即删）。 */
function hostScratchRoot(prefix: string): string {
  const scratch = path.join(process.cwd(), '.stratix-scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const dir = fs.mkdtempSync(path.join(scratch, prefix));
  roots.push(dir);
  return dir;
}

function hasBinPathsCacheFile(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory() && hasBinPathsCacheFile(target)) return true;
    if (entry.isFile() && entry.name.startsWith('bin_paths-')) return true;
  }
  return false;
}

/** 任务工作区布局（真机同形：`<root>/task-workspaces/t1/{worktree,execution/data,execution/logs}`）。 */
function taskWorkspaceLayout(prefix: string): {
  readonly root: string;
  readonly worktree: string;
  readonly dataDir: string;
  readonly logDir: string;
} {
  const root = tempRoot(prefix);
  const worktree = path.join(root, 'task-workspaces', 't1', 'worktree');
  const dataDir = path.join(root, 'task-workspaces', 't1', 'execution', 'data');
  const logDir = path.join(root, 'task-workspaces', 't1', 'execution', 'logs');
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  return { root, worktree, dataDir, logDir };
}

/** 目录在本进程视角下是否可写（探针文件写完即删）。 */
function isWritableDir(dir: string): boolean {
  const probe = path.join(dir, `.stratix-mise-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'probe\n', 'utf-8');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

/**
 * 「**宿主可写、但不在沙箱可写洞内**」的状态目录落点。
 *
 * 候选（按优先级）：
 *   ① `~/.local/state/<临时>` —— 真实生产状态目录的**同一个父目录**（它**从来不在**
 *      沙箱白名单里 ⇒ 沙箱内必然只读 ✓；普通宿主上可写 ✓）；
 *   ② `~/.local/share/mise/<临时>` —— mise 的安装根（普通宿主上可写 ✓；同样不在白名单里）。
 *
 * 两者都不可写（本机 HOME 整段只读）⇒ 返回 undefined ⇒ 调用方跳过真沙箱用例
 * （**不 silent skip**：理由写进用例名/返回值）。
 */
function hostWritableStateDir(): string | undefined {
  const candidates = [
    path.join(REAL_HOME, '.local', 'state'),
    path.join(REAL_HOME, '.local', 'share', 'mise'),
  ];
  for (const parent of candidates) {
    if (!fs.existsSync(parent) || !isWritableDir(parent)) continue;
    const dir = fs.mkdtempSync(path.join(parent, 'stratix-mise-host-state-'));
    roots.push(dir);
    return dir;
  }
  return undefined;
}

/** 假 HOME —— 让白名单（生产构造器算的那份）**不含**真实 HOME 下的目录。 */
function fakeHome(): string {
  const dir = tempRoot('stratix-mise-fake-home-');
  fs.mkdirSync(path.join(dir, '.config'), { recursive: true });
  return dir;
}

/**
 * 把 `os.homedir()` 换成假 HOME（jest 的 process.env 是**副本** ⇒ 改 process.env.HOME
 * 不会影响 os.homedir() ⇒ 必须直接 mock 那一处）。
 *
 * why 需要：白名单里的工具缓存（~/.npm、~/.local/share/mise …）按 HOME 推导 ⇒
 *   换成假 HOME 之后，真实 HOME 下的目录都**不在**白名单里 ⇒ 状态目录才能造出
 *   「宿主可写 / 沙箱只读」这一对关系。
 */
function useFakeHome(home: string): void {
  jest.spyOn(os, 'homedir').mockReturnValue(home);
}

/** 假的 ProcessFactory：只记录 spawn 选项（重点是 env 与沙箱策略），不真拉进程。 */
function captureFactory(): {
  factory: ProcessFactory;
  options: Array<{
    env?: Readonly<Record<string, string>>;
    sandbox?: { writableDirs: readonly string[] };
  }>;
} {
  const options: Array<{
    env?: Readonly<Record<string, string>>;
    sandbox?: { writableDirs: readonly string[] };
  }> = [];
  const factory: ProcessFactory = (_command, _args, spawnOptions) => {
    options.push({ env: spawnOptions.env, sandbox: spawnOptions.sandbox });
    const handle: CliProcessHandle = {
      stdout: (async function* empty(): AsyncGenerator<string> {
        // 空输出：进程直接退出 0。
      })(),
      stderr: (async function* empty(): AsyncGenerator<string> {
        // 空输出。
      })(),
      exit: Promise.resolve(0),
      killTree: () => {
        /* 不真杀 */
      },
    };
    return handle;
  };
  return { factory, options };
}

/**
 * 环境变量备份/还原（改 MISE_STATE_DIR 这类全局 env 必须还原）。
 *
 * why 有 async 版本：env 必须**在整个 await 期间**保持 patched ——
 *   runtime 的 env 组装发生在 async 生成器的第一次 yield 之后 ⇒ 同步版会**提前还原**
 *   ⇒ 被测代码看到的根本不是我们 patch 过的 env（那样的断言是假绿）。
 */
function withEnv<T>(patch: Readonly<Record<string, string | undefined>>, run: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** async 版 withEnv：env 在 await 期间保持 patched（见上面的 why）。 */
async function withEnvAsync<T>(
  patch: Readonly<Record<string, string | undefined>>,
  run: () => Promise<T>
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/**
 * 造一个「不可写」的目录（预检的 blocked 态用）。
 *
 * why 分两种造法：非 root 用 chmod 0o555（目录无写位 ⇒ access(W_OK) 报 EACCES）；
 *   root 会绕过 DAC 位 ⇒ 改用「状态目录是个普通文件」（mise 建不了 tracked-configs
 *   ⇒ 同样不可写）。口径与 mise-tracked-configs.test.ts 一致。
 */
function unwritableStateDir(): string {
  const dir = path.join(tempRoot('stratix-mise-ro-'), 'state');
  fs.mkdirSync(dir, { recursive: true });
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.writeFileSync(dir, 'not a directory\n', 'utf-8');
  } else {
    fs.chmodSync(dir, 0o555);
  }
  return dir;
}

afterEach(() => {
  jest.restoreAllMocks();
  for (const dir of roots.splice(0)) {
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      /* 目录已不存在 ⇒ 不用管 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// ① 纯函数口径：沙箱事实决定状态目录，不看宿主可写性
// ============================================================================

describe('mise 状态目录：沙箱感知重定向（纯函数口径）', () => {
  test('非沙箱（sandbox 缺席 / 非只读根）⇒ 零重定向、env 不变', () => {
    const stateDir = tempRoot('stratix-mise-plain-');
    const withSandbox = resolveMiseSandboxStateDir({
      env: { [MISE_STATE_DIR_ENV_VAR]: stateDir },
      sandbox: { roRoot: false, writableDirs: [] },
    });
    const withoutSandbox = resolveMiseSandboxStateDir({
      env: { [MISE_STATE_DIR_ENV_VAR]: stateDir },
    });

    expect(withSandbox.relocated).toBe(false);
    expect(withSandbox.env).toEqual({});
    expect(withoutSandbox.relocated).toBe(false);
    expect(withoutSandbox.env).toEqual({});
    expect(withoutSandbox.reason).toBe('');
  });

  test('现有状态目录已在沙箱可写洞内 ⇒ 保留（零注入）', () => {
    const writable = tempRoot('stratix-mise-hole-');
    const resolution = resolveMiseSandboxStateDir({
      env: { [MISE_STATE_DIR_ENV_VAR]: path.join(writable, 'mise-state') },
      sandbox: { roRoot: true, writableDirs: [writable] },
    });

    expect(resolution.relocated).toBe(false);
    expect(resolution.env).toEqual({});
    expect(resolution.reason).toBe('');
  });

  test('现有状态目录不在沙箱可写洞内 ⇒ 重定向到落在洞内的备选', () => {
    const writable = tempRoot('stratix-mise-hole2-');
    const stateDir = tempRoot('stratix-mise-outside-');
    const fallback = path.join(writable, 'mise-state');

    const resolution = resolveMiseSandboxStateDir({
      env: { [MISE_STATE_DIR_ENV_VAR]: stateDir },
      sandbox: { roRoot: true, writableDirs: [writable] },
      fallbackDirs: [fallback],
    });

    expect(resolution.relocated).toBe(true);
    expect(resolution.env[MISE_STATE_DIR_ENV_VAR]).toBe(fallback);
    // 理由要能自解释（运维看得到「不在可写洞内」这个事实）。
    expect(resolution.reason).toContain('可写洞');
    expect(resolution.reason).toContain(stateDir);
  });

  test('备选本身落在洞外 ⇒ 不采信（挪过去照样只读 ⇒ 不假装修复）', () => {
    const stateDir = tempRoot('stratix-mise-outside2-');
    const resolution = resolveMiseSandboxStateDir({
      env: { [MISE_STATE_DIR_ENV_VAR]: stateDir },
      sandbox: { roRoot: true, writableDirs: [tempRoot('stratix-mise-hole3-')] },
      fallbackDirs: [path.join(tempRoot('stratix-mise-outside3-'), 'mise-state')],
    });

    expect(resolution.relocated).toBe(false);
    expect(resolution.env).toEqual({});
    // 隐患不静默：给一行提醒。
    expect(resolution.reason).toContain('Read-only file system');
  });

  test('洞内判定：子目录算在洞内；`..` 越界与跨根不算', () => {
    const dirs = ['/sandbox/data'];
    expect(isInsideWritableDir(dirs, '/sandbox/data')).toBe(true);
    expect(isInsideWritableDir(dirs, '/sandbox/data/mise-state/tracked-configs')).toBe(true);
    expect(isInsideWritableDir(dirs, '/sandbox/data/../other')).toBe(false);
    expect(isInsideWritableDir(dirs, '/home/user/.local/state/mise')).toBe(false);
    expect(isInsideWritableDir([], '/sandbox/data')).toBe(false);
  });
});

describe('mise 缓存目录：官方解析优先级与沙箱感知重定向（纯函数口径）', () => {
  test('MISE_CACHE_DIR → XDG_CACHE_HOME/mise → ~/.cache/mise', () => {
    const homeDir = path.join('/home', 'cache-priority');
    expect(
      resolveMiseCacheDir({
        env: { MISE_CACHE_DIR: '/explicit/cache', XDG_CACHE_HOME: '/xdg/cache' },
        homeDir,
      })
    ).toBe('/explicit/cache');
    expect(resolveMiseCacheDir({ env: { XDG_CACHE_HOME: '/xdg/cache' }, homeDir })).toBe(
      '/xdg/cache/mise'
    );
    expect(resolveMiseCacheDir({ env: {}, homeDir })).toBe(
      path.join(homeDir, '.cache', 'mise')
    );
  });

  test('非沙箱 / 非只读根 ⇒ 零注入，即使当前 cache 在洞外', () => {
    const cacheDir = tempRoot('stratix-mise-cache-plain-');
    const withoutSandbox = resolveMiseSandboxCacheDir({
      env: { MISE_CACHE_DIR: cacheDir },
      fallbackDirs: [tempRoot('stratix-mise-cache-plain-fallback-')],
    });
    const nonRoRoot = resolveMiseSandboxCacheDir({
      env: { MISE_CACHE_DIR: cacheDir },
      sandbox: { roRoot: false, writableDirs: [] },
      fallbackDirs: [tempRoot('stratix-mise-cache-non-ro-fallback-')],
    });

    expect(withoutSandbox).toEqual({ relocated: false, cacheDir, env: {}, reason: '' });
    expect(nonRoRoot).toEqual({ relocated: false, cacheDir, env: {}, reason: '' });
  });

  test('显式 cache 已在 rw 洞内 ⇒ 保留；洞外才重定向到任务隔离 cache', () => {
    const writable = tempRoot('stratix-mise-cache-hole-');
    const inside = path.join(writable, 'explicit-cache');
    const preserved = resolveMiseSandboxCacheDir({
      env: { MISE_CACHE_DIR: inside },
      sandbox: { roRoot: true, writableDirs: [writable] },
      fallbackDirs: [path.join(writable, 'mise-cache')],
    });
    expect(preserved.relocated).toBe(false);
    expect(preserved.cacheDir).toBe(inside);
    expect(preserved.env).toEqual({});

    const fallback = path.join(writable, 'mise-cache');
    const relocated = resolveMiseSandboxCacheDir({
      env: { XDG_CACHE_HOME: path.join(tempRoot('stratix-mise-cache-outside-'), '.cache') },
      sandbox: { roRoot: true, writableDirs: [writable] },
      fallbackDirs: [fallback],
    });
    expect(relocated.relocated).toBe(true);
    expect(relocated.env[MISE_CACHE_DIR_ENV_VAR]).toBe(fallback);
    expect(relocated.cacheDir).toBe(fallback);
    expect(fs.existsSync(fallback)).toBe(true);
  });

  test('洞外备选不采信；`..` 逃逸与跨根路径不算洞内', () => {
    const writable = tempRoot('stratix-mise-cache-candidate-hole-');
    const outside = tempRoot('stratix-mise-cache-candidate-outside-');
    const resolution = resolveMiseSandboxCacheDir({
      env: { MISE_CACHE_DIR: outside },
      sandbox: { roRoot: true, writableDirs: [writable] },
      fallbackDirs: [path.join(outside, 'mise-cache')],
    });

    expect(resolution.relocated).toBe(false);
    expect(resolution.env).toEqual({});
    expect(resolution.reason).toContain('Read-only file system');
    expect(isInsideWritableDir([writable], path.join(writable, '..', 'escape'))).toBe(false);
    expect(isInsideWritableDir([writable], outside)).toBe(false);
  });
});

// ============================================================================
// ② 生产接线：runtime → spawn-env → mise-tracked-configs
// ============================================================================

describe('mise 状态目录：沙箱感知重定向（生产接线）', () => {
  test('任务 spawn（只读根沙箱）⇒ env 里 MISE_STATE_DIR 指向 <dataDir>/mise-state', async () => {
    const layout = taskWorkspaceLayout('stratix-mise-wire-');
    const hostState = hostWritableStateDir();
    if (hostState === undefined) return; // 造不出宿主可写落点 ⇒ 无从验证（不是本单代码的锅）。
    useFakeHome(fakeHome());
    const capture = captureFactory();
    const transport = createTransportFor('minimax', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });

    await withEnvAsync({ [MISE_STATE_DIR_ENV_VAR]: hostState }, async () => {
      await collect(
        transport.spawn('ping', {
          cwd: layout.worktree,
          executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
        })
      );
    });

    const spawnOptions = capture.options[0];
    expect(spawnOptions).toBeDefined();
    // 生产接线：MISE_STATE_DIR 落到任务数据目录下的 mise-state。
    expect(spawnOptions?.env?.[MISE_STATE_DIR_ENV_VAR]).toBe(
      path.join(layout.dataDir, 'mise-state')
    );
    expect(spawnOptions?.env?.[MISE_CACHE_DIR_ENV_VAR]).toBe(
      path.join(layout.dataDir, 'mise-cache')
    );
    // 前提：dataDir 确实在沙箱可写洞里（否则重定向也无从可写）。
    expect(spawnOptions?.sandbox?.writableDirs).toContain(layout.dataDir);
    // 没有新开 rw 洞：宿主状态目录不在白名单里（**只挪状态目录，不放宽沙箱**）。
    expect(spawnOptions?.sandbox?.writableDirs).not.toContain(hostState);
  });

  test('非沙箱路径（普通聊天：没有 executionEnvironment）⇒ 零注入', async () => {
    const capture = captureFactory();
    const transport = createTransportFor('minimax', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });

    await collect(transport.spawn('ping', {}));

    const spawnOptions = capture.options[0];
    expect(spawnOptions).toBeDefined();
    // 普通聊天跑在用户自己的 HOME 下 ⇒ 不该被塞 MISE_STATE_DIR。
    expect(spawnOptions?.env?.[MISE_STATE_DIR_ENV_VAR]).toBeUndefined();
    expect(spawnOptions?.env?.[MISE_CACHE_DIR_ENV_VAR]).toBeUndefined();
    expect(spawnOptions?.sandbox).toBeUndefined();
  });

  test('宿主侧三态保留：ok 零注入 / relocated 赢过显式只读值 / blocked 不启动进程', () => {
    const layout = taskWorkspaceLayout('stratix-mise-states-');
    const writableState = tempRoot('stratix-mise-writable-');
    const readOnlyState = unwritableStateDir();

    // ① ok：状态目录可写 ⇒ 零注入、零告警。
    const ok = withEnv({ [MISE_STATE_DIR_ENV_VAR]: writableState }, () =>
      resolveSpawnEnv(undefined, {
        fallbackDirs: resolveMiseFallbackDirs({ dataDir: layout.dataDir }),
        preflight: true,
      })
    );
    expect(ok.blocked).toBeUndefined();
    expect(ok.env[MISE_STATE_DIR_ENV_VAR]).toBeUndefined();
    expect(ok.warnings).toEqual([]);

    // ② relocated：不可写 + 有可写备选 ⇒ 注入备选，且**赢过**调用方显式的只读值。
    const relocated = withEnv({ [MISE_STATE_DIR_ENV_VAR]: readOnlyState }, () =>
      resolveSpawnEnv(
        { [MISE_STATE_DIR_ENV_VAR]: '/用户/显式/配的/只读/目录' },
        {
          fallbackDirs: resolveMiseFallbackDirs({ dataDir: layout.dataDir }),
          preflight: true,
        }
      )
    );
    expect(relocated.blocked).toBeUndefined();
    expect(relocated.env[MISE_STATE_DIR_ENV_VAR]).toBe(path.join(layout.dataDir, 'mise-state'));
    expect(relocated.env[MISE_STATE_DIR_ENV_VAR]).not.toBe('/用户/显式/配的/只读/目录');

    // ③ blocked：不可写 + 无可写备选 ⇒ 快速失败（带可读原因，不启动进程）。
    const blocked = withEnv({ [MISE_STATE_DIR_ENV_VAR]: readOnlyState }, () =>
      resolveSpawnEnv(undefined, { fallbackDirs: [], preflight: true })
    );
    expect(blocked.blocked?.reason).toContain('tracked-configs');
  });
});

// ============================================================================
// ③ 真 bwrap：旧红 → 修后绿（环境探测）
// ============================================================================

describe('mise 状态目录：真 bwrap 回归（旧红 → 修后绿）', () => {
  const bwrapAvailable = detectSandboxAvailability().available;
  const miseAvailable = spawnSync('mise', ['--version'], { encoding: 'utf-8' }).status === 0;

  if (!bwrapAvailable || !miseAvailable) {
    test.skip(
      `本机没有 ${bwrapAvailable ? 'mise' : 'bwrap'} ⇒ 跳过真沙箱回归（环境探测口径）`,
      () => {
        expect(bwrapAvailable && miseAvailable).toBe(false);
      }
    );
    return;
  }

  /**
   * 真沙箱跑一次 `mise config ls`（经**生产**的 bwrap 构造器）。
   *
   * @param writableDirs 生产构造器算出的可写洞清单（= bwrap 的 `--bind` 源）
   * @param env 子进程 env（与 node-process.ts 的 `{...process.env, ...spawnOptions.env}` 同形）
   */
  function runMiseInSandbox(input: {
    readonly writableDirs: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly cwd: string;
    readonly args?: readonly string[];
  }): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
    const invocation = buildPidNamespaceInvocation(
      'mise',
      input.args ?? ['config', 'ls'],
      readHostPidNamespace(),
      { roRoot: true, writableDirs: input.writableDirs }
    );
    const result = spawnSync(invocation.command, [...invocation.args], {
      cwd: input.cwd,
      env: { ...input.env },
      encoding: 'utf-8',
      timeout: 60_000,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  }

  test('旧实现（宿主预检口径）⇒ 沙箱内 mise 报 tracked-configs EROFS；修后 ⇒ exit 0 且无该 WARN', async () => {
    const layout = taskWorkspaceLayout('stratix-mise-real-');
    // 含 .mise.toml 的临时 worktree ⇒ mise 每次加载它都要建 tracked-configs 软链。
    fs.writeFileSync(
      path.join(layout.worktree, '.mise.toml'),
      '[tools]\nnode = "23.11.1"\n',
      'utf-8'
    );
    const hostState = hostWritableStateDir();
    if (hostState === undefined) {
      // 造不出「宿主可写」落点 ⇒ 本用例跳过（不 silent skip：理由写在这里）。
      return;
    }
    const home = fakeHome();
    useFakeHome(home);
    const capture = captureFactory();
    const transport = createTransportFor('minimax', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });

    await withEnvAsync({ [MISE_STATE_DIR_ENV_VAR]: hostState }, async () => {
      // —— 生产装配：真实 runtime 算出 env + 沙箱白名单 ——
      await collect(
        transport.spawn('ping', {
          cwd: layout.worktree,
          executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
        })
      );
    });

    const spawnOptions = capture.options[0];
    expect(spawnOptions).toBeDefined();
    const writableDirs = spawnOptions?.sandbox?.writableDirs ?? [];
    expect(writableDirs.length).toBeGreaterThan(0);
    // 前提：宿主那个状态目录确实**不在**沙箱可写洞里（否则没有 EROFS 可修）。
    expect(writableDirs).not.toContain(hostState);

    // —— 旧实现：只有宿主预检（没有沙箱感知重定向）⇒ 宿主判可写 ⇒ 零注入 ——
    const legacyAssembly = withEnv({ [MISE_STATE_DIR_ENV_VAR]: hostState }, () =>
      resolveSpawnEnv(undefined, {
        fallbackDirs: resolveMiseFallbackDirs({ dataDir: layout.dataDir }),
        preflight: true,
      })
    );
    // 旧实现的前提：宿主预检判 'ok'（零注入）—— 这正是「尺用错了」的那一步。
    expect(legacyAssembly.env[MISE_STATE_DIR_ENV_VAR]).toBeUndefined();

    const legacy = runMiseInSandbox({
      writableDirs,
      env: { ...process.env, HOME: home, [MISE_STATE_DIR_ENV_VAR]: hostState },
      cwd: layout.worktree,
    });

    // —— 旧红：沙箱内状态目录只读 ⇒ tracked-configs 软链建不出来 ⇒ EROFS ——
    expect(legacy.status).toBe(0);
    expect(legacy.stderr).toContain('tracking config');
    expect(legacy.stderr).toContain('Read-only file system');
    // 宿主那个状态目录**没有被写进去**（只读 ⇒ 建不出来）。
    expect(fs.existsSync(path.join(hostState, 'tracked-configs'))).toBe(false);

    // —— 修后：生产 runtime 注入的 env（MISE_STATE_DIR 落在沙箱可写洞内）——
    const fixedEnv = spawnOptions?.env ?? {};

    const fixed = runMiseInSandbox({
      writableDirs,
      env: { ...process.env, HOME: home, ...fixedEnv },
      cwd: layout.worktree,
    });

    // —— 新绿：exit 0、stderr 无该 WARN ——
    // why 这条断言排在「env 值」断言**前面**：变异抽检（撤掉生产接线）时，
    //   **EROFS 断言本身**就该转红 —— 它才是被测机制的判据（不是 env 的字面值）。
    expect(fixed.status).toBe(0);
    expect(fixed.stderr).not.toContain('tracking config');
    expect(fixed.stderr).not.toContain('Read-only file system');
    // —— 生产接线：MISE_STATE_DIR 指向任务数据目录下的 mise-state ——
    expect(fixedEnv[MISE_STATE_DIR_ENV_VAR]).toBe(path.join(layout.dataDir, 'mise-state'));
    const trackedConfigs = path.join(layout.dataDir, 'mise-state', 'tracked-configs');
    expect(fs.existsSync(trackedConfigs)).toBe(true);
    // tracked-configs 里确实跟踪了这个 worktree 的 .mise.toml。
    const links = fs.readdirSync(trackedConfigs);
    expect(
      links.some((entry) => {
        try {
          return (
            fs.readlinkSync(path.join(trackedConfigs, entry)) ===
            path.join(layout.worktree, '.mise.toml')
          );
        } catch {
          return false;
        }
      })
    ).toBe(true);
    // 宿主状态目录仍未被写入（**不开新 rw 洞**，只挪状态目录）。
    expect(fs.existsSync(path.join(hostState, 'tracked-configs'))).toBe(false);
  });

  test('cache 旧红：XDG 空缓存撞 EROFS；修后 node 命令无 WARN，缓存落 <dataDir>/mise-cache', async () => {
    const layout = taskWorkspaceLayout('stratix-mise-cache-real-');
    fs.writeFileSync(
      path.join(layout.worktree, '.mise.toml'),
      '[tools]\nnode = "26.14.0"\n',
      'utf-8'
    );
    const hostHome = hostScratchRoot('mise-cache-home-');
    fs.mkdirSync(path.join(hostHome, '.config'), { recursive: true });
    const hostState = path.join(hostHome, '.local', 'state', 'mise');
    const hostCache = path.join(hostHome, '.cache', 'mise');
    fs.mkdirSync(hostState, { recursive: true });
    fs.mkdirSync(hostCache, { recursive: true });
    expect(fs.readdirSync(hostCache)).toEqual([]);
    useFakeHome(hostHome);
    const capture = captureFactory();
    const transport = createTransportFor('minimax', {}, {
      factory: capture.factory,
      nativePreflightProbe: okNativePreflightProbe,
    });
    const taskEnv = {
      MISE_STATE_DIR: hostState,
      XDG_CACHE_HOME: path.dirname(hostCache),
    };

    await withEnvAsync({ MISE_CACHE_DIR: undefined }, async () => {
      await collect(
        transport.spawn('ping', {
          cwd: layout.worktree,
          env: taskEnv,
          executionEnvironment: { dataDir: layout.dataDir, logDir: layout.logDir },
        })
      );
    });

    const spawnOptions = capture.options[0];
    expect(spawnOptions).toBeDefined();
    const writableDirs = spawnOptions?.sandbox?.writableDirs ?? [];
    expect(writableDirs).not.toContain(hostCache);
    const legacyAssembly = withEnv({ MISE_CACHE_DIR: undefined }, () =>
      resolveSpawnEnv(taskEnv, {
        fallbackDirs: resolveMiseFallbackDirs({ dataDir: layout.dataDir }),
        preflight: true,
      })
    );
    const execArgs = ['exec', 'node@26.14.0', '--', 'node', '--version'] as const;
    const legacy = runMiseInSandbox({
      writableDirs,
      env: {
        ...process.env,
        HOME: hostHome,
        MISE_CACHE_DIR: undefined,
        ...legacyAssembly.env,
        MISE_STATE_DIR: path.join(layout.dataDir, 'mise-state'),
      },
      cwd: layout.worktree,
      args: execArgs,
    });

    expect(legacy.status).toBe(0);
    expect(legacy.stderr).toContain('failed to write cache file');
    expect(legacy.stderr).toContain('Read-only file system');
    expect(legacy.stderr).not.toContain('tracking config');
    expect(fs.readdirSync(hostCache)).toEqual([]);

    const fixedEnv = spawnOptions?.env ?? {};
    const fixed = runMiseInSandbox({
      writableDirs,
      env: { ...process.env, HOME: hostHome, MISE_CACHE_DIR: undefined, ...fixedEnv },
      cwd: layout.worktree,
      args: execArgs,
    });

    expect(fixed.status).toBe(0);
    expect(fixed.stdout).toContain('v26.14.0');
    expect(fixed.stderr).not.toContain('failed to write cache file');
    expect(fixed.stderr).not.toContain('Read-only file system');
    expect(fixed.stderr).not.toContain('tracking config');
    const taskCache = path.join(layout.dataDir, 'mise-cache');
    expect(fixedEnv.MISE_CACHE_DIR).toBe(taskCache);
    expect(hasBinPathsCacheFile(taskCache)).toBe(true);
    expect(fs.readdirSync(hostCache)).toEqual([]);
    expect(fs.existsSync(path.join(layout.dataDir, 'mise-state', 'tracked-configs'))).toBe(true);
  });

  test('沙箱可写洞判定用生产构造器算的那份（白名单本身不变 ⇒ 不放宽沙箱）', () => {
    const layout = taskWorkspaceLayout('stratix-mise-wl-');
    const writable = buildSandboxWhitelist({
      workspacePath: layout.worktree,
      executionDirs: [layout.dataDir, layout.logDir],
      env: {},
    });

    // 任务数据目录在洞里 ⇒ <dataDir>/mise-state 也在洞里（父目录被 bind ⇒ 子目录可写）。
    expect(isInsideWritableDir(writable, path.join(layout.dataDir, 'mise-state'))).toBe(true);
    // 生产口径下状态目录落在 ~/.local/state ⇒ 它**从来不在**白名单里（= EROFS 的落点）。
    const productionStateDir = resolveMiseStateDir({
      env: { XDG_STATE_HOME: path.join(REAL_HOME, '.local', 'state') },
    });
    expect(productionStateDir).toBe(path.join(REAL_HOME, '.local', 'state', 'mise'));
    expect(isInsideWritableDir(writable, productionStateDir)).toBe(false);
    // 整根 / HOME 都没有被开洞（不放宽沙箱安全语义）。
    expect(writable).not.toContain('/');
    expect(writable).not.toContain(REAL_HOME);
  });
});
