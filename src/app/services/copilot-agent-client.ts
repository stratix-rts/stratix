/** 渲染侧默认副驾端口：读写同一台 gateway，Node 侧负责真实落盘。 */

import type { BuiltinAgentKind } from '../../core/types';
import {
  isBuiltinAgentKind,
  type CopilotAgentPort,
  type CopilotAgentSelection,
} from '../../hud/screens/copilot-agent-port';

export const COPILOT_AGENT_API_PATH = '/api/atlas/copilot-agent';

export interface CopilotAgentClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}

interface Envelope {
  readonly success?: unknown;
  readonly data?: unknown;
  readonly error?: unknown;
}

function selection(value: unknown): CopilotAgentSelection {
  const agentKind = value && typeof value === 'object'
    ? (value as { agentKind?: unknown }).agentKind
    : null;
  if (!isBuiltinAgentKind(agentKind)) throw new Error('副驾设置回执中的 agentKind 不合法');
  return { agentKind };
}

export function createCopilotAgentClient(options: CopilotAgentClientOptions): CopilotAgentPort {
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const request = async (init?: RequestInit): Promise<CopilotAgentSelection> => {
    const response = await fetchImpl(`${baseUrl}${COPILOT_AGENT_API_PATH}`, init);
    const envelope = await response.json() as Envelope;
    if (!response.ok || envelope.success !== true) {
      throw new Error(typeof envelope.error === 'string' ? envelope.error : `副驾设置请求失败（HTTP ${response.status}）`);
    }
    return selection(envelope.data);
  };

  return {
    get: () => request({ method: 'GET' }),
    set: (agentKind: BuiltinAgentKind) => request({
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentKind }),
    }),
  };
}
