// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
import type { WorkflowPreset } from '../types';

export { singleAgentPreset } from './single-agent';
export { multiAgentChatPreset } from './multi-agent-chat';
export { codeReviewPreset } from './code-review';

import { codeReviewPreset } from './code-review';
import { multiAgentChatPreset } from './multi-agent-chat';
import { singleAgentPreset } from './single-agent';

export const allPresets: WorkflowPreset[] = [
  singleAgentPreset,
  multiAgentChatPreset,
  codeReviewPreset,
];

export function getPresetById(id: string): WorkflowPreset | undefined {
  return allPresets.find((preset) => preset.id === id);
}

export function getPresetsByCategory(category: WorkflowPreset['category']): WorkflowPreset[] {
  return allPresets.filter((preset) => preset.category === category);
}
