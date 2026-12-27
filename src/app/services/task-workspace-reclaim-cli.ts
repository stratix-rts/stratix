#!/usr/bin/env tsx
/**
 * 任务工作区回收 CLI（@since task_1797157995728_13）：终态工作区 + 已合并分支的自动回收。
 *
 * 用法：
 *   npx tsx src/app/services/task-workspace-reclaim-cli.ts [--dry-run|--execute] [--data-dir <目录>]
 *
 * 口径：
 *   - 回收判据只有一条（@stratix-rts/task-engine 的 `decideWorkspaceReclaim`）：
 *     任务终态 且（结果信封已被读走 或 超过保留期）且 非显式 retain 且 无在途租约；
 *   - 分支已合并进 base ⇒ 连分支一起删；未合并 ⇒ 只删工作区，分支留着；
 *   - 回收前把现场保存物（结果信封快照 / workspace.diff / session.log）留在
 *     task-artifacts/<taskId>/；回收后读口照样返回完整信封与 diff。
 *
 * 纪律：
 *   - **默认 dry-run**：不带 --execute 只列清单，一个字节都不删；
 *   - 任务库只读（sql.js 快照，绝不写库）；库读不到 ⇒ 全部条目如实跳过（不猜终态）；
 *   - 退出码：0 正常；1 执行/IO 失败；2 用法错误。
 *
 * why 在 app/services 里而不是 scripts/：本单的可写范围是 app/services（scripts/ 不在其中），
 *   而这个 CLI 与回收实现同源（同一个判据函数），放在一处更好维护。
 */

import { existsSync, promises as fs } from 'fs';
import path from 'path';

import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';

import type { TaskStatus } from '../../core/types';

import { resolveRuntimePaths } from './runtime-paths';
import type { TaskWorkspaceReclaimItem } from './task-workspace-reclaim';
import {
  executeTaskWorkspaceReclaim,
  planTaskWorkspaceReclaim,
} from './task-workspace-reclaim-node';

const USAGE = `用法：
  npx tsx src/app/services/task-workspace-reclaim-cli.ts [--dry-run|--execute] [--data-dir <目录>]

选项：
  --dry-run      只列清单，不删任何东西（缺省行为）
  --execute      真执行：删工作区 + 删已合并的分支 + 登记落账
  --data-dir     数据目录（缺省 = resolveRuntimePaths 的 dataDir，即引擎同一份）
  -h, --help     显示帮助
`;

interface TaskRow {
  readonly id: string;
  readonly status: string;
  readonly output: string;
  readonly createdAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly artifacts: string | null;
}

class UsageError extends Error {}

function parseArgs(argv: readonly string[]): { readonly execute: boolean; readonly dataDir?: string } {
  let execute = false;
  let dataDir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') continue;
    if (arg === '--execute') {
      execute = true;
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
    throw new UsageError(`未知参数：${arg}`);
  }
  return { execute, ...(dataDir ? { dataDir } : {}) };
}

/** 任务行（只读快照；列名按库里实际存在的取，缺列就当没有）。 */
function readTaskRows(db: SqlJsDatabase): Map<string, TaskRow> {
  const rows = new Map<string, TaskRow>();
  const statement = db.prepare('SELECT * FROM character_tasks');
  try {
    while (statement.step()) {
      const row = statement.getAsObject() as Record<string, unknown>;
      const id = typeof row.id === 'string' ? row.id : null;
      if (!id) continue;
      const number = (key: string): number | null =>
        typeof row[key] === 'number' ? (row[key] as number) : null;
      rows.set(id, {
        id,
        status: typeof row.status === 'string' ? row.status : '',
        output: typeof row.output === 'string' ? row.output : '',
        createdAt: number('created_at'),
        startedAt: number('started_at'),
        endedAt: number('ended_at'),
        artifacts: typeof row.artifacts === 'string' ? row.artifacts : null,
      });
    }
  } finally {
    statement.free();
  }
  return rows;
}

/** 只读开库（sql.js 快照；库不在 ⇒ null，不报错也不假装有任务）。 */
async function openTaskRows(dbPath: string): Promise<Map<string, TaskRow> | null> {
  if (!existsSync(dbPath)) return null;
  const SQL = await initSqlJs({
    locateFile: (file: string) => {
      if (file.endsWith('.wasm')) {
        try {
          return require.resolve(`sql.js/dist/${file}`);
        } catch {
          return file;
        }
      }
      return file;
    },
  });
  const db = new SQL.Database(await fs.readFile(dbPath));
  try {
    return readTaskRows(db);
  } finally {
    db.close();
  }
}

function describeItem(item: TaskWorkspaceReclaimItem): string {
  const merged = item.merged === null ? '合并未知' : item.merged ? '已合并' : '未合并';
  const parts = [
    item.taskId,
    item.branch,
    merged,
    item.action,
    item.reason,
  ];
  if (item.detail) parts.push(item.detail);
  if (item.executed !== undefined) parts.push(item.executed ? '已执行' : `未执行（${item.error ?? '未知原因'}）`);
  return parts.join(' | ');
}

async function main(): Promise<void> {
  let parsed: { readonly execute: boolean; readonly dataDir?: string };
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
  }
  const dataDir = parsed.dataDir ?? resolveRuntimePaths().dataDir;
  const rows = await openTaskRows(path.join(dataDir, 'stratix.db.sqlite'));
  const getTaskStatus = (taskId: string): TaskStatus | undefined =>
    rows ? (rows.get(taskId)?.status as TaskStatus | undefined) : undefined;
  const getTaskEnvelope = async (taskId: string): Promise<unknown | null> => {
    const row = rows?.get(taskId);
    if (!row) return null;
    return {
      source: 'task-row-snapshot',
      note: '回收时从任务库读到的任务行快照（不是 MCP 结果信封的完整投影）',
      taskId: row.id,
      status: row.status,
      output: row.output,
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      artifacts: row.artifacts,
    };
  };

  const lines: string[] = [];
  lines.push(`数据目录：${dataDir}`);
  lines.push(`任务库：${rows ? `已读取（${rows.size} 条任务）` : '不可用 ⇒ 全部条目按「查不到任务」跳过'}`);
  lines.push(`模式：${parsed.execute ? 'execute（真删）' : 'dry-run（只列清单）'}`);
  lines.push('');

  if (parsed.execute) {
    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus,
      getTaskEnvelope,
      logger: (line) => lines.push(line),
    });
    lines.push(`回收 ${report.reclaimed} 条；失败 ${report.failed} 条；删分支 ${report.branchesDeleted} 个；保留期 ${report.retentionDays} 天`);
    lines.push('');
    for (const item of report.items) lines.push(`   ${describeItem(item)}`);
  } else {
    const plan = await planTaskWorkspaceReclaim({ dataDir, getTaskStatus });
    lines.push(`可回收 ${plan.reclaimable} 条；跳过 ${plan.skipped} 条；保留期 ${plan.retentionDays} 天`);
    lines.push('');
    for (const item of plan.items) lines.push(`   ${describeItem(item)}`);
    lines.push('');
    lines.push('--dry-run：以上只是清单，没有删任何东西。');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `[task-workspace-reclaim] 执行失败：${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exit(1);
});
