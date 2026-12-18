/**
 * 单测：**openclaw 通道 worker 的 cgroup 隔离**（@since task_1797563324201_20 · #211 覆盖面缺口）。
 *
 * 背景：reports/capability/2026-12-18-deb9fe9f-release-acceptance.md §1.1/§1.3 ——
 *   openclaw 通道的 worker 进程跑在 `openclaw-gateway.service` 的 cgroup 内（memory.max=max，无限额）；
 *   #211 的隔离单元在实机上只看到 CLI 探针在用 ⇒ **openclaw 通道是 #211 的覆盖面缺口**。
 *
 * 本文件钉住四件事（= 任务合同的验收口径）：
 *   ① **走隔离单元构造路径**：openclaw 通道（真唤醒 = `openclaw agent exec` 形态）这一轮 worker
 *      拿到**专属的受限组**（memory.max 与 CLI 通道**一致**、不许放宽），组目录经环境变量交给
 *      守卫脚本进组，且该组目录在只读根沙箱里**可写**（否则守卫必然写不进 `cgroup.procs`）；
 *   ② **失败回退留痕**：限额不可用（探测不到可写父组 / 建组失败）⇒ 保持现状不设限，
 *      但**必须留一条痕迹**（不可静默），且这一轮照跑（不把通道打死）；
 *   ③ **降级也是明说的**：守卫进组 fail closed（退出码 44）⇒ 重试降级为父进程侧进组 + 留痕；
 *   ④ **回执带得走**：回执里的 isolation 字段如实写「限没限上 + 为什么」。
 *
 * 纯合同部分全部用**假 cgroup 根 / 假探针**（不碰真宿主）；真机取证留给父会话（沙箱里
 * `/sys/fs/cgroup` 是只读的，本文件造不出真组 —— 如实写明，不假装跑过）。
 */

import fs from 'fs';
import path from 'path';

import type { WakePlan } from '../../../../core/dispatch';
import type { IssuedWakeTicket } from '../../../../core/task';
import type { CharacterTask } from '../../../../core/types';
import { createWakeAdapter, taskWorktreePath } from '../../wake-adapter';
import {
  CGROUP_JOIN_FAILED_MARKER,
  DEFAULT_WORKER_MEMORY_HIGH_BYTES,
  DEFAULT_WORKER_MEMORY_MAX_BYTES,
  WORKER_CGROUP_PATH_ENV_VAR,
  type CreateWorkerCgroupOptions,
} from '../cgroup-limit';
import { PID_NAMESPACE_GUARD_ARGV0 } from '../pid-namespace-command';
import type { CliProcessHandle } from '../transport';
import {
  openWorkerCgroupScope,
  type WorkerCgroupScopeFactory,
} from '../worker-cgroup-scope';

// ============================================================================
// 夹具
// ============================================================================

/** 临时根落在真正的系统 `/tmp`（同 wake-adapter.test.ts）。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 启动确认窗口（测试用小窗口）。 */
const WINDOW_MS = 150;

const TICKET: IssuedWakeTicket = {
  id: 'wake_cgroup01',
  secret: 'beef'.repeat(16),
  expiresAt: 9_000_000_000,
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-cgroup-openclaw-'));
}

function task(id: string): CharacterTask {
  return {
    id,
    characterId: 'ch_unassigned',
    prompt: `# 标题 ${id}\n\n正文`,
    status: 'queued',
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    spec: { text: `# 标题 ${id}\n\n正文`, version: 1 },
  } as unknown as CharacterTask;
}

function plan(taskId: string): WakePlan {
  return {
    taskId,
    alternatives: [],
    hints: [taskId],
    worker: { id: 'openclaw+mini#0', capabilityKey: 'openclaw+mini', pool: 'mini' },
    probe: false,
    requireReview: false,
    score: 1,
  };
}

interface SpawnRecord {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly handle: {
    readonly exitWith: (code: number) => void;
    readonly writeErr: (line: string) => void;
  };
}

/** 假工厂：记 spawn；句柄的退出由测试手动结算。 */
function fakeFactory(): {
  readonly spawns: SpawnRecord[];
  readonly factory: Parameters<typeof createWakeAdapter>[0]['factory'];
} {
  const spawns: SpawnRecord[] = [];
  const factory: Parameters<typeof createWakeAdapter>[0]['factory'] = (command, args, options) => {
    let exitWith!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      exitWith = resolve;
    });
    const errLines: string[] = [];
    let exitSettled = false;
    const handle: CliProcessHandle & { exitWith: (code: number) => void; writeErr: (line: string) => void } = {
      stdout: (async function* () {
        while (!exitSettled) await new Promise((resolve) => setTimeout(resolve, 2).unref?.());
      })(),
      stderr: (async function* () {
        while (errLines.length === 0 && !exitSettled) {
          await new Promise((resolve) => setTimeout(resolve, 2).unref?.());
        }
        while (errLines.length > 0) yield errLines.shift() as string;
      })(),
      exit,
      killTree: (): void => { /* 假句柄：本文件不杀进程 */ },
      exitWith: (code: number) => {
        exitSettled = true;
        exitWith(code);
      },
      writeErr: (line: string) => {
        errLines.push(line);
      },
    };
    spawns.push({ command, args, cwd: options.cwd, env: options.env, handle });
    return handle;
  };
  return { spawns, factory };
}

/** 假作用域工厂：用**假探针 + 假建组**（不碰真宿主），但走真实的 openWorkerCgroupScope 编排。 */
interface FakeScopeRig {
  readonly factory: WorkerCgroupScopeFactory;
  readonly created: CreateWorkerCgroupOptions[];
  readonly cleaned: string[];
  readonly evidences: string[];
}

function fakeScopeFactory(options: {
  readonly available?: boolean;
  readonly createOk?: boolean;
  readonly reason?: string;
}): FakeScopeRig {
  const created: CreateWorkerCgroupOptions[] = [];
  const cleaned: string[] = [];
  const evidences: string[] = [];
  const factory: WorkerCgroupScopeFactory = (input) =>
    openWorkerCgroupScope({
      ...input,
      detectAvailability: () => ({
        available: options.available !== false,
        reason: options.available === false ? options.reason ?? '找不到可承载 worker 子组的父 cgroup' : null,
        method: options.available === false ? null : 'cgroupfs',
        parentPath: options.available === false ? null : '/user.slice/app.slice',
        parentMountPath: options.available === false ? null : '/sys/fs/cgroup/user.slice/app.slice',
      }),
      createCgroup: (createOptions) => {
        created.push(createOptions);
        if (options.createOk === false) {
          return {
            ok: false,
            cgroupPath: null,
            mountPath: null,
            memoryMaxBytes: null,
            memoryHighBytes: null,
            reason: '建组失败（假夹具）',
          };
        }
        const groupName = `stratix-worker-${createOptions.name}`;
        return {
          ok: true,
          cgroupPath: `${createOptions.parentPath}/${groupName}`,
          mountPath: `/sys/fs/cgroup${createOptions.parentPath}/${groupName}`,
          memoryMaxBytes: createOptions.memoryMaxBytes,
          memoryHighBytes: createOptions.memoryHighBytes,
          reason: null,
        };
      },
      readEvidence: (mountPath) => {
        evidences.push(mountPath);
        return null;
      },
      cleanup: (mountPath) => {
        cleaned.push(mountPath);
        return { removed: true, reason: null };
      },
    });
  return { factory, created, cleaned, evidences };
}

interface Rig {
  readonly dataDir: string;
  readonly spawns: SpawnRecord[];
  readonly logLines: string[];
  readonly wake: ReturnType<typeof createWakeAdapter>;
}

const rigRoots: string[] = [];

function rig(patch: {
  readonly scope?: FakeScopeRig;
  readonly env?: Record<string, string | undefined>;
}): Rig {
  const dataDir = tempDir();
  rigRoots.push(dataDir);
  const { spawns, factory } = fakeFactory();
  const tasks = new Map<string, CharacterTask>([['task_a', task('task_a')]]);
  const logLines: string[] = [];
  const wake = createWakeAdapter({
    dataDir,
    factory,
    getTask: (taskId) => tasks.get(taskId),
    startupConfirmMs: WINDOW_MS,
    logger: (line) => logLines.push(line),
    // 沙箱缺省开（STRATIX_SANDBOX_RO 不设 ⇒ 只读根 + 白名单开洞）——
    //   这正是「组目录必须在沙箱里可写」这条验收的现场。
    env: patch.env ?? {},
    ...(patch.scope !== undefined ? { workerCgroupScopeFactory: patch.scope.factory } : {}),
  });
  return { dataDir, spawns, logLines, wake };
}

async function untilSpawns(spawns: readonly SpawnRecord[], count: number): Promise<void> {
  const start = Date.now();
  while (spawns.length < count) {
    if (Date.now() - start > 2_000) throw new Error(`等待 spawn 超时（期望第 ${count} 次）`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 2_000) throw new Error(`等待超时：${what}`);
    await sleep(2);
  }
}

/** 从包裹后的 argv 里把「内层原命令 + 原 argv」摘出来。 */
function innerInvocation(args: readonly string[]): { command: string; args: string[] } {
  const guardIndex = args.indexOf(PID_NAMESPACE_GUARD_ARGV0);
  if (guardIndex === -1) throw new Error('包裹后的 argv 里找不到守卫标记');
  const commandIndex = guardIndex + 2;
  return { command: args[commandIndex] as string, args: [...args.slice(commandIndex + 1)] };
}

/** argv 里的 '--bind <dir>' 清单。 */
function bindDirs(args: readonly string[]): string[] {
  const dirs: string[] = [];
  args.forEach((arg, index) => {
    if (arg === '--bind') dirs.push(args[index + 1] as string);
  });
  return dirs;
}

// ============================================================================
// 用例
// ============================================================================

const linuxTest = process.platform === 'linux' ? test : test.skip;

describe('openclaw 通道 worker 的 cgroup 隔离（#211 覆盖面缺口）', () => {
  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  linuxTest('① 走隔离单元构造路径：这一轮拿到专属受限组，限额与 CLI 通道一致，组目录在只读根沙箱里可写', async () => {
    const scope = fakeScopeFactory({});
    const r = rig({ scope });
    const receipt = await r.wake(plan('task_a'), TICKET);

    // 建组发生过，且数值与 CLI 通道**一致**（不许放宽）。
    expect(scope.created).toHaveLength(1);
    expect(scope.created[0]?.memoryMaxBytes).toBe(DEFAULT_WORKER_MEMORY_MAX_BYTES);
    expect(scope.created[0]?.memoryHighBytes).toBe(DEFAULT_WORKER_MEMORY_HIGH_BYTES);

    await untilSpawns(r.spawns, 1);
    const spawn = r.spawns[0];
    // 组目录经环境变量交给守卫脚本（守卫读走即 unset ⇒ CLI 侧看不到这个旋钮）。
    expect(spawn?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBe(
      '/sys/fs/cgroup/user.slice/app.slice/stratix-worker-task_a'
    );
    // 只读根沙箱：组目录必须**可写**，否则守卫写不进 cgroup.procs ⇒ fail closed（exit 44）。
    const binds = bindDirs(spawn?.args ?? []);
    expect(binds).toContain('/sys/fs/cgroup/user.slice/app.slice/stratix-worker-task_a');
    // 内层仍是 B06a 的 exec 形态（一个字节都不丢不改）。
    const inner = innerInvocation(spawn?.args ?? []);
    expect(inner.command).toBe('openclaw');
    expect(inner.args[0]).toBe('agent');
    expect(inner.args[1]).toBe('exec');
    // 回执带得走隔离结论。
    expect(receipt.isolation?.applied).toBe(true);
    expect(receipt.isolation?.cgroupPath).toBe(
      '/user.slice/app.slice/stratix-worker-task_a'
    );
    expect(receipt.isolation?.memoryMaxBytes).toBe(DEFAULT_WORKER_MEMORY_MAX_BYTES);
    expect(receipt.isolation?.reason).toBeNull();
  });

  test('② 隔离不可用（探测不到可写父组）：保持现状不设限，但留痕 + 回执写明原因，且这一轮照跑', async () => {
    const scope = fakeScopeFactory({ available: false });
    const r = rig({ scope });
    const receipt = await r.wake(plan('task_a'), TICKET);

    await untilSpawns(r.spawns, 1);
    // 这一轮照跑（没把通道打死）。
    expect(r.spawns).toHaveLength(1);
    // 不设限 ⇒ 不给守卫发组目录（不许让守卫去写一个不存在的组）。
    expect(r.spawns[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    // 留痕（不可静默）。
    const trail = r.logLines.join('\n');
    expect(trail).toContain('scope unavailable');
    expect(trail).toContain('找不到可承载 worker 子组的父 cgroup');
    // 回执写明「没限上 + 为什么」。
    expect(receipt.isolation?.applied).toBe(false);
    expect(receipt.isolation?.reason).toContain('找不到可承载 worker 子组的父 cgroup');
    expect(receipt.isolation?.cgroupPath).toBeNull();
  });

  test('② 建组失败：同样不设限 + 留痕 + 回执写明原因', async () => {
    const scope = fakeScopeFactory({ createOk: false });
    const r = rig({ scope });
    const receipt = await r.wake(plan('task_a'), TICKET);

    await untilSpawns(r.spawns, 1);
    expect(r.spawns).toHaveLength(1);
    expect(r.spawns[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    const trail = r.logLines.join('\n');
    expect(trail).toContain('scope unavailable');
    expect(trail).toContain('建组失败');
    expect(receipt.isolation?.applied).toBe(false);
    expect(receipt.isolation?.reason).toContain('建组失败');
  });

  linuxTest('③ 守卫进组 fail closed（退出码 44）：重试降级为父进程侧进组 + 留痕（不许静默）', async () => {
    const scope = fakeScopeFactory({});
    const r = rig({ scope });
    const wakePromise = r.wake(plan('task_a'), TICKET);
    await untilSpawns(r.spawns, 1);
    const first = r.spawns[0];
    // 第一次：守卫拿着组目录（fail closed 的形态）。
    expect(first?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeDefined();
    // 模拟守卫进组失败：stderr 带标记 + 非 0 退出。
    first?.handle.writeErr(`${CGROUP_JOIN_FAILED_MARKER}: 写入 cgroup.procs 失败`);
    first?.handle.exitWith(44);

    await expect(wakePromise).resolves.toBeDefined();
    await untilSpawns(r.spawns, 2);
    // 第二次（重试）：降级 ⇒ 不再把组目录交给守卫（否则这一轮又被守卫打死）。
    expect(r.spawns[1]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    // 降级是明说的（留痕）。
    const trail = r.logLines.join('\n');
    expect(trail).toContain('cgroup 进组失败（守卫 fail closed）');
    expect(trail).toContain('降级为父进程侧进组');
  });

  linuxTest('④ 收尾：worker 退出后读证据 + 撤组（组不留在宿主上）', async () => {
    const scope = fakeScopeFactory({});
    const r = rig({ scope });
    const wakePromise = r.wake(plan('task_a'), TICKET);
    await untilSpawns(r.spawns, 1);
    r.spawns[0]?.handle.exitWith(0);
    await wakePromise;
    await until(() => scope.cleaned.length > 0, '作用域收尾（撤组）');
    expect(scope.evidences.length).toBeGreaterThan(0);
    expect(scope.cleaned[0]).toContain('stratix-worker-task_a');
  });
});
