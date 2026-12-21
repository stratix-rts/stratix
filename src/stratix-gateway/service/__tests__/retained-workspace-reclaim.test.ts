/**
 * 文件职责：**保留工作区（retained workspace）终态回收**的单测 ——
 *   验 SPEC 的四条硬约束（mission_1797351213308_80）：
 *     ① 终态 + 证据已落盘 ⇒ 回收工作区目录；
 *     ② 在制（非终态）⇒ 跳过，目录与登记不动；
 *     ③ 证据缺失 / 为空 ⇒ 跳过（先留证后清理的顺序不可倒）；
 *     ④ 回收后**分支与登记记录仍在**（只删目录，账本 / 分支 / 任务产物全保留）；
 *   外加：显式保留 / 编组未收口 / 静默期 / 幂等 / dry-run / 审计行。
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
  createRetainedWorkspaceReclaimer,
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
  await git(directory, ['init', '-q']);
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
  patch: Partial<TaskWorkspaceRegistryEntry> = {}
): Promise<TaskWorkspaceRegistryEntry> {
  const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
  const branch = `autopilot/${taskId}`;
  await git(repo, ['worktree', 'add', '-q', '-b', branch, directory]);
  const baseCommit = await git(repo, ['rev-parse', 'HEAD']);
  const entry: TaskWorkspaceRegistryEntry = {
    taskId,
    sourceRoot: repo,
    directory,
    branch,
    baseRef: 'HEAD',
    baseCommit,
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

  it('附加仓实况进回收审计行（有留痕才带这个键）', async () => {
    // 任务在**附加可写仓**（world 仓之类）里留下了改动 —— 那批改动不在任务工作区里，
    //   工作区被回收后它仍在 ⇒ 回收留痕必须带上它，否则「素材丢了」查无实据。
    await seedRetainedWorkspace('task_extra_rw');
    const evidenceDirectory = await seedEvidence('task_extra_rw');
    await fs.writeFile(
      path.join(evidenceDirectory, 'extra-rw-audit.json'),
      `${JSON.stringify({
        version: 1,
        taskId: 'task_extra_rw',
        status: 'passed',
        repos: [{ repo: '/home/hotjp/Work/stratix-world', changedCount: 2 }],
        violations: [],
        changedRepoCount: 1,
        changedPathCount: 2,
      })}\n`,
      'utf8',
    );

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toEqual([expect.objectContaining({ taskId: 'task_extra_rw', executed: true })]);
    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).toContain('"extraRw"');
    expect(audit).toContain('"changedPathCount":2');
    expect(audit).toContain('/home/hotjp/Work/stratix-world');
  });

  it('没有附加仓审计留痕 ⇒ 回收审计行不带 extraRw 键（形状不变）', async () => {
    await seedRetainedWorkspace('task_no_extra_rw');
    await seedEvidence('task_no_extra_rw');

    await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).not.toContain('"extraRw"');
  });

  it('在制 ⇒ 跳过：目录、登记、分支全不动，也没有审计行', async () => {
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
    await expect(fs.stat(workspaceReclaimAuditPath(dataDir))).rejects.toMatchObject({ code: 'ENOENT' });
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

describe('保留工作区回收 · 停摆自查（跳过原因分布）', () => {
  it('报告与日志里给出跳过原因分布（停摆时一眼看出是哪条判据拦的）', async () => {
    await seedRetainedWorkspace('task_explicit', { retainExplicit: true });
    await seedRetainedWorkspace('task_inflight');
    await seedEvidence('task_explicit');
    await seedEvidence('task_inflight');
    const lines: string[] = [];

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: (taskId) => ({
        status: taskId === 'task_inflight' ? 'running' : 'completed',
        missionPhase: null,
      }),
      now: () => NOW,
      logger: (line) => lines.push(line),
    });

    expect(report.skippedByReason).toEqual({ retain_explicit: 1, task_not_terminal: 1 });
    expect(
      lines.some(
        (line) => line.includes('retain_explicit 1') && line.includes('task_not_terminal 1')
      )
    ).toBe(true);
  });
});

describe('保留工作区回收 · 登记态收敛（目录早已不在）', () => {
  it('目录早已不在 ⇒ 登记态收敛成 reclaimed + 审计行；第二轮不再考察它', async () => {
    const entry = await seedRetainedWorkspace('task_gone');
    await seedEvidence('task_gone');
    await fs.rm(entry.directory, { recursive: true, force: true });
    const input = {
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    };

    const report = await sweepRetainedWorkspaces(input);

    expect(report.reclaimed).toEqual([]);
    expect(report.converged).toEqual([
      expect.objectContaining({ taskId: 'task_gone', reason: 'workspace_missing' }),
    ]);
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_gone')).toMatchObject({
      state: 'reclaimed',
    });
    const audit = await fs.readFile(workspaceReclaimAuditPath(dataDir), 'utf8');
    expect(audit).toContain('"action":"converge_registry"');
    expect(audit).toContain('task_gone');
    // 第二轮：登记态已迁 ⇒ 不再考察这条
    const second = await sweepRetainedWorkspaces(input);
    expect(second.scanned).toBe(0);
  });

  it('dry-run 只读：不收敛登记态、不写审计', async () => {
    const entry = await seedRetainedWorkspace('task_gone_dry');
    await seedEvidence('task_gone_dry');
    await fs.rm(entry.directory, { recursive: true, force: true });

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
      dryRun: true,
    });

    expect(report.converged).toEqual([]);
    expect(report.skippedByReason).toEqual({ workspace_missing: 1 });
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_gone_dry')).toMatchObject({
      state: 'retained',
    });
    await expect(fs.stat(workspaceReclaimAuditPath(dataDir))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('保留工作区回收 · reclaimer 关停（@since task_1797673941703_6）', () => {
  it('stop() ⇒ 在飞轮就地停：条目全跳过、目录不动', async () => {
    await seedRetainedWorkspace('task_stop_a');
    await seedEvidence('task_stop_a');

    const reclaimer = createRetainedWorkspaceReclaimer({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      logger: () => undefined,
      graceMs: 0,
    });
    const flight = reclaimer.sweep();
    // 模拟「boot 那一轮还在飞时服务关停」：先置中止再等在飞轮收尾。
    reclaimer.stop();
    const report = await flight;
    expect(report).not.toBeNull();
    // 条目没被考察（aborted 跳过）、目录还在。
    expect(report?.reclaimed).toEqual([]);
    expect(report?.skipped.map((item) => item.reason)).toContain('aborted');
    await expect(
      fs.stat(path.join(dataDir, 'task-workspaces', 'task_stop_a', 'worktree'))
    ).resolves.toBeTruthy();
  });

  it('stop() 之后再 sweep() ⇒ 返回 null（不再起新轮）', async () => {
    const reclaimer = createRetainedWorkspaceReclaimer({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      logger: () => undefined,
      graceMs: 0,
    });
    reclaimer.stop();
    await expect(reclaimer.sweep()).resolves.toBeNull();
  });
});

describe('保留工作区回收 · 关停窗口内零外漏（@since task_1797675907482_10 R2）', () => {
  it('中止落在分支清扫段内 ⇒ 已跑段落的行如实、汇总行零外漏、回填账目不谎报', async () => {
    // 让分支清扫段真的跑到能打日志的地方：放一条 reclaimed 态条目（工作区回收轮的
    //   候选为零）+ 事实读取抛错 ⇒ branch-sweep 的「任务事实读取失败」行触发，
    //   logger 在这一刻置中止 —— 中止点确定性落在回填之后、汇总 logger 之前。
    const entry = {
      taskId: 'task_bs_abort',
      branch: 'autopilot/task_bs_abort',
      sourceRoot: repo,
      directory: path.join(dataDir, 'task-workspaces', 'task_bs_abort', 'worktree'),
      baseRef: 'HEAD',
      baseCommit: await git(repo, ['rev-parse', 'HEAD']),
      retainRequested: true,
      state: 'reclaimed',
      createdAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(),
      endedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
      outcome: 'completed',
      artifactDirectory: path.join(dataDir, 'task-artifacts', 'task_bs_abort'),
    };
    await fs.mkdir(path.join(dataDir, 'task-workspaces'), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'task-workspaces', 'registry.json'),
      `${JSON.stringify({ version: 1, tasks: [entry] }, null, 2)}\n`,
      'utf8'
    );

    const lines: string[] = [];
    const controller = new AbortController();
    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => {
        throw new Error('facts reader down');
      },
      graceMs: 0,
      signal: controller.signal,
      logger: (line) => {
        lines.push(line);
        if (line.startsWith('[branch-sweep]')) controller.abort(); // 关停落在分支清扫段内
      },
    });

    // 时序证据：branch-sweep 段确实打过一行（中止就落在这一刻）。
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('任务事实读取失败');
    expect(controller.signal.aborted).toBe(true);
    // 关停收尾：汇总行零外漏（靶点）。
    expect(lines.some((line) => line.startsWith('[workspace-reclaim]'))).toBe(false);
    // 账目如实：回填前关停 ⇒ 汇总口径归零；registryUpdated 如实透出（R2 修正：不再硬编码 false）。
    expect(report?.scanned).toBe(0);
    expect(report?.reclaimed).toEqual([]);
    expect(report?.registryUpdated).toBe(false);
    expect(report?.branchSwept.mode).toBe('execute');
  });

  it('signal 挂着但从未中止 ⇒ 正常期语义不变：照收、照迁、汇总行照打', async () => {
    await seedRetainedWorkspace('task_sig_healthy');
    await seedEvidence('task_sig_healthy');
    const lines: string[] = [];
    const controller = new AbortController(); // 从不 abort
    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      graceMs: 0,
      signal: controller.signal,
      logger: (line) => lines.push(line),
    });
    // 正常期语义不变：该收的照收、登记册照迁、两行汇总照打。
    expect(report?.mode).toBe('execute');
    expect(report?.reclaimed.map((item) => item.taskId)).toEqual(['task_sig_healthy']);
    expect(report?.registryUpdated).toBe(true);
    const summary = lines.filter(
      (line) => line.startsWith('[workspace-reclaim]') && line.includes('：考察')
    );
    expect(summary.length).toBeGreaterThanOrEqual(2); // 分支清扫汇总 + 工作区回收汇总
    await expect(
      fs.stat(path.join(dataDir, 'task-workspaces', 'task_sig_healthy', 'worktree'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((item) => item.taskId === 'task_sig_healthy')?.state).toBe('reclaimed');
  });
});

describe('保留工作区回收 · 回收前的证据兜底', () => {
  it('删盘前把工作区现场（未提交改动 / 未跟踪文件 / status）落进 task-artifacts', async () => {
    const entry = await seedRetainedWorkspace('task_dirty');
    await seedEvidence('task_dirty');
    await fs.writeFile(path.join(entry.directory, 'tracked.txt'), 'changed\n', 'utf8');
    await fs.writeFile(path.join(entry.directory, 'scratch.txt'), 'note\n', 'utf8');

    const report = await sweepRetainedWorkspaces({
      dataDir,
      getTaskFacts: () => ({ status: 'completed', missionPhase: null }),
      now: () => NOW,
    });

    expect(report.reclaimed).toHaveLength(1);
    const artifacts = path.join(dataDir, 'task-artifacts', 'task_dirty');
    for (const name of ['uncommitted.diff', 'untracked.txt', 'status.txt']) {
      await expect(fs.stat(path.join(artifacts, name))).resolves.toBeTruthy();
    }
    expect(await fs.readFile(path.join(artifacts, 'uncommitted.diff'), 'utf8')).toContain(
      'tracked.txt'
    );
    expect(await fs.readFile(path.join(artifacts, 'untracked.txt'), 'utf8')).toContain(
      'scratch.txt'
    );
    // 目录确实被回收了
    await expect(fs.stat(entry.directory)).rejects.toMatchObject({ code: 'ENOENT' });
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
