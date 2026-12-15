#!/usr/bin/env node
/**
 * 文件职责：Stratix MCP server 的 **stdio 独立入口**（本机 MCP client 拉起的子进程）。
 * 输入：stdin 上的 JSON-RPC 帧（每行一帧）；命令行参数（--transport stdio）。
 * 输出：stdout 上的 JSON-RPC 响应帧；启动与错误信息一律走 stderr。
 * 禁止事项：
 *   1. 往 stdout 写任何非协议内容 —— stdout 是协议面，混进一行日志就会把 client 的帧解析搞崩；
 *   2. 在这里装配工具 —— 工具面只有一处（server.ts 的 DEFAULT_MCP_TOOLS + registry），
 *      本文件只负责"选传输 + 起服务"；
 *   3. 另起一份世界态 —— 本进程复用 core 的 worldStore 单例（context.ts），不自建真相源。
 *
 * 工具面（mcp-interface-layering-r1）：stdio 入口是 **worker 入口** —— 拉起它的是 worker，
 *   挂的是 worker 视图（worker.ts 的白名单），不是全套。主面在 /mcp，副驾面在 /mcp/copilot。
 */

import { createCoreMcpHost } from '../context';
import { startStdioMcpServer } from '../transport/stdio';
import { createWorkerMcpServer } from '../worker';

/** 读 `--transport <值>` 形式的参数（缺省 stdio）。 */
function readTransportArg(argv: readonly string[]): string {
  const index = argv.indexOf('--transport');
  if (index === -1) return 'stdio';
  const value = argv[index + 1];
  return typeof value === 'string' && value.length > 0 ? value : 'stdio';
}

function main(): void {
  const transport = readTransportArg(process.argv.slice(2));
  if (transport !== 'stdio') {
    process.stderr.write(
      `[mcp] 不支持的传输「${transport}」：本入口只提供 stdio（HTTP 端点挂在 gateway 的 /mcp 上）\n`
    );
    process.exit(2);
  }

  const server = createWorkerMcpServer(createCoreMcpHost());
  const handle = startStdioMcpServer(server);
  process.stderr.write('[mcp] Stratix MCP server 已启动（stdio · worker 视图）\n');

  const shutdown = (): void => {
    handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
