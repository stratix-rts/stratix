/**
 * worker 会话 env 的 world 路径自持（lifecycle 侧 · @since task_1798158934073_6；订阅形态 @since task_1798448643902_1）。
 *
 * 钉的是**事实采集点**：prepare 用与门禁同一把尺（world-path.ts：读 world 发布的 manifest，判据 = src/hud）
 * 解析 world 仓，命中才把绝对路径写进 `lease.executionEnvironment.worldPath`；
 * 没有 manifest ⇒ 键缺席（形状与今天逐字一致）。restore 只透传租约引用里的既有事实，
 * 不做任何解析 ⇒ 旧引用（无 worldPath）恢复后照样零注入。
 *
 * 值来源只有 manifest（契约 docs/design/world-subscription-contract.md §5）：查槽 = 运行时槽
 * `<dataDir>/.stratix/world-manifest.json` → 开发期槽 `<任务工作区|检出根>/.stratix/…`。
 * **不读宿主 env、不探邻居目录** —— lifecycle 连 env 注入口都拆了，本组钉「邻居目录里真有 world 仓也不探」。
 *
 * 真实 git 仓 + 真实 worktree（makeRepo 手法照 task-workspace-lifecycle.test.ts）。
 */

import { execFileSync } from 'child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { WORLD_MARKER_DIR } from '../world-path';
import { WORLD_MANIFEST_RELATIVE } from '../world-manifest';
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

/** 按契约 §3 往某个基目录的约定槽发布一份合法 manifest。 */
async function publishManifest(worldRoot: string, baseDir: string): Promise<void> {
  await mkdir(path.join(baseDir, '.stratix'), { recursive: true });
  await writeFile(
    path.join(baseDir, WORLD_MANIFEST_RELATIVE),
    JSON.stringify({
      schema: 'stratix.world-manifest/v1',
      publishedAt: '2026-12-28T09:00:00.000Z',
      build: { commit: 'c0ffee', fingerprint: 'a'.repeat(64), builtAt: '2026-12-28T08:59:30.000Z' },
      health: 'ok',
      world: { root: worldRoot },
      artifacts: [{ kind: 'source-tree', path: worldRoot, status: 'ok' }],
    }),
    'utf8',
  );
}

function makeLifecycle(dataDir: string) {
  return createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: async () => null });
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

describe('task-workspace lifecycle：world 路径进租约执行环境（订阅 manifest）', () => {
  test('① 运行时槽 <dataDir>/.stratix/world-manifest.json 命中 ⇒ 租约带绝对路径', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_prepare_${++seq}`;
    await publishManifest(world, dataDir);

    const lease = await makeLifecycle(dataDir).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.executionEnvironment.worldPath).toBe(path.resolve(world));
    // 既有两键照旧（数据目录 / 日志目录盖章不变 —— 加法，不是替换）。
    expect(lease.executionEnvironment).toEqual({
      ...expectedEnv(dataDir, taskId),
      worldPath: path.resolve(world),
    });
  });

  test('② 开发期槽 <检出根>/.stratix/world-manifest.json 命中（任务工作区是检出根的兄弟，两组基目录都探）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_dev_slot_${++seq}`;
    await publishManifest(world, repo); // 检出根那侧，不是任务工作区

    const lease = await makeLifecycle(dataDir).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.executionEnvironment.worldPath).toBe(path.resolve(world));
  });

  test('③ 运行时槽先于开发期槽（第一份合法的胜出）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const dev = await makeWorldRepo(path.join(root, 'dev-world'));
    const runtime = await makeWorldRepo(path.join(root, 'runtime-world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_slot_order_${++seq}`;
    await publishManifest(dev, repo);
    await publishManifest(runtime, dataDir);

    const lease = await makeLifecycle(dataDir).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect(lease.executionEnvironment.worldPath).toBe(path.resolve(runtime));
  });

  test('④ 无 manifest ⇒ worldPath 键缺席；邻居目录里真有 world 仓也不探（reach-in 已拆）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    // 旧回退链（<仓父目录>/stratix-world → <仓>/stratix-world）会命中这两处 —— 现在必须不命中。
    await makeWorldRepo(path.join(root, 'stratix-world'));
    await makeWorldRepo(path.join(repo, 'stratix-world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_absent_${++seq}`;

    const lease = await makeLifecycle(dataDir).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect('worldPath' in lease.executionEnvironment).toBe(false);
    expect(lease.executionEnvironment).toEqual(expectedEnv(dataDir, taskId));
  });

  test('⑤ manifest 指向空壳目录（src/hud 不在）⇒ 不算命中 ⇒ 键缺席（不拿空壳顶替）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const emptyShell = path.join(root, 'stratix-world');
    await mkdir(emptyShell, { recursive: true });
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_empty_shell_${++seq}`;
    await publishManifest(emptyShell, dataDir);

    const lease = await makeLifecycle(dataDir).prepare({
      taskId, sourceCwd: repo, workspace: { branch: `stratix/${taskId}`, retain: true },
    });

    expect('worldPath' in lease.executionEnvironment).toBe(false);
  });
});

describe('task-workspace lifecycle：restore 只透传租约引用里的既有事实', () => {
  test('⑥ 旧引用（无 worldPath）恢复 ⇒ 不注入（诚实零回退）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_restore_${++seq}`;
    await publishManifest(world, dataDir); // 即便此刻有 manifest，restore 也不解析
    const lifecycle = makeLifecycle(dataDir);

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

  test('⑦ 新引用带 worldPath ⇒ 原样带出（透传不剥离；恢复侧不做解析）', async () => {
    const root = await tempDir('stratix-world-lifecycle-');
    const repo = await makeRepo(path.join(root, 'checkout'));
    const world = await makeWorldRepo(path.join(root, 'world'));
    const dataDir = await tempDir('stratix-world-lifecycle-data-');
    const taskId = `task_world_restore2_${++seq}`;
    await publishManifest(world, dataDir);
    const lifecycle = makeLifecycle(dataDir);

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
