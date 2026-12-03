/**
 * 单测：preload 的**旧读通道**仍可用（前后端分离 B 轨收尾 / task_159_01）。
 *
 * why 有这条：读侧切 service API 之后，渲染层**主路**改读 service 的只读 API
 *   （/api/storage/tasks/:characterId、/api/storage/task-stats、/api/storage/exp-events/:characterId、
 *   /api/storage/growth-overview）—— 但旧 IPC 读通道**必须留着**（铁律 7：不删旧代码）：
 *   本地直连模式（service 没起）时，渲染层要靠它们兜底（旧路径全程可用）。
 *
 * 验两件事：
 *   1. preload 仍暴露这四条、且仍 invoke 对应的 IPC 通道（回退路没被掐断）；
 *   2. Electron main 仍注册这四个 handler（源码级回归守卫：旧路径没被删）。
 *
 * 输入：假 electron（contextBridge / ipcRenderer 都是 jest.fn）+ Electron main 的源码文本。
 * 输出：jest 断言。
 */

import * as fs from 'fs';
import * as path from 'path';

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

/** preload 暴露出去的面（宽松形状：这里只关心 gameSave 那几条读通道）。 */
interface PreloadGameSave {
  loadTasks: (characterId: string, limit?: number) => Promise<unknown>;
  loadTaskStats: () => Promise<unknown>;
  loadExpEvents: (characterId: string, sinceMs: number) => Promise<unknown>;
  growthOverview: () => Promise<unknown>;
}

interface PreloadApi {
  gameSave: PreloadGameSave;
}

/** 旧 IPC 读通道的名字（渲染层本地直连模式的回退路）。 */
const LEGACY_READ_CHANNELS = ['game:loadTasks', 'game:taskStats', 'game:loadExpEvents', 'game:growthOverview'] as const;

describe('preload 的旧读通道（B 轨收尾 / task_159_01）', () => {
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

  it('四条旧读通道仍注册在 preload 的 gameSave 面上', () => {
    expect(typeof api.gameSave.loadTasks).toBe('function');
    expect(typeof api.gameSave.loadTaskStats).toBe('function');
    expect(typeof api.gameSave.loadExpEvents).toBe('function');
    expect(typeof api.gameSave.growthOverview).toBe('function');
  });

  it('四条旧读通道仍 invoke 对应的 IPC 通道（本地直连模式的回退路没被掐断）', async () => {
    invoke.mockResolvedValue({ ok: true, tasks: [], rows: [], events: [] });

    await api.gameSave.loadTasks('char-1', 20);
    await api.gameSave.loadTaskStats();
    await api.gameSave.loadExpEvents('char-1', 0);
    await api.gameSave.growthOverview();

    expect(invoke.mock.calls.map((call) => call[0])).toEqual([...LEGACY_READ_CHANNELS]);
  });

  it('Electron main 仍注册这四个 handler（旧 IPC 读路径没被删 —— 铁律 7）', () => {
    const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.ts'), 'utf8');
    for (const channel of LEGACY_READ_CHANNELS) {
      expect(mainSource).toContain(`ipcMain.handle('${channel}'`);
    }
  });
});
