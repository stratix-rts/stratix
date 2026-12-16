/**
 * 文件职责：**保留工作区（retained workspace）终态回收**的单测 ——
 *   验 SPEC 的四条硬约束（mission_1797351213308_80）：
 *     ① 终态 + 证据已落盘 ⇒ 回收工作区目录；
 *     ② 在制（非终态）⇒ 跳过，目录与登记不动；
 *     ③ 证据缺失 / 为空 ⇒ 跳过（先留证后清理的顺序不可倒）；
 *     ④ 回收后**分支与登记记录仍在**（只删目录，账本 / 分支 / 任务产物全保留）；
 *   外加：显式保留 / 编组未收口 / 静默期 / 幂等 / dry-run / 审计行。
 *   增补（@since task_1797379937955_10 · mission_1797319022742_111）：
 *     ⑤ **分支判据**（SPEC ④）：分支已并进集成分支线 **或** 没有独有提交 ⇒ 候选；
 *        有未合并的独有提交 ⇒ 跳过（保分支、保工作区）；判不出来 ⇒ 保守跳过；
 *     ⑥ **审计完整性**：回收记释放字节、跳过记原因；dry-run 不写审计。
 * 输入：真 git 仓库 + 真 worktree（临时目录），不 mock git、不 mock 登记处。
 * 输出：断言失败即红。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  ledgerWorkspaceClaimed,
  readWorkspaceLedger,
} from '../../../app/services/workspace-lifecycle-ledger-node';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../../../app/services/task-workspace-lifecycle-node';
import { createStore } from '../../../core/store';

import { bootStratixService } from '../boot';
import {
  decideRetainedWorkspaceReclaim,
  sweepRetainedWorkspaces,
  workspaceReclaimAuditPath,
  type RetainedWorkspaceReclaimFacts,
} from '../retained-workspace-reclaim';

const NOW = Date.parse('2026-12-16T00:00:00.000Z');
const temps: string[] = [];
let dataDir: string;
let repo: string;

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

async function makeRepo(): Promise<string> {
  const directory = await tempDir('stratix-reclaim-repo-');
  // `-b master`：集成分支线（回收判据里的「已并进主线」）要有一条确定的分支可查。
  await git(directory, ['init', '-q', '-b', 'master']);
  await git(directory, ['config', 'user.name', 'Reclaim Test']);
  await git(directory, ['config', 'user.email', 'reclaim-test@example.invalid']);
  await fs.writeFile(path.join(directory, 'tracked.txt'), 'base\n', 'utf8');
  await git(directory, ['add', 'tracked.txt']);
  await git(directory, ['commit', '-q', '-m', 'base']);
  return directory;
}

/** 在登记处里放一条保留态条目（目录已建好：真 worktree）。 */
async function seedRetainedWorkspace(
  taskId: string,
  patch: Partial<TaskWorkspaceRegistryEntry> = {},
  startPoint = 'HEAD'
): Promise<TaskWorkspaceRegistryEntry> {
  const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
  const branch = `autopilot/${taskId}`;
  await git(repo, ['worktree', 'add', '-q', '-b', branch, directory, startPoint]);
  const baseCommit = await git(repo, ['rev-parse', startPoint]);
  // headCommit = 工作区的最终提交（分支判据看它；任务分支合并后会被删掉，headCommit 还在）。
  const headCommit = await git(repo, ['rev-parse', branch]);
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot: repo,
    directory,
    branch,
    baseRef: 'HEAD',
    baseCommit,
    headCommit,
    retainRequested: true,
    state: 'retained',
    createdAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
    endedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
    outcome: 'completed',
    artifactDirectory: path.join(dataDir, 'task-artifacts', taskId),
    ...patch,
  };
  const registry = await readTaskWorkspaceRegistry(dataDir);
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: [...registry, entry] }, null, 2)}\n`,
    'utf8',
  );
  await ledgerWorkspaceClaimed(
    dataDir,
    { taskId, path: directory, branch, baseCommit },
    () => undefined,
  );
  return entry;
}

/** 证据落盘（task-artifacts/<taskId>/ 下有文件）。 */
async function seedEvidence(taskId: string, name = 'workspace.diff'): Promise<string> {
  const directory = path.join(dataDir, 'task-artifacts', taskId);
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, name);
  await fs.writeFile(target, 'diff --git a/x b/x\n', 'utf8');
  return directory;
}

/** 改登记条目（模拟收尾后登记处记下的最终提交变化）。 */
async function patchRegistryEntry(
  taskId: string,
  patch: Partial<TaskWorkspaceRegistryEntry>
): Promise<void> {
  const registry = await readTaskWorkspaceRegistry(dataDir);
  const tasks = registry.map((item) => (item.taskId === taskId ? { ...item, ...patch } : item));
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`,
    'utf8',
  );
}

function facts(
  patch: Partial<RetainedWorkspaceReclaimFacts> = {}
): RetainedWorkspaceReclaimFacts {
  return {
    registryState: 'retained',
    taskStatus: 'completed',
    retainExplicit: false,
    honorExplicitRetain: true,
    missionPhase: null,
    settledAt: NOW - 2 * 60 * 60 * 1000,
    now: NOW,
    graceMs: 0,
    directoryExists: true,
    directoryManaged: true,
    evidenceExists: true,
    // 分支判据的缺省事实 = 「已并进集成分支线」⇒ 候选（分支判据的专门用例见下方 describe）。
    branchMerged: true,
    branchUniqueCommits: false,
    ...patch,
  };
}

beforeEach(async () => {
  dataDir = await tempDir('stratix-reclaim-data-');
  repo = await makeRepo();
});

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('保留工作区回收 · 判据（纯函数）', () => {
  it('终态 + 证据齐 ⇒ 判为回收', () => {
    expect(decideRetainedWorkspaceReclaim(facts())).toEqual({
      action: 'reclaim_workspace',
      reason: 'terminal_and_evidence_on_disk',
    });
  });

  it.each(['running', 'queued', 'awaiting_approval'])('在制 %s ⇒ 跳过', (status) => {
    expect(decideRetainedWorkspaceReclaim(facts({ taskStatus: status }))).toMatchObject({
      action: 'skip',
      reason: 'task_not_terminal',
    });
  });

  it('任务查不到 ⇒ 跳过（不凭登记处的 outcome 猜终态）', () => {
    expect(decideRetainedWorkspaceReclaim(facts({ taskStatus: null }))).toMatchObject({
      action: 'skip',
      reason: 'task_not_found',
    });
  });

  it('证据未落盘 ⇒ 跳过', () => {
    expect(decideRetainedWorkspaceReclaim(facts({ evidenceExists: false }))).toMatchObject({
      action: 'skip',
      reason: 'evidence_missing',
    });
  });

  it('显式保留 ⇒ 跳过；编组未收口 ⇒ 跳过；静默期内 ⇒ 跳过', () => {
    expect(decideRetainedWorkspaceReclaim(facts({ retainExplicit: true }))).toMatchObject({
      action: 'skip',
      reason: 'retain_explicit',
    });
    // 关掉「认显式保留」这条既有契约 ⇒ 显式保留的也按「终态 + 证据齐」回收。
    expect(
      decideRetainedWorkspaceReclaim(facts({ retainExplicit: true, honorExplicitRetain: false }))
    ).toMatchObject({ action: 'reclaim_workspace' });
    expect(decideRetainedWorkspaceReclaim(facts({ missionPhase: 'awaiting_review' }))).toMatchObject({
      action: 'skip',
      reason: 'mission_not_wrapped_up',
    });
    expect(
      decideRetainedWorkspaceReclaim(facts({ settledAt: NOW - 1000, graceMs: 60_000 }))
    ).toMatchObject({ action: 'skip', reason: 'not_settled_yet' });
  });

  it('目录形状不合规 ⇒ 拒绝删除；登记态不是保留 ⇒ 不在回收范围', () => {
    expect(decideRetainedWorkspaceReclaim(facts({ directoryManaged: false }))).toMatchObject({
      action: 'skip',
      reason: 'unsafe_directory',
    });
    expect(decideRetainedWorkspaceReclaim(facts({ registryState: 'active' }))).toMatchObject({
      action: 'skip',
      reason: 'workspace_not_retained',
    });
  });

  // SPEC ④（@since task_1797379937955_10）：分支判据。
  it('分支有未合并的独有提交 ⇒ 跳过（保分支、保工作区）', () => {
    expect(
      decideRetainedWorkspaceReclaim(facts({ branchMerged: false, branchUniqueCommits: true }))
    ).toMatchObject({ action: 'skip', reason: 'branch_not_merged' });
  });

  it('分支已并进集成分支线 ⇒ 判为回收（哪怕它有独有提交 —— 已被主线吸收）', () => {
    expect(
      decideRetainedWorkspaceReclaim(facts({ branchMerged: true, branchUniqueCommits: true }))
    ).toMatchObject({ action: 'reclaim_workspace', reason: 'terminal_and_evidence_on_disk' });
  });

  it('分支没有独有提交（工作区没留下提交）⇒ 判为回收', () => {
    expect(
      decideRetainedWorkspaceReclaim(facts({ branchMerged: false, branchUniqueCommits: false }))
    ).toMatchObject({ action: 'reclaim_workspace', reason: 'terminal_and_evidence_on_disk' });
  });

  it('合并与否判不出来 ⇒ 保守跳过（不猜）', () => {
    expect(
      decideRetainedWorkspaceReclaim(facts({ branchMerged: null, branchUniqueCommits: null }))
    ).toMatchObject({ action: 'skip', reason: 'branch_not_merged' });
  });
});

describe('保留工作区回收 · 一轮清扫', () => {
  it('终态 + 证据齐 ⇒ 回收目录；分支、登记记录、任务产物仍在；审计留痕', async () => {
    const entry = await seedRetainedWorkspace('task_done');
    const evidenceDirectory = await seedEvidence('task_done');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.mode).toBe('execute');
    expect(report.reclaimed).toEqual([expect.objectContaining({
      taskId: 'task_done',
      reason: 'terminal_and_evidence_on_disk',
      executed: true,
    })]);
    // 目录没了
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 分支还在（回收只删目录）
    await expect(git(repo, ['rev-parse', '--verify', `refs/heads/${entry.branch}`])).resolves.toBeTruthy();
    // 登记记录还在（只把状态迁成 reclaimed）
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_done')).toMatchObject({
      state: 'reclaimed',
      branch: entry.branch,
      directory: entry.directory,
    });
    // 任务产物（证据）还在
    await expect(fs.readFile(path.join(evidenceDirectory, 'workspace.diff'), 'utf8')).resolves.toContain('diff');
    // 工作区生命周期账本记了 destroyed
    const ledger = await readWorkspaceLedger(dataDir);
    expect(ledger.find((item) => item.taskId === 'task_done')).toMatchObject({ state: 'destroyed' });
    // 审计行：回收了哪些目录、依据什么状态
    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).toContain('task_done');
    expect(audit).toContain(entry.directory);
    expect(audit).toContain('"taskStatus":"completed"');
  });

  it('在制 ⇒ 跳过：目录、登记、分支全不动，也没有回收审计行', async () => {
    const entry = await seedRetainedWorkspace('task_running');
    await seedEvidence('task_running');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'running', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([]);
    expect(report.skipped).toEqual([expect.objectContaining({
      taskId: 'task_running',
      reason: 'task_not_terminal',
    })]);
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
    // 没有「回收」审计行（一个字节都没删）。
    // @since task_1797379937955_10：跳过的条目**也**留审计（SPEC 要求「跳过原因」可查）
    //   ⇒ 这里改成断言「没有回收行、只有跳过行」，不是把断言放宽。
    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).not.toContain('reclaim_workspace');
    expect(audit).toContain('task_not_terminal');
  });

  it('证据目录缺失 ⇒ 跳过（先留证后清理）', async () => {
    const entry = await seedRetainedWorkspace('task_no_evidence');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'failed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([]);
    expect(report.skipped).toEqual([expect.objectContaining({
      taskId: 'task_no_evidence',
      reason: 'evidence_missing',
    })]);
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
  });

  it('证据目录为空（只有空子目录）⇒ 跳过', async () => {
    const entry = await seedRetainedWorkspace('task_empty_evidence');
    await fs.mkdir(path.join(dataDir, 'task-artifacts', 'task_empty_evidence', 'gates'), {
      recursive: true,
    });

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.skipped).toEqual([expect.objectContaining({
      taskId: 'task_empty_evidence',
      reason: 'evidence_missing',
    })]);
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
  });

  it('显式保留 / 编组未收口 / 静默期内 ⇒ 跳过', async () => {
    const explicit = await seedRetainedWorkspace('task_explicit', { retainExplicit: true });
    const missionTask = await seedRetainedWorkspace('task_mission');
    const fresh = await seedRetainedWorkspace('task_fresh', {
      endedAt: new Date(NOW - 60_000).toISOString(),
    });
    for (const taskId of ['task_explicit', 'task_mission', 'task_fresh']) await seedEvidence(taskId);

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: (taskId) => ({
        status: 'completed',
        missionPhase: taskId === 'task_mission' ? 'awaiting_review' : null,
      }),
      now: () => NOW,
      graceMs: 30 * 60 * 1000,
    });

    expect(report.reclaimed).toEqual([]);
    expect(report.skipped.map((item) => [item.taskId, item.reason])).toEqual(expect.arrayContaining([
      ['task_explicit', 'retain_explicit'],
      ['task_fresh', 'not_settled_yet'],
      ['task_mission', 'mission_not_wrapped_up'],
    ]));
    for (const entry of [explicit, missionTask, fresh]) {
      await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    }
  });

  it('honorExplicitRetain=false ⇒ 显式保留的工作区也回收（运维口径开关）', async () => {
    const entry = await seedRetainedWorkspace('task_explicit_soft', { retainExplicit: true });
    await seedEvidence('task_explicit_soft');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      honorExplicitRetain: false,
    });

    expect(report.reclaimed).toEqual([expect.objectContaining({ taskId: 'task_explicit_soft' })]);
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('幂等：第二轮没有可回收的（登记态已迁 reclaimed），也不会重复删', async () => {
    await seedRetainedWorkspace('task_twice');
    await seedEvidence('task_twice');
    const input = {
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    };

    const first = await sweepRetainedWorkspaces(input);
    const second = await sweepRetainedWorkspaces(input);

    expect(first.reclaimed).toHaveLength(1);
    expect(second.reclaimed).toEqual([]);
    expect(second.scanned).toBe(0);
  });

  it('dry-run：只列清单，一个字节都不删', async () => {
    const entry = await seedRetainedWorkspace('task_dry');
    await seedEvidence('task_dry');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      dryRun: true,
    });

    expect(report.mode).toBe('dry-run');
    expect(report.reclaimable).toEqual([expect.objectContaining({ taskId: 'task_dry' })]);
    expect(report.reclaimed).toEqual([]);
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
  });

  it('单轮上限：超出的留给下一轮（机制可反复跑）', async () => {
    for (const taskId of ['task_a', 'task_b', 'task_c']) {
      await seedRetainedWorkspace(taskId);
      await seedEvidence(taskId);
    }

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      limit: 2,
    });

    expect(report.reclaimed).toHaveLength(2);
    expect(report.skipped.filter((item) => item.reason === 'limit_reached')).toHaveLength(1);
  });
});

describe('保留工作区回收 · 分支判据（SPEC ④ · @since task_1797379937955_10）', () => {
  it('分支有未合并的独有提交 ⇒ 跳过：目录、分支、登记全不动，审计写明原因', async () => {
    const entry = await seedRetainedWorkspace('task_unmerged');
    await seedEvidence('task_unmerged');
    // 在工作区里提交一次：这些提交只活在这个分支上（没并进 master）。
    await fs.writeFile(path.join(entry.directory, 'feature.txt'), 'wip\n', 'utf8');
    await git(entry.directory, ['add', 'feature.txt']);
    await git(entry.directory, ['commit', '-q', '-m', 'wip']);
    const head = await git(entry.directory, ['rev-parse', 'HEAD']);
    await patchRegistryEntry('task_unmerged', { headCommit: head });

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([]);
    expect(report.skipped).toEqual([expect.objectContaining({
      taskId: 'task_unmerged',
      reason: 'branch_not_merged',
      branchMerged: false,
      branchUniqueCommits: true,
    })]);
    // 目录、分支、登记记录全在（保分支，也保工作区）。
    await expect(fs.stat(entry.directory)).resolves.toBeTruthy();
    await expect(git(repo, ['rev-parse', '--verify', `refs/heads/${entry.branch}`])).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');
    // 审计写明跳过原因。
    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).toContain('branch_not_merged');
    expect(audit).toContain('task_unmerged');
  });

  it('分支已并进集成分支线 ⇒ 回收（工作区没了；分支与登记记录仍在）', async () => {
    const entry = await seedRetainedWorkspace('task_merged');
    await seedEvidence('task_merged');
    await fs.writeFile(path.join(entry.directory, 'feature.txt'), 'done\n', 'utf8');
    await git(entry.directory, ['add', 'feature.txt']);
    await git(entry.directory, ['commit', '-q', '-m', 'done']);
    const head = await git(entry.directory, ['rev-parse', 'HEAD']);
    await patchRegistryEntry('task_merged', { headCommit: head });
    // 并进集成分支线（master）。
    await git(repo, ['merge', '--no-ff', '-q', entry.branch]);

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([expect.objectContaining({
      taskId: 'task_merged',
      reason: 'terminal_and_evidence_on_disk',
      branchMerged: true,
      executed: true,
    })]);
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(git(repo, ['rev-parse', '--verify', `refs/heads/${entry.branch}`])).resolves.toBeTruthy();
    expect((await readTaskWorkspaceRegistry(dataDir))[0]).toMatchObject({
      taskId: 'task_merged',
      state: 'reclaimed',
    });
  });

  it('分支没有独有提交（基于另一条未并入主线的分支、且自己没提交）⇒ 回收', async () => {
    // 造一条不在 master 上的旁支：任务分支基于它、但自己没提交。
    await git(repo, ['checkout', '-q', '-b', 'side']);
    await fs.writeFile(path.join(repo, 'side.txt'), 'side\n', 'utf8');
    await git(repo, ['add', 'side.txt']);
    await git(repo, ['commit', '-q', '-m', 'side']);
    await git(repo, ['checkout', '-q', 'master']);

    const entry = await seedRetainedWorkspace('task_side', {}, 'side');
    await seedEvidence('task_side');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([expect.objectContaining({
      taskId: 'task_side',
      branchMerged: false,
      branchUniqueCommits: false,
      executed: true,
    })]);
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('审计逐条留痕：回收记释放字节、跳过记原因', async () => {
    const done = await seedRetainedWorkspace('task_audit_done');
    await seedEvidence('task_audit_done');
    await fs.writeFile(path.join(done.directory, 'payload.bin'), Buffer.alloc(64 * 1024));
    await seedRetainedWorkspace('task_audit_skip');
    await seedEvidence('task_audit_skip');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: (taskId) => ({
        status: taskId === 'task_audit_skip' ? 'running' : 'completed',
        missionPhase: null,
      }),
      now: () => NOW,
    });

    expect(report.reclaimed).toHaveLength(1);
    const lines = (await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const reclaimedLine = lines.find((line) => line.taskId === 'task_audit_done');
    expect(reclaimedLine).toMatchObject({
      kind: 'reclaimed',
      action: 'reclaim_workspace',
      directory: done.directory,
    });
    expect(Number(reclaimedLine?.bytes)).toBeGreaterThan(64 * 1024);
    const skipLine = lines.find((line) => line.taskId === 'task_audit_skip');
    expect(skipLine).toMatchObject({
      kind: 'skip',
      action: 'skip',
      reason: 'task_not_terminal',
      directory: expect.any(String),
    });
  });

  it('dry-run 不写审计（预览是只读的）', async () => {
    const entry = await seedRetainedWorkspace('task_dry_audit');
    await seedEvidence('task_dry_audit');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      dryRun: true,
    });

    expect(report.reclaimable).toEqual([expect.objectContaining({ taskId: 'task_dry_audit' })]);
    await expect(fs.stat(workspaceReclaimAuditPath(dataDir))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('纯记账类跳过原因只进汇总行（不逐条写），可行动的原因逐条写', async () => {
    // 目录已经不在盘上（登记处还标着 retained）⇒ 纯记账类原因 workspace_missing。
    const gone = await seedRetainedWorkspace('task_gone');
    await fs.rm(gone.directory, { recursive: true, force: true });
    await seedEvidence('task_gone');
    // 在制 ⇒ 可行动的原因 task_not_terminal（逐条写）。
    const running = await seedRetainedWorkspace('task_running_audit');
    await seedEvidence('task_running_audit');

    await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: (taskId) => ({
        status: taskId === 'task_running_audit' ? 'running' : 'completed',
        missionPhase: null,
      }),
      now: () => NOW,
    });

    const lines = (await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8'))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    // 逐条行：只有可行动的那条。
    expect(lines.filter((line) => line.kind === 'skip').map((line) => line.taskId)).toEqual([
      'task_running_audit',
    ]);
    // 汇总行：两类原因都有计数。
    const summary = lines.find((line) => line.kind === 'summary');
    expect(summary).toMatchObject({
      scanned: 2,
      skipped: 2,
      skipReasons: { workspace_missing: 1, task_not_terminal: 1 },
    });
  });
});

describe('保留工作区回收 · 开机接线（产品路径）', () => {
  it('boot 那一轮回收真的把终态保留工作区收掉（不是只有模块、没有调用点）', async () => {
    // 收尾时刻用**真时钟**（boot 那一轮用的是真时钟，不用夹具时钟）。
    const settledAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const entry = await seedRetainedWorkspace('task_boot', {
      createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      endedAt: settledAt,
    });
    await seedEvidence('task_boot');
    const store = createStore({
      tasks: [{
        id: 'task_boot',
        characterId: 'ch_boot',
        prompt: '干活',
        status: 'completed',
        createdAt: NOW - 10_000,
        startedAt: NOW - 9_000,
        endedAt: NOW - 8_000,
        output: '',
      }],
    });

    const booted = bootStratixService({
      dataDir,
      store,
      detectAgents: false,
      logger: () => undefined,
      retainedWorkspaceReclaim: { intervalMs: 0, graceMs: 0 },
    });
    try {
      const report = await booted.workspaceReclaim;
      expect(report?.reclaimed).toEqual([expect.objectContaining({ taskId: 'task_boot' })]);
      await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(git(repo, ['rev-parse', '--verify', `refs/heads/${entry.branch}`])).resolves.toBeTruthy();
    } finally {
      booted.stop();
    }
  });
});
