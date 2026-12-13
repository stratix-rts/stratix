/**
 * 文件职责：**默认沙盒在 service 组合根的接线**单测（task_181 / M1-07）——
 *   验「组合根接线」这一层（app/services/persistence/default-sandbox.ts 的单测见
 *   src/app/__tests__/persistence/default-sandbox.test.ts）：
 *     ① boot 后 `WorldState.projectInstances` **恒含默认沙盒** ⇒ 大厅有卡（数据在位）；
 *     ② boot 后 `project.enter(DEFAULT_INSTANCE_ID)` **能进** ⇒ 存量数据可达（R1-04）。
 * 输入：真 SQLite 文件库（临时目录，跑完删掉）+ 真的 core runtime。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 —— 这里验的就是「真库真进副本」，mock 掉就什么都没验；
 *   2. 直接往 store 塞角色来「造」存量数据 —— 角色必须经**真实库**进来。
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  ensureGameSaveTables,
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { ORPHAN_TASK_INTERRUPT_REASON } from '../../../app/services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadRecentTasks,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../../app/services/task-result-node';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';
import { Database } from '../../../stratix-database/sqlite-adapter';

import { bootStratixService } from '../boot';

/** 一条角色档案（持久化行 —— **没有 instance 列**，即「旧数据」）。 */
function characterRecord(id: string, name: string): PersistedCharacterRecord {
  return {
    id,
    name,
    agentKind: 'claude-code',
    persona: '干活的',
    level: 2,
    exp: 30,
    appearanceJson: null,
    bodyType: null,
    skinId: 'skin-default',
    externalSessionId: null,
    contextEnabled: true,
    createdAt: 1,
  };
}

describe('默认沙盒在 service 组合根的接线（task_181 / M1-07）', () => {
  let dir: string;
  let db: SqliteDatabaseLike;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-sandbox-boot-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  it('boot：实例清单恒含默认沙盒（大厅卡的数据源就位）', () => {
    const store = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });

    const instances = store.getState().projectInstances ?? [];
    const sandbox = instances.find((view) => view.instanceId === DEFAULT_INSTANCE_ID);
    expect(sandbox).toBeDefined();
    expect(sandbox?.sandbox).toBe(true);
    // path = 进程 cwd 快照（绝对路径 —— dsh 的 workspace 挂载要拿它比对 realpath）。
    expect(path.isAbsolute(sandbox?.path ?? '')).toBe(true);

    booted.stop();
  });

  it('boot：project.enter(DEFAULT_INSTANCE_ID) 能进 ⇒ 存量数据可达（R1-04）', async () => {
    upsertCharacters(db, [characterRecord('ch-sandbox-boot', '存量角色')]);

    const store = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });

    emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
    await new Promise((resolve) => setImmediate(resolve));

    expect(store.getState().activeInstanceId).toBe(DEFAULT_INSTANCE_ID);
    expect(store.getState().characters.some((c) => c.id === 'ch-sandbox-boot')).toBe(true);

    booted.stop();
  });
});

// ============================================================================
// 开机恢复：孤儿 running 任务对账（task_243）
// ============================================================================

/**
 * 真机事故（task_1796484860562_16）：
 *   23:34 创建并进入 running；23:41:54 专用服务重启后对应 `claude` 进程已不存在；
 *   到 23:56 SQLite `character_tasks` 该行仍是 `status=running / ended_at=NULL`，
 *   MCP 结果信封也仍 running ⇒ 用户看到「一直在跑但其实没人跑」。
 *
 * 根因（本组测试锁定的接缝）：
 *   旧实现把孤儿对账挂在 `createSqliteInstanceDataSource.read()` 里 —— 那是
 *   `project.enter` 的读口。开机是大厅态（`activeInstanceId = null`），**没有人进副本**
 *   ⇒ 那次 read 永远不发生 ⇒ 对账永远不做（不是「晚到写覆盖」，见报告）。
 *
 * 复现口径（全部真实件，不 mock 库、不 mock store）：
 *   ① 真 SQLite（生产同款 sql.js 适配器）+ 真 world-snapshot.json；
 *   ② 真 bootStratixService（生产组合根）；
 *   ③ **不发 project.enter** —— 这一条就是本测试与旧行为的分水岭。
 *
 * 验收（区分四份真相）：
 *   - boot 水合：快照角色进 store、开机仍是大厅态；
 *   - SQLite：孤儿 running 行在 boot 返回时**已经是 failed**（output 含中断原因、endedAt 有值）；
 *   - WorldState：进副本后 store 里的这条任务也是 failed（读侧与库同源）；
 *   - 结果信封（/api/tasks + MCP）：状态收敛成 failed；
 *   - 不变量：queued / completed / failed / cancelled 一个字都不改；副本隔离不回归；
 *     隔离工作区任务的未提交现场被保存到 task-artifacts（复用 task_163 的现场保存件）。
 */

const T0 = 1_700_000_000_000;

/**
 * 本组夹具的临时根**必须**落在真正的系统 `/tmp`，**不能**用 `os.tmpdir()`。
 *
 * why（task_243 R5）：
 *   `os.tmpdir()` 跟随 `TMPDIR`；OpenClaw 把 `TMPDIR` 指到
 *   `~/.openclaw/workspace/.openclaw/tmp` —— 那是**另一个 git 工作区内部**
 *   （`git rev-parse --show-toplevel` ⇒ `~/.openclaw/workspace`）。
 *   临时根落在那里 ⇒ 本组的「假项目 root」并不是「无仓库目录」⇒
 *   现场保存的 `git status --porcelain` 会**向上**找到那个父仓库，
 *   把 6818 处**与本任务无关**的改动当成本任务的现场 ⇒
 *   `output` 不再等于纯中断原因（本组第一条用例当场红）。
 *   显式落 `/tmp` ⇒ 临时根不在任何 git 工作区内 ⇒ 现场保存如实返回「无现场」。
 *   （同款修法与理由见 `src/app/__tests__/task-artifact-rescue.test.ts`。）
 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 一条任务行（character_tasks 表 —— service 专用拓扑里真实有写入的那张表）。 */
function taskRow(
  patch: Partial<PersistedTaskRecord> & { id: string }
): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '把基地东侧的补给线修好',
    status: 'completed',
    output: '补给线已修复。',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: T0 + 60_000,
    ...patch,
  };
}

/** 轮询等 core 裁决落地（`project.enter` 是异步链：inspect → load → 写状态）。 */
async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

/** 一个带未提交改动的真 git 仓库（隔离工作区任务的现场就在这里）。 */
function createDirtyRepo(root: string): string {
  const repo = path.join(root, 'worktree');
  fs.mkdirSync(repo);
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'orphan-boot@example.invalid');
  git(repo, 'config', 'user.name', 'Orphan Boot');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'before\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'initial');
  fs.writeFileSync(path.join(repo, 'tracked.txt'), 'interrupted\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'new.ts'), 'export const interrupted = true;\n', 'utf8');
  return repo;
}

/** 工作区登记处（task_163 的 registry.json）—— 隔离工作区任务的执行现场目录就在这行里。 */
function writeWorkspaceRegistry(
  dataDir: string,
  entry: { taskId: string; directory: string; branch: string }
): void {
  const directory = path.join(dataDir, 'task-workspaces');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'registry.json'),
    JSON.stringify({
      version: 1,
      tasks: [
        {
          taskId: entry.taskId,
          sourceRoot: entry.directory,
          directory: entry.directory,
          branch: entry.branch,
          baseRef: 'HEAD',
          baseCommit: 'HEAD',
          retainRequested: true,
          state: 'active',
          createdAt: '2026-12-05T23:34:00.000Z',
        },
      ],
    }),
    'utf8'
  );
}

describe('service 开机恢复：孤儿 running 任务对账（task_243）', () => {
  let root: string;
  let db: Database;
  let dbHandle: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-boot-orphan-'));
    db = new Database(path.join(root, 'gateway.sqlite'));
    await db.initialize();
    dbHandle = db as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(dbHandle);
    ensureCharacterTasksTable(dbHandle);
    // 快照档：一个角色（专用服务拓扑里 characters 表没有写入点，角色跨重启只认这份档）。
    snapshotPath = path.join(root, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [],
        characters: [
          {
            id: 'ch-a',
            name: '拾薪',
            agentKind: 'claude-code',
            persona: '干活的',
            level: 2,
            exp: 30,
            appearanceJson: null,
            bodyType: null,
            skinId: 'skin-default',
            externalSessionId: null,
            contextEnabled: true,
            createdAt: T0,
          },
        ],
      }),
      'utf8'
    );
  });

  afterEach(() => {
    resetBus();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function boot(store = createStore()): ReturnType<typeof bootStratixService> {
    return bootStratixService({
      store,
      db: dbHandle,
      snapshotPath,
      dataDir: root,
      detectAgents: false,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: 'wsp_other',
          projectId: 'spx_other',
          path: path.join(root, 'other'),
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
    });
  }

  test('开机即对账：running 行落 failed（原因 + endedAt），不依赖 project.enter', async () => {
    // ===== 事故现场：一条真在跑的任务 + 四个不该被碰的相位 =====
    upsertTask(
      dbHandle,
      taskRow({ id: 'task-running', status: 'running', output: '', endedAt: null })
    );
    upsertTask(
      dbHandle,
      taskRow({
        id: 'task-queued',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      })
    );
    upsertTask(dbHandle, taskRow({ id: 'task-done' }));
    upsertTask(
      dbHandle,
      taskRow({
        id: 'task-failed',
        status: 'failed',
        output: '原来就失败了',
        endedAt: T0 + 30_000,
      })
    );
    upsertTask(
      dbHandle,
      taskRow({
        id: 'task-cancelled',
        status: 'cancelled',
        output: '被取消了',
        endedAt: T0 + 20_000,
      })
    );
    // 另一个副本里同样在跑的任务（service 是唯一执行者 ⇒ 它重启后也是孤儿）。
    upsertTask(
      dbHandle,
      taskRow({
        id: 'task-other-running',
        status: 'running',
        output: '',
        endedAt: null,
        instanceId: 'wsp_other',
      })
    );

    const store = createStore();
    const booted = boot(store);

    try {
      // ★ 开机对账是异步的（现场保存是 IO）⇒ 断言前先等它**收完**（task_243 R4）。
      //   否则收尾（最终 upsert + 日志）会落到「用例已结束 / 库已关」之后 ⇒
      //   Jest 在收尾期打日志 ⇒ `Cannot log after tests are done` ⇒ 退出码 1。
      await booted.orphanReconcile;

      // ===== ① SQLite 真相：boot 返回的那一刻，孤儿行已经是 failed =====
      const rows = loadRecentTasks(dbHandle, 'ch-a', 20, { instanceId: DEFAULT_INSTANCE_ID });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const orphan = byId.get('task-running');
      expect(orphan?.status).toBe('failed');
      expect(orphan?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
      expect(typeof orphan?.endedAt).toBe('number');
      expect(orphan?.endedAt).toBeGreaterThan(0);
      // 现场没有可保存的东西时，失败原因仍只有对账死因（不编造现场）。
      expect(orphan?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);

      // ===== ② 不变量：queued / completed / failed / cancelled 一个字都不改 =====
      expect(byId.get('task-queued')).toMatchObject({
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      });
      expect(byId.get('task-done')).toMatchObject({
        status: 'completed',
        output: '补给线已修复。',
        endedAt: T0 + 60_000,
      });
      expect(byId.get('task-failed')).toMatchObject({
        status: 'failed',
        output: '原来就失败了',
        endedAt: T0 + 30_000,
      });
      expect(byId.get('task-cancelled')).toMatchObject({
        status: 'cancelled',
        output: '被取消了',
        endedAt: T0 + 20_000,
      });

      // ===== ③ 副本隔离：别的副本的孤儿行也收尾，但归属不动，沙盒读不到它 =====
      const other = loadTaskById(dbHandle, 'task-other-running');
      expect(other?.status).toBe('failed');
      expect(other?.instanceId).toBe('wsp_other');
      expect(byId.has('task-other-running')).toBe(false);

      // ===== ④ boot 水合真相：角色来自快照档；开机仍是大厅态（没有 project.enter）=====
      expect(store.getState().characters.map((character) => character.id)).toEqual(['ch-a']);
      expect(store.getState().activeInstanceId).toBeNull();
      // 任务不进内存态（进副本才读库）—— 但库里的那一行已经是终态。
      expect(store.getState().tasks).toEqual([]);

      // ===== ⑤ 结果信封真相（/api/tasks + MCP 读的是这一份）=====
      const results = createNodeTaskResultService({
        db: dbHandle,
        dataDir: root,
        store,
      });
      const envelope = await results.get('task-running');
      expect(envelope?.status).toBe('failed');

      // ===== ⑥ WorldState 真相：进副本后读回的也是 failed（读侧与库同源）=====
      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID);
      const inStore = (store.getState().tasks ?? []).find((task) => task.id === 'task-running');
      expect(inStore?.status).toBe('failed');
      expect(inStore?.endedAt).not.toBeNull();
      expect(inStore?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
    } finally {
      booted.stop();
    }
  });

  test('幂等：再开一次机不会改写已落终态的行（endedAt 不动）', async () => {
    upsertTask(
      dbHandle,
      taskRow({ id: 'task-running', status: 'running', output: '', endedAt: null })
    );

    const first = boot();
    // ★ 等第一次开机的对账收完（现场保存 + 最终 upsert + 日志）再收摊（task_243 R4）。
    await first.orphanReconcile;
    const afterFirst = loadTaskById(dbHandle, 'task-running');
    expect(afterFirst?.status).toBe('failed');
    first.stop();

    const second = boot();
    try {
      await second.orphanReconcile;
      const afterSecond = loadTaskById(dbHandle, 'task-running');
      expect(afterSecond?.status).toBe('failed');
      expect(afterSecond?.endedAt).toBe(afterFirst?.endedAt);
      expect(afterSecond?.output).toBe(afterFirst?.output);
    } finally {
      second.stop();
    }
  });

  test('隔离工作区任务：未提交现场被保存，失败原因里带上现场位置', async () => {
    const repo = createDirtyRepo(root);
    writeWorkspaceRegistry(root, {
      taskId: 'task-running',
      directory: repo,
      branch: 'stratix/task-running',
    });
    upsertTask(
      dbHandle,
      taskRow({ id: 'task-running', status: 'running', output: '', endedAt: null })
    );

    const booted = boot();
    try {
      // ★ 现场保存是对账的**异步旁路** ⇒ 等对账句柄收完（终态 + 现场 + 日志都落定）。
      //   不轮询、不加 sleep：句柄 resolve 时现场文件已经写完（task_243 R4）。
      await booted.orphanReconcile;
      const directory = path.join(root, 'task-artifacts', 'task-running');
      expect(fs.existsSync(path.join(directory, 'uncommitted.diff'))).toBe(true);
      // 现场是**那个 worktree** 的（不是主检出的）—— 任务真跑过的地方。
      expect(fs.readFileSync(path.join(directory, 'uncommitted.diff'), 'utf8')).toContain(
        'interrupted'
      );
      expect(fs.readFileSync(path.join(directory, 'untracked.txt'), 'utf8')).toBe('new.ts\n');
      // 现场位置补进失败原因（终态本身不变）。
      const row = loadTaskById(dbHandle, 'task-running');
      expect(row?.status).toBe('failed');
      expect(row?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
      expect(row?.output).toContain(`工作区 ${repo} 有 2 处未提交改动`);
      expect(row?.output).toContain(directory);
      // 保存现场不清理、不提交用户改动。
      expect(git(repo, 'status', '--porcelain')).toContain('new.ts');
    } finally {
      booted.stop();
    }
  });
});

// ============================================================================
// 开机恢复：孤儿**排队**任务对账（task_255）
// ============================================================================

/**
 * 幽灵排队任务（真机现象）：`stratix_task_list view=active` 长期返回这条 queued 行，
 * 而 `stratix_task_status` 对同一 id 回 task_not_found —— 列表看得到、状态查不到。
 *
 * 根因：开机对账只收 running 行 ⇒ queued 行没人管 ⇒ 角色 / 副本都没了也永远排不完。
 *
 * 验收：boot **不发 project.enter**（开机即对账，与 running 对账同一条受控通道）⇒
 *   库里那条 queued 行在 boot 返回时已经是 failed（原因写明角色没了），
 *   且 boot 返回值的 `orphanQueuedReconcile.reconciled === 1`。
 */
describe('service 开机恢复：孤儿排队任务对账（task_255）', () => {
  let root: string;
  let db: Database;
  let dbHandle: SqliteDatabaseLike;
  let snapshotPath: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-boot-orphan-queued-'));
    db = new Database(path.join(root, 'gateway.sqlite'));
    await db.initialize();
    dbHandle = db as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(dbHandle);
    ensureCharacterTasksTable(dbHandle);
    // 快照档：一个角色（角色跨重启只认这份档）⇒ 队列行的角色必须**不在**这里。
    snapshotPath = path.join(root, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [],
        characters: [
          {
            id: 'ch-a',
            name: '拾薪',
            agentKind: 'claude-code',
            persona: '干活的',
            level: 2,
            exp: 30,
            appearanceJson: null,
            bodyType: null,
            skinId: 'skin-default',
            externalSessionId: null,
            contextEnabled: true,
            createdAt: T0,
          },
        ],
      }),
      'utf8'
    );
  });

  afterEach(() => {
    resetBus();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function boot(store = createStore()): ReturnType<typeof bootStratixService> {
    return bootStratixService({
      store,
      db: dbHandle,
      snapshotPath,
      dataDir: root,
      detectAgents: false,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
        {
          instanceId: 'wsp_other',
          projectId: 'spx_other',
          path: path.join(root, 'other'),
          title: '副本 B',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
        },
      ]),
    });
  }

  test('开机即对账：角色已不存在的 queued 行落 failed（不依赖 project.enter）', () => {
    upsertTask(
      dbHandle,
      taskRow({
        id: 'task-198-live-a',
        characterId: 'ch-gone',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
        instanceId: 'wsp_gone',
      })
    );

    const store = createStore();
    const booted = boot(store);

    try {
      // 对账是**同步**的 ⇒ boot 返回时结果就已经在手（不是 Promise）。
      expect(booted.orphanQueuedReconcile.reconciled).toBe(1);
      expect(booted.orphanQueuedReconcile.taskIds).toEqual(['task-198-live-a']);
      expect(booted.orphanQueuedReconcile.reasons).toEqual([
        { taskId: 'task-198-live-a', reason: 'character_missing' },
      ]);

      const row = loadTaskById(dbHandle, 'task-198-live-a');
      expect(row?.status).toBe('failed');
      expect(row?.output).toContain('角色已不存在');
      expect(typeof row?.endedAt).toBe('number');
      expect(row?.endedAt).toBeGreaterThan(0);
      // 归属原样保留（落库不改写归属）。
      expect(row?.instanceId).toBe('wsp_gone');
    } finally {
      booted.stop();
    }
  });
});

// ============================================================================
// 开机：限流熔断的日志出口接通（task_264）
// ============================================================================

/**
 * task_264 之前：service 组合根**没把 logger 交给 task-service**
 *   ⇒ `[task-service] 限流配额分组：…`（以及熔断的「结算 / 快速失败」两行）
 *   在 service 进程里**一条都出不来**（task-service 缺省静默）——
 *   熔断现场于是只能靠翻别处的日志猜。
 *
 * 本组锁住这条接线：env 设了配额分组 ⇒ **boot 期间**就打那行分组日志
 *   （走 boot 的 logger ⇒ 进得了 service 的日志出口）。
 */
describe('service 开机：限流分组的日志出口（task_264）', () => {
  let root: string;
  let db: Database;
  let dbHandle: SqliteDatabaseLike;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-boot-rate-limit-'));
    db = new Database(path.join(root, 'gateway.sqlite'));
    await db.initialize();
    dbHandle = db as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(dbHandle);
    ensureCharacterTasksTable(dbHandle);
  });

  afterEach(() => {
    resetBus();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('env 设了配额分组 ⇒ boot 打出那行分组日志（共用熔断）', () => {
    const previous = process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS;
    process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS = 'claude-code+minimax';
    const lines: string[] = [];
    try {
      const booted = bootStratixService({
        store: createStore(),
        db: dbHandle,
        detectAgents: false,
        logger: (line) => lines.push(line),
      });
      try {
        expect(lines).toContain('[task-service] 限流配额分组：claude-code+minimax（共用熔断）');
      } finally {
        booted.stop();
      }
    } finally {
      if (previous === undefined) delete process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS;
      else process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS = previous;
    }
  });
});
