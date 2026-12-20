// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import { ChatOpenAI } from '@langchain/openai';

import type { CreateProviderOptions, ProviderConfig } from '../types';

import { LLMAdapter } from './base';

const OPENAI_CONFIG: Readonly<ProviderConfig> = {
  id: 'openai',
  name: 'OpenAI',
  icon: '🤖',
  requiresApiKey: true,
  defaultEndpoint: 'https://api.openai.com/v1',
  models: [
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4-turbo',
    'gpt-4',
    'gpt-3.5-turbo',
    'o1-preview',
    'o1-mini',
  ],
  langchainClass: 'ChatOpenAI',
  langchainModule: '@langchain/openai',
  envKey: 'OPENAI_API_KEY',
};

export class OpenAIAdapter extends LLMAdapter {
  createModel(options: CreateProviderOptions): ChatOpenAI {
    return new ChatOpenAI({
      modelName: options.model,
      openAIApiKey: options.apiKey,
      configuration: options.endpoint
        ? { baseURL: options.endpoint }
        : undefined,
      temperature: options.temperature ?? 0.7,
      maxTokens: options.maxTokens ?? 4096,
    });
  }

  getModels(): string[] {
    return OPENAI_CONFIG.models;
  }

  getConfig(): ProviderConfig {
    return OPENAI_CONFIG;
  }
}
