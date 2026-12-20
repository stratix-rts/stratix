// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。
export { registerWorkflowHandlers } from './workflow';
export { registerProviderHandlers } from './providers';
export { registerExecutionHandlers } from './execution';
export type { ActiveExecution } from './execution';
