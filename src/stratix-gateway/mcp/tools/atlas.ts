/** Atlas 全局投影与编排 MCP 工具；全部复用 app 服务，不另建状态或项目写口。 */

import type {
  AtlasAgentMoveInput,
} from '../../../app/services/atlas-agent-move-service';
import type { AtlasJointDebugStartInput } from '../../../app/services/atlas-joint-debug-service';
import type { IntegrationPipelineInput } from '../../../app/services/integration-pipeline';
import {
  optionalBoolean,
  optionalString,
  optionalStringOrNull,
  requireString,
} from '../args';
import { McpToolError, toToolResult , ok } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

function atlas(host: McpHost): NonNullable<McpHost['atlas']> {
  if (!host.atlas) {
    throw new McpToolError('internal_error', 'Atlas 服务未接入当前 MCP 进程', {
      retryable: false,
      hint: '使用与 gateway service 同进程的 /mcp/copilot 端点',
    });
  }
  return host.atlas;
}

function requiredObject(
  args: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> {
  const value = args[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 必须是对象`);
  }
  return value as Readonly<Record<string, unknown>>;
}

export const atlasSnapshotTool: ToolSpec = {
  name: 'stratix_atlas_snapshot',
  domain: 'atlas',
  verb: 'snapshot',
  order: 20,
  description: '读取 Atlas 全部项目/实例、单位归属、活跃任务与异常的只读投影。需要跨项目选目标时先用它；不装载任何项目文件。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  errors: ['internal_error'],
  readOnly: true,
  handler: async (_args, host) => toToolResult(ok(await atlas(host).projection.snapshot())),
};

export const atlasAgentMoveTool: ToolSpec = {
  name: 'stratix_atlas_agent_move',
  domain: 'atlas',
  verb: 'move',
  order: 21,
  description: '移动 Agent 的当前项目归属。target_instance_id=null 表示待分配区；执行中 Agent 返回 confirmation-required 时必须请用户确认，再由用户明确授权 force=true。',
  inputSchema: {
    type: 'object',
    properties: {
      unit_id: { type: 'string', description: '真实单位 id，来自 atlas_snapshot 或 registry。' },
      target_instance_id: { type: ['string', 'null'], description: '真实项目实例 id；null=待分配区。' },
      force: { type: 'boolean', default: false, description: '只有用户明确确认强制停止后才为 true。' },
    },
    required: ['unit_id', 'target_instance_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const input: AtlasAgentMoveInput = {
      unitId: requireString(args, 'unit_id'),
      targetInstanceId: optionalStringOrNull(args, 'target_instance_id') ?? null,
      force: optionalBoolean(args, 'force', false),
    };
    const result = await atlas(host).moveAgent(input);
    if (!result.ok) {
      throw new McpToolError('internal_error', `${result.code}: ${result.error}`, {
        retryable: result.code === 'confirmation-required',
        hint: result.code === 'confirmation-required' ? '先把停止风险转告用户并等待明确确认' : '按错误信息修正目标或稍后再试',
      });
    }
    return toToolResult(ok(result));
  },
};

export const atlasJointDebugStartTool: ToolSpec = {
  name: 'stratix_atlas_joint_debug_start',
  domain: 'atlas',
  verb: 'start',
  order: 22,
  description: '启动既有三段式跨项目联调（产出→消费→独立集成）。input 使用 AtlasJointDebugStartInput；歧义或缺字段时先向用户确认，不得编造项目与角色 id。',
  inputSchema: {
    type: 'object',
    properties: { input: { type: 'object', additionalProperties: true } },
    required: ['input'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => toToolResult(ok(
    await atlas(host).startJointDebug(requiredObject(args, 'input') as unknown as AtlasJointDebugStartInput),
  )),
};

export const atlasJointDebugStatusTool: ToolSpec = {
  name: 'stratix_atlas_joint_debug_status',
  domain: 'atlas',
  verb: 'status',
  order: 23,
  description: '只读联调状态；不带 orchestration_id 时返回地图摘要列表，带 id 时返回完整状态。该工具不推进编排。',
  inputSchema: {
    type: 'object',
    properties: { orchestration_id: { type: 'string' } },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const id = optionalString(args, 'orchestration_id');
    if (!id) return toToolResult(ok(atlas(host).listJointDebug()));
    return toToolResult(ok(atlas(host).getJointDebug(id)));
  },
};

export const atlasJointDebugAdvanceTool: ToolSpec = {
  name: 'stratix_atlas_joint_debug_advance',
  domain: 'atlas',
  verb: 'advance',
  order: 24,
  description: '读取当前段终态并最多推进一段联调；不编造完成状态，未找到 id 时回 null。',
  inputSchema: {
    type: 'object',
    properties: { orchestration_id: { type: 'string' } },
    required: ['orchestration_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => toToolResult(ok(
    await atlas(host).advanceJointDebug(requireString(args, 'orchestration_id')),
  )),
};

export const integrationRunTool: ToolSpec = {
  name: 'stratix_integration_run',
  domain: 'integration',
  verb: 'run',
  order: 25,
  description: '运行既有受控集成管线：固定 base、独立 worktree 串行 merge、至少一条测试、完整报告。input 使用 IntegrationPipelineInput；它不是业务项目文件直写口。',
  inputSchema: {
    type: 'object',
    properties: { input: { type: 'object', additionalProperties: true } },
    required: ['input'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => toToolResult(ok(
    await atlas(host).runIntegration(requiredObject(args, 'input') as unknown as IntegrationPipelineInput),
  )),
};

export const ATLAS_MCP_TOOLS: readonly ToolSpec[] = [
  atlasSnapshotTool,
  atlasAgentMoveTool,
  atlasJointDebugStartTool,
  atlasJointDebugStatusTool,
  atlasJointDebugAdvanceTool,
  integrationRunTool,
];
