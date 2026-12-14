/**
 * 单测：mise tracked-configs **开工预检 + 免跟踪注入**
 * （app/services/cli-transport/mise-tracked-configs.ts，@since task_1797267467672_83）。
 *
 * 覆盖三块（与派单第四步一一对应）：
 *   ① env 注入后 spawn 组装结果含**免跟踪键**（断言键名与值）；
 *   ② 不可写目录 → 预检快速失败且**原因可读**；
 *   ③ 可写目录 → 放行、组装不变。
 *
 * 边界：本文件只写临时目录；不碰主检出、不碰任何真实 mise 状态目录。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { assembleSpawnEnv, resolveSpawnEnv } from '../spawn-env';
import {
  preflightMiseTrackedConfigs,
  resolveMiseFallbackDirs,
  MISE_STATE_DIR_ENV_VAR,
} from '../mise-tracked-configs';
import { preflightMiseTrackedConfigs as preflightFromIndex } from '../index';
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
 * 造一个「假的 HOME」，其 mise 状态目录按 writable 决定可写与否。
 *
 * why 分两种造法：非 root 用 chmod 0o555（目录无写位 ⇒ access(W_OK) 报 EACCES）；
 *   root 会绕过 DAC 位 ⇒ 改用「状态目录是个普通文件」（mise 建不了 tracked-configs ⇒ 同样不可写）。
 */
function fakeHome(writable: boolean): { readonly home: string; readonly stateDir: string } {
  const home = tempRoot('stratix-mise-home-');
  const stateDir = path.join(home, '.local', 'state', 'mise');
  fs.mkdirSync(stateDir, { recursive: true });
  if (!writable) {
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      // root：把状态目录换成普通文件（任何用户都建不了 tracked-configs）。
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.writeFileSync(stateDir, 'not a directory\n', 'utf-8');
    } else {
      fs.chmodSync(stateDir, 0o555);
    }
  }
  return { home, stateDir };
}

/** 把 mise 相关的宿主环境变量清干净（测试不依赖宿主有没有配 MISE_STATE_DIR）。 */
function withCleanMiseEnv<T>(run: () => T): T {
  const saved = {
    state: process.env[MISE_STATE_DIR_ENV_VAR],
    xdg: process.env.XDG_STATE_HOME,
    tmp: process.env.TMPDIR,
  };
  delete process.env[MISE_STATE_DIR_ENV_VAR];
  delete process.env.XDG_STATE_HOME;
  try {
    return run();
  } finally {
    if (saved.state !== undefined) process.env[MISE_STATE_DIR_ENV_VAR] = saved.state;
    if (saved.xdg !== undefined) process.env.XDG_STATE_HOME = saved.xdg;
    if (saved.tmp !== undefined) process.env.TMPDIR = saved.tmp;
  }
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    // 目录可能被 chmod 成 0o555 ⇒ 先恢复写位再删。
    try {
      fs.chmodSync(dir, 0o755);
    } catch {
      /* 目录已不存在 ⇒ 不用管 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// ① env 注入后 spawn 组装结果含免跟踪键（断言键名与值）
// ============================================================================

describe('mise tracked-configs：免跟踪注入（键名 + 值）', () => {
  test('① 目标目录不可写 ⇒ 组装结果含 MISE_STATE_DIR=备选目录', () => {
    const { home } = fakeHome(false);
    const fallback = path.join(tempRoot('stratix-mise-fallback-'), 'state');

    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, { homeDir: home, fallbackDirs: [fallback], preflight: true })
    );

    // 键名与值都断言（不是「有个 env 就行」）。
    expect(Object.keys(assembly.env)).toContain(MISE_STATE_DIR_ENV_VAR);
    expect(assembly.env[MISE_STATE_DIR_ENV_VAR]).toBe(fallback);
    // 预检放行（不是 blocked）⇒ 调用方照常 spawn。
    expect(assembly.blocked).toBeUndefined();
    // 告警里要点名「tracked-configs」（运维看得到）。
    expect(assembly.warnings.join('\n')).toContain('tracked-configs');
  });

  test('免跟踪键是**第 0 级**（正确性闸）⇒ 赢过调用方逐次显式 env', () => {
    const { env } = assembleSpawnEnv({
      extra: { [MISE_STATE_DIR_ENV_VAR]: '/用户/自己/配的/只读/目录' },
      hostEnv: { [MISE_STATE_DIR_ENV_VAR]: '/主进程/配的' },
      miseRemediation: { [MISE_STATE_DIR_ENV_VAR]: '/预检/给的/可写/目录' },
    });
    expect(env[MISE_STATE_DIR_ENV_VAR]).toBe('/预检/给的/可写/目录');
  });

  test('注入项只有键没有值 ⇒ 忽略（不注入空串）', () => {
    const { env } = assembleSpawnEnv({ miseRemediation: { [MISE_STATE_DIR_ENV_VAR]: '' } });
    expect(env[MISE_STATE_DIR_ENV_VAR]).toBeUndefined();
  });

  test('注入的键就是 mise 官方那个（MISE_STATE_DIR；tracked-configs 在它下面）', () => {
    expect(MISE_STATE_DIR_ENV_VAR).toBe('MISE_STATE_DIR');
  });
});

// ============================================================================
// ② 不可写目录 → 预检快速失败且原因可读
// ============================================================================

describe('mise tracked-configs：不可写 ⇒ 快速失败且原因可读', () => {
  test('② 预检：不可写且无可写备选 ⇒ blocked，原因直指「tracked-configs 目录不可写」', () => {
    const { home, stateDir } = fakeHome(false);

    const preflight = withCleanMiseEnv(() =>
      preflightMiseTrackedConfigs({ env: {}, homeDir: home, fallbackDirs: [] })
    );

    expect(preflight.kind).toBe('blocked');
    // 原因可读：点名 tracked-configs + 不可写 + 具体路径 + EROFS 口径。
    expect(preflight.reason).toContain('tracked-configs');
    expect(preflight.reason).toContain('不可写');
    expect(preflight.reason).toContain(path.join(stateDir, 'tracked-configs'));
    expect(preflight.reason).toContain('Read-only file system');
  });

  test('② runtime：预检不过 ⇒ 不拉起子进程，带可读原因快速失败', async () => {
    const { home } = fakeHome(false);
    const unwritable = fakeHome(false).stateDir;
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const previousTmp = process.env.TMPDIR;
    const previousState = process.env[MISE_STATE_DIR_ENV_VAR];
    process.env.TMPDIR = unwritable;
    process.env[MISE_STATE_DIR_ENV_VAR] = path.join(home, '.local', 'state', 'mise');
    try {
      const events = await collect(
        transport.spawn('开工', {
          executionEnvironment: { dataDir: unwritable, logDir: unwritable },
        })
      );

      const failure = events.find((event) => event.type === 'error');
      expect(failure).toBeDefined();
      if (failure?.type !== 'error') throw new Error('没有 error 事件');
      expect(failure.code).toBe('spawn_failed');
      expect(failure.message).toContain('tracked-configs');
      expect(failure.message).toContain('不可写');
      // 快速失败 = **没有**拉起子进程。
      expect(fake.calls).toHaveLength(0);
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmp;
      if (previousState === undefined) delete process.env[MISE_STATE_DIR_ENV_VAR];
      else process.env[MISE_STATE_DIR_ENV_VAR] = previousState;
    }
  });

  test('blocked 结论能从模块出口拿到（上层只 import 出口）', () => {
    expect(typeof preflightFromIndex).toBe('function');
  });
});

// ============================================================================
// ③ 可写目录 → 放行、组装不变
// ============================================================================

describe('mise tracked-configs：可写 ⇒ 放行、组装不变', () => {
  test('③ 预检：可写 ⇒ ok，且零副作用（不建目录）', () => {
    const { home, stateDir } = fakeHome(true);

    const preflight = withCleanMiseEnv(() =>
      preflightMiseTrackedConfigs({ env: {}, homeDir: home })
    );

    expect(preflight.kind).toBe('ok');
    expect(preflight.env).toEqual({});
    // 零开销通过：预检**不建** tracked-configs 目录（那是 mise 自己的事）。
    expect(fs.existsSync(path.join(stateDir, 'tracked-configs'))).toBe(false);
  });

  test('③ 组装不变：状态目录可写 ⇒ 不注入任何免跟踪键', () => {
    const { home } = fakeHome(true);

    const assembly = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, { homeDir: home, fallbackDirs: [], preflight: true })
    );

    expect(assembly.env[MISE_STATE_DIR_ENV_VAR]).toBeUndefined();
    expect(assembly.blocked).toBeUndefined();
    expect(assembly.warnings).toEqual([]);
  });

  test('③ 缺省行为不变：状态目录可写时组装结果与既有口径逐字一致', () => {
    const { home } = fakeHome(true);

    const withHome = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, { homeDir: home, fallbackDirs: [], preflight: true })
    );
    const withoutHome = withCleanMiseEnv(() =>
      resolveSpawnEnv(undefined, { fallbackDirs: [], preflight: true })
    );

    expect(withHome.env).toEqual(withoutHome.env);
  });
});

// ============================================================================
// 备选候选与本进程 env 同源（tmp 兜底不与 os.tmpdir() 分叉）
// ============================================================================

describe('mise tracked-configs：备选候选与本进程 env 同源', () => {
  test('tmp 兜底候选跟随 process.env.TMPDIR（不另开一份 env 真相）', () => {
    // why 需要这条守护：备选候选若走 os.tmpdir()（读**原生** env），它与本模块
    //   看到的 process.env 未必是同一份 ⇒ 预检探到的目录与实际注入的目录可能不同源
    //   ⇒ 「以为不可写」/「以为可写」都会发生。口径：TMPDIR 优先，缺省才回落 os.tmpdir()。
    const saved = process.env.TMPDIR;
    const tmp = path.join(tempRoot('stratix-mise-tmpdir-'), 'tmp');
    process.env.TMPDIR = tmp;
    try {
      const dirs = resolveMiseFallbackDirs();
      expect(dirs[dirs.length - 1]).toBe(path.join(tmp, 'stratix-mise-state'));
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });
});

// ============================================================================
// 真机行为：注入 MISE_STATE_DIR 后 mise 不再报 tracked-configs EROFS
// ============================================================================

describe('mise tracked-configs：真机行为（环境探测）', () => {
  const miseAvailable = spawnSync('mise', ['--version'], { encoding: 'utf-8' }).status === 0;
  const realTest = miseAvailable ? test : test.skip;

  realTest(
    `注入 MISE_STATE_DIR ⇒ mise 不再报「tracking config: … Read-only file system」${
      miseAvailable ? '' : '｜跳过原因：本机没有 mise'
    }`,
    () => {
      const project = tempRoot('stratix-mise-proj-');
      fs.writeFileSync(path.join(project, '.mise.toml'), '[tools]\nnode = "23.11.1"\n', 'utf-8');
      const state = path.join(project, 'state');

      const result = spawnSync('mise', ['config', 'ls'], {
        cwd: project,
        encoding: 'utf-8',
        env: { ...process.env, [MISE_STATE_DIR_ENV_VAR]: state },
      });

      expect(result.stderr).not.toContain('tracking config');
      // 注入项确实落到新状态目录里（mise 照常跟踪，只是不再撞只读根）。
      expect(fs.existsSync(path.join(state, 'tracked-configs'))).toBe(true);
    }
  );
});
