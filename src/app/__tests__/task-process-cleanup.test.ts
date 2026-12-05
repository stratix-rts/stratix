/**
 * 文件职责：角色任务终态的**进程回收边界**（@since task_241）——
 *   证明「一条角色任务走到终态后，它自己拉起的 detached 后代（setsid / nohup / double-fork）
 *   不留下运行进程、不占着监听端口」，且**只影响本任务**（owner dev 与并行角色任务毫发无损）。
 *
 * 背景（历史事故 task_1796478839827_4）：任务超时后只终止了 Claude CLI，
 *   worker 用 setsid/nohup 拉起的验收 service / UI 仍监听 7764 / 7766 ——
 *   POSIX 的 `killTree(-pid)` 只覆盖**原进程组**，后代调用 setsid 后换了组就逃出去了。
 *
 * 本文件的边界口径（与生产一致）：
 *   回收边界 = **每个 spawn 一个独立 PID namespace**（bwrap 包裹，service worker 走
 *   `createNodeProcessFactory({ pidNamespace: true })`）——
 *   ns 的 init 退出 ⇒ 内核把 ns 内**所有**进程（含 setsid / double-fork 的后代）一起收掉；
 *   外加 runtime 的**有界 KILL 兜底**（TERM 之后边界仍不退出 ⇒ SIGKILL）。
 *
 * 禁止事项：
 *   1. 复用 7764 / 7766 或任何既有端口 —— 端口一律由内核临时分配（listen(0)）后回报；
 *   2. `pkill` / `fuser -k` / 按进程名或端口通用杀 —— 只按**唯一 argv[0] 标记**认人，
 *      只 signal 本测试自己拉起的 pid；
 *   3. 碰 owner dev / Gateway / OpenClaw / 其他角色任务的进程 —— 一个都不碰；
 *   4. 留残留 —— 收尾（finally）必须把自己的 pid / 临时目录扫干净。
 *
 * 分块：
 *   A. 真机集成测（Linux + 真 bwrap；无 bwrap 时整块 skip，但纯合同测永远跑）；
 *   B. 纯合同测（不需要 bwrap，任何平台都跑）。
 */

import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { createNodeProcessFactory } from '../services/cli-transport/node-process';
import { createCliTransport, KILL_ESCALATION_DELAY_MS } from '../services/cli-transport/runtime';
import type {
  CliAdapter,
  CliTransport,
  ProcessFactory,
  TransportEvent,
} from '../services/cli-transport/transport';

// ============================================================================
// 前置条件（本机没有 bwrap 就整块 skip —— 纯合同测不受影响）
// ============================================================================

const hasBwrap = (): boolean => {
  if (process.platform !== 'linux') return false;
  if (!fs.existsSync('/bin/bash')) return false;
  try {
    return spawnSync('bwrap', ['--version']).status === 0;
  } catch {
    return false;
  }
};

const describeIfBwrap = hasBwrap() ? describe : describe.skip;

// ============================================================================
// 夹具：throwaway 的「CLI + detached 后代 + 持端口 listener」
// ============================================================================

/**
 * detached listener 的源码（node，进程内自开一个临时端口）。
 * why 用 node 而不是 python / nc：node 一定是**跑测试的那个**解释器（process.execPath），
 *   绝对路径 ⇒ 不依赖宿主 PATH，也不需要额外系统包。
 */
const LISTENER_SOURCE = `
const net = require('net');
const fs = require('fs');
const token = process.argv[3];
const server = net.createServer((socket) => {
  socket.write(token);
  socket.end();
});
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(process.argv[2], String(server.address().port));
});
setInterval(() => {}, 1000);
`;

/**
 * 「真 daemon」形状的拉起脚本：外层 bash fork 一次就退出 ⇒ 内层（listener）当场被
 * reparent 到 PID 1。叠加调用方的 `setsid nohup` ⇒ 它既不在原进程组、也不在原会话里 ——
 * `killTree(-pgid)` 打不到它（这正是历史事故里活下来的那种后代）。
 */
const DAEMON_SOURCE = `#!/bin/bash
(
  exec -a "$1" "$2" "$3" "$4" "$5"
) &
exit 0
`;

/** 一个测试工作区（临时目录 + 唯一标记 + listener / daemon 脚本）。 */
interface Workspace {
  /** 临时目录（收尾时删）。 */
  readonly dir: string;
  /** 唯一 argv[0] 标记：靠它认人、靠它清账。 */
  readonly marker: string;
  /** 唯一 token：listener 每次 accept 都先吐它 —— 探测「端口还活着吗」靠它认。 */
  readonly token: string;
  readonly listenerJs: string;
  readonly daemonSh: string;
  readonly readyFile: string;
  /** listener 实际占的端口（读 ready 文件；没起来 ⇒ 0）。 */
  port(): number;
  /** 清账：干掉本工作区还活着的 marker 进程 + 删临时目录。 */
  cleanup(): void;
}

function createWorkspace(tag: string): Workspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `stratix-t241-${tag}-`));
  const marker = `stratix-t241-${tag}-${process.pid}-${Date.now().toString(36)}`;
  const token = `${marker}-token`;
  const listenerJs = path.join(dir, 'listener.js');
  const daemonSh = path.join(dir, 'daemon.sh');
  const readyFile = path.join(dir, 'ready.txt');
  fs.writeFileSync(listenerJs, LISTENER_SOURCE);
  fs.writeFileSync(daemonSh, DAEMON_SOURCE);
  return {
    dir,
    marker,
    token,
    listenerJs,
    daemonSh,
    readyFile,
    port: (): number => {
      try {
        const text = fs.readFileSync(readyFile, 'utf-8').trim();
        const value = Number(text);
        return Number.isFinite(value) ? value : 0;
      } catch {
        return 0;
      }
    },
    cleanup: (): void => {
      // 只杀**本工作区自己**的 marker 进程（测试失败时的兜底清账）。
      for (const pid of pidsByArgv0(marker)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* 已经没了 */
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** CLI 的行为模式。 */
type CliMode = 'exit0' | 'exit3' | 'hang';

/**
 * 造「扮演 CLI 的 shell」的脚本：
 *   ① 用 setsid + nohup + double-fork 拉起持端口的 detached 后代；
 *   ② 等 listener 真的起来（ready 文件非空）—— 夹具无效就直接 exit 90，不冒充通过；
 *   ③ 按模式收尾（正常退出 / 非零退出 / 一直挂着）。
 */
function buildCliScript(ws: Workspace, mode: CliMode): string {
  const tail = mode === 'exit0' ? 'exit 0' : mode === 'exit3' ? 'exit 3' : 'sleep 3600';
  return [
    `setsid nohup /bin/bash "${ws.daemonSh}" "${ws.marker}" "${process.execPath}" "${ws.listenerJs}" "${ws.readyFile}" "${ws.token}" </dev/null >/dev/null 2>&1 &`,
    'i=0',
    `while [ ! -s "${ws.readyFile}" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done`,
    `[ -s "${ws.readyFile}" ] || exit 90`,
    tail,
  ].join('\n');
}

/** 造一条走**真 bwrap 隔离**的 transport（与 service worker 生产装配同形）。 */
function createScenarioTransport(script: string): CliTransport {
  const adapter: CliAdapter = {
    kind: 'claude-code',
    binary: '/bin/bash',
    outputMode: 'text',
    buildArgs: () => ['-c', script],
    parseLine: () => [],
  };
  return createCliTransport(adapter, { factory: createNodeProcessFactory({ pidNamespace: true }) });
}

// ============================================================================
// 小工具
// ============================================================================

/** 按 argv[0] 找 pid（ns 内 pid 不可见，只能靠 argv 标记认人）。 */
function pidsByArgv0(marker: string): number[] {
  const found: number[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf-8');
    } catch {
      continue; // 进程刚好退出
    }
    const parts = raw.split('\0').filter((part) => part.length > 0);
    if (parts[0] === marker) found.push(Number(entry));
  }
  return found;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 探针：**这个端口上还有我们的 listener 吗？**
 *
 * why 不是「能不能 connect 成功」：内核会复活命中 TIME_WAIT 四元组的连接
 *   （RFC 1122 的 TIME_WAIT restart）⇒ connect 成功 ≠ 还有人在服务；
 *   /proc/net/tcp 里的 LISTEN 行也会因「端口号被复用 + 旧连接还没释放」而残留。
 *   两者都会给出假阳性（实测踩过：端口明明没人听，却判成「还活着」）。
 * why 靠 token：listener 每次 accept 都先吐一个**本工作区独有**的 token ——
 *   真有我们的 listener 在服务就一定收到；被复活的旧连接不会带来 token。
 */
function probeListener(port: number, token: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (port <= 0) {
      resolve(false);
      return;
    }
    let received = '';
    let settled = false;
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(received.includes(token)));
    socket.on('data', (chunk: Buffer | string) => {
      received += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
      if (received.includes(token)) finish(true);
    });
    socket.once('connect', () => { /* 连上了：等服务端吐 token */ });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(received.includes(token)));
  });
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`等待超时：${label}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function collectEvents(iterable: AsyncIterable<TransportEvent>): Promise<TransportEvent[]> {
  const out: TransportEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

// ============================================================================
// A. 真机集成测（Linux + 真 bwrap）
// ============================================================================

describeIfBwrap('角色任务终态的进程回收边界（真机 bwrap · detached 后代）', () => {
  it('正常 exit 0：CLI 退出后 detached 后代被回收（标记消失 + 端口连不上）', async () => {
    const ws = createWorkspace('exit0');
    try {
      const transport = createScenarioTransport(buildCliScript(ws, 'exit0'));
      const events = await collectEvents(transport.spawn('跑一轮'));

      expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
      // 夹具有效性：listener 确实起来过（端口是内核临时分配的）。
      expect(ws.port()).toBeGreaterThan(0);

      await waitFor(() => pidsByArgv0(ws.marker).length === 0, 'detached 后代被回收');
      expect(pidsByArgv0(ws.marker)).toHaveLength(0);
      expect(await probeListener(ws.port(), ws.token)).toBe(false);
    } finally {
      ws.cleanup();
    }
  }, 30000);

  it('非零 exit：同样把 detached 后代收掉（不留监听端口）', async () => {
    const ws = createWorkspace('exit3');
    try {
      const transport = createScenarioTransport(buildCliScript(ws, 'exit3'));
      const events = await collectEvents(transport.spawn('跑一轮'));

      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'nonzero_exit' });
      expect(ws.port()).toBeGreaterThan(0);

      await waitFor(() => pidsByArgv0(ws.marker).length === 0, 'detached 后代被回收');
      expect(pidsByArgv0(ws.marker)).toHaveLength(0);
      expect(await probeListener(ws.port(), ws.token)).toBe(false);
    } finally {
      ws.cleanup();
    }
  }, 30000);

  it('AbortSignal 取消：detached 后代被回收（不留监听端口）', async () => {
    const ws = createWorkspace('abort');
    try {
      const controller = new AbortController();
      const transport = createScenarioTransport(buildCliScript(ws, 'hang'));
      const pumping = collectEvents(transport.spawn('跑一轮', { signal: controller.signal }));

      // 等 listener 真的起来再取消（否则测的不是「跑起来之后被取消」）。
      await waitFor(() => ws.port() > 0, 'listener 起来了');
      controller.abort();

      const events = await pumping;
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'aborted' });

      await waitFor(() => pidsByArgv0(ws.marker).length === 0, 'detached 后代被回收');
      expect(pidsByArgv0(ws.marker)).toHaveLength(0);
      expect(await probeListener(ws.port(), ws.token)).toBe(false);
    } finally {
      ws.cleanup();
    }
  }, 30000);

  it('wall-clock 超时：detached 后代被回收（不留监听端口）', async () => {
    const ws = createWorkspace('timeout');
    try {
      const transport = createScenarioTransport(buildCliScript(ws, 'hang'));
      const events = await collectEvents(transport.spawn('跑一轮', { timeoutMs: 1000 }));

      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
      expect(ws.port()).toBeGreaterThan(0);

      await waitFor(() => pidsByArgv0(ws.marker).length === 0, 'detached 后代被回收');
      expect(pidsByArgv0(ws.marker)).toHaveLength(0);
      expect(await probeListener(ws.port(), ws.token)).toBe(false);
    } finally {
      ws.cleanup();
    }
  }, 30000);

  it('并行两任务 + owner dev 替身：只回收目标任务，另外两个毫发无损', async () => {
    const wsA = createWorkspace('par-a');
    const wsB = createWorkspace('par-b');
    const ownerWs = createWorkspace('owner');
    const controllerA = new AbortController();
    const controllerB = new AbortController();
    let ownerPid = 0;
    try {
      // owner dev 替身：**不进任何 ns**（就在宿主侧跑）—— 它必须毫发无损。
      const owner = spawn(
        '/bin/bash',
        ['-c', `exec -a "${ownerWs.marker}" "${process.execPath}" "${ownerWs.listenerJs}" "${ownerWs.readyFile}" "${ownerWs.token}"`],
        { detached: true, stdio: 'ignore' }
      );
      owner.unref();
      ownerPid = owner.pid ?? 0;
      await waitFor(() => ownerWs.port() > 0, 'owner dev 替身起来了');

      // 两个并行角色任务：各自的 ns 互相独立。
      const transportA = createScenarioTransport(buildCliScript(wsA, 'hang'));
      const transportB = createScenarioTransport(buildCliScript(wsB, 'hang'));
      const runA = collectEvents(transportA.spawn('A', { signal: controllerA.signal }));
      const runB = collectEvents(transportB.spawn('B', { signal: controllerB.signal }));
      await waitFor(() => wsA.port() > 0 && wsB.port() > 0, '两个任务的 listener 都起来了');
      expect(await probeListener(wsA.port(), wsA.token)).toBe(true);
      expect(await probeListener(wsB.port(), wsB.token)).toBe(true);

      // 只回收 A。
      controllerA.abort();
      const eventsA = await runA;
      expect(eventsA.at(-1)).toMatchObject({ type: 'error', code: 'aborted' });
      await waitFor(() => pidsByArgv0(wsA.marker).length === 0, 'A 的 detached 后代被回收');
      expect(await probeListener(wsA.port(), wsA.token)).toBe(false);

      // B 与 owner dev 替身不受影响。
      expect(pidsByArgv0(wsB.marker)).toHaveLength(1);
      expect(await probeListener(wsB.port(), wsB.token)).toBe(true);
      expect(isAlive(ownerPid)).toBe(true);
      expect(await probeListener(ownerWs.port(), ownerWs.token)).toBe(true);

      // 收尾：回收 B（否则它会一直挂着）。
      controllerB.abort();
      await runB;
      await waitFor(() => pidsByArgv0(wsB.marker).length === 0, 'B 的 detached 后代被回收');
    } finally {
      controllerA.abort();
      controllerB.abort();
      if (ownerPid > 0) {
        try {
          process.kill(ownerPid, 'SIGKILL');
        } catch {
          /* 已经没了 */
        }
      }
      wsA.cleanup();
      wsB.cleanup();
      ownerWs.cleanup();
    }
  }, 40000);

  it('结构性事实：ns 内原 CLI 不是 PID 1（init 是 bwrap 监督进程），且 ns inode ≠ 宿主 ns', async () => {
    const probe = [
      `echo "cli_pid=$$ init_comm=$(cat /proc/1/comm 2>/dev/null) ns=$(readlink /proc/self/ns/pid)"`,
    ].join('\n');
    const adapter: CliAdapter = {
      kind: 'claude-code',
      binary: '/bin/bash',
      outputMode: 'text',
      buildArgs: () => ['-c', probe],
      parseLine: () => [],
    };
    const transport = createCliTransport(adapter, {
      factory: createNodeProcessFactory({ pidNamespace: true }),
    });

    const events = await collectEvents(transport.spawn('探测'));
    const message = events.find((event) => event.type === 'message');

    expect(message).toBeDefined();
    const text = (message as { text: string }).text;
    const hostNs = fs.readlinkSync('/proc/self/ns/pid');
    // 隔离真的建立了（inode 不同）—— 不是「命令能跑通就算数」。
    expect(text).toContain(`ns=pid:[`);
    expect(text).not.toContain(`ns=${hostNs}`);
    // 原 CLI 不是 ns 的 init：init 是 bwrap 的监督进程（PID 1），CLI 是它的子进程。
    expect(text).toContain('init_comm=bwrap');
    expect(text).not.toContain('cli_pid=1');
  }, 30000);
});

// ============================================================================
// B. 纯合同测（任何平台都跑；不需要 bwrap）
// ============================================================================

/** 一个「不结束」的假工厂：只有被 KILL 才会收尾 —— 用来验有界 KILL 兜底。 */
interface StubFactory {
  readonly factory: ProcessFactory;
  /** 拉起次数（用来等「进程真的起来了」）。 */
  readonly calls: number;
  readonly kills: Array<NodeJS.Signals | undefined>;
  /** 让进程正常结束（模拟 CLI 自己跑完）。 */
  close(): void;
}

function createStubFactory(): StubFactory {
  const kills: Array<NodeJS.Signals | undefined> = [];
  let calls = 0;
  let closed = false;
  let resolveExit: (code: number) => void = () => { /* 占位 */ };
  const exit = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  const endless = async function* (): AsyncIterator<string> {
    while (!closed) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
  };
  const factory: ProcessFactory = () => {
    calls += 1;
    return {
      stdout: { [Symbol.asyncIterator]: endless },
      stderr: { [Symbol.asyncIterator]: endless },
      exit,
      killTree: (signal?: NodeJS.Signals): void => {
        kills.push(signal);
        // TERM 装死（CLI 忽略 SIGTERM 的形状）；只有 KILL 才真的收掉。
        if (signal === 'SIGKILL') {
          closed = true;
          resolveExit(137);
        }
      },
    };
  };
  return {
    factory,
    get calls(): number {
      return calls;
    },
    kills,
    close: (): void => {
      closed = true;
      resolveExit(0);
    },
  };
}

describe('终态回收的合同（纯单测 · 不需要 bwrap）', () => {
  const adapter: CliAdapter = {
    kind: 'claude-code',
    binary: '/bin/bash',
    outputMode: 'text',
    buildArgs: () => ['-c', 'true'],
    parseLine: () => [],
  };

  it('取消后边界仍不退出：有界 KILL 兜底被触发，流以 error{aborted} 收尾', async () => {
    const stub = createStubFactory();
    const transport = createCliTransport(adapter, { factory: stub.factory });
    const controller = new AbortController();

    const pumping = collectEvents(transport.spawn('你好', { signal: controller.signal }));
    await waitFor(() => stub.calls === 1, '进程已拉起');
    controller.abort();

    const events = await pumping;
    expect(stub.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'aborted' });
  }, 30000);

  it('超时路径同样有 KILL 兜底（错误码仍是 timeout）', async () => {
    const stub = createStubFactory();
    const transport = createCliTransport(adapter, { factory: stub.factory });

    const events = await collectEvents(transport.spawn('你好', { timeoutMs: 50 }));

    expect(stub.kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
  }, 30000);

  it('正常完成：一个信号都不发（finally 里不无差别杀别的进程）', async () => {
    const stub = createStubFactory();
    const transport = createCliTransport(adapter, { factory: stub.factory });

    const pumping = collectEvents(transport.spawn('你好'));
    await waitFor(() => stub.calls === 1, '进程已拉起');
    await delay(50);
    stub.close();
    const events = await pumping;

    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
    // 越过 KILL 兜底的窗口也不该补刀（没有 terminate ⇒ 没有兜底定时器）。
    await delay(KILL_ESCALATION_DELAY_MS + 200);
    expect(stub.kills).toEqual([]);
  }, 30000);
});
