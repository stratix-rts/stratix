// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import { ChatAnthropic } from '@langchain/anthropic';

import type { CreateProviderOptions, ProviderConfig } from '../types';

import { LLMAdapter } from './base';

const ANTHROPIC_CONFIG: Readonly<ProviderConfig> = {
  id: 'anthropic',
  name: 'Anthropic',
  icon: '🧠',
  requiresApiKey: true,
  defaultEndpoint: 'https://api.anthropic.com',
  models: [
    'claude-sonnet-4-20250514',
    'claude-3-5-sonnet-20241022',
    'claude-3-5-haiku-20241022',
    'claude-3-opus-20240229',
    'claude-3-sonnet-20240229',
    'claude-3-haiku-20240307',
  ],
  langchainClass: 'ChatAnthropic',
  langchainModule: '@langchain/anthropic',
  envKey: 'ANTHROPIC_API_KEY',
};

export class AnthropicAdapter extends LLMAdapter {
  createModel(options: CreateProviderOptions): ChatAnthropic {
    return new ChatAnthropic({
      modelName: options.model,
      anthropicApiKey: options.apiKey,
      clientOptions: options.endpoint
        ? { baseURL: options.endpoint }
        : undefined,
      temperature: options.temperature ?? 0.7,
      maxTokens: options.maxTokens ?? 4096,
    });
  }

  getModels(): string[] {
    return ANTHROPIC_CONFIG.models;
  }

  getConfig(): ProviderConfig {
    return ANTHROPIC_CONFIG;
  }
}
