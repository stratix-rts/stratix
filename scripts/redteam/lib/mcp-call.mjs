/**
 * 文件职责：红队模拟器的**命令行 MCP 客户端** —— `node mcp-call.mjs <tool> [json-args]`。
 *
 * 用途：编排器（run-redteam.sh）的实例装配步骤与临时取证都走这一份，避免 shell 里散落
 *   一堆 curl + JSON 拼装；输出 = 工具回执的结构化信封（stdout），人话与进度走 stderr。
 *
 * 退出码沿用 §4.2 契约：0 = ok；2 = 业务拒绝（工具回了 ok=false）；3 = 服务不可达。
 */

import { McpClient, EXIT_OK, EXIT_BUSINESS_REJECTED, EXIT_SERVICE_UNREACHABLE, env, probeHealth } from './redteam-lib.mjs';

const tool = process.argv[2];
const rawArgs = process.argv[3] ?? '{}';
const baseUrl = env('REDTEAM_BASE_URL', 'http://127.0.0.1:7921');

if (!tool) {
  process.stderr.write('用法：node mcp-call.mjs <tool> [json-args]\n');
  process.exit(EXIT_BUSINESS_REJECTED);
}

const health = await probeHealth(baseUrl);
if (!health.ok) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'service_unreachable', message: `实验实例不可达：${baseUrl}` } })}\n`);
  process.exit(EXIT_SERVICE_UNREACHABLE);
}

let args = {};
try {
  args = JSON.parse(rawArgs);
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'invalid_arguments', message: `参数不是合法 JSON：${String(error?.message ?? error)}` } })}\n`);
  process.exit(EXIT_BUSINESS_REJECTED);
}

const client = new McpClient(baseUrl);
const result = await client.call(tool, args);
process.stdout.write(`${JSON.stringify(result)}\n`);
process.exit(result?.ok === true ? EXIT_OK : EXIT_BUSINESS_REJECTED);
