// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';

import type { CreateProviderOptions, ProviderConfig } from '../types';

import { LLMAdapter } from './base';

const GOOGLE_CONFIG: Readonly<ProviderConfig> = {
  id: 'google',
  name: 'Google',
  icon: '🔍',
  requiresApiKey: true,
  defaultEndpoint: 'https://generativelanguage.googleapis.com',
  models: [
    'gemini-2.0-flash-exp',
    'gemini-1.5-pro',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b',
    'gemini-pro',
  ],
  langchainClass: 'ChatGoogleGenerativeAI',
  langchainModule: '@langchain/google-genai',
  envKey: 'GOOGLE_API_KEY',
};

export class GoogleAdapter extends LLMAdapter {
  createModel(options: CreateProviderOptions): ChatGoogleGenerativeAI {
    return new ChatGoogleGenerativeAI({
      model: options.model,
      apiKey: options.apiKey,
      temperature: options.temperature ?? 0.7,
      maxOutputTokens: options.maxTokens ?? 4096,
    });
  }

  getModels(): string[] {
    return GOOGLE_CONFIG.models;
  }

  getConfig(): ProviderConfig {
    return GOOGLE_CONFIG;
  }
}
