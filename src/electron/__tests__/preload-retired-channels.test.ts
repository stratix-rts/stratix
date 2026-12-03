/**
 * 单测：preload 的**已退役写通道**（前后端分离 A4 收尾 / task_158）。
 *
 * why 有这条：Electron main 里的 game:saveChatMessage / game:saveExpEvent 两条写通道
 *   在 A3 就已退役（主进程不再注册 handler）—— 而 preload 还在 invoke 它们 ⇒
 *   渲染层每写一条消息/事件，Electron 就往 stderr 报一次
 *   「Error occurred in handler for 'game:saveChatMessage': No handler registered」。
 *   那是**真实的数据丢失**的现场（消息一条不落库）。
 *
 * 验三件事：
 *   1. 写通道不再 invoke 已退役的 IPC 通道（stderr 不再报 No handler registered）；
 *   2. 它们如实回「写侧已迁 service」（不假装写成功，也不炸 Electron 日志）；
 *   3. 旧**读**通道原样保留（铁律 7：不删旧代码，本地直连模式仍可用）。
 *
 * 输入：假 electron（contextBridge / ipcRenderer 都是 jest.fn）。
 * 输出：jest 断言。
 */

const exposeInMainWorld = jest.fn((..._args: unknown[]): void => undefined);
const invoke = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({ ok: true }));
const on = jest.fn((..._args: unknown[]): void => undefined);
const off = jest.fn((..._args: unknown[]): void => undefined);

jest.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (...args: unknown[]) => exposeInMainWorld(...args) },
  ipcRenderer: {
    invoke: (...args: unknown[]) => invoke(...args),
    on: (...args: unknown[]) => on(...args),
    off: (...args: unknown[]) => off(...args),
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}));

/** preload 暴露出去的面（宽松形状：这里只关心 gameSave 那几条）。 */
interface PreloadGameSave {
  saveChatMessage: (message: unknown) => Promise<{ ok: boolean; error?: string }>;
  saveExpEvent: (insert: unknown) => Promise<{ ok: boolean; error?: string }>;
  saveTask: (record: unknown) => Promise<{ ok: boolean; error?: string }>;
  loadChatMessages: (characterId: string, limit?: number) => Promise<unknown>;
  loadEarlierChatMessages: (characterId: string, beforeId: number, limit?: number) => Promise<unknown>;
}

interface PreloadApi {
  gameSave: PreloadGameSave;
}

describe('preload 的已退役写通道（A4 收尾 / task_158）', () => {
  let api: PreloadApi;

  beforeAll(() => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require('../../electron/preload');
    });
    const call = exposeInMainWorld.mock.calls.find((args) => args[0] === 'electronAPI');
    api = (call?.[1] ?? {}) as PreloadApi;
  });

  beforeEach(() => {
    invoke.mockClear();
  });

  it('saveChatMessage：不再 invoke 已退役的 game:saveChatMessage 通道', async () => {
    const result = await api.gameSave.saveChatMessage({
      characterId: 'char-1',
      role: 'user',
      content: '在吗',
      createdAt: 1,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('service');
  });

  it('saveExpEvent：不再 invoke 已退役的 game:saveExpEvent 通道', async () => {
    const result = await api.gameSave.saveExpEvent({
      characterId: 'char-1',
      delta: 5,
      reason: 'chat_round',
      level: null,
      createdAt: 1,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('service');
  });

  it('saveTask：不再 invoke 已退役的 game:saveTask 通道', async () => {
    const result = await api.gameSave.saveTask({
      id: 'task-1',
      characterId: 'char-1',
      prompt: '干活',
      status: 'completed',
      output: '干完了',
      createdAt: 1,
      startedAt: null,
      endedAt: null,
    });

    expect(invoke).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('service');
  });

  it('旧读通道原样保留（本地直连模式仍可用 —— 铁律 7：不删旧代码）', async () => {
    invoke.mockResolvedValue({ ok: true, messages: [] });

    await api.gameSave.loadChatMessages('char-1', 50);
    await api.gameSave.loadEarlierChatMessages('char-1', 7, 50);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][0]).toBe('game:loadChatMessages');
    expect(invoke.mock.calls[1][0]).toBe('game:loadEarlierChatMessages');
  });
});
