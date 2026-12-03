/**
 * 单测：service 侧对话历史客户端 + 组合端口（app/services/persistence/chat-service-client.ts，
 *   前后端分离 A4 收尾 / task_158）。
 * 覆盖三面：
 *   1. 客户端：写走 service 的 POST /api/storage/chat；读走同一台 service 的 GET（读到的
 *      就是写进去的 —— 单一真相源）；
 *   2. 写侧只认 service —— 旧 IPC 写口（已退役）**一次都不会被调**（这是「渲染进程不再
 *      invoke 已退役的写通道」的端口级证据）；
 *   3. 读侧的回退纪律：本地直连模式允许回退旧读通道；远程模式不回退（如实报失败，
 *      不返回空态假装正常）。
 * 输入：假 fetch（记调用）+ 假端口。
 * 输出：jest 断言。
 */

import {
  createChatHistoryPort,
  createServiceChatClient,
  SERVICE_CHAT_PATH,
} from '../../services/persistence/chat-service-client';
import type { ChatHistoryApi, ChatHistoryLoadResult } from '../../services/persistence/chat-history';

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
function fakeLegacy(): ChatHistoryApi & { saveCalls: number; loadCalls: number } {
  const api = {
    saveCalls: 0,
    loadCalls: 0,
    saveMessage: async () => {
      api.saveCalls += 1;
      return { ok: true };
    },
    loadMessages: async (): Promise<ChatHistoryLoadResult> => {
      api.loadCalls += 1;
      return { ok: true, messages: [] };
    },
  };
  return api;
}

describe('service 侧对话历史客户端', () => {
  it('写：POST 到 service 的 /api/storage/chat（载荷 = 库行口径 content）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const client = createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.saveMessage({
      characterId: 'char-1',
      role: 'user',
      content: '在吗',
      sessionRef: null,
      createdAt: 1700000000000,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`http://127.0.0.1:7524${SERVICE_CHAT_PATH}`);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toMatchObject({ characterId: 'char-1', role: 'user', content: '在吗' });
  });

  it('读：从同一台 service 取回消息（读到的就是写进去的）', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      payload: {
        success: true,
        data: { messages: [{ id: 1, characterId: 'char-1', role: 'user', content: '在吗', sessionRef: null, createdAt: 1 }] },
      },
    }));
    const client = createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.loadMessages('char-1', 50);

    expect(result.ok).toBe(true);
    expect(result.messages?.[0]?.content).toBe('在吗');
    expect(calls[0].url).toContain('/chat/char-1');
    expect(calls[0].url).toContain('limit=50');
  });

  it('写要排队：后一条等前一条落地才发出去（否则库里的顺序会乱）', async () => {
    const started: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { content: string };
      started.push(body.content);
      if (body.content === '第一条') {
        await gate; // 第一条卡住 —— 第二条不许抢先发出去
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true }),
      } as Response;
    }) as unknown as typeof fetch;
    const client = createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const first = client.saveMessage({
      characterId: 'char-1',
      role: 'user',
      content: '第一条',
      sessionRef: null,
      createdAt: 1,
    });
    const second = client.saveMessage({
      characterId: 'char-1',
      role: 'assistant',
      content: '第二条',
      sessionRef: null,
      createdAt: 2,
    });

    await Promise.resolve();
    expect(started).toEqual(['第一条']); // 第二条还没发出去
    release();
    await Promise.all([first, second]);
    expect(started).toEqual(['第一条', '第二条']); // 顺序 = 发起顺序
  });

  it('service 不可达：如实回失败（不假装写成功）', async () => {
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const client = createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl });

    const result = await client.saveMessage({
      characterId: 'char-1',
      role: 'user',
      content: '在吗',
      sessionRef: null,
      createdAt: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
  });
});

describe('组合根的对话历史端口（service 优先 + 旧路兜底）', () => {
  it('写：只走 service —— 旧 IPC 写口（已退役）一次都不被调', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ payload: { success: true } }));
    const legacy = fakeLegacy();
    const port = createChatHistoryPort({
      service: createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.saveMessage({
      characterId: 'char-1',
      role: 'user',
      content: '在吗',
      sessionRef: null,
      createdAt: 1,
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(legacy.saveCalls).toBe(0);
  });

  it('读：service 读得到就用它（不回退旧路）', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      payload: { success: true, data: { messages: [{ id: 1, characterId: 'c', role: 'user', content: 'x', sessionRef: null, createdAt: 1 }] } },
    }));
    const legacy = fakeLegacy();
    const port = createChatHistoryPort({
      service: createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
    });

    const result = await port!.loadMessages('c', 10);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(0);
  });

  it('读：本地直连模式（允许兜底）→ service 读失败时回退旧读通道（铁律 7：旧路径保留可用）', async () => {
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const legacy = fakeLegacy();
    const port = createChatHistoryPort({
      service: createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: true,
      logger: () => undefined,
    });

    const result = await port!.loadMessages('c', 10);

    expect(result.ok).toBe(true);
    expect(legacy.loadCalls).toBe(1);
  });

  it('读：远程模式（不回退）→ 如实报失败，不读 service 之外的地方（不返回空态假装正常）', async () => {
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const legacy = fakeLegacy();
    const port = createChatHistoryPort({
      service: createServiceChatClient({ baseUrl: 'http://127.0.0.1:7524', fetchImpl }),
      legacy,
      allowLegacyFallback: false,
      logger: () => undefined,
    });

    const result = await port!.loadMessages('c', 10);

    expect(result.ok).toBe(false);
    expect(legacy.loadCalls).toBe(0);
  });
});
