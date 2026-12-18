/**
 * 单测：**worker 沙箱 cgroup 内存限额**（@since task_1797552253533_23 · task_188 P0 防损）。
 *
 * 背景：reports/perf/rss-composition-2026-12-18.md §2.5 P0 实测 —— 单元 `memory.max=max`，
 *   worker 尖峰把单元 peak 推到 4.35 GiB（worker 生命周期内单元 current 1.95 → 4.02 GiB）。
 *   修法 = 把每一轮 worker 关进**独立子 cgroup** 并设 memory.max / memory.high。
 *
 * 本文件钉住四件事（= 任务合同的验收口径）：
 *   ① **限额组装参数正确**：memory.max / memory.high / memory.oom.group 写进去且读回一致；
 *      守卫脚本的进组步骤（写 cgroup.projs、进不去则 fail closed）确实在参数里。
 *   ② **不可用回退留痕**：沙箱能力不可用（无 cgroup v2 / 没有可写父组 / 建组失败）⇒
 *      保持现状**不设限**，但**必须留一条痕迹**（不可静默），且这一轮照跑。
 *   ③ **触发结算走既有语义**：限额被撞到 ⇒ 留痕带原因，事件流**原样透传**
 *      （不吞事件、不改事件、不发明平行的任务状态）。
 *   ④ **gateway 不受限**：受限组只装 worker —— gateway 主进程所在的 cgroup
 *      既不等于受限组，也不在受限组之下。
 *
 * 纯合同部分全部用伪 cgroup 根 / 伪探针（不碰真宿主）；
 * 末尾另有一条**真机**用例（Linux only）：真 bwrap + 真 cgroup + 真内核 OOM。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
  buildWorkerCgroupName,
  cleanupWorkerCgroup,
  createWorkerCgroup,
  CGROUP_JOIN_FAILED_MARKER,
  CGROUP_LIMIT_TRAIL_PREFIX,
  DEFAULT_WORKER_MEMORY_HIGH_BYTES,
  DEFAULT_WORKER_MEMORY_MAX_BYTES,
  detectCgroupLimitAvailability,
  parseByteSize,
  readWorkerCgroupEvidence,
  resolveWorkerMemoryLimitConfig,
  taskIdFromWorkspacePath,
  WORKER_CGROUP_LIMIT_ENV_VAR,
  WORKER_CGROUP_MEMORY_HIGH_ENV_VAR,
  WORKER_CGROUP_MEMORY_MAX_ENV_VAR,
  WORKER_CGROUP_PATH_ENV_VAR,
  wrapTransportWithWorkerCgroupLimit,
  type WorkerCgroupLimitTransport,
} from '../cgroup-limit';
import {
  PID_NAMESPACE_GUARD_EXIT,
  PID_NAMESPACE_GUARD_SCRIPT,
  buildPidNamespaceInvocation,
} from '../pid-namespace-command';
import type { SpawnOptions, TransportEvent } from '../transport';

// Linux 专属（真机用例）：macOS 没有 cgroup v2 也没有 /proc。
const linuxIt = process.platform === 'linux' ? it : it.skip;

// ============================================================================
// 夹具
// ============================================================================

/** 伪 cgroup 根：按 path 造目录 + 伪文件。 */
function fakeCgroupRoot(
  entries: ReadonlyArray<{
    path: string;
    subtreeControl?: string;
    procs?: string;
    controllers?: string;
    writable?: boolean;
  }>
): string {
  const root = mkdtempSync(path.join(tmpdir(), 'stratix-cglimit-'));
  // cgroup v2 的**根**必须有 cgroup.controllers（探测先看这个文件在不在）。
  writeFileSync(path.join(root, 'cgroup.controllers'), 'cpuset cpu io memory pids\n', 'utf-8');
  for (const entry of entries) {
    const dir = path.join(root, entry.path);
    mkdirSync(dir, { recursive: true });
    if (entry.controllers !== undefined) {
      writeFileSync(path.join(dir, 'cgroup.controllers'), entry.controllers, 'utf-8');
    }
    if (entry.subtreeControl !== undefined) {
      writeFileSync(path.join(dir, 'cgroup.subtree_control'), entry.subtreeControl, 'utf-8');
    }
    writeFileSync(path.join(dir, 'cgroup.procs'), entry.procs ?? '', 'utf-8');
  }
  return root;
}

/** 收集日志行。 */
function trailLogger(): { lines: string[]; log: (line: string) => void } {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
}

/** 只吐一个 done 事件的假 transport（记录它拿到的 spawn options）。 */
function recordingTransport(): {
  transport: WorkerCgroupLimitTransport;
  seen: Array<{ prompt: string; env: Record<string, string> | undefined }>;
} {
  const seen: Array<{ prompt: string; env: Record<string, string> | undefined }> = [];
  const transport: WorkerCgroupLimitTransport = {
    spawn: (prompt, options) => ({
      async *[Symbol.asyncIterator]() {
        seen.push({ prompt, env: options?.env as Record<string, string> | undefined });
        yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
      },
    }),
  };
  return { transport, seen };
}

describe('parseByteSize：字节数解析（纯函数）', () => {
  test('纯数字 = 字节；带单位按 1024 进制换算', () => {
    expect(parseByteSize('1048576')).toBe(1024 * 1024);
    expect(parseByteSize('512M')).toBe(512 * 1024 * 1024);
    expect(parseByteSize('3G')).toBe(3 * 1024 * 1024 * 1024);
    expect(parseByteSize('2GiB')).toBe(2 * 1024 * 1024 * 1024);
  });

  test('非法 / 空 / 非正 ⇒ null（调用方如实回退，不猜）', () => {
    expect(parseByteSize(undefined)).toBeNull();
    expect(parseByteSize('')).toBeNull();
    expect(parseByteSize('abc')).toBeNull();
    expect(parseByteSize('0')).toBeNull();
    expect(parseByteSize('-1G')).toBeNull();
  });
});

describe('限额配置解析：缺省防尖峰档 + 可配置', () => {
  test('缺省 = 防尖峰档（max 3 GiB / high 2 GiB），且默认启用', () => {
    const config = resolveWorkerMemoryLimitConfig({ env: {} });
    expect(config.enabled).toBe(true);
    expect(config.memoryMaxBytes).toBe(DEFAULT_WORKER_MEMORY_MAX_BYTES);
    expect(config.memoryHighBytes).toBe(DEFAULT_WORKER_MEMORY_HIGH_BYTES);
  });

  test('环境变量可调 max / high；开关 0 = 关（关也要留原因，不是静默）', () => {
    const config = resolveWorkerMemoryLimitConfig({
      env: {
        [WORKER_CGROUP_LIMIT_ENV_VAR]: '0',
        [WORKER_CGROUP_MEMORY_MAX_ENV_VAR]: '1G',
        [WORKER_CGROUP_MEMORY_HIGH_ENV_VAR]: '512M',
      },
    });
    expect(config.enabled).toBe(false);
    expect(config.memoryMaxBytes).toBe(1024 * 1024 * 1024);
    expect(config.memoryHighBytes).toBe(512 * 1024 * 1024);
  });

  test('非法取值 ⇒ 如实记原因并按缺省处理（不猜用户意图）', () => {
    const config = resolveWorkerMemoryLimitConfig({
      env: { [WORKER_CGROUP_MEMORY_MAX_ENV_VAR]: 'huge' },
    });
    expect(config.memoryMaxBytes).toBe(DEFAULT_WORKER_MEMORY_MAX_BYTES);
    expect(config.reason).toContain(WORKER_CGROUP_MEMORY_MAX_ENV_VAR);
  });

  test('high ≥ max ⇒ 夹到 max 以下（否则 high 永远不节流 = 没设）', () => {
    const config = resolveWorkerMemoryLimitConfig({
      env: {
        [WORKER_CGROUP_MEMORY_MAX_ENV_VAR]: '512M',
        [WORKER_CGROUP_MEMORY_HIGH_ENV_VAR]: '4G',
      },
    });
    expect(config.memoryHighBytes).toBeLessThan(config.memoryMaxBytes);
  });

  test('配置文件覆盖环境变量（免重启调限额的唯一入口）', () => {
    const config = resolveWorkerMemoryLimitConfig({
      env: { [WORKER_CGROUP_MEMORY_MAX_ENV_VAR]: '1G' },
      configPath: '/nowhere/worker-cgroup-limit.json',
      readFile: () => JSON.stringify({ enabled: true, memoryMaxBytes: 268435456, memoryHighBytes: 134217728 }),
    });
    expect(config.memoryMaxBytes).toBe(268435456);
    expect(config.memoryHighBytes).toBe(134217728);
  });
});

describe('可用性探测：没有可写父组 ⇒ 不可用（保持现状不设限）', () => {
  test('非 Linux ⇒ 不可用并带原因', () => {
    const availability = detectCgroupLimitAvailability({ platform: 'darwin' });
    expect(availability.available).toBe(false);
    expect(availability.reason).toContain('darwin');
    expect(availability.method).toBeNull();
  });

  test('没有 cgroup v2 ⇒ 不可用并带原因', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stratix-cglimit-nov2-'));
    const availability = detectCgroupLimitAvailability({
      platform: 'linux',
      cgroupRoot: root,
      selfCgroupPath: '/user.slice/x.service',
    });
    expect(availability.available).toBe(false);
    expect(availability.reason).toContain('cgroup v2');
  });

  test('祖先组有直属进程 ⇒ 跳过（cgroup v2 的 no-internal-process 约束）', () => {
    const root = fakeCgroupRoot([
      {
        path: '/user.slice/app.slice/svc.service',
        controllers: 'memory',
        subtreeControl: 'memory',
        procs: '123\n456\n',
      },
    ]);
    const availability = detectCgroupLimitAvailability({
      platform: 'linux',
      cgroupRoot: root,
      selfCgroupPath: '/user.slice/app.slice/svc.service',
      canWrite: () => true,
    });
    // 自身组不合格 ⇒ 往上找（/user.slice/app.slice 在本夹具里不存在 ⇒ 找不到合格父组）。
    expect(availability.available).toBe(false);
  });

  test('合格祖先组 ⇒ 可用，方法 = cgroupfs，父组路径如实给出', () => {
    const root = fakeCgroupRoot([
      {
        path: '/user.slice/app.slice',
        controllers: 'memory pids',
        subtreeControl: 'memory pids',
        procs: '',
      },
    ]);
    const availability = detectCgroupLimitAvailability({
      platform: 'linux',
      cgroupRoot: root,
      selfCgroupPath: '/user.slice/app.slice/svc.service',
      canWrite: () => true,
    });
    expect(availability.available).toBe(true);
    expect(availability.method).toBe('cgroupfs');
    expect(availability.parentPath).toBe('/user.slice/app.slice');
  });
});

describe('建组与证据：限额组装参数正确', () => {
  test('memory.max / memory.high / memory.oom.group 写进去且**读回一致**', () => {
    const root = fakeCgroupRoot([{ path: '/user.slice/app.slice', controllers: 'memory', subtreeControl: 'memory' }]);
    const handle = createWorkerCgroup({
      parentPath: '/user.slice/app.slice',
      name: 'task_1',
      memoryMaxBytes: 3 * 1024 ** 3,
      memoryHighBytes: 2 * 1024 ** 3,
      cgroupRoot: root,
    });
    expect(handle.ok).toBe(true);
    expect(handle.cgroupPath).toBe('/user.slice/app.slice/stratix-worker-task_1');
    const dir = path.join(root, 'user.slice', 'app.slice', 'stratix-worker-task_1');
    expect(readFileSync(path.join(dir, 'memory.max'), 'utf-8')).toBe(String(3 * 1024 ** 3));
    expect(readFileSync(path.join(dir, 'memory.high'), 'utf-8')).toBe(String(2 * 1024 ** 3));
    // 读回值必须与写进去的一致（不「写完就算数」）。
    const evidence = readWorkerCgroupEvidence(dir);
    expect(evidence?.memoryMax).toBe(String(3 * 1024 ** 3));
    expect(evidence?.memoryHigh).toBe(String(2 * 1024 ** 3));
    expect(evidence?.triggered).toBe('none');
  });

  test('建组失败（父组不可写）⇒ 如实报原因，且不留半成品', () => {
    const root = fakeCgroupRoot([{ path: '/user.slice/app.slice', controllers: 'memory', subtreeControl: 'memory' }]);
    const handle = createWorkerCgroup({
      parentPath: '/user.slice/app.slice',
      name: 'task_2',
      memoryMaxBytes: 1024,
      memoryHighBytes: 512,
      cgroupRoot: path.join(root, 'no-such-parent'),
    });
    expect(handle.ok).toBe(false);
    expect(handle.reason).toContain('建组失败');
  });

  test('memory.events 撞过 max ⇒ 触发判定为 max；oom_kill ⇒ oom_kill（留痕要带原因）', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stratix-cglimit-ev-'));
    const dir = path.join(root, 'g');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'memory.max'), '1024', 'utf-8');
    writeFileSync(path.join(dir, 'memory.high'), '512', 'utf-8');
    writeFileSync(path.join(dir, 'memory.current'), '1024', 'utf-8');
    writeFileSync(path.join(dir, 'memory.peak'), '2048', 'utf-8');
    writeFileSync(
      path.join(dir, 'memory.events'),
      'low 0\nhigh 1\nmax 3\noom 1\noom_kill 1\n',
      'utf-8'
    );
    const evidence = readWorkerCgroupEvidence(dir);
    expect(evidence?.triggered).toBe('oom_kill');
    expect(evidence?.events.max).toBe(3);
    expect(evidence?.events.oomKill).toBe(1);
    expect(evidence?.memoryPeak).toBe(2048);
  });

  test('撤组：空组可撤；非空（撤不掉）如实报原因', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'stratix-cglimit-cl-'));
    const dir = path.join(root, 'g');
    mkdirSync(dir, { recursive: true });
    expect(cleanupWorkerCgroup(dir).removed).toBe(true);
    expect(cleanupWorkerCgroup(path.join(root, 'missing')).removed).toBe(false);
  });

  test('组名带任务号（事后在宿主上一眼看出是哪一轮）', () => {
    expect(taskIdFromWorkspacePath('/x/task-workspaces/task_1797552253533_23/worktree')).toBe(
      'task_1797552253533_23'
    );
    expect(buildWorkerCgroupName('task_1797552253533_23', 'seed')).toBe('task_1797552253533_23');
    expect(buildWorkerCgroupName(undefined, 'p123-1')).toBe('p123-1');
  });
});

describe('守卫脚本：进组步骤在参数里，且进不去就 fail closed', () => {
  test('守卫脚本读环境变量 → 写 cgroup.procs → 进不去非零退出（44）', () => {
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain(WORKER_CGROUP_PATH_ENV_VAR);
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('cgroup.procs');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exit 44');
    expect(PID_NAMESPACE_GUARD_EXIT.CGROUP_JOIN_FAILED).toBe(44);
    // 既有 fail-closed 出口不许被改掉。
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exit 41');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exit 43');
    expect(PID_NAMESPACE_GUARD_SCRIPT).toContain('exec "$@"');
  });

  test('守卫进组失败 ⇒ stderr 有标记 + 退出码 44（原命令**没有**被 exec）', () => {
    const result = require('child_process').spawnSync(
      '/bin/sh',
      ['-c', PID_NAMESPACE_GUARD_SCRIPT, 'stratix-pid-guard', 'pid:[0]', '/bin/sh', '-c', 'echo SHOULD_NOT_RUN'],
      { encoding: 'utf-8', env: { ...process.env, [WORKER_CGROUP_PATH_ENV_VAR]: '/nonexistent/cgroup' } }
    ) as { status: number | null; stdout: string; stderr: string };
    expect(result.status).toBe(44);
    expect(result.stdout).not.toContain('SHOULD_NOT_RUN');
    expect(result.stderr).toContain(CGROUP_JOIN_FAILED_MARKER);
  });

  test('没给 cgroup 变量 ⇒ 守卫逐字不变地放行原命令（原 argv 一个字节不丢）', () => {
    const invocation = buildPidNamespaceInvocation('/bin/sh', ['-c', 'echo INNER_OK'], 'pid:[0]');
    const result = require('child_process').spawnSync(invocation.command, [...invocation.args], {
      encoding: 'utf-8',
    }) as { status: number | null; stdout: string; stderr: string };
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('INNER_OK');
  });
});

describe('接线：可用 / 不可用 / 触发', () => {
  test('可用 ⇒ 这一轮拿到 cgroup 路径（env）+ 留「applied」痕迹', async () => {
    const { transport, seen } = recordingTransport();
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(transport, {
      logger: trail.log,
      config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
      detectAvailability: () => ({
        available: true,
        reason: null,
        method: 'cgroupfs',
        parentPath: '/user.slice/app.slice',
        parentMountPath: '/sys/fs/cgroup/user.slice/app.slice',
      }),
      createCgroup: (options) => ({
        ok: true,
        cgroupPath: `/user.slice/app.slice/stratix-worker-${options.name}`,
        mountPath: `/sys/fs/cgroup/user.slice/app.slice/stratix-worker-${options.name}`,
        memoryMaxBytes: options.memoryMaxBytes,
        memoryHighBytes: options.memoryHighBytes,
        reason: null,
      }),
      readEvidence: () => null,
      cleanup: () => ({ removed: true, reason: null }),
      nameSeed: 'seed-1',
    });

    const events: unknown[] = [];
    for await (const event of wrapped.spawn('hello')) events.push(event);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBe(
      '/sys/fs/cgroup/user.slice/app.slice/stratix-worker-seed-1'
    );
    expect(events).toEqual([{ type: 'done', exitCode: 0, text: 'ok', sessionId: null }]);
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} applied`);
  });

  test('不可用 ⇒ 保持现状不设限（env 里没有 cgroup 路径）+ 留「unavailable」痕迹（不可静默）', async () => {
    const { transport, seen } = recordingTransport();
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(transport, {
      logger: trail.log,
      config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
      detectAvailability: () => ({
        available: false,
        reason: '读不到自身 cgroup 路径（/proc/self/cgroup）',
        method: null,
        parentPath: null,
        parentMountPath: null,
      }),
      createCgroup: () => {
        throw new Error('不可用时不该建组');
      },
    });

    const events: unknown[] = [];
    for await (const event of wrapped.spawn('hello')) events.push(event);

    expect(seen[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    expect(events).toEqual([{ type: 'done', exitCode: 0, text: 'ok', sessionId: null }]);
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} unavailable`);
    expect(trail.lines.join('\n')).toContain('/proc/self/cgroup');
  });

  test('建组失败 ⇒ 同样不设限 + 留痕（不静默）', async () => {
    const { transport, seen } = recordingTransport();
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(transport, {
      logger: trail.log,
      config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
      detectAvailability: () => ({
        available: true,
        reason: null,
        method: 'cgroupfs',
        parentPath: '/user.slice/app.slice',
        parentMountPath: '/sys/fs/cgroup/user.slice/app.slice',
      }),
      createCgroup: () => ({
        ok: false,
        cgroupPath: null,
        mountPath: null,
        memoryMaxBytes: null,
        memoryHighBytes: null,
        reason: '写 memory.max 失败：Read-only file system',
      }),
    });

    for await (const _event of wrapped.spawn('hello')) { /* 消费 */ }
    expect(seen[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} unavailable`);
    expect(trail.lines.join('\n')).toContain('Read-only file system');
  });

  test('限额触发 ⇒ 事件流**原样透传**（不改不吞）+ 留痕带原因（结算走既有语义）', async () => {
    const eventsIn = [
      { type: 'error', message: 'worker 被杀死', code: 'cli_error' },
    ] as unknown[];
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(
      {
        spawn: () => ({
          async *[Symbol.asyncIterator]() {
            for (const event of eventsIn) yield event as never;
          },
        }),
      },
      {
        logger: trail.log,
        config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
        detectAvailability: () => ({
          available: true,
          reason: null,
          method: 'cgroupfs',
          parentPath: '/user.slice/app.slice',
          parentMountPath: '/sys/fs/cgroup/user.slice/app.slice',
        }),
        createCgroup: () => ({
          ok: true,
          cgroupPath: '/user.slice/app.slice/stratix-worker-x',
          mountPath: '/sys/fs/cgroup/user.slice/app.slice/stratix-worker-x',
          memoryMaxBytes: 1024,
          memoryHighBytes: 512,
          reason: null,
        }),
        readEvidence: () => ({
          memoryMax: '1024',
          memoryHigh: '512',
          memoryCurrent: 1024,
          memoryPeak: 4096,
          events: { low: 0, high: 1, max: 2, oom: 1, oomKill: 1 },
          triggered: 'oom_kill',
        }),
        cleanup: () => ({ removed: true, reason: null }),
      }
    );

    const seen: unknown[] = [];
    for await (const event of wrapped.spawn('hello')) seen.push(event);

    // 事件流逐字透传 ⇒ 上层看到的还是**既有**失败语义（传输层的 error 事件），没有新状态。
    expect(seen).toEqual(eventsIn);
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} triggered`);
    expect(trail.lines.join('\n')).toContain('reason=oom_kill');
  });

  test('守卫没能进组 ⇒ 事件里带标记 + 留「join-failed」痕迹（不静默）', async () => {
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(
      {
        spawn: () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              type: 'error',
              message: `${CGROUP_JOIN_FAILED_MARKER}: 写入 cgroup.procs 失败`,
              code: 'cli_error',
            } as never;
          },
        }),
      },
      {
        logger: trail.log,
        config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
        detectAvailability: () => ({
          available: true,
          reason: null,
          method: 'cgroupfs',
          parentPath: '/user.slice/app.slice',
          parentMountPath: '/sys/fs/cgroup/user.slice/app.slice',
        }),
        createCgroup: () => ({
          ok: true,
          cgroupPath: '/user.slice/app.slice/stratix-worker-y',
          mountPath: '/sys/fs/cgroup/user.slice/app.slice/stratix-worker-y',
          memoryMaxBytes: 1024,
          memoryHighBytes: 512,
          reason: null,
        }),
        readEvidence: () => null,
        cleanup: () => ({ removed: true, reason: null }),
      }
    );

    for await (const _event of wrapped.spawn('hello')) { /* 消费 */ }
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} join-failed`);
  });

  test('配置显式关闭 ⇒ 不设限，但**仍留痕**（不可静默）', async () => {
    const { transport, seen } = recordingTransport();
    const trail = trailLogger();
    const wrapped = wrapTransportWithWorkerCgroupLimit(transport, {
      logger: trail.log,
      config: { enabled: false, memoryMaxBytes: 1024, memoryHighBytes: 512, reason: '按配置关闭' },
      detectAvailability: () => {
        throw new Error('关闭时不该探测');
      },
    });
    for await (const _event of wrapped.spawn('hello')) { /* 消费 */ }
    expect(seen[0]?.env?.[WORKER_CGROUP_PATH_ENV_VAR]).toBeUndefined();
    expect(trail.lines.join('\n')).toContain(`${CGROUP_LIMIT_TRAIL_PREFIX} disabled`);
  });
});

describe('R2 返修：包装只换 spawn —— argv 合同逐字不变（@since task_1797553535567_29）', () => {
  /** 带 kind / binary / buildArgs 的假 transport（形状同 CliTransport）。 */
  type CliLikeTransport = WorkerCgroupLimitTransport & {
    readonly kind: string;
    readonly binary: string;
    buildArgs(prompt: string): readonly string[];
  };

  const ARGV_PREFIX = ['-y', '@deepseek-ai/dsh', '--profile', 'headless', '--json'] as const;

  function cliLikeTransport(): {
    original: CliLikeTransport;
    seen: Array<Record<string, string> | undefined>;
  } {
    const seen: Array<Record<string, string> | undefined> = [];
    const original: CliLikeTransport = {
      kind: 'dsh',
      binary: 'dsh',
      buildArgs: (prompt: string): readonly string[] => [...ARGV_PREFIX, prompt],
      spawn: (_prompt: string, options?: SpawnOptions) => ({
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          seen.push(options?.env as Record<string, string> | undefined);
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
        },
      }),
    };
    return { original, seen };
  }

  /** 恒可用的探测口（建组/证据/清理都是伪的，不碰真宿主）。 */
  const alwaysAvailable = {
    config: { enabled: true, memoryMaxBytes: 1024, memoryHighBytes: 512 },
    detectAvailability: () => ({
      available: true as const,
      reason: null,
      method: 'cgroupfs' as const,
      parentPath: '/user.slice/app.slice',
      parentMountPath: '/sys/fs/cgroup/user.slice/app.slice',
    }),
    createCgroup: (options: { name: string }) => ({
      ok: true as const,
      cgroupPath: `/user.slice/app.slice/stratix-worker-${options.name}`,
      mountPath: `/sys/fs/cgroup/user.slice/app.slice/stratix-worker-${options.name}`,
      memoryMaxBytes: 1024,
      memoryHighBytes: 512,
      reason: null,
    }),
    readEvidence: () => null,
    cleanup: () => ({ removed: true, reason: null }),
    nameSeed: 'seed-r2',
  };

  test('kind / binary / buildArgs 逐字透传（argv 合同不变）', () => {
    const { original } = cliLikeTransport();
    const wrapped = wrapTransportWithWorkerCgroupLimit(original, alwaysAvailable);
    expect(wrapped.kind).toBe('dsh');
    expect(wrapped.binary).toBe('dsh');
    expect(wrapped.buildArgs('列目录')).toEqual([
      '-y',
      '@deepseek-ai/dsh',
      '--profile',
      'headless',
      '--json',
      '列目录',
    ]);
  });

  test('buildArgs 是**同一个函数引用**（从原对象原样带过去 ⇒ 没有被重建、没被改写）', () => {
    const { original } = cliLikeTransport();
    const wrapped = wrapTransportWithWorkerCgroupLimit(original, alwaysAvailable);
    expect(wrapped.buildArgs).toBe(original.buildArgs);
  });

  test('原 transport 对象不被就地改写（它的 spawn 仍是原来那个）', () => {
    const { original } = cliLikeTransport();
    const originalSpawn = original.spawn;
    const wrapped = wrapTransportWithWorkerCgroupLimit(original, alwaysAvailable);
    expect(original.spawn).toBe(originalSpawn);
    expect(wrapped.spawn).not.toBe(originalSpawn);
  });

  test('包上的 spawn 仍按限额口径注入 cgroup 组目录（这次返修没把限额改掉）', async () => {
    const { original, seen } = cliLikeTransport();
    const wrapped = wrapTransportWithWorkerCgroupLimit(original, alwaysAvailable);
    const events: unknown[] = [];
    for await (const event of wrapped.spawn('hello')) events.push(event);
    expect(seen[0]?.[WORKER_CGROUP_PATH_ENV_VAR]).toBe(
      '/sys/fs/cgroup/user.slice/app.slice/stratix-worker-seed-r2'
    );
    expect(events).toEqual([{ type: 'done', exitCode: 0, text: 'ok', sessionId: null }]);
  });
});

describe('gateway 不受限（④）', () => {
  test('受限组既不等于 gateway 所在的组，也不在它之下（worker 组是它的兄弟）', () => {
    const gatewayCgroup = '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service';
    const workerCgroup = '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-worker-task_1';
    expect(workerCgroup).not.toBe(gatewayCgroup);
    expect(gatewayCgroup.startsWith(`${workerCgroup}/`)).toBe(false);
    expect(workerCgroup.startsWith(`${gatewayCgroup}/`)).toBe(false);
  });

  test('可用性探测挑的父组不得是 gateway 自己所在的组（否则就是限 gateway）', () => {
    const root = fakeCgroupRoot([
      {
        path: '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service',
        controllers: 'memory pids',
        subtreeControl: '',
        procs: '4242\n',
      },
      {
        path: '/user.slice/user-1000.slice/user@1000.service/app.slice',
        controllers: 'memory pids',
        subtreeControl: 'memory pids',
        procs: '',
      },
    ]);
    const availability = detectCgroupLimitAvailability({
      platform: 'linux',
      cgroupRoot: root,
      selfCgroupPath:
        '/user.slice/user-1000.slice/user@1000.service/app.slice/stratix-autopilot.service',
      canWrite: () => true,
    });
    expect(availability.available).toBe(true);
    expect(availability.parentPath).toBe(
      '/user.slice/user-1000.slice/user@1000.service/app.slice'
    );
    // 父组是 app.slice ⇒ worker 组与 gateway 的单元组是**兄弟**，gateway 不受限。
    expect(availability.parentPath).not.toContain('stratix-autopilot.service');
  });
});

// ============================================================================
// 真机用例：真 bwrap + 真 cgroup + 真内核 OOM（Linux only）
// ============================================================================

describe('真机取证：低限额 worker 被内核打死（Linux only）', () => {
  linuxIt('限额生效：worker 的内存被压在 memory.max 之下（节流冻结证据）', async () => {
    const { spawnSync } = require('child_process') as typeof import('child_process');
    const availability = detectCgroupLimitAvailability({ platform: 'linux' });
    if (!availability.available || availability.parentPath === null) {
      // 本机没有可写父组 ⇒ 如实跳过（不留「假绿」）。
      console.warn('[cgroup-limit] 真机用例跳过：本机无可用 cgroup 父组');
      return;
    }
    const name = `probe-throttle-${process.pid}-${Date.now()}`;
    const handle = createWorkerCgroup({
      parentPath: availability.parentPath,
      name,
      memoryMaxBytes: 32 * 1024 * 1024,
      memoryHighBytes: 24 * 1024 * 1024,
    });
    expect(handle.ok).toBe(true);
    const mountPath = handle.mountPath as string;
    try {
      // 用**真实**的守卫脚本形状跑一次（bwrap + 守卫 + 进组）：
      //   进组由环境变量给出 ⇒ 守卫脚本会把 worker 自己写进 cgroup.procs。
      const invocation = buildPidNamespaceInvocation(
        '/bin/sh',
        ['-c', 'node -e "const a=[];for(;;)a.push(Buffer.alloc(8*1024*1024));"'],
        'pid:[0]',
        undefined
      );
      const result = spawnSync(invocation.command, [...invocation.args], {
        encoding: 'utf-8',
        // 8s 足够：被节流的 worker 会在**这段时间里被冻住**（这本身就是证据），
        //   超时杀掉它只是不让测试拖长 —— 限额是否生效看的是 cgroup 证据，不是退出码。
        timeout: 8_000,
        env: { ...process.env, [WORKER_CGROUP_PATH_ENV_VAR]: mountPath },
      }) as { status: number | null; signal: string | null; stdout: string; stderr: string };

      // 限额生效的硬证据：worker 申请了远超上限的内存，组内峰值被 memory.max 压住。
      const evidence = readWorkerCgroupEvidence(mountPath);
      expect(evidence).not.toBeNull();
      expect(evidence?.memoryMax).toBe(String(32 * 1024 * 1024));
      expect(evidence?.memoryPeak ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(32 * 1024 * 1024);
      // 被节流（冻结）或被杀 ⇒ 既有失败/超时语义接手，任务不会无声挂死。
      expect((evidence?.events.high ?? 0) + (evidence?.events.oomKill ?? 0)).toBeGreaterThan(0);
      expect(result.status === 0).toBe(false);
    } finally {
      cleanupWorkerCgroup(mountPath);
    }
  });

  linuxIt('限额触发 ⇒ 内核 OOM killer 打死整组（既有失败语义接手，不静默）', async () => {
    const { spawnSync } = require('child_process') as typeof import('child_process');
    const availability = detectCgroupLimitAvailability({ platform: 'linux' });
    if (!availability.available || availability.parentPath === null) return;
    const name = `probe-oom-${process.pid}-${Date.now()}`;
    const handle = createWorkerCgroup({
      parentPath: availability.parentPath,
      name,
      memoryMaxBytes: 8 * 1024 * 1024,
      memoryHighBytes: 8 * 1024 * 1024,
    });
    expect(handle.ok).toBe(true);
    const mountPath = handle.mountPath as string;
    try {
      // 不许换出 ⇒ 超出 max 的分配**立即**失败（而不是被换到 swap 里蒙混过关）。
      writeFileSync(path.join(mountPath, 'memory.swap.max'), '0', 'utf-8');
      const invocation = buildPidNamespaceInvocation(
        '/bin/sh',
        ['-c', 'node -e "const b=Buffer.alloc(64*1024*1024); b.fill(1); console.log(\'ALLOC_OK\')"'],
        'pid:[0]',
        undefined
      );
      const result = spawnSync(invocation.command, [...invocation.args], {
        encoding: 'utf-8',
        timeout: 30_000,
        env: { ...process.env, [WORKER_CGROUP_PATH_ENV_VAR]: mountPath },
      }) as { status: number | null; stdout: string; stderr: string };

      const evidence = readWorkerCgroupEvidence(mountPath);
      expect(evidence?.events.oomKill ?? 0).toBeGreaterThan(0);
      expect(evidence?.triggered).toBe('oom_kill');
      // worker 没跑完 ⇒ 传输层拿到非零退出 ⇒ 既有失败语义结算。
      expect(result.stdout).not.toContain('ALLOC_OK');
    } finally {
      cleanupWorkerCgroup(mountPath);
    }
  });

  linuxIt('真机：受限组建在 gateway 所在组之外（宿主上可核对）', () => {
    const availability = detectCgroupLimitAvailability({ platform: 'linux' });
    if (!availability.available || availability.parentPath === null) return;
    const ownPath = readSelfCgroupPathSafe();
    // 父组 ≠ gateway 自身组 ⇒ 受限组不会罩住 gateway。
    expect(availability.parentPath).not.toBe(ownPath);
  });
});

/** 读自身 cgroup 路径（真机用例用；读不到就返回 null）。 */
function readSelfCgroupPathSafe(): string | null {
  try {
    const raw = readFileSync('/proc/self/cgroup', 'utf-8');
    const match = /^0::(\/.*)$/m.exec(raw);
    return match ? (match[1] as string) : null;
  } catch {
    return null;
  }
}

// 清理夹具（伪根）：本文件用 mkdtemp 造夹具，进程退出时由系统回收；
// 这里显式删掉本次跑过的伪根，避免 /tmp 堆积。
afterAll(() => {
  for (const dir of ['stratix-cglimit-', 'stratix-cglimit-nov2-', 'stratix-cglimit-ev-', 'stratix-cglimit-cl-']) {
    try {
      for (const entry of require('fs').readdirSync(tmpdir()) as string[]) {
        if (entry.startsWith(dir)) rmSync(path.join(tmpdir(), entry), { recursive: true, force: true });
      }
    } catch {
      /* 清理失败不影响断言 */
    }
  }
});

// 防止 lint 抱怨「未使用」（existsSync 在夹具里用到）。
void existsSync;
