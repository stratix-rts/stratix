/**
 * 文件职责：Electron 主进程 `chat:run` 的 **PID namespace 装配**（task_244_03）——
 *   主进程拉起的两条**真实外部 CLI** 路径（内置 agent / 自定义 agent）都必须显式接
 *   `{ pidNamespace: true }`，与 service worker（src/stratix-gateway/service/task-execution.ts:125）
 *   走**同一份**合同（cli-transport/pid-namespace-command.ts 的 bwrap 包裹 + 内层守卫自检）。
 * 输入：无（自足单测；electron / cli-transport / DB 面全打桩，**不真 spawn、不碰任何真实服务**）。
 * 输出：jest 断言（装配形状）；bwrap 参数合同与 fail closed 语义另见
 *   src/app/__tests__/pid-namespace-command.test.ts（纯合同）与 pid-namespace-process.test.ts（真机）。
 * 禁止事项：
 *   1. 真拉 CLI —— 本单只验「装配形状」（工厂被怎么造出来的、传到了哪条路径）；
 *   2. 跑应用启动链（initializeServices / createWindow / startAgentDetection）—— 那三步连真实服务、
 *      真实窗口与真实探测；本单只调 setupIPC() 注册处理器；
 *   3. 改产品代码来迁就测试。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// ============================================================================
// 夹具（先声明，后被 jest.mock 工厂闭包引用 —— 工厂在 require 时才求值）
// ============================================================================

type IpcHandler = (event: unknown, ...args: any[]) => unknown;

/** ipcMain.handle 注册到的处理器表（按通道名索引）。 */
const ipcHandlers = new Map<string, IpcHandler>();

/** createNodeProcessFactory 的调用记录（每次记 [options]）。 */
const factoryCalls: unknown[][] = [];

/** createTransportFor 的调用记录（每次记 [kind, options, deps]）。 */
const transportForCalls: unknown[][] = [];

/** createTransportForCustomAgent 的调用记录（每次记 [spec, deps]）。 */
const transportForCustomAgentCalls: unknown[][] = [];

/** 假工厂哨兵：断言「transport 拿到的就是这一个被 pidNamespace 造出来的工厂」。 */
const sentinelFactory = { __sentinel: 'pid-namespace-factory' };

/** 假 transport：spawn 出一条空事件流即可（本单不验事件内容）。 */
function fakeTransport(): { spawn: () => AsyncIterable<never> } {
  return {
    spawn: () => ({
      async *[Symbol.asyncIterator](): AsyncIterator<never> {
        /* 空事件流 */
      },
    }),
  };
}

// ============================================================================
// 打桩
// ============================================================================

jest.mock('electron', () => ({
  app: {
    // 永不 resolve：应用启动链（initializeServices / 建窗口 / 起探测）在本单里**不跑**。
    whenReady: () => new Promise<void>(() => undefined),
    on: jest.fn(),
    quit: jest.fn(),
    getPath: jest.fn(() => '/tmp/stratix-electron-chat-run-test'),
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

jest.mock('../../app/services/cli-transport', () => ({
  createNodeProcessFactory: (options?: unknown) => {
    factoryCalls.push([options]);
    return sentinelFactory;
  },
  createTransportFor: (...args: unknown[]) => {
    transportForCalls.push(args);
    return fakeTransport();
  },
  createTransportForCustomAgent: (...args: unknown[]) => {
    transportForCustomAgentCalls.push(args);
    return fakeTransport();
  },
}));

jest.mock('../../stratix-database', () => ({
  getDatabase: () => ({ getDatabase: () => ({ __fakeDb: true }) }),
}));

jest.mock('../../stratix-gateway/dataStoreService', () => ({
  dataStoreService: { isInitialized: () => true },
}));

jest.mock('../../app/services/persistence/custom-agent-dao', () => ({
  ensureCustomAgentsTable: jest.fn(),
  findCustomAgent: jest.fn(() => ({
    id: 'demo',
    name: 'demo',
    runCmdTemplate: 'claude --print',
    outputParser: 'json',
  })),
  loadCustomAgents: jest.fn(() => []),
  insertCustomAgent: jest.fn(),
  deleteCustomAgent: jest.fn(),
}));

// ============================================================================
// 用例
// ============================================================================

describe('Electron 主进程 chat:run 的 PID namespace 装配（task_244_03）', () => {
  beforeAll(() => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mainModule = require('../../electron/main') as { setupIPC: () => void };
      // 只注册 IPC 处理器：不跑应用启动链。
      mainModule.setupIPC();
    });
  });

  beforeEach(() => {
    factoryCalls.length = 0;
    transportForCalls.length = 0;
    transportForCustomAgentCalls.length = 0;
  });

  const chatRunHandler = (): IpcHandler => {
    const handler = ipcHandlers.get('chat:run');
    if (!handler) throw new Error('chat:run 处理器没注册上');
    return handler;
  };

  it('内置 agent 路径：真实工厂带 { pidNamespace: true }', async () => {
    const result = await chatRunHandler()({}, { runId: 'run-builtin', kind: 'claude-code', prompt: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(result).toEqual({ ok: true });
    expect(factoryCalls).toEqual([[{ pidNamespace: true }]]);
    expect(transportForCalls).toHaveLength(1);
  });

  it('自定义 agent 路径：同一条真实工厂（{ pidNamespace: true }）', async () => {
    const result = await chatRunHandler()({}, { runId: 'run-custom', kind: 'custom:demo', prompt: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(result).toEqual({ ok: true });
    expect(factoryCalls).toEqual([[{ pidNamespace: true }]]);
    expect(transportForCustomAgentCalls).toHaveLength(1);
  });

  it('两条路径都把「带隔离的真实工厂」交给 transport（不得退回缺省工厂）', async () => {
    await chatRunHandler()({}, { runId: 'run-builtin-2', kind: 'claude-code', prompt: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));
    const builtinDeps = transportForCalls[0]?.[2] as { factory?: unknown } | undefined;

    await chatRunHandler()({}, { runId: 'run-custom-2', kind: 'custom:demo', prompt: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));
    const customDeps = transportForCustomAgentCalls[0]?.[1] as { factory?: unknown } | undefined;

    expect(builtinDeps?.factory).toBe(sentinelFactory);
    expect(customDeps?.factory).toBe(sentinelFactory);
  });

  it('隔离失败时不得静默改走「宿主直跑」路径（本单只保证装配形状；fail closed 由 node-process 承担）', async () => {
    // 装配面只允许出现一种形状的工厂调用：显式 { pidNamespace: true }，没有第二个（缺省）工厂。
    await chatRunHandler()({}, { runId: 'run-builtin-3', kind: 'claude-code', prompt: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(factoryCalls).toHaveLength(1);
    expect(factoryCalls[0]?.[0]).toEqual({ pidNamespace: true });
    expect(Object.keys(factoryCalls[0]?.[0] as Record<string, unknown>)).toEqual(['pidNamespace']);
  });
});
