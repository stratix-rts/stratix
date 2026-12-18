/**
 * 会话历史读取口的**纯契约子集**（由 src/app/services/session-history/session-history.ts 抽出）。
 *
 * 边界（合同）：本文件只承载零本地依赖的常量、错误类型与纯函数；
 * Entry / Port / PortOptions 引用 app 层 ChatHistoryApi，留 app 层不进 contracts。
 * 语义以 app 层原文件为准：拷贝语义副本（M1-a 快照交付）。
 */


/** service 的 HTTP 基址缺省值（本机 gateway 的 HTTP server，dev 下 PORT=7524）。 */
export const DEFAULT_SESSION_HISTORY_BASE_URL = 'http://127.0.0.1:7524';

export const SESSION_HISTORY_INITIAL_BACKOFF_MS = 1_000;
export const SESSION_HISTORY_MAX_BACKOFF_MS = 60_000;
export const SESSION_HISTORY_MAX_CONSECUTIVE_FAILURES = 8;

export type SessionHistoryErrorCode = 'http' | 'backoff' | 'unavailable';

export class SessionHistoryError extends Error {
  readonly code: SessionHistoryErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    code: SessionHistoryErrorCode,
    options: { readonly status?: number; readonly retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = 'SessionHistoryError';
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** 第 consecutiveFailures 次连续失败之后，下一次请求至少要等多久。 */
export function sessionHistoryBackoffMs(consecutiveFailures: number): number {
  const exponent = Math.max(0, Math.floor(consecutiveFailures) - 1);
  return Math.min(
    SESSION_HISTORY_MAX_BACKOFF_MS,
    SESSION_HISTORY_INITIAL_BACKOFF_MS * 2 ** exponent,
  );
}

/**
 * world-sync 端点 → service 的 HTTP 基址（ws://127.0.0.1:7524/ws/world-sync → http://127.0.0.1:7524）。
 * why 需要这层换算：远程模式下渲染层只知道 world-sync 的 ws 地址，
 *   而会话历史读的是同一台 service 上的 HTTP 只读 API —— 两者同源，换协议即可。
 */
export function httpBaseFromWorldSyncUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return DEFAULT_SESSION_HISTORY_BASE_URL;
  }
}
