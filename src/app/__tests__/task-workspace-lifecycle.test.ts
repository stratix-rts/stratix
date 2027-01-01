/** task_166：真实 git worktree 生命周期集成验收。 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, unlink, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createSessionManager } from '../../core/session';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, DetectedAgent } from '../../core/types';
import { createServiceTaskExecution } from '../../stratix-gateway/service/task-execution';
import { createTaskPathAuthorizationService } from '../../stratix-gateway/service/task-path-authorization';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import type { TaskPersistRecord, TaskTransportFactory } from '../services/task-service';
import type { TaskWorkspaceLeaseRef } from '../services/task-workspace-lifecycle';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
  restoreSideEffectExemptTargets,
  WORKTREE_NODE_MODULES_ABSENT_NOTICE,
  WORKTREE_NODE_MODULES_SYMLINK_NOTICE,
} from '../services/task-workspace-lifecycle-node';

const detected: DetectedAgent = {
  kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/fake',
};
const characters: CharacterView[] = ['ch-1', 'ch-2'].map((id) => ({
  id, name: id, persona: '', level: 1, experience: 0, agentKind: 'claude-code', skinId: null,
  externalSessionId: null,
}));
const temps: string[] = [];
const stops: Array<() => void> = [];
let idSeq = 0;
// —— world 路径（@since task_1798158934073_6；订阅形态 @since task_1798448643902_1）——
//   lifecycle prepare 按**门禁同一把尺**读 world 发布的 manifest（命中 ⇒ executionEnvironment
//   多带一个 worldPath 键）；本套件的 dataDir 是空临时目录 ⇒ 两个槽都无 manifest ⇒ 全部断言
//   天然是「解析不中」的形状。解析器已不读宿主 env ⇒ 不再需要摘 env（2026-12-28 的环境守卫由此拆除）。

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

function contractVerification<T>(records: readonly T[]): T[] {
  return records.filter((record) => {
    const kind = (record as { kind?: string }).kind;
    return kind === undefined || kind === 'contract';
  });
}

function expectBuiltinWhitespace(records: readonly unknown[]): void {
  expect(records.filter((record) => (record as { kind?: string }).kind === 'builtin-whitespace')).toEqual([
    expect.objectContaining({ kind: 'builtin-whitespace', locations: expect.any(Array) }),
  ]);
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-worktree-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'workspace-test@example.invalid');
  git(repo, 'config', 'user.name', 'Workspace Test');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.env\n', 'utf8');
  await writeFile(path.join(repo, '.worktreeinclude'), '.env\n', 'utf8');
  await writeFile(path.join(repo, '.env'), 'TOKEN=from-main\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await mkdir(path.join(repo, 'node_modules'));
  await writeFile(path.join(repo, 'node_modules', 'marker.txt'), 'shared\n', 'utf8');
  await mkdir(path.join(repo, 'packages', 'task-engine'), { recursive: true });
  await writeFile(
    path.join(repo, 'packages', 'task-engine', 'package.json'),
    '{"name":"@stratix-rts/task-engine"}\n',
    'utf8',
  );
  git(repo, 'add', '.gitignore', '.worktreeinclude', 'tracked.txt', 'packages/task-engine/package.json');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

type Script = (options: SpawnOptions | undefined) => AsyncGenerator<TransportEvent>;

interface HarnessOptions {
  readonly repo: string;
  readonly dataDir: string;
  readonly scripts: Script[];
  readonly characters?: CharacterView[];
}

function makeHarness(options: HarnessOptions): {
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: ReturnType<typeof createStore>;
  readonly settled: TaskPersistRecord[];
  readonly missionSettled: TaskPersistRecord[];
  readonly spawns: Array<SpawnOptions | undefined>;
  readonly prompts: string[];
} {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({ ...state, characters: options.characters ?? characters, detectedAgents: [detected], units: [] }));
  const manager = createTaskManager({
    store, now: () => 1_700_000_000_000, createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const sessions = createSessionManager({ store });
  const settled: TaskPersistRecord[] = [];
  const missionSettled: TaskPersistRecord[] = [];
  const spawns: Array<SpawnOptions | undefined> = [];
  const prompts: string[] = [];
  let index = 0;
  const createTransport: TaskTransportFactory = () => ({
    spawn: (prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => {
      prompts.push(prompt);
      spawns.push(spawnOptions);
      const script = options.scripts[Math.min(index++, options.scripts.length - 1)];
      const run = script(spawnOptions);
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  const service = createServiceTaskExecution({
    store, taskManager: manager, sessions, createTransport,
    cwdProvider: () => options.repo,
    dataDir: options.dataDir,
    persistTask: () => undefined,
    onTaskSettled: (record) => settled.push(record),
    onMissionSettled: (record) => missionSettled.push(record),
  });
  stops.push(service.start());
  return { manager, store, settled, missionSettled, spawns, prompts };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  resetBus();
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('派单创建固定基点的 worktree，agent cwd 指向它；成功保留 WIP/commit/diff/log，主检出不改', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-data-');
  const baseCommit = git(repo, 'rev-parse', 'HEAD').trim();
  await writeFile(path.join(repo, 'main-only.txt'), 'main moved\n', 'utf8');
  git(repo, 'add', 'main-only.txt');
  git(repo, 'commit', '-m', 'main moves after base');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain');

  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    if (!options?.cwd) throw new Error('缺少 cwd');
    await writeFile(path.join(options.cwd, 'tracked.txt'), 'agent success\n', 'utf8');
    await writeFile(path.join(options.cwd, 'new.txt'), 'new from agent\n', 'utf8');
    yield { type: 'message', text: '完成' };
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '成功任务',
    workspace: { baseRef: baseCommit, branch: 'agent/success', retain: true },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, '成功任务收尾');

  const cwd = h.spawns[0]?.cwd;
  expect(cwd).toBe(path.join(dataDir, 'task-workspaces', task.id, 'worktree'));
  expect(h.spawns[0]?.executionEnvironment).toEqual({
    dataDir: path.join(dataDir, 'task-workspaces', task.id, 'execution', 'data'),
    logDir: path.join(dataDir, 'task-workspaces', task.id, 'execution', 'logs'),
  });
  expect(existsSync(h.spawns[0]?.executionEnvironment?.dataDir ?? '')).toBe(true);
  expect(existsSync(h.spawns[0]?.executionEnvironment?.logDir ?? '')).toBe(true);
  expect(cwd).not.toBe(repo);
  expect(git(cwd!, 'branch', '--show-current').trim()).toBe('agent/success');
  expect(git(cwd!, 'rev-list', '--count', 'HEAD').trim()).toBe('2');
  expect(git(cwd!, 'show', '--format=%s', '--no-patch', 'HEAD').trim()).toBe(`chore(stratix): WIP ${task.id}`);
  expect(existsSync(path.join(cwd!, 'main-only.txt'))).toBe(false); // base 被固定，而非跟随主 HEAD
  expect((await lstat(path.join(cwd!, 'node_modules'))).isSymbolicLink()).toBe(true);
  expect(h.prompts).toHaveLength(1);
  expect(h.prompts[0]).toContain(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
  expect(h.prompts[0]).not.toContain('依赖缺席告知');
  await expect(readFile(path.join(cwd!, '.env'), 'utf8')).resolves.toBe('TOKEN=from-main\n');

  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: task.id, state: 'retained', outcome: 'completed', branch: 'agent/success', baseCommit,
  });
  expect(entry.headCommit).not.toBe(baseCommit);
  const artifacts = entry.artifactDirectory!;
  await expect(readFile(path.join(artifacts, 'commit.txt'), 'utf8')).resolves.toContain(entry.headCommit);
  await expect(readFile(path.join(artifacts, 'workspace.diff'), 'utf8')).resolves.toContain('agent success');
  const log = await readFile(path.join(artifacts, 'session.log'), 'utf8');
  expect(log).toContain('"type":"completed"');
  expect(h.settled[0].output).toContain(artifacts);

  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(mainHead);
  expect(git(repo, 'status', '--porcelain')).toBe(mainStatus);
});

test('lockfile 不一致时登记本地实装豁免，G2 放行实目录并留下豁免依据', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-exempt-data-');
  await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
  git(repo, 'add', 'package-lock.json');
  git(repo, 'commit', '-m', 'add lockfile');
  await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}\n', 'utf8');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });

  const lease = await lifecycle.prepare({
    taskId: 'task_node_modules_exempt',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/node-modules-exempt',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });

  await expect(lstat(path.join(lease.cwd, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(lease.nodeModulesDependencyNotice).toBe(WORKTREE_NODE_MODULES_ABSENT_NOTICE);
  const [prepared] = await readTaskWorkspaceRegistry(dataDir);
  expect(prepared).toMatchObject({
    state: 'active',
    nodeModulesDependency: 'exempt_real',
    nodeModulesDependencyNotice: WORKTREE_NODE_MODULES_ABSENT_NOTICE,
  });

  await mkdir(path.join(lease.cwd, 'node_modules'));
  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(review?.audit.nodeModules).toEqual({
    status: 'real_directory',
    path: path.join(lease.cwd, 'node_modules'),
    exemption: 'exempt_real',
  });
  const [reviewed] = await readTaskWorkspaceRegistry(dataDir);
  expect(reviewed.deliveryAudit?.nodeModules?.exemption).toBe('exempt_real');
});

test('lockfile 不一致时 worker prompt 告知依赖自装路径与 real_directory 豁免', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-notice-data-');
  await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
  git(repo, 'add', 'package-lock.json');
  git(repo, 'commit', '-m', 'add lockfile');
  await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}\n', 'utf8');
  const h = makeHarness({ repo, dataDir, scripts: [async function* () {
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1',
    prompt: '依赖缺席告知任务',
    workspace: { branch: 'agent/node-modules-notice', retain: true },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, '依赖缺席告知任务收尾');

  const cwd = h.spawns[0]?.cwd;
  await expect(lstat(path.join(cwd!, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(h.prompts).toHaveLength(1);
  expect(h.prompts[0]).toContain(WORKTREE_NODE_MODULES_ABSENT_NOTICE);
  expect(h.prompts[0]).not.toContain(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
  expect(h.prompts[0]).toContain('npm ci');
  expect(h.prompts[0]).toContain('real_directory');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    nodeModulesDependency: 'exempt_real',
    nodeModulesDependencyNotice: WORKTREE_NODE_MODULES_ABSENT_NOTICE,
  });
});

test('本地 overlay 形态的实目录 ⇒ 复核前取证登记豁免，G2 放行（事故单同款形态不再冤死）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-overlay-data-');
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => logs.push(line),
  });

  const lease = await lifecycle.prepare({
    taskId: 'task_node_modules_overlay',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/node-modules-overlay',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });

  // 事故形态（task_1797268131392_88 / task_1797271373430_111）：顶层 node_modules 由软链改成实目录，
  // 顶层条目逐个软链回共享，@stratix-rts/task-engine 指向工作区自己的 packages/task-engine。
  const sharedModules = await realpath(path.join(repo, 'node_modules'));
  const modulesDir = path.join(lease.cwd, 'node_modules');
  await unlink(modulesDir);
  await mkdir(modulesDir, { recursive: true });
  for (const entry of await readdir(sharedModules)) {
    if (entry === '@stratix') continue;
    await symlink(path.join(sharedModules, entry), path.join(modulesDir, entry));
  }
  await mkdir(path.join(modulesDir, '@stratix'), { recursive: true });
  await symlink(
    path.join(lease.cwd, 'packages', 'task-engine'),
    path.join(modulesDir, '@stratix', 'task-engine'),
    'dir',
  );

  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(review?.audit.nodeModules).toEqual({
    status: 'real_directory',
    path: modulesDir,
    exemption: 'exempt_real',
  });
  const [reviewed] = await readTaskWorkspaceRegistry(dataDir);
  expect(reviewed.nodeModulesDependency).toBe('exempt_real');
  expect(logs.some((line) => line.includes('取证为本地 overlay'))).toBe(true);
});

test('锁文件一致 + prep 软链 → 模拟 npm ci 实目录 ⇒ 按演变登记豁免，G2 放行并留痕', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-real-install-data-');
  await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
  git(repo, 'add', 'package-lock.json');
  git(repo, 'commit', '-m', 'add matching lockfile');
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => logs.push(line),
  });

  const lease = await lifecycle.prepare({
    taskId: 'task_node_modules_real_install',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/node-modules-real-install',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });

  const modulesDir = path.join(lease.cwd, 'node_modules');
  expect((await lstat(modulesDir)).isSymbolicLink()).toBe(true);
  expect(lease.nodeModulesDependencyNotice).toBe(WORKTREE_NODE_MODULES_SYMLINK_NOTICE);
  const [prepared] = await readTaskWorkspaceRegistry(dataDir);
  expect(prepared).toMatchObject({
    nodeModulesDependency: 'symlink',
    nodeModulesDependencyNotice: WORKTREE_NODE_MODULES_SYMLINK_NOTICE,
  });

  // 模拟 npm ci：删掉 prep 建立的软链，在同一路径建立含真实包的实目录。
  await unlink(modulesDir);
  await mkdir(path.join(modulesDir, 'react'), { recursive: true });
  await writeFile(path.join(modulesDir, 'react', 'index.js'), 'module.exports = {};\n', 'utf8');

  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });
  expect(review?.audit.nodeModules).toEqual({
    status: 'real_directory',
    path: modulesDir,
    exemption: 'exempt_real',
  });
  const [reviewed] = await readTaskWorkspaceRegistry(dataDir);
  expect(reviewed.nodeModulesDependency).toBe('exempt_real');
  expect(reviewed.deliveryAudit?.nodeModules?.exemption).toBe('exempt_real');
  expect(logs.some((line) => line.includes('由 prep 软链演变为 real_directory'))).toBe(true);
});

test.each(['task-workspace', 'broken', 'missing'] as const)(
  'prepare 自愈共享引擎链（%s），且 worktree 内仍读本地引擎',
  async (scenario) => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-worktree-engine-repair-data-');
    const sharedLink = path.join(repo, 'node_modules', '@stratix', 'task-engine');
    const poisonedPackage = path.join(
      dataDir, 'task-workspaces', 'task_1797121255183_7', 'worktree', 'packages', 'task-engine',
    );
    if (scenario !== 'missing') {
      await mkdir(path.dirname(sharedLink), { recursive: true });
      if (scenario === 'task-workspace') await mkdir(poisonedPackage, { recursive: true });
      await symlink(poisonedPackage, sharedLink, 'dir');
    }
    const logs: string[] = [];
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
      logger: (line) => logs.push(line),
    });

    const lease = await lifecycle.prepare({
      taskId: 'task_engine_link_repair',
      sourceCwd: repo,
      workspace: { branch: 'agent/engine-link-repair', retain: true },
    });

    const sourcePackage = await realpath(path.join(repo, 'packages', 'task-engine'));
    const resolvedSharedLink = await realpath(sharedLink);
    expect(resolvedSharedLink).toBe(sourcePackage);
    expect(resolvedSharedLink.split(path.sep)).not.toContain('task-workspaces');
    expect((await lstat(sharedLink)).isSymbolicLink()).toBe(true);
    const repairLogs = logs.filter((line) => line.includes('共享 @stratix-rts/task-engine 链已纠正'));
    expect(repairLogs).toHaveLength(1);
    expect(repairLogs[0]).toContain(scenario === 'missing' ? '<missing>' : poisonedPackage);
    expect(repairLogs[0]).toContain(sourcePackage);

    const worktreeEngineLink = path.join(lease.cwd, 'src', 'node_modules', '@stratix', 'task-engine');
    await expect(readlink(worktreeEngineLink)).resolves.toBe('../../../packages/task-engine');
    await expect(realpath(worktreeEngineLink)).resolves.toBe(
      await realpath(path.join(lease.cwd, 'packages', 'task-engine')),
    );
  },
);

test('共享引擎链已是相对链时 prepare 不重写也不记纠正日志', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-engine-normal-data-');
  const sourcePackage = await realpath(path.join(repo, 'packages', 'task-engine'));
  const sharedLink = path.join(repo, 'node_modules', '@stratix', 'task-engine');
  await mkdir(path.dirname(sharedLink), { recursive: true });
  // 正常形态 = 相对本检出的相对链（@since task_1797579133238_3）。
  await symlink('../../packages/task-engine', sharedLink, 'dir');
  const originalTarget = await readlink(sharedLink);
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => logs.push(line),
  });

  const lease = await lifecycle.prepare({
    taskId: 'task_engine_link_normal',
    sourceCwd: repo,
    workspace: { branch: 'agent/engine-link-normal', retain: true },
  });

  await expect(readlink(sharedLink)).resolves.toBe(originalTarget);
  await expect(realpath(sharedLink)).resolves.toBe(sourcePackage);
  expect(logs.filter((line) => line.includes('共享 @stratix-rts/task-engine 链已纠正'))).toEqual([]);
  await expect(realpath(path.join(lease.cwd, 'node_modules'))).resolves.toBe(
    await realpath(path.join(repo, 'node_modules')),
  );
});

test('共享引擎链是绝对链时 prepare 自愈为相对链（不再指向检出外的绝对路径）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-engine-absolute-data-');
  const sourcePackage = await realpath(path.join(repo, 'packages', 'task-engine'));
  const sharedLink = path.join(repo, 'node_modules', '@stratix', 'task-engine');
  await mkdir(path.dirname(sharedLink), { recursive: true });
  await symlink(sourcePackage, sharedLink, 'dir');
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => logs.push(line),
  });

  await lifecycle.prepare({
    taskId: 'task_engine_link_absolute',
    sourceCwd: repo,
    workspace: { branch: 'agent/engine-link-absolute', retain: true },
  });

  // 绝对链 ⇒ 重建为相对本检出的相对链（目录搬家后仍指着自家包）。
  await expect(readlink(sharedLink)).resolves.toBe('../../packages/task-engine');
  await expect(realpath(sharedLink)).resolves.toBe(sourcePackage);
  const repairLogs = logs.filter((line) => line.includes('共享 @stratix-rts/task-engine 链已纠正'));
  expect(repairLogs).toHaveLength(1);
  expect(repairLogs[0]).toContain(sourcePackage);
});

test('失败任务先保存 commit/diff/log 再回收；分支和登记仍可查，主检出不改', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-data-');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const mainStatus = git(repo, 'status', '--porcelain');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await writeFile(path.join(options!.cwd!, 'failure.txt'), 'partial failure\n', 'utf8');
    yield { type: 'message', text: '做到一半' };
    yield { type: 'error', code: 'cli_error', message: '模拟失败' };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '失败任务', workspace: { branch: 'agent/failure', retain: false },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, '失败任务收尾');

  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({ taskId: task.id, state: 'recycled', outcome: 'failed' });
  expect(existsSync(entry.directory)).toBe(false);
  expect(git(repo, 'rev-parse', 'agent/failure').trim()).toBe(entry.headCommit);
  expect(entry.headCommit).not.toBe(mainHead);
  const artifacts = entry.artifactDirectory!;
  await expect(readFile(path.join(artifacts, 'commit.txt'), 'utf8')).resolves.toContain('WIP');
  await expect(readFile(path.join(artifacts, 'workspace.diff'), 'utf8')).resolves.toContain('partial failure');
  const log = await readFile(path.join(artifacts, 'session.log'), 'utf8');
  expect(log).toContain('"type":"failed"');
  expect(log).toContain('做到一半');
  expect(h.settled[0].output).toContain('工作区已回收');
  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(mainHead);
  expect(git(repo, 'status', '--porcelain')).toBe(mainStatus);
});

test('两个并行任务同时持有不同 worktree/branch，主检出保持不变', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-data-');
  const mainHead = git(repo, 'rev-parse', 'HEAD').trim();
  const gate1 = deferred();
  const gate2 = deferred();
  const script = (name: string, gate: ReturnType<typeof deferred>): Script => async function* (options) {
    await writeFile(path.join(options!.cwd!, `${name}.txt`), name, 'utf8');
    await gate.promise;
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  };
  const h = makeHarness({ repo, dataDir, scripts: [script('one', gate1), script('two', gate2)] });
  const first = h.manager.assignTask({ characterId: 'ch-1', prompt: '并行一', workspace: {} });
  const second = h.manager.assignTask({ characterId: 'ch-2', prompt: '并行二', workspace: {} });
  if (!first || !second) throw new Error('派单失败');
  await waitFor(() => h.spawns.length === 2, '两个 agent 同时开工');
  const active = await readTaskWorkspaceRegistry(dataDir);
  expect(active.map((entry) => entry.state)).toEqual(['active', 'active']);
  expect(new Set(active.map((entry) => entry.directory)).size).toBe(2);
  expect(new Set(active.map((entry) => entry.branch)).size).toBe(2);
  expect(h.spawns.map((spawn) => spawn?.cwd).sort()).toEqual(active.map((entry) => entry.directory).sort());

  gate1.release();
  gate2.release();
  await waitFor(() => h.settled.length === 2, '两个并行任务收尾');
  expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(mainHead);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('并行任务声明同一分支时后者如实失败，绝不共用工作区', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-data-');
  const gate = deferred();
  const h = makeHarness({ repo, dataDir, scripts: [async function* () {
    await gate.promise;
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const first = h.manager.assignTask({
    characterId: 'ch-1', prompt: '占用分支', workspace: { branch: 'agent/shared' },
  });
  await waitFor(() => h.spawns.length === 1, '首个任务开工');
  h.manager.assignTask({
    characterId: 'ch-2', prompt: '同分支冲突', workspace: { branch: 'agent/shared' },
  });
  await waitFor(() => h.settled.length === 1, '冲突任务失败');
  expect(h.settled[0]).toMatchObject({ characterId: 'ch-2', status: 'failed' });
  expect(h.settled[0].output).toContain('占用');
  expect(h.spawns).toHaveLength(1);
  gate.release();
  await waitFor(() => h.settled.length === 2, '首个任务收尾');
  expect(first).not.toBeNull();
});


test('G2 合规精确文件与目录前缀通过（worker 已提交），真实验证输出进入持久审计', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-pass-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await writeFile(path.join(options!.cwd!, 'tracked.txt'), 'allowed exact\n', 'utf8');
    await mkdir(path.join(options!.cwd!, 'new-dir'), { recursive: true });
    await writeFile(path.join(options!.cwd!, 'new-dir', 'nested.txt'), 'allowed prefix\n', 'utf8');
    // worker 自行提交（合同口径：单 commit）⇒ 交付头里真有这些货。
    execFileSync('git', ['add', '-A'], { cwd: options!.cwd });
    execFileSync('git', ['commit', '-m', 'worker delivery'], { cwd: options!.cwd });
    yield { type: 'message', text: 'worker 自称完成且测试通过' };
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: 'G2 合规任务', workspace: {
      branch: 'agent/g2-pass', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt', 'new-dir'], forbiddenPaths: ['new-dir/blocked.txt'],
        verificationCommands: [
          'node -e "console.log(\'real stdout\'); console.error(\'real stderr\')"',
          'node -e "process.exit(0)"',
        ],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 合规任务收尾');

  expect(h.settled[0].status).toBe('completed');
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('completed');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.outcome).toBe('completed');
  expect(entry.deliveryAudit).toMatchObject({
    status: 'passed', failureCode: null, baseCommit: entry.baseCommit,
    changes: ['new-dir/nested.txt', 'tracked.txt'],
    writeScope: { status: 'passed', violations: [] },
  });
  const verification = entry.deliveryAudit?.verification ?? [];
  expect(contractVerification(verification)).toMatchObject([
    { command: 'node -e "console.log(\'real stdout\'); console.error(\'real stderr\')"', cwd: entry.directory, exitCode: 0, timedOut: false, stdout: 'real stdout\n', stderr: 'real stderr\n' },
    { exitCode: 0, timedOut: false },
  ]);
  expectBuiltinWhitespace(verification);
  expect(entry.deliveryAudit?.verification[0]?.durationMs).toBeGreaterThanOrEqual(0);
  const persisted = JSON.parse(await readFile(entry.deliveryAudit!.auditPath, 'utf8')) as { status: string };
  expect(persisted.status).toBe('passed');
});

test('G2 forbidden 优先于 allowed，越界任务 failed、mission 不 done 且现场审计完整', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-scope-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await writeFile(path.join(options!.cwd!, 'tracked.txt'), 'forbidden write\n', 'utf8');
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '越界任务', missionId: 'mission_scope', workspace: {
      branch: 'agent/g2-scope', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: ['tracked.txt'],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 越界任务收尾');

  expect(h.settled).toHaveLength(1);
  expect(h.settled[0]).toMatchObject({ status: 'failed' });
  expect(h.settled[0].output).toContain('写范围越界：tracked.txt');
  expect(h.settled.filter((record) => record.status === 'completed')).toEqual([]);
  expect(h.missionSettled).toHaveLength(1);
  expect(h.missionSettled[0].status).toBe('failed');
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('failed');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({ outcome: 'failed', deliveryAudit: {
    status: 'failed', failureCode: 'write_scope_violation',
    writeScope: { status: 'failed', violations: ['tracked.txt'] },
  } });
  const verification = entry.deliveryAudit?.verification ?? [];
  expect(contractVerification(verification)).toMatchObject([{ exitCode: 0 }]);
  expectBuiltinWhitespace(verification);
  const audit = JSON.parse(await readFile(entry.deliveryAudit!.auditPath, 'utf8')) as {
    failureCode: string; changes: string[]; writeScope: { violations: string[] };
  };
  expect(audit).toMatchObject({ failureCode: 'write_scope_violation', changes: ['tracked.txt'], writeScope: { violations: ['tracked.txt'] } });
  expect(existsSync(entry.artifactDirectory!)).toBe(true);
});

test('G2 验证命令写出合同外未跟踪文件 ⇒ 判写范围违规（不再单列后放行）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-verification-scope-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* () {
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const verificationCommand = 'node -e "require(\'fs\').writeFileSync(\'verification-only.txt\', \'written by verification\'); process.exit(0)"';
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '验证命令越界', missionId: 'mission_verification_scope', workspace: {
      branch: 'agent/g2-verification-scope', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: ['verification-only.txt'],
        verificationCommands: [verificationCommand],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 验证命令越界收尾');

  expect(h.settled).toHaveLength(1);
  // 判罚口径（@since task_1798636931699_8）：写域外未跟踪文件不再「单列后放行」——
  // 事故 task_1798591671078_5 里 15 个未提交的实现正是这样溜过 G2 ⇒ 交付空壳。
  // 现在逐条点名判 write_scope_violation；产物不自动 git add、不被吞掉。
  expect(h.settled[0].status).toBe('failed');
  expect(h.settled[0].output).toContain('写范围越界：verification-only.txt');
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('failed');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({ outcome: 'failed', deliveryAudit: {
    status: 'failed', failureCode: 'write_scope_violation',
    changes: ['verification-only.txt'],
    writeScope: { status: 'failed', violations: ['verification-only.txt'] },
  } });
  // 单列留痕仍在（父会话复核看得见清单）；但不再因此放行。
  expect(entry.deliveryAudit?.observed_untracked).toEqual(['verification-only.txt']);
  expect(entry.outOfScopeUntracked).toEqual(['verification-only.txt']);
  const verification = entry.deliveryAudit?.verification ?? [];
  expect(contractVerification(verification)).toMatchObject([
    { command: verificationCommand, exitCode: 0, timedOut: false },
  ]);
  expectBuiltinWhitespace(verification);
  const audit = JSON.parse(await readFile(entry.deliveryAudit!.auditPath, 'utf8')) as {
    failureCode: string | null; changes: string[]; writeScope: { violations: string[] };
    observed_untracked?: string[];
  };
  expect(audit).toMatchObject({
    failureCode: 'write_scope_violation',
    changes: ['verification-only.txt'],
    writeScope: { violations: ['verification-only.txt'] },
  });
  expect(audit.observed_untracked).toEqual(['verification-only.txt']);
});

test('G2 验证命令的副产物登记进明确豁免 ⇒ 照旧放行（豁免排除语义零放宽）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-verification-exempt-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* () {
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const verificationCommand = 'node -e "require(\'fs\').writeFileSync(\'verification-only.txt\', \'written by verification\'); process.exit(0)"';
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '验证命令副产物豁免', missionId: 'mission_verification_exempt', workspace: {
      branch: 'agent/g2-verification-exempt', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        sideEffectExemptPaths: ['verification-only.txt'],
        verificationCommands: [verificationCommand],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 验证命令副产物豁免收尾');

  // 「修正合同」这条出路：副产物登记进明确豁免 ⇒ 枚举点既有排除语义照旧 ⇒ 不判死。
  expect(h.settled[0].status).toBe('completed');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({ outcome: 'completed', deliveryAudit: {
    status: 'passed', failureCode: null,
    writeScope: { status: 'passed', violations: [] },
  } });
  expect(entry.deliveryAudit?.sideEffectExclusions).toEqual(['verification-only.txt']);
  expect(entry.deliveryAudit?.observed_untracked).toBeUndefined();
});

test('G2 worker 提交合同外文件 ⇒ 照旧 write_scope_violation（committed 腿零放宽）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-committed-scope-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await writeFile(path.join(options!.cwd!, 'outside.txt'), 'violation\n', 'utf8');
    execFileSync('git', ['add', 'outside.txt'], { cwd: options!.cwd });
    execFileSync('git', ['commit', '-m', 'worker delivery'], { cwd: options!.cwd });
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: 'committed 越界', missionId: 'mission_committed_scope', workspace: {
      branch: 'agent/g2-committed-scope', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 committed 越界收尾');

  expect(h.settled[0]).toMatchObject({ status: 'failed' });
  expect(h.settled[0].output).toContain('写范围越界：outside.txt');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.deliveryAudit).toMatchObject({
    status: 'failed', failureCode: 'write_scope_violation',
    writeScope: { status: 'failed', violations: ['outside.txt'] },
  });
  // committed 腿不单列：审计与 settlement 都不出现 observed_untracked / outOfScopeUntracked。
  expect(entry.deliveryAudit && 'observed_untracked' in entry.deliveryAudit).toBe(false);
  expect(entry.outOfScopeUntracked).toBeUndefined();
});

test('G2 越界 untracked：判写范围违规（不再单列后放行），清单逐条点名', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-untracked-handoff-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await writeFile(path.join(options!.cwd!, 'tracked.txt'), 'allowed change\n', 'utf8');
    await writeFile(path.join(options!.cwd!, 'handoff-only.md'), 'handoff\n', 'utf8');
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: 'untracked 单列', missionId: 'mission_untracked', workspace: {
      branch: 'agent/g2-untracked', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 untracked 单列收尾');

  // 越界未提交必须判失败（@since task_1798636931699_8 · 事故 task_1798591671078_5）：
  //   此前单列后放行 ⇒ 交付看着干净、实际货没进任何提交 ⇒ 空壳交付被当成完成。
  expect(h.settled[0].status).toBe('failed');
  expect(h.settled[0].output).toContain('写范围越界：handoff-only.md');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.deliveryAudit).toMatchObject({
    status: 'failed', failureCode: 'write_scope_violation',
    changes: ['handoff-only.md', 'tracked.txt'],
    writeScope: { status: 'failed', violations: ['handoff-only.md'] },
  });
  // 单列留痕仍在（父会话复核看得见清单）；但不再因此放行。
  expect(entry.deliveryAudit?.observed_untracked).toEqual(['handoff-only.md']);
  // settlement：untracked 腿单列；outOfScopeFiles（tracked 腿）保持缺席。
  expect(entry.outOfScopeUntracked).toEqual(['handoff-only.md']);
  expect(entry.outOfScopeFiles).toBeUndefined();
});

test('G2 真实验证非零退出即 failed，保留输出且绝不采用 worker 自述', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-verify-data-');
  const h = makeHarness({ repo, dataDir, scripts: [async function* () {
    yield { type: 'message', text: '所有测试均已通过' };
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: '验证失败任务', workspace: {
      branch: 'agent/g2-verify', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: [],
        verificationCommands: [
          'node -e "console.log(\'before failure\'); console.error(\'deliberate failure\'); process.exit(7)"',
          'node -e "console.log(\'still recorded\')"',
        ],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'G2 验证失败收尾');

  expect(h.settled[0]).toMatchObject({ status: 'failed' });
  expect(h.settled[0].output).toContain('交付验证失败');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.deliveryAudit).toMatchObject({
    status: 'failed', failureCode: 'verification_failed',
  });
  const verification = entry.deliveryAudit?.verification ?? [];
  expect(contractVerification(verification)).toMatchObject([
    { exitCode: 7, timedOut: false, stdout: 'before failure\n', stderr: 'deliberate failure\n' },
    { exitCode: 0, stdout: 'still recorded\n' },
  ]);
  expectBuiltinWhitespace(verification);
});

test('gitignore 内 allowedPaths 的改动不进 WIP，无提交无报告命中回合提前结束检测', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-ignored-data-');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.env\ntmp/\n', 'utf8');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-m', 'ignore tmp');
  const h = makeHarness({ repo, dataDir, scripts: [async function* (options) {
    await mkdir(path.join(options!.cwd!, 'tmp'), { recursive: true });
    await writeFile(path.join(options!.cwd!, 'tmp', 'result.ts'), 'ignored delivery\n', 'utf8');
    expect(git(options!.cwd!, 'check-ignore', 'tmp/result.ts').trim()).toBe('tmp/result.ts');
    yield { type: 'done', exitCode: 0, text: null, sessionId: null };
  }] });
  const task = h.manager.assignTask({
    characterId: 'ch-1', prompt: 'ignored 目录内交付', workspace: {
      branch: 'agent/g2-ignored', retain: true,
      delivery: {
        allowedPaths: ['tmp'], forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(9)"'],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(() => h.settled.length === 1, 'ignored 目录任务收尾');

  expect(h.settled[0].status).toBe('failed');
  // 无暂存 ⇒ 无 WIP ⇒ head 停在基线，「回合提前结束」检测（以宿主 WIP 为证据）不再触发；
  // 任务仍按 verification_failed 正常失败留档。
  expect(h.settled[0].output).toContain('交付验证失败');
  expect(h.settled[0].output).not.toMatch(/^回合提前结束/);
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.deliveryAudit).toMatchObject({
    status: 'failed', failureCode: 'verification_failed',
    baseCommit: entry.baseCommit, headCommit: entry.baseCommit,
    changes: ['tmp/result.ts'], untrackedNotCommitted: ['tmp/result.ts'],
  });
  // 被忽略的交付不再被 -f 硬塞进快照：HEAD 停在基线，基线之后零提交；
  // 盘上文件仅留作现场（保留语义照旧），但提交树里绝不出现。
  expect(entry.headCommit).toBe(entry.baseCommit);
  expect(git(entry.directory, 'rev-list', '--count', `${entry.baseCommit}..HEAD`).trim()).toBe('0');
  await expect(readFile(path.join(entry.directory, 'tmp', 'result.ts'), 'utf8'))
    .resolves.toBe('ignored delivery\n');
});


test('G2 审批续段与首轮共用同一交付门', async () => {  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-g2-approval-data-');
  const planCharacter: CharacterView = {
    id: 'ch-plan', name: 'Plan', persona: '先出计划', level: 1, experience: 0,
    agentKind: 'claude-code', skinId: null, externalSessionId: null,
  };
  const h = makeHarness({
    repo, dataDir, characters: [planCharacter], scripts: [
      async function* () {
        yield { type: 'session', sessionId: 'g2-plan-session' };
        yield { type: 'message', text: '计划\nPLAN_WAIT\n' };
        yield { type: 'done', exitCode: 0, text: null, sessionId: 'g2-plan-session' };
      },
      async function* (options) {
        await writeFile(path.join(options!.cwd!, 'tracked.txt'), 'continuation violation\n', 'utf8');
        yield { type: 'done', exitCode: 0, text: null, sessionId: 'g2-plan-session' };
      },
    ],
  });
  const task = h.manager.assignTask({
    characterId: 'ch-plan', prompt: '审批后越界', workspace: {
      branch: 'agent/g2-approval', retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'], forbiddenPaths: ['tracked.txt'],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(
    () => h.store.getState().tasks?.[0]?.status === 'awaiting_approval',
    '等待计划审批',
  );
  expect(h.settled).toEqual([]);
  h.manager.approveTask(task.id);
  await waitFor(() => h.settled.length === 1, '审批续段 G2 收尾');
  expect(h.spawns).toHaveLength(2);
  expect(h.spawns[0]?.executionEnvironment).toEqual({
    dataDir: path.join(dataDir, 'task-workspaces', task.id, 'execution', 'data'),
    logDir: path.join(dataDir, 'task-workspaces', task.id, 'execution', 'logs'),
  });
  expect(h.spawns[1]?.executionEnvironment).toBe(h.spawns[0]?.executionEnvironment);
  expect(h.settled[0]).toMatchObject({ status: 'failed' });
  expect(h.settled[0].output).toContain('写范围越界：tracked.txt');
  expect(h.store.getState().tasks?.[0]?.status).toBe('failed');
});

test('running 补授权后首次交付审计与收尾快照使用合并后合同', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-running-grant-data-');
  const taskId = 'task_running_grant';
  const workspace = {
    baseRef: 'HEAD',
    branch: 'agent/running-grant',
    retain: true,
    delivery: {
      allowedPaths: ['tracked.txt'],
      forbiddenPaths: [],
      verificationCommands: ['node -e "process.exit(0)"'],
    },
  };
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({ taskId, sourceCwd: repo, workspace });
  const task: CharacterTask = {
    id: taskId,
    characterId: 'ch-1',
    prompt: '运行中补授权后首次收尾',
    status: 'running',
    createdAt: 1,
    startedAt: 2,
    endedAt: null,
    output: '',
    driver: 'external:mcp',
    workspace,
  };
  const store = createStore({ tasks: [task] });
  const authorization = createTaskPathAuthorizationService({
    dataDir,
    store,
    persistTask: () => undefined,
  });
  await mkdir(path.join(lease.cwd, 'reports/weak-model'), { recursive: true });
  await writeFile(path.join(lease.cwd, 'reports/weak-model/grant.md'), 'authorized\n', 'utf8');

  const granted = await authorization.authorize({
    taskId,
    allowedPaths: ['reports/weak-model'],
    reason: 'SPEC 漏授权报告目录',
    by: 'external:mcp',
  });
  expect(granted).toMatchObject({
    ok: true,
    taskStatus: 'running',
    addedPaths: ['reports/weak-model'],
    g2: null,
  });
  git(lease.cwd, 'add', 'reports/weak-model/grant.md');
  git(lease.cwd, 'commit', '-m', 'worker authorized delivery');

  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({
    status: 'passed',
    failureCode: null,
    audit: {
      changes: ['reports/weak-model/grant.md'],
      writeScope: {
        status: 'passed',
        allowedPaths: ['tracked.txt', 'reports/weak-model'],
        violations: [],
      },
    },
  });
  const audit = JSON.parse(await readFile(review!.auditPath, 'utf8')) as {
    status: string;
    writeScope: { allowedPaths: string[]; violations: string[] };
  };
  expect(audit).toMatchObject({
    status: 'passed',
    writeScope: {
      allowedPaths: ['tracked.txt', 'reports/weak-model'],
      violations: [],
    },
  });

  const settlement = await lease.settle({
    outcome: 'completed',
    sessionLog: '',
    allowedPaths: task.workspace!.delivery!.allowedPaths,
  });
  expect(settlement.outOfScopeFiles).toBeUndefined();
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('reports/weak-model/grant.md');
});

test('task_249：从登记处恢复同一个 active 租约；恢复后的 settle / reviewDelivery 仍幂等，不新建第二套 worktree', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-restore-data-');
  const rescueTaskArtifacts = createNodeTaskArtifactRescue({ dataDir });
  const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts });
  const lease = await lifecycle.prepare({
    taskId: 'task_restore',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/restore',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  const ref: TaskWorkspaceLeaseRef = {
    taskId: 'task_restore',
    directory: lease.cwd,
    branch: lease.branch,
    baseCommit: lease.baseCommit,
    executionEnvironment: lease.executionEnvironment,
  };

  // 模拟重启：新生命周期实例从登记处找回**同一个 active 租约**（不是再建一份 worktree）
  const restarted = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts });
  expect(typeof restarted.restore).toBe('function');
  const restored = await restarted.restore!(ref);
  expect(restored).not.toBeNull();
  expect(restored!.cwd).toBe(lease.cwd);
  expect(restored!.branch).toBe(lease.branch);
  expect(restored!.baseCommit).toBe(lease.baseCommit);
  expect(restored!.executionEnvironment).toEqual(lease.executionEnvironment);

  // 登记不一致 ⇒ 找不回（上层据此诚实失败，不换目录跑）
  expect(await restarted.restore!({ ...ref, branch: 'agent/other' })).toBeNull();
  expect(await restarted.restore!({ ...ref, baseCommit: 'deadbeef' })).toBeNull();
  expect(await restarted.restore!({ ...ref, taskId: 'task_missing' })).toBeNull();

  // 恢复出来的租约：reviewDelivery 幂等（同一份审计只写一次）
  const review = await restored!.reviewDelivery();
  expect(review?.status).toBe('passed');
  const reviewAgain = await restored!.reviewDelivery();
  expect(reviewAgain).toEqual(review);

  // settle 幂等：同一租约只收尾一次（终态不二次提交 / 不二次回收）
  const settled = await restored!.settle({ outcome: 'completed', sessionLog: '' });
  expect(settled.headCommit).toBeTruthy();
  const settledAgain = await restored!.settle({ outcome: 'completed', sessionLog: '' });
  expect(settledAgain).toEqual(settled);

  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({ taskId: 'task_restore', state: 'retained', outcome: 'completed' });
  // 租约已收尾 ⇒ 再也恢复不回来（不会有人在已回收的目录上续段）
  expect(await restarted.restore!(ref)).toBeNull();
});

test('收尾快照只提交 allowedPaths，已暂存的范围外交接产物也保留在工作区并单列', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-scope-snapshot-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_scope_snapshot',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/scope-snapshot',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'in scope\n', 'utf8');
  await writeFile(path.join(lease.cwd, 'task_222_r4_HANDOFF.md'), 'handoff only\n', 'utf8');
  git(lease.cwd, 'add', 'task_222_r4_HANDOFF.md');

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.outOfScopeFiles).toEqual(['task_222_r4_HANDOFF.md']);
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  expect(git(lease.cwd, 'ls-files', '--', 'task_222_r4_HANDOFF.md')).toBe('');
  await expect(readFile(path.join(lease.cwd, 'task_222_r4_HANDOFF.md'), 'utf8'))
    .resolves.toBe('handoff only\n');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_scope_snapshot', outcome: 'completed',
    outOfScopeFiles: ['task_222_r4_HANDOFF.md'],
  });
});

test('不存在的派生 allowedPaths 不炸收尾，零改动规格保留且范围内改动形成 WIP', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-pathspec-prune-data-');
  const lockObserved = deferred();
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => {
      if (line.includes('收尾快照遇到 index.lock')) lockObserved.release();
    },
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_prune',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-prune',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt', '.worktreeinclude', 'reports/__tests__'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  expect(existsSync(path.join(lease.cwd, 'reports/__tests__'))).toBe(false);
  expect(git(lease.cwd, 'ls-files', '--', 'reports/__tests__')).toBe('');
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'in scope\n', 'utf8');
  const indexLock = path.resolve(lease.cwd, git(lease.cwd, 'rev-parse', '--git-path', 'index').trim());
  await writeFile(`${indexLock}.lock`, 'held by another process\n', 'utf8');

  const settling = lease.settle({ outcome: 'completed', sessionLog: '' });
  await lockObserved.promise;
  await rm(`${indexLock}.lock`, { force: true });
  const settlement = await settling;

  expect(settlement.error).toBeUndefined();
  expect(settlement.headCommit).not.toBe(lease.baseCommit);
  expect(settlement.wipSnapshot).toEqual({ indexLockRetries: 1, indexLockWaitMs: 500 });
  expect(settlement.outOfScopeFiles).toBeUndefined();
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_prune', outcome: 'completed', headCommit: settlement.headCommit,
    wipSnapshot: { indexLockRetries: 1, indexLockWaitMs: 500 },
  });
  expect(entry.outOfScopeFiles).toBeUndefined();
});

test('allowedPaths 全剪空时不产生 WIP，已暂存范围外文件保留并单列', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-pathspec-empty-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_empty',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-empty',
      retain: true,
      delivery: {
        allowedPaths: ['reports/__tests__'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  expect(existsSync(path.join(lease.cwd, 'reports/__tests__'))).toBe(false);
  expect(git(lease.cwd, 'ls-files', '--', 'reports/__tests__')).toBe('');
  await writeFile(path.join(lease.cwd, 'outside-scope.txt'), 'handoff only\n', 'utf8');
  git(lease.cwd, 'add', 'outside-scope.txt');

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.headCommit).toBe(lease.baseCommit);
  expect(settlement.outOfScopeFiles).toEqual(['outside-scope.txt']);
  expect(git(lease.cwd, 'ls-tree', '--name-only', 'HEAD', '--', 'outside-scope.txt')).toBe('');
  expect(git(lease.cwd, 'ls-files', '--', 'outside-scope.txt')).toBe('');
  await expect(readFile(path.join(lease.cwd, 'outside-scope.txt'), 'utf8'))
    .resolves.toBe('handoff only\n');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_empty', outcome: 'completed', headCommit: lease.baseCommit,
    outOfScopeFiles: ['outside-scope.txt'],
  });
});

test('index.lock 占用时有界重试，锁消失后 WIP 接在 worker 已有提交之后且记录等待', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-lock-retry-data-');
  const lockObserved = deferred();
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line) => {
      if (line.includes('收尾快照遇到 index.lock')) lockObserved.release();
    },
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_lock_retry', sourceCwd: repo,
    workspace: { branch: 'agent/lock-retry', retain: true },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'worker committed\n', 'utf8');
  git(lease.cwd, 'add', 'tracked.txt');
  git(lease.cwd, 'commit', '-m', 'worker implementation');
  const workerCommit = git(lease.cwd, 'rev-parse', 'HEAD').trim();
  await writeFile(path.join(lease.cwd, 'wip.txt'), 'host snapshot\n', 'utf8');
  const indexLock = path.resolve(lease.cwd, git(lease.cwd, 'rev-parse', '--git-path', 'index').trim());
  await writeFile(`${indexLock}.lock`, 'held by another process\n', 'utf8');

  const settling = lease.settle({ outcome: 'completed', sessionLog: '' });
  await lockObserved.promise;
  await rm(`${indexLock}.lock`, { force: true });
  const settlement = await settling;

  expect(settlement.error).toBeUndefined();
  expect(settlement.wipSnapshot).toEqual({ indexLockRetries: 1, indexLockWaitMs: 500 });
  expect(git(lease.cwd, 'rev-parse', 'HEAD^').trim()).toBe(workerCommit);
  expect(git(lease.cwd, 'show', '--format=%s', '--no-patch', 'HEAD').trim())
    .toBe('chore(stratix): WIP task_lock_retry');
  expect(git(lease.cwd, 'show', '--format=%s', '--no-patch', 'HEAD^').trim())
    .toBe('worker implementation');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    headCommit: settlement.headCommit,
    wipSnapshot: { indexLockRetries: 1, indexLockWaitMs: 500 },
  });
});

test('WIP 快照剥离 .gitignore 覆盖路径：软链/散文件不进册，正常改动同批照旧入册', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-ignore-strip-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_ignore_strip',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/ignore-strip',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt', 'src', 'notes'],
        forbiddenPaths: [],
        verificationCommands: [],
      },
    },
  });

  // 复刻事故现场：prepare 自动搭好的 task-engine 软链 + 一份被忽略的散文件。
  const engineLink = path.join(lease.cwd, 'src/node_modules/@stratix-rts/task-engine');
  expect((await lstat(engineLink)).isSymbolicLink()).toBe(true);
  expect(await readlink(engineLink)).toBe('../../../packages/task-engine');
  await writeFile(path.join(lease.cwd, 'src/node_modules/stray.txt'), 'ignored stray\n', 'utf8');
  expect(git(lease.cwd, 'check-ignore', 'src/node_modules/stray.txt').trim())
    .toBe('src/node_modules/stray.txt');
  // 正常交付物：已跟踪文件改动 + 未跟踪新文件（未被忽略）。
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'worker change\n', 'utf8');
  await mkdir(path.join(lease.cwd, 'notes'), { recursive: true });
  await writeFile(path.join(lease.cwd, 'notes/new.md'), 'legit delivery\n', 'utf8');

  const settlement = await lease.settle({
    outcome: 'completed', sessionLog: '', allowedPaths: ['tracked.txt', 'src', 'notes'],
  });
  expect(settlement.outOfScopeFiles).toBeUndefined();

  const committed = git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')
    .split('\n').filter((line) => line.length > 0).sort();
  expect(committed).toEqual(['notes/new.md', 'tracked.txt']);
  expect(committed.join('\n')).not.toContain('node_modules');
  expect(git(lease.cwd, 'rev-parse', 'HEAD^').trim()).toBe(lease.baseCommit);
  // 现场保留语义照旧：被忽略路径仍留在盘上，只是不再进快照。
  await expect(readFile(path.join(lease.cwd, 'src/node_modules/stray.txt'), 'utf8'))
    .resolves.toBe('ignored stray\n');
  expect((await lstat(engineLink)).isSymbolicLink()).toBe(true);
});

/**
 * 收尾证据收集的 pathspec 空匹配守卫（事故 task_1797352807368_57，2026-12-16 01:05）。
 *
 * 事故形状：worker 按增量纪律把含删除的改动全部提交（收尾时树净、head=worker commit），
 * 收尾快照的 `diff --name-only <base> -- <scope>` 对 base 求差 ⇒ **已提交的删除路径**也在
 * trackedUpdates 里；`git add -u -- <该路径>` 对「盘上没有、索引里也没有」的 pathspec 直接
 * fatal（致命错误：路径规格 '…' 未匹配任何文件）⇒ 收尾 catch ⇒ 工作区转保留 ⇒ 任务判
 * failed(delivery_evidence_incomplete) ⇒ 编组任务被连带 cancelled。
 *
 * 四象限各一例：① 已提交的删除路径 ② 未提交的删除 ③ 已提交的修改 ④ 未跟踪新文件。
 */
test('象限①：改动已提交且含删除路径（复现事故形状）⇒ 收尾成功、证据齐、任务不再误判', async () => {
  const repo = await makeRepo();
  // 事故形状的前提：base 里就有这些文件，worker 随后把其中一个提交删除。
  await mkdir(path.join(repo, 'src/core/task/__tests__'), { recursive: true });
  await writeFile(path.join(repo, 'src/core/task/__tests__/queue-reason.test.ts'), 'base\n', 'utf8');
  await writeFile(path.join(repo, 'src/core/task/keep.ts'), 'base keep\n', 'utf8');
  git(repo, 'add', 'src/core/task');
  git(repo, 'commit', '-m', 'base has task tests');
  const dataDir = await tempDir('stratix-worktree-pathspec-guard-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_guard',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-guard',
      retain: true,
      delivery: {
        allowedPaths: ['src/core/task', 'tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  // worker：删一个文件（提交删除）+ 改一个文件（提交修改），收尾时树净。
  git(lease.cwd, 'rm', '-q', 'src/core/task/__tests__/queue-reason.test.ts');
  await writeFile(path.join(lease.cwd, 'src/core/task/keep.ts'), 'worker keep\n', 'utf8');
  git(lease.cwd, 'add', 'src/core/task/keep.ts');
  git(lease.cwd, 'commit', '-m', 'worker moved task tests');
  const workerCommit = git(lease.cwd, 'rev-parse', 'HEAD').trim();
  // 树净（宿主搭的 node_modules 软链不算改动）。
  expect(git(lease.cwd, 'status', '--porcelain')
    .split('\n').filter((line) => line.length > 0 && !line.includes('node_modules'))).toEqual([]);

  // 先过 G2 交付门（事故链里正是这一步之后收尾炸掉，任务被判 failed）。
  const review = await lease.reviewDelivery();
  expect(review).toMatchObject({ status: 'passed', failureCode: null });

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  // 修后：不再有 pathspec fatal ⇒ 收尾成功、证据齐、任务不被误判为 failed。
  expect(settlement.error).toBeUndefined();
  expect(settlement.artifactDirectory).toBeTruthy();
  expect(settlement.outOfScopeFiles).toBeUndefined();
  expect(settlement.headCommit).toBe(workerCommit); // 无多余 WIP（改动已全部提交）
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_guard', state: 'retained', outcome: 'completed', headCommit: workerCommit,
  });
  expect(entry.error).toBeUndefined();
  await expect(readFile(path.join(settlement.artifactDirectory!, 'commit.txt'), 'utf8'))
    .resolves.toContain(workerCommit);
});

test('象限②：删除未提交（盘上没有、索引还在）⇒ WIP 提交里确实 stage 了删除', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-pathspec-guard-delete-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_guard_delete',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-guard-delete',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  // 只删盘上的文件，索引里还登记着 ⇒ 未提交的删除。
  await rm(path.join(lease.cwd, 'tracked.txt'));
  expect(git(lease.cwd, 'ls-files', '--', 'tracked.txt')).toBe('tracked.txt\n');

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.headCommit).not.toBe(lease.baseCommit);
  // add -u 是把删除 stage 进 WIP 的唯一途径 ⇒ WIP 提交里必须有这条删除。
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-status', '-r', 'HEAD').trim())
    .toBe('D\ttracked.txt');
  expect(git(lease.cwd, 'ls-files', '--', 'tracked.txt')).toBe('');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_guard_delete', state: 'retained', outcome: 'completed',
  });
});

test('象限③：修改已提交、路径仍在 ⇒ 收尾成功、无多余 WIP', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-pathspec-guard-commit-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_guard_commit',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-guard-commit',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'worker committed\n', 'utf8');
  git(lease.cwd, 'add', 'tracked.txt');
  git(lease.cwd, 'commit', '-m', 'worker implementation');
  const workerCommit = git(lease.cwd, 'rev-parse', 'HEAD').trim();

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.headCommit).toBe(workerCommit); // 改动已提交 ⇒ 不该再补一笔 WIP
  expect(git(lease.cwd, 'rev-list', '--count', 'HEAD').trim()).toBe('2'); // base + worker commit
  expect(git(lease.cwd, 'status', '--porcelain')
    .split('\n').filter((line) => line.length > 0 && !line.includes('node_modules'))).toEqual([]);
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_guard_commit', state: 'retained', outcome: 'completed',
  });
});

test('象限④：未跟踪新文件 ⇒ 照常 add 入册（回归钉子）', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-pathspec-guard-new-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_pathspec_guard_new',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/pathspec-guard-new',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt', 'notes'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await mkdir(path.join(lease.cwd, 'notes'), { recursive: true });
  await writeFile(path.join(lease.cwd, 'notes/new.md'), 'legit delivery\n', 'utf8');

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(settlement.headCommit).not.toBe(lease.baseCommit);
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('notes/new.md');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_pathspec_guard_new', state: 'retained', outcome: 'completed',
  });
});

test('脚手架临时目录（@since task_1797609965342_7）：收尾自动清空，不入 WIP 也不入现场保存', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-worktree-scratch-cleanup-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_scratch_cleanup',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/scratch-cleanup',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'legit delivery\n', 'utf8');
  await mkdir(path.join(lease.cwd, '.stratix-scratch'), { recursive: true });
  await writeFile(path.join(lease.cwd, '.stratix-scratch/run.log'), 'scaffold\n', 'utf8');

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(existsSync(path.join(lease.cwd, '.stratix-scratch'))).toBe(false);
  // WIP 快照只含合同内成果，scratch 不入册。
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry).toMatchObject({
    taskId: 'task_scratch_cleanup', state: 'retained', outcome: 'completed',
  });
});

// ── 已知副产物豁免恢复（@since task_1798322048567_1）──────────────────────────
// 复演 task_1798310733147_64：验收链 pretypecheck→sync:dev-fallback 自动改写
// scripts/repo-split/dev-fallback-manifest.json（worldRoot 相对形态 + sourceBlob
// 漂移），该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等父会话裁决。
// 合同登记 sideEffectExemptPaths ⇒ 收尾在写范围审计 / WIP 快照之前把命中条目
// 恢复登记基点形态（checkout 优先、锁场景内容级兜底），不进交付 diff 与快照。
// 夹具纪律：副产物必须是基线里已跟踪的文件（真实形态：sync:dev-fallback 改写的是
// 仓库里本来就有的 manifest）—— untracked 新副产物不在恢复面射程（见恢复函数注释）。

const SIDE_EFFECT_PATH = 'scripts/repo-split/dev-fallback-manifest.json';

/** 基线种入已跟踪的副产物文件（父会话仓库形态），返回带它的 repo。 */
async function makeRepoWithSideEffectFile(): Promise<string> {
  const repo = await makeRepo();
  await mkdir(path.join(repo, 'scripts', 'repo-split'), { recursive: true });
  await writeFile(path.join(repo, SIDE_EFFECT_PATH), 'base\n', 'utf8');
  git(repo, 'add', SIDE_EFFECT_PATH);
  git(repo, 'commit', '-m', 'parent seeds dev-fallback-manifest');
  return repo;
}

test('task_1798322048567_1：副产物豁免声明 ⇒ 收尾恢复基点，快照/diff 不含该文件且留痕', async () => {
  const repo = await makeRepoWithSideEffectFile();
  const dataDir = await tempDir('stratix-side-effect-exempt-data-');
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line: string) => logs.push(line),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_side_effect_exempt',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/side-effect-exempt',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
        sideEffectExemptPaths: [SIDE_EFFECT_PATH],
      },
    },
  });
  // 任务期动作腿：① 合同内交付（tracked.txt 改写）；② 副产物改写（tracked、
  // 不在写范围、在豁免登记内 ⇒ checkout 腿恢复）。
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'real delivery\n', 'utf8');
  await writeFile(
    path.join(lease.cwd, SIDE_EFFECT_PATH),
    '{"worldRoot":"../world","sourceBlob":"drifted"}\n',
    'utf8',
  );

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  // 副产物已恢复基点形态（task_64 停机裁决点不再出现）。
  expect(await readFile(path.join(lease.cwd, SIDE_EFFECT_PATH), 'utf8')).toBe('base\n');
  // WIP 快照只含合同内交付：快照 diff 不含副产物。
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  // 收尾登记留痕：确有恢复才写键（形状不变纪律）。
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.sideEffectRestored).toEqual([
    { path: SIDE_EFFECT_PATH, method: 'checkout' },
  ]);
  // 恢复动作留了日志（「试锋」实证位）。
  expect(logs.some((line) => line.includes('副产物豁免命中'))).toBe(true);
});

test('task_1798322048567_1：未声明豁免 ⇒ 行为逐字不变（副产物照旧进快照，无留痕键）', async () => {
  const repo = await makeRepoWithSideEffectFile();
  const dataDir = await tempDir('stratix-side-effect-baseline-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_side_effect_baseline',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/side-effect-baseline',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'real delivery\n', 'utf8');
  await writeFile(
    path.join(lease.cwd, SIDE_EFFECT_PATH),
    '{"worldRoot":"../world","sourceBlob":"drifted"}\n',
    'utf8',
  );

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  // 未声明豁免 ⇒ 既有行为逐字节：已跟踪的范围外改动单列 outOfScopeFiles、
  // 不进自动 WIP（快照只含 allowedPaths 内交付），工作树内容维持 worker 离场形态。
  expect(settlement.outOfScopeFiles).toEqual([SIDE_EFFECT_PATH]);
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  expect(await readFile(path.join(lease.cwd, SIDE_EFFECT_PATH), 'utf8'))
    .toBe('{"worldRoot":"../world","sourceBlob":"drifted"}\n');
  // 未声明 ⇒ 留痕键永不出现（回执形状逐字不变）。
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.outOfScopeFiles).toEqual([SIDE_EFFECT_PATH]);
  expect('sideEffectRestored' in entry).toBe(false);
});

test('task_1798322048567_1：checkout 被锁 ⇒ 内容级兜底恢复基点（task_64 同款先例）', async () => {
  const repo = await makeRepoWithSideEffectFile();
  const dataDir = await tempDir('stratix-side-effect-content-data-');
  const logs: string[] = [];
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    logger: (line: string) => logs.push(line),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_side_effect_content',
    sourceCwd: repo,
    workspace: {
      branch: 'agent/side-effect-content',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
        sideEffectExemptPaths: [SIDE_EFFECT_PATH],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'real delivery\n', 'utf8');
  await writeFile(
    path.join(lease.cwd, SIDE_EFFECT_PATH),
    '{"worldRoot":"../world","sourceBlob":"drifted"}\n',
    'utf8',
  );
  // 顶掉 checkout：共享检出的 index.lock 被占（task_64 实证 EROFS 同形）——
  // 直接对恢复函数喂一把假锁；恢复动作内部换内容级兜底（git show <base>:<path>
  // 是只读命令，不吃 index.lock ⇒ 基点内容照样写回文件本体）。
  // 锁要落在 lease.cwd 自己的索引上（worktree 各有一份 index，不在主仓 .git 根）。
  const indexLock = path.resolve(lease.cwd, git(lease.cwd, 'rev-parse', '--git-path', 'index').trim());
  await writeFile(`${indexLock}.lock`, 'held by another process\n', 'utf8');
  try {
    const outcomes = await restoreSideEffectExemptTargets({
      directory: lease.cwd,
      baseCommit: lease.baseCommit,
      exemptPaths: [SIDE_EFFECT_PATH],
      logger: (line) => logs.push(line),
    });
    expect(outcomes).toEqual([{ path: SIDE_EFFECT_PATH, method: 'content' }]);
    expect(await readFile(path.join(lease.cwd, SIDE_EFFECT_PATH), 'utf8')).toBe('base\n');
    expect(logs.some((line) => line.includes('内容级恢复基点'))).toBe(true);
  } finally {
    await rm(`${indexLock}.lock`, { force: true });
  }
});

test('task_1798322048567_1：误暂存的新副产物 ⇒ 摘出索引并删盘，不进快照', async () => {
  const repo = await makeRepo();
  const dataDir = await tempDir('stratix-side-effect-untracked-data-');
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId: 'task_side_effect_untracked',
    sourceCwd: repo,
    workspace: {
      baseRef: 'HEAD',
      branch: 'agent/side-effect-untracked',
      retain: true,
      delivery: {
        allowedPaths: ['tracked.txt'],
        forbiddenPaths: [],
        verificationCommands: ['node -e "process.exit(0)"'],
        sideEffectExemptPaths: [SIDE_EFFECT_PATH],
      },
    },
  });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'real delivery\n', 'utf8');
  await mkdir(path.join(lease.cwd, 'scripts', 'repo-split'), { recursive: true });
  await writeFile(
    path.join(lease.cwd, SIDE_EFFECT_PATH),
    '{"generated":"runtime artifact"}\n',
    'utf8',
  );
  // 模拟「新副产物被误暂存」：git add 后删掉工作树文件 —— 索引态 A、基点无此文件，
  // 普通 checkout 无法恢复（基点没有它可恢复），必须摘索引 + 删盘。
  git(lease.cwd, 'add', SIDE_EFFECT_PATH);
  await rm(path.join(lease.cwd, SIDE_EFFECT_PATH), { force: true });

  const settlement = await lease.settle({ outcome: 'completed', sessionLog: '' });

  expect(settlement.error).toBeUndefined();
  expect(existsSync(path.join(lease.cwd, SIDE_EFFECT_PATH))).toBe(false);
  expect(git(lease.cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim())
    .toBe('tracked.txt');
  const [entry] = await readTaskWorkspaceRegistry(dataDir);
  expect(entry.sideEffectRestored).toEqual([
    { path: SIDE_EFFECT_PATH, method: 'untracked-new' },
  ]);
});
