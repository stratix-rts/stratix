/**
 * 单测：任务账本投影服务（app/services/ledger-projection-service.ts，SAC 域一 L1 交付二）。
 * 覆盖（合同「测试」节）：
 *   - syncTask 原子写（tmp+rename，无残留）+ notes 保留；
 *   - syncTask 失败不影响主路径（不可写的投影目录 → 只告警、不抛，调用方事务照常成功）；
 *   - rebuild 幂等（两次 rebuild 逐字节同）+ 中断重跑（哨兵残留照常重建）+ 孤儿清除；
 *   - verify 检出人为漂移（mismatch / missing / orphan 三类，ok=false）；
 *   - 哨兵期间 syncTask 跳过（重建窗口不写会被覆盖的旧快照）；
 *   - W3 分域：路径按 project（instanceId，缺省 default）分段、双 project 互不串、
 *     孤儿按域清扫（orphaned/ 隔离区不当域扫）、旧单目录自动迁移（幂等跑两次）。
 * 驱动与既有 DAO 测试一致：真实 sql.js 适配器 + 临时文件库，不 mock SQL。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import {
  LEDGER_REBUILD_SENTINEL,
  appendLedgerNote,
  composeLedgerFile,
  ledgerTaskRowFromRecord,
  type LedgerTaskRow,
} from '../../core/ledger/ledger-projection';
import {
  createLedgerProjectionService,
  ledgerDomainTasksDir,
  ledgerProjectDirName,
  migrateLegacyLedgerLayout,
  type LedgerProjectionService,
} from '../services/ledger-projection-service';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';

// ============================================================================
// 夹具：临时 dataDir + 真实 SQLite（adapter 内存库 + 显式落盘）+ 投影服务
// ============================================================================

function makeRecord(id: string, patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch_demo',
    prompt: `任务 ${id}：账本投影自测`,
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

interface Fixture {
  readonly dataDir: string;
  readonly ledgerDir: string;
  readonly db: Database;
  /** 落盘句柄：内存库改完后显式 save（生产由 adapter 的防抖保存兜着，测试显式盖戳）。 */
  readonly flush: () => void;
  readonly warns: string[];
  readonly service: LedgerProjectionService;
}

async function makeFixture(): Promise<Fixture> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-'));
  const ledgerDir = path.join(dataDir, 'ledger');
  const db = new Database(path.join(dataDir, 'stratix.db.sqlite'));
  await db.initialize();
  ensureCharacterTasksTable(db as never);
  const warns: string[] = [];
  const flush = (): void => {
    db.save();
  };
  const service = createLedgerProjectionService({
    ledgerDir,
    db: db as never,
    logger: (line: string) => warns.push(line),
  });
  return { dataDir, ledgerDir, db, flush, warns, service };
}

function taskRow(id: string, patch: Partial<LedgerTaskRow> = {}): LedgerTaskRow {
  return {
    ...ledgerTaskRowFromRecord(makeRecord(id)),
    ...patch,
  };
}

// ============================================================================
// 用例
// ============================================================================

describe('ledger-projection-service（交付二：薄服务）', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await makeFixture();
  });

  afterEach(() => {
    fx.db.close(true);
    fs.rmSync(fx.dataDir, { recursive: true, force: true });
  });

  describe('syncTask', () => {
    it('原子写：文件落位、无 tmp 残留', () => {
      const { service, ledgerDir, warns } = fx;
      service.syncTask(taskRow('task_s1', { phase: 'running' }));
      const file = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_s1.md');
      expect(fs.existsSync(file)).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe(composeLedgerFile(taskRow('task_s1', { phase: 'running' }), null));
      expect(fs.readdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks')).filter((n) => n.includes('.tmp-'))).toEqual([]);
      expect(warns).toEqual([]);
    });

    it('notes 保留：人工备注在重渲染后原样存续', () => {
      const { service, ledgerDir } = fx;
      const file = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_s2.md');
      service.syncTask(taskRow('task_s2'));
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '人工救场记录'));
      // 相位变化后重同步 —— notes 必须还在。
      service.syncTask(taskRow('task_s2', { phase: 'completed' }));
      const content = fs.readFileSync(file, 'utf8');
      expect(content).toContain('- phase: completed');
      expect(content).toContain('## notes');
      expect(content).toContain('人工救场记录');
    });

    it('失败不影响主路径：目录不可写 → 只告警、绝不抛', () => {
      // 独立夹具：ledgerDir 抢占成文件，mkdir 必失败 —— 模拟投影层坏掉的极端现场。
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-bad-'));
      const ledgerDir = path.join(dataDir, 'ledger');
      fs.writeFileSync(ledgerDir, '挡路文件'); // 目录位被文件占住
      const warns: string[] = [];
      const service = createLedgerProjectionService({
        ledgerDir,
        logger: (line: string) => warns.push(line),
      });
      expect(() => service.syncTask(taskRow('task_bad'))).not.toThrow();
      expect(warns.some((line) => line.includes('task_bad'))).toBe(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('重同步幂等：同输入两次写，文件逐字节同', () => {
      const { service, ledgerDir } = fx;
      const file = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_s3.md');
      service.syncTask(taskRow('task_s3'));
      const first = fs.readFileSync(file, 'utf8');
      service.syncTask(taskRow('task_s3'));
      expect(fs.readFileSync(file, 'utf8')).toBe(first);
    });
  });

  describe('rebuildAll', () => {
    it('全量重建：库里的行全部落成 md；哨兵收尾撤除', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r1', { status: 'completed', endedAt: 1_700_000_200_000 }));
      upsertTask(db as never, makeRecord('task_r2', { status: 'running', startedAt: 1_700_000_100_000 }));
      flush();
      const report = await service.rebuildAll();
      expect(report.written).toBe(2);
      expect(report.removedOrphans).toBe(0);
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_r1.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_r2.md'))).toBe(true);
    });

    it('幂等：两次 rebuild 逐字节同（含 notes 保留）', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r3'));
      flush();
      await service.rebuildAll();
      const file = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_r3.md');
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '备注一'));
      await service.rebuildAll();
      const snapshotA = fs.readdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks')).sort().map((name) => ({
        name,
        content: fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', name), 'utf8'),
      }));
      await service.rebuildAll();
      const snapshotB = fs.readdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks')).sort().map((name) => ({
        name,
        content: fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', name), 'utf8'),
      }));
      expect(snapshotB).toEqual(snapshotA);
      expect(snapshotA[0].content).toContain('备注一');
    });

    it('中断重跑：哨兵残留时 rebuild 照常完成并撤哨兵', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_r4'));
      flush();
      // 模拟上次中断：哨兵留着。
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL), '上次没跑完');
      const report = await service.rebuildAll();
      expect(report.written).toBe(1);
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
    });

    it('孤儿清除：库里消失的任务投影被删并记录', async () => {
      const { service, ledgerDir, db, flush, warns } = fx;
      upsertTask(db as never, makeRecord('task_r5'));
      flush();
      await service.rebuildAll();
      // 造一个孤儿：投影目录里塞一个库里没有的 id。
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_gone.md'), '# task_gone 幽灵\n');
      const report = await service.rebuildAll();
      expect(report.removedOrphans).toBe(1);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_gone.md'))).toBe(false);
      expect(warns.some((line) => line.includes('task_gone'))).toBe(true);
    });

    it('重建窗口内 syncTask 跳过（哨兵期间不写会被覆盖的旧快照）', async () => {
      const { service, ledgerDir, db, flush, warns } = fx;
      upsertTask(db as never, makeRecord('task_r6'));
      flush();
      // 手动落哨兵模拟重建进行中（SAC FIX6 · L1-M2 起：带持有者 pid 的才是「活重建」；
      //   无 pid 的哨兵是旧格式残留，会被自愈清掉 —— 那条语义由下面的自愈组覆盖）。
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL), `重建中 pid=${process.pid}\n`);
      service.syncTask(taskRow('task_r7', { phase: 'running' }));
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_r7.md'))).toBe(false);
      expect(warns.some((line) => line.includes('task_r7'))).toBe(true);
      // 重建收尾后恢复同步。
      await service.rebuildAll();
      service.syncTask(taskRow('task_r7', { phase: 'running' }));
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_r7.md'))).toBe(true);
    });
  });

  // ===== 陈旧哨兵自愈（SAC FIX6 · L1-M2）：一次失败的 rebuild 不再静默停掉全部投影同步 =====

  describe('陈旧哨兵自愈（SAC FIX6 · L1-M2）', () => {
    /** 造一个确定已死的 pid（spawnSync 返回时进程必然已退出）。 */
    function deadPid(): number {
      const done = spawnSync('true');
      if (done.pid === undefined) throw new Error('夹具前置不成立：拿不到已退出的 pid');
      return done.pid;
    }

    it('syncTask 遇持有进程已死的哨兵：清掉 + 告警 + 同步恢复（修前是永久跳过）', () => {
      const { service, ledgerDir, warns } = fx;
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(
        path.join(ledgerDir, LEDGER_REBUILD_SENTINEL),
        `2026-12-09T00:00:00.000Z pid=${deadPid()}\n`
      );
      service.syncTask(taskRow('task_h1', { phase: 'failed' }));
      // 哨兵被清理；被跳过的投影恢复写出（修前 syncTask 见哨兵就 return，文件永远不出来）。
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_h1.md'))).toBe(true);
      expect(warns.some((line) => line.includes('清理陈旧重建哨兵'))).toBe(true);
    });

    it('无 pid 的旧格式哨兵 = 必残留：自愈同款处理', () => {
      const { service, ledgerDir, warns } = fx;
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL), '2026-12-09T00:00:00.000Z\n');
      service.syncTask(taskRow('task_h2'));
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_h2.md'))).toBe(true);
      expect(warns.some((line) => line.includes('pid=无'))).toBe(true);
    });

    it('服务创建（引擎启动）清残留：带着陈旧哨兵上线前先清掉', async () => {
      const { ledgerDir, warns } = fx;
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(
        path.join(ledgerDir, LEDGER_REBUILD_SENTINEL),
        `2026-12-09T00:00:00.000Z pid=${deadPid()}\n`
      );
      const { createLedgerProjectionService } = await import('../services/ledger-projection-service');
      createLedgerProjectionService({ ledgerDir, logger: (line) => warns.push(line) });
      expect(fs.existsSync(path.join(ledgerDir, LEDGER_REBUILD_SENTINEL))).toBe(false);
      expect(warns.some((line) => line.includes('清理陈旧重建哨兵'))).toBe(true);
    });

    it('活的外部 pid 但超 TTL（mtime 很老）= 按 pid 复用兜底判陈旧', async () => {
      const { service, ledgerDir, warns } = fx;
      // 活的**外部**进程（本进程杀掉前一直活着）—— TTL 兜的是 pid 复用 / 长挂，不是自己的重建。
      const { spawn } = await import('child_process');
      const holder = spawn('sleep', ['30']);
      try {
        fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
        const sentinel = path.join(ledgerDir, LEDGER_REBUILD_SENTINEL);
        fs.writeFileSync(sentinel, `2026-12-09T00:00:00.000Z pid=${holder.pid ?? 0}\n`);
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        fs.utimesSync(sentinel, twoHoursAgo, twoHoursAgo);
        service.syncTask(taskRow('task_h3'));
        expect(fs.existsSync(sentinel)).toBe(false);
        expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_h3.md'))).toBe(true);
        expect(warns.some((line) => line.includes('清理陈旧重建哨兵'))).toBe(true);
      } finally {
        holder.kill();
      }
    });

    it('自己的重建（pid = 自己）即使 mtime 很老也不自愈：本进程 rebuildAll 的中断痕迹按合同保留', () => {
      const { service, ledgerDir, warns } = fx;
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      const sentinel = path.join(ledgerDir, LEDGER_REBUILD_SENTINEL);
      fs.writeFileSync(sentinel, `2026-12-09T00:00:00.000Z pid=${process.pid}\n`);
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fs.utimesSync(sentinel, twoHoursAgo, twoHoursAgo);
      service.syncTask(taskRow('task_h5'));
      // 同进程的哨兵是「上次 rebuildAll 失败留下的痕迹」（重跑安全的显式标记）⇒ 不清，只跳过。
      expect(fs.existsSync(sentinel)).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_h5.md'))).toBe(false);
      expect(warns.some((line) => line.includes('清理陈旧重建哨兵'))).toBe(false);
    });

    it('活哨兵（本进程重建中，pid = 自己、新鲜 mtime）⇒ 照旧跳过、不动哨兵', () => {
      const { service, ledgerDir, warns } = fx;
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      const sentinel = path.join(ledgerDir, LEDGER_REBUILD_SENTINEL);
      fs.writeFileSync(sentinel, `重建中 pid=${process.pid}\n`);
      service.syncTask(taskRow('task_h4'));
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_h4.md'))).toBe(false);
      expect(fs.existsSync(sentinel)).toBe(true);
      expect(warns.some((line) => line.includes('重建进行中'))).toBe(true);
      expect(warns.some((line) => line.includes('清理陈旧重建哨兵'))).toBe(false);
    });
  });

  describe('verifyAll', () => {
    it('一致 → ok=true 零漂移', async () => {
      const { service, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v1', { status: 'failed', endedAt: 1_700_000_500_000 }));
      flush();
      await service.rebuildAll();
      const report = await service.verifyAll();
      expect(report.ok).toBe(true);
      expect(report.checked).toBe(1);
      expect(report.drift).toEqual([]);
    });

    it('人为漂移 → mismatch；notes 追加不算漂移', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v2'));
      flush();
      await service.rebuildAll();
      const file = path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_v2.md');
      // notes 追加不算漂移（投影层资产在期望值里）。
      fs.writeFileSync(file, appendLedgerNote(fs.readFileSync(file, 'utf8'), '手写备注'));
      expect((await service.verifyAll()).ok).toBe(true);
      // 正文篡改 → mismatch（正文行插在 notes 段**之前** —— 尾部 append 会被 notes 段吃掉）。
      fs.writeFileSync(file, `人为漂移行\n${fs.readFileSync(file, 'utf8')}`);
      const report = await service.verifyAll();
      expect(report.ok).toBe(false);
      expect(report.drift).toEqual([{ taskId: 'task_v2', project: 'projects/stratix', kind: 'mismatch' }]);
    });

    it('missing 与 orphan 都进漂移清单', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_v3'));
      flush();
      await service.rebuildAll();
      // missing：删掉库里有任务的投影。
      fs.unlinkSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_v3.md'));
      // orphan：塞一个库里没有的。
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_v4.md'), '# task_v4 幽灵\n- phase: queued\n');
      const report = await service.verifyAll();
      expect(report.ok).toBe(false);
      expect(report.drift).toContainEqual({ taskId: 'task_v3', project: 'projects/stratix', kind: 'missing' });
      expect(report.drift).toContainEqual({ taskId: 'task_v4', project: 'projects/stratix', kind: 'orphan' });
    });
  });

  it('没接库句柄：rebuild / verify 明确拒绝（没有真相源可重建）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-ledger-nodb-'));
    const warns: string[] = [];
    const service = createLedgerProjectionService({
      ledgerDir: path.join(dataDir, 'ledger'),
      logger: (line: string) => warns.push(line),
    });
    service.syncTask(taskRow('task_nodb')); // syncTask 不依赖库，照常可用
    expect(fs.existsSync(path.join(dataDir, 'ledger', 'projects', 'stratix', 'tasks', 'task_nodb.md'))).toBe(true);
    await expect(service.rebuildAll()).rejects.toThrow('库句柄');
    await expect(service.verifyAll()).rejects.toThrow('库句柄');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // ===== W3 多项目分域：投影按 project（instanceId，缺省 default）分目录 =====

  describe('W3 分域路径计算', () => {
    it('目录名安全化：缺省 default、白名单外字符换 _、纯路径元字符不逃逸', () => {
      expect(ledgerProjectDirName(undefined)).toBe(path.join('projects', 'stratix'));
      expect(ledgerProjectDirName(null)).toBe(path.join('projects', 'stratix'));
      expect(ledgerProjectDirName('')).toBe(path.join('projects', 'stratix'));
      expect(ledgerProjectDirName('   ')).toBe(path.join('projects', 'stratix'));
      expect(ledgerProjectDirName('proj_a')).toBe(path.join('projects', 'proj_a'));
      expect(ledgerProjectDirName('proj/a:b')).toBe(path.join('projects', 'proj_a_b'));
      expect(ledgerProjectDirName('.')).toBe(path.join('projects', '_'));
      expect(ledgerProjectDirName('..')).toBe(path.join('projects', '_'));
      // 旧 wsp 前缀归一到项目 id（迁移映射读口）：wsp_sandbox → 项目 stratix。
      expect(ledgerProjectDirName('wsp_sandbox')).toBe(path.join('projects', 'stratix'));
      expect(ledgerDomainTasksDir('/data/ledger', 'proj_a')).toBe(
        path.join('/data/ledger', 'projects', 'proj_a', 'tasks')
      );
      expect(ledgerDomainTasksDir('/data/ledger')).toBe(
        path.join('/data/ledger', 'projects', 'stratix', 'tasks')
      );
    });

    it('syncTask 按 instanceId 分域落位；不带 instanceId 落 default（storage 传 undefined 同款）', () => {
      const { service, ledgerDir } = fx;
      service.syncTask(taskRow('task_w1'), 'proj_a');
      service.syncTask(taskRow('task_w2'), undefined);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_a', 'tasks', 'task_w1.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_w2.md'))).toBe(true);
      // 互不串：default 域目录里没有 proj_a 的文件，反之亦然。
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_a', 'tasks', 'task_w2.md'))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_w1.md'))).toBe(false);
    });
  });

  describe('W3 双 project 互不串', () => {
    it('rebuild 按行分域落位；A 域的 verify / rebuild 不看 B 域的文件', async () => {
      const { service, ledgerDir, db, flush } = fx;
      upsertTask(db as never, makeRecord('task_pa', { instanceId: 'proj_a' as never }));
      upsertTask(db as never, makeRecord('task_pb', { instanceId: 'proj_b' as never }));
      upsertTask(db as never, makeRecord('task_pd')); // NULL instanceId → default 域
      flush();
      const report = await service.rebuildAll();
      expect(report.written).toBe(3);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_a', 'tasks', 'task_pa.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_b', 'tasks', 'task_pb.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_pd.md'))).toBe(true);
      // B 域搞出两类漂移（missing + orphan）——A 域的 verify 一律不看，照常 ok。
      fs.unlinkSync(path.join(ledgerDir, 'projects', 'proj_b', 'tasks', 'task_pb.md'));
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'proj_b', 'tasks', 'task_ghost.md'), '# task_ghost 幽灵\n');
      const scoped = await service.verifyAll({ project: 'proj_a' });
      expect(scoped.ok).toBe(true);
      expect(scoped.checked).toBe(1);
      // 全域 verify 才把 B 域的漂移按域点名（报告带 project 段）。
      const all = await service.verifyAll();
      expect(all.ok).toBe(false);
      expect(all.drift).toContainEqual({ taskId: 'task_pb', project: 'projects/proj_b', kind: 'missing' });
      expect(all.drift).toContainEqual({ taskId: 'task_ghost', project: 'projects/proj_b', kind: 'orphan' });
      // scoped rebuild 同口径只动本域：B 域的幽灵/缺失原样保留（A 域 rebuild 不碰 B 域文件）。
      const rb = await service.rebuildAll({ project: 'proj_a' });
      expect(rb.written).toBe(1);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_b', 'tasks', 'task_ghost.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_b', 'tasks', 'task_pb.md'))).toBe(false);
    });

    it('孤儿按域清扫：全域 rebuild 清各域幽灵；orphaned/ 隔离区绝不当域扫', async () => {
      const { service, ledgerDir, db, flush, warns } = fx;
      upsertTask(db as never, makeRecord('task_o1', { instanceId: 'proj_o' as never }));
      flush();
      await service.rebuildAll();
      // default 域此刻无行无目录：手工立一个域目录塞幽灵（磁盘上现存域 = 孤儿清扫的枚举面）。
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'proj_o', 'tasks', 'task_gone_o.md'), 'x\n');
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_gone_d.md'), 'x\n');
      fs.mkdirSync(path.join(ledgerDir, 'orphaned'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'orphaned', 'task_kept.md'), '隔离区不动\n');
      const report = await service.rebuildAll();
      expect(report.removedOrphans).toBe(2);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'proj_o', 'tasks', 'task_gone_o.md'))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_gone_d.md'))).toBe(false);
      expect(fs.existsSync(path.join(ledgerDir, 'orphaned', 'task_kept.md'))).toBe(true);
      expect(warns.some((line) => line.includes('proj_o/task_gone_o'))).toBe(true);
    });
  });

  describe('W3 旧目录自动迁移（幂等）', () => {
    it('构造服务即迁移：旧 ledger/tasks/ 整体搬进 default 域；再构造一次（幂等）不动', () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w3-migrate-'));
      const ledgerDir = path.join(dataDir, 'ledger');
      fs.mkdirSync(path.join(ledgerDir, 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_old.md'), '# task_old 旧布局\n');
      const warns: string[] = [];
      createLedgerProjectionService({ ledgerDir, logger: (line) => warns.push(line) });
      expect(fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_old.md'), 'utf8')).toContain(
        'task_old 旧布局'
      );
      expect(fs.existsSync(path.join(ledgerDir, 'tasks'))).toBe(false);
      expect(warns.some((line) => line.includes('旧单目录布局已迁移'))).toBe(true);
      // 幂等跑两次：迁移口直接再调（构造也会跑），内容原样、无第二次迁移告警。
      const warns2: string[] = [];
      migrateLegacyLedgerLayout(ledgerDir, (line) => warns2.push(line));
      createLedgerProjectionService({ ledgerDir, logger: (line) => warns2.push(line) });
      expect(fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_old.md'), 'utf8')).toContain(
        'task_old 旧布局'
      );
      expect(warns2.some((line) => line.includes('旧单目录布局已迁移'))).toBe(false);
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('双目录并存（上次迁移被打断）：不撞名的搬过去、撞名的旧副本隔离进 orphaned/、不删数据', () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w3-migrate-both-'));
      const ledgerDir = path.join(dataDir, 'ledger');
      fs.mkdirSync(path.join(ledgerDir, 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_m1.md'), '# task_m1 旧布局\n');
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_dup.md'), '# task_dup 旧副本\n');
      fs.mkdirSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_dup.md'), '# task_dup 新域权威\n');
      const warns: string[] = [];
      createLedgerProjectionService({ ledgerDir, logger: (line) => warns.push(line) });
      // 不撞名：照常搬进 default 域。
      expect(fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_m1.md'), 'utf8')).toContain(
        'task_m1 旧布局'
      );
      // 撞名：default 域那份原样保留（权威写路径的产物），旧副本隔离可人工恢复 —— 不删任何数据。
      expect(fs.readFileSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_dup.md'), 'utf8')).toContain(
        '新域权威'
      );
      expect(fs.readFileSync(path.join(ledgerDir, 'orphaned', 'task_dup.md'), 'utf8')).toContain('旧副本');
      expect(fs.existsSync(path.join(ledgerDir, 'tasks'))).toBe(false);
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('迁移后 syncTask 写 default 域：旧布局文件与新投影同域共处（向后兼容）', () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w3-migrate-sync-'));
      const ledgerDir = path.join(dataDir, 'ledger');
      fs.mkdirSync(path.join(ledgerDir, 'tasks'), { recursive: true });
      fs.writeFileSync(path.join(ledgerDir, 'tasks', 'task_leg.md'), '# task_leg 旧布局\n');
      const service = createLedgerProjectionService({
        ledgerDir,
        logger: () => {},
      });
      service.syncTask(taskRow('task_new'));
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_new.md'))).toBe(true);
      expect(fs.existsSync(path.join(ledgerDir, 'projects', 'stratix', 'tasks', 'task_leg.md'))).toBe(true);
      fs.rmSync(dataDir, { recursive: true, force: true });
    });
  });
});
