/**
 * 单测：service 侧经验事件客户端 + 组合端口（app/services/persistence/exp-service-client.ts，
 *   B 轨收尾 / task_159_01）。
 * 覆盖三面：
 *   1. 客户端：写走 service 的 POST /api/storage/exp-events；读走同一台 service 的 GET
 *      （/api/storage/exp-events/:characterId、/api/storage/growth-overview）——
 *      读到的就是写进去的（单一真相源）；
 *   2. 写侧只认 service —— 旧 IPC 写口（已退役）**一次都不会被调**；
 *   3. 读侧的回退纪律：本地直连模式允许回退旧读通道；远程模式不回退（如实报失败，
 *      不返回空态假装正常）。
 * 输入：假 fetch（记调用）+ 假端口。
 * 输出：jest 断言。
 */

import {
  createExpEventPort,
  createServiceExpClient,
  SERVICE_EXP_EVENTS_PATH,
  SERVICE_GROWTH_OVERVIEW_PATH,
} from '../../services/persistence/exp-service-client';
import type { ExpEventApi } from '../../services/persistence/exp-record';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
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
function fakeLegacy(): ExpEventApi & { saveCalls: number; loadCalls: number; overviewCalls: number } {
  const api = {
    saveCalls: 0,
    loadCalls: 0,
    overviewCalls: 0,
    saveExpEvent: async () => {
      api.saveCalls += 1;
      return { ok: true };
    },
    loadExpEvents: async () => {
      api.loadCalls += 1;
      return { ok: true, events: [] };
    },
    growthOverview: async () => {
      api.overviewCalls += 1;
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

describe('service 侧经验事件客户端（读半边 · task_159_01）', () => {
  it('写：POST 到 service 的 /api/storage/exp-events（载荷 = 库行口径）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const client = createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.saveExpEvent({
      characterId: 'char-1',
      delta: 5,
      reason: 'chat_round',
      level: null,
      createdAt: 1700000000000,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_EXP_EVENTS_PATH}`);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toMatchObject({ characterId: 'char-1', delta: 5, reason: 'chat_round' });
  });

  it('读：从同一台 service 取回经验事件（GET + sinceMs 查询串）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: {
        success: true,
        data: {
          characterId: 'char-1',
          sinceMs: 1700000000000,
          events: [
            { id: 1, characterId: 'char-1', delta: 5, reason: 'chat_round', level: null, createdAt: 1700000000001 },
          ],
        },
      },
    }));
    const client = createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.loadExpEvents('char-1', 1700000000000);

    expect(result.ok).toBe(true);
    expect(result.events?.[0]?.delta).toBe(5);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toContain(`${SERVICE_EXP_EVENTS_PATH}/char-1`);
    expect(calls[0].url).toContain('sinceMs=1700000000000');
  });

  it('读：全场活跃度聚合走 /api/storage/growth-overview', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: {
        success: true,
        data: {
          rows: [
            {
              characterId: 'char-1',
              chatCount: 1,
              taskCount: 2,
              expEventCount: 3,
              lastActiveAt: 1700000000000,
            },
          ],
        },
      },
    }));
    const client = createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.growthOverview();

    expect(result.ok).toBe(true);
    expect(result.rows?.[0]?.expEventCount).toBe(3);
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_GROWTH_OVERVIEW_PATH}`);
  });

  it('service 不可达：如实回失败（不假装读到了空态）', async () => {
    const client = createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() });

    const result = await client.loadExpEvents('char-1', 0);

    expect(result.ok).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
    expect(result.events).toBeUndefined();
  });

  it('service 回 400：如实回失败（不把坏形状当空结果）', async () => {
    const { fetchImpl } = fakeFetch(() => ({ status: 400, payload: { success: false, error: 'bad sinceMs' } }));
    const client = createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.loadExpEvents('char-1', Number.NaN);

    expect(result.ok).toBe(false);
    expect(result.error).toBe('bad sinceMs');
  });
});

describe('组合根的经验事件端口（service 优先 + 旧路兜底）', () => {
  it('写：只走 service —— 旧 IPC 写口（已退役）一次都不被调', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.saveExpEvent({
      characterId: 'char-1',
      delta: 5,
      reason: 'chat_round',
      level: null,
      createdAt: 1,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(legacy.saveCalls).toBe(0);
  });

  it('读：service 读得到就用它（不回退旧路）', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      payload: { success: true, data: { characterId: 'c', sinceMs: 0, events: [] } },
    }));
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.loadExpEvents('c', 0);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(0);
  });

  it('读：本地直连模式（允许兜底）→ service 读失败时回退旧读通道（铁律 7：旧路径保留可用）', async () => {
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: true,
      logger: () => undefined,
    });

    const result = await port!.loadExpEvents('c', 0);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(1);
  });

  it('读：本地直连模式 → 活跃度聚合同样可回退旧读通道', async () => {
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: true,
      logger: () => undefined,
    });

    const result = await port!.growthOverview();

    expect(result.ok).toBe(true);
    expect(legacy.overviewCalls).toBe(1);
  });

  it('读：远程模式（不回退）→ 如实报失败，不读 service 之外的地方（不返回空态假装正常）', async () => {
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: false,
      logger: () => undefined,
    });

    const result = await port!.loadExpEvents('c', 0);

    expect(result.ok).toBe(false);
    expect(result.events).toBeUndefined();
    expect(legacy.loadCalls).toBe(0);
  });

  it('读：远程模式 → 活跃度聚合也不回退（两份真相的防线）', async () => {
    const legacy = fakeLegacy();
    const port = createExpEventPort({
      service: createServiceExpClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl: refusedFetch() }),
      legacy,
      allowLegacyFallback: false,
      logger: () => undefined,
    });

    const result = await port!.growthOverview();

    expect(result.ok).toBe(false);
    expect(result.rows).toBeUndefined();
    expect(legacy.overviewCalls).toBe(0);
  });

  it('读：远程模式且 service 未附着时不启用旧路', () => {
    const legacy = fakeLegacy();

    const port = createExpEventPort({ service: null, legacy, allowLegacyFallback: false });

    expect(port).toBeNull();
    expect(legacy.loadCalls).toBe(0);
    expect(legacy.overviewCalls).toBe(0);
  });
});
