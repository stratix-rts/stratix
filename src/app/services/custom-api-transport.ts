/**
 * 自定义 OpenAI-compatible API 的真实调用面：最小连通性自检 + Atlas MCP 工具循环。
 * 本模块只在 gateway/Node 侧装配；API Key 仅用于 Authorization 请求头。
 */

import type { ChatTransportPort } from './chat-service';
import type { SpawnOptions, TransportEvent } from './cli-transport/transport';

export interface CustomApiRuntimeConfig {
  readonly endpoint: string;
  readonly model: string;
  readonly apiKey: string;
}

export type CustomApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CustomApiConnectionResult {
  readonly ok: boolean;
  readonly message: string;
  readonly latencyMs: number | null;
}

export interface CustomApiTransportOptions {
  readonly resolveConfig: () => Promise<CustomApiRuntimeConfig>;
  readonly mcpEndpoint: string;
  readonly fetchImpl?: CustomApiFetch;
  readonly now?: () => number;
}

interface ProviderToolCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}

interface ProviderMessage {
  readonly role: 'assistant';
  readonly content: string | null;
  readonly tool_calls?: readonly ProviderToolCall[];
}

type ConversationMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | ProviderMessage
  | { readonly role: 'tool'; readonly tool_call_id: string; readonly content: string };

class CustomApiFailure extends Error {
  constructor(message: string, readonly code: 'cli_error' | 'aborted' | 'timeout' = 'cli_error') {
    super(message);
  }
}

function clip(value: unknown, max = 600): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** 第三方错误体可能回显请求头；所有对外原因统一去掉实际 Key 与 Bearer 值。 */
export function redactCustomApiText(text: string, apiKey: string): string {
  let safe = apiKey ? text.split(apiKey).join('[REDACTED]') : text;
  safe = safe.replace(/(authorization["'\s:=]+bearer\s+)[^\s,"'}]+/gi, '$1[REDACTED]');
  safe = safe.replace(/(api[_-]?key["'\s:=]+)[^\s,"'}]+/gi, '$1[REDACTED]');
  return clip(safe);
}

export function customApiChatUrl(endpoint: string): string {
  const normalized = endpoint.replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
}

async function fetchWithTimeout(
  fetchImpl: CustomApiFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (externalSignal?.aborted) throw new CustomApiFailure('调用已取消', 'aborted');
    if (timedOut) throw new CustomApiFailure(`请求超过 ${timeoutMs}ms，已中止`, 'timeout');
    throw new CustomApiFailure(`网络请求失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

function providerError(text: string, apiKey: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | unknown; message?: unknown };
    const nested = parsed.error && typeof parsed.error === 'object'
      ? (parsed.error as { message?: unknown }).message
      : undefined;
    const message = nested ?? parsed.message ?? parsed.error;
    if (typeof message === 'string') return redactCustomApiText(message, apiKey);
  } catch {
    // 非 JSON 错误体走下方统一脱敏。
  }
  return redactCustomApiText(text || '服务没有返回错误详情', apiKey);
}

async function complete(
  config: CustomApiRuntimeConfig,
  body: Readonly<Record<string, unknown>>,
  fetchImpl: CustomApiFetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProviderMessage> {
  const response = await fetchWithTimeout(fetchImpl, customApiChatUrl(config.endpoint), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({ model: config.model, stream: false, ...body }),
  }, timeoutMs, signal);
  const text = await response.text();
  if (!response.ok) {
    throw new CustomApiFailure(`HTTP ${response.status}：${providerError(text, config.apiKey)}`);
  }
  let parsed: { choices?: Array<{ message?: Partial<ProviderMessage> }> };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new CustomApiFailure('服务返回的不是合法 JSON');
  }
  const message = parsed.choices?.[0]?.message;
  if (!message || message.role !== 'assistant') {
    throw new CustomApiFailure('服务响应缺少 choices[0].message');
  }
  return {
    role: 'assistant',
    content: typeof message.content === 'string' ? message.content : null,
    ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls as ProviderToolCall[] } : {}),
  };
}

/** 真实最小调用：一条用户消息、最多一个输出 token，不经过 MCP，也不写副驾审计。 */
export async function testCustomApiConnection(
  config: CustomApiRuntimeConfig,
  options: { readonly fetchImpl?: CustomApiFetch; readonly timeoutMs?: number; readonly now?: () => number } = {},
): Promise<CustomApiConnectionResult> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const started = now();
  try {
    await complete(config, {
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      max_tokens: 1,
    }, fetchImpl, options.timeoutMs ?? 15_000);
    const latencyMs = Math.max(0, now() - started);
    return { ok: true, latencyMs, message: `连接成功：模型 ${config.model} 已响应（${latencyMs}ms）` };
  } catch (error) {
    return {
      ok: false,
      latencyMs: null,
      message: redactCustomApiText(error instanceof Error ? error.message : String(error), config.apiKey),
    };
  }
}

const SYSTEM_PROMPT = `你是 Stratix Atlas 全局副驾。使用提供的 Atlas MCP 工具读取真实项目状态并执行用户要求。
不要编造项目、角色或任务结果。副作用只能通过工具完成；工具失败后如实报告。用中文简洁回复。`;
const MAX_TOOL_ROUNDS = 8;
const MAX_SESSIONS = 20;
const MAX_HISTORY_MESSAGES = 40;

export function createCustomApiTransport(options: CustomApiTransportOptions): ChatTransportPort {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const histories = new Map<string, ConversationMessage[]>();
  let sequence = 0;

  const remember = (sessionId: string, messages: ConversationMessage[]): void => {
    histories.delete(sessionId);
    histories.set(sessionId, messages.slice(-MAX_HISTORY_MESSAGES));
    while (histories.size > MAX_SESSIONS) {
      const oldest = histories.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      histories.delete(oldest);
    }
  };

  const mcp = async (id: number, method: string, params?: unknown): Promise<unknown> => {
    const response = await fetchWithTimeout(fetchImpl, options.mcpEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
    }, 30_000);
    const body = await response.json() as { result?: unknown; error?: { message?: string } };
    if (!response.ok || body.error) {
      throw new CustomApiFailure(`Atlas MCP ${method} 失败：${body.error?.message ?? `HTTP ${response.status}`}`);
    }
    return body.result;
  };

  return {
    async *spawn(prompt: string, spawnOptions?: SpawnOptions): AsyncGenerator<TransportEvent> {
      let config: CustomApiRuntimeConfig | null = null;
      try {
        config = await options.resolveConfig();
        const sessionId = spawnOptions?.sessionId || `custom_api_${Date.now().toString(36)}_${++sequence}`;
        yield { type: 'session', sessionId };
        const previous = histories.get(sessionId) ?? [{ role: 'system', content: SYSTEM_PROMPT }];
        const messages: ConversationMessage[] = [...previous, { role: 'user', content: prompt }];
        const listed = await mcp(++sequence, 'tools/list') as {
          tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
        };
        const tools = (listed.tools ?? []).map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description ?? '',
            parameters: tool.inputSchema ?? { type: 'object', properties: {} },
          },
        }));
        let finalText = '';
        for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
          const message = await complete(config, {
            messages,
            ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
          }, fetchImpl, spawnOptions?.timeoutMs ?? 10 * 60 * 1000, spawnOptions?.signal);
          messages.push(message);
          if (message.content) {
            finalText = message.content;
            yield { type: 'message', text: message.content };
          }
          const calls = message.tool_calls ?? [];
          if (calls.length === 0) {
            remember(sessionId, messages);
            yield { type: 'done', exitCode: 0, text: finalText || null, sessionId };
            return;
          }
          for (const call of calls) {
            if (!call.id || !call.function?.name) throw new CustomApiFailure('模型返回了不完整的工具调用');
            let input: unknown;
            try {
              input = JSON.parse(call.function.arguments || '{}');
            } catch {
              throw new CustomApiFailure(`模型给工具 ${call.function.name} 的参数不是合法 JSON`);
            }
            const publicName = `mcp__atlas__${call.function.name}`;
            yield { type: 'tool_use', id: call.id, tool: publicName, input };
            const result = await mcp(++sequence, 'tools/call', {
              name: call.function.name, arguments: input,
            }) as { content?: Array<{ type?: string; text?: string }> };
            const text = result.content?.map((item) => item.text ?? '').join('\n') || clip(result, 6000);
            yield { type: 'tool_result', id: call.id, tool: publicName, text };
            messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          }
          remember(sessionId, messages);
        }
        throw new CustomApiFailure(`工具调用超过 ${MAX_TOOL_ROUNDS} 轮，已中止以避免失控循环`);
      } catch (error) {
        const failure = error instanceof CustomApiFailure
          ? error
          : new CustomApiFailure(redactCustomApiText(
            error instanceof Error ? error.message : String(error), config?.apiKey ?? '',
          ));
        yield {
          type: 'error',
          code: failure.code,
          message: redactCustomApiText(failure.message, config?.apiKey ?? ''),
        };
      }
    },
  };
}
