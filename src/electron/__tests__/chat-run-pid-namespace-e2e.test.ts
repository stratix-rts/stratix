/**
 * 文件职责：Electron 主进程 `chat:run` 的 **PID namespace 真机端到端**（task_244_03）——
 *   证明主进程拉起的真实外部 CLI **确实跑在独立 PID namespace 里**，而不是「命令能跑通就算数」
 *   （未隔离时 CLI 一样能跑 —— 那正是 task_244_01 指出过的判据陷阱）。
 *   两条证据：
 *     ① 沙箱内 `readlink /proc/self/ns/pid` 的 inode **≠ 宿主**的 inode（隔离真的建立了）；
 *     ② bwrap 缺失时**宿主直跑没发生**（CLI 没被执行 ⇒ fail closed，不留退路）。
 * 输入：真 bwrap（Linux，无 bwrap 时第 ① 条整块 skip）；实验对象**只有本测试自己拉起的
 *   throwaway `/bin/sh`**（读一个 ns inode 就退出），不碰 Gateway / 既有 worker / 任何真实服务。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 用真 CLI（claude / codex …）做实验 —— 只用 `/bin/sh`；
 *   2. 给 Gateway 或任何既有进程发信号 —— 本文件不 kill 任何外部 pid；
 *   3. 引入真实 DB —— DB 面全打桩（只造一条自定义 agent 注册行）。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ============================================================================
// 夹具
// ============================================================================

type IpcHandler = (event: unknown, ...args: any[]) => unknown;

/** ipcMain.handle 注册到的处理器表（按通道名索引）。 */
const ipcHandlers = new Map<string, IpcHandler>();

/** 自定义 agent 注册行（模板把 prompt 当成一条 shell 脚本跑 —— 试验用）。 */
const REGISTRATION = {
  id: 'nsprobe',
  name: 'nsprobe',
  runCmdTemplate: '/bin/sh -c {prompt}',
  outputParser: 'plain',
};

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
// 打桩（cli-transport **不打桩** —— 本单要真跑）
// ============================================================================

jest.mock('electron', () => ({
  app: {
    // 永不 resolve：应用启动链（initializeServices / 建窗口 / 起探测）在本单里**不跑**。
    whenReady: () => new Promise<void>(() => undefined),
    on: jest.fn(),
    quit: jest.fn(),
    getPath: jest.fn(() => '/tmp/stratix-electron-chat-run-e2e'),
  },
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return [];
    }
  },
  ipcMain: {
    handle: jest.fn((channel: string, handler: IpcHandler) => {
      ipcHandlers.set(channel, handler);
    }),
  },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showOpenDialog: jest.fn() },
}));

jest.mock('../../stratix-database', () => ({
  getDatabase: () => ({ getDatabase: () => ({ __fakeDb: true }) }),
}));

jest.mock('../../stratix-gateway/dataStoreService', () => ({
  dataStoreService: { isInitialized: () => true },
}));

jest.mock('../../app/services/persistence/custom-agent-dao', () => ({
  ensureCustomAgentsTable: jest.fn(),
  findCustomAgent: jest.fn(() => REGISTRATION),
  loadCustomAgents: jest.fn(() => []),
  insertCustomAgent: jest.fn(),
  deleteCustomAgent: jest.fn(),
}));

// ============================================================================
// 用例
// ============================================================================

// Linux + bwrap 专属真机合同；macOS 无 /proc/pid namespace，降级行为由工厂单测覆盖。
describeIfBwrap('Electron chat:run 的 PID namespace 隔离（真机端到端 · throwaway /bin/sh）', () => {
  let workspace: string;

  beforeAll(() => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mainModule = require('../../electron/main') as { setupIPC: () => void };
      mainModule.setupIPC();
    });
  });

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-chatrun-ns-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const chatRunHandler = (): IpcHandler => {
    const handler = ipcHandlers.get('chat:run');
    if (!handler) throw new Error('chat:run 处理器没注册上');
    return handler;
  };

  const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 15000): Promise<void> => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  it('沙箱内看到的 PID namespace inode ≠ 宿主的（隔离真的建立了）', async () => {
    const marker = path.join(workspace, 'ns.txt');
    const result = await chatRunHandler()(
      {},
      {
        runId: 'run-e2e-ns',
        kind: 'custom:nsprobe',
        prompt: `readlink /proc/self/ns/pid > ${marker}`,
      }
    );
    expect(result).toEqual({ ok: true });

    await waitFor(() => fs.existsSync(marker), '沙箱内的 CLI 跑完并写下 ns inode');
    const inside = fs.readFileSync(marker, 'utf-8').trim();
    const host = fs.readlinkSync('/proc/self/ns/pid').trim();

    expect(inside).toMatch(/^pid:\[\d+\]$/);
    expect(inside).not.toBe(host);
  });

  it('bwrap 缺失 ⇒ fail closed：宿主直跑没发生（CLI 没被执行）', async () => {
    const marker = path.join(workspace, 'never.txt');
    const previousPath = process.env.PATH;
    // PATH 里没有 bwrap ⇒ 隔离建不起来 ⇒ 必须拒绝执行，**不得**退回宿主直跑原命令。
    process.env.PATH = workspace;
    try {
      const result = await chatRunHandler()(
        {},
        {
          runId: 'run-e2e-failclosed',
          kind: 'custom:nsprobe',
          prompt: `touch ${marker}`,
        }
      );
      expect(result).toEqual({ ok: true });

      // 给它一点时间「跑完」（正常路径下 marker 会立刻出现；fail closed 路径下永远不出现）。
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });
});
