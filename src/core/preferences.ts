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
}

export interface ContextPreferenceSnapshot {
  readonly contextEnabled: boolean;
  readonly initialized: boolean;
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
}

export const DEFAULT_BACKEND_PREFERENCES: BackendPreferencesState = {
  version: 1,
  contextEnabled: true,
  contextInitialized: false,
  model: { source: 'cli', endpoint: '', model: '' },
};

export function isCopilotModelSource(value: unknown): value is CopilotModelSource {
  return value === 'cli' || value === 'custom-api';
}

export function contextSnapshot(state: BackendPreferencesState): ContextPreferenceSnapshot {
  return { contextEnabled: state.contextEnabled, initialized: state.contextInitialized };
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
