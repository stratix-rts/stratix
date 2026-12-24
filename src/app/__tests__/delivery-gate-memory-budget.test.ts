/**
 * 门禁内存预算 / OOM 分类退避（task_1798080294260_21 · 报告 reports/ops/2026-12-23-worker-gate-node-oom.md）。
 *
 * 根因：Node 按**整机内存**自估 V8 堆上限（≈4.3 GiB），而 worker 侧有 3 GiB 的 cgroup 硬限
 *   ⇒ 门禁命令（tsc / eslint / jest）在堆里撞墙 ⇒ V8 `FatalProcessOutOfMemory` ⇒ SIGABRT + coredump。
 * 本组钉住三件事：
 *   A. **堆预算注入**：`NODE_OPTIONS=--max-old-space-size=<MB>`（三平台一致的主抓手）真的进了
 *      门禁命令的 spawn env，且**按门禁分类**给不同预算（重门禁多、轻门禁少）。
 *   B. **内存档联动**：显式配置 > 环境变量 > worker 预算推导；已知硬限时堆预算封顶在硬限之下；
 *      平台没有硬限能力（Windows Job Object 未实现 / macOS）⇒ 优雅降级并留痕。
 *   C. **OOM 分类 + 退避**：堆 OOM / 内核 OOM 分类码可辨；资源性失败不做原样立即重试
 *      （预算能升 ⇒ 下一轮换更大预算；预算到顶 ⇒ 标「需更大内存档」转副驾）。
 */

import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterTask } from '@stratix/task-engine';

import { createStore } from '../../core/store';
import type { GateCommandResult, GateCommandRunner } from '../../core/pipeline/gate-executor';
import {
  classifyGateFailure,
  classifyGateWorkload,
  createGateCommandRunner,
  detectMemoryHardLimitCapability,
  GATE_HEAP_BUDGET_ENV_VAR,
  GATE_MEMORY_CONFIG_FILE,
  GATE_MEMORY_TIER_ENV_VAR,
  mergeNodeOptions,
  resolveGateMemoryPlan,
  runDeliveryGatePipeline,
  type GateGitRunner,
} from '../services/delivery-gate-service';
import type { TaskWorkspaceRegistryEntry } from '../services/task-workspace-lifecycle-node';

jest.mock('child_process', (): unknown => {
  const actual: Record<string, unknown> = jest.requireActual('child_process');
  const { EventEmitter } = jest.requireActual('events') as {
    EventEmitter: new () => import('events').EventEmitter;
  };
  const spawnMock = jest.fn(() => {
    const child = new EventEmitter() as import('events').EventEmitter & {
      pid: number;
      stdout: import('events').EventEmitter;
      stderr: import('events').EventEmitter;
      kill: () => boolean;
    };
    child.pid = 42_001;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = (): boolean => true;
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  return { ...actual, spawn: spawnMock };
});

const spawnMock = spawn as unknown as jest.Mock;

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gate-memory-'));
  spawnMock.mockClear();
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

// ============================================================================
// 纯函数层
// ============================================================================

describe('B：门禁分类（重门禁 / 轻门禁 / 其它）', () => {
  it('typecheck / tsc / jest ⇒ heavy；eslint / prettier / diff --check ⇒ light；其余 ⇒ generic', () => {
    expect(classifyGateWorkload('npm run typecheck')).toBe('heavy');
    expect(classifyGateWorkload('npm run typecheck:app')).toBe('heavy');
    expect(classifyGateWorkload('npx jest --maxWorkers=4')).toBe('heavy');
    expect(classifyGateWorkload('npx eslint --cache --max-warnings 200 src')).toBe('light');
    expect(classifyGateWorkload('git diff --check "$SAC_BASE_COMMIT"..HEAD')).toBe('light');
    expect(classifyGateWorkload('echo hello')).toBe('generic');
  });
});

describe('A：NODE_OPTIONS 合并语义', () => {
  it('没有既有值 ⇒ 只给堆预算旗标', () => {
    expect(mergeNodeOptions(undefined, 2048)).toBe('--max-old-space-size=2048');
  });

  it('既有旗标保留；同名的堆预算旗标被替换（预算必须唯一，不许被顶掉）', () => {
    expect(mergeNodeOptions('--max-old-space-size=6144 --trace-warnings', 1536)).toBe(
      '--trace-warnings --max-old-space-size=1536',
    );
  });
});

describe('跨平台：平台能力探测 + 优雅降级', () => {
  it('linux ⇒ cgroup-v2；win32 ⇒ job-object（本仓未实现）；darwin ⇒ none', () => {
    expect(detectMemoryHardLimitCapability('linux')).toBe('cgroup-v2');
    expect(detectMemoryHardLimitCapability('win32')).toBe('job-object');
    expect(detectMemoryHardLimitCapability('darwin')).toBe('none');
  });

  it('无硬限能力的平台：降级为「只注入堆预算」，且**留痕**（degradation 非空、不静默）', () => {
    const plan = resolveGateMemoryPlan({ platform: 'darwin' });
    expect(plan.capability).toBe('none');
    expect(plan.hardLimitBytes).toBeNull();
    expect(plan.degradation).toContain('无 per-process 内存硬限机制');
    // 降级不等于不给预算：堆预算是三平台一致的主抓手。
    expect(plan.budgets.heavy).toBeGreaterThan(0);
  });

  it('win32：Job Object 未实现 ⇒ 明确写出来（不是含糊的 none）', () => {
    const plan = resolveGateMemoryPlan({ platform: 'win32' });
    expect(plan.capability).toBe('job-object');
    expect(plan.degradation).toContain('Job Object');
  });
});

describe('B：内存预算解析（显式 > 推导 > 缺省）', () => {
  it('worker 硬限 3 GiB ⇒ 档位 constrained，且堆预算封顶在硬限之下（留出非堆开销）', () => {
    const plan = resolveGateMemoryPlan({
      platform: 'linux',
      workerMemoryMaxBytes: 3 * 1024 * 1024 * 1024,
    });
    expect(plan.tier).toBe('constrained');
    expect(plan.source).toBe('worker-budget');
    expect(plan.hardLimitBytes).toBe(3 * 1024 * 1024 * 1024);
    const capMb = Math.floor((3 * 1024 * 1024 * 1024 - 512 * 1024 * 1024) / (1024 * 1024));
    expect(plan.budgets.heavy).toBeLessThanOrEqual(capMb);
    expect(plan.budgets.heavy).toBeLessThan(3 * 1024);
  });

  it('显式预算压过档位表；显式档位压过推导', () => {
    const explicit = resolveGateMemoryPlan({
      platform: 'linux',
      heapBudgetMb: 900,
      workerMemoryMaxBytes: 3 * 1024 * 1024 * 1024,
    });
    expect(explicit.source).toBe('explicit-config');
    expect(explicit.budgets).toEqual({ heavy: 900, light: 900, generic: 900 });

    const tiered = resolveGateMemoryPlan({
      platform: 'linux',
      tier: 'ample',
      workerMemoryMaxBytes: 3 * 1024 * 1024 * 1024,
    });
    expect(tiered.tier).toBe('ample');
    expect(tiered.source).toBe('explicit-config');
  });

  it('上一轮撞过 OOM ⇒ 档位升一级（退避：换更大的预算重来，不原样再撞）', () => {
    const base = resolveGateMemoryPlan({
      platform: 'linux',
      workerMemoryMaxBytes: 3 * 1024 * 1024 * 1024,
    });
    const escalated = resolveGateMemoryPlan({
      platform: 'linux',
      workerMemoryMaxBytes: 3 * 1024 * 1024 * 1024,
      priorRoundOom: true,
    });
    expect(base.tier).toBe('constrained');
    expect(escalated.tier).toBe('ample');
    expect(escalated.source).toBe('prior-round-oom');
    expect(escalated.priorRoundOom).toBe(true);
    expect(escalated.budgets.heavy).toBeGreaterThan(base.budgets.heavy);
  });
});

describe('C：OOM 失败分类码', () => {
  it('V8 堆耗尽的措辞 ⇒ heap_oom（资源性失败）', () => {
    const classified = classifyGateFailure({
      exit: 134,
      timedOut: false,
      output: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
    });
    expect(classified.code).toBe('heap_oom');
    expect(classified.resourceExhausted).toBe(true);
  });

  it('内核 / cgroup 杀进程 ⇒ cgroup_oom（资源性失败）', () => {
    const classified = classifyGateFailure({
      exit: null,
      timedOut: false,
      output: 'Killed',
    });
    expect(classified.code).toBe('cgroup_oom');
    expect(classified.resourceExhausted).toBe(true);
  });

  it('超时 / 普通非零退出 / 成功 ⇒ 不是资源性失败', () => {
    expect(classifyGateFailure({ exit: null, timedOut: true, output: '' }).code).toBe('timeout');
    expect(classifyGateFailure({ exit: 1, timedOut: false, output: 'TS2307' }).code).toBe('nonzero_exit');
    expect(classifyGateFailure({ exit: 0, timedOut: false, output: 'ok' }).code).toBe('none');
    expect(
      classifyGateFailure({ exit: 1, timedOut: false, output: 'TS2307' }).resourceExhausted,
    ).toBe(false);
  });
});

// ============================================================================
// 执行口层：堆预算真的进了 spawn env
// ============================================================================

describe('A：门禁命令的 spawn env 带堆预算（按门禁分类给不同预算）', () => {
  it('重门禁拿重预算、轻门禁拿轻预算（同一轮门禁里不是一个预算给所有人）', async () => {
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: false,
      env: { PATH: '/usr/bin' },
      memory: resolveGateMemoryPlan({ platform: 'linux', tier: 'ample' }),
    });
    const cwd = path.join(dataDir, 'ws');
    await fs.mkdir(cwd, { recursive: true });

    await runner({ command: 'npm run typecheck', cwd, timeoutMs: 5_000 });
    await runner({ command: 'npx eslint --cache src', cwd, timeoutMs: 5_000 });

    const calls = spawnMock.mock.calls as [string, string[], Record<string, unknown>][];
    expect(calls).toHaveLength(2);
    const heavyEnv = calls[0]?.[2]?.env as Record<string, string>;
    const lightEnv = calls[1]?.[2]?.env as Record<string, string>;
    expect(heavyEnv.NODE_OPTIONS).toBe('--max-old-space-size=3072');
    expect(lightEnv.NODE_OPTIONS).toBe('--max-old-space-size=1536');
    expect(Number(heavyEnv.NODE_OPTIONS.split('=')[1])).toBeGreaterThan(
      Number(lightEnv.NODE_OPTIONS.split('=')[1]),
    );
  });

  it('显式配置（gate-memory.json）与环境变量都压过缺省预算', async () => {
    await fs.writeFile(
      path.join(dataDir, GATE_MEMORY_CONFIG_FILE),
      JSON.stringify({ heapBudgetMb: 777 }),
      'utf8',
    );
    const runner = createGateCommandRunner({
      dataDir,
      sandbox: false,
      env: { PATH: '/usr/bin', [GATE_HEAP_BUDGET_ENV_VAR]: '999' },
      memory: resolveGateMemoryPlan({ platform: 'linux', heapBudgetMb: 777 }),
    });
    const cwd = path.join(dataDir, 'ws');
    await fs.mkdir(cwd, { recursive: true });
    await runner({ command: 'npm run typecheck', cwd, timeoutMs: 5_000 });
    const calls = spawnMock.mock.calls as [string, string[], Record<string, unknown>][];
    const env = calls[0]?.[2]?.env as Record<string, string>;
    expect(env.NODE_OPTIONS).toBe('--max-old-space-size=777');
  });

  it('环境变量名钉死（运维侧覆盖口径稳定）', () => {
    expect(GATE_HEAP_BUDGET_ENV_VAR).toBe('STRATIX_GATE_HEAP_BUDGET_MB');
    expect(GATE_MEMORY_TIER_ENV_VAR).toBe('STRATIX_GATE_MEMORY_TIER');
    expect(GATE_MEMORY_CONFIG_FILE).toBe('gate-memory.json');
  });
});

// ============================================================================
// 管线级：分类落证据 + 资源性失败不连撞
// ============================================================================

function pullTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_gate_mem',
    characterId: 'pool:unclaimed',
    prompt: '门禁内存预算',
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
    spec: { text: '门禁内存预算', version: 1 },
    ...overrides,
  };
}

function registryEntry(taskId: string): TaskWorkspaceRegistryEntry {
  return {
    taskId,
    sourceRoot: dataDir,
    directory: path.join(dataDir, 'ws', taskId),
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base1234abcdef',
    retainRequested: true,
    state: 'retained',
    createdAt: '2026-12-10T00:00:00.000Z',
  };
}

async function setupWorkspace(taskId: string): Promise<void> {
  await fs.mkdir(path.join(dataDir, 'ws', taskId), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({ version: 1, tasks: [registryEntry(taskId)] }),
    'utf8',
  );
}

const fakeGit: GateGitRunner = async (_cwd, args) => (args.includes('diff') ? 'src/a.ts\n' : '');

/** 假命令口：所有门禁都失败并带指定的输出。 */
function failingRunner(output: string): GateCommandRunner {
  return async (): Promise<GateCommandResult> => ({ exit: 134, timedOut: false, output });
}

async function runPipeline(input: {
  readonly task: CharacterTask;
  readonly runner: GateCommandRunner;
  readonly loggerLines?: string[];
}): Promise<{ outcome: Awaited<ReturnType<typeof runDeliveryGatePipeline>>; store: ReturnType<typeof createStore> }> {
  const store = createStore();
  store.patch({ tasks: [input.task] });
  const outcome = await runDeliveryGatePipeline({
    task: input.task,
    manager: { store, assignTask: () => null },
    persistTask: (): void => undefined,
    logger: input.loggerLines ? (line) => input.loggerLines!.push(line) : undefined,
    now: (): number => 5_000,
    dataDir,
    runGateCommand: input.runner,
    runGit: fakeGit,
    workspaceWaitMs: 40,
    workspacePollMs: 10,
  });
  return { outcome, store };
}

async function readGatesJson(taskId: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await fs.readFile(path.join(dataDir, 'task-artifacts', taskId, 'gates', 'gates.json'), 'utf8'),
  ) as Record<string, unknown>;
}

describe('C/E：资源性失败落证据 + 不做原样立即重试', () => {
  it('堆 OOM ⇒ 证据里逐条分类码可辨、resourceExhausted=true、内存预算与逐条堆预算都在证据里', async () => {
    const task = pullTask();
    await setupWorkspace(task.id);
    const { outcome } = await runPipeline({
      task,
      runner: failingRunner('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'),
    });
    expect(outcome.action).not.toBe('gates_passed');
    const evidence = await readGatesJson(task.id);
    expect(evidence.resourceExhausted).toBe(true);
    const failures = evidence.failures as { gate: string; class: string; resourceExhausted: boolean }[];
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.every((item) => item.class === 'heap_oom')).toBe(true);
    expect(failures.every((item) => item.resourceExhausted)).toBe(true);
    const memory = evidence.memory as {
      tier: string;
      budgets: Record<string, number>;
      perGate: { gate: string; workload: string; heapBudgetMb: number }[];
    };
    expect(memory.tier).toBeTruthy();
    expect(memory.budgets.heavy).toBeGreaterThan(0);
    expect(memory.perGate.length).toBeGreaterThan(0);
    expect(memory.perGate.some((item) => item.workload === 'heavy')).toBe(true);
  });

  it('资源性失败且预算未到顶 ⇒ 走返修（下一轮换更大的预算，不原样再撞），附注写明分类', async () => {
    const task = pullTask();
    await setupWorkspace(task.id);
    const loggerLines: string[] = [];
    const { outcome, store } = await runPipeline({
      task,
      runner: failingRunner('FATAL ERROR: JavaScript heap out of memory'),
      loggerLines,
    });
    expect(outcome.action).toBe('rework');
    const saved = store.getState().tasks?.find((item) => item.id === task.id);
    const note = saved?.spec?.notes?.[0] ?? '';
    expect(note).toContain('门禁资源性失败');
    expect(note).toContain('heap_oom');
    // 聚合通知（D）：资源性失败只落**一行**聚合日志，不一条门禁一行。
    const aggregated = loggerLines.filter((line) => line.includes('门禁资源性失败 ×'));
    expect(aggregated).toHaveLength(1);
  });

  it('资源性失败且预算已到顶（档位 ample）⇒ 不原样重试：转副驾并标「需更大内存档」', async () => {
    const task = pullTask();
    await setupWorkspace(task.id);
    // 显式钉到 ample 档 = 预算到顶（再升也没有更大的档）。
    await fs.writeFile(
      path.join(dataDir, GATE_MEMORY_CONFIG_FILE),
      JSON.stringify({ tier: 'ample' }),
      'utf8',
    );
    const { outcome, store } = await runPipeline({
      task,
      runner: failingRunner('FATAL ERROR: JavaScript heap out of memory'),
    });
    expect(outcome.action).toBe('needs_copilot');
    const saved = store.getState().tasks?.find((item) => item.id === task.id);
    expect(saved?.status).toBe('running');
    expect(saved?.pipeline?.stage).toBe('needs_copilot');
    expect(saved?.pipeline?.question?.text).toContain('需要更大内存档');
  });

  it('上一轮日志里有 OOM ⇒ 本轮识别为「上一轮撞过」并升档（跨轮退避依据是同一份证据）', async () => {
    const task = pullTask({ pipeline: { stage: 'delivered', attempts: 2 } });
    await setupWorkspace(task.id);
    const gatesDirectory = path.join(dataDir, 'task-artifacts', task.id, 'gates');
    await fs.mkdir(gatesDirectory, { recursive: true });
    await fs.writeFile(
      path.join(gatesDirectory, 'r1-1.log'),
      'gate: typecheck\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n',
      'utf8',
    );
    const { outcome } = await runPipeline({
      task,
      runner: async (): Promise<GateCommandResult> => ({ exit: 0, timedOut: false, output: 'ok' }),
    });
    expect(outcome.action).toBe('gates_passed');
    const evidence = await readGatesJson(task.id);
    const memory = evidence.memory as { priorRoundOom: boolean; tier: string };
    expect(memory.priorRoundOom).toBe(true);
    expect(memory.tier).toBe('ample');
  });
});
