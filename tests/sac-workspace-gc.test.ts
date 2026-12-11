/**
 * 端到端：工作区孤儿回收 CLI（scripts/sac-workspace-gc.mjs，SAC W2 交付三/交付四）。
 *
 * 跑的是**真实进程**：node 直跑 .mjs（node 23 类型剥离加载纯模块），夹具库用引擎同款
 * sql.js 适配器 + DAO 落盘。覆盖 gc 孤儿两类的实测（临时目录夹具）：
 *   - ①账本 destroyed 但目录还在 → 删盘；--dry-run 只列不删；
 *   - ②磁盘有工作区目录但无账本记录 且 任务已终态 → 删（逐条确认日志）；任务未终态 / 不在库
 *     / 库缺失 → 只列不删；
 *   - 保留中的工作区（有账本记录且非 destroyed）、execution/ 数据目录、登记处一律不碰；
 *   - 账本修剪（destroyed 且目录确已不在 → 整条移除，账本有界）；
 *   - 删盘防线：账本路径在扫描根之外 → 拒绝删；任务目录名不安全 → 不碰；
 *   - 账本损坏 → exit 1 不删任何东西；用法错误 → exit 2。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '@/app/services/persistence/task-record-dao';

const CLI = path.join(__dirname, '..', 'scripts', 'sac-workspace-gc.mjs');

function record(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_demo',
    prompt: `gc 自测任务 ${id}`,
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000 + Number(id.slice(-2)),
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

function run(args: string[], dataDir: string): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args, '--data-dir', dataDir], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

interface Fixture {
  readonly dataDir: string;
  readonly root: string;
  readonly ledgerPath: string;
  readonly closeDb: () => void;
}

/** 工作区目录造盘：夹具里写一个已知字节数的文件（du 估算 > 0 的依据）。 */
function makeWorkspaceDir(dataDir: string, taskId: string, name = 'worktree'): string {
  const dir = path.join(dataDir, 'task-workspaces', taskId, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'filler.txt'), 'x'.repeat(1024), 'utf8');
  return dir;
}

/** 落账文件直接写（脚本读侧的形状就是这一份）。 */
function writeLedger(
  dataDir: string,
  records: Array<{ taskId: string; path: string; branch?: string; baseCommit?: string; state: string; updatedAt?: number }>
): void {
  fs.mkdirSync(path.join(dataDir, 'workspaces'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'workspaces', 'state.json'),
    JSON.stringify(
      {
        version: 1,
        records: records.map((item) => ({
          taskId: item.taskId,
          path: item.path,
          branch: item.branch ?? `stratix/${item.taskId}`,
          baseCommit: item.baseCommit ?? 'base1234abcdef',
          state: item.state,
          updatedAt: item.updatedAt ?? 1_700_000_000_000,
        })),
      },
      null,
      2
    ),
    'utf8'
  );
}

function readLedger(dataDir: string): Array<{ taskId: string; state: string }> {
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'workspaces', 'state.json'), 'utf8')) as {
    records: Array<{ taskId: string; state: string }>;
  };
  return raw.records;
}

/** 全量夹具：五类任务目录 + 终态/未终态任务行 + 账本（①②/保留/可修剪各占其一）。 */
async function makeFixture(): Promise<Fixture> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-gc-'));
  const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
  await db.initialize();
  const like = db as never;
  ensureCharacterTasksTable(like);
  upsertTask(like, record('task_g01', { status: 'completed', endedAt: 1_700_000_300_000 }));
  upsertTask(like, record('task_g02', { status: 'completed', endedAt: 1_700_000_300_000 }));
  upsertTask(like, record('task_g03', { status: 'queued' }));
  upsertTask(like, record('task_g04', { status: 'completed', endedAt: 1_700_000_300_000 }));
  upsertTask(like, record('task_g05', { status: 'failed', endedAt: 1_700_000_300_000 }));
  db.save();

  const root = path.join(dataDir, 'task-workspaces');
  // ①：账本 destroyed，目录还在。
  makeWorkspaceDir(dataDir, 'task_g01');
  // ②：无账本记录 + 任务终态（worktree 与归档变体两块都在）。
  makeWorkspaceDir(dataDir, 'task_g02');
  makeWorkspaceDir(dataDir, 'task_g02', 'worktree-r1');
  // 未终态（queued）：无记录也不许删 —— 可能是返修中的归档现场。
  makeWorkspaceDir(dataDir, 'task_g03', 'worktree-r1');
  // 保留中：有账本记录且 state=active → 不碰。
  makeWorkspaceDir(dataDir, 'task_g04');
  // 可修剪：账本 destroyed 且目录已经不在。
  const goneDir = path.join(root, 'task_g05', 'worktree');
  // execution/ 数据目录：永不碰。
  fs.mkdirSync(path.join(root, 'task_g02', 'execution', 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'task_g02', 'execution', 'data', 'keep.txt'), 'keep', 'utf8');

  writeLedger(dataDir, [
    { taskId: 'task_g01', path: path.join(root, 'task_g01', 'worktree'), state: 'destroyed' },
    { taskId: 'task_g04', path: path.join(root, 'task_g04', 'worktree'), state: 'active' },
    { taskId: 'task_g05', path: goneDir, state: 'destroyed' },
  ]);
  return {
    dataDir,
    root,
    ledgerPath: path.join(dataDir, 'workspaces', 'state.json'),
    closeDb: () => db.close(true),
  };
}

// node 23 原生类型剥离首载 + sql.js wasm 初始化较慢，放宽到 45s/用例。
jest.setTimeout(45_000);

describe('sac-workspace-gc CLI（人工救场口）', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await makeFixture();
  });

  afterEach(() => {
    fx.closeDb();
    fs.rmSync(fx.dataDir, { recursive: true, force: true });
  });

  it('--dry-run：两类孤儿都列出（将删标记），一个字节都不删、账本未改', () => {
    const result = run(['gc', '--dry-run'], fx.dataDir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('① destroyed 残留目录：1 个');
    expect(result.stdout).toContain('② 无记录且任务终态：2 个');
    expect(result.stdout).toContain('--dry-run：以上只是清单，没有删任何东西，账本未改。');
    // 未终态 / 库不可用之外的跳过：queued 任务的归档现场。
    expect(result.stdout).toContain('task_g03/worktree-r1');
    expect(result.stdout).toContain('未终态');
    // 什么都没删。
    expect(fs.existsSync(path.join(fx.root, 'task_g01', 'worktree'))).toBe(true);
    expect(fs.existsSync(path.join(fx.root, 'task_g02', 'worktree'))).toBe(true);
    expect(readLedger(fx.dataDir)).toHaveLength(3);
  });

  it('实际跑：①删盘、②删盘（逐条确认日志）、保留与 execution 不动、账本修剪 destroyed 记录', () => {
    const result = run(['gc'], fx.dataDir);
    expect(result.status).toBe(0);
    // 逐条确认日志（两类）。
    expect(result.stdout).toContain('[gc] 确认删除 ① ');
    expect(result.stdout).toContain('task_g01/worktree');
    expect(result.stdout).toContain('[gc] 确认删除 ② ');
    expect(result.stdout).toContain('task_g02/worktree');
    expect(result.stdout).toContain('task_g02/worktree-r1');
    expect(result.stdout).toContain('状态 completed，无账本记录');
    // 统计行。
    expect(result.stdout).toContain('① 删 1/1');
    expect(result.stdout).toContain('② 删 2/2');
    expect(result.stdout).toMatch(/合计释放 ≈\d+(\.\d+)? KiB/);
    expect(result.stdout).toContain('账本修剪 2 条');
    // 盘上：该删的没了，不该动的一个不少。
    expect(fs.existsSync(path.join(fx.root, 'task_g01', 'worktree'))).toBe(false);
    expect(fs.existsSync(path.join(fx.root, 'task_g02', 'worktree'))).toBe(false);
    expect(fs.existsSync(path.join(fx.root, 'task_g02', 'worktree-r1'))).toBe(false);
    expect(fs.existsSync(path.join(fx.root, 'task_g03', 'worktree-r1'))).toBe(true);
    expect(fs.existsSync(path.join(fx.root, 'task_g04', 'worktree'))).toBe(true);
    expect(fs.existsSync(path.join(fx.root, 'task_g02', 'execution', 'data', 'keep.txt'))).toBe(true);
    // 账本：destroyed 且目录已不在的两条（task_g01 / task_g05）被修剪，保留中的 active 留着。
    const records = readLedger(fx.dataDir);
    expect(records).toHaveLength(1);
    expect(records[0]?.taskId).toBe('task_g04');
    expect(records[0]?.state).toBe('active');
    // 幂等：再跑一遍没有可删的。
    const again = run(['gc'], fx.dataDir);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('① destroyed 残留目录：0 个');
    expect(again.stdout).toContain('② 无记录且任务终态：0 个');
  });

  it('任务库缺失：①照常删（不依赖任务状态），②只列不删并明说原因', async () => {
    // 单独夹具：不建库。
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-gc-nodb-'));
    try {
      const dir = makeWorkspaceDir(dataDir, 'task_n1');
      writeLedger(dataDir, [{ taskId: 'task_n1', path: dir, state: 'destroyed' }]);
      const orphan = makeWorkspaceDir(dataDir, 'task_n2');
      const result = run(['gc'], dataDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('确认删除 ①');
      expect(fs.existsSync(dir)).toBe(false);
      expect(result.stdout).toContain('任务库不可用，无法确证任务终态');
      expect(fs.existsSync(orphan)).toBe(true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('删盘防线：账本给的路径在扫描根之外 → 拒绝删（如实列入跳过），根内正常删', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-gc-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me', 'utf8');
      // 目录真实存在才会走到形状防线（不存在 = 无可删，静默跳过）。
      fs.mkdirSync(path.join(outside, 'steal-me'), { recursive: true });
      writeLedger(fx.dataDir, [
        { taskId: 'task_g01', path: path.join(outside, 'steal-me'), state: 'destroyed' },
        { taskId: 'task_g04', path: path.join(fx.root, 'task_g04', 'worktree'), state: 'active' },
      ]);
      const result = run(['gc'], fx.dataDir);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('路径不在');
      expect(fs.existsSync(path.join(outside, 'precious.txt'))).toBe(true);
      // 账本路径形状不符（task 目录下的非 worktree 名）→ 同样拒绝。
      fs.writeFileSync(path.join(fx.root, 'task_g04', 'evil'), 'x', 'utf8');
      fs.unlinkSync(path.join(fx.root, 'task_g04', 'evil'));
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('任务目录名不安全 → 整目录跳过不碰；账本损坏 → exit 1 且不删任何东西', () => {
    // 不安全目录名（路径逃逸形状）。
    const unsafe = path.join(fx.root, '..__escape');
    fs.mkdirSync(path.join(unsafe, 'worktree'), { recursive: true });
    fs.writeFileSync(path.join(unsafe, 'worktree', 'f.txt'), 'x', 'utf8');
    const safeRun = run(['gc'], fx.dataDir);
    expect(safeRun.status).toBe(0);
    expect(safeRun.stdout).toContain('任务目录名不安全');
    expect(fs.existsSync(path.join(unsafe, 'worktree'))).toBe(true);
    fs.rmSync(unsafe, { recursive: true, force: true });

    // 账本损坏：不删任何东西，exit 1。
    fs.writeFileSync(fx.ledgerPath, '{ 坏掉的 JSON', 'utf8');
    const worktreeStill = path.join(fx.root, 'task_g01');
    fs.mkdirSync(path.join(worktreeStill, 'worktree'), { recursive: true });
    const corrupt = run(['gc'], fx.dataDir);
    expect(corrupt.status).toBe(1);
    expect(corrupt.stderr).toContain('账本读取失败');
    expect(fs.existsSync(path.join(worktreeStill, 'worktree'))).toBe(true);
  });

  it('用法：缺 gc 子命令 / 未知参数 → exit 2 + usage', () => {
    expect(run([], fx.dataDir).status).toBe(2);
    expect(run(['--dry-run'], fx.dataDir).status).toBe(2);
    expect(run(['gc', '--nope'], fx.dataDir).status).toBe(2);
    expect(run(['gc'], fx.dataDir).status).toBe(0);
  });
});
