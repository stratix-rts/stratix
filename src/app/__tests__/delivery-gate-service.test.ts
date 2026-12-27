/**
 * SAC C07：交付门禁管线（delivery-gate-service）—— 全过放行 / 返修轮 / 转副驾 / 证据 / 保护路径升档 /
 *   配置降级 / 超时 kill / 各守卫。门禁命令与 git 都注入假口（超时用例除外：真 spawn sleep），
 *   dataDir 用临时目录，登记处直接写 registry.json（不经过 worktree 生命周期）。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { CharacterTask, TaskWorkspaceSpec } from '@stratix-rts/task-engine';

import { buildNeedsYouSummary } from '../../core/needs-you/needs-you-summary';
import type { GateCommandResult, GateCommandRunner } from '../../core/pipeline/gate-executor';
import { createStore } from '../../core/store';
import { createGateCommandRunner, runDeliveryGatePipeline, type DeliveryGateOutcome, type GateGitRunner } from '../services/delivery-gate-service';
import type { TaskWorkspaceRegistryEntry } from '../services/task-workspace-lifecycle-node';

let dataDir = '';
/** 真 git 用例的额外临时目录（源仓库 / 数据目录），afterEach 一并清。 */
const extraDirs: string[] = [];

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gates-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  await Promise.all(extraDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  extraDirs.length = 0;
});

/** 拉取式任务夹具：已交付（completed + delivered），默认第 1 轮（attempts=1）。 */
function pullTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_gate1',
    characterId: 'pool:unclaimed',
    prompt: '修复门禁报错',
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
    spec: { text: '修复门禁报错', version: 1 },
    ...overrides,
  };
}

function registryEntry(
  dataDirPath: string,
  taskId: string,
  overrides: Partial<TaskWorkspaceRegistryEntry> = {},
): TaskWorkspaceRegistryEntry {
  return {
    taskId,
    sourceRoot: dataDirPath,
    directory: path.join(dataDirPath, 'ws', taskId),
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base1234abcdef',
    retainRequested: true,
    state: 'retained',
    createdAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

async function writeRegistry(entries: readonly TaskWorkspaceRegistryEntry[]): Promise<void> {
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    JSON.stringify({ version: 1, tasks: entries }),
    'utf8'
  );
}

async function readRegistry(): Promise<readonly TaskWorkspaceRegistryEntry[]> {
  const raw = JSON.parse(
    await fs.readFile(path.join(dataDir, 'task-workspaces', 'registry.json'), 'utf8')
  ) as { tasks: TaskWorkspaceRegistryEntry[] };
  return raw.tasks;
}

async function readGatesJson(taskId: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await fs.readFile(path.join(dataDir, 'task-artifacts', taskId, 'gates', 'gates.json'), 'utf8')
  ) as Record<string, unknown>;
}

/** 假命令口：按命令文本查表给结果，没查到的回成功；记录调用顺序。 */
function fakeRunner(
  map: Readonly<Record<string, Partial<GateCommandResult>>>,
  calls: string[],
): GateCommandRunner {
  return async (request) => {
    calls.push(request.command);
    return { exit: 0, timedOut: false, output: `ok：${request.command}`, ...(map[request.command] ?? {}) };
  };
}

/** 假 git 口：diff 回给定清单，其余（回收步骤）原样成功；记录每次调用。 */
function fakeGit(changedFiles: string, calls: string[][] = []): GateGitRunner {
  return async (_cwd, args) => {
    calls.push([...args]);
    return args.includes('diff') ? changedFiles : '';
  };
}

/** 一次门禁管线运行的可观察面：结构化裁决 + store 里的任务 + 落库记录。 */
interface GateRunResult {
  readonly outcome: DeliveryGateOutcome;
  readonly store: ReturnType<typeof createStore>;
  readonly persisted: readonly CharacterTask[];
  readonly savedTask: CharacterTask | null | undefined;
}

/** 组装一次门禁管线调用（缺省：全过的假命令口 + 空改动清单 + 立即可读的登记处）。 */
async function run(input: {
  readonly task: CharacterTask;
  readonly runner?: GateCommandRunner;
  readonly git?: GateGitRunner;
  readonly config?: unknown;
  readonly now?: () => number;
  readonly knownKinds?: readonly string[];
  readonly loggerLines?: string[];
}): Promise<GateRunResult> {
  if (input.config !== undefined) {
    await fs.writeFile(path.join(dataDir, 'pipeline-config.json'), JSON.stringify(input.config), 'utf8');
  }
  const store = createStore();
  store.patch({ tasks: [input.task] });
  const persisted: CharacterTask[] = [];
  const outcome = await runDeliveryGatePipeline({
    task: input.task,
    // assignTask 是 C08 评审任务入队的口：本文件的门禁用例只给它一个如实拒的桩
    // （入队走 review-service 自己的单测；这里零干扰，gates_passed 分支照旧）。
    manager: { store, assignTask: () => null },
    persistTask: (snapshot) => persisted.push(snapshot),
    logger: input.loggerLines ? (line) => input.loggerLines!.push(line) : undefined,
    now: input.now ?? (() => 5_000),
    dataDir,
    ...(input.knownKinds !== undefined ? { knownKinds: input.knownKinds } : {}),
    ...(input.runner ? { runGateCommand: input.runner } : {}),
    ...(input.git ? { runGit: input.git } : {}),
    workspaceWaitMs: 40,
    workspacePollMs: 10,
  });
  return {
    outcome,
    store,
    persisted,
    savedTask: store.getState().tasks?.find((item) => item.id === input.task.id),
  };
}

describe('全过 → gates_passed（放行 + 证据）', () => {
  it('required 全过：阶段 gates_passed、证据齐（gates.json + r1-1.log + 清单文件）、落库一次', async () => {
    const task = pullTask();
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    const calls: string[] = [];
    const { outcome, savedTask, persisted } = await run({
      task,
      runner: fakeRunner({}, calls),
      git: fakeGit('src/a.ts\nsrc/b.ts\n'),
    });
    expect(outcome).toStrictEqual({
      action: 'gates_passed',
      lastGateRun: path.join(dataDir, 'task-artifacts', task.id, 'gates', 'gates.json'),
      score: 1,
      riskEscalated: false,
    });

    expect(savedTask?.pipeline?.stage).toBe('gates_passed');
    expect(savedTask?.pipeline?.attempts).toBe(1);
    expect(savedTask?.risk).toBeUndefined();
    expect(savedTask?.pipeline?.lastGateRun).toBe(
      path.join(dataDir, 'task-artifacts', task.id, 'gates', 'gates.json')
    );

    const evidence = await readGatesJson(task.id);
    expect(evidence).toMatchObject({
      version: 1,
      taskId: task.id,
      attempt: 1,
      run: 1,
      kind: 'code-light',
      gateSource: 'table',
      passed: true,
      score: 1,
      changedFiles: ['src/a.ts', 'src/b.ts'],
      protectedPathHits: [],
    });
    const gates = evidence.gates as { name: string; required: boolean; exit: number }[];
    expect(gates).toHaveLength(5);
    expect(gates.every((gate) => gate.required && gate.exit === 0)).toBe(true);
    // 逐条日志与改动清单文件真的在磁盘上。
    const logs = evidence.logFiles as { name: string; file: string }[];
    expect(logs[0].name).toBe('typecheck');
    const firstLog = await fs.readFile(logs[0].file, 'utf8');
    expect(firstLog).toContain('gate: typecheck');
    expect(firstLog).toContain('npm run typecheck');
    expect(await fs.readFile(evidence.changedFilesPath as string, 'utf8')).toBe('src/a.ts\nsrc/b.ts\n');
    // 注入给命令的环境变量口径：清单文件路径 + 基点 + 任务 id。
    const env = evidence.env as Record<string, string>;
    expect(env.SAC_CHANGED_FILES_FILE).toBe(evidence.changedFilesPath);
    expect(env.SAC_BASE_COMMIT).toBe('base1234abcdef');
    expect(calls[0]).toBe('npm run typecheck');
    expect(calls).toHaveLength(5);

    expect(persisted).toHaveLength(1);
    expect(persisted[0].pipeline?.stage).toBe('gates_passed');
  });
});

describe('required 失败 → 返修轮', () => {
  it('第 1 轮失败：spec 追加附注 + version+1、任务重置 queued、旧租约作废；工作区归档保留（worktree move，无 remove/prune/branch -D），下一轮从上一轮 HEAD 接着干', async () => {
    const task = pullTask();
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'ws', task.id, 'round-one.txt'), '上一轮交付', 'utf8');
    const calls: string[] = [];
    const gitCalls: string[][] = [];
    const { outcome, savedTask, persisted } = await run({
      task,
      runner: fakeRunner({ 'npm run typecheck': { exit: 1, output: 'src/a.ts:1:1 error TS2345 缺参数' } }, calls),
      git: fakeGit('src/a.ts\n', gitCalls),
    });
    expect(outcome).toMatchObject({ action: 'rework', round: 2 });

    expect(savedTask?.status).toBe('queued');
    expect(savedTask?.startedAt).toBeNull();
    expect(savedTask?.endedAt).toBeNull();
    expect(savedTask?.claim?.epoch).toBe(2);
    expect(typeof savedTask?.claim?.expiredAt).toBe('number');
    expect(savedTask?.spec?.version).toBe(2);
    expect(savedTask?.spec?.notes?.[0]).toContain('typecheck');
    expect(savedTask?.spec?.notes?.[0]).toContain('error TS2345');
    // 附注带上上一轮交付的去向（R3-07）：分支原样保留 + 证据位置。
    expect(savedTask?.spec?.notes?.[0]).toContain('上一轮交付已保留');
    expect(savedTask?.spec?.notes?.[0]).toContain(`stratix/${task.id}`);
    expect(savedTask?.pipeline?.stage).toBe('queued');
    expect(savedTask?.pipeline?.lastError).toContain('typecheck');
    // 门禁照单跑完（失败不提前退出），证据已落。
    expect(calls).toHaveLength(5);
    await expect(readGatesJson(task.id)).resolves.toMatchObject({ passed: false, attempt: 1 });

    // 返修不销毁上一轮交付（R3-07）：只有 worktree move（登记跟着走），没有 remove/prune/branch -D。
    expect(gitCalls.some((args) => args.slice(0, 3).join(' ') === 'worktree remove --force')).toBe(false);
    expect(gitCalls.some((args) => args[0] === 'worktree' && args[1] === 'prune')).toBe(false);
    expect(gitCalls.some((args) => args[0] === 'branch' && args[1] === '-D')).toBe(false);
    expect(gitCalls.some((args) => args[0] === 'worktree' && args[1] === 'move')).toBe(true);
    // 登记条目仍 retained、目录指向归档位、分支字段不动（归档工作区仍在它上面）。
    const entries = await readRegistry();
    expect(entries[0].state).toBe('retained');
    expect(entries[0].directory).toBe(`${path.join(dataDir, 'ws', task.id)}-r1`);
    expect(entries[0].branch).toBe(`stratix/${task.id}`);
    // workspace 合同改写：下一轮新分支名 + 上一轮 HEAD 当基点（fixture 无 headCommit ⇒ 用 baseCommit）。
    expect(savedTask?.workspace).toMatchObject({
      retain: true,
      baseRef: 'base1234abcdef',
      branch: `stratix/${task.id}-r2`,
    });
    // 上一轮交付的文件还在（归档不删东西；物理挪动由真 git 用例证明）。
    await expect(
      fs.readFile(path.join(dataDir, 'ws', task.id, 'round-one.txt'), 'utf8')
    ).resolves.toBe('上一轮交付');

    expect(persisted.at(-1)?.status).toBe('queued');
  });

  it('返修后原提交仍在、分支仍在（真 git）：worktree 挪到 -r1、分支原样保留、prepare 形的重建在同一路径成功', async () => {
    // 真 git 夹具：源仓库 + 上一轮 worktree（带一个真提交），走缺省 execGateGit。
    const sourceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gates-rework-src-'));
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gates-rework-data-'));
    extraDirs.push(sourceRoot, dataRoot);
    const gitIn = (cwd: string, args: readonly string[]): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(
          'git',
          [...args],
          { cwd, timeout: 10_000, windowsHide: true },
          (error, stdout) => (error ? reject(error) : resolve(stdout))
        );
      });
    await gitIn(sourceRoot, ['init', '-q', '-b', 'main']);
    await gitIn(sourceRoot, ['config', 'user.email', 't@t']);
    await gitIn(sourceRoot, ['config', 'user.name', 't']);
    await fs.writeFile(path.join(sourceRoot, 'base.txt'), 'base\n', 'utf8');
    await gitIn(sourceRoot, ['add', '-A']);
    await gitIn(sourceRoot, ['commit', '-qm', 'base']);
    const baseCommit = (await gitIn(sourceRoot, ['rev-parse', 'HEAD'])).trim();
    const taskId = 'task_rework_real';
    const directory = path.join(dataRoot, 'task-workspaces', taskId, 'worktree');
    await fs.mkdir(path.dirname(directory), { recursive: true });
    await gitIn(sourceRoot, ['worktree', 'add', '-b', `stratix/${taskId}`, directory, baseCommit]);
    // 上一轮的交付：改文件 + 真提交。
    await fs.writeFile(path.join(directory, 'feature.txt'), '上一轮的交付\n', 'utf8');
    await gitIn(directory, ['add', '-A']);
    await gitIn(directory, ['commit', '-qm', 'round-1 delivery']);
    const roundOneHead = (await gitIn(directory, ['rev-parse', 'HEAD'])).trim();

    await fs.mkdir(path.join(dataRoot, 'task-workspaces'), { recursive: true });
    await fs.writeFile(
      path.join(dataRoot, 'task-workspaces', 'registry.json'),
      JSON.stringify({
        version: 1,
        tasks: [
          {
            taskId,
            sourceRoot,
            directory,
            branch: `stratix/${taskId}`,
            baseRef: 'HEAD',
            baseCommit,
            retainRequested: true,
            state: 'retained',
            headCommit: roundOneHead,
            createdAt: '2026-12-10T00:00:00.000Z',
          },
        ],
      }),
      'utf8'
    );
    const failedTask = pullTask({
      id: taskId,
      pipeline: { stage: 'delivered', attempts: 1 },
      workspace: { retain: true },
      labels: { kind: 'code-light' },
    });
    const store = createStore();
    store.patch({ tasks: [failedTask] });
    const outcome = await runDeliveryGatePipeline({
      task: failedTask,
      manager: { store, assignTask: () => null },
      persistTask: (): void => undefined,
      now: (): number => 5_000,
      dataDir: dataRoot,
      runGateCommand: fakeRunner({ 'npm run typecheck': { exit: 1, output: 'still broken' } }, []),
      workspaceWaitMs: 40,
      workspacePollMs: 10,
    });
    expect(outcome).toMatchObject({ action: 'rework', round: 2 });

    const saved = store.getState().tasks?.find((item) => item.id === taskId);
    const archivedDirectory = `${directory}-r1`;
    const nextBranch = `stratix/${taskId}-r2`;
    // 分支仍在、原提交仍在（原分支名 + 提交对象都可解析，且指向上轮 HEAD）。
    expect((await gitIn(sourceRoot, ['rev-parse', '--verify', `stratix/${taskId}`])).trim()).toBe(roundOneHead);
    expect((await gitIn(sourceRoot, ['rev-parse', '--verify', `${roundOneHead}^{commit}`])).trim()).toBe(roundOneHead);
    // 上一轮 worktree 挪到 -r1，内容原样。
    await expect(fs.readFile(path.join(archivedDirectory, 'feature.txt'), 'utf8')).resolves.toBe('上一轮的交付\n');
    expect((await gitIn(sourceRoot, ['worktree', 'list', '--porcelain']))).toContain(archivedDirectory);
    // 下一轮认领 prepare 会做的事（worktree add -b <新分支> <原路径> <上一轮 HEAD>）真的走得通，
    // 且新工作区起步就带着上一轮的交付。
    await gitIn(sourceRoot, ['worktree', 'add', '-b', nextBranch, directory, roundOneHead]);
    await expect(fs.readFile(path.join(directory, 'feature.txt'), 'utf8')).resolves.toBe('上一轮的交付\n');
    expect((await gitIn(directory, ['rev-parse', 'HEAD'])).trim()).toBe(roundOneHead);
    // 任务侧：queued + workspace 合同改写 + 附注带上一轮去向。
    expect(saved?.status).toBe('queued');
    expect(saved?.workspace).toMatchObject({ baseRef: roundOneHead, branch: nextBranch });
    expect(saved?.spec?.notes?.[0]).toContain(`分支 stratix/${taskId}`);
    expect(saved?.spec?.notes?.[0]).toContain(roundOneHead.slice(0, 12));
    // 登记处：目录指向归档位、分支字段不动、仍 retained。
    const raw = JSON.parse(
      await fs.readFile(path.join(dataRoot, 'task-workspaces', 'registry.json'), 'utf8')
    ) as { tasks: TaskWorkspaceRegistryEntry[] };
    expect(raw.tasks[0]).toMatchObject({
      state: 'retained',
      directory: archivedDirectory,
      branch: `stratix/${taskId}`,
    });
  }, 30_000);

  it('spec 缺席的任务按 prompt 造 v1 spec（notes 从零追加）', async () => {
    const task = pullTask({ spec: undefined });
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    const { outcome, savedTask } = await run({
      task,
      runner: fakeRunner({ 'npm run typecheck': { exit: 2, output: 'boom' } }, []),
      git: fakeGit('src/a.ts\n'),
    });
    expect(outcome.action).toBe('rework');
    expect(savedTask?.spec).toMatchObject({ text: '修复门禁报错', version: 1 });
    expect(savedTask?.spec?.notes?.[0]).toContain('boom');
  });
});

describe('两轮未过 → needs_copilot（进「需要你」）', () => {
  it('第 2 轮失败：相位回 running + needs_copilot + 挂起提问，buildNeedsYouSummary 出 task_question 条目', async () => {
    const task = pullTask({ pipeline: { stage: 'delivered', attempts: 2 } });
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    let clock = 10_000;
    const { outcome, savedTask } = await run({
      task,
      runner: fakeRunner({ 'npm run typecheck': { exit: 1, output: 'still broken' } }, []),
      git: fakeGit('src/a.ts\n'),
      now: () => (clock += 5),
    });
    expect(outcome).toMatchObject({ action: 'needs_copilot', riskEscalated: false });

    expect(savedTask?.status).toBe('running');
    expect(savedTask?.endedAt).toBeNull();
    expect(savedTask?.pipeline?.stage).toBe('needs_copilot');
    expect(savedTask?.pipeline?.question?.text).toContain('still broken');
    expect(typeof savedTask?.pipeline?.question?.askedAt).toBe('number');
    expect(savedTask?.claim?.epoch).toBe(1); // 转副驾不动认领（B04：租约巡检豁免 needs_copilot）

    const summary = buildNeedsYouSummary({
      tasks: [
        {
          id: task.id,
          status: savedTask!.status,
          pipeline: { stage: savedTask!.pipeline?.stage, question: savedTask!.pipeline?.question },
        },
      ],
      now: 20_000,
    });
    expect(summary.counts.task_question).toBe(1);
    expect(summary.items[0]).toMatchObject({ kind: 'task_question', taskId: task.id });
    expect(summary.items[0].detail).toContain('still broken');
  });
});

describe('保护路径命中 → 风险升档', () => {
  it('改动清单命中 docs/rubric：task.risk 与 pipeline.risk 双写 high + riskEscalated，证据记命中清单', async () => {
    const task = pullTask();
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    const { outcome, savedTask } = await run({
      task,
      runner: fakeRunner({}, []),
      git: fakeGit('docs/rubric/eval_new.md\nsrc/ok.ts\n'),
    });
    expect(outcome).toMatchObject({ action: 'gates_passed', riskEscalated: true });
    expect(savedTask?.risk).toBe('high');
    expect(savedTask?.pipeline?.risk).toBe('high');
    expect(savedTask?.pipeline?.riskEscalated).toBe(true);
    expect(await readGatesJson(task.id)).toMatchObject({
      protectedPathHits: ['docs/rubric/eval_new.md'],
      passed: true,
    });
  });
});

describe('配置：<dataDir>/pipeline-config.json', () => {
  const setup = async (): Promise<void> => {
    await writeRegistry([registryEntry(dataDir, 'task_gate1')]);
    await fs.mkdir(path.join(dataDir, 'ws', 'task_gate1'), { recursive: true });
  };

  it('合法配置覆盖缺省表：只跑配置里的门禁', async () => {
    await setup();
    const calls: string[] = [];
    const { outcome } = await run({
      task: pullTask(),
      runner: fakeRunner({}, calls),
      git: fakeGit('src/a.ts\n'),
      config: {
        gates: { 'code-light': [{ name: 'only', command: 'echo custom-gate', required: true }] },
        protectedPaths: ['src'],
      },
    });
    expect(calls).toStrictEqual(['echo custom-gate']);
    expect(await readGatesJson('task_gate1')).toMatchObject({ kind: 'code-light', gateSource: 'table' });
    expect(outcome.action).toBe('gates_passed');
  });

  it('坏文件降级缺省表 + 一次性告警；knownKinds 词表外的 kind 整份判废同样降级', async () => {
    await setup();
    await fs.writeFile(path.join(dataDir, 'pipeline-config.json'), '{这不是JSON', 'utf8');
    const lines: string[] = [];
    const calls: string[] = [];
    await run({
      task: pullTask(),
      runner: fakeRunner({}, calls),
      git: fakeGit(''),
      loggerLines: lines,
    });
    expect(calls[0]).toBe('npm run typecheck'); // 缺省表生效
    expect(lines.some((line) => line.includes('pipeline-config.json'))).toBe(true);

    const lines2: string[] = [];
    const calls2: string[] = [];
    await run({
      task: pullTask(),
      runner: fakeRunner({}, calls2),
      git: fakeGit(''),
      config: { gates: { weird: [{ name: 'a', command: 'true', required: true }] } },
      knownKinds: ['code-light', 'docs-only'],
      loggerLines: lines2,
    });
    expect(calls2[0]).toBe('npm run typecheck');
    expect(lines2.some((line) => line.includes('不在词表'))).toBe(true);
  });
});

describe('超时 kill（真实 spawn）', () => {
  it('sleep 30 被 SIGKILL：timedOut=true、exit=null、按失败裁决', async () => {
    const task = pullTask({
      labels: { kind: 'slow' },
      pipeline: { stage: 'delivered', attempts: 2 }, // 第 2 轮失败 ⇒ needs_copilot（免走返修的 git 回收）
    });
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    const { outcome, savedTask } = await run({
      task,
      git: fakeGit('src/a.ts\n'),
      config: { gates: { slow: [{ name: 'sleepy', command: 'sleep 30', required: true, timeoutMs: 300 }] } },
    });
    expect(outcome.action).toBe('needs_copilot');
    expect(savedTask?.status).toBe('running');
    const evidence = await readGatesJson(task.id);
    expect(evidence.gates).toStrictEqual([
      expect.objectContaining({ name: 'sleepy', exit: null, timedOut: true, required: true }),
    ]);
  }, 15_000);

  it('超时杀整棵树：bash 的孙进程（jest worker 同款，sleep 300 代替）一并被收走，执行器不等孤儿', async () => {
    const task = pullTask({
      labels: { kind: 'slow' },
      pipeline: { stage: 'delivered', attempts: 2 }, // 第 2 轮失败 ⇒ needs_copilot（免走返修路径）
    });
    await writeRegistry([registryEntry(dataDir, task.id)]);
    await fs.mkdir(path.join(dataDir, 'ws', task.id), { recursive: true });
    const startedAt = Date.now();
    const { outcome } = await run({
      task,
      git: fakeGit('src/a.ts\n'),
      // 本例断言的是外层进程组杀树；直跑 bash 才能让日志 PID 与测试进程同 namespace。
      runner: createGateCommandRunner({
        dataDir,
        env: { ...process.env, STRATIX_SANDBOX_RO: '0' },
      }),
      // 后台 sleep = bash 拉起的孙进程（jest 的 worker 同位）；wait 让 bash 活着等超时。
      config: {
        gates: {
          // timeoutMs 必须远大于 bash 启动抖动：300ms 下 kill 会偶尔先于 GRANDPID echo 落地（实测 ~1/3 挂）。
          slow: [{ name: 'sleepy', command: 'sleep 300 & echo "GRANDPID:$!"; wait', required: true, timeoutMs: 2000 }],
        },
      },
    });
    const waitedMs = Date.now() - startedAt;
    expect(outcome.action).toBe('needs_copilot');
    // 执行器在树死后立刻收结果，不陪孤儿等到它自然退出（旧行为会等满 sleep 300）。
    expect(waitedMs).toBeLessThan(10_000);
    const evidence = await readGatesJson(task.id);
    const gates = evidence.gates as { logTail: string }[];
    const grandPid = Number(/GRANDPID:(\d+)/.exec(gates[0].logTail)?.[1]);
    expect(Number.isFinite(grandPid)).toBe(true);
    // close 之后孙进程必须已经不在：组杀把 bash 和它拉起的 sleep 一起收掉。
    let alive = true;
    for (let attempt = 0; attempt < 20 && alive; attempt += 1) {
      try {
        process.kill(grandPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 100));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  }, 15_000);
});

describe('守卫与降级（不挡交付）', () => {
  it('非 pull / 无 workspace 配置：直接 skipped，零写盘', async () => {
    const pushRun = await run({ task: pullTask({ source: undefined }) });
    expect(pushRun.outcome).toStrictEqual({ action: 'skipped', reason: 'not_pull' });
    const noWsRun = await run({ task: pullTask({ workspace: undefined }) });
    expect(noWsRun.outcome).toStrictEqual({ action: 'skipped', reason: 'no_workspace' });
    const created = await fs.readdir(dataDir);
    expect(created).toStrictEqual([]);
  });

  it('登记处无条目：立即 skipped（不写证据、不改任务、不等待）', async () => {
    await writeRegistry([]);
    const { outcome, savedTask, persisted } = await run({ task: pullTask({ id: 'task_orphan' }) });
    expect(outcome).toStrictEqual({ action: 'skipped', reason: 'no_workspace_entry' });
    await expect(fs.readdir(path.join(dataDir, 'task-artifacts'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(savedTask?.pipeline?.stage).toBe('delivered');
    expect(persisted).toHaveLength(0);
  });

  it('无 kind 表也无 delivery 合同：skipped no_gates', async () => {
    await writeRegistry([registryEntry(dataDir, 'task_gate1')]);
    await fs.mkdir(path.join(dataDir, 'ws', 'task_gate1'), { recursive: true });
    const { outcome } = await run({ task: pullTask({ labels: { kind: 'bugfix' } }) });
    expect(outcome).toStrictEqual({ action: 'skipped', reason: 'no_gates' });
  });

  it('无 kind 表但有 delivery 合同：verificationCommands 全部变 required 门禁', async () => {
    await writeRegistry([registryEntry(dataDir, 'task_gate1')]);
    await fs.mkdir(path.join(dataDir, 'ws', 'task_gate1'), { recursive: true });
    const workspace: TaskWorkspaceSpec = {
      retain: true,
      delivery: { allowedPaths: [], forbiddenPaths: [], verificationCommands: ['echo one', 'echo two'] },
    };
    const calls: string[] = [];
    const { outcome } = await run({
      task: pullTask({ labels: { kind: 'bugfix' }, workspace }),
      runner: fakeRunner({}, calls),
      git: fakeGit('src/a.ts\n'),
    });
    expect(outcome.action).toBe('gates_passed');
    expect(calls).toStrictEqual(['echo one', 'echo two']);
    expect(await readGatesJson('task_gate1')).toMatchObject({
      gateSource: 'delivery',
      kind: 'bugfix',
      passed: true,
    });
  });

  it('工作区目录已消失：写诚实降级的 gates.json（skipped=workspace_missing），任务原样放行', async () => {
    await writeRegistry([registryEntry(dataDir, 'task_gate1')]); // 不建目录
    const { outcome, savedTask, persisted } = await run({ task: pullTask(), runner: fakeRunner({}, []) });
    expect(outcome).toMatchObject({ action: 'workspace_missing' });
    expect(await readGatesJson('task_gate1')).toMatchObject({
      skipped: 'workspace_missing',
      workspace: null,
      gates: [],
    });
    expect(savedTask?.pipeline?.stage).toBe('delivered');
    expect(persisted).toHaveLength(0);
  });
});
