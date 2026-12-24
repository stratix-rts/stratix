import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskStatus } from '../../core/types';
import type { TaskArtifactRescue } from '../services/task-artifact-rescue';
import {
  createNodeTaskWorkspaceLifecycle,
  DEFAULT_WORKSPACE_GC_CONFIG,
  gcTaskWorkspaces,
  probeBranchAvailability,
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../services/task-workspace-lifecycle-node';

const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const temps: string[] = [];
let dataDir: string;

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function registryEntry(
  taskId: string,
  patch: Partial<TaskWorkspaceRegistryEntry> = {},
): TaskWorkspaceRegistryEntry {
  return {
    taskId,
    sourceRoot: '/unused',
    directory: path.join(dataDir, 'task-workspaces', taskId, 'worktree'),
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base-commit',
    retainRequested: true,
    state: 'retained',
    createdAt: new Date(NOW - 8 * DAY_MS).toISOString(),
    endedAt: new Date(NOW - 7 * DAY_MS).toISOString(),
    outcome: 'completed',
    ...patch,
  };
}

async function writeRegistry(entries: readonly TaskWorkspaceRegistryEntry[]): Promise<void> {
  const root = path.join(dataDir, 'task-workspaces');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(
    path.join(root, 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: entries }, null, 2)}\n`,
    'utf8',
  );
}

async function putWorkspace(entry: TaskWorkspaceRegistryEntry, bytes = 32): Promise<void> {
  await fs.mkdir(entry.directory, { recursive: true });
  await fs.writeFile(path.join(entry.directory, 'payload.bin'), Buffer.alloc(bytes));
}

async function writeConfig(config: unknown): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'workspace-gc.json'),
    typeof config === 'string' ? config : JSON.stringify(config),
    'utf8',
  );
}

function statusesFor(
  entries: readonly TaskWorkspaceRegistryEntry[],
  status: TaskStatus = 'completed',
): (taskId: string) => TaskStatus | undefined {
  const statuses = new Map(entries.map((entry) => [entry.taskId, status]));
  return (taskId) => statuses.get(taskId);
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-gc-repo-');
  await git(repo, ['init', '-q']);
  await git(repo, ['config', 'user.name', 'GC Test']);
  await git(repo, ['config', 'user.email', 'gc-test@example.invalid']);
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await git(repo, ['add', 'tracked.txt']);
  await git(repo, ['commit', '-q', '-m', 'base']);
  return repo;
}

beforeEach(async () => {
  dataDir = await tempDir('stratix-workspace-gc-');
});

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('gcTaskWorkspaces', () => {
  it('终态且超期 ⇒ 即使低于容量上限也删目录、迁移登记并保留 execution', async () => {
    const entry = registryEntry('task_expired');
    await putWorkspace(entry);
    await writeRegistry([entry]);
    const executionLog = path.join(dataDir, 'task-workspaces', entry.taskId, 'execution', 'logs', 'run.log');
    await fs.mkdir(path.dirname(executionLog), { recursive: true });
    await fs.writeFile(executionLog, '保留执行现场', 'utf8');

    const result = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: statusesFor([entry]),
      now: () => NOW,
    });

    expect(result.config).toEqual(DEFAULT_WORKSPACE_GC_CONFIG);
    expect(result.deleted).toEqual([expect.objectContaining({
      taskId: entry.taskId,
      reason: 'expired',
      registryUpdated: true,
    })]);
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(executionLog, 'utf8')).resolves.toBe('保留执行现场');
    expect((await readTaskWorkspaceRegistry(dataDir))[0]).toMatchObject({
      taskId: entry.taskId,
      branch: entry.branch,
      state: 'reclaimed',
    });
  });

  it('活跃租约 ⇒ 超期也跳过，目录与登记不动', async () => {
    const entry = registryEntry('task_leased');
    await putWorkspace(entry);
    await writeRegistry([entry]);

    const logs: string[] = [];
    const result = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: statusesFor([entry]),
      hasActiveLease: (taskId) => taskId === entry.taskId,
      logger: (line) => logs.push(line),
      now: () => NOW,
    });

    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({
      taskId: entry.taskId,
      reason: 'active_lease',
    })]);
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
    expect(logs.some((line) => line.includes(entry.taskId) && line.includes('active_lease'))).toBe(true);
  });

  it.each<TaskStatus>(['running', 'queued', 'awaiting_approval'])(
    '非终态 %s ⇒ 跳过，不凭登记 outcome 猜测可删',
    async (status) => {
      const entry = registryEntry(`task_${status}`);
      await putWorkspace(entry);
      await writeRegistry([entry]);

      const result = await gcTaskWorkspaces({
        dataDir,
        getTaskStatus: statusesFor([entry], status),
        now: () => NOW,
      });

      expect(result.deleted).toEqual([]);
      expect(result.skipped).toEqual([expect.objectContaining({
        taskId: entry.taskId,
        reason: 'task_not_terminal',
        detail: status,
      })]);
      await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    },
  );

  it('容量超标 ⇒ 未超期项也按最老优先回收到上限以内', async () => {
    const entries = [
      registryEntry('task_oldest', { createdAt: new Date(NOW - 3 * DAY_MS).toISOString() }),
      registryEntry('task_middle', { createdAt: new Date(NOW - 2 * DAY_MS).toISOString() }),
      registryEntry('task_newest', { createdAt: new Date(NOW - DAY_MS).toISOString() }),
    ];
    for (const entry of entries) await putWorkspace(entry, 1024);
    await writeRegistry(entries);
    await writeConfig({ retainDays: 7, maxTotalGb: 1536 / 1024 ** 3 });

    const result = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: statusesFor(entries),
      now: () => NOW,
    });

    expect(result.initialTotalBytes).toBe(3072);
    expect(result.finalTotalBytes).toBe(1024);
    expect(result.deleted.map((item) => item.taskId)).toEqual(['task_oldest', 'task_middle']);
    expect(result.deleted.map((item) => item.reason)).toEqual(['capacity', 'capacity']);
    expect(result.skipped).toEqual([expect.objectContaining({
      taskId: 'task_newest',
      reason: 'within_retention_and_capacity',
    })]);
    expect((await readTaskWorkspaceRegistry(dataDir)).map((item) => item.state)).toEqual([
      'reclaimed', 'reclaimed', 'retained',
    ]);
    await expect(fs.stat(entries[2]!.directory)).resolves.toBeTruthy();
  });

  it('重复 GC 幂等：reclaimed 不重复删、不重复计数', async () => {
    const entry = registryEntry('task_idempotent');
    await putWorkspace(entry);
    await writeRegistry([entry]);
    const input = {
      dataDir,
      getTaskStatus: statusesFor([entry]),
      now: () => NOW,
    };

    const first = await gcTaskWorkspaces(input);
    const second = await gcTaskWorkspaces(input);

    expect(first.deleted).toHaveLength(1);
    expect(second.deleted).toEqual([]);
    expect(second.reclaimedBytes).toBe(0);
    expect(second.skipped).toEqual([expect.objectContaining({
      taskId: entry.taskId,
      reason: 'already_reclaimed',
    })]);
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('reclaimed');
  });

  it.each([
    '{ bad json',
    '{"retainDays":1}',
    '{"retainDays":-1,"maxTotalGb":50}',
  ])('坏配置或缺字段 %s ⇒ 整份降级缺省且每次只告警一次', async (raw) => {
    await writeRegistry([]);
    await writeConfig(raw);
    const logs: string[] = [];

    const result = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: () => undefined,
      logger: (line) => logs.push(line),
      now: () => NOW,
    });

    expect(result.config).toEqual(DEFAULT_WORKSPACE_GC_CONFIG);
    expect(logs.filter((line) => line.includes('降级为缺省配置'))).toHaveLength(1);
  });

  it('返修窗口配置：可覆盖；老配置缺这个字段 ⇒ 用缺省 24h（不整份降级）；坏值 ⇒ 用缺省', async () => {
    await writeRegistry([]);

    // ① 配置覆盖生效。
    await writeConfig({ retainDays: 7, maxTotalGb: 50, reworkWindowHours: 6 });
    const overridden = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: () => undefined,
      now: () => NOW,
    });
    expect(overridden.config.reworkWindowHours).toBe(6);

    // ② 老配置（没有这个字段）⇒ 缺省 24h；retainDays / maxTotalGb 照旧生效（不整份降级）。
    await writeConfig({ retainDays: 3, maxTotalGb: 20 });
    const legacy = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: () => undefined,
      now: () => NOW,
    });
    expect(legacy.config).toEqual({ retainDays: 3, maxTotalGb: 20, reworkWindowHours: 24 });

    // ③ 坏值（负数）⇒ 用缺省 24h，其余字段照旧。
    await writeConfig({ retainDays: 3, maxTotalGb: 20, reworkWindowHours: -1 });
    const broken = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: () => undefined,
      now: () => NOW,
    });
    expect(broken.config).toEqual({ retainDays: 3, maxTotalGb: 20, reworkWindowHours: 24 });
  });

  it('目录缺失 ⇒ 保持 degraded 跳过路径，登记不伪造 reclaimed', async () => {
    const entry = registryEntry('task_missing');
    await writeRegistry([entry]);

    const result = await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: statusesFor([entry]),
      now: () => NOW,
    });

    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({
      taskId: entry.taskId,
      reason: 'directory_missing',
    })]);
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
  });

  it('GC 保留分支；同分支新 assign 接回旧 HEAD 并登记新工作区路径', async () => {
    const repo = await makeRepo();
    const rescueTaskArtifacts: TaskArtifactRescue = async (input) => ({
      directory: path.join(dataDir, 'task-artifacts', input.taskId),
      changes: 0,
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts });
    const first = await lifecycle.prepare({
      taskId: 'task_before_gc',
      sourceCwd: repo,
      workspace: { branch: 'stratix/reclaim_me', retain: true },
    });
    const settled = await first.settle({ outcome: 'completed', sessionLog: '' });
    const beforeGc = await readTaskWorkspaceRegistry(dataDir);
    await gcTaskWorkspaces({
      dataDir,
      getTaskStatus: statusesFor(beforeGc),
      now: () => Date.now() + 8 * DAY_MS,
    });

    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('reclaimed');
    expect(await git(repo, ['rev-parse', 'stratix/reclaim_me'])).toBe(settled.headCommit);
    const probe = await probeBranchAvailability({
      sourceCwd: repo,
      branch: 'stratix/reclaim_me',
      dataDir,
    });
    expect(probe).toMatchObject({ available: true, occupiedByTaskState: 'reclaimed', reason: null });

    const second = await lifecycle.prepare({
      taskId: 'task_after_gc',
      sourceCwd: repo,
      workspace: { branch: 'stratix/reclaim_me', retain: true },
    });

    expect(second.baseCommit).toBe(settled.headCommit);
    expect(await git(second.cwd, ['branch', '--show-current'])).toBe('stratix/reclaim_me');
    expect(await git(second.cwd, ['rev-parse', 'HEAD'])).toBe(settled.headCommit);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_before_gc')).toMatchObject({
      state: 'reclaimed',
      directory: first.cwd,
    });
    expect(registry.find((item) => item.taskId === 'task_after_gc')).toMatchObject({
      state: 'active',
      directory: path.join(dataDir, 'task-workspaces', 'task_after_gc', 'worktree'),
      baseRef: 'stratix/reclaim_me',
      baseCommit: settled.headCommit,
    });
  });
});
