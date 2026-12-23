/**
 * 集成验收：角色任务失败时保存工作区现场。
 * 使用真实临时 git 仓库 + 真实 Node git/fs 实现；transport 只模拟超时 / 成功事件。
 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createSessionManager } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import { createServiceTaskExecution } from '../../stratix-gateway/service/task-execution';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import type { TaskArtifactRescue } from '../services/task-artifact-rescue';
import {
  taskErrorText,
  TASK_MSG_NOT_INSTALLED,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/**
 * 探测器**已就这一条出过结论**、结论是「没装」（@since task_1798035212011_3）。
 * why 要显式区分：快照里**没有**这一条 ≠「没装」—— 那只是探测器还没轮到它。
 */
const detectedClaudeMissing: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: false,
  status: 'not-installed',
  version: null,
  path: null,
};

const temps: string[] = [];
const stops: Array<() => void> = [];
let idSeq = 0;

async function tempDir(prefix: string, base: string = os.tmpdir()): Promise<string> {
  const dir = await mkdtemp(path.join(base, prefix));
  temps.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

async function makeGitRepo(): Promise<string> {
  const cwd = await tempDir('stratix-rescue-repo-');
  git(cwd, 'init');
  git(cwd, 'config', 'user.email', 'rescue-test@example.invalid');
  git(cwd, 'config', 'user.name', 'Rescue Test');
  await writeFile(path.join(cwd, 'tracked.txt'), 'before\n', 'utf8');
  git(cwd, 'add', 'tracked.txt');
  git(cwd, 'commit', '-m', 'initial');
  return cwd;
}

function scriptedFactory(events: readonly TransportEvent[]): TaskTransportFactory {
  return () => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        for (const event of events) yield event;
      },
    }),
  });
}

interface HarnessOptions {
  readonly cwd: string;
  readonly dataDir: string;
  readonly script: readonly TransportEvent[];
  readonly detected?: readonly DetectedAgent[];
  readonly rescue?: TaskArtifactRescue;
  readonly factory?: TaskTransportFactory;
}

function makeHarness(options: HarnessOptions): {
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly persisted: TaskPersistRecord[];
  readonly settled: TaskPersistRecord[];
  readonly logs: string[];
  readonly store: ReturnType<typeof createStore>;
  readonly service: ReturnType<typeof createServiceTaskExecution>;
} {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [...(options.detected ?? [detectedClaude])],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 1_700_000_000_000,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const sessions = createSessionManager({ store });
  const persisted: TaskPersistRecord[] = [];
  const settled: TaskPersistRecord[] = [];
  const logs: string[] = [];
  const service = createServiceTaskExecution({
    store,
    dataDir: options.dataDir,
    createTransport: options.factory ?? scriptedFactory(options.script),
    taskManager: manager,
    cwdProvider: () => options.cwd,
    rescueTaskArtifacts: options.rescue,
    sessions,
    persistTask: (record) => persisted.push(record),
    onTaskSettled: (record) => settled.push(record),
    logger: (line) => logs.push(line),
  });
  stops.push(service.start());
  return { manager, persisted, settled, logs, store, service };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeEach(() => {
  resetBus();
});

afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  resetBus();
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('超时 + git 未提交改动：四份现场落盘，失败 output 追加准确路径与数量', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-data-');
  // 一处 staged 已跟踪改动 + 一处未跟踪文件 = 两处 porcelain 记录。
  await writeFile(path.join(cwd, 'tracked.txt'), 'after\n', 'utf8');
  git(cwd, 'add', 'tracked.txt');
  await writeFile(path.join(cwd, 'new.ts'), 'export const rescued = true;\n', 'utf8');
  const statusBefore = git(cwd, 'status', '--porcelain');
  const diffBefore = git(cwd, 'diff', 'HEAD');

  const h = makeHarness({
    cwd,
    dataDir,
    script: [
      { type: 'message', text: '已经写了一半' },
      { type: 'error', code: 'timeout', message: '墙钟超时，已终止进程' },
    ],
  });
  const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  if (!task) throw new Error('任务创建失败');
  await waitFor(() => h.settled.length === 1, '失败任务收尾');

  const directory = path.join(dataDir, 'task-artifacts', task.id);
  const notice = `工作区 ${cwd} 有 2 处未提交改动，现场已保存到 ${directory}`;
  // runtime 墙钟文案「墙钟超时，…」被 transportFailureText 改落任务级前缀（剥掉 runtime 头，不叠词）。
  const originalReason = '墙钟超时：已终止进程';
  const failedOutput = h.settled[0]?.output ?? '';
  expect(failedOutput).toBe(`${originalReason}\n${notice}`);
  expect(h.persisted[h.persisted.length - 1]?.output).toBe(failedOutput);
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.output).toBe(failedOutput);

  await expect(readFile(path.join(directory, 'status.txt'), 'utf8')).resolves.toBe(statusBefore);
  await expect(readFile(path.join(directory, 'uncommitted.diff'), 'utf8')).resolves.toBe(diffBefore);
  await expect(readFile(path.join(directory, 'untracked.txt'), 'utf8')).resolves.toBe('new.ts\n');
  const sessionLog = await readFile(path.join(directory, 'session.log'), 'utf8');
  expect(sessionLog).toContain('"type":"task_started"');
  expect(sessionLog).toContain('"type":"output_tail"');
  expect(sessionLog).toContain('"type":"failed"');
  expect(sessionLog).toContain('已经写了一半');

  // 只保存现场，不在用户检出里制造提交，也不清理改动。
  expect(git(cwd, 'rev-list', '--count', 'HEAD')).toBe('1\n');
  expect(git(cwd, 'status', '--porcelain')).toBe(statusBefore);
});

test('非 git 目录：不生成现场，原失败原因不变', async () => {
  // 显式放到 /tmp：本环境的 TMPDIR 位于另一个 git 工作区内，子目录同样属于该工作区。
  const cwd = await tempDir('stratix-rescue-plain-', '/tmp');
  const dataDir = await tempDir('stratix-rescue-data-');
  const h = makeHarness({
    cwd,
    dataDir,
    script: [{ type: 'error', code: 'timeout', message: '墙钟超时，已终止进程' }],
  });
  h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  await waitFor(() => h.settled.length === 1, '非 git 任务收尾');

  expect(h.settled[0]?.output).toBe('墙钟超时：已终止进程');
  expect(existsSync(path.join(dataDir, 'task-artifacts'))).toBe(false);
});

test('idle_timeout 与 wall-clock 文案可区分，并同样保存失败现场', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-idle-data-');
  await writeFile(path.join(cwd, 'tracked.txt'), 'idle partial change\n', 'utf8');
  const statusBefore = git(cwd, 'status', '--porcelain');
  const h = makeHarness({
    cwd,
    dataDir,
    script: [
      { type: 'message', text: '卡住前已写入一部分' },
      { type: 'error', code: 'idle_timeout', message: '连续 180000ms 无输出，已终止进程' },
    ],
  });
  const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  if (!task) throw new Error('任务创建失败');
  await waitFor(() => h.settled.length === 1, 'idle 失败任务收尾');

  const reason = taskErrorText('idle_timeout', '连续 180000ms 无输出，已终止进程');
  expect(reason).toContain('空闲超时');
  expect(reason).not.toContain('执行超时：');
  expect(h.settled[0]?.output).toContain(reason);
  const directory = path.join(dataDir, 'task-artifacts', task.id);
  await expect(readFile(path.join(directory, 'status.txt'), 'utf8')).resolves.toBe(statusBefore);
  await expect(readFile(path.join(directory, 'uncommitted.diff'), 'utf8')).resolves.toContain(
    'idle partial change'
  );
  const sessionLog = await readFile(path.join(directory, 'session.log'), 'utf8');
  expect(sessionLog).toContain('卡住前已写入一部分');
  expect(sessionLog).toContain('"type":"failed"');
});

test('git 工作区无改动：不生成现场，原失败原因不变', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-data-');
  const h = makeHarness({
    cwd,
    dataDir,
    script: [{ type: 'error', code: 'aborted', message: '已取消' }],
  });
  h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  await waitFor(() => h.settled.length === 1, '取消任务收尾');

  expect(h.settled[0]?.output).toBe(taskErrorText('aborted', '已取消'));
  expect(existsSync(path.join(dataDir, 'task-artifacts'))).toBe(false);
});

test('completed：即使工作区有未提交改动也不生成现场', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-data-');
  await writeFile(path.join(cwd, 'tracked.txt'), 'completed change\n', 'utf8');
  const h = makeHarness({
    cwd,
    dataDir,
    script: [
      { type: 'message', text: '完成' },
      { type: 'done', exitCode: 0, text: '完成', sessionId: null },
    ],
  });
  h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  await waitFor(() => h.settled.length === 1, '完成任务收尾');

  expect(h.settled[0]?.status).toBe('completed');
  expect(h.settled[0]?.output).toBe('完成');
  expect(existsSync(path.join(dataDir, 'task-artifacts'))).toBe(false);
});

test('保存器异常：只记日志，不掩盖或改写 transport 失败原因', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-data-');
  const h = makeHarness({
    cwd,
    dataDir,
    script: [{ type: 'error', code: 'cli_error', message: 'transport broken' }],
    rescue: async () => {
      throw new Error('disk full');
    },
  });
  h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  await waitFor(() => h.settled.length === 1, '保存失败后的任务收尾');

  expect(h.settled[0]?.output).toBe(taskErrorText('cli_error', 'transport broken'));
  expect(h.logs.some((line) => line.includes('disk full'))).toBe(true);
});

test('出队守门失败不是 transport 失败：不调用现场保存器', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-data-');
  await writeFile(path.join(cwd, 'tracked.txt'), 'dirty\n', 'utf8');
  const rescue = jest.fn<ReturnType<TaskArtifactRescue>, Parameters<TaskArtifactRescue>>();
  // 判死证据齐（探测器报过这一条且结论是没装）⇒ 守门失败（@since task_1798035212011_3）。
  const h = makeHarness({ cwd, dataDir, script: [], detected: [detectedClaudeMissing], rescue });
  h.manager.assignTask({ characterId: 'ch-1', prompt: '写代码' });
  await waitFor(() => h.settled.length === 1, '守门失败收尾');

  expect(h.settled[0]?.output).toBe(TASK_MSG_NOT_INSTALLED);
  expect(rescue).not.toHaveBeenCalled();
  expect(existsSync(path.join(dataDir, 'task-artifacts'))).toBe(false);
});

test('归属移动强制停止：abort 后等待 task_163 现场保存完成才释放移动锁', async () => {
  const cwd = await makeGitRepo();
  const dataDir = await tempDir('stratix-rescue-move-data-');
  await writeFile(path.join(cwd, 'tracked.txt'), '移动前必须保存的改动\n', 'utf8');
  const events: string[] = [];
  const nodeRescue = createNodeTaskArtifactRescue({ dataDir });
  const rescue = jest.fn<ReturnType<TaskArtifactRescue>, Parameters<TaskArtifactRescue>>(
    async (input) => {
      events.push('rescue:start');
      const result = await nodeRescue(input);
      events.push('rescue:end');
      return result;
    },
  );
  const factory: TaskTransportFactory = () => ({
    spawn: (_prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        yield { type: 'message', text: '移动到一半前的工作' };
        await new Promise<void>((resolve) => {
          const signal = options?.signal;
          if (!signal) throw new Error('没有 AbortSignal');
          if (signal.aborted) { events.push('abort'); resolve(); }
          else signal.addEventListener('abort', () => { events.push('abort'); resolve(); }, { once: true });
        });
        yield { type: 'error', code: 'aborted', message: '已取消' };
      },
    }),
  });
  const h = makeHarness({ cwd, dataDir, script: [], factory, rescue });
  const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '执行中移动' });
  if (!task) throw new Error('任务创建失败');
  await waitFor(() => h.service.isBusy('ch-1'), '任务进入执行');

  const stopped = await h.service.stopForAssignmentMove('ch-1');
  events.push('stop:returned');
  stopped.release();

  expect(stopped.taskId).toBe(task.id);
  expect(events).toEqual(['abort', 'rescue:start', 'rescue:end', 'stop:returned']);
  expect(rescue).toHaveBeenCalledTimes(1);
  const directory = path.join(dataDir, 'task-artifacts', task.id);
  await expect(readFile(path.join(directory, 'uncommitted.diff'), 'utf8')).resolves.toContain(
    '移动前必须保存的改动',
  );
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)).toMatchObject({
    status: 'failed',
    output: expect.stringContaining(directory),
  });
});
