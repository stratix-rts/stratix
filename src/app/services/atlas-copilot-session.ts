/**
 * Atlas 全局副驾的常驻 CLI 会话（task_178）。
 *
 * 这是传输/会话编排，不做项目路由：路由与副作用全部交给白名单 MCP 工具。
 * cwd 由组合根固定到副驾专用目录；本服务没有文件系统、shell 或业务项目写口。
 */

import type {
  AtlasCopilotAuditEntry,
  AtlasCopilotHistoryMessage,
  AtlasCopilotSubmitResult,
} from '../../core/project/atlas-copilot';
import type { CoreStore } from '../../core/store';
import type { BuiltinAgentKind } from '../../core/types';

import type { CopilotModelSource } from './backend-preferences';
import type { ChatTransportPort } from './chat-service';

export const ATLAS_COPILOT_SESSION_TIMEOUT_MS = 10 * 60 * 1000;
/** 只信任由我们生成且固定 cwd 的副驾目录；Kimi 2.8.1 据此前提才装载项目级 MCP。 */
export const ATLAS_COPILOT_KIMI_ENV: Readonly<Record<string, string>> = {
  KIMI_CODE_TRUST_WORKSPACE: '1',
};
const HISTORY_LIMIT = 500;
const AUDIT_TEXT_LIMIT = 6000;

export interface AtlasCopilotSessionState {
  readonly version: 1;
  readonly sessionId: string | null;
  readonly messages: readonly AtlasCopilotHistoryMessage[];
}

export interface AtlasCopilotSessionStore {
  load(): AtlasCopilotSessionState;
  save(state: AtlasCopilotSessionState): void;
}

export function createMemoryAtlasCopilotSessionStore(
  initial: AtlasCopilotSessionState = { version: 1, sessionId: null, messages: [] },
): AtlasCopilotSessionStore {
  let state: AtlasCopilotSessionState = {
    version: 1,
    sessionId: initial.sessionId,
    messages: [...initial.messages],
  };
  return {
    load: () => ({ version: 1, sessionId: state.sessionId, messages: [...state.messages] }),
    save: (next) => {
      state = { version: 1, sessionId: next.sessionId, messages: [...next.messages] };
    },
  };
}

export type AtlasCopilotSessionTurn =
  | {
      readonly status: 'completed';
      readonly result: Extract<AtlasCopilotSubmitResult, { kind: 'responded' }>;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: string;
      /** 已发生工具调用时不许降级重放，避免规则路由重复派单。 */
      readonly safeToFallback: boolean;
    }
  | { readonly status: 'busy'; readonly reason: string };

export interface AtlasCopilotSessionService {
  send(input: {
    readonly requestId: string;
    readonly prompt: string;
    /** 自循环 halt 可中止副驾确认所用的同一 CLI 进程树。 */
    readonly signal?: AbortSignal;
    readonly record: (
      action: AtlasCopilotAuditEntry['action'],
      details?: Omit<AtlasCopilotAuditEntry, 'id' | 'requestId' | 'at' | 'action'>,
    ) => void;
  }): Promise<AtlasCopilotSessionTurn>;
  /** 专用 MCP server 的真实调用观察口；仅挂在当前单飞请求上。 */
  recordMcpCall(event: { readonly phase: 'use' | 'result'; readonly tool: string; readonly detail: unknown }): void;
  history(limit?: number): readonly AtlasCopilotHistoryMessage[];
  snapshot(): AtlasCopilotSessionState;
}

export interface AtlasCopilotSessionServiceOptions {
  readonly store: CoreStore;
  readonly sessionStore: AtlasCopilotSessionStore;
  /** 只能指向副驾专用目录；每轮原样交给 transport，绝不取活跃项目 cwd。 */
  readonly workspaceDir: string;
  /** 固定 transport（测试/旧装配）或按当前选择造 transport（生产）。 */
  readonly transport: ChatTransportPort | ((agentKind: BuiltinAgentKind) => ChatTransportPort);
  /** 自定义 API transport；只读后端配置，不依赖本机 CLI 探测。 */
  readonly customTransport?: ChatTransportPort;
  /** 生产从 dataDir 现读模型来源；缺省保持本机 CLI。 */
  readonly modelSource?: CopilotModelSource | (() => CopilotModelSource);
  /** 生产从 dataDir 配置现读；缺省保持 task_178 的 Kimi 行为。 */
  readonly agentKind?: BuiltinAgentKind | (() => BuiltinAgentKind);
  /** 生产为 true：MCP 服务端留痕，CLI 工具事件只用于副作用检测，避免双写。 */
  readonly mcpAuditedAtServer?: boolean;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly logger?: (line: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clipped(value: unknown): string {
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length <= AUDIT_TEXT_LIMIT ? text : `${text.slice(0, AUDIT_TEXT_LIMIT - 1)}…`;
}

function validState(value: unknown): value is AtlasCopilotSessionState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<AtlasCopilotSessionState>;
  return state.version === 1
    && (typeof state.sessionId === 'string' || state.sessionId === null)
    && Array.isArray(state.messages);
}

export function createAtlasCopilotSessionService(
  options: AtlasCopilotSessionServiceOptions,
): AtlasCopilotSessionService {
  const now = options.now ?? Date.now;
  const logger = options.logger ?? ((): void => undefined);
  const timeoutMs = options.timeoutMs ?? ATLAS_COPILOT_SESSION_TIMEOUT_MS;
  let state: AtlasCopilotSessionState | null = null;
  let busy = false;
  let sequence = 0;
  let active: {
    readonly requestId: string;
    readonly record: (
      action: AtlasCopilotAuditEntry['action'],
      details?: Omit<AtlasCopilotAuditEntry, 'id' | 'requestId' | 'at' | 'action'>,
    ) => void;
  } | null = null;
  const readAgentKind = (): BuiltinAgentKind => typeof options.agentKind === 'function'
    ? options.agentKind()
    : options.agentKind ?? 'kimi';
  const transportFor = (agentKind: BuiltinAgentKind): ChatTransportPort => typeof options.transport === 'function'
    ? options.transport(agentKind)
    : options.transport;
  const readModelSource = (): CopilotModelSource => typeof options.modelSource === 'function'
    ? options.modelSource()
    : options.modelSource ?? 'cli';
  let activeModelSource = readModelSource();
  let activeAgentKind = readAgentKind();

  const load = (): AtlasCopilotSessionState => {
    if (state) return state;
    const loaded = options.sessionStore.load();
    state = validState(loaded) ? loaded : { version: 1, sessionId: null, messages: [] };
    return state;
  };

  const save = (next: AtlasCopilotSessionState): void => {
    options.sessionStore.save(next);
    state = next;
  };

  const append = (
    requestId: string,
    role: AtlasCopilotHistoryMessage['role'],
    text: string,
  ): AtlasCopilotHistoryMessage => {
    const current = load();
    const message: AtlasCopilotHistoryMessage = {
      id: `${requestId}_message_${++sequence}`,
      requestId,
      at: now(),
      role,
      text,
      sessionId: current.sessionId,
    };
    save({
      version: 1,
      sessionId: current.sessionId,
      messages: [...current.messages, message].slice(-HISTORY_LIMIT),
    });
    return message;
  };

  const applySession = (sessionId: string): void => {
    const current = load();
    if (current.sessionId === sessionId) return;
    save({ ...current, sessionId });
  };

  const unavailableReason = (agentKind: BuiltinAgentKind): string | null => {
    const detected = options.store.getState().detectedAgents ?? [];
    return detected.some((agent) => agent.kind === agentKind && agent.installed)
      ? null
      : `未检测到可用的本机 ${agentKind === 'kimi' ? 'Kimi' : agentKind} CLI`;
  };

  return {
    async send({ requestId, prompt, signal, record }): Promise<AtlasCopilotSessionTurn> {
      if (busy) return { status: 'busy', reason: 'Atlas 常驻副驾正在处理上一条消息，请稍后再发' };
      const agentKind = readAgentKind();
      const modelSource = readModelSource();
      if (modelSource !== activeModelSource || agentKind !== activeAgentKind) {
        // 各家外部 session id 不通用；模型来源切换同样必须开新会话。
        const previous = load();
        if (previous.sessionId !== null) save({ ...previous, sessionId: null });
        activeModelSource = modelSource;
        activeAgentKind = agentKind;
      }
      const unavailable = modelSource === 'custom-api'
        ? (options.customTransport ? null : '自定义 API 服务未接入后端')
        : unavailableReason(agentKind);
      if (unavailable) return { status: 'unavailable', reason: unavailable, safeToFallback: true };

      busy = true;
      active = { requestId, record };
      let sawToolUse = false;
      let assistantText = '';
      let current: AtlasCopilotSessionState;
      try {
        current = load();
        append(requestId, 'user', prompt);
        record('session_message', { prompt, sessionId: current.sessionId ?? undefined, detail: 'role=user' });
        record(current.sessionId ? 'session_restored' : 'session_created', {
          sessionId: current.sessionId ?? undefined,
          detail: `cwd=${options.workspaceDir}`,
        });

        const transport = modelSource === 'custom-api' ? options.customTransport! : transportFor(agentKind);
        for await (const event of transport.spawn(prompt, {
          sessionId: current.sessionId,
          cwd: options.workspaceDir,
          timeoutMs,
          signal,
        })) {
          if (event.type === 'session') {
            applySession(event.sessionId);
            current = load();
            continue;
          }
          if (event.type === 'message') {
            assistantText += event.text;
            continue;
          }
          if (event.type === 'tool_use') {
            sawToolUse = true;
            if (options.mcpAuditedAtServer !== true) {
              record('mcp_tool_use', {
                tool: event.tool,
                sessionId: load().sessionId ?? undefined,
                detail: clipped(event.input),
              });
            }
            continue;
          }
          if (event.type === 'tool_result') {
            if (options.mcpAuditedAtServer !== true) {
              record('mcp_tool_result', {
                tool: event.tool,
                sessionId: load().sessionId ?? undefined,
                detail: clipped(event.text ?? ''),
              });
            }
            continue;
          }
          if (event.type === 'done') {
            if (event.sessionId) applySession(event.sessionId);
            const reply = assistantText || event.text || '（本轮没有文本回复；请从审计查看工具调用）';
            append(requestId, 'assistant', reply);
            record('session_message', {
              sessionId: load().sessionId ?? undefined,
              detail: `role=assistant; reply=${clipped(reply)}`,
            });
            return {
              status: 'completed',
              result: {
                kind: 'responded',
                requestId,
                done: true,
                reply,
                mode: 'session',
                sessionId: load().sessionId,
              },
            };
          }
          if (event.type === 'error') {
            const reason = `${modelSource === 'custom-api' ? '自定义 API' : agentKind === 'kimi' ? 'Kimi' : agentKind} 常驻会话失败（${event.code}）：${event.message}`;
            append(requestId, 'system', reason);
            record('session_failed', { sessionId: load().sessionId ?? undefined, detail: reason });
            return { status: 'unavailable', reason, safeToFallback: !sawToolUse };
          }
        }
        const reason = `${modelSource === 'custom-api' ? '自定义 API' : agentKind === 'kimi' ? 'Kimi' : agentKind} 常驻会话异常结束：没有收到 done 事件`;
        append(requestId, 'system', reason);
        record('session_failed', { sessionId: load().sessionId ?? undefined, detail: reason });
        return { status: 'unavailable', reason, safeToFallback: !sawToolUse };
      } catch (error) {
        const reason = `${modelSource === 'custom-api' ? '自定义 API' : agentKind === 'kimi' ? 'Kimi' : agentKind} 常驻会话不可用：${describe(error)}`;
        try {
          append(requestId, 'system', reason);
          record('session_failed', { sessionId: load().sessionId ?? undefined, detail: reason });
        } catch (nested) {
          logger(`[atlas-copilot-session] 失败留痕写入失败：${describe(nested)}`);
        }
        return { status: 'unavailable', reason, safeToFallback: !sawToolUse };
      } finally {
        busy = false;
        active = null;
      }
    },

    recordMcpCall(event): void {
      const current = active;
      if (!current) return;
      current.record(event.phase === 'use' ? 'mcp_tool_use' : 'mcp_tool_result', {
        tool: `mcp__atlas__${event.tool}`,
        sessionId: load().sessionId ?? undefined,
        detail: clipped(event.detail),
      });
    },

    history(limit = 50): readonly AtlasCopilotHistoryMessage[] {
      if (!Number.isInteger(limit) || limit <= 0) return [];
      return load().messages.slice(-Math.min(limit, HISTORY_LIMIT));
    },

    snapshot(): AtlasCopilotSessionState {
      const current = load();
      return { ...current, messages: [...current.messages] };
    },
  };
}
