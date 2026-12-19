#!/usr/bin/env node
/**
 * 文件职责：**批量回收 · 真机驱动脚本**（task_1797610162708_9 · mission_1797604994863_1 修法②）。
 *
 * 回答一个问题：**把「显式保留」这道误伤拆掉之后，真机上到底能回收多少、回收前后差多少。**
 *
 * 硬边界：
 *   - 只驱动**生产判据** `sweepRetainedWorkspaces`（不自算第二把尺 —— 分布表与服务真实行为同源）；
 *   - 任务真相源只读（`node:sqlite` 的 `readOnly: true`）；
 *   - **默认是干跑**（`--dry-run`）；真跑必须显式 `--execute`（误伤成本高的动作不做成缺省）；
 *   - 判据自带的护栏（回收前现场落盘 fail-closed、静默期、终态要求、编组未收口跳过、
 *     单轮上限、目录形状校验）**一律不绕**：本脚本只提供数据目录与 `honorExplicitRetain` 两个旋钮，
 *     其余全走判据缺省；
 *   - 不碰分支（分支处置归 mission_1797604994863_1）：本脚本不执行任何 `git branch -d/-D`。
 *
 * 用法：
 *   npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --dry-run \
 *     [--data-dir <path>] [--honor-explicit-retain true|false] [--out <file>]
 *   npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --execute \
 *     [--data-dir <path>] [--honor-explicit-retain true|false] [--out <file>]
 *
 * @since task_1797610162708_9（mission_1797604994863_1）
 */

import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { readTaskWorkspaceRegistry } from '../src/app/services/task-workspace-lifecycle-node';

import {
  sweepRetainedWorkspaces,
  type RetainedWorkspaceReclaimItem,
} from '../src/stratix-gateway/service/retained-workspace-reclaim';

interface Args {
  readonly dataDir: string;
  readonly execute: boolean;
  readonly honorExplicitRetain: boolean;
  readonly out: string | null;
}

function parseArgs(argv: readonly string[]): Args {
  let dataDir = '/home/hotjp/Work/stratix-autopilot-data';
  // 缺省 = 干跑：真跑必须显式 --execute。
  let execute = false;
  // 本单口径（owner 2026-12-18 22:41 checkpoint 放行）：显式保留**不**再挡路。
  let honorExplicitRetain = false;
  let out: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--data-dir' && value !== undefined) {
      dataDir = value;
      index += 1;
    } else if (flag === '--execute') {
      execute = true;
    } else if (flag === '--dry-run') {
      execute = false;
    } else if (flag === '--honor-explicit-retain' && value !== undefined) {
      honorExplicitRetain = value !== 'false';
      index += 1;
    } else if (flag === '--out' && value !== undefined) {
      out = value;
      index += 1;
    }
  }
  return { dataDir, execute, honorExplicitRetain, out };
}

/** 目录占用（字节）：`du -sb`（只读）。 */
async function directoryBytes(target: string): Promise<number> {
  return await new Promise<number>((resolve) => {
    execFile('du', ['-sb', target], { timeout: 300_000 }, (error, stdout) => {
      if (error) {
        resolve(0);
        return;
      }
      const first = stdout.trim().split(/\s+/)[0];
      const parsed = Number.parseInt(first ?? '', 10);
      resolve(Number.isFinite(parsed) ? parsed : 0);
    });
  });
}

/** 审计文件行数（每笔回收 / 收敛一行）。 */
async function auditLines(auditPath: string): Promise<number> {
  const raw = await fs.readFile(auditPath, 'utf8').catch(() => '');
  if (raw.length === 0) return 0;
  return raw.split('\n').filter((line) => line.trim().length > 0).length;
}

/** 登记册的状态分布（retained / active / reclaimed / recycled …）。 */
async function registryStates(dataDir: string): Promise<Record<string, number>> {
  const registry = await readTaskWorkspaceRegistry(dataDir);
  const counts: Record<string, number> = {};
  for (const entry of registry) {
    counts[entry.state] = (counts[entry.state] ?? 0) + 1;
  }
  return counts;
}

/** 现场快照（真跑前后对照用）。 */
interface Snapshot {
  readonly at: string;
  readonly registryStates: Record<string, number>;
  readonly registryTotal: number;
  readonly worktreeBytes: number;
  readonly worktreeGb: number;
  readonly auditLines: number;
}

async function snapshot(dataDir: string, auditPath: string): Promise<Snapshot> {
  const states = await registryStates(dataDir);
  const registryTotal = Object.values(states).reduce((sum, value) => sum + value, 0);
  const worktreeBytes = await directoryBytes(path.join(dataDir, 'task-workspaces'));
  return {
    at: new Date().toISOString(),
    registryStates: states,
    registryTotal,
    worktreeBytes,
    worktreeGb: Number((worktreeBytes / 1024 ** 3).toFixed(2)),
    auditLines: await auditLines(auditPath),
  };
}

/** 任务事实读口（相位 + 编组相位）：账本只读 + 世界态快照只读。 */
async function buildFactReader(dataDir: string): Promise<
  (taskId: string) => { status: string | null; missionPhase: string | null }
> {
  const db = new DatabaseSync(path.join(dataDir, 'stratix.db.sqlite'), { readOnly: true });
  const rows = db
    .prepare('select id, status, mission_id from character_tasks')
    .all() as Array<{ id: string; status: string; mission_id: string | null }>;
  db.close();
  const taskRows = new Map(rows.map((row) => [row.id, row]));

  const missionPhase = new Map<string, string>();
  try {
    const raw = await fs.readFile(path.join(dataDir, 'world-snapshot.json'), 'utf8');
    const snapshot = JSON.parse(raw) as { missions?: Array<{ id: string; phase?: string }> };
    for (const mission of snapshot.missions ?? []) {
      if (mission && typeof mission.id === 'string' && typeof mission.phase === 'string') {
        missionPhase.set(mission.id, mission.phase);
      }
    }
  } catch {
    // 快照读不到 ⇒ 编组相位一律 null（查不到 ≠ 还在办 ⇒ 不当拦路虎，与真机同口径）。
  }

  return (taskId: string) => {
    const row = taskRows.get(taskId);
    return {
      status: row ? row.status : null,
      missionPhase: row && row.mission_id ? missionPhase.get(row.mission_id) ?? null : null,
    };
  };
}

/** 跳过原因分布（原因码 → 条数）。 */
function distributionOf(items: readonly RetainedWorkspaceReclaimItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.reason] = (counts[item.reason] ?? 0) + 1;
  }
  return counts;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const auditPath = path.join(args.dataDir, 'workspace-reclaim-audit.jsonl');
  const getTaskFacts = await buildFactReader(args.dataDir);

  const before = await snapshot(args.dataDir, auditPath);
  process.stdout.write(
    `[bulk] 跑前快照：登记册 ${before.registryTotal} 条（${JSON.stringify(before.registryStates)}）；` +
      `task-workspaces ${before.worktreeGb} GB；审计 ${before.auditLines} 行\n`
  );

  const report = await sweepRetainedWorkspaces({
    dataDir: args.dataDir,
    dryRun: !args.execute,
    honorExplicitRetain: args.honorExplicitRetain,
    getTaskFacts,
    logger: (line) => process.stdout.write(`[bulk] ${line}\n`),
  });

  const after = await snapshot(args.dataDir, auditPath);

  const output = {
    dataDir: args.dataDir,
    mode: report.mode,
    honorExplicitRetain: args.honorExplicitRetain,
    before,
    after,
    scanned: report.scanned,
    reclaimableCount: report.reclaimable.length,
    skippedCount: report.skipped.length,
    reclaimedCount: report.reclaimed.length,
    convergedCount: report.converged.length,
    failedCount: report.failed.length,
    skippedByReason: report.skippedByReason,
    reclaimable: report.reclaimable.map((item) => ({
      taskId: item.taskId,
      branch: item.branch,
      status: item.status,
      missionPhase: item.missionPhase,
      evidenceDirectory: item.evidenceDirectory,
    })),
    reclaimed: report.reclaimed.map((item) => ({
      taskId: item.taskId,
      branch: item.branch,
      reason: item.reason,
      ...(item.error ? { error: item.error } : {}),
    })),
    converged: report.converged.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    failed: report.failed.map((item) => ({
      taskId: item.taskId,
      reason: item.reason,
      error: item.error ?? null,
    })),
    skipped: report.skipped.map((item) => ({
      taskId: item.taskId,
      reason: item.reason,
      detail: item.detail ?? null,
    })),
    auditPath,
  };

  const text = `${JSON.stringify(output, null, 2)}\n`;
  if (args.out !== null) {
    await fs.writeFile(args.out, text, 'utf8');
    process.stdout.write(`[bulk] 写出口径文件：${args.out}\n`);
  }

  process.stdout.write(
    `[bulk] ${report.mode}：考察 ${report.scanned}；判为可回收 ${report.reclaimable.length}；` +
      `跳过 ${report.skipped.length}；已回收 ${report.reclaimed.length}；` +
      `登记态收敛 ${report.converged.length}；失败 ${report.failed.length}\n`
  );
  for (const [reason, count] of Object.entries(report.skippedByReason).sort((left, right) => right[1] - left[1])) {
    process.stdout.write(`[bulk]   跳过 ${reason}: ${count}\n`);
  }
  process.stdout.write(
    `[bulk] 跑后快照：登记册 ${after.registryTotal} 条（${JSON.stringify(after.registryStates)}）；` +
      `task-workspaces ${after.worktreeGb} GB；审计 ${after.auditLines} 行\n`
  );
}

void main().catch((error: unknown) => {
  process.stderr.write(`[bulk] 失败：${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
