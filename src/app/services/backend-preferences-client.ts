/** 渲染侧后端偏好客户端：跨壳共享 dataDir，并负责一次性的旧 localStorage 迁移。 */

import type {
  ContextPreferenceSnapshot,
  CopilotConnectionCheck,
  CopilotModelInput,
  CopilotModelSnapshot,
  OnboardingPreferenceSnapshot,
} from '../../core/preferences';
import { STRATIX_CONTEXT_TOGGLE_KEY } from '../../core/types';
import type { BackendPreferencesPort } from '../../hud/screens/backend-preferences-port';

export interface BackendPreferencesClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  /** 仅用于 STRATIX_CONTEXT_TOGGLE_KEY 的一次性迁移，不作运行时真相源。 */
  readonly legacyStorage?: Storage | null;
  /** 跨壳同步间隔；缺省 2s，测试可缩短。 */
  readonly contextPollMs?: number;
}

export interface BackendPreferencesClient extends BackendPreferencesPort {
  /** 最近一次后端确认的值；同步上下文注入读取口只使用这份缓存。 */
  readonly contextEnabled: boolean;
  subscribeContext(listener: (enabled: boolean) => void): () => void;
  /** 开始轻量轮询以同步其它正在运行的壳；返回完整清理闭包。 */
  startContextSync(): () => void;
  /** 轻引导读口：生产客户端必实现（端口上刻意可选，见 backend-preferences-port.ts）。 */
  getOnboarding(): Promise<OnboardingPreferenceSnapshot>;
  /** 轻引导写口：生产客户端必实现。 */
  setOnboardingDone(done: boolean): Promise<OnboardingPreferenceSnapshot>;
}

interface Envelope {
  readonly success?: unknown;
  readonly data?: unknown;
  readonly error?: unknown;
}

function context(value: unknown): ContextPreferenceSnapshot {
  const data = value && typeof value === 'object'
    ? value as { contextEnabled?: unknown; initialized?: unknown }
    : {};
  if (typeof data.contextEnabled !== 'boolean' || typeof data.initialized !== 'boolean') {
    throw new Error('后端上下文偏好回执形状不合法');
  }
  return { contextEnabled: data.contextEnabled, initialized: data.initialized };
}

function model(value: unknown): CopilotModelSnapshot {
  const data = value && typeof value === 'object' ? value as Partial<CopilotModelSnapshot> : {};
  if ((data.source !== 'cli' && data.source !== 'custom-api')
    || typeof data.endpoint !== 'string' || typeof data.model !== 'string'
    || typeof data.hasApiKey !== 'boolean' || typeof data.configured !== 'boolean'
    || typeof data.statusText !== 'string') {
    throw new Error('后端模型配置回执形状不合法');
  }
  return data as CopilotModelSnapshot;
}

function check(value: unknown): CopilotConnectionCheck {
  const data = value && typeof value === 'object' ? value as Partial<CopilotConnectionCheck> : {};
  if (typeof data.ok !== 'boolean' || typeof data.message !== 'string' || typeof data.at !== 'number') {
    throw new Error('模型自检回执形状不合法');
  }
  return data as CopilotConnectionCheck;
}

/**
 * 轻引导回执形状校验：tourDone 必须是 boolean；historyTasks 必须是 number 或 null。
 * 字段缺席（undefined）⇒ 形状不合法 ⇒ 抛错 —— 不许拿 undefined 当 0 用。
 */
function onboarding(value: unknown): OnboardingPreferenceSnapshot {
  const data = value && typeof value === 'object'
    ? value as { tourDone?: unknown; historyTasks?: unknown }
    : {};
  if (typeof data.tourDone !== 'boolean'
    || (data.historyTasks !== null && typeof data.historyTasks !== 'number')) {
    throw new Error('后端轻引导偏好回执形状不合法');
  }
  return { tourDone: data.tourDone, historyTasks: data.historyTasks as number | null };
}

function redacted(error: unknown, secret?: string): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const message = secret ? raw.split(secret).join('[REDACTED]') : raw;
  return new Error(message);
}

export function createBackendPreferencesClient(
  options: BackendPreferencesClientOptions,
): BackendPreferencesClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const storage = options.legacyStorage !== undefined
    ? options.legacyStorage
    : typeof localStorage === 'undefined' ? null : localStorage;
  let currentContext: ContextPreferenceSnapshot = { contextEnabled: true, initialized: false };
  let contextRequest: Promise<ContextPreferenceSnapshot> | null = null;
  let pollInFlight = false;
  const listeners = new Set<(enabled: boolean) => void>();

  const request = async (path: string, init: RequestInit, secret?: string): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetchImpl(`${baseUrl}/api/preferences${path}`, {
        ...init, signal: controller.signal,
      });
      const envelope = await response.json() as Envelope;
      if (!response.ok || envelope.success !== true) {
        throw new Error(typeof envelope.error === 'string'
          ? envelope.error
          : `偏好服务请求失败（HTTP ${response.status}）`);
      }
      return envelope.data;
    } catch (error) {
      if (controller.signal.aborted) throw new Error('偏好服务请求超时');
      throw redacted(error, secret);
    } finally {
      clearTimeout(timer);
    }
  };

  const notifyContext = (next: ContextPreferenceSnapshot): void => {
    const changed = next.contextEnabled !== currentContext.contextEnabled
      || next.initialized !== currentContext.initialized;
    currentContext = next;
    if (changed) listeners.forEach((listener) => listener(next.contextEnabled));
  };

  const putContext = async (enabled: boolean): Promise<ContextPreferenceSnapshot> => {
    const saved = context(await request('/context', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }));
    notifyContext(saved);
    return saved;
  };

  const loadContext = async (): Promise<ContextPreferenceSnapshot> => {
    let loaded = context(await request('/context', { method: 'GET' }));
    if (!loaded.initialized) {
      // 只有后端从未保存过值时才读一次。PUT 失败会保留旧键，下次启动可重试。
      let legacy: string | null = null;
      try { legacy = storage?.getItem(STRATIX_CONTEXT_TOGGLE_KEY) ?? null; } catch { legacy = null; }
      loaded = await putContext(legacy !== '0');
    }
    // 不再读取它；清除残留也避免其它旧页面把它误当真相源。
    try { storage?.removeItem(STRATIX_CONTEXT_TOGGLE_KEY); } catch { /* 存储不可写不影响后端值 */ }
    notifyContext(loaded);
    return loaded;
  };

  return {
    get contextEnabled(): boolean { return currentContext.contextEnabled; },

    getContext(): Promise<ContextPreferenceSnapshot> {
      if (currentContext.initialized) return Promise.resolve(currentContext);
      if (!contextRequest) {
        contextRequest = loadContext().catch((error) => {
          contextRequest = null;
          throw error;
        });
      }
      return contextRequest;
    },

    setContext: putContext,

    async getModel(): Promise<CopilotModelSnapshot> {
      return model(await request('/model', { method: 'GET' }));
    },

    async saveModel(input: CopilotModelInput): Promise<CopilotModelSnapshot> {
      const saved = model(await request('/model', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }, input.apiKey));
      return saved;
    },

    async testModel(): Promise<CopilotConnectionCheck> {
      return check(await request('/model/test', { method: 'POST' }));
    },

    // 轻引导只在启动与收场时各读 / 写一次 —— 不加轮询。
    async getOnboarding(): Promise<OnboardingPreferenceSnapshot> {
      return onboarding(await request('/onboarding', { method: 'GET' }));
    },

    async setOnboardingDone(done: boolean): Promise<OnboardingPreferenceSnapshot> {
      return onboarding(await request('/onboarding', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tourDone: done }),
      }));
    },

    startContextSync(): () => void {
      const poll = async (): Promise<void> => {
        if (pollInFlight) return;
        pollInFlight = true;
        try { await loadContext(); } catch { /* 断线时保留最后一次后端确认值 */ }
        finally { pollInFlight = false; }
      };
      const timer = setInterval(() => { void poll(); }, Math.max(5, options.contextPollMs ?? 2000));
      return () => { clearInterval(timer); };
    },

    subscribeContext(listener: (enabled: boolean) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
