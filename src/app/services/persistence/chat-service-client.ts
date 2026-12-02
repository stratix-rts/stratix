/**
 * 文件职责：**service 侧对话历史的客户端**（前后端分离 A4 收尾 / task_158）——
 *   渲染层把「要落库的消息」交给 service 进程落，并从同一台 service 读回历史。
 *
 * why 需要它（A3 只做了一半，且那一半是「读」）：
 *   A3 把 SQLite 的写收归 service（Electron main 的 game:saveChatMessage 通道退役），
 *   却只在 service 侧留了**读** API ⇒ 渲染层的对话消息**无处可写**：
 *   旧通道已退役（每条消息在 electron.log 报一次 No handler registered），
 *   新写口没人接 ⇒ 消息一条不落库（真实的数据丢失，见 task_158 的诊断）。
 *   本文件是那半边的客户端：写走 service 的 POST /api/storage/chat，
 *   读走同一台 service 的 GET /api/storage/chat/:characterId（读到的就是写进去的 —— 单一真相源）。
 *
 * 输入：service 的 HTTP 基址（组合根给；远程模式从 world-sync 端点换协议得出）+ fetch 实现。
 * 输出：与 app/services/persistence/chat-history.ts 的 ChatHistoryApi **结构同形**的端口
 *   （换注入件即接管 —— 落库回调工厂 makeChatMessagePersister 一行都不用改）。
 * 禁止事项：
 *   1. import electron / 主进程模块 —— 本文件进渲染 bundle，IPC 只经 preload 暴露的面；
 *   2. 自己判形状 —— 坏形状交给 service 的守卫（同一口径），客户端只负责传话；
 *   3. 假装写成功 —— service 不可达 / 拒收 ⇒ 如实回 ok=false（由落库回调工厂记一行警告）；
 *   4. 缓存历史 —— 每一行都现读（不缓存、不预聚合；库里没有就是没有）。
 *
 * ============ 写要排队（why 顺序不能乱）============
 * 落库回调是 fire-and-forget（对话回路不等 IO）⇒ 同一轮里的两条消息（user / assistant）
 *   会**并发**发出去。浏览器对同源会开多条连接 ⇒ 到达 service 的顺序**不保证**；
 *   而库里的顺序是自增 id（读回时按 id 排）⇒ 乱序到达 = 抽屉里「回复排在提问前面」。
 *   故本客户端把写**串行化**（一条接一条，等前一条落地再发下一条）——
 *   顺序由客户端保证，不指望网络。
 *
 * ============ 本地直连模式的回退（铁律 7：旧路径保留可用）============
 * 旧读路径（Electron main 的 game:loadChatMessages 通道）**保留**：本地直连模式下 service
 *   可能压根没起（纯前端开发）—— 那时读历史仍走旧 IPC 通道，行为与 A4 之前一致。
 *   远程模式**不回退**：壳是纯视图客户端，读 service 之外的地方 = 读一份陈旧副本（两份真相）。
 *
 * @since v3.x（task_158 / service-split A4 收尾）。
 */

import type { ChatHistoryApi, ChatHistoryInsert, ChatHistoryLoadResult } from './chat-history';
import type { PersistedChatMessage } from './chat-history-dao';

/** service 侧对话历史 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_CHAT_PATH = '/api/storage/chat';

/**
 * service 的 HTTP 基址缺省值（本机 gateway 的 7524 端口 —— 与 session-history 的缺省口径同值）。
 * why 这里再写一份常量而不是 import 会话面板那份：persistence 层不该反向依赖会话面板模块
 *   （依赖方向不倒挂）；两处同值、各自可读。
 */
export const DEFAULT_SERVICE_BASE_URL = 'http://127.0.0.1:7524';

/** 造客户端的可选项。 */
export interface ServiceChatClientOptions {
  /** service 的 HTTP 基址（缺省 = 本机 gateway）。 */
  readonly baseUrl?: string;
  /** fetch 实现（单测注入假 fetch；缺省 = 全局 fetch）。 */
  readonly fetchImpl?: typeof fetch;
}

/** 读一次 JSON（坏 JSON 不炸 —— 返回 null，由调用方如实报失败）。 */
async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text();
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 从响应里取一句人话错误（没有就说状态码 —— 不编造原因）。 */
function errorOf(payload: Record<string, unknown> | null, status: number): string {
  const message = payload?.error;
  if (typeof message === 'string' && message.length > 0) return message;
  return `http ${status}`;
}

/**
 * service 侧对话历史客户端（写 + 读都经它 —— 写进哪张表，就从哪张表读）。
 *
 * @param options 基址 / fetch 实现（单测注入）。
 */
export function createServiceChatClient(options: ServiceChatClientOptions = {}): ChatHistoryApi {
  const baseUrl = (options.baseUrl ?? DEFAULT_SERVICE_BASE_URL).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));
  /** 写队列的尾巴（串行化写，保证到达 service 的顺序 = 发起顺序）。 */
  let writeTail: Promise<unknown> = Promise.resolve();

  const readMessages = async (
    characterId: string,
    limit: number | undefined,
    beforeId: number | undefined
  ): Promise<ChatHistoryLoadResult> => {
    const query: string[] = [];
    if (limit !== undefined) query.push(`limit=${encodeURIComponent(String(limit))}`);
    if (beforeId !== undefined) query.push(`beforeId=${encodeURIComponent(String(beforeId))}`);
    const suffix = query.length > 0 ? `?${query.join('&')}` : '';
    const url = `${baseUrl}${SERVICE_CHAT_PATH}/${encodeURIComponent(characterId)}${suffix}`;
    let response: Response;
    try {
      response = await doFetch(url, { method: 'GET' });
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const payload = await readJson(response);
    if (!response.ok || payload?.success !== true) {
      return { ok: false, error: errorOf(payload, response.status) };
    }
    const data = payload.data as { messages?: unknown } | undefined;
    const messages = Array.isArray(data?.messages) ? (data.messages as PersistedChatMessage[]) : [];
    return { ok: true, messages };
  };

  return {
    /**
     * 落一条消息（service 独占写）。
     *
     * 载荷用 content（不是 text）：这是 ChatHistoryInsert 的字段名 —— 本端口与 preload 的
     *   旧端口同形（换注入件即接管）；service 侧把 content 译成它自己的落库口径（text）。
     *   时间戳不送：落库时刻由**唯一写者**盖章（service 侧统一 Date.now()），
     *   客户端的钟不掺进真相。
     */
    saveMessage(message: ChatHistoryInsert): Promise<{ ok: boolean; error?: string }> {
      const post = async (): Promise<{ ok: boolean; error?: string }> => {
        let response: Response;
        try {
          response = await doFetch(`${baseUrl}${SERVICE_CHAT_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              characterId: message.characterId,
              role: message.role,
              content: message.content,
              sessionRef: message.sessionRef ?? null,
            }),
          });
        } catch (error: unknown) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        const payload = await readJson(response);
        if (!response.ok || payload?.success !== true) {
          return { ok: false, error: errorOf(payload, response.status) };
        }
        return { ok: true };
      };
      // 串行化：**后一条的请求在前一条落地之后才发出去**（顺序 = 发起顺序，见文件头「写要排队」）。
      //   why 要真的挡住「发出去」而不只是「记完成」：浏览器对同源会开多条连接 ⇒ 并发发出去
      //   到达 service 的顺序不保证 ⇒ 库里的自增 id 顺序会乱 ⇒ 抽屉里回复排在提问前面。
      const request = writeTail.then(post, post);
      // 队列尾巴只跟「成败」无关地往前推（失败也不能卡住后面的消息）。
      writeTail = request.then(
        () => undefined,
        () => undefined
      );
      return request;
    },
    loadMessages: (characterId: string, limit?: number) => readMessages(characterId, limit, undefined),
    loadEarlierMessages: (characterId: string, beforeId: number, limit?: number) =>
      readMessages(characterId, limit, beforeId),
  };
}

/**
 * 造组合根用的对话历史端口（service 优先，旧读路径兜底）。
 *
 * 写：**只认 service** —— SQLite 由 service 独占写（铁律 6），渲染层没有第二条写路。
 * 读：service 优先；service 读不到时，**仅本地直连模式**允许回退旧 IPC 读通道
 *   （铁律 7：旧路径保留可用；远程模式不回退 —— 壳不许读 service 之外的地方）。
 */
export interface ChatHistoryPortOptions {
  /** service 侧端口（唯一真相源；缺省 = 没有 service ⇒ 写不进去）。 */
  readonly service?: ChatHistoryApi | null;
  /** 旧读路径（Electron IPC；本地直连模式的回退）。 */
  readonly legacy?: ChatHistoryApi | null;
  /** 允许旧读路径兜底（本地直连 = true；远程模式 = false）。 */
  readonly allowLegacyFallback?: boolean;
  /** 日志口（回退与失败各记一行）。缺省 = console.warn。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造对话历史端口（写 = service；读 = service 优先 + 可选旧路兜底）。
 *
 * @param options service / 旧路 / 是否允许兜底 / 日志口。
 * @returns 端口；service 与旧路都没有时返回 null（该路未附着 —— 面板如实说「未附着」）。
 */
export function createChatHistoryPort(options: ChatHistoryPortOptions): ChatHistoryApi | null {
  const service = options.service ?? null;
  const legacy = options.legacy ?? null;
  const allowLegacy = options.allowLegacyFallback === true;
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  if (!service && !legacy) return null;

  const saveMessage = async (
    message: ChatHistoryInsert
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!service) {
      // 写侧没有第二条路：service 不在 = 写不进去（如实说清，不假装成功）。
      logger('[ChatHistory] 消息落库未接上：service 未附着（写侧只认 service —— 铁律 6）');
      return { ok: false, error: 'service not attached' };
    }
    return service.saveMessage(message);
  };

  const loadWithFallback = async (
    characterId: string,
    limit: number | undefined,
    beforeId: number | undefined,
    viaService: (id: string, limit?: number, beforeId?: number) => Promise<ChatHistoryLoadResult>,
    viaLegacy: (id: string, limit?: number, beforeId?: number) => Promise<ChatHistoryLoadResult>
  ): Promise<ChatHistoryLoadResult> => {
    if (service) {
      try {
        const result = await viaService(characterId, limit, beforeId);
        if (result.ok) return result;
        if (!allowLegacy || !legacy) return result;
        logger(
          `[ChatHistory] service 读失败，回退旧读路径（${characterId}）：${result.error ?? 'unknown'}`
        );
      } catch (error: unknown) {
        if (!allowLegacy || !legacy) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        logger(
          `[ChatHistory] service 读异常，回退旧读路径（${characterId}）：${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
    if (!legacy) return { ok: false, error: 'no history source' };
    return viaLegacy(characterId, limit, beforeId);
  };

  return {
    saveMessage,
    loadMessages: (characterId: string, limit?: number) =>
      loadWithFallback(
        characterId,
        limit,
        undefined,
        (id, lim) => service!.loadMessages(id, lim),
        (id, lim) => legacy!.loadMessages(id, lim)
      ),
    loadEarlierMessages: (characterId: string, beforeId: number, limit?: number) =>
      loadWithFallback(
        characterId,
        limit,
        beforeId,
        (id, lim, before) => service!.loadEarlierMessages!(id, before!, lim),
        (id, lim, before) => legacy!.loadEarlierMessages!(id, before!, lim)
      ),
  };
}
