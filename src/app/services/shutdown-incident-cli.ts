#!/usr/bin/env tsx
/**
 * 停机事故件**只读**查询 CLI（@since task_1798511292814_76）。
 *
 * 用法：
 *   npx tsx src/app/services/shutdown-incident-cli.ts [--data-dir <目录>] [--json]
 *
 * 口径：
 *   - 只读：只列 `<dataDir>/shutdown-incidents/` 里的事故件，一个字节都不写；
 *   - 读的是**落盘的事故件**（服务重启前留下的现场）⇒ 服务没起来也能查（排障要的就是这个）；
 *   - 事故件词表：**停机事故件 / shutdown incident**（进程级非正常退出的现场留痕）——
 *     与编组域的「墓碑 / tombstone」（已开工编组任务的 cancelled 终态留痕）是两件事，词表不共用。
 *
 * 退出码：0 正常（含「没有事故件」）；1 IO 失败；2 用法错误。
 *
 * why 在 app/services 里而不是 scripts/：本单的可写范围是 app/services（scripts/ 不在其中），
 *   而这个 CLI 与落盘实现同源（同一个读口），放在一处更好维护。
 */

import path from 'path';

import { resolveRuntimePaths } from './runtime-paths';
import { listShutdownIncidents } from './shutdown-incident-node';

const USAGE = `用法：
  npx tsx src/app/services/shutdown-incident-cli.ts [--data-dir <目录>] [--json]

选项：
  --data-dir     数据目录（缺省 = resolveRuntimePaths 的 dataDir，即服务同一份）
  --json         输出机器可读 JSON（缺省 = 人话摘要）
  -h, --help     显示帮助
`;

class UsageError extends Error {}

interface ParsedArgs {
  readonly dataDir?: string;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  let dataDir: string | undefined;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (arg === '--data-dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new UsageError('--data-dir 缺少值');
      dataDir = path.resolve(value);
      index += 1;
      continue;
    }
    throw new UsageError(`未知参数 ${arg}`);
  }
  return { ...(dataDir !== undefined ? { dataDir } : {}), json };
}

function formatOne(incident: ReturnType<typeof listShutdownIncidents>[number]): string {
  const tasks = incident.inFlightTasks
    .map((task) => `${task.taskId}(${task.status})`)
    .join('、');
  return (
    `[${new Date(incident.detectedAt).toISOString()}] ${incident.incidentId}\n` +
    `    原因：${incident.reason}\n` +
    `    上次心跳：${incident.lastHeartbeatAt === null ? '未知' : new Date(incident.lastHeartbeatAt).toISOString()}` +
    `（距今 ${incident.heartbeatAgeMs ?? 0}ms；窗口 ${incident.heartbeatWindowMs ?? 0}ms；stale=${incident.stale}）\n` +
    `    信号：${incident.signalText}\n` +
    `    上次在办任务（${incident.inFlightTasks.length} 条）：${tasks === '' ? '（无）' : tasks}`
  );
}

function main(): void {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
  }
  const dataDir = parsed.dataDir ?? resolveRuntimePaths().dataDir;
  const incidents = listShutdownIncidents(dataDir);
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ dataDir, incidents }, null, 2)}\n`);
    return;
  }
  const lines: string[] = [];
  lines.push(`数据目录：${dataDir}`);
  lines.push(`停机事故件：${incidents.length} 份`);
  lines.push('');
  if (incidents.length === 0) {
    lines.push('（没有事故件 —— 上次运行要么没跑过，要么是正常停机）');
  } else {
    for (const incident of incidents) lines.push(formatOne(incident));
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

main();
