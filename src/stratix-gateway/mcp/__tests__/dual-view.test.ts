/**
 * 文件职责：**双视图广播**的断言（mcp-interface-layering-r1 · 完成标准①②）。
 *
 * 三个面按**调用方身份**分：
 *   - worker 面（stdio 入口 src/stratix-gateway/mcp/bin/stratix-mcp.ts）= 十件 worker 协议工具；
 *   - 副驾面（HTTP /mcp/copilot）= ATLAS_COPILOT_MCP_TOOL_NAMES（编排者那一套）；
 *   - 主面（HTTP /mcp）= 全量 DEFAULT_MCP_TOOLS。
 *
 * 本文件断言两件事：
 *   ① 三个面的工具集各是各的（worker 面看不见 mission / 用量 / 驱动者 / 策略 / 编排写面）；
 *   ② 三个面广播出去的 **schema 全是驼峰拼写**（方言层唯一口径）—— 下划线拼写一个都不许剩。
 */

import { createCoreMcpHost } from '../context';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { createDefaultMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { ATLAS_MCP_TOOLS } from '../tools/atlas';
import { MISSION_ARCHIVE_MCP_TOOLS } from '../tools/mission-archive';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import type { JsonRpcSuccessResponse } from '../types';
import { createWorkerMcpServer, WORKER_MCP_TOOL_NAMES } from '../worker';
import { createStore } from '../../../core/store';

function makeHost(): ReturnType<typeof createCoreMcpHost> {
  return createCoreMcpHost({ store: createStore({ characters: [], units: [], tasks: [], missions: [] }) });
}

/** 走一遍真实协议面（tools/list），拿到广播出去的那一份 schema。 */
async function listToolSchemas(server: McpServer): Promise<Array<{ name: string; inputSchema: unknown }>> {
  const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  if (response === null || 'error' in response) {
    throw new Error(`tools/list 应回工具清单，却回了协议级失败：${JSON.stringify(response)}`);
  }
  const result = (response as JsonRpcSuccessResponse).result as {
    tools: Array<{ name: string; inputSchema: unknown }>;
  };
  return result.tools;
}

/** 一个 schema 里出现过的所有属性键（含数组元素的属性键）。 */
function schemaPropertyKeys(node: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof node !== 'object' || node === null) return into;
  const record = node as Record<string, unknown>;
  const properties = record.properties;
  if (typeof properties === 'object' && properties !== null) {
    for (const [key, child] of Object.entries(properties as Record<string, unknown>)) {
      into.add(key);
      schemaPropertyKeys(child, into);
    }
  }
  schemaPropertyKeys(record.items, into);
  return into;
}

const SNAKE_KEY = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

describe('双视图广播：tools/list 按调用方身份分面', () => {
  it('worker 面（stdio）= 十件 worker 协议工具；看不见 mission / 用量 / 驱动者 / 策略 / 编排写面', async () => {
    const tools = await listToolSchemas(createWorkerMcpServer(makeHost()));
    const names = tools.map((tool) => tool.name);
    expect([...names].sort()).toEqual([...WORKER_MCP_TOOL_NAMES].sort());
    for (const name of names) {
      expect(name.startsWith('stratix_mission_')).toBe(false);
      expect(name).not.toBe('stratix_world_snapshot');
      expect(name).not.toBe('stratix_usage_list');
      expect(name.startsWith('stratix_driver_')).toBe(false);
      expect(name.startsWith('stratix_dispatch_policy_')).toBe(false);
      expect(name).not.toBe('stratix_delivery_merge');
      expect(name).not.toBe('stratix_release_deploy');
      expect(name).not.toBe('stratix_escalate_report');
      expect(name.startsWith('stratix_session_')).toBe(false);
      expect(name.startsWith('stratix_character_')).toBe(false);
      expect(name.startsWith('stratix_project_')).toBe(false);
    }
  });

  it('副驾面（/mcp/copilot）= ATLAS_COPILOT_MCP_TOOL_NAMES，一件不多一件不少', async () => {
    const tools = await listToolSchemas(createAtlasCopilotMcpServer(makeHost()));
    const names = tools.map((tool) => tool.name);
    expect([...names].sort()).toEqual([...ATLAS_COPILOT_MCP_TOOL_NAMES].sort());
  });

  it('主面（/mcp）= 全量工具（DEFAULT_MCP_TOOLS）', async () => {
    const tools = await listToolSchemas(createDefaultMcpServer(makeHost()));
    expect(tools).toHaveLength(DEFAULT_MCP_TOOLS.length);
    expect([...tools.map((tool) => tool.name)].sort()).toEqual(
      [...DEFAULT_MCP_TOOLS.map((tool) => tool.name)].sort(),
    );
  });

  it('视图之间各有各的职责：worker 面 ⊂ 主面；副驾面那几件 worker 协议工具不开放（编排者不替 worker 报结局）', async () => {
    const main = new Set(DEFAULT_MCP_TOOLS.map((tool) => tool.name));
    const copilot = new Set(ATLAS_COPILOT_MCP_TOOL_NAMES);
    // worker 面全在主面里（主面是全集）。
    for (const name of WORKER_MCP_TOOL_NAMES) expect(main.has(name)).toBe(true);
    // 副驾面 = 主面 ∪ atlas 面里挑出来的那一套 ∪ 管线三件 ∪ 名册归档查询面一件
    //   （@since task_1798220727984_47 / @since task_1798562255951_13：后两者不在 DEFAULT 清单里
    //   —— server.ts 不在那单合同内，注册在 gateway 组合根）。
    for (const name of copilot) {
      expect(
        main.has(name)
          || ATLAS_MCP_TOOLS.some((tool) => tool.name === name)
          || PIPELINE_MCP_TOOLS.some((tool) => tool.name === name)
          || MISSION_ARCHIVE_MCP_TOOLS.some((tool) => tool.name === name)
      ).toBe(true);
    }
    // 结局三件 + 续租 + 认领 + 合同读取是 worker 的活 —— 副驾面不开放。
    for (const name of [
      'stratix_task_claim',
      'stratix_task_heartbeat',
      'stratix_task_complete',
      'stratix_task_fail',
      'stratix_task_question',
      'stratix_context_get',
    ]) {
      expect(copilot.has(name)).toBe(false);
    }
    // 两个面共同有的那几件只读面（状态 / 结果 / 事件 / 入队）—— 都在主面里。
    for (const name of ['stratix_task_status', 'stratix_task_result', 'stratix_task_events', 'stratix_task_enqueue']) {
      expect(copilot.has(name)).toBe(true);
      expect(main.has(name)).toBe(true);
    }
  });

  it('三个面广播出去的 schema 全是驼峰拼写：下划线拼写一个都不许剩（含数组元素）', async () => {
    const servers: Array<[string, McpServer]> = [
      ['worker', createWorkerMcpServer(makeHost())],
      ['copilot', createAtlasCopilotMcpServer(makeHost())],
      ['main', createDefaultMcpServer(makeHost())],
    ];
    for (const [view, server] of servers) {
      const tools = await listToolSchemas(server);
      const offenders: Array<string> = [];
      for (const tool of tools) {
        for (const key of schemaPropertyKeys(tool.inputSchema)) {
          if (SNAKE_KEY.test(key)) offenders.push(`${tool.name}.${key}`);
        }
      }
      expect({ view, offenders }).toEqual({ view, offenders: [] });
    }
  });
});
