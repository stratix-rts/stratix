/** 外部 agent 的项目驱动权查询与显式接管；只读工具不附在只读白名单之外的状态。 */

import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

function drivers(host: McpHost) {
  if (!host.drivers) {
    throw new McpToolError('internal_error', '驱动者服务未接入当前 MCP 进程', {
      hint: '使用与 gateway service 同进程的 /mcp 端点',
    });
  }
  return host.drivers;
}

export const driverStatusTool: ToolSpec = {
  name: 'stratix_driver_status',
  domain: 'driver',
  verb: 'status',
  order: 1.1,
  description: '查询项目当前活跃驱动者。不同项目可有不同 driver；缺省 ui-copilot。派单前用它确认自己是否为该项目的活跃编排者。',
  inputSchema: {
    type: 'object',
    properties: { instance: { type: 'string', description: '可选项目实例 id；缺省列出所有显式驱动者记录。' } },
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: true,
  handler: (args, host) => {
    const instanceId = optionalString(args, 'instance');
    const service = drivers(host);
    const states = instanceId ? [service.get(instanceId)] : service.list();
    return toToolResult({
      ok: true,
      data: states.map((state) => ({
        instance_id: state.instanceId,
        driver: state.driver,
        updated_at: state.updatedAt,
        external: state.driver !== 'ui-copilot',
      })),
    });
  },
};

export const driverClaimTool: ToolSpec = {
  name: 'stratix_driver_claim',
  domain: 'driver',
  verb: 'claim',
  order: 1.2,
  description: [
    '显式接管一个项目的唯一活跃驱动权。driver 填调用方稳定标识（例如 xunji 或 openclaw:main）；传 ui-copilot 可把驱动权交还内置副驾。',
    '接管后原 driver 在该项目不能继续派单，但任务、结果信封与审计仍从同一后端读取，上下文不丢失。不同项目互不影响。',
    '这是显式切换操作：stratix_task_assign 不会隐式接管；非活跃调用方会得到 driver_not_active。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      instance: { type: 'string', description: '项目实例 id。' },
      driver: { type: 'string', minLength: 1, maxLength: 100, description: '接管者标识；ui-copilot 表示内置副驾。' },
    },
    required: ['instance', 'driver'],
    additionalProperties: false,
  },
  errors: ['invalid_arguments', 'internal_error'],
  readOnly: false,
  handler: (args, host) => {
    const instanceId = requireString(args, 'instance');
    const driver = requireString(args, 'driver');
    try {
      const claim = drivers(host).claim(instanceId, driver);
      return toToolResult({
        ok: true,
        data: {
          instance_id: claim.state.instanceId,
          driver: claim.state.driver,
          previous_driver: claim.previousDriver,
          updated_at: claim.state.updatedAt,
          changed: claim.changed,
        },
      });
    } catch (error) {
      throw new McpToolError('invalid_arguments', error instanceof Error ? error.message : String(error));
    }
  },
};
