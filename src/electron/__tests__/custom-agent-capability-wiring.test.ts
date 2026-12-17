/**
 * 文件职责：Electron 主进程**自定义 agent 三个能力声明的装配接线**守卫
 *   （@since task_1797539918077_27 · P1-4 R4）——
 *   两条接线各钉一处：
 *     1. `customAgent:create` —— 注册时三个声明**一并落库**（丢了就等于注册行没开这个能力）；
 *        返回的 find 必须是**读回同一份值**（注册→读回即消失是最难查的一类丢字段）。
 *     2. `chat:run`（自定义段）—— **注册行是唯一 spec 来源**：三个声明原样透传给
 *        `createTransportForCustomAgent`（不另造配置副本；未声明 ⇒ 键缺席）。
 *
 * 输入：无（自足单测；electron / cli-transport / DB 面全打桩，**不真 spawn、不碰任何真实服务**）。
 * 输出：jest 断言（装配形状）。
 * 禁止事项：
 *   1. 真拉 CLI / 真建库 —— 本单只验「装配形状」（传下去的是什么）；
 *   2. 跑应用启动链（initializeServices / createWindow / startAgentDetection）；
 *   3. 改产品代码来迁就测试。
 */

// 模块边界：本文件含 IpcHandler / ipcHandlers / transportForCustomAgentCalls 等顶层声明，
// 无 import/export 时会被 TS 当全局脚本，与 jest 全量集成跑法下的其它测试文件冲突（TS2300/TS2451）。
export {};

/* eslint-disable @typescript-eslint/no-explicit-any */

// ============================================================================
// 夹具（先声明，后被 jest.mock 工厂闭包引用 —— 工厂在 require 时才求值）
// ============================================================================

type IpcHandler = (event: unknown, ...args: any[]) => unknown;

/** ipcMain.handle 注册到的处理器表（按通道名索引）。 */
const ipcHandlers = new Map<string, IpcHandler>();

/** createTransportForCustomAgent 的调用记录（每次记 [spec, deps]）。 */
const transportForCustomAgentCalls: unknown[][] = [];

/** insertCustomAgent 的调用记录（每次记 [db, record]）。 */
const insertCustomAgentCalls: Array<{ record: Record<string, unknown> }> = [];

/** findCustomAgent 的回执（模拟「读回同一份值」）。 */
let findResult: Record<string, unknown> | null = null;

/** 注册行（chat:run 自定义段读它）。 */
const registration: Record<string, unknown> = {
  id: 'demo',
  name: 'Demo',
  probeCmd: 'demo --version',
  runCmdTemplate: 'demo ask {prompt}',
  outputParser: 'json',
  stdinPayload: true,
  responseSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
  watchdogTimeoutMs: 4200,
};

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
    getPath: jest.fn(() => '/tmp/stratix-electron-custom-capability-test'),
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
  createNodeProcessFactory: () => ({ __sentinel: 'pid-namespace-factory' }),
  createTransportFor: () => fakeTransport(),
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
  findCustomAgent: jest.fn((_db: unknown, id: string) => (id === 'demo' ? registration : findResult)),
  loadCustomAgents: jest.fn(() => []),
  insertCustomAgent: jest.fn((_db: unknown, record: Record<string, unknown>) => {
    insertCustomAgentCalls.push({ record });
    findResult = record;
  }),
  deleteCustomAgent: jest.fn(),
}));

// ============================================================================
// 用例
// ============================================================================

describe('Electron 主进程：自定义 agent 三能力声明的装配（task_1797539918077_27）', () => {
  beforeAll(() => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mainModule = require('../../electron/main') as { setupIPC: () => void };
      // 只注册 IPC 处理器：不跑应用启动链。
      mainModule.setupIPC();
    });
  });

  beforeEach(() => {
    transportForCustomAgentCalls.length = 0;
    insertCustomAgentCalls.length = 0;
    findResult = null;
  });

  const handlerOf = (channel: string): IpcHandler => {
    const handler = ipcHandlers.get(channel);
    if (!handler) throw new Error(`${channel} 处理器没注册上`);
    return handler;
  };

  it('customAgent:create：三个声明一并落库，且返回的 find 读回同一份值', async () => {
    const result = await handlerOf('customAgent:create')(
      {},
      {
        name: 'Demo Agent',
        probeCmd: 'demo --version',
        runCmdTemplate: 'demo ask {prompt}',
        outputParser: 'json',
        stdinPayload: true,
        responseSchema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
        watchdogTimeoutMs: 4200,
      }
    );

    expect(insertCustomAgentCalls).toHaveLength(1);
    const inserted = insertCustomAgentCalls[0]?.record ?? {};
    expect(inserted).toMatchObject({
      id: 'demo-agent',
      stdinPayload: true,
      watchdogTimeoutMs: 4200,
    });
    expect(inserted.responseSchema).toEqual({
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    });
    // 返回值 = 读回同一份值（注册→读回即消失是最难查的一类丢字段）。
    expect(result).toEqual({ ok: true, agent: inserted });
  });

  it('customAgent:create：未声明三字段时**不加键**（不写 false / null 冒充「声明了 false」）', async () => {
    const result = await handlerOf('customAgent:create')(
      {},
      {
        name: 'Plain Agent',
        probeCmd: 'plain --version',
        runCmdTemplate: 'plain ask {prompt}',
        outputParser: 'plain',
      }
    );

    const inserted = insertCustomAgentCalls[0]?.record ?? {};
    expect('stdinPayload' in inserted).toBe(false);
    expect('responseSchema' in inserted).toBe(false);
    expect('watchdogTimeoutMs' in inserted).toBe(false);
    expect(result).toEqual({ ok: true, agent: inserted });
  });

  it('chat:run（自定义段）：注册行是唯一 spec 来源 —— 三个声明原样透传', async () => {
    const result = await handlerOf('chat:run')(
      {},
      { runId: 'run-custom', kind: 'custom:demo', prompt: 'hi' }
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(result).toEqual({ ok: true });
    expect(transportForCustomAgentCalls).toHaveLength(1);
    const spec = transportForCustomAgentCalls[0]?.[0] as Record<string, unknown>;
    expect(spec).toMatchObject({
      id: 'demo',
      runCmdTemplate: 'demo ask {prompt}',
      outputParser: 'json',
      stdinPayload: true,
      watchdogTimeoutMs: 4200,
    });
    expect(spec.responseSchema).toEqual(registration.responseSchema);
  });
});
