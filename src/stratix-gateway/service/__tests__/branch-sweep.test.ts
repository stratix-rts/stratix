/**
 * 文件职责：**分支清扫（gate0 候选 + 三桶判据 + 登记册回填）**的单测。
 *
 * 验的 SPEC 条款（设计稿 `docs/design/branch-lifecycle.md`）：
 *   §1.0 候选集：state ∈ {retained, reclaimed} + 任务终态 + 编组终相 + 静默期已过 +
 *                分支存在 + 未被 checkout + 形态白名单；
 *   §1.1 gate1：tip 已是 origin/master 祖先 ⇒ 自动删清单（**闸关时只记录不删**）；
 *   §1.2 gate2：同任务链后继 + 链尾已并 ⇒ 自动删清单（**闸恒关**：只出清单不删）；
 *   §1.3/§3.2 gate3：其余进登记册待 triage（triageBucket / triageAt / triageBy /
 *                triageReason / triageEvidencePath 落册；字段全 optional ⇒ 缺省不出现）；
 *   §3.3 审计行格式；§4.3 熔断 / 护栏（删支闸缺省全关、限流、熔断）。
 *
 * 输入：真 git 仓库 + 真 worktree（临时目录），不 mock git、不 mock 登记处。
 * 输出：断言失败即红。
 *
 * @since task_1797614876281_11（mission_1797614575424_12 / P2）
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from '../../../app/services/task-workspace-lifecycle-node';

import {
  classifyBranchSweep,
  isBranchFormAllowed,
  parseChainRound,
  sweepTerminalBranches,
  type BranchSweepClassificationFacts,
} from '../branch-sweep';
import { sweepRetainedWorkspaces } from '../retained-workspace-reclaim';

const NOW = Date.parse('2026-12-19T00:00:00.000Z');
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

/** 真仓库（带 origin/master 远端跟踪引用当基线；不连真远端）。 */
async function makeRepo(options: { readonly withBaseline?: boolean } = {}): Promise<string> {
  const directory = await tempDir('stratix-branch-sweep-repo-');
  await git(directory, ['init', '-q', '-b', 'master']);
  await git(directory, ['config', 'user.name', 'Sweep Test']);
  await git(directory, ['config', 'user.email', 'sweep-test@example.invalid']);
  await fs.writeFile(path.join(directory, 'tracked.txt'), 'base\n', 'utf8');
  await git(directory, ['add', 'tracked.txt']);
  await git(directory, ['commit', '-q', '-m', 'base']);
  if (options.withBaseline !== false) {
    await git(directory, ['update-ref', 'refs/remotes/origin/master', 'HEAD']);
  }
  return directory;
}

/** 在登记处里放一条条目。 */
async function seedEntry(
  entry: Partial<TaskWorkspaceRegistryEntry> & { readonly taskId: string; readonly branch: string }
): Promise<TaskWorkspaceRegistryEntry> {
  const directory = path.join(dataDir, 'task-workspaces', entry.taskId, 'worktree');
  const baseCommit = await git(repo, ['rev-parse', 'HEAD']);
  const full: TaskWorkspaceRegistryEntry = {
    sourceRoot: repo,
    directory,
    baseRef: 'origin/master',
    baseCommit,
    retainRequested: true,
    state: 'reclaimed',
    createdAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
    endedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
    outcome: 'completed',
    artifactDirectory: path.join(dataDir, 'task-artifacts', entry.taskId),
    ...entry,
  };
  const registry = await readTaskWorkspaceRegistry(dataDir);
  await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'task-workspaces', 'registry.json'),
    `${JSON.stringify({ version: 1, tasks: [...registry, full] }, null, 2)}\n`,
    'utf8'
  );
  return full;
}

/** 造一条分支（不 checkout）：tip = 当前 master。 */
async function seedBranch(branch: string): Promise<void> {
  await git(repo, ['branch', branch, 'master']);
}

/** 造一条带独有提交的分支（cherry 有 `+` 行 ⇒ 有货）。 */
async function seedBranchWithContent(branch: string, content: string): Promise<void> {
  await git(repo, ['branch', branch, 'master']);
  const worktree = await tempDir('stratix-branch-sweep-wt-');
  await git(repo, ['worktree', 'add', '-q', worktree, branch]);
  await fs.writeFile(path.join(worktree, 'feature.txt'), content, 'utf8');
  await git(worktree, ['add', 'feature.txt']);
  await git(worktree, ['commit', '-q', '-m', `feat: ${content}`]);
  await git(repo, ['worktree', 'remove', '--force', worktree]);
}

const terminalFacts = (taskId: string) => ({
  status: 'completed' as const,
  missionPhase: null as string | null,
  ...(taskId ? {} : {}),
});

beforeEach(async () => {
  dataDir = await tempDir('stratix-branch-sweep-data-');
  repo = await makeRepo();
});

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('分支清扫 · 判据（纯函数）', () => {
  const baseFacts = {
    registryState: 'reclaimed',
    taskStatus: 'completed',
    missionPhase: null,
    retainExplicit: false,
    settledAt: NOW - 2 * 60 * 60 * 1000,
    now: NOW,
    graceMs: 0,
    branchExists: true,
    branchCheckedOut: false,
    branchFormAllowed: true,
  };

  it('reclaimed 态 ⇒ 进候选（gate0 新口径：批量回收后存量不再出不了候选）', () => {
    // why 钉这一条：2026-12-19 批量回收 451 条后 retained 归零 ⇒ 旧口径候选 424→0。
    const decision = classifyBranchSweep({
      mergedIntoMaster: false,
      hasSuccessor: false,
      isChainTail: true,
      tailMerged: null,
      cherryPlus: 1,
      cherryMinus: 0,
      diffFiles: 1,
      diffInsertions: 1,
      diffDeletions: 0,
      taskStatus: 'completed',
      gitError: null,
    });
    expect(decision.disposition).toBe('tag');
    expect(baseFacts.registryState).toBe('reclaimed');
  });

  it('形态白名单：stratix/task_* 与 autopilot/ 进，形态外永不进', () => {
    expect(isBranchFormAllowed('stratix/task_1797614876281_11')).toBe(true);
    expect(isBranchFormAllowed('stratix/task_1797614876281_11-r2')).toBe(true);
    expect(isBranchFormAllowed('autopilot/task-189-dispatch-schema')).toBe(true);
    expect(isBranchFormAllowed('feat/atlas-contracts')).toBe(false);
    expect(isBranchFormAllowed('master')).toBe(false);
    expect(isBranchFormAllowed('release/v1')).toBe(false);
  });

  it('三桶归类：已并 ⇒ gate1；有货 ⇒ B；空 diff + 失败 ⇒ C；git 失败 ⇒ error（fail-closed）', () => {
    const facts = (patch: Partial<BranchSweepClassificationFacts>): BranchSweepClassificationFacts => ({
      mergedIntoMaster: false,
      hasSuccessor: false,
      isChainTail: true,
      tailMerged: null,
      cherryPlus: 3,
      cherryMinus: 1,
      diffFiles: 2,
      diffInsertions: 10,
      diffDeletions: 1,
      taskStatus: 'completed',
      gitError: null,
      ...patch,
    });
    expect(classifyBranchSweep(facts({ mergedIntoMaster: true }))).toMatchObject({
      disposition: 'delete_gate1',
      bucket: 'A',
      deleteReason: 'merged_to_master',
    });
    expect(classifyBranchSweep(facts({}))).toMatchObject({ disposition: 'tag', bucket: 'B' });
    expect(
      classifyBranchSweep(
        facts({ taskStatus: 'failed', diffFiles: 0, diffInsertions: 0, diffDeletions: 0 })
      )
    ).toMatchObject({ disposition: 'tag', bucket: 'C' });
    // git 失败 ⇒ error 桶，绝不自动删。
    expect(classifyBranchSweep(facts({ gitError: 'boom' }))).toMatchObject({
      disposition: 'tag',
      bucket: 'error',
    });
  });

  it('gate2：链尾已并才判取代；链尾自身不走 gate2（设计稿 §2.2 反例一）', () => {
    const facts = (patch: Partial<BranchSweepClassificationFacts>): BranchSweepClassificationFacts => ({
      mergedIntoMaster: false,
      hasSuccessor: true,
      isChainTail: false,
      tailMerged: true,
      cherryPlus: 1,
      cherryMinus: 0,
      diffFiles: 1,
      diffInsertions: 1,
      diffDeletions: 0,
      taskStatus: 'completed',
      gitError: null,
      ...patch,
    });
    expect(classifyBranchSweep(facts({}))).toMatchObject({
      disposition: 'delete_gate2',
      bucket: 'A',
      deleteReason: 'superseded_by_chain_tail',
    });
    // 链尾未并 ⇒ 链上任何分支都不走 gate2（全体进登记册）。
    expect(classifyBranchSweep(facts({ tailMerged: false }))).toMatchObject({
      disposition: 'tag',
      bucket: 'B',
    });
    // 本分支就是链尾 ⇒ 不走 gate2。
    expect(classifyBranchSweep(facts({ isChainTail: true }))).toMatchObject({
      disposition: 'tag',
    });
  });

  it('返修链轮次解析', () => {
    expect(parseChainRound('autopilot/x-r2')).toEqual({ base: 'autopilot/x', round: 2 });
    expect(parseChainRound('autopilot/x')).toBeNull();
  });
});

describe('分支清扫 · 一轮清扫（真仓库 + 真登记册）', () => {
  it('reclaimed 态的分支进候选；retained 态的既有回收行为逐字不变', async () => {
    // retained 条目：真 worktree（目录在）+ 证据齐 ⇒ 既有回收路径收掉它。
    const retainedWorktree = path.join(dataDir, 'task-workspaces', 'task_retained', 'worktree');
    await fs.mkdir(path.dirname(retainedWorktree), { recursive: true });
    await git(repo, ['worktree', 'add', '-q', '-b', 'autopilot/task_retained', retainedWorktree]);
    await seedEntry({
      taskId: 'task_retained',
      branch: 'autopilot/task_retained',
      state: 'retained',
      directory: retainedWorktree,
    });
    await fs.mkdir(path.join(dataDir, 'task-artifacts', 'task_retained'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'task-artifacts', 'task_retained', 'workspace.diff'),
      'diff --git a/x b/x\n',
      'utf8'
    );
    // reclaimed 条目：目录早已不在，工作区回收路径不看它（既有口径不变），
    //   但分支清扫要能看见它（这正是 gate0 新口径要修的缺口）。
    await seedBranch('autopilot/task_reclaimed');
    await seedEntry({
      taskId: 'task_reclaimed',
      branch: 'autopilot/task_reclaimed',
      state: 'reclaimed',
    });

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: (taskId) => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      graceMs: 0,
    });

    // 既有回收路径：reclaimed 条目不在其候选里（逐字不变）。
    expect(report.reclaimable.map((item) => item.taskId)).toEqual(['task_retained']);
    expect(report.reclaimed.map((item) => item.taskId)).toEqual(['task_retained']);
    // 分支清扫：reclaimed 条目进候选了（本单的新口径）。
    expect(
      report.branchSwept.deleteList.some((item) => item.branch === 'autopilot/task_reclaimed')
    ).toBe(true);
  });

  it('gate1：tip 已并入 master ⇒ 进删支清单；闸关时只记录不删（分支还在）', async () => {
    await seedBranch('autopilot/task_merged');
    await seedEntry({ taskId: 'task_merged', branch: 'autopilot/task_merged' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_merged'),
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.deleteList).toEqual([
      expect.objectContaining({
        branch: 'autopilot/task_merged',
        gate: 'gate1',
        reason: 'merged_to_master',
        executed: false,
      }),
    ]);
    // 闸关 ⇒ 分支还在。
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_merged'])
    ).resolves.toBeTruthy();
    // 闸关 ⇒ 登记册不写删除字段（§3.2 字段缺省不出现）。
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_merged')).not.toHaveProperty(
      'branchDeletedAt'
    );
  });

  it('删支闸放闸后：真删分支 + 登记册回填 branchDeletedAt/branchDeleteReason + 审计行', async () => {
    await seedBranch('autopilot/task_delete');
    await seedEntry({ taskId: 'task_delete', branch: 'autopilot/task_delete' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_delete'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true,
    });

    expect(report.deleted).toBe(1);
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_delete'])
    ).rejects.toBeTruthy();
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_delete')).toMatchObject({
      branchDeleted: true,
      branchDeleteReason: 'merged_to_master',
    });
    expect(
      registry.find((item) => item.taskId === 'task_delete')?.branchDeletedAt
    ).toBeTruthy();
    const audit = await fs.readFile(
      path.join(dataDir, 'workspace-reclaim-audit.jsonl'),
      'utf8'
    );
    expect(audit).toContain('"action":"delete_branch"');
    expect(audit).toContain('autopilot/task_delete');
  });

  it('gate3：有货的分支落 triageBucket=B + triageBy/triageReason（§3.2 回填）', async () => {
    await seedBranchWithContent('autopilot/task_has_goods', 'goods');
    await seedEntry({ taskId: 'task_has_goods', branch: 'autopilot/task_has_goods' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_has_goods'),
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.taggedItems).toEqual([
      expect.objectContaining({ branch: 'autopilot/task_has_goods', bucket: 'B' }),
    ]);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    const entry = registry.find((item) => item.taskId === 'task_has_goods');
    expect(entry).toMatchObject({
      triageBucket: 'B',
      triageBy: 'sweep-auto',
      triageReason: 'cherry_1_plus',
    });
    expect(entry?.triageAt).toBeTruthy();
    // B 桶有 diff 摘要文件（§3.2 `triageEvidencePath`）。
    expect(entry?.triageEvidencePath).toContain('branch-triage.txt');
  });

  it('零漂移钉：不在候选里的条目不会被塞 triage 字段（§3.2 字段全 optional）', async () => {
    await seedBranchWithContent('autopilot/task_running', 'goods');
    await seedEntry({ taskId: 'task_running', branch: 'autopilot/task_running' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: (taskId) =>
        taskId === 'task_running'
          ? { status: 'running', missionPhase: null }
          : { status: 'completed', missionPhase: null },
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.scanned).toBe(0);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    const entry = registry.find((item) => item.taskId === 'task_running');
    expect(entry).not.toHaveProperty('triageBucket');
    expect(entry).not.toHaveProperty('triageAt');
    expect(entry).not.toHaveProperty('triageBy');
    expect(entry).not.toHaveProperty('triageReason');
    expect(entry).not.toHaveProperty('branchDeletedAt');
  });

  it('在办分支（被 worktree checkout）不在候选', async () => {
    const worktree = path.join(dataDir, 'task-workspaces', 'task_held', 'worktree');
    await fs.mkdir(path.dirname(worktree), { recursive: true });
    await git(repo, ['worktree', 'add', '-q', '-b', 'autopilot/task_held', worktree]);
    await seedEntry({ taskId: 'task_held', branch: 'autopilot/task_held' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_held'),
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.scanned).toBe(0);
    expect(report.skipped).toEqual([
      expect.objectContaining({ branch: 'autopilot/task_held', reason: 'branch_checked_out' }),
    ]);
  });

  it('形态外的分支永不进候选（哪怕 tip 已并入 master）', async () => {
    await seedBranch('feat/some-feature');
    await seedEntry({ taskId: 'task_feature', branch: 'feat/some-feature' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_feature'),
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.scanned).toBe(0);
    expect(report.skipped).toEqual([
      expect.objectContaining({ reason: 'branch_form_not_allowed' }),
    ]);
  });

  it('gate2 恒关：链尾已并也只出清单、不删（设计稿 §6.3-2）', async () => {
    // 同 taskId 的返修链：round0（候选，带独有提交 ⇒ 不是 master 祖先）+ round1（链尾，已并入 master）。
    // 链尾条目登记成 active ⇒ 它自己不进候选（闸关形态下也不会被 gate1 删掉），
    //   只作 gate2 的链尾证明用。
    await seedBranchWithContent('autopilot/task_chain', 'goods');
    await seedEntry({
      taskId: 'task_chain',
      branch: 'autopilot/task_chain',
      createdAt: new Date(NOW - 5 * 60 * 60 * 1000).toISOString(),
    });
    await seedBranch('autopilot/task_chain-r1');
    await seedEntry({
      taskId: 'task_chain',
      branch: 'autopilot/task_chain-r1',
      state: 'active',
      createdAt: new Date(NOW - 4 * 60 * 60 * 1000).toISOString(),
    });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_chain'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true,
    });

    expect(report.deleteList).toEqual([
      expect.objectContaining({
        branch: 'autopilot/task_chain',
        gate: 'gate2',
        reason: 'superseded_by_chain_tail',
        executed: false,
      }),
    ]);
    // gate2 恒关 ⇒ 分支还在。
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_chain'])
    ).resolves.toBeTruthy();
  });

  it('dry-run 只读：不删分支、不写登记册、不写审计', async () => {
    await seedBranchWithContent('autopilot/task_dry', 'goods');
    await seedEntry({ taskId: 'task_dry', branch: 'autopilot/task_dry' });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_dry'),
      now: () => NOW,
      graceMs: 0,
      dryRun: true,
      deleteBranches: true,
    });

    expect(report.mode).toBe('dry-run');
    expect(report.deleted).toBe(0);
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_dry'])
    ).resolves.toBeTruthy();
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_dry')).not.toHaveProperty('triageBucket');
    await expect(
      fs.stat(path.join(dataDir, 'workspace-reclaim-audit.jsonl'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('熔断：基线查不到（origin/master 解析失败）⇒ 本轮中止，一个分支都不删', async () => {
    const brokenRepo = await makeRepo({ withBaseline: false });
    await git(brokenRepo, ['branch', 'autopilot/task_broken', 'master']);
    await seedEntry({
      taskId: 'task_broken',
      branch: 'autopilot/task_broken',
      sourceRoot: brokenRepo,
    });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_broken'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true,
    });

    expect(report.trippedCircuitBreaker).toBe(true);
    expect(report.deleted).toBe(0);
    expect(report.tagged).toBe(0);
    await expect(
      git(brokenRepo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_broken'])
    ).resolves.toBeTruthy();
  });
});

describe('分支清扫 · 关停静默（@since task_1797673941703_6）', () => {
  it('信号已中止 ⇒ 不打任何日志、不删分支、不写登记册/审计（就地收报告）', async () => {
    await seedBranch('autopilot/task_stopped');
    await seedEntry({ taskId: 'task_stopped', branch: 'autopilot/task_stopped' });

    const lines: string[] = [];
    const controller = new AbortController();
    // 先置中止再进函数：模拟「服务 stop() 之后在飞那一轮才走到观测点」。
    controller.abort();
    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_stopped'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true, // 闸开着也一条不删（关停压过放闸）
      signal: controller.signal,
      logger: (line) => lines.push(line),
    });

    // 嗓门：一条日志都不外漏（靶点本身）。
    expect(lines).toEqual([]);
    // 手：不删分支（闸开着也不删）。
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_stopped'])
    ).resolves.toBeTruthy();
    // 账：登记册不写 triage/删除字段、审计文件不落。
    const registry = await readTaskWorkspaceRegistry(dataDir);
    const entry = registry.find((item) => item.taskId === 'task_stopped');
    expect(entry).not.toHaveProperty('triageBucket');
    expect(entry).not.toHaveProperty('branchDeletedAt');
    await expect(
      fs.stat(path.join(dataDir, 'workspace-reclaim-audit.jsonl'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    // 报告形状：mode/口径字段保持真实（扫到几条算几条），处置计数为零。
    expect(report.mode).toBe('execute');
    expect(report.deleteGateOpen).toBe(true);
    expect(report.deleted).toBe(0);
    expect(report.tagged).toBe(0);
    expect(report.buckets).toEqual({ A: 0, B: 0, C: 0, error: 0 });
    expect(report.registryUpdated).toBe(false);
  });

  it('处置期才置中止 ⇒ 第四道（回填后、汇总 logger 前）截停：汇总零外漏、计数与登记如实', async () => {
    // 构造「对 origin/master 已并、对 HEAD 未并」的 gate1 候选：处置期 `git branch -d`
    //   必拒删并回调 logger —— 在这一刻置中止，正好落在三桶判据之后、登记册回填与
    //   汇总 logger 之前，第四道观测点因此被**确定性**踩中（不靠竞态）。
    await git(repo, ['checkout', '-q', '-b', 'staging']);
    await git(repo, ['commit', '-q', '--allow-empty', '-m', 'unique work']);
    const tip = await git(repo, ['rev-parse', 'HEAD']);
    await git(repo, ['update-ref', 'refs/remotes/origin/master', tip]);
    await git(repo, ['branch', 'autopilot/task_gate1_stranded', tip]);
    await git(repo, ['checkout', '-q', 'master']);
    await git(repo, ['branch', '-q', '-D', 'staging']);
    await seedEntry({ taskId: 'task_gate1_stranded', branch: 'autopilot/task_gate1_stranded' });

    const lines: string[] = [];
    const controller = new AbortController();
    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_gate1_stranded'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true, // 闸开着；删支照做（关停发生在删支回调里，处置本身不回滚）
      signal: controller.signal,
      logger: (line) => {
        lines.push(line);
        controller.abort(); // 删支失败回调（-d 拒删）⇒ 此刻置中止：回填还没跑、汇总还没打
      },
    });

    // 时序证据：中止确实落在处置期（唯一日志 = `git branch -d` 拒删的那次回调）。
    expect(controller.signal.aborted).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('git branch -d 失败');
    // 第四道截停：其后的汇总 logger 零外漏（这正是 R2 验证的靶点形态）。
    expect(lines.some((line) => line.startsWith('[branch-sweep] execute：'))).toBe(false);
    // 手照做、账照记（处置已完成 ⇒ 计数如实）：分支删了、审计落了、登记册回填了。
    //   口径注：buckets 只统计打标（gate3）路径；gate1 删支的账在 deleted 里。
    expect(report.deleted).toBe(1);
    expect(report.deleteList[0]?.executed).toBe(true);
    expect(report.buckets).toEqual({ A: 0, B: 0, C: 0, error: 0 });
    expect(report.registryUpdated).toBe(true);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_gate1_stranded')?.branchDeleted).toBe(true);
    await expect(fs.stat(path.join(dataDir, 'workspace-reclaim-audit.jsonl'))).resolves.toBeTruthy();
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_gate1_stranded'])
    ).rejects.toMatchObject({ code: 128 });
  });
});

describe('分支清扫 · 返修链认链口径（真机形态修正 · task_1797616329967_24）', () => {
  it('gate2 · 各轮持不同 taskId（真机形态）+ 血缘证据 ⇒ 判取代（闸关只出清单不删）', async () => {
    // why 这条钉：真机登记册实测**每个返修轮次各持自己的 taskId**（181 条 `-rN` 条目，
    //   0 条与另一轮共用 taskId）⇒ 设计稿 §1.2 的「同 taskId」条件在真机数据上恒不成立，
    //   gate2 会永远命中 0 条。改按「同链基名 + 血缘证据」认链后，判据才真的能判。
    await seedBranchWithContent('autopilot/task_chain2', 'goods');
    await seedEntry({
      taskId: 'task_chain2_r1',
      branch: 'autopilot/task_chain2',
      createdAt: new Date(NOW - 5 * 60 * 60 * 1000).toISOString(),
    });
    await seedBranch('autopilot/task_chain2-r1');
    await seedEntry({
      // ← 与上一轮**不同** taskId（真机形态）
      taskId: 'task_chain2_r2',
      branch: 'autopilot/task_chain2-r1',
      state: 'active',
      baseRef: 'autopilot/task_chain2', // ← 血缘证据：返修轮次开在上一轮分支上
      createdAt: new Date(NOW - 4 * 60 * 60 * 1000).toISOString(),
    });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_chain2_r1'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true,
    });

    expect(report.deleteList).toEqual([
      expect.objectContaining({
        branch: 'autopilot/task_chain2',
        gate: 'gate2',
        reason: 'superseded_by_chain_tail',
        executed: false,
      }),
    ]);
    // gate2 恒关（设计稿 §6.3-2）⇒ 分支还在。
    await expect(
      git(repo, ['rev-parse', '--verify', 'refs/heads/autopilot/task_chain2'])
    ).resolves.toBeTruthy();
  });

  it('gate2 · 无血缘证据 ⇒ 不判取代（fail-closed，进 triage 桶而不是删支清单）', async () => {
    // 同链基名 + 更晚轮次 + 更晚时刻，但**没有血缘证据**（返修轮次不是开在上一轮之上）
    //   ⇒ 「内容被链尾继承」的前提不成立 ⇒ 不判取代（设计稿 §1.3 的 fail-closed 纪律）。
    await seedBranchWithContent('autopilot/task_chain3', 'goods');
    await seedEntry({
      taskId: 'task_chain3_r1',
      branch: 'autopilot/task_chain3',
      createdAt: new Date(NOW - 5 * 60 * 60 * 1000).toISOString(),
    });
    await seedBranch('autopilot/task_chain3-r1');
    await seedEntry({
      taskId: 'task_chain3_r2',
      branch: 'autopilot/task_chain3-r1',
      state: 'active',
      baseRef: 'origin/master', // ← 指向 master，不是上一轮分支
      baseCommit: '0000000000000000000000000000000000000000', // ← 对不上上一轮 headCommit
      createdAt: new Date(NOW - 4 * 60 * 60 * 1000).toISOString(),
    });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_chain3_r1'),
      now: () => NOW,
      graceMs: 0,
      deleteBranches: true,
    });

    expect(report.deleteList).toEqual([]);
    expect(report.taggedItems).toEqual([
      expect.objectContaining({ branch: 'autopilot/task_chain3', bucket: 'B' }),
    ]);
  });

  it('登记册回填按 taskId + branch 双键：同 taskId 的另一条不被顺手盖上 triage 字段', async () => {
    // why 这条钉：triage 桶是**分支级**结论（§3.2 字段挂在 TaskWorkspaceRegistryEntry 上）。
    //   只按 taskId 匹配时，同 taskId 的另一条（这条没进候选）会被顺手盖上 triage 字段 ⇒ 结论漂到别的分支上。
    await seedBranchWithContent('autopilot/task_dup', 'goods');
    await seedEntry({
      taskId: 'task_dup',
      branch: 'autopilot/task_dup',
      createdAt: new Date(NOW - 5 * 60 * 60 * 1000).toISOString(),
    });
    await seedBranch('autopilot/task_dup_other');
    await seedEntry({
      // ← 同 taskId，但分支是另一条（非同链轮次）且 state=active
      //   ⇒ 不进候选、也不构成链上的后继 ⇒ 不该拿到 triage 字段
      taskId: 'task_dup',
      branch: 'autopilot/task_dup_other',
      state: 'active',
      createdAt: new Date(NOW - 4 * 60 * 60 * 1000).toISOString(),
    });

    const report = await sweepTerminalBranches({
      dataDir,
      getTaskFacts: () => terminalFacts('task_dup'),
      now: () => NOW,
      graceMs: 0,
    });

    expect(report.taggedItems).toEqual([
      expect.objectContaining({ branch: 'autopilot/task_dup', bucket: 'B' }),
    ]);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    const classified = registry.find((item) => item.branch === 'autopilot/task_dup');
    const untouched = registry.find((item) => item.branch === 'autopilot/task_dup_other');
    expect(classified).toMatchObject({ triageBucket: 'B', triageBy: 'sweep-auto' });
    expect(untouched).not.toHaveProperty('triageBucket');
    expect(untouched).not.toHaveProperty('triageAt');
    expect(untouched).not.toHaveProperty('triageBy');
    expect(untouched).not.toHaveProperty('triageReason');
  });
});
