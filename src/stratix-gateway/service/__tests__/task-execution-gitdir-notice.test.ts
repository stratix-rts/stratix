/**
 * 文件职责：**git 目录沙箱只读告警包装层**（wrapTransportWithGitDirSandboxNotice，
 *   @since task_1798577558521_1 · 落件 b 的消费面）的守卫套件。
 *
 * 钉住六件事：
 *   1. **prepend 一次**：有告警的任务首轮 prompt = 告警 + 空行 + 原 prompt（告警在最前）；
 *   2. **防重**：prompt 已含告警文案（steer / 重启重发被外层拼过的 prompt）⇒ 原样透传不叠两遍；
 *   3. **没有告警 = 一字不变**：linked 条目（无告警字段）/ 读口抛错 ⇒ prompt 原样（fail-open）；
 *   4. **无工作区轮透传**：预热 ping / 裸会话（taskIdOf ⇒ null）⇒ 读口都不碰；
 *   5. **spawn 契约**：缓存未命中（要等异步读口）也**同步返回** AsyncIterable（事件在读口落定后流出）；
 *   6. **形状与缓存**：包装只换 spawn（kind / buildArgs 原样在）；同 taskId 多轮只读一次登记处（有界缓存）。
 *
 * 输入：真登记处文件（updateTaskWorkspaceRegistryEntry 落 entry）+ echo 型 fake transport
 *   （spawn 产一个事件，携带收到的 prompt —— 钉住「最终 prompt 形状」）。
 * 输出：jest 断言。
 * 禁止事项：不打桩文件系统（读口走真 readTaskWorkspaceRegistry）。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TaskArtifactRescue } from '../../../app/services/task-artifact-rescue';
import {
  WORKTREE_GIT_DIR_SANDBOX_NOTICE,
  createNodeTaskWorkspaceLifecycle,
  updateTaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryEntry,
} from '../../../app/services/task-workspace-lifecycle-node';
import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import {
  wrapTransportWithGitDirSandboxNotice,
} from '../task-execution';

const TASK_ID = 'task_notice_wrap';

/** echo 型 fake transport：spawn 产一个事件（携带收到的 prompt），记下每次调用。 */
function makeEchoTransport(calls: Array<{ prompt: string; hasWorkspace: boolean }>) {
  return {
    kind: 'dsh' as const,
    binary: 'dsh',
    buildArgs: (prompt: string) => ['--prompt', prompt],
    spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
      calls.push({ prompt, hasWorkspace: options?.workspace?.path !== undefined });
      return (async function* (): AsyncGenerator<TransportEvent> {
        yield { type: 'system', message: prompt } as unknown as TransportEvent;
      })();
    },
  };
}

/** 工作区路径形状 = 任务 worktree 登记口径（launchSessionTaskIdOf 认的那把尺）。 */
function workspacePathOf(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-workspaces', taskId, 'worktree');
}

/** spawn options（workspace 段按 TaskWorkspaceSegment 全形：path / branch / baseCommit）。 */
function spawnOptionsOf(workspacePath?: string): SpawnOptions {
  return {
    ...(workspacePath
      ? { workspace: { path: workspacePath, branch: `stratix/${TASK_ID}`, baseCommit: 'a'.repeat(40) } }
      : {}),
  } as SpawnOptions;
}

function baseEntry(): TaskWorkspaceRegistryEntry {
  return {
    taskId: TASK_ID,
    sourceRoot: '/tmp/source-root',
    directory: '/tmp/source-root/worktree',
    branch: `stratix/${TASK_ID}`,
    baseRef: 'HEAD',
    baseCommit: 'a'.repeat(40),
    retainRequested: true,
    state: 'active',
    createdAt: new Date().toISOString(),
  };
}

/** 用真实生命周期 prepare 一个任务工作区（拿真 entry 改字段后写回登记处）。 */
async function seedEntry(
  dataDir: string,
  patch: Partial<TaskWorkspaceRegistryEntry>,
): Promise<void> {
  const rescue: TaskArtifactRescue = async (input) => ({
    directory: path.join(dataDir, 'task-artifacts', input.taskId),
    changes: 0,
  });
  const source = mkdtempSync(path.join(tmpdir(), 'stratix-notice-src-'));
  try {
    execGit(source, ['init', '-q', '-b', 'master']);
    execGit(source, ['config', 'user.email', 'stratix@example.invalid']);
    execGit(source, ['config', 'user.name', 'Stratix Test']);
    fsWrite(path.join(source, 'README.md'), 'base\n');
    execGit(source, ['add', 'README.md']);
    execGit(source, ['commit', '-q', '-m', 'base']);
    const lifecycle = createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: rescue });
    await lifecycle.prepare({ taskId: TASK_ID, sourceCwd: source, workspace: { retain: true } });
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
  const entries = await readEntries(dataDir);
  const entry = entries.find((item) => item.taskId === TASK_ID);
  if (!entry) throw new Error('seed failed: entry missing');
  await updateTaskWorkspaceRegistryEntry(dataDir, { ...entry, ...patch });
}

function execGit(cwd: string, args: readonly string[]): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('child_process').execFileSync('git', [...args], { cwd, encoding: 'utf8' });
}

function fsWrite(file: string, content: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('fs').writeFileSync(file, content, 'utf8');
}

async function readEntries(dataDir: string): Promise<readonly TaskWorkspaceRegistryEntry[]> {
  const { readTaskWorkspaceRegistry } = await import(
    '../../../app/services/task-workspace-lifecycle-node'
  );
  return readTaskWorkspaceRegistry(dataDir);
}

async function collectEvents(iterable: AsyncIterable<TransportEvent>): Promise<TransportEvent[]> {
  const events: TransportEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

/** 读 echo 事件里携带的 prompt（makeEchoTransport 把 prompt 塞进 system 事件）。 */
function promptOf(event: TransportEvent): string {
  return (event as { message?: string }).message ?? '';
}

describe('git 目录沙箱告警包装层（dsh prompt 注入）', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'stratix-notice-data-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('① prepend 一次：有告警的条目 ⇒ 最终 prompt = 告警 + 空行 + 原 prompt', async () => {
    await seedEntry(dataDir, { gitDirSandboxNotice: WORKTREE_GIT_DIR_SANDBOX_NOTICE });
    const calls: Array<{ prompt: string; hasWorkspace: boolean }> = [];
    const wrapped = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async (taskId) => {
        const { readTaskWorkspaceRegistry } = await import(
          '../../../app/services/task-workspace-lifecycle-node'
        );
        const hit = (await readTaskWorkspaceRegistry(dataDir)).find(
          (item) => item.taskId === taskId && item.state === 'active',
        );
        return hit?.gitDirSandboxNotice ?? null;
      },
      taskIdOf: (workspacePath) => (workspacePath?.includes(`task-workspaces/${TASK_ID}/worktree`) ? TASK_ID : null),
    });

    const original = '请完成本任务。';
    const events = await collectEvents(
      wrapped.spawn(original, spawnOptionsOf(workspacePathOf(dataDir, TASK_ID))),
    );

    expect(events).toHaveLength(1);
    expect(promptOf(events[0]!)).toBe(`${WORKTREE_GIT_DIR_SANDBOX_NOTICE}\n\n${original}`);
    // 形状口径：包装只换 spawn —— echo 替身自带的 kind / buildArgs 原样在包装产物上
    //   （{...transport, spawn} 展开保留；argv 合同不破）。
    const asRecord = wrapped as unknown as Record<string, unknown>;
    expect(asRecord.kind).toBe('dsh');
    expect(typeof asRecord.buildArgs).toBe('function');
  });

  it('② 防重：prompt 已含告警文案 ⇒ 原样透传（不叠两遍）', async () => {
    await seedEntry(dataDir, { gitDirSandboxNotice: WORKTREE_GIT_DIR_SANDBOX_NOTICE });
    const calls: Array<{ prompt: string; hasWorkspace: boolean }> = [];
    const wrapped = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async () => WORKTREE_GIT_DIR_SANDBOX_NOTICE,
      taskIdOf: () => TASK_ID,
    });

    const alreadyNoticed = `${WORKTREE_GIT_DIR_SANDBOX_NOTICE}\n\n原 prompt`;
    const events = await collectEvents(wrapped.spawn(alreadyNoticed, spawnOptionsOf('/ws')));

    expect(events).toHaveLength(1);
    expect(promptOf(events[0]!)).toBe(alreadyNoticed);
    const count = promptOf(events[0]!).split(WORKTREE_GIT_DIR_SANDBOX_NOTICE).length - 1;
    expect(count).toBe(1);
  });

  it('③ 没有告警（linked 条目无字段）/ 读口抛错 ⇒ prompt 一字不变（fail-open）', async () => {
    await seedEntry(dataDir, {});
    const calls: Array<{ prompt: string; hasWorkspace: boolean }> = [];
    const wrapped = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async (taskId) => {
        const { readTaskWorkspaceRegistry } = await import(
          '../../../app/services/task-workspace-lifecycle-node'
        );
        const hit = (await readTaskWorkspaceRegistry(dataDir)).find((item) => item.taskId === taskId);
        return hit?.gitDirSandboxNotice ?? null;
      },
      taskIdOf: () => TASK_ID,
    });
    const original = '正常 prompt';
    const events = await collectEvents(wrapped.spawn(original, spawnOptionsOf('/ws')));
    expect(promptOf(events[0]!)).toBe(original);

    const throwing = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async () => {
        throw new Error('registry unavailable');
      },
      taskIdOf: () => TASK_ID,
    });
    const events2 = await collectEvents(throwing.spawn(original, spawnOptionsOf('/ws')));
    expect(promptOf(events2[0]!)).toBe(original);
  });

  it('④ 无工作区轮（预热 ping）⇒ 原样透传，读口不碰', async () => {
    const calls: Array<{ prompt: string; hasWorkspace: boolean }> = [];
    let readCalls = 0;
    const wrapped = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async () => {
        readCalls += 1;
        return WORKTREE_GIT_DIR_SANDBOX_NOTICE;
      },
      taskIdOf: (workspacePath) => (workspacePath ? TASK_ID : null),
    });

    const events = await collectEvents(wrapped.spawn('预热 ping', spawnOptionsOf()));
    expect(promptOf(events[0]!)).toBe('预热 ping');
    expect(readCalls).toBe(0);
    expect(calls[0]?.hasWorkspace).toBe(false);
  });

  it('⑤ spawn 契约：缓存未命中也同步返回 AsyncIterable；同 taskId 只读一次登记处（缓存）', async () => {
    await seedEntry(dataDir, { gitDirSandboxNotice: WORKTREE_GIT_DIR_SANDBOX_NOTICE });
    const calls: Array<{ prompt: string; hasWorkspace: boolean }> = [];
    let readCalls = 0;
    const wrapped = wrapTransportWithGitDirSandboxNotice(makeEchoTransport(calls), {
      readNotice: async () => {
        readCalls += 1;
        return WORKTREE_GIT_DIR_SANDBOX_NOTICE;
      },
      taskIdOf: () => TASK_ID,
    });

    const first = wrapped.spawn('轮一', spawnOptionsOf('/ws'));
    // spawn 必须同步返回迭代器（等读口也不能先 await 再给）。
    expect(typeof (first as AsyncIterable<TransportEvent>)[Symbol.asyncIterator]).toBe('function');
    const events1 = await collectEvents(first);
    expect(promptOf(events1[0]!)).toContain(WORKTREE_GIT_DIR_SANDBOX_NOTICE);
    expect(readCalls).toBe(1);

    // 第二轮同 taskId：缓存命中 ⇒ 读口不再被调（正常轮零登记处读）。
    const events2 = await collectEvents(wrapped.spawn('轮二', spawnOptionsOf('/ws')));
    expect(promptOf(events2[0]!)).toBe(`${WORKTREE_GIT_DIR_SANDBOX_NOTICE}\n\n轮二`);
    expect(readCalls).toBe(1);
  });
});
