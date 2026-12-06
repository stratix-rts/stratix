/**
 * 后端持有的运行偏好契约。文件只保存非敏感配置；API Key 永远不在此出现。
 * 皮肤、音效、面板开合等纯展示偏好仍归各前端，不进入这份状态。
 */

export const BACKEND_PREFERENCES_FILENAME = 'backend-preferences.json';

export type CopilotModelSource = 'cli' | 'custom-api';

export interface CopilotModelConfig {
  readonly source: CopilotModelSource;
  /** OpenAI-compatible base URL，或完整的 /chat/completions URL。 */
  readonly endpoint: string;
  readonly model: string;
}

export interface BackendPreferencesState {
  readonly version: 1;
  readonly contextEnabled: boolean;
  /** false 表示后端尚未有显式值，允许视图壳执行一次 localStorage 迁移。 */
  readonly contextInitialized: boolean;
  readonly model: CopilotModelConfig;
  /** 轻引导（三步）标记：走过或跳过都写 true；缺省 false ⇒ 下次启动仍会弹。 */
  readonly onboarding: { readonly tourDone: boolean };
}

export interface ContextPreferenceSnapshot {
  readonly contextEnabled: boolean;
  readonly initialized: boolean;
}

/**
 * 轻引导（三步）偏好快照。
 * historyTasks：service 任务库里已到终态的任务数；读不到（未注入计数口）写 null —— 不编 0。
 */
export interface OnboardingPreferenceSnapshot {
  readonly tourDone: boolean;
  readonly historyTasks: number | null;
}

export interface CopilotModelInput {
  readonly source: CopilotModelSource;
  readonly endpoint?: string;
  readonly model?: string;
  /** 仅用于 PUT 请求与凭据服务，响应、配置和日志都不得带回该字段。 */
  readonly apiKey?: string;
}

export interface CopilotConnectionCheck {
  readonly ok: boolean;
  readonly message: string;
  readonly at: number;
  readonly latencyMs: number | null;
}

export interface CopilotModelSnapshot extends CopilotModelConfig {
  readonly hasApiKey: boolean;
  readonly configured: boolean;
  readonly status: 'unconfigured' | 'configured' | 'ready' | 'error';
  readonly statusText: string;
  readonly credentialError: string | null;
  readonly lastCheck: CopilotConnectionCheck | null;
}

export interface BackendPreferencesStore {
  load(): BackendPreferencesState;
  saveContextEnabled(enabled: boolean): BackendPreferencesState;
  saveModel(model: CopilotModelConfig): BackendPreferencesState;
  /** 落盘轻引导标记；返回落盘后的完整状态。 */
  saveOnboardingTourDone(done: boolean): BackendPreferencesState;
}

export const DEFAULT_BACKEND_PREFERENCES: BackendPreferencesState = {
  version: 1,
  contextEnabled: true,
  contextInitialized: false,
  model: { source: 'cli', endpoint: '', model: '' },
  onboarding: { tourDone: false },
};

export function isCopilotModelSource(value: unknown): value is CopilotModelSource {
  return value === 'cli' || value === 'custom-api';
}

export function contextSnapshot(state: BackendPreferencesState): ContextPreferenceSnapshot {
  return { contextEnabled: state.contextEnabled, initialized: state.contextInitialized };
}

/**
 * 轻引导偏好快照的纯投影：只读 state，不改、不缓存。
 * historyTasks 原样透传（含 null）—— 计数口给什么就是什么，读不到不编 0。
 */
export function onboardingSnapshot(
  state: BackendPreferencesState,
  historyTasks: number | null,
): OnboardingPreferenceSnapshot {
  return { tourDone: state.onboarding.tourDone, historyTasks };
}

/** 校验并规范化自定义 API 的非敏感字段。Key 的校验在凭据写入层单独进行。 */
export function normalizeCustomApiConfig(endpoint: unknown, model: unknown): CopilotModelConfig {
  if (typeof endpoint !== 'string' || endpoint.trim().length === 0 || endpoint.length > 2048) {
    throw new Error('API 地址必须是 1..2048 字符的 URL');
  }
  if (typeof model !== 'string' || model.trim().length === 0 || model.length > 200) {
    throw new Error('模型名必须是 1..200 字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint.trim());
  } catch {
    throw new Error('API 地址不是合法 URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('API 地址只支持 http/https');
  }
  if (parsed.username || parsed.password) {
    throw new Error('API 地址不得内嵌用户名或密码；Key 请填入专用凭据框');
  }
  return { source: 'custom-api', endpoint: endpoint.trim().replace(/\/+$/, ''), model: model.trim() };
}
