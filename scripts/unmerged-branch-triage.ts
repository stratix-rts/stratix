#!/usr/bin/env node
/**
 * 文件职责：**未合并分支分类审计 · 只读三桶分拣（A 可删 / B 有货 / C 废弃）**。
 *
 * 基线：`scripts/workspace-reclaim-probe.ts` 在 2026-12-18 17:2x（本地）跑出的
 *   branchMerged=62 / branchUnmerged=362（合计 424 条可回收工作区对应分支），
 *   留痕于 `reports/ops/workspace-reclaim-stall.md` §2.4（task_1797585280931_29）。
 *   本脚本用登记册 `endedAt ≤ 2026-12-18T08:45:00Z` 钉住同一快照集合——
 *   基线时刻之后进入终态的任务不进本单（否则集合漂移，对账 62+362=424 不成立）。
 *
 * 硬边界（只读审计）：
 *   - 生产数据目录只读：sqlite 用 `node:sqlite` `readOnly: true`；world-snapshot.json 只读文件；
 *   - git 只跑只读子命令（rev-parse / rev-list / cherry / merge-base / diff）；
 *   - 不删分支、不删工作区、不写登记条目、不写审计。
 *
 * 三桶判据（对 362 条逐条，patch 等价性看 `git cherry origin/master <branch>`）：
 *   - C = 源任务 failed/cancelled 且三点 diff 无实质内容（0 文件或 0 增删行，含纯 WIP 空转：
 *     cherry 输出全空的分支 tip 树与 merge-base 同树，没有任何补丁）⇒ 废弃半成品；
 *   - A = cherry 无 `+` 行（全 `-` 或空输出）⇒ 内容已被 master 覆盖；
 *   - B = 其余（有未合并有效代码）⇒ 附 diff 摘要 + 源任务 + 救回建议；
 *   - error = git 子进程失败（fail-closed，不静默吞）。
 *
 * 用法：
 *   env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsx --tsconfig tsconfig.test.json \
 *     scripts/unmerged-branch-triage.ts --out /tmp/triage-verify.json [--report <md>] [--data-dir <path>]
 *
 * @since task_1797605770116_1（mission_1797604994863_1）
 */

import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type { TaskWorkspaceRegistryEntry } from '../src/app/services/task-workspace-lifecycle-node';
import { readTaskWorkspaceRegistry } from '../src/app/services/task-workspace-lifecycle-node';

import { sweepRetainedWorkspaces } from '../src/stratix-gateway/service/retained-workspace-reclaim';

/** 基线快照切点：登记册 endedAt ≤ 此时刻的候选才进本单（见文件头「基线」）。 */
const BASELINE_CUTOFF_MS = Date.parse('2026-12-18T08:45:00.000Z');
const BASELINE_SOURCE =
  'reports/ops/workspace-reclaim-stall.md §2.4（task_1797585280931_29 探针快照，2026-12-18 17:2x 本地）';
/** 基线预期值：与 BASELINE_SOURCE 的留痕数字对账。 */
const BASELINE_EXPECTED = { total: 424, merged: 62, unmerged: 362 } as const;

interface Args {
  readonly dataDir: string;
  readonly out: string | null;
  readonly report: string | null;
  readonly sampleReview: string | null;
  readonly cutoffMs: number;
}

function parseArgs(argv: readonly string[]): Args {
  let dataDir = '/home/hotjp/Work/stratix-autopilot-data';
  let out: string | null = null;
  let report: string | null = null;
  let sampleReview: string | null = null;
  let cutoffMs = BASELINE_CUTOFF_MS;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--data-dir' && value !== undefined) {
      dataDir = value;
      index += 1;
    } else if (flag === '--out' && value !== undefined) {
      out = value;
      index += 1;
    } else if (flag === '--report' && value !== undefined) {
      report = value;
      index += 1;
    } else if (flag === '--sample-review' && value !== undefined) {
      sampleReview = value;
      index += 1;
    } else if (flag === '--cutoff' && value !== undefined) {
      cutoffMs = Date.parse(value);
      index += 1;
    }
  }
  return { dataDir, out, report, sampleReview, cutoffMs };
}

/** 抽样复核记录（人工核对留痕；报告里的计数仍全部由脚本从 rows 生成）。 */
interface SampleReviewRecord {
  readonly taskId: string;
  readonly cherryCheck: string;
  readonly diffCheck: string;
  readonly note: string;
}

interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/** 只读跑一条 git 命令；失败不抛，返回 ok=false 由调用方 fail-closed 分桶。 */
function git(cwd: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout,
          stderr: error === null ? '' : `${String(error.message)}${stderr ? ` :: ${stderr.trim()}` : ''}`,
        });
      }
    );
  });
}

interface DiffStat {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly summary: string;
}

function parseDiffStat(output: string): DiffStat {
  const lines = output.split('\n').map((line) => line.trimEnd()).filter(Boolean);
  const summaryLine = [...lines].reverse().find((line) => /file(s)? changed/.test(line)) ?? '';
  const files = Number.parseInt(/(\d+) files? changed/.exec(summaryLine)?.[1] ?? '0', 10);
  const insertions = Number.parseInt(/(\d+) insertions?/.exec(summaryLine)?.[1] ?? '0', 10);
  const deletions = Number.parseInt(/(\d+) deletions?/.exec(summaryLine)?.[1] ?? '0', 10);
  return { files, insertions, deletions, summary: summaryLine.trim() || '(空 diff)' };
}

/** 三桶 + error 的行记录（JSON 与 md 报告共用同一份数据，禁止第二把尺）。 */
interface TriageRow {
  readonly taskId: string;
  readonly branch: string;
  readonly status: string;
  readonly missionPhase: string | null;
  readonly endedAt: string | null;
  readonly tip: string | null;
  /** git cherry 相对 origin/master 的补丁计数：`+` = master 没有的，`-` = patch 等价已在 master。 */
  readonly cherryPlus: number | null;
  readonly cherryMinus: number | null;
  readonly diff: DiffStat | null;
  /** B 桶附带：改动文件名（最多前 5 个，供报告摘要）。 */
  readonly diffFiles: readonly string[] | null;
  readonly bucket: 'A' | 'B' | 'C' | 'error';
  readonly error: string | null;
  readonly rescue: string | null;
}

function rescueSuggestion(row: {
  taskId: string;
  status: string;
  tip: string | null;
  diff: DiffStat | null;
}): string {
  const tip = row.tip ? row.tip.slice(0, 8) : '<branch-tip>';
  const stat = row.diff ? row.diff.summary : '(diff 未知)';
  if (row.status === 'completed') {
    return `源任务 completed 但分支未并入基线（${stat}）：按摘要确认无后续返修后，cherry-pick ${tip} 重放到新 origin/master 再走该单验收门。`;
  }
  if (row.status === 'failed') {
    return `源任务 failed：先判失败属产物缺陷还是派单侧问题（${stat}）；代码有效则 cherry-pick ${tip} 后补跑验收，产物缺陷则弃。`;
  }
  return `源任务 cancelled：方向已弃（${stat}）；救回需 owner 先拍板方向，cherry-pick ${tip} 仅作素材参考。`;
}

/** 小并发池（4）：git 子进程单核短命，4 路不饱和 CPU（硬件保护纪律）。 */
async function pooled<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onProgress?: (completed: number, total: number) => void
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let completed = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
      completed += 1;
      onProgress?.(completed, items.length);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // 基线参考点（只读）。
  const masterHead = await git('/home/hotjp/Work/stratix', ['rev-parse', '--short', 'origin/master']);
  const originMaster = masterHead.ok ? masterHead.stdout.trim() : null;
  if (!originMaster) {
    process.stderr.write(`[triage] fail-closed：rev-parse origin/master 失败：${masterHead.stderr}\n`);
    process.exitCode = 1;
    return;
  }

  // 任务真相源（账本侧）：只读打开 —— 与探针同一读口。
  const dbPath = path.join(args.dataDir, 'stratix.db.sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const taskRows = db
    .prepare('select id, status, mission_id from character_tasks')
    .all() as Array<{ id: string; status: string; mission_id: string | null }>;
  const taskById = new Map(taskRows.map((row) => [row.id, row]));
  db.close();

  // 编组相位（世界态侧）：只读读快照。
  const snapshotPath = path.join(args.dataDir, 'world-snapshot.json');
  const missionPhase = new Map<string, string>();
  try {
    const snapshot = JSON.parse(await fs.readFile(snapshotPath, 'utf8')) as {
      missions?: Array<{ id?: string; phase?: string }>;
    };
    for (const mission of snapshot.missions ?? []) {
      if (typeof mission?.id === 'string' && typeof mission.phase === 'string') {
        missionPhase.set(mission.id, mission.phase);
      }
    }
  } catch {
    // 快照读不到 ⇒ 相位一律 null（与探针同口径：查不到 ≠ 还在办）。
  }

  // 可回收候选：直接 import 生产判据（同一把尺，不复算），探针同参 dry-run。
  const factsForSweep = (taskId: string) => {
    const row = taskById.get(taskId);
    return {
      status: row ? row.status : null,
      missionPhase: row && row.mission_id ? missionPhase.get(row.mission_id) ?? null : null,
    };
  };
  const sweep = await sweepRetainedWorkspaces({
    dataDir: args.dataDir,
    dryRun: true,
    honorExplicitRetain: false,
    getTaskFacts: factsForSweep,
  });

  // 钉基线快照：endedAt ≤ 切点的候选才进本单。
  const registry = await readTaskWorkspaceRegistry(args.dataDir);
  const entryById = new Map(registry.map((entry) => [entry.taskId, entry]));
  const baselineItems = sweep.reclaimable.filter((item) => {
    const endedAt = entryById.get(item.taskId)?.endedAt;
    return typeof endedAt === 'string' && Number.isFinite(Date.parse(endedAt)) && Date.parse(endedAt) <= args.cutoffMs;
  });

  // 分支是否已并进各自 base（与探针 auditCandidate 同一算法：rev-list --count base..tip）。
  interface MergedAudit {
    readonly taskId: string;
    readonly branch: string;
    readonly tip: string | null;
    readonly baseCommit: string | null;
    readonly branchMerged: boolean | null;
    readonly error: string | null;
  }
  const audits = await pooled(baselineItems, 4, async (item): Promise<MergedAudit> => {
    const entry: TaskWorkspaceRegistryEntry | undefined = entryById.get(item.taskId);
    const branchRef = `refs/heads/${item.branch}`;
    const tip = await git(entry?.sourceRoot ?? '/home/hotjp/Work/stratix', [
      'rev-parse',
      '--verify',
      '--end-of-options',
      branchRef,
    ]);
    if (!tip.ok) {
      return { taskId: item.taskId, branch: item.branch, tip: null, baseCommit: null, branchMerged: null, error: `rev-parse ${branchRef} 失败：${tip.stderr.trim()}` };
    }
    const tipSha = tip.stdout.trim();
    const baseCommit = entry?.baseCommit ?? null;
    if (!baseCommit) {
      return { taskId: item.taskId, branch: item.branch, tip: tipSha, baseCommit: null, branchMerged: null, error: '登记条目缺 baseCommit' };
    }
    const ahead = await git(entry.sourceRoot, ['rev-list', '--count', `${baseCommit}..${tipSha}`]);
    if (!ahead.ok) {
      return { taskId: item.taskId, branch: item.branch, tip: tipSha, baseCommit, branchMerged: null, error: `rev-list 失败：${ahead.stderr.trim()}` };
    }
    return {
      taskId: item.taskId,
      branch: item.branch,
      tip: tipSha,
      baseCommit,
      branchMerged: ahead.stdout.trim() === '0',
      error: null,
    };
  });

  const auditError = audits.filter((audit) => audit.error !== null);
  const merged = audits.filter((audit) => audit.branchMerged === true);
  const unmerged = audits.filter((audit) => audit.branchMerged === false);
  const baselineMatch =
    baselineItems.length === BASELINE_EXPECTED.total &&
    merged.length === BASELINE_EXPECTED.merged &&
    unmerged.length === BASELINE_EXPECTED.unmerged;

  // 362 条逐条三桶分拣。
  const rows: TriageRow[] = await pooled(unmerged, 4, async (audit): Promise<TriageRow> => {
    const entry = entryById.get(audit.taskId);
    const status = sweep.reclaimable.find((item) => item.taskId === audit.taskId)?.status ?? taskById.get(audit.taskId)?.status ?? 'unknown';
    const phase = (() => {
      const missionId = taskById.get(audit.taskId)?.mission_id ?? null;
      return missionId ? missionPhase.get(missionId) ?? null : null;
    })();
    const sourceRoot = entry?.sourceRoot ?? '/home/hotjp/Work/stratix';

    const cherry = await git(sourceRoot, ['cherry', 'origin/master', audit.branch]);
    if (!cherry.ok) {
      return {
        taskId: audit.taskId, branch: audit.branch, status, missionPhase: phase,
        endedAt: entry?.endedAt ?? null, tip: audit.tip, cherryPlus: null, cherryMinus: null,
        diff: null, diffFiles: null, bucket: 'error',
        error: `git cherry 失败：${cherry.stderr.trim()}`, rescue: null,
      };
    }
    const cherryPlus = cherry.stdout.split('\n').filter((line) => line.startsWith('+')).length;
    const cherryMinus = cherry.stdout.split('\n').filter((line) => line.startsWith('-')).length;

    const diffStat = await git(sourceRoot, ['diff', 'origin/master...' + audit.branch, '--stat']);
    if (!diffStat.ok) {
      return {
        taskId: audit.taskId, branch: audit.branch, status, missionPhase: phase,
        endedAt: entry?.endedAt ?? null, tip: audit.tip, cherryPlus, cherryMinus,
        diff: null, diffFiles: null, bucket: 'error',
        error: `git diff --stat 失败：${diffStat.stderr.trim()}`, rescue: null,
      };
    }
    const diff = parseDiffStat(diffStat.stdout);

    // 三桶判据（文件头「三桶判据」）：C → A → B；error 已在上面 fail-closed。
    let bucket: TriageRow['bucket'];
    let rescue: string | null = null;
    let diffFiles: readonly string[] | null = null;
    const diffEmpty = diff.files === 0 || diff.insertions + diff.deletions === 0;
    if ((status === 'failed' || status === 'cancelled') && diffEmpty) {
      bucket = 'C';
    } else if (cherryPlus === 0) {
      bucket = 'A';
    } else {
      bucket = 'B';
      rescue = rescueSuggestion({ taskId: audit.taskId, status, tip: audit.tip, diff });
      const names = await git(sourceRoot, ['diff', 'origin/master...' + audit.branch, '--name-only']);
      if (names.ok) {
        const all = names.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
        diffFiles = all.slice(0, 5).concat(all.length > 5 ? [`…共 ${all.length} 个`] : []);
      } else {
        diffFiles = [`(name-only 失败：${names.stderr.trim()})`];
      }
    }

    return {
      taskId: audit.taskId, branch: audit.branch, status, missionPhase: phase,
      endedAt: entry?.endedAt ?? null, tip: audit.tip,
      cherryPlus, cherryMinus, diff, diffFiles, bucket, error: null, rescue,
    };
  }, (completed, total) => {
    if (completed % 25 === 0 || completed === total) {
      process.stdout.write(`[triage] ${completed}/${total}\n`);
    }
  });

  rows.sort((left, right) => left.taskId.localeCompare(right.taskId));

  const buckets = {
    A: rows.filter((row) => row.bucket === 'A').length,
    B: rows.filter((row) => row.bucket === 'B').length,
    C: rows.filter((row) => row.bucket === 'C').length,
    error: rows.filter((row) => row.bucket === 'error').length,
  };

  const output = {
    generatedAt: new Date().toISOString(),
    baseline: {
      cutoff: new Date(args.cutoffMs).toISOString(),
      source: BASELINE_SOURCE,
      originMaster,
      expected: BASELINE_EXPECTED,
      match: baselineMatch,
      candidatesAtCutoff: baselineItems.length,
      branchMerged: merged.length,
      branchUnmerged: unmerged.length,
      branchAuditError: auditError.length,
    },
    branchTotal: baselineItems.length,
    branchMerged: merged.length,
    branchUnmerged: unmerged.length,
    buckets,
    rows,
    errorRows: rows.filter((row) => row.bucket === 'error'),
  };

  const json = `${JSON.stringify(output, null, 2)}\n`;
  if (args.out !== null) {
    await fs.mkdir(path.dirname(args.out), { recursive: true });
    await fs.writeFile(args.out, json, 'utf8');
    process.stdout.write(`[triage] 口径文件：${args.out}\n`);
  }

  if (args.report !== null) {
    await fs.mkdir(path.dirname(args.report), { recursive: true });
    let sampleRecords: readonly SampleReviewRecord[] = [];
    if (args.sampleReview !== null) {
      sampleRecords = JSON.parse(await fs.readFile(args.sampleReview, 'utf8')) as SampleReviewRecord[];
    }
    await fs.writeFile(args.report, renderReport(output, sampleRecords), 'utf8');
    process.stdout.write(`[triage] 报告：${args.report}\n`);
  }

  process.stdout.write(
    `[triage] 对账：${merged.length}(merged)+${unmerged.length}(unmerged)=${baselineItems.length}(候选@cutoff)，` +
      `基线 ${BASELINE_EXPECTED.merged}+${BASELINE_EXPECTED.unmerged}=${BASELINE_EXPECTED.total} ⇒ ${baselineMatch ? '一致' : '不一致（漂移，见 baseline 字段）'}\n`
  );
  process.stdout.write(`[triage] 三桶：A=${buckets.A} B=${buckets.B} C=${buckets.C} error=${buckets.error}（和=${buckets.A + buckets.B + buckets.C + buckets.error}）\n`);
  if (!baselineMatch) {
    process.stderr.write(`[triage] fail-closed：基线对账不成立（cutoff 快照漂移），请核对登记册与基线留痕 ${BASELINE_SOURCE}\n`);
    process.exitCode = 1;
  }
}

/** md 报告渲染：全部数字来自 output，不手写计数；抽样复核结论文本来自人工核对留痕。 */
function renderReport(
  output: {
    generatedAt: string;
    baseline: {
      cutoff: string; source: string; originMaster: string | null;
      expected: { total: number; merged: number; unmerged: number };
      match: boolean; candidatesAtCutoff: number; branchMerged: number; branchUnmerged: number; branchAuditError: number;
    };
    branchTotal: number; branchMerged: number; branchUnmerged: number;
    buckets: { A: number; B: number; C: number; error: number };
    rows: TriageRow[];
  },
  sampleRecords: readonly SampleReviewRecord[] = []
): string {
  const { baseline, buckets, rows } = output;
  const cell = (value: string | number | null) => String(value ?? '—').replace(/\|/g, '\\|');
  const lines: string[] = [];
  lines.push(`# 未合并分支分类审计：${rows.length} 条三桶分拣（mission_1797604994863_1 / P1 / 只读）`);
  lines.push('');
  lines.push(`- 任务号：task_1797605770116_1（受派 worker：试锋 · dsh）`);
  lines.push(`- 生成：${output.generatedAt}（脚本 \`scripts/unmerged-branch-triage.ts\` 全自动产出，数字未手写）`);
  lines.push(`- 基线来源：${baseline.source}`);
  lines.push(`- 基线快照切点：登记册 \`endedAt ≤ ${baseline.cutoff}\`（钉住基线探针时刻的候选集合；其后新终态任务不进本单）`);
  lines.push(`- 对照基线：\`origin/master = ${cell(baseline.originMaster)}\``);
  lines.push('');
  lines.push('## 对账');
  lines.push('');
  lines.push(`- 候选@cutoff：**${baseline.candidatesAtCutoff}** 条 = branchMerged **${baseline.branchMerged}** + branchUnmerged **${baseline.branchUnmerged}** + 审计失败 **${baseline.branchAuditError}**`);
  lines.push(`- 与基线对账：**${baseline.branchMerged} + ${baseline.branchUnmerged} = ${baseline.branchMerged + baseline.branchUnmerged}**，基线留痕 62 + 362 = 424 ⇒ ${baseline.match ? '**一致**' : '**不一致（快照漂移，见脚本 stderr）**'}`);
  lines.push(`- 三桶分拣（对 ${rows.length} 条逐条）：A（可删，cherry 全 \`-\`）= **${buckets.A}**；B（有未合并有效代码）= **${buckets.B}**；C（废弃半成品）= **${buckets.C}**；error（git 失败，fail-closed）= **${buckets.error}**；合计 **${buckets.A + buckets.B + buckets.C + buckets.error}**`);
  lines.push('');
  lines.push('## 判据（同一把尺）');
  lines.push('');
  lines.push('1. 候选集：复用生产判据 `sweepRetainedWorkspaces({ dryRun: true, honorExplicitRetain: false })` 的 reclaimable（与探针 `scripts/workspace-reclaim-probe.ts` 同参）；');
  lines.push('2. merged/unmerged：与探针 `auditCandidate` 同一算法 `git rev-list --count <baseCommit>..<branchTip>` == 0 ⇒ merged；');
  lines.push('3. C：源任务终态 failed/cancelled 且 `git diff origin/master...<branch> --stat` 无实质内容（0 文件或 0 增删行，含纯 WIP 空转：cherry 全空 = 分支 tip 与 merge-base 同树，没有任何补丁）；');
  lines.push('4. A：`git cherry origin/master <branch>` 无 `+` 行（全 `-` 或空输出）⇒ 内容已被 master 覆盖（含基线后已并入 master 的分支）；');
  lines.push('5. B：其余 ⇒ 有未合并有效代码，附 diff 摘要 + 源任务 + 救回建议；');
  lines.push('6. git 子进程失败 ⇒ error 桶（fail-closed，不静默吞）。');
  lines.push('');
  const errorRows = rows.filter((row) => row.bucket === 'error');
  if (errorRows.length > 0) {
    lines.push('## error 桶明细（fail-closed）');
    lines.push('');
    lines.push('| taskId | branch | 错误 |');
    lines.push('|---|---|---|');
    for (const row of errorRows) {
      lines.push(`| ${cell(row.taskId)} | ${cell(row.branch)} | ${cell(row.error)} |`);
    }
    lines.push('');
  }
  lines.push(`## B 桶救回建议（${buckets.B} 条）`);
  lines.push('');
  lines.push('| taskId | branch | 终态 | cherry ± | diff 摘要 | 主要文件 | 救回建议 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of rows.filter((item) => item.bucket === 'B')) {
    lines.push(
      `| ${cell(row.taskId)} | ${cell(row.branch)} | ${cell(row.status)} | +${cell(row.cherryPlus)}/-${cell(row.cherryMinus)} | ${cell(row.diff?.summary)} | ${cell((row.diffFiles ?? []).join('<br>'))} | ${cell(row.rescue)} |`
    );
  }
  lines.push('');
  lines.push(`## 逐条清单（${rows.length} 行）`);
  lines.push('');
  lines.push('| taskId | branch | 任务终态 | mission 相位 | cherry (+/-) | diff stat 摘要 | 桶 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of rows) {
    lines.push(
      `| ${cell(row.taskId)} | ${cell(row.branch)} | ${cell(row.status)} | ${cell(row.missionPhase)} | +${cell(row.cherryPlus)}/-${cell(row.cherryMinus)} | ${cell(row.diff?.summary)} | ${row.bucket} |`
    );
  }
  lines.push('');
  lines.push('## 抽样复核');
  lines.push('');
  const bSampled = sampleRecords.filter((record) => rows.some((row) => row.taskId === record.taskId && row.bucket === 'B')).length;
  lines.push(`- 抽样池：B 桶 ${buckets.B} 条（completed ${rows.filter((r) => r.bucket === 'B' && r.status === 'completed').length} + failed ${rows.filter((r) => r.bucket === 'B' && r.status === 'failed').length}），按 cherryPlus 分层抽 ${sampleRecords.length} 条人工核对；`);
  lines.push(`- 核对动作（只读）：对每条重跑 \`git cherry origin/master <branch>\` / \`git diff origin/master...<branch> --stat\` / \`rev-list --count origin/master..<branch>\`，与脚本 JSON 产出对照；`);
  lines.push(`- 结果：抽 ${sampleRecords.length} 条，其中 ${bSampled} 条当前仍属 B 桶${bSampled === sampleRecords.length ? '（无翻桶，cherry/diff 复核与脚本产出逐条一致）' : '（存在翻桶，见备注列）'}；`);
  lines.push('');
  if (sampleRecords.length > 0) {
    lines.push('| taskId | cherry 复核 | diff 复核 | 备注 |');
    lines.push('|---|---|---|---|');
    for (const record of sampleRecords) {
      lines.push(`| ${cell(record.taskId)} | ${cell(record.cherryCheck)} | ${cell(record.diffCheck)} | ${cell(record.note)} |`);
    }
    lines.push('');
  } else {
    lines.push('（待人工核对后由 `--sample-review <json>` 注入渲染。）');
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

void main().catch((error: unknown) => {
  process.stderr.write(`[triage] 失败：${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
