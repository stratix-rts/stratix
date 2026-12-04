/**
 * 文件职责：**service 侧经验事件的客户端**（前后端分离 A4 收尾 / task_158；读半边 @since task_159_01）——
 *   渲染层把「这条经验事件」交给 service 进程落（exp_events 表），并从同一台 service 读回
 *   该角色的经验事件与全场活跃度聚合。
 *
 * why 需要它：与对话消息同因（A3 退役了 Electron main 的 game:saveExpEvent 写通道，
 *   却只补了读 API）⇒ 渲染层每发一条 exp.gained 都在 electron.log 报一次
 *   「No handler registered for 'game:saveExpEvent'」，曲线一条不落。
 *
 * ============ 读半边为什么也归 service（@since task_159_01）============
 *   task_158 把**写**迁到了 service，读还留在 Electron main 的 IPC 通道（game:loadExpEvents /
 *   game:growthOverview）—— 而 Electron main 直连**它自己**打开的 SQLite。
 *   ⇒ 写落 A 库、读出 B 库 = 两份真相（写进去的事件读不回来）。
 *   本单把读也切到 service 的只读 API（/api/storage/exp-events/:characterId、/api/storage/growth-overview）：
 *   写进去的那条，读回来就是那条（单一真相源）。
 *
 * ============ 本地直连模式的回退（铁律 7：旧路径保留可用）============
 *   旧读路径（Electron main 的 game:loadExpEvents / game:growthOverview 通道）**保留**：
 *   本地直连模式下 service 可能压根没起（纯前端开发）—— 那时读曲线仍走旧 IPC 通道，
 *   行为与本单之前一致。远程模式**不回退**：壳是纯视图客户端，读 service 之外的地方
 *   = 读一份陈旧副本（两份真相）。
 *
 * 输入：service 的 HTTP 基址（组合根给）+ fetch 实现。
 * 输出：ExpEventApi（exp-record.ts 的端口 —— 与 preload 的旧 IPC 面同形，换注入件即接管）。
 * 禁止事项：
 *   1. import electron / 主进程模块 —— 本文件进渲染 bundle；
 *   2. 自己判形状 —— 坏形状交给 service 的守卫（同一口径）；
 *   3. 假装写成功 —— service 不可达 / 拒收 ⇒ 如实回 ok=false；
 *   4. 缓存 / 预聚合 —— 每一行都现读（库里没有就是没有）。
 *
 * @since v3.x（task_158 / service-split A4 收尾）。
 *   v3.x（task_159_01 / B 轨收尾）追加：读半边 + 组合端口（service 优先 + 旧路兜底）。
 */

import type { PersistedActivityRow, PersistedExpEvent } from './exp-event-dao';
import type { ExpEventApi, ExpEventWriter } from './exp-record';

/** service 侧经验事件 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_EXP_EVENTS_PATH = '/api/storage/exp-events';
/** service 侧全场活跃度聚合 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_GROWTH_OVERVIEW_PATH = '/api/storage/growth-overview';

/**
 * service 的 HTTP 基址缺省值（本机 gateway 的 7524 端口 —— 与 session-history 的缺省口径同值）。
 * why 这里再写一份常量而不是 import 会话面板那份：persistence 层不该反向依赖会话面板模块
 *   （依赖方向不倒挂）；两处同值、各自可读（与 chat-service-client 同一纪律）。
 */
export const DEFAULT_SERVICE_BASE_URL = 'http://127.0.0.1:7524';

/** 造客户端的可选项。 */
export interface ServiceExpClientOptions {
  /** service 的 HTTP 基址（缺省 = 本机 gateway 7524）。 */
  readonly baseUrl?: string;
  /** fetch 实现（单测注入假 fetch；缺省 = 全局 fetch）。 */
  readonly fetchImpl?: typeof fetch;
}

/** 读一次 JSON（坏 JSON 不炸 —— 返回 null，由调用方如实报失败）。 */
async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await response.text());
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
 * 造 service 侧经验事件客户端（写 + 读都经它 —— 写进哪张表，就从哪张表读）。
 *
 * @param options 基址 / fetch 实现（单测注入）。
 */
export function createServiceExpClient(options: ServiceExpClientOptions = {}): ExpEventApi {
  const baseUrl = (options.baseUrl ?? DEFAULT_SERVICE_BASE_URL).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));

  return {
    async saveExpEvent(
      insert: Parameters<ExpEventApi['saveExpEvent']>[0]
    ): Promise<{ ok: boolean; error?: string }> {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${SERVICE_EXP_EVENTS_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            characterId: insert.characterId,
            delta: insert.delta,
            reason: insert.reason,
            level: insert.level ?? null,
            createdAt: insert.createdAt,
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
    },
    /**
     * 读某角色 sinceMs 之后的经验事件（service 的只读 API）。
     *
     * why 把 sinceMs 放进查询串而不是请求体：这是**读**（GET 无体）——
     *   位置参数跟窗口参数一样走查询串（与 chat 的 limit / beforeId 同一手法）。
     */
    async loadExpEvents(
      characterId: string,
      sinceMs: number
    ): Promise<{ ok: boolean; events?: PersistedExpEvent[]; error?: string }> {
      const url =
        `${baseUrl}${SERVICE_EXP_EVENTS_PATH}/${encodeURIComponent(characterId)}` +
        `?sinceMs=${encodeURIComponent(String(sinceMs))}`;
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
      const data = payload.data as { events?: unknown } | undefined;
      const events = Array.isArray(data?.events) ? (data.events as PersistedExpEvent[]) : [];
      return { ok: true, events };
    },
    /**
     * 读全场活跃度聚合（service 的只读 API）。
     *
     * why 库里没有就回空数组（不是 null）：聚合口径是「全场有多少角色动过」——
     *   空库就是零行（不是读失败）；读失败在上面已经如实回 ok=false 了。
     */
    async growthOverview(): Promise<{ ok: boolean; rows?: PersistedActivityRow[]; error?: string }> {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${SERVICE_GROWTH_OVERVIEW_PATH}`, { method: 'GET' });
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const payload = await readJson(response);
      if (!response.ok || payload?.success !== true) {
        return { ok: false, error: errorOf(payload, response.status) };
      }
      const data = payload.data as { rows?: unknown } | undefined;
      const rows = Array.isArray(data?.rows) ? (data.rows as PersistedActivityRow[]) : [];
      return { ok: true, rows };
    },
  };
}

/**
 * 造 service 侧经验事件**写**口（只写那一半）。
 *
 * why 保留这个窄工厂（@since task_159_01）：落库回调工厂（makeExpEventPersister）只声明它要的
 *   那一半（端口即契约）—— 组合根可以只拿写口，不必知道读口长什么样。
 */
export function createServiceExpWriter(options: ServiceExpClientOptions = {}): ExpEventWriter {
  const client = createServiceExpClient(options);
  return {
    saveExpEvent: (insert) => client.saveExpEvent(insert),
  };
}

/**
 * 造组合根用的经验事件端口（service 优先，旧读路径兜底）。
 *
 * 写：**只认 service** —— SQLite 由 service 独占写（铁律 6），渲染层没有第二条写路。
 * 读：service 优先；service 读不到时，**仅本地直连模式**允许回退旧 IPC 读通道
 *   （铁律 7：旧路径保留可用；远程模式不回退 —— 壳不许读 service 之外的地方）。
 */
export interface ExpEventPortOptions {
  /** service 侧端口（唯一真相源；缺省 = 没有 service ⇒ 写不进去）。 */
  readonly service?: ExpEventApi | null;
  /** 旧读路径（Electron IPC；本地直连模式的回退）。 */
  readonly legacy?: ExpEventApi | null;
  /** 允许旧读路径兜底（本地直连 = true；远程模式 = false）。 */
  readonly allowLegacyFallback?: boolean;
  /** 日志口（回退与失败各记一行）。缺省 = console.warn。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造经验事件端口（写 = service；读 = service 优先 + 可选旧路兜底）。
 *
 * @param options service / 旧路 / 是否允许兜底 / 日志口。
 * @returns 端口；service 与允许使用的旧路都没有时返回 null（该路未附着 —— 面板如实说「未附着」）。
 */
export function createExpEventPort(options: ExpEventPortOptions): ExpEventApi | null {
  const service = options.service ?? null;
  const legacy = options.legacy ?? null;
  const allowLegacy = options.allowLegacyFallback === true;
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  if (!service && (!allowLegacy || !legacy)) return null;

  return {
    saveExpEvent: async (insert): Promise<{ ok: boolean; error?: string }> => {
      if (!service) {
        // 写侧没有第二条路：service 不在 = 写不进去（如实说清，不假装成功）。
        logger('[ExpEvent] 经验事件落库未接上：service 未附着（写侧只认 service —— 铁律 6）');
        return { ok: false, error: 'service not attached' };
      }
      return service.saveExpEvent(insert);
    },
    /**
     * 读某角色 sinceMs 之后的经验事件（service 优先；本地直连模式可回退旧 IPC 读通道）。
     *
     * why 回退只发生在**读**上：写侧只有 service 一条路（铁律 6）——
     *   读回退是「旧路径保留可用」（铁律 7），写回退等于第二个写者（两份真相）。
     */
    loadExpEvents: async (characterId, sinceMs) => {
      if (service) {
        try {
          const result = await service.loadExpEvents(characterId, sinceMs);
          if (result.ok) return result;
          if (!allowLegacy || !legacy) return result;
          logger(
            `[ExpEvent] service 读失败，回退旧读路径（${characterId}）：${result.error ?? 'unknown'}`
          );
        } catch (error: unknown) {
          if (!allowLegacy || !legacy) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
          logger(
            `[ExpEvent] service 读异常，回退旧读路径（${characterId}）：${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      if (!legacy) return { ok: false, error: 'no exp event source' };
      return legacy.loadExpEvents(characterId, sinceMs);
    },
    /** 读全场活跃度聚合（service 优先；本地直连模式可回退旧 IPC 读通道）。 */
    growthOverview: async () => {
      if (service) {
        try {
          const result = await service.growthOverview();
          if (result.ok) return result;
          if (!allowLegacy || !legacy) return result;
          logger(`[ExpEvent] service 读失败，回退旧读路径（growth-overview）：${result.error ?? 'unknown'}`);
        } catch (error: unknown) {
          if (!allowLegacy || !legacy) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
          logger(
            `[ExpEvent] service 读异常，回退旧读路径（growth-overview）：${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      if (!legacy) return { ok: false, error: 'no exp event source' };
      return legacy.growthOverview();
    },
  };
}
