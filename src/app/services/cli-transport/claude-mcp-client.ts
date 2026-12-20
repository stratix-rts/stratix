/**
 * 文件职责：**Claude Code 车道的 worker 面 MCP client 覆盖层**（@since task_1797781999698_38 ·
 *   mission_1797776848820_17 ③「CC/minimax 认领接线」的 CC 侧）—— 纯函数，**零 IO**。
 *
 * ============ 为什么有它（缺口事实）============
 * 服务端 worker 面已经有 `stratix_task_claim`（认领入口，裁面权威只在
 * `src/stratix-gateway/mcp/worker.ts` 的 `WORKER_MCP_TOOL_NAMES` 一份）——
 *   但 **CC 车道（Claude Code）根本没有 MCP 接线**：CC 的 worker 起不来就够不着任何 worker 工具，
 *   拉取式（认领）在 CC 车道上结构性没有入口（dsh 车道已有 `--patch` 那层，见 dsh-mcp-client.ts）。
 *
 * ============ 与 dsh 那层的关系（同一款机制，两处渲染）============
 *   · 配置的**形状与校验**共用 dsh 那份（`parseDshMcpClient`：serverName / command / args /
 *     env / cwd，未知键报错、错误文案不回显传入值）—— **一份校验、两处渲染**，不另抄一份规则；
 *   · 落点各按各的 CLI 认得的东西：dsh 走 `--patch`（YAML 覆盖层），
 *     CC 走 `--mcp-config`（JSON 文件）。
 *
 * ============ 缺省命令（配置层补，本模块不猜）============
 *   `command` / `args` 缺省时由 **配置层**（`src/stratix-gateway/service/task-execution.ts`）
 *   补成「本仓 node 跑仓内 stdio 入口」（`bin/stratix-mcp.js --transport stdio`）——
 *   本模块只渲染给定的形状，不落任何具体路径。
 *
 * 禁止事项：
 *   1. 在这里做文件 IO —— 落盘在 claude-mcp-client-node.ts（唯一做 IO 的地方）；
 *   2. 在错误文案里回显传入的值 —— 防凭据进日志（沿用 dsh 那层的纪律）；
 *   3. 在这里复制 worker 工具白名单 —— 裁面权威只有 worker.ts 那一份。
 */

import {
  parseDshMcpClient,
  type DshMcpClientConfig,
  type DshMcpClientParseResult,
} from './dsh-mcp-client';

/** Claude Code 车道的 MCP client 配置环境变量名（值 = JSON 串）。 */
export const CLAUDE_MCP_CLIENT_ENV_VAR = 'STRATIX_CLAUDE_MCP_CLIENT';

/** 覆盖层文件名（落在覆盖层目录里；`--mcp-config` 指向它）。 */
export const CLAUDE_MCP_CONFIG_FILE = 'stratix-mcp-client.json';

/** 配置形状（与 dsh 那层同型）。 */
export type ClaudeMcpClientConfig = DshMcpClientConfig;

/** 解析结果形状（与 dsh 那层同型：空白 ⇒ ok 且不配 ⇒ 零行为变更）。 */
export type ClaudeMcpClientParseResult = DshMcpClientParseResult;

/**
 * 解析 `STRATIX_CLAUDE_MCP_CLIENT` 的 JSON 串（纯函数）。
 * 口径与 dsh 那层**逐字同款**（共用同一个校验器）：空白 ⇒ 不配；未知键 ⇒ 报错并点名那个键；
 * 错误文案只说规则、绝不回显传入的值。
 */
export function parseClaudeMcpClient(json: string | undefined): ClaudeMcpClientParseResult {
  return parseDshMcpClient(json);
}

/**
 * 把 MCP client 配置渲染成 Claude Code 认得的 `--mcp-config` JSON 文本（**确定性**：同一输入逐字节相同）。
 *
 * 形状：`{"mcpServers":{"<serverName>":{"command":…,"args":[…],"env":{…},"cwd":…}}}` ——
 *   只写配了的键（args / env / cwd 缺省就不出现）；serverName 已被解析层限死字符集
 *   （字母、数字、下划线、连字符，1–32 位），可安全作 JSON 键。
 * 工具可见面仍由**服务端**裁决（`WORKER_MCP_TOOL_NAMES`）—— 本文件不设白名单。
 */
export function renderClaudeMcpConfig(config: ClaudeMcpClientConfig): string {
  const server: Record<string, unknown> = { command: config.command };
  if (config.args !== undefined && config.args.length > 0) server.args = [...config.args];
  if (config.env !== undefined && Object.keys(config.env).length > 0) server.env = { ...config.env };
  if (config.cwd !== undefined) server.cwd = config.cwd;
  return `${JSON.stringify({ mcpServers: { [config.serverName]: server } }, null, 2)}\n`;
}
