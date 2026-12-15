/**
 * 端到端：任务账本的人工救场 CLI（scripts/stratix-ledger.mjs，SAC 域一 L1 交付三）。
 *
 * 跑的是**真实进程**：node 直跑 .mjs（node 23 类型剥离加载 core 纯模块），夹具库用
 * 引擎同款 sql.js 适配器 + DAO 落盘。覆盖：
 *   - rebuild → list（--phase 过滤）→ show 三条读路；
 *   - verify 无漂移 exit 0；篡改正文 exit 1 + 漂移清单点名；
 *   - note 追加（不回写库）+ rebuild 保留 notes + verify 对 notes 不误报；
 *   - rebuild 幂等（两次逐字节同）；
 *   - 孤儿投影清除；
 *   - 库文件缺失 → 明确报错 exit 1；未知命令 → usage exit 2；
 *   - 滞后快照防线（SAC FIX6 · L1-M3）：比快照新的投影不被旧快照回写、孤儿隔离进
 *     ledger/orphaned/、verify 两种结论都明示比对基准（快照 mtime）；
 *   - W3 分域：--project 五命令贯通（缺省 default）、域间互不串（A 域 verify 不看 B 域）、
 *     入口自动迁移旧 ledger/tasks/（幂等跑两次）。
 *     ledger/orphaned/、verify 两种结论都明示比对基准（快照 mtime）。
 *   - W5 schema 预检（合同 W5-ledger-schema-preflight.md）：旧 schema 库（缺投影列）
 *     五命令全拦 + 人话点名缺列清单与版本号；schema_version 表缺失的降级路径；
 *     版本到位但列缺的半迁移状态照样拦；新库（列全）放行；无表库仍走既有
 *     no such table 路径；list/show/note 为预检连库后库文件缺失照旧明确报错。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import {
  composeLedgerFile,
  ledgerTaskRowFromRecord,
} from '@/core/ledger/ledger-projection';

import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '@/app/services/persistence/task-record-dao';

import { TARGET_SCHEMA_VERSION } from '@/stratix-database/schema-version';

const CLI = path.join(__dirname, '..', 'scripts', 'stratix-ledger.mjs');

/** 任务记录工厂（夹具与 L1-M3 用例共用：造「引擎内存已推进」的投影渲染也要用它）。 */
function record(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_demo',
    prompt: `CLI 自测任务 ${id}`,
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000 + Number(id.slice(-2)),
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

interface Fixture {
  readonly dataDir: string;
  readonly ledgerDir: string;
  readonly closeDb: () => void;
}

/** 造夹具：临时 dataDir + 三条任务（queued / running+pull / completed）。 */
async function makeFixture(): Promise<Fixture> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-cli-'));
  const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
  await db.initialize();
  const like = db as never;
  ensureCharacterTasksTable(like);
  upsertTask(like, record('task_c01'));
  upsertTask(
    like,
    record('task_c02', {
      status: 'running',
      startedAt: 1_700_000_100_000,
      priority: 'P1',
      poolHint: ['glm'],
      claim: { workerId: 'wk_1', epoch: 1, claimedAt: 1, leaseUntil: 2 },
      pipeline: { stage: 'implementing', attempts: 1 },
    })
  );
  upsertTask(
    like,
    record('task_c03', {
      status: 'completed',
      startedAt: 1_700_000_200_000,
      endedAt: 1_700_000_300_000,
    })
  );
  db.save();
  return {
    dataDir,
    ledgerDir: path.join(dataDir, 'ledger'),
    closeDb: () => db.close(true),
  };
}

/**
 * 造旧 schema 夹具（W5）：先用引擎同款 DAO 建全量新库（带数据），再在内存态降级成旧库
 *   落盘 —— DROP 投影列（SQLite 3.35+ 的 ALTER DROP COLUMN，sql.js 3.49 带全）+
 *   schema_version 打回旧值（null = 连表一起 DROP，走「版本探测降级」路径）。落盘后关连接：
 *   CLI 是独立进程读文件，不需要持有打开的库。
 */
async function makeLegacyFixture(opts: {
  readonly schemaVersion: number | null;
  readonly dropColumns: readonly string[];
}): Promise<Fixture> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-cli-legacy-'));
  const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
  await db.initialize();
  const like = db as never;
  ensureCharacterTasksTable(like);
  upsertTask(like, record('task_o01'));
  for (const column of opts.dropColumns) {
    db.exec(`ALTER TABLE character_tasks DROP COLUMN ${column}`);
  }
  // 注：sqlite-adapter 的 initialize() 不建 schema_version（那是 StratixDatabase 层的活），
  //   所以两支都要显式表达意图，不依赖「恰好没有」。
  if (opts.schemaVersion === null) {
    db.exec('DROP TABLE IF EXISTS schema_version');
  } else {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)'
    );
    db.exec('DELETE FROM schema_version');
    db.exec(`INSERT INTO schema_version (version, applied_at) VALUES (${opts.schemaVersion}, 1700000000000)`);
  }
  db.save();
  db.close(true);
  return {
    dataDir,
    ledgerDir: path.join(dataDir, 'ledger'),
    closeDb: () => undefined,
  };
}

function run(
  args: string[],
  dataDir: string
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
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

function ledgerFile(dataDir: string, taskId: string, project = 'stratix'): string {
  // 分域目录在 `ledger/projects/<projectId>/` 下（缺省项目 = stratix；旧 wsp 前缀迁移映射到它）。
  return path.join(dataDir, 'ledger', 'projects', project, 'tasks', `${taskId}.md`);
}

// node 23 原生类型剥离首载 + sql.js wasm 初始化较慢，放宽到 45s/用例。
jest.setTimeout(45_000);

describe('stratix-ledger CLI（人工救场口）', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await makeFixture();
  });

  afterEach(() => {
    fx.closeDb();
    fs.rmSync(fx.dataDir, { recursive: true, force: true });
  });

  it('rebuild → list → show：三条读路全通', () => {
    const rebuilt = run(['rebuild'], fx.dataDir);
    expect(rebuilt.status).toBe(0);
    expect(rebuilt.stdout).toContain('rebuilt 3 task(s)');

    const list = run(['list'], fx.dataDir);
    expect(list.status).toBe(0);
    const lines = list.stdout.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0].startsWith('task_c01\tqueued\t')).toBe(true);
    expect(lines[1]).toContain('task_c02\trunning\t');
    expect(lines[2]).toContain('task_c03\tcompleted\t');

    const filtered = run(['list', '--phase', 'running'], fx.dataDir);
    expect(filtered.status).toBe(0);
    expect(filtered.stdout.trim().split('\n')).toHaveLength(1);
    expect(filtered.stdout).toContain('task_c02');

    const shown = run(['show', 'task_c02'], fx.dataDir);
    expect(shown.status).toBe(0);
    expect(shown.stdout).toContain('# task_c02 CLI 自测任务 task_c02');
    expect(shown.stdout).toContain('- claim worker=wk_1 epoch=1');
    expect(shown.stdout).toContain('- stage=implementing attempts=1');

    // pull 任务的 trail 派生 + completed 的结局行都看得见。
    const shown03 = run(['show', 'task_c03'], fx.dataDir);
    expect(shown03.stdout).toContain('- outcome completed at=');
  });

  it('verify：一致 exit 0；篡改正文 exit 1 且点名漂移', () => {
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    const ok = run(['verify'], fx.dataDir);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('无漂移');

    // 篡改正文（插在 notes 段之前 —— 尾部 append 会被 notes 段吃掉，不算漂移）。
    const tamperTarget = ledgerFile(fx.dataDir, 'task_c01');
    fs.writeFileSync(tamperTarget, `人为漂移行\n${fs.readFileSync(tamperTarget, 'utf8')}`);
    const drift = run(['verify'], fx.dataDir);
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('DRIFT mismatch\ttask_c01');
  });

  it('note：追加 notes、verify 不误报、rebuild 保留', () => {
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    const noted = run(['note', 'task_c01', '人工救场：队列卡住，人工重派'], fx.dataDir);
    expect(noted.status).toBe(0);
    const content = fs.readFileSync(ledgerFile(fx.dataDir, 'task_c01'), 'utf8');
    expect(content).toContain('## notes');
    expect(content).toContain('人工救场：队列卡住，人工重派');

    // notes 是投影层资产：verify 不当漂移、rebuild 不丢。
    expect(run(['verify'], fx.dataDir).status).toBe(0);
    run(['rebuild'], fx.dataDir);
    expect(fs.readFileSync(ledgerFile(fx.dataDir, 'task_c01'), 'utf8')).toContain('人工救场：队列卡住，人工重派');
    expect(run(['verify'], fx.dataDir).status).toBe(0);

    // note 不回写库：库里没有 notes 的影子（库端全文里搜不到这段备注）。
    const dbRaw = fs.readFileSync(path.join(fx.dataDir, 'stratix.db.sqlite'));
    expect(dbRaw.includes(Buffer.from('人工救场'))).toBe(false);
  });

  it('rebuild 幂等：两次重建逐字节同；孤儿投影清除', () => {
    run(['rebuild'], fx.dataDir);
    const snapshot = (): string =>
      fs
        .readdirSync(path.join(fx.ledgerDir, 'projects', 'stratix', 'tasks'))
        .sort()
        .map(
          (name) =>
            `${name}\n${fs.readFileSync(path.join(fx.ledgerDir, 'projects', 'stratix', 'tasks', name), 'utf8')}`
        )
        .join('\n---\n');
    const first = snapshot();
    run(['rebuild'], fx.dataDir);
    expect(snapshot()).toBe(first);

    // 孤儿：库里没有的投影被清除。
    fs.writeFileSync(ledgerFile(fx.dataDir, 'task_gone'), '# task_gone 幽灵\n');
    const removed = run(['rebuild'], fx.dataDir);
    expect(removed.status).toBe(0);
    expect(removed.stdout).toContain('清除孤儿 1 个');
    expect(fs.existsSync(ledgerFile(fx.dataDir, 'task_gone'))).toBe(false);
  });

  it('missing / orphan 都进 verify 漂移清单', () => {
    run(['rebuild'], fx.dataDir);
    fs.unlinkSync(ledgerFile(fx.dataDir, 'task_c02'));
    fs.writeFileSync(ledgerFile(fx.dataDir, 'task_ghost'), '# task_ghost 幽灵\n');
    const drift = run(['verify'], fx.dataDir);
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('DRIFT missing\ttask_c02');
    expect(drift.stdout).toContain('DRIFT orphan\ttask_ghost');
  });

  it('错误面：库缺失 exit 1；未知命令 exit 2；show 不存在的投影 exit 1', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-cli-empty-'));
    try {
      const noDb = run(['rebuild'], emptyDir);
      expect(noDb.status).toBe(1);
      expect(noDb.stderr).toContain('权威库不存在');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    const usage = run(['nonsense-command'], fx.dataDir);
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain('用法');

    run(['rebuild'], fx.dataDir);
    const missing = run(['show', 'task_nope'], fx.dataDir);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('投影不存在');

    const noNote = run(['note', 'task_nope', '文本'], fx.dataDir);
    expect(noNote.status).toBe(1);
  });

  it('零 token 红线的另一半：CLI 全程只读库（跑完 verify 后库文件 mtime/大小不变）', () => {
    run(['rebuild'], fx.dataDir);
    const dbPath = path.join(fx.dataDir, 'stratix.db.sqlite');
    const before = fs.statSync(dbPath);
    run(['list'], fx.dataDir);
    run(['verify'], fx.dataDir);
    run(['show', 'task_c01'], fx.dataDir);
    const after = fs.statSync(dbPath);
    expect(after.size).toBe(before.size);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  // ===== 哨兵自愈与落点（SAC FIX6 · L1-M2）=====

  it('陈旧哨兵（持有进程已死）：入口顺手清掉 + 告警，verify 照常跑；活哨兵只报告不动', () => {
    // 夹具每例重建：先 rebuild 出投影，verify 才有「ok」可言。
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    // 陈旧：pid 是一个已退出的进程 ⇒ 残留。
    const dead = spawnSync('true');
    const stalePid = dead.pid ?? 0;
    fs.mkdirSync(path.join(fx.ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
    const sentinel = path.join(fx.ledgerDir, '.rebuilding');
    fs.writeFileSync(sentinel, `2026-12-09T00:00:00.000Z pid=${stalePid}\n`);
    const healed = run(['verify'], fx.dataDir);
    expect(healed.status).toBe(0);
    expect(healed.stderr).toContain('清理陈旧重建哨兵');
    expect(fs.existsSync(sentinel)).toBe(false);

    // 活：pid = 本测试进程（CLI 子进程看它必然活着）⇒ 只报告「重建进行中」，不动哨兵。
    fs.writeFileSync(sentinel, `2026-12-10T00:00:00.000Z pid=${process.pid}\n`);
    const live = run(['verify'], fx.dataDir);
    expect(live.status).toBe(0);
    expect(live.stderr).toContain('重建进行中');
    expect(live.stderr).not.toContain('清理陈旧重建哨兵');
    expect(fs.existsSync(sentinel)).toBe(true);
    fs.unlinkSync(sentinel);
  });

  it('rebuild 的哨兵在首条查询成功之后才落：坏库中断不残留（修前查询前落哨兵 ⇒ 残留）', () => {
    // 0 字节库文件：sql.js 能开但没有任何表 ⇒ 首条 SELECT 抛 no such table。
    // 查询期失败发生在哨兵落盘之前 ⇒ 进程以 1 退出且**不留哨兵**（哨兵自愈是兜底，这里是少留）。
    const dbPath = path.join(fx.dataDir, 'stratix.db.sqlite');
    fs.writeFileSync(dbPath, Buffer.alloc(0));
    const sentinel = path.join(fx.ledgerDir, '.rebuilding');
    const broken = run(['rebuild'], fx.dataDir);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain('no such table');
    expect(fs.existsSync(sentinel)).toBe(false);
  });

  it('rebuild 里的哨兵带持有者 pid，成功收尾撤除', () => {
    const rebuilt = run(['rebuild'], fx.dataDir);
    expect(rebuilt.status).toBe(0);
    expect(fs.existsSync(path.join(fx.ledgerDir, '.rebuilding'))).toBe(false);
    // 哨兵内容无法在成功后观察 —— 用「入口读得出残留的 pid/age 并清掉」钉格式被识别：
    //   pid 形状由引擎侧单测钉住，这里钉 CLI 入口对同款格式的处置。
    const dead = spawnSync('true');
    const sentinel = path.join(fx.ledgerDir, '.rebuilding');
    fs.writeFileSync(sentinel, `${new Date().toISOString()} pid=${dead.pid ?? 0}\n`);
    const listed = run(['list'], fx.dataDir);
    expect(listed.status).toBe(0);
    expect(listed.stderr).toContain('清理陈旧重建哨兵');
    expect(fs.existsSync(sentinel)).toBe(false);
  });

  // ===== 滞后快照防线（SAC FIX6 · L1-M3）：CLI 读的是磁盘快照，不是活真相 =====

  it('比快照新的投影不被旧快照回写：引擎已推进 completed，滞后 rebuild 不得回退到 queued（修前被回退）', () => {
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    // 引擎内存已把 task_c01 推到 completed（引擎侧 syncTask 同步把投影写成 completed 渲染），
    //   但磁盘快照还停在 queued（100ms 防抖未落 / 引擎运行中）——此刻 CLI 只能读到滞后快照。
    const completed = ledgerTaskRowFromRecord(
      record('task_c01', {
        status: 'completed',
        startedAt: 1_700_000_050_000,
        endedAt: 1_700_000_060_000,
      })
    );
    fs.writeFileSync(ledgerFile(fx.dataDir, 'task_c01'), composeLedgerFile(completed, null));

    const again = run(['rebuild'], fx.dataDir);
    expect(again.status).toBe(0);
    // 明示滞后：跳过计数 + 快照 mtime 打进 stdout，逐条原因打进 stderr。
    expect(again.stdout).toContain('跳过比快照新的投影');
    expect(again.stdout).toContain('快照 mtime=');
    expect(again.stderr).toContain('比快照新');
    expect(again.stderr).toContain('task_c01');
    // 关键反例断言：completed 渲染没被滞后快照回退（修前 rebuild 直接覆盖回 '- phase: queued'）。
    expect(fs.readFileSync(ledgerFile(fx.dataDir, 'task_c01'), 'utf8')).toContain('- phase: completed');

    // verify 同口径明示比对基准：completed 投影 vs 滞后快照如实报漂移（不是虚假的「一切正常」），
    //   并在 stderr 说明结论以快照为界（修前同样的比对却伪装成绝对真相，不提滞后）。
    const drift = run(['verify'], fx.dataDir);
    expect(drift.status).toBe(1);
    expect(drift.stdout).toContain('DRIFT mismatch\ttask_c01');
    expect(drift.stdout).toContain('快照 mtime=');
    expect(drift.stderr).toContain('比对基准 = 磁盘快照');
  });

  it('孤儿投影隔离到 ledger/orphaned/：任务行不在快照里 ≠ 真孤儿（活引擎可能尚未落盘），修前直接 unlink 删错不可恢复', () => {
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    fs.writeFileSync(ledgerFile(fx.dataDir, 'task_gone'), '# task_gone 幽灵\n');
    const removed = run(['rebuild'], fx.dataDir);
    expect(removed.status).toBe(0);
    expect(removed.stdout).toContain('清除孤儿 1 个');
    expect(fs.existsSync(ledgerFile(fx.dataDir, 'task_gone'))).toBe(false);
    // 隔离而不是销毁：原文件进 orphaned/，可随时挪回来。
    const quarantined = path.join(fx.ledgerDir, 'orphaned', 'task_gone.md');
    expect(fs.readFileSync(quarantined, 'utf8')).toBe('# task_gone 幽灵\n');
    expect(removed.stderr).toContain('隔离孤儿投影');
    expect(removed.stderr).toContain('task_gone');
  });

  // ===== W3 分域：--project 全命令贯通 + 域间互不串 + 入口自动迁移 =====

  /** W3 夹具：独立 dataDir，四个行分属 proj_a（2）/ proj_b（1）/ NULL→default（1）。 */
  async function makeProjectFixture(): Promise<{ dataDir: string; ledgerDir: string; closeDb: () => void }> {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w3-cli-'));
    const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
    await db.initialize();
    const like = db as never;
    ensureCharacterTasksTable(like);
    // createdAt 显式给（record 工厂的 `+Number(id.slice(-2))` 对非数字尾巴是 NaN，落库 NOT NULL 拒收）。
    upsertTask(like, record('task_a1', { instanceId: 'proj_a' as never, createdAt: 1_700_000_000_010 }));
    upsertTask(
      like,
      record('task_a2', {
        instanceId: 'proj_a' as never,
        status: 'running',
        startedAt: 1_700_000_010_000,
        createdAt: 1_700_000_000_020,
      })
    );
    upsertTask(like, record('task_b1', { instanceId: 'proj_b' as never, createdAt: 1_700_000_000_030 }));
    upsertTask(like, record('task_d1', { createdAt: 1_700_000_000_040 })); // NULL instance_id → 缺省项目域（stratix）
    db.save();
    return { dataDir, ledgerDir: path.join(dataDir, 'ledger'), closeDb: () => db.close(true) };
  }

  it('W3 --project：rebuild/list/show/note/verify 全贯通，各自只看所选域', async () => {
    const pfx = await makeProjectFixture();
    try {
      // rebuild：分域落位 —— proj_a 域只写自己的 2 条；别的域的行一个不写。
      const rbA = run(['rebuild', '--project', 'proj_a'], pfx.dataDir);
      expect(rbA.status).toBe(0);
      expect(rbA.stdout).toContain('rebuilt 2 task(s)');
      expect(rbA.stdout).toContain('project=proj_a');
      expect(fs.existsSync(ledgerFile(pfx.dataDir, 'task_a1', 'proj_a'))).toBe(true);
      expect(fs.existsSync(ledgerFile(pfx.dataDir, 'task_a2', 'proj_a'))).toBe(true);
      expect(fs.existsSync(ledgerFile(pfx.dataDir, 'task_b1', 'proj_a'))).toBe(false);
      const rbD = run(['rebuild'], pfx.dataDir); // 缺省 = 项目 stratix 域
      expect(rbD.status).toBe(0);
      expect(rbD.stdout).toContain('rebuilt 1 task(s)');
      expect(rbD.stdout).toContain('project=stratix');
      expect(fs.existsSync(ledgerFile(pfx.dataDir, 'task_d1'))).toBe(true);

      // list：按域列。
      const listA = run(['list', '--project', 'proj_a'], pfx.dataDir);
      expect(listA.status).toBe(0);
      const linesA = listA.stdout.trim().split('\n');
      expect(linesA).toHaveLength(2);
      expect(linesA.every((line) => line.startsWith('task_a'))).toBe(true);
      const listD = run(['list'], pfx.dataDir);
      expect(listD.stdout.trim().split('\n')).toHaveLength(1);
      expect(listD.stdout).toContain('task_d1');

      // show：域隔离 —— proj_a 域里有，缺省项目域里 show 同一 id 必须不存在。
      const showA = run(['show', 'task_a1', '--project', 'proj_a'], pfx.dataDir);
      expect(showA.status).toBe(0);
      expect(showA.stdout).toContain('# task_a1');
      const showWrongDomain = run(['show', 'task_a1'], pfx.dataDir);
      expect(showWrongDomain.status).toBe(1);
      expect(showWrongDomain.stderr).toContain('投影不存在');

      // note：写进所选域的文件；该域 verify 对 notes 不误报。
      const noted = run(['note', 'task_a1', '人工救场：proj_a 域备注', '--project', 'proj_a'], pfx.dataDir);
      expect(noted.status).toBe(0);
      expect(fs.readFileSync(ledgerFile(pfx.dataDir, 'task_a1', 'proj_a'), 'utf8')).toContain(
        'proj_a 域备注'
      );
      expect(run(['verify', '--project', 'proj_a'], pfx.dataDir).status).toBe(0);

      // 互不串：B 域先重建出投影，再把它的文件搞丢（missing）—— A 域 / default 域的 verify
      //   照常 ok；B 域自己的 verify 点名 missing。
      expect(run(['rebuild', '--project', 'proj_b'], pfx.dataDir).status).toBe(0);
      fs.unlinkSync(ledgerFile(pfx.dataDir, 'task_b1', 'proj_b'));
      expect(run(['verify', '--project', 'proj_a'], pfx.dataDir).status).toBe(0);
      expect(run(['verify'], pfx.dataDir).status).toBe(0);
      const driftB = run(['verify', '--project', 'proj_b'], pfx.dataDir);
      expect(driftB.status).toBe(1);
      expect(driftB.stdout).toContain('DRIFT missing\ttask_b1');
    } finally {
      pfx.closeDb();
      fs.rmSync(pfx.dataDir, { recursive: true, force: true });
    }
  });

  it('W3 迁移：CLI 入口自动搬旧 ledger/tasks/ → 缺省项目域（幂等跑两次）', () => {
    // 造旧布局（先于任何命令）：旧目录里有投影，无项目域目录。
    fs.mkdirSync(path.join(fx.ledgerDir, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(fx.ledgerDir, 'tasks', 'task_legacy.md'), '# task_legacy 旧布局\n');
    const first = run(['list'], fx.dataDir);
    expect(first.status).toBe(0);
    expect(first.stderr).toContain('旧单目录布局已迁移');
    expect(fs.readFileSync(ledgerFile(fx.dataDir, 'task_legacy'), 'utf8')).toContain('task_legacy 旧布局');
    expect(fs.existsSync(path.join(fx.ledgerDir, 'tasks'))).toBe(false);
    // 幂等跑第二次：无迁移告警、文件原样。
    const second = run(['list'], fx.dataDir);
    expect(second.status).toBe(0);
    expect(second.stderr).not.toContain('旧单目录布局已迁移');
    expect(fs.readFileSync(ledgerFile(fx.dataDir, 'task_legacy'), 'utf8')).toContain('task_legacy 旧布局');
  });

  // ===== W5 schema 预检（合同 W5-ledger-schema-preflight.md）：对未迁移库先探测再查询 =====

  it('W5 预检：旧 schema 库（缺 priority/task_meta）五命令全拦，人话点名缺列清单与版本号（修前裸抛 no such column）', async () => {
    const legacy = await makeLegacyFixture({ schemaVersion: 12, dropColumns: ['priority', 'task_meta'] });
    try {
      // rebuild：修前 = 首条 SELECT 裸抛 `no such column: priority`；修后 = 人话文案 exit 1。
      const rebuilt = run(['rebuild'], legacy.dataDir);
      expect(rebuilt.status).toBe(1);
      expect(rebuilt.stderr).toContain(`该库 schema 版本 12 低于投影所需的 v${TARGET_SCHEMA_VERSION}`);
      expect(rebuilt.stderr).toContain('（缺列：priority, task_meta）');
      expect(rebuilt.stderr).toContain('请先启动服务让引擎完成迁移，或用 --data-dir 指向正确数据目录');
      expect(rebuilt.stderr).not.toContain('no such column');
      // 预检在副作用之前：投影目录（mkdir）与哨兵都没落地。
      expect(fs.existsSync(path.join(legacy.dataDir, 'ledger'))).toBe(false);

      // 五条命令全走预检（list/show/note 修前不碰库，现在也为预检连库后同样被拦）。
      for (const args of [['list'], ['show', 'task_o01'], ['verify'], ['note', 'task_o01', '人工备注']]) {
        const blocked = run(args, legacy.dataDir);
        expect(blocked.status).toBe(1);
        expect(blocked.stderr).toContain('缺列：priority, task_meta');
      }
    } finally {
      fs.rmSync(legacy.dataDir, { recursive: true, force: true });
    }
  });

  it('W5 预检降级路径：schema_version 表缺失 → 版本未知 + 列探测口径（不编版本号）', async () => {
    const legacy = await makeLegacyFixture({ schemaVersion: null, dropColumns: ['priority'] });
    try {
      const blocked = run(['verify'], legacy.dataDir);
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toContain('该库 schema 版本未知');
      expect(blocked.stderr).toContain('schema_version 表读不到');
      expect(blocked.stderr).toContain('按列探测缺列：priority');
      expect(blocked.stderr).toContain(`低于投影所需的 v${TARGET_SCHEMA_VERSION}`);
      expect(blocked.stderr).not.toContain('no such column');
    } finally {
      fs.rmSync(legacy.dataDir, { recursive: true, force: true });
    }
  });

  it('W5 预检：版本号到位但列缺 = 半迁移状态照样拦（不冤枉版本号，换说法）', async () => {
    const half = await makeLegacyFixture({ schemaVersion: TARGET_SCHEMA_VERSION, dropColumns: ['priority'] });
    try {
      const blocked = run(['rebuild'], half.dataDir);
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toContain(`该库 schema 版本 ${TARGET_SCHEMA_VERSION} 但投影所需列缺失`);
      expect(blocked.stderr).toContain('半迁移状态');
      expect(blocked.stderr).toContain('缺列：priority');
    } finally {
      fs.rmSync(half.dataDir, { recursive: true, force: true });
    }
  });

  it('W5 预检放行：新库（列全）list 照常（为预检连库但零阻塞）；无表库仍走既有 no such table 路径', () => {
    expect(run(['rebuild'], fx.dataDir).status).toBe(0);
    const listed = run(['list'], fx.dataDir);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('task_c01');

    // 无表（0 字节库）不是「旧 schema 缺列」工况：预检放行，交给既有查询错误路径
    //   （no such table，exit 1）——「指错目录/空库」与「库太旧」的文案分开。
    const dbPath = path.join(fx.dataDir, 'stratix.db.sqlite');
    fs.writeFileSync(dbPath, Buffer.alloc(0));
    const broken = run(['verify'], fx.dataDir);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain('no such table');
  });

  it('W5 预检的代价：list/show/note 现在也要连库 —— 库文件缺失照旧「权威库不存在」exit 1', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-cli-nodb-'));
    try {
      const listed = run(['list'], emptyDir);
      expect(listed.status).toBe(1);
      expect(listed.stderr).toContain('权威库不存在');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
