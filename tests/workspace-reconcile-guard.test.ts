/**
 * 文件职责：**跨重启对账的三类漂移守卫**（task_1797399463686_10）——
 *   钉住「服务启动这一拍把在途任务 / 存活 worker 进程 / 磁盘工作区对一遍账」的三条处置：
 *     ① B 死 C 活 ⇒ 走既有打捞路径留痕（不静默判死）；
 *     ② A 活 B 死 ⇒ 判死（台账那条记录迁出在途态；名册那一行的终态归既有通道）；
 *     ③ C 有 A/B 全无 ⇒ 产出回收建议清单（只列不删）。
 *   外加两条接线守卫：world restore 路径上的挂载点真的跑得起来；
 *   会话级托管的 worker 进程随会话退出即销毁（现状行为如实钉住）。
 *
 * 夹具口径：**真 git 仓库 + 真 worktree + 真登记处 + 真台账 + 真库**（不 mock 被测对象）。
 *   拓扑照生产：`git worktree add` 出来的目录落在 `<dataDir>/task-workspaces/<taskId>/worktree`，
 *   登记处 `<dataDir>/task-workspaces/registry.json`，台账 `<dataDir>/workspaces/state.json`。
 *
 * 禁止事项：
 *   1. mock 掉打捞口（规则①要证明的是「真的把现场保住了」）；
 *   2. 删盘 —— 孤儿 worktree 只出清单，本单不删（断言目录还在）；
 *   3. 碰真机数据目录 —— 一律用临时目录 + 显式 force。
 *
 * 时序硬化口径（task_1797619109793_1 / R3）：等待只认「事件 + 固定节拍数」，不认墙钟 ——
 *   真实 sleep 寿点、Date.now 截止竞争全部移除（高负载下墙钟拥堵不会把「还没发生」
 *   误判成「超时」）；断言语义零放宽：钉住的行为一个不换，只换「时间从哪来」。
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import type { FSWatcher } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createNodeProcessFactory } from '../src/app/services/cli-transport/node-process';
import { createCliTransport } from '../src/app/services/cli-transport/runtime';
import type {
  CliAdapter,
  TransportEvent,
} from '../src/app/services/cli-transport/transport';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../src/app/services/persistence/task-record-dao';
import { createNodeTaskArtifactRescue } from '../src/app/services/task-artifact-rescue-node';
import { createNodeTaskWorkspaceLifecycle } from '../src/app/services/task-workspace-lifecycle-node';
import {
  reconcileTaskWorkspacesOnStartup,
  type NodeTaskWorkspaceReconcileOptions,
} from '../src/app/services/task-workspace-reconcile-node';
import { readWorkspaceLedger } from '../src/app/services/workspace-lifecycle-ledger-node';
import { createStore } from '../src/core/store';

const NOW = 1_700_000_200_000;

// 时序硬化（R3）：套件级测试超时放大到 60s —— 只给「极端拥堵下的最坏路径」兜底，
//   正常路径毫秒级；等待本体全部事件驱动 / 节拍封顶（见 WAIT_TICK_MS 一节），
//   绿路径耗时与放大前持平。
jest.setTimeout(60_000);

const temps: string[] = [];
/** 会话托管用例登记的托管 pid（用例中途失败时 afterEach 兜底杀树，防 detached 泄漏）。 */
const managedPids: number[] = [];
/** 本轮用过的库句柄（收尾时先关库再删目录 —— 否则防抖落盘定时器会打到已删的目录）。 */
const openDatabases: Database[] = [];

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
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

/** 真 git 仓库（有一次提交，作为 worktree 的基点）。 */
async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-reconcile-repo-');
  await git(repo, ['init', '-q']);
  await git(repo, ['config', 'user.name', 'Reconcile Test']);
  await git(repo, ['config', 'user.email', 'reconcile@example.invalid']);
  await fs.promises.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await git(repo, ['add', 'tracked.txt']);
  await git(repo, ['commit', '-q', '-m', 'base']);
  return repo;
}

/** 认领一个真实工作区（登记处 + 台账都落 active）。 */
async function claimWorkspace(
  repo: string,
  dataDir: string,
  taskId: string,
): Promise<{ readonly directory: string; readonly branch: string }> {
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: { branch: `stratix/${taskId}` },
  });
  return { directory: lease.cwd, branch: lease.branch };
}

/** 一条任务行。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '把基地东侧的补给线修好',
    status: 'running',
    output: '',
    createdAt: NOW - 10_000,
    startedAt: NOW - 9_000,
    endedAt: null,
    ...patch,
  };
}

interface Fixture {
  readonly db: Database;
  readonly dataDir: string;
  readonly repo: string;
}

async function createFixture(): Promise<Fixture> {
  const db = new Database(path.join(await tempDir('stratix-reconcile-db-'), 'reconcile.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db);
  openDatabases.push(db);
  return { db, dataDir: await tempDir('stratix-reconcile-data-'), repo: await makeRepo() };
}

/** 对账（默认：没有活着的 worker，进程探针给空）。 */
function reconcile(
  fixture: Fixture,
  overrides: Partial<NodeTaskWorkspaceReconcileOptions> = {},
): ReturnType<typeof reconcileTaskWorkspacesOnStartup> {
  return reconcileTaskWorkspacesOnStartup({
    dataDir: fixture.dataDir,
    db: fixture.db,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir: fixture.dataDir }),
    listLiveWorkers: async () => [],
    now: () => NOW,
    logger: () => undefined,
    ...overrides,
  });
}

afterEach(async () => {
  // 兜底杀树：成功路径托管的 worker 已被会话退出销毁（杀是 no-op）；
  //   用例中途失败时它还挂着 —— detached 进程组不留过夜（先组后根，双保险）。
  for (const pid of managedPids.splice(0)) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        /* 已经没了 */
      }
    }
  }
  // 先关库（关库后防抖落盘定时器只会空转），再删临时目录。
  for (const db of openDatabases.splice(0)) {
    try {
      db.close();
    } catch {
      /* 已经关了 */
    }
  }
  await Promise.all(
    temps.splice(0).map((directory) => fs.promises.rm(directory, { recursive: true, force: true }))
  );
});

// ============================================================================
// 规则①：B 死 C 活 ⇒ 打捞（不静默判死）
// ============================================================================

describe('跨重启对账 · 规则①（进程死了但工作区还在干活 ⇒ 打捞）', () => {
  it('走既有打捞路径把现场保住；任务行不被动（判死归既有通道）', async () => {
    const fixture = await createFixture();
    const claimed = await claimWorkspace(fixture.repo, fixture.dataDir, 'task_wip');
    // 工作区里有未提交改动 ⇒ C 侧「有干活痕迹」（改一个已跟踪文件 + 加一个新文件）。
    await fs.promises.writeFile(path.join(claimed.directory, 'tracked.txt'), '改了一半\n', 'utf8');
    await fs.promises.writeFile(path.join(claimed.directory, 'wip.txt'), '半成品\n', 'utf8');
    upsertTask(fixture.db, taskRow({ id: 'task_wip', status: 'running' }));

    const report = await reconcile(fixture);

    // ① 判据：判成「规则① 打捞」，不是判死。
    expect(report.plan.rescues.map((item) => item.taskId)).toEqual(['task_wip']);
    expect(report.plan.deaths.map((item) => item.taskId)).toEqual([]);

    // ② 处置：既有现场保存（rescue）真的落了盘。
    expect(report.rescued).toHaveLength(1);
    expect(report.rescued[0]).toMatchObject({ taskId: 'task_wip', saved: true });
    const artifacts = path.join(fixture.dataDir, 'task-artifacts', 'task_wip');
    await expect(fs.promises.readFile(path.join(artifacts, 'uncommitted.diff'), 'utf8')).resolves.toContain(
      'tracked.txt',
    );
    await expect(fs.promises.readFile(path.join(artifacts, 'untracked.txt'), 'utf8')).resolves.toContain(
      'wip.txt',
    );

    // ③ 不静默判死：任务行仍是 running（本单不抢既有通道的终态判定）。
    const row = fixture.db
      .prepare('SELECT status FROM character_tasks WHERE id = ?')
      .get('task_wip') as { status?: unknown } | undefined;
    expect(row?.status).toBe('running');
  });

  it('进程还活着 ⇒ 不打捞（判成一致）', async () => {
    const fixture = await createFixture();
    const claimed = await claimWorkspace(fixture.repo, fixture.dataDir, 'task_alive');
    await fs.promises.writeFile(path.join(claimed.directory, 'wip.txt'), '半成品\n', 'utf8');
    upsertTask(fixture.db, taskRow({ id: 'task_alive', status: 'running' }));

    const report = await reconcile(fixture, {
      listLiveWorkers: async () => [{ taskId: 'task_alive', sessionId: 'sess-1', pid: 4242 }],
    });

    expect(report.plan.rescues).toHaveLength(0);
    expect(report.plan.consistent.map((item) => item.taskId)).toEqual(['task_alive']);
  });
});

// ============================================================================
// 规则②：A 活 B 死 ⇒ 判死
// ============================================================================

describe('跨重启对账 · 规则②（登记在途但进程没了 ⇒ 判死）', () => {
  it('台账在途、任务行查无、进程没了、工作区没痕迹 ⇒ 台账判死（迁出在途态）', async () => {
    const fixture = await createFixture();
    // 只认领工作区（台账 active），**不**建任务行 ⇒ 名册里没有在途归属。
    await claimWorkspace(fixture.repo, fixture.dataDir, 'task_gone');

    const report = await reconcile(fixture);

    // ① 判据：判成「规则② 判死」。
    expect(report.plan.deaths.map((item) => item.taskId)).toEqual(['task_gone']);
    // ② 处置：台账那条记录迁出在途态（archived）—— 现场留着，删盘归既有 reclaim 通道。
    expect(report.ledgerDead).toEqual(['task_gone']);
    const ledger = await readWorkspaceLedger(fixture.dataDir);
    expect(ledger.find((record) => record.taskId === 'task_gone')?.state).toBe('archived');
    // ③ 现场没被删（判死不删盘）。
    await expect(fs.promises.stat(path.join(fixture.dataDir, 'task-workspaces', 'task_gone', 'worktree'))).resolves.toBeTruthy();
  });

  it('可续接（有会话 + restartResume 标记 + 登记处 active）⇒ 不判死，交既有续接通道', async () => {
    const fixture = await createFixture();
    await claimWorkspace(fixture.repo, fixture.dataDir, 'task_resumable');
    upsertTask(
      fixture.db,
      taskRow({ id: 'task_resumable', status: 'running', sessionId: 'sess-42' }),
    );
    // restartResume 标记（既有对账通道认的那一份证据）。
    fixture.db
      .prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?')
      .run(
        JSON.stringify({ restartResume: { sessionId: 'sess-42', interruptedAt: NOW - 1_000 } }),
        'task_resumable',
      );

    const report = await reconcile(fixture);

    // 不判死（判死会毁掉跨重启续接这条路）。
    expect(report.plan.deaths.map((item) => item.taskId)).toEqual([]);
    expect(report.plan.deferred.map((item) => item.reason)).toContain('resumable_session');
    // 台账也不动（还在续接中）。
    const ledger = await readWorkspaceLedger(fixture.dataDir);
    expect(ledger.find((record) => record.taskId === 'task_resumable')?.state).toBe('active');
  });

  it('queued / awaiting_approval ⇒ 期望没有 worker ⇒ 不判死', async () => {
    const fixture = await createFixture();
    await claimWorkspace(fixture.repo, fixture.dataDir, 'task_waiting');
    upsertTask(fixture.db, taskRow({ id: 'task_waiting', status: 'awaiting_approval', output: '计划草稿' }));

    const report = await reconcile(fixture);

    expect(report.plan.deaths).toHaveLength(0);
    expect(report.plan.deferred.map((item) => item.reason)).toContain('phase_awaiting_approval');
  });
});

// ============================================================================
// 规则③：C 有 A/B 全无 ⇒ 回收建议清单（只列不删）
// ============================================================================

describe('跨重启对账 · 规则③（孤儿 worktree ⇒ 回收建议清单）', () => {
  it('登记处外的工作区 ⇒ 出清单；目录还在（本单不删盘）', async () => {
    const fixture = await createFixture();
    // 盘上多出来的一个工作区：登记处没有它，任务库里也没有它。
    const orphan = path.join(fixture.dataDir, 'task-workspaces', 'task_orphan', 'worktree');
    await fs.promises.mkdir(orphan, { recursive: true });

    const report = await reconcile(fixture);

    // ① 判据：判成「规则③ 孤儿」。
    expect(report.plan.orphans.map((item) => item.taskId)).toEqual(['task_orphan']);
    expect(report.plan.orphans[0]?.reason).toBe('registry_missing');
    // ② 处置：回收建议清单落盘（既有 reclaim 语义的动作/原因码）。
    expect(report.reclaimSuggestions).toHaveLength(1);
    expect(report.reclaimSuggestions[0]).toMatchObject({
      taskId: 'task_orphan',
      action: 'skip',
      reason: 'registry_missing',
      registered: false,
    });
    const suggestions = await fs.promises.readFile(
      path.join(fixture.dataDir, 'task-workspaces', 'reconcile-suggestions.json'),
      'utf8',
    );
    expect(suggestions).toContain('task_orphan');
    // ③ 不删盘。
    await expect(fs.promises.stat(orphan)).resolves.toBeTruthy();
  });

  it('登记处里那条工作区、任务行已终态 ⇒ 不算孤儿（既有 reclaim CLI 归它管）', async () => {
    const fixture = await createFixture();
    await claimWorkspace(fixture.repo, fixture.dataDir, 'task_done');
    upsertTask(
      fixture.db,
      taskRow({ id: 'task_done', status: 'completed', output: '做完了', endedAt: NOW - 1_000 }),
    );

    const report = await reconcile(fixture);

    expect(report.plan.orphans.map((item) => item.taskId)).toEqual([]);
  });
});

// ============================================================================
// 探测预算耗尽：未探测 ≠ 没痕迹 —— 预算外的在途工作区不得静默判死
// ============================================================================

describe('跨重启对账 · 探测预算耗尽（未探测 ⇒ 不得当成「确认无痕迹」判死）', () => {
  it('预算耗尽 ⇒ 未探测的在途工作区按「有痕迹」走打捞；台账不判死', async () => {
    const fixture = await createFixture();
    // 先认领一个干净工作区把探测预算烧掉（登记处按认领顺序记账 ⇒ 它先被探）；
    // 给它一个活进程 ⇒ 它本身落「一致」，不混入判死/打捞断言，只负责烧预算。
    await claimWorkspace(fixture.repo, fixture.dataDir, 'task_budgetfill');
    upsertTask(fixture.db, taskRow({ id: 'task_budgetfill', status: 'running' }));
    // 预算外的在途工作区：盘上真有未提交改动，但预算耗尽探不到它。
    const beyond = await claimWorkspace(fixture.repo, fixture.dataDir, 'task_beyond');
    await fs.promises.writeFile(path.join(beyond.directory, 'tracked.txt'), '改了一半\n', 'utf8');
    upsertTask(fixture.db, taskRow({ id: 'task_beyond', status: 'running' }));

    const report = await reconcile(fixture, {
      maxWorkspaceProbes: 1,
      listLiveWorkers: async () => [{ taskId: 'task_budgetfill', sessionId: 'sess-1', pid: 4242 }],
    });

    // 夹具自证：预算被填充者烧掉，填充者本身落「一致」。
    expect(report.plan.consistent.map((item) => item.taskId)).toEqual(['task_budgetfill']);
    // ① 未探测的不得被判死（「未探测」不能冒充「确认无痕迹」）。
    expect(report.plan.deaths.map((item) => item.taskId)).toEqual([]);
    // ② 按「有痕迹」处理 ⇒ 走打捞（不静默判死），原因码如实标「证据未知」。
    const rescued = report.plan.rescues.find((item) => item.taskId === 'task_beyond');
    expect(rescued?.reason).toBe('work_evidence_unknown');
    expect(report.ledgerDead).toEqual([]);
    // ③ 台账那条记录仍是在途态（判死会毁掉既有通道的后续判定）。
    const ledger = await readWorkspaceLedger(fixture.dataDir);
    expect(ledger.find((record) => record.taskId === 'task_beyond')?.state).toBe('active');
  });
});

// ============================================================================
// 会话级托管确认：托管的 worker 进程随会话退出即销毁
// ============================================================================

/**
 * 硬化口径（R3）：这一组等待**只认事件与节拍，不认墙钟**。
 *   - 事件源优先：文件就绪等 fs.watch 事件；流终局等 transport 事件流 settle；
 *   - 节拍封顶兜底：事件源缺席（watch 失效 / 流悬死）时按固定节拍数封顶 ——
 *     节拍轴不随负载下的墙钟拥堵漂移，不会把「事件循环卡了 3 秒」误判成「超时」；
 *   - 迟到护栏：心跳先收尾后，事件侧迟到的 rejection 一律吞掉（unhandled rejection 会误伤整套件）。
 */

/** 节拍间隔：等待循环的最小让步单位（让出事件循环，给事件源喂事件的机会）。 */
const WAIT_TICK_MS = 50;

async function delayTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, WAIT_TICK_MS));
}

/** 事件侧迟到失败的静默护栏（race 已先按另一方收尾时，后到方的失败不得上抛）。 */
function swallowLateRejection(promise: Promise<unknown>): void {
  promise.catch(() => undefined);
}

/** 心跳取消令牌：race 收尾后立刻叫停输家心跳，不留空转的 setTimeout（jest 否则多挂 30s 才退）。 */
interface HeartbeatToken {
  cancelled: boolean;
}

/**
 * 等「pid 文件就绪」：fs.watch 文件事件为主源 + 节拍复查为兜底。
 * 就绪判据 = 文件可读且有非空内容（防 inotify 在 open 拍就报、读到半截文件）。
 * 心跳封顶 = tickLimit 个节拍（缺省 240 × 50ms 的节拍轴，与墙钟无关）。
 */
async function waitForFileReady(filePath: string, label: string, tickLimit = 240): Promise<void> {
  const ready = (): boolean => {
    try {
      return fs.readFileSync(filePath, 'utf8').trim().length > 0;
    } catch {
      return false;
    }
  };
  if (ready()) return;
  // holder 绕开 TS 控制流收窄（闭包内的赋值不被外层分析 ⇒ 直用变量会被收窄成 never）。
  const handle: { watcher: FSWatcher | null } = { watcher: null };
  const appeared = new Promise<'appeared'>((resolve, reject) => {
    handle.watcher = fs.watch(path.dirname(filePath), () => {
      if (ready()) {
        handle.watcher?.close();
        resolve('appeared');
      }
    });
    handle.watcher.once('error', (error: unknown) => {
      handle.watcher?.close();
      reject(error);
    });
  });
  swallowLateRejection(appeared);
  const token: HeartbeatToken = { cancelled: false };
  const heartbeat = (async (): Promise<'appeared' | 'timeout'> => {
    for (let ticks = 0; ticks < tickLimit; ticks += 1) {
      await delayTick();
      if (token.cancelled) return 'timeout';
      if (ready()) return 'appeared';
    }
    return 'timeout';
  })();
  swallowLateRejection(heartbeat);
  const verdict = await Promise.race([appeared, heartbeat]);
  // race 已收尾 ⇒ 叫停输家心跳（不留空转 setTimeout）；watcher 一并收尾（不留 open handle）。
  token.cancelled = true;
  handle.watcher?.close();
  if (verdict === 'timeout') {
    throw new Error(`等待超时（${tickLimit} 个节拍 × ${WAIT_TICK_MS}ms 节拍轴）：${label}`);
  }
}

/**
 * 等「transport 事件流收尾」并返回全部事件（事件驱动：流 settle 即返回，不猜墙钟时刻）。
 * 心跳封顶 = tickLimit 个节拍（缺省 600 × 50ms 节拍轴），防流悬死时测试吊死。
 */
async function waitForSettledEvents(
  pumping: Promise<readonly TransportEvent[]>,
  label: string,
  tickLimit = 600,
): Promise<readonly TransportEvent[]> {
  const settled = pumping.then((events) => {
    if (events.length === 0) throw new Error(`事件流收尾但零事件：${label}`);
    return events;
  });
  swallowLateRejection(settled);
  const token: HeartbeatToken = { cancelled: false };
  const heartbeat = (async (): Promise<'settled' | 'timeout'> => {
    for (let ticks = 0; ticks < tickLimit; ticks += 1) {
      await delayTick();
      if (token.cancelled) return 'timeout';
    }
    return 'timeout';
  })();
  swallowLateRejection(heartbeat);
  const verdict = await Promise.race([settled, heartbeat]);
  // race 已收尾 ⇒ 立刻叫停输家心跳（不留空转的 setTimeout，否则 jest 多挂 30s 才退）。
  token.cancelled = true;
  if (verdict === 'timeout') {
    throw new Error(`等待超时（${tickLimit} 个节拍 × ${WAIT_TICK_MS}ms 节拍轴）：${label}`);
  }
  return await settled;
}

/** 进程还活着吗（EPERM 也算活）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'EPERM';
  }
}

async function collectEvents(iterable: AsyncIterable<TransportEvent>): Promise<TransportEvent[]> {
  const out: TransportEvent[] = [];
  for await (const event of iterable) out.push(event);
  return out;
}

/**
 * 等一个外部 pid 退出：非子进程没有 waitpid / 事件源 ⇒ 有界节拍轮询是唯一通路
 * （节拍轴不随墙钟拥堵漂移；「必须死」的断言本体在用例里照旧钉死）。
 */
async function waitForPidExit(pid: number, label: string, tickLimit = 240): Promise<void> {
  for (let ticks = 0; ticks < tickLimit && isAlive(pid); ticks += 1) {
    await delayTick();
  }
  if (isAlive(pid)) {
    throw new Error(`等待超时（${tickLimit} 个节拍 × ${WAIT_TICK_MS}ms 节拍轴）：${label}`);
  }
}

describe('跨重启对账 · 会话级托管确认', () => {
  it('会话退出（取消）⇒ 托管的 worker 进程被销毁（现状行为如实钉住）', async () => {
    const dir = await tempDir('stratix-reconcile-session-');
    const pidFile = path.join(dir, 'pid.txt');
    // 扮演 CLI 的脚本：写下自己的 pid，然后一直挂着（会话不结束它就不退）。
    //   硬化（R3）：不再用 `sleep 30` 这类**墙钟寿点**夹具 —— 「活着」由 pid 存在性钉住，
    //   与 sleep 剩余时长无关；收到 TERM 时先写停止标记再退出（trap 收信号，后台 sleep
    //   被组信号收掉 ⇒ wait 返回 ⇒ 循环看到标记 ⇒ 干净退出 0）。若进程无视 TERM，
    //   transport 侧既有的 2s KILL 升级链照旧兜底（被测行为本体，不 mock）。
    const script = [
      `stop="${dir}/stop.txt"`,
      `echo $$ > "${pidFile}"`,
      `trap 'echo stopped > "$stop"' TERM INT HUP`,
      `while [ ! -e "$stop" ]; do sleep 3600 & wait $!; done`,
      'exit 0',
    ].join('\n');
    const adapter: CliAdapter = {
      kind: 'claude-code',
      binary: '/bin/bash',
      outputMode: 'text',
      buildArgs: () => ['-c', script],
      parseLine: () => [],
    };
    const transport = createCliTransport(adapter, { factory: createNodeProcessFactory() });
    const controller = new AbortController();

    const pumping = collectEvents(transport.spawn('跑一轮', { signal: controller.signal }));
    // —— 阶段一：等「托管进程起来了」（fs.watch 文件事件驱动 + 节拍兜底，不轮询墙钟）——
    await waitForFileReady(pidFile, '托管进程起来了（pid 文件就绪）');
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    expect(Number.isInteger(pid)).toBe(true);
    expect(isAlive(pid)).toBe(true);
    // 中途失败也不泄漏托管的进程树（成功路径它已被会话退出销毁 ⇒ afterEach 杀是 no-op）。
    managedPids.push(pid);

    // 会话退出 ⇒ 托管进程必须跟着没（这是「会话级托管」的语义本体）。
    controller.abort();
    // —— 阶段二：终局以**事件流的真实收尾**为准（error{code:'aborted'}），不猜墙钟时刻 ——
    const events = await waitForSettledEvents(pumping, '终局 error（aborted）事件');
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'aborted' });

    // 死亡确认：外部 pid 没有事件源 ⇒ 有界节拍轮询；断言照旧钉死「必须死」。
    await waitForPidExit(pid, '托管进程随会话退出被销毁');
    expect(isAlive(pid)).toBe(false);
  });
});

// ============================================================================
// 接线守卫：world restore 路径上的挂载点
// ============================================================================

describe('跨重启对账 · 接线（挂在 world restore 路径上）', () => {
  it('restoreWorldFromDatabase 触发的对账跑得起来（句柄可等）', async () => {
    const fixture = await createFixture();
    const store = createStore();

    const { restoreWorldFromDatabase } = await import('../src/stratix-gateway/service/world-restore');
    const result = restoreWorldFromDatabase(
      store,
      fixture.db as never,
      () => undefined,
      { force: true, dataDir: fixture.dataDir },
    );

    expect(result.reconcile).toBeDefined();
    const report = await result.reconcile;
    expect(report).not.toBeNull();
    expect(report?.plan.stats.rosterInflight).toBe(0);
  });

  it('明确关掉时不跑对账（enabled: false）', async () => {
    const fixture = await createFixture();
    const store = createStore();

    const { restoreWorldFromDatabase } = await import('../src/stratix-gateway/service/world-restore');
    const result = restoreWorldFromDatabase(
      store,
      fixture.db as never,
      () => undefined,
      { enabled: false, force: true, dataDir: fixture.dataDir },
    );

    await expect(result.reconcile).resolves.toBeNull();
  });
});
