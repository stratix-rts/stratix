#!/usr/bin/env tsx
/**
 * 保留工作区回收 CLI（@since task_1797379937955_10）：**受控回收入口 + dryRun 预览口**。
 *
 * 用法：
 *   npx tsx src/stratix-gateway/service/retained-workspace-reclaim-cli.ts [--dry-run|--execute] [选项]
 *
 * 口径（与引擎内那一轮**同一份判据**，同源函数 `decideRetainedWorkspaceReclaim`）：
 *   任务终态 ∧ 证据已落盘（task-artifacts/<id>/ 有文件）∧ 分支「已并进集成分支线或没有独有提交」
 *   ⇒ 删工作区目录（git worktree remove 语义）；**分支、登记记录、任务产物一律保留**。
 *
 * 纪律：
 *   - **默认 dry-run**：不带 --execute 只列候选，一个字节都不删、审计都不写；
 *   - 任务库**只读**（先拷一份再读，避免读到写了一半的库文件）；库读不到 ⇒ 全部条目跳过（不猜终态）；
 *   - 退出码：0 正常；1 执行/IO 失败；2 用法错误。
 *
 * why 边界（重要）：命令行侧**拿不到编组相位**（编组相位只活在运行期世界态里）⇒
 *   本 CLI 按「查不到编组相位 ⇒ 不拿它当拦路虎」的口径走；引擎内那一轮是
 *   「运行期世界态 ∪ 任务账本」两侧并集，口径更严。服务在跑时用引擎内那一轮；
 *   本 CLI 是给「服务没跑、要做一次性存量清扫」用的。
 *
 * @since task_1797379937955_10（mission_1797319022742_111）
 */

import { existsSync, promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';

import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import type { TaskStatus } from '../../core/types';

import {
  sweepRetainedWorkspaces,
  workspaceReclaimAuditPath,
  type RetainedWorkspaceReclaimItem,
} from './retained-workspace-reclaim';

const USAGE = `用法：
  npx tsx src/stratix-gateway/service/retained-workspace-reclaim-cli.ts [--dry-run|--execute] [选项]

选项：
  --dry-run                   只列候选，不删任何东西（缺省行为）
  --execute                   真执行：删工作区目录（分支与登记记录保留）
  --data-dir <目录>           数据目录（缺省 = STRATIX_DATA_DIR / resolveRuntimePaths 的 dataDir）
  --reclaim-explicit-retain   连「显式保留」的工作区一起回收
                              （缺省 = 尊重显式保留，一个都不动）
  --limit <n>                 单轮回收上限（缺省 200）
  --grace-ms <n>              静默期毫秒数（缺省 1800000 = 30 分钟）
  --json                      输出 JSON（机器读）
  -h, --help                  显示帮助
`;

class UsageError extends Error {}

interface CliOptions {
  readonly execute: boolean;
  readonly dataDir?: string;
  readonly honorExplicitRetain: boolean;
  readonly limit?: number;
  readonly graceMs?: number;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let execute = false;
  let dataDir: string | undefined;
  let honorExplicitRetain = true;
  let limit: number | undefined;
  let graceMs: number | undefined;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') { execute = false; continue; }
    if (arg === '--execute') { execute = true; continue; }
    if (arg === '--reclaim-explicit-retain') { honorExplicitRetain = false; continue; }
    if (arg === '--json') { json = true; continue; }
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
    if (arg === '--limit' || arg === '--grace-ms') {
      const value = argv[index + 1];
      const parsed = Number(value);
      if (!value || value.startsWith('--') || !Number.isFinite(parsed) || parsed < 0) {
        throw new UsageError(`${arg} 缺少合法的数值`);
      }
      if (arg === '--limit') limit = Math.floor(parsed);
      else graceMs = Math.floor(parsed);
      index += 1;
      continue;
    }
    throw new UsageError(`未知参数：${arg}`);
  }
  return {
    execute,
    ...(dataDir ? { dataDir } : {}),
    honorExplicitRetain,
    ...(limit !== undefined ? { limit } : {}),
    ...(graceMs !== undefined ? { graceMs } : {}),
    json,
  };
}

/** 任务相位读口（只读快照；库不可用 ⇒ 空 Map ⇒ 全部条目按「查不到任务」跳过）。 */
async function readTaskStatuses(dbPath: string): Promise<Map<string, TaskStatus>> {
  const statuses = new Map<string, TaskStatus>();
  if (!existsSync(dbPath)) return statuses;
  // 先拷一份再读：库里可能正在被写（sql.js 是整文件落盘），读到写了一半的文件会误判。
  const temporary = path.join(
    await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-reclaim-db-')),
    'stratix.db.sqlite'
  );
  await fs.copyFile(dbPath, temporary);
  try {
    const SQL = await initSqlJs({
      locateFile: (file: string) => {
        try {
          return require.resolve(`sql.js/dist/${file}`);
        } catch {
          return file;
        }
      },
    });
    const db: SqlJsDatabase = new SQL.Database(await fs.readFile(temporary));
    try {
      const statement = db.prepare('SELECT id, status FROM character_tasks');
      try {
        while (statement.step()) {
          const row = statement.getAsObject() as Record<string, unknown>;
          if (typeof row.id === 'string' && typeof row.status === 'string') {
            statuses.set(row.id, row.status as TaskStatus);
          }
        }
      } finally {
        statement.free();
      }
    } finally {
      db.close();
    }
  } finally {
    await fs.rm(path.dirname(temporary), { recursive: true, force: true });
  }
  return statuses;
}

function describeItem(item: RetainedWorkspaceReclaimItem): string {
  const merged = item.branchMerged === null || item.branchMerged === undefined
    ? '合并未知'
    : item.branchMerged ? '已并进集成分支线' : '未并进集成分支线';
  const unique = item.branchUniqueCommits === null || item.branchUniqueCommits === undefined
    ? '独有提交未知'
    : item.branchUniqueCommits ? '有独有提交' : '无独有提交';
  const parts = [
    item.taskId,
    item.branch,
    item.status ?? '相位未知',
    merged,
    unique,
    item.action,
    item.reason,
  ];
  if (item.bytes !== undefined && item.bytes !== null) parts.push(`${item.bytes} 字节`);
  if (item.detail) parts.push(item.detail);
  if (item.executed !== undefined) {
    parts.push(item.executed ? '已执行' : `未执行（${item.error ?? '未知原因'}）`);
  }
  return parts.join(' | ');
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    process.exit(2);
  }
  const dataDir = options.dataDir ?? resolveRuntimePaths().dataDir;
  const statuses = await readTaskStatuses(path.join(dataDir, 'stratix.db.sqlite'));
  const lines: string[] = [];
  lines.push(`数据目录：${dataDir}`);
  lines.push(`任务库：${statuses.size > 0 ? `已读取（${statuses.size} 条任务）` : '不可用 ⇒ 全部条目按「查不到任务」跳过'}`);
  lines.push(`模式：${options.execute ? 'execute（真删目录）' : 'dry-run（只列清单）'}`);
  lines.push(`显式保留：${options.honorExplicitRetain ? '尊重（不动）' : '连同显式保留的一起回收'}`);
  lines.push('');

  const report = await sweepRetainedWorkspaces({
    dataDir,
    // 任务相位真相源 = 任务账本；编组相位命令行侧读不到 ⇒ null（不拿它当拦路虎）。
    getTaskFacts: (taskId) => ({ status: statuses.get(taskId) ?? null, missionPhase: null }),
    dryRun: !options.execute,
    honorExplicitRetain: options.honorExplicitRetain,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
    logger: (line) => lines.push(line),
  });

  if (options.json) {
    process.stdout.write(`${JSON.stringify({
      mode: report.mode,
      dataDir,
      scanned: report.scanned,
      reclaimable: report.reclaimable.length,
      skipped: report.skipped.length,
      reclaimed: report.reclaimed.length,
      failed: report.failed.length,
      auditPath: report.auditPath,
      items: report.reclaimable.map((item) => ({
        taskId: item.taskId,
        branch: item.branch,
        status: item.status,
        directory: item.directory,
        bytes: item.bytes ?? null,
        branchMerged: item.branchMerged ?? null,
        branchUniqueCommits: item.branchUniqueCommits ?? null,
      })),
      skippedItems: report.skipped.map((item) => ({
        taskId: item.taskId,
        reason: item.reason,
        detail: item.detail ?? null,
      })),
    }, null, 2)}\n`);
    return;
  }

  lines.push(`可回收 ${report.reclaimable.length} 条；跳过 ${report.skipped.length} 条；` +
    `已回收 ${report.reclaimed.length} 条；失败 ${report.failed.length} 条`);
  lines.push('');
  for (const item of report.reclaimable) lines.push(`   [候选] ${describeItem(item)}`);
  for (const item of report.skipped) lines.push(`   [跳过] ${describeItem(item)}`);
  for (const item of report.failed) lines.push(`   [失败] ${describeItem(item)}`);
  lines.push('');
  lines.push(`审计文件：${workspaceReclaimAuditPath(dataDir)}`);
  if (!options.execute) {
    lines.push('--dry-run：以上只是清单，没有删任何东西，也没有写审计。');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `[workspace-reclaim] 执行失败：${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exit(1);
});
