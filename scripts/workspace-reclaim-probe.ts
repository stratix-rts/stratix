#!/usr/bin/env node
/**
 * 文件职责：**保留工作区回收 · 只读探针（dry-run）** —— 回答「为什么一条都没回收」。
 *
 * 硬边界（生产数据目录只读）：
 *   - 只跑 `sweepRetainedWorkspaces({ dryRun: true })`（该模式不删盘、不写登记处、不写审计）；
 *   - sqlite 用 `node:sqlite` 的 `readOnly: true` 打开；
 *   - 全程没有 `removeWorkspace` / `updateTaskWorkspaceRegistryEntry` 调用。
 *
 * why 复用真机判据而不是自己复算：判据只有一把尺（`decideRetainedWorkspaceReclaim`），
 *   探针自己复算第二把尺 ⇒ 分布表可能与服务真实行为不一致（那就白查了）。
 *
 * 用法：
 *   npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts \
 *     [--data-dir <path>] [--honor-explicit-retain true|false] [--out <file>]
 *
 * @since task_1797585280931_29（mission_1797584584172_35）
 */

import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type { TaskWorkspaceRegistryEntry } from '../src/app/services/task-workspace-lifecycle-node';
import { readTaskWorkspaceRegistry } from '../src/app/services/task-workspace-lifecycle-node';

import {
  sweepRetainedWorkspaces,
  type RetainedWorkspaceReclaimItem,
} from '../src/stratix-gateway/service/retained-workspace-reclaim';

interface Args {
  readonly dataDir: string;
  readonly honorExplicitRetain: boolean;
  readonly out: string | null;
  readonly audit: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let dataDir = '/home/hotjp/Work/stratix-autopilot-data';
  let honorExplicitRetain = true;
  let out: string | null = null;
  let audit = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--data-dir' && value !== undefined) {
      dataDir = value;
      index += 1;
    } else if (flag === '--honor-explicit-retain' && value !== undefined) {
      honorExplicitRetain = value !== 'false';
      index += 1;
    } else if (flag === '--out' && value !== undefined) {
      out = value;
      index += 1;
    } else if (flag === '--audit') {
      audit = true;
    }
  }
  return { dataDir, honorExplicitRetain, out, audit };
}

/** 只读跑一条 git 命令（退出码非 0 ⇒ 返回 null，不抛）。 */
function git(cwd: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
  });
}

/** 目录占用（字节）：优先 `du -sb`（C 实现，比逐文件 walk 快一个量级）。 */
async function directoryBytes(target: string): Promise<number> {
  return await new Promise<number>((resolve) => {
    execFile('du', ['-sb', target], { timeout: 120_000 }, (error, stdout) => {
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

interface ReasonBucket {
  readonly reason: string;
  count: number;
  readonly samples: string[];
  readonly detailSamples: string[];
}

/** 候选工作区的现场事实（只读 git 查询；不写 index、不删盘）。 */
interface CandidateAudit {
  readonly taskId: string;
  /** 分支还在不在。 */
  readonly branchExists: boolean;
  /** 分支提交是否已并进 base（true = 已合并）。 */
  readonly branchMerged: boolean | null;
  /** 工作区里未提交的已跟踪改动（文件名列表）。 */
  readonly dirtyFiles: readonly string[];
  /** 未跟踪文件数（已按 .gitignore 过滤）。 */
  readonly untrackedCount: number;
}

/**
 * 查候选工作区的现场事实。
 *
 * why 只读：`git diff-files` / `git ls-files` / `git merge-base` 都不写 index；
 *   （`git status` 会刷新 index —— 那是写操作，探测里不碰。）
 */
async function auditCandidate(
  entry: TaskWorkspaceRegistryEntry
): Promise<CandidateAudit> {
  const branchRef = `refs/heads/${entry.branch}`;
  const tip = await git(entry.sourceRoot, ['rev-parse', '--verify', '--end-of-options', branchRef]);
  const branchExists = tip !== null;
  let branchMerged: boolean | null = null;
  if (branchExists && entry.baseCommit) {
    // `rev-list --count <base>..<tip>` = tip 相对 base 多出的提交数；为 0 ⇒ tip 已并进 base。
    const ahead = await git(entry.sourceRoot, [
      'rev-list',
      '--count',
      `${entry.baseCommit}..${tip.trim()}`,
    ]);
    branchMerged = ahead === null ? null : ahead.trim() === '0';
  }
  const dirty = await git(entry.directory, ['diff-files', '--name-only']);
  const untracked = await git(entry.directory, [
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);
  return {
    taskId: entry.taskId,
    branchExists,
    branchMerged,
    dirtyFiles: dirty === null ? [] : dirty.split('\n').map((line) => line.trim()).filter(Boolean),
    untrackedCount:
      untracked === null ? 0 : untracked.split('\n').map((line) => line.trim()).filter(Boolean).length,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dbPath = path.join(args.dataDir, 'stratix.db.sqlite');

  // 任务真相源（账本侧）：只读打开。
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db
    .prepare('select id, status, mission_id from character_tasks')
    .all() as Array<{ id: string; status: string; mission_id: string | null }>;
  const taskRows = new Map(rows.map((row) => [row.id, row]));
  db.close();

  // 编组相位（世界态侧）：快照里的 missions（只读读文件）。
  const snapshotPath = path.join(args.dataDir, 'world-snapshot.json');
  const missionPhase = new Map<string, string>();
  try {
    const raw = await fs.readFile(snapshotPath, 'utf8');
    const snapshot = JSON.parse(raw) as {
      missions?: Array<{ id: string; phase?: string }>;
    };
    for (const mission of snapshot.missions ?? []) {
      if (mission && typeof mission.id === 'string' && typeof mission.phase === 'string') {
        missionPhase.set(mission.id, mission.phase);
      }
    }
  } catch {
    // 快照读不到 ⇒ 编组相位一律 null（查不到 ≠ 还在办 ⇒ 不当拦路虎，与真机同口径）。
  }

  const report = await sweepRetainedWorkspaces({
    dataDir: args.dataDir,
    dryRun: true,
    honorExplicitRetain: args.honorExplicitRetain,
    getTaskFacts: (taskId) => {
      const row = taskRows.get(taskId);
      return {
        status: row ? row.status : null,
        missionPhase: row && row.mission_id ? missionPhase.get(row.mission_id) ?? null : null,
      };
    },
  });

  const buckets = new Map<string, ReasonBucket>();
  const bucketOf = (reason: string): ReasonBucket => {
    const existing = buckets.get(reason);
    if (existing) return existing;
    const created: ReasonBucket = { reason, count: 0, samples: [], detailSamples: [] };
    buckets.set(reason, created);
    return created;
  };
  const allItems: RetainedWorkspaceReclaimItem[] = [...report.skipped, ...report.reclaimable];
  for (const item of allItems) {
    const bucket = bucketOf(item.reason);
    bucket.count += 1;
    if (bucket.samples.length < 3) bucket.samples.push(item.taskId);
    if (item.detail && bucket.detailSamples.length < 3) {
      bucket.detailSamples.push(`${item.taskId} :: ${item.detail}`);
    }
  }

  // 回收候选的目录占用（量化「修后能腾多少」）。
  const candidateBytes = new Map<string, number>();
  for (const item of report.reclaimable) {
    candidateBytes.set(item.taskId, await directoryBytes(item.directory));
  }
  const candidateTotalBytes = [...candidateBytes.values()].reduce((sum, value) => sum + value, 0);

  // 候选现场事实（可选）：分支是否已合并、工作区里有没有未提交的活。
  const audits: CandidateAudit[] = [];
  if (args.audit) {
    const registry = await readTaskWorkspaceRegistry(args.dataDir);
    const byTaskId = new Map(registry.map((entry) => [entry.taskId, entry]));
    for (const item of report.reclaimable) {
      const entry = byTaskId.get(item.taskId);
      if (!entry) continue;
      audits.push(await auditCandidate(entry));
    }
  }

  const output = {
    dataDir: args.dataDir,
    honorExplicitRetain: args.honorExplicitRetain,
    mode: report.mode,
    scanned: report.scanned,
    reclaimableCount: report.reclaimable.length,
    skippedCount: report.skipped.length,
    candidateTotalBytes,
    candidateTotalGb: Number((candidateTotalBytes / 1024 ** 3).toFixed(2)),
    distribution: [...buckets.values()].sort((left, right) => right.count - left.count),
    reclaimable: report.reclaimable.map((item) => ({
      taskId: item.taskId,
      branch: item.branch,
      status: item.status,
      missionPhase: item.missionPhase,
      bytes: candidateBytes.get(item.taskId) ?? 0,
      evidenceDirectory: item.evidenceDirectory,
    })),
    skipped: report.skipped.map((item) => ({
      taskId: item.taskId,
      reason: item.reason,
      detail: item.detail ?? null,
      status: item.status,
      missionPhase: item.missionPhase,
    })),
    audit: audits.length > 0 ? audits : undefined,
    auditSummary:
      audits.length > 0
        ? {
            total: audits.length,
            branchMissing: audits.filter((item) => !item.branchExists).length,
            branchMerged: audits.filter((item) => item.branchMerged === true).length,
            branchUnmerged: audits.filter((item) => item.branchMerged === false).length,
            branchUnknown: audits.filter((item) => item.branchMerged === null).length,
            dirtyWorkspaces: audits.filter((item) => item.dirtyFiles.length > 0).length,
            dirtyFileTotal: audits.reduce((sum, item) => sum + item.dirtyFiles.length, 0),
            untrackedTotal: audits.reduce((sum, item) => sum + item.untrackedCount, 0),
          }
        : undefined,
  };

  const text = `${JSON.stringify(output, null, 2)}\n`;
  if (args.out !== null) {
    await fs.writeFile(args.out, text, 'utf8');
    process.stdout.write(`[probe] 写出口径文件：${args.out}\n`);
  }
  process.stdout.write(
    `[probe] ${report.mode}：考察 ${report.scanned}；可回收 ${report.reclaimable.length}；` +
      `跳过 ${report.skipped.length}；候选占用 ${output.candidateTotalGb} GB\n`
  );
  for (const bucket of output.distribution) {
    process.stdout.write(`[probe]   ${bucket.reason}: ${bucket.count}（样例 ${bucket.samples.join(', ')}）\n`);
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`[probe] 失败：${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
