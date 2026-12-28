/**
 * SAC FIX4a · R3-04：门禁命令进沙箱 —— argv 与环境白名单的静态断言。
 *
 * mock 掉 child_process.spawn 抓真实入参：走完整管线、**不注入**命令口（用缺省沙箱执行口），
 * 断言每条门禁命令的 argv 都是 pid-namespace 构造器的包裹形状（bwrap + unshare/proc/dev/
 * die-with-parent + 内层守卫 + bash -lc 原命令），env 只有白名单 + SAC_* 注入口、TMPDIR 钉
 * <dataDir>/tmp、cwd = 任务 worktree。bwrap 的**行为面**（真隔离）见 delivery-gate-default-table.test.ts。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

import type { CharacterTask } from '@stratix-rts/task-engine';

import { createStore } from '../../core/store';
import {
  runDeliveryGatePipeline,
  GATE_ENV_WHITELIST,
  type GateGitRunner,
} from '../services/delivery-gate-service';
import {
  PID_NAMESPACE_BWRAP_ARGS,
  PID_NAMESPACE_GUARD_ARGV0,
  PID_NAMESPACE_GUARD_SHELL,
  PID_NAMESPACE_GUARD_SCRIPT,
  readHostPidNamespace,
} from '../services/cli-transport/pid-namespace-command';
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
    child.pid = 42_000;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = (): boolean => true;
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });
  return { ...actual, spawn: spawnMock };
});

const spawnMock = spawn as unknown as jest.Mock;

// Linux 专属：本组同时读取真实 /proc/self/ns/pid；darwin 降级由 sandbox-ro.test.ts 覆盖。
const describeIfLinux = process.platform === 'linux' ? describe : describe.skip;

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-gates-sandbox-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
  delete process.env.__FIX4A_GATE_SENTINEL__;
});

async function setupWorkspace(taskId: string): Promise<string> {
  const directory = path.join(dataDir, 'ws', taskId);
  await fs.mkdir(directory, { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot: dataDir,
    directory,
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
  return directory;
}

const git: GateGitRunner = async (_cwd, args) => (args.includes('diff') ? 'src/a.ts\n' : '');

function sandboxTask(taskId: string): CharacterTask {
  return {
    id: taskId,
    characterId: 'pool:unclaimed',
    prompt: '沙箱形状',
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
    spec: { text: '沙箱形状', version: 1 },
  };
}

describeIfLinux('R3-04：缺省门禁执行口的 argv 与 env 白名单（mock spawn 抓真实入参）', () => {
  it('每条门禁命令都是 bwrap 包裹形状（pid-namespace 构造器原样）+ env 只有白名单 + SAC_*', async () => {
    const taskId = 'task_sandbox';
    const directory = await setupWorkspace(taskId);
    // 哨兵：网关进程环境里塞一个变量，门禁进程的环境里绝不允许出现（R3-04 的核心断言）。
    process.env.__FIX4A_GATE_SENTINEL__ = 'leak-probe';
    const store = createStore();
    store.patch({ tasks: [sandboxTask(taskId)] });
    const outcome = await runDeliveryGatePipeline({
      task: sandboxTask(taskId),
      manager: { store, assignTask: () => null },
      persistTask: (): void => undefined,
      now: (): number => 5_000,
      dataDir,
      // env 来源显式给：顺手抹掉宿主导出的 STRATIX_WORLD_PATH —— 服务侧已不读它（订阅契约
      //   docs/design/world-subscription-contract.md §6：值只从 world manifest 来），这里抹掉只是双保险，
      //   让本例的 env 键集合断言在任何机器上都确定（不许拿宿主 env 的有无当口径）。
      env: { ...process.env, STRATIX_WORLD_PATH: undefined },
      runGit: git,
      workspaceWaitMs: 40,
      workspacePollMs: 10,
    });
    expect(outcome.action).toBe('gates_passed');

    // 缺省 code-light 表 5 条门禁 ⇒ 5 次 spawn，全部同形状。
    expect(spawnMock).toHaveBeenCalledTimes(5);
    const expectedEnvKeys = new Set<string>([
      ...GATE_ENV_WHITELIST,
      'SAC_BASE_COMMIT',
      'SAC_TASK_ID',
      'SAC_CHANGED_FILES_FILE',
    ]);
    if (process.env.LANG !== undefined) expectedEnvKeys.add('LANG');

    for (const call of spawnMock.mock.calls as [string, string[], Record<string, unknown>][]) {
      const [command, args, options] = call;
      // argv：bwrap + unshare 三件套 + 只读根（ro-bind / /）+ 可写白名单逐项 --bind
      //   + 守卫段 + bash -lc <原命令>（合并后 B06b × FIX4a 的沙箱语义）。
      expect(command).toBe('bwrap');
      expect(args.slice(0, 3)).toStrictEqual(['--unshare-pid', '--unshare-uts', '--unshare-ipc']);
      const roIndex = args.indexOf('--ro-bind');
      expect(roIndex).toBeGreaterThan(-1);
      expect(args.slice(roIndex, roIndex + 3)).toStrictEqual(['--ro-bind', '/', '/']);
      const whitelistDirs = [directory, path.join(dataDir, 'tmp'), '/tmp'];
      let searchFrom = roIndex + 3;
      for (const dir of whitelistDirs) {
        const bi = args.indexOf('--bind', searchFrom);
        expect(bi).toBeGreaterThan(-1);
        expect(args.slice(bi, bi + 3)).toStrictEqual(['--bind', dir, dir]);
        searchFrom = bi + 3;
      }
      const guardIndex = args.indexOf(PID_NAMESPACE_GUARD_SHELL, searchFrom);
      expect(guardIndex).toBeGreaterThan(-1);
      expect(args.slice(guardIndex, guardIndex + 7)).toStrictEqual([
        PID_NAMESPACE_GUARD_SHELL,
        '-c',
        PID_NAMESPACE_GUARD_SCRIPT,
        PID_NAMESPACE_GUARD_ARGV0,
        readHostPidNamespace(),
        'bash',
        '-lc',
      ]);
      expect(typeof args[guardIndex + 7]).toBe('string');
      // env：键集合 = 白名单 + SAC_*；哨兵与其它网关变量不在场。
      const env = options.env as Record<string, string>;
      expect(Object.keys(env).every((key) => expectedEnvKeys.has(key))).toBe(true);
      expect([...expectedEnvKeys].every((key) => key in env)).toBe(true);
      expect(env.__FIX4A_GATE_SENTINEL__).toBeUndefined();
      // TMPDIR 钉数据目录；PATH/HOME 在场；cwd = 任务 worktree；detached（进程组杀的前提）。
      expect(env.TMPDIR).toBe(path.join(dataDir, 'tmp'));
      expect(env.PATH).toBeTruthy();
      expect(env.SAC_TASK_ID).toBe(taskId);
      expect(env.SAC_BASE_COMMIT).toBe('base1234abcdef');
      expect(options.cwd).toBe(directory);
      expect(options.detached).toBe(true);
    }
    // 证据里记录沙箱口径。
    const evidence = JSON.parse(
      await fs.readFile(path.join(dataDir, 'task-artifacts', taskId, 'gates', 'gates.json'), 'utf8')
    ) as { sandbox: { wrapper: string; tmpDir: string; envWhitelist: readonly string[] } };
    expect(evidence.sandbox).toStrictEqual({
      wrapper: 'bwrap-pid-namespace',
      tmpDir: path.join(dataDir, 'tmp'),
      envWhitelist: [...GATE_ENV_WHITELIST],
    });
  });

  it('沙箱建立不起来 ⇒ fail closed：该门禁按失败记（exit null + 原因进日志），不回退宿主直跑', async () => {
    const fsModule = jest.requireActual('fs') as { readlinkSync: (target: string) => string };
    const spy = jest.spyOn(fsModule, 'readlinkSync').mockImplementation((target: string) => {
      if (target === '/proc/self/ns/pid') throw new Error('ns 不可读');
      return fsModule.readlinkSync(target);
    });
    try {
      const taskId = 'task_failclosed';
      await setupWorkspace(taskId);
      const store = createStore();
      store.patch({ tasks: [sandboxTask(taskId)] });
      const outcome = await runDeliveryGatePipeline({
        task: sandboxTask(taskId),
        manager: { store, assignTask: () => null },
        persistTask: (): void => undefined,
        now: (): number => 5_000,
        dataDir,
        runGit: git,
        workspaceWaitMs: 40,
        workspacePollMs: 10,
      });
      // 5 条门禁全部沙箱失败 ⇒ 判失败（attempt 1 ⇒ 返修），绝不带网关环境裸跑。
      expect(outcome.action).toBe('rework');
      const evidence = JSON.parse(
        await fs.readFile(path.join(dataDir, 'task-artifacts', taskId, 'gates', 'gates.json'), 'utf8')
      ) as { gates: { exit: number | null; logTail: string }[] };
      expect(evidence.gates).toHaveLength(5);
      expect(evidence.gates.every((gate) => gate.exit === null)).toBe(true);
      expect(evidence.gates.every((gate) => gate.logTail.includes('沙箱建立失败'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
