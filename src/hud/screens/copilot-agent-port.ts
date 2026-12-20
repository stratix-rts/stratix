/** 默认副驾选择的 HUD 端口与探测行派生；真实持久化在 service 的 dataDir。 */

import {
  AGENT_KINDS,
  type BuiltinAgentKind,
  type WorldState,
} from '../../core/types';

import {
  DETECTION_STATUS_LABELS,
  agentKindLabel,
} from './onboarding-catalog';

export const DEFAULT_COPILOT_AGENT: BuiltinAgentKind = 'kimi';

export interface CopilotAgentSelection {
  readonly agentKind: BuiltinAgentKind;
}

/** 组合根注入；实现必须经 service API 落 dataDir，不能只写 localStorage。 */
export interface CopilotAgentPort {
  get(): Promise<CopilotAgentSelection>;
  set(agentKind: BuiltinAgentKind): Promise<CopilotAgentSelection>;
}

export interface CopilotAgentOption {
  readonly kind: string;
  readonly label: string;
  readonly installed: boolean;
  readonly supported: boolean;
  readonly selectable: boolean;
  readonly reason: string | null;
}

export function isBuiltinAgentKind(kind: unknown): kind is BuiltinAgentKind {
  return typeof kind === 'string' && (AGENT_KINDS as readonly string[]).includes(kind);
}

/** 同一探测结果同时供首启单选与设置下拉使用，不可用原因不两处各编一套。 */
export function resolveCopilotAgentOptions(state: WorldState | null): readonly CopilotAgentOption[] {
  const options: CopilotAgentOption[] = [];
  const seen = new Set<string>();
  for (const agent of state?.detectedAgents ?? []) {
    if (seen.has(agent.kind)) continue;
    seen.add(agent.kind);
    const supported = isBuiltinAgentKind(agent.kind);
    const installed = agent.installed === true;
    const reason = !supported
      ? '该 Agent 尚未适配副驾常驻会话'
      : !installed
        ? `${DETECTION_STATUS_LABELS[agent.status]}，不可选`
        : null;
    options.push({
      kind: agent.kind,
      label: agent.label?.trim() || agentKindLabel(agent.kind),
      installed,
      supported,
      selectable: supported && installed,
      reason,
    });
  }
  return options;
}
