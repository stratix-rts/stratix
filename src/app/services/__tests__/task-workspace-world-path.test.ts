/**
 * worker 会话 env 的 world 路径自持（lifecycle 侧 · @since task_1798158934073_6）。
 *
 * 钉的是**事实采集点**：prepare 用与门禁同一把尺（world-path.ts 的解析链，判据 = src/hud）
 * 解析 world 仓，命中才把绝对路径写进 `lease.executionEnvironment.worldPath`；
 * 解析不中 ⇒ 键缺席（形状与今天逐字一致）。restore 只透传租约引用里的既有事实，
 * 不做任何解析 ⇒ 旧引用（无 worldPath）恢复后照样零注入。
 *
 * 真实 git 仓 + 真实 worktree（makeRepo 手法照 task-workspace-lifecycle.test.ts）；
 * env 经 options.env 注入（生产缺省 process.env 的路径不在这里改进程 env）。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { WORLD_MARKER_DIR, WORLD_PATH_ENV_VAR } from '../world-path';
import { createNodeTaskWorkspaceLifecycle } from '../task-workspace-lifecycle-node';

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

/** 最小可派工检出仓（一个提交即可；prepare 要从 HEAD 建 worktree）。 */
async function makeRepo(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  git(dir, 'init');
  git(dir, 'config', 'user.email', 'world-path-test@example.invalid');
  git(dir, 'config', 'user.name', 'World Path Test');
  await writeFile(path.join(dir, 'tracked.txt'), 'base\n', 'utf8');
  git(dir, 'add', 'tracked.txt');
  git(dir, 'commit', '-m', 'base');
  return dir;
}

/** 造一个「是 world 仓」的候选（判定标记 = src/hud 这一层在）。 */
async function makeWorldRepo(candidate: string): Promise<string> {
  await mkdir(path.join(candidate, WORLD_MARKER_DIR), { recursive: true });
  return candidate;
}

function makeLifecycle(dataDir: string, env?: Record<string, string | undefined>) {
  return createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: async () => null,
    ...(env !== undefined ? { env } : {}),
  });
}

function expectedEnv(dataDir: string, taskId: string): {
  readonly dataDir: string;
  readonly logDir: string;
} {
  const executionRoot = path.join(dataDir, 'task-workspaces', taskId, 'execution');
  return { dataDir: path.join(executionRoot, 'data'), logDir: path.join(executionRoot, 'logs') };
}

let seq = 0;

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('task-workspace lifecycle：world 路径进租约执行环境', () => {
  test('① 生产布局：<检出根父目录>/stratix-world 命中 ⇒ 租约带绝对路径', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_prepare_${++seq}`;

    const lease = await makeLifecycle(dataDir, {}).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.executionEnvironment.worldPath).toBe(path.resolve(world));
    // 既有两键照旧（数据目录 / 日志目录盖章不变 —— 加法，不是替换）。
    expect(lease.executionEnvironment).toEqual({
      ...expectedEnv(dataDir, taskId),
      worldPath: path.resolve(world),
    });
  });

  test('② env 命中优先于目录探测（同一解析源：先 env 后回退链）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const fromEnv = await makeWorldRepo(path.join(root, 'env-world'));
    await makeWorldRepo(path.join(root, 'stratix-world')); // 回退链也会命中 ⇒ 证明 env 优先
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_env_${++seq}`;

    const lease = await makeLifecycle(dataDir, { [WORLD_PATH_ENV_VAR]: fromEnv }).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.executionEnvironment.worldPath).toBe(path.resolve(fromEnv));
  });

  test('③ 解析不中 ⇒ worldPath 键缺席（executionEnvironment 形状与今天逐字一致）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_absent_${++seq}`;

    const lease = await makeLifecycle(dataDir, {}).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect('worldPath' in lease.executionEnvironment).toBe(false);
    expect(lease.executionEnvironment).toEqual(expectedEnv(dataDir, taskId));
  });
});

describe('task-workspace lifecycle：restore 只透传租约引用里的既有事实', () => {
  test('④ 旧引用（无 worldPath）恢复 ⇒ 不注入（诚实零回退）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    await makeWorldRepo(path.join(root, 'stratix-world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_restore_${++seq}`;
    const lifecycle = makeLifecycle(dataDir, {});

    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });
    // 旧形状引用：restore 时不带 worldPath（今天落盘的续段记录长这样）。
    const restored = await lifecycle.restore?.({
      taskId,
      directory: lease.cwd,
      branch: lease.branch,
      baseCommit: lease.baseCommit,
      executionEnvironment: {
        dataDir: lease.executionEnvironment.dataDir,
        logDir: lease.executionEnvironment.logDir,
      },
    });

    expect(restored).not.toBeNull();
    expect('worldPath' in (restored as NonNullable<typeof restored>).executionEnvironment).toBe(false);
  });

  test('⑤ 新引用带 worldPath ⇒ 原样带出（透传不剥离；恢复侧不做解析）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_restore2_${++seq}`;
    const lifecycle = makeLifecycle(dataDir, {});

    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });
    const restored = await lifecycle.restore?.({
      taskId,
      directory: lease.cwd,
      branch: lease.branch,
      baseCommit: lease.baseCommit,
      executionEnvironment: lease.executionEnvironment,
    });

    expect(restored?.executionEnvironment.worldPath).toBe(path.resolve(world));
  });
});
