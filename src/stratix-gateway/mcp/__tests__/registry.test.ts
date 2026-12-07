/**
 * 文件职责：MCP 工具注册表的单测 —— 确定性顺序、重名拒绝、按名查找。
 * 输入：无（纯内存注册表）。
 * 输出：jest 断言。
 * 禁止事项：不引入真实 core 依赖 —— 本用例只关心注册表这一层。
 */

import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { buildToolRegistry, createToolRegistry } from '../registry';
import { DEFAULT_MCP_TOOLS } from '../server';
import type { McpHost, ToolSpec } from '../types';

function stubTool(name: string): ToolSpec {
  return {
    name,
    description: `工具 ${name}`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => ({ content: [{ type: 'text', text: name }] }),
    errors: [],
    readOnly: true,
  };
}

describe('MCP 工具注册表', () => {
  it('tools/list 按 name 码位序返回，与注册顺序无关', () => {
    const registry = buildToolRegistry([
      stubTool('stratix_world_snapshot'),
      stubTool('stratix_task_assign'),
      stubTool('stratix_task_status'),
    ]);

    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_task_assign',
      'stratix_task_status',
      'stratix_world_snapshot',
    ]);
  });

  it('多次读取返回同一顺序（客户端提示词缓存不能因顺序抖动失效）', () => {
    const registry = buildToolRegistry([
      stubTool('stratix_task_status'),
      stubTool('stratix_world_snapshot'),
      stubTool('stratix_task_assign'),
    ]);

    const first = registry.listTools().map((tool) => tool.name);
    const second = registry.listTools().map((tool) => tool.name);
    expect(first).toEqual(second);
  });

  it('工具面返回顺序与注册顺序一致（顺序写在工具自己的 order 字段里）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const registered = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    expect(registry.listTools().map((tool) => tool.name)).toEqual(registered);
  });

  it('工具面按清单位次返回（二十七件，顺序固定）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_world_snapshot', // §2.1
      'stratix_driver_status',
      'stratix_driver_claim',
      'stratix_task_assign', //    §2.2
      'stratix_task_status', //    §2.3
      'stratix_task_result',
      'stratix_task_list',
      'stratix_task_wait',
      'stratix_task_cancel', //    §2.4
      'stratix_mission_create', // §2.5
      'stratix_mission_decompose', // §2.21（task_201_03：位次插在 create 与 status 之间）
      'stratix_mission_status', // §2.6
      'stratix_mission_checkpoint', // §2.9（位次插在 mission 域内）
      'stratix_mission_confirm', //  §2.14（mission 域写面：放行待确认的编组任务）
      'stratix_mission_cancel', //   §2.15（mission 域写面：撤掉没开工的编组任务）
      'stratix_mission_complete',
      'stratix_chat_send', //      §2.7
      'stratix_mission_ready',
      'stratix_copilot_status',
      'stratix_registry', //      §2.8
      'stratix_session_list', //   §2.10（session 域新开）
      'stratix_session_get', //    §2.11
      'stratix_session_interrupt', // §2.12（session 域写面）
      'stratix_session_resume', //    §2.13（session 域写面：恢复续聊）
      'stratix_session_fork', //     §2.14（session 域写面：事件点分叉）
      'stratix_character_create', // §2.16（character 域新开：名册供给）
      'stratix_character_delete', // §2.17（character 域写面：名册清理）
      'stratix_character_edit', //   §2.18（character 域写面：名册维护 —— 改档）
      'stratix_context_get', //       §2.23（context 域新开：项目级上下文 —— 读全文）
      'stratix_context_append', //    §2.24（context 域写面：追加一行结论）
      'stratix_context_compact', //   §2.25（context 域写面：压缩替换，旧文归档）
    ]);
  });

  it('拆解工具插在 create 与 status 之间（mission 域聚拢，既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_mission_decompose')).toBe(
      names.indexOf('stratix_mission_create') + 1
    );
    expect(names.indexOf('stratix_mission_status')).toBe(
      names.indexOf('stratix_mission_decompose') + 1
    );
  });

  it('Atlas 副驾白名单包含拆解工具（专用端点装配不抛错 = 白名单没有悬空项）', () => {
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain('stratix_mission_decompose');
    // copilot.ts 装配时校验白名单 ⊆ 默认工具面 ∪ Atlas 工具面，悬空项直接抛错 ——
    // 新工具必须先注册再进白名单，这里借同一条守卫自证。
    const host: McpHost = {
      getWorldState: () => ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters: [],
        notices: [],
        links: [],
        messages: [],
        tasks: [],
      }),
      dispatchCommand: () => undefined,
    };
    expect(() => createAtlasCopilotMcpServer(host)).not.toThrow();
  });

  it('session 域的五件工具排在既有九件之后（既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_session_list')).toBe(names.indexOf('stratix_registry') + 1);
    expect(names.indexOf('stratix_session_get')).toBe(names.indexOf('stratix_session_list') + 1);
    expect(names.indexOf('stratix_session_interrupt')).toBe(
      names.indexOf('stratix_session_get') + 1
    );
    expect(names.indexOf('stratix_session_resume')).toBe(
      names.indexOf('stratix_session_interrupt') + 1
    );
    expect(names.indexOf('stratix_session_fork')).toBe(names.indexOf('stratix_session_resume') + 1);
  });

  it('新工具插在 mission_status 之后、registry 之前（mission 域聚拢，既有工具相对次序不变）', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_mission_checkpoint')).toBe(
      names.indexOf('stratix_mission_status') + 1
    );
    expect(names.indexOf('stratix_mission_checkpoint')).toBeLessThan(
      names.indexOf('stratix_registry')
    );
  });

  it('治理新工具位于 chat_send 与 registry 之间，不破坏旧工具相邻关系', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(names.indexOf('stratix_mission_ready')).toBeGreaterThan(
      names.indexOf('stratix_mission_cancel')
    );
    expect(names.indexOf('stratix_mission_ready')).toBe(names.indexOf('stratix_chat_send') + 1);
    expect(names.indexOf('stratix_copilot_status')).toBe(names.indexOf('stratix_mission_ready') + 1);
    expect(names.indexOf('stratix_registry')).toBe(names.indexOf('stratix_copilot_status') + 1);
  });

  it('没有显式排序位的工具排在有排序位的之后，仍按 name 码位序（兜底口径）', () => {
    const registry = buildToolRegistry([
      { ...stubTool('stratix_zzz_late') },
      { ...stubTool('stratix_aaa_late') },
      { ...stubTool('stratix_task_status'), order: 3 },
    ]);

    expect(registry.listTools().map((tool) => tool.name)).toEqual([
      'stratix_task_status',
      'stratix_aaa_late',
      'stratix_zzz_late',
    ]);
  });

  it('同名重复注册直接报错（工具名歧义必须当场暴露）', () => {
    const registry = createToolRegistry();
    registry.registerTool(stubTool('stratix_task_assign'));
    expect(() => registry.registerTool(stubTool('stratix_task_assign'))).toThrow(/重名/);
  });

  it('getTool 按名查找，未注册返回 undefined', () => {
    const registry = buildToolRegistry([stubTool('stratix_task_status')]);
    expect(registry.getTool('stratix_task_status')?.name).toBe('stratix_task_status');
    expect(registry.getTool('stratix_task_assign')).toBeUndefined();
  });
});
