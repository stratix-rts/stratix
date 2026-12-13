import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { createStore } from '../../core/store';
import { ensureCharacterTasksTable, upsertTask } from '../services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../services/task-result-node';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../services/task-workspace-lifecycle-node';

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-registry-cache-'));
  temps.push(directory);
  return directory;
}

function entry(taskId: string, dataDir: string): TaskWorkspaceRegistryEntry {
  return {
    taskId,
    sourceRoot: '/unused',
    directory: path.join(dataDir, 'task-workspaces', taskId, 'worktree'),
    branch: `stratix/${taskId}`,
    baseRef: 'HEAD',
    baseCommit: 'base-commit',
    retainRequested: true,
    state: 'retained',
    createdAt: '2026-12-13T00:00:00.000Z',
  };
}

async function writeRegistry(
  dataDir: string,
  tasks: readonly TaskWorkspaceRegistryEntry[],
): Promise<string> {
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  await fs.writeFile(registryPath, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`, 'utf8');
  return registryPath;
}

function registryReads(spy: jest.SpyInstance, registryPath: string): number {
  return spy.mock.calls.filter(([target]) => target === registryPath).length;
}

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

test('registry 冷启动并发只读一次，mtime+size 变化后重新解析', async () => {
  const dataDir = await tempDir();
  const registryPath = await writeRegistry(dataDir, [entry('task_a', dataDir)]);
  const readFile = jest.spyOn(fs, 'readFile');

  const [first, concurrent] = await Promise.all([
    readTaskWorkspaceRegistry(dataDir),
    readTaskWorkspaceRegistry(dataDir),
  ]);
  expect(first.map((item) => item.taskId)).toEqual(['task_a']);
  expect(concurrent).toBe(first);
  expect(registryReads(readFile, registryPath)).toBe(1);

  await readTaskWorkspaceRegistry(dataDir);
  expect(registryReads(readFile, registryPath)).toBe(1);

  await writeRegistry(dataDir, [entry('task_a', dataDir), entry('task_b', dataDir)]);
  expect((await readTaskWorkspaceRegistry(dataDir)).map((item) => item.taskId)).toEqual(['task_a', 'task_b']);
  expect(registryReads(readFile, registryPath)).toBe(2);
});

test('结果列表一页 N 条只读一次 registry，同进程后续列表命中缓存', async () => {
  const dataDir = await tempDir();
  const registryPath = await writeRegistry(dataDir, []);
  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  for (let index = 0; index < 8; index += 1) {
    upsertTask(db, {
      id: `task_${index}`,
      characterId: 'ch_1',
      prompt: `prompt ${index}`,
      status: 'completed',
      output: 'done',
      createdAt: index + 1,
      startedAt: index + 1,
      endedAt: index + 2,
      instanceId: 'wsp_a',
    });
  }
  const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const readFile = jest.spyOn(fs, 'readFile');
  try {
    const page = await service.list({ view: 'done', limit: 20 });
    expect(page.tasks).toHaveLength(8);
    expect(registryReads(readFile, registryPath)).toBe(1);

    await service.list({ view: 'done', limit: 20 });
    expect(registryReads(readFile, registryPath)).toBe(1);
  } finally {
    db.close();
  }
});
