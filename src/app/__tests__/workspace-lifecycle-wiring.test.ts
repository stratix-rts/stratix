/**
 * SAC W2 交付二/交付四：三处接线的真实 git 集成验收。
 *
 * 覆盖：
 *   1. 认领建 worktree（prepare）⇒ 落账 active（行出现 + 记录字段对准租约）；
 *   2. 门禁/评审返修的归档（archiveReworkWorkspace）⇒ 归档语义照旧（返回值 / 登记处 / 分支
 *      不动逐条断言）+ 落账 archived（行出现）；
 *   3. 返修重开（归档后按改写过的 workspace 合同再 prepare）⇒ 落账 restored；
 *   4. 收尾删盘（retain=false 的 settle）⇒ 落账 destroyed；保留路径（retain=true）账本不动。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskArtifactRescue } from '../services/task-artifact-rescue';
import { archiveReworkWorkspace, type GateGitRunner } from '../services/delivery-gate-service';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
} from '../services/task-workspace-lifecycle-node';
import { readWorkspaceLedger, workspaceLedgerPath } from '../services/workspace-lifecycle-ledger-node';

let repo: string;
let dataDir: string;
let logs: string[];

const realGit: GateGitRunner = (cwd, args) =>
  new Promise<string>((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

const rescue: TaskArtifactRescue = async (input) => ({
  directory: path.join(dataDir, 'task-artifacts', input.taskId),
  changes: 0,
});

function logger(line: string): void {
  logs.push(line);
}

async function makeRepo(): Promise<string> {
  const target = await fs.mkdtemp(path.join(os.tmpdir(), 'w2-wiring-repo-'));
  const gitRun = (args: readonly string[]): Promise<void> =>
    new Promise((resolve, reject) => {
      execFile('git', args, { cwd: target }, (error) => (error ? reject(error) : resolve()));
    });
  await gitRun(['init']);
  await gitRun(['config', 'user.email', 'w2-test@example.invalid']);
  await gitRun(['config', 'user.name', 'W2 Test']);
  await fs.writeFile(path.join(target, 'tracked.txt'), 'base\n', 'utf8');
  await gitRun(['add', 'tracked.txt']);
  await gitRun(['commit', '-m', 'base']);
  return target;
}

/** 组装一套真实 git + 临时 dataDir 的托管工作区（每个用例独立目录，互不污染）。 */
function makeLifecycle() {
  return createNodeTaskWorkspaceLifecycle({ dataDir, rescueTaskArtifacts: rescue, logger });
}

async function readLedgerRaw(): Promise<Array<Record<string, unknown>>> {
  const raw = JSON.parse(await fs.readFile(workspaceLedgerPath(dataDir), 'utf8')) as {
    records: Array<Record<string, unknown>>;
  };
  return raw.records;
}

beforeEach(async () => {
  repo = await makeRepo();
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'w2-wiring-data-'));
  logs = [];
});

afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true });
  await fs.rm(dataDir, { recursive: true, force: true });
});

describe('工作区生命周期接线（真实 git worktree）', () => {
  it('① 认领建 worktree ⇒ 落账 active：记录字段对准租约，登记处语义照旧', async () => {
    const lifecycle = makeLifecycle();
    const lease = await lifecycle.prepare({
      taskId: 'w2_claim',
      sourceCwd: repo,
      workspace: { retain: true },
    });

    // 既有语义照旧：租约的 cwd / 分支 / 基点。
    expect(lease.branch).toBe('stratix/w2_claim');
    expect(lease.cwd).toBe(path.join(dataDir, 'task-workspaces', 'w2_claim', 'worktree'));
    expect(lease.baseCommit).not.toBe('');

    // 落账行出现：active，路径 / 分支 / 基点与租约一致。
    const records = await readWorkspaceLedger(dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      taskId: 'w2_claim',
      path: lease.cwd,
      branch: lease.branch,
      baseCommit: lease.baseCommit,
      state: 'active',
    });
    // 登记处照旧：一条 active 条目。
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry).toHaveLength(1);
    expect(registry[0]?.state).toBe('active');
  });

  it('②③ 归档语义照旧 + 落账 archived；返修重开 ⇒ 落账 restored（下一轮从上一轮 HEAD 接着干）', async () => {
    const lifecycle = makeLifecycle();
    const lease = await lifecycle.prepare({
      taskId: 'w2_rework',
      sourceCwd: repo,
      workspace: { retain: true },
    });
    await fs.writeFile(path.join(lease.cwd, 'tracked.txt'), 'round-1 work\n', 'utf8');
    const settlement = await lease.settle({ outcome: 'completed', sessionLog: 'unused' });
    expect(settlement.retained).toBe(true);

    const entry = (await readTaskWorkspaceRegistry(dataDir)).find((item) => item.taskId === 'w2_rework');
    expect(entry?.state).toBe('retained');

    // 门禁/评审返修的归档（archiveReworkWorkspace）—— 归档语义逐条照旧：
    const archived = await archiveReworkWorkspace(dataDir, entry!, 1, realGit, () => 1_700_000_000_000, logger);
    const expectedDirectory = `${lease.cwd}-r1`;
    const expectedBranch = `${lease.branch}-r2`;
    // 返回值：目录挪到 -r1、下一轮分支名 -r2（既有合同语义，一字不改）。
    expect(archived).toEqual({ directory: expectedDirectory, branch: expectedBranch });
    // 登记条目跟着挪：目录指向归档位、分支字段不动（归档工作区仍在它上面）、仍 retained。
    const registryAfter = await readTaskWorkspaceRegistry(dataDir);
    expect(registryAfter[0]?.directory).toBe(expectedDirectory);
    expect(registryAfter[0]?.branch).toBe(lease.branch);
    expect(registryAfter[0]?.state).toBe('retained');
    // 归档目录内容原样在盘上（worktree move，一个字节不动）。
    await expect(fs.readFile(path.join(expectedDirectory, 'tracked.txt'), 'utf8')).resolves.toBe('round-1 work\n');

    // 落账行出现：archived，路径指向归档位。
    const afterArchive = await readWorkspaceLedger(dataDir);
    expect(afterArchive).toHaveLength(1);
    expect(afterArchive[0]).toMatchObject({
      taskId: 'w2_rework',
      path: expectedDirectory,
      branch: lease.branch,
      state: 'archived',
    });

    // 返修重开：按改写过的 workspace 合同（新分支 + 上一轮 HEAD 当基点）再 prepare ⇒ restored。
    // 基点用上一轮的收尾 HEAD（roundOneHead = entry.headCommit ?? baseCommit，与门禁/评审同一口径）。
    const reopenedLease = await lifecycle.prepare({
      taskId: 'w2_rework',
      sourceCwd: repo,
      workspace: { retain: true, baseRef: settlement.headCommit, branch: expectedBranch },
    });
    expect(reopenedLease.cwd).toBe(lease.cwd);
    const afterReopen = await readWorkspaceLedger(dataDir);
    expect(afterReopen).toHaveLength(1);
    expect(afterReopen[0]).toMatchObject({
      taskId: 'w2_rework',
      path: reopenedLease.cwd,
      branch: expectedBranch,
      state: 'restored',
    });
    // 轨迹把整条链留痕：active → archived → restored。
    const history = (afterReopen[0]?.history ?? []).join('\n');
    expect(history).toContain('archived（返修归档');
    expect(history).toContain('restored（返修重开');
    // 新一轮 worktree 从上一轮 HEAD 起（接着干，不是从零重做）。
    expect(reopenedLease.baseCommit).toBe(settlement.headCommit);
  });

  it('④ 收尾删盘（retain=false 的 settle）⇒ 落账 destroyed；目录确已不在（既有语义照旧）', async () => {
    const lifecycle = makeLifecycle();
    const lease = await lifecycle.prepare({
      taskId: 'w2_recycle',
      sourceCwd: repo,
      workspace: { retain: false },
    });
    const directory = lease.cwd;
    const settlement = await lease.settle({ outcome: 'completed', sessionLog: 'unused' });
    expect(settlement.retained).toBe(false);

    // 既有语义照旧：目录已删、登记 recycled。
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry[0]?.state).toBe('recycled');

    // 落账行出现：destroyed（删盘的事后记账 —— destroyed 才删盘的账实一致）。
    const records = await readWorkspaceLedger(dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ taskId: 'w2_recycle', path: directory, state: 'destroyed' });
    const history = (records[0]?.history ?? []).join('\n');
    expect(history).toContain('destroyed（收尾删盘）');
  });

  it('保留路径不落 destroyed：retain=true 的 settle 后账本仍 active（保留是显式策略，gc 不碰）', async () => {
    const lifecycle = makeLifecycle();
    const lease = await lifecycle.prepare({
      taskId: 'w2_retain',
      sourceCwd: repo,
      workspace: { retain: true },
    });
    await lease.settle({ outcome: 'failed', sessionLog: 'unused' });
    const records = await readWorkspaceLedger(dataDir);
    expect(records[0]?.state).toBe('active');
    // 目录仍在盘上（保留语义照旧）。
    await expect(fs.stat(records[0]!.path)).resolves.toBeTruthy();
  });

  it('账本缺席不影响既有路径：删掉账本文件后认领 / 收尾照常成功', async () => {
    const lifecycle = makeLifecycle();
    const lease = await lifecycle.prepare({
      taskId: 'w2_nofile',
      sourceCwd: repo,
      workspace: { retain: false },
    });
    await fs.rm(workspaceLedgerPath(dataDir), { force: true });
    const settlement = await lease.settle({ outcome: 'completed', sessionLog: 'unused' });
    expect(settlement.retained).toBe(false);
    // 账本在收尾后重建出 destroyed 记录（缺席 = 空账本，销毁钩子如实不动 —— 不伪造补账）。
    const records = await readWorkspaceLedger(dataDir);
    expect(records).toHaveLength(0);
    expect(logs.join('\n')).not.toContain('落账失败');
  });
});
