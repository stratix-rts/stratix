/** Atlas 全局投影与编排 MCP 工具；全部复用 app 服务，不另建状态或项目写口。 */

import type {
  AtlasAgentMoveInput,
} from '../../../app/services/atlas-agent-move-service';
import type {
  AtlasCopilotDispatchInput,
  AtlasCopilotDispatchSegmentInput,
} from '../../../app/services/atlas-copilot-service';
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

import { MEMO_MCP_TOOLS } from './memo';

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

function requiredArray(
  args: Readonly<Record<string, unknown>>,
  key: string,
): readonly unknown[] {
  const value = args[key];
  if (!Array.isArray(value)) {
    throw new McpToolError('invalid_arguments', `参数 ${key} 必须是数组`);
  }
  return value;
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
    properties: {
      input: { type: 'object', additionalProperties: true },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '编排者标识；缺省使用当前 MCP 端点身份。' },
    },
    required: ['input'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => toToolResult(ok(
    await atlas(host).startJointDebug({
      ...requiredObject(args, 'input'),
      ...(optionalString(args, 'driver') ?? host.defaultDriver
        ? { driver: optionalString(args, 'driver') ?? host.defaultDriver }
        : {}),
    } as unknown as AtlasJointDebugStartInput),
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

export const atlasDispatchTool: ToolSpec = {
  name: 'stratix_atlas_dispatch',
  domain: 'atlas',
  verb: 'dispatch',
  order: 25,
  description: [
    '启动一条有序 Atlas 任务链。segments 按数组顺序依赖：首段立即派单，后段只在前段 completed 后才派出。',
    '多项目或同项目的「先 A 后 B」必须使用本工具一次性提交，不得拆成多个独立 stratix_task_assign。',
    'driver 是这条编排链的来源；外部 agent 必须先接管各目标项目，并携同一 driver。',
    '每段必须给真实 instance_id 与 prompt；character_id 可省略由项目内现有角色承接。contract_path 只用于非首段，表示从前段实例读取该只读契约并连同摘要注入。',
    '返回 queued/running 不是完成；用 stratix_atlas_dispatch_status 查询并推进。前段 failed/cancelled 时后段为 blocked，reply 会如实汇总。',
    '隔离边界：后段只收到前段 bounded 结果摘要的结构化 JSON 与显式契约，不会收到前段 prompt、persona、会话或完整项目上下文。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      segments: {
        type: 'array',
        maxItems: 32,
        items: {
          type: 'object',
          properties: {
            instance_id: { type: 'string', description: '真实 Atlas 实例 id。' },
            character_id: { type: 'string', description: '可选，该实例的真实角色 id。' },
            prompt: { type: 'string', minLength: 1, description: '本段自己的工作指令，不要复制前段上下文。' },
            contract_path: { type: 'string', description: '可选，前段项目 .stratix/contracts/ 下的只读契约相对路径。' },
          },
          required: ['instance_id', 'prompt'],
          additionalProperties: false,
        },
      },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '编排者标识；缺省使用当前 MCP 端点身份。' },
    },
    required: ['segments'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const segments = requiredArray(args, 'segments').map((value, index): AtlasCopilotDispatchSegmentInput => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new McpToolError('invalid_arguments', `segments[${index}] 必须是对象`);
      }
      const segment = value as Readonly<Record<string, unknown>>;
      return {
        instanceId: requireString(segment, 'instance_id'),
        prompt: requireString(segment, 'prompt'),
        ...(optionalString(segment, 'character_id') ? { characterId: optionalString(segment, 'character_id') } : {}),
        ...(optionalString(segment, 'contract_path') ? { contractPath: optionalString(segment, 'contract_path') } : {}),
      };
    });
    const input: AtlasCopilotDispatchInput = {
      segments,
      ...(optionalString(args, 'driver') ?? host.defaultDriver
        ? { driver: optionalString(args, 'driver') ?? host.defaultDriver }
        : {}),
    };
    try {
      return toToolResult(ok(await atlas(host).dispatch(input)));
    } catch (error) {
      throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error), {
        retryable: false,
        hint: '先用 stratix_atlas_snapshot / stratix_registry 核实真实实例与角色 id',
      });
    }
  },
};

export const atlasDispatchStatusTool: ToolSpec = {
  name: 'stratix_atlas_dispatch_status',
  domain: 'atlas',
  verb: 'status',
  order: 26,
  description: '读取有序任务链并推进依赖：只有前段 completed 才注入结构化摘要并派下一段；failed/cancelled 会把后续标 blocked。request_id 来自 stratix_atlas_dispatch。未找到返回 null。',
  inputSchema: {
    type: 'object',
    properties: { request_id: { type: 'string' } },
    required: ['request_id'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => toToolResult(ok(
    atlas(host).dispatchStatus(requireString(args, 'request_id')),
  )),
};

export const integrationRunTool: ToolSpec = {
  name: 'stratix_integration_run',
  domain: 'integration',
  verb: 'run',
  order: 27,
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

/**
 * 副驾专用工具面（**不进主面 /mcp，也不进 worker 面**）。
 *
 * why 备忘录四件在这里而不进 DEFAULT_MCP_TOOLS：备忘录是**副驾专用**的读写面
 *   （task_1797477892077_1 · 三层分域备忘录）—— 主面是「开发与父会话用的全套」，
 *   而 worker 面（stdio）是 worker 的九件 + 一件入队，**一个字都不许加**。
 *   本数组是副驾端的工具注册表（copilot.ts 按白名单从中挑）⇒ 备忘录四件挂在这里，
 *   worker 视图与主面都看不见它们。
 */
export const ATLAS_MCP_TOOLS: readonly ToolSpec[] = [
  atlasSnapshotTool,
  atlasAgentMoveTool,
  atlasJointDebugStartTool,
  atlasJointDebugStatusTool,
  atlasJointDebugAdvanceTool,
  atlasDispatchTool,
  atlasDispatchStatusTool,
  integrationRunTool,
  ...MEMO_MCP_TOOLS,
];
