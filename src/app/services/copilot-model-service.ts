/** 模型与副驾的后端应用服务：非敏感配置、凭据、自检和自定义 API transport 的唯一装配点。 */

import {
  normalizeCustomApiConfig,
  type BackendPreferencesStore,
  type CopilotConnectionCheck,
  type CopilotModelInput,
  type CopilotModelSnapshot,
} from './backend-preferences';
import type { ChatTransportPort } from './chat-service';
import type { CopilotCredentialStore } from './copilot-credential-store';
import {
  createCustomApiTransport,
  testCustomApiConnection,
  type CustomApiFetch,
  type CustomApiRuntimeConfig,
} from './custom-api-transport';

export class CopilotModelConfigurationError extends Error {
  constructor(message: string, readonly status: 400 | 503 = 400) {
    super(message);
  }
}

export interface CopilotModelServiceOptions {
  readonly preferences: BackendPreferencesStore;
  readonly credentials: CopilotCredentialStore;
  readonly mcpEndpoint: string;
  readonly fetchImpl?: CustomApiFetch;
  readonly now?: () => number;
}

export interface CopilotModelService extends ChatTransportPort {
  snapshot(): Promise<CopilotModelSnapshot>;
  configure(input: CopilotModelInput): Promise<CopilotModelSnapshot>;
  test(): Promise<CopilotConnectionCheck>;
}

export function createCopilotModelService(options: CopilotModelServiceOptions): CopilotModelService {
  const now = options.now ?? Date.now;
  let lastCheck: CopilotConnectionCheck | null = null;

  const resolveConfig = async (): Promise<CustomApiRuntimeConfig> => {
    const state = options.preferences.load();
    if (state.model.source !== 'custom-api') {
      throw new CopilotModelConfigurationError('当前模型来源是本机 CLI，不是自定义 API');
    }
    const normalized = normalizeCustomApiConfig(state.model.endpoint, state.model.model);
    let apiKey: string | null;
    try {
      apiKey = await options.credentials.load();
    } catch (error) {
      throw new CopilotModelConfigurationError(
        error instanceof Error ? error.message : '凭据服务读取失败', 503,
      );
    }
    if (!apiKey) throw new CopilotModelConfigurationError('尚未配置 API Key');
    return { endpoint: normalized.endpoint, model: normalized.model, apiKey };
  };

  const customTransport = createCustomApiTransport({
    resolveConfig,
    mcpEndpoint: options.mcpEndpoint,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    now,
  });

  return {
    async snapshot(): Promise<CopilotModelSnapshot> {
      const model = options.preferences.load().model;
      if (model.source === 'cli') {
        return {
          ...model,
          hasApiKey: false,
          configured: true,
          status: 'configured',
          statusText: '本机 CLI · 可用性由 Agent 探测决定',
          credentialError: null,
          lastCheck: null,
        };
      }
      let hasApiKey = false;
      let credentialError: string | null = null;
      try {
        hasApiKey = await options.credentials.has();
      } catch (error) {
        credentialError = error instanceof Error ? error.message : '凭据服务不可用';
      }
      const configured = Boolean(model.endpoint && model.model && hasApiKey);
      const status: CopilotModelSnapshot['status'] = !configured
        ? 'unconfigured'
        : lastCheck?.ok === true
          ? 'ready'
          : lastCheck?.ok === false
            ? 'error'
            : 'configured';
      const statusText = credentialError
        ? `凭据服务异常：${credentialError}`
        : !configured
          ? '尚未完整配置：API 地址、模型名与 Key 都是必填项'
          : lastCheck
            ? lastCheck.message
            : '自定义 API 已配置，尚未执行连通性自检';
      return { ...model, hasApiKey, configured, status, statusText, credentialError, lastCheck };
    },

    async configure(input: CopilotModelInput): Promise<CopilotModelSnapshot> {
      const current = options.preferences.load().model;
      if (input.source === 'cli') {
        options.preferences.saveModel({ ...current, source: 'cli' });
        lastCheck = null;
        return this.snapshot();
      }
      if (input.source !== 'custom-api') {
        throw new CopilotModelConfigurationError('模型来源只能是 cli 或 custom-api');
      }
      const normalized = normalizeCustomApiConfig(input.endpoint, input.model);
      const suppliedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      if (suppliedKey) {
        try {
          await options.credentials.save(suppliedKey);
        } catch (error) {
          throw new CopilotModelConfigurationError(
            error instanceof Error ? error.message : 'API Key 安全保存失败', 503,
          );
        }
      } else {
        let exists = false;
        try {
          exists = await options.credentials.has();
        } catch (error) {
          throw new CopilotModelConfigurationError(
            error instanceof Error ? error.message : '凭据服务不可用', 503,
          );
        }
        if (!exists) throw new CopilotModelConfigurationError('首次配置自定义 API 时必须填写 API Key');
      }
      options.preferences.saveModel(normalized);
      lastCheck = null;
      return this.snapshot();
    },

    async test(): Promise<CopilotConnectionCheck> {
      if (options.preferences.load().model.source !== 'custom-api') {
        throw new CopilotModelConfigurationError('本机 CLI 使用 Agent 探测；连通性自检仅用于自定义 API');
      }
      const result = await testCustomApiConnection(await resolveConfig(), {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        now,
      });
      lastCheck = { ...result, at: now() };
      return lastCheck;
    },

    spawn: (prompt, spawnOptions) => customTransport.spawn(prompt, spawnOptions),
  };
}
