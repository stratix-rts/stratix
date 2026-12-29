/** Atlas 副驾专用 MCP 服务端白名单；与 Kimi enabledTools/agent tools 使用同一份名单。 */

import { buildToolRegistry } from './registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from './server';
import { ATLAS_MCP_TOOLS } from './tools/atlas';
// 名册归档查询面一件（@since task_1798562255951_13）：编组任务被名册挤出后的**只读**查面 ——
//   白名单里有它 ⇒ 工具池也要有（specs 过滤的源清单不含它会在 createAtlasCopilotMcpServer 里抛「未注册工具」）。
import { MISSION_ARCHIVE_MCP_TOOLS } from './tools/mission-archive';
import { MEMO_MCP_TOOL_NAMES } from './tools/memo';
// 有序管线三件（task_1798220727984_47）：副驾白名单里有它们 ⇒ 工具池也要有
//   （specs 过滤的源清单不含它们会在 createAtlasCopilotMcpServer 里抛「未注册工具」）。
import { PIPELINE_MCP_TOOLS } from './tools/pipeline';
import type { McpHost } from './types';

export interface AtlasCopilotMcpObservation {
  readonly phase: 'use' | 'result';
  readonly tool: string;
  readonly detail: unknown;
}

export interface AtlasCopilotMcpServerOptions {
  /** 服务端真实调用留痕；与 CLI 是否输出 tool_use 事件解耦。 */
  readonly observe?: (event: AtlasCopilotMcpObservation) => void;
}

export const ATLAS_COPILOT_MCP_TOOL_NAMES: readonly string[] = [
  'stratix_world_snapshot',
  'stratix_task_assign',
  'stratix_task_status',
  'stratix_task_result',
  'stratix_task_list',
  'stratix_task_wait',
  'stratix_task_cancel',
  // mission_1797008960193_18 S3：给在跑的任务追加一条指令（中止当前轮后续一轮）。
  'stratix_task_steer',
  'stratix_mission_create',
  'stratix_mission_decompose',
  'stratix_mission_status',
  // 批量改编组任务的优先级与标签（mission_1797126419047_14 R2）。
  'stratix_mission_update',
  'stratix_mission_checkpoint',
  'stratix_mission_confirm',
  'stratix_mission_cancel',
  'stratix_mission_ready',
  // 名册归档查询面（@since task_1798562255951_13 · mission_1798562221891_15）：
  //   编组任务被名册挤出后，stratix_mission_status 回 mission_not_found —— 这件是**只读旁路**
  //   （终态事实 + 名册条目归档 + 名下交付三源拼装），绝不参与任何关单裁决。
  //   顺序 = 注册表里的排序位（29.93，紧跟 mission 域末段）。
  'stratix_mission_archive',
  'stratix_copilot_status',
  'stratix_usage_list',
  'stratix_eval_confirm',
  'stratix_registry',
  'stratix_session_list',
  'stratix_session_get',
  'stratix_session_interrupt',
  'stratix_session_resume',
  'stratix_session_fork',
  'stratix_character_create',
  'stratix_character_delete',
  'stratix_character_edit',
  'stratix_atlas_snapshot',
  'stratix_atlas_agent_move',
  'stratix_atlas_dispatch',
  'stratix_atlas_dispatch_status',
  'stratix_atlas_joint_debug_start',
  'stratix_atlas_joint_debug_status',
  'stratix_atlas_joint_debug_advance',
  'stratix_integration_run',
  // SAC A1：副驾只入队（把活放进待领池）；认领与续租是 worker 的事，不进副驾白名单。
  'stratix_task_enqueue',
  // 调度代码化 A0 / A2（wave-a 评审 A0-3）：副驾要看改调度策略、看改词表、看画像、改 worker 画像。
  // 顺序 = 注册表里的排序位（29.1 / 29.2 / 29.3 / 29.4 / 29.5）；评测（stratix_capability_eval）不进白名单。
  'stratix_dispatch_policy_get',
  'stratix_dispatch_policy_set',
  'stratix_label_define',
  'stratix_capability_get',
  'stratix_worker_profile_set',
  // SAC E15：goal 爬山三件全开给副驾 —— get 只读、propose 只提案不采纳（采纳权在状态机）、
  // advance 推进一轮。顺序 = 注册表里的排序位（29.94 / 29.95 / 29.96）。
  'stratix_goal_get',
  'stratix_goal_propose',
  'stratix_goal_advance',
  // SAC W4：program 编组三件全开给副驾 —— create 建档、get 只读、advance 聚合推进
  // （挂叶子 attachTask 是服务面，不占工具位）。顺序 = 注册表里的排序位（29.97 / 29.98 / 29.99）。
  'stratix_program_create',
  'stratix_program_get',
  'stratix_program_advance',
  // 有序管线三件（task_1798220727984_47 · mission_1798216997307_33）：管线是编排层计划 ——
  //   副驾要能排「这一串做完自动接下一串」。create 排计划、query 只读、advance 显式推进
  //   （激活永远走 confirm 正常路径，WIP 闸不绕 —— 见 tools/pipeline.ts）。顺序 = 注册表里的
  //   排序位（30.4 / 30.5 / 30.6，紧随相机四件之后，与注册表序一致）。
  'stratix_pipeline_create',
  'stratix_pipeline_query',
  'stratix_pipeline_advance',
  // 编排原语四件（task_1797332795253_52 · v1.64）：终态事件清单只读、交付并回、发版部署、
  // 升级上报 —— 副驾是编排循环的持有者，收尾三步（并回 → 发版 → 升级上报）全在副驾端点走。
  // 顺序 = 注册表里的排序位（3.45 / 3.55 / 33 / 34）。
  'stratix_task_events',
  'stratix_delivery_merge',
  'stratix_release_deploy',
  'stratix_escalate_report',
  // 项目域四件（task_1797345040499_19 · v1.65）：项目 = 一等概念 —— 副驾要能纳管新仓库
  // （register）、查项目清单（list）、改项目字段（update）、收起项目（archive）。
  // 顺序 = 注册表里的排序位（1.3 / 1.4 / 1.5 / 1.6）。
  'stratix_project_register',
  'stratix_project_list',
  'stratix_project_update',
  'stratix_project_archive',
  // 备忘录四件（task_1797477892077_1 · 三层分域备忘录）：副驾读写原语 ——
  //   系统级（副驾的操作记忆）/ 项目级（规范面给 worker、编排面给自己）/ 任务级。
  //   **worker 面一个字都不加**（worker.ts 的白名单不动 —— 那是硬约束）。
  //   顺序 = 注册表里的排序位（35 / 35.1 / 35.2 / 35.3）。
  ...MEMO_MCP_TOOL_NAMES,
  // S2a 域工具化第一批（task_1798433676158_24 · docs/design/mcp-surface-final-spec.md §2.2 编排视图）：
  //   mission / task / pipeline / goal 四域工具进副驾面 —— 编排者是域工具的目标消费者（action 选动作，
  //   描述即文档）。旧面逐动作工具**一个不撤**（金丝雀并存：上列白名单原样保留，两面回执同形）。
  //   顺序 = 注册表里的排序位（37 / 37.1 / 37.2 / 37.3，清单末位）。
  'stratix_mission',
  'stratix_task',
  'stratix_pipeline',
  'stratix_goal',
  // S2b 域工具化第二批（task_1798435694482_36 · 设计 §2.2 编排视图）：session / driver / delivery /
  //   release / executor / dispatch / program 七域工具进副驾面 —— 与 S2a 四件同一口径（编排者是域工具的
  //   目标消费者；旧面逐动作工具一个不撤）。注意：本域把此前**不在**副驾白名单的旧面动作也带进了编排面
  //   （driver 两件 / unmerged_deliveries / release_drift / executor probe·verify）—— 设计 §2.2 本就把七域
  //   列为编排视图；父会话若要收窄，删这七行 + 文档副驾面件数 74 → 67 即可。
  //   顺序 = 注册表里的排序位（37.4 / 37.5 / 37.6 / 37.7 / 37.8 / 37.9 / 37.91，清单末位）。
  'stratix_session',
  'stratix_driver',
  'stratix_delivery',
  'stratix_release',
  'stratix_executor',
  'stratix_dispatch',
  'stratix_program',
  // S2c 域工具化第三批（task_1798436504035_39）：七域进编排面，worker 白名单仍不变。
  // 排序位 38–38.6；38 之前的 37.x 后续位次预留给 S2b 并行批。
  'stratix_team',
  'stratix_context',
  'stratix_field',
  'stratix_ledger',
  'stratix_governance',
  'stratix_vision',
  'stratix_label',
];

/** 专用端点在服务端裁掉未授权工具；即使客户端配置被改，也不能越界调用。 */
export function createAtlasCopilotMcpServer(
  host: McpHost,
  options: AtlasCopilotMcpServerOptions = {},
): McpServer {
  const allowed = new Set(ATLAS_COPILOT_MCP_TOOL_NAMES);
  const specs = [...DEFAULT_MCP_TOOLS, ...ATLAS_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...MISSION_ARCHIVE_MCP_TOOLS].filter(
    (tool) => allowed.has(tool.name)
  );
  if (specs.length !== allowed.size) {
    const present = new Set(specs.map((tool) => tool.name));
    const missing = ATLAS_COPILOT_MCP_TOOL_NAMES.filter((name) => !present.has(name));
    throw new Error(`Atlas 副驾 MCP 白名单含有未注册工具：${missing.join(', ')}`);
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
              phase: 'result', tool: spec.name,
              detail: error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        },
      }))
    : specs;
  // v3 信封（@since task_1798458602204_9 · S3 T1 组 1）：副驾面 = 编排 copilot 的入口，与主面 /mcp 同一口径 ——
  //   只包 18 件域工具（具名主键 + state，§2.0「写返回体」），旧面逐动作工具字节不动（金丝雀并存）。
  return createMcpServer({ host, registry: buildToolRegistry(audited), v3Envelope: true, v3EnvelopeScope: 'domain' });
}
