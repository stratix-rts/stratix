/**
 * 文件职责：**薄 shim**（@since task-engine-extract-s2）—— run-scoped tool policy / MCP grant
 *   的推导与票台。
 *
 *   实现已原样迁入 @stratix-rts/task-engine（packages/task-engine/src/run-policy.ts）；
 *   本文件只做**再导出**：对外导出面（名字 / 类型 / 取值）逐字不变，
 *   消费方（组合根 stratix-gateway/service/boot.ts 等）的 import 路径一行未改。
 *   原文件的口径（合同 → 最小工具面 / 一次性 grant / run 结束即失效 / 在册上限）逐字保留在包内。
 */

export {
  MAX_RUN_POLICIES,
  RUN_MCP_GRANT_TOOL_UPPER_BOUND,
  createRunPolicyRegistry,
  deriveRunGrantTools,
  deriveRunToolPolicy,
  isRunEndingStatus,
  isRunPathAllowed,
} from '@stratix-rts/task-engine';
export type {
  RunMcpGrant,
  RunPolicyRegistry,
  RunPolicyRegistryOptions,
  RunToolPolicy,
} from '@stratix-rts/task-engine';
