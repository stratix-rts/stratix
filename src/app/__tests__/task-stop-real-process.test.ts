/**
 * 文件职责：受控停止在跑的任务 —— **真实进程**验证（@since task_252）。
 *
 * 事故背景（task_1796529617753_9）：一条 running 任务挂了 20 分钟没有产出，
 *   外部 driver 手里只有 `stratix_task_cancel`（只吃 queued）与 `stratix_session_interrupt`
 *   （只吃 peer_chat）⇒ **没有任何受控停止 running 任务的入口**，只能等硬超时。
 *
 * 本文件钉住「停止真的把进程弄死了」这件事 —— 其它单测跑的是脚本化 transport，
 *   证明的是**控制流**；这里跑的是**真子进程**（node），证明的是**后果**：
 *   ① 停止 ⇒ AbortSignal ⇒ killTree ⇒ 真实 CLI 子进程真的退出（pid 不再存在）；
 *   ② PID namespace 那条路（生产 service worker 的默认装配）也一样：ns 内子进程真的没了
 *      （监听端口连不上）。
 *
 * 禁止事项：
 *   1. 用 `pkill` / 按进程名杀 —— 只认本测试自己写下的 pid / 端口，绝不碰别人的进程；
 *   2. 直接 kill 进程冒充产品实现 —— 被测的是**产品的停止入口**（TaskService.stopTask）；
 *   3. 跳过真实进程只验返回值 —— 本文件的存在意义就是那个真进程。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterTask } from '../../core/types';
import { createCliTransport } from '../services/cli-transport/runtime';
import { createNodeProcessFactory } from '../services/cli-transport/node-process';
import type { CliAdapter } from '../services/cli-transport/transport';
import { createTaskService, type TaskService } from '../services/task-service';

// ============================================================================
// 前置条件
// ============================================================================

/** PID namespace 那条路需要真 bwrap（生产 service worker 的默认装配）。 */
const hasBwrap = (): boolean => {
  if (process.platform !== 'linux') return false;
  try {
    return spawnSync('bwrap', ['--version']).status === 0;
  } catch {
    return false;
  }
};

const describeIfBwrap = hasBwrap() ? describe : describe.skip;

// ============================================================================
// 夹具
// ============================================================================

/** 真子进程源码：写下自己的 pid，然后**永远挂着**（模拟卡住的 CLI）。 */
const HANGING_SOURCE = `
const fs = require('fs');
fs.writeFileSync(process.argv[1], String(process.pid));
process.stdout.write('开工了\\n');
setInterval(() => {}, 1000);
`;

/** 真子进程源码（PID namespace 那条路用）：开一个临时端口并把端口写下来。 */
const LISTENER_SOURCE = `
const net = require('net');
const fs = require('fs');
const server = net.createServer(() => {});
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(process.argv[2], String(server.address().port));
});
setInterval(() => {}, 1000);
`;

interface Workspace {
  readonly dir: string;
  readonly pidFile: string;
  readonly portFile: string;
}

interface Harness {
  readonly task: CharacterTask;
  readonly service: TaskService;
  readonly workspace: Workspace;
  status(): string | undefined;
  output(): string | undefined;
}

const workspaces: Workspace[] = [];
const stops: Array<() => void> = [];

function makeWorkspace(): Workspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-t252-'));
  const workspace: Workspace = {
    dir,
    pidFile: path.join(dir, 'pid.txt'),
    portFile: path.join(dir, 'port.txt'),
  };
  workspaces.push(workspace);
  return workspace;
}

/** 等条件成立（真实进程链路只能靠轮询推进）。 */
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 20000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** 进程还活着吗（EPERM 也算活着 —— 那是别人的进程，我们不该碰）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 端口还能连上吗。 */
function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const finish = (alive: boolean): void => {
      socket.destroy();
      resolve(alive);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

// ============================================================================
// 用例
// ============================================================================

describe('受控停止在跑的任务：真实进程确实退出（task_252）', () => {
  let idSeq = 0;

  beforeEach(() => {
    resetBus();
    idSeq = 0;
  });

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    resetBus();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.dir, { recursive: true, force: true });
    }
  });

  /**
   * 起一条真执行环（真 transport + 真子进程），派一条会挂住的任务。
   *
   * @param mode   子进程自报什么（pid / 端口）—— 决定我们怎么验「它真死了」
   * @param namespace 是否走 PID namespace（生产 service worker 的默认装配）
   */
  function startHangingTask(mode: 'pid' | 'port', namespace: boolean): Harness {
    const workspace = makeWorkspace();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [
        {
          id: 'ch-stop',
          name: '止损员',
          persona: '冷静的战术分析师。',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
          skinId: null,
          externalSessionId: null,
        },
      ],
      detectedAgents: [
        { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
      ],
      units: [],
    }));
    const manager = createTaskManager({
      store,
      // 真**纪元**时钟（B-2 @since task_1797517762540_100）：runtime 墙钟与兜底巡检
      //   共用的绝对到期时刻 = `task.startedAt + timeoutMs`，两边拿真实 `Date.now()` 比对。
      //   此前这里钉死假钟 `() => 1234` ⇒ 到期时刻落在 1970 年 ⇒ 墙钟 spawn 即「到点」、
      //   兜底巡检第一拍就补发收尸 abort ⇒ 手动停止还没进门真进程已被「超时」收掉
      //   （task_252 语义被夹具混钟谋杀，不是产品停止链回归）。断言逐字不动，只对齐钟。
      now: () => Date.now(),
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    const source = mode === 'pid' ? HANGING_SOURCE : LISTENER_SOURCE;
    const adapter: CliAdapter = {
      kind: 'claude-code',
      binary: process.execPath, // node 自己 —— 绝对路径，不依赖宿主 PATH
      outputMode: 'text',
      buildArgs: () => ['-e', source, workspace.pidFile, workspace.portFile],
      parseLine: () => [],
    };
    const service = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: () =>
        createCliTransport(adapter, {
          factory: createNodeProcessFactory(namespace ? { pidNamespace: true } : {}),
        }),
    });
    const stop = service.start();
    stops.push(stop);
    const task = manager.assignTask({ characterId: 'ch-stop', prompt: '跑很久的活' });
    if (!task) throw new Error('派发失败');
    return {
      task,
      service,
      workspace,
      status: () => store.getState().tasks?.find((item) => item.id === task.id)?.status,
      output: () => store.getState().tasks?.find((item) => item.id === task.id)?.output,
    };
  }

  it('停止 ⇒ AbortSignal ⇒ killTree：真实 CLI 子进程真的退出（pid 不再存在）', async () => {
    const harness = startHangingTask('pid', false);

    // 等真子进程起来（pid 落盘）。
    await waitFor(() => fs.existsSync(harness.workspace.pidFile), '真子进程起来并写下 pid');
    const pid = Number(fs.readFileSync(harness.workspace.pidFile, 'utf8').trim());
    expect(Number.isFinite(pid)).toBe(true);
    expect(isAlive(pid)).toBe(true);
    await waitFor(() => harness.status() === 'running', '任务进入 running');

    // 走产品的停止入口（唯一权威实现）。
    const outcome = await harness.service.stopTask(harness.task.id, '任务已被 driver「external:mcp」请求停止');
    expect(outcome.ok).toBe(true);

    // 真进程死了（这才是重点：不是只改了状态）。
    await waitFor(() => !isAlive(pid), '真子进程被终止');
    // 终态：既有六态里的 failed（不新增第七态）。
    await waitFor(() => harness.status() === 'failed', '任务收尾为 failed');
    expect(harness.output()).toContain('已中断：');
  });

  describeIfBwrap('PID namespace 那条路（生产 service worker 的默认装配）', () => {
    it('停止 ⇒ ns 内的真子进程也被收掉（监听端口连不上了）', async () => {
      const harness = startHangingTask('port', true);

      await waitFor(() => fs.existsSync(harness.workspace.portFile), 'ns 内子进程开起端口');
      const port = Number(fs.readFileSync(harness.workspace.portFile, 'utf8').trim());
      expect(Number.isFinite(port)).toBe(true);
      expect(await canConnect(port)).toBe(true);
      await waitFor(() => harness.status() === 'running', '任务进入 running');

      const outcome = await harness.service.stopTask(harness.task.id, '停止');
      expect(outcome.ok).toBe(true);

      // ns 内子进程真的没了（端口连不上）。
      await waitFor(async () => !(await canConnect(port)), 'ns 内子进程被收掉');
      await waitFor(() => harness.status() === 'failed', '任务收尾为 failed');
      expect(harness.output()).toContain('已中断：');
    });
  });
});
