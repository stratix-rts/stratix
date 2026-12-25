#!/usr/bin/env node
/**
 * 有序任务管线 CLI（task_1798220727984_47 · mission_1798216997307_33）——
 * 管线三件 MCP 工具的 transport 事实源：`stratix pipeline` 子命令落到这里（bin/stratix.js 薄壳）。
 *
 * 口径与 ~/.openclaw/workspace/scripts/stratix-mcp.py 同一条 transport 纪律：
 *   无会话 JSON-RPC POST、structuredContent 取数（业务数据在 data.*）、
 *   isError / ok:false 判失败、退出码 0 成功 / 1 工具报错或传输失败 / 2 用法错误。
 *
 * 用法：
 *   stratix pipeline list [--json]
 *   stratix pipeline get <pipeline_id> [--json]
 *   stratix pipeline create --missions id1,id2[,id3...] [--title <名字>] [--json]
 *   stratix pipeline advance <pipeline_id> [--json]
 *
 * 环境变量 STRATIX_MCP_URL 覆盖 MCP 端点（缺省 http://127.0.0.1:7724/mcp）。
 *
 * 例子：
 *   stratix pipeline create --missions mission_x_1,mission_x_2 --title "先骨架后填肉"
 *   stratix pipeline advance pipeline_x_1
 *
 * why 不在 bin 壳里写业务：bin 是薄壳（路由 + 校验），管线语义只有 MCP 工具面那一份
 *   （core 的 missionPipelineAdvance 单源）—— 这里只是把子命令翻成一次 tools/call。
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_MCP_URL = 'http://127.0.0.1:7724/mcp';

const USAGE = `用法：
  stratix pipeline list                                查全量管线清单（id / 标题 / 段状态）
  stratix pipeline get <pipeline_id>                   查单条管线详情
  stratix pipeline create --missions id1,id2[,...] [--title <名字>]
                                                       建管线（mission_ids 依序成段，逐条必须在册）
  stratix pipeline advance <pipeline_id>               推进一条管线（done 段收尾 + 下一段激活）

通用选项：
  --json        原样输出 structuredContent（缺省输出人话摘要）
  -h/--help     打印本帮助

环境变量：
  STRATIX_MCP_URL   MCP HTTP 端点（缺省 http://127.0.0.1:7724/mcp）

退出码：0 成功 / 1 工具报错或传输失败 / 2 用法错误。
`;

/** 无会话 JSON-RPC POST（stratix-mcp.py 同口径）。 */
async function rpc(url, method, params, timeoutMs = 90_000) {
  const body = JSON.stringify({ jsonrpc: '2.0', method, id: 1, params });
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`MCP 端点 HTTP ${response.status}（${url}）`);
  }
  return (await response.json());
}

/** 调一件 MCP 工具，取 structuredContent；失败信封如实抛（isError / ok:false 双口径）。 */
async function callTool(url, tool, args) {
  const payload = await rpc(url, 'tools/call', { name: tool, arguments: args });
  if (payload.error) {
    throw new Error(`${tool} JSON-RPC 错误：${JSON.stringify(payload.error)}`);
  }
  const result = payload.result ?? {};
  const structured = result.structuredContent;
  if (result.isError || (structured && structured.ok === false)) {
    const detail = structured ?? result.content ?? result;
    throw new Error(`${tool} 失败：${JSON.stringify(detail)}`);
  }
  return structured;
}

/** 段状态的人话（三值词表，无失败态 —— 卡住 = 处置权在人）。 */
function statusText(status) {
  if (status === 'done') return 'done（收尾）';
  if (status === 'active') return 'active（在办）';
  return 'pending（待序）';
}

/** 人话摘要（缺省输出；--json 走原样信封）。 */
function printSummary(data) {
  const lines = [];
  const pipelines = data.pipelines ?? (data.pipeline ? [data.pipeline] : []);
  if (pipelines.length === 0) {
    lines.push('（没有管线 —— stratix pipeline create 排一条）');
  }
  for (const pipeline of pipelines) {
    const title = pipeline.title ? `「${pipeline.title}」` : '';
    lines.push(`管线 ${pipeline.id}${title}`);
    const segments = pipeline.segments ?? [];
    for (const [index, segment] of segments.entries()) {
      lines.push(`  ${index + 1}. ${segment.mission_id}  ${statusText(segment.status)}`);
    }
    if (data.stalled === true) lines.push('（已收尾：stalled，无需再推进）');
    if (data.next) lines.push(`→ ${data.next}`);
  }
  for (const line of lines) console.log(line);
}

/** 参数解析 + 校验（用法错误 = 退出码 2，写 stderr）。 */
function parseArgs(argv) {
  const out = { action: null, positional: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (arg === '--json') {
      out.flags.json = true;
      continue;
    }
    if (arg === '--title') {
      const value = argv[i + 1];
      if (value === undefined) {
        process.stderr.write('stratix pipeline：--title 需要一个值\n');
        process.exit(2);
      }
      out.flags.title = value;
      i += 1;
      continue;
    }
    if (arg === '--missions') {
      const value = argv[i + 1];
      if (value === undefined) {
        process.stderr.write('stratix pipeline：--missions 需要一个逗号分隔的 id 列表\n');
        process.exit(2);
      }
      out.flags.missions = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      process.stderr.write(`stratix pipeline：未知选项「${arg}」\n`);
      process.exit(2);
    }
    if (out.action === null) out.action = arg;
    else out.positional.push(arg);
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2); // ['pipeline', ...]
  const { action, positional, flags } = parseArgs(argv);
  const url = process.env.STRATIX_MCP_URL || DEFAULT_MCP_URL;

  if (action === 'list') {
    const structured = await callTool(url, 'stratix_pipeline_query', {});
    if (flags.json) console.log(JSON.stringify(structured, null, 1));
    else printSummary(structured.data ?? {});
    return;
  }
  if (action === 'get') {
    if (positional.length !== 1) {
      process.stderr.write('stratix pipeline get：需要一个 pipeline_id\n');
      process.exit(2);
    }
    const structured = await callTool(url, 'stratix_pipeline_query', {
      pipeline_id: positional[0],
    });
    if (flags.json) console.log(JSON.stringify(structured, null, 1));
    else printSummary(structured.data ?? {});
    return;
  }
  if (action === 'create') {
    if (!flags.missions) {
      process.stderr.write('stratix pipeline create：缺 --missions id1,id2[,...]（顺序即执行顺序）\n');
      process.exit(2);
    }
    const missionIds = flags.missions
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    if (missionIds.length === 0) {
      process.stderr.write('stratix pipeline create：--missions 至少要一个编组任务 id\n');
      process.exit(2);
    }
    const structured = await callTool(url, 'stratix_pipeline_create', {
      mission_ids: missionIds,
      ...(flags.title !== undefined ? { title: flags.title } : {}),
    });
    if (flags.json) console.log(JSON.stringify(structured, null, 1));
    else printSummary(structured.data ?? {});
    return;
  }
  if (action === 'advance') {
    if (positional.length !== 1) {
      process.stderr.write('stratix pipeline advance：需要一个 pipeline_id\n');
      process.exit(2);
    }
    const structured = await callTool(url, 'stratix_pipeline_advance', {
      pipeline_id: positional[0],
    });
    if (flags.json) console.log(JSON.stringify(structured, null, 1));
    else printSummary(structured.data ?? {});
    return;
  }

  process.stderr.write(
    `stratix pipeline：未知动作「${action ?? '（空）'}」（可用：list | get | create | advance；-h 看帮助）\n`,
  );
  process.exit(2);
}

// 入口卫队（sac-doctor.mjs 同款）：只在本脚本被**直接执行**时跑 main ——
//   被测试 / 工具 import 时不该有副作用（main 会拨号 MCP 端点）。
const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`stratix pipeline：${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
