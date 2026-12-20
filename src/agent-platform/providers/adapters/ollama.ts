// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import { ChatOllama } from '@langchain/ollama';

import type { CreateProviderOptions, ProviderConfig } from '../types';

import { LLMAdapter } from './base';

const OLLAMA_CONFIG: Readonly<ProviderConfig> = {
  id: 'ollama',
  name: 'Ollama (本地)',
  icon: '🐑',
  requiresApiKey: false,
  defaultEndpoint: 'http://localhost:11434',
  models: [
    'llama3.3',
    'llama3.1',
    'llama3',
    'llama2',
    'mistral',
    'codellama',
    'phi4',
    'qwen2.5',
    'deepseek-r1',
    'phi3',
    'gemma2',
  ],
  langchainClass: 'ChatOllama',
  langchainModule: '@langchain/ollama',
  envKey: null,
};

export class OllamaAdapter extends LLMAdapter {
  createModel(options: CreateProviderOptions): ChatOllama {
    return new ChatOllama({
      model: options.model,
      baseUrl: options.endpoint || OLLAMA_CONFIG.defaultEndpoint,
      temperature: options.temperature ?? 0.7,
      numPredict: options.maxTokens ?? 4096,
    });
  }

  getModels(): string[] {
    return OLLAMA_CONFIG.models;
  }

  getConfig(): ProviderConfig {
    return OLLAMA_CONFIG;
  }
}
