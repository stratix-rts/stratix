/**
 * 文件职责：**worker 视图**的 MCP 服务端装配 —— stdio 入口（stratix-mcp.ts）只挂这一层。
 *
 * 背景（mcp-interface-layering-r1 · §二十二口径）：worker 是「拉一条活、干完、报结局」的角色。
 *   它不该看见编组任务（mission_*）、世界快照（world_snapshot）、用量台账（usage）、
 *   驱动者状态与调度策略（driver_* / dispatch_policy_*）、编排写面（delivery_merge /
 *   release_deploy / escalate_report）与会话 / 角色管理（session_* / character_*）——
 *   看得见就会想去调，而那些动作不是 worker 的权限。
 *
 * 可见集（九件 + 一件入队）：
 *   - 入队 / 认领 / 续租：stratix_task_enqueue / stratix_task_claim / stratix_task_heartbeat
 *   - 自己任务的只读面：stratix_task_status / stratix_task_result / stratix_task_events
 *   - 结局三件 + 提问：stratix_task_complete / stratix_task_fail / stratix_task_question
 *   - 合同读取：stratix_context_get（worker 读项目上下文 —— 交付合同要对得上）
 *
 * 与另两个视图的分工（互不重叠、各司其职）：
 *   - 主面 /mcp：全套（开发与父会话用；tools/list 广播全量）；
 *   - 副驾面 /mcp/copilot：ATLAS_COPILOT_MCP_TOOL_NAMES（编排者：派单 / 编组 / 收尾）；
 *   - worker 面（stdio）：本文件。
 *
 * 禁止事项：
 *   1. 在这里放业务判断 —— 本文件只裁**工具面**；工具本身的行为一个字不改；
 *   2. 白名单里有未注册的工具 —— 装配时当场抛错（契约歧义必须暴露，不能静默少挂）；
 *   3. 把 worker 面当成安全边界 —— 它是**可用性**边界（少给 worker 看不该看的东西），
 *      真正的授权边界是中央 scope guard（作用域令牌）+ 各工具自己的持有校验。
 */

import { buildToolRegistry } from './registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from './server';
import type { McpHost } from './types';

/**
 * worker 可见的工具名（白名单）。
 *
 * why 显式列举而不是「排除法」：排除法（= 全套减去黑名单）会在新工具上线时**默认把它放给 worker** ——
 *   新工具的权限面应当由人显式开，不是默认继承。白名单多写一件是疏忽，少写一件是保守，方向不同。
 */
export const WORKER_MCP_TOOL_NAMES: readonly string[] = [
  // 拉取式三件：入队（把活放进待领池）/ 认领 / 续租。
  'stratix_task_enqueue',
  'stratix_task_claim',
  'stratix_task_heartbeat',
  // 自己任务的三件只读：状态 / 结果 / 终态事件清单。
  'stratix_task_status',
  'stratix_task_result',
  'stratix_task_events',
  // 结局三件 + 提问（worker 协议）。
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
  // 合同读取（交付合同要对得上项目上下文）。
  'stratix_context_get',
];

export interface WorkerMcpServerOptions {
  /** 服务端真实调用留痕（与 CLI 是否输出 tool_use 事件解耦）。 */
  readonly observe?: (event: { readonly phase: 'use' | 'result'; readonly tool: string; readonly detail: unknown }) => void;
}

/**
 * 装配 worker 视图的 MCP 服务端。
 *
 * 工具面在**服务端**裁：即使客户端配置被改，也调不到白名单外的工具。
 */
export function createWorkerMcpServer(
  host: McpHost,
  options: WorkerMcpServerOptions = {},
): McpServer {
  const allowed = new Set(WORKER_MCP_TOOL_NAMES);
  const specs = DEFAULT_MCP_TOOLS.filter((tool) => allowed.has(tool.name));
  if (specs.length !== allowed.size) {
    const present = new Set(specs.map((tool) => tool.name));
    const missing = WORKER_MCP_TOOL_NAMES.filter((name) => !present.has(name));
    throw new Error(`worker 视图白名单含有未注册工具：${missing.join(', ')}`);
  }
  const audited = options.observe
    ? specs.map((spec) => ({
        ...spec,
        handler: async (args: Readonly<Record<string, unknown>>, toolHost: McpHost) => {
          options.observe?.({ phase: 'use', tool: spec.name, detail: args });
          try {
            const result = await spec.handler(args, toolHost);
            options.observe?.({ phase: 'result', tool: spec.name, detail: result });
            return result;
          } catch (error) {
            options.observe?.({
              phase: 'result',
              tool: spec.name,
              detail: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        },
      }))
    : specs;
  return createMcpServer({ host, registry: buildToolRegistry(audited) });
}
