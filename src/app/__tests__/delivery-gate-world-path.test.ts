/**
 * 门禁 env 自持：STRATIX_WORLD_PATH 注入（world 回退链）。
 *
 * 背景：worker 的工作区（task-workspaces/<id>/worktree）与**检出根**（sourceRoot）是兄弟目录，
 *   sync-dev-fallback 的回退链（env → <仓>/stratix-world → <仓父目录>/stratix-world）在
 *   任务工区里常常三层全空 ⇒ 门禁的 typecheck 前置必红、任务被冤死（实测 task_1797781201079_33）。
 *   合同只能逐条内联 `STRATIX_WORLD_PATH=`（最容易漏）⇒ 改成门禁执行口自持。
 *
 * 本组钉的形状：
 *   - **两态**：三层全空 ⇒ 不注入（门禁 env 与今天逐字一致、照旧红，不掩盖真红）；
 *     命中回退链 ⇒ 注入生效（门禁命令真的拿到 STRATIX_WORLD_PATH）。
 *   - 优先级：显式配置（<dataDir>/gate-world.json）> env > <仓>/stratix-world > <仓父目录>/stratix-world；
 *     显式配置可覆盖，也可**关闭**（关掉就照旧红）。
 *   - 判据与 sync-dev-fallback.mjs 同一把尺：得是 world 仓（有 src/hud 标记层）才算命中 ——
 *     本仓的 `stratix-world` 是**未初始化的 gitlink**（检出后是个空目录），只判「目录存在」
 *     会把那个空壳当命中 ⇒ 注入进去照样报「找不到 stratix-world 仓」⇒ 门禁照红（等于没修）。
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
/** 布局根：<root>/repo（检出根）、<root>/repo/ws/<taskId>（任务工作区）、<root>/stratix-world（仓父目录层）。 */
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

describe('两态：回退链三层全空 ⇒ 不注入（照旧红）', () => {
  it('env 空 + <检出根>/stratix-world 空 + <检出根父目录>/stratix-world 空 ⇒ 不注入，门禁照旧红', async () => {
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

  it('仓里那个未初始化的 gitlink（空目录）不算命中 ⇒ 仍然不注入、照旧红', async () => {
    const taskId = 'task_world_gitlink';
    const { sourceRoot } = await layout(taskId);
    // 本仓的 stratix-world 是 mode 160000 的 gitlink、仓内没有 .gitmodules 映射 ⇒ 检出后是空目录。
    await makeEmptyGitlink(path.join(sourceRoot, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });
});

describe('两态：命中回退链 ⇒ 注入生效', () => {
  it('命中 <检出根父目录>/stratix-world ⇒ 注入生效，门禁命令拿到 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_parent';
    await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(world);
    expect(evidence.gates[0].exit).toBe(0);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${world}]`);
  });

  it('命中 <检出根>/stratix-world（仓内那一层）⇒ 注入生效', async () => {
    const taskId = 'task_world_inner';
    const { sourceRoot } = await layout(taskId);
    const world = await makeWorldRepo(path.join(sourceRoot, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId);
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(world);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${world}]`);
  });

  it('env 里的路径先命中（env 优先于 <仓> 与 <仓父目录>）', async () => {
    const taskId = 'task_world_env';
    await layout(taskId);
    const fromEnv = await makeWorldRepo(path.join(root, 'env-world'));
    await makeWorldRepo(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId, { env: { [WORLD_PATH_ENV_VAR]: fromEnv } });
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(fromEnv);
  });
});

describe('显式配置：优先、可覆盖、可关闭', () => {
  it('<dataDir>/gate-world.json 给了路径 ⇒ 覆盖 env 与回退链', async () => {
    const taskId = 'task_world_override';
    await layout(taskId);
    const explicit = await makeWorldRepo(path.join(root, 'explicit-world'));
    const fromEnv = await makeWorldRepo(path.join(root, 'env-world'));
    await makeWorldRepo(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId, {
      env: { [WORLD_PATH_ENV_VAR]: fromEnv },
      worldConfig: { worldPath: explicit },
    });
    expect(outcome).toBe('gates_passed');
    expect(evidence.worldPath).toBe(explicit);
    expect(evidence.gates[0].logTail).toContain(`WORLD=[${explicit}]`);
  });

  it('<dataDir>/gate-world.json 写 false ⇒ 关闭：命中回退链也不注入（照旧红）', async () => {
    const taskId = 'task_world_off';
    await layout(taskId);
    await makeWorldRepo(path.join(root, 'stratix-world'));
    const { outcome, evidence } = await runGate(taskId, { worldConfig: { worldPath: false } });
    expect(outcome).toBe('rework');
    expect(evidence.worldPath).toBeNull();
    expect(evidence.gates[0].exit).toBe(1);
  });
});

describe('resolveGateWorldPath：解析口径', () => {
  it('显式配置覆盖 env 与回退链；空串 / null = 关闭', async () => {
    const sourceRoot = path.join(root, 'repo');
    await fs.mkdir(sourceRoot, { recursive: true });
    const chain = await makeWorldRepo(path.join(root, 'stratix-world'));
    const explicit = path.join(root, 'explicit-world');
    expect(
      resolveGateWorldPath({
        env: { [WORLD_PATH_ENV_VAR]: path.join(root, 'env-world') },
        repoRoots: [sourceRoot],
      })
    ).toBe(chain);
    expect(
      resolveGateWorldPath({
        env: { [WORLD_PATH_ENV_VAR]: path.join(root, 'env-world') },
        worldPath: explicit,
        repoRoots: [sourceRoot],
      })
    ).toBe(explicit);
    expect(resolveGateWorldPath({ worldPath: null, repoRoots: [sourceRoot] })).toBeNull();
    expect(resolveGateWorldPath({ worldPath: '', repoRoots: [sourceRoot] })).toBeNull();
  });

  it('回退链的顺序：env → <仓> → <仓父目录>；env 给的路径不存在就继续往后探', async () => {
    const sourceRoot = path.join(root, 'repo');
    await fs.mkdir(sourceRoot, { recursive: true });
    const inner = await makeWorldRepo(path.join(sourceRoot, 'stratix-world'));
    expect(resolveGateWorldPath({ env: {}, repoRoots: [sourceRoot] })).toBe(inner);
    // env 指向一个不存在 / 不是 world 仓的目录 ⇒ 不命中，继续探 <仓>。
    const notWorld = path.join(root, 'not-world');
    await fs.mkdir(notWorld, { recursive: true });
    expect(
      resolveGateWorldPath({ env: { [WORLD_PATH_ENV_VAR]: notWorld }, repoRoots: [sourceRoot] })
    ).toBe(inner);
  });
});

describe('执行口：命令真的拿到那个键', () => {
  it('沙箱关形态：命中时命令的 env 里有 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_runner';
    const { sourceRoot, workspace } = await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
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

  it('沙箱关形态：没命中时命令的 env 里没有那个键（与今天逐字一致）', async () => {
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
  it('沙箱形态：命令在 namespace 里照样拿到 STRATIX_WORLD_PATH', async () => {
    const taskId = 'task_world_sandbox';
    const { sourceRoot, workspace } = await layout(taskId);
    const world = await makeWorldRepo(path.join(root, 'stratix-world'));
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
