/**
 * 单测：service 侧任务记录客户端 + 组合端口（app/services/persistence/task-service-client.ts，
 *   B 轨收尾 / task_159_01）。
 * 覆盖三面：
 *   1. 客户端：写走 service 的 POST /api/storage/tasks；读走同一台 service 的 GET
 *      （/api/storage/tasks/:characterId、/api/storage/task-stats）——
 *      读到的就是写进去的（单一真相源）；
 *   2. 写侧只认 service —— 旧 IPC 写口（已退役）**一次都不会被调**；
 *   3. 读侧的回退纪律：本地直连模式的未过滤读取允许回退旧读通道；要求 instanceId 过滤时
 *      旧 IPC 如实报不支持，远程模式不回退（不返回空态假装正常）。
 * 输入：假 fetch（记调用）+ 假端口。
 * 输出：jest 断言。
 */

import {
  createServiceTaskClient,
  createTaskRecordPort,
  SERVICE_TASK_STATS_PATH,
  SERVICE_TASKS_PATH,
} from '../../services/persistence/task-service-client';
import type { TaskRecordApi } from '../../services/persistence/task-record';
import type { PersistedTaskRecord } from '../../services/persistence/task-record-dao';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

/** 一条任务快照（库行口径）。 */
function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-1',
    characterId: 'char-1',
    prompt: '干活',
    status: 'completed',
    output: '干完了',
    createdAt: 1700000000000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

/** 造一个假 fetch：按 url 形状回固定响应，并把调用记下来。 */
function fakeFetch(
  handler: (call: FetchCall) => { status?: number; payload: unknown }
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call: FetchCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const { status = 200, payload } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
    } as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** 造一个假旧端口（preload 的 IPC 面形状）。 */
function fakeLegacy(): TaskRecordApi & { saveCalls: number; loadCalls: number; statsCalls: number } {
  const api = {
    saveCalls: 0,
    loadCalls: 0,
    statsCalls: 0,
    saveTask: async () => {
      api.saveCalls += 1;
      return { ok: true };
    },
    loadTasks: async () => {
      api.loadCalls += 1;
      return { ok: true, tasks: [] };
    },
    loadTaskStats: async () => {
      api.statsCalls += 1;
      return { ok: true, rows: [] };
    },
  };
  return api;
}

/** 造一个「service 不可达」的 fetch（连接被拒）。 */
function refusedFetch(): typeof fetch {
  return (async () => {
    throw new Error('connect ECONNREFUSED');
  }) as unknown as typeof fetch;
}

describe('service 侧任务记录客户端（读半边 · task_159_01）', () => {
  it('写：POST 到 service 的 /api/storage/tasks（载荷 = 库行口径）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.saveTask(task());

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_TASKS_PATH}`);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toMatchObject({ id: 'task-1', characterId: 'char-1', status: 'completed' });
  });

  it('写：副本归属 instanceId 随载荷带上（@since task_161 —— 白名单漏字段 = 那一列永远写不进去）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    await client.saveTask(task({ instanceId: 'wsp_sandbox' }));

    expect((calls[0].body as Record<string, unknown>).instanceId).toBe('wsp_sandbox');
  });

  it('写：缺省 / null 的副本归属**不带该键**（未归属 ≠ 归属丢失，DAO 侧 COALESCE 保留旧值）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    await client.saveTask(task());
    await client.saveTask(task({ instanceId: null }));

    expect('instanceId' in (calls[0].body as Record<string, unknown>)).toBe(false);
    expect('instanceId' in (calls[1].body as Record<string, unknown>)).toBe(false);
  });

  it('读：从同一台 service 取回任务列表（GET + limit 查询串）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'char-1', limit: 20, tasks: [task()] } },
    }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.loadTasks('char-1', 20, { instanceId: 'wsp_a' });

    expect(result.ok).toBe(true);
    expect(result.tasks?.[0]?.id).toBe('task-1');
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toContain(`${SERVICE_TASKS_PATH}/char-1`);
    expect(calls[0].url).toContain('limit=20');
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('instanceId')).toBe('wsp_a');
  });

  it('读：不传 limit 时不带查询串（窗口缺省交给 service 收紧 —— 口径只有一份）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'char-1', limit: 20, tasks: [] } },
    }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    await client.loadTasks('char-1');

    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_TASKS_PATH}/char-1`);
  });

  it('读：instanceId 经查询串安全编码，角色 id 继续独立转义', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'char/1', limit: 20, tasks: [] } },
    }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });
    const instanceId = 'wsp_a/东区 ?&=#';

    await client.loadTasks('char/1', 20, { instanceId });

    const url = new URL(calls[0].url);
    expect(calls[0].url).toContain(`${SERVICE_TASKS_PATH}/char%2F1`);
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('instanceId')).toBe(instanceId);
  });

  it('读：未传 options 或 instanceId 为 undefined 时不带 instanceId 键', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'char-1', limit: 20, tasks: [] } },
    }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    await client.loadTasks('char-1', 20);
    await client.loadTasks('char-1', 20, { instanceId: undefined });

    expect(new URL(calls[0].url).searchParams.has('instanceId')).toBe(false);
    expect(new URL(calls[1].url).searchParams.has('instanceId')).toBe(false);
  });

  it('读：任务统计走 /api/storage/task-stats', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: {
        success: true,
        data: { rows: [{ characterId: 'char-1', status: 'completed', count: 3, avgDurationMs: 1200 }] },
      },
    }));
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.loadTaskStats();

    expect(result.ok).toBe(true);
    expect(result.rows?.[0]?.count).toBe(3);
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_TASK_STATS_PATH}`);
  });

  it('service 不可达：如实回失败（不假装读到了空态）', async () => {
    const client = createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() });

    const result = await client.loadTasks('char-1', 20);

    expect(result.ok).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
    expect(result.tasks).toBeUndefined();
  });
});

describe('组合根的任务记录端口（service 优先 + 旧路兜底）', () => {
  it('写：只走 service —— 旧 IPC 写口（已退役）一次都不被调', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const legacy = fakeLegacy();
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.saveTask(task());

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(legacy.saveCalls).toBe(0);
  });

  it('读：service 读得到就用它（不回退旧路）', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'c', limit: 20, tasks: [] } },
    }));
    const legacy = fakeLegacy();
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.loadTasks('c', 20);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(0);
  });

  it('读：getInstanceId 每次现取，A/B 切换不会冻结在首次副本', async () => {
    const readCalls: Array<{ characterId: string; limit?: number; instanceId?: string }> = [];
    const service: TaskRecordApi = {
      saveTask: async () => ({ ok: true }),
      loadTasks: async (characterId, limit, readOptions) => {
        readCalls.push({ characterId, limit, instanceId: readOptions?.instanceId });
        return { ok: true, tasks: [] };
      },
      loadTaskStats: async () => ({ ok: true, rows: [] }),
    };
    let currentInstanceId: string | null = 'wsp_a';
    const getInstanceId = jest.fn(() => currentInstanceId);
    const port = createTaskRecordPort({ service, getInstanceId });

    await port!.loadTasks('char-1', 20);
    currentInstanceId = 'wsp_b';
    await port!.loadTasks('char-1', 20);

    expect(getInstanceId).toHaveBeenCalledTimes(2);
    expect(readCalls).toEqual([
      { characterId: 'char-1', limit: 20, instanceId: 'wsp_a' },
      { characterId: 'char-1', limit: 20, instanceId: 'wsp_b' },
    ]);
  });

  it('读：本地直连且要求副本过滤时，service 失败后拒绝旧 IPC 跨副本回退，并复用同一快照', async () => {
    const readCalls: Array<{ characterId: string; limit?: number; instanceId?: string }> = [];
    const service: TaskRecordApi = {
      saveTask: async () => ({ ok: true }),
      loadTasks: async (characterId, limit, readOptions) => {
        readCalls.push({ characterId, limit, instanceId: readOptions?.instanceId });
        return { ok: false, error: 'service unavailable' };
      },
      loadTaskStats: async () => ({ ok: true, rows: [] }),
    };
    const legacy = fakeLegacy();
    let currentInstanceId: string | null = 'wsp_a';
    const getInstanceId = jest.fn(() => {
      const snapshot = currentInstanceId;
      currentInstanceId = 'wsp_b';
      return snapshot;
    });
    const port = createTaskRecordPort({
      service,
      legacy,
      allowLegacyFallback: true,
      getInstanceId,
      logger: () => undefined,
    });

    const result = await port!.loadTasks('char-1', 20);

    expect(result.ok).toBe(false);
    expect(result.tasks).toBeUndefined();
    expect(result.error).toContain('legacy IPC game:loadTasks does not support instanceId filtering');
    expect(result.error).toContain('wsp_a');
    expect(legacy.loadCalls).toBe(0);
    expect(getInstanceId).toHaveBeenCalledTimes(1);
    expect(readCalls).toEqual([{ characterId: 'char-1', limit: 20, instanceId: 'wsp_a' }]);
  });

  it('读：无 service 时，带副本过滤的本地旧 IPC 组合同样如实失败', async () => {
    const legacy = fakeLegacy();
    const getInstanceId = jest.fn(() => 'wsp_a');
    const port = createTaskRecordPort({
      service: null,
      legacy,
      allowLegacyFallback: true,
      getInstanceId,
    });

    const result = await port!.loadTasks('char-1', 20);

    expect(result.ok).toBe(false);
    expect(result.tasks).toBeUndefined();
    expect(result.error).toMatch(/旧 IPC|legacy IPC/);
    expect(result.error).toMatch(/instanceId|副本过滤/);
    expect(legacy.loadCalls).toBe(0);
    expect(getInstanceId).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined, ''])('读：instanceId=%s 视为未过滤，旧 IPC 仍按原二参回退', async (instanceId) => {
    const legacy = fakeLegacy();
    const legacyLoadTasks = jest.spyOn(legacy, 'loadTasks');
    const getInstanceId = jest.fn(() => instanceId);
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: true,
      getInstanceId,
      logger: () => undefined,
    });

    const result = await port!.loadTasks('c', 20);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(1);
    expect(getInstanceId).toHaveBeenCalledTimes(1);
    expect(legacyLoadTasks).toHaveBeenCalledWith('c', 20);
    expect(legacyLoadTasks.mock.calls[0]).toHaveLength(2);
  });

  it('读：本地直连模式（允许兜底）→ service 读失败时回退旧读通道（铁律 7：旧路径保留可用）', async () => {
    const legacy = fakeLegacy();
    const legacyLoadTasks = jest.spyOn(legacy, 'loadTasks');
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: true,
      logger: () => undefined,
    });

    const result = await port!.loadTasks('c', 20);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(1);
    expect(legacyLoadTasks).toHaveBeenCalledWith('c', 20);
    expect(legacyLoadTasks.mock.calls[0]).toHaveLength(2);
  });

  it('读：本地直连模式 → 任务统计同样可回退旧读通道', async () => {
    const legacy = fakeLegacy();
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: true,
      logger: () => undefined,
    });

    const result = await port!.loadTaskStats();

    expect(result.ok).toBe(true);
    expect(legacy.statsCalls).toBe(1);
  });

  it('读：远程模式（不回退）→ 如实报失败，不读 service 之外的地方（不返回空态假装正常）', async () => {
    const legacy = fakeLegacy();
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: false,
      logger: () => undefined,
    });

    const result = await port!.loadTasks('c', 20);

    expect(result.ok).toBe(false);
    expect(result.tasks).toBeUndefined();
    expect(legacy.loadCalls).toBe(0);
  });

  it('读：远程模式 → 任务统计也不回退（两份真相的防线）', async () => {
    const legacy = fakeLegacy();
    const port = createTaskRecordPort({
      service: createServiceTaskClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: false,
      logger: () => undefined,
    });

    const result = await port!.loadTaskStats();

    expect(result.ok).toBe(false);
    expect(result.rows).toBeUndefined();
    expect(legacy.statsCalls).toBe(0);
  });

  it('读：远程模式且 service 未附着时不启用旧路', () => {
    const legacy = fakeLegacy();

    const port = createTaskRecordPort({ service: null, legacy, allowLegacyFallback: false });

    expect(port).toBeNull();
    expect(legacy.loadCalls).toBe(0);
    expect(legacy.statsCalls).toBe(0);
  });
});
