/**
 * 文件职责：**MCP 面**契约测试（拆仓 M2 准备② / task_1797648876305_27）。
 *
 * 钉的是**契约形状**（派单原话：入口存在、关键工具清单与版本协商矩阵守卫一致）：
 *   1. MCP 面入口文件在位（server / registry / worker 视图 / 副驾视图 / 两个传输层 / stdio bin）；
 *   2. 注册表形状：工具名唯一、集合与清单一致、构建**确定**（tools/list 顺序是提示词缓存的一部分）；
 *   3. 发现口唯一：`tools/list` 是工具发现口，返回面 == 注册表；
 *   4. 握手面：`initialize` 的协议版本 / serverInfo 固定；
 *   5. 视图面：worker（stdio 白名单）与副驾（Atlas 副驾白名单）的工具面各自封闭；
 *   6. 版本协商矩阵的 MCP 层：实现里的协议版本与规范文档声明的握手版本一致。
 *
 * 不做行为深测：单个工具的业务语义由 src/stratix-gateway/mcp/__tests__/ 下的既有用例负责。
 */

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  DEFAULT_MCP_TOOLS,
  JSON_RPC_ERRORS,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  createDefaultMcpServer,
  type McpServer,
} from '@/stratix-gateway/mcp/server';
import { buildToolRegistry } from '@/stratix-gateway/mcp/registry';
import { WORKER_MCP_TOOL_NAMES, createWorkerMcpServer } from '@/stratix-gateway/mcp/worker';
import {
  ATLAS_COPILOT_MCP_TOOL_NAMES,
  createAtlasCopilotMcpServer,
} from '@/stratix-gateway/mcp/copilot';
import { ATLAS_MCP_TOOLS } from '@/stratix-gateway/mcp/tools/atlas';
// 有序管线三件（task_1798220727984_47）：副驾白名单源含 PIPELINE_MCP_TOOLS，
//   known 集合也得拼第三源，否则 R1 白名单三件会被误判「未注册」。
import { PIPELINE_MCP_TOOLS } from '@/stratix-gateway/mcp/tools/pipeline';
import { MISSION_ARCHIVE_MCP_TOOLS } from '@/stratix-gateway/mcp/tools/mission-archive';
import type { McpHost } from '@/stratix-gateway/mcp/types';
// WorldState 属契约包（@stratix/contracts）—— src/core/types.ts 是老兼容面，不持这个类型。
import type { WorldState } from '@stratix/contracts';

const ROOT = path.resolve(__dirname, '..', '..');

/** 空世界态（契约测试不碰业务数据）。 */
const EMPTY_WORLD: WorldState = {
  units: [],
  missions: [],
  selection: { unitIds: [], previewUnitIds: [], revision: 0 },
  characters: [],
  notices: [],
  links: [],
  messages: [],
};

/** 最小 MCP 宿主（只有两个必选成员）。 */
const HOST: McpHost = {
  getWorldState: () => EMPTY_WORLD,
  dispatchCommand: () => {
    throw new Error('契约测试不该投递命令');
  },
};

interface ToolListResult {
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
}

interface InitializeResult {
  protocolVersion: string;
  capabilities: { tools: { listChanged: boolean } };
  serverInfo: { name: string; version: string };
}

async function rpc(server: McpServer, method: string): Promise<unknown> {
  const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method });
  if (!response) throw new Error(`${method} 没有回包`);
  return (response as { result: unknown }).result;
}

async function listToolNames(server: McpServer): Promise<string[]> {
  const result = (await rpc(server, 'tools/list')) as ToolListResult;
  return result.tools.map((tool) => tool.name);
}

describe('MCP 面契约', () => {
  it('入口文件在位', () => {
    const entries = [
      path.join('src', 'stratix-gateway', 'mcp', 'server.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'registry.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'worker.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'copilot.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'transport', 'http.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'transport', 'stdio.ts'),
      path.join('src', 'stratix-gateway', 'mcp', 'bin', 'stratix-mcp.ts'),
      path.join('bin', 'stratix-mcp.js'),
    ];
    const missing = entries.filter((rel) => !existsSync(path.join(ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('注册表形状：工具名唯一、与清单同集、构建确定', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(DEFAULT_MCP_TOOLS.length);
    expect([...names].sort()).toEqual(
      [...DEFAULT_MCP_TOOLS.map((tool) => tool.name)].sort(),
    );
    // 确定性：tools/list 顺序抖动会让客户端提示词缓存失效 ⇒ 必须逐字稳定。
    const again = buildToolRegistry(DEFAULT_MCP_TOOLS).listTools().map((tool) => tool.name);
    expect(again).toEqual(names);
  });

  it('发现口唯一：tools/list 的返回面 == 注册表', async () => {
    const names = await listToolNames(createDefaultMcpServer(HOST));
    const registered = buildToolRegistry(DEFAULT_MCP_TOOLS).listTools().map((tool) => tool.name);
    expect(names).toEqual(registered);
  });

  it('握手面：initialize 回固定协议版本与 serverInfo', async () => {
    const result = (await rpc(createDefaultMcpServer(HOST), 'initialize')) as InitializeResult;
    expect(result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(result.serverInfo.name).toBe(MCP_SERVER_NAME);
    expect(result.serverInfo.version).toBe(MCP_SERVER_VERSION);
    expect(result.capabilities.tools.listChanged).toBe(false);
  });

  it('JSON-RPC 错误码齐全（五个标准码）', () => {
    expect(Object.values(JSON_RPC_ERRORS).sort((a, b) => a - b)).toEqual([
      -32700, -32603, -32602, -32601, -32600,
    ]);
  });

  it('worker 视图：白名单在册且工具面恰为白名单', async () => {
    const registered = new Set(DEFAULT_MCP_TOOLS.map((tool) => tool.name));
    const notRegistered = WORKER_MCP_TOOL_NAMES.filter((name) => !registered.has(name));
    expect(notRegistered).toEqual([]);
    const names = await listToolNames(createWorkerMcpServer(HOST));
    expect([...names].sort()).toEqual([...WORKER_MCP_TOOL_NAMES].sort());
  });

  it('副驾视图：白名单在册且工具面恰为白名单', async () => {
    const known = new Set([
      ...DEFAULT_MCP_TOOLS.map((tool) => tool.name),
      ...ATLAS_MCP_TOOLS.map((tool) => tool.name),
      ...PIPELINE_MCP_TOOLS.map((tool) => tool.name),
      // 名册归档查询面一件（task_1798562255951_13 进副驾白名单，MCP-SPEC §2.92 / v1.112）：
      //   白名单在册判据的已知源清单要随副驾 specs 源同步扩 —— 漏了会把合法上架误报成「未注册」。
      ...MISSION_ARCHIVE_MCP_TOOLS.map((tool) => tool.name),
    ]);
    const notRegistered = ATLAS_COPILOT_MCP_TOOL_NAMES.filter((name) => !known.has(name));
    expect(notRegistered).toEqual([]);
    const names = await listToolNames(createAtlasCopilotMcpServer(HOST));
    expect([...names].sort()).toEqual([...ATLAS_COPILOT_MCP_TOOL_NAMES].sort());
  });

  it('版本协商矩阵（MCP 层）：实现与规范文档声明的握手版本一致', () => {
    const doc = readFileSync(path.join(ROOT, 'docs', 'AGENT-COMPAT.md'), 'utf8');
    const match = doc.match(/当前握手固定 `([^`]+)`/);
    expect(match).not.toBeNull();
    expect(match ? match[1] : '').toBe(MCP_PROTOCOL_VERSION);
  });
});
