/**
 * 文件职责：**对账孤儿回收建议清单 → 既有 reclaim 执行链接线壳**的守卫
 *   （task_1797421491856_15 · §6.3③）。
 *
 * 钉住四条硬约束：
 *   ① 清单 → 候选转换且**真删**：registered=true + 形状合规的建议经既有执行链真删工作区
 *      （现场保全 / 登记剪除 / 生命周期账本记账全在本体内，本壳零语义）；
 *   ② 零依赖校验不过的条目**原样留在建议**：registered=false（登记处外）与形状不合规
 *      （managedWorkspaceDirectory 预检拒收）都进 rejected，不调执行链、零写动作；
 *   ③ 执行链判 skip 的建议（信封未读等既有否定判据）也算拒收面，如实计进 rejected；
 *   ④ 审计留痕：`<dataDir>/workspace-reclaim-audit.jsonl` 追加一行，含
 *      `source: 'reconcile-suggestions'`（来源 = 对账建议清单）与建议条目数。
 *
 * 输入：**真落盘夹具** —— 真 git 仓库 + 真 worktree + 真手写登记处 + 真 SQLite
 *   （`new Database(file)` 适配器 + ensureCharacterTasksTable），不 mock git / 登记 / 库。
 * 禁止事项：不打桩既有执行链（executeTaskWorkspaceReclaim 原样调用）；不改本体语义。
 */

import { execFile } from 'child_process';
import fsSync from 'fs';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { readTaskWorkspaceRegistry } from '../../../app/services/task-workspace-lifecycle-node';
import { Database } from '../../../stratix-database/sqlite-adapter';
import { markTaskEnvelopeRead } from '../../../app/services/task-envelope-read';
import {
  feedReconcileSuggestions,
  type ReconcileSuggestionFeederOptions,
} from '../reconcile-suggestion-feeder';
import type {
  TaskWorkspaceReclaimSuggestion,
  TaskWorkspaceReconcileReport,
} from '../../../app/services/task-workspace-reconcile-node';

const NOW = Date.parse('2026-12-18T00:00:00.000Z');
const temps: string[] = [];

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
  const directory = await tempDir('stratix-feeder-repo-');
  await git(directory, ['init', '-q']);
  await git(directory, ['config', 'user.name', 'Feeder Test']);
  await git(directory, ['config', 'user.email', 'feeder-test@example.invalid']);
  await fs.writeFile(path.join(directory, 'tracked.txt'), 'base\n', 'utf8');
  await git(directory, ['add', 'tracked.txt']);
  await git(directory, ['commit', '-q', '-m', 'base']);
  return directory;
}

/** 打开一份隔离的临时数据根 + 真 SQLite（真落盘；跑完 close + rm）。 */
async function openFixture(tag: string): Promise<{
  dataDir: string;
  db: SqliteDatabaseLike;
  close: () => void;
}> {
  const dataDir = await tempDir(`stratix-feeder-${tag}-`);
  const database = new Database(path.join(dataDir, 'tasks.sqlite'));
  await database.initialize();
  const db = database as unknown as SqliteDatabaseLike;
  ensureCharacterTasksTable(db);
  return {
    dataDir,
    db,
    close: () => {
      database.close(true);
    },
  };
}

/** 一条终态任务行（character_tasks 表）。 */
function taskRow(patch: { id: string } & Partial<PersistedTaskRecord>): PersistedTaskRecord {
  return {
    characterId: 'ch_feeder',
    prompt: '把基地东侧的补给线修好',
    status: 'completed',
    output: '',
    createdAt: NOW - 3_600_000,
    startedAt: NOW - 3_000_000,
    endedAt: null,
    ...patch,
  };
}

/** 在登记处放一条 retained 条目（目录已建好：真 worktree），返回登记目录。 */
async function seedRegisteredWorkspace(
  dataDir: string,
  repo: string,
  taskId: string
): Promise<string> {
  const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
  const branch = `autopilot/${taskId}`;
  await git(repo, ['worktree', 'add', '-q', '-b', branch, directory]);
  const baseCommit = await git(repo, ['rev-parse', 'HEAD']);
  const entry = {
    taskId,
    sourceRoot: repo,
    directory,
    branch,
    baseRef: 'HEAD',
    baseCommit,
    retainRequested: true,
    retainExplicit: false,
    state: 'retained' as const,
    createdAt: new Date(NOW - 3 * 3_600_000).toISOString(),
    endedAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    outcome: 'completed' as const,
  };
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const registry = await readTaskWorkspaceRegistry(dataDir);
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  await fs.writeFile(
    registryPath,
    `${JSON.stringify({ version: 1, tasks: [...registry, entry] }, null, 2)}\n`,
    'utf8'
  );
  return directory;
}

/** 结果信封已读标记（envelope-read.json —— 既有读口的手写夹具口径）。 */
async function seedEnvelopeRead(dataDir: string, taskId: string): Promise<void> {
  await markTaskEnvelopeRead(dataDir, taskId, { at: new Date(NOW).toISOString() });
}

/** 一份孤儿-only 的对账报告（deaths 桶为空 —— 喂入排在判死早退之前的接缝前提）。 */
function orphanReport(suggestions: readonly TaskWorkspaceReclaimSuggestion[]): TaskWorkspaceReconcileReport {
  return {
    startedAt: NOW - 60_000,
    finishedAt: NOW,
    plan: {
      rescues: [],
      deaths: [],
      orphans: [],
      liveWithoutTask: [],
      deferred: [],
      consistent: [],
      stats: {
        rosterInflight: 0,
        ledgerActive: 0,
        liveWorkers: 0,
        workspaces: suggestions.length,
        rescues: 0,
        deaths: 0,
        orphans: suggestions.length,
      },
    },
    rescued: [],
    ledgerDead: [],
    reclaimSuggestions: suggestions,
    gaps: [],
  };
}

function suggestion(patch: Partial<TaskWorkspaceReclaimSuggestion> & { taskId: string; directory: string }): TaskWorkspaceReclaimSuggestion {
  return {
    branch: `autopilot/${patch.taskId}`,
    action: 'reclaim_workspace',
    reason: 'branch_not_merged',
    registered: true,
    ...patch,
  };
}

function feederOptions(dataDir: string, db: SqliteDatabaseLike): ReconcileSuggestionFeederOptions {
  return { dataDir, db, now: () => NOW, logger: () => undefined };
}

function readAuditLines(auditPath: string): Array<Record<string, unknown>> {
  if (!fsSync.existsSync(auditPath)) return [];
  return fsSync
    .readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((row) => row.length > 0)
    .map((row) => JSON.parse(row) as Record<string, unknown>);
}

// ============================================================================
// ① 清单 → 候选转换且真删（既有执行链原样跑）
// ============================================================================

describe('对账建议清单喂入（task_1797421491856_15）', () => {
  it('① registered 且形状合规的建议：经既有执行链真删工作区 + 审计行带来源与条目数', async () => {
    const repo = await makeRepo();
    const { dataDir, db, close } = await openFixture('reclaim');
    try {
      const taskId = 'task_feeder_ok';
      const directory = await seedRegisteredWorkspace(dataDir, repo, taskId);
      await upsertTask(db, taskRow({ id: taskId, status: 'completed' }));
      await seedEnvelopeRead(dataDir, taskId);
      const artifactDirectory = path.join(dataDir, 'task-artifacts', taskId);

      const result = await feedReconcileSuggestions(
        orphanReport([
          suggestion({
            taskId,
            directory,
            action: 'reclaim_workspace',
            reason: 'branch_not_merged',
          }),
        ]),
        feederOptions(dataDir, db)
      );

      // 真删：目录不在了；现场保全在 task-artifacts；登记条目被既有链剪掉。
      expect(fsSync.existsSync(directory)).toBe(false);
      expect(fsSync.existsSync(artifactDirectory)).toBe(true);
      const registry = await readTaskWorkspaceRegistry(dataDir);
      expect(registry.find((entry) => entry.taskId === taskId)).toBeUndefined();
      // 回执计数（建议 1 条：收 1 / 真删 1 / 拒 0）。
      expect(result).toEqual({
        suggestionCount: 1,
        acceptedCount: 1,
        rejectedCount: 0,
        executedCount: 1,
        failedCount: 0,
        auditAppended: true,
      });
      // 审计行：来源 = 对账建议清单，条目数与计数同份真相。
      const lines = readAuditLines(path.join(dataDir, 'workspace-reclaim-audit.jsonl'));
      expect(lines).toHaveLength(1);
      expect(lines[0]['source']).toBe('reconcile-suggestions');
      expect(lines[0]['suggestionCount']).toBe(1);
      expect(lines[0]['acceptedCount']).toBe(1);
      expect(lines[0]['rejectedCount']).toBe(0);
      expect(lines[0]['executedCount']).toBe(1);
      expect(lines[0]['rejected']).toEqual([]);
    } finally {
      close();
    }
  }, 60_000);

  it('② registered=false（登记处外）：拒收、原样留在建议、不调执行链（零写动作）', async () => {
    const { dataDir, db, close } = await openFixture('unregistered');
    try {
      const taskId = 'task_feeder_unreg';
      // 登记处外：目录按托管形状摆好（骗过形状预检），但登记处没有条目。
      const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
      await fs.mkdir(directory, { recursive: true });

      const result = await feedReconcileSuggestions(
        orphanReport([
          suggestion({ taskId, directory, registered: false, reason: 'registry_missing' }),
        ]),
        feederOptions(dataDir, db)
      );

      // 目录原样在（没有执行链碰过它）；建议语义如实。
      expect(fsSync.existsSync(directory)).toBe(true);
      expect(result.suggestionCount).toBe(1);
      expect(result.acceptedCount).toBe(0);
      expect(result.rejectedCount).toBe(1);
      expect(result.executedCount).toBe(0);
      expect(result.failedCount).toBe(0);
      // 登记处没有被凭空造出来。
      expect(await readTaskWorkspaceRegistry(dataDir)).toHaveLength(0);
      // 审计行仍留痕（有建议就有审计行），拒收原因如实。
      const lines = readAuditLines(path.join(dataDir, 'workspace-reclaim-audit.jsonl'));
      expect(lines).toHaveLength(1);
      expect(lines[0]['source']).toBe('reconcile-suggestions');
      expect(lines[0]['rejected']).toEqual([{ taskId, reason: 'registry_missing' }]);
    } finally {
      close();
    }
  }, 60_000);

  it('③ 形状不合规（目录在托管根外）：managedWorkspaceDirectory 预检拒收，不调执行链', async () => {
    const repo = await makeRepo();
    const { dataDir, db, close } = await openFixture('unsafe');
    try {
      const taskId = 'task_feeder_unsafe';
      const directory = await seedRegisteredWorkspace(dataDir, repo, taskId);
      // 把登记条目的 directory 改成托管根外的路径（形状预检必须拒）。
      const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
      const registry = await readTaskWorkspaceRegistry(dataDir);
      const tasks = registry.map((entry) =>
        entry.taskId === taskId ? { ...entry, directory: path.join(repo, 'escaped') } : entry
      );
      await fs.writeFile(
        registryPath,
        `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`,
        'utf8'
      );
      await upsertTask(db, taskRow({ id: taskId, status: 'completed' }));
      await seedEnvelopeRead(dataDir, taskId);

      const result = await feedReconcileSuggestions(
        orphanReport([suggestion({ taskId, directory: path.join(repo, 'escaped') })]),
        feederOptions(dataDir, db)
      );

      // 建议里的 directory 没被删（repo 下本来也没有它，登记条目原样还在 ⇒ 执行链没跑）。
      expect(result.acceptedCount).toBe(0);
      expect(result.rejectedCount).toBe(1);
      expect(result.executedCount).toBe(0);
      const after = await readTaskWorkspaceRegistry(dataDir);
      expect(after.find((entry) => entry.taskId === taskId)?.directory).toBe(
        path.join(repo, 'escaped')
      );
      const lines = readAuditLines(path.join(dataDir, 'workspace-reclaim-audit.jsonl'));
      expect(lines).toHaveLength(1);
      expect(lines[0]['rejected']).toEqual([{ taskId, reason: 'unsafe_directory' }]);
    } finally {
      close();
    }
  }, 60_000);

  it('④ 执行链判 skip（信封未读）：建议进拒收面、目录原样保留', async () => {
    const repo = await makeRepo();
    const { dataDir, db, close } = await openFixture('skip');
    try {
      const taskId = 'task_feeder_skip';
      const directory = await seedRegisteredWorkspace(dataDir, repo, taskId);
      await upsertTask(db, taskRow({ id: taskId, status: 'completed' }));
      // 不写 envelope-read.json ⇒ 既有判据 envelope_not_read ⇒ skip。
      // 防回归钉（task_1798151259270_1）：skip 判据单源 = 既有链的 decideWorkspaceReclaim，
      // 本壳不自造第二判据，且必须把注入时钟 now 原样透传给执行链 —— 否则执行链退回真实
      // Date.now() 算保留期，夹具锚点 NOW + retainDays 落进真实过去后，envelope_not_read
      // 会被翻案成 retentionExpired ⇒ 信封未读目录被误删（本测试即那次红的第一现场）。

      const result = await feedReconcileSuggestions(
        orphanReport([suggestion({ taskId, directory })]),
        feederOptions(dataDir, db)
      );

      // 目录仍在（既有链判 skip 不删）；建议被如实计入拒收面。
      expect(fsSync.existsSync(directory)).toBe(true);
      expect(result.acceptedCount).toBe(1);
      expect(result.rejectedCount).toBe(1);
      expect(result.executedCount).toBe(0);
      expect(result.failedCount).toBe(0);
      const registry = await readTaskWorkspaceRegistry(dataDir);
      expect(registry.find((entry) => entry.taskId === taskId)).toBeDefined();
      const lines = readAuditLines(path.join(dataDir, 'workspace-reclaim-audit.jsonl'));
      expect(lines).toHaveLength(1);
      expect(lines[0]['executedCount']).toBe(0);
      expect(lines[0]['rejected']).toEqual([
        { taskId, reason: 'envelope_not_read' },
      ]);
    } finally {
      close();
    }
  }, 60_000);

  it('⑤ 清单为空：零动作、零审计行', async () => {
    const { dataDir, db, close } = await openFixture('empty');
    try {
      const result = await feedReconcileSuggestions(orphanReport([]), feederOptions(dataDir, db));
      expect(result).toEqual({
        suggestionCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        executedCount: 0,
        failedCount: 0,
        auditAppended: false,
      });
      expect(fsSync.existsSync(path.join(dataDir, 'workspace-reclaim-audit.jsonl'))).toBe(false);
    } finally {
      close();
    }
  }, 60_000);
});
