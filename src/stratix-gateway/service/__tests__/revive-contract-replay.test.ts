/**
 * 文件职责：**复活合同回放**（revive contract replay · @since task_1798373071693_1）的钉子回归 ——
 *
 * 复活链（重启 → 开机对账转 queued + restartResume 标记 → task-service 续跑 restore → spawn）
 * 找回租约后、spawn 前，把**任务行（character_tasks.task_meta.workspace.delivery）里持久化的
 * 原派单合同**回放进 task-workspaces 登记处条目（`entry.delivery`）：不一致才写，一致零动作，
 * 读不到真相 ⇒ 显式降级留痕、绝不静默窄化。
 *
 * 事故实证（task_1798366969699_57 · 2026-12-27）：派单面 SPEC 指名要改 src/core/mission，
 *   合同没给 ⇒ R1 被 oomd 杀、父会话落 WIP 快照（9 文件）⇒ R2 复活续跑被同一份窄合同审计
 *   **继承的 WIP 改动** ⇒ out_of_contract 判死。当时复活链上没有回放/降级机制。
 *
 * 覆盖口径：
 *   ① ★窄登记处 + 宽任务行 ⇒ restore 后登记处合同被整对象回放（含 A），且**真 Node 托管器**
 *      buildLease 的 reviewDelivery 按**回放后的合同**裁决：verdict passed、writeScope.allowedPaths
 *      含 A、无 writeScopeDecisions —— 与事故现场「继承的 WIP 改动被判 out_of_contract」同构；
 *   ② 对照案：窄合同原样（不套回放包裹）⇒ 同一改动 verdict failed / write_scope_violation、
 *      violations 点名 A（证明 ① 的 passed 确实来自回放，不是门禁变宽松）；
 *   ③ 一致 ⇒ 零动作（outcome identical），登记处字节不动、deliveryAudit 留痕字段不被抹掉；
 *   ④ 任务行缺（单例库未初始化）⇒ 降级留痕 db_unavailable、登记处合同原样、续跑继续；
 *   ⑤ restore null 原样透传（不追加动作）；⑥ prepare 逐字透传 + base 无 restore ⇒ 包裹器无 restore。
 *
 * why 真 git / 真登记处 / 真单例库：回放判据是「规范化 JSON 相等」与「登记处读-改-写原子生效」，
 *   verdict 判据是门禁自己认不认 —— mock 证明不了任何事（与 revive-wip-snapshot.test.ts 同一纪律）。
 */

import { execFileSync } from 'child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { destroyDatabase, getDatabase, initializeDatabase } from '../../../stratix-database';
import { ensureCharacterTasksTable } from '../../../app/services/persistence/task-record-dao';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import type { TaskDeliveryContract } from '../../../core/types';
import type {
  TaskDeliveryAuditRecord,
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../../app/services/task-workspace-lifecycle';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
  updateTaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryEntry,
} from '../../../app/services/task-workspace-lifecycle-node';
import { withReviveContractReplayLifecycle } from '../revive-contract-replay';

const TASK_ID = 'task_1798366969699_57';

interface RepoFixture {
  readonly repo: string;
  readonly worktree: string;
  cleanup: () => Promise<void>;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

/** 真仓库 + linked worktree（托管 worktree 形态；真 restore 的 pathExists 腿要目录真实在盘）。 */
async function makeRepoWithWorktree(prefix: string): Promise<RepoFixture> {
  const base = await mkdtemp(path.join(os.tmpdir(), prefix));
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'wt');
  await mkdir(repo, { recursive: true });
  git(repo, ['init', '-q', '.']);
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.stratix-scratch/\n', 'utf8');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, ['add', '.gitignore', 'tracked.txt']);
  git(repo, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=worker', 'commit', '-q', '-m', 'init']);
  const baseCommit = git(repo, ['rev-parse', 'HEAD']).trim();
  git(repo, ['worktree', 'add', '-q', '-b', 'stratix/task_replay_test', worktree]);
  return {
    repo,
    worktree,
    cleanup: async () => {
      await rm(base, { recursive: true, force: true });
    },
  };
}

/** 轮询到 `<dataDir>/stratix.db.sqlite` 稳定：连续 3 次同尺寸 + 至少一次同 mtime（秒级）。
 *  sql.js 内存库写侧是 100ms 防抖落盘，teardown 等 it 稳再删目录，别让防抖定时器往已删目录里写。 */
async function waitForStableDbFile(dbPath: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  let previousSize = -1;
  let stableReads = 0;
  let sawSameMtime = false;
  let previousMtimeSeconds = -1;
  while (Date.now() < deadline) {
    const stats = statSync(dbPath, { throwIfNoEntry: false });
    if (!stats) {
      stableReads = 0;
      sawSameMtime = false;
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    if (stats.size === previousSize) {
      stableReads += 1;
      if (Math.floor(stats.mtimeMs / 1000) === previousMtimeSeconds) sawSameMtime = true;
    } else {
      stableReads = 0;
      sawSameMtime = false;
    }
    if (stableReads >= 3 && sawSameMtime) return;
    previousSize = stats.size;
    previousMtimeSeconds = Math.floor(stats.mtimeMs / 1000);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('stratix.db.sqlite 迟迟不稳定（防抖落盘未收敛）');
}

function registryMtimeMs(dataDir: string): number {
  return statSync(path.join(dataDir, 'task-workspaces', 'registry.json')).mtimeMs;
}

function sidecarPath(dataDir: string): string {
  return path.join(dataDir, 'task-artifacts', TASK_ID, 'revive-contract-replay.json');
}

/** 真单例库 + character_tasks 最小行：task_meta.workspace.delivery = 派单时持久化的原合同。 */
async function seedTaskRow(dataDir: string, delivery: TaskDeliveryContract): Promise<SqliteDatabaseLike> {
  await initializeDatabase({ dataDir });
  const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
  ensureCharacterTasksTable(db);
  const taskMeta = { workspace: { delivery } };
  db.prepare(
    'INSERT INTO character_tasks (id, character_id, prompt, status, created_at, task_meta) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(TASK_ID, 'char-1', '干活', 'running', 1, JSON.stringify(taskMeta));
  return db;
}

/** 窄登记处条目（task-execution 装配链 prepare 时的形态）：合同缺 A。 */
async function seedNarrowRegistryEntry(
  dataDir: string,
  fixture: RepoFixture,
  baseCommit: string,
  overrides: Partial<TaskWorkspaceRegistryEntry> = {},
): Promise<void> {
  const entry: TaskWorkspaceRegistryEntry = {
    taskId: TASK_ID,
    sourceRoot: fixture.repo,
    directory: fixture.worktree,
    branch: 'stratix/task_replay_test',
    baseRef: 'master',
    baseCommit,
    retainRequested: true,
    state: 'active',
    createdAt: new Date().toISOString(),
    delivery: {
      allowedPaths: ['src/stratix-gateway'],
      forbiddenPaths: ['vendor', 'package.json', 'package-lock.json'],
      verificationCommands: [],
    },
    ...overrides,
  };
  await updateTaskWorkspaceRegistryEntry(dataDir, entry);
}

/** worktree 压上合同外改动并**提交**（m57 现场：父会话 WIP 快照把继承改动入了册，G2 按 base..HEAD 审它）。 */
async function commitOutOfContractChange(fixture: RepoFixture): Promise<void> {
  await mkdir(path.join(fixture.worktree, 'src', 'core', 'mission'), { recursive: true });
  await writeFile(
    path.join(fixture.worktree, 'src', 'core', 'mission', 'failed-delivery-disposition.ts'),
    'export const disposition = "wip";\n',
    'utf8',
  );
  git(fixture.worktree, ['add', 'src/core/mission/failed-delivery-disposition.ts']);
  git(fixture.worktree, [
    '-c', 'user.email=stratix@localhost', '-c', 'user.name=Stratix',
    'commit', '-q', '-m', `chore(stratix): WIP snapshot ${TASK_ID}`,
  ]);
}

/** 真 Node 托管器（restore 走真实现：登记处读、pathExists、buildLease 全真实）， rescue 给 no-op 桩。 */
function stubNodeLifecycle(dataDir: string): TaskWorkspaceLifecycle {
  const real = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: async () => null,
  });
  return { prepare: real.prepare, restore: real.restore! };
}

function leaseRefOf(directory: string, baseCommit: string, dataDir: string): TaskWorkspaceLeaseRef {
  return {
    taskId: TASK_ID,
    directory,
    branch: 'stratix/task_replay_test',
    baseCommit,
    executionEnvironment: { dataDir, logDir: dataDir },
  };
}

/** 极简租约壳（m1 测试同款）：假 base.restore 返回它，包裹器只消费 ref.taskId。 */
function shellLease(directory: string, ref: TaskWorkspaceLeaseRef): TaskWorkspaceLease {
  return {
    cwd: directory,
    branch: ref.branch,
    baseCommit: ref.baseCommit,
    executionEnvironment: ref.executionEnvironment,
    reviewDelivery: async () => null,
    settle: async () => ({
      directory,
      branch: ref.branch,
      headCommit: git(directory, ['rev-parse', 'HEAD']).trim(),
      retained: true,
      artifactDirectory: null,
    }),
  };
}

/** 假 base：restore 返回指向真 worktree 的租约壳（verdict 案不用它，走真 Node 托管器）。 */
function fakeLifecycle(directory: string, baseCommit: string): TaskWorkspaceLifecycle {
  return {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => {
      throw new Error(`prepare 不该被复活链调用（${input.taskId}）`);
    },
    restore: async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> =>
      shellLease(directory, ref),
  };
}

/** verdict 案共用的 G2 审计留痕（identical 案塞进登记条目，断言回放不抹历史字段）。 */
function minimalAuditRecord(): TaskDeliveryAuditRecord {
  return {
    version: 1,
    taskId: TASK_ID,
    status: 'failed',
    failureCode: 'write_scope_violation',
    baseCommit: 'base',
    headCommit: 'head',
    changes: [],
    verificationCommands: [],
    verification: [],
    writeScope: { status: 'failed', allowedPaths: [], forbiddenPaths: [], violations: [] },
    auditPath: '/tmp/unused-delivery.json',
    startedAt: '2026-12-27T10:00:00.000Z',
    endedAt: '2026-12-27T10:01:00.000Z',
  };
}

describe('复活合同回放 —— restore 接缝', () => {
  it('★ 窄登记处 + 宽任务行 ⇒ 回放生效，reviewDelivery 按回放后合同裁决 passed', async () => {
    const fixture = await makeRepoWithWorktree('stratix-replay-pass-');
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-pass-data-'));
    const logs: string[] = [];
    try {
      // 派单时的原合同（m57 同构：含 SPEC 点名的 src/core/mission 前缀）。
      // verificationCommands 放一条必过最小命令：reviewer 的 normalize 要求合同命令**非空**
      //（空 ⇒ delivery_evidence_incomplete 判不了 writeScope，证据不完整）。
      const original: TaskDeliveryContract = {
        allowedPaths: ['src/stratix-gateway', 'src/core/mission'],
        forbiddenPaths: ['vendor', 'package.json', 'package-lock.json'],
        verificationCommands: ['node -e "process.exit(0)"'],
      };
      await seedTaskRow(dataDir, original);
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      await seedNarrowRegistryEntry(dataDir, fixture, before);
      await commitOutOfContractChange(fixture);

      const lifecycle = withReviveContractReplayLifecycle(stubNodeLifecycle(dataDir), {
        dataDir,
        logger: (line) => logs.push(line),
      });
      const lease = await lifecycle.restore!(leaseRefOf(fixture.worktree, before, dataDir));
      expect(lease).not.toBeNull();

      // 断言 1：登记处合同被整对象回放（三基础键之外的键也按原对象替换）。
      const entries = await readTaskWorkspaceRegistry(dataDir);
      const replayed = entries.find((item) => item.taskId === TASK_ID);
      expect(replayed?.delivery).toEqual(original);

      // 断言 2（verdict 级）：reviewDelivery 用回放后的合同裁决继承改动 ⇒ passed 且 allowedPaths 含 A。
      const review = await lease!.reviewDelivery();
      expect(review?.status).toBe('passed');
      expect(review?.audit.writeScope.status).toBe('passed');
      expect(review?.audit.writeScope.allowedPaths).toContain('src/core/mission');
      // 灰区判定留痕不出现：A 前缀已在生效 allowedPaths ⇒ 不再有 out_of_contract 判死。
      expect((review?.audit as unknown as Record<string, unknown>).writeScopeDecisions).toBeUndefined();

      // 断言 3：回放留痕（侧车 outcome=replayed + 日志前缀）。
      const sidecar = JSON.parse(await readFile(sidecarPath(dataDir), 'utf8')) as { outcome: string };
      expect(sidecar.outcome).toBe('replayed');
      expect(logs.join('\n')).toContain('[revive-contract-replay]');
      expect(logs.join('\n')).toContain('已按任务行回放');
    } finally {
      destroyDatabase();
      await waitForStableDbFile(path.join(dataDir, 'stratix.db.sqlite'));
      await rm(dataDir, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

  it('对照案：窄合同原样（不套回放包裹）⇒ reviewDelivery 判 failed / write_scope_violation', async () => {
    const fixture = await makeRepoWithWorktree('stratix-replay-fail-');
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-fail-data-'));
    try {
      const original: TaskDeliveryContract = {
        allowedPaths: ['src/stratix-gateway', 'src/core/mission'],
        forbiddenPaths: ['vendor', 'package.json', 'package-lock.json'],
        // verificationCommands 放一条必过最小命令（同正案）：空 ⇒ reviewer 判证据不完整。
        verificationCommands: ['node -e "process.exit(0)"'],
      };
      await seedTaskRow(dataDir, original);
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      // 窄登记合同也要非空合同命令（reviewer normalize 同一要求）⇒ 用 overrides 覆盖 delivery。
      await seedNarrowRegistryEntry(dataDir, fixture, before, {
        delivery: {
          allowedPaths: ['src/stratix-gateway'],
          forbiddenPaths: ['vendor', 'package.json', 'package-lock.json'],
          verificationCommands: ['node -e "process.exit(0)"'],
        },
      });
      await commitOutOfContractChange(fixture);

      // 不套回放包裹器（对照 = m57 复活链修前形态）：同一改动、同一份窄合同。
      const lease = await stubNodeLifecycle(dataDir).restore!(leaseRefOf(fixture.worktree, before, dataDir));
      expect(lease).not.toBeNull();
      const review = await lease!.reviewDelivery();
      expect(review?.status).toBe('failed');
      expect(review?.failureCode).toBe('write_scope_violation');
      expect(review?.audit.writeScope.status).toBe('failed');
      expect(review?.audit.writeScope.violations).toContain('src/core/mission/failed-delivery-disposition.ts');

      // 登记处合同未被回放（对照案没有包裹器）。
      const entries = await readTaskWorkspaceRegistry(dataDir);
      const untouched = entries.find((item) => item.taskId === TASK_ID);
      expect(untouched?.delivery?.allowedPaths).toEqual(['src/stratix-gateway']);
      // 对照案没有回放包裹器 ⇒ 无侧车留痕。
      expect(existsSync(sidecarPath(dataDir))).toBe(false);
    } finally {
      destroyDatabase();
      await waitForStableDbFile(path.join(dataDir, 'stratix.db.sqlite'));
      await rm(dataDir, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

  it('登记处合同与任务行一致 ⇒ 零动作（identical），登记处字节不动、历史留痕不抹', async () => {
    const fixture = await makeRepoWithWorktree('stratix-replay-same-');
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-same-data-'));
    const logs: string[] = [];
    try {
      // 键序不同的同义合同：规范化比较必须判「一致」，不能因键序改写登记处。
      const original: TaskDeliveryContract = {
        verificationCommands: [],
        forbiddenPaths: ['vendor', 'package.json', 'package-lock.json'],
        allowedPaths: ['src/stratix-gateway'],
      };
      await seedTaskRow(dataDir, original);
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      const audit = minimalAuditRecord();
      await seedNarrowRegistryEntry(dataDir, fixture, before, { deliveryAudit: audit });
      const mtimeBefore = registryMtimeMs(dataDir);

      const lifecycle = withReviveContractReplayLifecycle(stubNodeLifecycle(dataDir), {
        dataDir,
        logger: (line) => logs.push(line),
      });
      const lease = await lifecycle.restore!(leaseRefOf(fixture.worktree, before, dataDir));
      expect(lease).not.toBeNull();

      // 登记处字节不动 + deliveryAudit 历史留痕原样。
      expect(registryMtimeMs(dataDir)).toBe(mtimeBefore);
      const entries = await readTaskWorkspaceRegistry(dataDir);
      const entry = entries.find((item) => item.taskId === TASK_ID);
      expect(entry?.deliveryAudit).toEqual(audit);
      // 侧车留痕 outcome=identical。
      const sidecar = JSON.parse(await readFile(sidecarPath(dataDir), 'utf8')) as { outcome: string };
      expect(sidecar.outcome).toBe('identical');
      expect(logs.join('\n')).toContain('一致，零动作');
    } finally {
      destroyDatabase();
      await waitForStableDbFile(path.join(dataDir, 'stratix.db.sqlite'));
      await rm(dataDir, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

  it('任务行读不到（单例库未初始化）⇒ 降级留痕 db_unavailable，登记处合同原样，续跑继续', async () => {
    const fixture = await makeRepoWithWorktree('stratix-replay-degrade-');
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-degrade-data-'));
    const logs: string[] = [];
    try {
      // 不初始化数据库（进程内单例缺失 ⇒ getDatabase throw）。
      const before = git(fixture.worktree, ['rev-parse', 'HEAD']).trim();
      await seedNarrowRegistryEntry(dataDir, fixture, before);

      const lifecycle = withReviveContractReplayLifecycle(stubNodeLifecycle(dataDir), {
        dataDir,
        logger: (line) => logs.push(line),
      });
      const lease = await lifecycle.restore!(leaseRefOf(fixture.worktree, before, dataDir));
      expect(lease).not.toBeNull(); // no-throw：续跑继续。

      // 登记处合同原样（禁静默窄化 = 也不乱动）。
      const entries = await readTaskWorkspaceRegistry(dataDir);
      const entry = entries.find((item) => item.taskId === TASK_ID);
      expect(entry?.delivery?.allowedPaths).toEqual(['src/stratix-gateway']);
      // 降级留痕（词表 reason + 日志）。
      const sidecar = JSON.parse(await readFile(sidecarPath(dataDir), 'utf8')) as {
        outcome: string;
        reason?: string;
      };
      expect(sidecar.outcome).toBe('degraded');
      expect(sidecar.reason).toBe('db_unavailable');
      expect(logs.join('\n')).toContain('合同回放降级');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
      await fixture.cleanup();
    }
  });

  it('restore 返回 null 原样透传（登记不一致 = 复活本就失败，不追加动作）', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-null-'));
    try {
      const base: TaskWorkspaceLifecycle = {
        prepare: async () => {
          throw new Error('prepare 不该被调');
        },
        restore: async () => null,
      };
      const lifecycle = withReviveContractReplayLifecycle(base, { dataDir });
      await expect(
        lifecycle.restore!(leaseRefOf('/tmp/whatever', 'head', dataDir)),
      ).resolves.toBeNull();
      // null 透传前不该产生任何回放留痕。
      expect(existsSync(sidecarPath(dataDir))).toBe(false);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('prepare 逐字透传；base 无 restore ⇒ 包裹器无 restore（形状不变纪律）', async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-replay-shape-'));
    try {
      const probe: TaskWorkspaceLease = {
        cwd: '/tmp/whatever',
        branch: 'stratix/probe',
        baseCommit: 'head',
        executionEnvironment: {},
        reviewDelivery: async () => null,
        settle: async () => ({
          directory: '/tmp/whatever',
          branch: 'stratix/probe',
          headCommit: 'head',
          retained: true,
          artifactDirectory: null,
        }),
      };
      const base: TaskWorkspaceLifecycle = {
        prepare: async () => probe,
      };
      const lifecycle = withReviveContractReplayLifecycle(base, { dataDir });
      await expect(lifecycle.prepare({
        taskId: 'task_x',
        sourceCwd: '/tmp',
        workspace: {},
      })).resolves.toBe(probe);
      expect(lifecycle.restore).toBeUndefined();
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
