// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import type { BaseMessage } from '@langchain/core/messages';
import { Annotation } from '@langchain/langgraph';

export const AgentGraphState = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (x, y) => x.concat(y),
    default: () => [],
  }),
  input: Annotation<string>,
  currentStep: Annotation<string | null>,
  results: Annotation<Record<string, unknown>>({
    value: (x, y) => ({ ...x, ...y }),
    default: () => ({}),
  }),
  nextStep: Annotation<string | null>,
  error: Annotation<string | null>,
  status: Annotation<'pending' | 'running' | 'completed' | 'error'>({
    value: (_x, y) => y,
    default: () => 'pending',
  }),
});

export type AgentGraphStateType = typeof AgentGraphState;
