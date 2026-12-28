/**
 * 门禁 env 自持：world 路径注入（**订阅形态**，@since task_1798448643902_1；契约 docs/design/world-subscription-contract.md §5/§6）。
 *
 * 背景：worker 的工作区（task-workspaces/<id>/worktree）里没有 World 面 ⇒ 门禁的 typecheck 前置必红、
 *   任务被冤死（实测 task_1797781201079_33）⇒ 门禁执行口自持 world 路径注入。
 *   过去的值来源是 `env STRATIX_WORLD_PATH → <仓>/stratix-world → <仓父目录>/stratix-world`（服务自己去
 *   找 world 仓，依赖方向反了；shell 没设 env 守卫就红）⇒ 现在**只读 world 发布的 manifest**。
 *
 * 本组钉的形状：
 *   - **两态**：无 manifest ⇒ 不注入（门禁 env 与今天逐字一致、照旧红，不掩盖真红）；
 *     有合法 manifest ⇒ 注入生效（门禁命令真的拿到契约传递键 STRATIX_WORLD_PATH）。
 *   - 值来源只有 manifest：**宿主 env 里有 STRATIX_WORLD_PATH 也不读**（服务侧不再 reach-in）。
 *   - 槽序：运行时槽 `<dataDir>/.stratix/world-manifest.json` → 开发期槽 `<检出根|任务工作区>/.stratix/…`；
 *     显式配置（<dataDir>/gate-world.json）优先、可覆盖，也可**关闭**（关掉就照旧红）。
 *   - 判据与 sync-dev-fallback.mjs 同一把尺：manifest 指的根得是 world 仓（有 src/hud 标记层）才算命中 ——
 *     本仓的 `stratix-world` 是**未初始化的 gitlink**（检出后是个空目录），manifest 指到那个空壳上不算命中。
 *   - `health: failed` 的 manifest = 「world 在但坏了」⇒ 按跳过处理（不注入）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterTask } from '@stratix-rts/task-engine';

import { createStore } from '../../core/store';
import {
  createGateCommandRunner,
  resolveGateWorldPath,
  runDeliveryGatePipeline,
  WORLD_PATH_ENV_VAR,
  type GateGitRunner,
} from '../services/delivery-gate-service';
import { detectSandboxAvailability } from '../services/cli-transport/sandbox-availability';
import type { TaskWorkspaceRegistryEntry } from '../services/task-workspace-lifecycle-node';

let dataDir = '';
/** 布局根：<root>/repo（检出根）、<root>/repo/ws/<taskId>（任务工作区）。 */
let root = '';
const extraDirs: string[] = [];

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gate-world-data-'));
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gate-world-'));
  extraDirs.push(root);
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await Promise.all(extraDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  extraDirs.length = 0;
});

/** 假 typecheck：拿不到 STRATIX_WORLD_PATH 就退 1（照实模拟 sync-dev-fallback 找不到 world 仓）。 */
const WORLD_REQUIRED_COMMAND = [
  'if [ -z "${STRATIX_WORLD_PATH:-}" ]; then',
  '  echo "找不到 stratix-world 仓" >&2;',
  '  exit 1;',
  'fi',
  'echo "WORLD=[${STRATIX_WORLD_PATH}]"',
].join('\n');

const git: GateGitRunner = async (_cwd, args) => (args.includes('diff') ? 'src/a.ts\n' : '');

function pullTask(taskId: string): CharacterTask {
  return {
    id: taskId,
    characterId: 'pool:unclaimed',
    prompt: '门禁 env 自持',
    status: 'completed',
    createdAt: 1000,
    startedAt: 2000,
    endedAt: 3000,
    output: '完成',
    source: 'pull',
    labels: { kind: 'code-light' },
    workspace: { retain: true },
    claim: { workerId: 'worker-a', epoch: 1, claimedAt: 1500, leaseUntil: 999_999 },
    pipeline: { stage: 'delivered', attempts: 1 },
    spec: { text: '门禁 env 自持', version: 1 },
  };
}

/** 铺一套布局并登记（检出根 sourceRoot + 任务工作区 directory）。 */
async function layout(taskId: string): Promise<{ sourceRoot: string; workspace: string }> {
  const sourceRoot = path.join(root, 'repo');
  const workspace = path.join(sourceRoot, 'ws', taskId);
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot,
    directory: workspace,
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base1234abcdef',
    retainRequested: true,
    state: 'retained',
    createdAt: '2026-12-10T00:00:00.000Z',
  };
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({ version: 1, tasks: [entry] }),
    'utf8'
  );
  return { sourceRoot, workspace };
}

/** 造一个 world 仓（有 src/hud 标记层 ⇒ 算命中）。 */
async function makeWorldRepo(dir: string): Promise<string> {
  await fs.mkdir(path.join(dir, 'src', 'hud'), { recursive: true });
  return dir;
}

/** 仓里那个未初始化的 gitlink：目录在、里面是空的（**不算**命中）。 */
async function makeEmptyGitlink(dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** 按契约 §3 往某个基目录发布一份合法 manifest（缺省运行时槽 `<dataDir>/.stratix/`）。 */
async function publishManifest(
  worldRoot: string,
  options?: { readonly baseDir?: string; readonly health?: 'ok' | 'degraded' | 'failed' }
): Promise<string> {
  const dir = path.join(options?.baseDir ?? dataDir, '.stratix');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'world-manifest.json');
  await fs.writeFile(
    file,
    JSON.stringify({
      schema: 'stratix.world-manifest/v1',
      publishedAt: '2026-12-28T09:00:00.000Z',
      build: { commit: 'c0ffee', fingerprint: 'a'.repeat(64), builtAt: '2026-12-28T08:59:30.000Z' },
      health: options?.health ?? 'ok',
      world: { root: worldRoot },
      artifacts: [{ kind: 'source-tree', path: worldRoot, status: 'ok' }],
    }),
    'utf8'
  );
  return file;
}

interface GateEvidence {
  readonly worldPath: string | null;
  readonly gates: readonly { readonly exit: number | null; readonly logTail: string }[];
}

/** 跑一次门禁管线（单条 typecheck 门禁；沙箱关掉 —— 本组断言的是 env 注入，不是 bwrap 形状）。 */
async function runGate(
  taskId: string,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly worldConfig?: unknown;
  },
): Promise<{ readonly outcome: string; readonly evidence: GateEvidence }> {
  await fs.writeFile(
    path.join(dataDir, 'pipeline-config.json'),
    JSON.stringify({
      gates: {
        'code-light': [{ name: 'typecheck', command: WORLD_REQUIRED_COMMAND, required: true }],
      },
    }),
    'utf8'
  );
  if (options?.worldConfig !== undefined) {
    await fs.writeFile(
      path.join(dataDir, 'gate-world.json'),
      JSON.stringify(options.worldConfig),
      'utf8'
    );
  }
  const store = createStore();
  store.patch({ tasks: [pullTask(taskId)] });
  const outcome = await runDeliveryGatePipeline({
    task: pullTask(taskId),
    manager: { store, assignTask: () => null },
    persistTask: (): void => undefined,
    now: (): number => 5_000,
    dataDir,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      // 沙箱关掉：本组要断言的是 env 里有没有那个键，不是 bwrap 的 argv 形状。
      STRATIX_SANDBOX_RO: '0',
      ...(options?.env ?? {}),
    },
    runGit: git,
    workspaceWaitMs: 40,
    workspacePollMs: 10,
  });
  const evidence = JSON.parse(
    await fs.readFile(path.join(dataDir, 'task-artifacts', taskId, 'gates', 'gates.json'), 'utf8')
  ) as GateEvidence;
  return { outcome: outcome.action, evidence };
}

describe('两态：无 manifest ⇒ 不注入（照旧红）', () => {
  it('两个槽都没有 manifest ⇒ 不注入，门禁照旧红（「world 不可达」档）', async () => {
    const taskId = 'task_world_empty';
    await layout(taskId);
    const { outcome, evidence } = await runGate(taskId);
    // 不注入 ⇒ 门禁 env 与今天逐字一致 ⇒ 假 typecheck 拿不到 world 路径 ⇒ 照旧红（返修轮）。
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
    expect(evidence.gates[0].logTail).toContain('找不到 stratix-world 仓');
    expect(evidence.gates[0].logTail).not.toContain('WORLD=[');
  });

  it('manifest 指到仓里那个未初始化的 gitlink（空目录）⇒ 标记层不在，不算命中 ⇒ 照旧红', async () => {
    const taskId = 'task_world_gitlink';
    const { sourceRoot } = await layout(taskId);
    // 本仓的 stratix-world 是 mode 160000 的 gitlink、仓内没有 .gitmodules 映射 ⇒ 检出后是空目录。
    const gitlink = await makeEmptyGitlink(path.join(sourceRoot, 'stratix-world'));
    await publishManifest(gitlink);
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });

  it('manifest 的 health=failed（world 在但坏了）⇒ 按跳过处理，不注入、照旧红', async () => {
    const taskId = 'task_world_failed';
    await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world, { health: 'failed' });
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });

  it('坏 manifest（schema 不对）= 无可消费 manifest ⇒ 不注入、照旧红', async () => {
    const taskId = 'task_world_bad_schema';
    await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await fs.mkdir(path.join(dataDir, '.stratix'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, '.stratix', 'world-manifest.json'),
      JSON.stringify({ schema: 'stratix.world-manifest/v0', world: { root: world } }),
      'utf8'
    );
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });
});

describe('两态：有合法 manifest ⇒ 注入生效', () => {
  it('宿主 env 里有 STRATIX_WORLD_PATH 也不读：与 manifest 冲突时以 manifest 为准（旧链里 env 排第一，现在连读都不读）', async () => {
    const taskId = 'task_world_env_ignored';
    await layout(taskId);
    const fromEnv = await makeWorldRepo(path.join(root, 'env-world'));
    const fromManifest = await makeWorldRepo(path.join(root, 'manifest-world'));
    await publishManifest(fromManifest);
    // 沙箱关形态会把 options.env 全量透传给命令（旧形态，不是服务 reach-in）⇒ 这里不能拿「命令红不红」当判据；
    // 判据 = 服务解出的值（证据 worldPath）与命令实际拿到的值都来自 manifest，env 那份被盖掉。
    const { outcome, evidence } = await runGate(taskId, { env: { [WORLD_PATH_ENV_VAR]: fromEnv } });
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(fromManifest);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${fromManifest}]`);
    expect(evidence.gates[0].logTail).not.toContain(`WORLD=[${fromEnv}]`);
  });
  it('运行时槽 <dataDir>/.stratix/world-manifest.json ⇒ 注入生效，门禁命令拿到 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_runtime_slot';
    await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world);
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(world);
    expect(evidence.gates[0].exit).toBe(0);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${world}]`);
  });

  it('开发期槽 <检出根>/.stratix/world-manifest.json（运行时槽空时）⇒ 注入生效', async () => {
    const taskId = 'task_world_dev_slot';
    const { sourceRoot } = await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world, { baseDir: sourceRoot });
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(world);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${world}]`);
  });

  it('运行时槽优先于开发期槽（第一份合法的胜出）', async () => {
    const taskId = 'task_world_slot_order';
    const { sourceRoot } = await layout(taskId);
    const runtime = await makeWorldRepo(path.join(root, 'runtime-world'));
    const dev = await makeWorldRepo(path.join(root, 'dev-world'));
    await publishManifest(dev, { baseDir: sourceRoot });
    await publishManifest(runtime);
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(runtime);
  });

  it('health=degraded 仍消费（留痕不拦）', async () => {
    const taskId = 'task_world_degraded';
    await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world, { health: 'degraded' });
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(world);
  });
});

describe('显式配置：优先、可覆盖、可关闭', () => {
  it('<dataDir>/gate-world.json 给了路径 ⇒ 覆盖 manifest', async () => {
    const taskId = 'task_world_override';
    await layout(taskId);
    const explicit = await makeWorldRepo(path.join(root, 'explicit-world'));
    await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId, { worldConfig: { worldPath: explicit } });
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(explicit);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${explicit}]`);
  });

  it('<dataDir>/gate-world.json 写 false ⇒ 关闭：有 manifest 也不注入（照旧红）', async () => {
    const taskId = 'task_world_off';
    await layout(taskId);
    await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId, { worldConfig: { worldPath: false } });
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });
});

describe('resolveGateWorldPath：解析口径', () => {
  it('显式配置覆盖 manifest；空串 / null = 关闭', async () => {
    const sourceRoot = path.join(root, 'repo');
    await fs.mkdir(sourceRoot, { recursive: true });
    const chain = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(chain, { baseDir: sourceRoot });
    const explicit = path.join(root, 'explicit-world');
    expect(resolveGateWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(chain);
    expect(
      resolveGateWorldPath({ dataDir, worldPath: explicit, repoRoots: [sourceRoot] })
    ).toBe(path.resolve(explicit));
    expect(resolveGateWorldPath({ worldPath: null, dataDir, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveGateWorldPath({ worldPath: '', dataDir, repoRoots: [sourceRoot] })).toBeNull();
  });

  it('槽序：运行时槽 → 开发期槽；运行时槽那份不合法就继续看开发期槽', async () => {
    const sourceRoot = path.join(root, 'repo');
    await fs.mkdir(sourceRoot, { recursive: true });
    const dev = await makeWorldRepo(path.join(root, 'dev-world'));
    await publishManifest(dev, { baseDir: sourceRoot });
    expect(resolveGateWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(dev);
    // 运行时槽放一份 health=failed 的 ⇒ 不消费，继续往后看开发期槽。
    const runtime = await makeWorldRepo(path.join(root, 'runtime-world'));
    await publishManifest(runtime, { health: 'failed' });
    expect(resolveGateWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(dev);
    // 运行期槽放一份合法的 ⇒ 它先命中。
    await publishManifest(runtime);
    expect(resolveGateWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBe(runtime);
  });

  it('manifest 的 world.root 不是 world 仓（标记层不在）⇒ 不命中（不拿空壳顶替）', async () => {
    const sourceRoot = path.join(root, 'repo');
    await fs.mkdir(sourceRoot, { recursive: true });
    const notWorld = path.join(root, 'not-world');
    await fs.mkdir(notWorld, { recursive: true });
    await publishManifest(notWorld, { baseDir: sourceRoot });
    expect(resolveGateWorldPath({ dataDir, repoRoots: [sourceRoot] })).toBeNull();
  });
});

describe('执行口：命令真的拿到那个键', () => {
  it('沙箱关形态：有 manifest 时命令的 env 里有 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_runner';
    const { sourceRoot, workspace } = await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world);
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: false,
      env: { PATH: process.env.PATH ?? '' },
      repoRoots: [sourceRoot],
    });
    const result = await runner({
      command: 'echo "[${STRATIX_WORLD_PATH:-}]"',
      cwd: workspace,
      timeoutMs: 10_000,
    });
    expect(result.exit).toBe(0);
    expect(result.output).toContain(`[${world}]`);
  });

  it('沙箱关形态：无 manifest 时命令的 env 里没有那个键（与今天逐字一致）', async () => {
    const taskId = 'task_world_runner_none';
    const { sourceRoot, workspace } = await layout(taskId);
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: false,
      env: { PATH: process.env.PATH ?? '' },
      repoRoots: [sourceRoot],
    });
    const result = await runner({
      command: 'echo "[${STRATIX_WORLD_PATH:-}]"',
      cwd: workspace,
      timeoutMs: 10_000,
    });
    expect(result.exit).toBe(0);
    expect(result.output).toContain('[]');
  });
});

// 真 bwrap 只在 Linux + bwrap 可用时验证；不可用时跳过（降级路径由 sandbox-ro 用例覆盖）。
const describeIfSandbox = detectSandboxAvailability().available ? describe : describe.skip;

describeIfSandbox('执行口：真 bwrap 形态下注入照样生效', () => {
  it('沙箱形态：无 manifest + 宿主 env 有那个键 ⇒ 白名单不放行、服务也不注入 ⇒ 命令 env 里没有它（服务侧不再 reach-in）', async () => {
    const taskId = 'task_world_env_not_whitelisted';
    const { sourceRoot, workspace } = await layout(taskId);
    await makeWorldRepo(path.join(root, 'env-world'));
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: true,
      env: { PATH: process.env.PATH ?? '', [WORLD_PATH_ENV_VAR]: path.join(root, 'env-world') },
      repoRoots: [sourceRoot],
    });
    const result = await runner({
      command: 'echo "[${STRATIX_WORLD_PATH:-}]"',
      cwd: workspace,
      timeoutMs: 30_000,
    });
    expect(result.exit).toBe(0);
    expect(result.output).toContain('[]');
  }, 30_000);

  it('沙箱形态：命令在 namespace 里照样拿到 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_sandbox';
    const { sourceRoot, workspace } = await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    await publishManifest(world);
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: true,
      env: { PATH: process.env.PATH ?? '' },
      repoRoots: [sourceRoot],
    });
    const result = await runner({
      command: 'echo "[${STRATIX_WORLD_PATH:-}]"',
      cwd: workspace,
      timeoutMs: 30_000,
    });
    expect(result.exit).toBe(0);
    expect(result.output).toContain(`[${world}]`);
  }, 30_000);
});
